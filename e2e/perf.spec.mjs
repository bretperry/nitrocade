// Perf budgets (docs/plans/game-term.md → Performance budget). Runs headed with a real GPU on the Mac mini, in the
// perf slot (pnpm perf:queue take); hosted CI has no GPU, so it runs only with PERF=1. Perf specs follow
// docs/decisions/0019-timing-failures-under-load.md: no bound is raised to pass under load.
//   PERF=1 E2E_DIST=1 E2E_PORT=<free port> npx playwright test e2e/perf.spec.mjs
// E2E_DIST=1 (the built dist/, what ships) is required by the load and key tests.
//
//   FRAME_BUDGET_MS   the term worker's 200×60 full redraw, p95: CPU draw time and the GPU-synced time (gl.finish)
//   LOAD_BUDGET_MS    start trigger → first frame the program draws, 40 ms RTT / 20 Mbps       (Chromium: CDP network emulation)
//   LOAD_BUDGET_4G_MS the same on a Fast 4G profile (9 Mbps down, 1.5 Mbps up, 150 ms RTT)     (Chromium only)
//   KEY_TO_APPLY_MS   keydown.timeStamp → the probe's echo applied in the term worker, p95    (every engine)
//   FRAMES_LATE_MAX   rAFs between the echo applied and the frame that draws it, beyond the next one
//   HOST_TASK_MAX_MS  main-thread time of one input handler
// The redraw test fails on a software renderer (SwiftShader, llvmpipe, Basic Render): the renderer string is printed
// with every run, and PERF_ALLOW_SOFTWARE=1 lets a software run through for a recorded-only look.
// The key and load numbers come from the ?gt-debug hooks (src/host/debug.mjs): clocks are aligned by epoch ms
// (performance.timeOrigin + performance.now()). A load budget is held when the median of LOAD_RUNS cold runs is within
// it; every run is printed. Display Hz is recorded with each key run.

import { test, expect } from '@playwright/test';
import { DIST } from './dist.mjs';
import {
  FRAME_BUDGET_MS, FRAMES_LATE_MAX, HOST_TASK_MAX_MS, KEY_TO_APPLY_MS, LOAD_BUDGET_4G_MS, LOAD_BUDGET_MS,
} from '../src/knobs.mjs';

const FIXTURE = '/e2e/fixtures/render/index.html';
const HOST = '/e2e/fixtures/host/index.html';
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software|basic render/i;
const LOAD_RUNS = 5;
const KEYS = 200;
const KEY_GAP_MS = 30;
const PROFILES = [
  { name: '40 ms RTT / 20 Mbps', latency: 40, down: 20e6 / 8, up: 20e6 / 8, budget: LOAD_BUDGET_MS },
  { name: 'Fast 4G (9 Mbps, 150 ms RTT)', latency: 150, down: 9e6 / 8, up: 1.5e6 / 8, budget: LOAD_BUDGET_4G_MS },
];

test.skip(!process.env.PERF, 'perf runs only on the mini, headed, real GPU (PERF=1)');
test.use({ headless: false, deviceScaleFactor: 2, viewport: { width: 1400, height: 1000 } });

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)];
const note = (info, line) => {
  info.annotations.push({ type: 'perf', description: line });
  console.log(line);
};

async function measure(page, query) {
  await page.goto(`${FIXTURE}?scene=perf&${query}`);
  await page.waitForFunction(() => window.gt && (window.gt.errors.length > 0 || (window.gt.size && window.gt.frames >= 1)));
  await page.evaluate(() => window.gt.send({ type: 'perf', warm: 30, frames: 300 }));
  await page.waitForFunction(() => window.gt.perf || window.gt.errors.length > 0, null, { timeout: 120000 });
  return page.evaluate(() => ({ perf: window.gt.perf, info: window.gt.info, errors: window.gt.errors }));
}

test.describe.configure({ timeout: 180000 });

