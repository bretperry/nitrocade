// WebGL2 renderer: one instanced draw of every cell per frame. Each cell is three uints (glyph
// slot, fg + line flags, bg); the vertex shader places the cell from gl_InstanceID and the
// fragment shader reads the atlas with texelFetch at whole device px, so there is no filtering
// and no seam. Only damaged rows are rebuilt on the CPU and uploaded. theme="crt" draws the cells
// into a texture and post-processes it (curvature, scanlines, glow, vignette, rounded glass,
// flicker). Context loss: the atlas lives in a 2D canvas, so on restore every GL object is
// rebuilt and the same frame is drawn again from the screen state.
// Works on an OffscreenCanvas in a worker or a DOM canvas on the main thread.
// Used by: renderer.mjs.

import { ATTR } from '../core/screen.mjs';
import { CRT } from '../knobs.mjs';
import { Atlas, cellMetrics, fontSettled, NO_GLYPH, settleFont, STYLE_BOLD, STYLE_ITALIC } from './atlas.mjs';
import { canvasSize, cellColors, cursorLook, hex, THEMES, themeColors } from './theme.mjs';

const NO_GLYPH_BIT = 0x20000; // glyph word: slot | SLOT_COLOR | NO_GLYPH_BIT
const STRIKE_BIT = 8; // fg word, top byte: underline style (bits 0-2) | strike (bit 3)

const CELL_VS = `#version 300 es
layout(location = 0) in uvec3 aCell;
uniform ivec2 uGrid;
uniform ivec2 uCell;
uniform vec2 uCanvas;
flat out uvec3 vCell;
flat out ivec2 vOrigin;
flat out ivec2 vColRow;
void main() {
  int col = gl_InstanceID % uGrid.x;
  int row = gl_InstanceID / uGrid.x;
  ivec2 corner = ivec2(gl_VertexID & 1, gl_VertexID >> 1);
  ivec2 origin = ivec2(col, row) * uCell;
  vec2 p = vec2(origin + corner * uCell) / uCanvas * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  vCell = aCell;
  vOrigin = origin;
  vColRow = ivec2(col, row);
}`;

const CELL_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uAtlas;
uniform ivec2 uCell;
uniform vec2 uCanvas;
uniform int uAtlasCols;
uniform ivec4 uCursor;      // col, row, shape, width in cells
uniform vec3 uCursorColor;
uniform ivec4 uLines;       // underline y, line width, strike y, unused
flat in uvec3 vCell;
flat in ivec2 vOrigin;
flat in ivec2 vColRow;
out vec4 outColor;
vec3 rgb(uint c) {
  return vec3(float((c >> 16) & 255u), float((c >> 8) & 255u), float(c & 255u)) / 255.0;
}
void main() {
  ivec2 px = ivec2(int(gl_FragCoord.x), int(uCanvas.y - gl_FragCoord.y));
  ivec2 local = px - vOrigin;
  vec3 fg = rgb(vCell.y);
  vec3 bg = rgb(vCell.z);
  uint lines = vCell.y >> 24;
  bool atCursor = vColRow.y == uCursor.y && vColRow.x >= uCursor.x && vColRow.x < uCursor.x + uCursor.w;
  if (atCursor && uCursor.z == 1) { vec3 t = fg; fg = bg; bg = t; }
  vec3 col = bg;
  uint g = vCell.x;
  if ((g & 0x20000u) == 0u) {
    int slot = int(g & 0xffffu);
    ivec2 at = ivec2((slot % uAtlasCols) * uCell.x, (slot / uAtlasCols) * uCell.y) + local;
    vec4 t = texelFetch(uAtlas, at, 0);
    col = (g & 0x10000u) != 0u ? mix(bg, t.rgb, t.a) : mix(bg, fg, t.a);
  }
  int lw = uLines.y;
  int ul = int(lines & 7u);
  if (ul != 0) {
    int y0 = uLines.x;
    bool on = false;
    if (ul == 1) on = local.y >= y0 && local.y < y0 + lw;
    else if (ul == 2) {
      int top = max(0, min(y0, uCell.y - 3 * lw));
      on = (local.y >= top && local.y < top + lw) || (local.y >= top + 2 * lw && local.y < top + 3 * lw);
    } else if (ul == 3) {
      float amp = float(lw) * 1.5;
      float c = float(y0) + 0.5 * float(lw) + amp * sin(6.2831853 * float(px.x) / float(uCell.x));
      on = abs(float(local.y) + 0.5 - c) <= float(lw) * 0.75;
    } else if (ul == 4) on = local.y >= y0 && local.y < y0 + lw && (px.x / max(lw, 2)) % 2 == 0;
    else on = local.y >= y0 && local.y < y0 + lw && (px.x % uCell.x) < (uCell.x * 2 + 2) / 3;
    if (on) col = fg;
  }
  if ((lines & 8u) != 0u && local.y >= uLines.z && local.y < uLines.z + lw) col = fg;
  if (atCursor && uCursor.z > 1) {
    int cw = uCell.x * uCursor.w;
    int lx = local.x + (vColRow.x - uCursor.x) * uCell.x;
    int bw = max(1, lw);
    bool on = false;
    if (uCursor.z == 2) on = local.y >= uCell.y - max(2, bw * 2);
    else if (uCursor.z == 3) on = lx < max(2, bw * 2);
    else on = lx < bw || lx >= cw - bw || local.y < bw || local.y >= uCell.y - bw;
    if (on) col = uCursorColor;
  }
  outColor = vec4(col, 1.0);
}`;

// A fullscreen triangle from a real buffer: WebKit draws nothing with no attribute enabled.
const POST_VS = `#version 300 es
layout(location = 0) in vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;
const POST_TRIANGLE = new Float32Array([-1, -1, 3, -1, -1, 3]);

