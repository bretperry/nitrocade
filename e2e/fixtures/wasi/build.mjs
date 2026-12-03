// Rebuilds the committed WASI fixtures (reactor.wasm, command.wasm, command-asyncify.wasm) from the Rust
// sources beside this file. Needs cargo with the wasm32-wasip1 target and binaryen's wasm-opt
// (WASM_OPT=<path> to pick one). CI and the e2e specs use the committed .wasm files and need neither.
// Run: node e2e/fixtures/wasi/build.mjs

import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = 'wasm32-wasip1';
const run = (cmd, args, cwd = here) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

for (const crate of ['reactor', 'command']) {
  const dir = join(here, crate);
  run('cargo', ['build', '--release', '--target', target], dir);
  copyFileSync(join(dir, 'target', target, 'release', `${crate}.wasm`), join(here, `${crate}.wasm`));
}

// The blocking imports a command waits in; Asyncify unwinds and rewinds the stack around them.
run(process.env.WASM_OPT || 'wasm-opt', [
  join(here, 'command.wasm'),
  '--asyncify',
  '--pass-arg=asyncify-imports@wasi_snapshot_preview1.fd_read,wasi_snapshot_preview1.poll_oneoff',
  '-O1',
  // rustc's default wasm32 features; `strip` drops the section that would let wasm-opt detect them.
  '--enable-bulk-memory', '--enable-bulk-memory-opt', '--enable-sign-ext', '--enable-mutable-globals',
  '--enable-nontrapping-float-to-int', '--enable-multivalue', '--enable-reference-types',
  '-o', join(here, 'command-asyncify.wasm'),
]);
