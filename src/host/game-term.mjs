// The entry: defines <game-term>. Phase 8a bundles this with core, render, and the host into the one
// dist/game-term.js the embed snippet loads; until then the e2e pages import this file.

import { define } from './element.mjs';

define();
export { GameTerm } from './element.mjs';
