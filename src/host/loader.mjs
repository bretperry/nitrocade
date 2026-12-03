// Program loader: fetches a program's `src` (and, for a JS module, its static import graph) so errors
// carry the real HTTP status and the poster can show byte progress. Runs in the top document; the
// sources go to the program worker, which makes its own blob URLs (src/runner/js.mjs linkModules).
// Contract: docs/plans/game-term.md → API → Program loading.
//
// Followed: literal `import`/`export … from` and literal `import()` specifiers that are relative
// (`./x`, `../x`) or same-origin paths (`/x.mjs`). Refused as GT_BAD_PROGRAM: a bare specifier, a full
// URL (`https:`, `//host`), a non-literal `import()`, or an import cycle (blob URLs can't point at each
// other). The lexer skips strings, template literals, regex literals, and comments.

import { LOAD_MAX_BYTES, LOAD_MAX_DEPTH, LOAD_MAX_MODULES, LOAD_MAX_PARALLEL } from '../knobs.mjs';
import { cleanTitle } from '../core/screen.mjs';

const decoder = new TextDecoder();
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const BUNDLE_FIX = 'bundle it (esbuild --bundle).';

/** An error the element shows on its Error card: {code, message, why, fix}. */
export function gtError(code, message, why, fix) {
  return Object.assign(new Error(message), { name: 'GtError', code, why, fix });
}

/**
 * Last path segment of a URL, for messages ("snake.mjs"), with controls and bidi marks dropped
 * (cleanTitle's set), so a crafted src can't reorder the text it is shown in.
 */
export function fileName(url) {
  let name;
  try {
    const path = new URL(url).pathname;
    const seg = path.slice(path.lastIndexOf('/') + 1);
    try {
      name = decodeURIComponent(seg);
    } catch {
      name = seg;
    }
    name = cleanTitle(name) || new URL(url).host;
  } catch {
    name = String(url);
  }
  return cleanTitle(name);
}

/**
 * Program kind: the `type` attribute wins, then the extension (.mjs/.js → module, .wasm → wasm).
 * Returns null when neither decides (the loader then sniffs the bytes).
 */
export function programType(url, type = null) {
  if (type === 'module' || type === 'wasm') return type;
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith('.wasm')) return 'wasm';
  if (path.endsWith('.mjs') || path.endsWith('.js')) return 'module';
  return null;
}

// ── lexer ──

const IDENT = 1;
const PUNCT = 2;
const STRING = 3;
const TPL_FULL = 4; // `...` with no ${
const TPL_HEAD = 5; // `...${ or }...${ : an expression follows
const TPL_TAIL = 6; // }...`
const REGEX = 7;
const NUM = 8;

// After these reserved words a `/` starts a regex, not a division (`of` is an ordinary identifier).
const REGEX_AFTER = new Set([
  'return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'void', 'throw', 'case', 'do',
  'else', 'yield', 'await',
]);

// Every JS WhiteSpace and LineTerminator code point (ECMA-262 §12.2, §12.3; Zs as of Unicode 15).
const isLineEnd = (c) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
const isSpace = (c) =>
  c === 9 || c === 11 || c === 12 || c === 32 || c === 0xa0 || c === 0xfeff || c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) || c === 0x202f || c === 0x205f || c === 0x3000 || isLineEnd(c);
