import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createIo, channel, linkModules, lockdown, workerSource, exitCode, ExitSignal, describeError, LOCKED_GLOBALS,
} from './js.mjs';
import { main as clikitApp } from '../../e2e/fixtures/js/clikit-app.mjs';

const enc = new TextEncoder();
const tick = () => new Promise((r) => setTimeout(r, 0));

// A stand-in for channel(): records what the worker would post.
function fakeChannel() {
  const ch = {
    ended: false,
    outText: '',
    errText: '',
    ends: [],
    out: (b) => {
      if (!ch.ended) ch.outText += new TextDecoder().decode(b);
    },
    err: (b) => {
      if (!ch.ended) ch.errText += new TextDecoder().decode(b);
    },
    flush() {},
    exit(code) {
      if (ch.ended) return;
      ch.ended = true;
      ch.ends.push(['exit', code]);
    },
    crash(error) {
      if (ch.ended) return;
      ch.ended = true;
      ch.ends.push(['crash', error.message]);
    },
  };
  return ch;
}
const make = (extra = {}) => {
  const ch = fakeChannel();
  const rt = createIo({ cols: 80, rows: 24, env: { TERM: 'xterm-256color' }, ...extra }, ch);
  return { ch, rt, io: rt.io };
};

test('stdin holds input until a data listener attaches, then delivers it in order', async () => {
  const { rt, io } = make();
  rt.deliver(enc.encode('a'));
  rt.deliver(enc.encode('b'));
  const got = [];
  io.stdin.on('data', (b) => got.push(new TextDecoder().decode(b)));
  rt.deliver(enc.encode('c'));
  await tick();
  assert.deepEqual(got, ['a', 'b', 'c']);
});

test('an explicit pause holds input; resume delivers it', async () => {
  const { rt, io } = make();
  const got = [];
  io.stdin.pause();
  io.stdin.on('data', (b) => got.push(b[0]));
  rt.deliver(Uint8Array.of(1));
  await tick();
  assert.deepEqual(got, []);
  io.stdin.resume();
  await tick();
  assert.deepEqual(got, [1]);
  assert.equal(io.stdin.isTTY, true);
  assert.equal(io.stdin.setRawMode(true), io.stdin);
  assert.equal(io.stdin.isRaw, true);
});

test('proc.exit runs exit listeners once, reports the code, then throws ExitSignal', () => {
  const { ch, io } = make();
  const seen = [];
  io.proc.on('exit', (c) => seen.push(c));
  io.proc.on('exit', () => io.proc.exit(9)); // ignored: already exiting
  assert.throws(() => io.proc.exit(3), (e) => e instanceof ExitSignal && e.code === 3);
  assert.throws(() => io.proc.exit(4), ExitSignal);
  assert.deepEqual(seen, [3]);
  assert.deepEqual(ch.ends, [['exit', 3]]);
});

test('exit codes are shell codes', () => {
  assert.deepEqual([exitCode(), exitCode(0), exitCode(3), exitCode('4'), exitCode(256), exitCode(-1), exitCode('x'), exitCode(1.5)], [0, 0, 3, 4, 0, 255, 1, 1]);
});

test('uncaught errors go to uncaughtException listeners; with none the run crashes', () => {
  const a = make();
  a.rt.uncaught(new Error('alone'));
  assert.deepEqual(a.ch.ends, [['crash', 'alone']]);

  const b = make();
  const seen = [];
  b.io.proc.on('uncaughtException', (e) => seen.push(e.message));
  b.rt.uncaught(new Error('one'));
  b.rt.uncaught(new ExitSignal(0)); // the exit unwinding is never an error
  assert.deepEqual(seen, ['one']);
  assert.deepEqual(b.ch.ends, []);

  const c = make();
  c.io.proc.on('uncaughtException', () => {
    throw new Error('handler broke');
  });
  c.rt.uncaught(new Error('first'));
  assert.deepEqual(c.ch.ends, [['crash', 'handler broke']]);
});

test('main resolving with a number exits with it', () => {
  const { ch, rt } = make();
  rt.mainDone(7);
  assert.deepEqual(ch.ends, [['exit', 7]]);
});

test('main resolving with nothing exits 0 only once io timers and stdin are idle', async () => {
  const { ch, rt, io } = make();
  const onData = () => {};
  io.stdin.on('data', onData);
  const t = io.setTimeout(() => {}, 5);
  rt.mainDone(undefined);
  await tick();
  assert.deepEqual(ch.ends, []);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ch.ends, [], 'stdin still flows to a listener');
  io.stdin.off('data', onData);
  await tick();
  assert.deepEqual(ch.ends, [['exit', 0]]);
  io.clearTimeout(t);
});

test('resize updates columns and rows and emits once per change', () => {
  const { rt, io } = make();
  let n = 0;
  io.stdout.on('resize', () => n++);
  rt.resize(100, 30);
  rt.resize(100, 30);
  rt.resize(0, 30);
  assert.deepEqual([io.stdout.columns, io.stdout.rows, n], [100, 30, 1]);
});

test('a signal calls its listeners, or exits 128+n with none', () => {
  const a = make();
  let got = null;
  a.io.proc.on('SIGTERM', (s) => (got = s));
  a.rt.signal('SIGTERM');
  assert.equal(got, 'SIGTERM');
  assert.deepEqual(a.ch.ends, []);
  const b = make();
  b.rt.signal('SIGINT');
  b.rt.signal('SIGKILL'); // not ours to send
  assert.deepEqual(b.ch.ends, [['exit', 130]]);
});

