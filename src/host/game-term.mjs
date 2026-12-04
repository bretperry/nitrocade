// The entry: defines <game-term>. scripts/build.mjs bundles this with core, render, and the host into the one
// dist/game-term.js the embed snippet loads; the e2e pages import this file unbuilt.
//
// Public API: the element, its attributes, events, and error codes (`GameTerm` is the class). `__internal` is NOT
// public API: it carries what play.html needs from this one copy of the modules (the source-policy hook and the
// allowlist helpers), may change in any release, and is not covered by the 1.x compatibility promise.

import { define, SRC_POLICY } from './element.mjs';
import { allowedBy, checkPlaySrc, parseAllow } from './url-policy.mjs';
import { fileName } from './loader.mjs';
import { cleanTitle } from '../core/screen.mjs';

define();
export { GameTerm } from './element.mjs';
export const __internal = Object.freeze({ SRC_POLICY, allowedBy, checkPlaySrc, parseAllow, fileName, cleanTitle });
