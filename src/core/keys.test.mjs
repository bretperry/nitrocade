import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeKey, encodeText, keyEventFromDom, KITTY_DISAMBIGUATE as D, KITTY_EVENT_TYPES as E, KITTY_ALL_KEYS as A, KITTY_ASSOC_TEXT as T } from "./keys.mjs";

const k = (key, extra = {}) => ({ key, ...extra });
const enc = (ev, modes) => encodeKey(ev, modes);
const ESC = "\x1b";

test("legacy: text, ctrl, alt, shift", () => {
  assert.equal(enc(k("a")), "a");
  assert.equal(enc(k("A", { shift: true })), "A");
  assert.equal(enc(k("a", { ctrl: true })), "\x01");
  assert.equal(enc(k("C", { ctrl: true, shift: true })), "\x03");
  assert.equal(enc(k("x", { alt: true })), `${ESC}x`);
  assert.equal(enc(k("x", { alt: true, ctrl: true })), `${ESC}\x18`);
});

test("legacy: ctrl punctuation and space", () => {
  assert.equal(enc(k(" ", { ctrl: true })), "\x00");
  assert.equal(enc(k("[", { ctrl: true })), "\x1b");
  assert.equal(enc(k("\\", { ctrl: true })), "\x1c");
  assert.equal(enc(k("]", { ctrl: true })), "\x1d");
  assert.equal(enc(k("8", { ctrl: true })), "\x7f");
  assert.equal(enc(k(".", { ctrl: true })), ".");
  assert.equal(enc(k(" ")), " ");
  assert.equal(enc(k("é")), "é");
});

test("legacy: Enter, Tab, Backspace, Escape", () => {
  assert.equal(enc(k("Enter")), "\r");
  assert.equal(enc(k("Tab")), "\t");
  assert.equal(enc(k("Tab", { shift: true })), `${ESC}[Z`);
  assert.equal(enc(k("Backspace")), "\x7f");
  assert.equal(enc(k("Backspace", { ctrl: true })), "\x08");
  assert.equal(enc(k("Backspace", { alt: true })), `${ESC}\x7f`);
  assert.equal(enc(k("Escape")), ESC);
  assert.equal(enc(k("Escape", { alt: true })), ESC + ESC);
});

test("legacy: arrows and DECCKM", () => {
  assert.equal(enc(k("ArrowUp")), `${ESC}[A`);
  assert.equal(enc(k("ArrowUp"), { decckm: true }), `${ESC}OA`);
  assert.equal(enc(k("Home"), { decckm: true }), `${ESC}OH`);
  assert.equal(enc(k("End")), `${ESC}[F`);
  assert.equal(enc(k("ArrowLeft", { ctrl: true }), { decckm: true }), `${ESC}[1;5D`);
  assert.equal(enc(k("ArrowRight", { shift: true, alt: true })), `${ESC}[1;4C`);
});

test("legacy: function and editing keys", () => {
  assert.equal(enc(k("F1")), `${ESC}OP`);
  assert.equal(enc(k("F3")), `${ESC}OR`);
  assert.equal(enc(k("F1", { shift: true })), `${ESC}[1;2P`);
  assert.equal(enc(k("F5")), `${ESC}[15~`);
  assert.equal(enc(k("F12")), `${ESC}[24~`);
  assert.equal(enc(k("F5", { ctrl: true })), `${ESC}[15;5~`);
  assert.equal(enc(k("F13")), `${ESC}[25~`);
  assert.equal(enc(k("F21")), "");
  assert.equal(enc(k("Insert")), `${ESC}[2~`);
  assert.equal(enc(k("Delete")), `${ESC}[3~`);
  assert.equal(enc(k("PageUp")), `${ESC}[5~`);
  assert.equal(enc(k("PageDown", { shift: true })), `${ESC}[6;2~`);
});

test("legacy: release sends nothing, repeat is a press, Cmd chords and unknown keys are dropped", () => {
  assert.equal(enc(k("a", { type: "release" })), "");
  assert.equal(enc(k("a", { type: "repeat" })), "a");
  assert.equal(enc(k("ArrowUp", { type: "release" })), "");
  assert.equal(enc(k("c", { meta: true })), "");
  assert.equal(enc(k("ArrowLeft", { meta: true })), "");
  assert.equal(enc(k("Shift")), "");
  assert.equal(enc(k("Dead")), "");
  assert.equal(enc(k("Unidentified")), "");
  assert.equal(enc(k("AudioVolumeUp")), "");
  assert.equal(enc(k("")), "");
  assert.equal(enc(null), "");
});

