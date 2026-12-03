// A small ES-module bundler for this repo's own source (zero deps, deterministic). It handles exactly the
// forms src/ uses, and fails loudly on anything else, so a new form can't slip through half-bundled:
//   import { a, b as c } from './x.mjs';   import * as P from './x.mjs';   (also multi-line)
//   export const|let|var|function|async function|class NAME ...;   export { A } from './x.mjs';
// Each module becomes a function scope run once, in dependency order (no cycles); an import becomes a
// destructure of that scope's result. No renaming, so Function.prototype.toString of a function (the
// program worker's source is made that way) is the source text, unchanged. Not a general bundler.
//
// bundle(entry, {read, edits}) → {text, modules}
//   read(rel)        source text of a module, by path under src/
//   edits[rel]       [[from, to], ...] exact-text replacements applied before parsing; `%ID(path)%` in `to` names
//                    another module's scope variable, and `deps` adds a dependency the text no longer shows
//   classic          true: a classic script (no exports; `import.meta` refused); false: an ES module whose exports
//                    are the entry's

import { posix } from 'node:path';

const IMPORT = /^import\s+(?:\*\s+as\s+(\w+)|\{([^}]*)\})\s+from\s+(['"])([^'"\n]+)\3;[ \t]*$/gm;
const REEXPORT = /^export\s+\{([^}]*)\}\s+from\s+(['"])([^'"\n]+)\2;[ \t]*$/gm;
const EXPORT_DECL = /^export\s+((?:async\s+)?function\s*\*?|class|const|let|var)\s+(\w+)/gm;
const ANY_IMPORT_EXPORT = /^(?:import|export)\b/gm;

const ident = (rel) => `$${rel.replace(/\.mjs$/, '').replace(/[^A-Za-z0-9]/g, '_')}`;

function specifiers(list, rel) {
  return list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(s);
    if (!m) throw new Error(`${rel}: can't read the import/export item "${s}"`);
    return { name: m[1], local: m[2] ?? m[1] };
  });
}

/** Parses one module's text into {body, imports: [{spec, names | ns}], exports: [name]}. */
export function parseModule(text, rel) {
  const imports = [];
  const exports = [];
  let body = text.replace(IMPORT, (_, ns, list, _q, spec) => {
    imports.push(ns ? { spec, ns } : { spec, names: specifiers(list, rel) });
    return '';
  });
  body = body.replace(REEXPORT, (_, list, _q, spec) => {
    const names = specifiers(list, rel);
    imports.push({ spec, names: names.map((n) => ({ name: n.name, local: n.name })) });
    for (const n of names) {
      if (n.local !== n.name) throw new Error(`${rel}: export { ${n.name} as ${n.local} } from isn't handled`);
      exports.push(n.name);
    }
    return '';
  });
  body = body.replace(EXPORT_DECL, (_, kind, name) => {
    exports.push(name);
    return `${kind} ${name}`;
  });
  // Anything of those shapes left at the start of a line is a form this bundler doesn't know.
  for (const m of body.matchAll(ANY_IMPORT_EXPORT)) {
    const line = body.slice(m.index, body.indexOf('\n', m.index)).trim();
    if (/^import\s*[(.]/.test(line)) continue; // a dynamic import or import.meta statement, not a declaration
    throw new Error(`${rel}: a module form the bundler doesn't handle: ${line.slice(0, 80)}`);
  }
  return { body, imports, exports: [...new Set(exports)] };
}

/**
 * @param {string} entry path under src/ of the entry module
 * @param {{read: (rel: string) => string, edits?: Record<string, {replace?: string[][], deps?: string[]}>, classic?: boolean, header?: string}} o
 */
export function bundle(entry, { read, edits = {}, classic = false, header = '' }) {
  const parsed = new Map();
  const order = [];
  const visiting = new Set();
  const textOf = (rel) => {
    let text = read(rel);
    for (const [from, to] of edits[rel]?.replace ?? []) {
      if (!text.includes(from)) throw new Error(`${rel}: the build edit for "${from.slice(0, 50)}" matched nothing`);
      text = text.split(from).join(to);
    }
    return text;
  };
  const visit = (rel) => {
    if (parsed.has(rel)) return;
    if (visiting.has(rel)) throw new Error(`import cycle at ${rel}`);
    visiting.add(rel);
    const mod = parseModule(textOf(rel), rel);
    mod.imports = mod.imports.map((imp) => {
      if (!imp.spec.startsWith('.')) throw new Error(`${rel}: bare or URL import "${imp.spec}" (zero dependencies)`);
      return { ...imp, rel: posix.join(posix.dirname(rel), imp.spec) };
    });
    mod.deps = [...mod.imports.map((i) => i.rel), ...(edits[rel]?.deps ?? [])];
    for (const dep of mod.deps) visit(dep);
    visiting.delete(rel);
    parsed.set(rel, mod);
    order.push(rel);
  };
  visit(entry);

  const out = [];
  for (const rel of order) {
    const mod = parsed.get(rel);
    for (const imp of mod.imports) {
      const dep = parsed.get(imp.rel);
      if (!imp.ns) for (const n of imp.names) if (!dep.exports.includes(n.name)) throw new Error(`${rel}: ${imp.rel} doesn't export ${n.name}`);
    }
    if (classic && /\bimport\.meta\b/.test(mod.body)) throw new Error(`${rel}: import.meta in a classic script`);
    const pre = mod.imports.map((imp) => (imp.ns
      ? `const ${imp.ns} = ${ident(imp.rel)};`
      : `const { ${imp.names.map((n) => (n.name === n.local ? n.name : `${n.name}: ${n.local}`)).join(', ')} } = ${ident(imp.rel)};`));
    const body = mod.body.replace(/%ID\(([^)]+)\)%/g, (_, p) => {
      if (!parsed.has(p)) throw new Error(`${rel}: %ID(${p})% names a module that isn't in the bundle`);
      return ident(p);
    });
    out.push(`// ---- ${rel}\nconst ${ident(rel)} = (() => {\n${pre.join('\n')}${pre.length ? '\n' : ''}${body.replace(/^\n+/, '').replace(/\s+$/, '')}\nreturn { ${mod.exports.join(', ')} };\n})();\n`);
  }
  const last = parsed.get(entry);
  const tail = classic || !last.exports.length ? '' : `export const { ${last.exports.join(', ')} } = ${ident(entry)};\n`;
  const text = `${header}${classic ? "'use strict';\n" : ''}${out.join('\n')}${tail}`;
  return { text, modules: order };
}
