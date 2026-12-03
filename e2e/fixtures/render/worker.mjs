// Render fixture, term-worker stand-in: receives the OffscreenCanvas and runs the scene.

import { start } from './run.mjs';

let handle = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type !== 'init') return handle?.(m);
  try {
    handle = start(m.canvas, m.o, (x) => self.postMessage(x));
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.stack || err) });
  }
};
