// Renderer, end to end in each engine: the term-worker path (OffscreenCanvas) at DPR 1, 1.25,
// and 2 with no seams (pixel checks plus goldens), the main-thread fallback, WebGL context loss,
// the CRT theme, and what the engine offers a worker (rAF, OffscreenCanvas WebGL2).
// Goldens are made and checked on the Mac mini (Apple M2 Pro, macOS); text in them depends on the
// machine's fonts, so another machine class needs its own (--update-snapshots there).

import { test, expect } from '@playwright/test';

const FIXTURE = '/e2e/fixtures/render/index.html';
const DPRS = [1, 1.25, 2];

async function open(browser, dpr, query) {
  const context = await browser.newContext({ deviceScaleFactor: dpr, viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${FIXTURE}?${query}`);
  await page.waitForFunction(() => window.gt && (window.gt.errors.length > 0 || (window.gt.size && window.gt.frames >= 1)));
  const gt = await page.evaluate(() => ({ ...window.gt, send: undefined }));
  expect(errors).toEqual([]);
  expect(gt.errors).toEqual([]);
  await settle(page);
  return { context, page, gt };
}

// Two animation frames on the page, so the canvas's CSS size and last frame are on screen.
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const shoot = (page) => page.locator('canvas').screenshot({ scale: 'device', animations: 'disabled' });

// Decodes PNGs in the page and runs fn(images, arg) there; returns its result.
async function inPage(page, pngs, fn, arg) {
  return page.evaluate(async ({ b64s, src, arg }) => {
    const images = [];
    for (const b64 of b64s) {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      images.push({ w: c.width, h: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data });
    }
    // eslint-disable-next-line no-new-func
    return new Function('images', 'arg', `return (${src})(images, arg)`)(images, arg);
  }, { b64s: pngs.map((p) => p.toString('base64')), src: fn.toString(), arg });
}

// Seam checks on one screenshot of the seams scene. Returns failure strings ([] = clean).
function seamCheck([img], { cw, ch }) {
  const fails = [];
  const px = (x, y) => {
    const i = (y * img.w + x) * 4;
    return (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
  };
  // Every device-px row of a band is one color across the run: no gap, no blur, at cell joins.
  const hband = (row, c0, c1, name) => {
    const colors = new Set();
    for (let y = row * ch; y < (row + 1) * ch; y++) {
      const first = px(c0 * cw, y);
      colors.add(first);
      for (let x = c0 * cw; x < (c1 + 1) * cw; x++) {
        if (px(x, y) !== first) {
          fails.push(`${name}: row ${row}, device y ${y}: x ${x} differs from the run's start`);
          return colors;
        }
      }
    }
    return colors;
  };
  const vband = (col, r0, r1, name) => {
    const colors = new Set();
    for (let x = col * cw; x < (col + 1) * cw; x++) {
      const first = px(x, r0 * ch);
      colors.add(first);
      for (let y = r0 * ch; y < (r1 + 1) * ch; y++) {
        if (px(x, y) !== first) {
          fails.push(`${name}: column ${col}, device x ${x}: y ${y} differs from the run's start`);
          return colors;
        }
      }
    }
    return colors;
  };
  // Cells in a run are pixel-identical (braille dots repeat exactly).
  const same = (row, c0, c1, name) => {
    for (let c = c0 + 1; c <= c1; c++) {
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          if (px(c * cw + x, row * ch + y) !== px(c0 * cw + x, row * ch + y)) {
            fails.push(`${name}: cell ${c} differs from cell ${c0} at ${x},${y}`);
            return;
          }
        }
      }
    }
  };
  if (hband(0, 0, 31, '█').size !== 1) fails.push('█: the full-block row has more than one color');
  if (hband(1, 0, 31, '▀').size !== 2) fails.push('▀: expected exactly fg over bg');
  for (const [row, name] of [[2, '─'], [3, '═'], [4, '━']]) {
    if (hband(row, 0, 31, name).size < 2) fails.push(`${name}: no line drawn`);
  }
  hband(6, 0, 31, '▒');
  same(5, 0, 31, '⣿');
  vband(29, 7, 11, '║');
  vband(30, 7, 11, '│');
  if (vband(31, 7, 11, '█ column').size !== 1) fails.push('█ column: more than one color');
  if (px(0, 0) !== px(31 * cw, 7 * ch)) fails.push('█ row and █ column differ in color');
  return fails;
}

function diffCount([a, b]) {
  if (a.w !== b.w || a.h !== b.h) return `sizes differ: ${a.w}x${a.h} vs ${b.w}x${b.h}`;
  let n = 0;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) n++;
  return n;
}

