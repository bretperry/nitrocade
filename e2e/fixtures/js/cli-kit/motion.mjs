// Pure motion math: easing, tweens, and the motion on/off switch. The clock is always passed in.
// In the app: drives highlight slide, bar fill and glyph pop; reduced motion snaps to the end.
// Used by: the Phase 2 widgets and screen loop, motion.test.mjs.

import { FPS_MS, SLIDE_MS } from "./knobs.mjs";

export { FPS_MS };
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

// Value at nowMs. durMs 0 (motion off) or a finished tween returns `to`. Clamped, so no overshoot.
export function tween(from, to, startMs, nowMs, ease = easeOutCubic, durMs = SLIDE_MS) {
  if (!(durMs > 0)) return to;
  const t = (nowMs - startMs) / durMs;
  if (!(t > 0)) return from;
  if (t >= 1) return to;
  return from + (to - from) * ease(t);
}

// True while a tween started at startMs has not finished. A timer runs only while any is true.
export const running = (startMs, nowMs, durMs) => durMs > 0 && nowMs - startMs < durMs;

// Motion is off under CLI_KIT_MOTION=off, any defined CI value except "0"/"false", or a non-TTY.
export function motionOn(env = {}, isTTY = false) {
  if (!isTTY) return false;
  if (env.CLI_KIT_MOTION === "off") return false;
  if (env.CI !== undefined && env.CI !== "0" && env.CI !== "false") return false;
  return true;
}