const isIdentStart = (c) =>
  (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 95 || c === 35 || c === 92 || (c > 127 && !isSpace(c));
const isIdentPart = (c) => isIdentStart(c) || (c >= 48 && c <= 57);
const isDigit = (c) => c >= 48 && c <= 57;
const isAsciiIdent = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 36 || c === 95;

/**
 * The raw-text gate: the safety decision about dynamic imports, independent of the tokenizer.
 * For every occurrence of `import` (in code, strings, comments, anywhere) not glued to an ASCII
 * identifier character before it, it skips any whitespace, line terminators, and comments, and:
 *   `(`  → a dynamic import: allowed only as import("<relative>") / import('<relative>') with a
 *          plain literal (no escapes, no line break) starting ./ ../ or / (not //), then `)`
 *   `.` ident `(` → refused (import.source(…), import.defer(…))
 * It also refuses an import or `from` followed by a quoted full URL (`x:` or `//`), and a \u escape
 * that spells a letter of `import` next to another one (an escaped `import` keyword).
 * Returns {allowed: [offset of each allowed literal], refused: [offset]}. Linear time.
 */
export function gateImports(src) {
  const n = src.length;
  const allowed = [];
  const refused = [];
  // Monotonic caches: offsets only grow, so each search resumes where the last one ended.
  const cache = { block: [-1, -1], line: [-1, -1] };
  const find = (kind, from, search) => {
    const c = cache[kind];
    if (from >= c[0] && from <= c[1]) return c[1];
    const at = search(from);
    cache[kind] = [from, at];
    return at;
  };
  const blockEnd = (from) => find('block', from, (p) => {
    const e = src.indexOf('*/', p);
    return e < 0 ? n : e + 2;
  });
  const lineEndAt = (from) => find('line', from, (p) => {
    while (p < n && !isLineEnd(src.charCodeAt(p))) p++;
    return p;
  });
  const gap = (j) => {
    for (;;) {
      const c = src.charCodeAt(j);
      if (isSpace(c)) j++;
      else if (c === 47 && src[j + 1] === '*') j = blockEnd(j + 2);
      else if (c === 47 && src[j + 1] === '/') j = lineEndAt(j);
      else if (src.startsWith('<!--', j) || src.startsWith('-->', j)) j = lineEndAt(j);
      else return j;
    }
  };
  const fullUrl = (s) => s.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
  // A quoted literal at j: [content, end] when plain (no backslash, no line break), else null.
  const plainLiteral = (j) => {
    const q = src[j];
    if (q !== '"' && q !== "'") return null;
    let k = j + 1;
    while (k < n && src[k] !== q) {
      const c = src.charCodeAt(k);
      if (c === 92 || isLineEnd(c)) return null;
      k++;
    }
    return k < n ? [src.slice(j + 1, k), k + 1] : null;
  };
  const quotedUrlAfter = (j) => {
    const q = src[j];
    if (q !== '"' && q !== "'" && q !== '`') return false;
    const end = src.indexOf(q, j + 1);
    return fullUrl(src.slice(j + 1, end < 0 ? n : Math.min(end, j + 2049)).replace(/\\/g, ''));
  };

  for (let at = src.indexOf('import'); at >= 0; at = src.indexOf('import', at + 1)) {
    if (at > 0 && isAsciiIdent(src.charCodeAt(at - 1))) continue;
    const j = gap(at + 6);
    if (src[j] === '(') {
      const k = gap(j + 1);
      const lit = plainLiteral(k);
      const relative = lit && (lit[0].startsWith('./') || lit[0].startsWith('../') || (lit[0].startsWith('/') && !lit[0].startsWith('//')));
      if (relative && src[gap(lit[1])] === ')') allowed.push(k);
      else refused.push(at);
    } else if (src[j] === '.') {
      const k = gap(j + 1);
      let e = k;
      while (e < n && isIdentPart(src.charCodeAt(e))) e++;
      if (e > k && src[gap(e)] === '(') refused.push(at);
    } else if (quotedUrlAfter(j)) refused.push(at);
  }
  for (let at = src.indexOf('from'); at >= 0; at = src.indexOf('from', at + 1)) {
    if (at > 0 && isAsciiIdent(src.charCodeAt(at - 1))) continue;
    if (quotedUrlAfter(gap(at + 4))) refused.push(at);
  }
  // \uXXXX or \u{…} spelling a letter of `import`, next to another such letter (raw or escaped).
  const LETTERS = 'import';
  const escAt = (p) => {
    if (src[p] !== '\\' || src[p + 1] !== 'u') return null;
    let hex;
    let end;
    if (src[p + 2] === '{') {
      end = src.indexOf('}', p + 3);
      if (end < 0 || end - p > 12) return null;
      hex = src.slice(p + 3, end);
      end++;
    } else {
      hex = src.slice(p + 2, p + 6);
      end = p + 6;
    }
    if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
    return [String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)), end];
  };
  for (let p = src.indexOf('\\u'); p >= 0; p = src.indexOf('\\u', p + 1)) {
    const e = escAt(p);
    if (!e || !LETTERS.includes(e[0])) continue;
    const before = src[p - 1];
    const after = escAt(e[1]);
    if ((before && LETTERS.includes(before)) || LETTERS.includes(src[e[1]] ?? '!') || (after && LETTERS.includes(after[0]))) refused.push(p);
  }
  return { allowed, refused };
}

