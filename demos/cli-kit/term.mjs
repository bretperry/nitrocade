// Terminal edge: the one owner of terminal state (alt screen, raw mode, mouse, cursor).
// In the app: a screen calls openScreen(), draws lines, reads events, and calls close(). close()
// puts the terminal back and is wired to exit, SIGINT, SIGTERM, SIGHUP and uncaughtException, so
// a crash or a kill never leaves the user's shell in raw mode. suspend()/resume() hand the
// terminal to a child process (sudo) and take it back.
// Used by: consumer screens, the Phase 3 setup runner, term.integration.test.mjs, testing.mjs (fake io).
// Uses: keys.mjs (createDecoder), render.mjs (frame), errors.mjs, knobs.mjs, motion.mjs. Never reads a file.
//
// io (all optional, default the real process): {stdin, stdout, stderr, env, proc, now, setTimeout,
// clearTimeout}. stdin needs isTTY, setRawMode, resume, pause, on, off; stdout needs isTTY, columns,
// rows, write, on, off; proc needs on, off, exit. fakeTerm() in testing.mjs supplies all of them.

import { createDecoder, kitty } from "./keys.mjs";
import { frame, hitAt } from "./render.mjs";
import { CliError, EXIT } from "./errors.mjs";
import { motionOn } from "./motion.mjs";
import { EVENT_QUEUE_MAX, ESC_FLUSH_MS } from "./knobs.mjs";

// Alt screen, hide cursor, mouse (1000 = clicks and wheel, 1006 = SGR coordinates), clear.
// Then push kitty disambiguate (Esc and Alt keys arrive as unambiguous CSI u) and query support;
// terminals without the protocol ignore both.
export const ENTER = `\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J${kitty.push(1)}${kitty.query}`;
// Pop kitty flags, reset styles, mouse off, show cursor, leave the alt screen. Safe to write twice.
export const LEAVE = `${kitty.pop}\x1b[0m\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l`;

const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

export function systemIo() {
  return {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    proc: process,
    now: () => performance.now(),
    setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: (t) => clearTimeout(t),
  };
}

const quietly = (f) => {
  try {
    return f();
  } catch {
    return undefined;
  }
};

