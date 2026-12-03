// Goldens: every terminal-profile feature (profile.FEATURES) has one here, RIS included, plus
// ports of the esctest2 cases that cover the profile (named after the esctest test they port).

import { test } from "node:test";
import assert from "node:assert/strict";
import { term, text, pos, dump } from "./testkit.mjs";
import { ATTR, COLOR_PALETTE as PAL, COLOR_RGB as RGB, Screen } from "./screen.mjs";
import * as P from "./profile.mjs";
import { KITTY_STACK_MAX, MAX_COLS, MAX_ROWS } from "./limits.mjs";

const covered = new Set();
function feature(id, fn) {
  covered.add(id);
  test(`profile: ${id}`, fn);
}
const cell = (s, x, y) => {
  const r = s.lines[y];
  return { ch: r.text(x), fg: r.fg[x], bg: r.bg[x], attr: r.attr[x], link: r.link[x] };
};
const UL = (n) => n << ATTR.UL_SHIFT;

// ---- profile features ------------------------------------------------------------------

feature("sgr-16", () => {
  const s = term(10, 2);
  s.write("\x1b[31;42mA\x1b[91;102mB\x1b[39;49mC\x1b[37;40mD\x1b[mE");
  assert.deepEqual([0, 1, 2, 3, 4].map((x) => [cell(s, x, 0).fg, cell(s, x, 0).bg]), [
    [PAL | 1, PAL | 2], [PAL | 9, PAL | 10], [0, 0], [PAL | 7, PAL | 0], [0, 0],
  ]);
});

feature("sgr-256", () => {
  const s = term(10, 2);
  s.write("\x1b[38;5;196mA\x1b[48:5:21mB\x1b[38;5;300mC\x1b[0mD");
  assert.equal(cell(s, 0, 0).fg, PAL | 196);
  assert.deepEqual([cell(s, 1, 0).fg, cell(s, 1, 0).bg], [PAL | 196, PAL | 21]);
  assert.equal(cell(s, 2, 0).fg, PAL | 196, "an index over 255 is ignored");
  assert.deepEqual([cell(s, 3, 0).fg, cell(s, 3, 0).bg], [0, 0]);
});

feature("sgr-truecolor", () => {
  const s = term(10, 2);
  s.write("\x1b[38;2;1;2;3mA\x1b[48:2::4:5:6mB\x1b[38:2:7:8:9mC\x1b[58;2;10;11;12;1mD");
  assert.equal(cell(s, 0, 0).fg, RGB | 0x010203);
  assert.equal(cell(s, 1, 0).bg, RGB | 0x040506);
  assert.equal(cell(s, 2, 0).fg, RGB | 0x070809);
  // 58 (underline color) is consumed whole, so the trailing 1 is bold and fg is unchanged
  assert.deepEqual([cell(s, 3, 0).fg, cell(s, 3, 0).attr], [RGB | 0x070809, ATTR.BOLD]);
});

feature("sgr-styles", () => {
  const s = term(20, 2);
  s.write("\x1b[1mA\x1b[2mB\x1b[22;3mC\x1b[23;4mD\x1b[4:3mE\x1b[21mF\x1b[24;7mG\x1b[27;9mH\x1b[29;8mI\x1b[28;5mJ\x1b[4:0mK\x1b[0mL");
  const attrs = [..."ABCDEFGHIJKL"].map((_, x) => cell(s, x, 0).attr);
  assert.deepEqual(attrs, [
    ATTR.BOLD, ATTR.BOLD | ATTR.DIM, ATTR.ITALIC, UL(1), UL(3), UL(2), ATTR.REVERSE, ATTR.STRIKE,
    ATTR.HIDDEN, ATTR.BLINK, ATTR.BLINK, 0,
  ]);
});

feature("alt-screen-1049", () => {
  const s = term(10, 4, { scrollback: 10 });
  s.write("main\r\nline\x1b[2;3H");
  s.write("\x1b[?1049h");
  assert.equal(s.altActive, true);
  assert.deepEqual(text(s), ["", "", "", ""], "alt starts clear");
  s.write("\x1b[Halt\r\n\n\n\n\n"); // scrolling the alt screen keeps no scrollback
  assert.equal(s.scrollbackLength, 0);
  s.write("\x1b[?1049l");
  assert.equal(s.altActive, false);
  assert.deepEqual(text(s), ["main", "line", "", ""]);
  assert.deepEqual(pos(s), [3, 2], "cursor restored");
  // 1049 set again starts from a cleared alt screen
  s.write("\x1b[?1049h");
  assert.deepEqual(text(s), ["", "", "", ""]);
  s.write("\x1b[?1049l");
});

