// The term worker: hosts the term engine (screen + renderer) off the page's main thread. The host
// transfers an OffscreenCanvas in `init`; everything else is the engine's messages (engine.mjs).
// A module worker made from this file. Phase 8a bundles it into the entry as a blob.

import { createEngine } from './engine.mjs';

const handle = createEngine({
  post: (m, transfer) => self.postMessage(m, transfer ?? []),
  raf: (f) => (self.requestAnimationFrame ? self.requestAnimationFrame(f) : setTimeout(() => f(performance.now()), 16)),
});
self.onmessage = (e) => handle(e.data);
