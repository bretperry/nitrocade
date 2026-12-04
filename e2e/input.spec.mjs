// <game-term> input, focus, and overlays end to end, in each engine: the real element, the term engine,
// the sandboxed program worker. The program (fixtures/js/keylog.mjs) publishes everything it receives as
// its OSC 2 title, which the page reads through the gt-title event.

import { test, expect, devices } from '@playwright/test';
import { ESC_HOLD_MS, HINT_MS, HOST_TASK_MAX_MS } from '../src/knobs.mjs';

const PAGE = '/e2e/fixtures/host/index.html';

async function open(page, attrs, { init, wait = true } = {}) {
  if (init) await page.addInitScript(init);
  const q = encodeURIComponent(JSON.stringify({ src: '../js/keylog.mjs', autoplay: 'now', cols: '80', rows: '24', ...attrs }));
  await page.goto(`${PAGE}?attrs=${q}`);
  await page.waitForFunction(() => window.ready);
  if (wait) await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
}
const log = (page) => page.evaluate(() => window.titles.at(-1) ?? '');
const waitLog = (page, text) => page.waitForFunction((t) => (window.titles.at(-1) ?? '').includes(t), text, { timeout: 8000 });
const focusGame = async (page) => {
  await page.locator('game-term').click({ position: { x: 100, y: 100 } });
  await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.activeElement?.classList.contains('cap'));
};
const inShadow = (page, fn, arg) => page.evaluate(({ src, arg: a }) => {
  const el = document.querySelector('game-term');
  return new Function('el', 'arg', `return (${src})(el, arg)`)(el, a);
}, { src: fn.toString(), arg });
const isMac = (page) => page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
// Real pointer input at the centre of an element inside the shadow root.
const centre = (page, sel) => page.evaluate((q) => {
  const r = document.querySelector('game-term').shadowRoot.querySelector(q).getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, sel);
const realClick = async (page, sel) => {
  const p = await centre(page, sel);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.up();
};
// A fake fullscreen: the page can't really go fullscreen headless, so the element's own calls are counted.
const fsStub = () => {
  let fs = null;
  window.__fs = { enter: 0, exit: 0 };
  Object.defineProperty(document, 'fullscreenElement', { get: () => fs, configurable: true });
  Element.prototype.requestFullscreen = function () {
    fs = this;
    window.__fs.enter++;
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  };
  document.exitFullscreen = () => {
    fs = null;
    window.__fs.exit++;
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  };
};
const activeInShadow = (page) => page.evaluate(() => {
  const a = document.querySelector('game-term').shadowRoot.activeElement;
  return a ? `${a.tagName.toLowerCase()}.${a.className}|${a.title || ''}` : '';
});

test.describe('keyboard and focus', () => {
  test('keys reach the program, Tab included; the program sees them in order', async ({ page }) => {
    await open(page, {});
    await focusGame(page);
    await page.keyboard.press('a');
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowUp');
    await waitLog(page, 'a|\\x09|\\x1b[A');
    expect(await page.evaluate(() => document.activeElement.id)).not.toBe('after');
    // keys the program takes are prevented, so arrows and space never scroll the page
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    const kd = await page.evaluate(() => window.keydowns.filter((k) => ['ArrowDown', ' ', 'Tab'].includes(k.key)));
    expect(kd.length).toBe(3);
    expect(kd.every((k) => k.prevented)).toBe(true);
  });

  test('the wheel goes to the program only in a mouse mode; otherwise the page scrolls', async ({ page }) => {
    await open(page, { args: '["--mouse"]' });
    await focusGame(page);
    const wheel = () => page.evaluate(() => {
      const c = document.querySelector('game-term').shadowRoot.querySelector('canvas');
      const r = c.getBoundingClientRect();
      const ev = new WheelEvent('wheel', { deltaY: 100, clientX: r.left + 30, clientY: r.top + 30, bubbles: true, cancelable: true, composed: true });
      c.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(await wheel()).toBe(true);
    await waitLog(page, '\\x1b[<65;');
    await open(page, {});
    await focusGame(page);
    expect(await wheel()).toBe(false);
  });

  test('Esc cancels while loading; Enter and clicks are swallowed', async ({ page }) => {
    await page.route('**/js/keylog.mjs', async (r) => {
      await new Promise((x) => setTimeout(x, 1500));
      await r.continue();
    });
    const q = encodeURIComponent(JSON.stringify({ src: '../js/keylog.mjs', autoplay: 'click', cols: '80', rows: '24' }));
    await page.goto(`${PAGE}?attrs=${q}`);
    await page.waitForFunction(() => window.ready);
    await page.locator('game-term').click({ position: { x: 100, y: 100 } });
    await page.waitForFunction(() => document.querySelector('game-term').state === 'loading');
    await page.keyboard.press('Enter');
    await page.locator('game-term').click({ position: { x: 120, y: 120 } });
    expect(await page.evaluate(() => document.querySelector('game-term').state)).toBe('loading');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('game-term').state === 'idle');
    expect(await page.evaluate(() => window.events)).toEqual(['loading', 'idle']);
    await page.waitForTimeout(1800); // the aborted load never starts anything
    expect(await page.evaluate(() => document.querySelector('game-term').state)).toBe('idle');
  });

  test('Esc held ESC_HOLD_MS sends one Esc, not a burst, and moves focus to the toolbar; the next Tab leaves', async ({ page }) => {
    await open(page, {});
    await focusGame(page);
    await page.keyboard.down('Escape');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.down('Escape'); // autorepeat: Playwright marks it repeat
      await page.waitForTimeout(ESC_HOLD_MS / 12);
    }
    await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.activeElement?.closest?.('.toolbar'), null, { timeout: 4000 });
    await page.keyboard.up('Escape');
    const got = await log(page);
    expect(got).toBe('\\x1b');
    // the toolbar is one tab stop: the next Tab leaves the element
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement.id)).toBe('after');
  });

  test('a short Esc press is just Esc and keeps the focus', async ({ page }) => {
    await open(page, {});
    await focusGame(page);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(ESC_HOLD_MS + 300);
    await waitLog(page, '\\x1b');
    expect(await inShadow(page, (el) => el.shadowRoot.activeElement?.className)).toBe('cap');
  });
});

