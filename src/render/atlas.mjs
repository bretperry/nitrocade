// Glyph atlas: each glyph is rasterized once, white on transparent, into a cell-sized slot of a
// 2D canvas (OffscreenCanvas where there is one, so it works in the term worker). Wide glyphs take
// two side-by-side slots. Shapes (blocks, box, braille) are filled from shapes.mjs rects, never
// the font. ASCII and the shapes are pre-warmed (into at most half the slots), so a game's first
// frames add no glyphs. Size is capped (ATLAS_MAX_PX and the GPU's limit); when a frame needs more
// glyphs than fit, the atlas resets once and the renderer rebuilds every cell.
// Used by: webgl2.mjs (uploads the dirty band to a texture), canvas2d.mjs (cellMetrics,
// isColorEmoji).

import { ATLAS_MAX_PX, ATLAS_MIN_SLOTS, ATLAS_PX, FONT_SETTLE_FRAMES, LINE_HEIGHT } from '../knobs.mjs';

/** True once r's font measures monospace, or after FONT_SETTLE_FRAMES draws of trying. */
export function fontSettled(r) {
  return r.m.mono || (r.settle ?? 0) >= FONT_SETTLE_FRAMES;
}
import { isShape, shapeRects } from './shapes.mjs';

/**
 * Atlas side for a cell size: ATLAS_PX, doubled until it holds ATLAS_MIN_SLOTS, never past
 * ATLAS_MAX_PX or the GPU's maxTexture.
 */
export function atlasSize(cellW, cellH, maxTexture = ATLAS_MAX_PX) {
  const cap = Math.min(ATLAS_MAX_PX, maxTexture);
  let size = Math.min(ATLAS_PX, cap);
  while (Math.floor(size / cellW) * Math.floor(size / cellH) < ATLAS_MIN_SLOTS && size * 2 <= cap) size *= 2;
  return size;
}

const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u;
const EMOJI = /\p{Emoji}/u;

/**
 * True when text is drawn as an emoji in its own colors (fg ignored): it has a codepoint with
 * Emoji_Presentation, or an emoji codepoint with VS16. Both renderers use this rule, so gray
 * emoji (⬛ ⚫) and color ones are treated alike.
 */
export function isColorEmoji(text) {
  return EMOJI_PRESENTATION.test(text) || (text.includes('️') && EMOJI.test(text));
}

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
  // Firefox can answer a worker's first measurements with a proportional fallback before the
  // system font list is ready; the renderers re-measure while this is false (FONT_SETTLE_FRAMES).
  const mono = Math.abs(ctx.measureText('i').width - advance) < 0.25 + fontPx * 0.01;
  return { cellW, cellH, fontPx, advance, baseline, lineW, underlineY, strikeY, family, mono };
}

/**
 * Once per draw while r's font measures proportional: re-measures, and when the real font has
 * arrived, re-sizes r (new metrics, new atlas) and calls r.o.onSize(r.size). Gives up after
 * FONT_SETTLE_FRAMES draws (a proportional font-family stays as measured).
 */
export function settleFont(r) {
  if (fontSettled(r)) return;
  r.settle = (r.settle ?? 0) + 1;
  if (!cellMetrics(r.o.fontPx, r.o.fontFamily, r.o.dpr).mono) return;
  r.m = null;
  r.resize({});
  r.o.onSize?.(r.size);
}

export class Atlas {
  /**
   * @param {ReturnType<typeof cellMetrics>} metrics
   * @param {number} [maxSize] the GPU's MAX_TEXTURE_SIZE
   */
  constructor(metrics, maxSize = ATLAS_MAX_PX) {
    this.m = metrics;
    const { cellW, cellH } = metrics;
    const size = atlasSize(cellW, cellH, maxSize);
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
    // Pre-warm into at most half the slots, so a big cell size still leaves room for the game's
    // own glyphs and a reset can't recurse through warming.
    const budget = this.capacity >> 1;
    const warm = [];
    for (let cp = 0x21; cp < 0x7f; cp++) warm.push([cp, 0]);
    for (let cp = 0x21; cp < 0x7f; cp++) warm.push([cp, STYLE_BOLD]);
    for (let cp = 0x2500; cp <= 0x259f; cp++) warm.push([cp, 0]);
    for (let cp = 0x2801; cp <= 0x28ff; cp++) warm.push([cp, 0]);
    this.warming = true;
    for (const [cp, style] of warm) {
      if (this.next >= budget) break;
      this.glyph(cp, style, false);
    }
    this.warming = false;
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
    if (n > this.cols) return NO_GLYPH;
    if (this.next % this.cols > this.cols - n) this.next += this.cols - (this.next % this.cols);
    if (this.next + n > this.capacity) {
      if (this.full || this.warming) return NO_GLYPH;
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
    const color = !isShape(cp) && cp >= 0x80 && isColorEmoji(text);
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
