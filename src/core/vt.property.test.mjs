// Property: a byte stream split at any points yields the same screen as the whole stream at
// once: grid, scrollback, cursor, pen, modes, kitty stacks, links, damage, replies, titles,
// bells, and parser state. 10,000 seeded streams; a failure names its seed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, term, dump } from "./testkit.mjs";
import { stream, chunks } from "./streams.mjs";

const STREAMS = 10000;

test(`any chunking gives the same screen (${STREAMS} streams)`, () => {
  for (let seed = 1; seed <= STREAMS; seed++) {
    const r = rng(seed);
    const cols = 2 + Math.floor(r() * 20);
    const rows = 1 + Math.floor(r() * 8);
    const scrollback = Math.floor(r() * 6);
    const bytes = stream(r, 10 + Math.floor(r() * 60));

    const whole = term(cols, rows, { scrollback });
    whole.write(bytes);

    const split = term(cols, rows, { scrollback });
    for (const c of chunks(r, bytes)) split.write(c);

    assert.deepStrictEqual(dump(split), dump(whole), `seed ${seed}: ${cols}x${rows} sb ${scrollback}`);
  }
});
