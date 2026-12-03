// Lint for src/core/: pure logic that may import only from src/core/ and may not
// touch browser, clock, or randomness globals. Keeps the core testable in plain Node.

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative, sep, posix } from 'node:path';

const FORBIDDEN = [
  ['self', /(?<![.\w$])self(?![\w$])/],
  ['window', /(?<![.\w$])window(?![\w$])/],
  ['document', /(?<![.\w$])document(?![\w$])/],
  ['performance', /(?<![.\w$])performance(?![\w$])/],
  ['setTimeout', /(?<![.\w$])setTimeout(?![\w$])/],
  ['setInterval', /(?<![.\w$])setInterval(?![\w$])/],
  ['Date.now', /(?<![\w$])Date\s*\.\s*now\b/],
  ['Math.random', /(?<![\w$])Math\s*\.\s*random\b/],
];

// Out of scope: a bare `new Date()` (current time, no args) is not banned; only Date.now is.

const GLOBAL_NAMES = ['self', 'window', 'document', 'performance', 'setTimeout', 'setInterval'];

/**
 * Scans from i. Removes // and block comments, keeps '/" strings verbatim.
 * A template becomes `text` (no expressions) or `\x01` (has expressions), and each
 * ${...} expression is scanned as code and appended after it.
 * With inExpr, stops at the unmatched closing brace and returns its index.
 */
function scan(src, i, inExpr) {
  let out = '';
  let depth = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
    } else if (c === '"' || c === "'") {
      const start = i;
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += src.slice(start, i);
    } else if (c === '`') {
      i++;
      let text = '';
      let exprs = '';
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\\') {
          text += src[i] + (src[i + 1] ?? '');
          i += 2;
        } else if (src[i] === '$' && src[i + 1] === '{') {
          const [inner, end] = scan(src, i + 2, true);
          exprs += ` (${inner}) `;
          i = end + 1;
        } else {
          text += src[i++];
        }
      }
      i++;
      out += '`' + (exprs ? '\x01' : text) + '`' + exprs;
    } else {
      if (inExpr) {
        if (c === '{') depth++;
        else if (c === '}') {
          if (depth === 0) return [out, i];
          depth--;
        }
      }
      out += c;
      i++;
    }
  }
  return inExpr ? [out, i] : out;
}

function stripComments(src) {
  return scan(src, 0, false);
}

/** Replaces string contents with empty quotes (kept as \x01 for templates with expressions). */
function blankStrings(src) {
  return src.replace(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g, (m, q, body) =>
    body.includes('\x01') ? `${q}\x01${q}` : `${q}${q}`);
}

/** Collects module specifiers from import/export-from/dynamic import statements. */
function importSpecifiers(code) {
  const specs = [];
  const re = /(?:\bimport\s*(?:[\w*{}\s,$]*?\s*from\s*)?|\bexport\s+[\w*{}\s,$]*?\s*from\s*|\bimport\s*\()\s*(["'`])([^"'`\n\x01]+)\1/g;
  let m;
  while ((m = re.exec(code)) !== null) specs.push(m[2]);
  return specs;
}

/**
 * Checks one file. Returns messages; [] when clean.
 * @param {string} filePath path of the file, relative to the repo root (e.g. src/core/vt.mjs)
 * @param {string} source file contents
 */
export function checkSource(filePath, source) {
  const problems = [];
  const code = stripComments(source);
  const dir = posix.dirname(filePath);

  for (const spec of importSpecifiers(code)) {
    if (!spec.startsWith('.')) {
      problems.push(`${filePath}: imports "${spec}"; core may import only within src/core/`);
      continue;
    }
    const target = posix.normalize(posix.join(dir, spec));
    if (!target.startsWith('src/core/')) {
      problems.push(`${filePath}: imports "${spec}" which leaves src/core/`);
    }
  }

  const bare = blankStrings(code);
  for (const [name, re] of FORBIDDEN) {
    if (re.test(bare)) {
      problems.push(`${filePath}: uses ${name}; core must stay pure (inject it from the host)`);
    }
  }

  // globalThis.<banned>, globalThis["<banned>"], globalThis.Date.now, globalThis["Math"].random
  const names = GLOBAL_NAMES.join('|');
  const viaDot = [
    new RegExp(`\\bglobalThis\\s*\\??\\.\\s*(${names})(?![\\w$])`),
    /\bglobalThis\s*\??\.\s*(?:Date\s*\??\.\s*now|Math\s*\??\.\s*random)\b/,
  ];
  const viaBracket = [
    new RegExp(`\\bglobalThis\\s*\\??\\.?\\s*\\[\\s*(["'\`])(${names})\\1\\s*\\]`),
    /\bglobalThis\s*\??\.?\s*\[\s*(["'`])(?:Date|Math)\1\s*\]\s*\??\.?\s*\[?\s*(["'`]?)(?:now|random)\b/,
  ];
  if (viaDot.some((re) => re.test(bare)) || viaBracket.some((re) => re.test(code))) {
    problems.push(`${filePath}: reaches a banned global through globalThis; core must stay pure (inject it from the host)`);
  }

  if (/(?<![.\w$])require\s*\(|\bcreateRequire\b/.test(bare)) {
    problems.push(`${filePath}: uses require or createRequire; core may import only within src/core/`);
  }

  // Dynamic import must take a plain string literal; anything else can reach outside src/core/.
  const dyn = /\bimport\s*\(\s*/g;
  let m;
  while ((m = dyn.exec(bare)) !== null) {
    if (!/^(["'`])\1\s*[,)]/.test(bare.slice(dyn.lastIndex))) {
      problems.push(`${filePath}: dynamic import with a non-literal specifier; core must import only literal paths within src/core/`);
    }
  }
  return problems;
}

/**
 * Walks root/src/core and checks every .mjs/.js file except tests (*.test.mjs, *.test.js),
 * which import node:test and never ship. Passes when src/core is absent.
 * @param {string} root repo root
 * @returns {string[]}
 */
export function checkTree(root) {
  const coreDir = join(root, 'src', 'core');
  if (!existsSync(coreDir)) return [];
  const problems = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(mjs|js)$/.test(entry.name) && !/\.test\.(mjs|js)$/.test(entry.name)) {
        const rel = relative(root, full).split(sep).join('/');
        problems.push(...checkSource(rel, readFileSync(full, 'utf8')));
      }
    }
  };
  walk(coreDir);
  return problems;
}
