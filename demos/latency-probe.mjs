// Latency probe: echoes every key it receives, at once, as one line, and marks its arrival with a
// sequence number and its own clock. e2e/perf.spec.mjs (Phase 8a) times keydown.timeStamp -> the echo
// applied in the term worker -> the frame that draws it; the probe's job is to answer with the least work:
// one write per input chunk, no timers, no allocation beyond the line. Each echo is
//   #<seq> <hex of the bytes> <io.now() at read, ms>
// so a spec can match an echo in the screen to the key that caused it by <seq> or the hex.
// The marker row 3 draws a block at column (seq mod width), so a screenshot shows motion at a glance.
// q (or Ctrl-C) quits with 0.

export default async function main(io) {
  const { stdin, stdout, proc } = io;
  let seq = 0;
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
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
      const at = io.now();
      seq++;
      if (bytes.length === 1 && (bytes[0] === 0x71 || bytes[0] === 0x03)) {
        done(0);
        return;
      }
      const col = (seq % Math.max(1, stdout.columns)) + 1;
      stdout.write(`\x1b[2;1H\x1b[2K#${seq} ${hex(bytes)} ${at.toFixed(3)}\x1b[4;1H\x1b[2K\x1b[${col}G█`);
    });
    stdin.resume();
    proc.on('exit', () => {});
  });
}
