import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Screen } from '../core/screen.mjs';
import { THEME_CRISP } from '../knobs.mjs';
import {
  alignToCss, canvasSize, cellColors, cursorLook, CURSOR_BAR, CURSOR_BLOCK, CURSOR_HOLLOW, CURSOR_NONE,
  CURSOR_UNDERLINE, hex, mix, palette256, themeColors,
} from './theme.mjs';

test('palette: theme 16, xterm cube, gray ramp', () => {
  const p = palette256(THEME_CRISP);
  assert.equal(p[1], hex(THEME_CRISP.ansi[1]));
  assert.equal(p[16], 0x000000);
  assert.equal(p[88], 0x870000); // cube level 2 is 0x87
  assert.equal(p[16 + 36 + 6 * 3 + 4], 0x5fafd7); // levels 1, 3, 4
  assert.equal(p[102], 0x878787);
  assert.equal(p[196], 0xff0000);
  assert.equal(p[231], 0xffffff);
  assert.equal(p[232], 0x080808);
  assert.equal(p[255], 0xeeeeee);
});

test('cell colors: default, palette, truecolor, reverse, dim, hidden, wide spacer', () => {
  const tc = themeColors(THEME_CRISP);
  const s = new Screen({ cols: 10, rows: 2 });
  s.write('a\x1b[31;48;2;1;2;3mb\x1b[7mc\x1b[0;2md\x1b[0;8me\x1b[0;35m界');
  const out = new Uint32Array(2);
  const at = (x) => (cellColors(s.lines[0], x, tc, out), [...out]);
  assert.deepEqual(at(0), [tc.fg, tc.bg]);
  assert.deepEqual(at(1), [tc.pal[1], 0x010203]);
  assert.deepEqual(at(2), [0x010203, tc.pal[1]]);
  assert.deepEqual(at(3), [mix(tc.fg, tc.bg), tc.bg]);
  assert.deepEqual(at(4), [tc.bg, tc.bg]);
  assert.deepEqual(at(6), at(5));
  assert.deepEqual(at(5), [tc.pal[5], tc.bg]);
});

test('cursor look: DECSCUSR shapes, blink phase, hidden, blurred', () => {
  const s = new Screen({ cols: 10, rows: 2 });
  assert.equal(cursorLook(s, 0, true).shape, CURSOR_BLOCK);
  assert.equal(cursorLook(s, 0, false).shape, CURSOR_HOLLOW);
  s.write('\x1b[4 q');
  assert.equal(cursorLook(s, 0, true).shape, CURSOR_UNDERLINE);
  s.write('\x1b[5 q'); // blinking bar
  assert.equal(cursorLook(s, 0, true).shape, CURSOR_BAR);
  assert.equal(cursorLook(s, 600, true).shape, CURSOR_NONE);
  assert.equal(cursorLook(s, 600, false).shape, CURSOR_BAR);
  s.write('\x1b[?25l');
  assert.equal(cursorLook(s, 0, true).shape, CURSOR_NONE);
  s.write('\x1b[?25h\x1b[2 q界\x1b[1G');
  assert.equal(cursorLook(s, 0, true).wide, 2);
});

test('canvas size lands on whole CSS px at fractional DPR', () => {
  assert.equal(alignToCss(1001, 1.25), 1005);
  assert.equal(alignToCss(1000, 1.25), 1000);
  assert.equal(alignToCss(301, 1.5), 303);
  assert.equal(alignToCss(77, 1), 77);
  assert.equal(alignToCss(77, 2), 78);
  const s = canvasSize(80, 24, 12, 25, 1.25);
  assert.deepEqual(s, { width: 960, height: 600, cssWidth: 768, cssHeight: 480 });
  const t = canvasSize(81, 24, 13, 25, 1.25);
  assert.equal(t.width, 1055);
  assert.equal(t.cssWidth * 1.25, t.width);
});
