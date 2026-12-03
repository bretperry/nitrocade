import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sandboxBlock } from './spawn.mjs';

const sandbox = 'https://cdn.example/pkg@1/dist/sandbox.html';

test('a violation names the sandbox frame only when its blockedURI does', () => {
  assert.equal(sandboxBlock(sandbox, sandbox), 'exact');
  assert.equal(sandboxBlock(`${sandbox}?v=1#x`, sandbox), 'exact');
  assert.equal(sandboxBlock('https://cdn.example', sandbox), 'origin', 'an engine that reports only the origin');
  assert.equal(sandboxBlock('https://cdn.example/', sandbox), 'origin');
});

test('another blocked frame is not the sandbox', () => {
  for (const other of ['data', 'blob', 'inline', 'https://ads.example/frame.html', 'https://cdn.example/other.html', 'about', '', undefined, 'not a url']) {
    assert.equal(sandboxBlock(other, sandbox), null, String(other));
  }
});
