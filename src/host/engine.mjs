// The term engine: the screen, the renderer, and the program's output and reply ports, as one
// message-driven object. It runs inside the term worker (src/host/term-worker.mjs, with an
// OffscreenCanvas) or, when there is no worker, no OffscreenCanvas, or the page CSP blocks workers,
// on the main thread against a DOM canvas (the render-only fallback). Programs never run here.
// Used by: term-worker.mjs, element.mjs.
//
// In  (host → engine) {t: …}:
//   init    {canvas, version, theme, reducedMotion, focused, prefer, fontFamily}
//   layout  {box: {w, h} | null (CSS px), dpr, cols, rows (0 = from the box), fit, fontPx}
//   run     {runId, output, replies, ticks}   a new run: RIS, then attach its ports
//   detach  {runId}                           the run ended: drop its ports
//   focus {on} | theme {name} | motion {on} | rows {on} | link {x, y} | destroy
// Out (engine → host) through post(msg):
//   ready; size {size, cols, rows, fontPx, kind, tooSmall}; mode {runId, seq, modes};
//   title {runId, title}; bell {runId}; frame {frames}; rows {rows}; link {url}; error {message}
// With init.debug (the page has ?gt-debug) the engine also posts {t: 'dbg', frames, frameMs, bytes, ticks, echoes,
// firstApplied, firstDrawn} after each frame: the timing facts the overlay and e2e/perf.spec.mjs read (src/host/debug.mjs).
// "late" in an echo is the engine's own deferral: rAF callbacks that ran between the output being applied and the
// frame that drew it, beyond the next one. It is not a missed vsync, and says nothing about the compositor or display.
// Title, bell, and the mode mirror leave once per frame (latest wins, at most one bell), so a
// program looping them can't flood the host's main thread. Output past the screen is acked to the
// program once applied (src/runner/js.mjs OUT_MAX_PENDING_BYTES), and each frame a reactor WASI
// program gets {t: 'tick', dt} on the reply path. All messages from a run carry its runId.

import { Screen } from '../core/screen.mjs';
import { createRenderer } from '../render/renderer.mjs';
import { FONT_FAMILY, FONT_PX, LINE_HEIGHT, MIN_CELL_PX, POSTER_COLS, POSTER_ROWS, SCROLLBACK_LINES, SR_MIRROR_MS, TICK_DT_MAX_MS } from '../knobs.mjs';

const enc = new TextEncoder();
const FONT_STEP = 0.5;

/** The input-relevant modes the host mirrors, from a screen. */
export function modeMirror(screen) {
  const m = screen.modes;
  return {
    cursorKeys: m.cursorKeys, mouse: m.mouse, sgrMouse: m.sgrMouse, focus: m.focus, paste: m.paste,
    kittyFlags: screen.kittyFlags, inBandResize: m.inBandResize,
  };
}

/**
 * @param {{post: (m: object, transfer?: any[]) => void, raf?: (f: (t: number) => void) => any,
 *   now?: () => number}} env
 * @returns {(msg: object) => void}
 */
