// The release check (docs/plans/game-term.md → Phase 8a). Run by the publish workflow after the build, and by
// scripts/release-check.test.mjs on the README. Exit 1 lists every problem.
//   README   the warnings a reader must see: `trusted` runs with full page powers (never on a user-supplied src);
//            a ws:/wss: origin in `net` gets the visitor's cookies on the handshake in Firefox and WebKit;
//            the modulepreload line; the bundler note (copy sandbox.html and the chunks beside the bundle)
//   dist     built, and its baked version is package.json's
//   pack     `npm pack --dry-run` lists dist/, README.md, README.html, LICENSE, package.json and nothing else
// Usage: node scripts/release-check.mjs [--no-pack]

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

/** Problems in README.html's text (tags and entities folded to plain text). */
export function checkReadme(html) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
  const need = [
    [/trusted/i.test(text) && /full page powers/i.test(text) && /never on a user-supplied src/i.test(text), 'the trusted warning ("full page powers, never on a user-supplied src")'],
    [/modulepreload/.test(text), 'the modulepreload line'],
    [/sandbox\.html/.test(text) && /copy/i.test(text) && /beside the bundle/i.test(text), 'the bundler note (copy sandbox.html and the chunks beside the bundle)'],
    [/ws:/.test(text) && /wss:/.test(text) && /cookies/i.test(text) && /Firefox and WebKit/.test(text), 'the ws:/wss: cookie warning for Firefox and WebKit'],
    [/MIT/.test(text), 'the MIT license'],
  ];
  return need.filter(([ok]) => !ok).map(([, what]) => `README.html is missing ${what}`);
}

export function check({ pack = true } = {}) {
  const problems = [];
  if (!existsSync(new URL('README.html', ROOT))) problems.push('README.html is missing');
  else problems.push(...checkReadme(read('README.html')));
  const md = existsSync(new URL('README.md', ROOT)) ? read('README.md') : '';
  if (!/full page powers/i.test(md) || !/Firefox and WebKit/.test(md)) problems.push('README.md (what npm shows) is missing the trusted or ws cookie warning');
  const version = JSON.parse(read('package.json')).version;
  if (!existsSync(new URL('dist/game-term.js', ROOT))) problems.push('dist/ is not built: run node scripts/build.mjs');
  else if (!read('dist/game-term.js').includes(`const VERSION = '${version}';`)) problems.push(`dist/game-term.js does not bake version ${version}`);
  if (pack && problems.length === 0) {
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: fileURLToPath(ROOT), encoding: 'utf8' });
    if (r.status !== 0) problems.push(`npm pack failed: ${r.stderr.trim().slice(0, 200)}`);
    else {
      const files = JSON.parse(r.stdout)[0].files.map((f) => f.path);
      const stray = files.filter((f) => !/^dist\//.test(f) && !['README.md', 'README.html', 'LICENSE', 'package.json'].includes(f));
      if (stray.length) problems.push(`the package would ship ${stray.join(', ')}`);
      for (const want of ['dist/game-term.js', 'dist/term-worker.js', 'dist/sandbox.html', 'dist/play.html', 'README.md', 'README.html', 'LICENSE']) if (!files.includes(want)) problems.push(`the package is missing ${want}`);
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = check({ pack: !process.argv.includes('--no-pack') });
  if (problems.length) {
    console.error(`release-check: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}\n  fix: edit the README or run node scripts/build.mjs, then rerun node scripts/release-check.mjs`);
    process.exit(1);
  }
  console.log('release-check: ok');
}
