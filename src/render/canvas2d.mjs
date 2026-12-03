// Canvas2D renderer: the fallback where WebGL2 isn't available (no GPU, blocklisted, or an
// engine without OffscreenCanvas WebGL2). Same interface as webgl2.mjs. Redraws only damaged
// rows: background runs, then text with fillText, shapes as rects from shapes.mjs (whole device
// px, no seams), then underline (all five styles, as WebGL2 draws them), strike, and cursor.
// theme="crt" draws rows into a buffer and composes scanlines, vignette, rounded glass, and flicker
// on top. No curvature and no glow here: the fallback keeps the CRT look partial on purpose
// (ruled 2026-12-03; the owner reviews it in lapidary, Phase 8b).
// Used by: renderer.mjs.

import { ATTR } from '../core/screen.mjs';
import { CRT } from '../knobs.mjs';
import { cellMetrics, fontFor, fontSettled, isColorEmoji, makeCanvas, settleFont, STYLE_BOLD, STYLE_ITALIC } from './atlas.mjs';
import { isShape, shapeRects } from './shapes.mjs';
import {
  canvasSize, cellColors, css, cursorLook, CURSOR_BAR, CURSOR_BLOCK, CURSOR_HOLLOW, CURSOR_NONE,
  CURSOR_UNDERLINE, THEMES, themeColors,
} from './theme.mjs';

export class Canvas2DRenderer {
  /**
   * @param {OffscreenCanvas | HTMLCanvasElement} canvas
   * @param {object} o see renderer.mjs createRenderer
   */
  static create(canvas, o) {
    const ctx = canvas.getContext('2d', { alpha: true });
    return ctx ? new Canvas2DRenderer(canvas, ctx, o) : null;
  }

  constructor(canvas, ctx, o) {
    this.kind = 'canvas2d';
    this.canvas = canvas;
    this.screenCtx = ctx;
    this.o = { ...o };
    this.tmp = new Uint32Array(2);
    this.shapes = new Map(); // cp → rects, for the current cell size
    this.setTheme(o.theme);
    this.resize(o);
  }

  setTheme(name) {
    this.o.theme = THEMES[name] ? name : 'crisp';
    this.tc = themeColors(THEMES[this.o.theme]);
    this.crt = this.o.theme === 'crt';
    this.buffer = null;
    this.full = true;
  }

  setFocused(on) {
    this.o.focused = on;
  }

  setReducedMotion(on) {
    this.o.reducedMotion = on;
  }

  get fontSettled() {
    return fontSettled(this);
  }

  invalidate() {
    this.full = true;
  }

  resize({ cols = this.cols, rows = this.rows, fontPx = this.o.fontPx, fontFamily = this.o.fontFamily, dpr = this.o.dpr }) {
    if (!this.m || fontPx !== this.o.fontPx || fontFamily !== this.o.fontFamily || dpr !== this.o.dpr) {
      this.m = cellMetrics(fontPx, fontFamily, dpr);
      this.settle = 0;
      this.shapes.clear();
    }
    Object.assign(this.o, { fontPx, fontFamily, dpr });
    this.cols = cols;
    this.rows = rows;
    const s = canvasSize(cols, rows, this.m.cellW, this.m.cellH, dpr);
    this.size = { ...s, cellW: this.m.cellW, cellH: this.m.cellH };
    this.canvas.width = s.width;
    this.canvas.height = s.height;
    this.buffer = null;
    this.full = true;
    return this.size;
  }

