import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxArms, isShape, shapeRects, strokeWidth } from './shapes.mjs';

// Cell sizes seen at 16 px and 13 px fonts, DPR 1, 1.25, 1.5, 2, 3, plus odd small ones.
const SIZES = [[10, 20], [12, 25], [8, 16], [7, 13], [15, 30], [19, 40], [20, 40], [29, 60], [5, 9], [6, 6]];
const ALL = [];
for (let cp = 0x2500; cp <= 0x259f; cp++) ALL.push(cp);
for (let cp = 0x2800; cp <= 0x28ff; cp++) ALL.push(cp);

// Coverage bitmap (max alpha per pixel) and the count of pixels covered twice.
function raster(cp, w, h) {
  const px = new Uint8Array(w * h);
  const r = shapeRects(cp, w, h);
  for (let i = 0; i < r.length; i += 5) {
    for (let y = r[i + 1]; y < r[i + 1] + r[i + 3]; y++) {
      for (let x = r[i]; x < r[i] + r[i + 2]; x++) px[y * w + x] = Math.max(px[y * w + x], r[i + 4]);
    }
  }
  return px;
}
const covered = (px) => px.reduce((n, a) => n + (a ? 1 : 0), 0);
const edge = (px, w, h, side) => {
  const out = [];
  const n = side === 'up' || side === 'down' ? w : h;
  for (let i = 0; i < n; i++) {
    const idx = side === 'up' ? i : side === 'down' ? (h - 1) * w + i : side === 'left' ? i * w : i * w + w - 1;
    out.push(px[idx] >= 128 ? 1 : 0);
  }
  return out.join('');
};

test('isShape covers box, blocks, braille and nothing else', () => {
  assert.ok(isShape(0x2500) && isShape(0x259f) && isShape(0x2800) && isShape(0x28ff));
  assert.ok(!isShape(0x24ff) && !isShape(0x25a0) && !isShape(0x27ff) && !isShape(0x2900) && !isShape(0x41));
  assert.deepEqual(shapeRects(0x41, 10, 20), []);
});

test('the box table has one entry per codepoint U+2500-257F', () => {
  let specials = 0;
  for (let cp = 0x2500; cp <= 0x257f; cp++) if (!boxArms(cp)) specials++;
  assert.equal(specials, 8 + 4 + 7); // dashes, double dashes, arcs + diagonals
  assert.deepEqual(boxArms(0x250c), [0, 1, 1, 0]); // ┌
  assert.deepEqual(boxArms(0x2554), [0, 3, 3, 0]); // ╔
  assert.deepEqual(boxArms(0x2547), [2, 2, 1, 2]); // ╇
  assert.deepEqual(boxArms(0x257f), [2, 0, 1, 0]); // ╿
});

test('every rect is whole device px inside the cell with alpha 1-255', () => {
  for (const [w, h] of SIZES) {
    for (const cp of ALL) {
      const r = shapeRects(cp, w, h);
      assert.equal(r.length % 5, 0);
      for (let i = 0; i < r.length; i += 5) {
        const [x, y, rw, rh, a] = r.slice(i, i + 5);
        for (const v of [x, y, rw, rh, a]) assert.ok(Number.isInteger(v), `U+${cp.toString(16)} ${w}x${h}`);
        assert.ok(x >= 0 && y >= 0 && rw > 0 && rh > 0 && x + rw <= w && y + rh <= h, `U+${cp.toString(16)} ${w}x${h} out of cell`);
        assert.ok(a >= 1 && a <= 255);
      }
    }
  }
});

test('█ fills the cell; ▀ and ▄, ▌ and ▐ tile it exactly with no overlap', () => {
  for (const [w, h] of SIZES) {
    assert.equal(covered(raster(0x2588, w, h)), w * h);
    for (const [a, b] of [[0x2580, 0x2584], [0x258c, 0x2590]]) {
      const pa = raster(a, w, h);
      const pb = raster(b, w, h);
      for (let i = 0; i < w * h; i++) assert.equal((pa[i] ? 1 : 0) + (pb[i] ? 1 : 0), 1, `${w}x${h} pixel ${i}`);
    }
    // Quadrants: ▘ ▝ ▖ ▗ tile the cell too.
    const q = [0x2598, 0x259d, 0x2596, 0x2597].map((cp) => raster(cp, w, h));
    for (let i = 0; i < w * h; i++) assert.equal(q.reduce((n, p) => n + (p[i] ? 1 : 0), 0), 1);
  }
});