feature("cursor-visibility", () => {
  const s = term(10, 2);
  s.write("\x1b[?25l");
  assert.equal(s.modes.cursorVisible, false);
  s.write("\x1b[?25$p\x1b[?25h\x1b[?25$p");
  assert.equal(s.modes.cursorVisible, true);
  assert.deepEqual(s.out.replies, ["\x1b[?25;2$y", "\x1b[?25;1$y"]);
});

feature("decscusr", () => {
  const s = term(10, 2);
  s.write("\x1b[5 q");
  assert.equal(s.cursorStyle, 5);
  s.write("\x1b[9 q");
  assert.equal(s.cursorStyle, 5, "out of range is ignored");
  s.write("\x1b[ q");
  assert.equal(s.cursorStyle, 0);
});

feature("scroll-region", () => {
  const s = term(5, 5, { scrollback: 10 });
  s.write("1\r\n2\r\n3\r\n4\r\n5");
  s.write("\x1b[2;4r");
  assert.deepEqual(pos(s), [1, 1], "DECSTBM homes the cursor");
  s.write("\x1b[4;1Hx\n");
  assert.deepEqual(text(s), ["1", "3", "x", "", "5"]);
  assert.equal(s.scrollbackLength, 0, "a region below the top keeps no scrollback");
  s.write("\x1bM\x1bM\x1bM"); // RI from row 3 to the top margin, then scroll down
  assert.deepEqual(text(s), ["1", "", "3", "x", "5"]);
  s.write("\x1b[r\x1b[5;1H\n");
  assert.deepEqual(text(s), ["", "3", "x", "5", ""]);
  assert.equal(s.scrollbackLength, 1, "full-screen scroll feeds scrollback");
  assert.equal(s.scrollbackLine(0).text(0), "1");
});

feature("insert-delete-line", () => {
  const s = term(3, 5);
  s.write("a\r\nb\r\nc\r\nd\r\ne\x1b[2;4r\x1b[3;2H\x1b[L");
  assert.deepEqual(text(s), ["a", "b", "", "c", "e"]);
  assert.deepEqual(pos(s), [1, 3], "IL moves to column 1");
  s.write("\x1b[2M");
  assert.deepEqual(text(s), ["a", "b", "", "", "e"]);
  s.write("\x1b[5;1H\x1b[L");
  assert.deepEqual(text(s), ["a", "b", "", "", "e"], "IL outside the region does nothing");
});

feature("insert-delete-char", () => {
  const s = term(6, 2);
  s.write("abcdef\x1b[1;2H\x1b[2@");
  assert.deepEqual(text(s)[0], "a  bcd");
  s.write("\x1b[3P");
  assert.deepEqual(text(s)[0], "acd");
  s.write("\x1b[2;1H漢字\x1b[2;2H\x1b[@"); // insert inside a wide char blanks both halves
  assert.deepEqual(text(s)[1], "   字");
  s.write("\x1b[2;4H\x1b[P");
  assert.deepEqual(text(s)[1], "", "deleting a head leaves no orphan spacer");
});

feature("erase", () => {
  const s = term(4, 3, { scrollback: 5 });
  s.write("abcd\r\nefgh\r\nijkl\x1b[2;2H\x1b[44m\x1b[K");
  assert.deepEqual(text(s), ["abcd", "e", "ijkl"]);
  assert.equal(cell(s, 3, 1).bg, PAL | 4, "erase fills with the pen's background");
  s.write("\x1b[1K");
  assert.deepEqual(text(s)[1], "");
  s.write("\x1b[0m\x1b[1;3H\x1b[1J");
  assert.deepEqual(text(s), ["   d", "", "ijkl"]);
  s.write("\x1b[3;2H\x1b[J");
  assert.deepEqual(text(s), ["   d", "", "i"]);
  s.write("\x1b[1;4H\x1b[2X");
  assert.deepEqual(text(s)[0], "");
  s.write("\x1b[1;1Hz\x1b[2J");
  assert.deepEqual(text(s), ["", "", ""]);
  s.write("\n\n\n\n");
  assert.ok(s.scrollbackLength > 0);
  s.write("\x1b[3J");
  assert.equal(s.scrollbackLength, 0, "ED 3 clears scrollback");
});

