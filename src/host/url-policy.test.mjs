import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseNet, resolveSrc, sameOrigin } from './url-policy.mjs';

const base = 'https://site.example/games/index.html';
const blocked = (f) => assert.throws(f, (e) => e.code === 'GT_BLOCKED_SRC');

test('http and https resolve against the base; everything else is blocked', () => {
  assert.equal(resolveSrc('snake.mjs', base), 'https://site.example/games/snake.mjs');
  assert.equal(resolveSrc('/x.wasm', base), 'https://site.example/x.wasm');
  for (const bad of ['javascript:alert(1)', 'data:text/javascript,1', 'blob:https://site.example/1', 'file:///etc/passwd', 'ftp://x/y']) {
    blocked(() => resolveSrc(bad, base));
  }
});

test('trusted needs the page origin', () => {
  const o = { trusted: true, pageOrigin: 'https://site.example' };
  assert.equal(resolveSrc('snake.mjs', base, o), 'https://site.example/games/snake.mjs');
  blocked(() => resolveSrc('https://evil.example/a.mjs', base, o));
  blocked(() => resolveSrc('//evil.example/a.mjs', base, o));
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
  assert.deepEqual(parseNet('https://api.example.com wss://play.example.com:8443  http://localhost:8003'), [
    'https://api.example.com', 'wss://play.example.com:8443', 'http://localhost:8003',
  ]);
  for (const bad of ['https://a.example/path', "https://a.example; script-src *", '*', 'a.example', 'data:', "'self'", 'https://a.example/', 'ftp://a.example', 'https://A.example']) {
    assert.throws(() => parseNet(bad), (e) => e.code === 'GT_BAD_PROGRAM', bad);
  }
});

test('args: a JSON string array', () => {
  assert.deepEqual(parseArgs(null), []);
  assert.deepEqual(parseArgs('["--fast","x"]'), ['--fast', 'x']);
  for (const bad of ['--fast', '{"a":1}', '[1]', '[', '"x"']) assert.throws(() => parseArgs(bad), (e) => e.code === 'GT_BAD_PROGRAM');
});
