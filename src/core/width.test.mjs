// Width: core width() and the screen's columns both equal cli-kit's width() on a corpus.
//
// GOLDEN is generated from cli-kit's own width() (open-sauce cli-kit/render.mjs), not imported
// across repos. To regenerate: in open-sauce, run
//   node --input-type=module -e 'import { width } from "./cli-kit/render.mjs"; for (const s of JSON.parse(process.argv[1])) console.log(JSON.stringify([s, width(s)]) + ",")' '<the strings as a JSON array>'
// and paste the lines below.

import { test } from "node:test";
import assert from "node:assert/strict";
import { width, cpWidth, graphemeWidth, joinsCluster, plainCp } from "./width.mjs";
import { rng, term, text } from "./testkit.mjs";

const GOLDEN = [
  ["hello", 5],
  ["漢字", 4],
  ["ｱｲｳ", 3],
  ["Ａ", 2],
  ["é", 1],
  ["á̂̃", 1],
  ["́", 0],
  ["각", 2], // Hangul L V T
  ["가", 2],
  ["한국어", 6],
  ["ᄀ가", 2],
  ["क्ष", 1], // Devanagari conjunct (GB9c)
  ["क्षि", 1],
  ["नमस्ते", 3],
  ["कि", 1],
  ["กำ", 1], // Thai SARA AM (SpacingMark)
  ["ภาษาไทย", 7],
  ["น้ำ", 1],
  ["؀a", 1], // Arabic number sign (Prepend)
  ["؀٣", 1],
  ["مرحبا", 5],
  ["😀", 2],
  ["👍🏽", 2],
  ["🏽", 2],
  ["👨‍👩‍👧", 2],
  ["a‍😀", 3], // ZWJ after a non-pictograph doesn't join the emoji
  ["😀‍", 2],
  ["‍", 0],
  ["🇩🇪", 2],
  ["🇩🇪🇫", 4],
  ["🇩", 2],
  ["#️⃣", 2],
  ["❤️", 2],
  ["☺", 1],
  ["☺️", 2],
  ["☺︎", 1],
  ["a️", 2],
  ["​", 0],
  ["a­b", 3],
  ["│─┼", 3],
  ["█▀▄", 3],
  ["⣿⠁", 2],
  ["x⃝", 1],
  ["snake 🐍 score 10", 17],
  ["日本語 text ünïcödé", 19],
];

test("core width() equals cli-kit's width() on the corpus", () => {
  for (const [s, w] of GOLDEN) assert.equal(width(s), w, JSON.stringify(s));
});

test("the screen's columns equal cli-kit's width() on the corpus, whole and codepoint by codepoint", () => {
  const enc = new TextEncoder();
  for (const [s, w] of GOLDEN) {
    for (const bytewise of [false, true]) {
      const t = term(40, 1);
      if (bytewise) for (const b of enc.encode(s)) t.write(Uint8Array.of(b));
      else t.write(s);
      assert.equal(t.x, w, `${JSON.stringify(s)}${bytewise ? " bytewise" : ""}`);
    }
  }
});

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// A grapheme that starts with a zero-width codepoint and holds VS16 (no base for it to modify):
// cli-kit counts it 2 columns; the screen drops the zero-width lead and counts the rest.
const lonesVS16 = (s) =>
  [...graphemes.segment(s)].some((g) => cpWidth(g.segment.codePointAt(0)) === 0 && g.segment.includes("️"));

test("random mixes of joining codepoints: screen columns equal width()", () => {
  // Hangul L/V/T/LV/LVT, Devanagari consonants and virama, Thai, Arabic Prepend, ZWJ, ZWNJ,
  // VS15/16, skin tones, keycap, regional indicators, pictographs, CJK, soft hyphen, tag, ASCII
  const POOL = [
    0x1100, 0x1101, 0x1161, 0x1162, 0x11a8, 0x11a9, 0xac00, 0xac01, 0x0915, 0x0937, 0x094d, 0x093f,
    0x0e01, 0x0e33, 0x0e49, 0x0600, 0x0663, 0x200d, 0x200c, 0xfe0e, 0xfe0f, 0x1f3fd, 0x20e3, 0x0301,
    0x1f1e9, 0x1f1ea, 0x1f1fa, 0x1f600, 0x1f468, 0x2764, 0x263a, 0x6f22, 0x00ad, 0x61, 0x23, 0xe0067,
  ];
  for (let seed = 1; seed <= 3000; seed++) {
    const r = rng(seed);
    const n = 1 + Math.floor(r() * 8);
    let s = "";
    for (let i = 0; i < n; i++) s += String.fromCodePoint(POOL[Math.floor(r() * POOL.length)]);
    if (lonesVS16(s)) continue; // the known divergence below
    const t = term(40, 1);
    t.write(s);
    assert.equal(t.x, width(s), `seed ${seed}: ${JSON.stringify(s)}`);
  }
});

test("known divergence: a lone VS16 is 0 columns on screen, 2 in cli-kit", () => {
  // cli-kit's EMOJI_WIDE matches U+FE0F alone; with nothing to modify the screen drops it.
  assert.equal(width("️"), 2);
  const t = term(10, 1);
  t.write("️");
  assert.equal(t.x, 0);
});

test("cpWidth and plainCp for single codepoints", () => {
  assert.deepEqual([0x41, 0x0a, 0x301, 0x200d, 0xfe0f, 0x6f22, 0x1f600, 0x1f1e9].map(cpWidth), [1, 0, 0, 0, 0, 2, 2, 2]);
  assert.deepEqual([0x41, 0x2500, 0x6f22, 0x1f600, 0x301, 0x200d, 0x600, 0xe33, 0x1100, 0x1f1e9].map(plainCp), [
    true, true, true, true, false, false, false, false, false, false,
  ]);
});

test("joinsCluster follows the segmenter", () => {
  assert.equal(joinsCluster(0x65, 0x301, "e"), true);
  assert.equal(joinsCluster(0x1f468, 0x200d, "👨"), true);
  assert.equal(joinsCluster(0x200d, 0x1f469, "👨‍"), true);
  assert.equal(joinsCluster(0x200d, 0x1f600, "a‍"), false);
  assert.equal(joinsCluster(0x1f1e9, 0x1f1ea, "🇩"), true);
  assert.equal(joinsCluster(0x1f1ea, 0x1f1eb, "🇩🇪"), false);
  assert.equal(joinsCluster(0x94d, 0x937, "क्"), true);
  assert.equal(joinsCluster(0x600, 0x61, "؀"), true);
  assert.equal(joinsCluster(0x61, 0x62, "a"), false);
  assert.equal(graphemeWidth("👨‍👩‍👧"), 2);
});

test("the screen keeps each cluster in one cell", () => {
  const t = term(20, 1);
  t.write("क्षि|؀a|a‍😀");
  assert.equal(text(t)[0], "क्षि|؀a|a‍😀");
  assert.equal(t.lines[0].text(0), "क्षि");
  assert.equal(t.lines[0].text(2), "؀a");
});
