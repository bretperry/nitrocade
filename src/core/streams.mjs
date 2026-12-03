// Random terminal output for the property and fuzz tests: a weighted mix of text (ASCII, wide,
// emoji, combining marks, ZWJ and flag sequences, malformed UTF-8), C0 controls, and every
// sequence the profile handles, with in-range and hostile parameters.
// Used by: vt.property.test.mjs, vt.fuzz.test.mjs.

const enc = new TextEncoder();

const TEXT = [
  "hello", "a", "xyz ", "0123456789", "~!@#", "é", "é", "á̂", "漢字", "ｱ",
  "😀", "👍🏽", "👨‍👩‍👧", "🇩🇪", "🇩", "#️⃣", "❤️", "‍", "️",
  "́", "क्षि", "│─┼", "█▀▄", "⣿",
];
const C0 = [0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x00, 0x0e, 0x18, 0x1a];
const CSI_FINALS = "@ABCDEFGHIJKLMPSTXZ`abcdefghlmnrsu";
const DEC_MODES = [1, 6, 7, 12, 25, 47, 66, 1000, 1002, 1003, 1004, 1006, 1047, 1048, 1049, 2004, 2026, 2048, 9999];

function pick(r, a) {
  return a[Math.floor(r() * a.length)];
}

function num(r) {
  const k = r();
  if (k < 0.15) return "";
  if (k < 0.75) return String(Math.floor(r() * 12));
  if (k < 0.95) return String(Math.floor(r() * 300));
  return String(Math.floor(r() * 100000));
}

function params(r, max) {
  const n = Math.floor(r() * max);
  const out = [];
  for (let i = 0; i < n; i++) out.push(num(r));
  return out.join(";");
}

function sgr(r) {
  const k = r();
  if (k < 0.2) return `\x1b[${params(r, 4)}m`;
  if (k < 0.4) return `\x1b[38;5;${num(r)}m`;
  if (k < 0.55) return `\x1b[48;2;${num(r)};${num(r)};${num(r)}m`;
  if (k < 0.7) return `\x1b[38:2::${num(r)}:${num(r)}:${num(r)}m`;
  if (k < 0.8) return `\x1b[4:${num(r)}m`;
  if (k < 0.9) return `\x1b[58;2;1;2;3;1m`;
  return `\x1b[${pick(r, [1, 2, 3, 4, 5, 7, 8, 9, 21, 22, 23, 24, 27, 29, 31, 39, 44, 49, 92, 103, 0])}m`;
}

function seq(r) {
  const k = r();
  if (k < 0.25) return sgr(r);
  if (k < 0.45) return `\x1b[${params(r, 3)}${pick(r, CSI_FINALS)}`;
  if (k < 0.55) return `\x1b[?${pick(r, DEC_MODES)}${pick(r, ["h", "l", "$p"])}`;
  if (k < 0.6) return `\x1b[${pick(r, ["?u", ">5u", ">27u", ">1u", "<u", "<3u", "=3u", "=8;2u", "=1;3u", ">c", "c", "5n", "6n", ">q", "4h", "4l", "4$p", "1 q", "5 q", "?1$p"])}`;
  if (k < 0.7) return `\x1b${pick(r, ["7", "8", "D", "E", "M", "H", "c", "#8", "=", ">", "(0", ")B", "\\"])}`;
  if (k < 0.78) return `\x1b]${pick(r, ["0", "2", "1"])};${pick(r, TEXT)}${pick(r, ["\x07", "\x1b\\"])}`;
  if (k < 0.86) return `\x1b]8;${pick(r, ["", "id=a"])};${pick(r, ["https://a.example/x", "http://b", "javascript:x", "", "file:///etc"])}\x1b\\`;
  if (k < 0.9) return `\x1bP${pick(r, ["1$r", "+q544e", ">|"])}data\x1b\\`;
  if (k < 0.93) return `\x1b_Gf=24;AAAA\x1b\\`;
  return `\x1b[${params(r, 3)}${pick(r, [" ", "$", "!", "#"])}${pick(r, ["p", "q", "t", "x"])}`;
}

/** One random stream of about `len` pieces, as bytes. */
export function stream(r, len) {
  const parts = [];
  for (let i = 0; i < len; i++) {
    const k = r();
    if (k < 0.35) parts.push(enc.encode(pick(r, TEXT)));
    else if (k < 0.5) parts.push(Uint8Array.of(pick(r, C0)));
    else if (k < 0.93) parts.push(enc.encode(seq(r)));
    else {
      // raw bytes: malformed UTF-8, stray ESC, high bytes
      const n = 1 + Math.floor(r() * 4);
      const b = new Uint8Array(n);
      for (let j = 0; j < n; j++) b[j] = pick(r, [0x1b, 0x80, 0xbf, 0xc3, 0xe2, 0xf0, 0xff, 0x9b, 0x5b, 0x3b, 0x3a, 0x30 + (j % 10)]);
      parts.push(b);
    }
  }
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Splits bytes at random points; with prob `bytewise` splits at every byte. */
export function chunks(r, bytes, bytewise = 0.1) {
  if (r() < bytewise) return Array.from(bytes, (b) => Uint8Array.of(b));
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    const n = 1 + Math.floor(r() * 12);
    out.push(bytes.subarray(i, i + n));
    i += n;
  }
  return out;
}