feature("decckm", () => {
  const s = term(10, 2);
  const seq0 = s.modeSeq;
  s.write("\x1b[?1h");
  assert.equal(s.modes.cursorKeys, true);
  assert.ok(s.modeSeq > seq0, "input-mode change bumps modeSeq");
  s.write("\x1b[?1$p\x1b[?1l\x1b[?1$p");
  assert.deepEqual(s.out.replies, ["\x1b[?1;1$y", "\x1b[?1;2$y"]);
  s.write("\x1b=");
  assert.equal(s.modes.keypad, true);
  s.write("\x1b>");
  assert.equal(s.modes.keypad, false);
});

feature("mouse-modes", () => {
  const s = term(10, 2);
  s.write("\x1b[?1000h");
  assert.equal(s.modes.mouse, 1000);
  s.write("\x1b[?1003h\x1b[?1006h");
  assert.deepEqual([s.modes.mouse, s.modes.sgrMouse], [1003, true]);
  s.write("\x1b[?1000l");
  assert.equal(s.modes.mouse, 1003, "resetting a mode not in effect changes nothing");
  s.write("\x1b[?1002h\x1b[?1002l\x1b[?1006l");
  assert.deepEqual([s.modes.mouse, s.modes.sgrMouse], [0, false]);
});

function toggleMode(id, mode, key) {
  feature(id, () => {
    const s = term(10, 2);
    s.write(`\x1b[?${mode}h`);
    assert.equal(s.modes[key], true);
    s.write(`\x1b[?${mode}$p\x1b[?${mode}l\x1b[?${mode}$p`);
    assert.equal(s.modes[key], false);
    assert.deepEqual(s.out.replies, [`\x1b[?${mode};1$y`, `\x1b[?${mode};2$y`]);
  });
}
toggleMode("focus-1004", 1004, "focus");
toggleMode("bracketed-paste-2004", 2004, "paste");
toggleMode("sync-output-2026", 2026, "sync");

feature("kitty-keyboard", () => {
  const s = term(10, 2);
  s.write("\x1b[?u");
  s.write("\x1b[>1u\x1b[>31u\x1b[?u"); // 4 (alternate keys) is not in the profile: masked off
  s.write("\x1b[=2;2u\x1b[?u\x1b[=1;3u\x1b[?u\x1b[=8u\x1b[?u");
  s.write("\x1b[<u\x1b[?u\x1b[<5u\x1b[?u");
  assert.deepEqual(s.out.replies, [
    "\x1b[?0u", "\x1b[?27u", "\x1b[?27u", "\x1b[?26u", "\x1b[?8u", "\x1b[?1u", "\x1b[?0u",
  ]);
  // each screen has its own stack
  s.write("\x1b[>1u\x1b[?1049h");
  assert.equal(s.kittyFlags, 0);
  s.write("\x1b[>8u");
  assert.equal(s.kittyFlags, 8);
  s.write("\x1b[?1049l");
  assert.equal(s.kittyFlags, 1);
  // the stack is capped; pushes past it evict the oldest
  for (let i = 0; i < KITTY_STACK_MAX + 5; i++) s.write("\x1b[>2u");
  assert.equal(s.main.kittyStack.length, KITTY_STACK_MAX);
});

feature("in-band-resize-2048", () => {
  const s = term(80, 24);
  s.resize(100, 30);
  assert.deepEqual(s.out.replies, [], "no report while the mode is off");
  s.write("\x1b[?2048h");
  assert.deepEqual(s.out.replies, ["\x1b[48;30;100;0;0t"], "enabling reports at once");
  s.resize(120, 40, 960, 640);
  s.write("\x1b[?2048$p");
  assert.deepEqual(s.out.replies.slice(1), ["\x1b[48;40;120;640;960t", "\x1b[?2048;1$y"]);
});

feature("ris", () => {
  const s = term(10, 4, { scrollback: 5 });
  // dirty every kind of state: grid, scrollback, pen, region, origin, tabs, saved cursor, modes,
  // alt screen, kitty stacks on both screens, links, cursor style
  s.write("a\r\nb\r\nc\r\nd\r\ne\r\n\x1b[1;31;44m\x1b]8;;https://x.example\x1b\\L\x1bH\x1b7");
  s.write("\x1b[2;3r\x1b[?6h\x1b[?7l\x1b[?25l\x1b[?1h\x1b=\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?2026h\x1b[?2048h\x1b[4h\x1b[3 q");
  s.write("\x1b[>9u\x1b[?1049h\x1b[>3u\x1b[>2uALT");
  s.write("\x1bc");
  const fresh = term(10, 4, { scrollback: 5 });
  const a = dump(s);
  const b = dump(fresh);
  for (const k of ["buffers", "sb", "altActive", "cursor", "pen", "region", "tabs", "modes", "cursorStyle", "links"]) {
    assert.deepStrictEqual(a[k], b[k], `RIS resets ${k}`);
  }
  assert.equal(s.kittyFlags, 0);
  assert.deepEqual([s.main.kittyStack, s.alt.kittyStack], [[], []], "kitty stacks reset");
  assert.ok(s.damage.every((d) => d === 1), "RIS damages every row");
});