test("legacy ignores kitty-only flags 2 and 16", () => {
  assert.equal(enc(k("a", { type: "release" }), { flags: E | T }), "");
  assert.equal(enc(k("a"), { flags: T }), "a");
  assert.equal(enc(k("ArrowUp", { type: "release" }), { flags: E }), `${ESC}[1;1:3A`);
});

// kitty spec: https://sw.kovidgoyal.net/kitty/keyboard-protocol/
test("kitty flag 1: the spec's disambiguation examples", () => {
  const f = { flags: D };
  assert.equal(enc(k("Escape"), f), `${ESC}[27u`);
  assert.equal(enc(k("a", { ctrl: true }), f), `${ESC}[97;5u`);
  assert.equal(enc(k("a", { ctrl: true, shift: true }), f), `${ESC}[97;6u`);
  assert.equal(enc(k("a", { alt: true }), f), `${ESC}[97;3u`);
  assert.equal(enc(k("i", { ctrl: true }), f), `${ESC}[105;5u`);
  assert.equal(enc(k("m", { ctrl: true }), f), `${ESC}[109;5u`);
  assert.equal(enc(k("[", { ctrl: true }), f), `${ESC}[91;5u`);
  assert.equal(enc(k("c", { ctrl: true, alt: true, shift: true, meta: true }), f), `${ESC}[99;16u`);
  assert.equal(enc(k("a"), f), "a");
  assert.equal(enc(k("A", { shift: true }), f), "A");
  assert.equal(enc(k("1", { ctrl: true }), f), `${ESC}[49;5u`);
  assert.equal(enc(k("!", { ctrl: true, shift: true, code: "Digit1" }), f), `${ESC}[49;6u`);
  assert.equal(enc(k("a", { meta: true }), f), `${ESC}[97;9u`);
  assert.equal(enc(k("a", { capsLock: true }), f), "a");
});

// Spec, "Disambiguate escape codes": lock modifiers are "not reported for text producing keys" without flag 8.
// "Modifiers": the lock bit (64, 128) is set when the lock is on. Spec text read via a model summary on 2026-12-03.
test("kitty lock modifiers: absent on text keys under flag 1, present under flag 8 and on functional keys", () => {
  assert.equal(enc(k("a", { ctrl: true, capsLock: true, numLock: true }), { flags: D }), `${ESC}[97;5u`);
  assert.equal(enc(k("a", { ctrl: true, capsLock: true }), { flags: D | A }), `${ESC}[97;69u`);
  assert.equal(enc(k("a", { capsLock: true, numLock: true }), { flags: D | A }), `${ESC}[97;193u`);
  assert.equal(enc(k("ArrowUp", { capsLock: true }), { flags: D }), `${ESC}[1;65A`);
  assert.equal(enc(k("Enter", { shift: true, numLock: true }), { flags: D }), `${ESC}[13;130u`);
  // The spec does not say flag 2 alone adds locks to functional keys; it does not here (unverified).
  assert.equal(enc(k("ArrowUp", { capsLock: true }), { flags: E }), `${ESC}[A`);
});

test("kitty flag 1: Enter, Tab, Backspace stay legacy unless modified", () => {
  const f = { flags: D };
  assert.equal(enc(k("Enter"), f), "\r");
  assert.equal(enc(k("Tab"), f), "\t");
  assert.equal(enc(k("Backspace"), f), "\x7f");
  assert.equal(enc(k("Enter", { shift: true }), f), `${ESC}[13;2u`);
  assert.equal(enc(k("Tab", { shift: true }), f), `${ESC}[9;2u`);
  assert.equal(enc(k("Backspace", { ctrl: true }), f), `${ESC}[127;5u`);
  assert.equal(enc(k("Enter", { type: "release" }), f), "");
  // Spec: no release for Enter, Tab, Backspace "unless Report all keys as escape codes" (flag 8), modified or not.
  const f2 = { flags: D | E };
  assert.equal(enc(k("Enter", { shift: true, type: "release" }), f2), "");
  assert.equal(enc(k("Tab", { shift: true, type: "release" }), f2), "");
  assert.equal(enc(k("Backspace", { ctrl: true, type: "release" }), f2), "");
  assert.equal(enc(k("Enter", { shift: true }), f2), `${ESC}[13;2u`);
});

