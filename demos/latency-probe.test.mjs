// The latency probe with a fake io: one echo per input chunk, quits on q at the end of a chunk, host-correlatable time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import probe from './latency-probe.mjs';

function rig() {
  let onData = null;
  const out = [];
  const io = {
    stdin: { setRawMode() {}, pause() {}, resume() {}, on: (ev, f) => { if (ev === 'data') onData = f; } },
    stdout: { columns: 80, rows: 24, write: (s) => out.push(String(s)) },
    proc: { on() {} },
    now: () => performance.now(),
  };
  const run = probe(io);
  return { feed: (...bytes) => onData(Uint8Array.from(bytes)), out, run };
}
const lines = (out) => out.join('').match(/#\d+ [0-9a-f]+ \d+\.\d{3}/g) ?? [];

test('each chunk is one echo with its sequence number, hex, and an epoch-aligned time', () => {
  const r = rig();
  r.feed(0x78);
  r.feed(0x79, 0x7a);
  const [a, b] = lines(r.out);
  assert.match(a, /^#1 78 /);
  assert.match(b, /^#2 797a /);
  const at = Number(a.split(' ')[2]);
  assert.ok(Math.abs(at - (performance.timeOrigin + performance.now())) < 5000, 'the time is on the epoch clock the page uses');
});

test('a lone q quits with 0 and echoes nothing', async () => {
  const r = rig();
  r.feed(0x71);
  assert.equal(await r.run, 0);
  assert.deepEqual(lines(r.out), []);
});

test('a chunk like "xq" is input, then quit: x is echoed, then it exits 0', async () => {
  const r = rig();
  r.feed(0x78, 0x71);
  assert.equal(await r.run, 0);
  assert.match(lines(r.out)[0], /^#1 78 /);
  assert.equal(lines(r.out).length, 1);
});

test('Ctrl-C quits the same way', async () => {
  const r = rig();
  r.feed(0x61, 0x03);
  assert.equal(await r.run, 0);
  assert.match(lines(r.out)[0], /^#1 61 /);
});