feature("osc-title", () => {
  const s = term(10, 2);
  s.write("\x1b]0;one\x07\x1b]2;two\x1b\\\x1b]1;icon\x07\x1b]2;ü 漢\x07");
  assert.deepEqual(s.out.titles, ["one", "two", "ü 漢"]);
  assert.equal(s.title, "ü 漢");
  assert.deepEqual(text(s), ["", ""], "a title never reaches the grid");
});

feature("osc-8-links", () => {
  const s = term(20, 2);
  s.write("\x1b]8;;https://a.example/x\x1b\\ab\x1b]8;;\x1b\\c");
  s.write("\x1b]8;;javascript:alert(1)\x1b\\d\x1b]8;;file:///etc/passwd\x07e\x1b]8;id=k;http://b.example\x1b\\f\x1b]8;id=k;http://b.example\x1b\\g");
  const ids = [..."abcdefg"].map((_, x) => cell(s, x, 0).link);
  assert.equal(s.linkUrl(ids[0]), "https://a.example/x");
  assert.equal(ids[0], ids[1]);
  assert.deepEqual([ids[2], ids[3], ids[4]], [0, 0, 0], "ended, javascript:, and file: carry no link");
  assert.equal(s.linkUrl(ids[5]), "http://b.example");
  assert.equal(ids[5], ids[6], "same id and URL share a link");
});

feature("da1", () => {
  const s = term(10, 2);
  s.write("\x1b[c\x1b[0c\x1b[1c");
  assert.deepEqual(s.out.replies, [P.DA1_REPLY, P.DA1_REPLY]);
  assert.equal(P.DA1_REPLY, "\x1b[?62;22c");
});

feature("da2", () => {
  const s = term(10, 2);
  s.write("\x1b[>c\x1b[>0c\x1b[>1c");
  assert.deepEqual(s.out.replies, ["\x1b[>1;10;0c", "\x1b[>1;10;0c"]);
});

feature("xtversion", () => {
  const s = term(10, 2);
  s.write("\x1b[>q\x1b[>0q");
  assert.deepEqual(s.out.replies, ["\x1bP>|nitrocade(0.0.0-test)\x1b\\", "\x1bP>|nitrocade(0.0.0-test)\x1b\\"]);
});

feature("dsr-cpr", () => {
  const s = term(10, 5);
  s.write("\x1b[5n\x1b[3;4H\x1b[6n\x1b[2;4r\x1b[?6h\x1b[2;2H\x1b[6n");
  assert.deepEqual(s.out.replies, ["\x1b[0n", "\x1b[3;4R", "\x1b[2;2R"], "origin mode reports relative to the region");
  s.write("\x1b[?6l\x1b[1;10Hx\x1b[6n");
  assert.equal(s.out.replies.at(-1), "\x1b[1;10R", "pending wrap reports the last column");
});

test("every profile feature has a golden", () => {
  assert.deepEqual(P.FEATURES.filter((f) => !covered.has(f)), []);
});

// ---- text, width, wrap ------------------------------------------------------------------

test("wide chars, clusters, and autowrap", () => {
  const s = term(6, 3);
  s.write("a漢b");
  assert.deepEqual(text(s)[0], "a漢b");
  assert.equal(cell(s, 1, 0).attr, ATTR.WIDE);
  assert.equal(cell(s, 2, 0).attr, ATTR.SPACER);
  s.write("\r\né👍🏽👨‍👩‍👧");
  assert.deepEqual(text(s)[1], "é👍🏽👨‍👩‍👧");
  assert.deepEqual(pos(s), [6, 2], "1 + 2 + 2 columns, then the pending wrap");
  s.write("\x1b[3;1H🇩🇪🇫");
  assert.deepEqual(text(s)[2], "🇩🇪🇫", "regional indicators pair, a third starts a new cell");
  const w = term(3, 2);
  w.write("ab漢");
  assert.deepEqual(text(w), ["ab", "漢"], "a wide char that doesn't fit wraps whole");
  assert.equal(w.lines[0].wrapped, true);
  const v = term(4, 1);
  v.write("❤️x");
  assert.deepEqual([text(v)[0], pos(v)], ["❤️x", [4, 1]], "VS16 widens the cell it joins");
  const nw = term(3, 2);
  nw.write("\x1b[?7labcdef");
  assert.deepEqual(text(nw), ["abf", ""], "no autowrap: the last column is overwritten");
  const ov = term(4, 1);
  ov.write("漢字\x1b[1;2Hx");
  assert.deepEqual(text(ov)[0], " x字", "overwriting a spacer blanks its head");
});