export function createEngine({ post, raf = (f) => requestAnimationFrame(f), now = () => performance.now() }) {
  let canvas = null;
  let o = null; // init options
  let screen = null;
  let r = null;
  let layout = null; // the last layout message, applied at the next frame
  let sizeChanged = false;
  let fontPx = FONT_PX;
  let dprNow = 1;
  let scheduled = false;
  let destroyed = false;
  let frames = 0;
  let run = null; // {runId, output, replies, ticks}
  let lastTick = 0;
  let sentSeq = -1;
  let title = null;
  let bell = false;
  let srOn = false;
  let srLast = '';
  let srAt = -Infinity;
  let link = null;
  let dbg = null; // debug facts when init.debug: see src/host/debug.mjs
  const epoch = () => performance.timeOrigin + now();

  const schedule = () => {
    if (scheduled || destroyed || !r) return;
    scheduled = true;
    raf(frame);
  };

  const reply = (s) => {
    if (run) run.replies.postMessage({ t: 'stdin', data: enc.encode(s) });
  };

  function ensure(cols, rows) {
    if (screen) return;
    screen = new Screen({
      cols, rows, scrollback: SCROLLBACK_LINES, version: o.version,
      onReply: reply,
      onTitle: (s) => {
        title = s;
        schedule();
      },
      onBell: () => {
        bell = true;
        schedule();
      },
    });
  }

  const sizeMsg = () => post({
    t: 'size', size: r.size, cols: screen.cols, rows: screen.rows, fontPx, kind: r.kind,
    tooSmall: r.size.cellW / dprNow < MIN_CELL_PX,
  });

  /** Picks the grid and font for the layout and (re)sizes screen and renderer. */
  function applyLayout() {
    const L = layout;
    layout = null;
    const dpr = L.dpr || 1;
    dprNow = dpr;
    const fixed = L.cols > 0 && L.rows > 0;
    const box = L.box && L.box.w > 0 && L.box.h > 0 ? L.box : null;
    const base = L.fontPx || FONT_PX;
    const family = o.fontFamily || FONT_FAMILY;
    let cols = L.cols;
    let rows = L.rows;
    const fit = (c, rw, px) => {
      if (!r) {
        r = createRenderer(canvas, {
          cols: c, rows: rw, fontPx: px, fontFamily: family, dpr, theme: o.theme, focused: o.focused,
          reducedMotion: o.reducedMotion, prefer: o.prefer, onSize: () => { sizeChanged = true; schedule(); },
        });
        return r.size;
      }
      return r.resize({ cols: c, rows: rw, fontPx: px, fontFamily: family, dpr });
    };
    if (!fixed) {
      // Grid from the box and the font size: measure a cell, then divide.
      const probe = fit(cols || 1, rows || 1, base);
      const cw = probe.cellW / dpr;
      const ch = probe.cellH / dpr;
      cols = cols > 0 ? cols : box ? Math.max(1, Math.floor(box.w / cw)) : POSTER_COLS;
      rows = rows > 0 ? rows : box ? Math.max(1, Math.floor(box.h / ch)) : POSTER_ROWS;
      fontPx = base;
    } else if (L.fit === 'fill' || !box) {
      fontPx = base;
    } else {
      // contain: the largest font whose grid fits the box, but not below MIN_CELL_PX per cell
      // (then the host shows "Too small").
      let px = Math.max(FONT_STEP, Math.floor(Math.min(box.w / (cols * 0.6), box.h / (rows * LINE_HEIGHT)) / FONT_STEP) * FONT_STEP);
      for (let i = 0; i < 40 && px > FONT_STEP; i++) {
        const s = fit(cols, rows, px);
        if (s.cssWidth <= box.w && s.cssHeight <= box.h) break;
        px -= FONT_STEP;
      }
      fontPx = px;
    }
    const size = fit(cols, rows, fontPx);
    ensure(cols, rows);
    const wpx = cols * size.cellW;
    const hpx = rows * size.cellH;
    if (screen.cols !== cols || screen.rows !== rows) screen.resize(cols, rows, wpx, hpx);
    else {
      screen.widthPx = wpx;
      screen.heightPx = hpx;
    }
    sizeChanged = true;
  }

  function flush() {
    if (title !== null) {
      if (run) post({ t: 'title', runId: run.runId, title });
      title = null;
    }
    if (bell) {
      if (run) post({ t: 'bell', runId: run.runId });
      bell = false;
    }
    if (run && screen.modeSeq !== sentSeq) {
      sentSeq = screen.modeSeq;
      post({ t: 'mode', runId: run.runId, seq: sentSeq, modes: modeMirror(screen) });
    }
  }

  // Debug: each latency-probe echo in applied output ("#<seq> <hex> <t>", demos/latency-probe.mjs) is noted with the
  // time it reached the screen and the rAF count then; the frame that draws it closes the note.
  function noteApplied(data) {
    const at = epoch();
    dbg.bytes += data.length;
    let text = '';
    for (let i = 0, n = Math.min(data.length, 4096); i < n; i++) text += String.fromCharCode(data[i]);
    // The frame that draws the program's first visible output (not just escape sequences) ends the load budget's clock.
    if (!dbg.firstApplied && /[ -~]/.test(text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''))) dbg.firstApplied = at;
    if (data.length > 4096) return;
    for (const m of text.matchAll(/#(\d+) ([0-9a-f]+) [\d.]+/g)) dbg.pending.push({ seq: Number(m[1]), hex: m[2], applied: at, tick: dbg.ticks });
  }

  function noteFrame(drew, ms) {
    const at = epoch();
    let echoes = [];
    if (drew) {
      dbg.frames++;
      dbg.frameMs = ms;
      if (dbg.firstApplied && !dbg.firstDrawn) dbg.firstDrawn = at;
      echoes = dbg.pending.splice(0).map((p) => ({ seq: p.seq, hex: p.hex, applied: p.applied, drawn: at, late: dbg.ticks - (p.tick + 1) }));
    }
    post({ t: 'dbg', frames: dbg.frames, frameMs: dbg.frameMs, bytes: dbg.bytes, ticks: dbg.ticks, echoes, firstApplied: dbg.firstApplied, firstDrawn: dbg.firstDrawn });
  }

  function frame(t) {
    scheduled = false;
    if (destroyed) return;
    if (dbg) dbg.ticks++;
    try {
      if (layout) applyLayout();
      if (sizeChanged) {
        sizeChanged = false;
        sizeMsg();
      }
      if (run && run.ticks) {
        if (lastTick) run.replies.postMessage({ t: 'tick', dt: Math.min(t - lastTick, TICK_DT_MAX_MS) });
        lastTick = t;
      }
      const t0 = dbg ? now() : 0;
      const drew = screen && r.draw(screen, t);
      if (drew) post({ t: 'frame', frames: ++frames });
      if (dbg) noteFrame(drew, now() - t0);
      flush();
      if (srOn && t - srAt >= SR_MIRROR_MS) {
        srAt = t;
        const rows = screen.lines.map((row) => {
          let s = '';
          for (let x = 0; x < row.cols; x++) s += row.text(x);
          return s.replace(/\s+$/, '');
        });
        const key = rows.join('\n');
        if (key !== srLast) {
          srLast = key;
          post({ t: 'rows', rows });
        }
      }
    } catch (err) {
      post({ t: 'error', message: String(err?.stack || err) });
      return;
    }
    if (run || layout || sizeChanged || title !== null || bell || srOn) schedule();
  }

  function attach(m) {
    detach();
    ensure(80, 24);
    // RIS: the new run starts from a reset screen, modes, and kitty stack.
    screen.reset();
    sentSeq = -1;
    title = null;
    bell = false;
    lastTick = 0;
    run = { runId: m.runId, output: m.output, replies: m.replies, ticks: !!m.ticks };
    if (dbg) Object.assign(dbg, { pending: [], firstApplied: 0, firstDrawn: 0 });
    const mine = run;
    mine.output.onmessage = (e) => {
      const d = e.data;
      // A message from another run (an earlier worker still draining) is dropped, ack and all.
      if (run !== mine || !d || d.t !== 'out' || d.runId !== mine.runId || !(d.data instanceof Uint8Array)) return;
      screen.write(d.data);
      if (dbg) noteApplied(d.data);
      mine.replies.postMessage({ t: 'ack', n: d.data.length });
      schedule();
    };
    r?.invalidate();
    schedule();
  }

  function detach() {
    if (!run) return;
    run.output.onmessage = null;
    try {
      run.output.close();
      run.replies.close();
    } catch {
      // already closed
    }
    run = null;
  }

  return function handle(m) {
    if (destroyed || !m) return;
    switch (m.t) {
      case 'init':
        canvas = m.canvas;
        o = { version: '0.0.0', theme: 'crisp', focused: false, reducedMotion: false, prefer: 'auto', fontFamily: FONT_FAMILY, ...m };
        if (o.debug) dbg = { ticks: 0, pending: [], frames: 0, frameMs: 0, bytes: 0, firstApplied: 0, firstDrawn: 0 };
        post({ t: 'ready' });
        break;
      case 'layout':
        layout = m;
        schedule2();
        break;
      case 'run':
        attach(m);
        break;
      case 'reset':
        // RIS between runs: drop the old run's ports, clear screen, modes, and kitty stack.
        detach();
        screen?.reset();
        sentSeq = -1;
        title = null;
        bell = false;
        r?.invalidate();
        schedule();
        break;
      case 'detach':
        if (m.runId === undefined || run?.runId === m.runId) detach();
        break;
      case 'focus':
        o.focused = m.on;
        r?.setFocused(m.on);
        schedule();
        break;
      case 'theme':
        o.theme = m.name;
        r?.setTheme(m.name);
        schedule();
        break;
      case 'motion':
        o.reducedMotion = m.on;
        r?.setReducedMotion(m.on);
        break;
      case 'rows':
        srOn = !!m.on;
        srLast = '';
        srAt = -Infinity;
        schedule();
        break;
      case 'link': {
        const row = screen?.lines[m.y];
        const id = row && m.x >= 0 && m.x < row.cols ? row.link[m.x] : 0;
        post({ t: 'link', url: id ? screen.linkUrl(id) : '', seq: m.seq });
        break;
      }
      case 'destroy':
        detach();
        destroyed = true;
        try {
          r?.destroy();
        } catch {
          // gone with the canvas
        }
        break;
      default:
    }
  };

  // The first layout creates the renderer; frames then drive everything. Until a renderer exists
  // there is nothing to draw, so apply the layout now rather than waiting for a frame.
  function schedule2() {
    if (!r) {
      try {
        applyLayout();
        sizeChanged = false;
        sizeMsg();
      } catch (err) {
        post({ t: 'error', message: String(err?.stack || err) });
        return;
      }
    }
    schedule();
  }
}
