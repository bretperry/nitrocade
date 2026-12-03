// Glyph atlas: each glyph is rasterized once, white on transparent, into a cell-sized slot of a
// 2D canvas (OffscreenCanvas where there is one, so it works in the term worker). Wide glyphs take
// two side-by-side slots. Shapes (blocks, box, braille) are filled from shapes.mjs rects, never
// the font. ASCII and every shape are pre-warmed, so a game's first frames add no glyphs.
// Used by: webgl2.mjs (uploads the dirty band to a texture), canvas2d.mjs (cellMetrics only).

import { ATLAS_MIN_SLOTS, ATLAS_PX, LINE_HEIGHT } from '../knobs.mjs';
import { isShape, shapeRects } from './shapes.mjs';

export const STYLE_BOLD = 1;
export const STYLE_ITALIC = 2;
/** Set on a slot whose glyph keeps its own colors (color emoji). */
export const SLOT_COLOR = 0x10000;
/** No glyph to draw (blank, space, or atlas overflow). */
export const NO_GLYPH = -1;

/** A 2D-capable canvas: OffscreenCanvas when the platform has one (workers), else a DOM canvas. */
export function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** CSS font string for a style. */
export function fontFor(style, px, family) {
  return `${style & STYLE_ITALIC ? 'italic ' : ''}${style & STYLE_BOLD ? 'bold ' : ''}${px}px ${family}`;
}

/**
 * Cell metrics for a font at a DPR, every length in whole device px except advance:
 * { cellW, cellH, fontPx, advance, baseline, lineW, underlineY, strikeY, family }.
 */
export function cellMetrics(fontPxCss, family, dpr) {
  const ctx = makeCanvas(8, 8).getContext('2d');
  const fontPx = fontPxCss * dpr;
  ctx.font = fontFor(0, fontPx, family);
  const m = ctx.measureText('M');
  const advance = m.width;
  const cellW = Math.max(1, Math.round(advance));
  const cellH = Math.max(1, Math.round(fontPx * LINE_HEIGHT));
  const asc = m.fontBoundingBoxAscent ?? fontPx * 0.8;
  const desc = m.fontBoundingBoxDescent ?? fontPx * 0.2;
  const baseline = Math.round((cellH - asc - desc) / 2 + asc);
  const lineW = Math.max(1, Math.round(fontPx / 14));
  const underlineY = Math.min(cellH - lineW, baseline + Math.max(1, Math.round(desc / 3)));
  const strikeY = Math.max(0, Math.round(baseline - fontPx * 0.3));
  return { cellW, cellH, fontPx, advance, baseline, lineW, underlineY, strikeY, family };
}

export class Atlas {
  /**
   * @param {ReturnType<typeof cellMetrics>} metrics
   * @param {number} [maxSize] the GPU's MAX_TEXTURE_SIZE
   */
  constructor(metrics, maxSize = ATLAS_PX) {
    this.m = metrics;
    const { cellW, cellH } = metrics;
    let size = Math.min(ATLAS_PX, maxSize);
    while (Math.floor(size / cellW) * Math.floor(size / cellH) < ATLAS_MIN_SLOTS && size * 2 <= maxSize) size *= 2;
    this.size = size;
    this.cols = Math.floor(size / cellW);
    this.capacity = this.cols * Math.floor(size / cellH);
    this.canvas = makeCanvas(size, size);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.generation = 0;
    this.reset();
  }

  /** Drops every glyph, re-warms, and bumps generation (callers rebuild every cell). */
  reset() {
    this.ctx.clearRect(0, 0, this.size, this.size);
    this.next = 0;
    this.byNum = new Map(); // cp * 8 + style * 2 + wide → slot
    this.byStr = new Map(); // cluster + style + wide → slot
    this.ascii = new Int32Array(128 * 4).fill(-2); // cp * 4 + style → slot; -2 not yet
    this.dirtyY0 = this.size; // rows changed since takeDirty(); empty when y1 <= y0
    this.dirtyY1 = 0;
    this.font = '';
    this.generation++;
    this.full = false;
    for (let cp = 0x21; cp < 0x7f; cp++) {
      this.glyph(cp, 0, false);
      this.glyph(cp, STYLE_BOLD, false);
    }
    for (let cp = 0x2500; cp <= 0x259f; cp++) this.glyph(cp, 0, false);
    for (let cp = 0x2801; cp <= 0x28ff; cp++) this.glyph(cp, 0, false);
  }

