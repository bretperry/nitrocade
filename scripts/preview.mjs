// Builds dist/, then serves preview/, dist/, and demos/ on 127.0.0.1 so the owner can open the preview page
// (docs/plans/game-term.md → Phase 8a). Nothing else is served; nothing leaves the machine. Zero deps.
// Usage: node scripts/preview.mjs [--port 4400] [--no-build]    (PORT also sets the port)
//   then open http://127.0.0.1:<port>/preview/

import { createServer } from 'node:http';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFiles } from './build.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVED = ['preview', 'dist', 'demos'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png',
};

const args = process.argv.slice(2);
const at = args.indexOf('--port');
const port = Number(at >= 0 ? args[at + 1] : process.env.PORT || 4400);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('preview: bad port\n  why: --port wants a whole number from 1 to 65535.\n  fix: node scripts/preview.mjs --port 4400');
  process.exit(2);
}

if (!args.includes('--no-build')) {
  for (const [rel, text] of buildFiles()) {
    const path = join(ROOT, 'dist', rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
  }
  console.log('built dist/');
}

const server = createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname === '/') {
    res.writeHead(302, { location: '/preview/' }).end();
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = normalize(join(ROOT, pathname));
  if (!SERVED.some((d) => file.startsWith(join(ROOT, d) + sep))) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return;
  }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  }
});
server.on('error', (err) => {
  console.error(`preview: ${err.message}\n  why: ${err.code === 'EADDRINUSE' ? `port ${port} is taken` : 'the server did not start'}.\n  fix: node scripts/preview.mjs --port ${port + 1}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => console.log(`preview: http://127.0.0.1:${port}/preview/   (ctrl-c stops it)`));
