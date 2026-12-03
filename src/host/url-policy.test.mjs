import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allowedBy, checkPlaySrc, exactBase, parseAllow, parseArgs, parseNet, resolveSrc, sameOrigin } from './url-policy.mjs';
import { fileName, loadProgram } from './loader.mjs';
import { bootstrap } from './sandbox.mjs';
import { VERSION } from './version.mjs';
import { NET_MAX } from '../knobs.mjs';

const base = 'https://site.example/games/index.html';
const blocked = (f) => assert.throws(f, (e) => e.code === 'GT_BLOCKED_SRC');

test('http and https resolve against the base; everything else is blocked', () => {
  assert.equal(resolveSrc('snake.mjs', base), 'https://site.example/games/snake.mjs');
  assert.equal(resolveSrc('/x.wasm', base), 'https://site.example/x.wasm');
  for (const bad of ['javascript:alert(1)', 'data:text/javascript,1', 'blob:https://site.example/1', 'file:///etc/passwd', 'ftp://x/y',
    ' javascript:alert(1)', 'java\nscript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:,x', 'about:blank']) {
    blocked(() => resolveSrc(bad, base));
  }
});

test('trusted needs the page origin', () => {
  const o = { trusted: true, pageOrigin: 'https://site.example' };
  assert.equal(resolveSrc('snake.mjs', base, o), 'https://site.example/games/snake.mjs');
  blocked(() => resolveSrc('https://evil.example/a.mjs', base, o));
  blocked(() => resolveSrc('//evil.example/a.mjs', base, o));
  blocked(() => resolveSrc('\\\\evil.example/a.mjs', base, o));
  blocked(() => resolveSrc('https://site.example@evil.example/a.mjs', base, o));
  blocked(() => resolveSrc('http://site.example/a.mjs', base, o)); // another scheme is another origin
  assert.equal(resolveSrc('https://evil.example/a.mjs', base), 'https://evil.example/a.mjs');
});

test('sameOrigin compares origins and rejects junk', () => {
  assert.equal(sameOrigin('https://a/x', 'https://a/y'), true);
  assert.equal(sameOrigin('https://a/x', 'https://b/x'), false);
  assert.equal(sameOrigin('nope', 'https://b/x'), false);
});

test('net: origins only, verbatim', () => {
  assert.deepEqual(parseNet(null), []);
  assert.deepEqual(parseNet(''), []);
  assert.deepEqual(parseNet('https://api.example.com wss://play.example.com:8443  http://localhost:8003 http://127.0.0.1:4319 https://[::1]:8443 https://xn--4ca.example'), [
    'https://api.example.com', 'wss://play.example.com:8443', 'http://localhost:8003', 'http://127.0.0.1:4319', 'https://[::1]:8443', 'https://xn--4ca.example',
  ]);
  for (const bad of ['https://a.example/path', "https://a.example; script-src *", '*', 'a.example', 'data:', "'self'", 'https://a.example/', 'ftp://a.example', 'https://A.example',
    // WHATWG URL accepts these hosts and new URL(t).origin === t, so only a host grammar keeps them out of the CSP.
    'https://a;', 'https://a;script-src', 'https://a,b', 'https://*.a', "https://a'b", 'https://a.example;worker-src', 'https://a b',
    "'none'", "'unsafe-inline'", 'blob:', 'https:', 'https://', 'https://u@a.example', 'https://a.example:99999', 'https://a.example:0x50']) {
    assert.throws(() => parseNet(bad), (e) => e.code === 'GT_BAD_PROGRAM', bad);
  }
});

test('net: at most NET_MAX origins (the jail refuses more), else GT_BAD_PROGRAM, not a crash', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `https://h${i}.example`).join(' ');
  assert.equal(parseNet(many(NET_MAX)).length, NET_MAX);
  assert.throws(() => parseNet(many(NET_MAX + 1)), (e) => e.code === 'GT_BAD_PROGRAM' && new RegExp(`${NET_MAX}`).test(e.why));
  // the jail's own cap is the same number
  assert.match(String(bootstrap), new RegExp(`NET_MAX = ${NET_MAX};`));
});

