// A program for the host specs: logs every stdin chunk (escaped) and publishes the log as its OSC 2
// title, so a spec reads what the program received through the element's gt-title event.
// args: --kitty (flags 11), --mouse (1000 + SGR), --focus (1004), --paste (2004), --flood (OSC 2 + BEL loop),
//       --draw (some text), q quits (exit 0).

const esc = (s) => s.replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

export default function main(io, args) {
  const { stdin, stdout } = io;
  const has = (a) => args.includes(a);
  stdin.setRawMode(true);
  stdout.write('\x1b[?1049h\x1b[2J\x1b[H');
  if (has('--kitty')) stdout.write('\x1b[>11u');
  if (has('--mouse')) stdout.write('\x1b[?1000h\x1b[?1006h');
  if (has('--focus')) stdout.write('\x1b[?1004h');
  if (has('--paste')) stdout.write('\x1b[?2004h');
  stdout.write('keylog ready\r\n');
  const log = [];
  const dec = new TextDecoder();
  const publish = () => stdout.write(`\x1b]2;${log.join('|').slice(-3000)}\x07`);
  stdin.on('data', (b) => {
    const s = dec.decode(b);
    if (s === 'q') {
      stdout.write('\x1b[?1049l');
      io.proc.exit(0);
    }
    log.push(esc(s));
    stdout.write(`\r\n${esc(s)}`);
    publish();
  });
  stdin.resume();
  if (has('--flood')) {
    let i = 0;
    const loop = () => {
      for (let k = 0; k < 20; k++) stdout.write(`\x1b]2;flood ${i++}\x07\x07`);
      io.setTimeout(loop, 0);
    };
    loop();
  }
  return new Promise(() => {});
}
