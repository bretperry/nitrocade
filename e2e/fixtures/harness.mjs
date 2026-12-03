// Byte harness for the runner specs: plays the host and the term worker around one program worker,
// with no sandbox frame and no renderer. It loads the program with host/loader.mjs, makes the
// classic blob worker from runner/worker-source.mjs workerSource(), and wires the same ports the element will:
// control (host), output (term worker), and two inputs (host keys; term-worker replies and ticks).
// State lives on window.gt for the specs to read.

import { loadProgram } from '../../src/host/loader.mjs';
import { workerSource } from '../../src/runner/worker-source.mjs';

const enc = new TextEncoder();
const runnerUrl = (kind) => new URL(kind === 'wasm' ? '../../src/runner/wasi.mjs' : '../../src/runner/js.mjs', import.meta.url).href;

const gt = {
  out: '',
  stderr: '',
  messages: [],
  started: false,
  exit: null,
  crash: null,
  error: null,
  ticksSent: 0,
  tickDtSum: 0,
  mode2048: false,
  dropped: 0,
  forged: [],
};

/** Which of names a plain blob worker (no runner, no lockdown) can reach in this engine. */
gt.probeGlobals = (names) => new Promise((resolve) => {
  const src = `postMessage(${JSON.stringify(names)}.filter((n) => typeof self[n] !== 'undefined'));`;
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  w.onmessage = (e) => {
    w.terminate();
    resolve(e.data);
  };
});
window.gt = gt;

let worker = null;
let keys = null;
let replies = null;
let ticking = false;

const end = () => {
  ticking = false;
  worker?.terminate();
};

gt.run = async ({ src, type = null, args = [], cols = 80, rows = 24, ticks = false, env = {} }) => {
  let program;
  let runner;
  try {
    program = await loadProgram(new URL(src, location.href).href, { type });
    runner = await loadProgram(runnerUrl(program.type), { type: 'module', allowNonLiteral: true });
  } catch (e) {
    gt.error = { code: e.code, message: e.message, why: e.why, fix: e.fix };
    return;
  }
  const control = new MessageChannel();
  const output = new MessageChannel();
  const hostIn = new MessageChannel();
  const termIn = new MessageChannel();
  keys = hostIn.port1;
  replies = termIn.port1;
  const decoder = new TextDecoder();
  const token = crypto.randomUUID();
  output.port1.onmessage = (e) => {
    gt.out += decoder.decode(e.data.data, { stream: true });
    const on = gt.out.lastIndexOf('\x1b[?2048h');
    gt.mode2048 = on >= 0 && on > gt.out.lastIndexOf('\x1b[?2048l');
    replies.postMessage({ t: 'ack', n: e.data.data.length }); // as the term worker does once applied
  };
  control.port1.onmessage = (e) => {
    const m = e.data;
    if (m?.token !== token) {
      gt.forged.push(m);
      return;
    }
    gt.messages.push(m.t);
    if (m.t === 'dropped') gt.dropped += m.bytes;
    if (m.t === 'started') gt.started = true;
    else if (m.t === 'stderr') gt.stderr += new TextDecoder().decode(m.data);
    else if (m.t === 'exit') {
      gt.exit = m.code;
      end();
    } else if (m.t === 'crash') {
      gt.crash = m.error;
      end();
    } else if (m.t === 'error') {
      gt.error = { code: m.code, why: m.why, fix: m.fix };
      end();
    }
  };
  worker = new Worker(URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' })));
  worker.onerror = (e) => {
    gt.error = { code: 'WORKER_ERROR', why: e.message };
  };
  const name = new URL(program.url ?? program.entry).pathname.split('/').pop();
  const payload = program.type === 'wasm' ? { bytes: program.bytes } : { entry: program.entry, modules: program.modules };
  const transfer = [control.port2, output.port2, hostIn.port2, termIn.port2];
  if (program.type === 'wasm') transfer.push(program.bytes.buffer);
  worker.postMessage({
    runId: 1,
    token,
    name,
    args,
    env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', GAME_TERM: '0.0.0', ...env },
    cols,
    rows,
    program: payload,
    runner: { entry: runner.entry, modules: runner.modules },
    control: control.port2,
    output: output.port2,
    inputs: [hostIn.port2, termIn.port2],
  }, transfer);
  if (ticks) {
    ticking = true;
    let last;
    const loop = (t) => {
      if (!ticking) return;
      if (last !== undefined) {
        replies.postMessage({ t: 'tick', dt: t - last });
        gt.ticksSent++;
        gt.tickDtSum += t - last;
      }
      last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
};

/** Key bytes from the host. */
gt.send = (s) => keys.postMessage({ t: 'stdin', data: typeof s === 'string' ? enc.encode(s) : s });

/** A reply from the term worker (DA, CPR, kitty query answer), on the reply path. */
gt.reply = (s) => replies.postMessage({ t: 'stdin', data: enc.encode(s) });

/** The grid changed: SIGWINCH-style for JS, and a mode-2048 report when the program asked for one. */
gt.resize = (cols, rows) => {
  keys.postMessage({ t: 'resize', cols, rows });
  if (gt.mode2048) gt.reply(`\x1b[48;${rows};${cols};${rows * 16};${cols * 8}t`);
};

gt.signal = (sig) => keys.postMessage({ t: 'signal', sig });

gt.stop = end;
gt.ready = true;
