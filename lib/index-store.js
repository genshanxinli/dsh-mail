import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseHeaders } from './mime.js';

const INDEX_VERSION = 1;

export function getIndexFilePath(cacheDir, email) {
  const hash = createHash('sha256').update(String(email || 'default').toLowerCase()).digest('hex').slice(0, 16);
  return join(cacheDir, `index-${hash}.json`);
}

export class MailIndexStore {
  constructor(cacheDir, email) {
    this.filePath = getIndexFilePath(cacheDir, email);
    this.email = email;
    this.data = this.#load();
  }

  #load() {
    try {
      if (existsSync(this.filePath)) {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
        if (parsed && parsed.version === INDEX_VERSION && parsed.messages && typeof parsed.messages === 'object') {
          return parsed;
        }
      }
    } catch {
      // Rebuild cleanly on corrupt cache
    }
    return {
      version: INDEX_VERSION,
      email: this.email,
      updatedAt: '',
      messages: {},
    };
  }

  save() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    this.data.updatedAt = new Date().toISOString();
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.data), 'utf8');
    renameSync(tmpPath, this.filePath);
  }

  /**
   * Reconcile server UIDL + LIST with local cache, returning sorted entries (newest seq first).
   */
  reconcile(uidlEntries, sizeMap = new Map()) {
    const liveUids = new Set();
    for (const { seq, uid } of uidlEntries) {
      liveUids.add(uid);
      const existing = this.data.messages[uid];
      if (existing) {
        existing.seq = seq;
        if (sizeMap.has(seq)) existing.size = sizeMap.get(seq);
      }
    }
    for (const cachedUid of Object.keys(this.data.messages)) {
      if (!liveUids.has(cachedUid)) {
        delete this.data.messages[cachedUid];
      }
    }
    return [...uidlEntries].sort((a, b) => b.seq - a.seq);
  }

  getByUid(uid) {
    return this.data.messages[uid] || null;
  }

  findSeqByUid(uid, uidlEntries) {
    const hit = uidlEntries.find((e) => e.uid === uid);
    return hit ? hit.seq : null;
  }

  /**
   * Fetch headers for a specific slice of sorted UIDL entries (for paginated mail_list).
   */
  async syncSlice(client, sortedEntries, offset, limit, sizeMap = new Map(), forceRefresh = false) {
    const slice = sortedEntries.slice(offset, offset + limit);
    let dirty = false;

    for (const { seq, uid } of slice) {
      if (!forceRefresh && this.data.messages[uid]) {
        continue;
      }
      const rawHeaders = await client.top(seq, 0);
      const parsed = await parseHeaders(rawHeaders);
      this.data.messages[uid] = {
        uid,
        seq,
        size: sizeMap.get(seq) ?? 0,
        ...parsed,
      };
      dirty = true;
    }

    if (dirty) {
      this.save();
    }

    return slice.map(({ uid }) => this.data.messages[uid]);
  }

  /**
   * Incrementally sync missing headers (newest first) for mail_search.
   */
  async syncMissing(client, sortedEntries, sizeMap = new Map(), options = {}) {
    const maxFetch = options.maxFetch ?? sortedEntries.length;
    const batchSaveSize = options.batchSaveSize ?? 100;
    let fetched = 0;

    for (const { seq, uid } of sortedEntries) {
      if (fetched >= maxFetch) break;
      if (this.data.messages[uid]) continue;

      const rawHeaders = await client.top(seq, 0);
      const parsed = await parseHeaders(rawHeaders);
      this.data.messages[uid] = {
        uid,
        seq,
        size: sizeMap.get(seq) ?? 0,
        ...parsed,
      };
      fetched += 1;
      if (fetched % batchSaveSize === 0) {
        this.save();
      }
    }

    if (fetched > 0) {
      this.save();
    }
    return { fetched, totalIndexed: Object.keys(this.data.messages).length };
  }

  /**
   * Search cached messages by keyword, sender, subject, and date range.
   */
  search(criteria = {}) {
    const query = typeof criteria.query === 'string' ? criteria.query.trim().toLowerCase() : '';
    const fromFilter = typeof criteria.from === 'string' ? criteria.from.trim().toLowerCase() : '';
    const subjectFilter = typeof criteria.subject === 'string' ? criteria.subject.trim().toLowerCase() : '';
    const sinceMs = criteria.since ? Date.parse(criteria.since) : NaN;
    const untilMs = criteria.until ? Date.parse(criteria.until) : NaN;
    const limit = Math.min(Math.max(1, Number(criteria.limit) || 20), 200);

    const all = Object.values(this.data.messages).sort((a, b) => (b.seq || 0) - (a.seq || 0));
    const matches = [];

    for (const msg of all) {
      if (fromFilter && !String(msg.from || '').toLowerCase().includes(fromFilter)) continue;
      if (subjectFilter && !String(msg.subject || '').toLowerCase().includes(subjectFilter)) continue;
      if (query) {
        const hay = `${msg.subject || ''}\n${msg.from || ''}\n${msg.to || ''}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      if (!Number.isNaN(sinceMs) && (msg.timestamp || 0) < sinceMs) continue;
      if (!Number.isNaN(untilMs)) {
        // If until is a date-only string YYYY-MM-DD, include the whole day
        const effectiveUntil = /^\d{4}-\d{2}-\d{2}$/.test(String(criteria.until).trim())
          ? untilMs + 86_400_000 - 1
          : untilMs;
        if ((msg.timestamp || 0) > effectiveUntil) continue;
      }
      matches.push(msg);
    }

    return {
      totalMatches: matches.length,
      indexedCount: all.length,
      items: matches.slice(0, limit),
    };
  }
}