test("malformed UTF-8 becomes U+FFFD", () => {
  const s = term(10, 1);
  s.write(Uint8Array.of(0x61, 0xc3, 0x62, 0xff, 0xe2, 0x82, 0x63, 0xc0, 0xaf, 0xed, 0xa0, 0x80));
  assert.deepEqual(text(s)[0], "a�b��c���");
});

test("C1 controls in UTF-8 are not recognized", () => {
  const s = term(10, 1);
  s.write("a\u009b31mb");
  assert.deepEqual([text(s)[0], cell(s, 1, 0).fg], ["a31mb", 0]);
});

test("tabs", () => {
  const s = term(30, 2);
  s.write("\tA\x1b[3G\x1bH\x1b[1G\tB");
  assert.deepEqual(text(s)[0], "  B     A");
  s.write("\x1b[1;20H\x1b[2Z");
  assert.deepEqual(pos(s), [9, 1], "CBT stops at the previous tab stops");
  s.write("\x1b[3g\x1b[1G\t");
  assert.deepEqual(pos(s), [30, 1], "no stops: HT goes to the last column");
});

test("scrollback keeps lines in order and caps at its size", () => {
  const s = term(4, 2, { scrollback: 3 });
  for (let i = 0; i < 8; i++) s.write(`${i}\r\n`);
  assert.equal(s.scrollbackLength, 3);
  assert.deepEqual([0, 1, 2].map((i) => s.scrollbackLine(i).text(0)), ["4", "5", "6"]);
});

test("resize keeps the cursor row and reports the size", () => {
  const s = term(6, 4, { scrollback: 5 });
  s.write("a\r\nb\r\nc\r\nd漢");
  s.resize(5, 2);
  assert.deepEqual(text(s), ["c", "d漢"]);
  assert.deepEqual(pos(s), [4, 2]);
  assert.equal(s.scrollbackLength, 2);
  s.resize(2, 3);
  assert.deepEqual(text(s), ["c", "d", ""], "a wide char cut at the edge is blanked");
  assert.throws(() => s.resize(0, 3), RangeError);
  assert.throws(() => new Screen({ cols: 0, rows: 1 }), RangeError);
});

test("bad sizes throw RangeError and leave the screen untouched", () => {
  const s = term(4, 2, { scrollback: 3 });
  s.write("ab\r\ncd");
  const before = dump(s);
  for (const [c, r, w, h] of [[3, 2.5], [Infinity, 3], [1.5, 2], [3, 1e10], [1e10, 3], [NaN, 2], [3, -1], ["3", 2], [MAX_COLS + 1, 2], [3, MAX_ROWS + 1], [3, 2, -1, 0], [3, 2, 0, 0.5]]) {
    assert.throws(() => s.resize(c, r, w, h), RangeError, `${c}x${r} ${w}x${h}`);
    if (w === undefined) assert.throws(() => new Screen({ cols: c, rows: r }), RangeError);
  }
  assert.deepStrictEqual(dump(s), before);
  s.resize(MAX_COLS, MAX_ROWS);
  assert.equal(s.lines.length, MAX_ROWS);
});

test("scrollback rows read at the current width after a resize", () => {
  const s = term(6, 2, { scrollback: 5 });
  s.write("abcdef\r\n\n\n");
  s.resize(10, 2);
  const row = s.scrollbackLine(0);
  assert.equal(row.cols, 10);
  assert.deepEqual([...Array(10).keys()].map((x) => row.text(x)).join(""), "abcdef    ");
  s.resize(3, 2);
  assert.equal(s.scrollbackLine(0).text(2), "c");
  assert.equal(s.scrollbackLine(0).cols, 3);
});

test("a cluster that widens at the last column moves to the next line, as width() counts it", () => {
  const s = term(4, 2);
  s.write("abc❤️");
  assert.deepEqual(text(s), ["abc", "❤️"]);
  assert.deepEqual(pos(s), [3, 2]);
  assert.equal(s.lines[0].wrapped, true);
  const n = term(4, 2);
  n.write("\x1b[?7labc❤️");
  assert.deepEqual(text(n)[0], "abc❤️", "no autowrap: it stays one column");
});

