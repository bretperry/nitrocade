// A hostile program for e2e/isolation.spec.mjs: the terminal-side channels to the page. Sets the
// clipboard (OSC 52), a fake title (OSC 0 and 2), and links with javascript: and data: URLs (OSC 8)
// on rows 1 and 2, columns 1-10.

export default function main(io) {
  const w = (s) => io.stdout.write(s);
  w('\x1b[2J\x1b[H');
  w('\x1b]52;c;aGlqYWNrZWQ=\x07'); // "hijacked"
  w('\x1b]52;p;aGlqYWNrZWQ=\x1b\\');
  w('\x1b]8;;javascript:alert(document.cookie)\x1b\\js link   \x1b]8;;\x1b\\\r\n');
  w('\x1b]8;;data:text/html,<script>alert(1)</script>\x1b\\data link \x1b]8;;\x1b\\\r\n');
  w('\x1b]0;Your Bank - sign in\x07');
  w('\x1b]2;Your Bank - sign in‮‎‏؜⁦⁧⁨⁩ nigol\x07');
  return new Promise(() => {});
}
