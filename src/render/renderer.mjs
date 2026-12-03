// Picks a renderer for a canvas: WebGL2 where a probe gets a WebGL2 context and both programs
// compile, else Canvas2D. The same call works in the term worker (OffscreenCanvas) and on the main
// thread (the render-only fallback when there is no worker or no OffscreenCanvas).
// theme="crt" under Canvas2D is partial: scanlines, vignette, rounded glass, flicker; no
// curvature or glow (ruled; the owner reviews it in lapidary, Phase 8b).
// Used by: the term worker and the host's main-thread fallback (Phase 5), e2e render fixtures.

import { FONT_FAMILY, FONT_PX } from '../knobs.mjs';
import { Canvas2DRenderer } from './canvas2d.mjs';
import { WebGL2Renderer } from './webgl2.mjs';

/**
 * @typedef {object} RendererOptions
 * @property {number} cols
 * @property {number} rows
 * @property {number} [fontPx] CSS px (FONT_PX)
 * @property {string} [fontFamily] (FONT_FAMILY)
 * @property {number} [dpr] devicePixelRatio (1)
 * @property {'crisp' | 'crt'} [theme]
 * @property {boolean} [focused] false draws the cursor hollow (true)
 * @property {boolean} [reducedMotion] true stops the CRT flicker
 * @property {'auto' | 'webgl2' | 'canvas2d'} [prefer] 'canvas2d' skips WebGL2 ('auto')
 * @property {(size: object) => void} [onSize] called when the renderer changes its own size: the
 *   screen's grid changed under it, or a fallback font was replaced (set the canvas CSS size again)
 * @property {boolean} [breakShadersForTest] tests only: the WebGL2 probe fails as a bad driver would
 */

/**
 * A renderer for canvas: { kind, size, draw(screen, now), resize(o), setTheme(name),
 * setFocused(on), setReducedMotion(on), invalidate(), destroy() }. After create and each resize,
 * set the canvas's CSS size to size.cssWidth × size.cssHeight.
 * @param {OffscreenCanvas | HTMLCanvasElement} canvas
 * @param {RendererOptions} o
 */
export function createRenderer(canvas, o) {
  const opts = { fontPx: FONT_PX, fontFamily: FONT_FAMILY, dpr: 1, theme: 'crisp', focused: true, reducedMotion: false, ...o };
  const r = opts.prefer === 'canvas2d' ? null : WebGL2Renderer.create(canvas, opts);
  if (r) return r;
  const c = Canvas2DRenderer.create(canvas, opts);
  if (!c) throw new Error('no WebGL2 or 2D context for this canvas');
  return c;
}
