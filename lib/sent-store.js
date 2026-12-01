import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SENT_VERSION = 1;
const MAX_SENT_RECORDS = 1000;

export function getSentFilePath(cacheDir, email) {
  const hash = createHash('sha256').update(String(email || 'default').toLowerCase()).digest('hex').slice(0, 16);
  return join(cacheDir, `sent-${hash}.json`);
}

export class SentMailStore {
  constructor(cacheDir, email) {
    this.filePath = getSentFilePath(cacheDir, email);
    this.email = email;
    this.data = this.#load();
  }

  #load() {
    try {
      if (existsSync(this.filePath)) {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
        if (parsed && parsed.version === SENT_VERSION && Array.isArray(parsed.items)) {
          return parsed;
        }
      }
    } catch {
      // Ignore corrupt sent store and start fresh
    }
    return { version: SENT_VERSION, email: this.email, items: [] };
  }

  save() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.data), 'utf8');
    renameSync(tmpPath, this.filePath);
  }

  add(entry) {
    const now = Date.now();
    const record = {
      id: entry.id || `sent-${randomUUID()}`,
      folder: 'sent',
      messageId: entry.messageId || '',
      from: entry.from || this.email || '',
      to: Array.isArray(entry.to) ? entry.to.join(', ') : String(entry.to || ''),
      cc: Array.isArray(entry.cc) ? entry.cc.join(', ') : String(entry.cc || ''),
      bcc: Array.isArray(entry.bcc) ? entry.bcc.join(', ') : String(entry.bcc || ''),
      subject: entry.subject || '(无主题)',
      text: entry.text || '',
      html: entry.html || '',
      inReplyTo: entry.inReplyTo || '',
      date: entry.date || new Date(now).toISOString(),
      timestamp: entry.timestamp || now,
      attachments: Array.isArray(entry.attachments) ? entry.attachments : [],
    };
    this.data.items.unshift(record);
    if (this.data.items.length > MAX_SENT_RECORDS) {
      this.data.items.length = MAX_SENT_RECORDS;
    }
    this.save();
    return record;
  }

  getById(id) {
    return this.data.items.find((item) => item.id === id) || null;
  }

  list(indexedMessages = {}) {
    const seenMsgIds = new Set();
    const combined = [];

    for (const item of this.data.items) {
      if (item.messageId) seenMsgIds.add(item.messageId);
      combined.push(item);
    }

    const selfLower = String(this.email || '').toLowerCase();
    if (selfLower) {
      for (const msg of Object.values(indexedMessages)) {
        if (!msg) continue;
        if (msg.messageId && seenMsgIds.has(msg.messageId)) continue;
        if (String(msg.from || '').toLowerCase().includes(selfLower)) {
          combined.push({ ...msg, folder: 'sent' });
        }
      }
    }

    combined.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return combined;
  }
}
