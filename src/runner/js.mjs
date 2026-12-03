// Program worker runtime for JS programs: links the module sources the host fetched into blob URLs,
// builds the cli-kit-shaped Io (docs/plans/game-term.md → API → JS program contract), and runs
// main(io, args). It runs inside the program worker, a classic blob worker made from workerSource():
// Chromium refuses module blob workers in an opaque frame, so the worker import()s blob URLs instead.
// The WASI runner (wasi.mjs) reuses lockdown() and channel().
//
// init (the worker's one message; ports transferred):
//   runId     echoed on every message, so the host drops a stale run's messages
//   name      argv[0] and the program's name in messages ("snake.mjs")
//   args      string[]; env Record<string, string>; cols, rows: the grid at start
//   program   JS: {entry, modules} from host/loader.mjs; WASI: {bytes}
//   runner    {entry, modules}: this runner's own module graph, linked by the bootstrap
//   token     a random string from the host; every control message carries it, and the host drops
//             any control message without it (the program never sees it)
//   control   port to the host:  {t: 'started' | 'stderr' | 'dropped' | 'exit' | 'crash' | 'error', runId, token, …}
//   output    port to the term worker: {t: 'out', runId, data: Uint8Array}
//   inputs    ports from the host and the term worker: {t: 'stdin', data} | {t: 'resize', cols, rows}
//             | {t: 'signal', sig} | {t: 'tick', dt} | {t: 'ack', n}
// The term worker acks each output message ({t: 'ack', n: data.length}) once applied. Past
// OUT_MAX_PENDING_BYTES unacked, output waits in the runner and the oldest unsent bytes drop
// (counted in a 'dropped' control message), so a flooding program never blocks the worker or the page.
//
// Reachable on purpose inside the worker: fetch, XMLHttpRequest, WebSocket, importScripts. The
// sandbox's CSP (connect-src from `net`, script-src blob:) contains them; fetch and XHR never send
// credentials (omitCredentials, Phase 6).

import { OUT_MAX_PENDING_BYTES, STDIN_HELD_MAX, STDOUT_FLUSH_BYTES } from '../knobs.mjs';

// Captured before any program code runs, so a program that replaces MessagePort.prototype.postMessage
// (or Reflect.apply) never sees the runner's ports.
const apply = Reflect.apply;
const portPost = globalThis.MessagePort?.prototype.postMessage;
const send = (port, msg, transfer) => apply(portPost ?? port.postMessage, port, transfer ? [msg, transfer] : [msg]);

/** Thrown by proc.exit to unwind the program's stack; the host has the code before it is thrown. */
export class ExitSignal extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.name = 'ExitSignal';
    this.code = code;
  }
}

/**
 * Globals removed before a program runs: they open connections or contexts CSP doesn't fully cover
 * (Firefox's worker EventSource ignores connect-src; ruling 2026-12-03), or reach other contexts or
 * storage. From a probe of dedicated blob workers in Chromium 131, Firefox 132, WebKit 18.2.
 * Firefox 132's worker FontFace loads ignore font-src too (Phase 6 dynamite); `fonts` (the worker's
 * FontFaceSet) is the other way to one. CSP doesn't cover WebRTC at all. `caches` stalls a Firefox
 * 132 worker in the opaque origin, so its network use can't be measured there. The table-driven
 * probe of the worker's whole network surface, per engine: e2e/fixtures/js/net-surface.mjs.
 */
export const LOCKED_GLOBALS = [
  'EventSource', 'Worker', 'SharedWorker', 'WebTransport', 'WebSocketStream', 'BroadcastChannel',
  'FontFace', 'FontFaceSet', 'fonts', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'caches',
  'webkitRequestFileSystem', 'webkitRequestFileSystemSync', 'webkitResolveLocalFileSystemSyncURL', 'webkitResolveLocalFileSystemURL',
];

/**
 * Removes LOCKED_GLOBALS from scope and from every object on its prototype chain (an accessor such as
 * `fonts` lives on WorkerGlobalScope.prototype, where its getter could still be called), and replaces
 * close() (on the scope and its prototypes) with onClose, so self.close() ends the run the runner's
 * way instead of silently killing the worker. Returns the names still reachable ([] when locked).
 */
