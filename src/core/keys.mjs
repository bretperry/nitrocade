// Key encoder: a key event plus the terminal's key modes in, the bytes a program reads out.
// Legacy xterm (DECCKM aware) and the kitty keyboard protocol, flags 1, 2, 8 and 16
// (sw.kovidgoyal.net/kitty/keyboard-protocol). Flag 4 (alternate keys) is never reported.
// In the app: host input capture -> keyEventFromDom -> encodeKey -> program stdin. Pure: no DOM, no clock.
//
// Event: {type?: "press"|"repeat"|"release", key, code?, shift, ctrl, alt, meta, altGraph, capsLock, numLock}
// (DOM KeyboardEvent names; meta is Cmd/Win and goes out as kitty "super"). Missing booleans mean false.
// Returns "" when the key sends nothing (release without flag 2, dead keys, unknown named keys).
//
// Choices where the spec is silent:
// - Any nonzero flag selects the CSI form for functional keys, so arrows stay CSI A under DECCKM once a program
//   enabled kitty flags; DECCKM (SS3 arrows, Home, End; SS3 F1-F4) applies only to legacy encoding.
// - Legacy encoding drops Cmd/Win chords (meta): a terminal has no byte for them.
// - Lock modifiers (caps, num): spec, "Disambiguate escape codes": "not reported for text producing keys" without
//   flag 8. Functional keys carry them under flag 1 or 8. The spec does not say whether flag 2 alone adds them to
//   functional keys; here it does not (checked 2026-12-03 against a model summary of the page, not its verbatim text).
// - Release of Enter, Tab and Backspace is reported only with flag 8 (spec, "Disambiguate escape codes").

export const KITTY_DISAMBIGUATE = 1;
export const KITTY_EVENT_TYPES = 2;
export const KITTY_ALL_KEYS = 8;
export const KITTY_ASSOC_TEXT = 16;
const SUPPORTED = KITTY_DISAMBIGUATE | KITTY_EVENT_TYPES | KITTY_ALL_KEYS | KITTY_ASSOC_TEXT;

const SHIFT = 1;
const ALT = 2;
const CTRL = 4;
const SUPER = 8;
const CAPS = 64;
const NUM = 128;

const CSI_FINAL = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };
const SS3_FKEY = { F1: "P", F2: "Q", F3: "R", F4: "S" };
const KITTY_FKEY = { F1: "P", F2: "Q", F4: "S" }; // F3 is CSI 13 ~ (CSI R would clash with a cursor report)
const TILDE = {
  Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F3: 13, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24,
};
const LEGACY_TILDE_HIGH = { F13: 25, F14: 26, F15: 28, F16: 29, F17: 31, F18: 32, F19: 33, F20: 34 };
const KITTY_U = { PrintScreen: 57361, Pause: 57362, ContextMenu: 57363 };
const KEYPAD_NAV = {
  ArrowLeft: 57417, ArrowRight: 57418, ArrowUp: 57419, ArrowDown: 57420, PageUp: 57421, PageDown: 57422,
  Home: 57423, End: 57424, Insert: 57425, Delete: 57426, Clear: 57427,
};
const KEYPAD_OTHER = {
  NumpadDecimal: 57409, NumpadDivide: 57410, NumpadMultiply: 57411, NumpadSubtract: 57412, NumpadAdd: 57413,
  NumpadEnter: 57414, NumpadEqual: 57415, NumpadComma: 57416,
};
const SHIFTED_US = {
  "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
  "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", '"': "'", "<": ",", ">": ".", "?": "/", "~": "`",
};
const CTRL_PUNCT = { "@": 0, " ": 0, "[": 27, "\\": 28, "]": 29, "^": 30, "_": 31, "/": 31, "?": 127,
  2: 0, 3: 27, 4: 28, 5: 29, 6: 30, 7: 31, 8: 127 };

/** Builds a kitty-style CSI sequence. num null on a final-letter key omits the leading 1 when unmodified. */
function seq(num, final, mods, type, text) {
  const m = 1 + mods;
  const hasMod = m > 1 || type > 1;
  let s = "\x1b[";
  if (num !== null) s += num;
  else if (hasMod) s += "1";
  if (hasMod || text) s += ";" + (hasMod ? m + (type > 1 ? ":" + type : "") : "");
  if (text) s += ";" + text;
  return s + final;
}

function modBits(ev, locks) {
  return (ev.shift ? SHIFT : 0) | (ev.alt ? ALT : 0) | (ev.ctrl ? CTRL : 0) | (ev.meta ? SUPER : 0)
    | (locks && ev.capsLock ? CAPS : 0) | (locks && ev.numLock ? NUM : 0);
}

