// Renderer, end to end in each engine: the term-worker path (OffscreenCanvas) at DPR 1, 1.25,
// and 2 with no seams (pixel checks plus goldens), text cells (attributes, underline styles,
// colors, wide, emoji, combining, every cursor shape), WebGL2 vs Canvas2D parity, DPR change and
// resize, the main-thread fallback, WebGL context loss and shader failure, atlas size at big
// cells, the CRT theme in both renderers, and what the engine offers a worker.
// Goldens are made and checked on Apple-silicon macOS (generated on a MacBook M3 for this suite);
// text in them depends on the machine's fonts, so another machine class needs its own
// (--update-snapshots there).

import { writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const FIXTURE = '/e2e/fixtures/render/index.html';
const DPRS = [1, 1.25, 2];

async function open(browser, dpr, query) {
  const context = await browser.newContext({ deviceScaleFactor: dpr, viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${FIXTURE}?${query}`);
  // settled: the worker's font measured monospace (Firefox can start on a fallback).
  await page.waitForFunction(() => window.gt && (window.gt.errors.length > 0 || (window.gt.size && window.gt.frames >= 1 && window.gt.settled)));
  const gt = await page.evaluate(() => ({ ...window.gt, send: undefined }));
  expect(errors).toEqual([]);
  expect(gt.errors).toEqual([]);
  await settle(page);
  return { context, page, gt };
}

// Two animation frames on the page, so the canvas's CSS size and last frame are on screen.
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const shoot = (page) => page.locator('canvas').screenshot({ scale: 'device', animations: 'disabled' });

// Sends a fixture command and waits for the frame (and size, for a resize) it causes.
async function act(page, msg) {
  const before = await page.evaluate(() => ({ f: window.gt.frames, s: window.gt.sizes }));
  await page.evaluate((m) => window.gt.send(m), msg);
  await page.waitForFunction(
    ({ f, s, resize }) => window.gt.errors.length > 0 || (window.gt.frames > f && (!resize || window.gt.sizes > s)),
    { ...before, resize: msg.type === 'resize' },
  );
  expect(await page.evaluate(() => window.gt.errors)).toEqual([]);
  await settle(page);
  return page.evaluate(() => ({ ...window.gt, send: undefined }));
}

// Cursor looks, in order, each with the commands that reach it from the one before (steady styles,
// so blink can't change a screenshot).
const CURSORS = [
  ['block', []],
  ['underline', [{ type: 'write', data: '\x1b[4 q' }]],
  ['bar', [{ type: 'write', data: '\x1b[6 q' }]],
  ['hollow', [{ type: 'write', data: '\x1b[2 q' }, { type: 'focus', on: false }]],
];

// Pixels of two same-size images that differ by more than tol in any channel, as a fraction.
function diffFraction([a, b], tol) {
  if (a.w !== b.w || a.h !== b.h) return `sizes differ: ${a.w}x${a.h} vs ${b.w}x${b.h}`;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(a.data[i] - b.data[i]) > tol || Math.abs(a.data[i + 1] - b.data[i + 1]) > tol || Math.abs(a.data[i + 2] - b.data[i + 2]) > tol) n++;
  }
  return n / (a.w * a.h);
}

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

test.describe('text cells and cursors', () => {
  for (const prefer of ['webgl2', 'canvas2d']) {
    for (const dpr of [1, 2]) {
      test(`${prefer} at DPR ${dpr}`, async ({ browser }) => {
        const { context, page, gt } = await open(browser, dpr, `scene=cells&prefer=${prefer}`);
        expect(gt.kind).toBe(prefer);
        for (const [name, steps] of CURSORS) {
          for (const m of steps) await act(page, m);
          expect(await shoot(page)).toMatchSnapshot(`cells-${prefer}-dpr${dpr}-${name}.png`);
          if (dpr !== 1) break; // every cursor shape at DPR 1; the block at DPR 2
        }
        await context.close();
      });
    }
  }
});

// WebGL2 and Canvas2D draw the same scenes alike. Shapes, colors, lines, and cursors are exact;
// text antialiasing differs (the atlas rasterizes white on transparent, then blends; fillText
// blends the real color), so up to 3% of pixels may differ by more than 24 per channel. Measured
// on a MacBook M3: shapes ≤ 0.03%, text cells ≤ 2.7% (Firefox and WebKit at DPR 1 the most).
const PARITY_TOL = 24;
const PARITY_MAX_FRACTION = 0.03;
test.describe('WebGL2 and Canvas2D agree', () => {
  for (const dpr of [1, 2]) {
    for (const [scene, cursor] of [['seams', null], ['cells', 'block'], ['cells', 'hollow']]) {
      test(`${scene}${cursor ? ` (${cursor} cursor)` : ''} at DPR ${dpr}`, async ({ browser }) => {
        const shots = [];
        for (const prefer of ['webgl2', 'canvas2d']) {
          const { context, page, gt } = await open(browser, dpr, `scene=${scene}&prefer=${prefer}`);
          expect(gt.kind).toBe(prefer);
          if (cursor === 'hollow') await act(page, { type: 'focus', on: false });
          shots.push({ context, page, png: await shoot(page) });
        }
        const exact = await inPage(shots[0].page, shots.map((s) => s.png), diffFraction, 0);
        const fraction = await inPage(shots[0].page, shots.map((s) => s.png), diffFraction, PARITY_TOL);
        const line = `parity ${test.info().project.name} ${scene}/${cursor} dpr ${dpr}: differ at all ${(exact * 100).toFixed(2)}%, by > ${PARITY_TOL}: ${(fraction * 100).toFixed(2)}%`;
        test.info().annotations.push({ type: 'parity', description: line });
        console.log(line);
        expect(fraction).toBeLessThanOrEqual(PARITY_MAX_FRACTION);
        if (scene === 'seams') expect(fraction).toBeLessThanOrEqual(0.005); // mostly geometry
        for (const s of shots) await s.context.close();
      });
    }
  }
});

test('emoji: color and gray emoji keep their own colors, alike in both renderers', async ({ browser, browserName }) => {
  test.skip(browserName === 'firefox', "Playwright's Firefox draws emoji in a worker late or not at all (tofu, then blank)");
  const shots = [];
  for (const prefer of ['webgl2', 'canvas2d']) {
    const { context, page, gt } = await open(browser, 2, `scene=emoji&prefer=${prefer}`);
    expect(gt.kind).toBe(prefer);
    const png = await shoot(page);
    expect(png).toMatchSnapshot(`emoji-${prefer}-dpr2.png`);
    shots.push({ context, page, png });
  }
  const fraction = await inPage(shots[0].page, shots.map((s) => s.png), diffFraction, PARITY_TOL);
  console.log(`parity ${browserName} emoji dpr 2: by > ${PARITY_TOL}: ${(fraction * 100).toFixed(2)}%`);
  expect(fraction).toBeLessThanOrEqual(PARITY_MAX_FRACTION);
  for (const s of shots) await s.context.close();
});

test.describe('DPR change and resize', () => {
  for (const prefer of ['webgl2', 'canvas2d']) {
    test(`${prefer}: moving from DPR 1 to 2 redraws as a fresh DPR 2 renderer`, async ({ browser }) => {
      const fresh = await open(browser, 2, `scene=cells&prefer=${prefer}`);
      const moved = await open(browser, 2, `scene=cells&prefer=${prefer}&dpr=1`);
      expect(moved.gt.size.cssWidth).toBe(moved.gt.size.width); // drawn at DPR 1 first
      const after = await act(moved.page, { type: 'resize', dpr: 2 });
      expect(after.size).toEqual(fresh.gt.size);
      const a = await shoot(fresh.page);
      const b = await shoot(moved.page);
      const diff = await inPage(moved.page, [a, b], diffFraction, 0);
      if (diff !== 0) {
        writeFileSync(test.info().outputPath('fresh.png'), a);
        writeFileSync(test.info().outputPath('moved.png'), b);
      }
      expect(diff).toBe(0);
      await fresh.context.close();
      await moved.context.close();
    });

    test(`${prefer}: a grid resize keeps cells seamless`, async ({ browser }) => {
      const { context, page } = await open(browser, 1.25, `scene=seams&prefer=${prefer}`);
      const gt = await act(page, { type: 'resize', cols: 40, rows: 14 });
      expect(gt.size.cssWidth * 1.25).toBe(gt.size.width);
      const shot = await shoot(page);
      expect(await inPage(page, [shot], seamCheck, { cw: gt.size.cellW, ch: gt.size.cellH })).toEqual([]);
      expect(shot).toMatchSnapshot(`seams-resized-${prefer}-dpr1-25.png`);
      await context.close();
    });
  }
});

test('big cells: the atlas stays capped and a full redraw never resets it', async ({ browser }) => {
  // 64 px at DPR 2: before the cap this asked for an 8192² atlas.
  const { context, page, gt } = await open(browser, 2, 'scene=perf&cols=40&rows=12&fontPx=64');
  expect(gt.kind).toBe('webgl2');
  await page.evaluate(() => window.gt.send({ type: 'thrash', frames: 30 }));
  await page.waitForFunction(() => window.gt.thrash || window.gt.errors.length > 0);
  const t = await page.evaluate(() => window.gt.thrash);
  test.info().annotations.push({ type: 'atlas', description: JSON.stringify(t) });
  expect(t.atlasSize).toBeLessThanOrEqual(4096);
  expect(t.gen1).toBe(t.gen0);
  await context.close();
});

test('a shader that fails the probe falls back to Canvas2D on the same canvas', async ({ browser }) => {
  const { context, page, gt } = await open(browser, 1, 'scene=seams&breakShaders=1');
  expect(gt.kind).toBe('canvas2d');
  const fails = await inPage(page, [await shoot(page)], seamCheck, { cw: gt.size.cellW, ch: gt.size.cellH });
  expect(fails).toEqual([]);
  await context.close();
});

test('destroy leaves the canvas with a live context', async ({ browser }) => {
  const { context, page, gt } = await open(browser, 1, 'scene=seams');
  expect(gt.kind).toBe('webgl2');
  await page.evaluate(() => window.gt.send({ type: 'destroy' }));
  await page.waitForFunction(() => window.gt.destroyed || window.gt.errors.length > 0);
  expect(await page.evaluate(() => window.gt.destroyed)).toEqual({ type: 'destroyed', lost: false });
  await context.close();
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

// Canvas2D's CRT is partial by ruling (scanlines, vignette, glass, flicker; no curvature or glow).
for (const [prefer, golden] of [['webgl2', 'crt-dpr1.png'], ['canvas2d', 'crt-canvas2d-dpr1.png']]) {
  test(`CRT theme (${prefer}): post-processed, corners clear`, async ({ browser }) => {
    const { context, page, gt } = await open(browser, 1, `scene=crt&prefer=${prefer}`);
    expect(gt.kind).toBe(prefer);
    const shot = await shoot(page);
    // The rounded glass leaves the corner pixel showing the page (#202020); the middle is drawn.
    const [corner, middle] = await inPage(page, [shot], ([img]) => {
      const at = (x, y) => [...img.data.slice((y * img.w + x) * 4, (y * img.w + x) * 4 + 3)];
      return [at(0, 0), at(img.w >> 1, img.h >> 1)];
    });
    expect(corner).toEqual([0x20, 0x20, 0x20]);
    expect(middle).not.toEqual([0x20, 0x20, 0x20]);
    expect(shot).toMatchSnapshot(golden);
    await context.close();
  });
}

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