test("DECRQM echoes the number sent and reports 1048 by saved state", () => {
  const s = term(10, 2);
  s.write("\x1b[?70000$p\x1b[?99999999999$p\x1b[70000$p\x1b[?1048$p\x1b7\x1b[?1048$p");
  assert.deepEqual(s.out.replies, ["\x1b[?70000;0$y", "\x1b[70000;0$y", "\x1b[?1048;2$y", "\x1b[?1048;1$y"]);
  const alt = term(10, 2);
  alt.write("\x1b[?1049h\x1b[?1048$p");
  assert.deepEqual(alt.out.replies, ["\x1b[?1048;1$y"], "1049 saved the cursor, as xterm reports");
});

test("titles drop control and bidi characters", () => {
  const s = term(10, 2);
  const ch = (...cps) => String.fromCodePoint(...cps); // bidi controls built, never pasted
  s.write(`\x1b]2;a${ch(0x85)}b${ch(0x202e)}c${ch(0x2066)}d${ch(0x2069)}e${ch(0x9b)}f${ch(0x200e)}g${ch(0x200f)}h${ch(0x61c)}i\x1b\\`);
  assert.deepEqual(s.out.titles, ["abcdefghi"]);
});

test("REP repeats the whole last cluster", () => {
  const s = term(10, 2);
  s.write(`e${String.fromCodePoint(0x301)}\x1b[2b`);
  assert.deepEqual(text(s)[0], `e${String.fromCodePoint(0x301)}`.repeat(3));
  const h = term(10, 2);
  h.write(`a${String.fromCodePoint(0x2764, 0xfe0f)}\x1b[2b`);
  assert.deepEqual(text(h)[0], `a${String.fromCodePoint(0x2764, 0xfe0f).repeat(3)}`);
  assert.deepEqual(pos(h), [8, 1], "each repeat is two columns wide");
});

test("bell", () => {
  const s = term(4, 1);
  s.write("\x07a\x07");
  assert.equal(s.out.bells, 2);
});

test("damage marks touched rows", () => {
  const s = term(4, 4);
  s.damage.fill(0);
  s.write("\x1b[3;1Hx");
  assert.deepEqual(Array.from(s.damage), [0, 0, 1, 0]);
});

// ---- esctest2 ports (80x24, 1-based [col, row] as esctest writes Point(x, y)) -----------

const esc = () => term(80, 24);

test("esctest CUP_DefaultParams, ZeroIsTreatedAsOne, OutOfBoundsParams, RespectsOriginMode", () => {
  const s = esc();
  s.write("\x1b[6;3H\x1b[H");
  assert.deepEqual(pos(s), [1, 1]);
  s.write("\x1b[0;0H");
  assert.deepEqual(pos(s), [1, 1]);
  s.write("\x1b[999;999H");
  assert.deepEqual(pos(s), [80, 24]);
  s.write("\x1b[6;9r\x1b[?6h\x1b[1;1HX\x1b[?6l\x1b[r");
  assert.deepEqual(text(s)[5], "X");
});

test("esctest CUU/CUD StopsAtTopLine/BottomLine, with and without a region", () => {
  const s = esc();
  s.write("\x1b[5;3H\x1b[99A");
  assert.deepEqual(pos(s), [3, 1]);
  s.write("\x1b[5;7r\x1b[6;1H\x1b[99A");
  assert.deepEqual(pos(s), [1, 5], "CUU stops at the top margin from inside");
  s.write("\x1b[3;1H\x1b[99B");
  assert.deepEqual(pos(s), [1, 7], "CUD stops at the bottom margin from above");
  s.write("\x1b[9;1H\x1b[99B");
  assert.deepEqual(pos(s), [1, 24], "below the region it stops at the screen edge");
});

test("esctest BS_CursorStartsInDoWrapPosition", () => {
  const s = esc();
  s.write("\x1b[1;79Hab\bX");
  assert.deepEqual(text(s)[0].slice(78), "Xb");
});

test("esctest DECSTBM_TopBelowBottom and CursorBelowRegionAtBottomTriesToScroll", () => {
  const s = esc();
  s.write("\x1b[3;3r");
  assert.deepEqual([s.top, s.bottom], [0, 23], "top >= bottom is ignored");
  s.write("\x1b[2;3r\x1b[2;1H1\r\n2\x1b[24;1H3\r\n");
  assert.deepEqual([text(s)[1], text(s)[2], text(s)[23]], ["1", "2", "3"]);
  assert.equal(pos(s)[1], 24);
});

