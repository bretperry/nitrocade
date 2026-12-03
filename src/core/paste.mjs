// Paste encoder: clipboard text in, the bytes a program reads out. ESC is stripped (it would let pasted text
// close the bracket or inject escape sequences) and the size is capped. Pure: the cap is passed in by the host
// (src/knobs.mjs PASTE_MAX), because core imports nothing outside core.

const START = "\x1b[200~";
const END = "\x1b[201~";

function utf8Length(cp) {
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/**
 * @param {string} text clipboard text
 * @param {{bracketed: boolean, max: number}} opts bracketed: the program enabled mode 2004; max: byte cap (UTF-8)
 * @returns {{data: string, truncated: boolean}} data is what to send; truncated means the cap cut it
 */
export function encodePaste(text, { bracketed, max }) {
  if (!Number.isFinite(max) || max < 0) throw new TypeError("encodePaste: max must be a byte count (PASTE_MAX)");
  let body = "";
  let bytes = 0;
  let truncated = false;
  const src = String(text);
  for (let i = 0; i < src.length; ) {
    const cp = src.codePointAt(i);
    i += cp > 0xffff ? 2 : 1;
    if (cp === 0x1b) continue;
    let ch = String.fromCodePoint(cp);
    if (!bracketed) {
      // Outside brackets a newline is Enter: CRLF, CR and LF all become one CR.
      if (cp === 0x0d) {
        if (src.charCodeAt(i) === 0x0a) i++;
      } else if (cp === 0x0a) ch = "\r";
    }
    const n = utf8Length(cp);
    if (bytes + n > max) {
      truncated = true;
      break;
    }
    bytes += n;
    body += ch;
  }
  if (!body) return { data: "", truncated };
  return { data: bracketed ? START + body + END : body, truncated };
}
