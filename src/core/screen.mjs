// Screen model: applies parser calls to a typed-array grid. Main and alt screens, scrollback,
// cursor and pen, scroll region, tab stops, modes, kitty keyboard flag stacks, OSC 8 links,
// replies to queries, and a per-row damage set. Pure: replies, title, and bell leave through
// callbacks; the host turns them into port messages.
// Used by: the term worker (Phase 3 renders `lines`), screen.test.mjs, vt.property.test.mjs.
//
// Cells: each Row holds parallel typed arrays, one slot per column:
//   cp    codepoint (0 = empty). A cluster of several codepoints keeps its first here, the whole
//         string in row.clusters (Map col → string), and sets ATTR.CLUSTER.
//   fg/bg color: 0 default, COLOR_PALETTE | index, COLOR_RGB | 0xrrggbb
//   attr  ATTR bits; a wide char is a WIDE head followed by a SPACER (cp 0)
//   link  OSC 8 link id (0 none); screen.linkUrl(id) gives the URL
// Coordinates are 0-based inside; replies are 1-based as the protocol says.

import { createParser } from "./vt.mjs";
import { cpWidth, graphemeWidth, joinsCluster, plainCp } from "./width.mjs";
import * as P from "./profile.mjs";
import { KITTY_STACK_MAX, LINKS_MAX, LINK_GC_EVERY, CLUSTER_MAX, MAX_COLS, MAX_ROWS, PARAM_MAX, RAW_PARAM_MAX } from "./limits.mjs";

export const ATTR = {
  BOLD: 0x1,
  DIM: 0x2,
  ITALIC: 0x4,
  BLINK: 0x8,
  REVERSE: 0x10,
  HIDDEN: 0x20,
  STRIKE: 0x40,
  UL_SHIFT: 8, // underline style in bits 8-10: 1 single, 2 double, 3 curly, 4 dotted, 5 dashed
  UL_MASK: 0x700,
  WIDE: 0x800,
  SPACER: 0x1000,
  CLUSTER: 0x2000,
};
const PEN_MASK = 0x7ff; // style bits a pen may carry
// Drops C0, DEL, C1, and bidi controls from a title (marks U+200E/F and U+061C, embeddings and
// overrides U+202A-E, isolates U+2066-9), so it can't carry controls or reorder text around it.
// Exported for the host, which cleans file names and play.html's title the same way (Phase 6).
export function cleanTitle(s) {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (
      c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x200e || c === 0x200f || c === 0x61c ||
      (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)
    ) continue;
    out += ch;
  }
  return out;
}
const SHAPE = ATTR.WIDE | ATTR.SPACER | ATTR.CLUSTER;

export const COLOR_PALETTE = 1 << 24;
export const COLOR_RGB = 2 << 24;

/** Cursor shapes (DECSCUSR): 0 default, 1/2 block, 3/4 underline, 5/6 bar; odd ones blink. */
export const CURSOR_STYLE_MAX = 6;

export class Row {
  constructor(cols) {
    this.cp = new Uint32Array(cols);
    this.fg = new Uint32Array(cols);
    this.bg = new Uint32Array(cols);
    this.attr = new Uint16Array(cols);
    this.link = new Uint16Array(cols);
    this.wrapped = false; // the line continues on the next row (autowrap)
    /** @type {Map<number, string> | null} */
    this.clusters = null;
  }

  get cols() {
    return this.cp.length;
  }

  clear(bg) {
    this.cp.fill(0);
    this.fg.fill(0);
    this.bg.fill(bg);
    this.attr.fill(0);
    this.link.fill(0);
    this.wrapped = false;
    this.clusters = null;
  }

  /** The text of one cell: "" for a spacer, " " for empty. */
  text(x) {
    const a = this.attr[x];
    if (a & ATTR.SPACER) return "";
    if (a & ATTR.CLUSTER) return this.clusters.get(x);
    const c = this.cp[x];
    return c === 0 ? " " : String.fromCodePoint(c);
  }
}

function blankCell(row, x) {
  row.cp[x] = 0;
  row.attr[x] = 0;
  row.link[x] = 0;
  if (row.clusters) row.clusters.delete(x);
}

// A wide head whose spacer is gone, or a spacer whose head is gone, becomes blank.
function fixWide(row) {
  const a = row.attr;
  const cols = a.length;
  for (let x = 0; x < cols; x++) {
    if (a[x] & ATTR.SPACER && (x === 0 || !(a[x - 1] & ATTR.WIDE))) blankCell(row, x);
    else if (a[x] & ATTR.WIDE && (x === cols - 1 || !(a[x + 1] & ATTR.SPACER))) blankCell(row, x);
  }
}

function shiftClusters(row, from, by) {
  if (!row.clusters) return;
  const next = new Map();
  for (const [x, s] of row.clusters) {
    if (x < from) next.set(x, s);
    else if (x + by >= 0 && x + by < row.cols) next.set(x + by, s);
  }
  row.clusters = next.size ? next : null;
}

function newBuffer(cols, rows) {
  const lines = [];
  for (let i = 0; i < rows; i++) lines.push(new Row(cols));
  return { lines, saved: null, kittyFlags: 0, kittyStack: [] };
}

const defaultTabs = (cols) => {
  const t = new Uint8Array(cols);
  for (let x = 8; x < cols; x += 8) t[x] = 1;
  return t;
};

const noop = () => {};

const isCount = (n, max) => Number.isInteger(n) && n >= 1 && n <= max;

// Throws before anything changes when a size is not whole cells within the caps.
function checkSize(cols, rows, widthPx, heightPx) {
  if (!isCount(cols, MAX_COLS) || !isCount(rows, MAX_ROWS)) {
    throw new RangeError(`screen size ${cols}x${rows}: cols must be an integer 1-${MAX_COLS}, rows 1-${MAX_ROWS}`);
  }
  if (!isCount(widthPx + 1, PARAM_MAX + 1) || !isCount(heightPx + 1, PARAM_MAX + 1)) {
    throw new RangeError(`pixel size ${widthPx}x${heightPx}: must be integers 0-${PARAM_MAX}`);
  }
}