test("kitty flag 1: functional keys use CSI forms, DECCKM ignored", () => {
  const f = { flags: D, decckm: true };
  assert.equal(enc(k("ArrowUp"), f), `${ESC}[A`);
  assert.equal(enc(k("ArrowUp", { ctrl: true }), f), `${ESC}[1;5A`);
  assert.equal(enc(k("Home"), f), `${ESC}[H`);
  assert.equal(enc(k("F1"), f), `${ESC}[P`);
  assert.equal(enc(k("F1", { shift: true }), f), `${ESC}[1;2P`);
  assert.equal(enc(k("F2"), f), `${ESC}[Q`);
  assert.equal(enc(k("F3"), f), `${ESC}[13~`);
  assert.equal(enc(k("F3", { alt: true }), f), `${ESC}[13;3~`);
  assert.equal(enc(k("F4"), f), `${ESC}[S`);
  assert.equal(enc(k("F5"), f), `${ESC}[15~`);
  assert.equal(enc(k("F12", { shift: true }), f), `${ESC}[24;2~`);
  assert.equal(enc(k("F13"), f), `${ESC}[57376u`);
  assert.equal(enc(k("F35"), f), `${ESC}[57398u`);
  assert.equal(enc(k("Delete"), f), `${ESC}[3~`);
  assert.equal(enc(k("Insert", { ctrl: true }), f), `${ESC}[2;5~`);
  assert.equal(enc(k("PageUp"), f), `${ESC}[5~`);
  assert.equal(enc(k("ContextMenu"), f), `${ESC}[57363u`);
  assert.equal(enc(k("PrintScreen"), f), `${ESC}[57361u`);
  assert.equal(enc(k("Pause"), f), `${ESC}[57362u`);
  assert.equal(enc(k("Shift"), f), "");
});

test("kitty flag 2: press, repeat, release", () => {
  const f = { flags: D | E };
  assert.equal(enc(k("Escape"), f), `${ESC}[27u`);
  assert.equal(enc(k("Escape", { type: "repeat" }), f), `${ESC}[27;1:2u`);
  assert.equal(enc(k("Escape", { type: "release" }), f), `${ESC}[27;1:3u`);
  assert.equal(enc(k("ArrowUp", { type: "repeat" }), f), `${ESC}[1;1:2A`);
  assert.equal(enc(k("ArrowUp", { type: "release" }), f), `${ESC}[1;1:3A`);
  assert.equal(enc(k("ArrowUp", { ctrl: true, type: "release" }), f), `${ESC}[1;5:3A`);
  assert.equal(enc(k("Delete", { type: "release" }), f), `${ESC}[3;1:3~`);
  assert.equal(enc(k("F5", { type: "repeat" }), f), `${ESC}[15;1:2~`);
  assert.equal(enc(k("a", { ctrl: true, type: "release" }), f), `${ESC}[97;5:3u`);
  // Text keys without flag 8 report no release and repeat as text.
  assert.equal(enc(k("a", { type: "release" }), f), "");
  assert.equal(enc(k("a", { type: "repeat" }), f), "a");
  assert.equal(enc(k("Enter", { type: "release" }), f), "");
  assert.equal(enc(k("Enter", { type: "repeat" }), f), "\r");
});

test("kitty flag 8: every key is an escape code", () => {
  const f = { flags: D | A };
  assert.equal(enc(k("a"), f), `${ESC}[97u`);
  assert.equal(enc(k("A", { shift: true }), f), `${ESC}[97;2u`);
  assert.equal(enc(k("a", { ctrl: true }), f), `${ESC}[97;5u`);
  assert.equal(enc(k("Enter"), f), `${ESC}[13u`);
  assert.equal(enc(k("Tab"), f), `${ESC}[9u`);
  assert.equal(enc(k("Backspace"), f), `${ESC}[127u`);
  assert.equal(enc(k(" "), f), `${ESC}[32u`);
  assert.equal(enc(k("!", { shift: true, code: "Digit1" }), f), `${ESC}[49;2u`);
  assert.equal(enc(k("A", { capsLock: true }), f), `${ESC}[97;65u`);
});

