// <game-term> under a hostile or limited page, in each engine: a page CSP that blocks workers (rendering
// falls back to the main thread, the program still runs), one that blocks frames (the program can't run:
// GT_CSP naming the directive), a sandbox that never comes up, and a browser with no OffscreenCanvas.

import { test, expect } from '@playwright/test';
import { SANDBOX_READY_MS } from '../src/knobs.mjs';

const PAGE = '/e2e/fixtures/host/index.html';

async function open(page, { csp, attrs = {}, init } = {}) {
  if (init) await page.addInitScript(init);
  const q = encodeURIComponent(JSON.stringify({ src: '../js/keylog.mjs', autoplay: 'now', cols: '80', rows: '24', ...attrs }));
  await page.goto(`${PAGE}?attrs=${q}${csp ? `&csp=${encodeURIComponent(csp)}` : ''}`);
  await page.waitForFunction(() => window.ready);
}
const settled = (page) => page.waitForFunction(() => ['running', 'error', 'exited'].includes(document.querySelector('game-term').state), null, { timeout: 20000 });
const rowsText = async (page) => {
  await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('button[aria-pressed]').click());
  await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.sr').textContent.includes('keylog ready'), null, { timeout: 8000 });
};

test("page CSP worker-src 'none': the program still plays, rendering on the main thread", async ({ page }) => {
  await open(page, { csp: "worker-src 'none'" });
  await settled(page);
  expect(await page.evaluate(() => document.querySelector('game-term').state)).toBe('running');
  expect(await page.evaluate(() => document.querySelector('game-term').getAttribute('data-render'))).toBe('main');
  await rowsText(page); // the program's first screen reached the main-thread screen
  expect(await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.box').classList.contains('has-frame'))).toBe(true);
  // and keys still reach the program
  await page.locator('game-term').click({ position: { x: 100, y: 100 } });
  await page.keyboard.press('z');
  await page.waitForFunction(() => (window.titles.at(-1) ?? '').includes('z'));
});

test("page CSP frame-src 'none': GT_CSP naming frame-src, on the Error card", async ({ page }) => {
  await open(page, { csp: "frame-src 'none'" });
  await settled(page);
  const e = await page.evaluate(() => {
    const el = document.querySelector('game-term');
    return { state: el.state, error: el.error, card: el.shadowRoot.querySelector('.panel:not([hidden])')?.textContent };
  });
  expect(e.state).toBe('error');
  expect(e.error.code).toBe('GT_CSP');
  expect(e.error.why).toContain('frame-src');
  expect(e.error.fix).toContain('frame-src');
  expect(e.card).toContain('frame-src');
});

test("a trusted program under worker-src 'none' is GT_CSP (it never falls back to the main thread)", async ({ page }) => {
  await open(page, { csp: "worker-src 'none'", attrs: { autoplay: 'click' } });
  await page.evaluate(() => {
    const el = document.querySelector('game-term');
    el.trusted = true;
    return el.start();
  });
  await settled(page);
  const e = await page.evaluate(() => document.querySelector('game-term').error);
  expect(e.code).toBe('GT_CSP');
  expect(e.fix).toContain('worker-src');
});

test('a sandbox that never says ready is GT_LOAD_FAILED with its own why, after SANDBOX_READY_MS', async ({ page }) => {
  test.setTimeout(30000);
  await page.route('**/src/host/sandbox.html', (r) => r.fulfill({ status: 200, contentType: 'text/plain', body: 'not html' }));
  await open(page);
  const t0 = Date.now();
  await settled(page);
  const e = await page.evaluate(() => document.querySelector('game-term').error);
  expect(e.code).toBe('GT_LOAD_FAILED');
  expect(e.why).toContain("sandbox page didn't start");
  expect(e.fix).toContain('sandbox.html as text/html');
  expect(Date.now() - t0).toBeGreaterThanOrEqual(SANDBOX_READY_MS - 500);
});

test('no OffscreenCanvas: the main-thread renderer plays', async ({ page }) => {
  await open(page, { init: () => { delete HTMLCanvasElement.prototype.transferControlToOffscreen; } });
  await settled(page);
  expect(await page.evaluate(() => document.querySelector('game-term').getAttribute('data-render'))).toBe('main');
  await rowsText(page);
});

test('a trusted attribute is ignored; only the script property sets it', async ({ page }) => {
  await open(page, { attrs: { autoplay: 'click', trusted: '' } });
  expect(await page.evaluate(() => document.querySelector('game-term').trusted)).toBe(false);
  expect(await page.evaluate(() => { const e = document.querySelector('game-term'); e.trusted = 'yes'; return e.trusted; })).toBe(false);
});

test('an untrusted program runs in an opaque origin; a trusted same-origin one runs on the page origin', async ({ page }) => {
  await open(page, { attrs: { autoplay: 'click' } });
  await page.evaluate(() => document.querySelector('game-term').start());
  await page.waitForFunction(() => window.titles.some((t) => t.startsWith('origin ')));
  expect(await page.evaluate(() => window.titles[0])).toBe('origin null');
  await open(page, { attrs: { autoplay: 'click' } });
  await page.evaluate(() => {
    const el = document.querySelector('game-term');
    el.trusted = true;
    return el.start();
  });
  await page.waitForFunction(() => window.titles.some((t) => t.startsWith('origin ')));
  expect(await page.evaluate(() => window.titles[0] === `origin ${location.origin}`)).toBe(true);
});