export class Screen {
  /**
   * @param {object} o
   * @param {number} o.cols
   * @param {number} o.rows
   * @param {number} [o.scrollback] lines kept above the main screen (the host passes SCROLLBACK_LINES)
   * @param {string} [o.version] reported by XTVERSION
   * @param {(s: string) => void} [o.onReply] bytes for the program's stdin (DA, CPR, DECRPM, …)
   * @param {(s: string) => void} [o.onTitle] OSC 0/2 title
   * @param {() => void} [o.onBell]
   */
  constructor({ cols, rows, scrollback = 0, version = "0.0.0", onReply = noop, onTitle = noop, onBell = noop }) {
    checkSize(cols, rows, 0, 0);
    this.cols = cols;
    this.rows = rows;
    this.scrollbackMax = Math.max(0, scrollback | 0);
    this.version = version;
    this.onReply = onReply;
    this.onTitle = onTitle;
    this.onBell = onBell;
    this.widthPx = 0;
    this.heightPx = 0;
    this.parser = createParser(this);
    this.encoder = new TextEncoder();
    this.damage = new Uint8Array(rows);
    this.reset();
  }

  /** Feed program output: bytes (or a string, encoded as UTF-8). */
  write(data) {
    this.parser.write(typeof data === "string" ? this.encoder.encode(data) : data);
  }

  /** RIS: screen, scrollback, modes, tabs, saved cursors, kitty stacks, links. Keeps the title. */
  reset() {
    const { cols, rows } = this;
    this.main = newBuffer(cols, rows);
    this.alt = newBuffer(cols, rows);
    this.buf = this.main;
    this.lines = this.main.lines;
    this.altActive = false;
    // scrollback ring: oldest at sbHead
    this.sb = new Array(this.scrollbackMax);
    this.sbHead = 0;
    this.sbCount = 0;
    this.x = 0;
    this.y = 0;
    this.wrapPending = false;
    this.fg = 0;
    this.bg = 0;
    this.attr = 0;
    this.link = 0;
    this.top = 0;
    this.bottom = rows - 1;
    this.tabs = defaultTabs(cols);
    this.modes = {
      cursorKeys: false, // DECCKM 1
      origin: false, // DECOM 6
      autowrap: true, // DECAWM 7
      cursorBlink: false, // 12
      cursorVisible: true, // DECTCEM 25
      keypad: false, // DECKPAM / DECNKM 66
      mouse: 0, // 0, 1000, 1002, 1003
      sgrMouse: false, // 1006
      focus: false, // 1004
      paste: false, // 2004
      sync: false, // 2026
      inBandResize: false, // 2048
      insert: false, // IRM (ANSI 4)
    };
    this.cursorStyle = 0;
    this.title ??= "";
    this.links = [""]; // id → URL; id 0 is no link
    this.linkKeys = new Map(); // id param + URL → id
    this.freeLinks = [];
    this.linkRequests = LINK_GC_EVERY; // new-link requests since the last scan
    this.lastX = 0;
    this.lastY = 0;
    this.lastCp = 0; // last codepoint printed or joined
    this.lastBase = 0; // first codepoint of the last cell printed (what REP repeats)
    this.lastCluster = ""; // that cell's cluster when codepoints joined it, else ""
    this.lastPlain = true; // plainCp(lastCp)
    this.joinOk = false; // the previous call printed a cell a codepoint may join
    this.modeSeq = (this.modeSeq ?? 0) + 1; // bumps when an input-relevant mode changes
    this.damage.fill(1);
  }

  // ---- scrollback -------------------------------------------------------------------------

  /** Number of lines held above the main screen. */
  get scrollbackLength() {
    return this.sbCount;
  }

  /** Scrollback line i, 0 = oldest, cut or padded to the current width (on first read after a resize). */
  scrollbackLine(i) {
    const k = (this.sbHead + i) % this.scrollbackMax;
    let row = this.sb[k];
    if (row.cols !== this.cols) this.sb[k] = row = resizeRow(row, this.cols);
    return row;
  }

  // Pushes row into scrollback; returns a row to reuse (the evicted one) or null.
  pushScrollback(row) {
    const max = this.scrollbackMax;
    if (max === 0) return row;
    if (this.sbCount < max) {
      this.sb[(this.sbHead + this.sbCount) % max] = row;
      this.sbCount++;
      return null;
    }
    const evicted = this.sb[this.sbHead];
    this.sb[this.sbHead] = row;
    this.sbHead = (this.sbHead + 1) % max;
    return evicted;
  }

  clearScrollback() {
    this.sb = new Array(this.scrollbackMax);
    this.sbHead = 0;
    this.sbCount = 0;
  }

  // ---- row and cell helpers ---------------------------------------------------------------

  blankRow(reuse) {
    const row = reuse && reuse.cols === this.cols ? reuse : new Row(this.cols);
    row.clear(this.bg);
    return row;
  }

  // Erases [x0, x1) on row y with the pen's background.
  eraseCells(y, x0, x1) {
    const row = this.lines[y];
    if (x0 >= x1) return;
    if (x0 > 0 && row.attr[x0] & ATTR.SPACER) blankCell(row, x0 - 1);
    if (x1 < this.cols && row.attr[x1 - 1] & ATTR.WIDE) blankCell(row, x1);
    if (row.clusters) for (let x = x0; x < x1; x++) row.clusters.delete(x);
    row.cp.fill(0, x0, x1);
    row.fg.fill(0, x0, x1);
    row.bg.fill(this.bg, x0, x1);
    row.attr.fill(0, x0, x1);
    row.link.fill(0, x0, x1);
    if (x1 === this.cols) row.wrapped = false;
    this.damage[y] = 1;
  }

