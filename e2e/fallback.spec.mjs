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

test('stop() detaches the run: the main-thread engine stops drawing frames', async ({ page }) => {
  await open(page, {
    csp: "worker-src 'none'",
    init: () => {
      window.__raf = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => {
        window.__raf++;
        return raf(f);
      };
    },
  });
  await settled(page);
  expect(await page.evaluate(() => document.querySelector('game-term').getAttribute('data-render'))).toBe('main');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__raf)).toBeGreaterThan(5); // it does run while playing
  await page.evaluate(() => document.querySelector('game-term').stop());
  await page.waitForTimeout(200);
  await page.evaluate(() => (window.__raf = 0));
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__raf)).toBeLessThanOrEqual(3);
});

test("an unrelated iframe blocked by the page CSP doesn't turn a working game into GT_CSP", async ({ page }) => {
  await open(page, { csp: "frame-src 'self'", attrs: { autoplay: 'click' } });
  await page.evaluate(() => {
    // blocked frames (data: is not 'self') keep appearing while the sandbox frame starts
    window.__spam = setInterval(() => {
      const f = document.createElement('iframe');
      f.src = 'data:text/html,blocked';
      document.body.append(f);
    }, 15);
    document.querySelector('game-term').start();
  });
  await settled(page);
  await page.evaluate(() => clearInterval(window.__spam));
  expect(await page.evaluate(() => document.querySelector('game-term').state)).toBe('running');
});

test('a src that is not a URL gives GT_BLOCKED_SRC on the error card, and the element stays alive', async ({ page }) => {
  for (const src of ['http://[', 'https://:80', 'http://256.256.256.256:99999999/x', 'javascript:alert(1)']) {
    await open(page, { attrs: { src, autoplay: 'click' } });
    expect(await page.evaluate(() => document.querySelector('game-term').state), src).toBe('idle');
    await page.mouse.click(300, 200); // a real click on the poster
    await settled(page);
    const e = await page.evaluate(() => ({ error: document.querySelector('game-term').error, card: document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden])')?.textContent }));
    expect(e.error.code, src).toBe('GT_BLOCKED_SRC');
    expect(e.card, src).toContain('Why:');
  }
});

test('huge cols and rows are clamped to the screen limits, so the element keeps a sane size', async ({ page }) => {
  await open(page, { attrs: { autoplay: 'click', rows: '999999' } });
  const tall = await page.evaluate(() => document.querySelector('game-term').getBoundingClientRect().height);
  expect(tall).toBeLessThanOrEqual((960 * 500 * 1.25) / (80 * 0.6) + 1); // 500 rows at most
  await open(page, { attrs: { autoplay: 'click', cols: '1000000000' } });
  const flat = await page.evaluate(() => document.querySelector('game-term').getBoundingClientRect().height);
  expect(flat).toBeGreaterThan(20);
  expect(await page.evaluate(() => document.querySelector('game-term').getBoundingClientRect().width)).toBeLessThanOrEqual(960);
});

test('no canvas context at all is GT_RENDER_FAILED, not a code with another meaning', async ({ page }) => {
  await open(page, {
    init: () => {
      delete HTMLCanvasElement.prototype.transferControlToOffscreen;
      HTMLCanvasElement.prototype.getContext = () => null;
    },
  });
  await settled(page);
  const e = await page.evaluate(() => document.querySelector('game-term').error);
  expect(e.code).toBe('GT_RENDER_FAILED');
});

test('flipping trusted during the load cannot run a program unsandboxed', async ({ page }) => {
  await page.route('**/js/keylog.mjs', async (r) => {
    await new Promise((x) => setTimeout(x, 600));
    await r.continue();
  });
  await open(page, { attrs: { autoplay: 'click' } });
  await page.evaluate(() => {
    const el = document.querySelector('game-term');
    el.start();
    setTimeout(() => (el.trusted = true), 200);
  });
  await page.waitForFunction(() => window.titles.some((t) => t.startsWith('origin ')), null, { timeout: 15000 });
  expect(await page.evaluate(() => window.titles[0])).toBe('origin null'); // started untrusted: still in the sandbox
});

test('control messages without this run\'s token, or from another run id, are ignored', async ({ page }) => {
  await open(page, {
    attrs: { autoplay: 'click' },
    init: () => {
      window.__chans = [];
      const Real = window.MessageChannel;
      window.MessageChannel = class extends Real {
        constructor() {
          super();
          window.__chans.push(this);
        }
      };
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, t) {
        if (m && m.token && !window.__token) window.__token = m.token; // a trusted run's init, read to build a valid message
        return post.call(this, m, t);
      };
    },
  });
  await page.evaluate(() => {
    const el = document.querySelector('game-term');
    el.trusted = true;
    return el.start();
  });
  await settled(page);
  expect(await page.evaluate(() => document.querySelector('game-term').state)).toBe('running');
  const forge = (data) => page.evaluate((d) => {
    const control = window.__chans[0].port1; // the host's end of the run's control port
    control.dispatchEvent(new MessageEvent('message', { data: d }));
    return document.querySelector('game-term').state;
  }, data);
  const token = await page.evaluate(() => window.__token);
  expect(token).toBeTruthy();
  expect(await forge({ t: 'exit', code: 9, runId: 1 })).toBe('running'); // no token
  expect(await forge({ t: 'exit', code: 9, runId: 1, token: 'guess' })).toBe('running'); // wrong token
  expect(await forge({ t: 'crash', error: { name: 'Error', message: 'x' }, runId: 1, token: 'guess' })).toBe('running');
  expect(await forge({ t: 'exit', code: 9, runId: 7, token })).toBe('running'); // right token, another run
  expect(await forge({ t: 'exit', code: 9, runId: 1, token })).toBe('exited'); // the real thing is taken
  expect(await page.evaluate(() => document.querySelector('game-term').exitCode)).toBe(9);
});