test('fileName drops controls and bidi marks, so a src can\'t reorder the text around it', () => {
  const BIDI = ['‮', '‪', '‭', '‎', '‏', '؜', '⁦', '⁧', '⁨', '⁩', '\u0007', '\u009b'];
  for (const c of BIDI) {
    const name = fileName(`https://a.example/x${encodeURIComponent(c)}gpj.mjs`);
    assert.equal(name, 'xgpj.mjs', JSON.stringify(c));
  }
  // and the play.html message that names it
  assert.throws(() => checkPlaySrc('https://evil.example/a%E2%80%AEgpj.wasm', PLAY, parseAllow('', PLAY)), (e) => !/[‪-‮⁦-⁩‎‏؜]/.test(e.message));
});

test('args: a JSON string array', () => {
  assert.deepEqual(parseArgs(null), []);
  assert.deepEqual(parseArgs('["--fast","x"]'), ['--fast', 'x']);
  for (const bad of ['--fast', '{"a":1}', '[1]', '[', '"x"']) assert.throws(() => parseArgs(bad), (e) => e.code === 'GT_BAD_PROGRAM');
});

// ---- play.html allowlist ----------------------------------------------------------------------

const PLAY = 'https://you.github.io/games/play.html';

test('play allowlist: absent or empty means this page origin, the whole origin', () => {
  for (const v of [null, undefined, '', '   ']) {
    const p = parseAllow(v, PLAY);
    assert.deepEqual(p.entries, [{ origin: 'https://you.github.io', prefix: '/' }]);
    assert.equal(p.bad, null);
  }
});

test('play allowlist: exact origins and optional path prefixes ending in /', () => {
  const p = parseAllow('https://cdn.example/games/v1/ http://127.0.0.1:4317', PLAY);
  assert.deepEqual(p.entries, [{ origin: 'https://cdn.example', prefix: '/games/v1/' }, { origin: 'http://127.0.0.1:4317', prefix: '/' }]);
  assert.equal(allowedBy(p, 'https://cdn.example/games/v1/snake.mjs'), true);
  assert.equal(allowedBy(p, 'https://cdn.example/games/v1/sub/x.mjs'), true);
  assert.equal(allowedBy(p, 'https://cdn.example/games/v1'), false);
  assert.equal(allowedBy(p, 'https://cdn.example/games/v10/x.mjs'), false);
  assert.equal(allowedBy(p, 'https://cdn.example/other.mjs'), false);
  assert.equal(allowedBy(p, 'https://sub.cdn.example/games/v1/x.mjs'), false);
  assert.equal(allowedBy(p, 'http://cdn.example/games/v1/x.mjs'), false);
  assert.equal(allowedBy(p, 'https://cdn.example:444/games/v1/x.mjs'), false);
  assert.equal(allowedBy(p, 'http://127.0.0.1:4317/anything.mjs'), true);
  assert.equal(allowedBy(p, 'https://you.github.io/games/x.mjs'), false); // a listed allowlist replaces the default
});

test('play allowlist: a malformed entry allows nothing (fail closed) and is named', () => {
  for (const v of ['https://a.example/games', 'a.example', '*', 'https://a.example/g/?x', 'https://a.example/g/#x', 'javascript:alert(1)', 'https://a.example/g;x/', 'https://a.example/g%25/',
    'https://u:p@a.example/', 'https://a.example/%2Fx/', 'data:,x', 'ws://a.example', "https://a.example/ 'self'", 'https://a;/']) {
    const p = parseAllow(v, PLAY);
    assert.ok(p.bad, v);
    assert.equal(allowedBy(p, 'https://a.example/games/x.mjs'), false, v);
    assert.equal(allowedBy(p, 'https://you.github.io/games/x.mjs'), false, v);
  }
});

