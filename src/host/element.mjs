// <game-term>: the host element. Lifecycle (lifecycle.mjs), the term engine in a worker or on the main
// thread (engine.mjs), the program worker behind spawn.mjs, input capture (input.mjs), Gamepad
// polling, fullscreen with Keyboard Lock, focus, overlays, and the "Expand" mode.
// API and states: docs/plans/game-term.md → API, Mockups. The component never writes
// document.title: a program's OSC 0/2 title leaves only as the "gt-title" event.

import { THEME_CRISP, THEME_CRT, FONT_PX, FONT_PX_MAX, FONT_PX_MIN, FS_HINT_MS, HINT_MS, LOAD_TIMEOUT_MS, PASTE_MAX, POSTER_COLS, POSTER_ROWS, STILL_LOADING_MS, TOOLBAR_IDLE_MS } from '../knobs.mjs';
import { MAX_COLS, MAX_ROWS } from '../core/limits.mjs';
import { createInput } from './input.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { fileName, gtError, loadProgram } from './loader.mjs';
import { workerSource } from '../runner/worker-source.mjs';
import { spawnProgram, spawnTermWorker } from './spawn.mjs';
import { createDebug, debugRequested } from './debug.mjs';
import { chunkIntegrity, runnerUrl, sandboxUrl, termWorkerUrl } from './sandbox.mjs';
import { CSS } from './styles.mjs';
import { parseArgs, parseNet, resolveSrc } from './url-policy.mjs';
import { VERSION } from './version.mjs';

/**
 * play.html's hook, not public API: a {check(src, base) → href, allowUrl(url) → boolean} policy set once
 * by script. With it the element runs only allowlisted sources (every import and final URL included),
 * follows no redirect, and always sandboxes (trusted is ignored).
 */
export const SRC_POLICY = Symbol('nitrocade.srcPolicy');

const ATTRS = ['src', 'type', 'args', 'cols', 'rows', 'fit', 'font-size', 'font-family', 'theme', 'autoplay', 'title', 'gamepad', 'net'];
const enc = new TextEncoder();
const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
/** A positive integer attribute, clamped to the screen's limits (a huge value can't size the element past them). */
const intAttr = (v, max) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
};

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** First "file:line" of a stack, for "snake.mjs:42". */
function stackLocation(stack) {
  const m = /([\w.\-]+\.(?:mjs|js)):(\d+)(?::\d+)?/.exec(String(stack ?? ''));
  return m ? `${m[1]}:${m[2]}` : '';
}

export class GameTerm extends HTMLElement {
  static get observedAttributes() {
    return ATTRS;
  }

  #trusted = false;

  #lc = null;
  #built = false;
  #els = {};
  #engine = null; // {post, kind: 'worker' | 'main', terminate}
  #engineReady = null;
  #sizeWaiters = [];
  #size = null; // {cols, rows, cssWidth, cssHeight, cellW, cellH, tooSmall}
  #grid = null;
  #pending = null; // the loaded program, waiting for 'spawn'
  #abort = null;
  #run = null; // {runId, token, control, hostIn, program, name}
  #input = null;
  #settled = [];
  #stderr = '';
  #title = '';
  #canvas = null;
  #ro = null;
  #io = null;
  #lock = false;
  #expanded = false;
  #hintShown = false;
  #hintTimer = null;
  #fsTimer = null;
  #stillTimer = null;
  #toolbarTimer = null;
  #padRaf = 0;
  #docListeners = [];
  #linkSeq = 0;
  #linkWait = null;
  #touchY = 0;
  #pointerButton = null;
  #hadFrame = false;
  #dprQuery = null;
  #warnedNoSrc = false;
  #progress = null;
  #prevHtmlOverflow = '';
  #lastCell = null;
  #capFocus = false;
  #dbg = null; // the ?gt-debug overlay and its hooks, or null
  #kind = null; // the renderer's kind (webgl2 | canvas2d), from the engine
  #wasiMode = null;
  #toolbarFocus = false;
  #said = '';
  #loadingSince = 0;
  #engineResolve = null;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  // ---- public API ------------------------------------------------------------------------

  /** Script only, never an attribute: injected markup can't set it. A same-origin src then runs unsandboxed. */
  get trusted() {
    return this.#trusted;
  }

  set trusted(v) {
    this.#trusted = v === true;
  }

  #policy = null;

