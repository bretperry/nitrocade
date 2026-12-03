import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('checkTree passes when src/core is absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'nitrocade-scratch-core-'));
  assert.deepEqual(checkTree(root), []);
});

test('checkTree reports a violation inside src/core', () => {
  const root = mkdtempSync(join(tmpdir(), 'nitrocade-scratch-core-'));
  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  writeFileSync(join(root, 'src', 'core', 'bad.mjs'), 'export const t = Date.now();\n');
  const problems = checkTree(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /src\/core\/bad\.mjs/);
});