test(`200×60 full redraw in the term worker: p95 ≤ FRAME_BUDGET_MS (${FRAME_BUDGET_MS} ms), CPU draw and GPU-synced`, async ({ page, browserName }, info) => {
  const { perf, info: gl, errors } = await measure(page, 'prefer=webgl2');
  expect(errors).toEqual([]);
  note(info, `${browserName} ${perf.kind} ${perf.cols}×${perf.rows} · draw p50 ${perf.draw.p50.toFixed(2)} p95 ${perf.draw.p95.toFixed(2)} max ${perf.draw.max.toFixed(2)} ms · with GPU finish p50 ${perf.synced.p50.toFixed(2)} p95 ${perf.synced.p95.toFixed(2)} max ${perf.synced.max.toFixed(2)} ms · frame interval p50 ${perf.interval.p50.toFixed(1)} ms · ${gl.renderer}`);
  expect(perf.kind).toBe('webgl2');
  expect(gl.worker).toBe(true);
  // A real GPU, not SwiftShader or another software rasterizer (which also reports webgl2): printed above, asserted here.
  if (!process.env.PERF_ALLOW_SOFTWARE) expect(gl.renderer, `renderer "${gl.renderer}" is a software rasterizer: run on the mini's GPU, or set PERF_ALLOW_SOFTWARE=1 for a recorded-only run`).not.toMatch(SOFTWARE_RENDERER);
  expect(perf.draw.p95, 'CPU draw time').toBeLessThanOrEqual(FRAME_BUDGET_MS);
  expect(perf.synced.p95, 'draw plus the GPU finishing it').toBeLessThanOrEqual(FRAME_BUDGET_MS);
});

test('Canvas2D fallback, same redraw (recorded, not budgeted)', async ({ page, browserName }, info) => {
  const { perf, info: gl, errors } = await measure(page, 'prefer=canvas2d');
  expect(errors).toEqual([]);
  note(info, `${browserName} ${perf.kind} ${perf.cols}×${perf.rows} · draw p50 ${perf.draw.p50.toFixed(2)} p95 ${perf.draw.p95.toFixed(2)} max ${perf.draw.max.toFixed(2)} ms · frame interval p50 ${perf.interval.p50.toFixed(1)} ms`);
  expect(perf.kind).toBe('canvas2d');
  expect(gl.worker).toBe(true);
});

// ---- the built element: load and key latency ---------------------------------------------------------------

const hostUrl = (attrs) => `${HOST}?gt-debug&attrs=${encodeURIComponent(JSON.stringify({ cols: '80', rows: '24', ...attrs }))}`;

/** One cold run: a new context (no cache), the network profile set before the page loads. Returns ms. */
async function loadRun(browser, profile, trigger, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  try {
    const page = await context.newPage();
    if (profile) {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: profile.latency, downloadThroughput: profile.down, uploadThroughput: profile.up });
    }
    await page.goto(hostUrl({ src: '/demos/snake.web.mjs', autoplay: trigger === 'now' ? 'now' : 'click' }), { waitUntil: 'load' });
    await page.waitForFunction(() => window.ready && window.__gtDebug);
    if (trigger === 'click') {
      const box = await page.locator('game-term').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // a real click starts it (autoplay=click)
    }
    await page.waitForFunction(() => window.__gtDebug.firstDrawn > 0 || document.querySelector('game-term').state === 'error', null, { timeout: 40000 });
    return await page.evaluate((t) => {
      const d = window.__gtDebug;
      if (!d.firstDrawn) throw new Error(`the game errored: ${JSON.stringify(document.querySelector('game-term').error)}`);
      return d.firstDrawn - (t === 'now' ? performance.timeOrigin : d.startAt);
    }, trigger);
  } finally {
    await context.close();
  }
}

