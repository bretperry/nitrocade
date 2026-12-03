// Parse throughput: mixed SGR and text through the parser and screen (core/vt → core/screen),
// against PARSE_MIN_MBPS. Exits 1 when the median run is under the budget.
// Run: node bench/parse.mjs   (heavy: run it on the Mac mini, not the MacBook)

import { Screen } from "../src/core/screen.mjs";
import { PARSE_MIN_MBPS, SCROLLBACK_LINES } from "../src/knobs.mjs";

const RUNS = 7;
const TARGET_BYTES = 16 * 1024 * 1024;

// A game-like frame: cursor moves, truecolor and 256-color SGR runs, short text, box drawing,
// half blocks, and some full-screen scrolling text.
function corpus() {
  const parts = [];
  let size = 0;
  let i = 0;
  const words = ["snake", "score", "level", "lives", "pause", "hello", "world", "nitro", "cade"];
  while (size < TARGET_BYTES) {
    let s = `\x1b[${(i % 24) + 1};${(i % 60) + 1}H`;
    for (let k = 0; k < 8; k++) {
      const n = (i * 7 + k * 13) % 256;
      s += k % 2 ? `\x1b[38;2;${n};${255 - n};${(n * 3) & 255}m` : `\x1b[1;38;5;${n};48;5;${255 - n}m`;
      s += words[(i + k) % words.length] + " ";
    }
    s += "\x1b[0m│─┼▀▄█ text text text\r\n";
    if (i % 5 === 0) s += "The quick brown fox jumps over the lazy dog 0123456789.\r\n";
    const b = Buffer.from(s, "utf8");
    parts.push(b);
    size += b.length;
    i++;
  }
  return new Uint8Array(Buffer.concat(parts));
}

const data = corpus();
const mbs = [];
for (let r = 0; r < RUNS; r++) {
  const s = new Screen({ cols: 200, rows: 60, scrollback: SCROLLBACK_LINES });
  const t0 = performance.now();
  for (let o = 0; o < data.length; o += 4096) s.write(data.subarray(o, o + 4096));
  const ms = performance.now() - t0;
  mbs.push(data.length / 1e6 / (ms / 1000));
}
mbs.sort((a, b) => a - b);
const median = mbs[Math.floor(RUNS / 2)];
const ok = median >= PARSE_MIN_MBPS;
console.log(
  `parse: ${(data.length / 1e6).toFixed(1)} MB mixed SGR/text, 200x60, 4 KB chunks · median ${median.toFixed(1)} MB/s ` +
    `(min ${mbs[0].toFixed(1)}, max ${mbs[RUNS - 1].toFixed(1)}) · budget ${PARSE_MIN_MBPS} MB/s ${ok ? "✓" : "✗"}`,
);
process.exitCode = ok ? 0 : 1;
