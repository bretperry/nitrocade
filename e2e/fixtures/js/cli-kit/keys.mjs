// Key and mouse byte decoder plus the one keymap (vim keys, arrows, Ctrl-n/p, 1-9 jump, mouse).
// In the app: every screen's input goes bytes → decode → keymap → action; no screen reads keys itself.
// Used by: the Phase 2 screen loop and widgets, keys.test.mjs. Spec: docs/rulings/2026-11-21-cli-kit-keymap.md.
// Uses: knobs.mjs (constants only; pure).

import { KITTY_TEXT_MAX } from "./knobs.mjs";
//
// Events: {key,ctrl,alt,shift} (key is one printable char or a name: up down left right home end
// pgup pgdn delete insert enter tab esc backspace) | {mouse:{x,y,button,action}} (x,y 0-based; button
// left|middle|right; action press|release|drag) | {wheel:-1|1} (-1 = up).
// Actions: up down left right top bottom jump:N select toggle next prev filter back help quit click
// type backspace, plus whatever the app's keymap(extra) maps to.
// Kitty keyboard events add type press|repeat|release (and text for associated text; super:true when Super/Hyper/Meta is held) to a key event;
// {kittyFlags:N} answers kitty.query. Legacy events never carry type.

function keyEv(key, { ctrl = false, alt = false, shift = false } = {}) {
  return { key, ctrl, alt, shift };
}

function fromChar(ch, alt = false) {
  const c = ch.codePointAt(0);
  if (c === 13 || c === 10) return keyEv("enter", { alt });
  if (c === 9) return keyEv("tab", { alt });
  if (c === 127 || c === 8) return keyEv("backspace", { alt });
  if (c === 0) return keyEv(" ", { ctrl: true, alt });
  if (c >= 1 && c <= 26) return keyEv(String.fromCharCode(c + 96), { ctrl: true, alt });
  if (c >= 28 && c <= 31) return keyEv(String.fromCharCode(c + 64), { ctrl: true, alt });
  return keyEv(ch, { alt });
}

const CSI_FINAL = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };
const CSI_TILDE = { 1: "home", 2: "insert", 3: "delete", 4: "end", 5: "pgup", 6: "pgdn", 7: "home", 8: "end" };

function mods(n) {
  const m = n > 1 ? n - 1 : 0;
  return { shift: !!(m & 1), alt: !!(m & 2), ctrl: !!(m & 4) };
}

function sgrMouse(params, final) {
  const parts = params.slice(1).split(";");
  if (parts.length !== 3 || !parts.every((p) => /^\d{1,9}$/.test(p))) return null;
  const [b, x, y] = parts.map(Number);
  if (b & 64) {
    if (final !== "M") return null;
    const d = b & 3;
    return d === 0 ? { wheel: -1 } : d === 1 ? { wheel: 1 } : null;
  }
  const button = ["left", "middle", "right"][b & 3];
  if (!button) return null; // 3 = no button (bare motion)
  const action = final === "m" ? "release" : b & 32 ? "drag" : "press";
  return { mouse: { x: Math.max(0, x - 1), y: Math.max(0, y - 1), button, action } };
}

// ── kitty keyboard protocol (sw.kovidgoyal.net/kitty/keyboard-protocol) ──
// Request flags: 1 disambiguate, 2 event types (press/repeat/release), 4 alternate keys, 8 all keys as
// escapes, 16 associated text. Terminals without it ignore all three sequences.
export const kitty = {
  push: (flags = 1) => `\x1b[>${Number(flags) | 0}u`,
  pop: "\x1b[<u",
  query: "\x1b[?u",
};

// Functional keys in the kitty private-use block (and CSI u codes for the legacy named keys).
const KITTY_NAMED = {
  27: "esc", 13: "enter", 9: "tab", 127: "backspace", 8: "backspace",
  57414: "enter", 57417: "left", 57418: "right", 57419: "up", 57420: "down",
  57421: "pgup", 57422: "pgdn", 57423: "home", 57424: "end", 57425: "insert", 57426: "delete",
};
const KITTY_TYPES = { 1: "press", 2: "repeat", 3: "release" };

