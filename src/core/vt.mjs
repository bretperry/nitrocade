// DEC/ANSI escape parser: UTF-8 bytes in, calls on a sink out. Paul Williams' state machine
// (vt100.net/emu/dec_ansi_parser) with the modern xterm deviations noted below. Pure: no I/O,
// no clock, no allocation per sequence. State carries across write() calls, so a stream split at
// any byte gives the same calls (vt.property.test.mjs).
//
// Sink (screen.mjs implements it):
//   printAscii(bytes, start, end)  a run of 0x20-0x7e in ground state
//   print(cp)                      one decoded codepoint >= 0xa0 in ground state
//   execute(code)                  a C0 control in ground or a CSI/escape state
//   csi(final, params, subs, n, prefix, inter)
//       params: Int32Array, the first n used (missing = 0); subs[i] is 1 when params[i] followed
//       a colon (a sub-parameter, as in SGR 38:2::r:g:b); prefix: the private marker byte
//       (< = > ?) or 0; inter: up to two intermediate bytes, first in the low byte, or 0
//   esc(final, inter)
//   osc(text)                      a complete OSC string, terminated by BEL or ST
//
// Deviations from the diagram, as xterm and other modern terminals do:
// - UTF-8 is decoded before the state machine; malformed input becomes U+FFFD. 8-bit C1
//   controls are not recognized (in UTF-8 they are continuation bytes); U+0080-U+009F is dropped.
// - Colon is a sub-parameter separator in CSI parameters, not a jump to csi_ignore.
// - BEL ends an OSC string as well as ST; CAN and SUB abort it without dispatch.
// - DCS, SOS, PM, and APC strings are swallowed whole: nothing in the profile reads them.
// - DEL is ignored in every state.

import { MAX_PARAMS, PARAM_MAX, RAW_PARAM_MAX, OSC_MAX } from "./limits.mjs";

const GROUND = 0;
const ESCAPE = 1;
const ESC_INTER = 2;
const CSI_ENTRY = 3;
const CSI_PARAM = 4;
const CSI_INTER = 5;
const CSI_IGNORE = 6;
const OSC = 7;
const STRING = 8; // DCS, SOS, PM, APC: ignored until ST, CAN, or SUB

export const STATES = { GROUND, ESCAPE, ESC_INTER, CSI_ENTRY, CSI_PARAM, CSI_INTER, CSI_IGNORE, OSC, STRING };

/**
 * @param {object} sink receives the parsed calls (see the header)
 * @returns {{ write(bytes: Uint8Array): void, reset(): void, readonly state: number, readonly oscLength: number }}
 */
