// A sample app shaped like cli-kit's openScreen (cli-kit/term.mjs): the same io calls, in the same
// order, so it checks the runner's Io against what cli-kit relies on without vendoring cli-kit
// (Phase 7b vendors it). Draws one status line; `q` closes and main resolves 0.

const ENTER = '\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[>1u\x1b[?u';
const LEAVE = '\x1b[<u\x1b[0m\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l';
const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
const ARROWS = { A: 'up', B: 'down', C: 'right', D: 'left' };
const EVENTS = ['', 'press', 'repeat', 'release'];
const ESC_FLUSH_MS = 50;

export function main(io, args) {
  const { stdin, stdout, stderr, proc } = io;
  if (!stdin?.isTTY || !stdout?.isTTY) throw new Error('This needs an interactive terminal.');
  let key = 'none';
  let kitty = 'off';
  const draw = () => stdout.write(`\x1b[H\x1b[2Ksnake ${stdout.columns}x${stdout.rows} args=${args.join(',')} key=${key} kitty=${kitty}\r\n`);

  return new Promise((resolve) => {
    const handlers = [];
    const listen = (emitter, name, fn) => {
      emitter.on(name, fn);
      handlers.push(() => emitter.off(name, fn));
    };
    let closed = false;
    let flushTimer = null;
    let pending = '';
    const decoder = new TextDecoder();
    const close = () => {
      if (closed) return;
      closed = true;
      stdin.off('data', onData);
      if (flushTimer !== null) io.clearTimeout(flushTimer);
      stdout.write(LEAVE);
      stdin.setRawMode(false);
      stdin.pause();
      for (const off of handlers.splice(0)) off();
    };
    const onKey = (k) => {
      if (k === 'q') {
        close();
        resolve(0);
        return;
      }
      key = k;
      draw();
    };
    function onData(chunk) {
      if (flushTimer !== null) io.clearTimeout(flushTimer);
      flushTimer = null;
      const s = pending + decoder.decode(chunk, { stream: true });
      pending = '';
      const re = /\x1b\[\?(\d+)u|\x1b\[(\d+)(?:;(\d+)(?::(\d))?)?u|\x1b\[([ABCD])|\x1b$|([^\x1b])/g;
      for (const m of s.matchAll(re)) {
        if (m[1] !== undefined) {
          kitty = m[1];
          draw();
        } else if (m[2] !== undefined) onKey(`${String.fromCodePoint(Number(m[2]))}:${EVENTS[Number(m[4] ?? 1)]}`);
        else if (m[5] !== undefined) onKey(ARROWS[m[5]]);
        else if (m[6] !== undefined) onKey(m[6]);
        else pending = '\x1b';
      }
      if (pending) {
        flushTimer = io.setTimeout(() => {
          flushTimer = null;
          pending = '';
          onKey('esc');
        }, ESC_FLUSH_MS);
      }
    }

    stdout.write(ENTER);
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdin.resume();
    listen(proc, 'exit', close);
    for (const [sig, code] of Object.entries(SIGNALS)) {
      listen(proc, sig, () => {
        close();
        proc.exit(code);
      });
    }
    listen(proc, 'uncaughtException', (err) => {
      close();
      stderr.write(`${err?.stack ?? err}\n`);
      proc.exit(1);
    });
    listen(stdout, 'resize', () => {
      stdout.write('\x1b[2J');
      draw();
    });
    listen(stdin, 'error', close);
    listen(stdout, 'error', close);
    listen(stdin, 'end', close);
    draw();
  });
}
