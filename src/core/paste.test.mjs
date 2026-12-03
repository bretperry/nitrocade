import { test } from "node:test";
import assert from "node:assert/strict";
import { encodePaste } from "./paste.mjs";
import { PASTE_MAX } from "../knobs.mjs";

const ESC = "\x1b";

test("bracketed paste wraps the text in 200~ and 201~", () => {
  assert.deepEqual(encodePaste("hello", { bracketed: true, max: PASTE_MAX }), {
    data: `${ESC}[200~hello${ESC}[201~`, truncated: false,
  });
});

test("unbracketed paste is the bare text", () => {
  assert.deepEqual(encodePaste("hello", { bracketed: false, max: PASTE_MAX }), { data: "hello", truncated: false });
});

test("ESC is stripped in both modes, so pasted text cannot close the bracket", () => {
  const evil = `a${ESC}[201~${ESC}]52;c;x\x07b`;
  assert.equal(encodePaste(evil, { bracketed: true, max: PASTE_MAX }).data, `${ESC}[200~a[201~]52;c;x\x07b${ESC}[201~`);
  assert.equal(encodePaste(evil, { bracketed: false, max: PASTE_MAX }).data, "a[201~]52;c;x\x07b");
  assert.equal(encodePaste(ESC + ESC, { bracketed: true, max: PASTE_MAX }).data, "");
});

test("newlines become CR outside brackets and stay as they are inside", () => {
  assert.equal(encodePaste("a\r\nb\nc\rd", { bracketed: false, max: PASTE_MAX }).data, "a\rb\rc\rd");
  assert.equal(encodePaste("a\r\nb\n", { bracketed: true, max: PASTE_MAX }).data, `${ESC}[200~a\r\nb\n${ESC}[201~`);
});

test("PASTE_MAX caps the paste in UTF-8 bytes and never splits a character", () => {
  const big = "x".repeat(PASTE_MAX + 10);
  const out = encodePaste(big, { bracketed: false, max: PASTE_MAX });
  assert.equal(out.data.length, PASTE_MAX);
  assert.equal(out.truncated, true);
  assert.equal(encodePaste("x".repeat(PASTE_MAX), { bracketed: false, max: PASTE_MAX }).truncated, false);
  // 3-byte characters: 4 bytes allow one, not one and a half.
  assert.deepEqual(encodePaste("€€€", { bracketed: false, max: 4 }), { data: "€", truncated: true });
  assert.deepEqual(encodePaste("😀😀", { bracketed: false, max: 7 }), { data: "😀", truncated: true });
  // Characters ESC stripped do not count toward the cap.
  assert.equal(encodePaste(`${ESC}${ESC}ab`, { bracketed: false, max: 2 }).data, "ab");
  assert.equal(encodePaste("abc", { bracketed: true, max: 0 }).data, "");
});

test("a bracketed paste is capped before the wrapper is added", () => {
  const out = encodePaste("y".repeat(50), { bracketed: true, max: 10 });
  assert.equal(out.data, `${ESC}[200~${"y".repeat(10)}${ESC}[201~`);
  assert.equal(out.truncated, true);
});

test("empty paste sends nothing; a missing cap throws", () => {
  assert.deepEqual(encodePaste("", { bracketed: true, max: PASTE_MAX }), { data: "", truncated: false });
  assert.throws(() => encodePaste("x", { bracketed: true }), TypeError);
});

test("a 1 MB paste with an ESC every other byte stays bounded and ESC-free", () => {
  const nasty = `${ESC}x`.repeat(PASTE_MAX);
  const out = encodePaste(nasty, { bracketed: true, max: PASTE_MAX });
  assert.equal(out.data.slice(6, -6).includes(ESC), false);
  assert.equal(out.data.length, PASTE_MAX + 12);
});
