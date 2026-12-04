// Starts a program's worker. Two ways:
//   sandbox  (untrusted, the default) a hidden iframe with sandbox="allow-scripts" loads sandbox.html;
//            after the handshake the host sends one init, and the jail makes the program worker.
//   direct   (trusted only: a same-origin src the page owns) the worker is made here, in the top
//            document, with the page's powers.
// The jail itself (sandbox.html) is bootstrap() in sandbox.mjs; the runner it receives was checked
// against the hashes baked into the entry when the host fetched it (element.mjs #load).
// Page CSP: a blocked sandbox frame or program worker rejects with GT_CSP naming the directive
// (securitypolicyviolation); a frame that never says ready rejects with GT_LOAD_FAILED.
// Contract: docs/plans/game-term.md → Units → Handshake.

import { SANDBOX_READY_MS } from '../knobs.mjs';
import { gtError } from './loader.mjs';

const HANDSHAKE_FIX = 'serve sandbox.html as text/html beside game-term.js.';

function cspError(e, what) {
  const directive = e.effectiveDirective || e.violatedDirective || 'the page CSP';
  const blocked = String(e.blockedURI || '');
  const allow = what === 'frame' ? (blocked && blocked !== 'inline' ? new URL(blocked, 'http://x').origin : 'the sandbox.html origin') : 'blob:';
  return gtError('GT_CSP', "Couldn't start the game", `this page's Content-Security-Policy blocks the ${what === 'frame' ? 'sandbox frame' : 'program worker'} (${directive.split(' ')[0]}).`,
    `add ${allow} to ${directive.split(' ')[0]}.`);
}

/**
 * @param {object} o
 * @param {'sandbox' | 'direct'} o.mode
 * @param {string} o.sandboxUrl absolute URL of sandbox.html
 * @param {string} o.workerSource the program worker's classic script text (runner/worker-source.mjs workerSource())
 * @param {object} o.init the worker's init message (ports inside); o.transfer lists what to transfer
 * @param {any[]} o.transfer
 * @param {string[]} o.net connect-src origins for the jail ([] = none)
 * @param {ParentNode} o.parent where the hidden frame goes
 * @param {AbortSignal} [o.signal]
 * @param {(err: object) => void} o.onFail the worker failed after it was handed its init
 * @returns {Promise<{terminate: () => void}>}
 */
export function spawnProgram(o) {
  return o.mode === 'direct' ? spawnDirect(o) : spawnSandbox(o);
}

/**
 * Does a violation's blockedURI name the sandbox frame? 'exact' when it is the sandbox URL (query and
 * hash aside), 'origin' when the engine reports only the origin (measured in Phase 0c), else no: an
 * unrelated blocked iframe must not turn a working game into GT_CSP.
 */
export function sandboxBlock(blocked, sandboxUrl) {
  try {
    const b = new URL(String(blocked));
    const s = new URL(sandboxUrl);
    if (b.origin !== s.origin) return null;
    if (b.pathname === s.pathname) return 'exact';
    return b.pathname === '/' && !/^[a-z]+:\/\/[^/]+\/./i.test(String(blocked)) ? 'origin' : null;
  } catch {
    return null;
  }
}

/**
 * The term worker, from verified text: the script is fetched with its baked SRI hash (a mismatch, or any fetch
 * failure, rejects with a GtError, GT_LOAD_FAILED), then a classic blob worker is made from exactly those bytes.
 * A worker the page's CSP refuses throws a plain error (the caller falls back to the main thread).
 * @param {string} url dist/term-worker.js, at the exact version
 * @param {string} integrity its sha384 hash
 * @returns {Promise<Worker>}
 */
