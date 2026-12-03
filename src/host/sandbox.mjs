// The sandbox jail, host side and inside (docs/plans/game-term.md → Units → Handshake, Sandbox frame).
//   bootstrap    the jail's whole program. sandbox.html inlines its source text verbatim (scripts/integrity.mjs
//                writes it; src/host/sandbox.test.mjs fails on drift), so it is tested here in node.
//   sandboxCsp   the policy the jail sets before it makes any blob or worker
//   assetBase    where the entry's chunks, workers, and sandbox.html live: beside the entry, at the exact
//                version baked into it (a `@1` range is pinned, so one page never mixes versions)
//   chunkIntegrity  the SRI hash baked into the entry (integrity.mjs) for a chunk URL, or null
// Known limit until Phase 8a: the hash covers only the runner's text fetch (what the jail runs).
// runner/js.mjs and knobs.mjs also load, unverified, through the entry's own module graph (element.mjs
// imports workerSource from runner/js.mjs), so a CDN or a MITM that serves different bytes per request
// type could change that copy; and the term worker is still a module URL. Phase 8a builds the runner
// and the worker into one hashed artifact inside the entry.

import { INTEGRITY } from './integrity.mjs';
import { exactBase } from './url-policy.mjs';
import { VERSION } from './version.mjs';

/**
 * The jail. Runs nothing unless it really is sandboxed (`origin === "null"`) and framed (a window.open'd
 * copy has no parent). Says ready to its parent once, then takes exactly one init, only from
 * window.parent: validates it, sets the CSP from `net` (each token an origin by a strict grammar, else
 * nothing runs), then makes the program worker from the source the host sent and hands it the init
 * and its ports. Nothing runs on this frame's main thread after that.
 * Self-contained: no outer references, since its source text is inlined into sandbox.html.
 * @param {Window} win the frame's global (self in sandbox.html; a fake in tests)
 */
export function bootstrap(win) {
  'use strict';
  if (win.origin !== 'null' || !win.parent || win.parent === win) return;
  const parent = win.parent;
  const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  const ORIGIN = new RegExp(`^(?:https?|wss?)://(?:${LABEL}(?:\\.${LABEL})*|\\[[0-9a-f:.]+\\])(?::[1-9][0-9]{0,4})?$`);
  const NET_MAX = 64;
  const fail = (message) => parent.postMessage({ t: 'worker-error', message: String(message).slice(0, 300) }, '*');
  let used = false;
  const onMessage = (e) => {
    const m = e.data;
    if (used || e.source !== parent || !m || typeof m !== 'object' || m.t !== 'init') return;
    used = true;
    win.removeEventListener('message', onMessage);
    try {
      const { net, workerSource, init } = m;
      if (!Array.isArray(net) || net.length > NET_MAX || !net.every((t) => typeof t === 'string' && ORIGIN.test(t))) throw new Error('the sandbox refused its net list');
      if (typeof workerSource !== 'string') throw new Error('the sandbox got no worker source');
      if (!init || typeof init !== 'object' || !init.control || !init.output || !Array.isArray(init.inputs) || !init.program) throw new Error('the sandbox got a malformed init');
      // The CSP goes in before any blob or worker exists, so the worker (a blob) inherits it.
      const meta = win.document.createElement('meta');
      meta.httpEquiv = 'Content-Security-Policy';
      meta.content = `default-src 'none'; script-src blob: 'wasm-unsafe-eval'; connect-src ${net.length ? net.join(' ') : "'none'"}`;
      win.document.head.append(meta);
      const worker = new win.Worker(win.URL.createObjectURL(new win.Blob([workerSource], { type: 'text/javascript' })));
      worker.onerror = (ev) => fail((ev && ev.message) || 'the program worker failed to start');
      const transfer = [init.control, init.output, ...init.inputs];
      if (init.program.bytes) transfer.push(init.program.bytes.buffer);
      worker.postMessage(init, transfer);
    } catch (err) {
      fail((err && err.message) || err);
    }
  };
  win.addEventListener('message', onMessage);
  parent.postMessage({ t: 'ready' }, '*');
}

/** The jail's CSP for a validated net list (bootstrap builds the same string inline). */
export const sandboxCsp = (net) => `default-src 'none'; script-src blob: 'wasm-unsafe-eval'; connect-src ${net.length ? net.join(' ') : "'none'"}`;

/** The package's asset root (src/ in this repo; dist/ once Phase 8a builds), at the exact version. */
export const assetBase = () => exactBase(new URL('../', import.meta.url).href, VERSION);
export const sandboxUrl = () => new URL('host/sandbox.html', assetBase()).href;
export const termWorkerUrl = () => new URL('host/term-worker.mjs', assetBase());
export const runnerUrl = (kind) => new URL(kind === 'wasm' ? 'runner/wasi.mjs' : 'runner/js.mjs', assetBase()).href;

/** The SRI hash for a chunk URL under base (default assetBase()), or null when it isn't one of ours. */
export function chunkIntegrity(url, base = assetBase()) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const b = new URL(base);
  if (u.search || u.hash || String(url).includes('#') || u.origin !== b.origin || !u.pathname.startsWith(b.pathname)) return null;
  const rel = u.pathname.slice(b.pathname.length);
  return Object.prototype.hasOwnProperty.call(INTEGRITY, rel) ? INTEGRITY[rel] : null;
}
