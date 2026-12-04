// The ?gt-debug overlay and the timing hooks behind it (docs/plans/game-term.md → Observability and rollout).
// Off unless the page URL has ?gt-debug; nothing leaves the page. With it on:
//   an overlay in the element's top-left, 4 times a second: fps, frame ms, key-to-apply ms (last, p95), frames late,
//   bytes/s, renderer · thread, WASI mode;
//   globalThis.__gtDebug, for e2e/perf.spec.mjs:
//     keys     [{at, key, used}]        per keydown: at = keydown.timeStamp + performance.timeOrigin (epoch ms); only the last
//                                       KEEP (20000) are kept, and droppedKeys counts the used keys trimmed from the front, so
//                                       echo #seq answers used key number (seq - 1 - droppedKeys) of this list: matching holds
//                                       past KEEP keys (a spec that sends more than KEEP keys in one run still matches)
//     echoes   [{seq, hex, applied, drawn, late}]   per latency-probe echo ("#<seq> <hex> <t>", demos/latency-probe.mjs),
//                                       from the term engine: applied = epoch ms the bytes reached the screen,
//                                       drawn = epoch ms the frame that draws them was submitted, late = rAFs
//                                       between applied and that frame beyond the next one
//     tasks    [ms]                     main-thread time of each input handler
//     startAt, firstApplied, firstDrawn epoch ms: start() called; the program's first output applied and drawn
// Epoch ms (performance.timeOrigin + performance.now()) aligns the page's clock with the term worker's.

const KEEP = 20000;
const epoch = () => performance.timeOrigin + performance.now();

/** True when the page asked for the overlay. */
export function debugRequested() {
  try {
    return new URLSearchParams(location.search).has('gt-debug');
  } catch {
    return false;
  }
}

const p95 = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)] : 0);

/**
 * @param {Element} box where the overlay goes
 * @param {() => {thread: string, renderer: string, wasi: string}} info
 */
export function createDebug(box, info) {
  const st = { keys: [], droppedKeys: 0, echoes: [], tasks: [], startAt: 0, firstApplied: 0, firstDrawn: 0, frames: 0, late: 0, bytes: 0, frameMs: 0 };
  globalThis.__gtDebug = st;
  const el = document.createElement('pre');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'position:absolute;top:4px;left:4px;margin:0;padding:4px 6px;z-index:9;pointer-events:none;font:11px/1.3 ui-monospace,Menlo,monospace;color:#9cffc8;background:rgba(0,0,0,.72);border-radius:3px;white-space:pre';
  box.append(el);
  const apply = [];
  let last = { at: performance.now(), frames: 0, bytes: 0 };
  const push = (list, v) => {
    list.push(v);
    if (list.length > KEEP) {
      const cut = list.splice(0, list.length - KEEP);
      if (list === st.keys) st.droppedKeys += cut.filter((k) => k.used).length;
    }
  };
  const timer = setInterval(() => {
    if (!box.isConnected) return;
    const now = performance.now();
    const dt = (now - last.at) / 1000;
    const i = info();
    const recent = apply.slice(-200);
    el.textContent = `fps ${((st.frames - last.frames) / dt).toFixed(0)} · frame ${st.frameMs.toFixed(2)} ms
key→apply ${(recent.at(-1) ?? 0).toFixed(1)} ms (p95 ${p95(recent).toFixed(1)}) · late ${st.late}
bytes/s ${Math.round((st.bytes - last.bytes) / dt)}
${i.renderer} · ${i.thread} · wasi ${i.wasi}`;
    last = { at: now, frames: st.frames, bytes: st.bytes };
  }, 250);
  timer.unref?.();
  return {
    started() {
      st.startAt = epoch();
      st.firstApplied = 0;
      st.firstDrawn = 0;
    },
    key(ev, ms, used) {
      push(st.keys, { at: ev.timeStamp + performance.timeOrigin, key: ev.key, used });
      push(st.tasks, ms);
    },
    task(ms) {
      push(st.tasks, ms);
    },
    /** A {t: 'dbg'} message from the term engine. */
    engine(m) {
      st.frames = m.frames;
      st.frameMs = m.frameMs;
      st.bytes = m.bytes;
      if (m.firstApplied && !st.firstApplied) st.firstApplied = m.firstApplied;
      if (m.firstDrawn && !st.firstDrawn) st.firstDrawn = m.firstDrawn;
      for (const e of m.echoes) {
        push(st.echoes, e);
        st.late += e.late;
        // the key this echo answers: the seq-th used keydown since the run began (the probe counts one per read)
        const k = st.keys.filter((x) => x.used)[e.seq - 1 - st.droppedKeys];
        if (k) apply.push(e.applied - k.at);
      }
    },
  };
}
