// A snake-shaped program on the real cli-kit `openScreen` (the vendored copy in ./cli-kit/): the head
// moves on a timer, arrow keys turn it, q quits. The status line shows score, direction, and position,
// so a spec reads it through the element's screen reader rows. The real snake demo is Phase 7b.

import { openScreen } from './cli-kit/term.mjs';

const W = 30;
const H = 10;
const TICK_MS = 120;
const DIR = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

export default async function main(io) {
  let x = 5;
  let y = 5;
  let dir = 'right';
  let score = 0;
  const view = () => {
    const rows = [`snake score ${score} dir=${dir} pos=${x},${y}`];
    for (let r = 0; r < H; r++) {
      let line = '';
      for (let c = 0; c < W; c++) line += c === x && r === y ? '@' : '.';
      rows.push(line);
    }
    rows.push('arrows turn · q quits');
    return rows;
  };
  const screen = openScreen(io, { render: view });
  screen.draw(view());
  let timer = null;
  const tick = () => {
    const [dx, dy] = DIR[dir];
    x = (x + dx + W) % W;
    y = (y + dy + H) % H;
    score++;
    screen.draw(view());
    timer = io.setTimeout(tick, TICK_MS);
  };
  timer = io.setTimeout(tick, TICK_MS);
  for await (const ev of screen.events) {
    if (ev.key === 'q') break;
    if (ev.key in DIR) dir = ev.key;
    screen.draw(view());
  }
  io.clearTimeout(timer);
  screen.close();
  return 0;
}
