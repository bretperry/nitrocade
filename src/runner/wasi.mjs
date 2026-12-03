// Program worker runtime for WASI preview1 programs (docs/plans/game-term.md → API → WASI contract).
// fd 0/1/2 are the tty, poll_oneoff covers stdin readiness and clocks, no filesystem. The mode comes
// from the exports:
//   reactor   gt_tick(dt_ms: f64) (plus _initialize, called once): gt_tick runs once per tick message
//             from the term worker's rAF; fd_read never waits (EAGAIN when stdin is empty)
//   asyncify  _start plus the asyncify_* exports: a read or poll that must wait unwinds the stack,
//             the worker awaits input or the clock, then rewinds
//   blocking  _start only: needs JSPI (WebAssembly.Suspending); without it the run ends as
//             GT_UNSUPPORTED before the program starts
// Exit is proc_exit(code) in every mode; a _start that returns exits 0.

import { channel, lockdown, describeError, exitCode } from './js.mjs';
import { ASYNCIFY_DATA_BYTES, STDIN_HELD_MAX } from '../knobs.mjs';

export const ERRNO = { SUCCESS: 0, AGAIN: 6, BADF: 8, FAULT: 21, INVAL: 28, NOSYS: 52, SPIPE: 70 };
const FILETYPE_CHARACTER_DEVICE = 2;
const FDFLAGS_NONBLOCK = 4;
// fd_read | fd_fdstat_set_flags | fd_write | poll_fd_readwrite: no seek or tell, so isatty() is true.
const TTY_RIGHTS = (1n << 1n) | (1n << 3n) | (1n << 6n) | (1n << 27n);
const ASYNCIFY_EXPORTS = ['asyncify_start_unwind', 'asyncify_stop_unwind', 'asyncify_start_rewind', 'asyncify_stop_rewind', 'asyncify_get_state'];
const PAGE = 65536;

/** Thrown by proc_exit to leave the wasm stack. */
export class WasiExit extends Error {
  constructor(code) {
    super(`proc_exit(${code})`);
    this.name = 'WasiExit';
    this.code = code;
  }
}

/** 'reactor' | 'asyncify' | 'blocking' | null, from a module's export names. */
export function detectMode(exportNames) {
  const has = (n) => exportNames.includes(n);
  if (has('gt_tick')) return 'reactor';
  if (!has('_start')) return null;
  return ASYNCIFY_EXPORTS.every(has) ? 'asyncify' : 'blocking';
}

/** True when this engine has JS Promise Integration (the standard API). */
export const hasJspi = (W = globalThis.WebAssembly) => typeof W?.Suspending === 'function' && typeof W?.promising === 'function';

/** stdin bytes waiting for the program, with waiters woken by new data. */
export function stdinQueue(max = STDIN_HELD_MAX) {
  let chunks = [];
  let size = 0;
  const waiters = new Set();
  return {
    get size() {
      return size;
    },
    push(data) {
      if (!(data instanceof Uint8Array) || !data.length) return;
      chunks.push(data);
      size += data.length;
      while (size > max && chunks.length > 1) size -= chunks.shift().length;
      for (const w of [...waiters]) w();
    },
    /** Up to n bytes, consumed. */
    take(n) {
      const out = new Uint8Array(Math.min(n, size));
      let at = 0;
      while (at < out.length) {
        const c = chunks[0];
        const k = Math.min(c.length, out.length - at);
        out.set(c.subarray(0, k), at);
        at += k;
        if (k === c.length) chunks.shift();
        else chunks[0] = c.subarray(k);
      }
      size -= out.length;
      return out;
    },
    /** Resolves on new data or at deadline (a performance.now() time; Infinity waits for data only). */
    wait(deadline = Infinity) {
      return new Promise((resolve) => {
        let timer = null;
        const done = () => {
          waiters.delete(done);
          if (timer !== null) clearTimeout(timer);
          resolve();
        };
        waiters.add(done);
        if (deadline !== Infinity) timer = setTimeout(done, Math.max(0, deadline - performance.now()));
      });
    },
  };
}

/**
 * The wasi_snapshot_preview1 imports for one run. Ops that may wait (fd_read, poll_oneoff) return an
 * errno, or {wait: Promise} when the mode lets them wait; the mode's wrapper turns that into
 * Asyncify unwinding or a JSPI suspension.
 */
