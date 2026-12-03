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
//   control   port to the host:  {t: 'started' | 'stderr' | 'exit' | 'crash' | 'error', runId, …}
//   output    port to the term worker: {t: 'out', runId, data: Uint8Array}
//   inputs    ports from the host and the term worker: {t: 'stdin', data} | {t: 'resize', cols, rows}
//             | {t: 'signal', sig} | {t: 'tick', dt}

import { STDIN_HELD_MAX, STDOUT_FLUSH_BYTES } from '../knobs.mjs';

/** Thrown by proc.exit to unwind the program's stack; the host has the code before it is thrown. */
export class ExitSignal extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.name = 'ExitSignal';
    this.code = code;
  }
}

/** Globals removed before a program runs (Firefox's worker EventSource ignores connect-src; ruling 2026-12-03). */
export const LOCKED_GLOBALS = ['EventSource', 'Worker', 'SharedWorker'];

/** Removes LOCKED_GLOBALS from scope. Returns the names still reachable ([] when locked). */
export function lockdown(scope) {
  for (const name of LOCKED_GLOBALS) {
    try {
      delete scope[name];
    } catch {
      // fall through to the shadowing property
    }
    if (scope[name] !== undefined) {
      try {
        Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false });
      } catch {
        // reported below
      }
    }
  }
  return LOCKED_GLOBALS.filter((name) => scope[name] !== undefined);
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
 * writes, sooner past STDOUT_FLUSH_BYTES); exit, crash, and error flush them first and end the run.
 */
export function channel(init) {
  const { runId, control, output } = init;
  let ended = false;
  const sink = (send) => {
    let parts = [];
    let size = 0;
    let queued = false;
    const flush = () => {
      queued = false;
      if (!size) return;
      const data = join(parts, size);
      parts = [];
      size = 0;
      send(data);
    };
    const write = (bytes) => {
      if (ended || !bytes.length) return;
      parts.push(bytes.slice());
      size += bytes.length;
      if (size >= STDOUT_FLUSH_BYTES) flush();
      else if (!queued) {
        queued = true;
        queueMicrotask(flush);
      }
    };
    return { write, flush };
  };
  const out = sink((data) => output.postMessage({ t: 'out', runId, data }, [data.buffer]));
  const err = sink((data) => control.postMessage({ t: 'stderr', runId, data }, [data.buffer]));
  const finish = (msg) => {
    if (ended) return false;
    out.flush();
    err.flush();
    ended = true;
    control.postMessage({ ...msg, runId });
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
    started: () => control.postMessage({ t: 'started', runId }),
    exit: (code) => finish({ t: 'exit', code }),
    crash: (error) => finish({ t: 'crash', error }),
    fail: (code, why, fix) => finish({ t: 'error', code, why, fix }),
    /** Calls handler(message) for every input message until the run ends. */
    listen(handler) {
      for (const port of init.inputs ?? []) {
        port.onmessage = (e) => {
          if (!ended && e.data && typeof e.data === 'object') handler(e.data);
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
 * After main resolves without a number the run stays alive while an io timer is pending or stdin
 * flows to a 'data' listener, then exits 0 (Node's event-loop rule, for the handles io owns).
 * Returns {io, deliver, resize, signal, uncaught, mainDone}.
 */
export function createIo(init, ch, scope = globalThis, describe = describeError) {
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
  const drain = () => {
    drainQueued = false;
    while (held.length && flowing() && !ch.ended) {
      const b = held.shift();
      heldSize -= b.length;
      stdinEv.emit('data', b);
    }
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
      if (mainDone && !timers.size && !flowing() && !ch.ended) quietExit(0);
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
  const writer = (send) => (s, a, b) => {
    send(bytes(s));
    const cb = typeof a === 'function' ? a : typeof b === 'function' ? b : null;
    if (cb) queueMicrotask(() => cb());
    return true;
  };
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
    uncaught(err) {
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
    },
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
  const visiting = new Set();
  const make = (url) => {
    if (made.has(url)) return made.get(url);
    const m = byUrl.get(url);
    if (!m) throw new Error(`module ${url} was not sent`);
    if (visiting.has(url)) throw new Error(`import cycle at ${url}`);
    visiting.add(url);
    const imports = [...m.imports].sort((a, b) => a.start - b.start);
    let text = '';
    let at = 0;
    for (const imp of imports) {
      text += m.text.slice(at, imp.start) + JSON.stringify(make(imp.url));
      at = imp.end;
    }
    text += m.text.slice(at);
    visiting.delete(url);
    const out = toUrl(text, url);
    made.set(url, out);
    names.set(out, url);
    return out;
  };
  return { entry: make(entry), names };
}

// The classic worker's whole script: takes one init, links the runner it was sent, and hands over.
// Self-contained for the same reason as linkModules.
function bootstrap(scope, link) {
  scope.onmessage = async (e) => {
    scope.onmessage = null;
    const init = e.data;
    const toUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    try {
      const runner = await import(link(init.runner.modules, init.runner.entry, toUrl).entry);
      await runner.run(scope, init);
    } catch (err) {
      const error = { name: String(err?.name ?? 'Error'), message: String(err?.message ?? err), stack: String(err?.stack ?? '') };
      init.control.postMessage({ t: 'crash', runId: init.runId, error });
    }
  };
}

/** Source text of the program worker: a classic script, to be made into a blob worker. */
export function workerSource() {
  return `'use strict';\nconst linkModules = ${linkModules};\n(${bootstrap})(self, linkModules);\n`;
}

/** Runs a JS program in this worker. scope is the worker global. */
export async function run(scope, init) {
  const ch = channel(init);
  const left = lockdown(scope);
  if (left.length) {
    ch.crash({ name: 'Error', message: `the sandbox couldn't remove ${left.join(', ')}`, stack: '' });
    return;
  }
  let names = new Map();
  const rt = createIo(init, ch, scope, (err) => describeError(err, names));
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
      ch.fail('GT_BAD_PROGRAM', `${init.name} isn't a JavaScript module this browser can run: ${describeError(err, names).message}`,
        'bundle it (esbuild --bundle).');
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