test('blur releases held keys (kitty event types)', async ({ page }) => {
  await open(page, { args: '["--kitty"]' });
  await focusGame(page);
  await page.keyboard.down('a');
  await page.keyboard.down('ArrowLeft');
  await waitLog(page, '\\x1b[D');
  await page.evaluate(() => document.querySelector('#before').focus()); // the game loses focus with both keys down
  await waitLog(page, '\\x1b[97;1:3u'); // a released
  await waitLog(page, '\\x1b[1;1:3D'); // ArrowLeft released
  await page.keyboard.up('a');
  await page.keyboard.up('ArrowLeft');
});

test('Cmd held then released leaves no key stuck', async ({ page }) => {
  await open(page, { args: '["--kitty"]' });
  await focusGame(page);
  await page.keyboard.down('Meta');
  await page.keyboard.down('a');
  await waitLog(page, '\\x1b[97;9u');
  await page.keyboard.up('Meta'); // the keyup for a never comes (macOS)
  await waitLog(page, ':3u');
  const got = await log(page);
  expect(got).toMatch(/\\x1b\[97;\d+:3u/);
});

test('F5 and Ctrl/Cmd-R are the browser\'s: never sent, never prevented', async ({ page }) => {
  await open(page, {});
  await focusGame(page);
  await page.keyboard.press('F5');
  await page.keyboard.press('ControlOrMeta+r');
  await page.keyboard.press('x'); // proves the page is still the same and keys still flow
  await waitLog(page, 'x');
  expect(await log(page)).toBe('x');
  const kd = await page.evaluate(() => window.keydowns.filter((k) => k.key === 'F5' || k.key.toLowerCase() === 'r'));
  expect(kd.length).toBe(2);
  expect(kd.every((k) => k.prevented === false)).toBe(true);
  expect(await page.evaluate(() => window.__loaded)).toBe(true);
});

test('Ctrl-V reaches the program as a key; the paste chord arrives as text', async ({ page }) => {
  await open(page, { args: '["--paste"]' });
  await focusGame(page);
  const mac = await isMac(page);
  await page.keyboard.press('Control+v');
  await waitLog(page, '\\x16');
  // the chord: a keydown that is not prevented and sends nothing, then the paste event carries the text
  await page.evaluate((mac) => {
    const cap = document.querySelector('game-term').shadowRoot.querySelector('.cap');
    const down = new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: !mac, shiftKey: !mac, metaKey: mac, bubbles: true, cancelable: true, composed: true });
    window.__chordPrevented = !cap.dispatchEvent(down);
    const dt = new DataTransfer();
    dt.setData('text/plain', 'hi\x1b there');
    // a plain Event with clipboardData defined: the ClipboardEvent constructor ignores it in some engines
    const paste = new Event('paste', { bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(paste, 'clipboardData', { value: dt });
    cap.dispatchEvent(paste);
  }, mac);
  await waitLog(page, '\\x1b[200~hi there\\x1b[201~');
  expect(await page.evaluate(() => window.__chordPrevented)).toBe(false);
  expect((await log(page)).match(/\\x16/g)).toHaveLength(1);
});

test('IME text, a dead-key é, and the phone keyboard arrive as text', async ({ page }) => {
  await open(page, {});
  await focusGame(page);
  await page.evaluate(() => {
    const cap = document.querySelector('game-term').shadowRoot.querySelector('.cap');
    const fire = (ev) => cap.dispatchEvent(ev);
    // Japanese IME
    fire(new CompositionEvent('compositionstart', { bubbles: true, composed: true, data: '' }));
    fire(new InputEvent('beforeinput', { inputType: 'insertCompositionText', data: 'に', bubbles: true, cancelable: true, composed: true }));
    fire(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: '日本語' }));
    // a dead key: keydown Dead, then the composed text through beforeinput
    fire(new KeyboardEvent('keydown', { key: 'Dead', code: 'BracketLeft', bubbles: true, cancelable: true, composed: true }));
    fire(new InputEvent('beforeinput', { inputType: 'insertText', data: 'é', bubbles: true, cancelable: true, composed: true }));
    // a phone keyboard: Unidentified key, text through beforeinput
    fire(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 229, bubbles: true, cancelable: true, composed: true }));
    fire(new InputEvent('beforeinput', { inputType: 'insertText', data: 'ok', bubbles: true, cancelable: true, composed: true }));
  });
  await waitLog(page, '日本語|é|ok');
});