export function lockdown(scope, onClose = () => {}) {
  const stuck = new Set(); // a prototype kept it: a getter there could still be called
  for (const name of LOCKED_GLOBALS) {
    for (let o = scope; o; o = Object.getPrototypeOf(o)) {
      if (o === Object.prototype || !Object.prototype.hasOwnProperty.call(o, name)) continue;
      try {
        delete o[name];
      } catch {
        // fall through to the shadowing property
      }
      if (!Object.prototype.hasOwnProperty.call(o, name)) continue;
      try {
        Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false });
      } catch {
        if (o !== scope) stuck.add(name);
      }
    }
    if (scope[name] !== undefined) {
      try {
        Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false });
      } catch {
        // reported below
      }
    }
  }
  const close = function close() {
    return onClose();
  };
  let closeOk = true;
  for (let o = scope; o; o = Object.getPrototypeOf(o)) {
    if (o === Object.prototype || !Object.prototype.hasOwnProperty.call(o, 'close')) continue;
    try {
      Object.defineProperty(o, 'close', { value: close, writable: false, configurable: false });
    } catch {
      closeOk = false;
    }
  }
  if (typeof scope.close === 'function' && scope.close !== close) closeOk = false;
  const left = LOCKED_GLOBALS.filter((name) => scope[name] !== undefined || stuck.has(name));
  if (!closeOk) left.push('close');
  if (!omitCredentials(scope)) left.push('credentialed fetch');
  return left;
}

/**
 * Makes fetch and XMLHttpRequest send no credentials, whatever the program asks for. The sandbox's
 * opaque origin is not enough: Firefox 132 and WebKit 18.2 sent the page's own cookies on
 * fetch(…, {credentials: "include"}) to an origin `net` listed (e2e/isolation.spec.mjs, Phase 6).
 * WebSocket handshakes can't be changed here; `net` is the embedder's choice of where they may go.
 * Returns false when it couldn't lock both.
 */
