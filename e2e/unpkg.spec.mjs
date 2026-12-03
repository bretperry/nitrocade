// The README's unpkg snippet, against a published version (docs/plans/game-term.md → Phase 8a): the `@1` range
// redirects to the exact version; the entry, chunks, term worker, and sandbox.html all come from that exact version;
// sandbox.html is served as text/html; the game starts. Needs a published package, so it runs only with
//   UNPKG_PKG=nitrocade@1 E2E_PORT=<free port> npx playwright test e2e/unpkg.spec.mjs
// (any name@range that has been published with dist/). Skipped otherwise: nothing is published yet.

import { test, expect } from '@playwright/test';

const PKG = process.env.UNPKG_PKG;
test.skip(!PKG, 'unmeasured: needs a published package (UNPKG_PKG=nitrocade@1)');

test('the @1 snippet loads the entry, chunks, term worker, and sandbox.html at the exact published version, sandbox.html as text/html', async ({ page, request }) => {
  const [name, range] = [PKG.slice(0, PKG.lastIndexOf('@')), PKG.slice(PKG.lastIndexOf('@') + 1)];
  // The range redirects to an exact version (302 from unpkg), and sandbox.html comes back as HTML.
  const hop = await request.get(`https://unpkg.com/${PKG}/dist/sandbox.html`, { maxRedirects: 0 });
  expect([301, 302]).toContain(hop.status());
  const exact = /@(\d+\.\d+\.\d+[^/]*)\//.exec(hop.headers().location ?? '')?.[1];
  expect(exact, `the redirect names an exact version: ${hop.headers().location}`).toBeTruthy();
  expect(range === exact || !/^\d+\.\d+\.\d+/.test(range)).toBe(true);
  const sandbox = await request.get(`https://unpkg.com/${name}@${exact}/dist/sandbox.html`);
  expect(sandbox.status()).toBe(200);
  expect(sandbox.headers()['content-type']).toMatch(/^text\/html/);

  const seen = [];
  page.on('response', (r) => { if (/unpkg\.com/.test(r.url())) seen.push({ url: r.url(), type: r.headers()['content-type'] ?? '' }); });
  await page.goto(`/e2e/fixtures/unpkg/index.html?pkg=${encodeURIComponent(PKG)}`);
  await page.waitForFunction(() => window.done, null, { timeout: 45000 });
  expect(await page.evaluate(() => window.done)).toEqual({ state: 'running', error: null });

  const at = (p) => seen.filter((s) => s.url.includes(p));
  for (const p of ['/dist/game-term.js', '/dist/sandbox.html', '/dist/term-worker.js', '/dist/runner/js.mjs']) expect(at(p).length, p).toBeGreaterThan(0);
  // Everything the entry loaded after itself is from the exact version, never the range.
  for (const p of ['/dist/sandbox.html', '/dist/term-worker.js', '/dist/runner/js.mjs']) {
    for (const s of at(p)) expect(s.url, p).toContain(`${name}@${exact}/`);
  }
  expect(at('/dist/sandbox.html').every((s) => /^text\/html/.test(s.type))).toBe(true);
});