for (const profile of PROFILES) {
  for (const trigger of ['click', 'now']) {
    test(`cold load, ${trigger === 'click' ? 'start click' : 'navigation start (autoplay="now")'} → first frame the program draws: median of ${LOAD_RUNS} ≤ ${profile.budget} ms on ${profile.name}`, async ({ browser, browserName, viewport }, info) => {
      test.skip(browserName !== 'chromium', 'unmeasured: network emulation is Chromium-only (CDP)');
      test.skip(!DIST, 'the load budget is for the built entry: run with E2E_DIST=1');
      const runs = [];
      for (let i = 0; i < LOAD_RUNS; i++) runs.push(await loadRun(browser, profile, trigger, viewport));
      note(info, `load ${trigger} ${profile.name}: ${runs.map((x) => x.toFixed(0)).join(', ')} ms · median ${median(runs).toFixed(0)} · max ${Math.max(...runs).toFixed(0)} · budget ${profile.budget}`);
      expect(median(runs)).toBeLessThanOrEqual(profile.budget);
    });
  }
}

test(`key to apply p95 ≤ ${KEY_TO_APPLY_MS} ms, frames late ≤ ${FRAMES_LATE_MAX}, host task ≤ ${HOST_TASK_MAX_MS} ms (latency probe, ${KEYS} keys)`, async ({ page, browserName }, info) => {
  test.skip(!DIST, 'the key budget is for the built entry: run with E2E_DIST=1');
  await page.goto(hostUrl({ src: '/demos/latency-probe.mjs', autoplay: 'now' }));
  await page.waitForFunction(() => window.ready && document.querySelector('game-term')?.state === 'running', null, { timeout: 30000 });
  await page.waitForFunction(() => window.__gtDebug.firstDrawn > 0, null, { timeout: 15000 });
  const box = await page.locator('game-term').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // focus the game
  const hz = await page.evaluate(() => new Promise((resolve) => {
    let n = 0;
    const t0 = performance.now();
    const f = (t) => (t - t0 < 1000 ? (n++, requestAnimationFrame(f)) : resolve(Math.round((n * 1000) / (t - t0))));
    requestAnimationFrame(f);
  }));
  const letters = 'abcdefghijklmnoprstuvwxyz'; // no q: it quits the probe
  for (let i = 0; i < KEYS; i++) {
    await page.keyboard.press(letters[i % letters.length]);
    await page.waitForTimeout(KEY_GAP_MS);
  }
  await page.waitForFunction((n) => window.__gtDebug.echoes.length >= n, KEYS, { timeout: 15000 });
  const { keys, echoes, tasks, dropped } = await page.evaluate(() => ({ keys: window.__gtDebug.keys.filter((k) => k.used), echoes: window.__gtDebug.echoes, tasks: window.__gtDebug.tasks, dropped: window.__gtDebug.droppedKeys }));
  // Match the n-th used keydown to echo #n, and check the echo's bytes are that key's.
  const apply = [];
  const late = [];
  let wrong = 0;
  for (const e of echoes) {
    const k = keys[e.seq - 1 - dropped];
    if (!k || String.fromCharCode(Number.parseInt(e.hex, 16)) !== k.key) {
      wrong++;
      continue;
    }
    apply.push(e.applied - k.at);
    late.push(e.late);
  }
  note(info, `key ${browserName} @${hz} Hz · ${apply.length}/${KEYS} matched (${wrong} unmatched) · key→apply p50 ${median(apply).toFixed(2)} p95 ${p95(apply).toFixed(2)} max ${Math.max(...apply).toFixed(2)} ms · late max ${Math.max(...late)} (${late.filter((x) => x > 0).length} of ${late.length} late) · host task max ${Math.max(...tasks).toFixed(2)} p95 ${p95(tasks).toFixed(2)} ms`);
  expect(apply.length, 'echoes matched to their keys').toBeGreaterThanOrEqual(KEYS * 0.95);
  expect(p95(apply)).toBeLessThanOrEqual(KEY_TO_APPLY_MS);
  expect(Math.max(...late)).toBeLessThanOrEqual(FRAMES_LATE_MAX);
  expect(Math.max(...tasks)).toBeLessThanOrEqual(HOST_TASK_MAX_MS);
});
