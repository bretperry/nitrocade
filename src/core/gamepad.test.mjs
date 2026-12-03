import { test } from "node:test";
import assert from "node:assert/strict";
import { gamepadStep, PAD_KEYS } from "./gamepad.mjs";
import { encodeKey } from "./keys.mjs";

const pad = (...pressed) => ({ buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })) });
const names = (events) => events.map((e) => `${e.type}:${e.code}`);

test("the map: d-pad to arrows, A to Enter, B to Esc, Start to Space", () => {
  const want = { 12: "ArrowUp", 13: "ArrowDown", 14: "ArrowLeft", 15: "ArrowRight", 0: "Enter", 1: "Escape", 9: "Space" };
  for (const [button, code] of Object.entries(want)) {
    const { events } = gamepadStep([], [pad(Number(button))]);
    assert.deepEqual(names(events), [`press:${code}`], `button ${button}`);
  }
  assert.equal(PAD_KEYS.length, 7);
  assert.equal(PAD_KEYS.find((m) => m.button === 9).key, " ");
});

test("a button that lifts emits release", () => {
  let s = gamepadStep([], [pad(0)]);
  assert.deepEqual(names(s.events), ["press:Enter"]);
  s = gamepadStep(s.held, [pad(0)]);
  assert.deepEqual(s.events, [], "held: no repeat events");
  s = gamepadStep(s.held, [pad()]);
  assert.deepEqual(names(s.events), ["release:Enter"]);
  assert.deepEqual(s.held, []);
  s = gamepadStep(s.held, [pad()]);
  assert.deepEqual(s.events, []);
});

test("d-pad slide: up to right releases first, then presses", () => {
  const a = gamepadStep([], [pad(12)]);
  const b = gamepadStep(a.held, [pad(15)]);
  assert.deepEqual(names(b.events), ["release:ArrowUp", "press:ArrowRight"]);
});

test("a pad that disappears releases everything it held", () => {
  const a = gamepadStep([], [pad(12, 0, 9)]);
  assert.deepEqual(names(a.events), ["press:ArrowUp", "press:Enter", "press:Space"]);
  for (const gone of [[], [null], null]) {
    assert.deepEqual(names(gamepadStep(a.held, gone).events), ["release:ArrowUp", "release:Enter", "release:Space"]);
  }
});

test("two pads share a key: one press, release only when both lift", () => {
  const a = gamepadStep([], [pad(0), pad(0)]);
  assert.deepEqual(names(a.events), ["press:Enter"]);
  const b = gamepadStep(a.held, [pad(), pad(0)]);
  assert.deepEqual(b.events, []);
  const c = gamepadStep(b.held, [pad(), pad()]);
  assert.deepEqual(names(c.events), ["release:Enter"]);
});

test("unmapped buttons and malformed pads are ignored", () => {
  assert.deepEqual(gamepadStep([], [pad(2, 3, 4, 5, 6, 7, 8, 10, 11, 16)]).events, []);
  assert.deepEqual(gamepadStep([], [{}, { buttons: null }, undefined]).events, []);
  assert.deepEqual(gamepadStep([], [{ buttons: [true] }]).events.map((e) => e.code), ["Enter"]);
  assert.deepEqual(gamepadStep([], undefined).events, []);
});

test("events feed keys.encodeKey: legacy press only, kitty press and release", () => {
  const a = gamepadStep([], [pad(12)]);
  const b = gamepadStep(a.held, [pad()]);
  assert.equal(encodeKey(a.events[0]), "\x1b[A");
  assert.equal(encodeKey(b.events[0]), "");
  assert.equal(encodeKey(b.events[0], { flags: 3 }), "\x1b[1;1:3A");
  assert.equal(encodeKey(gamepadStep([], [pad(1)]).events[0], { flags: 1 }), "\x1b[27u");
  assert.equal(encodeKey(gamepadStep([], [pad(9)]).events[0]), " ");
});
