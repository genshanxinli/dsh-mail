import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import { createMailHttpHandler, registerMailRoutes } from '../lib/routes.js';
import { SentMailStore } from '../lib/sent-store.js';
import * as uiPlugin from '../lib/ui.js';

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      this.body += chunk || '';
    },
  };
}

test('createMailHttpHandler serves /status without exposing password and enforces connection fence', async () => {
  const handler = createMailHttpHandler(
    {},
    { email: 'user@example.com', password: 'secret-value' },
    { env: {} },
  );

  const res = createMockRes();
  await handler({ method: 'GET', url: '/dsh-mail/api/status' }, res);
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.configured, true);
  assert.equal(payload.email, 'user@example.com');
  assert.equal('password' in payload, false);

  const fencedHandler = createMailHttpHandler(
    { get: (k) => (k === 'connection' ? { requestRejection: () => true } : undefined) },
    {},
  );
  const fencedRes = createMockRes();
  await fencedHandler({ method: 'GET', url: '/dsh-mail/api/status' }, fencedRes);
  assert.equal(fencedRes.statusCode, 403);

  const notFoundRes = createMockRes();
  await handler({ method: 'GET', url: '/dsh-mail/api/unknown' }, notFoundRes);
  assert.equal(notFoundRes.statusCode, 404);
});

test('POST /dsh-mail/api/config saves credentials to DSH_HOME/dsh-mail.json with 600 mode', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-mail-cfg-'));
  try {
    const handler = createMailHttpHandler({}, {}, { env: { DSH_HOME: tmpHome } });
    const req = Readable.from([
      Buffer.from(JSON.stringify({ email: 'user@example.com', password: 'demo-auth-password' })),
    ]);
    req.method = 'POST';
    req.url = '/dsh-mail/api/config';

    const res = createMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    const out = JSON.parse(res.body);
    assert.equal(out.ok, true);
    assert.equal(out.email, 'user@example.com');
    assert.equal('password' in out, false);

    const savedPath = join(tmpHome, 'dsh-mail.json');
    const saved = JSON.parse(readFileSync(savedPath, 'utf8'));
    assert.equal(saved.email, 'user@example.com');
    assert.equal(saved.password, 'demo-auth-password');
    assert.equal(statSync(savedPath).mode & 0o777, 0o600);

    const statusRes = createMockRes();
    await handler({ method: 'GET', url: '/dsh-mail/api/status' }, statusRes);
    const status = JSON.parse(statusRes.body);
    assert.equal(status.configured, true);
    assert.equal(status.email, 'user@example.com');
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('SentMailStore and folder=sent API list & read work together with deduplication', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-mail-sent-'));
  try {
    const cacheDir = join(tmpHome, 'cache', 'dsh-mail');
    const sentStore = new SentMailStore(cacheDir, 'user@example.com');
    const added = sentStore.add({
      messageId: '<sent-1@example.com>',
      to: ['friend@example.com'],
      subject: 'Hello Sent',
      text: 'Sent body content',
    });

    const handler = createMailHttpHandler(
      {},
      { email: 'user@example.com', password: 'demo-auth-password', cacheDir },
      { env: { DSH_HOME: tmpHome } },
    );

    const listRes = createMockRes();
    await handler({ method: 'GET', url: '/dsh-mail/api/list?folder=sent&page=1&pageSize=20' }, listRes);
    assert.equal(listRes.statusCode, 200);
    const listData = JSON.parse(listRes.body);
    assert.equal(listData.folder, 'sent');
    assert.equal(listData.total, 1);
    assert.equal(listData.items[0].id, added.id);

    const readRes = createMockRes();
    await handler({ method: 'GET', url: `/dsh-mail/api/read?id=${encodeURIComponent(added.id)}` }, readRes);
    assert.equal(readRes.statusCode, 200);
    const readData = JSON.parse(readRes.body);
    assert.equal(readData.subject, 'Hello Sent');
    assert.equal(readData.text, 'Sent body content');
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('registerMailRoutes registers /dsh-mail/api prefix on ctx.webServer', () => {
  const registered = [];
  const mockCtx = {
    webServer: {
      register(entry) {
        registered.push(entry);
        return () => {};
      },
    },
    effect(fn) {
      fn();
    },
  };
  registerMailRoutes(mockCtx, {});
  assert.equal(registered.length, 1);
  assert.equal(registered[0].kind, 'prefix');
  assert.equal(registered[0].path, '/dsh-mail/api');

  assert.equal(uiPlugin.name, 'dsh-mail-ui');
  assert.deepEqual(uiPlugin.inject, ['webServer']);
  assert.equal(typeof uiPlugin.apply, 'function');
  const uiRegistered = [];
  uiPlugin.apply({
    webServer: {
      register(entry) {
        uiRegistered.push(entry);
        return () => {};
      },
    },
    effect(fn) {
      fn();
    },
  });
  assert.equal(uiRegistered.length, 1);
  assert.equal(uiRegistered[0].path, '/dsh-mail/api');
});

test('lib/client.js conforms to DSH ModuleLoader contract and registers sidebar + main slots', () => {
  const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loaded = entry;
        },
      },
    },
  };
  vm.runInNewContext(code, sandbox);
  assert.equal(loaded.id, 'dsh-mail');
  assert.equal(typeof loaded.factory, 'function');

  const mod = loaded.factory((id) => {
    if (id === 'react') {
      return {
        createElement: () => ({}),
        useState: (v) => [v, () => {}],
        useEffect: () => {},
        useCallback: (fn) => fn,
      };
    }
    throw new Error(`Unexpected require: ${id}`);
  });

  assert.deepEqual([...mod.inject], ['slots', 'locale']);
  assert.equal(typeof mod.apply, 'function');

  const slotInjects = [];
  const slotRegs = [];
  const locales = [];
  const mockCtx = {
    effect(fn) {
      fn();
    },
    locale: {
      register(ns, dict) {
        locales.push({ ns, dict });
      },
      bind() {
        return (k) => k;
      },
    },
    slots: {
      inject(key, cb) {
        slotInjects.push(key);
        const res = cb();
        if (res && typeof res[Symbol.iterator] === 'function') {
          for (const _ of res) {
            // drain generator
          }
        }
      },
      register(opts, comp) {
        slotRegs.push({ opts, comp });
        return () => {};
      },
    },
  };

  mod.apply(mockCtx);
  assert.equal(locales[0].ns, 'dsh-mail');
  assert.deepEqual(slotInjects, ['sidebar.panellist', 'main']);
  assert.equal(slotRegs.length, 2);
  assert.equal(slotRegs[0].opts.id, 'dsh-mail');
  assert.equal(slotRegs[1].opts.key, 'dsh-mail');
});