const isNamed = (key) => key.length > 1 && /^[A-Za-z][A-Za-z0-9]*$/.test(key);

function isText(key) {
  for (const ch of key) {
    const c = ch.codePointAt(0);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return key.length > 0;
}

/** Codepoints joined by ":" for the kitty text field, or "" when any is a control code. */
function textField(text) {
  const out = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c < 0xa0)) return "";
    out.push(c);
  }
  return out.join(":");
}

/** The key's unshifted codepoint, as kitty reports it: lowercase letters, digit or US symbol under Shift. */
function baseCode(ev, textFromAltGr) {
  const key = ev.key;
  const lower = key.toLowerCase();
  if (lower !== key.toUpperCase() || textFromAltGr || !ev.shift) return lower.codePointAt(0); // a letter, or nothing to undo
  const dg = /^Digit(\d)$/.exec(ev.code ?? "");
  if (dg) return dg[1].charCodeAt(0);
  if (SHIFTED_US[key] && !/^Key/.test(ev.code ?? "")) return SHIFTED_US[key].codePointAt(0);
  return key.codePointAt(0);
}

function ctrlChar(key) {
  const lower = key.toLowerCase();
  if (/^[a-z]$/.test(lower)) return String.fromCharCode(lower.charCodeAt(0) - 96);
  const c = CTRL_PUNCT[key];
  return c === undefined ? undefined : String.fromCharCode(c);
}

function modifierKeyCode(ev) {
  const right = (name) => (ev.code === name ? 1 : 0);
  switch (ev.key) {
    case "Shift": return 57441 + 6 * right("ShiftRight");
    case "Control": return 57442 + 6 * right("ControlRight");
    case "Alt": return 57443 + 6 * right("AltRight");
    case "Meta": case "OS": case "Super": return 57444 + 6 * right("MetaRight");
    case "AltGraph": return 57453;
    case "CapsLock": return 57358;
    case "ScrollLock": return 57359;
    case "NumLock": return 57360;
    default: return 0;
  }
}

function keypadCode(ev, nav) {
  const m = /^Numpad(\d)$/.exec(ev.code);
  if (m) return nav[ev.key] ?? 57399 + Number(m[1]);
  return KEYPAD_OTHER[ev.code] ?? nav[ev.key] ?? 0;
}

function legacyFunctional(key, ev, decckm) {
  const m = modBits(ev, false);
  const xm = m > 0 ? `;${1 + m}` : "";
  if (CSI_FINAL[key]) return m ? `\x1b[1${xm}${CSI_FINAL[key]}` : (decckm ? "\x1bO" : "\x1b[") + CSI_FINAL[key];
  if (SS3_FKEY[key]) return m ? `\x1b[1${xm}${SS3_FKEY[key]}` : `\x1bO${SS3_FKEY[key]}`;
  const n = TILDE[key] ?? LEGACY_TILDE_HIGH[key];
  return n === undefined ? "" : `\x1b[${n}${xm}~`;
}

function kittyFunctional(key, ev, f, t) {
  const m = modBits(ev, f & (KITTY_DISAMBIGUATE | KITTY_ALL_KEYS));
  if (CSI_FINAL[key]) return seq(null, CSI_FINAL[key], m, t);
  if (KITTY_FKEY[key]) return seq(null, KITTY_FKEY[key], m, t);
  if (TILDE[key] !== undefined) return seq(TILDE[key], "~", m, t);
  if (KITTY_U[key] !== undefined) return seq(KITTY_U[key], "u", m, t);
  const fn = /^F(\d{1,2})$/.exec(key);
  if (fn && Number(fn[1]) >= 13 && Number(fn[1]) <= 35) return seq(57376 + Number(fn[1]) - 13, "u", m, t);
  return "";
}

const isFunctional = (key) =>
  key in CSI_FINAL || key in TILDE || key in SS3_FKEY || key in LEGACY_TILDE_HIGH || key in KITTY_U
  || /^F(1[3-9]|2\d|3[0-5])$/.test(key);

/**
 * @param {object} ev key event (see header)
 * @param {{flags?: number, decckm?: boolean}} [modes] kitty flag bits in force (top of the program's stack) and DECCKM
 * @returns {string} bytes to send to the program, "" for none
 */