export function omitCredentials(scope) {
  let ok = true;
  const orig = scope.fetch;
  const Req = scope.Request;
  if (typeof orig === 'function' && typeof Req !== 'function') ok = false;
  else if (typeof orig === 'function') {
    const safe = function fetch(input, init) {
      return apply(orig, scope, [new Req(input, { ...(init ?? {}), credentials: 'omit' })]);
    };
    for (let o = scope; o; o = Object.getPrototypeOf(o)) {
      if (o === Object.prototype || !Object.prototype.hasOwnProperty.call(o, 'fetch')) continue;
      try {
        Object.defineProperty(o, 'fetch', { value: safe, writable: false, configurable: false });
      } catch {
        ok = false;
      }
    }
    if (scope.fetch !== safe) ok = false;
  }
  const xhr = scope.XMLHttpRequest?.prototype;
  if (xhr) {
    for (let o = xhr; o; o = Object.getPrototypeOf(o)) {
      if (o === Object.prototype || !Object.prototype.hasOwnProperty.call(o, 'withCredentials')) continue;
      try {
        Object.defineProperty(o, 'withCredentials', { get: () => false, set: () => {}, configurable: false });
      } catch {
        ok = false;
      }
    }
    try {
      const probe = new scope.XMLHttpRequest();
      probe.withCredentials = true;
      if (probe.withCredentials !== false) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}

/** Exit code as a shell sees it: an integer 0–255; not a number → 1. */
export function exitCode(code) {
  const n = code === undefined || code === null ? 0 : Number(code);
  return Number.isInteger(n) ? n & 0xff : 1;
}

function join(parts, size) {
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The worker's side of the ports. Output and stderr are coalesced per task (one message per burst of
 * writes, sooner past STDOUT_FLUSH_BYTES) and bounded by OUT_MAX_PENDING_BYTES (see the header);
 * stderr has no acks, so past the cap only its newest bytes are kept. exit, crash, and error send
 * what is left and end the run. write() returns false while output is over the cap.
 */
export function channel(init) {
  const { runId, control, output, token } = init;
  let ended = false;
  const toHost = (msg, transfer) => send(control, { ...msg, runId, token }, transfer);
  const sink = (stream, post) => {
    let parts = [];
    let size = 0;
    let queued = false;
    let inflight = 0;
    let dropped = 0;
    const flush = (force = false) => {
      queued = false;
      if (!size || (!force && inflight >= OUT_MAX_PENDING_BYTES)) return;
      const data = join(parts, size);
      parts = [];
      size = 0;
      inflight += data.length;
      post(data);
      if (dropped) {
        toHost({ t: 'dropped', stream, bytes: dropped });
        dropped = 0;
      }
    };
    const write = (bytes) => {
      if (ended || !bytes.length) return true;
      parts.push(bytes.slice());
      size += bytes.length;
      if (parts.length > 256) parts = [join(parts, size)]; // many tiny writes waiting: keep drops cheap
      while (size > OUT_MAX_PENDING_BYTES && parts.length > 1) {
        const old = parts.shift();
        size -= old.length;
        dropped += old.length;
      }
      if (size > OUT_MAX_PENDING_BYTES) {
        const cut = size - OUT_MAX_PENDING_BYTES;
        parts[0] = parts[0].subarray(cut);
        size -= cut;
        dropped += cut;
      }
      if (size >= STDOUT_FLUSH_BYTES) flush();
      else if (!queued) {
        queued = true;
        queueMicrotask(flush);
      }
      return inflight + size <= OUT_MAX_PENDING_BYTES;
    };
    const ack = (n) => {
      inflight = Math.max(0, inflight - (Number(n) || 0));
      flush();
    };
    return { write, flush, ack };
  };
  const out = sink('out', (data) => send(output, { t: 'out', runId, data }, [data.buffer]));
  const err = sink('err', (data) => toHost({ t: 'stderr', data }, [data.buffer]));
  const finish = (msg) => {
    if (ended) return false;
    out.flush(true);
    err.flush(true);
    ended = true;
    toHost(msg);
    return true;
  };
  return {
    get ended() {
      return ended;
    },
    out: out.write,
    err: err.write,
    flush() {
      out.flush();
      err.flush();
    },
    started: () => toHost({ t: 'started' }),
    exit: (code) => finish({ t: 'exit', code }),
    crash: (error) => finish({ t: 'crash', error }),
    fail: (code, why, fix) => finish({ t: 'error', code, why, fix }),
    /** Calls handler(message) for every input message until the run ends; acks are the channel's own. */
    listen(handler) {
      for (const port of init.inputs ?? []) {
        port.onmessage = (e) => {
          const m = e.data;
          if (ended || !m || typeof m !== 'object') return;
          if (m.t === 'ack') out.ack(m.n);
          else handler(m);
        };
      }
    },
  };
}

/** {name, message, stack} for the host, with blob URLs swapped back to the source URLs. */
export function describeError(err, names = new Map()) {
  const swap = (s) => {
    let t = String(s ?? '');
    for (const [blob, url] of names) t = t.split(blob).join(url);
    return t;
  };
  try {
    if (err && typeof err === 'object') {
      return { name: swap(err.name ?? 'Error'), message: swap(err.message ?? ''), stack: swap(err.stack ?? '') };
    }
    return { name: 'Error', message: swap(String(err)), stack: '' };
  } catch {
    return { name: 'Error', message: 'the program threw a value that cannot be shown', stack: '' };
  }
}

function events() {
  const map = new Map();
  const list = (ev) => [...(map.get(ev) ?? [])];
  return {
    on(ev, f) {
      if (typeof f !== 'function') return;
      const a = map.get(ev);
      if (a) a.push(f);
      else map.set(ev, [f]);
    },
    off(ev, f) {
      const a = map.get(ev);
      const i = a ? a.lastIndexOf(f) : -1;
      if (i >= 0) a.splice(i, 1);
    },
    list,
    count: (ev) => map.get(ev)?.length ?? 0,
    emit(ev, ...args) {
      for (const f of list(ev)) f(...args);
    },
  };
}

const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

/**
 * Builds the Io for one run, Node-like where cli-kit relies on it: stdin starts paused and holds
 * input until a 'data' listener or resume(); a listener throwing reaches uncaughtException.
 * After main resolves without a number the run stays alive while an io timer or a global timer
 * (pending(), from trackTimers) is pending or stdin flows to a 'data' listener, then exits 0 (Node's
 * event-loop rule). Returns {io, deliver, resize, signal, uncaught, mainDone, poke, exit}.
 */
export function createIo(init, ch, scope = globalThis, describe = describeError, pending = () => 0) {
  const enc = new TextEncoder();
  const bytes = (s) => {
    if (typeof s === 'string') return enc.encode(s);
    if (s instanceof Uint8Array) return s;
    if (ArrayBuffer.isView(s)) return new Uint8Array(s.buffer, s.byteOffset, s.byteLength);
    if (s instanceof ArrayBuffer) return new Uint8Array(s);
    return enc.encode(String(s));
  };
  const stdinEv = events();
  const stdoutEv = events();
  const procEv = events();
  const timers = new Set();
  let paused = true;
  let explicitPause = false;
  let held = [];
  let heldSize = 0;
  let drainQueued = false;
  let mainDone = false;
  let idleQueued = false;
  let exiting = false;

  const flowing = () => !paused && stdinEv.count('data') > 0;
  // A listener that throws doesn't strand the rest: delivery goes on, the first error is reported once.
  const drain = () => {
    drainQueued = false;
    let thrown = null;
    while (held.length && flowing() && !ch.ended) {
      const b = held.shift();
      heldSize -= b.length;
      try {
        stdinEv.emit('data', b);
      } catch (err) {
        thrown ??= { err };
      }
    }
    if (thrown) uncaught(thrown.err);
  };
  const queueDrain = () => {
    if (!drainQueued && held.length) {
      drainQueued = true;
      queueMicrotask(drain);
    }
  };
  const queueIdle = () => {
    if (!mainDone || idleQueued) return;
    idleQueued = true;
    queueMicrotask(() => {
      idleQueued = false;
      if (mainDone && !timers.size && !pending() && !flowing() && !ch.ended) quietExit(0);
    });
  };
  const changed = () => {
    queueDrain();
    queueIdle();
  };

  function exit(code) {
    const c = exitCode(code);
    if (!exiting) {
      exiting = true;
      for (const f of procEv.list('exit')) {
        try {
          f(c);
        } catch {
          // an exit listener can't stop the exit
        }
      }
      ch.exit(c);
    }
    throw new ExitSignal(c);
  }
  const quietExit = (code) => {
    try {
      exit(code);
    } catch {
      // the ExitSignal has no program stack to unwind here
    }
  };

  const stdin = {
    isTTY: true,
    isRaw: false,
    setRawMode(on) {
      stdin.isRaw = !!on;
      return stdin;
    },
    resume() {
      paused = false;
      explicitPause = false;
      changed();
      return stdin;
    },
    pause() {
      paused = true;
      explicitPause = true;
      changed();
      return stdin;
    },
    on(ev, f) {
      stdinEv.on(ev, f);
      if (ev === 'data' && !explicitPause) paused = false;
      changed();
      return stdin;
    },
    off(ev, f) {
      stdinEv.off(ev, f);
      changed();
      return stdin;
    },
  };
  // false while output is over OUT_MAX_PENDING_BYTES (Node's backpressure answer; nothing blocks).
  const writer = (sink) => (s, a, b) => {
    const ok = sink(bytes(s));
    const cb = typeof a === 'function' ? a : typeof b === 'function' ? b : null;
    if (cb) queueMicrotask(() => cb());
    return ok !== false;
  };
  function uncaught(err) {
    if (err instanceof ExitSignal || ch.ended) return;
    const listeners = procEv.list('uncaughtException');
    if (!listeners.length) {
      ch.crash(describe(err));
      return;
    }
    for (const f of listeners) {
      try {
        f(err);
      } catch (again) {
        if (!(again instanceof ExitSignal)) ch.crash(describe(again));
        return;
      }
    }
  }
  const stdout = {
    isTTY: true,
    columns: init.cols,
    rows: init.rows,
    write: writer(ch.out),
    on(ev, f) {
      stdoutEv.on(ev, f);
      return stdout;
    },
    off(ev, f) {
      stdoutEv.off(ev, f);
      return stdout;
    },
  };
  const stderr = { write: writer(ch.err) };
  const proc = {
    on(ev, f) {
      procEv.on(ev, f);
      return proc;
    },
    off(ev, f) {
      procEv.off(ev, f);
      return proc;
    },
    exit,
  };
  const io = {
    stdin,
    stdout,
    stderr,
    env: { ...(init.env ?? {}) },
    proc,
    now: () => scope.performance.now(),
    setTimeout(f, ms, ...args) {
      const id = scope.setTimeout(() => {
        timers.delete(id);
        queueIdle();
        f(...args);
      }, ms);
      timers.add(id);
      return id;
    },
    clearTimeout(id) {
      scope.clearTimeout(id);
      if (timers.delete(id)) queueIdle();
    },
  };

  return {
    io,
    /** stdin bytes from the host or the term worker, in arrival order. */
    deliver(data) {
      if (ch.ended || !(data instanceof Uint8Array) || !data.length) return;
      if (flowing() && !held.length) {
        stdinEv.emit('data', data);
        return;
      }
      held.push(data);
      heldSize += data.length;
      while (heldSize > STDIN_HELD_MAX && held.length > 1) heldSize -= held.shift().length;
      queueDrain();
    },
    resize(cols, rows) {
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return;
      if (cols === stdout.columns && rows === stdout.rows) return;
      stdout.columns = cols;
      stdout.rows = rows;
      stdoutEv.emit('resize');
    },
    signal(sig) {
      if (!(sig in SIGNALS)) return;
      if (procEv.count(sig)) procEv.emit(sig, sig);
      else quietExit(128 + SIGNALS[sig]);
    },
    /** An uncaught error or rejection: uncaughtException listeners, else the run ends as a crash. */
    uncaught,
    /** A global timer started or ended: re-check whether the run went idle. */
    poke: queueIdle,
    exit,
    /** main resolved: a number exits with it; anything else waits for the run to go idle. */
    mainDone(result) {
      if (typeof result === 'number') {
        quietExit(result);
        return;
      }
      mainDone = true;
      queueIdle();
    },
  };
}

/**
 * Rewrites each module's import specifiers to the blob URLs of its dependencies, deepest first.
 * modules: [{url, text, imports: [{start, end, url}]}]; toUrl(text, url) makes one module's URL.
 * Returns {entry, names}: the entry's URL and a Map from made URL back to source URL.
 * Self-contained (no outer references) because workerSource() inlines it by its source text.
 */
export function linkModules(modules, entry, toUrl) {
  const byUrl = new Map(modules.map((m) => [m.url, m]));
  const made = new Map();
  const names = new Map();
  const open = new Set(); // on the stack, its imports being made
  const stack = [entry]; // iterative, so a long chain can't overflow the call stack
  while (stack.length) {
    const url = stack[stack.length - 1];
    if (made.has(url)) {
      stack.pop();
      continue;
    }
    const m = byUrl.get(url);
    if (!m) throw new Error(`module ${url} was not sent`);
    const missing = m.imports.filter((imp) => !made.has(imp.url));
    if (missing.length) {
      if (open.has(url)) throw new Error(`import cycle at ${url}`);
      open.add(url);
      for (const imp of missing) {
        if (open.has(imp.url)) throw new Error(`import cycle at ${imp.url}`);
        stack.push(imp.url);
      }
      continue;
    }
    const imports = [...m.imports].sort((a, b) => a.start - b.start);
    let text = '';
    let at = 0;
    for (const imp of imports) {
      text += m.text.slice(at, imp.start) + JSON.stringify(made.get(imp.url));
      at = imp.end;
    }
    text += m.text.slice(at);
    const out = toUrl(text, url);
    made.set(url, out);
    names.set(out, url);
    open.delete(url);
    stack.pop();
  }
  return { entry: made.get(entry), names };
}

// The classic worker's whole script: takes one init, links the runner it was sent, and hands over.
// Self-contained for the same reason as linkModules.
function bootstrap(scope, link) {
  const apply = Reflect.apply; // captured before any program code, like the runner's own
  const post = MessagePort.prototype.postMessage;
  scope.onmessage = async (e) => {
    scope.onmessage = null;
    const init = e.data;
    const toUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    try {
      const runner = await import(link(init.runner.modules, init.runner.entry, toUrl).entry);
      await runner.run(scope, init);
    } catch (err) {
      const error = { name: String(err?.name ?? 'Error'), message: String(err?.message ?? err), stack: String(err?.stack ?? '') };
      apply(post, init.control, [{ t: 'crash', runId: init.runId, token: init.token, error }]);
    }
  };
}

/** Source text of the program worker: a classic script, to be made into a blob worker. */
export function workerSource() {
  return `'use strict';\nconst linkModules = ${linkModules};\n(${bootstrap})(self, linkModules);\n`;
}

/**
 * Wraps scope's setTimeout/setInterval/requestAnimationFrame and their clears (before the program
 * runs) to count what is pending, so a program whose main returns early stays alive while it has
 * timers, as in Node. changed() runs whenever the count may have dropped.
 */
export function trackTimers(scope, changed = () => {}) {
  const timers = new Set(); // setTimeout and setInterval share ids, and either clear clears both
  const frames = new Set(); // requestAnimationFrame ids are their own space
  const wrapSet = (name, live, repeats) => {
    const set = scope[name];
    if (typeof set !== 'function') return;
    scope[name] = function (f, ...rest) {
      if (typeof f !== 'function') return apply(set, scope, [f, ...rest]);
      let id;
      const cb = function (...a) {
        if (!repeats) {
          live.delete(id);
          changed();
        }
        return apply(f, this, a);
      };
      id = apply(set, scope, [cb, ...rest]);
      live.add(id);
      return id;
    };
  };
  const wrapClear = (name, live) => {
    const clear = scope[name];
    if (typeof clear !== 'function') return;
    scope[name] = function (id) {
      apply(clear, scope, [id]);
      if (live.delete(id)) changed();
    };
  };
  wrapSet('setTimeout', timers, false);
  wrapSet('setInterval', timers, true);
  wrapClear('clearTimeout', timers);
  wrapClear('clearInterval', timers);
  wrapSet('requestAnimationFrame', frames, false);
  wrapClear('cancelAnimationFrame', frames);
  return { pending: () => timers.size + frames.size };
}

/** Runs a JS program in this worker. scope is the worker global. */
export async function run(scope, init) {
  const ch = channel(init);
  let rt = null;
  // self.close() exits 0 the way proc.exit(0) does: exit listeners, then the code to the host.
  const left = lockdown(scope, () => (rt ? rt.exit(0) : ch.exit(0)));
  if (left.length) {
    ch.crash({ name: 'Error', message: `the sandbox couldn't remove ${left.join(', ')}`, stack: '' });
    return;
  }
  let names = new Map();
  const timers = trackTimers(scope, () => rt?.poke());
  rt = createIo(init, ch, scope, (err) => describeError(err, names), timers.pending);
  ch.listen((m) => {
    if (m.t === 'stdin') rt.deliver(m.data);
    else if (m.t === 'resize') rt.resize(m.cols, m.rows);
    else if (m.t === 'signal') rt.signal(m.sig);
  });
  scope.addEventListener('error', (e) => {
    e.preventDefault();
    rt.uncaught(e.error ?? new Error(e.message));
  });
  scope.addEventListener('unhandledrejection', (e) => {
    e.preventDefault();
    rt.uncaught(e.reason);
  });

  let mod;
  try {
    const toUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    const linked = linkModules(init.program.modules, init.program.entry, toUrl);
    names = linked.names;
    mod = await import(linked.entry);
  } catch (err) {
    if (err instanceof SyntaxError) {
      ch.fail('GT_BAD_PROGRAM', `${init.name} has a syntax error: ${describeError(err, names).message}`,
        'fix the syntax error (or build it for this browser), then reload.');
    } else rt.uncaught(err);
    return;
  }
  if (typeof mod?.default !== 'function') {
    ch.fail('GT_BAD_PROGRAM', `${init.name} has no default export function.`, 'add export default (io, args) => main(io, args).');
    return;
  }
  ch.started();
  let result;
  try {
    result = await mod.default(rt.io, [...(init.args ?? [])]);
  } catch (err) {
    rt.uncaught(err);
    return;
  }
  rt.mainDone(result);
}
