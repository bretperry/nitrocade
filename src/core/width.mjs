// Display width of text, copied from cli-kit render.mjs so a cli-kit program and this terminal
// agree on how many columns a string takes. Adds the per-codepoint pieces the screen needs to
// build grapheme clusters as bytes arrive: cpWidth (one codepoint alone), plainCp (a codepoint
// with no joining role), and joinsCluster (does a codepoint extend the cell just printed).
// Uses: Intl.Segmenter for grapheme clusters, the same one width() uses.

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

// Caches cover the BMP and SMP; rarer planes compute each time.
const CACHE_SIZE = 0x20000;
const widthCache = new Uint8Array(CACHE_SIZE); // 0 = not computed, else width + 1
const plainCache = new Uint8Array(CACHE_SIZE); // 0 = not computed, 1 plain, 2 not

/**
 * Columns one codepoint takes when it starts a cell: 0 (drop it), 1, or 2. Same as
 * graphemeWidth of the codepoint alone, except a lone zero-width codepoint (a variation
 * selector included) is 0.
 */
export function cpWidth(cp) {
  if (cp < 0x7f) return cp < 0x20 ? 0 : 1;
  if (cp < CACHE_SIZE) {
    const c = widthCache[cp];
    if (c !== 0) return c - 1;
    const w = zero(cp) ? 0 : graphemeWidth(String.fromCodePoint(cp));
    widthCache[cp] = w + 1;
    return w;
  }
  return zero(cp) ? 0 : graphemeWidth(String.fromCodePoint(cp));
}

// One grapheme? The rules that join across codepoints (GB9c Indic conjuncts, GB11 ZWJ, GB12/13
// flags) look back only within the cluster, so segmenting cluster + cp decides a join exactly as
// width() would for the whole text.
function oneSegment(s) {
  const it = seg.segment(s)[Symbol.iterator]();
  it.next();
  return it.next().done;
}

const isHangul = (cp) =>
  (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0xa960 && cp <= 0xa97c) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xd7b0 && cp <= 0xd7fb);
const isRI = (cp) => cp >= 0x1f1e6 && cp <= 0x1f1ff;

/**
 * A codepoint with no joining role on either side (Grapheme_Cluster_Break Other or Control):
 * no rule joins it to a neighbor that also has none, so two plain codepoints in a row always
 * split and the screen skips the segmenter for them. Hangul jamo and regional indicators join
 * only each other, so they are never plain.
 */
export function plainCp(cp) {
  if (cp < 0x7f) return true;
  const c = cp < CACHE_SIZE ? plainCache[cp] : 0;
  if (c !== 0) return c === 1;
  const ch = String.fromCodePoint(cp);
  const plain = !isHangul(cp) && !isRI(cp) && !oneSegment(`a${ch}`) && !oneSegment(`${ch}a`);
  if (cp < CACHE_SIZE) plainCache[cp] = plain ? 1 : 2;
  return plain;
}

/**
 * Whether cp joins the cluster just printed, by the Intl.Segmenter rules width() uses, so the
 * screen's columns equal width() for the same text. Depends only on what came before, so the
 * result is the same however the bytes are chunked.
 * @param {number} prevCp the last codepoint of the cluster
 * @param {number} cp the codepoint arriving now
 * @param {string} cluster the cluster so far
 */
export function joinsCluster(prevCp, cp, cluster) {
  if (plainCp(prevCp) && plainCp(cp)) return false;
  return oneSegment(cluster + String.fromCodePoint(cp));
}
