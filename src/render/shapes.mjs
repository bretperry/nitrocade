// Block elements (U+2580-259F), box drawing (U+2500-257F), and braille (U+2800-28FF) as
// rectangles in whole device pixels, never font glyphs: every stroke sits at the same offset in
// every cell of the same size, so neighbours meet with no seam at any DPR. Arcs and diagonals are
// per-pixel-row runs with antialiased coverage. Pure: no DOM, no clock.
// Used by: atlas.mjs (rasterized once into cell-sized atlas slots), canvas2d.mjs (filled directly).

/** True when cp is drawn from shapeRects instead of the font. */
export function isShape(cp) {
  return (cp >= 0x2500 && cp <= 0x259f) || (cp >= 0x2800 && cp <= 0x28ff);
}

/** Light stroke width for a cell w device px wide; heavy is twice it, a double line is two. */
export function strokeWidth(w) {
  return Math.max(1, Math.round(w / 10));
}

// Box drawing U+2500-257F as arm weights, up right down left: 0 none, 1 light, 2 heavy,
// 3 double. "" marks the specials (dashes, arcs, diagonals) drawn by their own code.
const BOX = [
  '0101', '0202', '1010', '2020', '', '', '', '', '', '', '', '', '0110', '0210', '0120', '0220',
  '0011', '0012', '0021', '0022', '1100', '1200', '2100', '2200', '1001', '1002', '2001', '2002',
  '1110', '1210', '2110', '1120', '2120', '2210', '1220', '2220', '1011', '1012', '2011', '1021',
  '2021', '2012', '1022', '2022', '0111', '0112', '0211', '0212', '0121', '0122', '0221', '0222',
  '1101', '1102', '1201', '1202', '2101', '2102', '2201', '2202', '1111', '1112', '1211', '1212',
  '2111', '1121', '2121', '2112', '2211', '1122', '1221', '2212', '1222', '2122', '2221', '2222',
  '', '', '', '', '0303', '3030', '0310', '0130', '0330', '0013', '0031', '0033', '1300', '3100',
  '3300', '1003', '3001', '3003', '1310', '3130', '3330', '1013', '3031', '3033', '0313', '0131',
  '0333', '1303', '3101', '3303', '1313', '3131', '3333', '', '', '', '', '', '', '', '0001',
  '1000', '0100', '0010', '0002', '2000', '0200', '0020', '0201', '1020', '0102', '2010',
];

// Dashed lines: [vertical, weight, dashes] by codepoint.
const DASH = {
  0x2504: [0, 1, 3], 0x2505: [0, 2, 3], 0x2506: [1, 1, 3], 0x2507: [1, 2, 3],
  0x2508: [0, 1, 4], 0x2509: [0, 2, 4], 0x250a: [1, 1, 4], 0x250b: [1, 2, 4],
  0x254c: [0, 1, 2], 0x254d: [0, 2, 2], 0x254e: [1, 1, 2], 0x254f: [1, 2, 2],
};

/** Arm weights [up, right, down, left] for a box-drawing codepoint, or null for a special. */
export function boxArms(cp) {
  const code = cp >= 0x2500 && cp <= 0x257f ? BOX[cp - 0x2500] : '';
  return code ? [...code].map(Number) : null;
}

/**
 * The rectangles that draw cp in a w × h cell, in device px from the cell's top-left, as flat
 * quintuples [x, y, width, height, alpha (1-255)]. Empty for a non-shape or blank braille.
 * @param {number} cp
 * @param {number} w cell width, whole device px
 * @param {number} h cell height, whole device px
 * @returns {number[]}
 */
export function shapeRects(cp, w, h) {
  const out = [];
  const rect = (x, y, rw, rh, a = 255) => {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(w, x + rw);
    const y1 = Math.min(h, y + rh);
    if (x1 > x0 && y1 > y0 && a > 0) out.push(x0, y0, x1 - x0, y1 - y0, a);
  };
  if (cp >= 0x2580 && cp <= 0x259f) blocks(cp, w, h, rect);
  else if (cp >= 0x2800 && cp <= 0x28ff) braille(cp - 0x2800, w, h, rect);
  else if (cp >= 0x2500 && cp <= 0x257f) {
    const t = strokeWidth(w);
    const arms = boxArms(cp);
    if (arms) box(arms, w, h, t, rect);
    else if (DASH[cp]) dash(DASH[cp], w, h, t, rect);
    else if (cp >= 0x256d && cp <= 0x2570) arc(cp, w, h, t, rect);
    else diagonal(cp, w, h, t, rect);
  }
  return out;
}

