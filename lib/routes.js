import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertCredentials,
  DEFAULT_POP3_HOST,
  DEFAULT_POP3_PORT,
  DEFAULT_SMTP_HOST,
  DEFAULT_SMTP_PORT,
  resolveDshHome,
  resolveMailConfig,
} from './config.js';
import { MailIndexStore } from './index-store.js';
import { parseMessage } from './mime.js';
import { withPop3 } from './pop3.js';
import { SentMailStore } from './sent-store.js';
import { normalizeRecipients, sendMail } from './smtp.js';

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export function createMailHttpHandler(ctx, pluginConfig = {}, deps = {}) {
  const getConfig = () => resolveMailConfig(pluginConfig, deps.env || process.env);

  return async (req, res) => {
    try {
      if (ctx?.get?.('connection')?.requestRejection?.(req)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden' });
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const subpath = url.pathname.replace(/^\/dsh-mail\/api/, '') || '/';
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && subpath === '/status') {
        const cfg = getConfig();
        sendJson(res, 200, {
          ok: true,
          configured: Boolean(cfg.email && cfg.password),
          email: cfg.email || '',
          pop3Host: cfg.pop3Host,
          pop3Port: cfg.pop3Port,
          smtpHost: cfg.smtpHost,
          smtpPort: cfg.smtpPort,
        });
        return;
      }

      if (method === 'POST' && subpath === '/config') {
        const body = await readJsonBody(req);
        const dshHome = resolveDshHome(deps.env || process.env);
        const configPath = join(dshHome, 'dsh-mail.json');
        let existing = {};
        try {
          if (existsSync(configPath)) {
            existing = JSON.parse(readFileSync(configPath, 'utf8')) || {};
          }
        } catch {
          existing = {};
        }

        const email = typeof body.email === 'string' ? body.email.trim() : (existing.email || '');
        const newPass = typeof body.password === 'string' ? body.password.trim() : '';
        const password = newPass || existing.password || getConfig().password || '';

        if (!email) {
          sendJson(res, 400, { ok: false, error: '邮箱账号不能为空' });
          return;
        }
        if (!password) {
          sendJson(res, 400, { ok: false, error: '客户端授权码不能为空' });
          return;
        }

        const nextConfig = {
          ...existing,
          email,
          password,
          pop3Host: (typeof body.pop3Host === 'string' && body.pop3Host.trim()) || existing.pop3Host || DEFAULT_POP3_HOST,
          pop3Port: Number(body.pop3Port) > 0 ? Number(body.pop3Port) : (existing.pop3Port || DEFAULT_POP3_PORT),
          smtpHost: (typeof body.smtpHost === 'string' && body.smtpHost.trim()) || existing.smtpHost || DEFAULT_SMTP_HOST,
          smtpPort: Number(body.smtpPort) > 0 ? Number(body.smtpPort) : (existing.smtpPort || DEFAULT_SMTP_PORT),
        };

        mkdirSync(dshHome, { recursive: true });
        const tmpPath = `${configPath}.${process.pid}.tmp`;
        writeFileSync(tmpPath, `${JSON.stringify(nextConfig, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        chmodSync(tmpPath, 0o600);
        renameSync(tmpPath, configPath);

        sendJson(res, 200, {
          ok: true,
          configured: true,
          email: nextConfig.email,
          pop3Host: nextConfig.pop3Host,
          pop3Port: nextConfig.pop3Port,
          smtpHost: nextConfig.smtpHost,
          smtpPort: nextConfig.smtpPort,
        });
        return;
      }

      const cfg = getConfig();
      assertCredentials(cfg);
      const store = new MailIndexStore(cfg.cacheDir, cfg.email);

      if (method === 'GET' && subpath === '/list') {
        const folder = url.searchParams.get('folder') === 'sent' ? 'sent' : 'inbox';
        const page = Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1));
        const pageSize = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('pageSize')) || cfg.defaultPageSize || 20)));
        const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
        const offset = (page - 1) * pageSize;

        if (folder === 'sent') {
          const sentStore = new SentMailStore(cfg.cacheDir, cfg.email);
          const allSent = sentStore.list(store.data.messages);
          sendJson(res, 200, {
            ok: true,
            folder: 'sent',
            total: allSent.length,
            page,
            pageSize,
            totalPages: Math.max(1, Math.ceil(allSent.length / pageSize)),
            items: allSent.slice(offset, offset + pageSize),
          });
          return;
        }

        const result = await withPop3(cfg, async (client) => {
          const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
          const sorted = store.reconcile(uidlEntries, sizeMap);
          const items = await store.syncSlice(client, sorted, offset, pageSize, sizeMap, refresh);
          return {
            ok: true,
            folder: 'inbox',
            total: sorted.length,
            page,
            pageSize,
            totalPages: Math.max(1, Math.ceil(sorted.length / pageSize)),
            items,
          };
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && subpath === '/search') {
        const query = url.searchParams.get('query') || '';
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 30));
        const syncMissing = url.searchParams.get('syncMissing') === '1';

        if (syncMissing) {
          await withPop3(cfg, async (client) => {
            const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
            const sorted = store.reconcile(uidlEntries, sizeMap);
            await store.syncMissing(client, sorted, sizeMap, { maxFetch: 200 });
          });
        }

        const found = store.search({ query, limit });
        sendJson(res, 200, { ok: true, ...found });
        return;
      }

      if (method === 'GET' && subpath === '/read') {
        const id = url.searchParams.get('id');
        const uid = url.searchParams.get('uid');
        const seqParam = url.searchParams.get('seq');
        if (id) {
          const sentStore = new SentMailStore(cfg.cacheDir, cfg.email);
          const sentMsg = sentStore.getById(id);
          if (sentMsg) {
            sendJson(res, 200, { ok: true, ...sentMsg });
            return;
          }
        }
        if (!uid && !seqParam) {
          sendJson(res, 400, { ok: false, error: 'Missing id, uid or seq' });
          return;
        }

        const msg = await withPop3(cfg, async (client) => {
          const uidlEntries = await client.uidl();
          let seq;
          let resolvedUid;
          if (uid) {
            seq = store.findSeqByUid(uid, uidlEntries);
            if (seq === null) throw new Error(`Message uid "${uid}" not found`);
            resolvedUid = uid;
          } else {
            seq = Number(seqParam);
            const hit = uidlEntries.find((e) => e.seq === seq);
            if (!hit) throw new Error(`Message seq ${seq} not found`);
            resolvedUid = hit.uid;
          }
          const raw = await client.retr(seq);
          const parsed = await parseMessage(raw, { saveAttachments: false, maxBodyChars: 50_000 });
          return { ok: true, seq, uid: resolvedUid, ...parsed };
        });
        sendJson(res, 200, msg);
        return;
      }

      if (method === 'POST' && subpath === '/send') {
        const body = await readJsonBody(req);
        const resSend = await sendMail(cfg, body, deps.smtpTransportFactory);
        sendJson(res, 200, resSend);
        return;
      }

      if (method === 'POST' && subpath === '/reply') {
        const body = await readJsonBody(req);
        if (!body.uid && !body.seq) {
          sendJson(res, 400, { ok: false, error: 'Missing uid or seq' });
          return;
        }
        const original = await withPop3(cfg, async (client) => {
          const uidlEntries = await client.uidl();
          let seq;
          if (body.uid) {
            seq = store.findSeqByUid(String(body.uid), uidlEntries);
            if (seq === null) throw new Error(`Message uid "${body.uid}" not found`);
          } else {
            seq = Number(body.seq);
          }
          const raw = await client.retr(seq);
          return parseMessage(raw, { saveAttachments: false, maxBodyChars: 2000 });
        });

        const toList = original.fromAddresses.length > 0
          ? [...original.fromAddresses]
          : normalizeRecipients(original.from);
        const references = [...original.references];
        if (original.messageId && !references.includes(original.messageId)) {
          references.push(original.messageId);
        }
        const subject = /^re:\s*/i.test(original.subject || '')
          ? original.subject
          : `Re: ${original.subject || '(无主题)'}`;

        const resReply = await sendMail(
          cfg,
          {
            to: toList,
            subject,
            text: body.text,
            html: body.html,
            inReplyTo: original.messageId || undefined,
            references,
          },
          deps.smtpTransportFactory,
        );
        sendJson(res, 200, { ...resReply, to: toList, subject });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${method} ${subpath}` });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function registerMailRoutes(ctx, pluginConfig = {}, deps = {}) {
  const handler = createMailHttpHandler(ctx, pluginConfig, deps);
  const mount = (serverCtx) => {
    if (!serverCtx?.webServer?.register) return;
    serverCtx.effect(() =>
      serverCtx.webServer.register({
        kind: 'prefix',
        path: '/dsh-mail/api',
        handler,
      }),
    'dsh-mail: /dsh-mail/api routes');
  };

  if (ctx?.webServer) {
    mount(ctx);
  } else if (typeof ctx?.inject === 'function') {
    ctx.inject(['webServer'], (subCtx) => mount(subCtx));
  }
}
