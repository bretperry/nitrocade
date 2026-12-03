// URL and `net` policy (docs/plans/game-term.md → API, Units → Sandbox frame, Abuse). Pure.
//   resolveSrc   the element's `src`: http/https only; `trusted` needs the page origin
//   parseNet     the `net` attribute: origins only, by a strict host grammar (they go into a CSP verbatim)
//   parseAllow, allowedBy, checkPlaySrc   play.html's allowlist: exact origins, optional path prefix
//   exactBase    the entry's base URL with a version range pinned to the baked version

import { NET_MAX } from '../knobs.mjs';
import { fileName, gtError } from './loader.mjs';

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
  if (trusted && (url.origin !== pageOrigin || url.username || url.password)) {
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

// An origin as it may appear in a CSP source list: scheme, a DNS name (lowercase ASCII labels, as
// new URL() serializes them, punycode included) or a bracketed IPv6 address, and an optional port.
// WHATWG URL accepts hosts like "a;" or "a,b" and new URL(t).origin === t holds for them, so this
// grammar, not the URL parser, decides. sandbox.mjs's bootstrap holds the same pattern.
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
export const NET_ORIGIN = new RegExp(`^(?:https?|wss?)://(?:${LABEL}(?:\\.${LABEL})*|\\[[0-9a-f:.]+\\])(?::[1-9][0-9]{0,4})?$`);

/**
 * Parses the `net` attribute: space-separated origins. Each token must match NET_ORIGIN and equal
 * `new URL(token).origin`, so a value can't inject a CSP directive or source. Returns the origin list
 * ([] when absent or empty); throws a GtError (GT_BAD_PROGRAM) naming the first bad token.
 */
export function parseNet(value) {
  if (value === null || value === undefined) return [];
  const tokens = String(value).split(/[\t\n\f\r ]+/).filter(Boolean);
  if (tokens.length > NET_MAX) {
    throw gtError('GT_BAD_PROGRAM', "Couldn't read the net attribute", `net lists ${tokens.length} origins; at most ${NET_MAX} are allowed.`,
      `list at most ${NET_MAX} origins in net.`);
  }
  for (const token of tokens) {
    let ok = false;
    try {
      const u = new URL(token);
      ok = NET_ORIGIN.test(token) && u.origin === token && Number(u.port || 1) <= 65535;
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

// ---- play.html ----------------------------------------------------------------------------------

// Path text a server may read differently from the URL parser: an encoded slash or backslash, a
// double encoding (%25…, decoded twice), and ";" (path parameters: Tomcat and Jetty read "..;/" as "../").
const UNSAFE_PATH = /%2f|%5c|%25|;/i;

/**
 * play.html's allowlist from its <meta name="nitrocade-allow"> value: space-separated http(s) origins,
 * each optionally followed by a path prefix that ends in "/". Absent or empty: the page's own origin.
 * Returns {entries: [{origin, prefix}], bad}: bad names the first malformed entry, and then entries is
 * empty, so nothing runs (fail closed).
 */
export function parseAllow(value, pageUrl) {
  const tokens = String(value ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
  if (!tokens.length) return { entries: [{ origin: new URL(pageUrl).origin, prefix: '/' }], bad: null };
  const entries = [];
  for (const token of tokens) {
    let entry = null;
    try {
      const u = new URL(token);
      const origin = `${u.protocol}//${u.host}`;
      const prefix = token.slice(origin.length) || '/';
      if ((u.protocol === 'http:' || u.protocol === 'https:') && NET_ORIGIN.test(origin) && u.origin === origin && !u.username && !u.password
        && !u.search && !u.hash && !token.includes('?') && !token.includes('#') && prefix.startsWith('/') && prefix.endsWith('/')
        && u.pathname === prefix && !UNSAFE_PATH.test(prefix)) {
        entry = { origin, prefix };
      }
    } catch {
      entry = null;
    }
    if (!entry) return { entries: [], bad: token.slice(0, 80) };
    entries.push(entry);
  }
  return { entries, bad: null };
}

/**
 * True when url is on the allowlist: http(s), no user or password, an exact origin match, the path
 * under the entry's prefix after dot segments resolve, and nothing in UNSAFE_PATH in the path
 * (a server that decodes %2F would walk out of the prefix).
 */
export function allowedBy(policy, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || UNSAFE_PATH.test(u.pathname)) return false;
  return policy.entries.some((e) => e.origin === u.origin && u.pathname.startsWith(e.prefix));
}

/**
 * play.html's src check: resolveSrc's rules, then the allowlist. Returns the absolute URL; throws
 * GT_BLOCKED_SRC with the mockup's copy ("Won't run plasma.wasm from evil.example").
 */
export function checkPlaySrc(src, base, policy) {
  const href = resolveSrc(src, base);
  if (!allowedBy(policy, href)) {
    const u = new URL(href);
    throw gtError('GT_BLOCKED_SRC', `Won't run ${fileName(href)} from ${u.host}`,
      policy.bad ? `play.html's allowlist has an entry it can't read ("${policy.bad}"), so it runs nothing.` : 'play.html only runs games from this site.',
      policy.bad ? 'ask the site owner to fix the allowlist: origins, each with an optional path ending in /.' : 'ask the site owner to add it to the allowlist.');
  }
  return href;
}

// ---- delivery -----------------------------------------------------------------------------------

/**
 * The entry's base URL with its version pinned: a path segment `<pkg>@<anything>` (a range such as
 * @1, a tag, or an exact version) becomes `<pkg>@<version>`, so the chunks, workers, and sandbox.html
 * of one page all come from the version baked into the entry. Only the first such segment; a URL
 * without one (self-hosted) is returned unchanged.
 */
export function exactBase(base, version, pkg = 'nitrocade') {
  const u = new URL(base);
  const segs = u.pathname.split('/');
  const at = segs.findIndex((s) => s.startsWith(`${pkg}@`) || s.toLowerCase().startsWith(`${pkg}%40`));
  if (at < 0) return u.href;
  segs[at] = `${pkg}@${version}`;
  u.pathname = segs.join('/');
  return u.href;
}
