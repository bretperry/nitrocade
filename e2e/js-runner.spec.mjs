// JS runner, end to end in each engine through the byte harness (e2e/fixtures/harness.mjs): the
// program runs in a classic blob worker that import()s its blob-linked modules; no renderer.

import { test, expect } from '@playwright/test';
import { LOCKED_GLOBALS } from '../src/runner/js.mjs';

async function start(page, opts) {
  await page.goto('/e2e/fixtures/harness.html');
  await page.waitForFunction(() => window.gt?.ready);
  await page.evaluate((o) => window.gt.run(o), opts);
}
const state = (page) => page.evaluate(() => {
  const { out, stderr, exit, crash, error, started } = window.gt;
  return { out, stderr, exit, crash, error, started };
});
const waitOut = (page, text) => page.waitForFunction((t) => window.gt.out.includes(t), text);
const waitEnd = (page) => page.waitForFunction(() => window.gt.exit !== null || window.gt.crash || window.gt.error);

test('a cli-kit-shaped app runs through a 3-line entry, draws, and decodes injected keys', async ({ page }) => {
  await start(page, { src: 'js/clikit-entry.mjs', args: ['--fast'], cols: 80, rows: 24 });
  await waitOut(page, 'snake 80x24 args=--fast key=none kitty=off');
  expect((await state(page)).out.startsWith('\x1b[?1049h')).toBe(true);

  await page.evaluate(() => window.gt.send('\x1b[A'));
  await waitOut(page, 'key=up');
  await page.evaluate(() => window.gt.send('\x1b[97;1:3u')); // kitty: release of a
  await waitOut(page, 'key=a:release');
  await page.evaluate(() => window.gt.reply('\x1b[?1u')); // the term worker answers the kitty query
  await waitOut(page, 'kitty=1');
  await page.evaluate(() => window.gt.send('\x1b')); // a lone Esc: io.setTimeout flushes it
  await waitOut(page, 'key=esc');

  await page.evaluate(() => window.gt.resize(100, 30));
  await waitOut(page, 'snake 100x30');

  await page.evaluate(() => window.gt.send('q'));
  await waitEnd(page);
  const s = await state(page);
  expect(s.exit).toBe(0);
  expect(s.out.endsWith('\x1b[?1049l')).toBe(true);
});

test('keys typed before the program listens are held, then delivered in order', async ({ page }) => {
  await page.goto('/e2e/fixtures/harness.html');
  await page.waitForFunction(() => window.gt?.ready);
  // Sent as soon as the worker has its init, while it is still linking and importing the program.
  await page.evaluate(async () => {
    await window.gt.run({ src: 'js/clikit-entry.mjs' });
    window.gt.send('\x1b[B');
  });
  await waitOut(page, 'key=down');
});

test('proc.exit(3) inside try/catch still ends the run with 3, after the exit listener', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['exit-catch'] });
  await waitEnd(page);
  const s = await state(page);
  expect(s.exit).toBe(3);
  expect(s.out).toContain('exit-listener 3');
  expect(s.out).not.toContain('caught the exit');
});

for (const [name, code, message] of [['uncaught', 5, 'boom'], ['rejection', 6, 'nope'], ['listener-throws', 8, 'from a key']]) {
  test(`uncaughtException listeners get ${name === 'rejection' ? 'unhandled rejections' : name === 'uncaught' ? 'thrown errors' : 'errors from a stdin listener'}`, async ({ page }) => {
    await start(page, { src: 'js/cases.mjs', args: [name] });
    if (name === 'listener-throws') await page.evaluate(() => window.gt.send('k'));
    await waitEnd(page);
    const s = await state(page);
    expect(s.out).toContain(`handled ${message}`);
    expect(s.exit).toBe(code);
  });
}

test('an uncaught error with no listener ends the run as a crash naming the source file', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['crash'] });
  await waitEnd(page);
  const s = await state(page);
  expect(s.exit).toBe(null);
  expect(s.crash.name).toBe('TypeError');
  expect(s.crash.message).toBe('bad thing');
  // The throwing line, under its source URL (the runner's own frames stay blob: URLs).
  expect(s.crash.stack).toMatch(/\/e2e\/fixtures\/js\/cases\.mjs:44:/);
});