export function createParser(sink) {
  let state = GROUND;

  // UTF-8 decoder
  let need = 0; // continuation bytes still expected
  let cp = 0;
  let min = 0; // smallest codepoint the current sequence may encode (rejects overlongs)

  // CSI and escape collection
  const params = new Int32Array(MAX_PARAMS);
  const raw = new Int32Array(MAX_PARAMS); // unclamped up to RAW_PARAM_MAX, for echoing
  const subs = new Uint8Array(MAX_PARAMS);
  let nParams = 0; // index of the parameter being built
  let seen = false; // any parameter byte seen
  let prefix = 0;
  let inter = 0;
  let nInter = 0;

  // OSC collection
  const osc = new Uint32Array(OSC_MAX);
  let oscLen = 0;
  let oscOverflow = false;

  function clear() {
    nParams = 0;
    params[0] = 0;
    raw[0] = 0;
    subs[0] = 0;
    seen = false;
    prefix = 0;
    inter = 0;
    nInter = 0;
  }

  function collect(b) {
    if (nInter < 2) inter |= b << (8 * nInter);
    nInter++;
  }

  function dispatchCsi(final) {
    state = GROUND;
    if (nInter > 2) return;
    const n = seen ? Math.min(nParams + 1, MAX_PARAMS) : 0;
    sink.csi(final, params, subs, n, prefix, inter);
  }

  function dispatchEsc(final) {
    state = GROUND;
    if (nInter > 2) return;
    sink.esc(final, inter);
  }

  function endOsc() {
    if (oscOverflow) return;
    let s = "";
    for (let i = 0; i < oscLen; i++) s += String.fromCodePoint(osc[i]);
    sink.osc(s);
  }

  function param(b) {
    seen = true;
    if (b === 0x3b || b === 0x3a) {
      if (nParams < MAX_PARAMS - 1) {
        nParams++;
        params[nParams] = 0;
        raw[nParams] = 0;
        subs[nParams] = b === 0x3a ? 1 : 0;
      } else {
        nParams = MAX_PARAMS; // overflow: later digits and separators are dropped
      }
      return;
    }
    if (nParams >= MAX_PARAMS) return;
    const r = raw[nParams] * 10 + (b - 0x30);
    raw[nParams] = r > RAW_PARAM_MAX ? RAW_PARAM_MAX : r;
    params[nParams] = r > PARAM_MAX ? PARAM_MAX : r;
  }

  // One decoded codepoint >= 0x80.
  function codepoint(c) {
    if (state === GROUND) {
      if (c >= 0xa0) sink.print(c);
    } else if (state === OSC) {
      if (oscLen < OSC_MAX) osc[oscLen++] = c;
      else oscOverflow = true;
    }
    // Other states ignore non-ASCII.
  }

  // One byte < 0x80.
  function step(b) {
    // Anywhere transitions.
    if (b === 0x1b) {
      if (state === OSC) endOsc();
      state = ESCAPE;
      clear();
      return;
    }
    if (b === 0x18 || b === 0x1a) {
      state = GROUND;
      return;
    }
    if (b === 0x7f) return;

    switch (state) {
      case GROUND:
        if (b < 0x20) sink.execute(b);
        else sink.printAscii(BYTE[b], 0, 1);
        return;

      case ESCAPE:
        if (b < 0x20) sink.execute(b);
        else if (b < 0x30) {
          collect(b);
          state = ESC_INTER;
        } else if (b === 0x5b) {
          clear();
          state = CSI_ENTRY;
        } else if (b === 0x5d) {
          oscLen = 0;
          oscOverflow = false;
          state = OSC;
        } else if (b === 0x50 || b === 0x58 || b === 0x5e || b === 0x5f) {
          state = STRING;
        } else dispatchEsc(b);
        return;

      case ESC_INTER:
        if (b < 0x20) sink.execute(b);
        else if (b < 0x30) collect(b);
        else dispatchEsc(b);
        return;

      case CSI_ENTRY:
      case CSI_PARAM:
        if (b < 0x20) sink.execute(b);
        else if (b <= 0x3b && b >= 0x30) {
          param(b);
          state = CSI_PARAM;
        } else if (b >= 0x3c && b <= 0x3f) {
          if (state === CSI_ENTRY) {
            prefix = b;
            state = CSI_PARAM;
          } else state = CSI_IGNORE;
        } else if (b < 0x30) {
          collect(b);
          state = CSI_INTER;
        } else dispatchCsi(b);
        return;

      case CSI_INTER:
        if (b < 0x20) sink.execute(b);
        else if (b < 0x30) collect(b);
        else if (b < 0x40) state = CSI_IGNORE;
        else dispatchCsi(b);
        return;

      case CSI_IGNORE:
        if (b < 0x20) sink.execute(b);
        else if (b >= 0x40) state = GROUND;
        return;

      case OSC:
        if (b === 0x07) {
          endOsc();
          state = GROUND;
        } else if (b >= 0x20) {
          if (oscLen < OSC_MAX) osc[oscLen++] = b;
          else oscOverflow = true;
        }
        return;

      default: // STRING
        return;
    }
  }

  function write(data) {
    const n = data.length;
    let i = 0;
    while (i < n) {
      const b = data[i];
      if (need !== 0) {
        if ((b & 0xc0) === 0x80) {
          cp = (cp << 6) | (b & 0x3f);
          i++;
          if (--need === 0) {
            codepoint(cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0xfffd : cp);
          }
          continue;
        }
        // Truncated sequence: replace it, then read this byte afresh.
        need = 0;
        codepoint(0xfffd);
        continue;
      }
      if (b < 0x80) {
        if (state === GROUND && b >= 0x20 && b < 0x7f) {
          let j = i + 1;
          while (j < n) {
            const c = data[j];
            if (c < 0x20 || c >= 0x7f) break;
            j++;
          }
          sink.printAscii(data, i, j);
          i = j;
          continue;
        }
        step(b);
        i++;
        continue;
      }
      i++;
      if (b >= 0xc2 && b <= 0xdf) {
        need = 1;
        cp = b & 0x1f;
        min = 0x80;
      } else if (b >= 0xe0 && b <= 0xef) {
        need = 2;
        cp = b & 0x0f;
        min = 0x800;
      } else if (b >= 0xf0 && b <= 0xf4) {
        need = 3;
        cp = b & 0x07;
        min = 0x10000;
      } else {
        codepoint(0xfffd); // stray continuation, C0/C1 lead, or F5-FF
      }
    }
  }

  function reset() {
    state = GROUND;
    need = 0;
    clear();
    oscLen = 0;
    oscOverflow = false;
  }

  return {
    write,
    reset,
    /** Parameter i of the sequence being dispatched, unclamped up to RAW_PARAM_MAX. */
    rawParam(i) {
      return raw[i];
    },
    get state() {
      return state;
    },
    get oscLength() {
      return oscLen;
    },
  };
}

// One-byte views for printAscii from the slow path (no allocation per call).
const BYTE = Array.from({ length: 128 }, (_, b) => Uint8Array.of(b));