/** Splits JS source into tokens: parallel arrays of type, start, end. Never throws. */
function tokenize(src) {
  const type = [];
  const start = [];
  const end = [];
  const push = (t, s, e) => {
    type.push(t);
    start.push(s);
    end.push(e);
  };
  const text = (k) => src.slice(start[k], end[k]);
  const tpl = []; // brace depth inside each open ${ … }
  const parens = []; // per open (: true when it follows if/while/for/with, so a / after its ) is a regex
  const braces = []; // per open {: true for a block, so a / after its } is a regex; false for an object
  let closedControl = false; // the last ) closed a control paren
  let closedBlock = false; // the last } closed a block
  const n = src.length;
  let i = 0;
  const lineEnd = (ch) => ch === '\n' || ch === '\r' || ch === ' ' || ch === ' ';
  if (src.startsWith('#!')) while (i < n && !lineEnd(src[i])) i++;

  const prevText = () => (type.length ? text(type.length - 1) : '');
  const afterDot = (k) => k > 0 && type[k - 1] === PUNCT && (text(k - 1) === '.' || text(k - 1) === '?.');
  const opensBlock = () => {
    const k = type.length - 1;
    if (k < 0) return true;
    const p = text(k);
    if (type[k] === PUNCT) return p === ';' || p === '{' || p === '}' || p === ')' || p === '=>';
    return type[k] === IDENT && !afterDot(k) && (p === 'else' || p === 'do' || p === 'try' || p === 'finally');
  };
  const regexOk = () => {
    const k = type.length - 1;
    if (k < 0) return true;
    const t = type[k];
    if (t === TPL_HEAD) return true;
    if (t === PUNCT) {
      const p = text(k);
      if (p === ')') return closedControl;
      if (p === '}') return closedBlock;
      return !(p === ']' || p === '++' || p === '--');
    }
    if (t === IDENT) {
      if (!REGEX_AFTER.has(text(k))) return false;
      const prev = k > 0 && type[k - 1] === PUNCT ? text(k - 1) : '';
      return prev !== '.' && prev !== '?.';
    }
    return false;
  };

  // Scans template text from j (just past ` or }); s is where the token starts.
  const template = (s, j) => {
    while (j < n) {
      const c = src[j];
      if (c === '\\') j += 2;
      else if (c === '`') {
        push(src[s] === '`' ? TPL_FULL : TPL_TAIL, s, j + 1);
        return j + 1;
      } else if (c === '$' && src[j + 1] === '{') {
        push(TPL_HEAD, s, j + 2);
        tpl.push(0);
        return j + 2;
      } else j++;
    }
    push(TPL_TAIL, s, n);
    return n;
  };

  while (i < n) {
    const c = src.charCodeAt(i);
    if (isSpace(c)) {
      i++;
    } else if (c === 47 /* / */) {
      const d = src.charCodeAt(i + 1);
      if (d === 47) {
        while (i < n && src[i] !== '\n' && src[i] !== '\r' && src[i] !== ' ' && src[i] !== ' ') i++;
      } else if (d === 42) {
        const close = src.indexOf('*/', i + 2);
        i = close < 0 ? n : close + 2;
      } else if (regexOk()) {
        const s = i;
        let inClass = false;
        i++;
        while (i < n) {
          const ch = src[i];
          if (ch === '\\') i += 2;
          else if (lineEnd(ch)) break;
          else if (inClass) {
            if (ch === ']') inClass = false;
            i++;
          } else if (ch === '[') {
            inClass = true;
            i++;
          } else if (ch === '/') {
            i++;
            break;
          } else i++;
        }
        while (i < n && isIdentPart(src.charCodeAt(i))) i++;
        push(REGEX, s, i);
      } else {
        push(PUNCT, i, i + 1);
        i++;
      }
    } else if (c === 34 || c === 39 /* " ' */) {
      const q = src[i];
      const s = i;
      i++;
      while (i < n && src[i] !== q && src[i] !== '\n' && src[i] !== '\r') {
        // A backslash escapes one character, or a whole \r\n line continuation.
        if (src[i] === '\\') i += src[i + 1] === '\r' && src[i + 2] === '\n' ? 3 : 2;
        else i++;
      }
      i = Math.min(n, i + 1);
      push(STRING, s, i);
    } else if (c === 96 /* ` */) {
      i = template(i, i + 1);
    } else if (c === 125 /* } */) {
      if (tpl.length && tpl[tpl.length - 1] === 0) {
        tpl.pop();
        i = template(i, i + 1);
      } else {
        if (tpl.length) tpl[tpl.length - 1]--;
        closedBlock = braces.length ? braces.pop() : true;
        push(PUNCT, i, i + 1);
        i++;
      }
    } else if (c === 123 /* { */) {
      if (tpl.length) tpl[tpl.length - 1]++;
      braces.push(opensBlock());
      push(PUNCT, i, i + 1);
      i++;
    } else if (c === 40 /* ( */) {
      const k = type.length - 1;
      const w = prevText();
      parens.push(k >= 0 && type[k] === IDENT && !afterDot(k) && (w === 'if' || w === 'while' || w === 'for' || w === 'with'));
      push(PUNCT, i, i + 1);
      i++;
    } else if (c === 41 /* ) */) {
      closedControl = parens.length ? parens.pop() : false;
      push(PUNCT, i, i + 1);
      i++;
    } else if (c === 46 /* . */ && src[i + 1] === '.' && src[i + 2] === '.') {
      push(PUNCT, i, i + 3);
      i += 3;
    } else if (c === 61 /* = */ && src[i + 1] === '>') {
      push(PUNCT, i, i + 2);
      i += 2;
    } else if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {
      const s = i;
      i++;
      while (i < n) {
        const d = src.charCodeAt(i);
        if (isIdentPart(d) || d === 46) i++;
        else if ((d === 43 || d === 45) && /[eE]/.test(src[i - 1]) && !/^0[xX]/.test(src.slice(s, i))) i++;
        else break;
      }
      push(NUM, s, i);
    } else if (isIdentStart(c)) {
      const s = i;
      i++;
      while (i < n && isIdentPart(src.charCodeAt(i))) i++;
      push(IDENT, s, i);
    } else if (c === 63 /* ? */ && src[i + 1] === '.' && !isDigit(src.charCodeAt(i + 2))) {
      push(PUNCT, i, i + 2);
      i += 2;
    } else if ((c === 43 || c === 45) && src.charCodeAt(i + 1) === c) {
      push(PUNCT, i, i + 2);
      i += 2;
    } else {
      push(PUNCT, i, i + 1);
      i++;
    }
  }
  return { type, start, end, text };
}