test('every locked global this engine has in a worker is gone before the program runs', async ({ page }) => {
  await page.goto('/e2e/fixtures/harness.html');
  await page.waitForFunction(() => window.gt?.ready);
  const present = await page.evaluate((names) => window.gt.probeGlobals(names), LOCKED_GLOBALS);
  // Not vacuous: these two exist in every engine's dedicated workers.
  expect(present).toEqual(expect.arrayContaining(['EventSource', 'Worker']));
  await page.evaluate((o) => window.gt.run(o), { src: 'js/cases.mjs', args: ['locked', JSON.stringify(LOCKED_GLOBALS)] });
  await waitEnd(page);
  const s = await state(page);
  const seen = JSON.parse(s.out.match(/locked (\{.*\})/)[1]);
  for (const name of present) expect(seen[name], name).toBe('undefined');
  expect(s.exit).toBe(0);
});

test('self.close() ends the run as exit 0, after exit listeners', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['close'] });
  await waitEnd(page);
  const s = await state(page);
  expect(s.exit).toBe(0);
  expect(s.out).toContain('exit-listener 0');
  expect(s.out).not.toContain('after close');
});

test('a program that hooks MessagePort.prototype.postMessage never gets the control port', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['hook'] });
  await waitOut(page, 'captured no');
  await page.waitForTimeout(200);
  const s = await state(page);
  expect(s.error).toBe(null);
  expect(s.exit).toBe(null);
  expect(await page.evaluate(() => window.gt.forged.length)).toBe(0);
  await page.evaluate(() => window.gt.signal('SIGTERM'));
  await waitEnd(page);
  expect((await state(page)).exit).toBe(143);
});

test('a 1.5 s output flood is bounded: the page stays live, the drop is counted, the last line arrives', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['flood'] });
  await page.waitForFunction(() => window.gt.exit !== null, null, { timeout: 15000 });
  const s = await state(page);
  expect(s.exit).toBe(0);
  expect(s.out.endsWith('flood done\n')).toBe(true);
  expect(await page.evaluate(() => window.gt.dropped)).toBeGreaterThan(0);
  expect(s.out.length).toBeLessThan(4 * 1048576);
});

test('a void main with a global setInterval runs until the interval is cleared, then exits 0', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['global-timer'] });
  await waitEnd(page);
  const s = await state(page);
  expect(s.out).toContain('tick 3');
  expect(s.exit).toBe(0);
});

test('a syntax error is GT_BAD_PROGRAM that names it, without the bundle fix', async ({ page }) => {
  await start(page, { src: 'js/syntax-error.mjs' });
  await waitEnd(page);
  const s = await state(page);
  expect(s.error.code).toBe('GT_BAD_PROGRAM');
  expect(s.error.why).toContain('has a syntax error');
  expect(s.error.fix).not.toContain('bundle');
});

test('main resolving with no number exits 0 once its timer ran and stdin paused', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['idle'] });
  await page.evaluate(() => window.gt.send('a'));
  await waitOut(page, 'got a');
  await waitOut(page, 'timer done');
  expect((await state(page)).exit).toBe(null);
  await page.evaluate(() => window.gt.send('x'));
  await waitEnd(page);
  expect((await state(page)).exit).toBe(0);
});

test('main resolving with a number exits with it', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['return'] });
  await waitEnd(page);
  expect((await state(page)).exit).toBe(7);
});

test('stderr goes to the host, not the screen', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['stderr'] });
  await waitEnd(page);
  const s = await state(page);
  expect(s.stderr).toBe('to stderr\n');
  expect(s.out).toBe('');
});

test('env carries the terminal profile, and SIGINT with no listener exits 130', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['pending'] });
  await waitOut(page, 'ready xterm-256color truecolor');
  await page.evaluate(() => window.gt.signal('SIGINT'));
  await waitEnd(page);
  expect((await state(page)).exit).toBe(130);
});

test('a literal import() of a sibling shares one instance of a common dependency', async ({ page }) => {
  await start(page, { src: 'js/cases.mjs', args: ['dynamic'] });
  await waitEnd(page);
  const s = await state(page);
  expect(s.out).toContain('hello lazy');
  expect(s.exit).toBe(0);
});

test('a module with no default export function is GT_BAD_PROGRAM', async ({ page }) => {
  await start(page, { src: 'js/no-default.mjs' });
  await waitEnd(page);
  const s = await state(page);
  expect(s.error.code).toBe('GT_BAD_PROGRAM');
  expect(s.error.why).toContain('no default export');
  expect(s.started).toBe(false);
});

test('a missing program reports the real HTTP status', async ({ page }) => {
  await start(page, { src: 'js/missing.mjs' });
  await waitEnd(page);
  const s = await state(page);
  expect(s.error).toMatchObject({ code: 'GT_LOAD_FAILED', why: 'the server answered 404.' });
});
