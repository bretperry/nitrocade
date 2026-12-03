// Mouse encoder: a cell-addressed mouse event plus the program's mouse modes in, report bytes out.
// Tracking 1000 (press, release, wheel), 1002 (adds drag), 1003 (adds all motion); SGR 1006 or classic X10 bytes.
// In the app: host pointer capture (pixels -> cell) -> encode -> program stdin; with tracking 0 the page scrolls instead.
// Pure: no DOM, no clock; the only state is the last motion cell, so a still pointer sends nothing twice.
//
// Event: {action: "press"|"release"|"move"|"wheel", button, x, y (0-based cell), shift, alt, ctrl}.
// button: "left" | "middle" | "right"; on a move, the button held or "none"; on a wheel, the direction
// "up" | "down" | "wheel-left" | "wheel-right".
// Without SGR the report is xterm's classic form: ESC [ M then three bytes, each value + 32. A 1-based cell past 223
// (0-based x or y past 222) does not fit a byte, so nothing is sent; programs that need more ask for 1006.
// The returned string's characters are those bytes (code units 32..255): the host must write them as Latin-1,
// not UTF-8, or values past 127 become two bytes.

const BUTTON = { left: 0, middle: 1, right: 2, none: 3 };
const WHEEL = { up: 64, down: 65, "wheel-left": 66, "wheel-right": 67 };
const MOTION = 32;
const X10_MAX_CELL = 222; // 0-based; 32 + (cell + 1) must stay <= 255

/** @returns {{encode(ev: object, modes: {tracking: number, sgr: boolean}): string, reset(): void}} */
export function createMouseEncoder() {
  let last = null; // "tracking,sgr,x,y,cb" of the last motion report: a mode change rearms the dedupe

  function encode(ev, { tracking = 0, sgr = false } = {}) {
    if (tracking !== 1000 && tracking !== 1002 && tracking !== 1003) return "";
    if (!ev || !Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return "";
    const x = Math.max(0, Math.floor(ev.x));
    const y = Math.max(0, Math.floor(ev.y));
    const mods = (ev.shift ? 4 : 0) | (ev.alt ? 8 : 0) | (ev.ctrl ? 16 : 0);
    let cb;
    let final = "M";
    switch (ev.action) {
      case "press":
        if (!(ev.button in BUTTON) || ev.button === "none") return "";
        cb = BUTTON[ev.button] + mods;
        break;
      case "release":
        if (!(ev.button in BUTTON) || ev.button === "none") return "";
        cb = (sgr ? BUTTON[ev.button] : 3) + mods;
        if (sgr) final = "m";
        break;
      case "wheel":
        if (!(ev.button in WHEEL)) return "";
        cb = WHEEL[ev.button] + mods;
        break;
      case "move": {
        const none = ev.button === undefined || ev.button === "none";
        if (tracking === 1000 || (none && tracking === 1002)) return "";
        if (!none && !(ev.button in BUTTON)) return "";
        cb = (none ? 3 : BUTTON[ev.button]) + MOTION + mods;
        const id = `${tracking},${sgr},${x},${y},${cb}`;
        if (id === last) return "";
        last = id;
        return report(cb, x, y, "M", sgr);
      }
      default:
        return "";
    }
    last = null;
    return report(cb, x, y, final, sgr);
  }

  return { encode, reset: () => { last = null; } };
}

function report(cb, x, y, final, sgr) {
  if (sgr) return `\x1b[<${cb};${x + 1};${y + 1}${final}`;
  if (x > X10_MAX_CELL || y > X10_MAX_CELL) return "";
  return "\x1b[M" + String.fromCharCode(32 + cb, 33 + x, 33 + y);
}
