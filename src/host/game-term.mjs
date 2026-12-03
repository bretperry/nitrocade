// The entry: defines <game-term>. scripts/build.mjs bundles this with core, render, and the host into the
// one dist/game-term.js the embed snippet loads; the e2e pages import this file unbuilt.

import { define } from './element.mjs';

define();
export { GameTerm } from './element.mjs';

// For play.html only (it imports from the entry, so one copy of each module serves it). Not the public
// API: the contract is the element, its attributes, events, and error codes.
export { SRC_POLICY } from './element.mjs';
export { allowedBy, checkPlaySrc, parseAllow } from './url-policy.mjs';
export { fileName } from './loader.mjs';
export { cleanTitle } from '../core/screen.mjs';
