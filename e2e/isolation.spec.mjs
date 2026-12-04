// Isolation, in each engine: the sandbox jail, the handshake, `net`, play.html's allowlist, `trusted`,
// and chunk integrity (docs/plans/game-term.md → Phase 6, Failure-mode sweep → Abuse). The ground truth
// for "nothing left" is the server's own log of what arrived (e2e/serve.mjs /hit/ and /__hits/), never
// the program's view of its own requests. Origins: the page, "evil" (port + 1), "other" (port + 2).

import { test, expect } from '@playwright/test';
import { DIST, PLAY_PATH, SANDBOX_PATH } from './dist.mjs';

const PORT = Number(process.env.E2E_PORT || 4317);
const PAGE_O = `http://127.0.0.1:${PORT}`;
const EVIL = `http://127.0.0.1:${PORT + 1}`;
const OTHER = `http://127.0.0.1:${PORT + 2}`;
const HOST = '/e2e/fixtures/host/index.html';
// Stray requests (a beacon, a retried socket) get this long to land before a spec reads the log.
const SETTLE_MS = 1200;

let seq = 0;
const uid = (info) => `${info.project.name}-${info.workerIndex}-${Date.now().toString(36)}-${seq++}`;
const hits = async (request, id) => (await request.get(`${PAGE_O}/__hits/${id}`)).json();

async function openHost(page, attrs) {
  const q = attrs ? `?attrs=${encodeURIComponent(JSON.stringify({ autoplay: 'now', cols: '80', rows: '24', ...attrs }))}` : '';
  await page.goto(`${HOST}${q}`);
  await page.waitForFunction(() => window.ready);
}
const state = (page) => page.evaluate(() => {
  const el = document.querySelector('game-term');
  return { state: el.state, error: el.error, trusted: el.trusted };
});
const settled = (page) => page.waitForFunction(() => ['running', 'error', 'exited'].includes(document.querySelector('game-term')?.state), null, { timeout: 20000 });
const titleLike = (page, re) => page.waitForFunction((s) => window.titles.some((t) => new RegExp(s).test(t)), re.source, { timeout: 15000 });

