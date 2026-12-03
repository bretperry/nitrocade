// Render fixture core, the same on a worker or the main thread: a Screen fed with a scene, a
// renderer drawing it on every animation frame, and the spec's commands (lose, perf).

import { Screen } from '../../../src/core/screen.mjs';
import { createRenderer } from '../../../src/render/renderer.mjs';
import { perfFrame, SCENES } from './scenes.mjs';

const raf = typeof requestAnimationFrame === 'function'
  ? (f) => requestAnimationFrame(f)
  : (f) => setTimeout(() => f(performance.now()), 16);

function gpuInfo(r) {
  const gl = r.gl;
  if (!gl) return { renderer: '2d' };
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    vendor: gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
    maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
  };
}

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

export function start(canvas, o, post) {
  const scene = SCENES[o.scene];
  const cols = o.cols || scene.cols;
  const rows = o.rows || scene.rows;
  const screen = new Screen({ cols, rows });
  screen.write(scene.bytes);
  const r = createRenderer(canvas, {
    cols, rows, dpr: o.dpr, theme: scene.theme ?? 'crisp', prefer: o.prefer, reducedMotion: true,
    ...(o.fontPx ? { fontPx: o.fontPx } : {}), breakShadersForTest: o.breakShaders,
    onSize: () => sizeMsg(),
  });
  const sizeMsg = () => post({
    type: 'size', kind: r.kind, size: r.size,
    info: { ...gpuInfo(r), worker: typeof WorkerGlobalScope !== 'undefined', workerRaf: typeof requestAnimationFrame === 'function' },
  });
  sizeMsg();

  let frames = 0;
  let settledSent = false;
  let mode = 'idle'; // idle: draw when changed; perf: full redraw every frame
  let perf = null;
  const tick = (now) => {
    try {
      if (mode === 'perf') perfTick(now);
      else if (r.draw(screen, now)) post({ type: 'frame', frames: ++frames, restored: r.restored ?? 0, settled: r.fontSettled });
      if (!settledSent && r.fontSettled) {
        settledSent = true;
        post({ type: 'settled' });
      }
      if (mode !== 'done') raf(tick);
    } catch (err) {
      post({ type: 'error', message: String(err?.stack || err) });
    }
  };
  raf(tick);

  // Perf: rewrite every cell each frame (parse not timed), then time draw() alone, and draw()
  // plus a 1-px readPixels that waits for the GPU to finish the frame.
  const pixel = new Uint8Array(4);
  function perfTick(now) {
    const p = perf;
    screen.write(p.bytes[p.i % p.bytes.length]);
    const t0 = performance.now();
    r.draw(screen, now);
    const t1 = performance.now();
    if (r.gl) r.gl.readPixels(0, 0, 1, 1, r.gl.RGBA, r.gl.UNSIGNED_BYTE, pixel);
    const t2 = performance.now();
    if (p.i >= p.warm) {
      p.draw.push(t1 - t0);
      p.synced.push(t2 - t0);
      p.interval.push(now - p.lastNow);
    }
    p.lastNow = now;
    p.i++;
    if (p.i === p.warm + p.frames) {
      mode = 'done';
      const sum = (xs) => ({ p50: pct(xs, 50), p95: pct(xs, 95), max: Math.max(...xs) });
      post({ type: 'perf', kind: r.kind, cols: screen.cols, rows: screen.rows, frames: p.frames, draw: sum(p.draw), synced: sum(p.synced), interval: sum(p.interval) });
    }
  }

  return (msg) => {
    if (msg.type === 'lose') {
      const ext = r.gl?.getExtension('WEBGL_lose_context');
      if (!ext) return post({ type: 'error', message: 'no WEBGL_lose_context' });
      ext.loseContext();
      post({ type: 'lost' });
      setTimeout(() => ext.restoreContext(), msg.restoreAfterMs ?? 100);
    } else if (msg.type === 'perf') {
      perf = { bytes: [0, 1, 2, 3].map((k) => new TextEncoder().encode(perfFrame(k))), i: 0, warm: msg.warm ?? 30, frames: msg.frames ?? 300, draw: [], synced: [], interval: [], lastNow: 0 };
      mode = 'perf';
    } else if (msg.type === 'write') {
      screen.write(msg.data);
    } else if (msg.type === 'focus') {
      r.setFocused(msg.on);
    } else if (msg.type === 'resize') {
      // A grid resize and/or a DPR change (the window moved to another display).
      if (msg.cols) screen.resize(msg.cols, msg.rows);
      r.resize({ cols: screen.cols, rows: screen.rows, ...(msg.dpr ? { dpr: msg.dpr } : {}) });
      sizeMsg();
    } else if (msg.type === 'thrash') {
      // Full redraws of the perf content at this grid; reports whether the atlas ever reset.
      const gen0 = r.atlas?.generation;
      for (let k = 0; k < (msg.frames ?? 30); k++) {
        screen.write(perfFrame(k, screen.cols, screen.rows));
        r.draw(screen, k * 16);
      }
      post({ type: 'thrash', gen0, gen1: r.atlas?.generation, atlasSize: r.atlas?.size, capacity: r.atlas?.capacity });
    } else if (msg.type === 'destroy') {
      mode = 'done';
      r.destroy();
      post({ type: 'destroyed', lost: r.gl ? r.gl.isContextLost() : null });
    }
  };
}
