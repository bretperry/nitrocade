// Rebuilds demos/plasma.wasm from demos/plasma/ (Rust, WASI reactor). Needs cargo with the
// wasm32-wasip1 target (`rustup target add wasm32-wasip1`); binaryen's wasm-opt (WASM_OPT=<path>) is
// used when present, to shrink it further. CI and the e2e specs use the committed .wasm and need neither.
// Run: node scripts/build-plasma.mjs

import { execFileSync } from 'node:child_process';
import { copyFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const crate = join(root, 'demos', 'plasma');
const target = 'wasm32-wasip1';
const built = join(crate, 'target', target, 'release', 'plasma.wasm');
const out = join(root, 'demos', 'plasma.wasm');

execFileSync('cargo', ['build', '--release', '--target', target], { cwd: crate, stdio: 'inherit' });
copyFileSync(built, out);
try {
  execFileSync(process.env.WASM_OPT || 'wasm-opt', [
    out, '-Oz',
    // rustc's default wasm32 features; `strip` drops the section that would let wasm-opt detect them.
    '--enable-bulk-memory', '--enable-bulk-memory-opt', '--enable-sign-ext', '--enable-mutable-globals',
    '--enable-nontrapping-float-to-int', '--enable-multivalue', '--enable-reference-types',
    '-o', out,
  ], { stdio: 'inherit' });
} catch {
  console.log('wasm-opt not found: keeping the cargo output');
}
console.log(`demos/plasma.wasm ${statSync(out).size} bytes`);