/** Cooks a string or no-substitution template literal's raw text (quotes included) to its value. */
function cook(raw) {
  const body = raw.slice(1, -1);
  if (!body.includes('\\')) return body;
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e[1] === '{') return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
    if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
    if (e in simple) return simple[e];
    if (e === '\n' || e === '\r\n' || e === '\r' || e === ' ' || e === ' ') return '';
    return e;
  });
}

/**
 * Finds a module's imports. Returns {imports, nonLiteral}:
 * imports: [{start, end, specifier, dynamic}] where [start, end) spans the specifier's literal, quotes
 * included (the worker replaces exactly that span); nonLiteral: [offset] of each `import(` that is
 * not exactly import("…") with one plain string (the loader refuses those).
 */
export function scanImports(src) {
  const { type, start, end, text } = tokenize(src);
  const imports = [];
  const nonLiteral = [];
  const count = type.length;
  const is = (k, t, v) => k < count && type[k] === t && (v === undefined || text(k) === v);
  const record = (k, dynamic) => imports.push({ start: start[k], end: end[k], specifier: cook(text(k)), dynamic });
  const refuse = (k) => nonLiteral.push(start[k]);

  // Matching } for every { in one pass, so clause scans jump instead of rescanning (linear time).
  const match = new Int32Array(count).fill(-1);
  const open = [];
  for (let k = 0; k < count; k++) {
    if (type[k] !== PUNCT) continue;
    const p = text(k);
    if (p === '{') open.push(k);
    else if (p === '}' && open.length) match[open.pop()] = k;
  }
  // An import clause from k: [default [, ]] ({ … } | * as name) from "x", or name from "x".
  // Returns the string's index, or -1 when it isn't that shape.
  const importClause = (k) => {
    let j = k;
    for (let n = 0; n < 2 && is(j, IDENT) && !(text(j) === 'from' && is(j + 1, STRING)); n++) j++;
    if (j > k && is(j, PUNCT, ',')) j++;
    if (is(j, PUNCT, '{')) {
      if (match[j] < 0) return -1;
      j = match[j] + 1;
    } else if (is(j, PUNCT, '*')) {
      if (!is(j + 1, IDENT, 'as')) return -1;
      j += 3;
    } else if (j === k) return -1;
    return is(j, IDENT, 'from') && is(j + 1, STRING) ? j + 1 : -1;
  };

  for (let k = 0; k < count; k++) {
    if (type[k] !== IDENT) continue;
    const word = text(k);
    if (word !== 'import' && word !== 'export') continue;
    const prev = k > 0 && type[k - 1] === PUNCT ? text(k - 1) : '';
    const property = prev === '.' || prev === '?.';
    if (word === 'import') {
      // Fail closed: an `import` the scanner can't read as one of the exact shapes below refuses
      // the program, so a lexer mistake can't let a URL through. Refused too: import(`x`),
      // import(x, opts), import.source(…)/import.defer(…), and calls or methods named import
      // (obj.import(x), { import(x) {} }, class fields named import).
      if (is(k + 1, PUNCT, '(')) {
        if (!property && is(k + 2, STRING) && is(k + 3, PUNCT, ')')) record(k + 2, true);
        else refuse(k);
      } else if (property) {
        // obj.import, not followed by a call: a plain property read
      } else if (is(k + 1, PUNCT, '.')) {
        if (!is(k + 2, IDENT, 'meta')) refuse(k);
      } else if (is(k + 1, STRING)) record(k + 1, false);
      else if (is(k + 1, PUNCT, ':')) {
        // { import: … }, a property key
      } else {
        const s = importClause(k + 1);
        if (s > 0) record(s, false);
        else refuse(k);
      }
    } else if (!property && is(k + 1, PUNCT, '*')) {
      let j = k + 2;
      if (is(j, IDENT, 'as')) j += 2;
      if (is(j, IDENT, 'from') && is(j + 1, STRING)) record(j + 1, false);
      else refuse(k);
    } else if (!property && is(k + 1, PUNCT, '{')) {
      const j = match[k + 1] + 1;
      if (j > 0 && is(j, IDENT, 'from') && is(j + 1, STRING)) record(j + 1, false);
      else if (j <= 0) refuse(k);
    }
  }
  return { imports, nonLiteral };
}