  /** Slot (| SLOT_COLOR) for a single codepoint, or NO_GLYPH. */
  glyph(cp, style, wide) {
    if (cp <= 0x20 || cp === 0x2800) return NO_GLYPH;
    if (cp < 0x80 && !wide) {
      const k = cp * 4 + style;
      let s = this.ascii[k];
      if (s === -2) s = this.ascii[k] = this.add(String.fromCharCode(cp), cp, style, 1);
      return s;
    }
    if (isShape(cp) && !wide) style = 0;
    const key = cp * 8 + style * 2 + (wide ? 1 : 0);
    let s = this.byNum.get(key);
    if (s === undefined) {
      s = this.add(String.fromCodePoint(cp), cp, style, wide ? 2 : 1);
      this.byNum.set(key, s);
    }
    return s;
  }

  /** Slot (| SLOT_COLOR) for a grapheme cluster, or NO_GLYPH. */
  cluster(str, style, wide) {
    const key = `${str}\u0000${style}${wide ? 'w' : ''}`;
    let s = this.byStr.get(key);
    if (s === undefined) {
      s = this.add(str, str.codePointAt(0), style, wide ? 2 : 1);
      this.byStr.set(key, s);
    }
    return s;
  }

  // Rasterizes text into n free slots; returns the first slot. When the atlas is full it resets
  // once (callers see generation change and rebuild); a second overflow before takeDirty() draws
  // nothing for the rest of that frame.
  add(text, cp, style, n) {
    if (this.next % this.cols > this.cols - n) this.next += this.cols - (this.next % this.cols);
    if (this.next + n > this.capacity) {
      if (this.full) return NO_GLYPH;
      this.reset();
      this.full = true;
      return this.add(text, cp, style, n);
    }
    const slot = this.next;
    this.next += n;
    const { cellW, cellH } = this.m;
    const x = (slot % this.cols) * cellW;
    const y = Math.floor(slot / this.cols) * cellH;
    const w = cellW * n;
    const ctx = this.ctx;
    ctx.clearRect(x, y, w, cellH);
    let color = false;
    if (n === 1 && isShape(cp)) {
      const r = shapeRects(cp, cellW, cellH);
      for (let i = 0; i < r.length; i += 5) {
        ctx.fillStyle = r[i + 4] === 255 ? '#fff' : `rgba(255,255,255,${r[i + 4] / 255})`;
        ctx.fillRect(x + r[i], y + r[i + 1], r[i + 2], r[i + 3]);
      }
    } else {
      const font = fontFor(style, this.m.fontPx, this.m.family);
      if (font !== this.font) ctx.font = this.font = font;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, cellH);
      ctx.clip();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'alphabetic';
      const adv = this.m.advance * n;
      ctx.fillText(text, x + Math.max(0, (w - adv) / 2), y + this.m.baseline, w);
      ctx.restore();
      if (cp >= 0x80) color = hasColor(ctx.getImageData(x, y, w, cellH).data);
    }
    this.dirtyY0 = Math.min(this.dirtyY0, y);
    this.dirtyY1 = Math.max(this.dirtyY1, y + cellH);
    return color ? slot | SLOT_COLOR : slot;
  }

  /** The rows of the atlas changed since the last call, as { y, h }, or null; clears it. */
  takeDirty() {
    this.full = false;
    if (this.dirtyY1 <= this.dirtyY0) return null;
    const d = { y: this.dirtyY0, h: this.dirtyY1 - this.dirtyY0 };
    this.dirtyY0 = this.size;
    this.dirtyY1 = 0;
    return d;
  }

  /** Marks every used row dirty (for a new or lost GPU texture). */
  markAllDirty() {
    this.dirtyY0 = 0;
    this.dirtyY1 = Math.max(this.dirtyY1, Math.ceil(this.next / this.cols) * this.m.cellH);
  }
}

// A glyph has its own colors when any visible pixel isn't gray.
function hasColor(d) {
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 32 && (Math.abs(d[i] - d[i + 1]) > 8 || Math.abs(d[i + 1] - d[i + 2]) > 8)) return true;
  }
  return false;
}