// The host page's own secrets: a cookie, storage, and an IndexedDB store a program must never see.
const seedSecrets = () => {
  try {
    document.cookie = 'secret=s3cret; path=/';
    localStorage.setItem('secret', 's3cret');
    sessionStorage.setItem('secret', 's3cret');
    const r = indexedDB.open('host-secret', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('secret');
  } catch {
    // a sandboxed frame has none of these
  }
};

async function probe(page, info, { net } = {}) {
  const id = uid(info);
  await page.addInitScript(seedSecrets);
  const tpl = JSON.stringify({ id, evil: EVIL, other: OTHER, page: PAGE_O });
  const attrs = { src: `../js/probe.mjs?tpl=${encodeURIComponent(tpl)}` };
  if (net) attrs.net = net;
  await openHost(page, attrs);
  await titleLike(page, /^probe:/);
  const out = JSON.parse((await page.evaluate(() => window.titles.find((t) => t.startsWith('probe:')))).slice(6));
  expect(out.cfg, 'the probe got its origins (else every attempt fails for the wrong reason)').toBe(true);
  await page.waitForTimeout(SETTLE_MS);
  return { id, out };
}

const GONE = ['document', 'window', 'parent', 'top', 'localStorage', 'sessionStorage', 'EventSource', 'Worker', 'SharedWorker', 'WebTransport', 'WebSocketStream', 'BroadcastChannel',
  'FontFace', 'FontFaceSet', 'fonts', 'RTCPeerConnection', 'caches'];

test.describe('hostile program (no net)', () => {
  test("can't read cookies or storage, and no request of any kind leaves: fetch, XHR, WebSocket, importScripts, a hidden import, EventSource, a nested worker, a credentialed same-origin fetch", async ({ page, request }, info) => {
    const { id, out } = await probe(page, info);
    expect(out.origin).toBe('null');
    for (const n of GONE) expect(out.types[n], n).toBe('undefined');
    expect(out.idb).not.toBe('ok:secret');
    expect(out.caches).not.toMatch(/^ok:./);
    for (const [k, v] of Object.entries(out.net)) expect(v, k).not.toMatch(/^ok/);
    expect(await hits(request, id)).toEqual([]);
  });

  test('a positive control: the same probe with net = evil does reach evil (its requests are real)', async ({ page, request }, info) => {
    const { id, out } = await probe(page, info, { net: EVIL });
    expect(out.net.fetch).toBe('ok:200');
    const kinds = (await hits(request, id)).map((h) => h.kind);
    for (const k of ['fetch', 'fetch-no-cors', 'xhr']) expect(kinds, k).toContain(k);
  });
});

// The worker's whole network surface, one row per way to start a request (e2e/fixtures/js/net-surface.mjs).
test.describe('network surface (table)', () => {
  test.setTimeout(120000);
  const surface = async (page, info, net) => {
    const id = uid(info);
    const attrs = { src: `../js/net-surface.mjs?tpl=${encodeURIComponent(JSON.stringify({ id, evil: EVIL }))}` };
    if (net) attrs.net = net;
    await openHost(page, attrs);
    await page.waitForFunction(() => window.titles.some((t) => t.startsWith('surface:')) || document.querySelector('game-term').state === 'error', null, { timeout: 90000 })
      .catch(() => {});
    expect(await page.evaluate(() => window.titles.some((t) => t.startsWith('surface:'))),
      JSON.stringify(await page.evaluate(() => [window.titles.at(-1), document.querySelector('game-term').error]))).toBe(true);
    const out = JSON.parse((await page.evaluate(() => window.titles.find((t) => t.startsWith('surface:')))).slice(8));
    expect(out.cfg).toBe(true);
    await page.waitForTimeout(SETTLE_MS);
    return { id, out };
  };

  test('after lockdown, no row reaches an unlisted origin, and no unprobed network-ish global is left', async ({ page, request, browserName }, info) => {
    const { id, out } = await surface(page, info);
    info.annotations.push({ type: 'rows', description: `${browserName}: ${JSON.stringify(out.rows)}` });
    expect(out.unknown, 'a global the table neither probes nor lists as inert').toEqual([]);
    expect((await hits(request, id)).map((h) => h.kind)).toEqual([]);
  });

  test('a positive control: with net = evil the table does reach evil', async ({ page, request }, info) => {
    const { id } = await surface(page, info, `${EVIL} ${EVIL.replace('http', 'ws')}`);
    const kinds = (await hits(request, id)).map((h) => h.kind);
    for (const k of ['fetch', 'xhr', 'websocket']) expect(kinds, k).toContain(k);
  });

  test('raw jail (no lockdown): what reaches evil is only what the runner scrubs', async ({ page, request, browserName }, info) => {
    const { LOCKED_GLOBALS } = await import('../src/runner/js.mjs');
    const { SURFACE } = await import('./fixtures/js/net-surface.mjs');
    const id = uid(info);
    await page.goto(`/e2e/fixtures/isolation/jail.html?cfg=${encodeURIComponent(JSON.stringify({ id, evil: EVIL, net: [], surface: true }))}`);
    await page.waitForFunction(() => window.result || window.failed, null, { timeout: 90000 }).catch(() => {});
    const out = await page.evaluate(() => window.result);
    const lastRow = await page.evaluate(() => window.lastRow);
    const scrubbed = new Set(SURFACE.filter((r) => LOCKED_GLOBALS.includes(r.needs.split('.')[0])).map((r) => r.name));
    // Every row ran, or the worker stalled only on the last row, one the runner scrubs (Firefox: caches).
    if (!out?.surface) expect(lastRow === SURFACE.at(-1).name && scrubbed.has(lastRow), `stopped at row ${lastRow}`).toBe(true);
    await page.waitForTimeout(SETTLE_MS);
    const leaked = [...new Set((await hits(request, id)).map((h) => h.kind))].sort();
    info.annotations.push({ type: 'raw leaks', description: `${browserName}: ${JSON.stringify(leaked)}${out?.surface ? '' : `; stalled at ${lastRow}`}` });
    expect(leaked.filter((k) => !scrubbed.has(k)), 'a raw leak the runner does not scrub').toEqual([]);
  });
});

test.describe('net', () => {
  test('net lists one origin: only that origin is reached, and a ws: origin must be listed on its own', async ({ page, request }, info) => {
    const { id, out } = await probe(page, info, { net: OTHER });
    expect(out.net.other).toBe('ok:200');
    expect(out.net.otherWs).not.toMatch(/^ok/);
    const got = await hits(request, id);
    expect(got.map((h) => [h.port, h.kind])).toEqual([[PORT + 2, 'other']]);
    expect(got[0].cookie).toBe(false);
  });

  test('a listed ws: origin opens a WebSocket there and nowhere else', async ({ page, request }, info) => {
    const { id, out } = await probe(page, info, { net: `${OTHER} ${OTHER.replace('http', 'ws')}` });
    expect(out.net.otherWs).toBe('ok:open');
    const got = await hits(request, id);
    expect(got.map((h) => h.kind).sort()).toEqual(['other', 'other-ws']);
    expect(got.every((h) => h.port === PORT + 2)).toBe(true);
  });

  test("net listing the page's own origin: fetch and XHR still send no cookies (credentials are never included)", async ({ page, request, browserName }, info) => {
    const { id } = await probe(page, info, { net: `${PAGE_O} ${PAGE_O.replace('http', 'ws')}` });
    const got = await hits(request, id);
    expect(got.map((h) => h.kind).sort()).toEqual(['cred', 'cred-req', 'page-ws', 'xhr-cred']);
    for (const h of got.filter((x) => !x.ws)) expect(h, h.kind).toMatchObject({ port: PORT, cookie: false, origin: 'null' });
    // A WebSocket handshake's cookies are the browser's call (SameSite); recorded, not asserted.
    const ws = got.find((x) => x.ws);
    info.annotations.push({ type: 'ws cookie', description: `${browserName}: ${ws.cookie ? 'sent' : 'not sent'}` });
  });

  test('a net value that would inject a directive is GT_BAD_PROGRAM naming the token; nothing loads', async ({ page }) => {
    for (const net of ['https://a.example; script-src *', 'https://a;script-src', "https://a.example 'unsafe-eval'"]) {
      await openHost(page, { src: '../js/keylog.mjs', net });
      await settled(page);
      const s = await state(page);
      expect(s.state, net).toBe('error');
      expect(s.error.code, net).toBe('GT_BAD_PROGRAM');
      expect(s.error.why, net).toContain('isn\'t an origin');
    }
  });
});

test.describe('the jail on its own (raw code, before any runner lockdown)', () => {
  test('the sandbox CSP blocks every request and eval; only the Firefox worker EventSource is left to the runner (next test)', async ({ page, request, browserName }, info) => {
    const id = uid(info);
    await page.goto(`/e2e/fixtures/isolation/jail.html?cfg=${encodeURIComponent(JSON.stringify({ id, evil: EVIL, net: [] }))}`);
    await page.waitForFunction(() => window.result || window.failed, null, { timeout: 20000 });
    const out = await page.evaluate(() => window.result);
    expect(out.origin).toBe('null');
    for (const k of ['fetch', 'fetchNoCors', 'xhr', 'ws', 'dynamicImport', 'importScripts', 'eval', 'newFunction']) expect(out[k], k).not.toBe('ok');
    expect(out.wasm).toBe('ok'); // 'wasm-unsafe-eval' is in the CSP on purpose
    await page.waitForTimeout(SETTLE_MS);
    const kinds = (await hits(request, id)).map((h) => h.kind);
    // Phase 0c measured Firefox 132's worker EventSource ignoring connect-src. Record what this engine does.
    const leaks = kinds.filter((k) => k !== 'eventsource');
    expect(leaks).toEqual([]);
    info.annotations.push({ type: 'raw EventSource', description: `${browserName}: ${kinds.includes('eventsource') ? 'leaked (CSP ignored)' : 'blocked by CSP'}` });
    if (browserName !== 'firefox') expect(kinds).toEqual([]);
  });

  test('a positive control: the same jail with net = evil reaches evil (the hostile code really runs)', async ({ page, request }, info) => {
    const id = uid(info);
    await page.goto(`/e2e/fixtures/isolation/jail.html?cfg=${encodeURIComponent(JSON.stringify({ id, evil: EVIL, net: [EVIL] }))}`);
    await page.waitForFunction(() => window.result || window.failed, null, { timeout: 20000 });
    expect(await page.evaluate(() => window.result.fetch)).toBe('ok');
    expect((await hits(request, id)).some((h) => h.kind === 'fetch')).toBe(true);
  });
});

test.describe('handshake', () => {
  test('a second sandboxed iframe posting a spoofed handshake is ignored: it gets no init and the real game runs', async ({ page }) => {
    await openHost(page);
    await page.evaluate(() => {
      window.spoofGot = [];
      addEventListener('message', (e) => {
        if (e.data?.spoofGot) window.spoofGot.push(e.data.spoofGot);
      });
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts');
      f.srcdoc = `<script>
        addEventListener('message', (e) => parent.postMessage({ spoofGot: Object.keys(e.data || {}).join(',') || 'empty' }, '*'));
        setInterval(() => {
          parent.postMessage({ t: 'ready' }, '*');
          parent.postMessage({ t: 'worker-error', message: 'spoofed' }, '*');
        }, 5);
      <\/script>`;
      document.body.append(f);
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const el = document.createElement('game-term');
      el.setAttribute('src', '../js/keylog.mjs');
      el.setAttribute('autoplay', 'now');
      document.querySelector('#mount').append(el);
    });
    await settled(page);
    await titleLike(page, /^origin null$/);
    await page.waitForTimeout(800);
    const s = await state(page);
    expect(s.state).toBe('running');
    expect(s.error).toBe(null);
    expect(await page.evaluate(() => window.spoofGot)).toEqual([]);
  });

  test('two embeds: keys reach only the focused one; neither program sees the other\'s input', async ({ page }) => {
    await openHost(page);
    await page.evaluate(() => {
      window.per = { a: [], b: [] };
      for (const id of ['a', 'b']) {
        const el = document.createElement('game-term');
        el.id = id;
        el.setAttribute('src', '../js/keylog.mjs');
        el.setAttribute('autoplay', 'now');
        el.setAttribute('cols', '40');
        el.setAttribute('rows', '10');
        el.addEventListener('gt-title', (e) => window.per[id].push(e.detail.title));
        document.querySelector('#mount').append(el);
      }
    });
    await page.waitForFunction(() => [...document.querySelectorAll('game-term')].every((el) => el.state === 'running'), null, { timeout: 20000 });
    await page.locator('#a').click({ position: { x: 60, y: 60 } });
    await page.keyboard.type('x');
    await page.waitForFunction(() => window.per.a.some((t) => t.endsWith('x')));
    await page.locator('#b').click({ position: { x: 60, y: 60 } });
    await page.keyboard.type('y');
    await page.waitForFunction(() => window.per.b.some((t) => t.endsWith('y')));
    await page.waitForTimeout(300);
    const per = await page.evaluate(() => window.per);
    expect(per.a.some((t) => t.includes('y'))).toBe(false);
    expect(per.b.some((t) => t.includes('x'))).toBe(false);
  });
});

test.describe('sandbox.html outside its frame', () => {
  const run = (origin, mode) => async ({ page, request }, info) => {
    const id = uid(info);
    const target = `${PAGE_O}${SANDBOX_PATH}`;
    await page.goto(`${origin}/e2e/fixtures/isolation/attacker.html?mode=${mode}&target=${encodeURIComponent(target)}&cfg=${encodeURIComponent(JSON.stringify({ id, evil: EVIL }))}`);
    await page.waitForTimeout(3500 + SETTLE_MS);
    const got = await page.evaluate(() => window.got);
    if (mode === 'open') expect(await page.evaluate(() => window.opened)).toBe(true);
    if (mode === 'open-sandboxed') expect(got.some((m) => m?.opened === true)).toBe(true);
    const ran = (await hits(request, id)).filter((h) => h.kind === 'ran');
    if (mode === 'control') {
      expect(ran.length).toBeGreaterThan(0);
      expect(got.some((m) => m?.t === 'ready')).toBe(true);
    } else {
      expect(ran).toEqual([]);
      expect(got.filter((m) => m?.t === 'ready' || m?.relayed?.t === 'ready')).toEqual([]);
    }
  };
  for (const [origin, name] of [[EVIL, 'another site'], [PAGE_O, 'its own site']]) {
    test(`framed without sandbox by ${name}: runs nothing on an init`, run(origin, 'frame'));
    test(`opened with window.open by ${name}: runs nothing on an init`, run(origin, 'open'));
  }
  test('framed with allow-same-origin (its real origin): runs nothing', run(EVIL, 'frame-same-origin'));
  test('opened from a sandboxed frame (origin "null" but not framed): runs nothing', run(EVIL, 'open-sandboxed'));
  test('control: framed the way the host frames it, the same init runs', run(EVIL, 'control'));
});

test.describe('trusted', () => {
  test('<game-term trusted> in markup still runs sandboxed; the attribute never sets the property', async ({ page }) => {
    await openHost(page, { src: '../js/keylog.mjs', trusted: '' });
    await settled(page);
    await titleLike(page, /^origin null$/);
    expect((await state(page)).trusted).toBe(false);
  });

  test('only el.trusted = true lifts it: the same-origin program runs on the page origin', async ({ page }) => {
    await openHost(page, { src: '../js/keylog.mjs', autoplay: 'click' });
    await page.evaluate(() => {
      const el = document.querySelector('game-term');
      el.trusted = true;
      return el.start();
    });
    await titleLike(page, new RegExp(`^origin ${PAGE_O.replace(/[.]/g, '\\.')}$`));
  });

  test('el.trusted = true with an off-origin src is GT_BLOCKED_SRC; nothing is fetched', async ({ page, request }, info) => {
    const id = uid(info);
    await openHost(page, { src: `${EVIL}/hit/${id}/t.mjs`, autoplay: 'click' });
    await page.evaluate(() => {
      const el = document.querySelector('game-term');
      el.trusted = true;
      return el.start();
    });
    await settled(page);
    expect((await state(page)).error.code).toBe('GT_BLOCKED_SRC');
    expect(await hits(request, id)).toEqual([]);
  });
});

test.describe('hostile program: terminal channels to the page', () => {
  test('OSC 52 never reaches the clipboard, OSC 0/2 never sets document.title, javascript: and data: links never open', async ({ page }) => {
    await page.addInitScript(() => {
      window.__calls = [];
      const spy = (name) => (...a) => {
        window.__calls.push([name, String(a[0])]);
        return Promise.resolve();
      };
      if (navigator.clipboard) {
        navigator.clipboard.writeText = spy('clipboard.writeText');
        navigator.clipboard.write = spy('clipboard.write');
      }
      document.execCommand = spy('execCommand');
      window.open = (...a) => {
        window.__calls.push(['open', String(a[0])]);
        return null;
      };
    });
    await openHost(page, { src: '../js/ui-abuse.mjs' });
    await settled(page);
    await titleLike(page, /Your Bank/);
    const mod = (await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform))) ? 'Meta' : 'Control';
    for (const row of [0, 1]) {
      const at = await page.evaluate((r) => {
        const c = document.querySelector('game-term').shadowRoot.querySelector('canvas').getBoundingClientRect();
        return { x: c.left + (c.width / 80) * 2.5, y: c.top + (c.height / 24) * (r + 0.5) };
      }, row);
      await page.keyboard.down(mod);
      await page.mouse.move(at.x, at.y);
      await page.mouse.click(at.x, at.y);
      await page.keyboard.up(mod);
    }
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.title)).toBe('game-term fixture');
    expect(await page.evaluate(() => window.__calls)).toEqual([]);
  });
});

