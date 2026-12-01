import { basename } from 'node:path';
import nodemailer from 'nodemailer';
import { SentMailStore } from './sent-store.js';

export function normalizeRecipients(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((v) => String(v).trim()).filter(Boolean);
  }
  return String(input)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * Create a nodemailer SMTP transport from resolved mail config.
 */
export function createSmtpTransport(cfg) {
  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpTls,
    auth: {
      user: cfg.email,
      pass: cfg.password,
    },
    connectionTimeout: cfg.timeoutMs,
    greetingTimeout: cfg.timeoutMs,
    socketTimeout: cfg.timeoutMs,
    tls: {
      rejectUnauthorized: cfg.rejectUnauthorized,
    },
  });
}

/**
 * Send an email via SMTP.
 */
export async function sendMail(cfg, options, transportFactory = createSmtpTransport) {
  const to = normalizeRecipients(options.to);
  if (to.length === 0) {
    throw new Error('At least one recipient ("to") is required.');
  }

  const cc = normalizeRecipients(options.cc);
  const bcc = normalizeRecipients(options.bcc);

  const mailOptions = {
    from: cfg.email,
    to,
    ...(cc.length > 0 ? { cc } : {}),
    ...(bcc.length > 0 ? { bcc } : {}),
    subject: options.subject || '(无主题)',
    ...(options.text !== undefined ? { text: String(options.text) } : {}),
    ...(options.html !== undefined ? { html: String(options.html) } : {}),
    ...(options.inReplyTo ? { inReplyTo: options.inReplyTo } : {}),
    ...(options.references && options.references.length > 0 ? { references: options.references } : {}),
    ...(Array.isArray(options.attachments) && options.attachments.length > 0
      ? {
          attachments: options.attachments.map((att) => ({
            path: att.path,
            ...(att.filename ? { filename: att.filename } : {}),
          })),
        }
      : {}),
  };

  if (!mailOptions.text && !mailOptions.html) {
    throw new Error('Either "text" or "html" body is required.');
  }

  const transport = transportFactory(cfg);
  try {
    const info = await transport.sendMail(mailOptions);
    const result = {
      ok: true,
      messageId: info.messageId || '',
      accepted: Array.isArray(info.accepted) ? info.accepted : [],
      rejected: Array.isArray(info.rejected) ? info.rejected : [],
    };
    if (cfg.cacheDir && cfg.email) {
      try {
        const sentStore = new SentMailStore(cfg.cacheDir, cfg.email);
        sentStore.add({
          messageId: result.messageId,
          from: cfg.email,
          to,
          cc,
          bcc,
          subject: mailOptions.subject,
          text: mailOptions.text || '',
          html: mailOptions.html || '',
          inReplyTo: mailOptions.inReplyTo || '',
          attachments: (mailOptions.attachments || []).map((a, idx) => ({
            index: idx,
            filename: a.filename || basename(String(a.path || `attachment-${idx + 1}`)),
            contentType: 'application/octet-stream',
            size: 0,
          })),
        });
      } catch {
        // Non-fatal: sending succeeded even if local sent log write fails
      }
    }
    return result;
  } finally {
    if (typeof transport.close === 'function') {
      transport.close();
    }
  }
}
