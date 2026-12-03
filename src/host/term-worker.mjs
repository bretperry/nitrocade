// The term worker: hosts the term engine (screen + renderer) off the page's main thread. The host
// transfers an OffscreenCanvas in `init`; everything else is the engine's messages (engine.mjs).
// Unbuilt, a module worker made from this file; built, scripts/build.mjs bundles it into dist/term-worker.js, a classic
// script the entry fetches against its baked hash and runs as a blob worker (src/host/spawn.mjs spawnTermWorker).

import { createEngine } from './engine.mjs';

const handle = createEngine({
  post: (m, transfer) => self.postMessage(m, transfer ?? []),
  raf: (f) => (self.requestAnimationFrame ? self.requestAnimationFrame(f) : setTimeout(() => f(performance.now()), 16)),
});
self.onmessage = (e) => handle(e.data);