  eraseRows(y0, y1) {
    for (let y = y0; y < y1; y++) {
      this.lines[y].clear(this.bg);
      this.damage[y] = 1;
    }
  }

  // Frees cell x for a write: orphans of a wide pair and a cluster entry go.
  clearForWrite(row, x) {
    const a = row.attr[x];
    if (a & ATTR.SPACER && x > 0) blankCell(row, x - 1);
    if (a & ATTR.WIDE && x + 1 < this.cols) blankCell(row, x + 1);
    if (a & ATTR.CLUSTER) row.clusters.delete(x);
  }

  // ---- scrolling --------------------------------------------------------------------------

  // Scrolls [top, bottom] up by n. toScrollback: lines leaving the top of the main screen are kept.
  scrollUp(n, toScrollback) {
    const { top, bottom, lines } = this;
    n = Math.min(n, bottom - top + 1);
    const keep = toScrollback && top === 0 && !this.altActive && this.scrollbackMax > 0;
    for (let i = 0; i < n; i++) {
      const [gone] = lines.splice(top, 1);
      const reuse = keep ? this.pushScrollback(gone) : gone;
      lines.splice(bottom, 0, this.blankRow(reuse));
    }
    this.damage.fill(1, top, bottom + 1);
  }

  scrollDown(n) {
    const { top, bottom, lines } = this;
    n = Math.min(n, bottom - top + 1);
    for (let i = 0; i < n; i++) {
      const [gone] = lines.splice(bottom, 1);
      lines.splice(top, 0, this.blankRow(gone));
    }
    this.damage.fill(1, top, bottom + 1);
  }

  lineFeed() {
    this.wrapPending = false;
    if (this.y === this.bottom) this.scrollUp(1, true);
    else if (this.y < this.rows - 1) this.y++;
  }

  reverseIndex() {
    this.wrapPending = false;
    if (this.y === this.top) this.scrollDown(1);
    else if (this.y > 0) this.y--;
  }

  wrap() {
    this.lines[this.y].wrapped = true;
    this.x = 0;
    this.lineFeed();
  }

  // ---- printing ---------------------------------------------------------------------------

  printAscii(buf, i, end) {
    if (this.joinOk && !this.lastPlain) this.print(buf[i++]); // may join (after a Prepend, say)
    if (this.modes.insert) {
      for (; i < end; i++) this.print(buf[i]);
      return;
    }
    if (i >= end) return;
    const cols = this.cols;
    const autowrap = this.modes.autowrap;
    const { fg, bg, attr, link } = this;
    let x = this.x;
    let row = this.lines[this.y];
    let lx = x;
    this.damage[this.y] = 1;
    while (i < end) {
      if (this.wrapPending) {
        this.wrap();
        x = 0;
        row = this.lines[this.y];
        this.damage[this.y] = 1;
      }
      if (row.attr[x] & SHAPE) this.clearForWrite(row, x);
      row.cp[x] = buf[i++];
      row.fg[x] = fg;
      row.bg[x] = bg;
      row.attr[x] = attr;
      row.link[x] = link;
      lx = x;
      if (x === cols - 1) this.wrapPending = autowrap;
      else x++;
    }
    this.x = x;
    this.lastX = lx;
    this.lastY = this.y;
    this.lastCp = this.lastBase = buf[end - 1];
    this.lastCluster = "";
    this.lastPlain = true;
    this.joinOk = true;
  }

  print(cp) {
    if (this.joinOk && !(this.lastPlain && plainCp(cp)) && this.join(cp)) return;
    const w = cpWidth(cp);
    if (w === 0) return;
    const cols = this.cols;
    if (this.wrapPending && this.modes.autowrap) this.wrap();
    if (w === 2 && this.x === cols - 1) {
      if (!this.modes.autowrap || cols < 2) return; // no room and no wrap: dropped
      this.wrap();
    }
    if (this.modes.insert) this.insertChars(w);
    const row = this.lines[this.y];
    const x = this.x;
    this.clearForWrite(row, x);
    row.cp[x] = cp;
    row.fg[x] = this.fg;
    row.bg[x] = this.bg;
    row.attr[x] = this.attr | (w === 2 ? ATTR.WIDE : 0);
    row.link[x] = this.link;
    if (w === 2) {
      this.clearForWrite(row, x + 1);
      row.cp[x + 1] = 0;
      row.fg[x + 1] = this.fg;
      row.bg[x + 1] = this.bg;
      row.attr[x + 1] = ATTR.SPACER;
      row.link[x + 1] = this.link;
    }
    this.damage[this.y] = 1;
    this.lastX = x;
    this.lastY = this.y;
    this.lastCp = this.lastBase = cp;
    this.lastCluster = "";
    this.lastPlain = plainCp(cp);
    this.joinOk = true;
    this.advance(x + w);
  }

  // Moves the cursor to column nx after a print, setting the pending-wrap flag at the edge.
  advance(nx) {
    if (nx >= this.cols) {
      this.x = this.cols - 1;
      this.wrapPending = this.modes.autowrap;
    } else {
      this.x = nx;
      this.wrapPending = false;
    }
  }

