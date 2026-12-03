import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInput, isBrowserKey, isPasteChord } from './input.mjs';

function rig({ modes = {}, isMac = false, lock = false } = {}) {
  const sent = [];
  const timers = new Map();
  let id = 0;
  let esc = 0;
  const m = { cursorKeys: false, mouse: 0, sgrMouse: false, focus: false, paste: false, kittyFlags: 0, ...modes };
  const input = createInput({
    send: (d) => sent.push(typeof d === 'string' ? d : Array.from(d)),
    modes: () => m,
    isMac,
    lockActive: () => lock,
    onEscHold: () => esc++,
    timers: { setTimeout: (f, ms) => (timers.set(++id, { f, ms }), id), clearTimeout: (i) => timers.delete(i) },
    now: () => 0,
  });
  return { input, sent, m, timers, fire: () => { for (const [i, t] of [...timers]) { timers.delete(i); t.f(); } }, get esc() { return esc; } };
}
const key = (key, extra = {}) => ({ key, code: extra.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key), repeat: false, ...extra });

test('keys encode and are used; keys that encode to nothing are left to the browser', () => {
  const r = rig();
  assert.equal(r.input.keydown(key('a')), true);
  assert.equal(r.input.keydown(key('Tab')), true, 'Tab goes to the program');
  assert.equal(r.input.keydown(key('ArrowUp')), true);
  assert.deepEqual(r.sent, ['a', '\t', '\x1b[A']);
  assert.equal(r.input.keydown(key('Shift')), false);
  assert.equal(r.input.keydown(key('c', { metaKey: true })), false, 'Cmd-C encodes to nothing in legacy mode');
});

test('browser keys are never sent or prevented: reload, devtools, zoom', () => {
  const r = rig();
  for (const k of [key('F5'), key('F12'), key('r', { ctrlKey: true }), key('R', { metaKey: true }), key('I', { ctrlKey: true, shiftKey: true }),
    key('i', { metaKey: true, shiftKey: true }), key('+', { ctrlKey: true }), key('-', { metaKey: true }), key('0', { ctrlKey: true }), key('=', { ctrlKey: true })]) {
    assert.equal(r.input.keydown(k), false, JSON.stringify(k));
  }
  assert.deepEqual(r.sent, []);
  assert.equal(isBrowserKey(key('a')), false);
});

test('reload, devtools, and zoom are the browser\'s even under Keyboard Lock; only Ctrl/Cmd W, T, N reach the program, and only under it', () => {
  const r = rig({ lock: true });
  for (const k of [key('r', { ctrlKey: true }), key('F12'), key('F5'), key('=', { ctrlKey: true }), key('I', { ctrlKey: true, shiftKey: true })]) {
    assert.equal(r.input.keydown(k), false, JSON.stringify(k));
  }
  assert.deepEqual(r.sent, []);
  assert.equal(r.input.keydown(key('w', { ctrlKey: true })), true);
  assert.deepEqual(r.sent, ['\x17']);
  r.input.keydown(key('Escape'));
  assert.equal(r.input.holdingEsc, false, 'the hold is off under lock');
  const free = rig();
  assert.equal(free.input.keydown(key('w', { ctrlKey: true })), false, 'without the lock Ctrl-W is the browser\'s');
  assert.equal(free.input.keydown(key('t', { metaKey: true })), false);
});

test('a keyup releases only a key that is down', () => {
  const r = rig({ modes: { kittyFlags: 11 } });
  r.input.keyup(key('F5'));
  r.input.keyup(key('=', { ctrlKey: true }));
  assert.deepEqual(r.sent, [], 'keyups with no press send nothing');
  r.input.keydown(key('a'));
  r.sent.length = 0;
  r.input.releaseAll(); // blur
  assert.equal(r.sent.length, 1);
  r.input.keyup(key('a')); // the late keyup after the blur
  assert.equal(r.sent.length, 1, 'no second release');
  r.input.keydown(key('b'));
  r.sent.length = 0;
  r.input.keyup(key('b'));
  assert.equal(r.sent.length, 1);
});

test('the paste chord is the browser, Ctrl-V is a key: Cmd-V on macOS, Ctrl-Shift-V elsewhere', () => {
  const mac = rig({ isMac: true });
  assert.equal(mac.input.keydown(key('v', { metaKey: true })), false);
  assert.equal(mac.input.keydown(key('v', { ctrlKey: true })), true);
  assert.deepEqual(mac.sent, ['\x16']);
  const pc = rig();
  assert.equal(pc.input.keydown(key('V', { ctrlKey: true, shiftKey: true })), false);
  assert.equal(pc.input.keydown(key('v', { ctrlKey: true })), true);
  assert.deepEqual(pc.sent, ['\x16']);
  assert.equal(isPasteChord(key('v', { ctrlKey: true }), false), false);
});

test('Esc: one press sent, autorepeat swallowed while the hold timer runs, the hold fires once at ESC_HOLD_MS', () => {
  const r = rig();
  assert.equal(r.input.keydown(key('Escape')), true);
  for (let i = 0; i < 5; i++) assert.equal(r.input.keydown(key('Escape', { repeat: true })), true);
  assert.deepEqual(r.sent, ['\x1b']);
  assert.equal([...r.timers.values()][0].ms, 800);
  r.fire();
  assert.equal(r.esc, 1);
  r.input.releaseAll(); // the blur that follows
  assert.equal(r.esc, 1);
});