  // Underline style ul (1 single, 2 double, 3 curly, 4 dotted, 5 dashed) under w px from left,
  // pixel for pixel what CELL_FS in webgl2.mjs draws (x phases use the absolute device x).
  underline(ctx, ul, left, top, w) {
    const { cellW, cellH, lineW: lw, underlineY: y0 } = this.m;
    if (ul === 1) ctx.fillRect(left, top + y0, w, lw);
    else if (ul === 2) {
      const t = Math.max(0, Math.min(y0, cellH - 3 * lw));
      ctx.fillRect(left, top + t, w, lw);
      ctx.fillRect(left, top + t + 2 * lw, w, lw);
    } else if (ul === 3) {
      const amp = lw * 1.5;
      for (let px = left; px < left + w; px++) {
        const c = y0 + 0.5 * lw + amp * Math.sin((6.2831853 * px) / cellW);
        let a = -1;
        let b = -1;
        for (let y = 0; y < cellH; y++) {
          if (Math.abs(y + 0.5 - c) <= lw * 0.75) {
            if (a < 0) a = y;
            b = y;
          }
        }
        if (a >= 0) ctx.fillRect(px, top + a, 1, b - a + 1);
      }
    } else if (ul === 4) {
      const d = Math.max(lw, 2);
      for (let px = left; px < left + w; px++) if (Math.floor(px / d) % 2 === 0) ctx.fillRect(px, top + y0, 1, lw);
    } else {
      const on = Math.floor((cellW * 2 + 2) / 3);
      for (let x = left; x < left + w; x += cellW) ctx.fillRect(x, top + y0, on, lw);
    }
  }

  rects(cp) {
    let r = this.shapes.get(cp);
    if (!r) this.shapes.set(cp, (r = shapeRects(cp, this.m.cellW, this.m.cellH)));
    return r;
  }

