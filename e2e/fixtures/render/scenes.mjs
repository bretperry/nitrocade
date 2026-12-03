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

export const SCENES = {
  seams: { cols: 32, rows: 12, bytes: seams() },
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
