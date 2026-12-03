import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle, DEFAULT_MODES, initial, reduce } from './lifecycle.mjs';

const fx = (r) => r.fx.map((f) => f.t);
const step = (s, ...events) => events.reduce((acc, e) => reduce(acc.s ?? acc, e), s);

function fakeClock() {
  let now = 0;
  const timers = new Map();
  let id = 0;
  return {
    setTimeout(f, ms) {
      timers.set(++id, { at: now + ms, f });
      return id;
    },
    clearTimeout(i) {
      timers.delete(i);
    },
    advance(ms) {
      now += ms;
      for (const [i, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(i);
          t.f();
        }
      }
    },
    get pending() {
      return timers.size;
    },
  };
}

test('start is idempotent while loading or running', () => {
  let r = reduce(initial(), { type: 'start' });
  assert.equal(r.s.state, 'loading');
  assert.equal(r.s.runId, 1);
  assert.deepEqual(fx(r), ['ris', 'load', 'arm', 'emit']);
  const again = reduce(r.s, { type: 'start' });
  assert.equal(again.s, r.s);
  assert.deepEqual(again.fx, []);
  r = reduce(reduce(r.s, { type: 'loaded', runId: 1 }).s, { type: 'started', runId: 1 });
  assert.equal(r.s.state, 'running');
  assert.deepEqual(reduce(r.s, { type: 'start' }).fx, []);
});

test('loaded spawns once for the current run only', () => {
  const s = reduce(initial(), { type: 'start' }).s;
  assert.deepEqual(fx(reduce(s, { type: 'loaded', runId: 1 })), ['spawn']);
  assert.deepEqual(reduce(s, { type: 'loaded', runId: 9 }).fx, []);
});

test('stop terminates, is a no-op when not running, and ignores the old run afterwards', () => {
  const run = reduce(reduce(initial(), { type: 'start' }).s, { type: 'started', runId: 1 }).s;
  const stopped = reduce(run, { type: 'stop' });
  assert.equal(stopped.s.state, 'idle');
  assert.deepEqual(fx(stopped), ['terminate', 'disarm', 'emit']);
  assert.deepEqual(reduce(stopped.s, { type: 'stop' }).fx, []);
  // the old run's late exit and mode messages change nothing
  assert.equal(reduce(stopped.s, { type: 'exit', runId: 1, code: 0 }).s, stopped.s);
  assert.equal(reduce(stopped.s, { type: 'mode', runId: 1, seq: 5, modes: { mouse: 1000 } }).s, stopped.s);
});

test('restart sends RIS, ends the old run, and starts a new run id', () => {
  const run = reduce(reduce(initial(), { type: 'start' }).s, { type: 'started', runId: 1 }).s;
  const r = reduce(run, { type: 'restart' });
  assert.equal(r.s.state, 'loading');
  assert.equal(r.s.runId, 2);
  const order = fx(r);
  assert.ok(order.indexOf('terminate') < order.indexOf('ris'));
  assert.ok(order.indexOf('ris') < order.indexOf('load'));
  assert.equal(r.fx.find((f) => f.t === 'terminate').runId, 1);
  assert.equal(r.fx.find((f) => f.t === 'load').runId, 2);
});

test('restart after alt screen, mouse, and kitty flags starts clean; a stale mode mirror is ignored', () => {
  const modes = { mouse: 1002, sgrMouse: true, kittyFlags: 11, paste: true, focus: true, cursorKeys: true };
  let s = reduce(initial(), { type: 'start' }).s;
  s = reduce(s, { type: 'started', runId: 1 }).s;
  s = reduce(s, { type: 'mode', runId: 1, seq: 4, modes }).s;
  assert.equal(s.modes.mouse, 1002);
  assert.equal(s.modes.kittyFlags, 11);

  const r = reduce(s, { type: 'restart' });
  assert.deepEqual(r.s.modes, DEFAULT_MODES, 'modes start clean');
  assert.ok(fx(r).includes('ris'));

  // the old run's mirror arrives late (it was in flight): dropped
  const late = reduce(r.s, { type: 'mode', runId: 1, seq: 9, modes });
  assert.deepEqual(late.s.modes, DEFAULT_MODES);
  // and so does one tagged with the new id before the run is live? loading counts as live: accepted
  const fresh = reduce(r.s, { type: 'mode', runId: 2, seq: 1, modes: { mouse: 1000 } });
  assert.equal(fresh.s.modes.mouse, 1000);
  // an older sequence of the same run never wins over a newer one
  const older = reduce(fresh.s, { type: 'mode', runId: 2, seq: 0, modes: { mouse: 0 } });
  assert.equal(older.s.modes.mouse, 1000);
});

