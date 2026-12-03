// scripts/preview.mjs serves the preview page and dist/ and nothing else, on loopback.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./preview.mjs', import.meta.url));
const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

test('the preview builds dist/, serves preview/, dist/, demos/, and refuses everything else', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, [script, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((resolve, reject) => {
      child.on('exit', (c) => reject(new Error(`preview exited ${c}`)));
      child.stdout.on('data', (d) => /preview: http/.test(String(d)) && resolve());
    });
    const get = (p) => fetch(`http://127.0.0.1:${port}${p}`, { redirect: 'manual' });
    const page = await get('/preview/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /dist\/game-term\.js/);
    assert.equal((await get('/dist/game-term.js')).status, 200);
    assert.equal((await get('/dist/sandbox.html')).headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal((await get('/demos/plasma.wasm')).headers.get('content-type'), 'application/wasm');
    assert.equal((await get('/')).status, 302);
    for (const p of ['/package.json', '/src/host/element.mjs', '/.git/config', '/preview/../package.json', '/%2e%2e/package.json']) assert.equal((await get(p)).status, 404, p);
  } finally {
    child.kill();
  }
});