const POST_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform vec2 uCanvas;
uniform float uDpr;
uniform vec3 uBg;
uniform vec3 uEdgeBg;
uniform float uFlicker;
out vec4 outColor;
const float CURV = ${CRT.curvature.toFixed(4)};
const float SCAN = ${CRT.scanlinePx.toFixed(2)};
const float SCAN_DARK = ${CRT.scanlineDarkPx.toFixed(2)};
const float SCAN_A = ${CRT.scanlineAlpha.toFixed(3)};
const float GLOW_R = ${CRT.glowPx.toFixed(2)};
const vec4 GLOW = vec4(${(CRT.glow[0] / 255).toFixed(4)}, ${(CRT.glow[1] / 255).toFixed(4)}, ${(CRT.glow[2] / 255).toFixed(4)}, ${CRT.glow[3].toFixed(3)});
const float VIG = ${CRT.vignettePx.toFixed(2)};
const float VIG_A = ${CRT.vignetteAlpha.toFixed(3)};
const float CORNER = ${CRT.cornerPx.toFixed(2)};
float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec2 uv = gl_FragCoord.xy / uCanvas;
  vec2 c = uv * 2.0 - 1.0;
  c += c * (c.yx * c.yx) * CURV;
  vec2 suv = c * 0.5 + 0.5;
  vec3 col;
  if (any(lessThan(suv, vec2(0.0))) || any(greaterThan(suv, vec2(1.0)))) col = uEdgeBg;
  else {
    col = texture(uScene, suv).rgb;
    float r = length(c) / 1.41421356;
    if (distance(col, uBg) < 0.004) col = mix(uBg, uEdgeBg, smoothstep(0.0, 1.0, r));
    vec2 step = GLOW_R * uDpr / uCanvas;
    float bgL = lum(uBg);
    float g = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398;
      vec2 d = vec2(cos(a), sin(a));
      g += max(lum(texture(uScene, suv + d * step).rgb) - bgL, 0.0);
      g += max(lum(texture(uScene, suv + d * step * 0.5).rgb) - bgL, 0.0);
    }
    col += GLOW.rgb * GLOW.a * clamp(g / 16.0 * 1.6, 0.0, 1.0);
  }
  float y = uCanvas.y - gl_FragCoord.y;
  if (mod(y, SCAN * uDpr) < SCAN_DARK * uDpr) col *= 1.0 - SCAN_A;
  vec2 p = vec2(gl_FragCoord.x, y);
  vec2 edge = min(p, uCanvas - p);
  float d = min(edge.x, edge.y);
  col *= 1.0 - VIG_A * (1.0 - smoothstep(0.0, VIG * uDpr, d)) * 0.8;
  col *= uFlicker;
  float R = CORNER * uDpr;
  vec2 q = max(vec2(R) - edge, 0.0);
  float alpha = clamp(R - length(q) + 0.5, 0.0, 1.0);
  outColor = vec4(col * alpha, alpha);
}`;

function compile(gl, vs, fs) {
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
    }
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`program: ${gl.getProgramInfoLog(prog)}`);
  }
  const u = {};
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) ?? 0;
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(prog, i).name;
    u[name] = gl.getUniformLocation(prog, name);
  }
  return { prog, u };
}

export class WebGL2Renderer {
  /**
   * The WebGL2 renderer, or null where the canvas can't give a WebGL2 context.
   * @param {OffscreenCanvas | HTMLCanvasElement} canvas
   * @param {object} o see renderer.mjs createRenderer
   */
  static create(canvas, o) {
    // Probe on a throwaway canvas first: once getContext('webgl2') succeeds on the real canvas it
    // can never be 2D, so a shader that fails here must leave it free for the Canvas2D fallback.
    if (!WebGL2Renderer.probe(o)) return null;
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: true, preserveDrawingBuffer: false,
      });
    } catch {
      gl = null;
    }
    return gl ? new WebGL2Renderer(canvas, gl, o) : null;
  }

  /**
   * True when this platform gives WebGL2 and both programs compile and link, tried on a 1 × 1
   * canvas that is released after. o.breakShadersForTest forces a failure (tests only).
   */
  static probe(o = {}) {
    let c;
    try {
      c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    } catch {
      return false;
    }
    let gl = null;
    try {
      gl = c.getContext('webgl2');
    } catch {
      return false;
    }
    if (!gl) return false;
    const broken = o.breakShadersForTest ? '\n#error forced by breakShadersForTest\n' : '';
    try {
      compile(gl, CELL_VS, CELL_FS + broken);
      compile(gl, POST_VS, POST_FS + broken);
      return !gl.isContextLost();
    } catch {
      return false;
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext(); // free the probe's context now
    }
  }

  constructor(canvas, gl, o) {
    this.kind = 'webgl2';
    this.canvas = canvas;
    this.gl = gl;
    this.o = { ...o };
    this.lost = false;
    this.restored = 0; // times the context came back (tests read it)
    this.onLost = (e) => {
      e.preventDefault(); // without it the context is never restored
      this.lost = true;
    };
    this.onRestored = () => {
      this.lost = true; // rebuilt on the next draw
    };
    canvas.addEventListener?.('webglcontextlost', this.onLost);
    canvas.addEventListener?.('webglcontextrestored', this.onRestored);
    this.tmp = new Uint32Array(2);
    this.setTheme(o.theme);
    this.resize(o);
  }

  /** 'crisp' | 'crt'. */
  setTheme(name) {
    this.o.theme = THEMES[name] ? name : 'crisp';
    this.tc = themeColors(THEMES[this.o.theme]);
    this.crt = this.o.theme === 'crt';
    this.full = true;
  }

  /** Focus changes the cursor (hollow when blurred). */
  setFocused(on) {
    this.o.focused = on;
  }

  /** False while the font still measures as a fallback (see settleFont). */
  get fontSettled() {
    return fontSettled(this);
  }

  /** prefers-reduced-motion: true stops the CRT flicker; takes effect on the next draw. */
  setReducedMotion(on) {
    this.o.reducedMotion = on;
  }

  /** Redraw every row on the next draw. */
  invalidate() {
    this.full = true;
  }

  /**
   * Sets the grid, font, and DPR; sizes the canvas backing store. Returns this.size:
   * { width, height (device px), cssWidth, cssHeight, cellW, cellH }; the caller sets the
   * canvas's CSS size to cssWidth × cssHeight.
   */
  resize({ cols = this.cols, rows = this.rows, fontPx = this.o.fontPx, fontFamily = this.o.fontFamily, dpr = this.o.dpr }) {
    const metricsChanged = !this.m || fontPx !== this.o.fontPx || fontFamily !== this.o.fontFamily || dpr !== this.o.dpr;
    Object.assign(this.o, { fontPx, fontFamily, dpr });
    if (metricsChanged) {
      this.m = cellMetrics(fontPx, fontFamily, dpr);
      this.settle = 0;
      this.atlas = null;
    }
    this.cols = cols;
    this.rows = rows;
    const s = canvasSize(cols, rows, this.m.cellW, this.m.cellH, dpr);
    // Past the GPU's limit the drawing buffer would be silently shrunk and every cell misplaced;
    // clamp instead (cells past the edge are cut off).
    const max = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) || s.width;
    if (s.width > max || s.height > max) {
      s.width = Math.min(s.width, max);
      s.height = Math.min(s.height, max);
      s.cssWidth = Math.round(s.width / dpr);
      s.cssHeight = Math.round(s.height / dpr);
    }
    this.size = { ...s, cellW: this.m.cellW, cellH: this.m.cellH };
    this.canvas.width = s.width;
    this.canvas.height = s.height;
    this.cells = new Uint32Array(cols * rows * 3);
    this.full = true;
    this.ready = false; // GL objects (re)built on the next draw
    return this.size;
  }

  // (Re)creates every GL object; after a context restore, or a resize.
  init() {
    const gl = this.gl;
    if (!this.atlas) {
      this.atlas = new Atlas(this.m, gl.getParameter(gl.MAX_TEXTURE_SIZE));
      this.texSize = 0;
    }
    if (!this.cellProg || this.lostGeneration !== this.restored) {
      this.cellProg = compile(gl, CELL_VS, CELL_FS);
      this.postProg = compile(gl, POST_VS, POST_FS);
      this.postVao = gl.createVertexArray();
      gl.bindVertexArray(this.postVao);
      this.postBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.postBuf);
      gl.bufferData(gl.ARRAY_BUFFER, POST_TRIANGLE, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      this.vao = gl.createVertexArray();
      this.buf = gl.createBuffer();
      this.tex = gl.createTexture();
      this.sceneTex = null;
      this.fbo = null;
      this.texSize = 0;
      this.lostGeneration = this.restored;
    }
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.cells.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 3, gl.UNSIGNED_INT, 12, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.texSize !== this.atlas.size) {
      // A new texture (first draw, new font or DPR, or a restored context) gets every used row.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.atlas.size, this.atlas.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.texSize = this.atlas.size;
      this.atlas.markAllDirty();
    }
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    this.sceneTex = null;
    this.fbo = null;
    this.atlasGen = -1;
    this.full = true;
    this.ready = true;
  }

  // The CRT pass's offscreen target, canvas-sized.
  sceneTarget() {
    const gl = this.gl;
    if (this.fbo) return this.fbo;
    this.sceneTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.size.width, this.size.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.fbo;
  }

  // Rebuilds row y of the instance data from the screen.
  buildRow(screen, y) {
    const row = screen.lines[y];
    const cols = Math.min(this.cols, row.cols);
    const atlas = this.atlas;
    const cells = this.cells;
    const tmp = this.tmp;
    const tc = this.tc;
    let i = y * this.cols * 3;
    for (let x = 0; x < cols; x++, i += 3) {
      const a = cellColors(row, x, tc, tmp);
      const wide = (a & ATTR.WIDE) !== 0 && x + 1 < cols;
      let g = NO_GLYPH;
      if (!(a & ATTR.HIDDEN)) {
        const style = (a & ATTR.BOLD ? STYLE_BOLD : 0) | (a & ATTR.ITALIC ? STYLE_ITALIC : 0);
        if (a & ATTR.CLUSTER) {
          const s = row.clusters?.get(x);
          if (s) g = atlas.cluster(s, style, wide);
        } else g = atlas.glyph(row.cp[x], style, wide);
      }
      const lines = a & ATTR.HIDDEN ? 0 : ((a & ATTR.UL_MASK) >> ATTR.UL_SHIFT) | (a & ATTR.STRIKE ? STRIKE_BIT : 0);
      const fg = (tmp[0] | (lines << 24)) >>> 0;
      cells[i] = g === NO_GLYPH ? NO_GLYPH_BIT : g;
      cells[i + 1] = fg;
      cells[i + 2] = tmp[1];
      if (wide) {
        i += 3;
        x++;
        cells[i] = g === NO_GLYPH ? NO_GLYPH_BIT : g + 1;
        cells[i + 1] = fg;
        cells[i + 2] = tmp[1];
      }
    }
    // A row narrower than the grid (mid-resize) pads with the default background.
    for (let x = cols; x < this.cols; x++, i += 3) {
      cells[i] = NO_GLYPH_BIT;
      cells[i + 1] = tc.fg;
      cells[i + 2] = tc.bg;
    }
  }

  /**
   * Draws the screen if anything changed since the last draw: damaged rows, the cursor, the
   * theme, a restored context, or the CRT flicker step. Clears the rows' damage it consumed.
   * @param {import('../core/screen.mjs').Screen} screen
   * @param {number} now ms, for cursor blink and CRT flicker
   * @returns {boolean} true when a frame was drawn
   */
  draw(screen, now = 0) {
    const gl = this.gl;
    settleFont(this);
    if (gl.isContextLost()) {
      this.lost = true;
      return false;
    }
    if (this.lost) {
      this.lost = false;
      this.restored++;
      this.ready = false;
    }
    if (screen.cols !== this.cols || screen.rows !== this.rows) {
      this.resize({ cols: screen.cols, rows: screen.rows });
      this.o.onSize?.(this.size);
    }
    if (!this.ready) this.init();

    const rows = this.rows;
    const dmg = screen.damage;
    let y0 = rows;
    let y1 = -1;
    let gen = this.atlas.generation;
    let all = this.full || this.atlasGen !== gen;
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < rows; y++) {
        if (!all && !dmg[y]) continue;
        this.buildRow(screen, y);
        dmg[y] = 0;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      if (this.atlas.generation === gen) break;
      gen = this.atlas.generation; // the atlas reset mid-build: earlier slots are stale
      all = true;
    }
    this.full = false;
    this.atlasGen = this.atlas.generation;

    const cur = cursorLook(screen, now, this.o.focused !== false);
    const flicker = this.crt && !this.o.reducedMotion && (now % CRT.flickerMs) / CRT.flickerMs >= CRT.flickerAt;
    const last = this.last;
    if (y1 < 0 && last && last.x === cur.x && last.y === cur.y && last.shape === cur.shape &&
        last.wide === cur.wide && last.flicker === flicker && last.theme === this.o.theme) {
      return false;
    }
    this.last = { ...cur, flicker, theme: this.o.theme };

    const d = this.atlas.takeDirty();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (d) {
      const px = this.atlas.ctx.getImageData(0, d.y, this.atlas.size, d.h);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, d.y, this.atlas.size, d.h, gl.RGBA, gl.UNSIGNED_BYTE, px.data);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    if (y1 >= 0) {
      const per = this.cols * 3;
      gl.bufferSubData(gl.ARRAY_BUFFER, y0 * per * 4, this.cells, y0 * per, (y1 - y0 + 1) * per);
    }

    const { width, height } = this.size;
    const m = this.m;
    const target = this.crt ? this.sceneTarget() : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    const bg = this.tc.bg;
    gl.clearColor(((bg >> 16) & 255) / 255, ((bg >> 8) & 255) / 255, (bg & 255) / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const { prog, u } = this.cellProg;
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(u.uAtlas, 0);
    gl.uniform2i(u.uGrid, this.cols, rows);
    gl.uniform2i(u.uCell, m.cellW, m.cellH);
    gl.uniform2f(u.uCanvas, width, height);
    gl.uniform1i(u.uAtlasCols, this.atlas.cols);
    gl.uniform4i(u.uCursor, cur.x, cur.y, cur.shape, cur.wide);
    const cc = this.tc.cursor;
    gl.uniform3f(u.uCursorColor, ((cc >> 16) & 255) / 255, ((cc >> 8) & 255) / 255, (cc & 255) / 255);
    gl.uniform4i(u.uLines, m.underlineY, m.lineW, m.strikeY, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.cols * rows);
    gl.bindVertexArray(null);

    if (this.crt) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const p = this.postProg;
      gl.useProgram(p.prog);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
      gl.uniform1i(p.u.uScene, 0);
      gl.uniform2f(p.u.uCanvas, width, height);
      gl.uniform1f(p.u.uDpr, this.o.dpr);
      const e = hex(CRT.edgeBg);
      gl.uniform3f(p.u.uBg, ((bg >> 16) & 255) / 255, ((bg >> 8) & 255) / 255, (bg & 255) / 255);
      gl.uniform3f(p.u.uEdgeBg, ((e >> 16) & 255) / 255, ((e >> 8) & 255) / 255, (e & 255) / 255);
      gl.uniform1f(p.u.uFlicker, flicker ? CRT.flickerOpacity : 1);
      gl.bindVertexArray(this.postVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }
    return true;
  }

  /** Deletes every GL object; the canvas keeps a live context (no loseContext outside tests). */
  destroy() {
    const gl = this.gl;
    this.canvas.removeEventListener?.('webglcontextlost', this.onLost);
    this.canvas.removeEventListener?.('webglcontextrestored', this.onRestored);
    if (!gl.isContextLost()) {
      for (const p of [this.cellProg, this.postProg]) if (p) gl.deleteProgram(p.prog);
      for (const v of [this.vao, this.postVao]) if (v) gl.deleteVertexArray(v);
      for (const b of [this.buf, this.postBuf]) if (b) gl.deleteBuffer(b);
      for (const t of [this.tex, this.sceneTex]) if (t) gl.deleteTexture(t);
      if (this.fbo) gl.deleteFramebuffer(this.fbo);
    }
    this.cellProg = this.postProg = this.vao = this.postVao = this.buf = this.postBuf = null;
    this.tex = this.sceneTex = this.fbo = null;
    this.atlas = null;
    this.ready = false;
  }
}
