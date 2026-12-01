import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import iconv from 'iconv-lite';
import { simpleParser } from 'mailparser';

/**
 * Decode RFC 2047 encoded words (=?charset?B|Q?text?=) if any remain undecoded,
 * supporting GBK/GB2312/GB18030/UTF-8/Big5 via iconv-lite.
 */
export function decodeRfc2047(value) {
  if (typeof value !== 'string' || !value.includes('=?')) return value || '';
  return value.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (full, charset, encoding, payload) => {
    try {
      let buf;
      if (encoding.toUpperCase() === 'B') {
        buf = Buffer.from(payload, 'base64');
      } else {
        const qp = payload.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16)),
        );
        buf = Buffer.from(qp, 'binary');
      }
      const normCharset = charset.trim().toLowerCase();
      if (iconv.encodingExists(normCharset)) {
        return iconv.decode(buf, normCharset);
      }
      return buf.toString('utf8');
    } catch {
      return full;
    }
  });
}

function decodeRawHeaderFallback(rawBuffer) {
  // If raw headers contain non-ASCII bytes without RFC 2047, try UTF-8 then GBK.
  const utf8 = rawBuffer.toString('utf8');
  if (!utf8.includes('\uFFFD')) return rawBuffer;
  const gbkText = iconv.decode(rawBuffer, 'gbk');
  return Buffer.from(gbkText, 'utf8');
}

export function formatAddresses(addressObj) {
  if (!addressObj) return '';
  if (Array.isArray(addressObj)) {
    return addressObj.map((a) => formatAddresses(a)).filter(Boolean).join(', ');
  }
  if (typeof addressObj.text === 'string' && addressObj.text.trim()) {
    return decodeRfc2047(addressObj.text.trim());
  }
  if (Array.isArray(addressObj.value)) {
    return addressObj.value
      .map((entry) => {
        const name = entry.name ? decodeRfc2047(entry.name.trim()) : '';
        const addr = entry.address || '';
        if (name && addr) return `${name} <${addr}>`;
        return addr || name;
      })
      .filter(Boolean)
      .join(', ');
  }
  return '';
}

export function extractAddressList(addressObj) {
  if (!addressObj) return [];
  const items = Array.isArray(addressObj) ? addressObj : [addressObj];
  const out = [];
  for (const item of items) {
    if (Array.isArray(item?.value)) {
      for (const entry of item.value) {
        if (entry?.address) out.push(entry.address.trim());
      }
    }
  }
  return out;
}

const HTML_ENTITIES = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

/**
 * Lightweight HTML to readable plain text converter.
 */
export function htmlToText(html) {
  if (typeof html !== 'string' || !html.trim()) return '';
  let text = html;
  text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    const cleanLabel = label.replace(/<[^>]+>/g, '').trim();
    if (!cleanLabel || cleanLabel === href) return href;
    return `${cleanLabel} (${href})`;
  });
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, '\n');
  text = text.replace(/<(li)\b[^>]*>/gi, '- ');
  text = text.replace(/<\/(td|th)>/gi, '\t');
  text = text.replace(/<[^>]+>/g, '');
  text = text.replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/g, (m) => HTML_ENTITIES[m] ?? m);
  text = text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
  text = text.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
  text = text.replace(/[ \t]+\n/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

/**
 * Parse headers from a POP3 `TOP <seq> 0` buffer.
 */
export async function parseHeaders(rawHeaderBuffer) {
  const normalized = decodeRawHeaderFallback(rawHeaderBuffer);
  const parsed = await simpleParser(normalized, { skipHtmlToText: true, skipTextToHtml: true });
  const dateObj = parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime())
    ? parsed.date
    : null;

  return {
    subject: decodeRfc2047(parsed.subject || '(无主题)'),
    from: formatAddresses(parsed.from),
    to: formatAddresses(parsed.to),
    date: dateObj ? dateObj.toISOString() : '',
    timestamp: dateObj ? dateObj.getTime() : 0,
    messageId: parsed.messageId || '',
  };
}

