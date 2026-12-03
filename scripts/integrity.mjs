// Writes src/host/integrity.mjs (chunk hashes) and src/host/sandbox.html (the jail bootstrap) from the
// files on disk. Run after editing src/runner/**, src/knobs.mjs, or bootstrap() in src/host/sandbox.mjs.
// --check: write nothing; exit 1 when either file is stale.
// Usage: node scripts/integrity.mjs [--check]

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { expected } from './lib/integrity.mjs';

const check = process.argv.includes('--check');
const want = expected();
let stale = 0;
for (const [rel, text] of [['src/host/integrity.mjs', want.integrityText], ['src/host/sandbox.html', want.sandboxHtml]]) {
  const url = new URL(`../${rel}`, import.meta.url);
  let have = '';
  try {
    have = readFileSync(url, 'utf8');
  } catch {
    have = '';
  }
  if (have === text) continue;
  stale++;
  if (check) {
    console.error(`${rel} is stale: run node scripts/integrity.mjs`);
    continue;
  }
  const tmp = new URL(`../${rel}.tmp`, import.meta.url);
  writeFileSync(tmp, text);
  renameSync(tmp, url);
  console.log(`wrote ${rel}`);
}
if (check && stale) process.exit(1);
