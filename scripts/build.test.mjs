// The build (scripts/build.mjs): reproducible, the baked version and hashes, the stripper's token equivalence,
// the bundle size knob, and the bundler's handling of the forms src/ uses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, tokenizer } from 'acorn';
import { BUNDLE_MAX_GZ } from '../src/knobs.mjs';
import { buildFiles, gzSizes, readPackage } from './build.mjs';
import { bundle, parseModule } from './lib/bundle.mjs';
import { strip } from './lib/strip.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const files = buildFiles();
const sri = (text) => `sha384-${createHash('sha384').update(text).digest('base64')}`;
const tokens = (text, sourceType = 'module') => [...tokenizer(text, { ecmaVersion: 2023, sourceType })].map((t) => `${t.type.label}:${t.value ?? ''}`);

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.mjs$/.test(f) && !/\.test\.mjs$/.test(f) ? [p] : [];
  });
}

test('the build is reproducible: two builds are byte for byte the same', () => {
  const again = buildFiles();
  assert.deepEqual([...again.keys()], [...files.keys()]);
  for (const [rel, text] of files) assert.equal(again.get(rel), text, rel);
});

test('dist holds the entry, the term worker, sandbox.html, play.html, and the runner chunks', () => {
  assert.deepEqual([...files.keys()], ['game-term.js', 'knobs.mjs', 'play.html', 'runner/js.mjs', 'runner/wasi.mjs', 'runner/worker-source.mjs', 'sandbox.html', 'term-worker.js']);
});

test('the version is baked from package.json', () => {
  const { version } = readPackage();
  assert.match(files.get('game-term.js'), new RegExp(`const VERSION = '${version.replaceAll('.', '\\.')}'`));
  assert.match(files.get('game-term.js'), new RegExp(`^/\\*! nitrocade ${version.replaceAll('.', '\\.')} `));
});

test('the baked hashes are those of the files in dist, and the runner chunks are src/ byte for byte', () => {
  const entry = files.get('game-term.js');
  const baked = Object.fromEntries([...entry.matchAll(/^\s*'([^']+)': '(sha384-[^']+)',$/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(baked).sort(), ['knobs.mjs', 'runner/js.mjs', 'runner/wasi.mjs', 'runner/worker-source.mjs', 'term-worker.js']);
  for (const [rel, hash] of Object.entries(baked)) assert.equal(hash, sri(files.get(rel)), rel);
  for (const rel of ['knobs.mjs', 'runner/js.mjs', 'runner/wasi.mjs', 'runner/worker-source.mjs']) assert.equal(files.get(rel), readFileSync(join(SRC, rel), 'utf8'), rel);
});

test('the entry is one ES module with the element, play.html, and nothing it imports', () => {
  const entry = files.get('game-term.js');
  const ast = parse(entry, { ecmaVersion: 2023, sourceType: 'module' });
  assert.deepEqual(ast.body.filter((n) => n.type === 'ImportDeclaration').map((n) => n.source.value), []);
  const names = ast.body.filter((n) => n.type === 'ExportNamedDeclaration').flatMap((n) => n.declaration.declarations.flatMap((d) => d.id.properties.map((p) => p.key.name)));
  // the public API is GameTerm; play.html's helpers sit under one __internal export, so 1.0 does not freeze them
  assert.deepEqual(names.sort(), ['GameTerm', '__internal']);
  assert.match(entry, /export const \{ GameTerm, __internal \} = /);
  assert.match(entry, /const ROOT = '\.\/';/, 'the asset root is the entry\'s own directory');
  assert.match(entry, /SANDBOX_PATH = 'sandbox\.html'/);
  assert.match(entry, /TERM_WORKER_PATH = 'term-worker\.js'/);
  assert.doesNotMatch(entry, /await import\('\.\/engine\.mjs'\)/, 'the main-thread engine is in the bundle');
});

test('the term worker is one classic script: no import, export, or import.meta', () => {
  const ast = parse(files.get('term-worker.js'), { ecmaVersion: 2023, sourceType: 'script' });
  assert.ok(ast.body.length > 0);
  assert.doesNotMatch(files.get('term-worker.js'), /\bimport\.meta\b|^\s*(?:import|export)\b/m);
});

test('play.html in dist imports the built entry, through __internal only', () => {
  assert.match(files.get('play.html'), /import \{ __internal \} from '\.\/game-term\.js'/);
  assert.doesNotMatch(files.get('play.html'), /\/src\//);
});

test('entry gzipped is within BUNDLE_MAX_GZ (engine + host; the WASI runner is a separate chunk)', () => {
  const { entry, worker } = gzSizes(files);
  assert.ok(entry <= BUNDLE_MAX_GZ, `entry ${entry} B gzipped, budget ${BUNDLE_MAX_GZ} B (term worker ${worker} B)`);
});

test('strip keeps every token of every source file (acorn token streams match)', () => {
  for (const p of sourceFiles(SRC)) {
    const text = readFileSync(p, 'utf8');
    assert.deepEqual(tokens(strip(text)), tokens(text), p);
  }
  for (const p of ['../demos/snake.mjs', '../scripts/build.mjs']) {
    const text = readFileSync(new URL(p, import.meta.url), 'utf8');
    assert.deepEqual(tokens(strip(text)), tokens(text), p);
  }
});

test('strip: comments and indentation go; strings, templates, regexes, and line breaks stay', () => {
  const src = [
    '// a', 'const a = "// not a comment"; /* b */', '  const b = `x ${ 1 /* c */ + 2 } // y ${`n${3}`}`;', 'const r = /[/]\\/ /g; const d = a / 2 / 3;',
    'let c = 1', '++c', 'return /x/.test(a)', '',
  ].join('\n');
  const out = strip(src);
  assert.equal(out, 'const a = "// not a comment";\nconst b = `x ${ 1 + 2 } // y ${`n${3}`}`;\nconst r = /[/]\\/ /g; const d = a / 2 / 3;\nlet c = 1\n++c\nreturn /x/.test(a)\n');
  assert.deepEqual(tokens(out, 'script'), tokens(src, 'script'));
});

test('bundle: imports become destructures, exports are collected, forms it does not know fail loudly', () => {
  const mods = {
    'a.mjs': "import { x, y as z } from './b.mjs';\nimport * as B from './b.mjs';\nexport const out = x + z + B.x;\n",
    'b.mjs': 'export const x = 1;\nexport function y() {}\n',
  };
  const read = (rel) => mods[rel];
  const { text, modules } = bundle('a.mjs', { read });
  assert.deepEqual(modules, ['b.mjs', 'a.mjs']);
  assert.match(text, /const \{ x, y: z \} = \$b;/);
  assert.match(text, /export const \{ out \} = \$a;/);
  assert.throws(() => parseModule('export default 1;\n', 'x.mjs'), /doesn't handle/);
  assert.throws(() => parseModule("export * from './b.mjs';\n", 'x.mjs'), /doesn't handle/);
  assert.throws(() => bundle('a.mjs', { read: (rel) => ({ 'a.mjs': "import { q } from './b.mjs';\n", 'b.mjs': 'export const x = 1;\n' })[rel] }), /doesn't export q/);
  assert.throws(() => bundle('a.mjs', { read: (rel) => ({ 'a.mjs': "import { x } from './b.mjs';\n", 'b.mjs': "import { x } from './a.mjs';\nexport const y = 1;\n" })[rel] }), /cycle/);
  assert.throws(() => bundle('a.mjs', { read: () => "import { x } from 'left-pad';\n" }), /zero dependencies/);
});
