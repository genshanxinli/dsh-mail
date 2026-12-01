import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import iconv from 'iconv-lite';
import { decodeRfc2047, htmlToText, parseHeaders, parseMessage, stripQuotedReply } from '../lib/mime.js';

test('stripQuotedReply removes Chinese/English quoted history', () => {
  const raw = '好的，已收到。\n\n-----Original Message-----\nFrom: a@example.com\nOld body';
  assert.equal(stripQuotedReply(raw), '好的，已收到。');
  const zh = '同意处理。\n\n发件人: 张三\n发送时间: 2026-12-01\n历史内容';
  assert.equal(stripQuotedReply(zh), '同意处理。');
});

test('decodeRfc2047 decodes UTF-8 and GBK encoded words', () => {
  const utf8B64 = Buffer.from('测试邮件主题', 'utf8').toString('base64');
  const gbkB64 = iconv.encode('网易灵犀企业邮箱', 'gbk').toString('base64');
  assert.equal(decodeRfc2047(`=?UTF-8?B?${utf8B64}?=`), '测试邮件主题');
  assert.equal(decodeRfc2047(`=?GBK?B?${gbkB64}?=`), '网易灵犀企业邮箱');
});

test('htmlToText strips scripts/styles and preserves links and line breaks', () => {
  const html = `
    <html>
      <head><style>body { color: red; }</style></head>
      <body>
        <script>alert(1)</script>
        <p>你好，请查看 <a href="https://example.com/doc">附件说明</a>。</p>
        <div>第二行<br/>第三行 &amp; 完成</div>
      </body>
    </html>
  `;
  const text = htmlToText(html);
  assert.match(text, /你好，请查看 附件说明 \(https:\/\/example\.com\/doc\)/);
  assert.match(text, /第二行\n第三行 & 完成/);
  assert.doesNotMatch(text, /alert\(1\)/);
  assert.doesNotMatch(text, /color: red/);
});

test('parseHeaders decodes GBK RFC2047 headers', async () => {
  const gbkSubj = iconv.encode('关于项目进度的通知', 'gbk').toString('base64');
  const gbkName = iconv.encode('张三', 'gbk').toString('base64');
  const raw = Buffer.from(
    [
      `From: =?GBK?B?${gbkName}?= <zhangsan@example.com>`,
      'To: user@example.com',
      `Subject: =?GBK?B?${gbkSubj}?=`,
      'Date: Mon, 01 Dec 2026 09:00:00 +0800',
      'Message-ID: <msg-1@example.com>',
      '',
    ].join('\r\n'),
    'utf8',
  );
  const headers = await parseHeaders(raw);
  assert.equal(headers.subject, '关于项目进度的通知');
  assert.match(headers.from, /张三/);
  assert.match(headers.from, /zhangsan@example\.com/);
  assert.equal(headers.messageId, '<msg-1@example.com>');
});

test('parseMessage extracts GBK body and safely saves attachments', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-mail-mime-'));
  try {
    const boundary = '----=_Part_12345';
    const gbkBody = iconv.encode('这是GBK编码的邮件正文。', 'gbk').toString('base64');
    const attContent = Buffer.from('hello attachment', 'utf8').toString('base64');
    const raw = Buffer.from(
      [
        'From: sender@example.com',
        'To: user@example.com',
        'Subject: Multipart Test',
        'Date: Mon, 01 Dec 2026 10:00:00 +0800',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        'MIME-Version: 1.0',
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset="gbk"',
        'Content-Transfer-Encoding: base64',
        '',
        gbkBody,
        `--${boundary}`,
        'Content-Type: text/plain; name="../../evil-name.txt"',
        'Content-Disposition: attachment; filename="../../evil-name.txt"',
        'Content-Transfer-Encoding: base64',
        '',
        attContent,
        `--${boundary}--`,
        '',
      ].join('\r\n'),
      'utf8',
    );

    const parsed = await parseMessage(raw, {
      saveAttachments: true,
      attachmentDir: tmpDir,
    });
    assert.equal(parsed.text, '这是GBK编码的邮件正文。');
    assert.equal(parsed.attachments.length, 1);
    assert.equal(parsed.attachments[0].filename, 'evil-name.txt');
    assert.ok(parsed.attachments[0].savedPath.startsWith(tmpDir));
    assert.ok(existsSync(parsed.attachments[0].savedPath));
    assert.equal(readFileSync(parsed.attachments[0].savedPath, 'utf8'), 'hello attachment');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
