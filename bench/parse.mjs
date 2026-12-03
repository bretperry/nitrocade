// Parse throughput through the parser and screen (core/vt → core/screen), one floor per mix:
// ASCII with SGR (PARSE_MIN_MBPS), emoji with ZWJ, VS16, and flags (PARSE_MIN_MBPS_EMOJI), and
// CJK with Hangul (PARSE_MIN_MBPS_CJK). Exits 1 when any mix's median run is under its floor.
// Run: node bench/parse.mjs   (heavy: run it on the Mac mini, not the MacBook)

import { Screen } from "../src/core/screen.mjs";
import * as K from "../src/knobs.mjs";

const RUNS = 7;

// Repeats frame(i) until the corpus reaches size bytes.
function corpus(size, frame) {
  const parts = [];
  let n = 0;
  for (let i = 0; n < size; i++) {
    const b = Buffer.from(frame(i), "utf8");
    parts.push(b);
    n += b.length;
  }
  return new Uint8Array(Buffer.concat(parts));
}

// A game-like frame: cursor moves, truecolor and 256-color SGR runs, short text, box drawing,
// half blocks, and some full-screen scrolling text.
const words = ["snake", "score", "level", "lives", "pause", "hello", "world", "nitro", "cade"];
function asciiFrame(i) {
  let s = `\x1b[${(i % 24) + 1};${(i % 60) + 1}H`;
  for (let k = 0; k < 8; k++) {
    const n = (i * 7 + k * 13) % 256;
    s += k % 2 ? `\x1b[38;2;${n};${255 - n};${(n * 3) & 255}m` : `\x1b[1;38;5;${n};48;5;${255 - n}m`;
    s += words[(i + k) % words.length] + " ";
  }
  s += "\x1b[0m│─┼▀▄█ text text text\r\n";
  if (i % 5 === 0) s += "The quick brown fox jumps over the lazy dog 0123456789.\r\n";
  return s;
}

const emoji = ["😀", "👍🏽", "👨‍👩‍👧", "❤️", "🇺🇸", "🇯🇵", "🐍", "#️⃣", "🧑‍💻", "⭐"];
function emojiFrame(i) {
  let s = `\x1b[${(i % 24) + 1};1H\x1b[38;5;${i % 256}m`;
  for (let k = 0; k < 12; k++) s += String.fromCharCode(0x61 + ((i + k) % 26)) + emoji[(i + k) % emoji.length];
  return s + "\x1b[0m score 10\r\n";
}

const cjk = ["漢字", "日本語", "ｹﾞｰﾑ", "한국어", "게임", "中文字符", "かな", "カタカナ", "점수", "终了"];
function cjkFrame(i) {
  let s = `\x1b[${(i % 24) + 1};1H\x1b[38;2;${i % 256};80;160m`;
  for (let k = 0; k < 10; k++) s += cjk[(i + k) % cjk.length] + " ";
  return s + "\x1b[0m 得点 10\r\n";
}

const MIXES = [
  ["ascii+sgr", 16 * 1024 * 1024, asciiFrame, K.PARSE_MIN_MBPS],
  ["emoji", 4 * 1024 * 1024, emojiFrame, K.PARSE_MIN_MBPS_EMOJI],
  ["cjk", 4 * 1024 * 1024, cjkFrame, K.PARSE_MIN_MBPS_CJK],
];

let failed = false;
for (const [name, size, frame, floor] of MIXES) {
  const data = corpus(size, frame);
  const mbs = [];
  for (let r = 0; r < RUNS; r++) {
    const s = new Screen({ cols: 200, rows: 60, scrollback: K.SCROLLBACK_LINES });
    const t0 = performance.now();
    for (let o = 0; o < data.length; o += 4096) s.write(data.subarray(o, o + 4096));
    const ms = performance.now() - t0;
    mbs.push(data.length / 1e6 / (ms / 1000));
  }
  mbs.sort((a, b) => a - b);
  const median = mbs[Math.floor(RUNS / 2)];
  const ok = median >= floor;
  if (!ok) failed = true;
  console.log(
    `parse ${name}: ${(data.length / 1e6).toFixed(1)} MB, 200x60, 4 KB chunks · median ${median.toFixed(1)} MB/s ` +
      `(min ${mbs[0].toFixed(1)}, max ${mbs[RUNS - 1].toFixed(1)}) · floor ${floor} MB/s ${ok ? "✓" : "✗"}`,
  );
}
process.exitCode = failed ? 1 : 0;
