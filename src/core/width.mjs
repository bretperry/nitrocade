// Display width of text, copied from cli-kit render.mjs so a cli-kit program and this terminal
// agree on how many columns a string takes. Adds the per-codepoint pieces the screen needs to
// build grapheme clusters as bytes arrive: cpWidth (one codepoint alone) and joinsCluster (does a
// codepoint extend the cell just printed).
// Uses: Intl.Segmenter for grapheme clusters (width only).

const ANSI = /\x1b\[[0-9;?<]*[ -/]*[@-~]/g;
const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const stripAnsi = (s) => String(s).replace(ANSI, "");

function wide(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}
function zero(cp) {
  return cp < 32 || (cp >= 0x7f && cp < 0xa0) || (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f);
}
const EMOJI_WIDE = /\p{Emoji_Presentation}|\p{Regional_Indicator}|️/u;

/** Columns one grapheme cluster takes: 0, 1, or 2 (same rule as cli-kit). */
export function graphemeWidth(g) {
  if (EMOJI_WIDE.test(g)) return 2; // emoji presentation, flag pairs, VS16 sequences, ZWJ families
  let w = 0;
  for (const ch of g) {
    const cp = ch.codePointAt(0);
    if (zero(cp)) continue;
    w = Math.max(w, wide(cp) ? 2 : 1);
  }
  return g.includes("‍") ? Math.min(w, 2) : w;
}

/** Display columns of s, ignoring ANSI escapes. */
export function width(s) {
  let w = 0;
  for (const { segment } of seg.segment(stripAnsi(s))) w += graphemeWidth(segment);
  return w;
}

// cpWidth cache: 0 = not computed yet, else width + 1. Covers the BMP and SMP; rarer planes compute.
const CACHE_SIZE = 0x20000;
const cache = new Uint8Array(CACHE_SIZE);

/** Columns one codepoint takes when it starts a cell: 0 (drop it), 1, or 2. */
export function cpWidth(cp) {
  if (cp < 0x7f) return cp < 0x20 ? 0 : 1;
  if (cp < CACHE_SIZE) {
    const c = cache[cp];
    if (c !== 0) return c - 1;
    const w = zero(cp) ? 0 : graphemeWidth(String.fromCodePoint(cp));
    cache[cp] = w + 1;
    return w;
  }
  return zero(cp) ? 0 : graphemeWidth(String.fromCodePoint(cp));
}

const EXTEND = /[\p{Grapheme_Extend}\p{Mc}\p{Emoji_Modifier}‌‍]/u;
const PICTO = /\p{Extended_Pictographic}/u;
const RI = /\p{Regional_Indicator}/u;

/**
 * Whether cp joins the cluster just printed (a subset of UAX #29: extend and spacing marks,
 * emoji modifiers, ZWJ sequences, regional-indicator pairs). Depends only on what came before,
 * so the result is the same however the bytes are chunked.
 * @param {number} prevCp the last codepoint of the cluster
 * @param {number} cp the codepoint arriving now
 * @param {string} cluster the cluster so far
 */
export function joinsCluster(prevCp, cp, cluster) {
  if (cp < 0x300) return false;
  const ch = String.fromCodePoint(cp);
  if (EXTEND.test(ch)) return true;
  if (prevCp === 0x200d) return PICTO.test(ch);
  if (RI.test(ch)) return cluster.length === 2 && RI.test(cluster);
  return false;
}
