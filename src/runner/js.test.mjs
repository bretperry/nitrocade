import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createIo, channel, lockdown, exitCode, ExitSignal, describeError, LOCKED_GLOBALS, trackTimers, omitCredentials,
} from './js.mjs';
import { linkModules, workerSource } from './worker-source.mjs';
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

test('lockdown removes the locked globals, routes close() on the scope and its prototypes, and reports any it cannot', () => {
  const proto = {
    close() {
      throw new Error('the real close');
    },
  };
  const scope = Object.assign(Object.create(proto), { EventSource() {}, Worker() {}, SharedWorker() {}, WebTransport() {}, BroadcastChannel() {}, fetch() {}, Request });
  let closed = 0;
  assert.deepEqual(lockdown(scope, () => closed++), []);
  for (const name of LOCKED_GLOBALS) assert.equal(scope[name], undefined);
  assert.equal(typeof scope.fetch, 'function');
  scope.close();
  proto.close.call(scope);
  assert.equal(closed, 2);
  const stuck = {};
  Object.defineProperty(stuck, 'Worker', { value: () => {}, configurable: false });
  assert.deepEqual(lockdown(stuck), ['Worker']);
});

test('lockdown removes a locked name from the whole prototype chain (an accessor like fonts), and reports one a prototype keeps', () => {
  const proto = {};
  Object.defineProperty(proto, 'fonts', { get: () => 'font set', configurable: true });
  const scope = Object.assign(Object.create(proto), { FontFace() {}, FontFaceSet() {}, RTCPeerConnection() {}, Request });
  assert.deepEqual(lockdown(scope), []);
  for (const n of ['fonts', 'FontFace', 'FontFaceSet', 'RTCPeerConnection']) assert.equal(scope[n], undefined, n);
  assert.equal(Object.getOwnPropertyDescriptor(proto, 'fonts')?.get, undefined);
  const hard = {};
  Object.defineProperty(hard, 'fonts', { get: () => 'font set', configurable: false });
  assert.deepEqual(lockdown(Object.assign(Object.create(hard), { Request })), ['fonts']);
});

test('omitCredentials: fetch and XHR never send credentials, however asked; fetch without Request fails closed', () => {
  const seen = [];
  const proto = { fetch: (r) => seen.push(['proto', r.credentials]) };
  const scope = Object.assign(Object.create(proto), { fetch: (r) => seen.push(['own', r.credentials]), Request });
  class XHR {
    #cred = false;

    get withCredentials() {
      return this.#cred;
    }

    set withCredentials(v) {
      this.#cred = !!v;
    }
  }
  scope.XMLHttpRequest = XHR;
  assert.equal(omitCredentials(scope), true);
  scope.fetch('https://a.example/x', { credentials: 'include' });
  scope.fetch(new Request('https://a.example/x', { credentials: 'include' }));
  scope.fetch(new Request('https://a.example/x', { credentials: 'same-origin' }), { mode: 'cors' });
  proto.fetch.call(scope, 'https://a.example/x', { credentials: 'include' });
  assert.deepEqual(seen, [['own', 'omit'], ['own', 'omit'], ['own', 'omit'], ['own', 'omit']]);
  assert.throws(() => {
    'use strict';
    scope.fetch = () => {};
  });
  const x = new XHR();
  x.withCredentials = true;
  assert.equal(x.withCredentials, false);
  assert.equal(omitCredentials({ fetch() {} }), false);
  assert.deepEqual(lockdown({ fetch() {} }), ['credentialed fetch']);
});

test('global timers keep a void main alive until they finish or are cleared', async () => {
  const scope = { setTimeout, clearTimeout, setInterval, clearInterval, performance };
  let poke = () => {};
  const timers = trackTimers(scope, () => poke());
  const ch = fakeChannel();
  const rt = createIo({ cols: 80, rows: 24 }, ch, scope, describeError, timers.pending);
  poke = rt.poke;
  const iv = scope.setInterval(() => {}, 5);
  scope.setTimeout(() => {}, 10);
  rt.mainDone(undefined);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ch.ends, [], 'the interval is still pending');
  assert.equal(timers.pending(), 1);
  scope.clearInterval(iv);
  await tick();
  assert.deepEqual(ch.ends, [['exit', 0]]);
});