  // Joins cp to the cell printed last, if it extends that cluster. Returns true when consumed.
  join(cp) {
    const row = this.lines[this.lastY];
    const x = this.lastX;
    const a = row.attr[x];
    const old = a & ATTR.CLUSTER ? row.clusters.get(x) : String.fromCodePoint(row.cp[x]);
    if (!joinsCluster(this.lastCp, cp, old)) return false;
    this.lastCp = cp;
    this.lastPlain = plainCp(cp);
    if (old.length >= CLUSTER_MAX) return true; // over the cap: the joiner is dropped
    const s = old + String.fromCodePoint(cp);
    this.lastCluster = s;
    this.damage[this.lastY] = 1;
    if (a & ATTR.WIDE || graphemeWidth(s) < 2) {
      (row.clusters ??= new Map()).set(x, s);
      row.attr[x] = a | ATTR.CLUSTER;
      return true;
    }
    // The cluster widens to 2 columns.
    if (x + 1 < this.cols) {
      this.putWide(row, x, s, row.cp[x], row.fg[x], row.bg[x], a & PEN_MASK, row.link[x]);
      if (this.y === this.lastY) this.advance(x + 2);
      return true;
    }
    if (!this.modes.autowrap || this.cols < 2) {
      (row.clusters ??= new Map()).set(x, s); // no room and no wrap: stays 1 column
      row.attr[x] = a | ATTR.CLUSTER;
      return true;
    }
    // At the last column: move it to the next line, as a wide char that doesn't fit would.
    const base = row.cp[x];
    const fg = row.fg[x];
    const bg = row.bg[x];
    const link = row.link[x];
    blankCell(row, x);
    this.x = x;
    this.wrap();
    const next = this.lines[this.y];
    this.putWide(next, 0, s, base, fg, bg, a & PEN_MASK, link);
    this.damage[this.y] = 1;
    this.lastX = 0;
    this.lastY = this.y;
    this.advance(2);
    return true;
  }

  // Writes cluster s as a wide head at x and its spacer at x + 1 (x + 1 < cols).
  putWide(row, x, s, base, fg, bg, attr, link) {
    this.clearForWrite(row, x + 1);
    if (row.attr[x] & ATTR.CLUSTER) row.clusters.delete(x);
    row.cp[x] = base;
    row.fg[x] = fg;
    row.bg[x] = bg;
    row.attr[x] = attr | ATTR.WIDE | ATTR.CLUSTER;
    row.link[x] = link;
    (row.clusters ??= new Map()).set(x, s);
    row.cp[x + 1] = 0;
    row.fg[x + 1] = fg;
    row.bg[x + 1] = bg;
    row.attr[x + 1] = ATTR.SPACER;
    row.link[x + 1] = link;
  }

  // ---- C0 ---------------------------------------------------------------------------------

  execute(c) {
    this.joinOk = false;
    switch (c) {
      case 0x07:
        this.onBell();
        return;
      case 0x08: // BS
        if (this.wrapPending) this.wrapPending = false;
        if (this.x > 0) this.x--;
        return;
      case 0x09: // HT
        this.tab(1);
        return;
      case 0x0a: // LF
      case 0x0b: // VT
      case 0x0c: // FF
        this.lineFeed();
        return;
      case 0x0d: // CR
        this.x = 0;
        this.wrapPending = false;
        return;
    }
  }

  tab(n) {
    let x = this.x;
    for (let i = 0; i < n && x < this.cols - 1; i++) {
      x++;
      while (x < this.cols - 1 && !this.tabs[x]) x++;
    }
    this.x = x;
    this.wrapPending = false;
  }

  backTab(n) {
    let x = this.x;
    for (let i = 0; i < n && x > 0; i++) {
      x--;
      while (x > 0 && !this.tabs[x]) x--;
    }
    this.x = x;
    this.wrapPending = false;
  }

  // ---- ESC --------------------------------------------------------------------------------

  esc(final, inter) {
    this.joinOk = false;
    if (inter === 0x23) {
      if (final === 0x38) this.decaln(); // ESC # 8
      return;
    }
    if (inter !== 0) return; // charset designations and others: ignored
    switch (final) {
      case 0x37: // 7 DECSC
        this.saveCursor();
        return;
      case 0x38: // 8 DECRC
        this.restoreCursor();
        return;
      case 0x44: // D IND
        this.lineFeed();
        return;
      case 0x45: // E NEL
        this.x = 0;
        this.lineFeed();
        return;
      case 0x4d: // M RI
        this.reverseIndex();
        return;
      case 0x48: // H HTS
        this.tabs[this.x] = 1;
        return;
      case 0x63: // c RIS
        this.reset();
        return;
      case 0x3d: // = DECKPAM
        this.setMode("keypad", true);
        return;
      case 0x3e: // > DECKPNM
        this.setMode("keypad", false);
        return;
    }
  }

  decaln() {
    this.top = 0;
    this.bottom = this.rows - 1;
    for (let y = 0; y < this.rows; y++) {
      const row = this.lines[y];
      row.clear(0);
      row.cp.fill(0x45);
      this.damage[y] = 1;
    }
    this.x = 0;
    this.y = 0;
    this.wrapPending = false;
  }

  saveCursor() {
    this.buf.saved = {
      x: this.x,
      y: this.y,
      wrapPending: this.wrapPending,
      origin: this.modes.origin,
      fg: this.fg,
      bg: this.bg,
      attr: this.attr,
      link: this.link,
    };
  }

  restoreCursor() {
    const s = this.buf.saved;
    if (!s) {
      this.x = 0;
      this.y = 0;
      this.wrapPending = false;
      this.modes.origin = false;
      this.fg = this.bg = this.attr = this.link = 0;
      return;
    }
    this.x = Math.min(s.x, this.cols - 1);
    this.y = Math.min(s.y, this.rows - 1);
    this.wrapPending = s.wrapPending && this.x === this.cols - 1 && this.modes.autowrap;
    this.modes.origin = s.origin;
    this.fg = s.fg;
    this.bg = s.bg;
    this.attr = s.attr;
    this.link = s.link < this.links.length && this.links[s.link] !== "" ? s.link : 0;
  }

  // ---- OSC --------------------------------------------------------------------------------

  osc(s) {
    this.joinOk = false;
    const semi = s.indexOf(";");
    const code = semi < 0 ? s : s.slice(0, semi);
    const rest = semi < 0 ? "" : s.slice(semi + 1);
    if (code === "0" || code === "2") {
      const title = cleanTitle(rest);
      this.title = title;
      this.onTitle(title);
    } else if (code === "8") {
      const semi2 = rest.indexOf(";");
      if (semi2 < 0) return;
      this.setLink(rest.slice(0, semi2), rest.slice(semi2 + 1));
    }
  }