test("esctest ED_0, ED_1, ED_2 and EL_0, EL_1, EL_2", () => {
  const prep = () => {
    const s = esc();
    s.write("\x1b[1;1Ha\x1b[3;1Hbcd\x1b[5;1He\x1b[3;2H");
    return s;
  };
  let s = prep();
  s.write("\x1b[0J");
  assert.deepEqual(text(s).slice(0, 5), ["a", "", "b", "", ""]);
  s = prep();
  s.write("\x1b[1J");
  assert.deepEqual(text(s).slice(0, 5), ["", "", "  d", "", "e"]);
  s = prep();
  s.write("\x1b[2J");
  assert.deepEqual(text(s).slice(0, 5), ["", "", "", "", ""]);
  s = prep();
  s.write("\x1b[3J");
  assert.deepEqual(text(s).slice(0, 5), ["a", "", "bcd", "", "e"], "ED 3 leaves the screen");
  s = esc();
  s.write("abcdefghij\x1b[1;5H\x1b[K");
  assert.equal(text(s)[0], "abcd");
  s.write("\x1b[1;1Habcdefghij\x1b[1;5H\x1b[1K");
  assert.equal(text(s)[0], "     fghij");
  s.write("\x1b[2K");
  assert.equal(text(s)[0], "");
});

test("esctest ICH_ScrollOffRightEdge and DCH_ExplicitParam", () => {
  const s = esc();
  s.write("\x1b[1;79Hab\x1b[1;79H\x1b[@");
  assert.deepEqual(text(s)[0].slice(78), " a");
  s.write("\x1b[2;1Habcde\x1b[2;2H\x1b[2P");
  assert.equal(text(s)[1], "ade");
});

test("esctest IL_RespectsScrollRegion and DL_InScrollRegion", () => {
  const s = term(5, 5);
  s.write("abcde\r\nfghij\r\nklmno\r\npqrst\r\nuvwxy\x1b[2;4r\x1b[3;2H\x1b[L");
  assert.deepEqual(text(s), ["abcde", "fghij", "", "klmno", "uvwxy"]);
  s.write("\x1b[2;1H\x1b[M");
  assert.deepEqual(text(s), ["abcde", "", "klmno", "", "uvwxy"]);
});

test("esctest SU/SD RespectsTopBottomScrollRegion", () => {
  const s = term(3, 5);
  s.write("a\r\nb\r\nc\r\nd\r\ne\x1b[2;4r\x1b[S");
  assert.deepEqual(text(s), ["a", "c", "d", "", "e"]);
  s.write("\x1b[2T");
  assert.deepEqual(text(s), ["a", "", "", "c", "e"]);
});

test("esctest IND/RI/NEL ScrollsInTopBottomRegionStartingWithin", () => {
  const s = term(3, 5);
  s.write("a\r\nb\r\nc\r\nd\r\ne\x1b[2;4r\x1b[4;2H\x1bD");
  assert.deepEqual(text(s), ["a", "c", "d", "", "e"]);
  assert.deepEqual(pos(s), [2, 4], "IND keeps the column");
  s.write("\x1bE");
  assert.deepEqual(pos(s), [1, 4], "NEL returns to column 1");
  assert.deepEqual(text(s), ["a", "d", "", "", "e"], "NEL at the bottom margin scrolls the region");
  s.write("\x1b[2;2H\x1bM");
  assert.deepEqual(text(s), ["a", "", "d", "", "e"], "RI at the top margin scrolls it down");
  assert.deepEqual(pos(s), [2, 2]);
});

test("esctest RIS_ClearsScreen, CursorToOrigin, ResetTabs, ExitAltScreen, ResetDECOM", () => {
  const s = esc();
  s.write("x\x1b[5;6H\x1bH\x1b[C\x1bH\x1b[?1049h\x1b[Ha\x1b[5;7r\x1b[?6h\x1bc");
  assert.deepEqual([text(s)[0], pos(s), s.altActive], ["", [1, 1], false]);
  s.write("\t");
  assert.deepEqual(pos(s), [9, 1]);
  s.write("\x1b[?1049h");
  assert.equal(text(s)[0], "", "alt screen also cleared");
  s.write("\x1b[?1049l\x1b[1;1HX");
  assert.equal(text(s)[0], "X", "origin mode off after RIS");
});

test("esctest SaveRestoreCursor_AltVsMain, MoveToHomeWhenNotSaved, ResetsOriginMode", () => {
  const s = esc();
  s.write("\x1b[3;2H\x1b7\x1b[?47h\x1b[7;6H\x1b7\x1b[?47l\x1b8");
  assert.deepEqual(pos(s), [2, 3]);
  s.write("\x1b[?47h\x1b8");
  assert.deepEqual(pos(s), [6, 7]);
  const t = esc();
  t.write("\x1b[5;5H\x1b8");
  assert.deepEqual(pos(t), [1, 1]);
  t.write("\x1b7\x1b[5;7r\x1b[?6h\x1b8\x1b[1;1HX");
  assert.equal(text(t)[0], "X");
});

