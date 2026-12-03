// WASI runner in Node against the committed Rust fixtures (e2e/fixtures/wasi); the browser engines
// run the same fixtures in e2e/wasi-runner.spec.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { run, detectMode, hasJspi, stdinQueue, createWasi, ERRNO } from './wasi.mjs';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`../../e2e/fixtures/wasi/${name}`, import.meta.url)));
const enc = new TextEncoder();

function harness() {
  const control = new MessageChannel();
  const output = new MessageChannel();
  const input = new MessageChannel();
  const st = { out: '', exit: null, error: null, crash: null, started: false };
  const dec = new TextDecoder();
  output.port1.onmessage = (e) => (st.out += dec.decode(e.data.data, { stream: true }));
  control.port1.onmessage = ({ data: m }) => {
    if (m.t === 'started') st.started = true;
    if (m.t === 'exit') st.exit = m.code;
    if (m.t === 'error') st.error = m;
    if (m.t === 'crash') st.crash = m.error;
  };
  let ticker = null;
  return {
    st,
    init: (bytes, extra = {}) => ({
      runId: 1, name: 'fixture.wasm', args: [], env: { TERM: 'xterm-256color' }, cols: 80, rows: 24,
      program: { bytes }, control: control.port2, output: output.port2, inputs: [input.port2], ...extra,
    }),
    send: (s) => input.port1.postMessage({ t: 'stdin', data: enc.encode(s) }),
    ticks(ms = 16) {
      ticker = setInterval(() => input.port1.postMessage({ t: 'tick', dt: ms }), ms);
    },
    async until(pred, label, ms = 5000) {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${label}: ${JSON.stringify(st)}`);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    close() {
      clearInterval(ticker);
      for (const c of [control, output, input]) {
        c.port1.close();
        c.port2.close();
      }
    },
  };
}

test('mode comes from the exports', () => {
  assert.equal(detectMode(['memory', '_initialize', 'gt_tick']), 'reactor');
  assert.equal(detectMode(['memory', '_start']), 'blocking');
  assert.equal(detectMode(['_start', 'asyncify_start_unwind', 'asyncify_stop_unwind', 'asyncify_start_rewind', 'asyncify_stop_rewind', 'asyncify_get_state']), 'asyncify');
  assert.equal(detectMode(['_start', 'asyncify_start_unwind']), 'blocking');
  assert.equal(detectMode(['memory']), null);
});

test('stdinQueue reads across chunks and wakes a waiter', async () => {
  const q = stdinQueue(10);
  q.push(enc.encode('abc'));
  q.push(enc.encode('de'));
  assert.deepEqual(new TextDecoder().decode(q.take(4)), 'abcd');
  assert.equal(q.size, 1);
  q.take(9);
  const woke = q.wait();
  q.push(enc.encode('x'));
  await woke;
  q.push(enc.encode('0123456789'));
  assert.equal(q.size, 10, 'oldest chunk dropped past the cap');
  const t0 = performance.now();
  await q.wait(performance.now() + 20);
  assert.ok(performance.now() - t0 >= 15);
});

test('the Rust reactor echoes keys and exits 3, ticked once per frame', async () => {
  const h = harness();
  try {
    run({}, h.init(fixture('reactor.wasm'), { cols: 70, rows: 20 }));
    h.ticks();
    await h.until(() => h.st.out.includes('size 70x20'), 'size');
    assert.ok(h.st.out.startsWith('\x1b[?2048h'));
    h.send('hi');
    await h.until(() => h.st.out.includes('echo:hi\n'), 'echo');
    h.send('d');
    await h.until(() => /ticks \d+ dt 16\.00/.test(h.st.out), 'tick stats');
    h.send('q');
    await h.until(() => h.st.exit !== null, 'exit');
    assert.equal(h.st.exit, 3);
  } finally {
    h.close();
  }
});

test('the Asyncify command sees COLUMNS/LINES and argv, echoes, sleeps on poll_oneoff, exits 4', async () => {
  const h = harness();
  try {
    run({}, h.init(fixture('command-asyncify.wasm'), { args: ['a', 'b'], cols: 90, rows: 33 }));
    await h.until(() => h.st.out.includes('size 90x33\nargs a,b\n'), 'size');
    h.send('yo');
    await h.until(() => h.st.out.includes('echo:yo\n'), 'echo');
    h.send('s');
    await h.until(() => h.st.out.includes('slept true\n'), 'sleep');
    h.send('q');
    await h.until(() => h.st.exit !== null, 'exit');
    assert.equal(h.st.exit, 4);
  } finally {
    h.close();
  }
});

test('a plain blocking command without JSPI is GT_UNSUPPORTED and never starts', async () => {
  const h = harness();
  try {
    await run({ WebAssembly: {} }, h.init(fixture('command.wasm')));
    await h.until(() => h.st.error, 'error');
    assert.equal(h.st.error.code, 'GT_UNSUPPORTED');
    assert.equal(h.st.error.why, "this program waits for keys in a way this browser can't run.");
    assert.equal(h.st.started, false);
  } finally {
    h.close();
  }
});

test('a plain blocking command runs under JSPI where the engine has it', { skip: !hasJspi() && 'no JSPI in this Node' }, async () => {
  const h = harness();
  try {
    run({ WebAssembly }, h.init(fixture('command.wasm')));
    await h.until(() => h.st.out.includes('size 80x24'), 'size');
    h.send('s');
    await h.until(() => h.st.out.includes('slept true\n'), 'sleep');
    h.send('q');
    await h.until(() => h.st.exit !== null, 'exit');
    assert.equal(h.st.exit, 4);
  } finally {
    h.close();
  }
});

test('random_get reads its length as unsigned and refuses a range past memory', () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const wasi = createWasi({ args: [], env: {}, stdin: stdinQueue(), ch: {}, mode: 'reactor' });
  wasi.bind({ exports: { memory } });
  assert.equal(wasi.impl.random_get(0, -2147483648), ERRNO.FAULT); // len 2^31 as a wasm i32
  assert.equal(wasi.impl.random_get(16, -1), ERRNO.FAULT);
  assert.equal(wasi.impl.random_get(65536 - 8, 16), ERRNO.FAULT);
  assert.equal(wasi.impl.random_get(0, 64), ERRNO.SUCCESS);
  assert.ok(new Uint8Array(memory.buffer, 0, 64).some((b) => b !== 0));
});

test('bytes that are not wasm are GT_BAD_PROGRAM', async () => {
  const h = harness();
  try {
    await run({}, h.init(enc.encode('not wasm')));
    await h.until(() => h.st.error, 'error');
    assert.equal(h.st.error.code, 'GT_BAD_PROGRAM');
  } finally {
    h.close();
  }
});
