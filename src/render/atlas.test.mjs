import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATLAS_MAX_PX, ATLAS_MIN_SLOTS, ATLAS_PX } from '../knobs.mjs';
import { atlasSize, isColorEmoji } from './atlas.mjs';

const slots = (size, w, h) => Math.floor(size / w) * Math.floor(size / h);

test('atlas size never passes ATLAS_MAX_PX or the GPU limit', () => {
  // Cells the reviewer probed: 16 px at DPR 1 and 2, 64 px at DPR 2, 1440p fullscreen 80 × 24.
  for (const [w, h] of [[10, 20], [19, 40], [77, 160], [32, 60], [154, 320], [400, 800]]) {
    const size = atlasSize(w, h);
    assert.ok(size <= ATLAS_MAX_PX, `${w}x${h}: ${size}`);
    assert.ok(atlasSize(w, h, 2048) <= 2048);
  }
  assert.equal(atlasSize(10, 20), ATLAS_PX);
  assert.equal(atlasSize(32, 60), ATLAS_PX); // 1440p fullscreen stays at 2048²
  assert.equal(atlasSize(77, 160), 4096); // 64 px at DPR 2: capped, not 8192²
  assert.ok(slots(4096, 77, 160) >= ATLAS_MIN_SLOTS);
  assert.equal(atlasSize(154, 320), ATLAS_MAX_PX); // too big for the minimum: capped anyway
});

test('emoji presentation decides color, not pixels', () => {
  for (const s of ['😀', '⬛', '⬜', '⚫', '⚪', '❤️', '1️⃣', '👍🏽', '🇫🇷', '👨‍👩‍👧']) assert.ok(isColorEmoji(s), s);
  for (const s of ['A', '1', '❤', '☃', '界', 'é', '█', '·', '✦']) assert.ok(!isColorEmoji(s), s);
});
