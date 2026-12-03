// The jail's bootstrap (sandbox.mjs → sandbox.html) against fake windows, the chunk hashes baked into
// the entry, and the loader's integrity and allowlist options. Browser behavior: e2e/isolation.spec.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bootstrap, chunkIntegrity, sandboxCsp } from './sandbox.mjs';
import { INTEGRITY } from './integrity.mjs';
import { loadProgram } from './loader.mjs';
import { expected } from '../../scripts/lib/integrity.mjs';

/** A fake window: records what the bootstrap does, in order. */
function fakeWin({ origin = 'null', framed = true } = {}) {
  const log = [];
  const listeners = [];
  const parent = { postMessage: (m, o, t) => log.push(['parent.postMessage', m, o, t]) };
  const win = {
    origin,
    log,
    listeners,
    document: {
      createElement: (tag) => ({ tag }),
      head: { append: (el) => log.push(['head.append', el.tag, el.httpEquiv, el.content]) },
    },
    addEventListener: (type, f) => {
      log.push(['addEventListener', type]);
      listeners.push(f);
    },
    removeEventListener: (type, f) => {
      log.push(['removeEventListener', type]);
      const i = listeners.indexOf(f);
      if (i >= 0) listeners.splice(i, 1);
    },
    Blob: class {
      constructor(parts) {
        this.text = parts.join('');
      }
    },
    URL: { createObjectURL: (b) => `blob:null/${b.text.length}` },
    Worker: class {
      constructor(url) {
        log.push(['new Worker', url]);
      }

      postMessage(m, t) {
        log.push(['worker.postMessage', m, t]);
      }
    },
  };
  win.parent = framed ? parent : win;
  win.send = (data, source = win.parent) => [...listeners].forEach((f) => f({ data, source }));
  return win;
}
const port = (n) => ({ port: n });
const init = () => ({ control: port(1), output: port(2), inputs: [port(3), port(4)], program: {} });
const msg = (o = {}) => ({ t: 'init', net: [], workerSource: 'self.x = 1;', init: init(), ...o });
const did = (win, what) => win.log.filter((l) => l[0] === what);

test('unsandboxed (a real origin): runs nothing, says nothing, listens to nothing', () => {
  for (const origin of ['https://deployer.example', 'http://127.0.0.1:4317', undefined, '']) {
    const win = fakeWin();
    win.origin = origin;
    bootstrap(win);
    assert.deepEqual(win.log, [], String(origin));
  }
});

test('not framed (opened with window.open, or top level): runs nothing', () => {
  const win = fakeWin({ framed: false });
  bootstrap(win);
  assert.deepEqual(win.log, []);
});

test('sandboxed and framed: says ready to its parent, then takes one init from the parent only', () => {
  const win = fakeWin();
  bootstrap(win);
  assert.deepEqual(did(win, 'parent.postMessage').map((l) => l[1]), [{ t: 'ready' }]);
  win.send(msg(), { postMessage() {} }); // another window: ignored
  win.send(msg(), null);
  win.send({ t: 'nope' });
  win.send(null);
  win.send('init');
  assert.equal(did(win, 'new Worker').length, 0);
  win.send(msg());
  assert.equal(did(win, 'new Worker').length, 1);
  win.send(msg()); // a second init: ignored, and the listener is gone
  assert.equal(did(win, 'new Worker').length, 1);
  assert.equal(win.listeners.length, 0);
});

test('the CSP goes in before the worker exists, with connect-src from net verbatim', () => {
  const win = fakeWin();
  bootstrap(win);
  win.send(msg({ net: ['https://a.example', 'wss://b.example:8443'] }));
  const order = win.log.map((l) => l[0]);
  assert.ok(order.indexOf('head.append') < order.indexOf('new Worker'));
  const [, tag, equiv, content] = did(win, 'head.append')[0];
  assert.equal(tag, 'meta');
  assert.equal(equiv, 'Content-Security-Policy');
  assert.equal(content, "default-src 'none'; script-src blob: 'wasm-unsafe-eval'; connect-src https://a.example wss://b.example:8443");
  assert.equal(content, sandboxCsp(['https://a.example', 'wss://b.example:8443']));
  assert.equal(sandboxCsp([]), "default-src 'none'; script-src blob: 'wasm-unsafe-eval'; connect-src 'none'");
  // the init reaches the worker with its ports transferred
  const [, m, t] = did(win, 'worker.postMessage')[0];
  assert.deepEqual(t, [port(1), port(2), port(3), port(4)]);
  assert.equal(m.control.port, 1);
});

