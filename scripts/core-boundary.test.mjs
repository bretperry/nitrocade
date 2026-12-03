import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSource, checkTree } from './lib/core-boundary.mjs';

const F = 'src/core/fixture.mjs';

test('clean core file passes', () => {
  const src = "import { x } from './other.mjs';\nexport const add = (a, b) => a + b; // fine\n";
  assert.deepEqual(checkSource(F, src), []);
});

test('import that leaves src/core fails', () => {
  const src = "import { h } from '../host/render.mjs';\n";
  assert.equal(checkSource(F, src).length, 1);
});

test('bare package import fails', () => {
  assert.equal(checkSource(F, "import fs from 'node:fs';\n").length, 1);
  assert.equal(checkSource(F, "const m = await import('left');\n").length, 1);
});

test('each forbidden global used as an identifier fails', () => {
  const bad = [
    'const a = self.x;',
    'window.foo();',
    'const d = document;',
    'const t = performance.now();',
    'setTimeout(f, 1);',
    'setInterval(f, 1);',
    'const n = Date.now();',
    'const r = Math.random();',
  ];
  for (const line of bad) {
    assert.equal(checkSource(F, line + '\n').length, 1, line);
  }
});

test('forbidden names in comments and strings pass', () => {
  const src = [
    '// window and setTimeout are host concerns',
    '/* Date.now() and Math.random() belong to the host */',
    "const msg = 'call window.open or document.write';",
    'const t = `performance ${1}`;',
    'const v = obj.window;',
  ].join('\n');
  assert.deepEqual(checkSource(F, src), []);
});

test('require and createRequire fail', () => {
  assert.equal(checkSource(F, 'const fs = require("node:fs");\n').length, 1);
  assert.equal(checkSource(F, "import { createRequire } from './x.mjs';\nconst r = createRequire(import.meta.url);\n").length, 1);
});

test('globalThis routes to banned globals fail', () => {
  const bad = [
    'globalThis.setTimeout(f, 1);',
    'globalThis["setTimeout"](f, 1);',
    "globalThis['window'];",
    'const d = globalThis.Date.now();',
    'globalThis.Math.random();',
    'globalThis.self;',
    'globalThis.document;',
    'globalThis.performance.now();',
    'globalThis?.window;',
  ];
  for (const line of bad) {
    assert.ok(checkSource(F, line + '\n').length >= 1, line);
  }
});

test('globalThis of safe members and other objects pass', () => {
  assert.deepEqual(checkSource(F, 'const x = globalThis.Array; const w = obj.window; const s = "globalThis.window";\n'), []);
});

test('banned code inside template expressions fails', () => {
  assert.equal(checkSource(F, 'const s = `a ${window.x} b`;\n').length, 1);
  assert.equal(checkSource(F, 'const s = `a ${`n ${Date.now()}`} b`;\n').length, 1);
  assert.equal(checkSource(F, 'const s = `a ${ {k: 1}.k + setTimeout(f) } b`;\n').length, 1);
  assert.deepEqual(checkSource(F, 'const s = `a ${obj.window} ${x} window`;\n'), []);
});

test('dynamic import must use a literal specifier', () => {
  assert.equal(checkSource(F, 'await import(`../host/${x}`);\n').length >= 1, true);
  assert.equal(checkSource(F, 'await import(name);\n').length, 1);
  assert.equal(checkSource(F, "await import('./a' + x);\n").length, 1);
  assert.deepEqual(checkSource(F, "await import('./a.mjs');\n"), []);
  assert.deepEqual(checkSource(F, 'await import(`./a.mjs`);\n'), []);
});

test('checkTree passes when src/core is absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'nitrocade-scratch-core-'));
  assert.deepEqual(checkTree(root), []);
});

test("the repo's src/core passes", () => {
  assert.deepEqual(checkTree(fileURLToPath(new URL('..', import.meta.url))), []);
});

test('checkTree skips test files', () => {
  const root = mkdtempSync(join(tmpdir(), 'nitrocade-scratch-core-'));
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(join(root, 'src', 'core', 'a.test.mjs'), "import { test } from 'node:test';\n");
  assert.deepEqual(checkTree(root), []);
});

test('checkTree skips *.test.mjs but still flags a non-test core file importing node:test', () => {
  const root = mkdtempSync(join(tmpdir(), 'nitrocade-scratch-core-'));
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  const body = "import { test } from 'node:test';\nimport { X } from '../knobs.mjs';\nexport const t = Date.now();\n";
  writeFileSync(join(root, 'src', 'core', 'keys.test.mjs'), body);
  writeFileSync(join(root, 'src', 'core', 'ok.mjs'), 'export const ok = 1;\n');
  assert.deepEqual(checkTree(root), []);
  writeFileSync(join(root, 'src', 'core', 'helper.mjs'), "import { test } from 'node:test';\n");
  const problems = checkTree(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /src\/core\/helper\.mjs: imports "node:test"/);
});

test('checkTree reports a violation inside src/core', () => {
  const root = mkdtempSync(join(tmpdir(), 'nitrocade-scratch-core-'));
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(join(root, 'src', 'core', 'bad.mjs'), 'export const t = Date.now();\n');
  const problems = checkTree(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /src\/core\/bad\.mjs/);
});
