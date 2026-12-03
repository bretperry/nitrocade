// Perf budgets. Runs headed with a real GPU on the Mac mini, in the perf slot; hosted CI has no
// GPU, so run it there only with PERF=1. Phase 3: the term worker's 200×60 full redraw.
//   PERF=1 E2E_PORT=<free port> npx playwright test e2e/perf.spec.mjs

import { test, expect } from '@playwright/test';
import { FRAME_BUDGET_MS } from '../src/knobs.mjs';

const FIXTURE = '/e2e/fixtures/render/index.html';

test.skip(!process.env.PERF, 'perf runs only on the mini, headed, real GPU (PERF=1)');
test.use({ headless: false, deviceScaleFactor: 2, viewport: { width: 1400, height: 1000 } });

async function measure(page, query) {
  await page.goto(`${FIXTURE}?scene=perf&${query}`);
  await page.waitForFunction(() => window.gt && (window.gt.errors.length > 0 || (window.gt.size && window.gt.frames >= 1)));
  await page.evaluate(() => window.gt.send({ type: 'perf', warm: 30, frames: 300 }));
  await page.waitForFunction(() => window.gt.perf || window.gt.errors.length > 0, null, { timeout: 120000 });
  return page.evaluate(() => ({ perf: window.gt.perf, info: window.gt.info, errors: window.gt.errors }));
}

test.describe.configure({ timeout: 180000 });

test(`200×60 full redraw in the term worker: p95 ≤ FRAME_BUDGET_MS (${FRAME_BUDGET_MS} ms)`, async ({ page, browserName }) => {
  const { perf, info, errors } = await measure(page, 'prefer=webgl2');
  expect(errors).toEqual([]);
  const line = `${browserName} ${perf.kind} ${perf.cols}×${perf.rows} · draw p50 ${perf.draw.p50.toFixed(2)} p95 ${perf.draw.p95.toFixed(2)} max ${perf.draw.max.toFixed(2)} ms · with GPU finish p95 ${perf.synced.p95.toFixed(2)} ms · frame interval p50 ${perf.interval.p50.toFixed(1)} ms · ${info.renderer}`;
  test.info().annotations.push({ type: 'perf', description: line });
  console.log(line);
  expect(perf.kind).toBe('webgl2');
  expect(info.worker).toBe(true);
  expect(perf.draw.p95).toBeLessThanOrEqual(FRAME_BUDGET_MS);
});

test('Canvas2D fallback, same redraw (recorded, not budgeted)', async ({ page, browserName }) => {
  const { perf, info, errors } = await measure(page, 'prefer=canvas2d');
  expect(errors).toEqual([]);
  const line = `${browserName} ${perf.kind} ${perf.cols}×${perf.rows} · draw p50 ${perf.draw.p50.toFixed(2)} p95 ${perf.draw.p95.toFixed(2)} max ${perf.draw.max.toFixed(2)} ms · frame interval p50 ${perf.interval.p50.toFixed(1)} ms`;
  test.info().annotations.push({ type: 'perf', description: line });
  console.log(line);
  expect(perf.kind).toBe('canvas2d');
  expect(info.worker).toBe(true);
});
