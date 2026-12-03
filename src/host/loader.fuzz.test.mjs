// Differential test: the loader's import pipeline (classifyImports: raw-text gate, then tokenizer,
// then resolveSpecifier) against a real parser (acorn, a devDependency; the runtime stays zero-dep),
// over real modules, generated adversarial modules, and Unicode whitespace inserted at every token
// boundary. The properties, for every source acorn accepts as a module:
//   1. no import() whose argument isn't a plain relative string literal, and no static import of a
//      full URL, gets through: the pipeline refuses the module (the property the 1468270 lexer broke);
//   2. when the pipeline accepts, the imports it rewrites are exactly acorn's (same offset, same
//      specifier): none invented, none missed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parse, tokenizer } from 'acorn';
import { classifyImports, resolveSpecifier } from './loader.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OPTS = { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true };
const relative = (s) => s.startsWith('./') || s.startsWith('../') || (s.startsWith('/') && !s.startsWith('//'));
const fullUrl = (s) => s.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);

// Per acorn: {imports: [{start, specifier}], dangerous}, or null when it isn't a module.
function truth(src) {
  let ast;
  try {
    ast = parse(src, OPTS);
  } catch {
    return null;
  }
  const imports = [];
  let dangerous = false;
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration') && node.source) {
      imports.push({ start: node.source.start, specifier: node.source.value });
      if (fullUrl(node.source.value)) dangerous = true;
    }
    if (node.type === 'ImportExpression') {
      const s = node.source;
      const plain = s.type === 'Literal' && typeof s.value === 'string' && !s.raw.includes('\\') && relative(s.value) && !node.options;
      if (plain) imports.push({ start: s.start, specifier: s.value });
      else dangerous = true;
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(ast);
  return { imports, dangerous };
}

// The loader's decision for one module: its imports, or null when refused.
function pipeline(src) {
  try {
    const imports = classifyImports(src);
    for (const i of imports) resolveSpecifier(i.specifier, 'https://x.example/m.mjs');
    return imports;
  } catch (e) {
    if (e.code === 'GT_BAD_PROGRAM') return null;
    throw e;
  }
}

function check(src, label) {
  const want = truth(src);
  if (!want) return false;
  const got = pipeline(src);
  if (want.dangerous) assert.equal(got, null, `${label}: an unsafe import got through\n${JSON.stringify(src)}`);
  if (!got) return 'refused';
  const key = (i) => `${i.start}:${i.specifier}`;
  assert.deepEqual(new Set(got.map(key)), new Set(want.imports.map(key)), `${label}: imports differ\n${JSON.stringify(src)}`);
  return 'clean';
}

const SPACES = [' ', '﻿', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', '\t', '\v', '\f'];
const SEEDS = [
  'var a=1;import("https://e.com/x.mjs")',
  ';import("https://e.com/x.mjs")',
  'var of=4,x=2; of /x/ ; import("https://e.com/x.mjs")',
  'x = y; import("./ok.mjs")',
  'import x from "https://e.com/x.mjs"; x();',
  'import y from "./y.mjs"; export * from "./z.mjs"; y();',
  'const s = "import(\'./q\')"; import("./a.mjs");',
  'f(import.meta.url); import(u);',
  'if (1) /\'/.test(x); import("https://e.com/x.mjs")',
  'var o = {} / 2; import("https://e.com/x.mjs")',
  'const t = `${import("https://e.com/x.mjs")}`;',
  'label: { import("./l.mjs"); }',
];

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
  'x = of / 2 / 1;',
  'x = a　/ 2 / b;',
  'import("https://e{n}.com/x.mjs");',
  'x = y ; import("//e{n}.com/x.mjs");',
  'x = "plain \\u00e9 text";',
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

test('the pipeline agrees with acorn on real modules', () => {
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

test('the pipeline agrees with acorn on 4000 generated adversarial modules', (t) => {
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
  t.diagnostic(`${parsed} parsed, ${clean} accepted (every import matched exactly)`);
  assert.ok(parsed >= 1500, `only ${parsed} of 4000 generated modules parsed`);
  assert.ok(clean >= 200, `only ${clean} modules accepted, so property 2 is barely checked`);
});

test('no Unicode whitespace at any token boundary lets an unsafe import through', (t) => {
  let parsed = 0;
  let dangerous = 0;
  for (const seed of SEEDS) {
    const cuts = [0, ...[...tokenizer(seed, OPTS)].map((tok) => tok.end)];
    for (const at of cuts) {
      for (const space of SPACES) {
        // Inserted alone, and replacing an ASCII space right there, so tokens glue to it.
        for (const src of [seed.slice(0, at) + space + seed.slice(at), seed.slice(0, at) + space + seed.slice(at).replace(/^ /, '')]) {
          const r = check(src, `seed ${JSON.stringify(seed)} + U+${space.codePointAt(0).toString(16)} at ${at}`);
          if (r) parsed++;
          if (r && truth(src).dangerous) dangerous++;
        }
      }
    }
  }
  t.diagnostic(`${parsed} variants parsed, ${dangerous} with an unsafe import, all refused`);
  assert.ok(dangerous >= 1000, `only ${dangerous} unsafe variants checked`);
});