/** Line number (1-based) of an offset, for messages. */
const lineOf = (src, at) => src.slice(0, at).split('\n').length;

/**
 * A module's imports to rewrite, or a GT_BAD_PROGRAM. The raw-text gate decides what is safe; the
 * tokenizer only locates static imports for rewriting. Refused: anything the gate refuses, anything
 * the tokenizer can't classify, and any disagreement between them about dynamic imports.
 */
export function classifyImports(text, name = 'the program') {
  const refuse = (at) => gtError('GT_BAD_PROGRAM', `Couldn't load ${name}`,
    `${name} line ${lineOf(text, at)} has an import the loader can't follow; only import("./file.mjs") with one plain string loads.`,
    BUNDLE_FIX);
  const gate = gateImports(text);
  if (gate.refused.length) throw refuse(Math.min(...gate.refused));
  const { imports, nonLiteral } = scanImports(text);
  if (nonLiteral.length) throw refuse(nonLiteral[0]);
  const dynamic = imports.filter((i) => i.dynamic).map((i) => i.start);
  const allowed = new Set(gate.allowed);
  const mismatch = dynamic.find((s) => !allowed.has(s)) ?? gate.allowed.find((s) => !dynamic.includes(s));
  if (mismatch !== undefined) throw refuse(mismatch);
  return imports;
}