test("kitty flags 2 + 8: modifier keys, with the spec's own lock-free examples", () => {
  const f = { flags: D | E | A };
  assert.equal(enc(k("Shift", { code: "ShiftLeft", shift: true }), f), `${ESC}[57441;2u`);
  assert.equal(enc(k("Shift", { code: "ShiftLeft", type: "release" }), f), `${ESC}[57441;1:3u`);
  assert.equal(enc(k("Shift", { code: "ShiftRight", shift: true }), f), `${ESC}[57447;2u`);
  assert.equal(enc(k("Control", { code: "ControlLeft", ctrl: true }), f), `${ESC}[57442;5u`);
  assert.equal(enc(k("Control", { code: "ControlRight", ctrl: true }), f), `${ESC}[57448;5u`);
  assert.equal(enc(k("Alt", { code: "AltLeft", alt: true }), f), `${ESC}[57443;3u`);
  assert.equal(enc(k("Meta", { code: "MetaRight", meta: true }), f), `${ESC}[57450;9u`);
  assert.equal(enc(k("CapsLock", { capsLock: true }), f), `${ESC}[57358;65u`);
  assert.equal(enc(k("NumLock", { numLock: true }), f), `${ESC}[57360;129u`);
  assert.equal(enc(k("a", { type: "release" }), f), `${ESC}[97;1:3u`);
  assert.equal(enc(k("a", { type: "repeat" }), f), `${ESC}[97;1:2u`);
  assert.equal(enc(k("Enter", { type: "release" }), f), `${ESC}[13;1:3u`);
  // Modifier keys are silent without flag 8.
  assert.equal(enc(k("Shift", { shift: true }), { flags: D | E }), "");
});

test("kitty flags 8 + 16: associated text on press and repeat, never release", () => {
  const f = { flags: D | E | A | T };
  assert.equal(enc(k("a"), f), `${ESC}[97;;97u`);
  assert.equal(enc(k("A", { shift: true }), f), `${ESC}[97;2;65u`);
  assert.equal(enc(k("a", { type: "repeat" }), f), `${ESC}[97;1:2;97u`);
  assert.equal(enc(k("a", { type: "release" }), f), `${ESC}[97;1:3u`);
  assert.equal(enc(k("a", { ctrl: true }), f), `${ESC}[97;5u`);
  assert.equal(enc(k("é"), f), `${ESC}[233;;233u`);
  assert.equal(enc(k("😀"), f), `${ESC}[128512;;128512u`);
  assert.equal(enc(k("Enter"), f), `${ESC}[13u`);
  assert.equal(enc(k("ArrowUp"), f), `${ESC}[A`);
  // Flag 16 without 8: text keys already send text.
  assert.equal(enc(k("a"), { flags: D | T }), "a");
});

test("kitty flag 4 (alternate keys) is not reported", () => {
  assert.equal(enc(k("a", { ctrl: true }), { flags: D | 4 }), `${ESC}[97;5u`);
});

test("kitty keypad keys under flag 8", () => {
  const f = { flags: D | A };
  assert.equal(enc(k("5", { code: "Numpad5" }), f), `${ESC}[57404u`);
  assert.equal(enc(k("Enter", { code: "NumpadEnter" }), f), `${ESC}[57414u`);
  assert.equal(enc(k("+", { code: "NumpadAdd" }), f), `${ESC}[57413u`);
  assert.equal(enc(k("ArrowUp", { code: "Numpad8" }), f), `${ESC}[57419u`);
  assert.equal(enc(k("5", { code: "Numpad5" }), { flags: D | A | T }), `${ESC}[57404;;53u`);
  assert.equal(enc(k("5", { code: "Numpad5" }), { flags: D }), "5");
  assert.equal(enc(k("Enter", { code: "NumpadEnter" }), { flags: D }), "\r");
});

// AltGr: Windows reports ctrl + alt with the typed character; Linux reports only AltGraph. Both send text.
const LAYOUTS = {
  german: [["@", "KeyQ"], ["€", "KeyE"], ["{", "Digit7"], ["[", "Digit8"], ["\\", "Minus"], ["|", "IntlBackslash"]],
  french: [["@", "Digit0"], ["€", "KeyE"], ["{", "Digit4"], ["[", "Digit5"], ["\\", "Digit8"], ["|", "Digit6"]],
};

