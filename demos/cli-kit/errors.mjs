// Exit codes, CliError, and error text / --json envelope for every cli-kit CLI.
// In the app: the one place error shape lives, so text and --json never drift.
// Used by: args.mjs (runCli), consumers' CLI layers, errors.test.mjs.

export const EXIT = Object.freeze({ ok: 0, refused: 1, usage: 2, busy: 75, interrupted: 130 });

// A failure the user can act on: why it happened and how to fix it.
export class CliError extends Error {
  constructor(message, { code = "error", why, fix, exit = EXIT.refused } = {}) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.why = why;
    this.fix = fix;
    this.exit = exit;
  }
}

// text: "name: message\n  why: …\n  fix: …"; json: {ok:false,error:{code,message,why,fix}} on one line.
export function formatError(err, { json = false, name } = {}) {
  const message = err?.message ?? String(err);
  const code = err?.code && typeof err.code === "string" ? err.code : "error";
  const why = err?.why;
  const fix = err?.fix;
  if (json) return JSON.stringify({ ok: false, error: { code, message, why, fix } });
  let s = name ? `${name}: ${message}` : message;
  if (why) s += `\n  why: ${why}`;
  if (fix) s += `\n  fix: ${fix}`;
  return s;
}
