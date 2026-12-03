// Input capture: DOM key, text, paste, mouse, and gamepad events in, program stdin bytes out.
// It holds the rules that decide what reaches the program, so they can be tested with plain objects
// (src/host/input.test.mjs) and the element only wires DOM events to it.
// Contract: docs/plans/game-term.md → API → Keyboard and focus.
//
// Every key goes to the program while focused, Tab included. Not sent, never preventDefault'ed:
// browser keys (reload Ctrl/Cmd-R and F5, devtools F12 and Ctrl/Cmd-Shift-I, zoom Ctrl/Cmd + - 0),
// the paste chord (Cmd-V on macOS, Ctrl-Shift-V elsewhere: the textarea's paste event carries it),
// and anything that encodes to nothing. Ctrl-V is a game key. With Keyboard Lock active the browser
// shortcuts reach the program too (the page can't reload anyway) and the Esc hold is off.
// Holding Esc ESC_HOLD_MS calls onEscHold (focus moves to the toolbar); the Esc press itself was
// already sent, autorepeat of it is swallowed while the hold timer runs, and the blur that follows
// releases every held key. A Meta keyup releases every held key (macOS drops keyups under Cmd).
// Text without a key behind it (IME, dead keys, phone keyboards) arrives through beforeinput and
// compositionend, and goes out as text. Used by: element.mjs.

import { encodeKey, encodeText, keyEventFromDom } from '../core/keys.mjs';
import { gamepadStep } from '../core/gamepad.mjs';
import { createMouseEncoder } from '../core/mouse.mjs';
import { encodePaste } from '../core/paste.mjs';
import { ESC_HOLD_MS, PASTE_MAX } from '../knobs.mjs';

const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const METAS = new Set(['Meta', 'OS']);
const BROWSER_FKEYS = new Set(['F5', 'F12']);

/** True for a Cmd-V (macOS) or Ctrl-Shift-V (elsewhere) keydown: the paste chord. */
export function isPasteChord(ev, isMac) {
  const v = typeof ev.key === 'string' && ev.key.toLowerCase() === 'v';
  if (!v) return false;
  return isMac ? ev.metaKey === true && !ev.ctrlKey && !ev.altKey : ev.ctrlKey === true && ev.shiftKey === true && !ev.altKey && !ev.metaKey;
}

/**
 * True for a key the browser keeps: reload, devtools, zoom, always (Keyboard Lock included); and,
 * without Keyboard Lock, Ctrl/Cmd W, T, N. Under the lock only those three reach the program.
 */
export function isBrowserKey(ev, lock = false) {
  const mod = ev.ctrlKey === true || ev.metaKey === true;
  const k = typeof ev.key === 'string' ? ev.key.toLowerCase() : '';
  if (BROWSER_FKEYS.has(ev.key)) return true;
  if (!mod) return false;
  if (k === 'r') return true;
  if (ev.shiftKey && k === 'i') return true;
  if (k === '+' || k === '=' || k === '-' || k === '_' || k === '0') return true;
  return !lock && !ev.altKey && (k === 'w' || k === 't' || k === 'n');
}

/**
 * @param {object} o
 * @param {(data: string | Uint8Array) => void} o.send to the program's stdin
 * @param {() => object} o.modes the mirrored modes ({cursorKeys, mouse, sgrMouse, focus, paste, kittyFlags})
 * @param {boolean} o.isMac
 * @param {() => boolean} o.lockActive Keyboard Lock is on
 * @param {() => void} o.onEscHold
 * @param {{setTimeout: Function, clearTimeout: Function}} [o.timers]
 * @param {() => number} [o.now]
 * @param {() => void} [o.onPasteTruncated]
 */