  // OSC 8: params is "key=value:key=value" (only id is used), url "" ends the link.
  setLink(params, url) {
    if (url === "" || !/^https?:\/\/[^\s]/i.test(url)) {
      this.link = 0; // ends the link, or a scheme other than http/https: no link
      return;
    }
    const id = /(?:^|:)id=([^:]*)/.exec(params)?.[1] ?? "";
    const key = `${id}\u0000${url}`;
    let n = this.linkKeys.get(key);
    if (n === undefined) {
      n = this.allocLink();
      if (n === 0) {
        this.link = 0;
        return;
      }
      this.links[n] = url;
      this.linkKeys.set(key, n);
    }
    this.link = n;
  }

  // A free id, or 0 when the table is full. A full table is scanned for unused ids at most once
  // per LINK_GC_EVERY requests, so live links filling it can't make each OSC 8 scan the grid.
  allocLink() {
    this.linkRequests++;
    if (this.freeLinks.length) return this.freeLinks.pop();
    if (this.links.length <= LINKS_MAX) {
      this.links.push("");
      return this.links.length - 1;
    }
    if (this.linkRequests < LINK_GC_EVERY) return 0;
    this.linkRequests = 0;
    this.collectLinks();
    return this.freeLinks.pop() ?? 0;
  }

  // Frees every link id no cell, pen, or saved cursor still uses.
  collectLinks() {
    const used = new Uint8Array(this.links.length);
    const mark = (row) => {
      for (const id of row.link) used[id] = 1;
    };
    this.main.lines.forEach(mark);
    this.alt.lines.forEach(mark);
    for (let i = 0; i < this.sbCount; i++) mark(this.sb[(this.sbHead + i) % this.scrollbackMax]);
    used[this.link] = 1;
    for (const b of [this.main, this.alt]) if (b.saved) used[b.saved.link] = 1;
    for (const [key, id] of this.linkKeys) {
      if (!used[id]) {
        this.linkKeys.delete(key);
        this.links[id] = "";
        this.freeLinks.push(id);
      }
    }
  }

  /** URL of link id, or "" for none. */
  linkUrl(id) {
    return this.links[id] ?? "";
  }

  // ---- CSI --------------------------------------------------------------------------------

  csi(final, p, subs, n, prefix, inter) {
    this.joinOk = false;
    const p0 = n > 0 ? p[0] : 0;
    const count = p0 || 1; // default 1, and 0 means 1
    if (prefix === 0 && inter === 0) {
      switch (final) {
        case 0x40: // @ ICH
          this.insertChars(Math.min(count, this.cols));
          return;
        case 0x41: // A CUU
          this.cursorUp(count);
          return;
        case 0x42: // B CUD
          this.cursorDown(count);
          return;
        case 0x43: // C CUF
          this.moveTo(this.x + count, this.y);
          return;
        case 0x44: // D CUB
          this.moveTo(this.x - count, this.y);
          return;
        case 0x45: // E CNL
          this.cursorDown(count);
          this.x = 0;
          return;
        case 0x46: // F CPL
          this.cursorUp(count);
          this.x = 0;
          return;
        case 0x47: // G CHA
        case 0x60: // ` HPA
          this.moveTo(count - 1, this.y);
          return;
        case 0x61: // a HPR
          this.moveTo(this.x + count, this.y);
          return;
        case 0x48: // H CUP
        case 0x66: // f HVP
          this.cup(count, n > 1 ? p[1] || 1 : 1);
          return;
        case 0x49: // I CHT
          this.tab(count);
          return;
        case 0x5a: // Z CBT
          this.backTab(count);
          return;
        case 0x4a: // J ED
          this.eraseDisplay(p0);
          return;
        case 0x4b: // K EL
          this.eraseLine(p0);
          return;
        case 0x4c: // L IL
          this.insertLines(count);
          return;
        case 0x4d: // M DL
          this.deleteLines(count);
          return;
        case 0x50: // P DCH
          this.deleteChars(Math.min(count, this.cols));
          return;
        case 0x53: // S SU
          this.scrollUp(count, false);
          return;
        case 0x54: // T SD
          this.scrollDown(count);
          return;
        case 0x58: // X ECH
          this.wrapPending = false;
          this.eraseCells(this.y, this.x, Math.min(this.x + count, this.cols));
          return;
        case 0x62: // b REP
          this.repeat(count);
          return;
        case 0x63: // c DA1
          if (p0 === 0) this.onReply(P.DA1_REPLY);
          return;
        case 0x64: // d VPA
          this.moveTo(this.x, count - 1);
          return;
        case 0x65: // e VPR
          this.moveTo(this.x, this.y + count);
          return;
        case 0x67: // g TBC
          if (p0 === 0) this.tabs[this.x] = 0;
          else if (p0 === 3) this.tabs.fill(0);
          return;
        case 0x68: // h SM
        case 0x6c: // l RM
          for (let i = 0; i < n; i++) if (p[i] === 4) this.modes.insert = final === 0x68;
          return;
        case 0x6d: // m SGR
          this.sgr(p, subs, n);
          return;
        case 0x6e: // n DSR
          if (p0 === 5) this.onReply(P.DSR_OK_REPLY);
          else if (p0 === 6) this.reportCursor();
          return;
        case 0x72: // r DECSTBM
          this.setRegion(p0 || 1, n > 1 && p[1] ? p[1] : this.rows);
          return;
        case 0x73: // s SCOSC
          if (n === 0) this.saveCursor();
          return;
        case 0x75: // u SCORC
          if (n === 0) this.restoreCursor();
          return;
      }
      return;
    }
    if (prefix === 0x3f && inter === 0) {
      // ?
      if (final === 0x68 || final === 0x6c) {
        for (let i = 0; i < n; i++) this.decMode(p[i], final === 0x68);
      } else if (final === 0x75) {
        this.onReply(P.kittyFlagsReply(this.buf.kittyFlags)); // CSI ? u
      }
      return;
    }
    if (prefix === 0x3e && inter === 0) {
      // >
      if (final === 0x63 && p0 === 0) this.onReply(P.DA2_REPLY);
      else if (final === 0x71 && p0 === 0) this.onReply(P.xtversionReply(this.version));
      else if (final === 0x75) this.kittyPush(p0);
      return;
    }
    if (prefix === 0x3c && inter === 0 && final === 0x75) {
      this.kittyPop(count); // CSI < n u
      return;
    }
    if (prefix === 0x3d && inter === 0 && final === 0x75) {
      this.kittySet(p0, n > 1 ? p[1] || 1 : 1); // CSI = flags ; mode u
      return;
    }
    if (inter === 0x20 && prefix === 0 && final === 0x71) {
      if (p0 <= CURSOR_STYLE_MAX) this.cursorStyle = p0; // CSI Ps SP q DECSCUSR
      return;
    }
    if (inter === 0x24 && final === 0x70) {
      // CSI [?] Ps $ p DECRQM: echoes the mode number as sent; one too big to echo gets no reply
      const mode = n > 0 ? this.parser.rawParam(0) : 0;
      if (mode === RAW_PARAM_MAX) return;
      if (prefix === 0x3f) this.onReply(P.decrqmReply(mode, true, mode > PARAM_MAX ? 0 : this.decModeState(mode)));
      else if (prefix === 0) this.onReply(P.decrqmReply(mode, false, mode === 4 ? (this.modes.insert ? 1 : 2) : 0));
    }
  }