// Eighths of n, rounded the same way everywhere so complementary blocks (▀ ▄, ▌ ▐) tile exactly.
const eighth = (n, k) => Math.round((n * k) / 8);

function blocks(cp, w, h, rect) {
  const i = cp - 0x2580;
  if (i === 0) return rect(0, 0, w, eighth(h, 4)); // ▀
  if (i <= 8) { // ▁ … █: lower i/8
    const y = eighth(h, 8 - i);
    return rect(0, y, w, h - y);
  }
  if (i <= 0xf) return rect(0, 0, eighth(w, 16 - i), h); // ▉ … ▏: left (16-i)/8
  if (i === 0x10) { // ▐
    const x = eighth(w, 4);
    return rect(x, 0, w - x, h);
  }
  if (i <= 0x13) return rect(0, 0, w, h, [64, 128, 191][i - 0x11]); // ░ ▒ ▓
  if (i === 0x14) return rect(0, 0, w, eighth(h, 1)); // ▔
  if (i === 0x15) { // ▕
    const x = eighth(w, 7);
    return rect(x, 0, w - x, h);
  }
  // Quadrants ▖ … ▟: bits UL 1, UR 2, LL 4, LR 8.
  const QUAD = [4, 8, 1, 1 | 4 | 8, 1 | 8, 1 | 2 | 4, 1 | 2 | 8, 2, 2 | 4, 2 | 4 | 8];
  const q = QUAD[i - 0x16];
  const mx = eighth(w, 4);
  const my = eighth(h, 4);
  if (q & 1) rect(0, 0, mx, my);
  if (q & 2) rect(mx, 0, w - mx, my);
  if (q & 4) rect(0, my, mx, h - my);
  if (q & 8) rect(mx, my, w - mx, h - my);
}

// Braille: dots 1-3 and 7 down the left column, 4-6 and 8 down the right.
const DOTS = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [0, 3], [1, 3]];

function braille(bits, w, h, rect) {
  const mx = eighth(w, 4);
  const colX = [0, mx, w];
  const rowY = [0, eighth(h, 2), eighth(h, 4), eighth(h, 6), h];
  const d = Math.max(1, Math.round(Math.min(mx, h / 4) / 2));
  for (let b = 0; b < 8; b++) {
    if (!(bits & (1 << b))) continue;
    const [c, r] = DOTS[b];
    const x = colX[c] + Math.floor((colX[c + 1] - colX[c] - d) / 2);
    const y = rowY[r] + Math.floor((rowY[r + 1] - rowY[r] - d) / 2);
    rect(x, y, d, d);
  }
}

function box([U, R, D, L], w, h, t, rect) {
  const T = (k) => (k === 2 ? 2 * t : t);
  const hy = (s) => Math.floor((h - s) / 2); // top of a horizontal stroke s thick
  const vx = (s) => Math.floor((w - s) / 2); // left of a vertical stroke s thick
  const ya = hy(3 * t); // double horizontal: strokes at ya and yb
  const yb = ya + 2 * t;
  const xa = vx(3 * t); // double vertical: strokes at xa and xb
  const xb = xa + 2 * t;
  const single = (a, b) => Math.max(a === 1 || a === 2 ? T(a) : 0, b === 1 || b === 2 ? T(b) : 0);
  const tV = single(U, D); // widest single vertical stroke, 0 if none
  const tH = single(L, R);
  const dblV = U === 3 || D === 3;
  const dblH = L === 3 || R === 3;

  // Horizontal arms.
  for (const [k, left] of [[L, true], [R, false]]) {
    if (!k) continue;
    if (k !== 3) {
      const s = T(k);
      const y = hy(s);
      let end; // left arm: [0, end); right arm: [start, w)
      let start;
      if (dblV) {
        const both = U === 3 && D === 3;
        end = R ? xb + t : both ? xa + t : xb + t;
        start = L ? xa : both ? xb : xa;
      } else if (tV) {
        end = vx(tV) + tV;
        start = vx(tV);
      } else {
        end = vx(s) + s;
        start = vx(s);
      }
      if (left) rect(0, y, end, s);
      else rect(start, y, w - start, s);
      continue;
    }
    for (const [y, inner] of [[ya, U === 3], [yb, D === 3]]) {
      let end;
      let start;
      if (dblV) {
        end = inner ? xa + t : xb + t;
        start = inner ? xb : xa;
      } else if (tV) {
        end = vx(tV) + tV;
        start = vx(tV);
      } else {
        end = xb + t;
        start = xa;
      }
      if (left) rect(0, y, end, t);
      else rect(start, y, w - start, t);
    }
  }

  // Vertical arms.
  for (const [k, up] of [[U, true], [D, false]]) {
    if (!k) continue;
    if (k !== 3) {
      const s = T(k);
      const x = vx(s);
      let end; // up arm: [0, end); down arm: [start, h)
      let start;
      if (dblH) {
        const both = L === 3 && R === 3;
        end = D ? yb + t : both ? ya + t : yb + t;
        start = U ? ya : both ? yb : ya;
      } else if (tH) {
        end = hy(tH) + tH;
        start = hy(tH);
      } else {
        end = hy(s) + s;
        start = hy(s);
      }
      if (up) rect(x, 0, s, end);
      else rect(x, start, s, h - start);
      continue;
    }
    for (const [x, inner] of [[xa, L === 3], [xb, R === 3]]) {
      let end;
      let start;
      if (dblH) {
        end = inner ? ya + t : yb + t;
        start = inner ? yb : ya;
      } else if (tH) {
        end = hy(tH) + tH;
        start = hy(tH);
      } else {
        end = yb + t;
        start = ya;
      }
      if (up) rect(x, 0, t, end);
      else rect(x, start, t, h - start);
    }
  }
}

