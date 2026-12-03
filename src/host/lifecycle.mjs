// Lifecycle reducer for <game-term>: state × event → state + effects. Pure: no DOM, no clock, no
// randomness; the element runs the effects, and `createLifecycle` below owns the load timer behind
// injected timer functions so a fake clock tests it (docs/plans/game-term.md → Units, Races).
//
// States: idle | loading | running | exited | error. Every start gets a new run id; every message
// from a run (program control, term-worker mode mirror) carries it and is dropped unless it is the
// current run's, so a stale run can't change state, modes, or the screen. Restart sends RIS (a full
// reset of the screen, modes, and kitty stack in the term worker) before the new run loads.
//
// Events:
//   start | stop | restart | reload      the element's API; reload = src or net changed
//   loaded {runId}                        the program's bytes and the term worker are ready: spawn it
//   started {runId}                       the program's first message: it is running
//   exit {runId, code}                    the program ended
//   fail {runId, error}                   a load error, crash, or runner error (a GtError)
//   timeout {runId}                       LOAD_TIMEOUT_MS passed before the program started
//   mode {runId, seq, modes}              the term worker's input-mode mirror
// Effects (the element runs them in order):
//   {t: 'terminate', runId}               end the run's worker and abort its load
//   {t: 'ris', runId}                     reset the term screen for the new run
//   {t: 'load', runId}                    fetch the program and bring the term worker up
//   {t: 'spawn', runId}                   start the program worker
//   {t: 'arm', runId} | {t: 'disarm'}     the load timeout
//   {t: 'emit'}                           dispatch gt-state

/** What a program sees before it sets any mode: what the key encoder and the host read. */
export const DEFAULT_MODES = Object.freeze({
  cursorKeys: false, mouse: 0, sgrMouse: false, focus: false, paste: false, kittyFlags: 0, inBandResize: false,
});

export const initial = () => ({ state: 'idle', runId: 0, exitCode: null, error: null, modes: { ...DEFAULT_MODES }, modeSeq: -1 });

const live = (s) => s.state === 'loading' || s.state === 'running';
const current = (s, e) => e.runId === s.runId && live(s);

/** A GtError-shaped object from anything. */
export function toGtError(err, fallbackCode = 'GT_LOAD_FAILED') {
  return {
    code: err?.code ?? fallbackCode,
    message: err?.message ?? String(err),
    why: err?.why ?? '',
    fix: err?.fix ?? '',
  };
}

function begin(s, fx) {
  const runId = s.runId + 1;
  return {
    s: { state: 'loading', runId, exitCode: null, error: null, modes: { ...DEFAULT_MODES }, modeSeq: -1 },
    fx: [...fx, { t: 'ris', runId }, { t: 'load', runId }, { t: 'arm', runId }, { t: 'emit' }],
  };
}

function end(s, patch, fx = []) {
  return { s: { ...s, ...patch, modes: { ...DEFAULT_MODES }, modeSeq: -1 }, fx: [{ t: 'terminate', runId: s.runId }, { t: 'disarm' }, ...fx, { t: 'emit' }] };
}

/** @returns {{s: object, fx: object[]}} */
export function reduce(s, e) {
  switch (e.type) {
    case 'start':
      if (live(s)) return { s, fx: [] };
      return begin(s, []);
    case 'restart':
      return begin(s, live(s) ? [{ t: 'terminate', runId: s.runId }, { t: 'disarm' }] : []);
    case 'stop':
      if (!live(s)) return { s, fx: [] };
      // The next start's run id is higher, and an idle state accepts no run's messages.
      return end(s, { state: 'idle', exitCode: null, error: null });
    case 'reload':
      if (live(s)) return begin(s, [{ t: 'terminate', runId: s.runId }, { t: 'disarm' }]);
      if (s.state === 'idle') return { s, fx: [] };
      return { s: { ...initial(), runId: s.runId }, fx: [{ t: 'emit' }] };
    case 'loaded':
      if (s.state !== 'loading' || e.runId !== s.runId) return { s, fx: [] };
      return { s, fx: [{ t: 'spawn', runId: s.runId }] };
    case 'started':
      if (s.state !== 'loading' || e.runId !== s.runId) return { s, fx: [] };
      return { s: { ...s, state: 'running' }, fx: [{ t: 'disarm' }, { t: 'emit' }] };
    case 'exit':
      if (!current(s, e)) return { s, fx: [] };
      return end(s, { state: 'exited', exitCode: Number.isInteger(e.code) ? e.code : 1, error: null });
    case 'fail':
      if (!current(s, e)) return { s, fx: [] };
      return end(s, { state: 'error', exitCode: null, error: toGtError(e.error) });
    case 'timeout':
      if (s.state !== 'loading' || e.runId !== s.runId) return { s, fx: [] };
      return end(s, {
        state: 'error',
        exitCode: null,
        error: toGtError({ code: 'GT_TIMEOUT', message: "Couldn't start the game", why: 'it took over 30 s.', fix: 'Retry, or host the file closer.' }),
      });
    case 'mode':
      if (!current(s, e) || !(e.seq > s.modeSeq)) return { s, fx: [] };
      return { s: { ...s, modes: { ...DEFAULT_MODES, ...e.modes }, modeSeq: e.seq }, fx: [] };
    default:
      return { s, fx: [] };
  }
}

/**
 * A running reducer: dispatch(event) applies it and runs the effects through run(effect, state).
 * The load timeout is armed here: after LOAD_TIMEOUT_MS with no 'started' it dispatches 'timeout'.
 * timers: {setTimeout, clearTimeout}, injected (a fake clock in tests).
 */
export function createLifecycle({ run, timers, loadTimeoutMs }) {
  let state = initial();
  let timer = null;
  const dispatch = (event) => {
    const r = reduce(state, event);
    state = r.s;
    for (const fx of r.fx) {
      if (fx.t === 'arm') {
        if (timer !== null) timers.clearTimeout(timer);
        const runId = fx.runId;
        timer = timers.setTimeout(() => {
          timer = null;
          dispatch({ type: 'timeout', runId });
        }, loadTimeoutMs);
      } else if (fx.t === 'disarm') {
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
      } else run(fx, state);
    }
    return state;
  };
  return { dispatch, get state() { return state; } };
}