  // ---- cursor -----------------------------------------------------------------------------

  moveTo(x, y) {
    this.x = x < 0 ? 0 : x >= this.cols ? this.cols - 1 : x;
    this.y = y < 0 ? 0 : y >= this.rows ? this.rows - 1 : y;
    this.wrapPending = false;
  }

  cup(row, col) {
    if (this.modes.origin) {
      const y = this.top + row - 1;
      this.moveTo(col - 1, y > this.bottom ? this.bottom : y);
    } else this.moveTo(col - 1, row - 1);
  }

  cursorUp(n) {
    const stop = this.y >= this.top ? this.top : 0;
    this.moveTo(this.x, Math.max(this.y - n, stop));
  }

  cursorDown(n) {
    const stop = this.y <= this.bottom ? this.bottom : this.rows - 1;
    this.moveTo(this.x, Math.min(this.y + n, stop));
  }

  reportCursor() {
    const row = this.modes.origin ? this.y - this.top + 1 : this.y + 1;
    this.onReply(P.cprReply(row, this.x + 1));
  }

  setRegion(top, bottom) {
    if (bottom > this.rows) bottom = this.rows;
    if (top >= bottom) return;
    this.top = top - 1;
    this.bottom = bottom - 1;
    this.cup(1, 1);
  }

  // ---- edits ------------------------------------------------------------------------------

  eraseDisplay(mode) {
    this.wrapPending = false;
    const { x, y, rows, cols } = this;
    if (mode === 0) {
      this.eraseCells(y, x, cols);
      this.eraseRows(y + 1, rows);
    } else if (mode === 1) {
      this.eraseRows(0, y);
      this.eraseCells(y, 0, x + 1);
    } else if (mode === 2) {
      this.eraseRows(0, rows);
    } else if (mode === 3) {
      this.clearScrollback();
    }
  }

  eraseLine(mode) {
    this.wrapPending = false;
    if (mode === 0) this.eraseCells(this.y, this.x, this.cols);
    else if (mode === 1) this.eraseCells(this.y, 0, this.x + 1);
    else if (mode === 2) this.eraseCells(this.y, 0, this.cols);
  }

  insertChars(n) {
    this.wrapPending = false;
    const row = this.lines[this.y];
    const { x, cols } = this;
    n = Math.min(n, cols - x);
    if (row.attr[x] & ATTR.SPACER) {
      blankCell(row, x - 1);
      blankCell(row, x);
    }
    for (const a of [row.cp, row.fg, row.bg, row.attr, row.link]) a.copyWithin(x + n, x, cols - n);
    shiftClusters(row, x, n);
    row.cp.fill(0, x, x + n);
    row.fg.fill(0, x, x + n);
    row.bg.fill(this.bg, x, x + n);
    row.attr.fill(0, x, x + n);
    row.link.fill(0, x, x + n);
    fixWide(row);
    this.damage[this.y] = 1;
  }

  deleteChars(n) {
    this.wrapPending = false;
    const row = this.lines[this.y];
    const { x, cols } = this;
    n = Math.min(n, cols - x);
    if (row.attr[x] & ATTR.SPACER) {
      blankCell(row, x - 1);
      blankCell(row, x);
    }
    if (row.clusters) for (let i = x; i < x + n; i++) row.clusters.delete(i);
    for (const a of [row.cp, row.fg, row.bg, row.attr, row.link]) a.copyWithin(x, x + n, cols);
    shiftClusters(row, x + n, -n);
    row.cp.fill(0, cols - n);
    row.fg.fill(0, cols - n);
    row.bg.fill(this.bg, cols - n);
    row.attr.fill(0, cols - n);
    row.link.fill(0, cols - n);
    fixWide(row);
    this.damage[this.y] = 1;
  }

  insertLines(n) {
    if (this.y < this.top || this.y > this.bottom) return;
    const saveTop = this.top;
    this.top = this.y;
    this.scrollDown(n);
    this.top = saveTop;
    this.x = 0;
    this.wrapPending = false;
  }

  deleteLines(n) {
    if (this.y < this.top || this.y > this.bottom) return;
    const saveTop = this.top;
    this.top = this.y;
    this.scrollUp(n, false);
    this.top = saveTop;
    this.x = 0;
    this.wrapPending = false;
  }