test.describe('no seams', () => {
  for (const prefer of ['webgl2', 'canvas2d']) {
    for (const dpr of DPRS) {
      test(`${prefer} in a worker at DPR ${dpr}`, async ({ browser }) => {
        const { context, page, gt } = await open(browser, dpr, `scene=seams&prefer=${prefer}`);
        test.info().annotations.push({ type: 'renderer', description: `${gt.kind} · ${JSON.stringify(gt.info)}` });
        if (prefer === 'webgl2') expect(gt.kind, 'OffscreenCanvas WebGL2 in a worker').toBe('webgl2');
        expect(gt.worker).toBe(true);
        // Whole device-px cells and a canvas on whole CSS px: drawn 1:1.
        expect(Number.isInteger(gt.size.cellW) && Number.isInteger(gt.size.cellH)).toBe(true);
        expect(gt.size.cssWidth * dpr).toBe(gt.size.width);
        const shot = await shoot(page);
        const fails = await inPage(page, [shot], seamCheck, { cw: gt.size.cellW, ch: gt.size.cellH });
        expect(fails).toEqual([]);
        expect(shot).toMatchSnapshot(`seams-${prefer}-dpr${dpr}.png`);
        await context.close();
      });
    }
  }
});

test('control: the seam check fails when the canvas is resampled', async ({ browser }) => {
  const { context, page, gt } = await open(browser, 1.25, 'scene=seams&skew=7.3');
  const fails = await inPage(page, [await shoot(page)], seamCheck, { cw: gt.size.cellW, ch: gt.size.cellH });
  expect(fails.length).toBeGreaterThan(0);
  await context.close();
});

test('the main-thread fallback draws the same pixels as the worker', async ({ browser }) => {
  const w = await open(browser, 1, 'scene=seams');
  const m = await open(browser, 1, 'scene=seams&mode=main');
  expect(m.gt.worker).toBe(false);
  expect(m.gt.kind).toBe(w.gt.kind);
  const diff = await inPage(m.page, [await shoot(w.page), await shoot(m.page)], diffCount);
  expect(diff).toBe(0);
  await w.context.close();
  await m.context.close();
});

test('forced WebGL context loss redraws the same frame', async ({ browser }) => {
  const { context, page, gt } = await open(browser, 1, 'scene=seams');
  expect(gt.kind).toBe('webgl2');
  const before = await shoot(page);
  await page.evaluate(() => window.gt.send({ type: 'lose' }));
  await page.waitForFunction(() => window.gt.lost);
  await page.waitForFunction(() => window.gt.restored >= 1, null, { timeout: 10000 });
  await settle(page);
  const after = await shoot(page);
  expect(await inPage(page, [before, after], diffCount)).toBe(0);
  await context.close();
});

test('CRT theme: post-processed, corners clear', async ({ browser }) => {
  const { context, page, gt } = await open(browser, 1, 'scene=crt');
  expect(gt.kind).toBe('webgl2');
  const shot = await shoot(page);
  // The rounded glass leaves the corner pixel showing the page (#202020); the middle is drawn.
  const [corner, middle] = await inPage(page, [shot], ([img]) => {
    const at = (x, y) => [...img.data.slice((y * img.w + x) * 4, (y * img.w + x) * 4 + 3)];
    return [at(0, 0), at(img.w >> 1, img.h >> 1)];
  });
  expect(corner).toEqual([0x20, 0x20, 0x20]);
  expect(middle).not.toEqual([0x20, 0x20, 0x20]);
  expect(shot).toMatchSnapshot('crt-dpr1.png');
  await context.close();
});

test('a dedicated worker has rAF and OffscreenCanvas WebGL2', async ({ page, browserName }) => {
  await page.goto(FIXTURE.replace('index.html', 'blank.html'));
  const caps = await page.evaluate(async () => {
    const src = `
      const c = new OffscreenCanvas(4, 4);
      postMessage({
        raf: typeof requestAnimationFrame === 'function',
        offscreen: typeof OffscreenCanvas === 'function',
        webgl2: !!c.getContext('webgl2'),
        twoD: !!new OffscreenCanvas(4, 4).getContext('2d'),
      });`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    const r = await new Promise((res, rej) => { w.onmessage = (e) => res(e.data); w.onerror = (e) => rej(new Error(e.message)); });
    w.terminate();
    return { ...r, transfer: typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function', ua: navigator.userAgent };
  });
  test.info().annotations.push({ type: `caps ${browserName}`, description: JSON.stringify(caps) });
  expect(caps).toMatchObject({ raf: true, offscreen: true, webgl2: true, twoD: true, transfer: true });
});