test('stdout and stderr take strings and bytes, return true, and call a callback', async () => {
  const { ch, io } = make();
  let called = false;
  assert.equal(io.stdout.write('hé'), true);
  io.stdout.write(enc.encode('!'), () => (called = true));
  io.stderr.write('oops');
  await tick();
  assert.equal(ch.outText, 'hé!');
  assert.equal(ch.errText, 'oops');
  assert.equal(called, true);
  assert.equal(io.env.TERM, 'xterm-256color');
});

test('a cli-kit-shaped app runs on this io: first frame, keys, resize, quit', async () => {
  const { ch, rt, io } = make();
  const done = clikitApp(io, ['x']);
  assert.ok(ch.outText.startsWith('\x1b[?1049h'));
  assert.match(ch.outText, /snake 80x24 args=x key=none/);
  rt.deliver(enc.encode('\x1b[D'));
  await tick();
  assert.match(ch.outText, /key=left/);
  rt.resize(90, 20);
  assert.match(ch.outText, /snake 90x20/);
  rt.deliver(enc.encode('q'));
  assert.equal(await done, 0);
  assert.ok(ch.outText.endsWith('\x1b[?1049l'));
  rt.mainDone(0);
  assert.deepEqual(ch.ends, [['exit', 0]]);
});

test('channel coalesces a burst of writes into one message and drops writes after exit', async () => {
  const control = new MessageChannel();
  const output = new MessageChannel();
  const outs = [];
  const ctrl = [];
  output.port1.onmessage = (e) => outs.push(e.data);
  control.port1.onmessage = (e) => ctrl.push(e.data);
  const ch = channel({ runId: 9, control: control.port2, output: output.port2 });
  ch.out(enc.encode('ab'));
  ch.out(enc.encode('cd'));
  ch.err(enc.encode('e'));
  await tick();
  ch.out(enc.encode('f'));
  ch.exit(2);
  ch.out(enc.encode('lost'));
  ch.crash({ message: 'ignored' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(outs.map((m) => [m.t, m.runId, new TextDecoder().decode(m.data)]), [['out', 9, 'abcd'], ['out', 9, 'f']]);
  assert.deepEqual(ctrl.map((m) => m.t), ['stderr', 'exit']);
  assert.equal(ctrl[1].code, 2);
  assert.equal(ch.ended, true);
  for (const c of [control, output]) {
    c.port1.close();
    c.port2.close();
  }
});

test('linkModules rewrites each specifier span to its dependency, shared deps made once', async () => {
  const shared = { url: 'https://x/s.mjs', text: 'export const n = 41;', imports: [] };
  const lazyText = 'import { n } from "./s.mjs"; export const m = n + 1;';
  const lazy = { url: 'https://x/l.mjs', text: lazyText, imports: [{ start: 18, end: 27, url: shared.url }] };
  const mainText = "import { n } from './s.mjs';\nexport default async () => (await import(`./l.mjs`)).m + n;";
  const at = (s, spec) => ({ start: mainText.indexOf(spec) - 1, end: mainText.indexOf(spec) + spec.length + 1 });
  const main = { url: 'https://x/m.mjs', text: mainText, imports: [{ ...at(mainText, './s.mjs'), url: shared.url }, { ...at(mainText, './l.mjs'), url: lazy.url }] };
  const made = [];
  const toUrl = (text) => {
    made.push(text);
    return `data:text/javascript,${encodeURIComponent(text)}`;
  };
  const { entry, names } = linkModules([shared, lazy, main], main.url, toUrl);
  assert.equal(made.length, 3);
  assert.equal(names.get(entry), main.url);
  const mod = await import(entry);
  assert.equal(await mod.default(), 83);
  assert.throws(() => linkModules([main], main.url, toUrl), /was not sent/);
});

test('lockdown removes EventSource, Worker and SharedWorker, and reports any it cannot', () => {
  const scope = { EventSource() {}, Worker() {}, SharedWorker() {}, fetch() {} };
  assert.deepEqual(lockdown(scope), []);
  for (const name of LOCKED_GLOBALS) assert.equal(scope[name], undefined);
  assert.equal(typeof scope.fetch, 'function');
  const stuck = {};
  Object.defineProperty(stuck, 'Worker', { value: () => {}, configurable: false });
  assert.deepEqual(lockdown(stuck), ['Worker']);
});

test('workerSource is a classic script that parses', () => {
  const src = workerSource();
  assert.doesNotThrow(() => new Function(src));
  assert.doesNotMatch(src, /^\s*(import|export)\s/m);
});

test('describeError swaps blob URLs back to source URLs', () => {
  const names = new Map([['blob:null/abc', 'https://x/game.mjs']]);
  const err = new TypeError('bad');
  err.stack = 'TypeError: bad\n    at f (blob:null/abc:3:9)';
  assert.deepEqual(describeError(err, names), { name: 'TypeError', message: 'bad', stack: 'TypeError: bad\n    at f (https://x/game.mjs:3:9)' });
  assert.deepEqual(describeError('plain'), { name: 'Error', message: 'plain', stack: '' });
});