  // REP: repeats the last printed cell's whole cluster (base and joined marks), at most a screenful.
  repeat(n) {
    const cp = this.lastBase;
    if (cp < 0x20) return;
    const cluster = this.lastCluster;
    n = Math.min(n, this.cols * this.rows);
    for (let i = 0; i < n; i++) {
      this.joinOk = false;
      if (cluster === "") this.print(cp);
      else for (const ch of cluster) this.print(ch.codePointAt(0));
    }
  }

  // ---- SGR --------------------------------------------------------------------------------

  sgr(p, subs, n) {
    if (n === 0) {
      this.fg = this.bg = this.attr = 0;
      return;
    }
    let i = 0;
    while (i < n) {
      const v = p[i];
      // count this parameter's colon sub-parameters
      let k = i + 1;
      while (k < n && subs[k]) k++;
      const nsub = k - i - 1;
      if (v === 38 || v === 48 || v === 58) {
        let color = -1;
        if (nsub > 0) {
          color = extColor(p, i + 1, nsub, true);
          i = k;
        } else {
          // semicolon form: 38;5;n or 38;2;r;g;b
          const kind = i + 1 < n ? p[i + 1] : -1;
          if (kind === 5) {
            color = extColor(p, i + 1, Math.min(2, n - i - 1), false);
            i += 3;
          } else if (kind === 2) {
            color = extColor(p, i + 1, Math.min(4, n - i - 1), false);
            i += 5;
          } else i += 2;
        }
        if (color >= 0) {
          if (v === 38) this.fg = color;
          else if (v === 48) this.bg = color;
          // 58 (underline color) is parsed so its values aren't misread, but not kept
        }
        continue;
      }
      i = k;
      if (v === 0) this.fg = this.bg = this.attr = 0;
      else if (v === 1) this.attr |= ATTR.BOLD;
      else if (v === 2) this.attr |= ATTR.DIM;
      else if (v === 3) this.attr |= ATTR.ITALIC;
      else if (v === 4) {
        const style = nsub > 0 ? p[i - nsub] : 1;
        this.attr = (this.attr & ~ATTR.UL_MASK) | (style <= 5 ? style << ATTR.UL_SHIFT : 1 << ATTR.UL_SHIFT);
      } else if (v === 5 || v === 6) this.attr |= ATTR.BLINK;
      else if (v === 7) this.attr |= ATTR.REVERSE;
      else if (v === 8) this.attr |= ATTR.HIDDEN;
      else if (v === 9) this.attr |= ATTR.STRIKE;
      else if (v === 21) this.attr = (this.attr & ~ATTR.UL_MASK) | (2 << ATTR.UL_SHIFT);
      else if (v === 22) this.attr &= ~(ATTR.BOLD | ATTR.DIM);
      else if (v === 23) this.attr &= ~ATTR.ITALIC;
      else if (v === 24) this.attr &= ~ATTR.UL_MASK;
      else if (v === 25) this.attr &= ~ATTR.BLINK;
      else if (v === 27) this.attr &= ~ATTR.REVERSE;
      else if (v === 28) this.attr &= ~ATTR.HIDDEN;
      else if (v === 29) this.attr &= ~ATTR.STRIKE;
      else if (v >= 30 && v <= 37) this.fg = COLOR_PALETTE | (v - 30);
      else if (v === 39) this.fg = 0;
      else if (v >= 40 && v <= 47) this.bg = COLOR_PALETTE | (v - 40);
      else if (v === 49) this.bg = 0;
      else if (v >= 90 && v <= 97) this.fg = COLOR_PALETTE | (v - 90 + 8);
      else if (v >= 100 && v <= 107) this.bg = COLOR_PALETTE | (v - 100 + 8);
    }
    this.attr &= PEN_MASK;
  }

  // ---- modes ------------------------------------------------------------------------------

  setMode(name, on) {
    if (this.modes[name] === on) return;
    this.modes[name] = on;
    this.modeSeq++;
  }

  decMode(mode, on) {
    const m = this.modes;
    switch (mode) {
      case 1:
        this.setMode("cursorKeys", on);
        return;
      case 6:
        m.origin = on;
        this.cup(1, 1);
        return;
      case 7:
        m.autowrap = on;
        if (!on) this.wrapPending = false;
        return;
      case 12:
        m.cursorBlink = on;
        return;
      case 25:
        m.cursorVisible = on;
        return;
      case 66:
        this.setMode("keypad", on);
        return;
      case 1000:
      case 1002:
      case 1003:
        if (on) this.setMode("mouse", mode);
        else if (m.mouse === mode) this.setMode("mouse", 0);
        return;
      case 1004:
        this.setMode("focus", on);
        return;
      case 1006:
        this.setMode("sgrMouse", on);
        return;
      case 2004:
        this.setMode("paste", on);
        return;
      case 2026:
        m.sync = on;
        return;
      case 2048:
        m.inBandResize = on;
        if (on) this.reportSize();
        return;
      case 47:
      case 1047:
        if (on) this.enterAlt(false);
        else this.leaveAlt(mode === 1047);
        return;
      case 1048:
        if (on) this.saveCursor();
        else this.restoreCursor();
        return;
      case 1049:
        if (on) {
          if (this.altActive) return;
          this.saveCursor();
          this.enterAlt(true);
        } else {
          if (!this.altActive) return;
          this.leaveAlt(true);
          this.restoreCursor();
        }
        return;
    }
  }

