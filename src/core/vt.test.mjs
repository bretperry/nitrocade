// Parser unit tests: what the sink receives for each state-machine path.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createParser, STATES } from "./vt.mjs";
import { MAX_PARAMS, PARAM_MAX } from "./limits.mjs";

function record() {
  const calls = [];
  const sink = {
    printAscii: (b, i, j) => calls.push(["text", String.fromCharCode(...b.subarray(i, j))]),
    print: (cp) => calls.push(["print", cp]),
    execute: (c) => calls.push(["exec", c]),
    csi: (f, p, subs, n, prefix, inter) =>
      calls.push(["csi", String.fromCharCode(f), Array.from(p.subarray(0, n)), Array.from(subs.subarray(0, n)), prefix && String.fromCharCode(prefix), inter]),
    esc: (f, inter) => calls.push(["esc", String.fromCharCode(f), inter]),
    osc: (s) => calls.push(["osc", s]),
  };
  const p = createParser(sink);
  const enc = new TextEncoder();
  return { calls, p, write: (s) => p.write(typeof s === "string" ? enc.encode(s) : s) };
}

test("text runs, controls, and UTF-8", () => {
  const r = record();
  r.write("ab\rcé\u{1f600}\x7f");
  assert.deepEqual(r.calls, [["text", "ab"], ["exec", 13], ["text", "c"], ["print", 0xe9], ["print", 0x1f600]]);
});

test("CSI params, defaults, sub-parameters, prefix, intermediates", () => {
  const r = record();
  r.write("\x1b[m\x1b[1;;3H\x1b[38:2::1:2:3m\x1b[?1049h\x1b[5 q\x1b[?2026$p\x1b[>c");
  assert.deepEqual(r.calls, [
    ["csi", "m", [], [], 0, 0],
    ["csi", "H", [1, 0, 3], [0, 0, 0], 0, 0],
    ["csi", "m", [38, 2, 0, 1, 2, 3], [0, 1, 1, 1, 1, 1], 0, 0],
    ["csi", "h", [1049], [0], "?", 0],
    ["csi", "q", [5], [0], 0, 0x20],
    ["csi", "p", [2026], [0], "?", 0x24],
    ["csi", "c", [], [], ">", 0],
  ]);
});

test("CSI overflow clamps values and drops extra params", () => {
  const r = record();
  r.write(`\x1b[99999999;${"1;".repeat(MAX_PARAMS + 10)}m`);
  const [, , params] = r.calls[0];
  assert.equal(params.length, MAX_PARAMS);
  assert.equal(params[0], PARAM_MAX);
});

test("a private marker after a parameter, or a digit after an intermediate, ignores the sequence", () => {
  const r = record();
  r.write("\x1b[1?h\x1b[ 1qX");
  assert.deepEqual(r.calls, [["text", "X"]]);
});

test("C0 inside CSI executes without ending it", () => {
  const r = record();
  r.write("\x1b[1\n2H");
  assert.deepEqual(r.calls, [["exec", 10], ["csi", "H", [12], [0], 0, 0]]);
});

test("ESC sequences with intermediates", () => {
  const r = record();
  r.write("\x1b7\x1b#8\x1b(0");
  assert.deepEqual(r.calls, [["esc", "7", 0], ["esc", "8", 0x23], ["esc", "0", 0x28]]);
});

test("OSC ends on BEL or ST; CAN aborts it; ESC inside dispatches it", () => {
  const r = record();
  r.write("\x1b]2;aé\x07\x1b]0;b\x1b\\\x1b]2;c\x18\x1b]2;d\x1b[H");
  assert.deepEqual(r.calls, [
    ["osc", "2;aé"],
    ["osc", "0;b"],
    ["esc", "\\", 0],
    ["osc", "2;d"],
    ["csi", "H", [], [], 0, 0],
  ]);
});

test("DCS, SOS, PM, and APC strings are swallowed", () => {
  const r = record();
  r.write("\x1bP1$rq\x07x\x1b\\\x1bXsos\x1b\\\x1b^pm\x1b\\\x1b_Gapc\x1b\\ok");
  assert.deepEqual(r.calls.filter((c) => c[0] !== "esc"), [["text", "ok"]]);
});

test("CAN and SUB return to ground from any state", () => {
  const r = record();
  r.write("\x1b[12\x18A\x1b\x1aB");
  assert.deepEqual(r.calls, [["text", "A"], ["text", "B"]]);
  assert.equal(r.p.state, STATES.GROUND);
});

test("UTF-8 split across writes decodes once", () => {
  const r = record();
  const b = new TextEncoder().encode("\u{1f600}");
  for (const byte of b) r.write(Uint8Array.of(byte));
  assert.deepEqual(r.calls, [["print", 0x1f600]]);
});

test("overlong, surrogate, and out-of-range sequences become U+FFFD", () => {
  const r = record();
  r.write(Uint8Array.of(0xc0, 0x80, 0xe0, 0x80, 0x80, 0xed, 0xa0, 0x80, 0xf4, 0x90, 0x80, 0x80));
  assert.ok(r.calls.every((c) => c[0] === "print" && c[1] === 0xfffd));
  assert.ok(r.calls.length >= 4);
});

test("reset returns to ground and drops partial input", () => {
  const r = record();
  r.write("\x1b[12");
  r.write(Uint8Array.of(0xe2));
  r.p.reset();
  r.write("A");
  assert.deepEqual(r.calls, [["text", "A"]]);
});