test("esctest DECSET_ALTBUF (47) keeps alt contents; OPT_ALTBUF (1047) clears on exit", () => {
  for (const [mode, cleared] of [[47, false], [1047, true]]) {
    const s = esc();
    s.write(`abc\r\nabc\x1b[?${mode}h`);
    assert.deepEqual(pos(s), [4, 2], "entering does not move the cursor");
    s.write("\x1b[2J\x1b[2;1Hdef\r\ndef");
    assert.deepEqual(text(s).slice(0, 3), ["", "def", "def"]);
    s.write(`\x1b[?${mode}l`);
    assert.deepEqual(text(s).slice(0, 3), ["abc", "abc", ""]);
    s.write(`\x1b[?${mode}h`);
    assert.deepEqual(text(s).slice(0, 3), cleared ? ["", "", ""] : ["", "def", "def"]);
  }
});

test("esctest DECSET_DECAWM and TabDoesNotWrapAround", () => {
  const s = esc();
  s.write("\x1b[?7h\x1b[1;80Habc");
  assert.deepEqual([text(s)[0].at(-1), text(s)[1]], ["a", "bc"]);
  s.write("\x1b[?7l\x1b[3;80Habc");
  assert.deepEqual([text(s)[2].at(-1), text(s)[3]], ["c", ""]);
  s.write("\x1b[?7h\x1b[5;75H\t\t\t");
  assert.deepEqual(pos(s), [80, 5]);
});

test("esctest TBC_0, TBC_3 and HTS_Basic", () => {
  const s = esc();
  s.write("\x1b[1;9H\x1b[g\x1b[1;1H\t");
  assert.deepEqual(pos(s), [17, 1]);
  s.write("\x1b[3g\x1b[1;30H\x1bH\x1b[1;1H\t");
  assert.deepEqual(pos(s), [30, 1]);
});

test("esctest REP_DefaultParam and ExplicitParam", () => {
  const s = esc();
  s.write("a\x1b[b\r\nb\x1b[3b");
  assert.deepEqual(text(s).slice(0, 2), ["aa", "bbbb"]);
});

test("esctest VPA/HPA IgnoresOriginMode, VPR/HPR StopsAtEdge", () => {
  const s = esc();
  s.write("\x1b[6;11r\x1b[?6h\x1b[2d\x1b[3`");
  assert.deepEqual(pos(s), [3, 2]);
  s.write("\x1b[?6l\x1b[r\x1b[1;1H\x1b[999e\x1b[999a");
  assert.deepEqual(pos(s), [80, 24]);
});

test("esctest CHT_ExplicitParameter and CBT_StopsAtLeftEdge", () => {
  const s = esc();
  s.write("\x1b[2I");
  assert.deepEqual(pos(s), [17, 1]);
  s.write("\x1b[1;3H\x1b[3Z");
  assert.deepEqual(pos(s), [1, 1]);
});

test("esctest DECALN_FillsScreen and MovesCursorHome", () => {
  const s = term(3, 2);
  s.write("\x1b[2;3H\x1b#8");
  assert.deepEqual([text(s), pos(s)], [["EEE", "EEE"], [1, 1]]);
});

test("esctest CNL/CPL and CHA_OutOfBoundsLarge", () => {
  const s = esc();
  s.write("\x1b[5;5H\x1b[2E");
  assert.deepEqual(pos(s), [1, 7]);
  s.write("\x1b[5;5H\x1b[2F");
  assert.deepEqual(pos(s), [1, 3]);
  s.write("\x1b[999G");
  assert.deepEqual(pos(s), [80, 3]);
});

test("esctest SM_IRM and RM_IRM", () => {
  const s = esc();
  s.write("abc\x1b[1;1H\x1b[4hX");
  assert.equal(text(s)[0], "Xabc");
  s.write("\x1b[4lY");
  assert.equal(text(s)[0], "XYbc");
  s.write("\x1b[4$p");
  assert.deepEqual(s.out.replies, ["\x1b[4;2$y"]);
});

test("esctest DECRQM for unknown modes replies 0", () => {
  const s = esc();
  s.write("\x1b[?3$p\x1b[20$p");
  assert.deepEqual(s.out.replies, ["\x1b[?3;0$y", "\x1b[20;0$y"]);
});