// params "code[:shifted[:base]];mods[:event][;text:text...]" + final (u, A-D, H, F, ~) → event | null.
function kittyKey(params, fin) {
  const num = (s) => (/^\d{1,9}$/.test(s ?? "") ? Number(s) : 0);
  const fields = params.split(";", 3);
  const [code, shifted] = fields[0].split(":").map(num);
  const [modn, evn] = (fields[1] ?? "").split(":");
  const m = mods(num(modn) || 1);
  const type = KITTY_TYPES[num(evn) || 1];
  if (!type) return null;
  let key;
  if (fin === "u") {
    key = KITTY_NAMED[code];
    if (!key && code >= 57344 && code <= 63743) {
      key = code >= 57399 && code <= 57408 ? String(code - 57399) : null; // keypad digits
    } else if (!key && code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
      const ch = String.fromCodePoint(code);
      key = shifted && m.shift ? String.fromCodePoint(shifted) : m.shift && /^[a-z]$/.test(ch) ? ch.toUpperCase() : ch;
    }
  } else if (fin === "~") key = CSI_TILDE[code];
  else key = CSI_FINAL[fin];
  if (!key) return null;
  const ev = { ...keyEv(key, m), type };
  if (((num(modn) || 1) - 1) & (8 | 16 | 32)) ev.super = true;
  // Cap the field before splitting: at most KITTY_TEXT_MAX codepoints of up to 7 digits plus a colon each.
  const text = (fields[2] ?? "").slice(0, KITTY_TEXT_MAX * 9).split(":", KITTY_TEXT_MAX).map(num)
    .filter((c) => c >= 32 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff));
  if (text.length && fin === "u") {
    ev.text = "";
    for (const c of text) ev.text += String.fromCodePoint(c);
    if (!m.ctrl && !m.alt && text.length === 1) ev.key = ev.text;
  }
  return ev;
}

// Parses chars from the start; returns {out, rest}. With final=false an incomplete trailing escape sequence is
// left in `rest` for the next chunk; with final=true it is resolved (a lone ESC is `esc`, a malformed CSI is dropped).
function parse(cs, final) {
  const out = [];
  let i = 0;
  while (i < cs.length) {
    const ch = cs[i];
    if (ch !== "\x1b") {
      out.push(fromChar(ch));
      i++;
      continue;
    }
    const next = cs[i + 1];
    if (next === undefined && !final) break;
    if (next === undefined || next === "\x1b") {
      out.push(keyEv("esc"));
      i++;
      continue;
    }
    if (next === "[") {
      let j = i + 2;
      let params = "";
      while (j < cs.length && cs[j] >= "\x20" && cs[j] <= "\x3f") params += cs[j++];
      const fin = cs[j];
      if (fin === undefined && !final) break;
      if (fin === undefined || fin < "\x40" || fin > "\x7e") {
        i = j; // malformed: drop what we read, resume at the offending char
        continue;
      }
      i = j + 1;
      if (params[0] === "<" && (fin === "M" || fin === "m")) {
        const ev = sgrMouse(params, fin);
        if (ev) out.push(ev);
        continue;
      }
      if (params[0] === "?" && fin === "u") {
        if (/^\?\d{1,9}$/.test(params)) out.push({ kittyFlags: Number(params.slice(1)) }); // reply to kitty.query
        continue;
      }
      if (fin === "u" || (params.includes(":") && (CSI_FINAL[fin] || fin === "~"))) {
        const ev = /^[\d:;]*$/.test(params) ? kittyKey(params, fin) : null;
        if (ev) out.push(ev);
        continue;
      }
      const nums = params.split(";").map((p) => (/^\d{1,9}$/.test(p) ? Number(p) : 0));
      if (fin === "Z") out.push(keyEv("tab", { shift: true }));
      else if (CSI_FINAL[fin]) out.push(keyEv(CSI_FINAL[fin], mods(nums[1])));
      else if (fin === "~" && CSI_TILDE[nums[0]]) out.push(keyEv(CSI_TILDE[nums[0]], mods(nums[1])));
      continue;
    }
    if (next === "O") {
      const f = cs[i + 2];
      if (f === undefined && !final) break;
      i += f === undefined ? 2 : 3;
      if (f && CSI_FINAL[f]) out.push(keyEv(CSI_FINAL[f]));
      continue;
    }
    out.push(fromChar(next, true)); // ESC + char = Alt + char
    i += 2;
  }
  return { out, rest: cs.slice(i) };
}

// Streaming decoder: push(bytes) → Event[] buffers a CSI/SS3 sequence or multibyte char split across reads.
// flush() → Event[] resolves what is left (a lone ESC becomes `esc`); the caller owns the timer that calls it.
// Any split of a byte stream, then flush, yields the same events as decode() of the whole stream.
export function createDecoder() {
  let sdec = new TextDecoder("utf-8");
  let pending = [];
  return {
    push(bytes) {
      const str = typeof bytes === "string" ? bytes : sdec.decode(bytes, { stream: true });
      const { out, rest } = parse([...pending, ...Array.from(str)], false);
      pending = rest;
      return out;
    },
    pending: () => pending.length > 0, // a sequence is half-read: the caller should arm its flush timer
    flush() {
      const { out } = parse([...pending, ...Array.from(sdec.decode())], true);
      pending = [];
      sdec = new TextDecoder("utf-8");
      return out;
    },
  };
}

