// Latency probe: echoes every key it receives, at once, as one line, and marks its arrival with a
// sequence number and its own clock. e2e/perf.spec.mjs times keydown.timeStamp -> the echo applied in the
// term worker -> the frame that draws it (the ?gt-debug hooks, src/host/debug.mjs); the probe's job is to
// answer with the least work: one write per input chunk, no timers, no allocation beyond the line. Each echo is
//   #<seq> <hex of the bytes> <epoch ms at read>
// so a spec can match an echo in the screen to the key that caused it by <seq> or the hex. The time is
// performance.timeOrigin + performance.now(), the same epoch clock the page and the term worker use, so it can
// be compared with a keydown's timeStamp + timeOrigin. The marker row 4 draws a block at column (seq mod
// width), so a screenshot shows motion at a glance.
// q (or Ctrl-C) quits with 0, also at the end of a chunk that arrived with other keys ("xq": x is echoed, then it quits).

export default async function main(io) {
  const { stdin, stdout, proc } = io;
  let seq = 0;
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const perf = globalThis.performance;
  const clock = () => (perf && typeof perf.timeOrigin === 'number' ? perf.timeOrigin + perf.now() : io.now());
  stdin.setRawMode(true);
  stdout.write('\x1b[?1049h\x1b[?25l\x1b[2J\x1b[Hlatency probe · every key is echoed below · q quits');
  return new Promise((resolve) => {
    const done = (code) => {
      stdout.write('\x1b[0m\x1b[?25h\x1b[?1049l');
      stdin.setRawMode(false);
      stdin.pause();
      resolve(code);
    };
    stdin.on('data', (bytes) => {
      const at = clock();
      // The first q or Ctrl-C in the chunk quits; whatever came before it is still input.
      let quit = bytes.findIndex((b) => b === 0x71 || b === 0x03);
      if (quit < 0) quit = bytes.length;
      const input = quit === bytes.length ? bytes : bytes.subarray(0, quit);
      if (input.length) {
        seq++;
        const col = (seq % Math.max(1, stdout.columns)) + 1;
        stdout.write(`\x1b[2;1H\x1b[2K#${seq} ${hex(input)} ${at.toFixed(3)}\x1b[4;1H\x1b[2K\x1b[${col}G█`);
      }
      if (quit < bytes.length) done(0);
    });
    stdin.resume();
    proc.on('exit', () => {});
  });
}
