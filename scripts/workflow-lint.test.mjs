// Workflow lint (docs/plans/game-term.md → Abuse: token holder, CI job holding secrets). Plain text
// checks over .github/workflows/*.yml, no YAML parser (zero deps):
//   - no pull_request_target (a fork's PR would run with this repo's secrets)
//   - no long-lived npm token (NPM_TOKEN, NODE_AUTH_TOKEN): publishing is trusted publishing (OIDC)
//   - no self-hosted runner (a fork's PR never runs on the owner's machines)
//   - a workflow that publishes runs only on tags, with id-token: write, an environment, and --provenance

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../.github/workflows/', import.meta.url);
const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);

export function lint(text) {
  const out = [];
  const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  if (/\bpull_request_target\b/.test(code)) out.push('pull_request_target');
  if (/\b(NPM_TOKEN|NODE_AUTH_TOKEN)\b/.test(code)) out.push('long-lived npm token');
  if (/runs-on:.*self-hosted/.test(code)) out.push('self-hosted runner');
  if (/\b(npm|pnpm|yarn)\s+publish\b/.test(code)) {
    if (!/--provenance\b/.test(code)) out.push('publish without --provenance');
    if (!/id-token:\s*write/.test(code)) out.push('publish without id-token: write');
    if (!/^\s*environment:/m.test(code)) out.push('publish without a protected environment');
    if (/^\s*pull_request\s*:?/m.test(code) || !/^\s*tags:/m.test(code)) out.push('publish not limited to tags');
  }
  return out;
}

test('every workflow passes the lint', () => {
  assert.ok(workflows.length > 0);
  for (const [f, text] of workflows) assert.deepEqual(lint(text), [], f);
});

test('the lint catches each bad shape', () => {
  assert.deepEqual(lint('on: pull_request_target'), ['pull_request_target']);
  assert.deepEqual(lint('env:\n  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}'), ['long-lived npm token']);
  assert.deepEqual(lint('    runs-on: [self-hosted, Linux]'), ['self-hosted runner']);
  assert.deepEqual(lint('on:\n  pull_request:\njobs:\n  p:\n    steps:\n      - run: npm publish'), [
    'publish without --provenance', 'publish without id-token: write', 'publish without a protected environment', 'publish not limited to tags',
  ]);
  assert.deepEqual(lint('on:\n  push:\n    tags: [\'v*\']\npermissions:\n  id-token: write\njobs:\n  p:\n    environment: npm\n    steps:\n      - run: npm publish --provenance'), []);
  assert.deepEqual(lint('# pull_request_target in a comment is fine'), []);
});