// bytes (Uint8Array | Buffer | string) → Event[]. Never throws; unknown sequences are dropped.
export function decode(bytes) {
  const d = createDecoder();
  return [...d.push(bytes), ...d.flush()];
}

const CORE_CHARS = {
  k: "up", j: "down", h: "left", l: "right", g: "top", G: "bottom", q: "quit", "/": "filter", "?": "help", " ": "toggle",
};
const CORE_NAMED = { up: "up", down: "down", left: "left", right: "right", home: "top", end: "bottom", enter: "select", tab: "next", esc: "back" };
const CORE_CTRL = { n: "down", p: "up", c: "quit" };
const RESERVED_LETTERS = new Set(["h", "j", "k", "l", "g", "G", "q"]);

// keymap(extra) → (event, {textFocus}) → action | null.
// extra: {letter: action} for a-z / A-Z except h j k l g G q; any clash or non-letter throws now.
export function keymap(extra = {}) {
  const app = new Map();
  for (const [k, action] of Object.entries(extra)) {
    if (!/^[a-zA-Z]$/.test(k)) throw new Error(`keymap: "${k}" is not a letter; apps may bind a-z and A-Z only`);
    if (RESERVED_LETTERS.has(k)) throw new Error(`keymap: "${k}" is a core key (h j k l g G q) and cannot be rebound`);
    if (typeof action !== "string" || !action) throw new Error(`keymap: "${k}" needs an action name`);
    app.set(k, action);
  }
  return (ev, { textFocus = false } = {}) => {
    if (!ev || typeof ev !== "object") return null;
    if ("wheel" in ev) return ev.wheel < 0 ? "up" : ev.wheel > 0 ? "down" : null;
    if ("mouse" in ev) return ev.mouse.button === "left" && ev.mouse.action === "press" ? "click" : null;
    if ("kittyFlags" in ev || ev.type === "release" || ev.super) return null; // a release is for apps that track held keys; Super/Hyper/Meta chords belong to the terminal
    const { key, ctrl, alt } = ev;
    if (ctrl) return CORE_CTRL[key] ?? null; // Ctrl-C quits in any state, text focus included
    if (key === "tab") return ev.shift ? "prev" : "next";
    if (key === "backspace") return textFocus ? "backspace" : null;
    if (CORE_NAMED[key]) {
      if (alt) return null;
      if (textFocus && (key === "home" || key === "end")) return null;
      return CORE_NAMED[key];
    }
    if (alt || typeof key !== "string" || [...key].length !== 1) return null;
    if (textFocus) return "type";
    if (key >= "1" && key <= "9") return `jump:${key}`;
    if (CORE_CHARS[key]) return CORE_CHARS[key];
    return app.get(key) ?? null;
  };
}

const ROWS = [
  ["Move", "j k · ↑ ↓ · Ctrl-n Ctrl-p", "Mouse wheel too"],
  ["Change", "h l · ← →", ""],
  ["Top / bottom", "g G · Home End", ""],
  ["Jump to row", "1-9", "Or click the row"],
  ["Select", "Enter · click", ""],
  ["Toggle", "Space", "On a non-toggle row: same as select"],
  ["Next / prev field", "Tab · Shift-Tab", ""],
  ["Filter", "/", "Esc clears the text, then leaves"],
  ["Back", "Esc", ""],
  ["Help", "?", "This screen"],
  ["Quit", "q · Ctrl-C", "Ctrl-C works everywhere"],
];

// Rows for the `?` screen: [{ label, keys, note }], the app's extras last.
export function helpRows(extra = {}) {
  keymap(extra); // validates
  const rows = ROWS.map(([label, keys, note]) => ({ label, keys, note }));
  for (const [k, action] of Object.entries(extra)) rows.push({ label: action, keys: k, note: "" });
  return rows;
}

// The one-line footer hint shown on every screen. {help:false} drops "? help" for a row (the button
// row) under a header that already shows it; widgets.mjs builds its hint from this, so the two agree.
const HINT = ["j/k ↑↓ move", "/ filter", "⏎ or click"];
export const footerHint = ({ help = true } = {}) => [...HINT, ...(help ? ["? help"] : [])].join(" · ");
