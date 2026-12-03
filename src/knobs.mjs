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

// ---- renderer (src/render/) ------------------------------------------------------------------

/** Cell font size in CSS px when the page sets none (the `font-size` attribute's default). */
export const FONT_PX = 16;

/** Cell font when the page sets none: the system monospace, no download. */
export const FONT_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';

/** Cell height as a multiple of the font size (the mockups' line-height). */
export const LINE_HEIGHT = 1.25;

/** Glyph atlas side in device px; doubles until it holds ATLAS_MIN_SLOTS, up to ATLAS_MAX_PX. */
export const ATLAS_PX = 2048;

/** Largest atlas side in device px (4096² is 64 MB as a canvas and again as a texture). */
export const ATLAS_MAX_PX = 4096;

/** Fewest cell-sized glyph slots the atlas doubles to reach; past the cap, overflow resets it. */
export const ATLAS_MIN_SLOTS = 1024;

/** Frames the renderer keeps re-measuring a font that measures proportional (a fallback not yet replaced). */
export const FONT_SETTLE_FRAMES = 120;

/** Cursor blink half-period, in ms. */
export const CURSOR_BLINK_MS = 530;

/** theme="crisp": default colors and the 16-color palette (the mockups' terminal tokens). */
export const THEME_CRISP = {
  fg: '#e6e8ee',
  bg: '#0d0f14',
  cursor: '#e6e8ee',
  ansi: [
    '#1b1e27', '#ff6b6b', '#4fd1a5', '#ffb454', '#6aa8ff', '#c792ea', '#5ccfe6', '#c7cad4',
    '#8a90a0', '#ff8f8f', '#7ee0bf', '#ffcc80', '#96c2ff', '#ddb3ff', '#8fe3f2', '#f3f4f8',
  ],
};

/** theme="crt": green phosphor defaults; the program's palette stays the same. */
export const THEME_CRT = {
  fg: '#9cffc8',
  bg: '#0f1a14',
  cursor: '#9cffc8',
  ansi: THEME_CRISP.ansi,
};

/** theme="crt" post-process (mockup 10). Lengths in CSS px; alphas 0-1. */
export const CRT = {
  curvature: 0.03, // barrel distortion at the corners
  edgeBg: '#050806', // background at the corners (radial gradient from the theme bg)
  scanlinePx: 3, // scanline period
  scanlineDarkPx: 1, // dark part of each period
  scanlineAlpha: 0.28,
  glowPx: 4, // text glow radius
  glow: [120, 255, 180, 0.55], // rgba
  vignettePx: 60, // inset shadow depth
  vignetteAlpha: 0.75,
  cornerPx: 18, // rounded glass
  flickerMs: 4000, // flicker period; off under prefers-reduced-motion
  flickerAt: 0.98, // fraction of the period where the dim step starts
  flickerOpacity: 0.93,
};

// ---- host element (src/host/) ----------------------------------------------------------------

/** Loading longer than this adds "Still loading…" to the loading card, in ms. */
export const STILL_LOADING_MS = 3000;

/** The toolbar fades out after this long without pointer or key activity, in ms. */
export const TOOLBAR_IDLE_MS = 1500;

/** How long the first-focus hint ("Tab is the game's · hold Esc to leave") stays, in ms. */
export const HINT_MS = 4000;

/** How long the fullscreen "Hold Esc to exit" hint stays, in ms. */
export const FS_HINT_MS = 2000;

/** Screen reader mode mirrors the rows as text at most this often, in ms (4 Hz). */
export const SR_MIRROR_MS = 250;

/** Grid used for the poster's size when `cols` and `rows` are absent (the mockups' 80 x 24). */
export const POSTER_COLS = 80;
export const POSTER_ROWS = 24;

/** A tick's dt (ms) is capped here so a stalled tab doesn't hand a reactor a huge step. */
export const TICK_DT_MAX_MS = 100;

/** Smallest and largest cell font a `font-size` attribute may ask for, in CSS px. */
export const FONT_PX_MIN = 4;
export const FONT_PX_MAX = 96;

/** Most origins a `net` attribute may list. The jail (src/host/sandbox.mjs bootstrap) holds the same number. */
export const NET_MAX = 64;
