// The program worker's script: what the host hands the sandbox to make the worker from (src/host/spawn.mjs).
// A classic blob worker takes one init message, links the runner modules it was sent into blob URLs
// (linkModules), import()s the runner, and calls its run(). Kept apart from runner/js.mjs so the built
// entry carries this small piece (the host needs workerSource() at start) and not the whole runner,
// which loads as a hash-checked chunk (scripts/build.mjs).

/**
 * Rewrites each module's import specifiers to the blob URLs of its dependencies, deepest first.
 * modules: [{url, text, imports: [{start, end, url}]}]; toUrl(text, url) makes one module's URL.
 * Returns {entry, names}: the entry's URL and a Map from made URL back to source URL.
 * Self-contained (no outer references) because workerSource() inlines it by its source text.
 */
export function linkModules(modules, entry, toUrl) {
  const byUrl = new Map(modules.map((m) => [m.url, m]));
  const made = new Map();
  const names = new Map();
  const open = new Set(); // on the stack, its imports being made
  const stack = [entry]; // iterative, so a long chain can't overflow the call stack
  while (stack.length) {
    const url = stack[stack.length - 1];
    if (made.has(url)) {
      stack.pop();
      continue;
    }
    const m = byUrl.get(url);
    if (!m) throw new Error(`module ${url} was not sent`);
    const missing = m.imports.filter((imp) => !made.has(imp.url));
    if (missing.length) {
      if (open.has(url)) throw new Error(`import cycle at ${url}`);
      open.add(url);
      for (const imp of missing) {
        if (open.has(imp.url)) throw new Error(`import cycle at ${imp.url}`);
        stack.push(imp.url);
      }
      continue;
    }
    const imports = [...m.imports].sort((a, b) => a.start - b.start);
    let text = '';
    let at = 0;
    for (const imp of imports) {
      text += m.text.slice(at, imp.start) + JSON.stringify(made.get(imp.url));
      at = imp.end;
    }
    text += m.text.slice(at);
    const out = toUrl(text, url);
    made.set(url, out);
    names.set(out, url);
    open.delete(url);
    stack.pop();
  }
  return { entry: made.get(entry), names };
}

// The classic worker's whole script: takes one init, links the runner it was sent, and hands over.
// Self-contained for the same reason as linkModules.
function bootstrap(scope, link) {
  const apply = Reflect.apply; // captured before any program code, like the runner's own
  const post = MessagePort.prototype.postMessage;
  scope.onmessage = async (e) => {
    scope.onmessage = null;
    const init = e.data;
    const toUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    try {
      const runner = await import(link(init.runner.modules, init.runner.entry, toUrl).entry);
      await runner.run(scope, init);
    } catch (err) {
      const error = { name: String(err?.name ?? 'Error'), message: String(err?.message ?? err), stack: String(err?.stack ?? '') };
      apply(post, init.control, [{ t: 'crash', runId: init.runId, token: init.token, error }]);
    }
  };
}

/** Source text of the program worker: a classic script, to be made into a blob worker. */
export function workerSource() {
  return `'use strict';\nconst linkModules = ${linkModules};\n(${bootstrap})(self, linkModules);\n`;
}