for (const [layout, keys] of Object.entries(LAYOUTS)) {
  test(`AltGr on a ${layout} layout sends text (Windows: ctrl+alt)`, () => {
    for (const [ch, code] of keys) {
      const ev = { key: ch, code, ctrl: true, alt: true };
      assert.equal(enc(ev), ch, `${ch} legacy`);
      assert.equal(enc(ev, { flags: D }), ch, `${ch} flag 1`);
      assert.equal(enc(ev, { flags: D | E }), ch, `${ch} flag 1+2`);
      assert.equal(enc({ ...ev, type: "release" }, { flags: D | E }), "", `${ch} release without flag 8`);
      const cp = ch.codePointAt(0);
      assert.equal(enc(ev, { flags: D | A | T }), `${ESC}[${cp};;${cp}u`, `${ch} flags 1+8+16`);
      assert.equal(enc(ev, { flags: D | A }), `${ESC}[${cp}u`, `${ch} flags 1+8`);
      assert.equal(enc({ ...ev, type: "release" }, { flags: D | E | A | T }), `${ESC}[${cp};1:3u`, `${ch} release flag 8`);
    }
  });

  test(`AltGr on a ${layout} layout sends text (Linux: AltGraph state only)`, () => {
    for (const [ch, code] of keys) {
      const ev = { key: ch, code, altGraph: true };
      assert.equal(enc(ev), ch);
      assert.equal(enc(ev, { flags: D }), ch);
      const cp = ch.codePointAt(0);
      assert.equal(enc(ev, { flags: D | A | T }), `${ESC}[${cp};;${cp}u`);
    }
  });
}

test("AltGr rule leaves real chords alone", () => {
  // ctrl+alt with a named key is not text.
  assert.equal(enc(k("ArrowUp", { ctrl: true, alt: true })), `${ESC}[1;7A`);
  assert.equal(enc(k("Enter", { ctrl: true, alt: true }), { flags: D }), `${ESC}[13;7u`);
  // ctrl+alt with an ASCII letter is a chord (no layout's AltGr needs one); AltGraph state still wins.
  assert.equal(enc(k("a", { ctrl: true, alt: true }), { flags: D }), `${ESC}[97;7u`);
  assert.equal(enc(k("q", { ctrl: true, alt: true, altGraph: true }), { flags: D }), "q");
  assert.equal(enc(k("ą", { ctrl: true, alt: true })), "ą");
  // alt alone, ctrl alone stay chords.
  assert.equal(enc(k("@", { alt: true })), `${ESC}@`);
  assert.equal(enc(k("@", { alt: true }), { flags: D }), `${ESC}[64;3u`);
  // Cmd with AltGr text is still a chord under flag 1.
  assert.equal(enc(k("@", { altGraph: true, meta: true }), { flags: D }), `${ESC}[64;9u`);
});

test("keyEventFromDom reads the DOM fields and modifier states", () => {
  const dom = {
    key: "@", code: "KeyQ", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: false,
    getModifierState: (n) => n === "AltGraph" || n === "CapsLock",
  };
  const ev = keyEventFromDom(dom);
  assert.deepEqual(ev, {
    type: "press", key: "@", code: "KeyQ", shift: false, ctrl: true, alt: true, meta: false,
    altGraph: true, capsLock: true, numLock: false,
  });
  assert.equal(keyEventFromDom({ ...dom, repeat: true }).type, "repeat");
  assert.equal(keyEventFromDom(dom, "release").type, "release");
  assert.equal(keyEventFromDom({ key: "a" }).altGraph, false);
});

test("encodeText: IME and phone keyboard text", () => {
  assert.equal(encodeText("héllo"), "héllo");
  assert.equal(encodeText("a\x1b[31mb\x03"), "a[31mb");
  assert.equal(encodeText(""), "");
  assert.equal(encodeText("\x1b"), "");
  assert.equal(encodeText("你好", { flags: D | A | T }), `${ESC}[0;;20320:22909u`);
  assert.equal(encodeText("你好", { flags: D | A }), "你好");
  assert.equal(encodeText("x", { flags: D }), "x");
});