// openScreen(io, {render}) → {draw, events, suspend, resume, close, onClose(fn), size, hits, hitAt, motion}
// render(size) → lines is optional: with it, a resize redraws from the model by itself. A resize
// also arrives on `events` as {resize:{cols,rows}} either way. Throws CliError when not a terminal.
export function openScreen(given = {}, { render = null } = {}) {
  // No global process (a browser or worker host): the caller's io must be complete.
  const io = { ...(typeof process !== "undefined" ? systemIo() : {}), ...given };
  const { stdin, stdout, stderr, proc } = io;
  if (!stdin?.isTTY || !stdout?.isTTY) {
    throw new CliError("This needs an interactive terminal.", {
      code: "not-a-tty",
      why: "stdin or stdout is not a terminal",
      fix: "run it in a terminal, or pass --plain",
      exit: EXIT.usage,
    });
  }

  let closed = false;
  let suspended = false;
  let prev = null;
  let last = [];
  let hits = [];
  const motion = motionOn(io.env, true);
  const size = () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 });

  // ── events: bytes → decode → queue, one consumer ──
  const queue = [];
  const waiters = []; // every next() still waiting, oldest first
  let ended = false;
  // One decoder per screen: a key or mouse report split across reads (ssh) is rejoined, and a lone
  // ESC waits ESC_FLUSH_MS for its next byte before it counts as the Esc key.
  const decoder = createDecoder();
  let flushTimer = null;
  let kittyOn = false; // the terminal answered the kitty query: Esc arrives as CSI 27 u, no flush wait
  const stopFlush = () => {
    if (flushTimer !== null) io.clearTimeout(flushTimer);
    flushTimer = null;
  };
  function push(ev) {
    if (ended) return;
    if (waiters.length) waiters.shift()({ value: ev, done: false });
    else if (queue.length < EVENT_QUEUE_MAX) queue.push(ev);
    else if (ev.ctrl && ev.key === "c") queue.unshift(ev); // Ctrl-C is never dropped
  }
  function end() {
    ended = true;
    queue.length = 0; // keys typed after the screen is gone are not the app's to act on
    stopFlush();
    for (const w of waiters.splice(0)) w({ value: undefined, done: true });
  }
  const events = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
          if (ended) return Promise.resolve({ value: undefined, done: true });
          return new Promise((r) => waiters.push(r));
        },
        return() {
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };

  // ── terminal state ──
  const write = (s) => quietly(() => stdout.write(s));
  function enter() {
    write(ENTER);
    quietly(() => stdin.setRawMode(true));
    stdin.on("data", onData); // listen first: input typed ahead (during suspend) arrives on resume
    stdin.resume();
  }
  function leave() {
    stdin.off("data", onData);
    stopFlush();
    decoder.flush(); // a half-read sequence belongs to the terminal's previous owner
    write(LEAVE);
    quietly(() => stdin.setRawMode(false));
    quietly(() => stdin.pause());
  }
  function onData(chunk) {
    stopFlush();
    for (const ev of decoder.push(chunk)) onDecoded(ev);
    if (decoder.pending() && !ended) {
      flushTimer = io.setTimeout(() => {
        flushTimer = null;
        for (const ev of decoder.flush()) onDecoded(ev);
      }, ESC_FLUSH_MS);
    }
  }
  // The kitty query reply is ours, not the app's: note it and drop it.
  function onDecoded(ev) {
    if ("kittyFlags" in ev) kittyOn = ev.kittyFlags > 0;
    else push(ev);
  }
  function onResize() {
    if (closed || suspended) return;
    prev = null;
    write("\x1b[2J");
    push({ resize: size() });
    if (render) quietly(() => draw(render(size())));
  }

  function draw(lines) {
    last = lines;
    if (closed || suspended) return;
    const clipped = lines.slice(0, size().rows);
    const f = frame(clipped, prev);
    prev = clipped;
    hits = f.hits;
    if (f.writes.length) write(f.writes.join(""));
  }

  // ── close: idempotent, on every way out ──
  const handlers = [];
  function listen(emitter, name, fn) {
    emitter.on(name, fn);
    handlers.push(() => emitter.off(name, fn));
  }
  const closers = [];
  function close() {
    if (closed) return;
    closed = true;
    if (!suspended) leave();
    for (const off of handlers.splice(0)) quietly(off);
    end();
    for (const f of closers.splice(0)) quietly(f);
  }

  function suspend() {
    if (closed || suspended) return;
    leave();
    suspended = true;
  }
  function resume() {
    if (closed || !suspended) return;
    suspended = false;
    prev = null;
    enter();
    if (render) quietly(() => draw(render(size())));
    else draw(last);
  }

  enter();
  listen(proc, "exit", close);
  for (const [sig, code] of Object.entries(SIGNALS)) {
    listen(proc, sig, () => {
      // Ctrl-C at a child's prompt (sudo) reaches us too, but the child owns the terminal: stay
      // put, and the caller resume()s when the child exits and decides what a cancel means.
      if (sig === "SIGINT" && suspended) return;
      close();
      proc.exit(code);
    });
  }
  listen(proc, "uncaughtException", (err) => {
    close();
    quietly(() => stderr.write(`${err?.stack ?? err}\n`));
    proc.exit(1);
  });
  listen(stdout, "resize", onResize);
  // A hung-up terminal errors or ends its streams: leave, and end the event stream.
  listen(stdin, "error", close);
  listen(stdout, "error", close);
  listen(stdin, "end", close);

  return { draw, events, suspend, resume, close, onClose: (f) => (closed ? quietly(f) : closers.push(f)), size, hits: () => hits, hitAt: (x, y) => hitAt(hits, x, y), motion, io, kitty: () => kittyOn };
}
