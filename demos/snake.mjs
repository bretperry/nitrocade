// Snake on the real cli-kit openScreen (vendored in ./cli-kit/). Arrows, h j k l or w a s d turn,
// p pauses, r restarts after a game over, q quits. A cell is two columns wide so the board is square.
// Plays in a terminal (node demos/snake.mjs) and in game-term (demos/snake.web.mjs).

import { openScreen } from './cli-kit/term.mjs';

const TICK_MS = 110;
const MAX_W = 30;
const MAX_H = 18;
const DIR = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };
const ALIAS = { k: 'up', j: 'down', h: 'left', l: 'right', w: 'up', s: 'down', a: 'left', d: 'right' };
const C = { head: '\x1b[1;38;5;118m', body: '\x1b[38;5;34m', food: '\x1b[1;38;5;203m', wall: '\x1b[38;5;240m', dim: '\x1b[2m', off: '\x1b[0m' };

export async function main(io) {
  let screen = null;
  let w = MAX_W;
  let h = MAX_H;
  let snake;
  let dir;
  let queued;
  let food;
  let score;
  let over;
  let paused;
  let best = 0;
  let timer = null;

  const fit = (size) => {
    w = Math.max(8, Math.min(MAX_W, Math.floor((size.cols - 2) / 2)));
    h = Math.max(6, Math.min(MAX_H, size.rows - 4));
  };
  const spawn = () => {
    for (;;) {
      const p = [Math.floor(Math.random() * w), Math.floor(Math.random() * h)];
      if (!snake.some(([x, y]) => x === p[0] && y === p[1])) return p;
    }
  };
  const reset = () => {
    snake = [[Math.floor(w / 2), Math.floor(h / 2)]];
    dir = 'right';
    queued = [];
    score = 0;
    over = false;
    paused = false;
    food = spawn();
  };
  const view = (size) => {
    fit(size);
    const pad = ' '.repeat(Math.max(0, Math.floor((size.cols - (w * 2 + 2)) / 2)));
    const rows = [`${pad}snake · score ${score} · best ${best}${paused ? ' · paused' : ''}`];
    rows.push(`${pad}${C.wall}┌${'─'.repeat(w * 2)}┐${C.off}`);
    for (let y = 0; y < h; y++) {
      let line = `${pad}${C.wall}│${C.off}`;
      for (let x = 0; x < w; x++) {
        if (x === snake[0][0] && y === snake[0][1]) line += `${C.head}██${C.off}`;
        else if (snake.some(([sx, sy]) => sx === x && sy === y)) line += `${C.body}██${C.off}`;
        else if (food[0] === x && food[1] === y) line += `${C.food}●●${C.off}`;
        else line += '  ';
      }
      rows.push(`${line}${C.wall}│${C.off}`);
    }
    rows.push(`${pad}${C.wall}└${'─'.repeat(w * 2)}┘${C.off}`);
    rows.push(`${pad}${C.dim}${over ? 'game over · r restart · q quit' : 'arrows or hjkl turn · p pause · q quit'}${C.off}`);
    return rows;
  };
  const draw = () => screen.draw(view({ cols: io.stdout.columns, rows: io.stdout.rows }));

  const tick = () => {
    timer = io.setTimeout(tick, TICK_MS);
    if (over || paused) return;
    if (queued.length) {
      const d = queued.shift();
      if (d !== OPPOSITE[dir]) dir = d;
    }
    const [dx, dy] = DIR[dir];
    const head = [snake[0][0] + dx, snake[0][1] + dy];
    const eats = head[0] === food[0] && head[1] === food[1];
    const body = eats ? snake : snake.slice(0, -1);
    if (head[0] < 0 || head[1] < 0 || head[0] >= w || head[1] >= h || body.some(([x, y]) => x === head[0] && y === head[1])) {
      over = true;
      best = Math.max(best, score);
      draw();
      return;
    }
    snake.unshift(head);
    if (eats) {
      score++;
      food = spawn();
    } else snake.pop();
    draw();
  };

  screen = openScreen(io, { render: view });
  fit({ cols: io.stdout.columns, rows: io.stdout.rows });
  reset();
  draw();
  timer = io.setTimeout(tick, TICK_MS);
  for await (const ev of screen.events) {
    if (ev.resize || ev.type === 'release') continue;
    const key = ev.key;
    if (key === 'q' || (ev.ctrl && key === 'c')) break;
    const d = DIR[key] ? key : ALIAS[key];
    if (d && !ev.ctrl && !over && queued.length < 3) queued.push(d);
    else if (key === 'p' || key === 'space' || key === ' ') paused = !paused;
    else if (key === 'r' && over) reset();
    draw();
  }
  io.clearTimeout(timer);
  screen.close();
  return 0;
}
