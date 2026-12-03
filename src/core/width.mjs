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

// One grapheme? Used to classify each codepoint once (cached) and for the rare Indic conjunct
// rule; every other join is decided from the cached classes without allocating.
function oneSegment(s) {
  const it = seg.segment(s)[Symbol.iterator]();
  it.next();
  return it.next().done;
}

// Grapheme_Cluster_Break classes (UAX #29), as this engine's Intl.Segmenter applies them.
const OTHER = 1;
const CONTROL = 2;
const EXTEND = 3;
const SPACING = 4; // SpacingMark
const ZWJ = 5;
const PREPEND = 6;
const RI = 7;
const L = 8;
const V = 9;
const T = 10;
const LV = 11;
const LVT = 12;
const PICT = 13; // Extended_Pictographic (break class Other)

const PICTO = /\p{Extended_Pictographic}/u;
const classCache = new Uint8Array(CACHE_SIZE); // 0 = not computed

function hangulClass(cp) {
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0xa960 && cp <= 0xa97c)) return L;
  if ((cp >= 0x1160 && cp <= 0x11a7) || (cp >= 0xd7b0 && cp <= 0xd7c6)) return V;
  if ((cp >= 0x11a8 && cp <= 0x11ff) || (cp >= 0xd7cb && cp <= 0xd7fb)) return T;
  if (cp >= 0xac00 && cp <= 0xd7a3) return (cp - 0xac00) % 28 === 0 ? LV : LVT;
  return 0;
}

// Classifies cp by probing the segmenter with neighbors whose classes are known.
function probeClass(cp) {
  if (cp === 0x200d) return ZWJ;
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return RI;
  const h = hangulClass(cp);
  if (h) return h;
  const ch = String.fromCodePoint(cp);
  if (oneSegment(`a${ch}`)) {
    // Extend or SpacingMark; only Extend may sit between a pictograph and a ZWJ (GB11)
    return oneSegment(`\u{1f600}${ch}‍\u{1f600}`) ? EXTEND : SPACING;
  }
  if (oneSegment(`${ch}a`)) return PREPEND;
  if (!oneSegment(`${ch}́`)) return CONTROL;
  return PICTO.test(ch) ? PICT : OTHER;
}

function gcb(cp) {
  if (cp < 0x7f) return cp < 0x20 ? CONTROL : OTHER;
  if (cp >= CACHE_SIZE) return probeClass(cp);
  let c = classCache[cp];
  if (c === 0) classCache[cp] = c = probeClass(cp);
  return c;
}

/**
 * A codepoint with no joining role on either side (break class Other or Control): two plain
 * codepoints in a row always split, so the screen skips the join check for them.
 */
export function plainCp(cp) {
  const c = gcb(cp);
  return c === OTHER || c === CONTROL || c === PICT;
}

// GB11: the cluster (ending in ZWJ) is a pictograph, then Extend*, then the ZWJ.
function pictZwj(cluster) {
  let i = cluster.length - 1; // the ZWJ (one UTF-16 unit)
  while (i > 0) {
    let cp = cluster.charCodeAt(i - 1);
    let w = 1;
    if (cp >= 0xdc00 && cp <= 0xdfff && i >= 2) {
      cp = cluster.codePointAt(i - 2);
      w = 2;
    }
    const c = gcb(cp);
    if (c === PICT) return true;
    if (c !== EXTEND) return false;
    i -= w;
  }
  return false;
}

// GB12/13: an odd number of regional indicators ends the cluster (each is two UTF-16 units).
function oddRI(cluster) {
  let n = 0;
  for (let i = cluster.length; i >= 2 && gcb(cluster.codePointAt(i - 2)) === RI; i -= 2) n++;
  return n % 2 === 1;
}

/**
 * Whether cp joins the cluster just printed, by the UAX #29 rules the engine's Intl.Segmenter
 * (and so width()) applies, from cached break classes. Depends only on what came before, so the
 * result is the same however the bytes are chunked.
 * @param {number} prevCp the last codepoint of the cluster
 * @param {number} cp the codepoint arriving now
 * @param {string} cluster the cluster so far
 */
export function joinsCluster(prevCp, cp, cluster) {
  const a = gcb(prevCp);
  const b = gcb(cp);
  if (a === CONTROL || b === CONTROL) return false; // GB4, GB5
  if (b === EXTEND || b === ZWJ || b === SPACING) return true; // GB9, GB9a
  if (a === PREPEND) return true; // GB9b
  if (a === L) return b === L || b === V || b === LV || b === LVT; // GB6
  if (a === LV || a === V) return b === V || b === T; // GB7
  if (a === LVT || a === T) return b === T; // GB8
  if (a === ZWJ && b === PICT) return pictZwj(cluster); // GB11
  if (a === RI && b === RI) return oddRI(cluster); // GB12, GB13
  // GB9c (Indic conjuncts: a consonant after a virama) is rare: ask the segmenter.
  if ((a === EXTEND || a === ZWJ) && b === OTHER && cp >= 0x900 && cp <= 0x1cff) {
    return oneSegment(cluster + String.fromCodePoint(cp));
  }
  return false; // GB999
}
