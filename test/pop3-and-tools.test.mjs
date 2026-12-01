import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import iconv from 'iconv-lite';
import * as plugin from '../lib/index.js';
import { Pop3Client } from '../lib/pop3.js';

function startMockPop3Server(messages) {
  const commandsSeen = [];
  const server = net.createServer((socket) => {
    socket.write('+OK Mock POP3 ready\r\n');
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        commandsSeen.push(line);
        const [cmd, arg1] = line.trim().split(/\s+/);
        const upper = (cmd || '').toUpperCase();

        if (upper === 'USER' || upper === 'PASS') {
          socket.write('+OK\r\n');
        } else if (upper === 'STAT') {
          const totalBytes = messages.reduce((acc, m) => acc + m.raw.length, 0);
          socket.write(`+OK ${messages.length} ${totalBytes}\r\n`);
        } else if (upper === 'UIDL') {
          socket.write('+OK\r\n');
          messages.forEach((m, i) => socket.write(`${i + 1} ${m.uid}\r\n`));
          socket.write('.\r\n');
        } else if (upper === 'LIST') {
          socket.write('+OK\r\n');
          messages.forEach((m, i) => socket.write(`${i + 1} ${m.raw.length}\r\n`));
          socket.write('.\r\n');
        } else if (upper === 'TOP') {
          const seq = Number(arg1);
          const msg = messages[seq - 1];
          if (!msg) {
            socket.write('-ERR no such message\r\n');
          } else {
            const headerEnd = msg.raw.indexOf(Buffer.from('\r\n\r\n'));
            const headers = headerEnd >= 0 ? msg.raw.subarray(0, headerEnd + 2) : msg.raw;
            socket.write('+OK\r\n');
            socket.write(headers);
            socket.write('\r\n.\r\n');
          }
        } else if (upper === 'RETR') {
          const seq = Number(arg1);
          const msg = messages[seq - 1];
          if (!msg) {
            socket.write('-ERR no such message\r\n');
          } else {
            socket.write('+OK\r\n');
            // Dot-stuff lines starting with "."
            const stuffed = msg.raw.toString('binary').replace(/(^|\r\n)\./g, '$1..');
            socket.write(Buffer.from(stuffed, 'binary'));
            socket.write('\r\n.\r\n');
          }
        } else if (upper === 'QUIT') {
          socket.write('+OK bye\r\n');
          socket.end();
        } else {
          socket.write(`-ERR unsupported ${upper}\r\n`);
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        commandsSeen,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('DSH plugin contract: named exports only, no default export, registers 5 tools', () => {
  assert.equal(plugin.name, 'dsh-mail');
  assert.deepEqual(plugin.inject, ['tools']);
  assert.equal(typeof plugin.Config, 'function');
  assert.equal(typeof plugin.apply, 'function');
  assert.equal('default' in plugin, false);

  const registered = [];
  const mockCtx = {
    tools: {
      register(def) {
        registered.push(def);
      },
    },
  };
  plugin.apply(mockCtx, {});
  assert.deepEqual(
    registered.map((t) => t.name),
    ['mail_list', 'mail_search', 'mail_read', 'mail_send', 'mail_reply'],
  );
});

test('Pop3Client blocks DELE command strictly', async () => {
  const client = new Pop3Client({ host: '127.0.0.1', port: 110, tls: false });
  await assert.rejects(() => client.command('DELE 1'), /strictly forbidden/i);
  await assert.rejects(() => client.command('dele 42'), /strictly forbidden/i);
});

test('End-to-end tool flow with mock POP3 server and mock SMTP transport', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-mail-e2e-'));
  const subj2 = iconv.encode('报销审批通知', 'gbk').toString('base64');
  const messages = [
    {
      uid: 'uid-001',
      raw: Buffer.from(
        [
          'From: Alice <alice@example.com>',
          'To: user@example.com',
          'Subject: Weekly Report',
          'Date: Sun, 30 Nov 2026 08:00:00 +0800',
          'Message-ID: <msg-001@example.com>',
          '',
          'Hello, this is week 1 report.',
          '.dot-stuffed-line',
        ].join('\r\n'),
        'utf8',
      ),
    },
    {
      uid: 'uid-002',
      raw: Buffer.from(
        [
          'From: Bob <bob@example.com>',
          'To: user@example.com',
          `Subject: =?GBK?B?${subj2}?=`,
          'Date: Mon, 01 Dec 2026 09:30:00 +0800',
          'Message-ID: <msg-002@example.com>',
          'Content-Type: text/html; charset="utf-8"',
          '',
          '<p>请审批本月报销单。</p>',
        ].join('\r\n'),
        'utf8',
      ),
    },
  ];

  const mockServer = await startMockPop3Server(messages);
  const sentMails = [];
  const smtpTransportFactory = () => ({
    async sendMail(mail) {
      sentMails.push(mail);
      return {
        messageId: `<sent-${sentMails.length}@example.com>`,
        accepted: mail.to,
        rejected: [],
      };
    },
    close() {},
  });

  try {
    const tools = plugin.createMailTools(
      {
        email: 'user@example.com',
        password: 'test-auth-code',
        pop3Host: '127.0.0.1',
        pop3Port: mockServer.port,
        pop3Tls: false,
        cacheDir: tmpDir,
        attachmentDir: join(tmpDir, 'att'),
      },
      { smtpTransportFactory },
    );

    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

    // 1. mail_list (page 1, pageSize 1 -> newest uid-002)
    const list1 = JSON.parse(await byName.mail_list.execute({ page: 1, pageSize: 1 }));
    assert.equal(list1.total, 2);
    assert.equal(list1.totalPages, 2);
    assert.equal(list1.items.length, 1);
    assert.equal(list1.items[0].uid, 'uid-002');
    assert.equal(list1.items[0].subject, '报销审批通知');

    // Second mail_list on same page should hit cache (no extra TOP command)
    const topCountBefore = mockServer.commandsSeen.filter((c) => c.startsWith('TOP')).length;
    await byName.mail_list.execute({ page: 1, pageSize: 1 });
    const topCountAfter = mockServer.commandsSeen.filter((c) => c.startsWith('TOP')).length;
    assert.equal(topCountAfter, topCountBefore);

    // 2. mail_search (syncs remaining uid-001 and finds by keyword)
    const searchRes = JSON.parse(await byName.mail_search.execute({ query: 'Weekly' }));
    assert.equal(searchRes.totalMatches, 1);
    assert.equal(searchRes.items[0].uid, 'uid-001');

    // 3. mail_read (reads uid-001 including dot-unstuffed line, and uid-002 HTML->text)
    const read1 = JSON.parse(await byName.mail_read.execute({ uid: 'uid-001' }));
    assert.match(read1.text, /\.dot-stuffed-line/);

    const read2 = JSON.parse(await byName.mail_read.execute({ seq: 2 }));
    assert.equal(read2.text, '请审批本月报销单。');

    // 4. mail_send
    const sendRes = JSON.parse(
      await byName.mail_send.execute({
        to: 'user@example.com',
        subject: 'Self Test',
        text: 'Hello self',
      }),
    );
    assert.equal(sendRes.ok, true);
    assert.equal(sentMails[0].from, 'user@example.com');
    assert.deepEqual(sentMails[0].to, ['user@example.com']);

    // 5. mail_reply
    const replyRes = JSON.parse(
      await byName.mail_reply.execute({
        uid: 'uid-002',
        text: '已审批通过',
      }),
    );
    assert.equal(replyRes.ok, true);
    assert.equal(replyRes.subject, 'Re: 报销审批通知');
    assert.equal(replyRes.inReplyTo, '<msg-002@example.com>');
    assert.deepEqual(sentMails[1].to, ['bob@example.com']);

    // Verify DELE was never sent to mock POP3 server
    assert.equal(
      mockServer.commandsSeen.some((c) => c.toUpperCase().startsWith('DELE')),
      false,
    );
  } finally {
    await mockServer.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