test('document.title is unchanged after OSC 2; the title leaves as gt-title only', async ({ page }) => {
  await open(page, { args: '["--flood"]' });
  await page.waitForFunction(() => window.titles.some((t) => t.startsWith('flood')), null, { timeout: 8000 });
  expect(await page.title()).toBe('game-term fixture');
});

test('a program printing OSC 2 and BEL in a tight loop keeps host input handling under HOST_TASK_MAX_MS', async ({ page }) => {
  await open(page, { args: '["--flood"]' }, { init: () => { window.__GT_PERF__ = { tasks: [] }; } });
  await focusGame(page);
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
    await page.waitForTimeout(8);
  }
  const tasks = await page.evaluate(() => window.__GT_PERF__.tasks.slice().sort((a, b) => a - b));
  expect(tasks.length).toBeGreaterThanOrEqual(100);
  const p95 = tasks[Math.floor(tasks.length * 0.95)];
  expect(p95).toBeLessThanOrEqual(HOST_TASK_MAX_MS);
  expect(await page.evaluate(() => window.bells)).toBeGreaterThan(0);
});

test('in Keyboard Lock fullscreen the Esc hold is off', async ({ page }) => {
  await open(page, { args: '["--kitty"]' }, {
    init: () => {
      Object.defineProperty(navigator, 'keyboard', { value: { lock: async () => { window.__locked = true; }, unlock: () => { window.__locked = false; } }, configurable: true });
    },
  });
  await page.addInitScript(fsStub);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
  await focusGame(page);
  await page.evaluate(() => document.querySelector('game-term').fullscreen());
  await page.waitForFunction(() => window.__locked === true);
  await page.keyboard.down('Escape');
  await page.waitForTimeout(ESC_HOLD_MS + 400);
  expect(await inShadow(page, (el) => el.shadowRoot.activeElement?.className)).toBe('cap'); // focus stayed
  await page.keyboard.up('Escape');
});

