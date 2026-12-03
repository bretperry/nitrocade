import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadProgram, scanImports, resolveSpecifier, programType } from './loader.mjs';

const BASE = 'https://games.example/play/';

// fetch over an in-memory site: path → source text, or a number for a bare status.
function site(files, { calls = [] } = {}) {
  return async (url) => {
    calls.push(url);
    const key = new URL(url).pathname;
    const body = files[key];
    if (body === undefined) return new Response('not found', { status: 404 });
    if (body === 'NETWORK') throw new TypeError('Failed to fetch');
    if (typeof body === 'number') return new Response('', { status: body });
    return new Response(body, { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)) } });
  };
}
const load = (path, files, opts = {}) => loadProgram(new URL(path, BASE).href, { fetch: site(files), ...opts });
const specs = (src) => scanImports(src).imports.map((i) => i.specifier);

async function badProgram(promise, whyPart) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, 'GT_BAD_PROGRAM');
    assert.equal(err.fix, 'bundle it (esbuild --bundle).');
    assert.match(err.why, whyPart);
    return true;
  });
}

test('a bare specifier is GT_BAD_PROGRAM with the bundle fix', async () => {
  await badProgram(load('main.mjs', { '/play/main.mjs': 'import _ from "lodash";' }), /"lodash", a bare name/);
});

test('an https: specifier is GT_BAD_PROGRAM, and so are //host and same-origin full URLs', async () => {
  await badProgram(load('main.mjs', { '/play/main.mjs': 'import "https://cdn.example/x.mjs";' }), /full URL/);
  await badProgram(load('main.mjs', { '/play/main.mjs': 'import "//cdn.example/x.mjs";' }), /full URL/);
  await badProgram(load('main.mjs', { '/play/main.mjs': `import "${BASE}x.mjs";` }), /full URL/);
});

test('a non-literal import() is GT_BAD_PROGRAM naming its line', async () => {
  const src = 'const name = "x";\nexport default async () => import("./" + name + ".mjs");';
  await badProgram(load('main.mjs', { '/play/main.mjs': src }), /main\.mjs line 2 has an import\(\)/);
  await badProgram(load('main.mjs', { '/play/main.mjs': 'import(name)' }), /worked out at run time/);
  await badProgram(load('main.mjs', { '/play/main.mjs': 'import(`./${n}.mjs`)' }), /worked out at run time/);
});

test('a two-file cycle is GT_BAD_PROGRAM naming the loop', async () => {
  const files = { '/play/a.mjs': 'import "./b.mjs";', '/play/b.mjs': 'export * from "./a.mjs";' };
  await badProgram(load('a.mjs', files), /a\.mjs → b\.mjs → a\.mjs/);
  await badProgram(load('self.mjs', { '/play/self.mjs': 'import "./self.mjs";' }), /self\.mjs → self\.mjs/);
});

test('import( and import … from inside strings, templates, regexes, and comments are ignored', () => {
  const src = [
    'const a = "import(\'./s.mjs\')"; const b = \'import x from "./s2.mjs"\';',
    'const t = `import("./t.mjs") ${"import(\\"./t2.mjs\\")"} import x from "./t3.mjs"`;',
    'const r = /import\\("\\.\\/r\\.mjs"\\)/g; const r2 = x => /[/]import("r2")/.test(x);',
    '// import("./line.mjs")',
    '/* import x from "./block.mjs"; import("./block2.mjs") */',
    'const d = a / 2 / 3; // division, not a regex',
    'export default () => 0;',
  ].join('\n');
  assert.deepEqual(scanImports(src), { imports: [], nonLiteral: [] });
});

test('real imports are found with their exact literal span', () => {
  const src = [
    'import a from "./a.mjs";',
    "import { b, c as d } from './b.mjs';",
    'import * as e from "./e.mjs";',
    'import "./side.mjs";',
    'import f, { g } from "./f.mjs"',
    'export * from "./star.mjs";',
    'export * as ns from "./ns.mjs";',
    'export { h, i as j } from "./reexp.mjs";',
    'export { local };',
    'const lazy = () => import("./lazy.mjs");',
    'const lazy2 = () => import(`./lazy2.mjs`, { with: {} });',
    'const tpl = `${await import("./in-template.mjs")}`;',
    'obj.import("./not-an-import"); import.meta.url;',
    'class K { import(x) { return x; } }',
  ].join('\n');
  const { imports, nonLiteral } = scanImports(src);
  assert.deepEqual(nonLiteral, []);
  assert.deepEqual(imports.map((i) => i.specifier), [
    './a.mjs', './b.mjs', './e.mjs', './side.mjs', './f.mjs', './star.mjs', './ns.mjs', './reexp.mjs',
    './lazy.mjs', './lazy2.mjs', './in-template.mjs',
  ]);
  for (const imp of imports) assert.equal(src.slice(imp.start + 1, imp.end - 1), imp.specifier);
  assert.deepEqual(imports.map((i) => i.dynamic).filter(Boolean).length, 3);
});

test('a regex after return or ( is skipped; a division after ) is not a regex', () => {
  assert.deepEqual(specs('function f(x) { return /"/.test(x); }\nimport "./after.mjs";'), ['./after.mjs']);
  assert.deepEqual(specs('if (/`/.test(s)) {}\nimport "./after.mjs";'), ['./after.mjs']);
  assert.deepEqual(specs('const x = (a) / 2; const y = "/";\nimport "./after.mjs";'), ['./after.mjs']);
  assert.deepEqual(specs('#!/usr/bin/env node\nimport "./after.mjs";'), ['./after.mjs']);
});

