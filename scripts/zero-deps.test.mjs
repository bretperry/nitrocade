import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkZeroDeps } from './lib/zero-deps.mjs';

const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));

test('package.json has no runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.deepEqual(checkZeroDeps(pkg), []);
});

test('a fake runtime dependency fails the check', () => {
  const fake = { name: 'x', dependencies: { left: '^1.0.0' } };
  const problems = checkZeroDeps(fake);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /dependencies/);
});

test('each forbidden field fails when non-empty', () => {
  for (const field of ['peerDependencies', 'optionalDependencies']) {
    assert.equal(checkZeroDeps({ [field]: { a: '1' } }).length, 1, field);
  }
  assert.equal(checkZeroDeps({ bundledDependencies: ['a'] }).length, 1);
});

test('npm spelling and override routes fail when non-empty', () => {
  assert.equal(checkZeroDeps({ bundleDependencies: ['a'] }).length, 1);
  assert.equal(checkZeroDeps({ bundleDependencies: true }).length, 1);
  assert.equal(checkZeroDeps({ dependenciesMeta: { a: { injected: true } } }).length, 1);
  assert.equal(checkZeroDeps({ overrides: { a: '1' } }).length, 1);
  assert.equal(checkZeroDeps({ pnpm: { overrides: { a: '1' } } }).length, 1);
  assert.equal(checkZeroDeps({ pnpm: { patchedDependencies: { a: 'p.patch' } } }).length, 1);
});

test('empty new fields pass', () => {
  assert.deepEqual(checkZeroDeps({ bundleDependencies: [], overrides: {}, pnpm: { overrides: {} } }), []);
});

test('empty forbidden fields and devDependencies pass', () => {
  assert.deepEqual(checkZeroDeps({ dependencies: {}, devDependencies: { '@playwright/test': '1' } }), []);
});
