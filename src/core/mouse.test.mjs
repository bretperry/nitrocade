import { test } from "node:test";
import assert from "node:assert/strict";
import { createMouseEncoder } from "./mouse.mjs";

const ESC = "\x1b";
const ev = (action, button, x, y, extra = {}) => ({ action, button, x, y, ...extra });
const sgr = (tracking) => ({ tracking, sgr: true });

test("no tracking mode sends nothing", () => {
  const m = createMouseEncoder();
  assert.equal(m.encode(ev("press", "left", 0, 0), { tracking: 0, sgr: true }), "");
  assert.equal(m.encode(ev("press", "left", 0, 0)), "");
});

test("SGR 1006: press, release, buttons, 1-based cells", () => {
  const m = createMouseEncoder();
  assert.equal(m.encode(ev("press", "left", 0, 0), sgr(1000)), `${ESC}[<0;1;1M`);
  assert.equal(m.encode(ev("release", "left", 0, 0), sgr(1000)), `${ESC}[<0;1;1m`);
  assert.equal(m.encode(ev("press", "middle", 9, 4), sgr(1000)), `${ESC}[<1;10;5M`);
  assert.equal(m.encode(ev("press", "right", 79, 23), sgr(1000)), `${ESC}[<2;80;24M`);
  assert.equal(m.encode(ev("release", "right", 79, 23), sgr(1000)), `${ESC}[<2;80;24m`);
  assert.equal(m.encode(ev("press", "left", 300, 120), sgr(1000)), `${ESC}[<0;301;121M`);
});

test("SGR modifiers: shift 4, alt 8, ctrl 16", () => {
  const m = createMouseEncoder();
  assert.equal(m.encode(ev("press", "left", 1, 1, { shift: true }), sgr(1000)), `${ESC}[<4;2;2M`);
  assert.equal(m.encode(ev("press", "left", 1, 1, { alt: true }), sgr(1000)), `${ESC}[<8;2;2M`);
  assert.equal(m.encode(ev("press", "right", 1, 1, { ctrl: true, shift: true }), sgr(1000)), `${ESC}[<22;2;2M`);
});

test("wheel: 64 up, 65 down, 66 and 67 sideways, no release", () => {
  const m = createMouseEncoder();
  assert.equal(m.encode(ev("wheel", "up", 2, 3), sgr(1000)), `${ESC}[<64;3;4M`);
  assert.equal(m.encode(ev("wheel", "down", 2, 3), sgr(1000)), `${ESC}[<65;3;4M`);
  assert.equal(m.encode(ev("wheel", "wheel-left", 2, 3), sgr(1000)), `${ESC}[<66;3;4M`);
  assert.equal(m.encode(ev("wheel", "wheel-right", 2, 3, { ctrl: true }), sgr(1000)), `${ESC}[<83;3;4M`);
  assert.equal(m.encode(ev("wheel", "sideways", 2, 3), sgr(1000)), "");
});

test("motion by mode: 1000 none, 1002 drag only, 1003 all", () => {
  const drag = ev("move", "left", 5, 5);
  const bare = ev("move", "none", 6, 5);
  const bareImplicit = ev("move", undefined, 7, 5);
  for (const [mode, wantDrag, wantBare] of [[1000, "", ""], [1002, `${ESC}[<32;6;6M`, ""], [1003, `${ESC}[<32;6;6M`, `${ESC}[<35;7;6M`]]) {
    const m = createMouseEncoder();
    assert.equal(m.encode(drag, sgr(mode)), wantDrag, `drag in ${mode}`);
    assert.equal(m.encode(bare, sgr(mode)), wantBare, `bare in ${mode}`);
  }
  assert.equal(createMouseEncoder().encode(bareImplicit, sgr(1003)), `${ESC}[<35;8;6M`);
  assert.equal(createMouseEncoder().encode(ev("move", "right", 0, 0, { shift: true }), sgr(1002)), `${ESC}[<38;1;1M`);
});

test("a pointer still in one cell is reported once; any other event rearms it", () => {
  const m = createMouseEncoder();
  const mv = ev("move", "none", 4, 4);
  assert.equal(m.encode(mv, sgr(1003)), `${ESC}[<35;5;5M`);
  assert.equal(m.encode(mv, sgr(1003)), "");
  assert.equal(m.encode(ev("move", "none", 4, 4, { shift: true }), sgr(1003)), `${ESC}[<39;5;5M`);
  assert.equal(m.encode(ev("move", "none", 5, 4), sgr(1003)), `${ESC}[<35;6;5M`);
  assert.equal(m.encode(ev("press", "left", 5, 4), sgr(1003)), `${ESC}[<0;6;5M`);
  assert.equal(m.encode(ev("move", "none", 5, 4), sgr(1003)), `${ESC}[<35;6;5M`);
  m.encode(ev("move", "none", 9, 9), sgr(1003));
  m.reset();
  assert.equal(m.encode(ev("move", "none", 9, 9), sgr(1003)), `${ESC}[<35;10;10M`);
});

test("X10 form without SGR: 32-offset bytes, release is button 3, cells past 95 dropped", () => {
  const m = createMouseEncoder();
  const x10 = (tracking) => ({ tracking, sgr: false });
  assert.equal(m.encode(ev("press", "left", 0, 0), x10(1000)), `${ESC}[M !!`);
  assert.equal(m.encode(ev("release", "left", 0, 0), x10(1000)), `${ESC}[M#!!`);
  assert.equal(m.encode(ev("press", "right", 9, 4), x10(1000)), `${ESC}[M"*%`);
  assert.equal(m.encode(ev("wheel", "up", 0, 0), x10(1000)), `${ESC}[M`.concat("`", "!!"));
  assert.equal(m.encode(ev("press", "left", 94, 94), x10(1000)), `${ESC}[M \x7f\x7f`);
  assert.equal(m.encode(ev("press", "left", 95, 0), x10(1000)), "");
  assert.equal(m.encode(ev("move", "left", 0, 0), x10(1002)), `${ESC}[M@!!`);
});

test("bad input sends nothing and never throws", () => {
  const m = createMouseEncoder();
  assert.equal(m.encode(null, sgr(1000)), "");
  assert.equal(m.encode(ev("press", "left", NaN, 0), sgr(1000)), "");
  assert.equal(m.encode(ev("press", "none", 0, 0), sgr(1000)), "");
  assert.equal(m.encode(ev("press", "back", 0, 0), sgr(1000)), "");
  assert.equal(m.encode(ev("hover", "left", 0, 0), sgr(1000)), "");
  assert.equal(m.encode(ev("press", "left", 0, 0), sgr(1001)), "");
  assert.equal(m.encode(ev("press", "left", -3, 2.9), sgr(1000)), `${ESC}[<0;1;3M`);
});