function sanitizeFilename(name, index) {
  const raw = decodeRfc2047(typeof name === 'string' ? name : '').trim();
  const base = basename(raw || `attachment-${index + 1}`);
  const clean = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/^\.+/, '');
  return clean || `attachment-${index + 1}`;
}

/**
 * Strip common quoted reply chains (Outlook/Lingxi/Gmail/RFC > quotes) to save tokens.
 */
export function stripQuotedReply(text) {
  if (typeof text !== 'string' || !text) return '';
  const markers = [
    /\r?\n-{2,}\s*Original Message\s*-{2,}[\s\S]*$/i,
    /\r?\n-{2,}\s*原始邮件\s*-{2,}[\s\S]*$/,
    /\r?\n发件人[:：]\s*.+\r?\n发送时间[:：][\s\S]*$/,
    /\r?\nOn .+ wrote:\r?\n[\s\S]*$/i,
    /\r?\n在 .+ 写道[:：]\r?\n[\s\S]*$/,
  ];
  let out = text;
  for (const re of markers) {
    out = out.replace(re, '');
  }
  const lines = out.split(/\r?\n/);
  while (lines.length > 0 && /^\s*>/.test(lines[lines.length - 1])) {
    lines.pop();
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Parse a complete RFC 822 message buffer into text, metadata, and attachments.
 */
export async function parseMessage(rawBuffer, options = {}) {
  const parsed = await simpleParser(rawBuffer);
  const dateObj = parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime())
    ? parsed.date
    : null;

  const plainText = typeof parsed.text === 'string' ? parsed.text.trim() : '';
  const htmlRaw = typeof parsed.html === 'string' ? parsed.html : '';
  const htmlConverted = htmlRaw ? htmlToText(htmlRaw) : '';
  let bodyText = plainText || htmlConverted || '';
  if (options.stripQuoted) {
    const stripped = stripQuotedReply(bodyText);
    if (stripped) bodyText = stripped;
  }

  const maxBodyChars = options.maxBodyChars ?? 20_000;
  const truncated = bodyText.length > maxBodyChars;
  const finalBody = truncated ? `${bodyText.slice(0, maxBodyChars)}\n\n...[truncated ${bodyText.length - maxBodyChars} chars]` : bodyText;

  const attachments = [];
  if (Array.isArray(parsed.attachments)) {
    let targetDir = null;
    if (options.saveAttachments && options.attachmentDir && parsed.attachments.length > 0) {
      targetDir = options.attachmentDir;
      mkdirSync(targetDir, { recursive: true });
    }

    parsed.attachments.forEach((att, idx) => {
      const filename = sanitizeFilename(att.filename, idx);
      const item = {
        index: idx,
        filename,
        contentType: att.contentType || 'application/octet-stream',
        size: att.size ?? (att.content ? att.content.length : 0),
      };
      if (targetDir && att.content) {
        const outPath = join(targetDir, filename);
        writeFileSync(outPath, att.content);
        item.savedPath = outPath;
      }
      attachments.push(item);
    });
  }

  return {
    messageId: parsed.messageId || '',
    inReplyTo: parsed.inReplyTo || '',
    references: Array.isArray(parsed.references)
      ? parsed.references
      : parsed.references
        ? [parsed.references]
        : [],
    subject: decodeRfc2047(parsed.subject || '(无主题)'),
    from: formatAddresses(parsed.from),
    fromAddresses: extractAddressList(parsed.from),
    to: formatAddresses(parsed.to),
    toAddresses: extractAddressList(parsed.to),
    cc: formatAddresses(parsed.cc),
    ccAddresses: extractAddressList(parsed.cc),
    date: dateObj ? dateObj.toISOString() : '',
    timestamp: dateObj ? dateObj.getTime() : 0,
    text: finalBody,
    usedHtmlFallback: !plainText && Boolean(htmlConverted),
    truncated,
    attachments,
  };
}
