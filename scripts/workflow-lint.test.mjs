// Workflow lint (docs/plans/game-term.md → Abuse: token holder, CI job holding secrets). Plain text
// checks over .github/workflows/*.yml, no YAML parser (zero deps):
//   - no pull_request_target (a fork's PR would run with this repo's secrets)
//   - no long-lived npm token: no NPM_TOKEN, NODE_AUTH_TOKEN, or _authToken string anywhere, comments included
//   - no self-hosted runner, no secret of any kind (secrets.*), no registry-url (setup-node would write a token placeholder)
//   - every `uses:` pinned by a full 40-hex commit SHA
//   - id-token: write only on the one job that publishes, never at workflow level
//   - the publishing job: tags only, and only the strict release tag v<MAJOR>.<MINOR>.<PATCH>; contents: read; a protected
//     environment; a check of the tag shape, a check that it equals package.json's version, a check that the commit is on
//     main; npm installed at an exact version before the publish; the publish is `npm publish --provenance` (no npx,
//     pnpm, or yarn publish)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../.github/workflows/', import.meta.url);
const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);

const STRICT_TAGS = /^\s*tags:\s*\[\s*['"]v\[0-9\]\+\.\[0-9\]\+\.\[0-9\]\+['"]\s*\]\s*$/m;
const TAG_SHAPE_CHECK = /GITHUB_REF_NAME\}?"?\s*=~\s*\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/;
const VERSION_CHECK = /require\('\.\/package\.json'\)\.version[\s\S]*test\s+"v\$\{version\}"\s*=\s*"\$\{GITHUB_REF_NAME\}"/;
const MAIN_CHECK = /merge-base --is-ancestor\b.*origin\/main/;
const PINNED_NPM = /npm install (?:-g|--global) npm@\d+\.\d+\.\d+\s*$/m;

/** The text of each job under `jobs:` (two-space-indented keys), by name. */
function jobs(code) {
  const at = code.search(/^jobs:\s*$/m);
  if (at < 0) return {};
  const body = code.slice(at).split('\n').slice(1);
  const out = {};
  let name = null;
  for (const line of body) {
    const m = /^ {2}([\w-]+):\s*$/.exec(line);
    if (m) {
      name = m[1];
      out[name] = '';
    } else if (name) out[name] += `${line}\n`;
  }
  return out;
}

/** Problems in a workflow's text; [] when it passes. */
export function lint(text) {
  const out = [];
  const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  if (/\bpull_request_target\b/.test(code)) out.push('pull_request_target');
  if (/NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/.test(text)) out.push('long-lived npm token');
  if (/runs-on:.*self-hosted/.test(code)) out.push('self-hosted runner');
  if (/\bsecrets\.[A-Za-z_]/.test(code)) out.push('secret reference');
  if (/\bregistry-url\s*:/.test(code)) out.push('registry-url');
  for (const m of code.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
    if (!m[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(m[1])) out.push(`unpinned action ${m[1]}`);
  }
  // id-token at workflow level: in the top-level permissions block (a col-0 key and its indented lines or inline map)
  const top = /^permissions:(.*)\n((?:[ \t]+.*\n|\n)*)/m.exec(`${code}\n`);
  if (top && /id-token/.test(top[1] + top[2])) out.push('id-token at workflow level');
  const byJob = jobs(code);
  const idJobs = Object.entries(byJob).filter(([, b]) => /id-token:\s*write/.test(b)).map(([n]) => n);
  const publishing = Object.entries(byJob).filter(([, b]) => /\bpublish\b/.test(b.replace(/name:.*|#.*/g, ''))).map(([n]) => n);
  if (idJobs.length > 1) out.push('id-token: write on more than one job');
  for (const n of idJobs) if (!publishing.includes(n)) out.push(`id-token: write on ${n}, which does not publish`);
  for (const [i] of [...code.matchAll(/\b(?:npm|pnpm|yarn|npx)\b[^\n]*\bpublish\b/g)].map((m) => [m.index, m[0]])) {
    const line = code.slice(code.lastIndexOf('\n', i) + 1, code.indexOf('\n', i));
    if (!/^\s*-?\s*(?:run:\s*)?npm publish\b/.test(line)) {
      out.push('publish not via the pinned npm');
      break;
    }
  }
  if (publishing.length || /\bnpm publish\b/.test(code)) {
    if (!/--provenance\b/.test(code)) out.push('publish without --provenance');
    if (!idJobs.length) out.push('publish without id-token: write');
    if (!publishing.some((n) => /contents:\s*read/.test(byJob[n]))) out.push('publish without contents: read');
    if (!MAIN_CHECK.test(code)) out.push('publish without a check that the tag is on main');
    if (!VERSION_CHECK.test(code)) out.push('publish without the tag == package.json version check');
    if (!TAG_SHAPE_CHECK.test(code)) out.push('publish without the strict tag shape check');
    if (!/^\s*environment:/m.test(code)) out.push('publish without a protected environment');
    if (/^\s*pull_request\s*:?/m.test(code) || !/^\s*tags:/m.test(code)) out.push('publish not limited to tags');
    else if (!STRICT_TAGS.test(code)) out.push('tag trigger is not strictly v<MAJOR>.<MINOR>.<PATCH>');
    const npmAt = code.search(PINNED_NPM);
    if (npmAt < 0) out.push('npm not pinned to an exact version');
    else if (code.search(/\bnpm publish\b/) >= 0 && npmAt > code.search(/\bnpm publish\b/)) out.push('npm pinned after the publish');
  }
  return out;
}

const publishText = workflows.find(([f]) => f === 'publish.yml')?.[1];
const mutate = (from, to) => {
  assert.ok(publishText.includes(from), `publish.yml has "${from.slice(0, 40)}"`);
  return publishText.replace(from, to);
};
const SHA = /actions\/checkout@[0-9a-f]{40}/.exec(publishText ?? '')?.[0];

test('every workflow passes the lint', () => {
  assert.ok(workflows.length > 0);
  for (const [f, text] of workflows) assert.deepEqual(lint(text), [], f);
});

test('publish.yml exists, publishes with provenance on release tags, and holds no token', () => {
  assert.ok(publishText, 'publish.yml');
  assert.match(publishText, /npm publish --provenance/);
  assert.match(publishText, STRICT_TAGS);
  assert.match(publishText, /^\s*id-token: write$/m);
  assert.doesNotMatch(publishText, /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/);
  assert.ok(SHA, 'checkout is pinned by SHA');
});

test('bite: id-token: write at workflow level goes red', () => {
  const m = mutate('permissions:\n  contents: read\n\njobs:', 'permissions:\n  contents: read\n  id-token: write\n\njobs:');
  assert.ok(lint(m).includes('id-token at workflow level'), lint(m).join());
  const inline = mutate('permissions:\n  contents: read\n\njobs:', 'permissions: {contents: read, id-token: write}\n\njobs:');
  assert.ok(lint(inline).includes('id-token at workflow level'), lint(inline).join());
});

test('bite: id-token: write on a job that does not publish goes red', () => {
  const m = `${publishText}  other:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n    steps:\n      - run: echo hi\n`;
  assert.ok(lint(m).some((p) => /id-token: write on more than one job|which does not publish/.test(p)), lint(m).join());
});

test('bite: deleting the tag == package.json version check goes red', () => {
  const m = mutate('          test "v${version}" = "${GITHUB_REF_NAME}" || { echo "tag ${GITHUB_REF_NAME} is not v${version}"; exit 1; }\n', '');
  assert.ok(lint(m).includes('publish without the tag == package.json version check'), lint(m).join());
});

test('bite: deleting the strict tag shape check, or loosening the trigger, goes red', () => {
  const a = publishText.split('\n').filter((l) => !l.includes('=~ ^v[0-9]')).join('\n');
  assert.ok(lint(a).includes('publish without the strict tag shape check'), lint(a).join());
  for (const loose of ["tags: ['v*']", "tags: ['v[0-9]+.[0-9]+.[0-9]+*']", "tags: ['v[0-9]+.[0-9]+.[0-9]+-rc.1']"]) {
    const b = mutate("tags: ['v[0-9]+.[0-9]+.[0-9]+']", loose);
    assert.ok(lint(b).includes('tag trigger is not strictly v<MAJOR>.<MINOR>.<PATCH>'), `${loose}: ${lint(b).join()}`);
  }
});

test('bite: a publish not through the pinned npm goes red (npx, pnpm, yarn)', () => {
  for (const cmd of ['npx npm publish --provenance --access public', 'npx --yes npm@latest publish --provenance', 'pnpm publish --provenance', 'yarn publish --provenance']) {
    const m = mutate('npm publish --provenance --access public', cmd);
    assert.ok(lint(m).includes('publish not via the pinned npm'), `${cmd}: ${lint(m).join()}`);
  }
});

test('bite: any npm token string goes red, comments included', () => {
  for (const s of ['NODE_AUTH_TOKEN', 'NPM_TOKEN', '_authToken']) {
    assert.ok(lint(`${publishText}# ${s}\n`).includes('long-lived npm token'), s);
    assert.ok(lint(mutate('      - run: corepack enable', `      - run: echo ${s}\n      - run: corepack enable`)).includes('long-lived npm token'), s);
  }
});

test('bite: an unpinned action, or an npm that is not an exact version, goes red', () => {
  assert.ok(lint(mutate(SHA, 'actions/checkout@v4')).some((p) => /^unpinned action actions\/checkout@v4/.test(p)));
  assert.ok(lint(mutate(SHA, 'actions/checkout@11bd719')).some((p) => /^unpinned action/.test(p)));
  for (const v of ['npm@latest', 'npm@^11.6.2', 'npm@11', 'npm@11.6']) {
    assert.ok(lint(mutate('npm@11.6.2', v)).includes('npm not pinned to an exact version'), v);
  }
  const late = `${mutate('      - run: npm install --global npm@11.6.2\n', '')}      - run: npm install --global npm@11.6.2\n`;
  assert.ok(lint(late).includes('npm pinned after the publish'), lint(late).join());
});

test('the lint catches the other bad shapes', () => {
  assert.deepEqual(lint('on: pull_request_target'), ['pull_request_target']);
  assert.deepEqual(lint('env:\n  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}'), ['long-lived npm token', 'secret reference']);
  assert.deepEqual(lint('    runs-on: [self-hosted, Linux]'), ['self-hosted runner']);
  assert.ok(lint(`${publishText}      - run: echo \${{ secrets.ANYTHING }}\n`).includes('secret reference'));
  assert.ok(lint(`${publishText}      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020\n        with:\n          registry-url: https://registry.npmjs.org\n`).includes('registry-url'));
  assert.ok(lint(mutate('      contents: read\n    steps:', '    steps:')).includes('publish without contents: read'));
  assert.ok(lint(mutate('    environment: npm\n', '')).includes('publish without a protected environment'));
  assert.ok(lint(mutate('--provenance --access', '--access')).includes('publish without --provenance'));
  assert.ok(lint(mutate("tags: ['v[0-9]+.[0-9]+.[0-9]+']", 'pull_request:')).includes('publish not limited to tags'));
  assert.ok(lint(publishText.split('\n').filter((l) => !l.includes('merge-base')).join('\n')).includes('publish without a check that the tag is on main'));
  assert.deepEqual(lint('# pull_request_target in a comment is fine'), []);
});