test('Gamepad polling: a pad button becomes a key press and release; blur releases it', async ({ page }) => {
  await open(page, { args: '["--kitty"]' }, {
    init: () => {
      window.__pad = { pressed: false };
      navigator.getGamepads = () => [{ buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 12 && window.__pad.pressed })) }];
    },
  });
  await focusGame(page);
  await page.evaluate(() => (window.__pad.pressed = true));
  await waitLog(page, '\\x1b[A');
  await page.evaluate(() => (window.__pad.pressed = false));
  await waitLog(page, '\\x1b[1;1:3A');
});

test('the first focus shows the hint; blur shows the strip; focus events reach a mode-1004 program', async ({ page }) => {
  await open(page, { args: '["--focus"]' });
  await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.strip:not([hidden])'));
  await focusGame(page);
  await page.waitForFunction(() => !document.querySelector('game-term').shadowRoot.querySelector('.hint').hidden);
  expect(await inShadow(page, (el) => el.shadowRoot.querySelector('.hint').textContent)).toBe("Tab is the game's · hold Esc to leave");
  await waitLog(page, '\\x1b[I');
  await page.evaluate(() => document.querySelector('#before').focus());
  await waitLog(page, '\\x1b[O');
});

test.describe('structure for assistive tech', () => {
  test('the capture textarea has no ARIA role override and keeps its accessible name', async ({ page }) => {
    await open(page, {});
    const cap = await inShadow(page, (el) => {
      const c = el.shadowRoot.querySelector('.cap');
      return { role: c.getAttribute('role'), label: c.getAttribute('aria-label') };
    });
    expect(cap.role).toBeNull();
    expect(cap.label).toBeTruthy();
  });

  test('the first-focus hint is spoken once through a polite live region, then cleared', async ({ page }) => {
    await open(page, {});
    const region = () => inShadow(page, (el) => {
      const l = el.shadowRoot.querySelector('.hint-live');
      return { text: l.textContent, live: l.getAttribute('aria-live'), hidden: l.closest('[aria-hidden="true"]') !== null };
    });
    expect(await region()).toMatchObject({ text: '', live: 'polite', hidden: false });
    await focusGame(page);
    await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.hint-live').textContent !== '');
    expect(await region()).toMatchObject({ text: "Tab is the game's · hold Esc to leave", live: 'polite', hidden: false });
    // blur and refocus: not announced again (one region write per element)
    await page.evaluate(() => document.querySelector('#before').focus());
    await page.waitForTimeout(HINT_MS + 300);
    expect((await region()).text).toBe(''); // cleared after the hint's own time
    await focusGame(page);
    await page.waitForTimeout(300);
    expect((await region()).text).toBe('');
  });

  test('screen reader mode text is a tab stop only while shown; Tab still stays in the game', async ({ page }) => {
    await open(page, {});
    const srTab = () => inShadow(page, (el) => el.shadowRoot.querySelector('.sr').getAttribute('tabindex'));
    expect(await srTab()).toBeNull();
    await focusGame(page);
    await page.keyboard.press('Tab');
    expect(await inShadow(page, (el) => el.shadowRoot.activeElement?.className)).toBe('cap');
    // reach the toolbar the real way (hold Esc), turn the mode on with the keyboard
    await page.keyboard.down('Escape');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.down('Escape');
      await page.waitForTimeout(ESC_HOLD_MS / 12);
    }
    await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.activeElement?.closest?.('.toolbar'), null, { timeout: 4000 });
    await page.keyboard.up('Escape');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await srTab()).toBe('0');
    await page.keyboard.press('Shift+Tab');
    expect(await inShadow(page, (el) => el.shadowRoot.activeElement?.className)).toBe('sr');
    // off again: not a tab stop
    await inShadow(page, (el) => el.shadowRoot.querySelector('button[aria-pressed]').click());
    expect(await srTab()).toBeNull();
  });
});

