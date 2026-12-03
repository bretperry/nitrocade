// What both renderers share: theme colors and the 256-color palette, cell color resolution
// (reverse, dim, hidden), the cursor's look this frame, and canvas sizing in whole device px.
// Pure: no DOM. Used by: webgl2.mjs, canvas2d.mjs, renderer.mjs.

import { ATTR, COLOR_PALETTE, COLOR_RGB } from '../core/screen.mjs';
import { CURSOR_BLINK_MS, THEME_CRISP, THEME_CRT } from '../knobs.mjs';

export const THEMES = { crisp: THEME_CRISP, crt: THEME_CRT };

/** '#rrggbb' → 0xrrggbb. */
export function hex(s) {
  return parseInt(s.slice(1, 7), 16);
}

/** 0xrrggbb → 'rgb(r,g,b)' for Canvas2D. */
export function css(c) {
  return `rgb(${(c >>> 16) & 255},${(c >>> 8) & 255},${c & 255})`;
}

/** The theme's 16 colors, then the xterm 6×6×6 cube and 24 grays, as 0xrrggbb. */
export function palette256(theme) {
  const p = new Uint32Array(256);
  for (let i = 0; i < 16; i++) p[i] = hex(theme.ansi[i]);
  const level = [0, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
  for (let i = 0; i < 216; i++) {
    p[16 + i] = (level[Math.floor(i / 36)] << 16) | (level[Math.floor(i / 6) % 6] << 8) | level[i % 6];
  }
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10;
    p[232 + i] = (v << 16) | (v << 8) | v;
  }
  return p;
}

/** Resolved colors for one theme: { fg, bg, cursor, pal }. */
export function themeColors(theme) {
  return { fg: hex(theme.fg), bg: hex(theme.bg), cursor: hex(theme.cursor), pal: palette256(theme) };
}

function resolve(c, pal, dflt) {
  if (c === 0) return dflt;
  if (c & COLOR_RGB) return c & 0xffffff;
  if (c & COLOR_PALETTE) return pal[c & 0xff];
  return dflt;
}

/** Halfway between two 0xrrggbb colors (SGR 2, dim). */
export function mix(a, b) {
  const r = (((a >>> 16) & 255) + ((b >>> 16) & 255)) >>> 1;
  const g = (((a >>> 8) & 255) + ((b >>> 8) & 255)) >>> 1;
  return (r << 16) | (g << 8) | (((a & 255) + (b & 255)) >>> 1);
}

/**
 * Colors of cell x of row as drawn: out[0] fg, out[1] bg (0xrrggbb), after reverse, dim, hidden.
 * A wide char's spacer takes its head's colors.
 * @returns {number} the cell's attr bits (the head's for a spacer)
 */
export function cellColors(row, x, tc, out) {
  let a = row.attr[x];
  if (a & ATTR.SPACER && x > 0) {
    x--;
    a = row.attr[x];
  }
  let fg = resolve(row.fg[x], tc.pal, tc.fg);
  let bg = resolve(row.bg[x], tc.pal, tc.bg);
  if (a & ATTR.REVERSE) {
    const t = fg;
    fg = bg;
    bg = t;
  }
  if (a & ATTR.DIM) fg = mix(fg, bg);
  if (a & ATTR.HIDDEN) fg = bg;
  out[0] = fg;
  out[1] = bg;
  return a;
}

export const CURSOR_NONE = 0;
export const CURSOR_BLOCK = 1;
export const CURSOR_UNDERLINE = 2;
export const CURSOR_BAR = 3;
export const CURSOR_HOLLOW = 4;

/**
 * The cursor as drawn at time now: { x, y, shape, wide }. DECSCUSR 0-2 block, 3-4 underline,
 * 5-6 bar; odd styles (and 0 with mode 12) blink. Unfocused, a block is drawn hollow, unblinking.
 */
export function cursorLook(screen, now, focused) {
  const { x, y } = screen;
  const style = screen.cursorStyle;
  if (!screen.modes.cursorVisible || y < 0 || y >= screen.rows) return { x, y, shape: CURSOR_NONE, wide: 1 };
  let shape = style >= 5 ? CURSOR_BAR : style >= 3 ? CURSOR_UNDERLINE : CURSOR_BLOCK;
  const blink = style % 2 === 1 || (style === 0 && screen.modes.cursorBlink);
  if (!focused) {
    if (shape === CURSOR_BLOCK) shape = CURSOR_HOLLOW;
  } else if (blink && Math.floor(now / CURSOR_BLINK_MS) % 2 === 1) {
    shape = CURSOR_NONE;
  }
  const row = screen.lines[y];
  const wide = row && row.attr[x] & ATTR.WIDE ? 2 : 1;
  return { x, y, shape, wide };
}

/**
 * Smallest size ≥ px device px whose CSS size (px / dpr) is a whole number of CSS px, so the
 * browser shows the canvas 1:1 with no resampling (no blur, no seams). px when none is near.
 */
export function alignToCss(px, dpr) {
  for (let p = px; p < px + 64; p++) {
    const cssPx = p / dpr;
    if (Math.abs(cssPx - Math.round(cssPx)) * dpr < 0.01) return p;
  }
  return px;
}

/**
 * Canvas size for a grid: the grid in whole device-px cells from the top-left, padded right and
 * bottom (with the default background) up to whole CSS px.
 */
export function canvasSize(cols, rows, cellW, cellH, dpr) {
  const width = alignToCss(cols * cellW, dpr);
  const height = alignToCss(rows * cellH, dpr);
  return { width, height, cssWidth: Math.round(width / dpr), cssHeight: Math.round(height / dpr) };
}