  /** Set once; a second policy is ignored. */
  set [SRC_POLICY](p) {
    if (!this.#policy && p && typeof p.check === 'function' && typeof p.allowUrl === 'function') this.#policy = { check: p.check, allowUrl: p.allowUrl };
  }

  get state() {
    return this.#lc?.state.state ?? 'idle';
  }

  get exitCode() {
    return this.#lc?.state.exitCode ?? null;
  }

  get error() {
    return this.#lc?.state.error ?? null;
  }

  /** Resolves once the run is past loading (running, or ended); no-op when already loading or running. */
  start() {
    this.#build();
    if (!this.#src()) {
      this.#noSrc();
      return Promise.resolve();
    }
    const wasLive = this.state === 'loading' || this.state === 'running';
    if (!wasLive) this.#dbg?.started();
    const done = this.#settleWait();
    this.#lc.dispatch({ type: 'start' });
    return wasLive && this.state === 'running' ? Promise.resolve() : done;
  }

  stop() {
    this.#lc?.dispatch({ type: 'stop' });
  }

  restart() {
    this.#build();
    if (!this.#src()) return Promise.resolve();
    const done = this.#settleWait();
    this.#lc.dispatch({ type: 'restart' });
    return done;
  }

  /** To the program's stdin; dropped unless running. */
  write(data) {
    this.#sendStdin(typeof data === 'string' ? enc.encode(data) : data);
  }

  async fullscreen() {
    if (this.#fullscreenAvailable()) {
      await this.requestFullscreen({ navigationUI: 'hide' });
    } else {
      this.#setExpanded(true);
    }
  }

  // ---- custom element hooks --------------------------------------------------------------

  connectedCallback() {
    this.#build();
    this.#ro = new ResizeObserver(() => this.#layout());
    this.#ro.observe(this.#els.box);
    this.#watchDpr();
    const doc = document;
    this.#onDoc(doc, 'fullscreenchange', () => this.#fullscreenChanged());
    this.#onDoc(doc, 'visibilitychange', () => {
      if (doc.hidden) this.#input?.releaseAll();
    });
    this.#render();
    const autoplay = this.getAttribute('autoplay');
    if (autoplay === 'now') queueMicrotask(() => this.isConnected && this.start());
    else if (autoplay === 'visible' && typeof IntersectionObserver === 'function') {
      this.#io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          this.#io.disconnect();
          this.#io = null;
          this.start();
        }
      });
      this.#io.observe(this);
    }
  }

  disconnectedCallback() {
    // Moving the element in the DOM ends the run, like an iframe reload; it re-arms when it returns.
    this.#lc?.dispatch({ type: 'stop' });
    this.#ro?.disconnect();
    this.#io?.disconnect();
    this.#io = null;
    for (const [t, ev, f] of this.#docListeners.splice(0)) t.removeEventListener(ev, f);
    this.#dprQuery?.[0].removeEventListener('change', this.#dprQuery[1]);
    this.#dprQuery = null;
    this.#teardownEngine();
    this.#leaveFullscreenIfOurs();
    this.#setExpanded(false);
  }

  attributeChangedCallback(name, old, value) {
    if (!this.#built || old === value) return;
    if (name === 'src' || name === 'net' || name === 'args' || name === 'type') this.#lc.dispatch({ type: 'reload' });
    else if (name === 'theme') {
      this.#applyTheme();
      this.#engine?.post({ t: 'theme', name: this.#theme() });
    } else if (name === 'title') this.#els.cap?.setAttribute('aria-label', this.#label());
    else if (name === 'gamepad') this.#startPad();
    if (['cols', 'rows', 'fit', 'font-size', 'font-family', 'theme'].includes(name)) {
      this.#aspect();
      this.#layout();
    }
    this.#render();
  }

  // ---- build -----------------------------------------------------------------------------

  #build() {
    if (this.#built) return;
    this.#built = true;
    const root = this.shadowRoot;
    root.append(h('style', { text: CSS }));
    const canvas = h('canvas', { part: 'canvas' });
    this.#canvas = canvas;
    const cap = h('textarea', {
      class: 'cap', 'aria-label': this.#label(), autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
      spellcheck: 'false', rows: '1', tabindex: '-1',
    });
    const gate = h('div', { class: 'gate', tabindex: '0', role: 'button' });
    const overlay = h('div', { class: 'overlay' });
    const panel = h('div', { class: 'panel', hidden: true });
    const tooSmall = h('div', { class: 'panel', hidden: true });
    const strip = h('div', { class: 'strip', hidden: true });
    const hint = h('div', { class: 'hint', hidden: true, 'aria-hidden': 'true' });
    const live = h('div', { class: 'live', role: 'status', 'aria-live': 'polite' });
    // The visual hint is aria-hidden; this region says the same words once, on the first focus.
    const hintLive = h('div', { class: 'live hint-live', 'aria-live': 'polite' });
    const sr = h('pre', { class: 'sr', hidden: true, 'aria-live': 'off', role: 'region', 'aria-label': 'Screen rows as text' });
    const btn = (label, title, on, extra = {}) => h('button', { type: 'button', title, 'aria-label': title, onclick: on, ...extra, text: label });
    const toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Terminal controls', hidden: true });
    const act = (f) => () => {
      f();
      this.#els.cap.focus({ preventScroll: true }); // the toolbar is the way out of the game, not where keys should end up
    };
    const fsBtn = btn('⛶', 'Fullscreen', act(() => this.fullscreen()));
    const restartBtn = btn('↻', 'Restart', act(() => this.restart()));
    const srBtn = btn('⌨︎', 'Screen reader mode', () => this.#toggleSr(), { 'aria-pressed': 'false' });
    const closeBtn = btn('✕', 'Close', act(() => this.#setExpanded(false)), { hidden: true });
    toolbar.append(fsBtn, restartBtn, srBtn, closeBtn);
    // One tab stop: after hold-Esc the next Tab leaves the element; the arrow keys walk the buttons.
    const stops = () => [...toolbar.querySelectorAll('button:not([hidden])')];
    toolbar.addEventListener('keydown', (e) => {
      const b = stops();
      const i = b.indexOf(e.target);
      const to = e.key === 'ArrowRight' ? b[(i + 1) % b.length] : e.key === 'ArrowLeft' ? b[(i - 1 + b.length) % b.length] : e.key === 'Home' ? b[0] : e.key === 'End' ? b.at(-1) : null;
      if (!to) return;
      e.preventDefault();
      for (const x of toolbar.querySelectorAll('button')) x.tabIndex = x === to ? 0 : -1;
      to.focus();
    });
    for (const x of toolbar.querySelectorAll('button')) x.tabIndex = x === fsBtn ? 0 : -1;
    const box = h('div', { class: 'box', part: 'box' }, canvas, cap, gate, overlay, panel, tooSmall, strip, sr, hint, toolbar, live, hintLive);
    overlay.remove();
    root.append(box);
    this.#els = { box, canvas, cap, gate, panel, tooSmall, strip, hint, toolbar, fsBtn, restartBtn, srBtn, closeBtn, live, sr, hintLive };
    if (debugRequested()) this.#dbg = createDebug(box, () => ({ thread: this.#engine?.kind ?? '-', renderer: this.#kind ?? '-', wasi: this.#wasiMode ?? '-' }));

    this.#lc = createLifecycle({
      run: (fx, st) => this.#effect(fx, st),
      timers: { setTimeout: (f, ms) => globalThis.setTimeout(f, ms), clearTimeout: (t) => globalThis.clearTimeout(t) },
      loadTimeoutMs: LOAD_TIMEOUT_MS,
    });
    this.#input = createInput({
      send: (d) => this.#sendStdin(typeof d === 'string' ? enc.encode(d) : d),
      modes: () => this.#lc.state.modes,
      isMac: isMac(),
      lockActive: () => this.#lock,
      onEscHold: () => this.#leave(),
      onPasteTruncated: () => this.#showHint(`Paste was cut at ${Math.round(PASTE_MAX / 1e6)} MB`, HINT_MS),
    });

    gate.addEventListener('click', () => this.#gateStart());
    gate.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.#gateStart();
      }
    });
    cap.addEventListener('keydown', (e) => this.#timed(() => this.#onKeydown(e)));
    cap.addEventListener('keyup', (e) => this.#timed(() => this.#onKeyup(e)));
    cap.addEventListener('beforeinput', (e) => this.#timed(() => {
      if (this.state === 'running' && this.#input.beforeinput(e)) e.preventDefault();
    }));
    cap.addEventListener('compositionend', (e) => {
      cap.dataset.composing = '';
      if (this.state === 'running') this.#input.compositionend(e.data);
      cap.value = '';
    });
    cap.addEventListener('input', () => {
      if (cap.dataset.composing !== '1') cap.value = '';
    });
    cap.addEventListener('paste', (e) => {
      e.preventDefault();
      if (this.state === 'running') this.#input.paste(e.clipboardData?.getData('text/plain') ?? '');
    });
    toolbar.addEventListener('focusin', () => {
      this.#toolbarFocus = true;
      this.#renderState();
    });
    toolbar.addEventListener('focusout', (e) => {
      this.#toolbarFocus = !!e.relatedTarget && toolbar.contains(e.relatedTarget);
      this.#renderState();
    });
    cap.addEventListener('compositionstart', () => (cap.dataset.composing = '1'));
    cap.addEventListener('focus', () => this.#onFocus(true));
    cap.addEventListener('blur', () => this.#onFocus(false));
    box.addEventListener('pointerdown', (e) => this.#onPointer(e, 'press'));
    box.addEventListener('pointerup', (e) => this.#onPointer(e, 'release'));
    box.addEventListener('pointermove', (e) => this.#onPointer(e, 'move'));
    const endPointer = () => {
      // Capture lost or the pointer cancelled with a button down: the program gets its release.
      if (!this.#pointerButton || this.state !== 'running') return;
      const button = this.#pointerButton;
      this.#pointerButton = null;
      if (this.#lastCell) this.#input.mouse({ action: 'release', button, ...this.#lastCell });
    };
    box.addEventListener('pointercancel', endPointer);
    box.addEventListener('lostpointercapture', endPointer);
    box.addEventListener('pointerleave', () => {
      this.#lastCell = null;
      this.#linkHover(null);
    });
    box.addEventListener('wheel', (e) => this.#onWheel(e), { passive: false });
    box.addEventListener('contextmenu', (e) => {
      if (this.state === 'running' && this.#lc.state.modes.mouse) e.preventDefault();
    });
    box.addEventListener('pointermove', () => this.#showToolbar(), { passive: true });
    box.addEventListener('keydown', (e) => {
      if (e.target === cap) return;
      if ((this.state === 'loading') && e.key === 'Escape') this.stop();
    });
    this.#aspect();
    this.#applyTheme();
  }

  #timed(fn) {
    if (!globalThis.__GT_PERF__) return fn();
    const t0 = performance.now();
    try {
      return fn();
    } finally {
      const ms = performance.now() - t0;
      const p = (globalThis.__GT_PERF__.tasks ??= []);
      p.push(ms);
    }
  }

  // ---- attributes ------------------------------------------------------------------------

  #src() {
    return this.getAttribute('src');
  }

  /** The src's file name for the poster and cards; a src that isn't a URL shows as typed (start() then gives GT_BLOCKED_SRC). */
  #srcName() {
    const src = this.#src();
    if (!src) return '';
    try {
      return fileName(new URL(src, document.baseURI).href);
    } catch {
      return String(src).slice(0, 60);
    }
  }

  #label() {
    return this.getAttribute('title') || this.#srcName() || 'game-term';
  }

  #theme() {
    return this.getAttribute('theme') === 'crt' ? 'crt' : 'crisp';
  }

  #grid2() {
    return { cols: intAttr(this.getAttribute('cols'), MAX_COLS), rows: intAttr(this.getAttribute('rows'), MAX_ROWS) };
  }

  #aspect() {
    const { cols, rows } = this.#grid2();
    const c = cols || POSTER_COLS;
    const r = rows || POSTER_ROWS;
    this.style.setProperty('--gt-aspect', `${c * 0.6} / ${r * 1.25}`);
  }

  #applyTheme() {
    const t = this.#theme() === 'crt' ? THEME_CRT : THEME_CRISP;
    this.#els.box.style.setProperty('background', t.bg);
    this.#els.box.style.setProperty('color', t.fg);
    if (this.#theme() === 'crt') this.setAttribute('theme', 'crt');
  }

  // ---- state → effects ------------------------------------------------------------------

  #effect(fx, st) {
    switch (fx.t) {
      case 'terminate':
        this.#terminate();
        break;
      case 'ris':
        this.#engine?.post({ t: 'reset' });
        this.#hadFrame = false;
        this.#els.box.classList.remove('has-frame');
        this.#stderr = '';
        this.#title = '';
        break;
      case 'load':
        this.#load(fx.runId);
        break;
      case 'spawn':
        this.#spawn(fx.runId);
        break;
      case 'emit':
        this.#emit(st);
        break;
      default:
    }
  }

  #emit(st) {
    this.setAttribute('data-state', st.state);
    this.#render();
    // A click-to-start puts the focus in before the program runs: the setup it skipped happens now.
    if (st.state === 'running' && this.#capFocus) this.#focusSetup();
    this.dispatchEvent(new CustomEvent('gt-state', {
      bubbles: true, composed: true, detail: { state: st.state, exitCode: st.exitCode, error: st.error },
    }));
    if (st.state !== 'loading') for (const f of this.#settled.splice(0)) f();
  }

  #settleWait() {
    return new Promise((resolve) => this.#settled.push(resolve));
  }

  #terminate() {
    this.#abort?.abort();
    this.#abort = null;
    const run = this.#run;
    this.#run = null;
    this.#pending = null;
    if (run) {
      run.program?.terminate();
      run.control.port1.onmessage = null;
      run.control.port1.close();
      run.hostIn.port1.close();
    }
    this.#engine?.post({ t: 'detach', runId: run?.runId });
    this.#input?.releaseAll();
    this.#stopPad();
    clearTimeout(this.#stillTimer);
    this.#progress = null;
  }

  // ---- load ------------------------------------------------------------------------------

  async #load(runId) {
    const ac = new AbortController();
    this.#abort = ac;
    const stale = () => ac.signal.aborted || this.#lc.state.runId !== runId || this.#lc.state.state !== 'loading';
    const policy = this.#policy;
    const trusted = this.#trusted && !policy; // taken once: flipping it during the load can't change how this run starts
    clearTimeout(this.#stillTimer);
    this.#loadingSince = performance.now();
    this.#stillTimer = setTimeout(() => this.#render(), STILL_LOADING_MS);
    try {
      if (!this.#src()) throw gtError('GT_LOAD_FAILED', 'No game set', 'there is no src attribute.', 'add src="game.mjs" to <game-term>.');
      const url = policy ? policy.check(this.#src(), document.baseURI) : resolveSrc(this.#src(), document.baseURI, { trusted, pageOrigin: location.origin });
      const net = policy ? [] : parseNet(this.getAttribute('net'));
      const args = parseArgs(this.getAttribute('args'));
      const type = this.getAttribute('type');
      if (type !== null && type !== 'module' && type !== 'wasm') {
        throw gtError('GT_BAD_PROGRAM', `Couldn't load ${fileName(url)}`, `type is "${type}"; it must be module or wasm.`, 'set type="module" or type="wasm", or leave it out.');
      }
      const engineUp = this.#ensureEngine();
      const program = await loadProgram(url, {
        // trusted: a redirect could hand the page's powers to another origin; play.html: to a URL off its list.
        type, signal: ac.signal, redirect: trusted || policy ? 'manual' : 'follow', allowUrl: policy?.allowUrl ?? null,
        onProgress: (p) => {
          this.#progress = p;
          this.#render();
        },
      });
      // The runner's chunks load from the exact version beside the entry, each checked against the hash
      // baked into the entry (integrity.mjs). Phase 8a bundles; the check stays.
      const runner = await loadProgram(runnerUrl(program.type), { type: 'module', allowNonLiteral: true, signal: ac.signal, integrity: (u) => chunkIntegrity(u) });
      const size = await engineUp;
      if (stale()) return;
      this.#pending = { program, runner, net, args, size, url, trusted };
      this.#lc.dispatch({ type: 'loaded', runId });
    } catch (err) {
      if (stale() && ac.signal.aborted) return;
      if (this.#lc.state.runId !== runId) return;
      this.#lc.dispatch({ type: 'fail', runId, error: err });
    }
  }

  // ---- term engine -----------------------------------------------------------------------

  #ensureEngine() {
    if (this.#engineReady) {
      return this.#size ? Promise.resolve(this.#size) : this.#nextSize();
    }
    const ready = new Promise((resolve) => (this.#engineResolve = resolve));
    this.#engineReady = ready;
    this.#startEngine();
    return this.#nextSize();
  }

  #nextSize() {
    return new Promise((resolve) => this.#sizeWaiters.push(resolve));
  }

  #initMsg(canvas) {
    return {
      t: 'init', canvas, version: VERSION, theme: this.#theme(), focused: false, debug: !!this.#dbg,
      reducedMotion: !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      fontFamily: this.getAttribute('font-family') || undefined,
    };
  }

  #startEngine(forceMain = false) {
    const canvas = this.#canvas;
    const onMsg = (m) => this.#onEngine(m);
    if (!forceMain && typeof Worker === 'function' && typeof canvas.transferControlToOffscreen === 'function') {
      const hash = chunkIntegrity(termWorkerUrl().href);
      if (hash) {
        this.#startVerified(canvas, hash, onMsg);
        return;
      }
      let w = null;
      try {
        w = new Worker(termWorkerUrl(), { type: 'module' });
      } catch {
        w = null; // the page CSP (worker-src) or the platform refuses: render on the main thread
      }
      if (w) {
        let up = false;
        w.onmessage = (e) => {
          if (e.data?.t === 'ready') up = true;
          onMsg(e.data);
        };
        w.onerror = () => {
          if (up) return;
          w.terminate();
          this.#fallbackToMain();
        };
        let off;
        try {
          off = canvas.transferControlToOffscreen();
        } catch {
          w.terminate();
          this.#startEngine(true);
          return;
        }
        this.setAttribute('data-render', 'worker');
        this.#engine = { kind: 'worker', post: (m, t) => w.postMessage(m, t ?? []), terminate: () => w.terminate() };
        w.postMessage(this.#initMsg(off), [off]);
        this.#sendLayout();
        return;
      }
    }
    this.#startMain();
  }

  /**
   * Built (dist/): the term worker is made from verified text (spawnTermWorker), so it starts a moment after the
   * canvas is handed over; messages queue until it exists. A bad hash fails the load; a worker the page's CSP
   * refuses falls back to the main thread, like the unbuilt path.
   */
  #startVerified(canvas, hash, onMsg) {
    let off;
    try {
      off = canvas.transferControlToOffscreen();
    } catch {
      this.#startEngine(true);
      return;
    }
    this.setAttribute('data-render', 'worker');
    let w = null;
    let dead = false;
    const queue = [];
    const send = (m, t) => (w ? w.postMessage(m, t ?? []) : queue.push([m, t]));
    this.#engine = { kind: 'worker', post: send, terminate: () => { dead = true; w?.terminate(); } };
    send(this.#initMsg(off), [off]);
    this.#sendLayout();
    spawnTermWorker(termWorkerUrl().href, hash).then((worker) => {
      if (dead) {
        worker.terminate();
        return;
      }
      w = worker;
      let up = false;
      w.onmessage = (e) => {
        if (e.data?.t === 'ready') up = true;
        onMsg(e.data);
      };
      w.onerror = () => {
        if (up) return;
        w.terminate();
        this.#fallbackToMain();
      };
      for (const [m, t] of queue.splice(0)) w.postMessage(m, t ?? []);
    }, (err) => {
      if (dead) return;
      if (err?.name !== 'GtError') {
        this.#fallbackToMain();
        return;
      }
      this.#teardownEngine();
      this.#lc.dispatch({ type: 'fail', runId: this.#lc.state.runId, error: err });
    });
  }

  /** The worker failed after the canvas was handed over: new canvas, engine on the main thread. */
  #fallbackToMain() {
    const old = this.#canvas;
    const fresh = h('canvas', { part: 'canvas' });
    old.replaceWith(fresh);
    this.#canvas = fresh;
    this.#els.canvas = fresh;
    this.#engine = null;
    this.#startMain();
  }

  async #startMain() {
    this.setAttribute('data-render', 'main');
    const { createEngine } = await import('./engine.mjs');
    if (!this.#built) return;
    const handle = createEngine({ post: (m) => this.#onEngine(m) });
    this.#engine = { kind: 'main', post: (m) => handle(m), terminate: () => handle({ t: 'destroy' }) };
    handle(this.#initMsg(this.#canvas));
    this.#sendLayout();
  }

  #teardownEngine() {
    this.#engine?.terminate();
    this.#engine = null;
    this.#engineReady = null;
    this.#size = null;
    this.#grid = null;
    if (this.#els.canvas) {
      // A transferred canvas can't be reused: the next start gets a new one.
      const fresh = h('canvas', { part: 'canvas' });
      this.#els.canvas.replaceWith(fresh);
      this.#canvas = fresh;
      this.#els.canvas = fresh;
    }
  }

  #box() {
    const r = this.#els.box.getBoundingClientRect();
    return { w: Math.floor(r.width), h: Math.floor(r.height) };
  }

  #sendLayout() {
    if (!this.#engine) return;
    const { cols, rows } = this.#grid2();
    const fit = this.getAttribute('fit') === 'fill' ? 'fill' : 'contain';
    this.#engine.post({
      t: 'layout', box: this.#box(), dpr: globalThis.devicePixelRatio || 1, cols, rows, fit,
      fontPx: Number(this.getAttribute('font-size')) > 0 ? Math.min(FONT_PX_MAX, Math.max(FONT_PX_MIN, Number(this.getAttribute('font-size')))) : FONT_PX,
    });
  }

  #layout() {
    if (this.#engine) this.#sendLayout();
  }

  #watchDpr() {
    const arm = () => {
      this.#dprQuery?.[0].removeEventListener('change', this.#dprQuery[1]);
      const mq = globalThis.matchMedia?.(`(resolution: ${globalThis.devicePixelRatio}dppx)`);
      if (!mq) return;
      const f = () => {
        this.#layout();
        arm();
      };
      mq.addEventListener('change', f);
      this.#dprQuery = [mq, f];
    };
    arm();
  }

  #onEngine(m) {
    if (!m) return;
    switch (m.t) {
      case 'ready':
        this.#engineResolve?.();
        break;
      case 'size':
        this.#onSize(m);
        break;
      case 'frame':
        if (!this.#hadFrame) {
          this.#hadFrame = true;
          this.#els.box.classList.add('has-frame');
          this.#render();
        }
        break;
      case 'mode':
        this.#lc.dispatch({ type: 'mode', runId: m.runId, seq: m.seq, modes: m.modes });
        break;
      case 'title':
        if (this.#runLive(m.runId) && m.title !== this.#title) {
          this.#title = m.title;
          this.dispatchEvent(new CustomEvent('gt-title', { bubbles: true, composed: true, detail: { title: m.title } }));
        }
        break;
      case 'bell':
        if (this.#runLive(m.runId)) this.dispatchEvent(new CustomEvent('gt-bell', { bubbles: true, composed: true }));
        break;
      case 'dbg':
        this.#dbg?.engine(m);
        break;
      case 'rows':
        this.#els.sr.textContent = m.rows.map((r, i) => `row ${i + 1}: ${r}`).join('\n');
        break;
      case 'link':
        if (this.#linkWait && m.seq === this.#linkWait.seq) this.#linkWait.done(m.url);
        break;
      case 'error':
        console.error('game-term:', m.message);
        if (this.state === 'loading' || this.state === 'running') {
          this.#lc.dispatch({
            type: 'fail', runId: this.#lc.state.runId,
            error: gtError('GT_RENDER_FAILED', "Couldn't draw the game", 'this browser could not set up a canvas to draw on.', 'try another browser.'),
          });
        }
        break;
      default:
    }
  }

  #runLive(runId) {
    return runId === this.#lc.state.runId && (this.state === 'running' || this.state === 'loading');
  }

  #onSize(m) {
    const prev = this.#grid;
    this.#size = { ...m.size, cols: m.cols, rows: m.rows, tooSmall: m.tooSmall };
    this.#kind = m.kind;
    this.#grid = { cols: m.cols, rows: m.rows };
    const c = this.#els.canvas;
    c.style.width = `${m.size.cssWidth}px`;
    c.style.height = `${m.size.cssHeight}px`;
    for (const f of this.#sizeWaiters.splice(0)) f(this.#size);
    if (prev && (prev.cols !== m.cols || prev.rows !== m.rows) && this.#run) {
      // One resize event per grid change; the mode-2048 report came from the screen already.
      this.#run.hostIn.port1.postMessage({ t: 'resize', cols: m.cols, rows: m.rows });
    }
    this.#renderState();
  }

  // ---- spawn -----------------------------------------------------------------------------

  async #spawn(runId) {
    const p = this.#pending;
    this.#pending = null;
    if (!p) return;
    const token = crypto.randomUUID();
    const control = new MessageChannel();
    const output = new MessageChannel();
    const hostIn = new MessageChannel();
    const termIn = new MessageChannel();
    const name = fileName(p.url);
    const run = { runId, token, control, hostIn, program: null, name };
    this.#run = run;
    control.port1.onmessage = (e) => this.#onControl(run, e.data);
    this.#engine.post({ t: 'run', runId, output: output.port1, replies: termIn.port1, ticks: p.program.type === 'wasm' }, [output.port1, termIn.port1]);
    const payload = p.program.type === 'wasm' ? { bytes: p.program.bytes } : { entry: p.program.entry, modules: p.program.modules };
    const transfer = [control.port2, output.port2, hostIn.port2, termIn.port2];
    if (p.program.type === 'wasm') transfer.push(p.program.bytes.buffer);
    const init = {
      runId, token, name, args: p.args,
      env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', GAME_TERM: VERSION },
      cols: p.size.cols, rows: p.size.rows, program: payload,
      runner: { entry: p.runner.entry, modules: p.runner.modules },
      control: control.port2, output: output.port2, inputs: [hostIn.port2, termIn.port2],
    };
    try {
      run.program = await spawnProgram({
        mode: p.trusted ? 'direct' : 'sandbox', sandboxUrl: sandboxUrl(), workerSource: workerSource(),
        init, transfer, net: p.net, parent: this.#els.box, signal: this.#abort?.signal,
        onFail: (err) => this.#lc.dispatch({ type: 'fail', runId, error: err }),
      });
      if (this.#run !== run) run.program.terminate(); // stopped while the frame was starting
    } catch (err) {
      if (this.#run !== run) return;
      this.#lc.dispatch({ type: 'fail', runId, error: err });
    }
  }

  /** The program's control port. Anything without this run's token, or from another run, is ignored. */
  #onControl(run, m) {
    if (!m || typeof m !== 'object' || m.token !== run.token || m.runId !== run.runId || this.#run !== run) return;
    const runId = run.runId;
    switch (m.t) {
      case 'started':
        this.#wasiMode = typeof m.mode === 'string' ? m.mode.slice(0, 16) : null;
        this.#lc.dispatch({ type: 'started', runId });
        break;
      case 'stderr':
        this.#stderr = (this.#stderr + new TextDecoder().decode(m.data)).slice(-8192);
        break;
      case 'exit':
        this.#lc.dispatch({ type: 'exit', runId, code: m.code });
        break;
      case 'crash': {
        const e = m.error ?? {};
        const where = stackLocation(e.stack);
        this.#lc.dispatch({
          type: 'fail', runId,
          error: gtError('GT_CRASHED', `${run.name} crashed`, `${e.name ?? 'Error'}: ${e.message ?? ''}${where ? ` (${where})` : ''}`.trim(),
            "Restart; report it to the game's author with Copy details."),
        });
        break;
      }
      case 'error':
        this.#lc.dispatch({ type: 'fail', runId, error: gtError(m.code, `${run.name} couldn't run`, m.why ?? '', m.fix ?? '') });
        break;
      default:
    }
  }

  #sendStdin(bytes) {
    const run = this.#run;
    if (!run || this.state !== 'running' || !bytes?.length) return;
    run.hostIn.port1.postMessage({ t: 'stdin', data: bytes });
  }

  // ---- input -----------------------------------------------------------------------------

  #onKeydown(e) {
    const st = this.state;
    if (st === 'idle' || st === 'exited' || st === 'error') {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.#gateStart();
      }
      return;
    }
    if (st === 'loading') {
      if (e.key === 'Escape') this.stop();
      return;
    }
    if (this.#expanded && e.key === 'Escape' && !e.repeat) {
      e.preventDefault();
      this.#setExpanded(false);
      return;
    }
    if ((e.key === 'Control' || e.key === 'Meta') && this.#lastCell) this.#linkHover(this.#lastCell);
    const t0 = this.#dbg ? performance.now() : 0;
    const used = this.#input.keydown(e);
    this.#dbg?.key(e, performance.now() - t0, used);
    if (used) e.preventDefault();
  }

  #onKeyup(e) {
    if (this.state !== 'running') return;
    if (e.key === 'Control' || e.key === 'Meta') this.#linkHover(null);
    const t0 = this.#dbg ? performance.now() : 0;
    const used = this.#input.keyup(e);
    this.#dbg?.task(performance.now() - t0);
    if (used) e.preventDefault();
  }

  #onFocus(on) {
    this.#capFocus = on;
    this.#engine?.post({ t: 'focus', on });
    if (on) {
      if (this.state === 'running') this.#focusSetup();
    } else {
      this.#input.releaseAll();
      if (this.state === 'running') this.#input.focus(false);
      this.#stopPad();
    }
    this.#renderState();
  }

  /** What a focused, running game needs: the 1004 event, the first-focus hint, the gamepad poll. */
  #focusSetup() {
    this.#input.focus(true);
    this.#firstFocusHint();
    this.#startPad();
  }

  #leave() {
    // Hold-Esc: focus moves to the toolbar; the blur releases every held key.
    const bs = [...this.#els.toolbar.querySelectorAll('button')];
    const t = bs.find((b) => !b.hidden);
    for (const b of bs) b.tabIndex = b === t ? 0 : -1;
    this.#els.toolbar.classList.add('show');
    t?.focus();
  }

  #gateStart() {
    if (this.state === 'loading' || this.state === 'running') return;
    if (!this.#src()) {
      this.#noSrc();
      return;
    }
    this.#els.cap.tabIndex = 0;
    this.#els.cap.focus({ preventScroll: true });
    this.start();
  }

  #noSrc() {
    if (!this.#warnedNoSrc) {
      this.#warnedNoSrc = true;
      console.warn('<game-term>: no game set. Add src="game.mjs" to <game-term>.');
    }
  }

  #firstFocusHint() {
    if (this.#hintShown) return;
    this.#hintShown = true;
    const text = "Tab is the game's · hold Esc to leave";
    this.#showHint(text, HINT_MS);
    const say = this.#els.hintLive;
    say.textContent = text;
    setTimeout(() => {
      say.textContent = '';
    }, HINT_MS);
  }

  #showHint(text, ms, cls = '') {
    const hint = this.#els.hint;
    hint.textContent = text;
    hint.className = `hint ${cls}`;
    hint.hidden = false;
    clearTimeout(this.#hintTimer);
    this.#hintTimer = setTimeout(() => {
      hint.hidden = true;
    }, ms);
  }

  #showToolbar() {
    this.#els.toolbar.classList.add('show');
    clearTimeout(this.#toolbarTimer);
    this.#toolbarTimer = setTimeout(() => {
      if (!this.#els.toolbar.matches(':focus-within')) this.#els.toolbar.classList.remove('show');
    }, TOOLBAR_IDLE_MS);
  }

  // ---- pointer ---------------------------------------------------------------------------

  #cell(e) {
    const s = this.#size;
    if (!s) return null;
    const r = this.#els.canvas.getBoundingClientRect();
    const cw = r.width / s.cols;
    const ch = r.height / s.rows;
    if (!(cw > 0 && ch > 0)) return null;
    const x = Math.min(s.cols - 1, Math.max(0, Math.floor((e.clientX - r.left) / cw)));
    const y = Math.min(s.rows - 1, Math.max(0, Math.floor((e.clientY - r.top) / ch)));
    return { x, y, ch };
  }

  #onPointer(e, action) {
    if (this.state !== 'running') return;
    if (e.target.closest?.('.toolbar, .panel')) return;
    const cell = this.#cell(e);
    if (!cell) return;
    this.#lastCell = cell;
    const mod = e.ctrlKey || e.metaKey;
    if (action === 'press') {
      this.#els.cap.focus({ preventScroll: true });
      if (e.pointerType === 'touch') {
        this.#touchY = e.clientY;
        return;
      }
      if (mod && e.button === 0) {
        this.#openLinkAt(cell);
        return;
      }
      this.#pointerButton = ['left', 'middle', 'right'][e.button] ?? 'left';
      try {
        this.#els.box.setPointerCapture(e.pointerId); // the release arrives even when it happens outside the box
      } catch {
        // a synthetic event has no active pointer
      }
      e.preventDefault?.();
    } else if (action === 'release') {
      if (e.pointerType === 'touch' || !this.#pointerButton) return;
      const button = this.#pointerButton;
      this.#pointerButton = null;
      this.#input.mouse({ action: 'release', button, ...cell, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey });
      return;
    } else if (action === 'move') {
      if (e.pointerType === 'touch') {
        const dy = e.clientY - this.#touchY;
        if (Math.abs(dy) >= cell.ch) {
          this.#touchY = e.clientY;
          this.#input.mouse({ action: 'wheel', button: dy > 0 ? 'up' : 'down', ...cell, shift: false, alt: false, ctrl: false });
        }
        return;
      }
      if (mod) this.#linkHover(cell);
      else this.#linkHover(null);
      this.#input.mouse({ action: 'move', button: this.#pointerButton ?? 'none', ...cell, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey });
      return;
    }
    this.#input.mouse({ action, button: this.#pointerButton ?? 'left', ...cell, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey });
  }

  #onWheel(e) {
    if (this.state !== 'running' || !this.#lc.state.modes.mouse) return; // no mouse mode: the page scrolls
    const cell = this.#cell(e);
    if (!cell) return;
    const dir = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? (e.deltaY < 0 ? 'up' : 'down') : e.deltaX < 0 ? 'wheel-left' : 'wheel-right';
    if (this.#input.mouse({ action: 'wheel', button: dir, ...cell, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey })) e.preventDefault();
  }

  #askLink(cell) {
    const seq = ++this.#linkSeq;
    return new Promise((resolve) => {
      this.#linkWait = { seq, done: resolve };
      this.#engine?.post({ t: 'link', x: cell.x, y: cell.y, seq });
      setTimeout(() => resolve(''), 500);
    });
  }

  async #openLinkAt(cell) {
    const url = await this.#askLink(cell);
    if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
  }

  async #linkHover(cell) {
    const strip = this.#els.strip;
    if (!cell) {
      if (strip.dataset.link) {
        strip.dataset.link = '';
        this.#renderState();
      }
      return;
    }
    const url = await this.#askLink(cell);
    if (/^https?:\/\//i.test(url)) {
      strip.dataset.link = url;
      strip.hidden = false;
      strip.replaceChildren(h('span', { text: `${isMac() ? 'Cmd' : 'Ctrl'}-click to open ${url}` }));
    } else if (strip.dataset.link) {
      strip.dataset.link = '';
      this.#renderState();
    }
  }

  // ---- gamepad ---------------------------------------------------------------------------

  #startPad() {
    if (this.#padRaf || this.getAttribute('gamepad') === 'off' || this.state !== 'running' || !globalThis.navigator?.getGamepads) return;
    const poll = () => {
      this.#padRaf = requestAnimationFrame(poll);
      if (this.state !== 'running' || this.getAttribute('gamepad') === 'off') return;
      this.#input.pad(Array.from(navigator.getGamepads() ?? []));
    };
    this.#padRaf = requestAnimationFrame(poll);
  }

  #stopPad() {
    if (this.#padRaf) cancelAnimationFrame(this.#padRaf);
    this.#padRaf = 0;
    this.#input?.pad([]);
  }

  // ---- fullscreen, keyboard lock, expand -------------------------------------------------

  #fullscreenAvailable() {
    return typeof this.requestFullscreen === 'function' && document.fullscreenEnabled !== false;
  }

  #onDoc(target, ev, f) {
    target.addEventListener(ev, f);
    this.#docListeners.push([target, ev, f]);
  }

  async #fullscreenChanged() {
    const on = document.fullscreenElement === this;
    if (on) {
      this.#lock = false;
      try {
        await navigator.keyboard?.lock?.();
        this.#lock = !!navigator.keyboard?.lock && document.fullscreenElement === this;
      } catch {
        this.#lock = false;
      }
      this.#showHint(this.#lock ? 'Hold Esc to exit fullscreen' : "Esc exits fullscreen · games can't use Esc here", FS_HINT_MS, 'top');
    } else {
      if (this.#lock) navigator.keyboard?.unlock?.();
      this.#lock = false;
      this.#els.hint.hidden = true;
    }
    this.#input?.releaseAll();
    this.#layout();
    this.#renderState();
  }

  #leaveFullscreenIfOurs() {
    if (document.fullscreenElement === this) document.exitFullscreen?.().catch(() => {});
  }

  #setExpanded(on) {
    if (on === this.#expanded || !this.#built) return;
    this.#expanded = on;
    this.toggleAttribute('data-expanded', on);
    const html = document.documentElement;
    if (on) {
      this.#prevHtmlOverflow = html.style.overflow;
      html.style.overflow = 'hidden';
    } else html.style.overflow = this.#prevHtmlOverflow;
    this.#els.closeBtn.hidden = !on;
    this.#els.fsBtn.hidden = on;
    this.#input?.releaseAll();
    this.#layout();
    this.#render();
    this.#els.cap.focus({ preventScroll: true });
    // after the focus: its first-focus hint must not replace this one
    if (on && matchMedia('(orientation: portrait)').matches) this.#showHint('Turn sideways for a bigger screen', 6000, 'wrap');
    else if (!on) this.#els.hint.hidden = true;
  }

  // ---- screen reader mode ----------------------------------------------------------------

  #toggleSr() {
    const on = this.#els.srBtn.getAttribute('aria-pressed') !== 'true';
    this.#els.srBtn.setAttribute('aria-pressed', String(on));
    this.#els.sr.hidden = !on;
    // Scrollable text must be keyboard-reachable. It is a tab stop only while shown, and sits after the
    // capture textarea (whose Tab goes to the program), so it never takes Tab from the game.
    if (on) this.#els.sr.tabIndex = 0;
    else this.#els.sr.removeAttribute('tabindex');
    this.#engine?.post({ t: 'rows', on });
  }

  // ---- overlays --------------------------------------------------------------------------

  #render() {
    if (!this.#built) return;
    this.#renderState();
  }

  #renderTooSmall() {
    const t = this.#els.tooSmall;
    const fs = this.#fullscreenAvailable();
    this.#keyed(t, `toosmall|${fs}`, () => h('div', { class: 'card center' }, h('div', { text: 'Too small to play here', style: 'font:12px system-ui' }),
      h('div', { class: 'btns' }, h('button', { type: 'button', class: 'primary', text: fs ? '⛶ Play fullscreen' : '⤢ Expand', onclick: this.#act(() => this.fullscreen()) }))));
    t.classList.add('over');
  }

  /** A card button's action: do it, then put the focus back on the game's input. */
  #act(f) {
    return () => {
      f();
      this.#els.cap.focus({ preventScroll: true });
    };
  }

  /** Builds el's content once per key: a rebuild would drop the focused or half-clicked button under the pointer. */
  #keyed(el, key, build) {
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.replaceChildren(build());
  }

  #copyDetails(err) {
    const text = [err.message, err.why && `Why: ${err.why}`, err.fix && `Fix: ${err.fix}`, err.code, this.#stderr && `stderr:\n${this.#stderr}`].filter(Boolean).join('\n');
    navigator.clipboard?.writeText(text).catch(() => {});
  }

  #renderState() {
    const { box, gate, panel, tooSmall, strip, toolbar, cap, live } = this.#els;
    const st = this.state;
    const name = this.#label();
    const { cols, rows } = this.#grid2();
    const gridText = `${cols || POSTER_COLS} × ${rows || POSTER_ROWS}`;
    const src = this.#src();
    const err = this.error;
    const crashed = st === 'error' && err?.code === 'GT_CRASHED';
    gate.hidden = !(st === 'idle' || st === 'loading');
    gate.tabIndex = st === 'idle' ? 0 : -1;
    cap.tabIndex = st === 'idle' || st === 'exited' || st === 'error' ? -1 : 0;
    panel.hidden = !(st === 'exited' || st === 'error');
    panel.classList.toggle('over', crashed);
    toolbar.hidden = !(st === 'running');
    // Expanded or fullscreen is the way out of "too small": there it plays small, with the rotate hint, not a card that offers the same again.
    const showTooSmall = st === 'running' && this.#size?.tooSmall && !this.#expanded && document.fullscreenElement !== this;
    tooSmall.hidden = !showTooSmall;
    if (showTooSmall) this.#renderTooSmall();
    box.classList.toggle('focused', this.#capFocus);
    box.classList.toggle('blurred', st === 'running' && !this.#capFocus && !this.#toolbarFocus);
    box.classList.toggle('crashed', crashed);
    box.classList.toggle('too-small', !!showTooSmall);
    if (crashed) box.classList.add('has-frame');
    const link = strip.dataset.link;
    const unfocused = st === 'running' && !this.#capFocus && !this.#toolbarFocus;
    if (!link) {
      strip.hidden = !unfocused || !!showTooSmall;
      if (unfocused) strip.replaceChildren(h('span', { text: 'Click to play · keys go to the page' }), h('span', { text: '⏸ focus lost' }));
    }

    if (st === 'idle') {
      gate.setAttribute('role', 'button');
      gate.setAttribute('aria-label', src ? `Play ${name}, terminal game. Press Enter to play.` : 'No game set');
      this.#keyed(gate, `idle|${src ?? ''}|${name}|${gridText}`, () => src
        ? h('div', { class: 'center' }, h('div', { class: 'title', text: name }), h('div', { class: 'play', text: '▶ Click or press Enter to play' }), h('div', { class: 'sub', text: `${gridText} · ${this.#srcName()}` }))
        : h('div', { class: 'center' }, h('div', { text: 'No game set.' }), h('div', { class: 'sub' }, 'Add ', h('span', { class: 'play', text: 'src="game.mjs"' }), ' to <game-term>.')));
    } else if (st === 'loading') {
      gate.setAttribute('role', 'status');
      gate.removeAttribute('aria-label');
      gate.dataset.key = '';
      const p = this.#progress;
      const unknown = !p || !p.total;
      const bar = h('div', { class: `bar${unknown ? ' unknown' : ''}` }, h('i', { style: unknown ? '' : `width:${Math.min(100, Math.round((p.loaded / p.total) * 100))}%` }));
      const fn = this.#srcName();
      const sizeText = p && p.total ? ` · ${kb(p.loaded)} of ${kb(p.total)}` : p ? ` · ${kb(p.loaded)}` : '';
      const slow = performance.now() - this.#loadingSince > STILL_LOADING_MS;
      gate.replaceChildren(h('div', { class: 'center' }, h('div', { text: `Loading ${fn}${sizeText}` }), bar, h('div', { class: 'sub', text: slow ? 'Still loading… · Esc cancels' : 'Esc cancels' })));
    }
    if (st === 'exited') {
      const code = this.exitCode;
      this.#keyed(panel, `exited|${name}|${code}`, () => h('div', { class: 'card center' }, h('div', {}, `${name} exited `, h('span', { class: 'd', text: `(code ${code})` })),
        h('div', { class: 'btns' }, h('button', { type: 'button', class: 'primary', text: '↻ Play again', onclick: this.#act(() => this.restart()) }),
          code !== 0 ? h('button', { type: 'button', text: 'Copy details', onclick: () => this.#copyDetails({ message: `${name} exited (code ${code})` }) }) : null)));
    } else if (st === 'error' && err) {
      const retry = err.code === 'GT_CRASHED' ? '↻ Restart' : 'Retry';
      this.#keyed(panel, `error|${err.code}|${err.message}|${err.why}|${err.fix}`, () => h('div', { class: 'card' }, h('strong', { text: err.message }),
        err.why ? h('div', { class: 'why', text: `Why: ${err.why}` }) : null,
        err.fix ? h('div', { class: 'fix', text: `Fix: ${err.fix}` }) : null,
        h('div', { class: 'btns' }, h('button', { type: 'button', class: 'primary', text: retry, onclick: this.#act(() => this.restart()) }),
          h('button', { type: 'button', text: 'Copy details', onclick: () => this.#copyDetails(err) }))));
    }
    // announce state changes only
    const say = st === 'loading' ? `Loading ${name}` : st === 'running' ? `${name} is running` : st === 'exited' ? `${name} exited with code ${this.exitCode}` : st === 'error' ? `${err?.message}. ${err?.why ?? ''}` : '';
    if (say !== this.#said) {
      this.#said = say;
      live.textContent = say;
    }
    // focus to the card's primary button when the run ended while focus was inside
    if ((st === 'exited' || st === 'error') && (this.shadowRoot.activeElement === cap || this.shadowRoot.activeElement === gate)) {
      panel.querySelector('button.primary')?.focus();
    }
  }

}

export function define(tag = 'game-term') {
  if (!customElements.get(tag)) customElements.define(tag, GameTerm);
}
