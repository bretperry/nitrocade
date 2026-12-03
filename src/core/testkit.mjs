// Test helpers for the core: a seeded PRNG (core tests may not use Math.random), a screen
// factory that records replies, titles, and bells, and readers that turn a screen into plain
// values for goldens and equality checks.
// Used by: screen.test.mjs, vt.property.test.mjs, vt.fuzz.test.mjs.

import { Screen } from "./screen.mjs";

/** mulberry32: deterministic 32-bit PRNG; returns floats in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A screen whose replies, titles, and bells land in arrays on it (`out`). */
export function term(cols = 80, rows = 24, opts = {}) {
  const out = { replies: [], titles: [], bells: 0 };
  const s = new Screen({
    cols,
    rows,
    version: "0.0.0-test",
    ...opts,
    onReply: (r) => out.replies.push(r),
    onTitle: (t) => out.titles.push(t),
    onBell: () => out.bells++,
  });
  s.out = out;
  return s;
}

/** Visible rows as strings, trailing blanks trimmed. */
export function text(s) {
  return s.lines.map((row) => {
    let line = "";
    for (let x = 0; x < row.cols; x++) line += row.text(x);
    return line.trimEnd();
  });
}

/** Cursor as 1-based [col, row], the way esctest reports it. */
export const pos = (s) => [s.x + 1, s.y + 1];

function rowState(r) {
  return {
    cp: Array.from(r.cp),
    fg: Array.from(r.fg),
    bg: Array.from(r.bg),
    attr: Array.from(r.attr),
    link: Array.from(r.link),
    wrapped: r.wrapped,
    clusters: r.clusters ? [...r.clusters].sort((a, b) => a[0] - b[0]) : null,
  };
}

/** Every piece of screen state, as plain values (for deepStrictEqual). */
export function dump(s) {
  const buffers = [s.main, s.alt].map((b) => ({
    lines: b.lines.map(rowState),
    saved: b.saved,
    kittyFlags: b.kittyFlags,
    kittyStack: [...b.kittyStack],
  }));
  const sb = [];
  for (let i = 0; i < s.scrollbackLength; i++) sb.push(rowState(s.scrollbackLine(i)));
  return {
    buffers,
    sb,
    altActive: s.altActive,
    cursor: [s.x, s.y, s.wrapPending],
    pen: [s.fg, s.bg, s.attr, s.link],
    region: [s.top, s.bottom],
    tabs: Array.from(s.tabs),
    modes: { ...s.modes },
    cursorStyle: s.cursorStyle,
    title: s.title,
    links: [...s.links],
    damage: Array.from(s.damage),
    modeSeq: s.modeSeq,
    join: [s.lastX, s.lastY, s.lastCp, s.lastBase, s.lastCluster, s.lastPlain, s.joinOk],
    linkRequests: s.linkRequests,
    parser: [s.parser.state, s.parser.oscLength],
    out: s.out,
  };
}