test('a mode mirror for the same run id after the run ended is ignored', () => {
  let s = step(initial(), { type: 'start' }, { type: 'started', runId: 1 }, { type: 'exit', runId: 1, code: 0 }).s;
  assert.equal(s.state, 'exited');
  s = reduce(s, { type: 'mode', runId: 1, seq: 3, modes: { mouse: 1003 } }).s;
  assert.equal(s.modes.mouse, 0);
});

test('exit records the code; a non-integer code reads as 1; stale exits are dropped', () => {
  const s = step(initial(), { type: 'start' }, { type: 'started', runId: 1 });
  assert.equal(reduce(s.s, { type: 'exit', runId: 1, code: 3 }).s.exitCode, 3);
  assert.equal(reduce(s.s, { type: 'exit', runId: 1, code: 'x' }).s.exitCode, 1);
  assert.equal(reduce(s.s, { type: 'exit', runId: 7, code: 3 }).s, s.s);
});

test('fail gives an error state with the GtError; the program is terminated', () => {
  const s = reduce(initial(), { type: 'start' }).s;
  const r = reduce(s, { type: 'fail', runId: 1, error: { code: 'GT_LOAD_FAILED', message: "Couldn't load a.mjs", why: 'the server answered 404.', fix: 'check the src URL.' } });
  assert.equal(r.s.state, 'error');
  assert.equal(r.s.error.code, 'GT_LOAD_FAILED');
  assert.ok(fx(r).includes('terminate'));
  assert.equal(r.s.exitCode, null);
});

test('start after exit or error is a new run; src change while idle or ended returns to idle', () => {
  const ended = step(initial(), { type: 'start' }, { type: 'started', runId: 1 }, { type: 'exit', runId: 1, code: 0 }).s;
  const again = reduce(ended, { type: 'start' });
  assert.equal(again.s.runId, 2);
  const reloaded = reduce(ended, { type: 'reload' });
  assert.equal(reloaded.s.state, 'idle');
  assert.equal(reloaded.s.runId, 1);
  assert.deepEqual(reduce(initial(), { type: 'reload' }).fx, []);
  // mid-run: the old run goes and a new one loads
  const mid = reduce(reduce(initial(), { type: 'start' }).s, { type: 'reload' });
  assert.equal(mid.s.runId, 2);
  assert.ok(fx(mid).includes('terminate'));
});

test('the load timeout (fake clock) ends loading as GT_TIMEOUT; starting cancels it', () => {
  const clock = fakeClock();
  const ran = [];
  const lc = createLifecycle({ run: (f) => ran.push(f.t), timers: clock, loadTimeoutMs: 30000 });
  lc.dispatch({ type: 'start' });
  assert.equal(clock.pending, 1);
  clock.advance(29999);
  assert.equal(lc.state.state, 'loading');
  clock.advance(1);
  assert.equal(lc.state.state, 'error');
  assert.equal(lc.state.error.code, 'GT_TIMEOUT');
  assert.equal(clock.pending, 0);

  lc.dispatch({ type: 'start' });
  lc.dispatch({ type: 'started', runId: lc.state.runId });
  assert.equal(clock.pending, 0, 'started disarms the timer');
  clock.advance(60000);
  assert.equal(lc.state.state, 'running');
});

test('a timeout for a replaced run does nothing', () => {
  const clock = fakeClock();
  const lc = createLifecycle({ run: () => {}, timers: clock, loadTimeoutMs: 1000 });
  lc.dispatch({ type: 'start' });
  lc.dispatch({ type: 'restart' });
  assert.equal(clock.pending, 1, 'one timer for the new run');
  clock.advance(1000);
  assert.equal(lc.state.error.code, 'GT_TIMEOUT');
  assert.equal(lc.state.runId, 2);
});

test('races: stop during load, double start, exit then restart', () => {
  const lc = createLifecycle({ run: () => {}, timers: fakeClock(), loadTimeoutMs: 1000 });
  lc.dispatch({ type: 'start' });
  lc.dispatch({ type: 'start' });
  assert.equal(lc.state.runId, 1);
  lc.dispatch({ type: 'stop' });
  lc.dispatch({ type: 'loaded', runId: 1 }); // the aborted load resolves late
  assert.equal(lc.state.state, 'idle');
  lc.dispatch({ type: 'start' });
  lc.dispatch({ type: 'started', runId: 1 }); // a stale started
  assert.equal(lc.state.state, 'loading');
  lc.dispatch({ type: 'started', runId: 2 });
  assert.equal(lc.state.state, 'running');
});