export function encodeKey(ev, { flags = 0, decckm = false } = {}) {
  const key = ev?.key;
  if (typeof key !== "string" || key === "") return "";
  const f = flags & SUPPORTED;
  let t = ev.type === "release" ? 3 : ev.type === "repeat" ? 2 : 1;
  if (!(f & KITTY_EVENT_TYPES)) {
    if (t === 3) return "";
    t = 1;
  }
  const all = (f & KITTY_ALL_KEYS) !== 0;
  const disambig = (f & (KITTY_DISAMBIGUATE | KITTY_ALL_KEYS)) !== 0;

  const modKey = modifierKeyCode(ev);
  if (modKey) return all ? seq(modKey, "u", modBits(ev, true), t) : "";

  if (all && typeof ev.code === "string" && ev.code.startsWith("Numpad")) {
    const code = keypadCode(ev, KEYPAD_NAV);
    if (code) {
      const text = f & KITTY_ASSOC_TEXT && t !== 3 && !ev.ctrl && !ev.alt && !ev.meta && /^[0-9.+\-*/=,]$/.test(key)
        ? textField(key) : "";
      return seq(code, "u", modBits(ev, true), t, text);
    }
  }

  if (!f && ev.meta) return "";
  if (!disambig && t === 3 && !isFunctional(key)) return ""; // flag 2 alone: only escape-coded keys report a release

  if (key === "Escape") {
    if (disambig) return seq(27, "u", modBits(ev, true), t);
    return ev.alt ? "\x1b\x1b" : "\x1b";
  }

  if (key === "Enter" || key === "Tab" || key === "Backspace") {
    const code = key === "Enter" ? 13 : key === "Tab" ? 9 : 127;
    const chord = ev.shift || ev.alt || ev.ctrl || ev.meta;
    if (t === 3 && !all) return "";
    if (all || (disambig && chord)) return seq(code, "u", modBits(ev, true), t);
    if (key === "Tab" && ev.shift && !ev.alt && !ev.ctrl) return "\x1b[Z";
    const base = key === "Enter" ? "\r" : key === "Tab" ? "\t" : ev.ctrl ? "\x08" : "\x7f";
    return ev.alt ? "\x1b" + base : base;
  }

  if (isFunctional(key)) return f ? kittyFunctional(key, ev, f, t) : legacyFunctional(key, ev, decckm);
  if (isNamed(key) || !isText(key)) return "";

  // Text key. AltGr yields text, never a Ctrl-Alt chord (plan: API, Keyboard and focus). Windows reports AltGr as
  // ctrl+alt with the typed character; an ASCII letter there is taken as a real Ctrl-Alt-letter chord, since no
  // layout's AltGr needs one and AltGraph state (true on Windows AltGr) still marks genuine AltGr text.
  const altGr = ev.altGraph === true || (ev.ctrl && ev.alt && [...key].length === 1 && !/^[A-Za-z]$/.test(key));
  const e = altGr ? { ...ev, ctrl: false, alt: false } : ev;
  const chord = e.ctrl || e.alt || e.meta;
  if (all) {
    const text = f & KITTY_ASSOC_TEXT && t !== 3 && !chord ? textField(key) : "";
    return seq(baseCode(e, altGr), "u", modBits(e, true), t, text);
  }
  if (disambig) return chord ? seq(baseCode(e, altGr), "u", modBits(e, false), t) : t === 3 ? "" : key;
  if (e.meta) return "";
  let s = key;
  if (e.ctrl) s = ctrlChar(key) ?? key;
  return e.alt ? "\x1b" + s : s;
}

/**
 * Text that has no key behind it (IME commit, phone keyboard, `beforeinput`). With flags 8 and 16 a program is
 * told as `CSI 0 ; ; text u`; otherwise the characters go as they are. ESC and other control codes are dropped.
 * @param {string} text
 * @param {{flags?: number}} [modes]
 */
export function encodeText(text, { flags = 0 } = {}) {
  const clean = [...String(text)].filter((ch) => {
    const c = ch.codePointAt(0);
    return c >= 0x20 && c !== 0x7f && !(c >= 0x80 && c < 0xa0);
  }).join("");
  if (!clean) return "";
  const f = flags & SUPPORTED;
  if ((f & KITTY_ALL_KEYS) && (f & KITTY_ASSOC_TEXT)) return seq(0, "u", 0, 1, textField(clean));
  return clean;
}

/**
 * DOM KeyboardEvent (or any object with its fields) to the event encodeKey reads.
 * @param {object} ev keydown or keyup
 * @param {"press"|"repeat"|"release"} [type] defaults to repeat or press from ev.repeat; pass "release" for keyup
 */
export function keyEventFromDom(ev, type) {
  const state = (name) => (typeof ev.getModifierState === "function" ? ev.getModifierState(name) === true : false);
  return {
    type: type ?? (ev.repeat ? "repeat" : "press"),
    key: ev.key,
    code: ev.code ?? "",
    shift: ev.shiftKey === true,
    ctrl: ev.ctrlKey === true,
    alt: ev.altKey === true,
    meta: ev.metaKey === true,
    altGraph: state("AltGraph"),
    capsLock: state("CapsLock"),
    numLock: state("NumLock"),
  };
}
