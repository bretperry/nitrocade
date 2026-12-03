// Program loader: fetches a program's `src` (and, for a JS module, its static import graph) so errors
// carry the real HTTP status and the poster can show byte progress. Runs in the top document; the
// sources go to the program worker, which makes its own blob URLs (src/runner/js.mjs linkModules).
// Contract: docs/plans/game-term.md → API → Program loading.
//
// Followed: literal `import`/`export … from` and literal `import()` specifiers that are relative
// (`./x`, `../x`) or same-origin paths (`/x.mjs`). Refused as GT_BAD_PROGRAM: a bare specifier, a full
// URL (`https:`, `//host`), a non-literal `import()`, or an import cycle (blob URLs can't point at each
// other). The lexer skips strings, template literals, regex literals, and comments.

const decoder = new TextDecoder();
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const BUNDLE_FIX = 'bundle it (esbuild --bundle).';

/** An error the element shows on its Error card: {code, message, why, fix}. */
export function gtError(code, message, why, fix) {
  return Object.assign(new Error(message), { name: 'GtError', code, why, fix });
}

/** Last path segment of a URL, for messages ("snake.mjs"). */
export function fileName(url) {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)) || new URL(url).host;
  } catch {
    return String(url);
  }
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

// After these words a `/` starts a regex, not a division.
const REGEX_AFTER = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do',
  'else', 'yield', 'await',
]);