  // Draws row y onto ctx, with the cursor when cur is on it.
  drawRow(ctx, screen, y, cur) {
    const { cellW, cellH, baseline, advance, lineW, underlineY, strikeY, fontPx, family } = this.m;
    const row = screen.lines[y];
    const cols = Math.min(this.cols, row.cols);
    const top = y * cellH;
    const tmp = this.tmp;
    const tc = this.tc;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, this.size.width, cellH);
    ctx.clip();
    ctx.fillStyle = css(tc.bg);
    ctx.fillRect(0, top, this.size.width, cellH);
    const onCursor = cur.shape !== CURSOR_NONE && cur.y === y;
    const isCursor = (x) => onCursor && x >= cur.x && x < cur.x + cur.wide;
    // Backgrounds, in runs of one color.
    let runX = 0;
    let runBg = -1;
    for (let x = 0; x <= cols; x++) {
      let bg = -1;
      if (x < cols) {
        cellColors(row, x, tc, tmp);
        bg = cur.shape === CURSOR_BLOCK && isCursor(x) ? tmp[0] : tmp[1];
      }
      if (bg !== runBg) {
        if (runBg >= 0) {
          ctx.fillStyle = css(runBg);
          ctx.fillRect(runX * cellW, top, (x - runX) * cellW, cellH);
        }
        runX = x;
        runBg = bg;
      }
    }
    // Glyphs, shapes, lines.
    let font = '';
    ctx.textBaseline = 'alphabetic';
    for (let x = 0; x < cols; x++) {
      const a = cellColors(row, x, tc, tmp);
      if (a & ATTR.SPACER || a & ATTR.HIDDEN) continue;
      const fg = cur.shape === CURSOR_BLOCK && isCursor(x) ? tmp[1] : tmp[0];
      const n = a & ATTR.WIDE ? 2 : 1;
      const left = x * cellW;
      const cp = row.cp[x];
      ctx.fillStyle = css(fg);
      if (!(a & ATTR.CLUSTER) && isShape(cp)) {
        const r = this.rects(cp);
        for (let i = 0; i < r.length; i += 5) {
          ctx.globalAlpha = r[i + 4] / 255;
          ctx.fillRect(left + r[i], top + r[i + 1], r[i + 2], r[i + 3]);
        }
        ctx.globalAlpha = 1;
      } else if (cp > 0x20 || a & ATTR.CLUSTER) {
        const text = row.text(x);
        if (text && text !== ' ') {
          const f = fontFor((a & ATTR.BOLD ? STYLE_BOLD : 0) | (a & ATTR.ITALIC ? STYLE_ITALIC : 0), fontPx, family);
          if (f !== font) ctx.font = font = f;
          ctx.save();
          ctx.beginPath();
          ctx.rect(left, top, cellW * n, cellH);
          ctx.clip();
          // An emoji keeps its own colors; white for a font without color glyphs, as the atlas does.
          if (cp >= 0x80 && isColorEmoji(text)) ctx.fillStyle = '#fff';
          ctx.fillText(text, left + Math.max(0, (cellW - advance) * n / 2), top + baseline, cellW * n);
          ctx.restore();
        }
      }
      const ul = (a & ATTR.UL_MASK) >> ATTR.UL_SHIFT;
      if (ul) {
        ctx.fillStyle = css(fg);
        this.underline(ctx, ul, left, top, cellW * n);
      }
      if (a & ATTR.STRIKE) {
        ctx.fillStyle = css(fg);
        ctx.fillRect(left, top + strikeY, cellW * n, lineW);
      }
    }
    if (onCursor && cur.shape !== CURSOR_BLOCK) {
      const left = cur.x * cellW;
      const w = cellW * cur.wide;
      const b = Math.max(1, lineW);
      ctx.fillStyle = css(tc.cursor);
      if (cur.shape === CURSOR_UNDERLINE) ctx.fillRect(left, top + cellH - Math.max(2, b * 2), w, Math.max(2, b * 2));
      else if (cur.shape === CURSOR_BAR) ctx.fillRect(left, top, Math.max(2, b * 2), cellH);
      else if (cur.shape === CURSOR_HOLLOW) {
        ctx.fillRect(left, top, w, b);
        ctx.fillRect(left, top + cellH - b, w, b);
        ctx.fillRect(left, top, b, cellH);
        ctx.fillRect(left + w - b, top, b, cellH);
      }
    }
    ctx.restore();
  }

  draw(screen, now = 0) {
    settleFont(this);
    if (screen.cols !== this.cols || screen.rows !== this.rows) {
      this.resize({ cols: screen.cols, rows: screen.rows });
      this.o.onSize?.(this.size);
    }
    const cur = cursorLook(screen, now, this.o.focused !== false);
    const flicker = this.crt && !this.o.reducedMotion && (now % CRT.flickerMs) / CRT.flickerMs >= CRT.flickerAt;
    const last = this.last;
    const moved = !last || last.x !== cur.x || last.y !== cur.y || last.shape !== cur.shape || last.wide !== cur.wide;
    if (this.crt && !this.buffer) {
      this.buffer = makeCanvas(this.size.width, this.size.height);
      this.full = true;
    }
    const ctx = this.crt ? this.buffer.getContext('2d') : this.screenCtx;
    const dmg = screen.damage;
    let drew = false;
    if (this.full) {
      ctx.fillStyle = css(this.tc.bg);
      ctx.fillRect(0, 0, this.size.width, this.size.height);
    }
    for (let y = 0; y < this.rows; y++) {
      const cursorRow = moved && ((last && y === last.y) || y === cur.y);
      if (!this.full && !dmg[y] && !cursorRow) continue;
      this.drawRow(ctx, screen, y, cur);
      dmg[y] = 0;
      drew = true;
    }
    this.full = false;
    this.last = cur;
    if (this.crt && (drew || flicker !== this.lastFlicker)) {
      this.compose(flicker);
      drew = true;
    }
    this.lastFlicker = flicker;
    return drew;
  }

  // CRT: buffer → screen, then scanlines, vignette, flicker, rounded corners.
  compose(flicker) {
    const ctx = this.screenCtx;
    const { width, height } = this.size;
    const dpr = this.o.dpr;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    const r = CRT.cornerPx * dpr;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(0, 0, width, height, r);
    else ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.globalAlpha = flicker ? CRT.flickerOpacity : 1;
    ctx.drawImage(this.buffer, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(0,0,0,${CRT.scanlineAlpha})`;
    const period = CRT.scanlinePx * dpr;
    const dark = Math.max(1, Math.round(CRT.scanlineDarkPx * dpr));
    for (let y = 0; y < height; y += period) ctx.fillRect(0, Math.floor(y), width, dark);
    const v = CRT.vignettePx * dpr;
    const shade = `rgba(0,0,0,${CRT.vignetteAlpha * 0.8})`;
    for (const [x0, y0, x1, y1, rx, ry, rw, rh] of [
      [0, 0, 0, v, 0, 0, width, v], [0, height, 0, height - v, 0, height - v, width, v],
      [0, 0, v, 0, 0, 0, v, height], [width, 0, width - v, 0, width - v, 0, v, height],
    ]) {
      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, shade);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(rx, ry, rw, rh);
    }
    ctx.restore();
  }

  destroy() {}
}
