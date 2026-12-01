import { assertCredentials, resolveMailConfig } from './config.js';
import { MailIndexStore } from './index-store.js';
import { parseMessage } from './mime.js';
import { withPop3 } from './pop3.js';
import { SentMailStore } from './sent-store.js';
import { sendMail } from './smtp.js';

function formatMailLine(item, folder) {
  const who = folder === 'sent' ? `To: ${item.to || ''}` : `From: ${item.from || ''}`;
  const tag = item.seq ? `#${item.seq}` : (item.id || '');
  const time = item.date ? item.date.slice(0, 16).replace('T', ' ') : '';
  return `- [${tag}] ${item.subject || '(无主题)'}\n  ${who} | ${time}${item.uid ? ` | uid: ${item.uid}` : ''}`;
}

export function helpText(cfg) {
  const account = cfg.email ? `当前账号: ${cfg.email}` : '当前账号: 未配置（请先配置 ~/.dsh/dsh-mail.json 或在「邮箱」面板设置）';
  return [
    'dsh-mail 斜杠命令用法：',
    '- `/mail` 或 `/mail list [页码]` — 查看收件箱最新邮件（默认第 1 页）',
    '- `/mail sent [页码]` — 查看发件箱邮件',
    '- `/mail search <关键词>` — 搜索本地索引邮件',
    '- `/mail read <seq|uid>` — 读取指定邮件正文与附件',
    '- `/mail send <收件人> | <主题> | <正文>` — 直接发送邮件',
    '',
    account,
  ].join('\n');
}

export async function handleMailSlashCommand(rawInput, pluginConfig = {}, deps = {}) {
  const cfg = resolveMailConfig(pluginConfig, deps.env || process.env);
  const input = String(rawInput || '').trim();
  const [subRaw, ...restParts] = input ? input.split(/\s+/) : ['list'];
  const sub = (subRaw || 'list').toLowerCase();
  const rest = restParts.join(' ').trim();

  if (sub === 'help' || sub === '?') {
    return { kind: 'success', text: helpText(cfg) };
  }

  assertCredentials(cfg);
  const store = new MailIndexStore(cfg.cacheDir, cfg.email);

  if (sub === 'sent') {
    const page = Math.max(1, Math.floor(Number(rest) || 1));
    const pageSize = 10;
    const offset = (page - 1) * pageSize;
    const sentStore = new SentMailStore(cfg.cacheDir, cfg.email);
    const allSent = sentStore.list(store.data.messages);
    const slice = allSent.slice(offset, offset + pageSize);
    if (slice.length === 0) {
      return { kind: 'success', text: `发件箱暂无记录（第 ${page} 页）。` };
    }
    const lines = slice.map((item) => formatMailLine(item, 'sent'));
    return {
      kind: 'success',
      text: `发件箱（第 ${page} 页，共 ${allSent.length} 封）：\n\n${lines.join('\n')}`,
    };
  }

  if (sub === 'list' || sub === 'inbox') {
    const page = Math.max(1, Math.floor(Number(rest) || 1));
    const pageSize = 10;
    const offset = (page - 1) * pageSize;
    const result = await withPop3(cfg, async (client) => {
      const [uidlEntries, sizeMap] = await Promise.all([client.uidl(), client.list()]);
      const sorted = store.reconcile(uidlEntries, sizeMap);
      const items = await store.syncSlice(client, sorted, offset, pageSize, sizeMap, false);
      return { total: sorted.length, items };
    });
    const lines = result.items.map((item) => formatMailLine(item, 'inbox'));
    return {
      kind: 'success',
      text: `收件箱（第 ${page} 页，共 ${result.total} 封）：\n\n${lines.join('\n')}`,
    };
  }

  if (sub === 'search') {
    if (!rest) {
      return { kind: 'error', text: '用法：/mail search <关键词>' };
    }
    const found = store.search({ query: rest, limit: 15 });
    if (found.items.length === 0) {
      return {
        kind: 'success',
        text: `在已索引的 ${found.indexedCount} 封邮件中未找到匹配 “${rest}” 的邮件。可使用工具 mail_search 进行全量增量索引搜索。`,
      };
    }
    const lines = found.items.map((item) => formatMailLine(item, 'inbox'));
    return {
      kind: 'success',
      text: `搜索 “${rest}”（命中 ${found.totalMatches} 封，显示前 ${found.items.length} 封）：\n\n${lines.join('\n')}`,
    };
  }

  if (sub === 'read') {
    if (!rest) {
      return { kind: 'error', text: '用法：/mail read <seq|uid>' };
    }
    const msg = await withPop3(cfg, async (client) => {
      const uidlEntries = await client.uidl();
      let seq = store.findSeqByUid(rest, uidlEntries);
      let uid = rest;
      if (seq === null && /^\d+$/.test(rest)) {
        const hit = uidlEntries.find((e) => e.seq === Number(rest));
        if (hit) {
          seq = hit.seq;
          uid = hit.uid;
        }
      }
      if (seq === null) {
        throw new Error(`未找到邮件：${rest}`);
      }
      const raw = await client.retr(seq);
      const parsed = await parseMessage(raw, { saveAttachments: false, maxBodyChars: 4000 });
      return { seq, uid, ...parsed };
    });

    const attInfo = msg.attachments.length > 0
      ? `\n附件 (${msg.attachments.length})：${msg.attachments.map((a) => `${a.filename} (${a.size}B)`).join(', ')}`
      : '';
    return {
      kind: 'success',
      text: [
        `主题：${msg.subject}`,
        `发件人：${msg.from}`,
        `收件人：${msg.to}`,
        `时间：${msg.date}`,
        `UID：${msg.uid} (#${msg.seq})${attInfo}`,
        '',
        msg.text || '(无正文内容)',
      ].join('\n'),
    };
  }

  if (sub === 'send') {
    const parts = rest.split('|').map((s) => s.trim());
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts.slice(2).join(' | ')) {
      return { kind: 'error', text: '用法：/mail send <收件人> | <主题> | <正文>' };
    }
    const [to, subject, ...bodyParts] = parts;
    const text = bodyParts.join(' | ');
    const res = await sendMail(cfg, { to, subject, text }, deps.smtpTransportFactory);
    return {
      kind: 'success',
      text: `邮件已发送至 ${to}（Message-ID: ${res.messageId || 'ok'}）`,
    };
  }

  return { kind: 'error', text: `未知子命令 "${sub}"。\n\n${helpText(cfg)}` };
}

export function registerMailCommand(ctx, pluginConfig = {}, deps = {}) {
  const registerOn = (commands) => {
    if (!commands || typeof commands.register !== 'function') return;
    const def = {
      name: 'mail',
      description: '显式收发/查看邮件（list | sent | search | read | send | help）',
      input: { hint: '[list|sent|search|read|send|help] ...' },
      handler: async ({ rawInput }) => {
        try {
          return await handleMailSlashCommand(rawInput, pluginConfig, deps);
        } catch (err) {
          return {
            kind: 'error',
            text: err instanceof Error ? err.message : String(err),
          };
        }
      },
    };

    try {
      commands.register(def);
    } catch (err) {
      if (String(err?.message || err).includes('already registered')) {
        try {
          commands.register({ ...def, name: 'dsh-mail' });
        } catch {
          // Ignore if fallback name is also taken
        }
      } else {
        throw err;
      }
    }
  };

  const existing = typeof ctx?.get === 'function' ? ctx.get('commands') : ctx?.commands;
  if (existing) {
    registerOn(existing);
  } else if (typeof ctx?.inject === 'function') {
    ctx.inject(['commands'], (subCtx) => registerOn(subCtx.commands));
  }
}
