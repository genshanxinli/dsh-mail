import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { handleMailSlashCommand, registerMailCommand } from '../lib/commands.js';
import { SentMailStore } from '../lib/sent-store.js';

test('registerMailCommand registers /mail command on ctx.commands with duplicate fallback', () => {
  const registered = [];
  const mockCtx = {
    commands: {
      register(def) {
        if (def.name === 'mail') {
          throw new Error('command "mail" is already registered');
        }
        registered.push(def);
      },
    },
  };
  registerMailCommand(mockCtx, {});
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'dsh-mail');
  assert.equal(typeof registered[0].handler, 'function');
});

test('handleMailSlashCommand supports help, sent, and send subcommands', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-mail-cmd-'));
  try {
    const cfg = {
      email: 'user@example.com',
      password: 'demo-password',
      cacheDir: tmpDir,
    };

    const helpRes = await handleMailSlashCommand('help', cfg, { env: {} });
    assert.equal(helpRes.kind, 'success');
    assert.match(helpRes.text, /\/mail list/);

    const sentCalls = [];
    const smtpTransportFactory = () => ({
      async sendMail(mail) {
        sentCalls.push(mail);
        return { messageId: '<cmd-1@example.com>', accepted: mail.to, rejected: [] };
      },
      close() {},
    });

    const sendRes = await handleMailSlashCommand(
      'send peer@example.com | 测试主题 | 你好，这是斜杠命令发送的正文',
      cfg,
      { env: {}, smtpTransportFactory },
    );
    assert.equal(sendRes.kind, 'success');
    assert.equal(sentCalls.length, 1);
    assert.equal(sentCalls[0].subject, '测试主题');

    const sentListRes = await handleMailSlashCommand('sent 1', cfg, { env: {} });
    assert.equal(sentListRes.kind, 'success');
    assert.match(sentListRes.text, /测试主题/);
    assert.match(sentListRes.text, /peer@example\.com/);

    const badSend = await handleMailSlashCommand('send incomplete', cfg, { env: {} });
    assert.equal(badSend.kind, 'error');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