test('a bad net token, a non-string source, or a malformed init makes no worker (fail closed)', () => {
  const BAD = [
    { net: ["https://a; script-src *"] },
    { net: ['https://a;'] },
    { net: ['https://a.example;worker-src'] },
    { net: ["'unsafe-eval'"] },
    { net: ['*'] },
    { net: ['https://a.example/'] },
    { net: 'https://a.example' },
    { net: [42] },
    { net: null },
    { net: Array(65).fill('https://a.example') },
    { workerSource: 42 },
    { workerSource: null },
    { init: null },
    { init: { control: port(1) } },
  ];
  for (const bad of BAD) {
    const win = fakeWin();
    bootstrap(win);
    win.send(msg(bad));
    assert.equal(did(win, 'new Worker').length, 0, JSON.stringify(bad));
    assert.equal(did(win, 'head.append').length, 0, JSON.stringify(bad));
    assert.equal(did(win, 'parent.postMessage').at(-1)[1].t, 'worker-error', JSON.stringify(bad));
  }
});

test('sandbox.html carries exactly this bootstrap, and integrity.mjs the hashes of the files on disk', () => {
  const want = expected();
  assert.equal(readFileSync(new URL('./sandbox.html', import.meta.url), 'utf8'), want.sandboxHtml, 'run node scripts/integrity.mjs');
  assert.equal(readFileSync(new URL('./integrity.mjs', import.meta.url), 'utf8'), want.integrityText, 'run node scripts/integrity.mjs');
  // the whole runner graph is listed: both runners and what they import
  assert.deepEqual(Object.keys(INTEGRITY).sort(), ['knobs.mjs', 'runner/js.mjs', 'runner/wasi.mjs', 'runner/worker-source.mjs']);
  for (const v of Object.values(INTEGRITY)) assert.match(v, /^sha384-[A-Za-z0-9+/]{64}$/);
});

test('chunkIntegrity: a hash only for listed files under the base, never for anything else', () => {
  const b = 'https://unpkg.com/nitrocade@1.4.2/dist/';
  assert.equal(chunkIntegrity(`${b}runner/js.mjs`, b), INTEGRITY['runner/js.mjs']);
  assert.equal(chunkIntegrity(`${b}runner/../runner/js.mjs`, b), INTEGRITY['runner/js.mjs']);
  for (const u of [`${b}runner/js.mjs?x`, `${b}runner/js.mjs#x`, `${b}runner/other.mjs`, 'https://evil.example/dist/runner/js.mjs',
    'https://unpkg.com/nitrocade@1.4.1/dist/runner/js.mjs', `${b}../dist/x/runner/js.mjs`, 'nope']) {
    assert.equal(chunkIntegrity(u, b), null, u);
  }
});

const ok = (text, url = '') => ({ ok: true, status: 200, url, headers: new Headers(), body: null, arrayBuffer: async () => new TextEncoder().encode(text).buffer });

test('loader integrity: every chunk is fetched with its hash; an unlisted one is refused unfetched; a failed check is GT_LOAD_FAILED', async () => {
  const calls = [];
  const files = { '/r/a.mjs': 'import "./b.mjs"; export const run = 1;', '/r/b.mjs': 'export {};', '/r/c.mjs': 'import "./zz.mjs";' };
  const hashes = { 'https://x.example/r/a.mjs': 'sha384-A', 'https://x.example/r/b.mjs': 'sha384-B', 'https://x.example/r/c.mjs': 'sha384-C' };
  const fetch = async (u, init) => {
    calls.push([u, init.integrity]);
    if (init.integrity === 'sha384-BAD') throw new TypeError('integrity');
    return ok(files[new URL(u).pathname]);
  };
  const r = await loadProgram('https://x.example/r/a.mjs', { type: 'module', allowNonLiteral: true, integrity: (u) => hashes[u] ?? null, fetch });
  assert.equal(r.modules.length, 2);
  assert.deepEqual(calls, [['https://x.example/r/a.mjs', 'sha384-A'], ['https://x.example/r/b.mjs', 'sha384-B']]);
  // an import with no hash: refused, never fetched
  calls.length = 0;
  await assert.rejects(loadProgram('https://x.example/r/c.mjs', { type: 'module', allowNonLiteral: true, integrity: (u) => hashes[u] ?? null, fetch }),
    (e) => e.code === 'GT_LOAD_FAILED' && /zz\.mjs/.test(e.why));
  assert.deepEqual(calls, [['https://x.example/r/c.mjs', 'sha384-C']]);
  // the browser's integrity check fails (fetch rejects)
  await assert.rejects(loadProgram('https://x.example/r/a.mjs', { type: 'module', allowNonLiteral: true, integrity: () => 'sha384-BAD', fetch }),
    (e) => e.code === 'GT_LOAD_FAILED' && /integrity/.test(e.why));
  // and a redirect never carries a chunk elsewhere
  await assert.rejects(loadProgram('https://x.example/r/b.mjs', {
    type: 'module', allowNonLiteral: true, integrity: () => 'sha384-B', fetch: async () => ok('export {};', 'https://x.example/other/b.mjs'),
  }), (e) => e.code === 'GT_LOAD_FAILED' || e.code === 'GT_BLOCKED_SRC');
});
