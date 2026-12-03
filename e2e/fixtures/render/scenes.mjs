// Screens for the render specs, as the bytes a program would write.

const ESC = '\x1b';
const at = (row, col) => `${ESC}[${row + 1};${col + 1}H`;
const rgb = (fg, bg) => `${ESC}[0;38;2;${fg.join(';')}${bg ? `;48;2;${bg.join(';')}` : ''}m`;
const reset = `${ESC}[0m`;

// seams: rows 0-6 are one shape across all 32 columns; columns 29-31 of rows 7-11 are one shape
// down five rows. render.spec.mjs checks those runs pixel by pixel; the rest is for the goldens.
function seams() {
  let s = `${ESC}[?25l${ESC}[2J`;
  const run = (row, ch, colors) => { s += at(row, 0) + (colors ?? reset) + ch.repeat(32); };
  run(0, '█', rgb([255, 60, 60], [30, 60, 200]));
  run(1, '▀', rgb([80, 220, 120], [200, 40, 200]));
  run(2, '─');
  run(3, '═');
  run(4, '━');
  run(5, '⣿', rgb([255, 200, 0]));
  run(6, '▒', rgb([255, 255, 255], [0, 0, 0]));
  const left = [
    '┌──┬──┐ ╭──╮ ╔══╗ ▁▂▃▄▅▆▇█',
    '│ab│cd│ │ok│ ║hi║ ▏▎▍▌▋▊▉█',
    '├──┼──┤ ╰──╯ ╠══╣ ╱╲╳ ░▒▓',
    '└──┴──┘ ┄┈╌ ╚══╝ ▖▗▘▝▚▞▙▟',
  ];
  left.forEach((t, i) => { s += at(7 + i, 0) + reset + t; });
  s += at(11, 0);
  for (let x = 0; x < 29; x++) {
    const v = Math.round((x / 28) * 255);
    s += rgb([v, 80, 255 - v], [255 - v, v, 120]) + '▀';
  }
  for (let r = 7; r <= 11; r++) s += at(r, 29) + reset + '║│' + rgb([255, 60, 60]) + '█';
  return s + reset;
}

// crt: mockup 10's starfield, for the CRT golden.
function crt() {
  const lines = [
    '  ░▒▓ STARFIELD ▓▒░                        HI 09120',
    '',
    '        ·          ✦             ·',
    '   ·          ·          ▲             ·',
    '         ✦         ·    ╱█╲     ·',
    '   ·                   ▀▀▀▀▀          ✦',
    '        ·        ·            ·',
    '  ════════════════════════════════════════',
    '  SHIELD ▓▓▓▓▓▓▓░░░                    x3',
  ];
  return `${ESC}[?25l${ESC}[2J` + lines.map((l, i) => at(i, 0) + l).join('');
}

// cells: what isn't a shape. SGR attributes, the five underline styles, 256-color and truecolor
// text, wide CJK, emoji (color, gray, VS16), combining marks, and a visible steady block cursor
// on row 8 (the spec changes its shape and focus with writes).
function cells() {
  const sgr = (p, t) => `${ESC}[${p}m${t}${reset} `;
  let s = `${ESC}[2J`;
  s += at(0, 0) + sgr('1', 'bold') + sgr('3', 'italic') + sgr('2', 'dim') + sgr('7', 'inverse') + sgr('5', 'blink');
  s += at(1, 0) + sgr('8', 'hidden') + sgr('9', 'strike') + sgr('1;3;4', 'all3') + sgr('2;7', 'dimrev');
  s += at(2, 0);
  for (let k = 1; k <= 5; k++) s += sgr(`4:${k}`, `ul${k}`);
  s += at(3, 0) + sgr('4:3;31', 'curlyred') + sgr('4;38;2;255;180;0', 'gold') + sgr('9;2', 'dimstrike');
  s += at(4, 0);
  for (let n = 0; n < 36; n++) s += `${ESC}[38;5;${16 + n * 6}m${String.fromCharCode(65 + (n % 26))}`;
  s += reset + at(5, 0);
  for (let n = 0; n < 36; n++) s += `${ESC}[48;5;${232 + (n % 24)};38;5;${n % 16}m${n % 10}`;
  s += reset + at(6, 0);
  for (let n = 0; n < 36; n++) s += `${ESC}[38;2;${255 - n * 7};${n * 7};200;48;2;20;${n * 3};40m${String.fromCharCode(97 + (n % 26))}`;
  s += reset + at(7, 0) + '界世 ❤ ☃ é ñ äx Ω≈ç√';
  s += at(8, 0) + 'cur> X <';
  s += at(9, 0) + `${ESC}[1;38;2;255;100;100m界${reset} ${ESC}[7m世${reset} ${ESC}[4;33m中${reset}`;
  return s + `${ESC}[?25h${ESC}[2 q` + at(8, 5);
}

// emoji: color, gray (⬛ ⚫ ⬜, Emoji_Presentation), VS16, skin tone, flag, and styled emoji. Kept
// out of cells: Playwright's Firefox draws emoji in a worker late or not at all (tofu, then blank).
function emoji() {
  return `${ESC}[?25l${ESC}[2J` + at(0, 0) + '😀⬛⚫⬜❤️ ❤' + at(1, 0) + '👍🏽🇫🇷 ' +
    `${ESC}[4m😀${reset} ${ESC}[7m⬛${reset} ${ESC}[31m⚫${reset}`;
}

export const SCENES = {
  seams: { cols: 32, rows: 12, bytes: seams() },
  cells: { cols: 40, rows: 10, bytes: cells() },
  emoji: { cols: 20, rows: 2, bytes: emoji() },
  crt: { cols: 52, rows: 10, theme: 'crt', bytes: crt() },
  perf: { cols: 200, rows: 60, bytes: `${ESC}[?25l` },
};

/**
 * Frame k of the perf scene: every cell rewritten. Columns 0-119 are half-block pixels in
 * truecolor (two colors per cell), 120-179 ASCII in 256 colors, 180-199 box and braille.
 */
export function perfFrame(k, cols = 200, rows = 60) {
  let s = `${ESC}[H`;
  const box = '─│┌┐└┘├┤┬┴┼═║╔╗╚╝⣿⡇▒';
  for (let y = 0; y < rows; y++) {
    s += at(y, 0);
    for (let x = 0; x < cols; x++) {
      if (x < 120) {
        const v = (Math.sin((x + k * 3) / 7) + Math.sin((y * 2 + k) / 5) + 2) / 4;
        const a = Math.round(v * 255);
        s += `${ESC}[38;2;${a};${(a * 3) & 255};${255 - a};48;2;${255 - a};${a};${(a + k) & 255}m▀`;
      } else if (x < 180) {
        s += `${ESC}[38;5;${16 + ((x + y + k) % 216)};48;5;${232 + ((x + k) % 24)}m${String.fromCharCode(33 + ((x * 7 + y + k) % 94))}`;
      } else {
        s += `${ESC}[0;38;5;${(x + k) % 16}m${box[(x + y + k) % box.length]}`;
      }
    }
  }
  return s + reset;
}
