// Line-diff frame renderer and text-width helpers (ANSI-aware, wide-char aware).
// In the app: a screen redraws as lines; only changed lines are written, and mouse hits come from the same lines.
// Used by: the Phase 2 screen loop and widgets, help.mjs (wrapping), render.test.mjs.
// Uses: Intl.Segmenter for grapheme clusters.
//
// A line is a string or {text, hits:[{x0,x1,id}]}. Rows and columns are 0-based; x1 is inclusive.
// frame(lines, prev) returns writes (one string per changed row: move to row, text, clear to end)
// and hits ([{y,x0,x1,id}] for every row, changed or not). prev is the lines last drawn, or null.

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
const EMOJI_WIDE = /\p{Emoji_Presentation}|\p{Regional_Indicator}|\uFE0F/u;
function graphemeWidth(g) {
  if (EMOJI_WIDE.test(g)) return 2; // emoji presentation, flag pairs, VS16 sequences, ZWJ families
  let w = 0;
  for (const ch of g) {
    const cp = ch.codePointAt(0);
    if (zero(cp)) continue;
    w = Math.max(w, wide(cp) ? 2 : 1);
  }
  return g.includes("‍") ? Math.min(w, 2) : w;
}

// Display columns of s, ignoring ANSI escapes.
export function width(s) {
  let w = 0;
  for (const { segment } of seg.segment(stripAnsi(s))) w += graphemeWidth(segment);
  return w;
}

// Cut plain text to at most n columns, ending in … when cut. Strips ANSI first.
export function truncate(s, n) {
  const plain = stripAnsi(s);
  if (width(plain) <= n) return plain;
  if (n <= 0) return "";
  let out = "";
  let w = 0;
  for (const { segment } of seg.segment(plain)) {
    const gw = graphemeWidth(segment);
    if (w + gw > n - 1) break;
    out += segment;
    w += gw;
  }
  return out + "…";
}

// Right-pad to n columns (ANSI-aware); never cuts.
export const pad = (s, n) => s + " ".repeat(Math.max(0, n - width(s)));

const textOf = (l) => (typeof l === "string" ? l : (l?.text ?? ""));
const hitsOf = (l) => (typeof l === "string" || !l?.hits ? [] : l.hits);

export function frame(lines, prev = null) {
  const next = lines.map(textOf);
  const old = prev ? prev.map(textOf) : [];
  const writes = [];
  for (let y = 0; y < next.length; y++) {
    if (next[y] !== old[y]) writes.push(`\x1b[${y + 1};1H${next[y]}\x1b[K`);
  }
  for (let y = next.length; y < old.length; y++) writes.push(`\x1b[${y + 1};1H\x1b[K`);
  const hits = [];
  lines.forEach((l, y) => {
    for (const h of hitsOf(l)) hits.push({ y, x0: h.x0, x1: h.x1, id: h.id });
  });
  return { writes, hits };
}

// Which hit contains (x, y), or null. Later hits win, matching draw order.
export function hitAt(hits, x, y) {
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (h.y === y && x >= h.x0 && x <= h.x1) return h;
  }
  return null;
}
