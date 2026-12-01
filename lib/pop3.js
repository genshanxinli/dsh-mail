import net from 'node:net';
import tls from 'node:tls';

const CRLF = Buffer.from('\r\n');
const MULTILINE_END = Buffer.from('\r\n.\r\n');

/**
 * Unstuff POP3 dot-stuffed lines (".." at start of line -> ".").
 */
export function unstuffPop3Lines(rawBuffer) {
  const text = rawBuffer.toString('binary');
  // Replace leading .. on any line (after \n or at index 0)
  const unstuffed = text.replace(/(^|\r?\n)\.\./g, '$1.');
  return Buffer.from(unstuffed, 'binary');
}

/**
 * Strict read-only POP3 client (TLS or plain TCP for local tests).
 * Explicitly blocks DELE commands so server mail is never deleted.
 */
export class Pop3Client {
  constructor(options) {
    this.host = options.host;
    this.port = options.port ?? 995;
    this.tls = options.tls !== false;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.rejectUnauthorized = options.rejectUnauthorized !== false;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.connected = false;
    this.pending = null;
    this.queue = Promise.resolve();
  }

  async connect() {
    if (this.connected) return;

    await new Promise((resolve, reject) => {
      let settled = false;
      const onError = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(err);
        }
      };

      const socket = this.tls
        ? tls.connect({
            host: this.host,
            port: this.port,
            servername: this.host,
            rejectUnauthorized: this.rejectUnauthorized,
          })
        : net.createConnection({
            host: this.host,
            port: this.port,
          });

      this.socket = socket;
      socket.setTimeout(this.timeoutMs);

      socket.on('timeout', () => {
        const err = new Error(`POP3 socket timeout after ${this.timeoutMs}ms`);
        socket.destroy(err);
      });

      socket.on('error', onError);

      socket.on('close', () => {
        this.connected = false;
        if (!settled) {
          settled = true;
          reject(new Error('POP3 connection closed before greeting'));
        } else if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(new Error('POP3 connection closed unexpectedly'));
        }
      });

      socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.#drain();
      });

      this.pending = {
        multiline: false,
        resolve: (line) => {
          settled = true;
          this.connected = true;
          resolve(line);
        },
        reject: (err) => {
          settled = true;
          reject(err);
        },
      };
    });
  }

  #drain() {
    const p = this.pending;
    if (!p) return;

    const firstLineEnd = this.buffer.indexOf(CRLF);
    if (firstLineEnd === -1) return;

    const statusLine = this.buffer.subarray(0, firstLineEnd).toString('utf8');

    if (statusLine.startsWith('-ERR')) {
      this.buffer = this.buffer.subarray(firstLineEnd + 2);
      this.pending = null;
      p.reject(new Error(`POP3 error: ${statusLine}`));
      return;
    }

    if (!statusLine.startsWith('+OK')) {
      this.buffer = this.buffer.subarray(firstLineEnd + 2);
      this.pending = null;
      p.reject(new Error(`Unexpected POP3 response: ${statusLine}`));
      return;
    }

    if (!p.multiline) {
      this.buffer = this.buffer.subarray(firstLineEnd + 2);
      this.pending = null;
      p.resolve(statusLine);
      return;
    }

    // Multiline: check for empty body ".\r\n" right after status line
    const afterStatus = firstLineEnd + 2;
    if (
      this.buffer.length >= afterStatus + 3 &&
      this.buffer.subarray(afterStatus, afterStatus + 3).equals(Buffer.from('.\r\n'))
    ) {
      this.buffer = this.buffer.subarray(afterStatus + 3);
      this.pending = null;
      p.resolve({ statusLine, body: Buffer.alloc(0) });
      return;
    }

    const endIdx = this.buffer.indexOf(MULTILINE_END, firstLineEnd);
    if (endIdx === -1) return;

    const rawBody = this.buffer.subarray(afterStatus, endIdx);
    this.buffer = this.buffer.subarray(endIdx + MULTILINE_END.length);
    this.pending = null;
    p.resolve({ statusLine, body: unstuffPop3Lines(rawBody) });
  }

  command(cmd, { multiline = false } = {}) {
    const verb = String(cmd).trim().split(/\s+/)[0].toUpperCase();
    if (verb === 'DELE') {
      return Promise.reject(new Error('POP3 DELE command is strictly forbidden by dsh-mail safety policy'));
    }

    const run = () =>
      new Promise((resolve, reject) => {
        if (!this.socket || !this.connected) {
          reject(new Error('POP3 client is not connected'));
          return;
        }
        this.pending = { multiline, resolve, reject };
        this.socket.write(`${cmd}\r\n`, 'utf8', (err) => {
          if (err && this.pending) {
            const p = this.pending;
            this.pending = null;
            p.reject(err);
          }
        });
      });

    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  async login(user, pass) {
    await this.command(`USER ${user}`);
    await this.command(`PASS ${pass}`);
  }

  async stat() {
    const line = await this.command('STAT');
    const match = /^\+OK\s+(\d+)\s+(\d+)/i.exec(line);
    if (!match) {
      throw new Error(`Invalid STAT response: ${line}`);
    }
    return {
      count: Number(match[1]),
      size: Number(match[2]),
    };
  }

  async uidl() {
    const { body } = await this.command('UIDL', { multiline: true });
    const lines = body.toString('utf8').split(/\r?\n/).filter(Boolean);
    const entries = [];
    for (const line of lines) {
      const match = /^(\d+)\s+(\S+)/.exec(line.trim());
      if (match) {
        entries.push({ seq: Number(match[1]), uid: match[2] });
      }
    }
    return entries;
  }

  async list() {
    const { body } = await this.command('LIST', { multiline: true });
    const map = new Map();
    const lines = body.toString('utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      const match = /^(\d+)\s+(\d+)/.exec(line.trim());
      if (match) {
        map.set(Number(match[1]), Number(match[2]));
      }
    }
    return map;
  }

  async top(seq, lines = 0) {
    const { body } = await this.command(`TOP ${seq} ${lines}`, { multiline: true });
    return body;
  }

  async retr(seq) {
    const { body } = await this.command(`RETR ${seq}`, { multiline: true });
    return body;
  }

  async quit() {
    if (!this.socket || !this.connected) return;
    try {
      await this.command('QUIT');
    } catch {
      // Ignore errors on QUIT
    } finally {
      this.close();
    }
  }

  close() {
    this.connected = false;
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}

/**
 * Helper to open, authenticate, run an async callback, and cleanly QUIT.
 */
export async function withPop3(cfg, fn) {
  const client = new Pop3Client({
    host: cfg.pop3Host,
    port: cfg.pop3Port,
    tls: cfg.pop3Tls,
    timeoutMs: cfg.timeoutMs,
    rejectUnauthorized: cfg.rejectUnauthorized,
  });
  await client.connect();
  try {
    await client.login(cfg.email, cfg.password);
    return await fn(client);
  } finally {
    await client.quit();
  }
}
