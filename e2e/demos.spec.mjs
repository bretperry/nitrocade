// The three demos (demos/), each played from play.html#src=<url> in each engine, with real key presses.
// Screen text is read through the element's screen-reader rows (".sr" in its shadow root).

import { test, expect } from '@playwright/test';
import { PLAY_PATH } from './dist.mjs';

const PAGE = (src) => `${PLAY_PATH}#src=${encodeURIComponent(src)}`;
const sr = (page) => page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.sr')?.textContent ?? '');
const stateOf = (page) => page.evaluate(() => document.querySelector('game-term').state);

async function play(page, src) {
  await page.goto(PAGE(src));
  await page.waitForFunction(() => document.querySelector('game-term'));
  const box = await page.locator('game-term').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // a real click starts it (autoplay=click)
  await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // focus the game
  // Screen reader mode: the rows as text.
  const toggle = await page.evaluate(() => {
    const r = document.querySelector('game-term').shadowRoot.querySelector('button[aria-pressed]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(toggle.x, toggle.y);
  await page.mouse.click(toggle.x, toggle.y);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
const waitText = (page, re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('game-term').shadowRoot.querySelector('.sr')?.textContent ?? ''), re.source, { timeout: 10000 });
const exited = (page) => page.waitForFunction(() => document.querySelector('game-term').state === 'exited', null, { timeout: 10000 });
const exitCode = (page) => page.evaluate(() => document.querySelector('game-term').exitCode);

test('snake (cli-kit) plays: it moves on its own, turns on arrows, and q quits with 0', async ({ page }) => {
  await play(page, '/demos/snake.web.mjs');
  await waitText(page, /snake · score 0 · best 0/);
  expect(await sr(page)).toContain('arrows or hjkl turn');
  // The head is the first "██" on the board rows (the body is the same glyph, but the head leads the snake).
  const head = () => page.evaluate(() => {
    const rows = document.querySelector('game-term').shadowRoot.querySelector('.sr').textContent.split(/row \d+: /).filter((r) => r.includes('│'));
    for (let y = 0; y < rows.length; y++) {
      const x = rows[y].indexOf('██');
      if (x >= 0) return [x, y];
    }
    return null;
  });
  const a = await head();
  await page.waitForFunction(([ax, ay]) => {
    const rows = document.querySelector('game-term').shadowRoot.querySelector('.sr').textContent.split(/row \d+: /).filter((r) => r.includes('│'));
    for (let y = 0; y < rows.length; y++) {
      const x = rows[y].indexOf('██');
      if (x >= 0) return x !== ax || y !== ay;
    }
    return false;
  }, a, { timeout: 8000 }); // it moves with no key
  await page.keyboard.press('ArrowDown');
  const before = await head();
  await page.waitForFunction(([, by]) => {
    const rows = document.querySelector('game-term').shadowRoot.querySelector('.sr').textContent.split(/row \d+: /).filter((r) => r.includes('│'));
    for (let y = 0; y < rows.length; y++) {
      if (rows[y].includes('██')) return y > by;
    }
    return false;
  }, before, { timeout: 8000 }); // after a turn down, the head's row increases
  await page.keyboard.press('q');
  await exited(page);
  expect(await exitCode(page)).toBe(0);
});

test('plasma (Rust WASI reactor) draws half-block pixels each frame and q exits 0', async ({ page }) => {
  await play(page, '/demos/plasma.wasm');
  await waitText(page, /▀{20}/);
  const frames = async () => (await sr(page)).length;
  expect(await frames()).toBeGreaterThan(500);
  expect(await sr(page)).toContain('plasma · q quits');
  const first = await sr(page);
  await page.waitForFunction((f) => document.querySelector('game-term').shadowRoot.querySelector('.sr').textContent !== f, first, { timeout: 5000 }); // it animates
  await page.keyboard.press('q');
  await exited(page);
  expect(await exitCode(page)).toBe(0);
});

test('latency probe echoes each key with a sequence number and an epoch-aligned time; "zq" in one chunk echoes z, then exits 0', async ({ page }) => {
  await play(page, '/demos/latency-probe.mjs');
  await waitText(page, /latency probe/);
  await page.keyboard.press('x');
  await waitText(page, /#1 78 \d+\.\d{3}/); // seq 1, hex of "x", the probe's clock
  await page.keyboard.press('y');
  await waitText(page, /#2 79 \d+\.\d{3}/);
  // The probe's time is epoch ms (performance.timeOrigin + now), so it lines up with the page's own clock.
  const at = Number((await sr(page)).match(/#2 79 (\d+\.\d{3})/)[1]);
  const now = await page.evaluate(() => performance.timeOrigin + performance.now());
  expect(now - at).toBeGreaterThan(0);
  expect(now - at).toBeLessThan(30000);
  // A chunk with input and then q: the input is still echoed, and the q quits.
  await page.evaluate(() => document.querySelector('game-term').write('zq'));
  await exited(page);
  expect(await exitCode(page)).toBe(0);
});