const isIdentStart = (c) =>
  (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 95 || c === 35 || c === 92 || c > 127;
const isIdentPart = (c) => isIdentStart(c) || (c >= 48 && c <= 57);
const isDigit = (c) => c >= 48 && c <= 57;
const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x2028 || c === 0x2029 || c === 0xfeff;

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
  const n = src.length;
  let i = 0;
  if (src.startsWith('#!')) while (i < n && src[i] !== '\n') i++;

  const regexOk = () => {
    const k = type.length - 1;
    if (k < 0) return true;
    const t = type[k];
    if (t === TPL_HEAD) return true;
    if (t === PUNCT) {
      const p = text(k);
      return !(p === ')' || p === ']' || p === '++' || p === '--');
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
          else if (ch === '\n' || ch === '\r') break;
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
      while (i < n && src[i] !== q && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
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
        push(PUNCT, i, i + 1);
        i++;
      }
    } else if (c === 123 /* { */) {
      if (tpl.length) tpl[tpl.length - 1]++;
      push(PUNCT, i, i + 1);
      i++;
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
 * included (the worker replaces exactly that span); nonLiteral: [offset] of each `import(` whose
 * argument is not a plain literal.
 */
export function scanImports(src) {
  const { type, start, end, text } = tokenize(src);
  const imports = [];
  const nonLiteral = [];
  const count = type.length;
  const is = (k, t, v) => k < count && type[k] === t && (v === undefined || text(k) === v);
  const literal = (k) => is(k, STRING) || is(k, TPL_FULL);
  const record = (k, dynamic) => imports.push({ start: start[k], end: end[k], specifier: cook(text(k)), dynamic });
  // From k, finds `from "x"` at brace depth 0 inside an import/export clause; returns the string's index.
  const fromClause = (k) => {
    let depth = 0;
    for (; k < count; k++) {
      if (type[k] === PUNCT) {
        const p = text(k);
        if (p === '{') depth++;
        else if (p === '}') depth--;
        else if (!(p === ',' || p === '*')) return -1;
        if (depth < 0) return -1;
      } else if (type[k] === IDENT) {
        if (depth === 0 && text(k) === 'from' && is(k + 1, STRING)) return k + 1;
      } else if (!(type[k] === STRING && depth > 0)) return -1;
    }
    return -1;
  };
  const matchingParen = (k) => {
    let depth = 0;
    for (; k < count; k++) {
      if (type[k] !== PUNCT) continue;
      const p = text(k);
      if (p === '(') depth++;
      else if (p === ')' && --depth === 0) return k;
    }
    return -1;
  };

  for (let k = 0; k < count; k++) {
    if (type[k] !== IDENT) continue;
    const word = text(k);
    if (word !== 'import' && word !== 'export') continue;
    const prev = k > 0 && type[k - 1] === PUNCT ? text(k - 1) : '';
    if (prev === '.' || prev === '?.') continue; // a property named import/export
    if (word === 'import') {
      if (is(k + 1, PUNCT, '.')) continue; // import.meta
      if (is(k + 1, PUNCT, '(')) {
        const close = matchingParen(k + 1);
        if (close === k + 2) continue; // `import()` is a method name, not a call
        if (close > 0 && is(close + 1, PUNCT, '{')) continue; // a method named import
        if (literal(k + 2) && (is(k + 3, PUNCT, ')') || is(k + 3, PUNCT, ','))) record(k + 2, true);
        else nonLiteral.push(start[k]);
        continue;
      }
      if (is(k + 1, STRING)) {
        record(k + 1, false);
        continue;
      }
      const s = fromClause(k + 1);
      if (s > 0) record(s, false);
    } else if (is(k + 1, PUNCT, '*') || is(k + 1, PUNCT, '{')) {
      let j = k + 2;
      if (text(k + 1) === '*') {
        if (is(j, IDENT, 'as')) j += 2;
      } else {
        let depth = 1;
        while (j < count && depth > 0) {
          if (is(j, PUNCT, '{')) depth++;
          else if (is(j, PUNCT, '}')) depth--;
          j++;
        }
      }
      if (is(j, IDENT, 'from') && is(j + 1, STRING)) record(j + 1, false);
    }
  }
  return { imports, nonLiteral };
}

/** Line number (1-based) of an offset, for messages. */
const lineOf = (src, at) => src.slice(0, at).split('\n').length;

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

async function readBody(res, progress) {
  if (!res.body?.getReader) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    progress.add(bytes.length);
    return bytes;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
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
 * allowNonLiteral (the runner's own modules only: they import() the blob URLs they make).
 * Resolves {type: 'module', entry, modules: [{url, text, imports: [{start, end, url}]}]}, deps listed
 * before the modules that import them, or {type: 'wasm', url, bytes}.
 * Rejects with a GtError (GT_LOAD_FAILED, GT_CORS, GT_BAD_PROGRAM), or with the signal's reason when aborted.
 */
export async function loadProgram(src, opts = {}) {
  const { type = null, signal, redirect = 'follow', onProgress, allowNonLiteral = false } = opts;
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const entry = new URL(src).href;
  const entryName = fileName(entry);
  const progress = tracker(onProgress);
  if (type !== null && type !== 'module' && type !== 'wasm') {
    throw gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`, `type is "${type}"; it must be module or wasm.`,
      'set type="module" or type="wasm", or leave it out.');
  }

  const fetchFile = async (url, importer) => {
    const name = fileName(url);
    const where = importer ? ` (imported by ${importer})` : '';
    let res;
    try {
      res = await doFetch(url, { signal, redirect });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      throw gtError('GT_CORS', `Couldn't load ${importer ? name : entryName}`,
        `the browser couldn't fetch ${name}${where}: you may be offline, or the server doesn't allow other sites (CORS).`,
        "check you're online; if the file is on another site, serve it with Access-Control-Allow-Origin or host it beside the page.");
    }
    if (!res.ok) {
      throw gtError('GT_LOAD_FAILED', `Couldn't load ${importer ? name : entryName}`,
        importer ? `the server answered ${res.status} for ${name}${where}.` : `the server answered ${res.status}.`,
        'check the src URL.');
    }
    progress.expect(res);
    let bytes;
    try {
      bytes = await readBody(res, progress);
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      throw gtError('GT_LOAD_FAILED', `Couldn't load ${importer ? name : entryName}`,
        `the download of ${name} stopped partway.`, 'Retry.');
    }
    return { bytes, base: res.url || url };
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
  const parse = ({ bytes, base }, url) => {
    const text = decoder.decode(bytes);
    const { imports, nonLiteral } = scanImports(text);
    const name = fileName(url);
    if (nonLiteral.length && !allowNonLiteral) {
      throw gtError('GT_BAD_PROGRAM', `Couldn't load ${name}`,
        `${name} line ${lineOf(text, nonLiteral[0])} has an import() whose target is worked out at run time.`, BUNDLE_FIX);
    }
    const deps = imports.map((imp) => ({ start: imp.start, end: imp.end, url: resolveSpecifier(imp.specifier, base, name) }));
    for (const d of deps) visit(d.url, name);
    return { url, text, imports: deps };
  };
  const visit = (url, importer, file = null) => {
    if (nodes.has(url)) return;
    nodes.set(url, (async () => {
      try {
        return { ok: true, value: parse(file ?? (await fetchFile(url, importer)), url) };
      } catch (error) {
        return { ok: false, error };
      }
    })());
  };
  visit(entry, null, first);
  for (let size = 0; size !== nodes.size;) {
    size = nodes.size;
    await Promise.all(nodes.values());
  }
  const results = new Map();
  for (const [url, p] of nodes) results.set(url, await p);

  // Depth-first from the entry: the first failure in import order wins; a back edge is a cycle.
  const order = [];
  const state = new Map(); // url → 1 visiting, 2 done
  const stack = [];
  const walk = (url) => {
    const r = results.get(url);
    if (!r.ok) throw r.error;
    state.set(url, 1);
    stack.push(url);
    for (const d of r.value.imports) {
      const s = state.get(d.url);
      if (s === 1) {
        const loop = [...stack.slice(stack.indexOf(d.url)), d.url].map(fileName).join(' → ');
        throw gtError('GT_BAD_PROGRAM', `Couldn't load ${entryName}`, `its imports go in a circle: ${loop}.`, BUNDLE_FIX);
      }
      if (s !== 2) walk(d.url);
    }
    stack.pop();
    state.set(url, 2);
    order.push(r.value);
  };
  walk(entry);
  return { type: 'module', entry, modules: order };
}
