// Drops comments and indentation from JavaScript source, keeping every token and every line break
// (so automatic semicolon insertion reads the same). Strings, template literals, and regex literals are
// copied as they are. Not a minifier: no renaming, no spaces removed between tokens. It is checked
// against acorn's token stream in scripts/build.test.mjs, so a lexer mistake fails the build's tests.

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const REGEX_AFTER_CHAR = '(,=:[!&|?{};+-*%<>~^';
const WORD = /[A-Za-z0-9_$]/;

export function strip(text) {
  const n = text.length;
  const stack = []; // brace depths of the code around each open `${`
  let depth = 0;
  let out = '';
  let i = 0;
  let prev = ''; // the last significant character written
  let word = ''; // the identifier or keyword that ended at prev, if any

  const template = () => {
    // Inside a template literal, from just after "`" or "}" of a `${…}`; ends at the closing "`" or the next "${".
    while (i < n) {
      const c = text[i];
      if (c === '\\') {
        out += text.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        out += c;
        i++;
        prev = '`';
        word = '';
        return;
      } else if (c === '$' && text[i + 1] === '{') {
        out += '${';
        i += 2;
        stack.push(depth);
        depth = 0;
        prev = '{';
        word = '';
        return;
      } else {
        out += c;
        i++;
      }
    }
  };

  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || (c === '/' && (d === '/' || d === '*'))) {
      // a run of whitespace and comments: one newline if it holds any, else one space
      let newline = false;
      while (i < n) {
        const a = text[i];
        if (a === '\n') {
          newline = true;
          i++;
        } else if (a === ' ' || a === '\t' || a === '\r') i++;
        else if (a === '/' && text[i + 1] === '/') {
          while (i < n && text[i] !== '\n') i++;
        } else if (a === '/' && text[i + 1] === '*') {
          const end = text.indexOf('*/', i + 2);
          if (end < 0) throw new Error('unterminated comment');
          if (text.slice(i, end).includes('\n')) newline = true;
          i = end + 2;
        } else break;
      }
      if (out === '' || out.endsWith('\n')) continue;
      out += newline ? '\n' : ' ';
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      prev = c;
      word = '';
      continue;
    }
    if (c === '`') {
      out += c;
      i++;
      template();
      continue;
    }
    if (c === '/') {
      const division = prev === ')' || prev === ']' || prev === '}' || prev === '"' || prev === "'" || prev === '`'
        || ((WORD.test(prev) || prev === '.') && !REGEX_AFTER_WORD.has(word))
        || ((prev === '+' || prev === '-') && out.at(-2) === prev);
      if (prev === '' || (!division && (REGEX_AFTER_CHAR.includes(prev) || REGEX_AFTER_WORD.has(word)))) {
        let j = i + 1;
        let cls = false;
        while (j < n) {
          const a = text[j];
          if (a === '\\') j += 2;
          else if (a === '[') {
            cls = true;
            j++;
          } else if (a === ']') {
            cls = false;
            j++;
          } else if (a === '/' && !cls) break;
          else j++;
        }
        j++;
        while (j < n && /[a-z]/.test(text[j])) j++;
        out += text.slice(i, j);
        i = j;
        prev = ')'; // after a regex literal, "/" divides
        word = '';
        continue;
      }
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (depth === 0 && stack.length) {
        depth = stack.pop();
        out += c;
        i++;
        template();
        continue;
      }
      depth--;
    }
    if (WORD.test(c)) {
      let j = i;
      while (j < n && WORD.test(text[j])) j++;
      word = text.slice(i, j);
      out += word;
      i = j;
      prev = word.at(-1);
      continue;
    }
    out += c;
    i++;
    prev = c;
    word = '';
  }
  return out.replace(/\n$/, '') + '\n';
}
