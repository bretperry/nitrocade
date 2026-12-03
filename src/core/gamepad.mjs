// Gamepad map: Gamepad API button snapshots in, key press and release events out (the `gamepad="keys"` mode).
// Standard mapping: d-pad -> arrows, A -> Enter, B -> Esc, Start -> Space. Feed the events to keys.encodeKey.
// In the app: the host polls navigator.getGamepads() once per frame -> gamepadStep -> encodeKey -> program stdin.
// Pure: the caller keeps the held list and passes it back, so there is no hidden state and no clock.
//
// A key is held while any pad holds a button mapped to it, so two pads never double-press. A pad that
// disappears from the snapshot lifts its buttons: those keys release. No autorepeat: a held pad key is one press.

/** Standard-mapping button index -> the key it presses. Order is the order events come out. */
export const PAD_KEYS = [
  { button: 12, key: "ArrowUp", code: "ArrowUp" },
  { button: 13, key: "ArrowDown", code: "ArrowDown" },
  { button: 14, key: "ArrowLeft", code: "ArrowLeft" },
  { button: 15, key: "ArrowRight", code: "ArrowRight" },
  { button: 0, key: "Enter", code: "Enter" },
  { button: 1, key: "Escape", code: "Escape" },
  { button: 9, key: " ", code: "Space" },
];

const down = (b) => b === true || (b !== null && typeof b === "object" && b.pressed === true);

/**
 * @param {string[]} held key codes held after the previous step ([] at the start)
 * @param {Array<{buttons: Array<boolean|{pressed: boolean}>}|null>} pads current snapshot, one entry per pad
 * @returns {{held: string[], events: Array<{type: "press"|"release", key: string, code: string}>}}
 *   events: releases first, then presses, each in PAD_KEYS order
 */
export function gamepadStep(held, pads) {
  const prev = new Set(held);
  const now = [];
  const releases = [];
  const presses = [];
  for (const m of PAD_KEYS) {
    const isDown = (pads ?? []).some((p) => p && Array.isArray(p.buttons) && down(p.buttons[m.button]));
    if (isDown) now.push(m.code);
    if (isDown && !prev.has(m.code)) presses.push({ type: "press", key: m.key, code: m.code });
    if (!isDown && prev.has(m.code)) releases.push({ type: "release", key: m.key, code: m.code });
  }
  return { held: now, events: [...releases, ...presses] };
}