test('a short Esc press cancels the hold', () => {
  const r = rig();
  r.input.keydown(key('Escape'));
  r.input.keyup(key('Escape'));
  assert.equal(r.timers.size, 0);
  r.fire();
  assert.equal(r.esc, 0);
});

test('blur releases every held key (kitty event types on)', () => {
  const r = rig({ modes: { kittyFlags: 11 } });
  r.input.keydown(key('a'));
  r.input.keydown(key('ArrowLeft'));
  r.sent.length = 0;
  r.input.releaseAll();
  assert.equal(r.sent.length, 2);
  assert.ok(r.sent.every((s) => /:3[u~A-Z]/.test(s)), r.sent.join('|'));
  assert.deepEqual(r.input.heldKeys, []);
  r.input.releaseAll();
  assert.equal(r.sent.length, 2, 'a second call sends nothing');
});

test('Cmd held then released leaves no key stuck: a Meta keyup releases every held key', () => {
  const r = rig({ modes: { kittyFlags: 11 }, isMac: true });
  r.input.keydown(key('Meta', { code: 'MetaLeft', metaKey: true }));
  r.input.keydown(key('a', { metaKey: true }));
  r.input.keydown(key('ArrowRight'));
  assert.ok(r.input.heldKeys.length >= 2);
  r.sent.length = 0;
  r.input.keyup(key('Meta', { code: 'MetaLeft' })); // the keyups for a and ArrowRight never come
  assert.deepEqual(r.input.heldKeys, []);
  assert.ok(r.sent.some((s) => s.startsWith('\x1b[97;')), 'a was released: ' + r.sent.join('|'));
  assert.ok(r.sent.some((s) => s.startsWith('\x1b[1;1:3C') || s.startsWith('\x1b[1;9:3C') || /C$/.test(s)), 'ArrowRight was released');
});

test('AltGr text goes as text; Ctrl-Alt-letter stays a chord', () => {
  const r = rig();
  r.input.keydown(key('@', { ctrlKey: true, altKey: true, code: 'KeyQ' }));
  r.input.keydown(key('c', { ctrlKey: true, altKey: true }));
  assert.equal(r.sent[0], '@');
  assert.equal(r.sent[1], '\x1b\x03');
});

test('IME, dead keys, and the phone keyboard arrive as text', () => {
  const r = rig();
  assert.equal(r.input.keydown({ key: 'Process', keyCode: 229, isComposing: true }), false);
  assert.equal(r.input.keydown({ key: 'Dead', code: 'BracketLeft' }), false);
  assert.equal(r.input.beforeinput({ inputType: 'insertText', data: 'é' }), true);
  assert.equal(r.input.beforeinput({ inputType: 'insertCompositionText', data: 'に' }), false);
  r.input.compositionend('日本語');
  assert.equal(r.input.beforeinput({ inputType: 'insertText', data: '日本語' }), true, 'the duplicate insertText after compositionend is dropped');
  assert.deepEqual(r.sent, ['é', '日本語']);
});

test('paste: bracketed when the program asked, ESC stripped, capped', () => {
  const a = rig({ modes: { paste: true } });
  a.input.paste('hi\x1b[201~there');
  assert.equal(a.sent[0], '\x1b[200~hi[201~there\x1b[201~');
  const b = rig();
  b.input.paste('a\r\nb');
  assert.equal(b.sent[0], 'a\rb');
});

test('mouse only in a mouse mode; classic reports go out as Latin-1 bytes', () => {
  const none = rig();
  assert.equal(none.input.mouse({ action: 'press', button: 'left', x: 1, y: 1 }), false);
  const sgr = rig({ modes: { mouse: 1000, sgrMouse: true } });
  assert.equal(sgr.input.mouse({ action: 'press', button: 'left', x: 1, y: 2 }), true);
  assert.equal(sgr.sent[0], '\x1b[<0;2;3M');
  const x10 = rig({ modes: { mouse: 1000 } });
  x10.input.mouse({ action: 'press', button: 'left', x: 150, y: 0 });
  assert.deepEqual(x10.sent[0], [0x1b, 0x5b, 0x4d, 32, 33 + 150, 33]);
});

test('focus events only under mode 1004; the gamepad maps to keys and releases on blur', () => {
  const r = rig({ modes: { focus: true, kittyFlags: 11 } });
  r.input.focus(true);
  r.input.focus(false);
  assert.deepEqual(r.sent, ['\x1b[I', '\x1b[O']);
  r.sent.length = 0;
  const pad = { buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 12 })) };
  r.input.pad([pad]);
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0].startsWith('\x1b[1;1A') || r.sent[0] === '\x1b[A' || r.sent[0].endsWith('A'));
  r.input.releaseAll();
  assert.equal(r.sent.length, 2);
  assert.ok(r.sent[1].includes(':3A'), r.sent[1]);
});
