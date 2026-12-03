// Tuning constants for nitrocade. Each knob is measured by the check named in docs/plans/game-term.md.

/** First frame drawn after start, 40 ms RTT / 20 Mbps. */
export const LOAD_BUDGET_MS = 1000;

/** First frame drawn after start, Fast 4G profile. */
export const LOAD_BUDGET_4G_MS = 2000;

/** p95 keydown to echo applied to the screen. */
export const KEY_TO_APPLY_MS = 8;

/** Rendered frames late beyond the next one, allowed. */
export const FRAMES_LATE_MAX = 0;

/** p95 term-worker render time per frame. */
export const FRAME_BUDGET_MS = 4;

/** Max main-thread time per input event. */
export const HOST_TASK_MAX_MS = 2;

/** Engine plus host, gzipped, in bytes. */
export const BUNDLE_MAX_GZ = 60000;

/** Minimum parse throughput, in megabytes per second (ASCII with SGR). */
export const PARSE_MIN_MBPS = 50;

/** Minimum parse throughput for emoji text with ZWJ, VS16, and flags, in megabytes per second. */
export const PARSE_MIN_MBPS_EMOJI = 30;

/** Minimum parse throughput for CJK and Hangul text, in megabytes per second. */
export const PARSE_MIN_MBPS_CJK = 30;

/** Load timeout before the page reports failure, in ms. */
export const LOAD_TIMEOUT_MS = 30000;

/** Hold time that counts as a long Esc press, in ms. */
export const ESC_HOLD_MS = 800;

/** Time allowed for the sandbox to report ready, in ms. */
export const SANDBOX_READY_MS = 5000;

/** Largest accepted paste, in bytes. */
export const PASTE_MAX = 1000000;

/** Scrollback lines kept outside the alt screen. */
export const SCROLLBACK_LINES = 1000;

/** Smallest cell size in pixels before the "Too small" overlay shows. */
export const MIN_CELL_PX = 6;

/** stdin bytes the program worker holds while the program isn't reading; the oldest drop past it. */
export const STDIN_HELD_MAX = 1000000;

/** Buffered program output, in bytes, that is sent at once instead of at the end of the task. */
export const STDOUT_FLUSH_BYTES = 65536;

/** Linear memory reserved for an Asyncify program's saved stack, in bytes (whole 64 KiB pages). */
export const ASYNCIFY_DATA_BYTES = 65536;

/** Bytes a program may download, all its files together; checked while streaming. */
export const LOAD_MAX_BYTES = 16 * 1048576;

/** Files in one program's import graph. */
export const LOAD_MAX_MODULES = 256;

/** Longest import chain from the entry. */
export const LOAD_MAX_DEPTH = 64;

/** Program file requests in flight at once. */
export const LOAD_MAX_PARALLEL = 8;

/** Program output sent to the term worker and not yet acknowledged, in bytes; past it, the oldest unsent output drops. */
export const OUT_MAX_PENDING_BYTES = 1048576;