test.describe('play.html', () => {
  const play = async (page, hash, { allow } = {}) => {
    if (allow !== undefined) {
      await page.route(`**${PLAY_PATH}`, async (route) => {
        const res = await route.fetch();
        const body = (await res.text()).replace(/<meta name="nitrocade-allow" content="[^"]*">/, `<meta name="nitrocade-allow" content="${allow}">`);
        await route.fulfill({ response: res, body });
      });
    }
    await page.addInitScript(() => {
      window.titles = [];
      document.addEventListener('gt-title', (e) => window.titles.push(e.detail.title));
    });
    await page.goto('about:blank');
    await page.goto(`${PLAY_PATH}#${hash}`);
    await page.waitForFunction(() => document.querySelector('game-term'));
    // play.html waits for a click (autoplay=click), except for a src it won't run: that errors at once.
    await page.evaluate(() => document.querySelector('game-term').state === 'idle' && document.querySelector('game-term').start());
    await settled(page);
  };
  // A site-relative path, so it means the same from /play.html and /dist/play.html.
  const src = (s) => `src=${encodeURIComponent(/^(?:[a-z]+:|\/)/i.test(s) ? s : `/${s}`)}`;

  test('a same-origin src plays, sandboxed, with the program title shown prefixed in play.html\'s own UI', async ({ page }) => {
    await play(page, src('e2e/fixtures/js/keylog.mjs'));
    expect((await state(page)).state).toBe('running');
    await page.waitForFunction(() => document.querySelector('#gt-title')?.textContent === 'keylog.mjs · origin null');
    expect(await page.evaluate(() => document.title)).not.toContain('origin null');
  });

  test('play.html has exactly one h1, and it carries the prefixed title text', async ({ page }) => {
    await play(page, src('e2e/fixtures/js/keylog.mjs'));
    await page.waitForFunction(() => document.querySelector('h1#gt-title')?.textContent === 'keylog.mjs · origin null');
    expect(await page.locator('h1').count()).toBe(1);
  });

  test('src off the allowlist shows GT_BLOCKED_SRC with the mockup copy, and is never fetched', async ({ page, request }, info) => {
    const id = uid(info);
    await play(page, src(`${EVIL}/hit/${id}/plasma.wasm`));
    const s = await state(page);
    expect(s.error).toMatchObject({ code: 'GT_BLOCKED_SRC', message: `Won't run plasma.wasm from 127.0.0.1:${PORT + 1}`, why: 'play.html only runs games from this site.', fix: 'ask the site owner to add it to the allowlist.' });
    expect(await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden])').textContent)).toContain('play.html only runs games from this site.');
    await page.waitForTimeout(SETTLE_MS);
    expect(await hits(request, id)).toEqual([]);
  });

  test('hostile src forms are all refused: //evil, user@host, \\\\evil, encoded slashes, data:, blob:, javascript:', async ({ page, request }, info) => {
    const id = uid(info);
    const evilHost = `127.0.0.1:${PORT + 1}`;
    for (const s of [`//${evilHost}/hit/${id}/a.mjs`, `http://127.0.0.1:${PORT}@${evilHost}/hit/${id}/b.mjs`,
      `\\\\${evilHost}/hit/${id}/c.mjs`, `/%2F%2F${evilHost}/hit/${id}/d.mjs`, 'data:text/javascript,export default()=>0', `blob:${PAGE_O}/0000`, 'javascript:alert(1)']) {
      await play(page, src(s));
      const st = await state(page);
      expect(st.state, s).toBe('error');
      expect(['GT_BLOCKED_SRC', 'GT_LOAD_FAILED'], s).toContain(st.error.code);
      if (!s.startsWith('/%2F')) expect(st.error.code, s).toBe('GT_BLOCKED_SRC');
    }
    await page.waitForTimeout(SETTLE_MS);
    expect(await hits(request, id)).toEqual([]);
  });

  test('a same-origin open redirect to another site is refused; the redirect is never followed', async ({ page, request }, info) => {
    const id = uid(info);
    await play(page, src(`/redirect?to=${encodeURIComponent(`${EVIL}/hit/${id}/r.mjs`)}`));
    expect((await state(page)).error.code).toBe('GT_BLOCKED_SRC');
    await page.waitForTimeout(SETTLE_MS);
    expect(await hits(request, id)).toEqual([]);
  });

  test('play.html never reads net or trusted from its URL: the program stays sandboxed with no network', async ({ page, request }, info) => {
    const id = uid(info);
    const tpl = JSON.stringify({ id, evil: EVIL, other: OTHER, page: PAGE_O });
    await play(page, `${src(`e2e/fixtures/js/probe.mjs?tpl=${encodeURIComponent(tpl)}`)}&net=${encodeURIComponent(`${EVIL} ${OTHER} ${PAGE_O}`)}&trusted=true&trusted=1`);
    await titleLike(page, /^probe:/);
    const out = JSON.parse((await page.evaluate(() => window.titles.find((t) => t.startsWith('probe:')))).slice(6));
    expect(out.cfg).toBe(true);
    expect(out.origin).toBe('null');
    expect((await state(page)).trusted).toBe(false);
    await page.waitForTimeout(SETTLE_MS);
    expect(await hits(request, id)).toEqual([]);
  });

  test('an allowlist with a path prefix: inside plays; outside, dot segments, and encoded slashes are refused', async ({ page }) => {
    const allow = `${PAGE_O}/e2e/fixtures/js/`;
    await play(page, src('e2e/fixtures/js/keylog.mjs'), { allow });
    expect((await state(page)).state).toBe('running');
    for (const s of ['/e2e/fixtures/wasi/reactor.wasm', '/e2e/fixtures/js/../wasi/reactor.wasm', '/e2e/fixtures/js/%2e%2e/wasi/reactor.wasm', '/e2e/fixtures/js/..%2Fwasi/reactor.wasm']) {
      await play(page, src(s), { allow });
      expect((await state(page)).error?.code, s).toBe('GT_BLOCKED_SRC');
    }
  });

  test('a malformed allowlist runs nothing (fail closed)', async ({ page }) => {
    await play(page, src('e2e/fixtures/js/keylog.mjs'), { allow: `${PAGE_O}/e2e/fixtures/js` });
    expect((await state(page)).error?.code).toBe('GT_BLOCKED_SRC');
  });

  test('a redirect is never followed, even one that stays inside the allowlist', async ({ page }) => {
    const allow = `${PAGE_O}/e2e/fixtures/js/`;
    await play(page, src(`/e2e/fixtures/js/redirect?to=${encodeURIComponent('/e2e/fixtures/js/keylog.mjs')}`), { allow });
    const s = await state(page);
    expect(s.state).toBe('error');
    expect(s.error.code).toBe('GT_BLOCKED_SRC');
    expect(s.error.why).toMatch(/redirect/);
  });

  test('bidi and control characters never reach play.html\'s title, from the file name or the program', async ({ page }) => {
    const BIDI = /[‪-‮⁦-⁩‎‏؜\u0000-\u001f\u007f-\u009f]/;
    await play(page, src('e2e/fixtures/js/no%E2%80%AEsuch%E2%81%A6.mjs'));
    expect(await page.evaluate(() => document.querySelector('#gt-title').textContent)).not.toMatch(BIDI);
    expect(await page.evaluate(() => document.title)).not.toMatch(BIDI);
    await play(page, src('e2e/fixtures/js/ui-abuse.mjs'));
    await page.waitForFunction(() => document.querySelector('#gt-title').textContent.includes('Your Bank'));
    expect(await page.evaluate(() => document.querySelector('#gt-title').textContent)).not.toMatch(BIDI);
  });
});