test('OSC 8 opens only on Ctrl/Cmd-click, with the URL shown; a plain click never opens it', async ({ page }) => {
  await open(page, { args: '["--mouse"]' });
  await page.evaluate(() => {
    window.__opened = [];
    window.open = (...a) => {
      window.__opened.push(a);
      return null;
    };
  });
  await focusGame(page);
  await page.keyboard.press('L');
  await page.waitForTimeout(400);
  const at = await page.evaluate(() => {
    const r = document.querySelector('game-term').shadowRoot.querySelector('canvas').getBoundingClientRect();
    return { x: r.left + (r.width / 80) * 2.5, y: r.top + (r.height / 24) * 19.5 };
  });
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__opened)).toEqual([]);
  const mod = (await isMac(page)) ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  await page.mouse.move(at.x + 1, at.y);
  await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.strip').textContent.includes('https://example.test/x'));
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up(mod);
  await page.waitForFunction(() => window.__opened.length === 1);
  expect(await page.evaluate(() => window.__opened[0])).toEqual(['https://example.test/x', '_blank', 'noopener,noreferrer']);
});

test.describe('real input: focus and pointer', () => {
  test('click-to-start (autoplay=click): focus set up on started: hint shown, gamepad polled', async ({ page }) => {
    await open(page, { autoplay: 'click' }, {
      wait: false,
      init: () => {
        window.__polls = 0;
        navigator.getGamepads = () => { window.__polls++; return []; };
      },
    });
    await page.mouse.click(300, 200); // the poster, a real click
    await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
    await page.waitForFunction(() => !document.querySelector('game-term').shadowRoot.querySelector('.hint').hidden, null, { timeout: 4000 });
    expect(await inShadow(page, (el) => el.shadowRoot.querySelector('.hint').textContent)).toBe("Tab is the game's · hold Esc to leave");
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__polls)).toBeGreaterThan(3);
    await page.keyboard.press('k'); // and keys flow with no further click
    await waitLog(page, 'k');
  });

  test('after the program exits the card button has the focus, and Enter plays again', async ({ page }) => {
    await open(page, {});
    await focusGame(page);
    await page.keyboard.press('q');
    await page.waitForFunction(() => document.querySelector('game-term').state === 'exited');
    await page.waitForTimeout(150);
    expect(await activeInShadow(page)).toBe('button.primary|');
    expect(await page.evaluate(() => document.activeElement.tagName)).toBe('GAME-TERM');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.events.filter((x) => x === 'running').length === 2, null, { timeout: 15000 });
  });

  test('a real click on the toolbar fullscreen button leaves the keys with the game', async ({ page }) => {
    await open(page, {}, { });
    await page.addInitScript(fsStub);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
    await focusGame(page);
    await realClick(page, '.toolbar button[title="Fullscreen"]');
    await page.waitForFunction(() => window.__fs.enter === 1);
    await page.keyboard.press('x');
    await page.keyboard.press('ArrowUp');
    await waitLog(page, 'x|\\x1b[A');
  });

  test('restart from the toolbar keeps fullscreen', async ({ page }) => {
    await open(page, {});
    await page.addInitScript(fsStub);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
    await focusGame(page);
    await page.evaluate(() => document.querySelector('game-term').fullscreen());
    await page.waitForFunction(() => window.__fs.enter === 1);
    await realClick(page, '.toolbar button[title="Restart"]');
    await page.waitForFunction(() => window.events.filter((x) => x === 'running').length === 2, null, { timeout: 15000 });
    expect(await page.evaluate(() => window.__fs.exit)).toBe(0);
    expect(await page.evaluate(() => document.fullscreenElement === document.querySelector('game-term'))).toBe(true);
  });

  test('a real click on "Play fullscreen" while the game has focus is not lost', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await open(page, { cols: '200', rows: '60' });
    await page.addInitScript(fsStub);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('game-term').state === 'running', null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden])')?.textContent.includes('Too small'));
    await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.cap').focus());
    await realClick(page, '.panel:not([hidden]) button');
    await page.waitForFunction(() => window.__fs.enter === 1, null, { timeout: 3000 });
  });

  test('a drag released outside the box still sends the release', async ({ page }) => {
    await open(page, { args: '["--mouse"]' });
    await focusGame(page);
    await page.mouse.move(100, 100);
    await page.mouse.down();
    await page.mouse.move(1200, 690, { steps: 4 }); // out of the box and past it
    await page.mouse.up();
    // the click that focused the game was the first press and release; the drag is the second pair
    await page.waitForFunction(() => ((window.titles.at(-1) ?? '').match(/\\x1b\[<0;\d+;\d+m/g) ?? []).length === 2, null, { timeout: 5000 });
    const got = await log(page);
    expect(got.match(/\\x1b\[<0;\d+;\d+M/g)).toHaveLength(2);
  });

  test('a paste cut at PASTE_MAX shows the hint', async ({ page }) => {
    await open(page, {});
    await focusGame(page);
    await page.evaluate(() => {
      const cap = document.querySelector('game-term').shadowRoot.querySelector('.cap');
      const dt = new DataTransfer();
      dt.setData('text/plain', 'a'.repeat(1000100));
      const paste = new Event('paste', { bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(paste, 'clipboardData', { value: dt });
      cap.dispatchEvent(paste);
    });
    await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.hint').textContent.includes('Paste was cut'));
  });
});

test.describe('phone: Expand', () => {
  const phone = devices['iPhone 13'];
  test.skip(({ browserName }) => browserName !== 'webkit', 'the iPhone profile is WebKit');
  test.use({ viewport: { width: 390, height: 844 }, userAgent: phone.userAgent, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  test('with no element fullscreen, ⤢ Expand fills the viewport, shows the rotate hint; Esc or ✕ restores it', async ({ page }) => {
    await page.addInitScript(() => {
      delete Element.prototype.requestFullscreen;
      delete Element.prototype.webkitRequestFullscreen;
      Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
    });
    await open(page, { autoplay: 'click' }, { wait: false });
    await page.evaluate(() => {
      document.querySelector('game-term').start();
    });
    await page.waitForFunction(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden]) button')?.textContent.includes('Expand'));
    await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.panel:not([hidden]) button').click());
    await expect.poll(() => page.evaluate(() => document.querySelector('game-term').hasAttribute('data-expanded'))).toBe(true);
    const r = await page.evaluate(() => {
      const b = document.querySelector('game-term').getBoundingClientRect();
      return { w: b.width, h: b.height, vw: innerWidth, vh: innerHeight };
    });
    expect(r.w).toBe(r.vw);
    expect(r.h).toBeGreaterThanOrEqual(r.vh - 1);
    expect(await inShadow(page, (el) => el.shadowRoot.querySelector('.hint').textContent)).toBe('Turn sideways for a bigger screen');
    await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.toolbar button:not([hidden])[title="Close"]').click());
    await expect.poll(() => page.evaluate(() => document.querySelector('game-term').hasAttribute('data-expanded'))).toBe(false);
    // and Esc closes it too: expand again from the toolbar, then press Escape in the game
    await page.evaluate(() => document.querySelector('game-term').shadowRoot.querySelector('.toolbar button[title="Fullscreen"]').click());
    await expect.poll(() => page.evaluate(() => document.querySelector('game-term').hasAttribute('data-expanded'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => document.querySelector('game-term').hasAttribute('data-expanded'))).toBe(false);
  });
});