  // DECRPM state: 1 set, 2 reset, 0 not recognized.
  decModeState(mode) {
    const m = this.modes;
    const s = (on) => (on ? 1 : 2);
    switch (mode) {
      case 1: return s(m.cursorKeys);
      case 6: return s(m.origin);
      case 7: return s(m.autowrap);
      case 12: return s(m.cursorBlink);
      case 25: return s(m.cursorVisible);
      case 66: return s(m.keypad);
      case 47:
      case 1047:
      case 1049: return s(this.altActive);
      // set while a cursor is saved (as xterm), the one 1049 saved on the main screen included
      case 1048: return s(this.buf.saved !== null || (this.altActive && this.main.saved !== null));
      case 1000:
      case 1002:
      case 1003: return s(m.mouse === mode);
      case 1004: return s(m.focus);
      case 1006: return s(m.sgrMouse);
      case 2004: return s(m.paste);
      case 2026: return s(m.sync);
      case 2048: return s(m.inBandResize);
      default: return 0;
    }
  }

  enterAlt(clear) {
    if (this.altActive) return;
    this.altActive = true;
    this.buf = this.alt;
    this.lines = this.alt.lines;
    if (clear) this.eraseRows(0, this.rows);
    this.damage.fill(1);
    this.modeSeq++;
  }

  leaveAlt(clear) {
    if (!this.altActive) return;
    if (clear) this.eraseRows(0, this.rows);
    this.altActive = false;
    this.buf = this.main;
    this.lines = this.main.lines;
    this.damage.fill(1);
    this.modeSeq++;
  }

  // ---- kitty keyboard flags (one stack per screen) ----------------------------------------

  kittyPush(flags) {
    const b = this.buf;
    if (b.kittyStack.length >= KITTY_STACK_MAX) b.kittyStack.shift();
    b.kittyStack.push(b.kittyFlags);
    b.kittyFlags = flags & P.KITTY_FLAGS;
    this.modeSeq++;
  }

  kittyPop(n) {
    const b = this.buf;
    for (let i = 0; i < n; i++) {
      if (b.kittyStack.length === 0) {
        b.kittyFlags = 0; // popping past the bottom resets the flags
        break;
      }
      b.kittyFlags = b.kittyStack.pop();
    }
    this.modeSeq++;
  }

  kittySet(flags, mode) {
    const b = this.buf;
    flags &= P.KITTY_FLAGS;
    if (mode === 1) b.kittyFlags = flags;
    else if (mode === 2) b.kittyFlags |= flags;
    else if (mode === 3) b.kittyFlags &= ~flags;
    else return;
    this.modeSeq++;
  }

  /** Kitty keyboard flags in effect on the active screen. */
  get kittyFlags() {
    return this.buf.kittyFlags;
  }

  // ---- size -------------------------------------------------------------------------------

  reportSize() {
    this.onReply(P.resizeReport(this.rows, this.cols, this.heightPx, this.widthPx));
  }

  /**
   * Resizes the grid. No reflow: rows keep their cells, cut or padded at the right. Shrinking
   * the height drops rows from the bottom, then from the top (into scrollback on the main
   * screen) so the cursor stays on screen. Sends the mode-2048 report when that mode is on.
   */
  resize(cols, rows, widthPx = 0, heightPx = 0) {
    checkSize(cols, rows, widthPx, heightPx);
    const oldRows = this.rows;
    for (const b of [this.main, this.alt]) {
      const isMain = b === this.main;
      const cursorY = b === this.buf ? this.y : Math.min(b.saved?.y ?? 0, oldRows - 1);
      let lines = b.lines;
      if (rows < lines.length) {
        const fromTop = Math.max(0, cursorY - (rows - 1));
        const gone = lines.splice(0, fromTop);
        if (isMain) for (const r of gone) this.pushScrollback(r);
        lines.length = rows;
        if (b === this.buf) this.y -= fromTop;
        else if (b.saved) b.saved.y = Math.max(0, b.saved.y - fromTop);
      }
      lines = lines.map((r) => resizeRow(r, cols));
      while (lines.length < rows) lines.push(new Row(cols));
      b.lines = lines;
    }
    this.lines = this.buf.lines;
    const tabs = defaultTabs(cols);
    tabs.set(this.tabs.subarray(0, Math.min(cols, this.tabs.length)));
    this.tabs = tabs;
    this.cols = cols;
    this.rows = rows;
    this.widthPx = widthPx;
    this.heightPx = heightPx;
    this.top = 0;
    this.bottom = rows - 1;
    this.damage = new Uint8Array(rows).fill(1);
    this.x = Math.min(this.x, cols - 1);
    this.y = Math.min(Math.max(this.y, 0), rows - 1);
    this.wrapPending = false;
    this.joinOk = false;
    if (this.modes.inBandResize) this.reportSize();
  }
}

function resizeRow(r, cols) {
  if (r.cols === cols) return r;
  const n = new Row(cols);
  const m = Math.min(cols, r.cols);
  n.cp.set(r.cp.subarray(0, m));
  n.fg.set(r.fg.subarray(0, m));
  n.bg.set(r.bg.subarray(0, m));
  n.attr.set(r.attr.subarray(0, m));
  n.link.set(r.link.subarray(0, m));
  n.wrapped = r.wrapped && cols >= r.cols;
  if (r.clusters) {
    for (const [x, s] of r.clusters) if (x < cols) (n.clusters ??= new Map()).set(x, s);
  }
  fixWide(n);
  return n;
}

// Reads an extended color starting at p[i] (the 5 or 2 selector). With colon sub-parameters,
// 38:2:r:g:b and 38:2:cs:r:g:b are both accepted. Returns the encoded color or -1.
function extColor(p, i, count, colon) {
  const kind = p[i];
  if (kind === 5 && count >= 2) {
    const idx = p[i + 1];
    return idx <= 255 ? COLOR_PALETTE | idx : -1;
  }
  if (kind === 2) {
    let j = i + 1;
    if (colon && count >= 5) j++; // skip the color-space id
    else if (count < 4) return -1;
    const r = p[j];
    const g = p[j + 1];
    const b = p[j + 2];
    if (r > 255 || g > 255 || b > 255) return -1;
    return COLOR_RGB | (r << 16) | (g << 8) | b;
  }
  return -1;
}
