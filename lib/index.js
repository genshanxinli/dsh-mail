import { join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { registerMailCommand } from './commands.js';
import {
  assertCredentials,
  DEFAULT_POP3_HOST,
  DEFAULT_POP3_PORT,
  DEFAULT_SMTP_HOST,
  DEFAULT_SMTP_PORT,
  resolveMailConfig,
} from './config.js';
import { resolveDefineTool } from './dsh-tools.js';
import { MailIndexStore } from './index-store.js';
import { parseMessage } from './mime.js';
import { withPop3 } from './pop3.js';
import { SentMailStore } from './sent-store.js';
import { normalizeRecipients, sendMail } from './smtp.js';

export const name = 'dsh-mail';
export const inject = ['tools'];

export const Config = z.object({
  email: z.string().default('').description('邮箱账号（如 user@example.com）'),
  password: z.string().role('secret').default('').description('客户端授权码（严禁硬编码到代码仓库）'),
  pop3Host: z.string().default(DEFAULT_POP3_HOST).description('POP3 服务器地址'),
  pop3Port: z.number().default(DEFAULT_POP3_PORT).description('POP3 SSL 端口'),
  pop3Tls: z.boolean().default(true).description('POP3 是否启用 SSL/TLS'),
  smtpHost: z.string().default(DEFAULT_SMTP_HOST).description('SMTP 服务器地址'),
  smtpPort: z.number().default(DEFAULT_SMTP_PORT).description('SMTP SSL 端口'),
  smtpTls: z.boolean().default(true).description('SMTP 是否启用 SSL/TLS'),
  cacheDir: z.string().default('').description('本地索引缓存目录（默认 ~/.dsh/cache/dsh-mail）'),
  attachmentDir: z.string().default('').description('附件默认保存目录'),
  defaultPageSize: z.number().default(20).description('mail_list 默认每页邮件数'),
}).loose();

function textOutput(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}

async function resolveSeqForRead(client, indexStore, args) {
  const uidlEntries = await client.uidl();
  if (args.uid) {
    const seq = indexStore.findSeqByUid(String(args.uid), uidlEntries);
    if (seq === null) {
      throw new Error(`Message with uid "${args.uid}" not found on POP3 server.`);
    }
    return { seq, uid: String(args.uid) };
  }
  if (args.seq !== undefined && args.seq !== null) {
    const seq = Number(args.seq);
    const hit = uidlEntries.find((e) => e.seq === seq);
    if (!hit) {
      throw new Error(`Message with seq ${seq} not found on POP3 server.`);
    }
    return { seq: hit.seq, uid: hit.uid };
  }
  throw new Error('Either "uid" or "seq" must be provided.');
}

function stripRePrefix(subject) {
  return String(subject || '').trim();
}

function buildReplySubject(subject) {
  const s = stripRePrefix(subject);
  if (!s) return 'Re: (无主题)';
  return /^re:\s*/i.test(s) ? s : `Re: ${s}`;
}

export function createMailTools(pluginConfig = {}, deps = {}) {
  const defineTool = deps.defineTool || resolveDefineTool();
  const getConfig = () => resolveMailConfig(pluginConfig, deps.env || process.env);

  const mailListTool = defineTool({
    name: 'mail_list',
    description: '分页获取最新邮件列表（支持收件箱 inbox 与发件箱 sent，包含主题、发件人、收件人、时间、UID/序号），按最新时间倒序排列。',
    parameters: {
      folder: { type: 'string', enum: ['inbox', 'sent'], description: '邮件分类：inbox（收件箱，默认）或 sent（发件箱）' },
      page: { type: 'number', description: '页码（从 1 开始，默认 1）' },
      pageSize: { type: 'number', description: '每页数量（默认 20，最大 100）' },
      refresh: { type: 'boolean', description: '是否强制刷新当前页的邮件头缓存（默认 false）' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const folder = args.folder === 'sent' ? 'sent' : 'inbox';
      const page = Math.max(1, Math.floor(Number(args.page) || 1));
      const pageSize = Math.min(100, Math.max(1, Math.floor(Number(args.pageSize) || cfg.defaultPageSize || 20)));
      const refresh = Boolean(args.refresh);
      const offset = (page - 1) * pageSize;

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      if (folder === 'sent') {
        const sentStore = new SentMailStore(cfg.cacheDir, cfg.email);
        const allSent = sentStore.list(store.data.messages);
        return JSON.stringify(
          {
            folder: 'sent',
            total: allSent.length,
            page,
            pageSize,
            totalPages: Math.max(1, Math.ceil(allSent.length / pageSize)),
            items: allSent.slice(offset, offset + pageSize),
          },
          null,
          2,
        );
      }

      const result = await withPop3(cfg, async (client) => {
        const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
        const sorted = store.reconcile(uidlEntries, sizeMap);
        const items = await store.syncSlice(client, sorted, offset, pageSize, sizeMap, refresh);
        return {
          folder: 'inbox',
          total: sorted.length,
          page,
          pageSize,
          totalPages: Math.max(1, Math.ceil(sorted.length / pageSize)),
          items,
        };
      });

      return JSON.stringify(result, null, 2);
    },
  });

  const mailSearchTool = defineTool({
    name: 'mail_search',
    description: '按关键词、发件人、主题或时间范围搜索邮件。会增量同步未缓存的邮件头到本地轻量索引，避免每次全量拉取正文。',
    parameters: {
      query: { type: 'string', description: '关键词（匹配主题、发件人、收件人）' },
      from: { type: 'string', description: '发件人过滤（子串匹配）' },
      subject: { type: 'string', description: '主题过滤（子串匹配）' },
      since: { type: 'string', description: '起始日期（ISO 字符串或 YYYY-MM-DD）' },
      until: { type: 'string', description: '截止日期（ISO 字符串或 YYYY-MM-DD）' },
      limit: { type: 'number', description: '最多返回条数（默认 20，最大 200）' },
      syncMissing: { type: 'boolean', description: '是否增量同步未索引邮件头（默认 true）' },
      maxSync: { type: 'number', description: '本次最多新同步的邮件头数量（可选，默认同步全部缺失）' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      const syncMissing = args.syncMissing !== false;

      let serverTotal = 0;
      let newlySynced = 0;

      if (syncMissing) {
        await withPop3(cfg, async (client) => {
          const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
          const sorted = store.reconcile(uidlEntries, sizeMap);
          serverTotal = sorted.length;
          const syncRes = await store.syncMissing(client, sorted, sizeMap, {
            maxFetch: args.maxSync ? Math.max(1, Number(args.maxSync)) : sorted.length,
          });
          newlySynced = syncRes.fetched;
        });
      }

      const found = store.search(args);
      return JSON.stringify(
        {
          serverTotal: serverTotal || found.indexedCount,
          indexedCount: found.indexedCount,
          newlySynced,
          totalMatches: found.totalMatches,
          items: found.items,
        },
        null,
        2,
      );
    },
  });

  const mailReadTool = defineTool({
    name: 'mail_read',
    description: '读取指定邮件的完整正文（纯文本或 HTML 转文本）及附件列表，支持按需将附件保存到本地目录（只读 POP3，绝不删除邮件）。',
    parameters: {
      uid: { type: 'string', description: '邮件 UID（优先使用，与 seq 二选一）' },
      seq: { type: 'number', description: '邮件序号（与 uid 二选一）' },
      saveAttachments: { type: 'boolean', description: '是否将附件保存到本地目录（默认 false）' },
      attachmentDir: { type: 'string', description: '附件保存目录（可选，默认保存到 ~/.dsh/cache/dsh-mail/attachments/<uid>）' },
      maxBodyChars: { type: 'number', description: '正文最大返回字符数（默认 20000）' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      const parsed = await withPop3(cfg, async (client) => {
        const { seq, uid } = await resolveSeqForRead(client, store, args);
        const rawMessage = await client.retr(seq);
        const safeUidDir = uid.replace(/[^a-zA-Z0-9._-]/g, '_');
        const targetAttDir = args.attachmentDir
          ? String(args.attachmentDir)
          : join(cfg.attachmentDir, safeUidDir);

        const msg = await parseMessage(rawMessage, {
          saveAttachments: Boolean(args.saveAttachments),
          attachmentDir: targetAttDir,
          maxBodyChars: args.maxBodyChars ? Number(args.maxBodyChars) : 20_000,
        });

        return { seq, uid, ...msg };
      });

      return JSON.stringify(parsed, null, 2);
    },
  });

  const mailSendTool = defineTool({
    name: 'mail_send',
    description: '通过 SMTP 发送新邮件（支持纯文本、HTML、抄送/密送及本地附件）。',
    parameters: {
      to: { type: 'string', required: true, description: '收件人邮箱（多个地址用英文逗号分隔）' },
      subject: { type: 'string', required: true, description: '邮件主题' },
      text: { type: 'string', description: '纯文本正文（text 与 html 至少提供一个）' },
      html: { type: 'string', description: 'HTML 正文（可选）' },
      cc: { type: 'string', description: '抄送邮箱（多个用逗号分隔，可选）' },
      bcc: { type: 'string', description: '密送邮箱（多个用逗号分隔，可选）' },
      attachments: {
        type: 'array',
        description: '附件列表（可选）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: '本地文件路径' },
            filename: { type: 'string', description: '自定义附件文件名（可选）' },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);
      const res = await sendMail(cfg, args, deps.smtpTransportFactory);
      return JSON.stringify(res, null, 2);
    },
    isConcurrencySafe: () => false,
  });

  const mailReplyTool = defineTool({
    name: 'mail_reply',
    description: '回复指定邮件（自动设置 In-Reply-To、References 和 Re: 主题）。',
    parameters: {
      uid: { type: 'string', description: '要回复的原邮件 UID（与 seq 二选一）' },
      seq: { type: 'number', description: '要回复的原邮件序号（与 uid 二选一）' },
      text: { type: 'string', description: '回复的纯文本正文（text 与 html 至少提供一个）' },
      html: { type: 'string', description: '回复的 HTML 正文（可选）' },
      replyAll: { type: 'boolean', description: '是否回复全部收件人（默认 false）' },
      attachments: {
        type: 'array',
        description: '附件列表（可选）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: '本地文件路径' },
            filename: { type: 'string', description: '自定义附件文件名（可选）' },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      const original = await withPop3(cfg, async (client) => {
        const { seq, uid } = await resolveSeqForRead(client, store, args);
        const rawMessage = await client.retr(seq);
        const msg = await parseMessage(rawMessage, { saveAttachments: false, maxBodyChars: 2000 });
        return { seq, uid, ...msg };
      });

      const toList = original.fromAddresses.length > 0 ? [...original.fromAddresses] : normalizeRecipients(original.from);
      let ccList = [];
      if (args.replyAll) {
        const selfLower = cfg.email.toLowerCase();
        const combined = [...original.toAddresses, ...original.ccAddresses];
        ccList = [...new Set(combined)].filter(
          (addr) => addr.toLowerCase() !== selfLower && !toList.some((t) => t.toLowerCase() === addr.toLowerCase()),
        );
      }

      const references = [...original.references];
      if (original.messageId && !references.includes(original.messageId)) {
        references.push(original.messageId);
      }

      const subject = buildReplySubject(original.subject);
      const sendRes = await sendMail(
        cfg,
        {
          to: toList,
          cc: ccList,
          subject,
          text: args.text,
          html: args.html,
          inReplyTo: original.messageId || undefined,
          references,
          attachments: args.attachments,
        },
        deps.smtpTransportFactory,
      );

      return JSON.stringify(
        {
          ...sendRes,
          to: toList,
          cc: ccList,
          subject,
          inReplyTo: original.messageId || '',
        },
        null,
        2,
      );
    },
    isConcurrencySafe: () => false,
  });

  return [mailListTool, mailSearchTool, mailReadTool, mailSendTool, mailReplyTool];
}

export function apply(ctx, config = {}) {
  const tools = createMailTools(config);
  for (const tool of tools) {
    ctx.tools.register(tool);
  }
  registerMailCommand(ctx, config);
}
