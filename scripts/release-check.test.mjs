// The README carries the warnings the release check names (README grep in the release check), and the check catches each missing one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkReadme } from './release-check.mjs';

test('README.html carries every warning the release check greps for', () => {
  assert.deepEqual(checkReadme(readFileSync(new URL('../README.html', import.meta.url), 'utf8')), []);
});

test('README.md (what npm shows) carries the trusted and ws cookie warnings', () => {
  const md = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(md, /full page powers, never on a user-supplied src/);
  assert.match(md, /Firefox and WebKit/);
});

test('each missing warning is named', () => {
  const problems = checkReadme('<p>MIT</p>');
  assert.equal(problems.length, 4);
  assert.match(problems.join('\n'), /trusted warning/);
  assert.match(problems.join('\n'), /modulepreload/);
  assert.match(problems.join('\n'), /bundler note/);
  assert.match(problems.join('\n'), /cookie warning/);
});