export function createWasi({ args, env, stdin, ch, mode }) {
  const enc = new TextEncoder();
  let memory = null;
  let instance = null;
  const view = () => new DataView(memory.buffer);
  const argList = args.map((a) => enc.encode(`${a}\0`));
  const envList = Object.entries(env).map(([k, v]) => enc.encode(`${k}=${v}\0`));
  const sizes = (list, pCount, pSize) => {
    const v = view();
    v.setUint32(pCount, list.length, true);
    v.setUint32(pSize, list.reduce((n, b) => n + b.length, 0), true);
    return ERRNO.SUCCESS;
  };
  const fill = (list, pPtrs, pBuf) => {
    const v = view();
    const mem = new Uint8Array(memory.buffer);
    let at = pBuf;
    list.forEach((b, i) => {
      v.setUint32(pPtrs + i * 4, at, true);
      mem.set(b, at);
      at += b.length;
    });
    return ERRNO.SUCCESS;
  };
  const isTty = (fd) => fd === 0 || fd === 1 || fd === 2;
  const nowNs = (id) => {
    const ms = id === 0 ? performance.timeOrigin + performance.now() : performance.now();
    return BigInt(Math.round(ms * 1e6));
  };

  const readNow = (iovs, n, pRead) => {
    const v = view();
    let total = 0;
    for (let i = 0; i < n && stdin.size; i++) {
      const ptr = v.getUint32(iovs + i * 8, true);
      const len = v.getUint32(iovs + i * 8 + 4, true);
      const b = stdin.take(len);
      new Uint8Array(memory.buffer).set(b, ptr);
      total += b.length;
      if (b.length < len) break;
    }
    view().setUint32(pRead, total, true);
    return ERRNO.SUCCESS;
  };

  let pollMemo = null; // deadlines of a poll that is waiting, so its re-invocation keeps them
  const poll = (inPtr, outPtr, nsubs, pEvents) => {
    if (nsubs === 0) return ERRNO.INVAL;
    const v = view();
    const now = performance.now();
    const memo = pollMemo && pollMemo.inPtr === inPtr && pollMemo.nsubs === nsubs ? pollMemo : null;
    const subs = [];
    for (let i = 0; i < nsubs; i++) {
      const s = inPtr + i * 48;
      const sub = { userdata: v.getBigUint64(s, true), tag: v.getUint8(s + 8), fd: v.getUint32(s + 16, true) };
      if (sub.tag === 0) {
        sub.id = sub.fd;
        const timeout = Number(v.getBigUint64(s + 24, true)) / 1e6;
        const abs = v.getUint16(s + 40, true) & 1;
        sub.deadline = memo ? memo.deadlines[i] : abs ? (sub.id === 0 ? timeout - performance.timeOrigin : timeout) : now + timeout;
      }
      subs.push(sub);
    }
    const ready = [];
    for (const sub of subs) {
      if (sub.tag === 0) {
        if (sub.id > 3) ready.push({ sub, error: ERRNO.INVAL });
        else if (now >= sub.deadline) ready.push({ sub, error: 0 });
      } else if (sub.tag === 1) {
        if (sub.fd !== 0) ready.push({ sub, error: ERRNO.BADF });
        else if (stdin.size) ready.push({ sub, error: 0, nbytes: stdin.size });
      } else if (sub.tag === 2) {
        ready.push({ sub, error: sub.fd === 1 || sub.fd === 2 ? 0 : ERRNO.BADF });
      } else ready.push({ sub, error: ERRNO.INVAL });
    }
    if (!ready.length && mode !== 'reactor') {
      pollMemo = { inPtr, nsubs, deadlines: subs.map((s) => s.deadline) };
      const next = Math.min(...subs.map((s) => (s.tag === 0 ? s.deadline : Infinity)));
      ch.flush();
      return { wait: stdin.wait(next) };
    }
    // A reactor never waits: its clocks fire now.
    if (!ready.length) for (const sub of subs) if (sub.tag === 0) ready.push({ sub, error: 0 });
    pollMemo = null;
    const w = view();
    ready.forEach(({ sub, error, nbytes = 0 }, i) => {
      const e = outPtr + i * 32;
      for (let k = 0; k < 32; k += 4) w.setUint32(e + k, 0, true);
      w.setBigUint64(e, sub.userdata, true);
      w.setUint16(e + 8, error, true);
      w.setUint8(e + 10, sub.tag);
      w.setBigUint64(e + 16, BigInt(nbytes), true);
    });
    w.setUint32(pEvents, ready.length, true);
    return ERRNO.SUCCESS;
  };

  const fdRead = (fd, iovs, n, pRead) => {
    if (fd !== 0) return ERRNO.BADF;
    if (stdin.size) return readNow(iovs, n, pRead);
    if (mode === 'reactor') return ERRNO.AGAIN;
    ch.flush();
    return { wait: stdin.wait() };
  };

  const impl = {
    args_sizes_get: (pc, ps) => sizes(argList, pc, ps),
    args_get: (pp, pb) => fill(argList, pp, pb),
    environ_sizes_get: (pc, ps) => sizes(envList, pc, ps),
    environ_get: (pp, pb) => fill(envList, pp, pb),
    clock_res_get(id, pRes) {
      if (id > 3) return ERRNO.INVAL;
      view().setBigUint64(pRes, id === 0 ? 1000000n : 1000n, true);
      return ERRNO.SUCCESS;
    },
    clock_time_get(id, _precision, pTime) {
      if (id > 3) return ERRNO.INVAL;
      view().setBigUint64(pTime, nowNs(id), true);
      return ERRNO.SUCCESS;
    },
    fd_write(fd, iovs, n, pWritten) {
      if (fd !== 1 && fd !== 2) return ERRNO.BADF;
      const v = view();
      let total = 0;
      for (let i = 0; i < n; i++) {
        const ptr = v.getUint32(iovs + i * 8, true);
        const len = v.getUint32(iovs + i * 8 + 4, true);
        if (!len) continue;
        (fd === 1 ? ch.out : ch.err)(new Uint8Array(memory.buffer, ptr, len));
        total += len;
      }
      view().setUint32(pWritten, total, true);
      return ERRNO.SUCCESS;
    },
    fd_read: fdRead,
    poll_oneoff: poll,
    fd_fdstat_get(fd, p) {
      if (!isTty(fd)) return ERRNO.BADF;
      const v = view();
      v.setUint8(p, FILETYPE_CHARACTER_DEVICE);
      v.setUint8(p + 1, 0);
      v.setUint16(p + 2, fd === 0 && mode === 'reactor' ? FDFLAGS_NONBLOCK : 0, true);
      v.setUint32(p + 4, 0, true);
      v.setBigUint64(p + 8, TTY_RIGHTS, true);
      v.setBigUint64(p + 16, 0n, true);
      return ERRNO.SUCCESS;
    },
    fd_fdstat_set_flags: (fd) => (isTty(fd) ? ERRNO.SUCCESS : ERRNO.BADF),
    fd_filestat_get(fd, p) {
      if (!isTty(fd)) return ERRNO.BADF;
      new Uint8Array(memory.buffer, p, 64).fill(0);
      view().setUint8(p + 16, FILETYPE_CHARACTER_DEVICE);
      return ERRNO.SUCCESS;
    },
    fd_prestat_get: () => ERRNO.BADF,
    fd_prestat_dir_name: () => ERRNO.BADF,
    fd_close: (fd) => (isTty(fd) ? ERRNO.SUCCESS : ERRNO.BADF),
    fd_seek: (fd) => (isTty(fd) ? ERRNO.SPIPE : ERRNO.BADF),
    fd_tell: (fd) => (isTty(fd) ? ERRNO.SPIPE : ERRNO.BADF),
    sched_yield: () => ERRNO.SUCCESS,
    random_get(ptr, len) {
      ptr >>>= 0; // wasm i32s arrive signed; these are an unsigned address and size
      len >>>= 0;
      if (ptr + len > memory.buffer.byteLength) return ERRNO.FAULT;
      for (let at = 0; at < len; at += PAGE) crypto.getRandomValues(new Uint8Array(memory.buffer, ptr + at, Math.min(PAGE, len - at)));
      return ERRNO.SUCCESS;
    },
    proc_exit(code) {
      throw new WasiExit(exitCode(code >>> 0));
    },
  };

  // Asyncify: a waiting op starts an unwind; runAsyncify awaits, then rewinds into the same call.
  let dataPtr = 0;
  let waiting = null;
  const viaAsyncify = (op) => (...a) => {
    const ex = instance.exports;
    if (ex.asyncify_get_state() === 2) ex.asyncify_stop_rewind();
    const r = op(...a);
    if (typeof r === 'number') return r;
    const v = view();
    v.setInt32(dataPtr, dataPtr + 8, true);
    v.setInt32(dataPtr + 4, dataPtr + ASYNCIFY_DATA_BYTES, true);
    waiting = r.wait;
    ex.asyncify_start_unwind(dataPtr);
    return 0;
  };
  const viaJspi = (op) => new WebAssembly.Suspending(async (...a) => {
    for (;;) {
      const r = op(...a);
      if (typeof r === 'number') return r;
      await r.wait;
    }
  });

  return {
    impl, // the raw functions, for tests
    /** The import object for module: every preview1 function it imports; unknown ones return ENOSYS. */
    imports(module) {
      const wrap = mode === 'asyncify' ? viaAsyncify : mode === 'blocking' ? viaJspi : (op) => op;
      const ns = {};
      for (const imp of WebAssembly.Module.imports(module)) {
        if (imp.module !== 'wasi_snapshot_preview1' || imp.kind !== 'function') continue;
        const f = impl[imp.name];
        if (!f) ns[imp.name] = () => ERRNO.NOSYS;
        else ns[imp.name] = imp.name === 'fd_read' || imp.name === 'poll_oneoff' ? wrap(f) : f;
      }
      return { wasi_snapshot_preview1: ns };
    },
    bind(inst) {
      instance = inst;
      memory = inst.exports.memory;
    },
    /** Calls export name, unwinding and rewinding around each wait until it returns or throws. */
    async runAsyncify(name) {
      const ex = instance.exports;
      dataPtr = memory.grow(ASYNCIFY_DATA_BYTES / PAGE) * PAGE;
      for (;;) {
        ex[name]();
        if (!waiting) return;
        ex.asyncify_stop_unwind();
        const w = waiting;
        waiting = null;
        await w;
        ex.asyncify_start_rewind(dataPtr);
      }
    },
  };
}

