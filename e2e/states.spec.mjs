// Every state of <game-term> at 360, 768, and 1440 px wide, screenshotted for the review against the
// approved mockups (docs/mockups/game-term/index.html in the plan repo). The shots are attached to
// the report (test-results/); the assertions check the copy each mockup card shows.

import { test, expect } from '@playwright/test';

const PAGE = '/e2e/fixtures/host/index.html';
const WIDTHS = [360, 768, 1440];

async function open(page, attrs, setup) {
  if (setup) await setup(page);
  const q = encodeURIComponent(JSON.stringify({ cols: '80', rows: '24', ...attrs }));
  await page.goto(`${PAGE}?attrs=${q}`);
  await page.waitForFunction(() => window.ready);
}
const state = (page, s) => page.waitForFunction((x) => document.querySelector('game-term').state === x, s, { timeout: 15000 });
const card = (page) => page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden]), .gate:not([hidden])')?.textContent ?? '');
// GT_SHOTS=<dir> keeps the screenshots as files (the review beside the mockups); the report gets them too.
const shot = async (page, testInfo, name) => {
  const dir = process.env.GT_SHOTS;
  const path = dir ? `${dir}/${name}-${testInfo.project.name}.png` : undefined;
  await testInfo.attach(name, { body: await page.locator('game-term').screenshot({ path }), contentType: 'image/png' });
};

const fsStub = () => {
  let fs = null;
  Object.defineProperty(document, 'fullscreenElement', { get: () => fs, configurable: true });
  Element.prototype.requestFullscreen = function () {
    fs = this;
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  };
};