function dash([vertical, k, n], w, h, t, rect) {
  const s = k === 2 ? 2 * t : t;
  const len = vertical ? h : w;
  for (let i = 0; i < n; i++) {
    const a = Math.round((i * len) / n);
    const b = Math.round(((i + 1) * len) / n);
    const gap = Math.max(1, Math.round((b - a) / 3));
    const on = Math.max(1, b - a - gap);
    const p = a + Math.floor(gap / 2);
    if (vertical) rect(Math.floor((w - s) / 2), p, s, on);
    else rect(p, Math.floor((h - s) / 2), on, s);
  }
}

// Per-pixel coverage, 4 × 4 samples, merged into runs of equal alpha per pixel row.
function coverage(w, h, inside, rect) {
  const N = 4;
  for (let y = 0; y < h; y++) {
    let runX = 0;
    let runA = 0;
    for (let x = 0; x <= w; x++) {
      let a = 0;
      if (x < w) {
        let hits = 0;
        for (let sy = 0; sy < N; sy++) {
          for (let sx = 0; sx < N; sx++) {
            if (inside(x + (sx + 0.5) / N, y + (sy + 0.5) / N)) hits++;
          }
        }
        a = Math.round((hits * 255) / (N * N));
      }
      if (a !== runA) {
        if (runA) rect(runX, y, x - runX, 1, runA);
        runX = x;
        runA = a;
      }
    }
  }
}

// ╭ ╮ ╯ ╰: a quarter circle joining the light centre lines, straight where the cell is longer.
function arc(cp, w, h, t, rect) {
  const dx = cp === 0x256d || cp === 0x2570 ? 1 : -1; // toward the horizontal arm
  const dy = cp === 0x256d || cp === 0x256e ? 1 : -1; // toward the vertical arm
  const cx = Math.floor((w - t) / 2) + t / 2; // centre lines
  const cy = Math.floor((h - t) / 2) + t / 2;
  const r = Math.min(dx > 0 ? w - cx : cx, dy > 0 ? h - cy : cy);
  const ax = cx + dx * r; // arc centre
  const ay = cy + dy * r;
  const half = t / 2;
  coverage(w, h, (x, y) => {
    const ex = (x - ax) * dx; // > 0: past the arc, on the straight horizontal part
    const ey = (y - ay) * dy;
    if (ex > 0) return Math.abs(y - cy) <= half && ey <= 0;
    if (ey > 0) return Math.abs(x - cx) <= half;
    return Math.abs(Math.hypot(x - ax, y - ay) - r) <= half;
  }, rect);
}

// ╱ ╲ ╳: corner to corner, t thick.
function diagonal(cp, w, h, t, rect) {
  const len = Math.hypot(w, h);
  const half = t / 2;
  const rise = (x, y) => Math.abs(h * x + w * y - w * h) / len <= half; // ╱
  const fall = (x, y) => Math.abs(h * x - w * y) / len <= half; // ╲
  const inside = cp === 0x2571 ? rise : cp === 0x2572 ? fall : (x, y) => rise(x, y) || fall(x, y);
  coverage(w, h, inside, rect);
}
