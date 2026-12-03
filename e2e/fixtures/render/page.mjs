// Render fixture, main thread: hands the canvas to a worker (OffscreenCanvas) or, with
// ?mode=main, renders here. State for the specs lives on window.gt.
// Query: scene (scenes.mjs), prefer (auto | webgl2 | canvas2d), mode (worker | main).

const q = new URLSearchParams(location.search);
const o = {
  scene: q.get('scene') || 'seams',
  prefer: q.get('prefer') || 'auto',
  mode: q.get('mode') || 'worker',
  dpr: devicePixelRatio,
};
const canvas = document.querySelector('canvas');
const gt = (window.gt = { frames: 0, restored: 0, size: null, kind: null, info: null, perf: null, lost: false, worker: false, errors: [] });

function onMsg(m) {
  if (m.type === 'size') {
    Object.assign(gt, { size: m.size, kind: m.kind, info: m.info });
    // ?skew=<css px> sizes the canvas off its whole-px size: the spec's control for the seam check.
    const skew = Number(q.get('skew') || 0);
    canvas.style.width = `${m.size.cssWidth + skew}px`;
    canvas.style.height = `${m.size.cssHeight + skew}px`;
  } else if (m.type === 'frame') {
    gt.frames = m.frames;
    gt.restored = m.restored;
  } else if (m.type === 'lost') gt.lost = true;
  else if (m.type === 'perf') gt.perf = m;
  else if (m.type === 'error') gt.errors.push(m.message);
}

if (o.mode === 'worker') {
  const w = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  w.onmessage = (e) => onMsg(e.data);
  w.onerror = (e) => gt.errors.push(`worker: ${e.message}`);
  const off = canvas.transferControlToOffscreen();
  w.postMessage({ type: 'init', canvas: off, o }, [off]);
  gt.send = (m) => w.postMessage(m);
  gt.worker = true;
} else {
  const { start } = await import('./run.mjs');
  gt.send = start(canvas, o, onMsg);
}
