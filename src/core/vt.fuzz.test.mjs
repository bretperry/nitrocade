// Fuzz: random and hostile bytes never throw, never loop (each test has a timeout), and leave
// every structure within its bound (limits.mjs) and the cursor on the grid.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, term } from "./testkit.mjs";
import { stream, chunks } from "./streams.mjs";
import { OSC_MAX, KITTY_STACK_MAX, LINKS_MAX, CLUSTER_MAX } from "./limits.mjs";

const enc = new TextEncoder();

function assertBounded(s, label) {
  assert.ok(s.x >= 0 && s.x < s.cols && s.y >= 0 && s.y < s.rows, `${label}: cursor ${s.x},${s.y} off grid`);
  assert.ok(s.top >= 0 && s.top < s.bottom + (s.rows === 1 ? 1 : 0) && s.bottom < s.rows, `${label}: region`);
  assert.ok(s.parser.oscLength <= OSC_MAX, `${label}: osc buffer`);
  assert.ok(s.links.length <= LINKS_MAX + 1, `${label}: link table ${s.links.length}`);
  assert.ok(s.scrollbackLength <= s.scrollbackMax, `${label}: scrollback`);
  for (const b of [s.main, s.alt]) {
    assert.equal(b.lines.length, s.rows, `${label}: row count`);
    assert.ok(b.kittyStack.length <= KITTY_STACK_MAX, `${label}: kitty stack`);
    for (const row of b.lines) {
      assert.equal(row.cols, s.cols, `${label}: row width`);
      if (row.clusters) {
        assert.ok(row.clusters.size <= s.cols, `${label}: clusters per row`);
        for (const c of row.clusters.values()) assert.ok(c.length <= CLUSTER_MAX + 2, `${label}: cluster length ${c.length}`);
      }
    }
  }
}

test("random bytes: no throw, bounded state", { timeout: 60000 }, () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const r = rng(seed);
    const s = term(1 + Math.floor(r() * 30), 1 + Math.floor(r() * 10), { scrollback: Math.floor(r() * 20) });
    const bytes = new Uint8Array(500);
    for (let i = 0; i < bytes.length; i++) {
      // bias toward bytes that drive the state machine
      bytes[i] = r() < 0.5 ? Math.floor(r() * 256) : [0x1b, 0x5b, 0x5d, 0x3b, 0x3a, 0x3f, 0x07, 0x9c, 0x50, 0x5c, 0x31, 0x6d][Math.floor(r() * 12)];
    }
    for (const c of chunks(r, bytes)) s.write(c);
    assertBounded(s, `seed ${seed}`);
  }
});

test("structured streams: no throw, bounded state", { timeout: 60000 }, () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const r = rng(seed * 7919);
    const s = term(1 + Math.floor(r() * 30), 1 + Math.floor(r() * 10), { scrollback: Math.floor(r() * 20) });
    s.write(stream(r, 200));
    if (r() < 0.3) s.resize(1 + Math.floor(r() * 30), 1 + Math.floor(r() * 10));
    s.write(stream(r, 50));
    assertBounded(s, `seed ${seed}`);
  }
});

test("hostile inputs stay bounded", { timeout: 60000 }, () => {
  const s = term(80, 24, { scrollback: 100 });
  const big = (str, n) => enc.encode(str.repeat(n));

  s.write("\x1b]2;");
  s.write(big("A", 1_000_000)); // OSC far past OSC_MAX
  assert.ok(s.parser.oscLength <= OSC_MAX);
  s.write("\x07");
  assert.equal(s.out.titles.length, 0, "an over-long OSC is dropped whole");

  s.write(`\x1b[${"1;".repeat(100000)}m`); // endless params
  s.write(`\x1b[${"9".repeat(100000)}A`); // huge param
  assertBounded(s, "params");

  // a table full of live links: one linked cell each, none scrolled away
  const full = term(100, 50);
  for (let i = 0; i < LINKS_MAX; i++) full.write(`\x1b]8;;https://live.example/${i}\x1b\\L`);
  full.write("\x1b]8;;\x1b\\");
  assert.equal(full.links.length, LINKS_MAX + 1, "table full");
  const t0 = performance.now();
  for (let i = 0; i < 2000; i++) full.write(`\x1b[50;1H\x1b]8;;https://new.example/${i}\x1b\\N\x1b]8;;\x1b\\`);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `2000 OSC 8s on a full table took ${ms.toFixed(0)} ms`);
  assertBounded(full, "full link table");

  s.write("e");
  s.write(big("́", 100000)); // endless combining marks on one cell
  assertBounded(s, "combining");

  for (let i = 0; i < LINKS_MAX * 2; i++) s.write(`\x1b]8;;https://x.example/${i}\x1b\\L\x1b]8;;\x1b\\\r\n`);
  assertBounded(s, "links");

  s.write(big("\x1b[>1u", 1000)); // kitty push flood
  assertBounded(s, "kitty");

  s.write("x\x1b[65535b"); // REP capped at a screenful
  s.write("\x1b[65535L\x1b[65535M\x1b[65535@\x1b[65535P\x1b[65535S\x1b[65535T");
  s.write("\x1bP" + "q".repeat(1_000_000) + "\x1b\\"); // long DCS
  s.write("\x1b_" + "G".repeat(1_000_000) + "\x1b\\"); // long APC
  assertBounded(s, "edits");

  const one = term(1, 1, { scrollback: 2 });
  one.write("漢字😀\x1b[2;2Hab\r\n\x1b[?1049hx\x1b[?6h\x1b[H\x1b[5Lq");
  assertBounded(one, "1x1");
});