/**
 * Resolves one specifier against its module's URL. Throws GT_BAD_PROGRAM for a bare specifier, a full
 * URL, or a path that resolves off the module's origin (`/\evil`).
 */
export function resolveSpecifier(specifier, base, from = fileName(base)) {
  const bad = (why) => gtError('GT_BAD_PROGRAM', `Couldn't load ${from}`, why, BUNDLE_FIX);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier) || specifier.startsWith('//')) {
    throw bad(`${from} imports "${specifier}", a full URL; only relative paths and same-site paths load.`);
  }
  if (!(specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/'))) {
    throw bad(`${from} imports "${specifier}", a bare name that only a bundler can resolve.`);
  }
  const url = new URL(specifier, base);
  if (url.origin !== new URL(base).origin || !(url.protocol === 'http:' || url.protocol === 'https:')) {
    throw bad(`${from} imports "${specifier}", which leaves its own site.`);
  }
  return url.href;
}

// ── fetching ──

class TooBig extends Error {}

// Reads a body chunk by chunk; take(n) throws TooBig once the program's byte budget is spent, and the
// stream is cancelled there instead of read to the end.
async function readBody(res, progress, take) {
  if (!res.body?.getReader) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    take(bytes.length);
    progress.add(bytes.length);
    return bytes;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    try {
      take(value.length);
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err;
    }
    size += value.length;
    parts.push(value);
    progress.add(value.length);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return bytes;
}

function tracker(onProgress) {
  let loaded = 0;
  let total = 0;
  let unknown = false;
  const emit = () => onProgress?.({ loaded, total: unknown ? null : Math.max(total, loaded) });
  return {
    expect(res) {
      const len = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(len) && len > 0) total += len;
      else unknown = true;
      emit();
    },
    add(n) {
      loaded += n;
      emit();
    },
  };
}

/**
 * Loads a program. src must already be absolute and allowed (URL policy is the host's job).
 * Options: type ('module' | 'wasm' | null), fetch, signal, redirect (passed to fetch), onProgress({loaded, total}),
 * allowNonLiteral (the runner's own modules only: they import() the blob URLs they make),
 * allowUrl(url) (play.html's allowlist: checked before each fetch and on each final URL; off it is GT_BLOCKED_SRC),
 * integrity(url) (nitrocade's own chunks: each fetch carries that SRI hash; a URL with none is refused unfetched,
 * a failed check or a redirect is GT_LOAD_FAILED). redirect "manual" turns any redirect into GT_BLOCKED_SRC.
 * Resolves {type: 'module', entry, modules: [{url, text, imports: [{start, end, url}]}]}, deps listed
 * before the modules that import them, or {type: 'wasm', url, bytes}.
 * Fetches send no credentials; a response whose final URL left the request's origin is GT_BLOCKED_SRC.
 * Caps: LOAD_MAX_BYTES for all files together (enforced while streaming), LOAD_MAX_MODULES, LOAD_MAX_DEPTH.
 * Rejects with a GtError (GT_LOAD_FAILED, GT_CORS, GT_BAD_PROGRAM, GT_BLOCKED_SRC), or with the signal's reason when aborted.
 */