export function createInput(o) {
  const timers = o.timers ?? { setTimeout: (f, ms) => globalThis.setTimeout(f, ms), clearTimeout: (t) => globalThis.clearTimeout(t) };
  const now = o.now ?? (() => globalThis.performance.now());
  const held = new Map(); // code (or key) → the press event, for the release on blur
  const mouse = createMouseEncoder();
  let padHeld = [];
  let escTimer = null;
  let composed = { text: '', at: -Infinity };

  const modes = () => o.modes();
  const encode = (ev) => encodeKey(ev, { flags: modes().kittyFlags, decckm: modes().cursorKeys });
  const keyId = (ev) => (ev.code || ev.key);

  function release(entry) {
    const s = encode({ ...entry, type: 'release' });
    if (s) o.send(s);
  }

  function clearEsc() {
    if (escTimer !== null) timers.clearTimeout(escTimer);
    escTimer = null;
  }

  const api = {
    /** @returns {boolean} true when the event was used: call preventDefault */
    keydown(ev) {
      if (ev.isComposing || ev.keyCode === 229 || ev.key === 'Dead' || ev.key === 'Unidentified' || ev.key === 'Process') return false;
      if (isPasteChord(ev, o.isMac)) return false;
      if (isBrowserKey(ev, o.lockActive())) return false;
      if (ev.key === 'Escape') {
        if (held.has('Escape') && ev.repeat) return escTimer !== null; // swallow autorepeat while the hold timer runs
      }
      const e = keyEventFromDom(ev);
      const id = keyId(ev);
      if (held.has(id) && !ev.repeat) e.type = 'repeat'; // a missed keyup: keep it a repeat, not a second press
      const s = encode(e);
      if (e.type === 'press' || e.type === 'repeat') held.set(id, { ...e, type: 'press' });
      if (ev.key === 'Escape' && !ev.repeat && escTimer === null && !o.lockActive()) {
        escTimer = timers.setTimeout(() => {
          escTimer = null;
          o.onEscHold();
        }, ESC_HOLD_MS);
      }
      if (!s) return false;
      o.send(s);
      return true;
    },

    /** @returns {boolean} */
    keyup(ev) {
      if (ev.key === 'Escape') clearEsc();
      if (METAS.has(ev.key)) {
        api.releaseAll();
        return false;
      }
      // Only a key that is down gets a release: a keyup for a pass-through key (F5, Ctrl-=), or a late one after a
      // blur already released it, sends nothing.
      if (!held.delete(keyId(ev))) return false;
      if (ev.isComposing || ev.key === 'Dead' || ev.key === 'Unidentified' || ev.key === 'Process') return false;
      if (isPasteChord(ev, o.isMac)) return false;
      const s = encode(keyEventFromDom(ev, 'release'));
      if (!s) return false;
      o.send(s);
      return true;
    },

    /** A release for every held key and pad button; the Esc hold timer is cancelled. Call on blur and when hidden. */
    releaseAll() {
      clearEsc();
      const all = [...held.values()];
      held.clear();
      for (const e of all) release(e);
      if (padHeld.length) api.pad([]);
    },

    /** beforeinput on the textarea. @returns {boolean} true: preventDefault */
    beforeinput(ev) {
      if (ev.inputType === 'insertText' || ev.inputType === 'insertReplacementText') {
        const text = ev.data ?? '';
        if (text === composed.text && now() - composed.at < 50) return true; // already sent by compositionend
        const s = encodeText(text, { flags: modes().kittyFlags });
        if (s) o.send(s);
        return true;
      }
      return false; // insertCompositionText waits for compositionend; paste has its own event
    },

    /** compositionend: the committed IME text. */
    compositionend(text) {
      const s = encodeText(text ?? '', { flags: modes().kittyFlags });
      composed = { text: text ?? '', at: now() };
      if (s) o.send(s);
    },

    /** Clipboard text from a paste event. Bracketed when the program enabled 2004. */
    paste(text) {
      const { data, truncated } = encodePaste(text, { bracketed: modes().paste, max: PASTE_MAX });
      if (data) o.send(data);
      if (truncated) o.onPasteTruncated?.();
    },

    /**
     * A pointer event already mapped to a cell: {action, button, x, y, shift, alt, ctrl}.
     * @returns {boolean} true when the program is in a mouse mode and got it
     */
    mouse(ev) {
      const m = modes();
      if (!m.mouse) return false;
      const s = mouse.encode(ev, { tracking: m.mouse, sgr: m.sgrMouse });
      if (!s) return false;
      o.send(m.sgrMouse ? s : latin1(s));
      return true;
    },

    /** Focus events (mode 1004). */
    focus(on) {
      if (modes().focus) o.send(on ? '\x1b[I' : '\x1b[O');
    },

    /** One Gamepad snapshot (navigator.getGamepads()), one call per frame. */
    pad(pads) {
      const { held: next, events } = gamepadStep(padHeld, pads);
      padHeld = next;
      for (const ev of events) {
        const s = encode({ type: ev.type, key: ev.key, code: ev.code });
        if (s) o.send(s);
      }
    },

    get heldKeys() {
      return [...held.keys()];
    },
    get holdingEsc() {
      return escTimer !== null;
    },
    resetMouse: () => mouse.reset(),
  };
  return api;
}
