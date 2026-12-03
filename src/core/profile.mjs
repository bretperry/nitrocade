// The terminal profile: what a program can rely on, and the fixed replies it gets to queries.
// Additive only once released (docs/plans/game-term.md → API → Terminal profile).
// Used by: screen.mjs (replies and DECRQM), screen.test.mjs (one golden per feature).

export const NAME = "nitrocade";

/** Kitty keyboard flags honored: disambiguate 1, event types 2, all keys as escapes 8, associated text 16. */
export const KITTY_FLAGS = 1 | 2 | 8 | 16;

/** DA1: VT220 with ANSI color. */
export const DA1_REPLY = "\x1b[?62;22c";

/** DA2: terminal type 1, firmware 10, no ROM cartridge. */
export const DA2_REPLY = "\x1b[>1;10;0c";

/** DSR 5: terminal OK. */
export const DSR_OK_REPLY = "\x1b[0n";

/** XTVERSION: DCS > | name(version) ST. */
export const xtversionReply = (version) => `\x1bP>|${NAME}(${version})\x1b\\`;

/** CPR: 1-based row and column. */
export const cprReply = (row, col) => `\x1b[${row};${col}R`;

/** DECRPM: state 0 unknown, 1 set, 2 reset. */
export const decrqmReply = (mode, isPrivate, state) => `\x1b[${isPrivate ? "?" : ""}${mode};${state}$y`;

/** Kitty keyboard query reply: the flags in effect. */
export const kittyFlagsReply = (flags) => `\x1b[?${flags}u`;

/** Mode 2048 in-band resize report: rows, cols, then height and width in pixels (0 when unknown). */
export const resizeReport = (rows, cols, heightPx, widthPx) => `\x1b[48;${rows};${cols};${heightPx};${widthPx}t`;

/** DEC private modes the screen recognizes (DECSET, DECRST, DECRQM). */
export const DEC_MODES = [1, 6, 7, 12, 25, 47, 66, 1000, 1002, 1003, 1004, 1006, 1047, 1048, 1049, 2004, 2026, 2048];

/** ANSI modes the screen recognizes: IRM. */
export const ANSI_MODES = [4];

/**
 * Every profile feature, each with a golden in screen.test.mjs (a test checks the pairing).
 * Ids are stable; new features are appended.
 */
export const FEATURES = [
  "sgr-16", "sgr-256", "sgr-truecolor", "sgr-styles",
  "alt-screen-1049", "cursor-visibility", "decscusr",
  "scroll-region", "insert-delete-line", "insert-delete-char", "erase",
  "decckm", "mouse-modes", "focus-1004", "bracketed-paste-2004", "sync-output-2026",
  "kitty-keyboard", "in-band-resize-2048", "ris",
  "osc-title", "osc-8-links",
  "da1", "da2", "xtversion", "dsr-cpr",
];
