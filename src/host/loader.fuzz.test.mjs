// Differential test: scanImports against a real parser (acorn, a devDependency; the runtime stays
// zero-dep) over a corpus of real modules plus generated adversarial snippets. The rule it checks is
// fail closed: every import the parser sees is either found by the scanner at the same offset with
// the same specifier, or the scanner refuses the module; and the scanner never reports an import
// the parser doesn't see.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parse } from 'acorn';
import { scanImports } from './loader.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Imports per acorn: {imports: [{start, specifier}], nonLiteral: n}, or null when it isn't a module.
function truth(src) {
  let ast;
  try {
    ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
  } catch {
    return null;
  }
  const imports = [];
  let nonLiteral = 0;
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration') && node.source) {
      imports.push({ start: node.source.start, specifier: node.source.value });
    }
    if (node.type === 'ImportExpression') {
      if (node.source.type === 'Literal' && typeof node.source.value === 'string' && !node.options) {
        imports.push({ start: node.source.start, specifier: node.source.value });
      } else nonLiteral++;
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(ast);
  return { imports, nonLiteral };
}

function check(src, label) {
  const want = truth(src);
  if (!want) return false;
  const got = scanImports(src);
  const refused = got.nonLiteral.length > 0;
  const key = (i) => `${i.start}:${i.specifier}`;
  const wantKeys = new Set(want.imports.map(key));
  const gotKeys = new Set(got.imports.map(key));
  for (const k of gotKeys) assert.ok(wantKeys.has(k), `${label}: scanner invented import ${k}\n${src}`);
  if (!refused) {
    for (const k of wantKeys) assert.ok(gotKeys.has(k), `${label}: scanner missed import ${k}\n${src}`);
    assert.equal(want.nonLiteral, 0, `${label}: scanner missed a non-literal import()\n${src}`);
  }
  return refused ? 'refused' : 'clean';
}

// Deterministic PRNG (mulberry32), so a failure reproduces.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Statements that are valid anywhere; {n} becomes a unique number.
const ANYWHERE = [
  'import("./a{n}.mjs");',
  'import(x{n});',
  'import("./b" + y{n});',
  'const r{n} = /[/"\'`]import("\\/b")/g;',
  'x{n} = a / b / c;',
  'if (1) /\'/.test(s);',
  'if (a) /"/g.exec(s); else /`/.test(s);',
  'while (0) /x/;',
  'var o{n} = {} / 2;',
  '({}) / 3;',
  'function f{n}() {} /\'/.test(s);',
  '{} /"/.test(s);',
  'const t{n} = `a${b}c${`d${e}`}`;',
  'const u{n} = `${ {a:1}.a } import("./no{n}") ${/}/.source}`;',
  '"str \\" import(\\"./s{n}\\") ";',
  "'it\\'s import(\"./q{n}\")';",
  '// import("./c{n}")',
  '/* import("./d{n}") */',
  'const v{n} = "a\\\r\nb import(\'./cr{n}\')";',
  'const w{n} = "a\\\nb";',
  'const y{n} = "\\u0069mport(\'./e{n}\')";',
  'x = y\n/z/g;',
  'a = b\n++c;',
  'x = a++ / 2;',
  'x = (a) / 2 / (b);',
  'function g{n}() { return /"/; }',
  'async function h{n}() { await import("./h{n}.mjs"); }',
  'class C{n} { m() { return import("./cm{n}.mjs"); } static s = /x/; }',
  'const o{n} = { import: 1, "import(": 2 };',
  'o.import;',
  'x = a ? /re/ : b;',
  'x = typeof /\'/;',
  'const ab\\u0063{n} = 1;',
  'const π{n} = "import(\'./pi\')";',
  'x = 1.5e+3 / 2 / 0x1f / .5;',
  'x = a?.b / 2;',
  'const fn{n} = () => /"/;',
  'const fn2{n} = () => {}\n/\'/.test(s);',
  'const k{n} = [...import.meta.url];',
  'label{n}: { break label{n}; }',
  'x = `${`${`${import("./deep{n}.mjs")}`}`}`;',
  'do /"/.test(s); while (0);',
  'x = a /*/ import("./cm2") /*/ / 2;',
  'x = a // import("./lc")\n/ 2;',
  'x = a\u2028/ 2;',
  'x = {a: /"/}.a;',
  'x = [/"/, /\'/];',
  'switch (a) { case /"/.source: break; }',
  'for (const q{n} of [/"/]) {}',
  'obj.import("./prop{n}.mjs");',
  'const kk{n} = { import(z) { return z; } };',
];
// Statements valid only at module top level.
const TOP = [
  'import d{n} from "./d{n}.mjs";',
  "import { a as a{n} } from './a{n}.mjs';",
  'import * as ns{n} from "./ns{n}.mjs";',
  'import "./side{n}.mjs";',
  'import from{n}, { b as b{n} } from "./f{n}.mjs";',
  'export * from "./star{n}.mjs";',
  'export * as ens{n} from "./ens{n}.mjs";',
  'export { z as z{n} } from "./z{n}.mjs";',
  'export const e{n} = /"/;',
  'export default{n} /x/;',
];
const SEPS = ['\n', '\r\n', '\u2028', ' ', '\n\n', ';\n'];

test('the scanner agrees with acorn on real modules', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'target') continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.mjs')) files.push(p);
    }
  };
  walk(root);
  const require = createRequire(import.meta.url);
  files.push(join(dirname(require.resolve('acorn')), 'acorn.mjs'));
  let parsed = 0;
  for (const f of files) if (check(readFileSync(f, 'utf8'), f)) parsed++;
  assert.ok(parsed >= 20, `only ${parsed} corpus files parsed`);
});

test('the scanner agrees with acorn on 4000 generated adversarial modules', (t) => {
  const rand = rng(20261203);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  let parsed = 0;
  let clean = 0;
  let n = 0;
  for (let i = 0; i < 4000; i++) {
    const parts = [];
    const count = 1 + Math.floor(rand() * 8);
    for (let j = 0; j < count; j++) {
      let s = (rand() < 0.25 ? pick(TOP) : pick(ANYWHERE)).replaceAll('{n}', String(n++));
      if (!TOP.some((t) => s.startsWith(t.slice(0, 6))) && rand() < 0.3) {
        s = pick([`{ ${s} }`, `function w${n++}() { ${s}\n}`, `if (a) { ${s}\n}`, 'x = `${(() => { ' + s + '\n})()}`;']);
      }
      parts.push(s);
    }
    const head = rand() < 0.1 ? `#!/usr/bin/env node${pick(['\n', '\r', '\u2028'])}` : '';
    const src = head + parts.map((p) => p + pick(SEPS)).join('');
    const r = check(src, `generated #${i}`);
    if (r) parsed++;
    if (r === 'clean') clean++;
  }
  t.diagnostic(`${parsed} parsed, ${clean} with no refusal (every import matched exactly)`);
  assert.ok(parsed >= 1500, `only ${parsed} of 4000 generated modules parsed`);
  assert.ok(clean >= 500, `only ${clean} modules checked without a refusal`);
});
