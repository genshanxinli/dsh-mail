import { join } from 'node:path';
import z from '@deepseek-ai/schemastery';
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
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
}

function compactItem(m, folder) {
  const out = { seq: m.seq, uid: m.uid, subject: m.subject, date: m.date };
  if (folder === 'sent') {
    if (m.id) out.id = m.id;
    out.to = m.to;
  } else {
    out.from = m.from;
  }
  return out;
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
    description: 'List emails by page (inbox or sent, newest first).',
    parameters: {
      folder: { type: 'string', enum: ['inbox', 'sent'], description: 'inbox (default) | sent' },
      page: { type: 'number', description: 'Page >=1 (default 1)' },
      pageSize: { type: 'number', description: '1-100 (default 20)' },
      refresh: { type: 'boolean', description: 'Bypass header cache' },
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
        return JSON.stringify({
          folder: 'sent',
          total: allSent.length,
          page,
          pageSize,
          totalPages: Math.max(1, Math.ceil(allSent.length / pageSize)),
          items: allSent.slice(offset, offset + pageSize).map((m) => compactItem(m, 'sent')),
        });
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
          items: items.map((m) => compactItem(m, 'inbox')),
        };
      });

      return JSON.stringify(result);
    },
  });

  const mailSearchTool = defineTool({
    name: 'mail_search',
    description: 'Search emails by keyword, sender, subject, or date range using local header index.',
    parameters: {
      query: { type: 'string', description: 'Keyword in subject/from/to' },
      from: { type: 'string', description: 'Sender substring' },
      subject: { type: 'string', description: 'Subject substring' },
      since: { type: 'string', description: 'Start date (YYYY-MM-DD or ISO)' },
      until: { type: 'string', description: 'End date (YYYY-MM-DD or ISO)' },
      limit: { type: 'number', description: 'Max results (default 20)' },
      syncMissing: { type: 'boolean', description: 'Sync unindexed headers (default true)' },
      maxSync: { type: 'number', description: 'Max headers to sync this call' },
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
      return JSON.stringify({
        serverTotal: serverTotal || found.indexedCount,
        indexedCount: found.indexedCount,
        newlySynced,
        totalMatches: found.totalMatches,
        items: found.items.map((m) => compactItem(m, 'inbox')),
      });
    },
  });

  const mailReadTool = defineTool({
    name: 'mail_read',
    description: 'Read email body and attachments by uid or seq (read-only POP3).',
    parameters: {
      uid: { type: 'string', description: 'Message UID (preferred)' },
      seq: { type: 'number', description: 'Message seq number' },
      saveAttachments: { type: 'boolean', description: 'Save attachments to disk' },
      attachmentDir: { type: 'string', description: 'Target attachment directory' },
      maxBodyChars: { type: 'number', description: 'Max body chars (default 20000)' },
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

        const compact = {
          seq,
          uid,
          subject: msg.subject,
          from: msg.from,
          to: msg.to,
          date: msg.date,
          text: msg.text,
        };
        if (msg.cc) compact.cc = msg.cc;
        if (msg.truncated) compact.truncated = true;
        if (msg.attachments.length > 0) compact.attachments = msg.attachments;
        return compact;
      });

      return JSON.stringify(parsed);
    },
  });

  const mailSendTool = defineTool({
    name: 'mail_send',
    description: 'Send email via SMTP.',
    parameters: {
      to: { type: 'string', required: true, description: 'Recipient(s), comma-separated' },
      subject: { type: 'string', required: true, description: 'Subject' },
      text: { type: 'string', description: 'Plain text body' },
      html: { type: 'string', description: 'HTML body' },
      cc: { type: 'string', description: 'CC, comma-separated' },
      bcc: { type: 'string', description: 'BCC, comma-separated' },
      attachments: {
        type: 'array',
        description: 'File attachments',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Local file path' },
            filename: { type: 'string', description: 'Optional filename' },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);
      const res = await sendMail(cfg, args, deps.smtpTransportFactory);
      return JSON.stringify(res);
    },
    isConcurrencySafe: () => false,
  });

  const mailReplyTool = defineTool({
    name: 'mail_reply',
    description: 'Reply to an email by uid or seq.',
    parameters: {
      uid: { type: 'string', description: 'Original message UID' },
      seq: { type: 'number', description: 'Original message seq' },
      text: { type: 'string', description: 'Reply plain text' },
      html: { type: 'string', description: 'Reply HTML' },
      replyAll: { type: 'boolean', description: 'Reply to all recipients' },
      attachments: {
        type: 'array',
        description: 'File attachments',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Local file path' },
            filename: { type: 'string', description: 'Optional filename' },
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

      return JSON.stringify({
        ...sendRes,
        to: toList,
        ...(ccList.length > 0 ? { cc: ccList } : {}),
        subject,
        inReplyTo: original.messageId || '',
      });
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
}