// Coalesces tick messages: ticks that queued while gt_tick ran become one call with their summed dt.
function ticker(call) {
  const kick = new MessageChannel();
  let acc = 0;
  let queued = false;
  kick.port1.onmessage = () => {
    queued = false;
    const dt = acc;
    acc = 0;
    call(dt);
  };
  const push = (dt) => {
    const n = Number(dt);
    if (!(n >= 0) || n === Infinity) return;
    acc += n;
    if (!queued) {
      queued = true;
      kick.port2.postMessage(0);
    }
  };
  push.stop = () => {
    kick.port1.close();
    kick.port2.close();
  };
  return push;
}

/** Runs a WASI program in this worker. scope is the worker global. */
export async function run(scope, init) {
  const ch = channel(init);
  const left = lockdown(scope, () => ch.exit(0));
  if (left.length) {
    ch.crash({ name: 'Error', message: `the sandbox couldn't remove ${left.join(', ')}`, stack: '' });
    return;
  }
  const name = init.name;
  const bad = (why, fix) => ch.fail('GT_BAD_PROGRAM', why, fix);
  const stdin = stdinQueue();
  let tick = null;
  ch.listen((m) => {
    if (m.t === 'stdin') stdin.push(m.data);
    else if (m.t === 'tick') tick?.(m.dt);
  });

  let module;
  try {
    module = await WebAssembly.compile(init.program.bytes);
  } catch (err) {
    bad(`${name} isn't a WebAssembly module this browser can compile: ${err.message}`, 'rebuild it for wasm32-wasip1.');
    return;
  }
  const mode = detectMode(WebAssembly.Module.exports(module).map((e) => e.name));
  if (!mode) {
    bad(`${name} exports neither _start nor gt_tick.`, 'build a WASI command, or export gt_tick(dt_ms: f64) from a reactor.');
    return;
  }
  const foreign = WebAssembly.Module.imports(module).find((i) => i.module !== 'wasi_snapshot_preview1');
  if (foreign) {
    bad(`${name} imports ${foreign.module}.${foreign.name}, which WASI preview1 doesn't provide.`,
      'build it for wasm32-wasip1 with no other host imports.');
    return;
  }
  if (mode === 'blocking' && !hasJspi(scope.WebAssembly)) {
    ch.fail('GT_UNSUPPORTED', "this program waits for keys in a way this browser can't run.",
      'use Chrome or Edge 137+, or rebuild as a reactor or with Asyncify.');
    return;
  }

  const env = { ...(init.env ?? {}), COLUMNS: String(init.cols), LINES: String(init.rows) };
  const wasi = createWasi({ args: [name, ...(init.args ?? [])], env, stdin, ch, mode });
  let instance;
  try {
    instance = await WebAssembly.instantiate(module, wasi.imports(module));
  } catch (err) {
    bad(`${name} couldn't start: ${err.message}`, 'rebuild it for wasm32-wasip1.');
    return;
  }
  if (!(instance.exports.memory instanceof WebAssembly.Memory)) {
    bad(`${name} exports no memory.`, 'rebuild it for wasm32-wasip1.');
    return;
  }
  wasi.bind(instance);
  const end = (err) => {
    tick?.stop();
    tick = null;
    if (err instanceof WasiExit) ch.exit(err.code);
    else ch.crash(describeError(err));
  };

  ch.started(mode);
  try {
    if (mode === 'reactor') {
      instance.exports._initialize?.();
      tick = ticker((dt) => {
        if (ch.ended) return;
        try {
          instance.exports.gt_tick(dt);
        } catch (err) {
          end(err);
        }
      });
      return;
    }
    if (mode === 'asyncify') await wasi.runAsyncify('_start');
    else await WebAssembly.promising(instance.exports._start)();
    ch.exit(0);
  } catch (err) {
    end(err);
  }
}