test('play src: hostile link sharer forms are all refused, with the mockup copy', () => {
  const p = parseAllow('', PLAY);
  assert.equal(checkPlaySrc('demos/snake.mjs', PLAY, p), 'https://you.github.io/games/demos/snake.mjs');
  assert.equal(checkPlaySrc('/x/plasma.wasm', PLAY, p), 'https://you.github.io/x/plasma.wasm');
  const HOSTILE = [
    'https://evil.example/x.mjs',
    '//evil.example/x.mjs',
    '///evil.example/x.mjs',
    'https:evil.example/x.mjs', // special scheme with no slashes: https://evil.example/x.mjs
    'https://you.github.io@evil.example/x.mjs',
    'https://user:pass@you.github.io/games/x.mjs', // userinfo on the right host is refused too
    'user@evil.example', // relative: a same-origin path, but kept here to show it never leaves the origin
    '\\\\evil.example/x.mjs',
    '\\/evil.example/x.mjs',
    '/\\evil.example/x.mjs',
    '/%2F%2Fevil.example/x.mjs',
    '/games/..%2F..%2Fadmin/x.mjs',
    '/games/%5C%5Cevil.example/x.mjs',
    '%2F%2Fevil.example/x.mjs',
    'data:text/javascript,export default()=>0',
    'blob:https://you.github.io/1234',
    'javascript:alert(1)',
    ' javascript:alert(1)',
    'jav\tascript:alert(1)',
    'http://you.github.io/games/x.mjs', // another scheme is another origin
    'https://you.github.io:8443/games/x.mjs',
    'https://YOU.github.io.evil.example/x.mjs',
  ];
  for (const src of HOSTILE) {
    let got;
    try {
      got = checkPlaySrc(src, PLAY, p);
    } catch (e) {
      assert.equal(e.code, 'GT_BLOCKED_SRC', src);
      continue;
    }
    // Only a same-origin path may pass, and it must stay on the page's origin with no encoded slash.
    const u = new URL(got);
    assert.equal(u.origin, 'https://you.github.io', `${src} → ${got}`);
    assert.ok(!/%2f|%5c/i.test(u.pathname), `${src} → ${got}`);
    assert.equal(u.username + u.password, '', src);
  }
  // the mockup's copy (mockup 17)
  assert.throws(() => checkPlaySrc('https://evil.example/games/plasma.wasm', PLAY, p), (e) => {
    assert.equal(e.code, 'GT_BLOCKED_SRC');
    assert.equal(e.message, "Won't run plasma.wasm from evil.example");
    assert.equal(e.why, 'play.html only runs games from this site.');
    assert.equal(e.fix, 'ask the site owner to add it to the allowlist.');
    return true;
  });
});

test('play src: a path prefix holds after dot segments and refuses encoded slashes', () => {
  const p = parseAllow('https://you.github.io/games/', PLAY);
  assert.equal(checkPlaySrc('snake.mjs', PLAY, p), 'https://you.github.io/games/snake.mjs');
  for (const src of ['../admin.mjs', '/games/../admin.mjs', '/games/%2e%2e/admin.mjs', '/games/.%2E/admin.mjs', '/games/..%2Fadmin.mjs', '/gamesx/a.mjs', '/GAMES/a.mjs',
    // a server that treats ";" as a parameter (Tomcat, Jetty) reads ..;/ as ..; a double-encoded slash decodes twice
    '/games/..;/uploads/x.mjs', '/games/x;y/a.mjs', '/games/a.mjs;', '/games/..%252f..%252fadmin/x.mjs', '/games/%252e%252e/x.mjs', '/games/a%25.mjs']) {
    assert.throws(() => checkPlaySrc(src, PLAY, p), (e) => e.code === 'GT_BLOCKED_SRC', src);
  }
});

// An allowlisted, same-origin URL that redirects (an open redirect) must not take the program off the list.
const res = (o) => ({ ok: true, status: 200, url: '', headers: new Headers(), body: null, arrayBuffer: async () => new TextEncoder().encode('export default () => 0;').buffer, ...o });

