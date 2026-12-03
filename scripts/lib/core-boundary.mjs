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

/** Removes // and /* *\/ comments, keeping string literals. */
function stripComments(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
    } else if (c === '"' || c === "'" || c === '`') {
      const start = i;
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += src.slice(start, i);
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Replaces string literal contents with empty quotes so identifiers inside strings are ignored. */
function blankStrings(src) {
  return src.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, (m, q) => `${q}${q}`);
}

/** Collects module specifiers from import/export-from/dynamic import statements. */
function importSpecifiers(code) {
  const specs = [];
  const re = /(?:\bimport\s*(?:[\w*{}\s,$]*?\s*from\s*)?|\bexport\s+[\w*{}\s,$]*?\s*from\s*|\bimport\s*\()\s*(["'])([^"'\n]+)\1/g;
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
  return problems;
}

/**
 * Walks root/src/core and checks every .mjs/.js file. Passes when src/core is absent.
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
      else if (/\.(mjs|js)$/.test(entry.name)) {
        const rel = relative(root, full).split(sep).join('/');
        problems.push(...checkSource(rel, readFileSync(full, 'utf8')));
      }
    }
  };
  walk(coreDir);
  return problems;
}
