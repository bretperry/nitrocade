// URL and `net` policy for the element's attributes (docs/plans/game-term.md → API, Units → Handshake).
// Pure. Phase 6 extends this file with play.html's allowlist; the element already uses these two.

import { gtError } from './loader.mjs';

/**
 * Resolves `src` against base and applies the policy: http and https only. `trusted` (set by script
 * only) additionally needs the same origin as the page. Returns the absolute URL string; throws a
 * GtError (GT_BLOCKED_SRC) naming the origin.
 */
export function resolveSrc(src, base, { trusted = false, pageOrigin = '' } = {}) {
  let url;
  try {
    url = new URL(src, base);
  } catch {
    throw gtError('GT_BLOCKED_SRC', "Won't run this src", `"${String(src).slice(0, 80)}" isn't a URL.`, 'set src to an http or https URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw gtError('GT_BLOCKED_SRC', `Won't run ${url.protocol}`, `${url.protocol} URLs aren't allowed: only http and https.`, 'ask the site owner to host it over http or https.');
  }
  if (trusted && url.origin !== pageOrigin) {
    throw gtError('GT_BLOCKED_SRC', `Won't run ${url.origin} as trusted`, `${url.origin} isn't this page's origin, and a trusted program runs with the page's powers.`,
      'host it on this site, or remove trusted.');
  }
  return url.href;
}

/** True when a final response URL is on the origin of the request (the check after the fetch). */
export const sameOrigin = (a, b) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

const NET_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:']);

/**
 * Parses the `net` attribute: space-separated origins. Each token must equal `new URL(token).origin`
 * with scheme http, https, ws, or wss, so a value can't inject a CSP directive. Returns the origin
 * list ([] when absent or empty); throws a GtError (GT_BAD_PROGRAM) naming the first bad token.
 */
export function parseNet(value) {
  if (value === null || value === undefined) return [];
  const tokens = String(value).split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    let ok = false;
    try {
      const u = new URL(token);
      ok = NET_SCHEMES.has(u.protocol) && u.origin === token && u.origin !== 'null';
    } catch {
      ok = false;
    }
    if (!ok) {
      throw gtError('GT_BAD_PROGRAM', "Couldn't read the net attribute", `"${token.slice(0, 80)}" isn't an origin (scheme://host[:port], http, https, ws, or wss).`,
        'set net to space-separated origins such as https://api.example.com wss://play.example.com.');
    }
  }
  return tokens;
}

/** Parses `args`: a JSON array of strings, or throws GT_BAD_PROGRAM. */
export function parseArgs(value) {
  if (value === null || value === undefined || value === '') return [];
  let v;
  try {
    v = JSON.parse(value);
  } catch {
    v = null;
  }
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw gtError('GT_BAD_PROGRAM', "Couldn't read the args attribute", 'args must be a JSON array of strings.', 'set args to a JSON array of strings, like \'["--fast"]\'.');
  }
  return v;
}
