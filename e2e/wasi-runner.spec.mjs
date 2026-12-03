// WASI runner, end to end in each engine through the byte harness (e2e/fixtures/harness.mjs), with
// the Rust fixtures in e2e/fixtures/wasi (rebuild: node e2e/fixtures/wasi/build.mjs).
// Tests tagged @jspi run only in the chromium-jspi project (JSPI_CHROMIUM=<Chromium 137+>).

import { test, expect } from '@playwright/test';

async function start(page, opts) {
  await page.goto('/e2e/fixtures/harness.html');
  await page.waitForFunction(() => window.gt?.ready);
  await page.evaluate((o) => window.gt.run(o), opts);
}
const state = (page) => page.evaluate(() => {
  const { out, stderr, exit, crash, error, started, ticksSent, tickDtSum } = window.gt;
  return { out, stderr, exit, crash, error, started, ticksSent, tickDtSum };
});
const waitOut = (page, text) => page.waitForFunction((t) => window.gt.out.includes(t), text);
const waitEnd = (page) => page.waitForFunction(() => window.gt.exit !== null || window.gt.crash || window.gt.error);

test('a Rust reactor echoes keys and exits with its code', async ({ page }) => {
  await start(page, { src: 'wasi/reactor.wasm', ticks: true, cols: 80, rows: 24 });
  await waitOut(page, 'size 80x24');
  await page.evaluate(() => window.gt.send('ab'));
  await waitOut(page, 'echo:ab\n');
  await page.evaluate(() => window.gt.send('q'));
  await waitEnd(page);
  expect((await state(page)).exit).toBe(3);
});

test('a reactor gets gt_tick once per frame with the frame time, and a mode-2048 report on resize', async ({ page }) => {
  await start(page, { src: 'wasi/reactor.wasm', ticks: true, cols: 80, rows: 24 });
  await waitOut(page, 'size 80x24');
  expect((await state(page)).out).toContain('\x1b[?2048h');
  await page.evaluate(() => window.gt.resize(100, 30));
  await waitOut(page, 'echo:\x1b[48;30;100;480;800t');
  await page.waitForTimeout(1000);
  const before = await state(page);
  await page.evaluate(() => window.gt.send('d'));
  await page.waitForFunction(() => /ticks \d+ dt [\d.]+/.test(window.gt.out));
  const after = await state(page);
  const [, ticks, dt] = after.out.match(/ticks (\d+) dt ([\d.]+)/).map(Number);
  // One gt_tick per tick sent; two ticks that queue behind each other merge into one call with the
  // summed dt (frames drop, never queue), so allow a few merges.
  expect(ticks).toBeGreaterThanOrEqual(Math.floor(before.ticksSent * 0.9));
  expect(ticks).toBeLessThanOrEqual(after.ticksSent);
  const frame = after.tickDtSum / after.ticksSent;
  expect(Math.abs(dt - frame)).toBeLessThan(Math.max(1, frame * 0.1));
  test.info().annotations.push({ type: 'display', description: `frame ${frame.toFixed(2)} ms, gt_tick dt ${dt} ms, ${ticks} ticks` });
  if (frame > 15 && frame < 18.5) expect(Math.abs(dt - 16.7)).toBeLessThan(1.5); // a 60 Hz display
});

test('an Asyncify command sees COLUMNS/LINES and args, echoes keys, sleeps, and exits with its code', async ({ page }) => {
  await start(page, { src: 'wasi/command-asyncify.wasm', args: ['one', 'two'], cols: 90, rows: 33 });
  await waitOut(page, 'size 90x33\nargs one,two\n');
  await page.evaluate(() => window.gt.send('hi'));
  await waitOut(page, 'echo:hi\n');
  await page.evaluate(() => window.gt.send('s'));
  await waitOut(page, 'slept true\n');
  await page.evaluate(() => window.gt.send('q'));
  await waitEnd(page);
  expect((await state(page)).exit).toBe(4);
});

test('a plain blocking command without JSPI is GT_UNSUPPORTED before it runs', async ({ page }) => {
  await page.goto('/e2e/fixtures/harness.html');
  const jspi = await page.evaluate(() => typeof WebAssembly.Suspending === 'function');
  test.skip(jspi, 'this engine has JSPI; the @jspi test covers it');
  await start(page, { src: 'wasi/command.wasm' });
  await waitEnd(page);
  const s = await state(page);
  expect(s.error.code).toBe('GT_UNSUPPORTED');
  expect(s.error.fix).toContain('Asyncify');
  expect(s.started).toBe(false);
  expect(s.out).toBe('');
});

test('a plain blocking command runs under JSPI @jspi', async ({ page }) => {
  await start(page, { src: 'wasi/command.wasm', cols: 80, rows: 24 });
  await waitOut(page, 'size 80x24');
  await page.evaluate(() => window.gt.send('yo'));
  await waitOut(page, 'echo:yo\n');
  await page.evaluate(() => window.gt.send('s'));
  await waitOut(page, 'slept true\n');
  await page.evaluate(() => window.gt.send('q'));
  await waitEnd(page);
  expect((await state(page)).exit).toBe(4);
});
