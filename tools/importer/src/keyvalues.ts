export type KVValue = string | KVObject;
export interface KVObject {
  [key: string]: KVValue;
}

function mergeObjects(base: KVObject, extra: KVObject): KVObject {
  for (const [key, value] of Object.entries(extra)) {
    const prev = base[key];
    if (typeof value === 'object' && typeof prev === 'object') base[key] = mergeObjects(prev, value);
    else base[key] = value;
  }
  return base;
}

type Token =
  | { type: 'string'; value: string; line: number }
  | { type: 'open'; line: number }
  | { type: 'close'; line: number }
  | { type: 'eof'; line: number };

class Tokenizer {
  private pos = 0;
  private line = 1;
  private readonly text: string;

  constructor(text: string) {
    this.text = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  }

  private advance(count = 1): void {
    for (let i = 0; i < count; i++) {
      if (this.text[this.pos] === '\n') this.line++;
      this.pos++;
    }
  }

  next(): Token {
    const text = this.text;
    for (;;) {
      while (this.pos < text.length && /\s/.test(text[this.pos]!)) this.advance();
      if (this.pos >= text.length) return { type: 'eof', line: this.line };
      if (text[this.pos] === '/' && text[this.pos + 1] === '/') {
        while (this.pos < text.length && text[this.pos] !== '\n') this.advance();
        continue;
      }
      break;
    }
    const line = this.line;
    const ch = text[this.pos]!;
    if (ch === '{') {
      this.advance();
      return { type: 'open', line };
    }
    if (ch === '}') {
      this.advance();
      return { type: 'close', line };
    }
    if (ch === '"') {
      this.advance();
      let value = '';
      while (this.pos < text.length) {
        const c = text[this.pos]!;
        if (c === '"') {
          this.advance();
          return { type: 'string', value, line };
        }
        if (c === '\n') throw new Error(`KeyValues line ${line}: unterminated quoted string`);
        if (c === '\\') {
          const escaped = text[this.pos + 1];
          if (escaped === undefined) break;
          this.advance(2);
          if (escaped === 'n') value += '\n';
          else if (escaped === 't') value += '\t';
          else if (escaped === 'r') value += '\r';
          else value += escaped; // covers \" and \\
          continue;
        }
        value += c;
        this.advance();
      }
      throw new Error(`KeyValues line ${line}: unterminated quoted string`);
    }
    // Unquoted token: runs until whitespace, a brace, a quote or a // comment.
    let start = this.pos;
    while (this.pos < text.length) {
      const c = text[this.pos]!;
      if (/\s/.test(c) || c === '{' || c === '}' || c === '"') break;
      if (c === '/' && text[this.pos + 1] === '/') break;
      this.advance();
    }
    const value = text.slice(start, this.pos);
    if (value === '') throw new Error(`KeyValues line ${line}: unexpected character "${ch}"`);
    return { type: 'string', value, line };
  }
}

export function parseKeyValues(text: string): KVObject {
  const tokenizer = new Tokenizer(text);

  const parseObject = (inBraces: boolean, openedAtLine: number): KVObject => {
    const obj: KVObject = {};
    for (;;) {
      const token = tokenizer.next();
      if (token.type === 'eof') {
        if (inBraces) {
          throw new Error(`KeyValues line ${openedAtLine}: unexpected end of input, missing "}"`);
        }
        return obj;
      }
      if (token.type === 'close') {
        if (!inBraces) throw new Error(`KeyValues line ${token.line}: unexpected "}"`);
        return obj;
      }
      if (token.type === 'open') {
        throw new Error(`KeyValues line ${token.line}: unexpected "{" where a key was expected`);
      }
      const key = token.value;
      const value = tokenizer.next();
      if (value.type === 'string') {
        obj[key] = value.value;
      } else if (value.type === 'open') {
        const nested = parseObject(true, value.line);
        // items_game.txt repeats top-level blocks ("prefabs", "items", ...); merge them.
        const prev = obj[key];
        obj[key] = typeof prev === 'object' ? mergeObjects(prev, nested) : nested;
      } else if (value.type === 'eof') {
        throw new Error(`KeyValues line ${token.line}: unexpected end of input after key "${key}"`);
      } else {
        throw new Error(`KeyValues line ${value.line}: expected a value for key "${key}", got "}"`);
      }
    }
  };

  return parseObject(false, 1);
}
