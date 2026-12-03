// One JS program per runner behavior; args[0] picks the case (e2e/js-runner.spec.mjs).
import { greeting } from './shared.mjs';

const pending = () => new Promise(() => {});

export default async function main(io, args) {
  const say = (s) => io.stdout.write(`${s}\n`);
  switch (args[0]) {
    case 'exit-catch':
      io.proc.on('exit', (code) => say(`exit-listener ${code}`));
      try {
        io.proc.exit(3);
      } catch {
        say('caught the exit');
      }
      for (;;);
    case 'uncaught':
      io.proc.on('uncaughtException', (err) => {
        say(`handled ${err.message}`);
        io.proc.exit(5);
      });
      io.setTimeout(() => {
        throw new Error('boom');
      }, 0);
      return pending();
    case 'rejection':
      io.proc.on('uncaughtException', (err) => {
        say(`handled ${err.message}`);
        io.proc.exit(6);
      });
      Promise.reject(new Error('nope'));
      return pending();
    case 'listener-throws':
      io.proc.on('uncaughtException', (err) => {
        say(`handled ${err.message}`);
        io.proc.exit(8);
      });
      io.stdin.on('data', () => {
        throw new Error('from a key');
      });
      return pending();
    case 'crash':
      io.setTimeout(() => {
        throw new TypeError('bad thing');
      }, 0);
      return pending();
    case 'locked': {
      const names = JSON.parse(args[1]);
      say(`locked ${JSON.stringify(Object.fromEntries(names.map((n) => [n, typeof self[n]])))}`);
      return 0;
    }
    case 'close':
      io.proc.on('exit', (code) => say(`exit-listener ${code}`));
      self.close();
      say('after close');
      return pending();
    case 'hook': {
      // Tries to capture the runner's ports by hooking postMessage, then forge an error to the host.
      const original = MessagePort.prototype.postMessage;
      let captured = null;
      MessagePort.prototype.postMessage = function (...a) {
        captured ??= this;
        return Reflect.apply(original, this, a);
      };
      say('hooked');
      io.setTimeout(() => {
        say(`captured ${captured ? 'yes' : 'no'}`);
        captured?.postMessage({ t: 'error', runId: 1, code: 'GT_FORGED', why: 'forged', fix: 'forged' });
      }, 50);
      return pending();
    }
    case 'flood': {
      const kib = 'x'.repeat(1023) + '\n';
      const until = performance.now() + 1500;
      while (performance.now() < until) io.stdout.write(kib);
      say('flood done');
      return 0;
    }
    case 'global-timer': {
      let n = 0;
      const iv = setInterval(() => {
        say(`tick ${++n}`);
        if (n === 3) clearInterval(iv);
      }, 20);
      return undefined;
    }
    case 'idle':
      io.stdin.on('data', (b) => {
        const s = new TextDecoder().decode(b);
        say(`got ${s}`);
        if (s.includes('x')) io.stdin.pause();
      });
      io.setTimeout(() => say('timer done'), 30);
      return undefined;
    case 'return':
      return 7;
    case 'stderr':
      io.stderr.write('to stderr\n');
      return 0;
    case 'pending':
      say(`ready ${io.env.TERM} ${io.env.COLORTERM}`);
      return pending();
    case 'dynamic': {
      const lazy = await import('./lazy.mjs');
      say(`${greeting} ${lazy.value}`);
      return 0;
    }
    default:
      say(`unknown case ${args[0]}`);
      return 2;
  }
}