export async function loadProgram(src, opts = {}) {
  const { type = null, signal, redirect = 'follow', onProgress, allowNonLiteral = false, allowUrl = null, integrity = null } = opts;
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const entry = new URL(src).href;
  const entryName = fileName(entry);
  const progress = tracker(onProgress);
  if (type !== null && type !== 'module' && type !== 'wasm') {
    throw gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`, `type is "${type}"; it must be module or wasm.`,
      'set type="module" or type="wasm", or leave it out.');
  }

  let budget = LOAD_MAX_BYTES; // bytes left for every file of this program together
  const take = (n) => {
    budget -= n;
    if (budget < 0) throw new TooBig();
  };
  // At most LOAD_MAX_PARALLEL requests at once; the rest wait their turn.
  let running = 0;
  const queue = [];
  const slot = async () => {
    if (running >= LOAD_MAX_PARALLEL) await new Promise((r) => queue.push(r));
    running++;
  };
  const release = () => {
    running--;
    queue.shift()?.();
  };
  const tooBig = () => gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`,
    `${entryName} and its imports are over ${LOAD_MAX_BYTES / 1048576} MB.`, 'make it smaller: bundle and minify it, and load big assets separately.');

  const fetchFile = async (url, importer) => {
    await slot();
    try {
      return await fetchOne(url, importer);
    } finally {
      release();
    }
  };
  const offList = (name, where, url) => gtError('GT_BLOCKED_SRC', `Won't run ${name} from ${new URL(url).host}`,
    `${name}${where} isn't on this page's allowlist.`, 'ask the site owner to add it to the allowlist.');
  const fetchOne = async (url, importer) => {
    const name = fileName(url);
    const where = importer ? ` (imported by ${importer})` : '';
    let res;
    if (signal?.aborted) throw signal.reason;
    if (allowUrl && !allowUrl(url)) throw offList(name, where, url);
    const init = { signal, redirect, credentials: 'omit' };
    if (integrity) {
      init.integrity = integrity(url);
      if (!init.integrity) {
        throw gtError('GT_LOAD_FAILED', `Couldn't load ${entryName}`, `${name}${where} isn't one of the files this version of nitrocade was built with.`,
          'reload the page; if it keeps happening, pin an exact nitrocade version.');
      }
    }
    try {
      res = await doFetch(url, init);
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      if (integrity) {
        throw gtError('GT_LOAD_FAILED', `Couldn't load ${entryName}`,
          `${name}${where} failed its integrity check (its bytes aren't the ones this version was built with), or couldn't be fetched.`,
          'reload the page; if it keeps happening, pin an exact nitrocade version.');
      }
      throw gtError('GT_CORS', `Couldn't load ${importer ? name : entryName}`,
        `the browser couldn't fetch ${name}${where}: you may be offline, or the server doesn't allow other sites (CORS).`,
        "check you're online; if the file is on another site, serve it with Access-Control-Allow-Origin or host it beside the page.");
    }
    if (res.type === 'opaqueredirect') {
      throw gtError('GT_BLOCKED_SRC', `Couldn't load ${importer ? name : entryName}`, `${name}${where} redirected, and this page doesn't follow redirects for it.`,
        'link to the file itself, with no redirect.');
    }
    if (!res.ok) {
      throw gtError('GT_LOAD_FAILED', `Couldn't load ${importer ? name : entryName}`,
        importer ? `the server answered ${res.status} for ${name}${where}.` : `the server answered ${res.status}.`,
        'check the src URL.');
    }
    // A redirect may not take the program to another site: its imports would resolve there.
    let final = url;
    try {
      if (res.url) final = new URL(res.url).href;
    } catch {
      final = '';
    }
    if (!final || new URL(final).origin !== new URL(url).origin) {
      res.body?.cancel?.().catch(() => {});
      throw gtError('GT_BLOCKED_SRC', `Couldn't load ${importer ? name : entryName}`,
        `${name} redirected to another site${final ? ` (${new URL(final).origin})` : ''}.`,
        'serve it from its own site, with no redirect to another one.');
    }
    if (allowUrl && !allowUrl(final)) {
      res.body?.cancel?.().catch(() => {});
      throw offList(name, where, final);
    }
    if (integrity && final !== url) {
      // A chunk's hash is keyed by its URL, and its imports resolve against where it landed.
      res.body?.cancel?.().catch(() => {});
      throw gtError('GT_LOAD_FAILED', `Couldn't load ${entryName}`, `${name}${where} redirected; nitrocade's own files load from one exact place.`,
        'reload the page; if it keeps happening, pin an exact nitrocade version.');
    }
    const len = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(len) && len > budget) {
      res.body?.cancel?.().catch(() => {});
      throw tooBig();
    }
    progress.expect(res);
    let bytes;
    try {
      bytes = await readBody(res, progress, take);
    } catch (err) {
      if (err instanceof TooBig) throw tooBig();
      if (signal?.aborted) throw signal.reason ?? err;
      throw gtError('GT_LOAD_FAILED', `Couldn't load ${importer ? name : entryName}`,
        `the download of ${name} stopped partway.`, 'Retry.');
    }
    return { bytes, base: final };
  };

  const first = await fetchFile(entry, null);
  const isWasm = WASM_MAGIC.every((b, i) => first.bytes[i] === b);
  const kind = programType(entry, type) ?? (isWasm ? 'wasm' : 'module');
  if (kind === 'wasm') {
    if (!isWasm) {
      throw gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`, `${entryName} isn't a WebAssembly file.`,
        'check the src URL, or set type="module" if it is JavaScript.');
    }
    return { type: 'wasm', url: entry, bytes: first.bytes };
  }

  // Module graph: fetch each file once, in parallel, as soon as an importer names it.
  const nodes = new Map(); // url → Promise<{ok, value | error}>
  const limit = (why) => gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`, why, BUNDLE_FIX);
  const parse = ({ bytes, base }, url, depth) => {
    const text = decoder.decode(bytes);
    const name = fileName(url);
    const imports = allowNonLiteral ? scanImports(text).imports : classifyImports(text, name);
    const deps = imports.map((imp) => ({ start: imp.start, end: imp.end, url: resolveSpecifier(imp.specifier, base, name) }));
    // Caps are checked before any of this module's imports is requested.
    const fresh = new Set(deps.map((d) => d.url).filter((u) => !nodes.has(u)));
    if (nodes.size + fresh.size > LOAD_MAX_MODULES) throw limit(`${entryName} imports more than ${LOAD_MAX_MODULES} files.`);
    if (fresh.size && depth + 1 > LOAD_MAX_DEPTH) throw limit(`${entryName}'s imports nest more than ${LOAD_MAX_DEPTH} deep.`);
    for (const d of deps) visit(d.url, name, depth + 1);
    return { url, text, imports: deps };
  };
  const visit = (url, importer, depth, file = null) => {
    if (nodes.has(url)) return;
    nodes.set(url, (async () => {
      try {
        return { ok: true, value: parse(file ?? (await fetchFile(url, importer)), url, depth) };
      } catch (error) {
        return { ok: false, error };
      }
    })());
  };
  visit(entry, null, 0, first);
  for (let size = 0; size !== nodes.size;) {
    size = nodes.size;
    await Promise.all(nodes.values());
  }
  const results = new Map();
  for (const [url, p] of nodes) results.set(url, await p);

  // Depth-first from the entry, iteratively: the first failure in import order wins; a back edge is
  // a cycle; a path longer than LOAD_MAX_DEPTH is refused.
  const order = [];
  const state = new Map(); // url → 1 on the stack, 2 done
  const stack = []; // [url, index of the next import to follow]
  const enter = (url) => {
    const r = results.get(url);
    if (!r.ok) throw r.error;
    if (stack.length >= LOAD_MAX_DEPTH + 1) throw limit(`${entryName}'s imports nest more than ${LOAD_MAX_DEPTH} deep.`);
    state.set(url, 1);
    stack.push([url, 0]);
  };
  enter(entry);
  while (stack.length) {
    const top = stack[stack.length - 1];
    const node = results.get(top[0]).value;
    if (top[1] < node.imports.length) {
      const next = node.imports[top[1]++].url;
      const s = state.get(next);
      if (s === 1) {
        const path = stack.map(([u]) => u);
        const loop = [...path.slice(path.indexOf(next)), next].map(fileName).join(' → ');
        throw gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`, `its imports go in a circle: ${loop}.`, BUNDLE_FIX);
      }
      if (s !== 2) enter(next);
    } else {
      stack.pop();
      state.set(top[0], 2);
      order.push(node);
    }
  }
  return { type: 'module', entry, modules: order };
}
