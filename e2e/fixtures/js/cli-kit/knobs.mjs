// cli-kit tuning constants: motion durations, frame and timeout budgets in one place.
// In the app: lapidary tunes these; no other file hard-codes a duration or budget.
// Used by: motion.mjs, args.mjs, widgets.mjs, term.mjs, anim.mjs, perf and setup tests.

export const SLIDE_MS = 140; // highlight slide
export const FILL_MS = 200; // progress bar fill
export const POP_MS = 180; // step glyph pop (· • ✓)
export const FPS_MS = 16; // animation tick; the timer stops when nothing animates
export const FIRST_FRAME_MS = 100; // budget: process start to first alt-screen write
export const KEY_TO_FRAME_MS = 16; // budget: key to frame, p95
export const FRAME_MAX_LINES_ON_MOVE = 2; // budget: a cursor move rewrites at most this many lines
export const STEP_TIMEOUT_MS = 10_000; // default per network step
export const MAX_WIDTH = 80; // widgets never draw wider than this, however wide the terminal
export const NARROW_COLS = 60; // below this the detail column drops
export const MIN_COLS = 40; // below this widgets ask to widen
export const SPIN_MS = 80; // spinner frame length
export const EVENT_QUEUE_MAX = 1000; // input events held before extras are dropped (Ctrl-C is never dropped)
export const TEXT_MAX_LEN = 256; // characters a text input accepts
export const SUDO_TIMEOUT_MS = 120_000; // the sudo hand-off (password prompt plus its command) before it is stopped
export const SUDO_KILL_GRACE_MS = 2000; // after SIGTERM on a timed-out sudo, wait this long, then SIGKILL
export const SUDO_PATH = "/usr/bin/sudo"; // sudo by absolute path, never PATH (io.sudoPath overrides it in tests)
export const RESUME_QUIET_MS = 150; // after sudo hands the terminal back, keys this soon are dropped (type-ahead)
export const DONE_PAUSE_MS = 450; // pause on the finished steps screen before the done screen (motion on only)
export const KITTY_TEXT_MAX = 16; // codepoints of kitty associated text kept per key event; the rest is dropped
export const ESC_FLUSH_MS = 50; // a lone ESC waits this long for the rest of a key sequence before it is Esc (neovim ttimeoutlen; ssh splits reads)