export async function spawnTermWorker(url, integrity) {
  let text;
  try {
    const res = await fetch(url, { integrity, credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch {
    throw gtError('GT_LOAD_FAILED', "Couldn't start the game", 'term-worker.js failed its integrity check (its bytes are not the ones this version was built with), or could not be fetched.',
      'reload the page; if it keeps happening, pin an exact nitrocade version.');
  }
  return new Worker(URL.createObjectURL(new Blob([text], { type: 'text/javascript' })));
}

function listenViolations(doc, onViolation) {
  const f = (e) => onViolation(e);
  doc.addEventListener('securitypolicyviolation', f, true);
  return () => doc.removeEventListener('securitypolicyviolation', f, true);
}

async function spawnDirect(o) {
  const doc = o.parent.ownerDocument ?? document;
  let violation = null;
  const stop = listenViolations(doc, (e) => {
    if (/worker-src|script-src|child-src/.test(e.effectiveDirective ?? '')) violation = e;
  });
  let worker;
  try {
    worker = new Worker(URL.createObjectURL(new Blob([o.workerSource], { type: 'text/javascript' })));
  } catch (err) {
    stop();
    throw violation ? cspError(violation, 'worker') : gtError('GT_CSP', "Couldn't start the game", `this page's Content-Security-Policy blocks the program worker (${err.message}).`, 'add blob: to worker-src.');
  }
  worker.onerror = (ev) => {
    o.onFail(violation ? cspError(violation, 'worker') : gtError('GT_CRASHED', "Couldn't start the game", String(ev.message || 'the program worker failed to start'), 'Restart.'));
  };
  worker.postMessage(o.init, o.transfer);
  setTimeout(stop, 2000);
  return { terminate: () => worker.terminate() };
}

function spawnSandbox(o) {
  const doc = o.parent.ownerDocument ?? document;
  const win = doc.defaultView;
  const iframe = doc.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  iframe.title = 'game-term sandbox';
  iframe.style.display = 'none'; // a hidden frame: nothing runs on its main thread after the handshake
  let settled = false;
  let timer = null;
  let stopViolations = () => {};
  let onMsg = null;
  const cleanup = () => {
    clearTimeout(timer);
    stopViolations();
    if (onMsg) win.removeEventListener('message', onMsg);
  };
  const handle = { terminate: () => { cleanup(); iframe.remove(); } };

  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      handle.terminate();
      reject(err);
    };
    o.signal?.addEventListener('abort', () => fail(o.signal.reason ?? new Error('aborted')), { once: true });
    stopViolations = listenViolations(doc, (e) => {
      if (!/frame-src|child-src/.test(e.effectiveDirective ?? '')) return;
      const hit = sandboxBlock(e.blockedURI, o.sandboxUrl);
      if (hit === 'exact') fail(cspError(e, 'frame'));
      // Origin only: another frame on that origin could be the one blocked, so wait to see whether ours says ready.
      else if (hit === 'origin') setTimeout(() => fail(cspError(e, 'frame')), 400);
    });
    timer = setTimeout(() => fail(gtError('GT_LOAD_FAILED', "Couldn't start the game", "the sandbox page didn't start: it may be served with the wrong type or blocked.", HANDSHAKE_FIX)), SANDBOX_READY_MS);
    onMsg = (e) => {
      // Only the sandbox frame's own window; everything else is ignored.
      if (e.source !== iframe.contentWindow || !e.data) return;
      if (e.data.t === 'ready' && !settled) {
        settled = true;
        clearTimeout(timer);
        iframe.contentWindow.postMessage({ t: 'init', net: o.net, workerSource: o.workerSource, init: o.init }, '*', o.transfer);
        resolve(handle);
      } else if (e.data.t === 'worker-error') {
        const why = String(e.data.message || 'the program worker failed to start').slice(0, 300);
        const err = gtError('GT_CRASHED', "Couldn't start the game", why, 'Restart.');
        if (settled) o.onFail(err);
        else fail(err);
      }
    };
    win.addEventListener('message', onMsg);
    iframe.src = o.sandboxUrl;
    o.parent.append(iframe);
  });
}