test('a data listener that throws while held input drains still gets the rest; the error is reported once', async () => {
  const { ch, rt, io } = make();
  const errors = [];
  io.proc.on('uncaughtException', (e) => errors.push(e.message));
  rt.deliver(enc.encode('a'));
  rt.deliver(enc.encode('b'));
  rt.deliver(enc.encode('c'));
  const got = [];
  io.stdin.on('data', (b) => {
    got.push(new TextDecoder().decode(b));
    throw new Error(`bad ${got.length}`);
  });
  await tick();
  assert.deepEqual(got, ['a', 'b', 'c']);
  assert.deepEqual(errors, ['bad 1']);
  assert.deepEqual(ch.ends, []);
});

test('output past OUT_MAX_PENDING_BYTES waits for acks, drops the oldest unsent bytes, and counts them', async () => {
  const control = new MessageChannel();
  const output = new MessageChannel();
  const input = new MessageChannel();
  let posted = 0;
  const ctrl = [];
  output.port1.onmessage = (e) => (posted += e.data.data.length);
  control.port1.onmessage = (e) => ctrl.push(e.data);
  const ch = channel({ runId: 1, token: 'tk', control: control.port2, output: output.port2, inputs: [input.port2] });
  ch.listen(() => {});
  const kib = new Uint8Array(1024).fill(65);
  let lastOk = true;
  for (let i = 0; i < 4096; i++) lastOk = ch.out(kib); // 4 MiB in one task, no acks
  assert.equal(lastOk, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(posted <= 1048576 + 65536, `posted ${posted} before any ack`);
  input.port1.postMessage({ t: 'ack', n: posted });
  await new Promise((r) => setTimeout(r, 20));
  ch.exit(0);
  await new Promise((r) => setTimeout(r, 20));
  const dropped = ctrl.filter((m) => m.t === 'dropped').reduce((n, m) => n + m.bytes, 0);
  assert.equal(posted + dropped, 4096 * 1024);
  assert.ok(dropped > 0);
  assert.ok(ctrl.every((m) => m.token === 'tk' && m.runId === 1));
  for (const c of [control, output, input]) {
    c.port1.close();
    c.port2.close();
  }
});

test('the runner posts through the postMessage it captured, so a hooked prototype never sees its ports', () => {
  const control = new MessageChannel();
  const output = new MessageChannel();
  const ch = channel({ runId: 1, token: 't', control: control.port2, output: output.port2 });
  const original = MessagePort.prototype.postMessage;
  const seen = [];
  MessagePort.prototype.postMessage = function (...a) {
    seen.push(this);
    return Reflect.apply(original, this, a);
  };
  try {
    ch.out(enc.encode('x'));
    ch.exit(0);
  } finally {
    MessagePort.prototype.postMessage = original;
  }
  assert.deepEqual(seen, []);
  for (const c of [control, output]) {
    c.port1.close();
    c.port2.close();
  }
});

test('linkModules handles a 15k-module chain without recursion', () => {
  const n = 15000;
  const modules = Array.from({ length: n }, (_, i) => ({
    url: `https://x/${i}.mjs`,
    text: i + 1 < n ? 'import "./next";' : '',
    imports: i + 1 < n ? [{ start: 7, end: 15, url: `https://x/${i + 1}.mjs` }] : [],
  }));
  let made = 0;
  const { entry } = linkModules(modules, modules[0].url, () => `u${made++}`);
  assert.equal(made, n);
  assert.equal(entry, `u${n - 1}`);
  assert.throws(() => linkModules([{ url: 'a', text: 'import "b"', imports: [{ start: 7, end: 10, url: 'a' }] }], 'a', () => 'x'), /cycle/);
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
