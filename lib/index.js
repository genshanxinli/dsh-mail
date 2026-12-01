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
  return [{ type: 'text', text: String(value ?? '') }];
}

function clip(str, max) {
  const s = String(str || '').replace(/[\r\n|]+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function formatListLine(m, folder) {
  const id = m.seq ?? m.id ?? '';
  const date = m.date ? m.date.slice(2, 16).replace('T', ' ') : '';
  const who = clip((folder === 'sent' ? m.to : m.from) || '', 32);
  const subj = clip(m.subject || '(无主题)', 80);
  return `${id}|${date}|${who}|${subj}`;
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
    description: 'List emails (newest first): seq|date|who|subject.',
    parameters: {
      folder: { type: 'string', enum: ['inbox', 'sent'] },
      page: { type: 'number' },
      pageSize: { type: 'number', description: 'Default 10, max 100' },
      refresh: { type: 'boolean' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const folder = args.folder === 'sent' ? 'sent' : 'inbox';
      const page = Math.max(1, Math.floor(Number(args.page) || 1));
      const pageSize = Math.min(100, Math.max(1, Math.floor(Number(args.pageSize) || 10)));
      const refresh = Boolean(args.refresh);
      const offset = (page - 1) * pageSize;

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      if (folder === 'sent') {
        const sentStore = new SentMailStore(cfg.cacheDir, cfg.email);
        const allSent = sentStore.list(store.data.messages);
        const totalPages = Math.max(1, Math.ceil(allSent.length / pageSize));
        const lines = allSent.slice(offset, offset + pageSize).map((m) => formatListLine(m, 'sent'));
        return `sent ${page}/${totalPages} (${allSent.length})\n${lines.join('\n')}`;
      }

      const result = await withPop3(cfg, async (client) => {
        const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
        const sorted = store.reconcile(uidlEntries, sizeMap);
        const items = await store.syncSlice(client, sorted, offset, pageSize, sizeMap, refresh);
        const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
        const lines = items.map((m) => formatListLine(m, 'inbox'));
        return `inbox ${page}/${totalPages} (${sorted.length})\n${lines.join('\n')}`;
      });

      return result;
    },
  });

  const mailSearchTool = defineTool({
    name: 'mail_search',
    description: 'Search emails: seq|date|from|subject.',
    parameters: {
      query: { type: 'string' },
      from: { type: 'string' },
      subject: { type: 'string' },
      since: { type: 'string', description: 'YYYY-MM-DD' },
      until: { type: 'string', description: 'YYYY-MM-DD' },
      limit: { type: 'number' },
      syncMissing: { type: 'boolean' },
      maxSync: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      const syncMissing = args.syncMissing !== false;

      if (syncMissing) {
        await withPop3(cfg, async (client) => {
          const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
          const sorted = store.reconcile(uidlEntries, sizeMap);
          await store.syncMissing(client, sorted, sizeMap, {
            maxFetch: args.maxSync ? Math.max(1, Number(args.maxSync)) : sorted.length,
          });
        });
      }

      const found = store.search(args);
      const lines = found.items.map((m) => formatListLine(m, 'inbox'));
      return `matches:${found.totalMatches} indexed:${found.indexedCount}\n${lines.join('\n')}`;
    },
  });

  const mailReadTool = defineTool({
    name: 'mail_read',
    description: 'Read email body and attachments by seq or uid.',
    parameters: {
      uid: { type: 'string' },
      seq: { type: 'number' },
      saveAttachments: { type: 'boolean' },
      attachmentDir: { type: 'string' },
      includeQuoted: { type: 'boolean' },
      maxBodyChars: { type: 'number', description: 'Default 6000' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);

      const store = new MailIndexStore(cfg.cacheDir, cfg.email);
      return withPop3(cfg, async (client) => {
        const { seq, uid } = await resolveSeqForRead(client, store, args);
        const rawMessage = await client.retr(seq);
        const safeUidDir = uid.replace(/[^a-zA-Z0-9._-]/g, '_');
        const targetAttDir = args.attachmentDir
          ? String(args.attachmentDir)
          : join(cfg.attachmentDir, safeUidDir);

        const msg = await parseMessage(rawMessage, {
          saveAttachments: Boolean(args.saveAttachments),
          attachmentDir: targetAttDir,
          stripQuoted: !args.includeQuoted,
          maxBodyChars: args.maxBodyChars ? Number(args.maxBodyChars) : 6_000,
        });

        const head = [
          `#${seq}`,
          `From: ${msg.from}`,
          `To: ${msg.to}`,
          ...(msg.cc ? [`Cc: ${msg.cc}`] : []),
          `Date: ${msg.date}`,
          `Subject: ${msg.subject}`,
        ];
        if (msg.attachments.length > 0) {
          const attStr = msg.attachments
            .map((a) => `${a.filename}(${a.size}B${a.savedPath ? `->${a.savedPath}` : ''})`)
            .join(', ');
          head.push(`Attachments: ${attStr}`);
        }
        return `${head.join('\n')}\n---\n${msg.text}`;
      });
    },
  });

  const mailSendTool = defineTool({
    name: 'mail_send',
    description: 'Send email via SMTP.',
    parameters: {
      to: { type: 'string', required: true },
      subject: { type: 'string', required: true },
      text: { type: 'string' },
      html: { type: 'string' },
      cc: { type: 'string' },
      bcc: { type: 'string' },
      attachments: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            filename: { type: 'string' },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => textOutput(value) },
    async execute(args = {}) {
      const cfg = getConfig();
      assertCredentials(cfg);
      const res = await sendMail(cfg, args, deps.smtpTransportFactory);
      return `sent ok id:${res.messageId} to:${res.accepted.join(',')}`;
    },
    isConcurrencySafe: () => false,
  });

  const mailReplyTool = defineTool({
    name: 'mail_reply',
    description: 'Reply to email by uid or seq.',
    parameters: {
      uid: { type: 'string' },
      seq: { type: 'number' },
      text: { type: 'string' },
      html: { type: 'string' },
      replyAll: { type: 'boolean' },
      attachments: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            filename: { type: 'string' },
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
        const msg = await parseMessage(rawMessage, { saveAttachments: false, maxBodyChars: 1000 });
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

      return `replied ok id:${sendRes.messageId} to:${toList.join(',')} subject:${subject}`;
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
