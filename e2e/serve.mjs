// Static file server for the e2e specs: serves the repo root, nothing else. Zero deps.
// Run: node e2e/serve.mjs [port]   (default E2E_PORT or 4317)
//
// For the isolation spec it listens on three ports, three origins (E2E_PORTS in e2e/ports.mjs):
//   port      the page's origin
//   port + 1  "evil": an origin nothing may reach
//   port + 2  "other": the origin a spec lists in `net`
// and on every port:
//   /hit/<id>/<kind>        records the request (port, kind, cookie sent?, Origin) and answers ok with
//                           Access-Control-Allow-Origin: *; a WebSocket upgrade on it is recorded and accepted
//   /__hits/<id>            the recorded hits for <id>, as JSON
//   /redirect?to=<url>      302 to <url> (an open redirect, for the play.html spec)
//   /cdn/nitrocade@<v>/<p>  serves <p> as a version-ranged CDN would, without a redirect; each path is logged
//   /__cdn                  that log, as JSON
//   ?tpl=<text> on a .mjs   replaces the literal /*TPL*/null in it with <text> as a JS string
//   ?csp=<policy> on .html  serves it with that Content-Security-Policy (e2e/fallback.spec.mjs)
// With E2E_DIST=1 the entry (src/host/game-term.mjs) and /play.html redirect to the built dist/game-term.js and
// /dist/play.html, so every spec runs against the build (e2e/dist.mjs).

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || process.env.E2E_PORT || 4317);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};
const hits = new Map(); // id → [{port, kind, cookie, origin, ws}]
const cdn = [];

function record(id, entry) {
  if (!hits.has(id)) hits.set(id, []);
  hits.get(id).push(entry);
}

function handler(p) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const hit = /^\/hit\/([\w-]+)\/([\w.-]+)/.exec(url.pathname);
    if (hit) {
      record(hit[1], { port: p, kind: hit[2], cookie: !!req.headers.cookie, origin: req.headers.origin ?? null, method: req.method });
      res.writeHead(200, { 'content-type': hit[2].endsWith('.mjs') ? 'text/javascript' : 'text/plain', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
      res.end(hit[2].endsWith('.mjs') ? 'export default () => 0;' : 'ok');
      return;
    }
    const report = /^\/__hits\/([\w-]+)$/.exec(url.pathname);
    if (report) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(hits.get(report[1]) ?? []));
      return;
    }
    if (url.pathname === '/__cdn') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(cdn));
      return;
    }
    if (url.pathname === '/redirect' || url.pathname.endsWith('/redirect')) {
      res.writeHead(302, { location: url.searchParams.get('to') ?? '/', 'cache-control': 'no-store' }).end();
      return;
    }
    let pathname = decodeURIComponent(url.pathname);
    if (process.env.E2E_DIST) {
      if (pathname === '/play.html') {
        res.writeHead(302, { location: '/dist/play.html', 'cache-control': 'no-store' }).end();
        return;
      }
      // A redirect, not a rewrite: the module's own URL (import.meta.url) must be dist/, where its chunks are.
      if (/\/src\/host\/game-term\.mjs$/.test(pathname)) {
        res.writeHead(302, { location: pathname.replace(/\/src\/host\/game-term\.mjs$/, '/dist/game-term.js'), 'cache-control': 'no-store' }).end();
        return;
      }
    }
    const ranged = /^\/cdn\/nitrocade@[^/]+(\/.*)$/.exec(pathname);
    if (ranged) {
      cdn.push(pathname);
      pathname = ranged[1];
    }
    const file = join(root, normalize(pathname));
    if (!file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      let body = await readFile(file);
      const headers = { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' };
      if (extname(file) === '.html' && url.searchParams.has('csp')) headers['content-security-policy'] = url.searchParams.get('csp');
      if (extname(file) === '.mjs' && url.searchParams.has('tpl')) body = body.toString('utf8').replaceAll('/*TPL*/null', JSON.stringify(url.searchParams.get('tpl')));
      res.writeHead(200, headers);
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  };
}

// A WebSocket upgrade on /hit/<id>/<kind>: record it and complete the handshake (RFC 6455), then idle.
function upgrade(p) {
  return (req, socket) => {
    const hit = /^\/hit\/([\w-]+)\/([\w.-]+)/.exec(new URL(req.url, 'http://x').pathname);
    if (!hit) {
      socket.destroy();
      return;
    }
    record(hit[1], { port: p, kind: hit[2], cookie: !!req.headers.cookie, origin: req.headers.origin ?? null, ws: true });
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('error', () => {});
    setTimeout(() => socket.destroy(), 5000).unref();
  };
}

for (const p of [port, port + 1, port + 2]) {
  const server = createServer(handler(p));
  server.on('upgrade', upgrade(p));
  server.listen(p, '127.0.0.1', () => console.log(`e2e server on http://127.0.0.1:${p}`));
}
