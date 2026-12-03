// Width: matches cli-kit's width for whole strings; cpWidth and joinsCluster rebuild the same
// clusters one codepoint at a time.

import { test } from "node:test";
import assert from "node:assert/strict";
import { width, cpWidth, graphemeWidth, joinsCluster } from "./width.mjs";
import { term, text } from "./testkit.mjs";

const SAMPLES = ["abc", "漢字", "ｱ", "é", "😀", "👍🏽", "👨‍👩‍👧", "🇩🇪", "❤️", "#️⃣", "│█⣿", "\x1b[31mred\x1b[0m"];

test("width matches cli-kit's rules", () => {
  assert.deepEqual(SAMPLES.map(width), [3, 4, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3]);
});

test("cpWidth for single codepoints", () => {
  assert.deepEqual([0x41, 0x0a, 0x301, 0x200d, 0xfe0f, 0x6f22, 0x1f600, 0x1f1e9].map(cpWidth), [1, 0, 0, 0, 0, 2, 2, 2]);
});

test("joinsCluster: extend, ZWJ, regional-indicator pairs", () => {
  assert.equal(joinsCluster(0x65, 0x301, "e"), true);
  assert.equal(joinsCluster(0x1f468, 0x200d, "👨"), true);
  assert.equal(joinsCluster(0x200d, 0x1f469, "👨‍"), true);
  assert.equal(joinsCluster(0x200d, 0x61, "👨‍"), false);
  assert.equal(joinsCluster(0x1f1e9, 0x1f1ea, "🇩"), true);
  assert.equal(joinsCluster(0x1f1ea, 0x1f1eb, "🇩🇪"), false);
  assert.equal(joinsCluster(0x61, 0x62, "a"), false);
});

test("the screen's columns equal width() for each sample", () => {
  for (const s of SAMPLES.slice(0, -1)) {
    const t = term(20, 1);
    t.write(s);
    assert.equal(t.x, width(s), s);
    assert.equal(text(t)[0], s);
  }
  assert.equal(graphemeWidth("👨‍👩‍👧"), 2);
});