test('eighth blocks grow one step at a time and shades are flat alpha', () => {
  for (const [w, h] of SIZES) {
    let prev = 0;
    for (let cp = 0x2581; cp <= 0x2588; cp++) {
      const n = covered(raster(cp, w, h));
      assert.ok(n >= prev, `U+${cp.toString(16)} ${w}x${h}`);
      prev = n;
    }
    assert.deepEqual([0x2591, 0x2592, 0x2593].map((cp) => shapeRects(cp, w, h)[4]), [64, 128, 191]);
  }
});

test('box arms reach exactly the edges they name, with the same profile per weight', () => {
  // A stroke crossing an edge must look the same in every char, so neighbours join with no seam.
  for (const [w, h] of SIZES) {
    const profiles = new Map(); // side + weight → edge profile
    const sides = ['up', 'right', 'down', 'left'];
    for (let cp = 0x2500; cp <= 0x257f; cp++) {
      const arms = boxArms(cp);
      if (!arms) continue;
      const px = raster(cp, w, h);
      arms.forEach((k, i) => {
        const prof = edge(px, w, h, sides[i]);
        if (!k) {
          assert.ok(!prof.includes('1'), `U+${cp.toString(16)} ${w}x${h}: no ${sides[i]} arm but the edge is drawn`);
          return;
        }
        const key = `${sides[i]}${k}`;
        if (!profiles.has(key)) profiles.set(key, prof);
        assert.equal(prof, profiles.get(key), `U+${cp.toString(16)} ${w}x${h}: ${key} profile differs`);
      });
    }
    // Opposite edges match, so ─ next to ─ (and │ over │) is continuous.
    for (const k of [1, 2, 3]) {
      assert.equal(profiles.get(`left${k}`), profiles.get(`right${k}`), `${w}x${h} weight ${k}`);
      assert.equal(profiles.get(`up${k}`), profiles.get(`down${k}`), `${w}x${h} weight ${k}`);
    }
    const t = strokeWidth(w);
    assert.equal([...profiles.get('left1')].filter((c) => c === '1').length, t);
    assert.equal([...profiles.get('left2')].filter((c) => c === '1').length, 2 * t);
    assert.equal([...profiles.get('left3')].filter((c) => c === '1').length, 2 * t);
  }
});

test('─ and ═ run the full width; corners join their arms', () => {
  for (const [w, h] of SIZES) {
    const t = strokeWidth(w);
    // Every column of ─ has the same t covered pixels.
    const px = raster(0x2500, w, h);
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let y = 0; y < h; y++) n += px[y * w + x] ? 1 : 0;
      assert.equal(n, t, `${w}x${h} column ${x}`);
    }
    // ┌ is one connected stroke: flood fill from its right edge reaches its bottom edge.
    for (const cp of [0x250c, 0x2510, 0x2514, 0x2518, 0x2554, 0x255d, 0x253c, 0x256c]) {
      const p = raster(cp, w, h);
      const parts = components(p, w, h);
      const expect = cp === 0x2554 || cp === 0x255d ? 2 : cp === 0x256c ? 4 : 1;
      assert.equal(parts, expect, `U+${cp.toString(16)} ${w}x${h}`);
    }
  }
});

test('arcs meet the light lines at the edges', () => {
  for (const [w, h] of SIZES) {
    const line = { h: edge(raster(0x2500, w, h), w, h, 'left'), v: edge(raster(0x2502, w, h), w, h, 'up') };
    assert.equal(edge(raster(0x256d, w, h), w, h, 'right'), line.h, `╭ ${w}x${h}`);
    assert.equal(edge(raster(0x256d, w, h), w, h, 'down'), line.v, `╭ ${w}x${h}`);
    assert.equal(edge(raster(0x256f, w, h), w, h, 'left'), line.h, `╯ ${w}x${h}`);
    assert.equal(edge(raster(0x256f, w, h), w, h, 'up'), line.v, `╯ ${w}x${h}`);
  }
});

test('braille draws one square dot per bit, the same in every cell', () => {
  for (const [w, h] of SIZES) {
    for (let bits = 0; bits < 256; bits++) {
      assert.equal(shapeRects(0x2800 + bits, w, h).length / 5, [...bits.toString(2)].filter((b) => b === '1').length);
    }
    const all = shapeRects(0x28ff, w, h);
    const sizes = new Set();
    for (let i = 0; i < all.length; i += 5) sizes.add(`${all[i + 2]}x${all[i + 3]}`);
    assert.equal(sizes.size, 1, `${w}x${h}: dots differ in size`);
    if (w >= 8 && h >= 16) assert.equal(components(raster(0x28ff, w, h), w, h), 8, `${w}x${h}: dots touch`);
  }
});

// Number of 4-connected covered regions.
function components(px, w, h) {
  const seen = new Uint8Array(w * h);
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (!px[i] || seen[i]) continue;
    n++;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % w;
      const y = (j - x) / w;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const k = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && px[k] && !seen[k]) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
  }
  return n;
}