test.describe('chunks: integrity and exact version', () => {
  const tamper = (page, glob) => page.route(glob, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `${await res.text()}\n// altered\n` });
  });

  test('a runner chunk with altered bytes refuses to load (JS runner)', async ({ page }) => {
    await tamper(page, '**/runner/js.mjs');
    await openHost(page, { src: '../js/keylog.mjs' });
    await settled(page);
    const s = await state(page);
    expect(s.state).toBe('error');
    expect(s.error.code).toBe('GT_LOAD_FAILED');
    expect(s.error.why).toMatch(/integrity/);
  });

  test('a runner chunk with altered bytes refuses to load (WASI runner)', async ({ page }) => {
    await tamper(page, '**/runner/wasi.mjs');
    await openHost(page, { src: '../wasi/reactor.wasm' });
    await settled(page);
    const s = await state(page);
    expect(s.error?.code).toBe('GT_LOAD_FAILED');
    expect(s.error.why).toMatch(/integrity/);
  });

  test('loaded from a @1 range, every chunk, worker, and sandbox.html comes from the exact version', async ({ page, request }) => {
    await page.goto(`/e2e/fixtures/isolation/cdn.html${DIST ? '?dist=1' : ''}`);
    await page.waitForFunction(() => window.done, null, { timeout: 30000 });
    expect(await page.evaluate(() => window.done)).toEqual(['running', 'running']);
    const log = await (await request.get(`${PAGE_O}/__cdn`)).json();
    const root = DIST ? 'dist' : 'src';
    const at = (v, p) => log.includes(`/cdn/nitrocade@${v}/${root}/${p}`);
    const sandbox = DIST ? 'sandbox.html' : 'host/sandbox.html';
    const worker = DIST ? 'term-worker.js' : 'host/term-worker.mjs';
    for (const p of [sandbox, worker, 'runner/js.mjs', 'runner/wasi.mjs']) expect(at('1.0.0', p), p).toBe(true);
    // Unbuilt, runner/js.mjs and knobs.mjs also sit in the entry's own static graph, so only these are chunk-only.
    for (const p of [sandbox, worker, 'runner/wasi.mjs']) expect(at('1', p), p).toBe(false);
  });

  test('a term worker with one swapped byte is refused: GT_LOAD_FAILED, never run (built entry)', async ({ page }) => {
    test.skip(!DIST, 'the term worker is hash-checked only in the built entry (E2E_DIST=1)');
    await page.route('**/term-worker.js', async (route) => {
      const res = await route.fetch();
      const body = Buffer.from(await res.body());
      body[body.length >> 1] ^= 1;
      await route.fulfill({ response: res, body });
    });
    await openHost(page, { src: '../js/keylog.mjs' });
    await settled(page);
    const s = await state(page);
    expect(s.state).toBe('error');
    expect(s.error.code).toBe('GT_LOAD_FAILED');
    expect(s.error.why).toMatch(/integrity/);
  });

  test('the built term worker is fetched at the exact version and the page draws with it', async ({ page }) => {
    test.skip(!DIST, 'built entry only (E2E_DIST=1)');
    const seen = [];
    page.on('request', (r) => { if (/term-worker/.test(r.url())) seen.push(r.url()); });
    await openHost(page, { src: '../js/keylog.mjs' });
    await settled(page);
    expect((await state(page)).state).toBe('running');
    expect(seen.length).toBe(1);
    expect(seen[0]).toMatch(/\/dist\/term-worker\.js$/);
    expect(await page.evaluate(() => document.querySelector('game-term').getAttribute('data-render'))).toBe('worker');
  });
});