for (const width of WIDTHS) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('idle poster, then loading, running focused, running blurred, exited', async ({ page }, testInfo) => {
      await page.route('**/js/keylog.mjs', async (r) => {
        await new Promise((x) => setTimeout(x, 700));
        await r.continue();
      });
      await open(page, { src: '../js/keylog.mjs', title: 'snake', autoplay: 'click', fit: 'contain' });
      expect(await card(page)).toContain('Click or press Enter to play');
      expect(await card(page)).toContain('snake');
      await shot(page, testInfo, `1-idle-${width}`);
      await page.evaluate(() => {
        document.querySelector('game-term').start();
      });
      await state(page, 'loading');
      await shot(page, testInfo, `2-loading-${width}`);
      await state(page, 'running');
      await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.box').classList.contains('has-frame'));
      await shot(page, testInfo, `4-running-blurred-${width}`);
      await page.waitForTimeout(300);
      if (width >= 768) {
        await page.locator('game-term').click({ position: { x: 100, y: 100 } });
        await shot(page, testInfo, `3-running-focused-${width}`);
        await page.keyboard.press('q');
        await state(page, 'exited');
        expect(await card(page)).toContain('exited (code 0)');
        await shot(page, testInfo, `5-exited-${width}`);
      }
    });

    test('load error, CORS, crash, no src, CRT', async ({ page }, testInfo) => {
      await open(page, { src: '../js/missing.mjs', title: 'snake', autoplay: 'now' });
      await state(page, 'error');
      expect(await card(page)).toContain("Couldn't load missing.mjs");
      expect(await card(page)).toContain('Why: the server answered 404.');
      expect(await card(page)).toContain('Fix: check the src URL.');
      await shot(page, testInfo, `6-404-${width}`);

      await page.route('**/cors.mjs', (r) => r.abort());
      await page.evaluate(() => document.querySelector('game-term').setAttribute('src', '../js/cors.mjs'));
      await page.evaluate(() => document.querySelector('game-term').start());
      await state(page, 'error');
      expect(await page.evaluate(() => document.querySelector('game-term').error.code)).toBe('GT_CORS');
      await shot(page, testInfo, `7-cors-${width}`);

      await page.evaluate(() => document.querySelector('game-term').setAttribute('src', '../js/cases.mjs'));
      await page.evaluate(() => document.querySelector('game-term').setAttribute('args', '["crash"]'));
      await page.evaluate(() => document.querySelector('game-term').start());
      await page.waitForFunction(() => document.querySelector('game-term').error?.code === 'GT_CRASHED', null, { timeout: 15000 });
      expect(await card(page)).toContain('cases.mjs crashed');
      expect(await card(page)).toContain('TypeError: bad thing');
      await shot(page, testInfo, `8-crashed-${width}`);
    });

    test('no src and the CRT theme', async ({ page }, testInfo) => {
      await open(page, {});
      expect(await card(page)).toContain('No game set.');
      expect(await card(page)).toContain('Add src="game.mjs" to <game-term>.');
      await shot(page, testInfo, `9-nosrc-${width}`);
      await page.goto(`${PAGE}?attrs=${encodeURIComponent(JSON.stringify({ src: '../js/keylog.mjs', autoplay: 'now', cols: '80', rows: '24', theme: 'crt' }))}`);
      await state(page, 'running');
      await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.box').classList.contains('has-frame'));
      await page.waitForTimeout(300);
      await shot(page, testInfo, `10-crt-${width}`);
    });

    test('too small, with fullscreen and with Expand', async ({ page }, testInfo) => {
      test.skip(width > 360, 'a narrow box is the case');
      await open(page, { src: '../js/keylog.mjs', autoplay: 'now', cols: '200', rows: '60' });
      await state(page, 'running');
      await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden])')?.textContent.includes('Too small'), null, { timeout: 8000 });
      expect(await card(page)).toContain('Too small to play here');
      expect(await card(page)).toContain('Play fullscreen');
      await shot(page, testInfo, `14-toosmall-${width}`);
    });

    test('mockups 12 and 13: fullscreen with Keyboard Lock, and without', async ({ page }, testInfo) => {
      test.skip(width < 768, 'fullscreen is the wide case');
      for (const [name, lock] of [['12-fullscreen-lock', true], ['13-fullscreen-nolock', false]]) {
        await page.addInitScript(fsStub);
        await page.addInitScript((l) => {
          Object.defineProperty(navigator, 'keyboard', { value: l ? { lock: async () => {}, unlock() {} } : undefined, configurable: true });
        }, lock);
        await open(page, { src: '../js/keylog.mjs', autoplay: 'now', title: 'snake' });
        await state(page, 'running');
        await page.locator('game-term').click({ position: { x: 100, y: 100 } });
        await page.evaluate(() => document.querySelector('game-term').fullscreen());
        await page.waitForFunction(() => !document.querySelector('game-term').shadowRoot.querySelector('.hint').hidden);
        const hint = await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.hint').textContent);
        expect(hint).toBe(lock ? 'Hold Esc to exit fullscreen' : "Esc exits fullscreen · games can't use Esc here");
        await shot(page, testInfo, `${name}-${width}`);
      }
    });

    test('mockup 16: screen reader mode', async ({ page }, testInfo) => {
      await open(page, { src: '../js/keylog.mjs', autoplay: 'now', title: 'snake' });
      await state(page, 'running');
      await page.locator('game-term').click({ position: { x: 100, y: 100 } });
      await page.mouse.move(100, 100);
      const b = await page.evaluate(() => {
        const r = document.querySelector('game-term').shadowRoot.querySelector('button[aria-pressed]').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(b.x, b.y);
      await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.sr').textContent.includes('row 1: keylog ready'));
      expect(await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.sr').getAttribute('aria-live'))).toBe('off');
      await shot(page, testInfo, `16-sr-mode-${width}`);
    });

    test('mockup 15: the narrow page: poster, Too small with Expand, expanded portrait', async ({ page }, testInfo) => {
      test.skip(width !== 360, 'the phone case');
      await page.addInitScript(() => {
        delete Element.prototype.requestFullscreen;
        Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
      });
      await open(page, { src: '../js/keylog.mjs', autoplay: 'click', title: 'snake' });
      await shot(page, testInfo, `15a-poster-${width}`);
      await page.mouse.click(180, 200);
      await state(page, 'running');
      await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden])')?.textContent.includes('Expand'));
      await shot(page, testInfo, `15b-toosmall-expand-${width}`);
      const b = await page.evaluate(() => {
        const r = document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden]) button').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(b.x, b.y);
      await page.waitForFunction(() => document.querySelector('game-term').hasAttribute('data-expanded'));
      await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.hint').textContent === 'Turn sideways for a bigger screen');
      await page.waitForTimeout(300);
      await page.screenshot({ path: process.env.GT_SHOTS ? `${process.env.GT_SHOTS}/15c-expanded-portrait-${width}-${testInfo.project.name}.png` : undefined });
    });
  });
}