test('play src: a same-origin open redirect is refused, before or after the fetch', async () => {
  const p = parseAllow('', PLAY);
  const allowUrl = (u) => allowedBy(p, u);
  const src = checkPlaySrc('/redirect?to=https://evil.example/x.mjs', PLAY, p); // passes: it is same origin
  // redirect: "manual" (what the element uses under a policy): the browser hands back an opaque redirect.
  const calls = [];
  await assert.rejects(loadProgram(src, {
    redirect: 'manual', allowUrl,
    fetch: async (u, init) => {
      calls.push([u, init.redirect]);
      return res({ ok: false, status: 0, type: 'opaqueredirect', url: u });
    },
  }), (e) => e.code === 'GT_BLOCKED_SRC' && /redirect/.test(e.why));
  assert.deepEqual(calls, [[src, 'manual']]);
  // a fetch that followed anyway: the final URL is checked against the allowlist, not just the origin
  await assert.rejects(loadProgram(src, { allowUrl, fetch: async () => res({ url: 'https://evil.example/x.mjs' }) }), (e) => e.code === 'GT_BLOCKED_SRC');
  const prefix = parseAllow('https://you.github.io/games/', PLAY);
  await assert.rejects(loadProgram('https://you.github.io/games/a.mjs', {
    allowUrl: (u) => allowedBy(prefix, u), fetch: async () => res({ url: 'https://you.github.io/admin/a.mjs' }),
  }), (e) => e.code === 'GT_BLOCKED_SRC');
});

test('play src: an import off the allowlist is refused before it is fetched', async () => {
  const p = parseAllow('https://you.github.io/games/', PLAY);
  const calls = [];
  const files = { '/games/a.mjs': 'import "/private/b.mjs"; export default () => 0;', '/private/b.mjs': 'export {};' };
  await assert.rejects(loadProgram('https://you.github.io/games/a.mjs', {
    allowUrl: (u) => allowedBy(p, u),
    fetch: async (u) => {
      calls.push(u);
      return new Response(files[new URL(u).pathname], { status: 200 });
    },
  }), (e) => e.code === 'GT_BLOCKED_SRC');
  assert.deepEqual(calls, ['https://you.github.io/games/a.mjs']);
});

// ---- exact version base -----------------------------------------------------------------------

test('exactBase pins a version range or tag to the baked VERSION, and leaves self-hosted paths alone', () => {
  const v = '1.4.2';
  assert.equal(exactBase('https://unpkg.com/nitrocade@1/dist/', v), 'https://unpkg.com/nitrocade@1.4.2/dist/');
  assert.equal(exactBase('https://unpkg.com/nitrocade@latest/dist/', v), 'https://unpkg.com/nitrocade@1.4.2/dist/');
  assert.equal(exactBase('https://unpkg.com/nitrocade@^1.2/dist/', v), 'https://unpkg.com/nitrocade@1.4.2/dist/');
  assert.equal(exactBase('https://unpkg.com/nitrocade@1.4.2/dist/', v), 'https://unpkg.com/nitrocade@1.4.2/dist/');
  assert.equal(exactBase('https://cdn.jsdelivr.net/npm/nitrocade@1/dist/', v), 'https://cdn.jsdelivr.net/npm/nitrocade@1.4.2/dist/');
  assert.equal(exactBase('https://site.example/vendor/nitrocade/', v), 'https://site.example/vendor/nitrocade/');
  assert.equal(exactBase('https://site.example/x/', v), 'https://site.example/x/');
  // only a whole path segment named nitrocade@…; another package's segment is left alone
  assert.equal(exactBase('https://unpkg.com/not-nitrocade@1/dist/', v), 'https://unpkg.com/not-nitrocade@1/dist/');
  assert.equal(exactBase('https://unpkg.com/nitrocade@1/x/nitrocade@1/', v), 'https://unpkg.com/nitrocade@1.4.2/x/nitrocade@1/');
  assert.equal(exactBase('https://unpkg.com/nitrocade%401/dist/', v), 'https://unpkg.com/nitrocade@1.4.2/dist/');
});

test('the baked VERSION is the package version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
});