test('a same-origin path (/x.mjs) is followed', async () => {
  const files = { '/play/main.mjs': 'import { x } from "/lib/x.mjs"; export default () => x;', '/lib/x.mjs': 'export const x = 1;' };
  const p = await load('main.mjs', files);
  assert.equal(p.type, 'module');
  assert.deepEqual(p.modules.map((m) => m.url), ['https://games.example/lib/x.mjs', `${BASE}main.mjs`]);
  assert.deepEqual(p.modules[1].imports.map((i) => i.url), ['https://games.example/lib/x.mjs']);
});

test('a path that leaves the site through a backslash is refused', () => {
  assert.throws(() => resolveSpecifier('/\\evil.example/x.mjs', `${BASE}main.mjs`), (e) => e.code === 'GT_BAD_PROGRAM' && /leaves its own site/.test(e.why));
});

test('a 404 gives the real status, for the entry and for an import', async () => {
  await assert.rejects(load('gone.mjs', {}), (e) => {
    assert.deepEqual([e.code, e.message, e.why, e.fix], ['GT_LOAD_FAILED', "Couldn't load gone.mjs", 'the server answered 404.', 'check the src URL.']);
    return true;
  });
  await assert.rejects(load('main.mjs', { '/play/main.mjs': 'import "./lib.mjs";', '/play/lib.mjs': 503 }), (e) => {
    assert.equal(e.code, 'GT_LOAD_FAILED');
    assert.equal(e.why, 'the server answered 503 for lib.mjs (imported by main.mjs).');
    return true;
  });
});

test('a fetch rejected with no status is GT_CORS', async () => {
  await assert.rejects(load('main.mjs', { '/play/main.mjs': 'NETWORK' }), (e) => e.code === 'GT_CORS' && /CORS/.test(e.why));
});

test('abort rejects with the signal reason, not a GtError', async () => {
  const ac = new AbortController();
  const reason = new Error('timed out');
  const fetch = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  const p = loadProgram(`${BASE}main.mjs`, { fetch, signal: ac.signal });
  ac.abort(reason);
  await assert.rejects(p, (e) => e === reason);
});

test('the graph is fetched once per file, deps before importers', async () => {
  const calls = [];
  const files = {
    '/play/main.mjs': 'import "./a.mjs"; import "./b.mjs"; export default () => 0;',
    '/play/a.mjs': 'import "./shared.mjs";',
    '/play/b.mjs': 'import "./shared.mjs"; const l = () => import("./lazy.mjs");',
    '/play/shared.mjs': 'export const s = 1;',
    '/play/lazy.mjs': 'export const l = 1;',
  };
  const p = await loadProgram(`${BASE}main.mjs`, { fetch: site(files, { calls }) });
  assert.equal(calls.length, 5);
  const order = p.modules.map((m) => new URL(m.url).pathname.slice(6));
  assert.deepEqual(order, ['shared.mjs', 'a.mjs', 'lazy.mjs', 'b.mjs', 'main.mjs']);
  assert.equal(p.entry, `${BASE}main.mjs`);
});

test('progress counts bytes against the known total', async () => {
  const seen = [];
  const body = 'export default () => 0;';
  await load('main.mjs', { '/play/main.mjs': body }, { onProgress: (p) => seen.push(p) });
  assert.deepEqual(seen.at(-1), { loaded: body.length, total: body.length });
});

test('wasm by extension, by type, or by sniffing; a non-wasm .wasm is GT_BAD_PROGRAM', async () => {
  const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  const fetch = async (url) => (url.includes('text') ? new Response('hello') : new Response(wasm));
  const a = await loadProgram(`${BASE}game.wasm`, { fetch });
  assert.equal(a.type, 'wasm');
  assert.deepEqual([...a.bytes], [...wasm]);
  assert.equal((await loadProgram(`${BASE}game.bin`, { fetch })).type, 'wasm');
  assert.equal((await loadProgram(`${BASE}text.mjs`, { fetch })).type, 'module');
  await assert.rejects(loadProgram(`${BASE}text.wasm`, { fetch }), (e) => e.code === 'GT_BAD_PROGRAM');
  await assert.rejects(loadProgram(`${BASE}x.mjs`, { fetch, type: 'exe' }), (e) => e.code === 'GT_BAD_PROGRAM' && /module or wasm/.test(e.why));
});

test("the runner's own graph loads with allowNonLiteral, and only with it", async () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const files = { '/src/runner/wasi.mjs': read('runner/wasi.mjs'), '/src/runner/js.mjs': read('runner/js.mjs'), '/src/knobs.mjs': read('knobs.mjs') };
  const url = 'https://games.example/src/runner/wasi.mjs';
  await badProgram(loadProgram(url, { fetch: site(files) }), /worked out at run time/);
  const p = await loadProgram(url, { fetch: site(files), allowNonLiteral: true });
  assert.deepEqual(p.modules.map((m) => new URL(m.url).pathname), ['/src/knobs.mjs', '/src/runner/js.mjs', '/src/runner/wasi.mjs']);
});

test('programType reads the type attribute first, then the extension', () => {
  assert.equal(programType(`${BASE}a.js`), 'module');
  assert.equal(programType(`${BASE}a.WASM`), 'wasm');
  assert.equal(programType(`${BASE}a.wasm`, 'module'), 'module');
  assert.equal(programType(`${BASE}a`), null);
});
