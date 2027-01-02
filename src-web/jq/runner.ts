/**
 * jq playground runner: filter lexer/parser/evaluator plus the
 * `runJq` entry point consumed by the web UI.
 *
 * This is the TypeScript baseline engine that the Blood port in
 * `jq_blood/` mirrors 1:1 (see `jq_blood/runner.blood` for the streaming
 * CLI variant). Semantics kept in lock-step with the Blood port:
 * safety caps (`max_steps=400000`, `max_outputs=5000`, depth 200),
 * truncation reported via `truncated`/`exitCode 5`, parse errors exit 4,
 * syntax errors exit 3, runtime errors exit 5.
 */

import type { JqOptions, JqRunResult, JqValue } from './types';

export type { JqOptions, JqRunResult, JqValue } from './types';
export { DEFAULT_JQ_OPTIONS } from './types';

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

type JqErrorKind = 'runtime' | 'syntax' | 'parse' | 'halt' | 'break';

class JqError extends Error {
  readonly kind: JqErrorKind;
  readonly val: JqValue;
  readonly exitCode: number;
  readonly label: string;

  constructor(kind: JqErrorKind, msg: string, val: JqValue, exitCode: number, label = '') {
    super(msg);
    this.kind = kind;
    this.val = val;
    this.exitCode = exitCode;
    this.label = label;
  }
}

function errRuntime(msg: string): JqError {
  return new JqError('runtime', msg, msg, 5);
}

function errRuntimeVal(val: JqValue): JqError {
  return new JqError('runtime', valToErrStr(val), val, 5);
}

function errSyntax(msg: string, line: number, col: number): JqError {
  return new JqError('syntax', `jq: error: ${msg} (line ${line}, col ${col})`, null, 3);
}

function errParse(msg: string): JqError {
  return new JqError('parse', `jq: parse error: ${msg}`, null, 4);
}

function errHalt(msg: string, code: number): JqError {
  return new JqError('halt', msg, null, code);
}

function errBreak(label: string): JqError {
  return new JqError('break', `break $${label}`, null, 5, label);
}

function valToErrStr(v: JqValue): string {
  return typeof v === 'string' ? v : formatCompact(v, false, false);
}

/* ------------------------------------------------------------------ */
/* Values                                                              */
/* ------------------------------------------------------------------ */

function isObj(v: JqValue): v is { [key: string]: JqValue } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function jqType(v: JqValue): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v; // boolean | number | string | object
}

function truthy(v: JqValue): boolean {
  return v !== null && v !== false;
}

function cloneValue(v: JqValue): JqValue {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const out = new Array<JqValue>(v.length);
    for (let i = 0; i < v.length; i++) out[i] = cloneValue(v[i] as JqValue);
    return out;
  }
  const out: { [key: string]: JqValue } = {};
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as string;
    out[k] = cloneValue(v[k] as JqValue);
  }
  return out;
}

function valuesEqual(a: JqValue, b: JqValue): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!valuesEqual(a[i] as JqValue, b[i] as JqValue)) return false;
    }
    return true;
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && valuesEqual(a[k] as JqValue, b[k] as JqValue))
    );
  }
  return false;
}

function typeRank(v: JqValue): number {
  if (v === null) return 0;
  if (v === false) return 1;
  if (v === true) return 2;
  if (typeof v === 'number') return 3;
  if (typeof v === 'string') return 4;
  if (Array.isArray(v)) return 5;
  return 6;
}

function compareValues(a: JqValue, b: JqValue): number {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = compareValues(a[i] as JqValue, b[i] as JqValue);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    const c = compareValues(ka, kb);
    if (c !== 0) return c;
    for (const k of ka) {
      const cv = compareValues(a[k] as JqValue, b[k] as JqValue);
      if (cv !== 0) return cv;
    }
  }
  return 0;
}

function containsDeep(container: JqValue, item: JqValue): boolean {
  if (typeof container === 'string' && typeof item === 'string') return container.includes(item);
  if (Array.isArray(container) && Array.isArray(item)) {
    return item.every((it) => container.some((c) => containsDeep(c, it)));
  }
  if (isObj(container) && isObj(item)) {
    return Object.keys(item).every(
      (k) => Object.prototype.hasOwnProperty.call(container, k) && containsDeep(container[k] as JqValue, item[k] as JqValue),
    );
  }
  return valuesEqual(container, item);
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

function formatNumber(n: number): string {
  if (Number.isNaN(n) || !Number.isFinite(n)) return 'null';
  if (Object.is(n, -0)) return '0';
  return String(n);
}

function codepointLength(s: string, end = s.length): number {
  let count = 0;
  for (let i = 0; i < end; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < end) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

function escapeStringContent(s: string, asciiOnly: boolean): string {
  let out = '';
  let last = 0;
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    let esc: string | null = null;
    let step = 1;
    if (c === 34) esc = '\\"';
    else if (c === 92) esc = '\\\\';
    else if (c === 10) esc = '\\n';
    else if (c === 13) esc = '\\r';
    else if (c === 9) esc = '\\t';
    else if (c === 8) esc = '\\b';
    else if (c === 12) esc = '\\f';
    else if (c < 0x20) esc = `\\u${c.toString(16).padStart(4, '0')}`;
    else if (asciiOnly && c > 0x7e) {
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          esc = `\\u${c.toString(16).padStart(4, '0')}\\u${lo.toString(16).padStart(4, '0')}`;
          step = 2;
        } else {
          esc = `\\u${c.toString(16).padStart(4, '0')}`;
        }
      } else {
        esc = `\\u${c.toString(16).padStart(4, '0')}`;
      }
    }
    if (esc !== null) {
      if (i > last) out += s.slice(last, i);
      out += esc;
      if (step === 2) i++;
      last = i + 1;
    }
  }
  return last === 0 ? s : out + s.slice(last);
}

function formatCompact(v: JqValue, sortKeys: boolean, asciiOnly: boolean): string {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'string') return `"${escapeStringContent(v, asciiOnly)}"`;
  if (Array.isArray(v)) return `[${v.map((x) => formatCompact(x, sortKeys, asciiOnly)).join(',')}]`;
  const keys = sortKeys ? Object.keys(v).sort() : Object.keys(v);
  return `{${keys.map((k) => `"${escapeStringContent(k, asciiOnly)}":${formatCompact(v[k] as JqValue, sortKeys, asciiOnly)}`).join(',')}}`;
}

function formatPretty(v: JqValue, indentStr: string, sortKeys: boolean, asciiOnly: boolean, depth: number): string {
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    const inner = indentStr.repeat(depth + 1);
    const outer = indentStr.repeat(depth);
    const items = v.map((x) => inner + formatPretty(x, indentStr, sortKeys, asciiOnly, depth + 1));
    return `[\n${items.join(',\n')}\n${outer}]`;
  }
  if (isObj(v)) {
    const keys = sortKeys ? Object.keys(v).sort() : Object.keys(v);
    if (keys.length === 0) return '{}';
    const inner = indentStr.repeat(depth + 1);
    const outer = indentStr.repeat(depth);
    const items = keys.map(
      (k) => `${inner}"${escapeStringContent(k, asciiOnly)}": ${formatPretty(v[k] as JqValue, indentStr, sortKeys, asciiOnly, depth + 1)}`,
    );
    return `{\n${items.join(',\n')}\n${outer}}`;
  }
  return formatCompact(v, sortKeys, asciiOnly);
}

function indentFor(opts: JqOptions): string {
  if (opts.compact) return '';
  return opts.tabIndent ? '\t' : ' '.repeat(opts.indent);
}

function formatValue(v: JqValue, opts: JqOptions): string {
  if ((opts.rawOutput || opts.joinOutput) && typeof v === 'string') {
    return opts.asciiOutput ? escapeStringContent(v, true) : v;
  }
  if (opts.compact) return formatCompact(v, opts.sortKeys, opts.asciiOutput);
  return formatPretty(v, indentFor(opts), opts.sortKeys, opts.asciiOutput, 0);
}

function toDisplayString(v: JqValue): string {
  return typeof v === 'string' ? v : formatCompact(v, false, false);
}

/* ------------------------------------------------------------------ */
/* JSON text parsing (stream of values)                                */
/* ------------------------------------------------------------------ */

class JsonTextParser {
  private pos = 0;

  constructor(private readonly src: string) {}

  parseStream(): JqValue[] {
    const out: JqValue[] = [];
    for (;;) {
      this.skipWs();
      if (this.pos >= this.src.length) return out;
      out.push(this.parseValue(0));
    }
  }

  private skipWs(): void {
    while (this.pos < this.src.length) {
      const c = this.src[this.pos] as string;
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') this.pos++;
      else break;
    }
  }

  private parseValue(depth: number): JqValue {
    if (depth > 512) throw errParse('JSON nesting depth exceeded');
    this.skipWs();
    if (this.pos >= this.src.length) throw errParse('Unexpected end of JSON input');
    const c = this.src[this.pos] as string;
    if (c === '{') return this.parseObject(depth);
    if (c === '[') return this.parseArray(depth);
    if (c === '"') return this.parseString();
    if (c === 't') return this.parseLit('true', true);
    if (c === 'f') return this.parseLit('false', false);
    if (c === 'n') return this.parseLit('null', null);
    if (c === '-' || (c >= '0' && c <= '9')) return this.parseNumber();
    throw errParse(`Unexpected character at position ${this.pos}`);
  }

  private parseLit(lit: string, val: JqValue): JqValue {
    if (!this.src.startsWith(lit, this.pos)) throw errParse('Invalid literal');
    this.pos += lit.length;
    return val;
  }

  private parseObject(depth: number): JqValue {
    this.pos++; // {
    const out: { [key: string]: JqValue } = {};
    this.skipWs();
    if (this.src[this.pos] === '}') {
      this.pos++;
      return out;
    }
    for (;;) {
      this.skipWs();
      if (this.src[this.pos] !== '"') throw errParse('Expected string key in object');
      const key = this.parseString();
      this.skipWs();
      if (this.src[this.pos] !== ':') throw errParse("Expected ':' after object key");
      this.pos++;
      out[key] = this.parseValue(depth + 1);
      this.skipWs();
      const c = this.src[this.pos];
      if (c === ',') {
        this.pos++;
      } else if (c === '}') {
        this.pos++;
        return out;
      } else {
        throw errParse("Expected ',' or '}' in object");
      }
    }
  }

  private parseArray(depth: number): JqValue {
    this.pos++; // [
    const out: JqValue[] = [];
    this.skipWs();
    if (this.src[this.pos] === ']') {
      this.pos++;
      return out;
    }
    for (;;) {
      out.push(this.parseValue(depth + 1));
      this.skipWs();
      const c = this.src[this.pos];
      if (c === ',') {
        this.pos++;
      } else if (c === ']') {
        this.pos++;
        return out;
      } else {
        throw errParse("Expected ',' or ']' in array");
      }
    }
  }

  private parseString(): string {
    // this.src[this.pos] === '"'
    this.pos++;
    let out = '';
    for (;;) {
      if (this.pos >= this.src.length) throw errParse('Unfinished string');
      const c = this.src[this.pos] as string;
      if (c === '"') {
        this.pos++;
        return out;
      }
      if (c === '\\') {
        this.pos++;
        const e = this.src[this.pos];
        this.pos++;
        switch (e) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            const u1 = this.readHex4();
            if (u1 >= 0xd800 && u1 <= 0xdbff && this.src[this.pos] === '\\' && this.src[this.pos + 1] === 'u') {
              const saved = this.pos;
              this.pos += 2;
              const u2 = this.readHex4();
              if (u2 >= 0xdc00 && u2 <= 0xdfff) {
                out += String.fromCodePoint(0x10000 + ((u1 - 0xd800) << 10) + (u2 - 0xdc00));
              } else {
                this.pos = saved;
                out += String.fromCharCode(u1);
              }
            } else {
              out += String.fromCharCode(u1);
            }
            break;
          }
          default:
            throw errParse('Invalid escape sequence');
        }
        continue;
      }
      if (c.charCodeAt(0) < 0x20) throw errParse('Unescaped control character in string');
      out += c;
      this.pos++;
    }
  }

  private readHex4(): number {
    let acc = 0;
    for (let i = 0; i < 4; i++) {
      const ch = this.src[this.pos];
      const d = ch === undefined ? -1 : parseInt(ch, 16);
      if (Number.isNaN(d)) throw errParse('Invalid unicode escape');
      acc = (acc << 4) | d;
      this.pos++;
    }
    return acc;
  }

  private parseNumber(): number {
    const start = this.pos;
    if (this.src[this.pos] === '-') this.pos++;
    const first = this.src[this.pos];
    if (first === '0') {
      this.pos++;
      const nx = this.src[this.pos];
      if (nx !== undefined && nx >= '0' && nx <= '9') throw errParse('Leading zero in number');
    } else if (first !== undefined && first >= '1' && first <= '9') {
      while (this.pos < this.src.length) {
        const c = this.src[this.pos] as string;
        if (c >= '0' && c <= '9') this.pos++;
        else break;
      }
    } else {
      throw errParse('Invalid number');
    }
    if (this.src[this.pos] === '.') {
      this.pos++;
      const fracStart = this.pos;
      while (this.pos < this.src.length) {
        const c = this.src[this.pos] as string;
        if (c >= '0' && c <= '9') this.pos++;
        else break;
      }
      if (this.pos === fracStart) throw errParse('Invalid fractional number');
    }
    const e = this.src[this.pos];
    if (e === 'e' || e === 'E') {
      this.pos++;
      const s2 = this.src[this.pos];
      if (s2 === '+' || s2 === '-') this.pos++;
      const expStart = this.pos;
      while (this.pos < this.src.length) {
        const c = this.src[this.pos] as string;
        if (c >= '0' && c <= '9') this.pos++;
        else break;
      }
      if (this.pos === expStart) throw errParse('Invalid exponent in number');
    }
    return Number(this.src.slice(start, this.pos));
  }
}

export function parseJsonStream(input: string): JqValue[] {
  return new JsonTextParser(input).parseStream();
}

/* ------------------------------------------------------------------ */
/* Filter lexer                                                        */
/* ------------------------------------------------------------------ */

type StringPart = { text: string } | { expr: string };

type TokenKind =
  | 'ident' | 'keyword' | 'number' | 'string' | 'var' | 'format'
  | 'dot' | 'dotdot' | 'pipe' | 'comma' | 'colon' | 'semicolon'
  | 'question' | 'lparen' | 'rparen' | 'lbracket' | 'rbracket'
  | 'lbrace' | 'rbrace' | 'op' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  line: number;
  col: number;
  parts?: StringPart[];
}

const KEYWORDS = new Set([
  'def', 'as', 'if', 'then', 'elif', 'else', 'end', 'try', 'catch',
  'reduce', 'foreach', 'label', 'break', 'import', 'include', 'module',
]);

const SINGLE: Record<string, TokenKind> = {
  '|': 'pipe', ',': 'comma', ':': 'colon', ';': 'semicolon', '?': 'question',
  '(': 'lparen', ')': 'rparen', '[': 'lbracket', ']': 'rbracket',
  '{': 'lbrace', '}': 'rbrace',
};

const OPS3 = ['//='];
const OPS2 = ['//', '==', '!=', '>=', '<=', '|=', '+=', '-=', '*=', '/=', '%='];

function isIdentStart(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
}
function isIdentPart(c: string): boolean {
  return isIdentStart(c) || (c >= '0' && c <= '9');
}

class Lexer {
  private pos = 0;
  private line = 1;
  private col = 1;

  constructor(private readonly src: string) {}

  private peek(off = 0): string {
    return this.src[this.pos + off] ?? '';
  }

  private advance(): string {
    const c = this.peek();
    if (c === '\n') {
      this.line++;
      this.col = 1;
    } else {
      this.col++;
    }
    this.pos++;
    return c;
  }

  private err(msg: string, line = this.line, col = this.col): JqError {
    return errSyntax(msg, line, col);
  }

  tokenize(): Token[] {
    const out: Token[] = [];
    for (;;) {
      this.skipWsAndComments();
      const line = this.line;
      const col = this.col;
      const c = this.peek();
      if (c === '') {
        out.push({ kind: 'eof', value: '', line, col });
        return out;
      }
      if (c === '"') {
        out.push(this.readString(line, col));
        continue;
      }
      if (c === '@') {
        this.advance();
        let name = '';
        while (isIdentPart(this.peek())) name += this.advance();
        if (name === '') throw this.err('Expected format name after @', line, col);
        out.push({ kind: 'format', value: name, line, col });
        continue;
      }
      if (c === '$') {
        this.advance();
        let name = '';
        while (isIdentPart(this.peek())) name += this.advance();
        out.push({ kind: 'var', value: name, line, col });
        continue;
      }
      if (c === '.') {
        this.advance();
        if (this.peek() === '.') {
          this.advance();
          out.push({ kind: 'dotdot', value: '..', line, col });
        } else {
          out.push({ kind: 'dot', value: '.', line, col });
        }
        continue;
      }
      if (isIdentStart(c)) {
        let word = '';
        while (isIdentPart(this.peek())) word += this.advance();
        out.push(KEYWORDS.has(word)
          ? { kind: 'keyword', value: word, line, col }
          : { kind: 'ident', value: word, line, col });
        continue;
      }
      if (c >= '0' && c <= '9') {
        out.push(this.readNumber(line, col));
        continue;
      }
      const three = this.src.slice(this.pos, this.pos + 3);
      const two = this.src.slice(this.pos, this.pos + 2);
      if (OPS3.includes(three)) {
        this.advance(); this.advance(); this.advance();
        out.push({ kind: 'op', value: three, line, col });
        continue;
      }
      if (OPS2.includes(two)) {
        this.advance(); this.advance();
        out.push({ kind: 'op', value: two, line, col });
        continue;
      }
      const single = SINGLE[c];
      if (single !== undefined) {
        this.advance();
        out.push({ kind: single, value: c, line, col });
        continue;
      }
      if ('+-*/%<>='.includes(c)) {
        this.advance();
        out.push({ kind: 'op', value: c, line, col });
        continue;
      }
      throw this.err(`Unexpected character '${c}'`, line, col);
    }
  }

  private skipWsAndComments(): void {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        this.advance();
      } else if (c === '#') {
        while (this.peek() !== '' && this.peek() !== '\n') this.advance();
      } else return;
    }
  }

  private readNumber(line: number, col: number): Token {
    let raw = '';
    while (this.peek() >= '0' && this.peek() <= '9') raw += this.advance();
    if (this.peek() === '.') {
      raw += this.advance();
      while (this.peek() >= '0' && this.peek() <= '9') raw += this.advance();
    }
    const e = this.peek();
    if (e === 'e' || e === 'E') {
      raw += this.advance();
      const s = this.peek();
      if (s === '+' || s === '-') raw += this.advance();
      while (this.peek() >= '0' && this.peek() <= '9') raw += this.advance();
    }
    return { kind: 'number', value: raw, line, col };
  }

  private readString(line: number, col: number): Token {
    this.advance(); // opening quote
    const parts: StringPart[] = [];
    let text = '';
    for (;;) {
      const c = this.peek();
      if (c === '') throw this.err('Unterminated string', line, col);
      if (c === '"') {
        this.advance();
        break;
      }
      if (c === '\\') {
        this.advance();
        const e = this.peek();
        if (e === '(') {
          this.advance();
          if (text !== '') {
            parts.push({ text });
            text = '';
          }
          parts.push({ expr: this.readInterpSource(line, col) });
          continue;
        }
        this.advance();
        switch (e) {
          case '"': text += '"'; break;
          case '\\': text += '\\'; break;
          case '/': text += '/'; break;
          case 'b': text += '\b'; break;
          case 'f': text += '\f'; break;
          case 'n': text += '\n'; break;
          case 'r': text += '\r'; break;
          case 't': text += '\t'; break;
          case 'u': text += String.fromCharCode(this.readHex4(line, col)); break;
          default: throw this.err(`Invalid escape '\\${e}'`, line, col);
        }
        continue;
      }
      if (c === '\n') throw this.err('Unterminated string', line, col);
      text += this.advance();
    }
    if (text !== '' || parts.length === 0) parts.push({ text });
    return { kind: 'string', value: '', line, col, parts };
  }

  private readInterpSource(line: number, col: number): string {
    let depth = 1;
    let src = '';
    for (;;) {
      const c = this.peek();
      if (c === '') throw this.err('Unterminated string interpolation', line, col);
      if (c === '"') {
        // copy nested string verbatim
        src += this.advance();
        for (;;) {
          const d = this.peek();
          if (d === '') throw this.err('Unterminated string interpolation', line, col);
          src += this.advance();
          if (d === '\\') {
            const e = this.peek();
            if (e !== '') src += this.advance();
          } else if (d === '"') break;
        }
        continue;
      }
      if (c === '(') depth++;
      if (c === ')') {
        depth--;
        if (depth === 0) {
          this.advance();
          return src;
        }
      }
      src += this.advance();
    }
  }

  private readHex4(line: number, col: number): number {
    let acc = 0;
    for (let i = 0; i < 4; i++) {
      const d = parseInt(this.peek(), 16);
      if (Number.isNaN(d)) throw this.err('Invalid unicode escape', line, col);
      acc = (acc << 4) | d;
      this.advance();
    }
    return acc;
  }
}

function tokenize(source: string): Token[] {
  return new Lexer(source).tokenize();
}

/* ------------------------------------------------------------------ */
/* AST + parser (precedence mirrors jq_blood/parser.blood:            */
/* pipe > def > comma > assign > // > or > and > compare > add > mul)  */
/* ------------------------------------------------------------------ */

type BinaryOp = 'alt' | 'or' | 'and' | 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'add' | 'sub' | 'mul' | 'div' | 'mod';
type AssignOp = 'set' | 'update' | 'addAssign' | 'subAssign' | 'mulAssign' | 'divAssign' | 'modAssign' | 'altAssign';

interface ObjEntryPair { keyNode: number; valueNode: number }
interface ObjEntryShort { shorthand: string }
type ObjEntry = ObjEntryPair | ObjEntryShort;

interface IfBranch { cond: number; thenNode: number }

type Pattern =
  | { kind: 'var'; name: string }
  | { kind: 'arr'; items: number[] }
  | { kind: 'obj'; entries: Array<{ key: string; patIdx: number }> };

type AstNode =
  | { kind: 'identity' }
  | { kind: 'recurseDesc' }
  | { kind: 'lit'; value: JqValue }
  | { kind: 'stringInterp'; parts: StringPart[] }
  | { kind: 'var'; name: string }
  | { kind: 'format'; name: string; template: number | null }
  | { kind: 'empty' }
  | { kind: 'field'; expr: number; name: string; optional: boolean }
  | { kind: 'index'; expr: number; index: number; optional: boolean }
  | { kind: 'slice'; expr: number; start: number | null; end: number | null; optional: boolean }
  | { kind: 'iterate'; expr: number; optional: boolean }
  | { kind: 'optional'; inner: number }
  | { kind: 'arr'; inner: number | null }
  | { kind: 'obj'; entries: ObjEntry[] }
  | { kind: 'pipe'; left: number; right: number }
  | { kind: 'comma'; left: number; right: number }
  | { kind: 'binary'; op: BinaryOp; left: number; right: number }
  | { kind: 'neg'; inner: number }
  | { kind: 'assign'; op: AssignOp; left: number; right: number }
  | { kind: 'call'; name: string; args: number[] }
  | { kind: 'as'; expr: number; patIdxs: number[]; body: number }
  | { kind: 'if'; branches: IfBranch[]; elseNode: number }
  | { kind: 'try'; body: number; catchNode: number | null }
  | { kind: 'reduce'; expr: number; patIdx: number; init: number; update: number }
  | { kind: 'foreach'; expr: number; patIdx: number; init: number; update: number; extract: number | null }
  | { kind: 'label'; name: string; body: number }
  | { kind: 'break'; name: string }
  | { kind: 'def'; name: string; params: string[]; body: number; rest: number };

interface Program {
  nodes: AstNode[];
  patterns: Pattern[];
  root: number;
}

const ASSIGN_OPS: Record<string, AssignOp> = {
  '=': 'set', '|=': 'update', '+=': 'addAssign', '-=': 'subAssign',
  '*=': 'mulAssign', '/=': 'divAssign', '%=': 'modAssign', '//=': 'altAssign',
};

const COMPARE_OPS: Record<string, BinaryOp> = {
  '==': 'eq', '!=': 'ne', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge',
};

class Parser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    readonly nodes: AstNode[] = [],
    readonly patterns: Pattern[] = [],
  ) {}

  private peek(off = 0): Token {
    return this.tokens[Math.min(this.pos + off, this.tokens.length - 1)] as Token;
  }

  private advance(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  private matchKind(kind: TokenKind): boolean {
    if (this.peek().kind === kind) {
      this.advance();
      return true;
    }
    return false;
  }

  private matchKw(kw: string): boolean {
    const t = this.peek();
    if (t.kind === 'keyword' && t.value === kw) {
      this.advance();
      return true;
    }
    return false;
  }

  private expectKind(kind: TokenKind, what: string): Token {
    const t = this.peek();
    if (t.kind !== kind) throw errSyntax(`Expected ${what} but found '${t.value || t.kind}'`, t.line, t.col);
    return this.advance();
  }

  private expectKw(kw: string): Token {
    const t = this.peek();
    if (t.kind !== 'keyword' || t.value !== kw) throw errSyntax(`Expected '${kw}'`, t.line, t.col);
    return this.advance();
  }

  private add(node: AstNode): number {
    this.nodes.push(node);
    return this.nodes.length - 1;
  }

  parsePipe(): number {
    // `def ...; rest` is handled at the pipe level, as in parser.blood.
    const t = this.peek();
    if (t.kind === 'keyword' && t.value === 'def') return this.parseDef();
    let left = this.parseComma();
    while (this.matchKind('pipe')) {
      const right = this.parseCommaOrDef();
      left = this.add({ kind: 'pipe', left, right });
    }
    return left;
  }

  private parseCommaOrDef(): number {
    const t = this.peek();
    if (t.kind === 'keyword' && t.value === 'def') return this.parseDef();
    return this.parseComma();
  }

  private parseDef(): number {
    this.expectKw('def');
    const nameTok = this.peek();
    if (nameTok.kind !== 'ident') throw errSyntax('Expected function name after def', nameTok.line, nameTok.col);
    this.advance();
    const params: string[] = [];
    if (this.matchKind('lparen')) {
      for (;;) {
        const p = this.peek();
        if (p.kind === 'var') {
          params.push('$' + p.value);
          this.advance();
        } else if (p.kind === 'ident') {
          params.push(p.value);
          this.advance();
        } else throw errSyntax('Expected parameter name', p.line, p.col);
        if (this.matchKind('semicolon')) continue;
        break;
      }
      this.expectKind('rparen', "')'");
    }
    this.expectKind('colon', "':'");
    const body = this.parsePipe();
    this.expectKind('semicolon', "';'");
    const rest = this.parsePipe();
    return this.add({ kind: 'def', name: nameTok.value, params, body, rest });
  }

  private parsePattern(): number {
    const t = this.peek();
    if (t.kind === 'var') {
      this.advance();
      this.patterns.push({ kind: 'var', name: t.value });
      return this.patterns.length - 1;
    }
    if (t.kind === 'lbracket') {
      this.advance();
      const items: number[] = [];
      if (!this.matchKind('rbracket')) {
        for (;;) {
          items.push(this.parsePattern());
          if (this.matchKind('comma')) continue;
          this.expectKind('rbracket', "']'");
          break;
        }
      }
      this.patterns.push({ kind: 'arr', items });
      return this.patterns.length - 1;
    }
    if (t.kind === 'lbrace') {
      this.advance();
      const entries: Array<{ key: string; patIdx: number }> = [];
      if (!this.matchKind('rbrace')) {
        for (;;) {
          const kt = this.peek();
          let key: string;
          if (kt.kind === 'ident' || kt.kind === 'keyword') {
            key = kt.value;
            this.advance();
          } else if (kt.kind === 'string') {
            this.advance();
            key = plainStringPart(kt);
          } else throw errSyntax('Expected object key in pattern', kt.line, kt.col);
          let patIdx: number;
          if (this.matchKind('colon')) {
            patIdx = this.parsePattern();
          } else {
            this.patterns.push({ kind: 'var', name: key });
            patIdx = this.patterns.length - 1;
          }
          entries.push({ key, patIdx });
          if (this.matchKind('comma')) continue;
          this.expectKind('rbrace', "'}'");
          break;
        }
      }
      this.patterns.push({ kind: 'obj', entries });
      return this.patterns.length - 1;
    }
    throw errSyntax('Expected pattern', t.line, t.col);
  }

  private parseComma(): number {
    let left = this.parseAssignOrAs();
    while (this.matchKind('comma')) {
      const right = this.parseAssignOrAs();
      left = this.add({ kind: 'comma', left, right });
    }
    return left;
  }

  private parseAssignOrAs(): number {
    let left = this.parseAssign();
    // binding: expr as pattern (| pattern)* | body
    for (;;) {
      const t = this.peek();
      if (t.kind === 'keyword' && t.value === 'as') {
        this.advance();
        const patIdxs: number[] = [this.parsePattern()];
        while (this.peek().kind === 'op' && this.peek().value === '?//') {
          this.advance();
          patIdxs.push(this.parsePattern());
        }
        this.expectKind('pipe', "'|' after as-pattern");
        const body = this.parsePipe();
        left = this.add({ kind: 'as', expr: left, patIdxs, body });
      }
      return left;
    }
  }

  private parseAssign(): number {
    const left = this.parseAlt();
    const t = this.peek();
    if (t.kind === 'op' && t.value in ASSIGN_OPS) {
      this.advance();
      const right = this.parseAssign();
      return this.add({ kind: 'assign', op: ASSIGN_OPS[t.value] as AssignOp, left, right });
    }
    return left;
  }

  private parseAlt(): number {
    let left = this.parseOr();
    while (this.peek().kind === 'op' && this.peek().value === '//') {
      this.advance();
      const right = this.parseOr();
      left = this.add({ kind: 'binary', op: 'alt', left, right });
    }
    return left;
  }

  private parseOr(): number {
    let left = this.parseAnd();
    while (this.peek().kind === 'ident' && this.peek().value === 'or') {
      this.advance();
      const right = this.parseAnd();
      left = this.add({ kind: 'binary', op: 'or', left, right });
    }
    return left;
  }

  private parseAnd(): number {
    let left = this.parseCompare();
    while (this.peek().kind === 'ident' && this.peek().value === 'and') {
      this.advance();
      const right = this.parseCompare();
      left = this.add({ kind: 'binary', op: 'and', left, right });
    }
    return left;
  }

  private parseCompare(): number {
    let left = this.parseAdd();
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'op' || !(t.value in COMPARE_OPS)) return left;
      this.advance();
      const right = this.parseAdd();
      left = this.add({ kind: 'binary', op: COMPARE_OPS[t.value] as BinaryOp, left, right });
    }
  }

  private parseAdd(): number {
    let left = this.parseMul();
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'op' || (t.value !== '+' && t.value !== '-')) return left;
      this.advance();
      const right = this.parseMul();
      left = this.add({ kind: 'binary', op: t.value === '+' ? 'add' : 'sub', left, right });
    }
  }

  private parseMul(): number {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'op') return left;
      const op: BinaryOp | null =
        t.value === '*' ? 'mul' : t.value === '/' ? 'div' : t.value === '%' ? 'mod' : null;
      if (op === null) return left;
      this.advance();
      const right = this.parseUnary();
      left = this.add({ kind: 'binary', op, left, right });
    }
  }

  private parseUnary(): number {
    const t = this.peek();
    if (t.kind === 'op' && t.value === '-') {
      this.advance();
      const inner = this.parseUnary();
      return this.add({ kind: 'neg', inner });
    }
    return this.parsePostfix(this.parsePrimary());
  }

  private parsePostfix(expr: number): number {
    let cur = expr;
    for (;;) {
      const t = this.peek();
      if (t.kind === 'dot') {
        // .field / ."key" / .[idx] suffixes are handled in primary for the
        // leading-dot case; here a dot after an expression continues a path.
        const nx = this.peek(1);
        if (nx.kind === 'ident') {
          this.advance();
          this.advance();
          const optional = this.matchKind('question');
          cur = this.add({ kind: 'field', expr: cur, name: nx.value, optional });
          continue;
        }
        if (nx.kind === 'string') {
          this.advance();
          this.advance();
          const optional = this.matchKind('question');
          cur = this.add({ kind: 'field', expr: cur, name: plainStringPart(nx), optional });
          continue;
        }
        if (nx.kind === 'lbracket') {
          this.advance();
          cur = this.parseBracketSuffix(cur);
          continue;
        }
        return cur;
      }
      if (t.kind === 'lbracket') {
        cur = this.parseBracketSuffix(cur);
        continue;
      }
      if (t.kind === 'question') {
        this.advance();
        cur = this.add({ kind: 'optional', inner: cur });
        continue;
      }
      return cur;
    }
  }

  private parseBracketSuffix(expr: number): number {
    this.expectKind('lbracket', "'['");
    if (this.matchKind('rbracket')) {
      const optional = this.matchKind('question');
      return this.add({ kind: 'iterate', expr, optional });
    }
    // slice or index: need lookahead for ':' at this level — parse an
    // optional start expr, then decide.
    let start: number | null = null;
    let isSlice = false;
    if (this.peek().kind !== 'colon') {
      start = this.parsePipe();
    }
    if (this.matchKind('colon')) {
      isSlice = true;
      let end: number | null = null;
      if (this.peek().kind !== 'rbracket') end = this.parsePipe();
      this.expectKind('rbracket', "']'");
      const optional = this.matchKind('question');
      return this.add({ kind: 'slice', expr, start, end, optional });
    }
    this.expectKind('rbracket', "']'");
    const optional = this.matchKind('question');
    if (isSlice || start === null) {
      return this.add({ kind: 'slice', expr, start, end: null, optional });
    }
    return this.add({ kind: 'index', expr, index: start, optional });
  }

  private parsePrimary(): number {
    const t = this.peek();

    if (t.kind === 'dotdot') {
      this.advance();
      return this.add({ kind: 'recurseDesc' });
    }
    if (t.kind === 'dot') return this.parseDotPath();
    if (t.kind === 'number') {
      this.advance();
      return this.add({ kind: 'lit', value: Number(t.value) });
    }
    if (t.kind === 'string') {
      this.advance();
      const parts = t.parts ?? [];
      if (parts.every((p) => 'text' in p)) {
        return this.add({ kind: 'lit', value: parts.map((p) => ('text' in p ? p.text : '')).join('') });
      }
      return this.add({ kind: 'stringInterp', parts: this.rewriteInterps(parts) });
    }
    if (t.kind === 'var') {
      this.advance();
      // $$name in Blood test strings is a Blood-level escape; jq vars are $name.
      return this.add({ kind: 'var', name: t.value });
    }
    if (t.kind === 'format') {
      this.advance();
      let template: number | null = null;
      if (this.peek().kind === 'string') {
        const st = this.advance();
        const parts = st.parts ?? [];
        template = parts.every((p) => 'text' in p)
          ? this.add({ kind: 'lit', value: parts.map((p) => ('text' in p ? p.text : '')).join('') })
          : this.add({ kind: 'stringInterp', parts: this.rewriteInterps(parts) });
      }
      return this.add({ kind: 'format', name: t.value, template });
    }
    if (t.kind === 'lparen') {
      this.advance();
      const inner = this.parsePipe();
      this.expectKind('rparen', "')'");
      return inner;
    }
    if (t.kind === 'lbracket') {
      this.advance();
      if (this.matchKind('rbracket')) return this.add({ kind: 'arr', inner: null });
      const inner = this.parsePipe();
      this.expectKind('rbracket', "']'");
      return this.add({ kind: 'arr', inner });
    }
    if (t.kind === 'lbrace') return this.parseObject();
    if (t.kind === 'keyword') return this.parseKeywordPrimary(t.value);
    if (t.kind === 'ident') {
      this.advance();
      if (t.value === 'null') return this.add({ kind: 'lit', value: null });
      if (t.value === 'true') return this.add({ kind: 'lit', value: true });
      if (t.value === 'false') return this.add({ kind: 'lit', value: false });
      return this.parseCallRest(t.value);
    }
    throw errSyntax(`Unexpected token '${t.value || t.kind}'`, t.line, t.col);
  }

  private rewriteInterps(parts: StringPart[]): StringPart[] {
    return parts.map((p) => {
      if ('text' in p) return p;
      const sub = new Parser(tokenize(p.expr), this.nodes, this.patterns);
      const root = sub.parsePipe();
      const eof = sub.peek();
      if (eof.kind !== 'eof') throw errSyntax(`Unexpected token '${eof.value}' in interpolation`, eof.line, eof.col);
      return { expr: String(root) };
    });
  }

  private parseCallRest(name: string): number {
    const args: number[] = [];
    if (this.matchKind('lparen')) {
      if (!this.matchKind('rparen')) {
        for (;;) {
          args.push(this.parsePipe());
          if (this.matchKind('semicolon')) continue;
          this.expectKind('rparen', "')'");
          break;
        }
      }
    }
    return this.add({ kind: 'call', name, args });
  }

  private parseDotPath(): number {
    // leading '.' — identity, then optional .field / .[..] / .[] suffixes.
    this.advance();
    let cur = this.add({ kind: 'identity' });
    const t = this.peek();
    if (t.kind === 'ident') {
      this.advance();
      const optional = this.matchKind('question');
      cur = this.add({ kind: 'field', expr: cur, name: t.value, optional });
      return this.parsePostfix(cur);
    }
    if (t.kind === 'string') {
      this.advance();
      const optional = this.matchKind('question');
      cur = this.add({ kind: 'field', expr: cur, name: plainStringPart(t), optional });
      return this.parsePostfix(cur);
    }
    if (t.kind === 'lbracket') {
      cur = this.parseBracketSuffix(cur);
      return this.parsePostfix(cur);
    }
    return cur;
  }

  private parseObject(): number {
    this.expectKind('lbrace', "'{'");
    const entries: ObjEntry[] = [];
    if (this.matchKind('rbrace')) return this.add({ kind: 'obj', entries });
    for (;;) {
      const kt = this.peek();
      if (kt.kind === 'string') {
        this.advance();
        const parts = kt.parts ?? [];
        const keyNode = parts.every((p) => 'text' in p)
          ? this.add({ kind: 'lit', value: parts.map((p) => ('text' in p ? p.text : '')).join('') })
          : this.add({ kind: 'stringInterp', parts: this.rewriteInterps(parts) });
        this.expectKind('colon', "':'");
        const valueNode = this.parseObjValue();
        entries.push({ keyNode, valueNode });
      } else if (kt.kind === 'lparen') {
        this.advance();
        const keyNode = this.parsePipe();
        this.expectKind('rparen', "')'");
        this.expectKind('colon', "':'");
        const valueNode = this.parseObjValue();
        entries.push({ keyNode, valueNode });
      } else if (kt.kind === 'var') {
        this.advance();
        entries.push({ shorthand: kt.value });
      } else if (kt.kind === 'ident' || kt.kind === 'keyword') {
        this.advance();
        if (this.matchKind('colon')) {
          const keyNode = this.add({ kind: 'lit', value: kt.value });
          const valueNode = this.parseObjValue();
          entries.push({ keyNode, valueNode });
        } else {
          entries.push({ shorthand: kt.value });
        }
      } else {
        throw errSyntax('Expected object key', kt.line, kt.col);
      }
      if (this.matchKind('comma')) continue;
      this.expectKind('rbrace', "'}'");
      break;
    }
    return this.add({ kind: 'obj', entries });
  }

  private parseObjValue(): number {
    // Object values bind less tightly than comma (jq/Blood behaviour):
    // a top-level comma separates entries, so parse up to assign level
    // but stop before comma. Pipe inside values is allowed via parens
    // in practice; Blood parses obj values with parse_pipe guarded by
    // comma handling in parse_object — mirror: parse assign-level, then
    // allow `|` continuations whose RHS is assign-level (no comma).
    let v = this.parseAssignOrAsNoComma();
    while (this.matchKind('pipe')) {
      const r = this.parseAssignOrAsNoComma();
      v = this.add({ kind: 'pipe', left: v, right: r });
    }
    return v;
  }

  private parseAssignOrAsNoComma(): number {
    let left = this.parseAssign();
    const t = this.peek();
    if (t.kind === 'keyword' && t.value === 'as') {
      this.advance();
      const patIdxs: number[] = [this.parsePattern()];
      this.expectKind('pipe', "'|' after as-pattern");
      const body = this.parsePipe();
      left = this.add({ kind: 'as', expr: left, patIdxs, body });
    }
    return left;
  }

  private parseKeywordPrimary(kw: string): number {
    switch (kw) {
      case 'if': {
        this.advance();
        const branches: IfBranch[] = [];
        let cond = this.parsePipe();
        this.expectKw('then');
        branches.push({ cond, thenNode: this.parsePipe() });
        while (this.matchKw('elif')) {
          cond = this.parsePipe();
          this.expectKw('then');
          branches.push({ cond, thenNode: this.parsePipe() });
        }
        let elseNode: number;
        if (this.matchKw('else')) {
          elseNode = this.parsePipe();
        } else {
          elseNode = this.add({ kind: 'identity' });
        }
        this.expectKw('end');
        return this.add({ kind: 'if', branches, elseNode });
      }
      case 'try': {
        this.advance();
        const body = this.parsePostfix(this.parsePrimary());
        let catchNode: number | null = null;
        if (this.matchKw('catch')) catchNode = this.parsePostfix(this.parsePrimary());
        return this.add({ kind: 'try', body, catchNode });
      }
      case 'reduce': {
        this.advance();
        const expr = this.parsePostfix(this.parsePrimary());
        this.expectKw('as');
        const patIdx = this.parsePattern();
        this.expectKind('lparen', "'('");
        const init = this.parsePipe();
        this.expectKind('semicolon', "';'");
        const update = this.parsePipe();
        this.expectKind('rparen', "')'");
        return this.add({ kind: 'reduce', expr, patIdx, init, update });
      }
      case 'foreach': {
        this.advance();
        const expr = this.parsePostfix(this.parsePrimary());
        this.expectKw('as');
        const patIdx = this.parsePattern();
        this.expectKind('lparen', "'('");
        const init = this.parsePipe();
        this.expectKind('semicolon', "';'");
        const update = this.parsePipe();
        let extract: number | null = null;
        if (this.matchKind('semicolon')) extract = this.parsePipe();
        this.expectKind('rparen', "')'");
        return this.add({ kind: 'foreach', expr, patIdx, init, update, extract });
      }
      case 'label': {
        this.advance();
        const vt = this.peek();
        if (vt.kind !== 'var') throw errSyntax('Expected $label after label', vt.line, vt.col);
        this.advance();
        this.expectKind('pipe', "'|'");
        const body = this.parsePipe();
        return this.add({ kind: 'label', name: vt.value, body });
      }
      case 'break': {
        this.advance();
        const vt = this.peek();
        if (vt.kind !== 'var') throw errSyntax('Expected $label after break', vt.line, vt.col);
        this.advance();
        return this.add({ kind: 'break', name: vt.value });
      }
      case 'def':
        return this.parseDef();
      case 'import':
      case 'include':
      case 'module':
        throw errSyntax(`${kw} is not supported by this engine`, this.peek().line, this.peek().col);
      default:
        throw errSyntax(`Unexpected '${kw}'`, this.peek().line, this.peek().col);
    }
  }

  finish(root: number): Program {
    const t = this.peek();
    if (t.kind !== 'eof') throw errSyntax(`Unexpected token '${t.value}'`, t.line, t.col);
    return { nodes: this.nodes, patterns: this.patterns, root };
  }
}

function plainStringPart(t: Token): string {
  return (t.parts ?? []).map((p) => ('text' in p ? p.text : '')).join('');
}

function parseFilter(source: string): Program {
  if (source.trim() === '') throw errSyntax('Empty filter expression', 1, 1);
  const parser = new Parser(tokenize(source));
  const root = parser.parsePipe();
  return parser.finish(root);
}

/* ------------------------------------------------------------------ */
/* Evaluator                                                           */
/* ------------------------------------------------------------------ */

interface UserDef {
  params: string[];
  body: number;
  defs: Map<string, UserDef>;
}

interface Env {
  vars: Map<string, JqValue>;
  defs: Map<string, UserDef>;
}

interface EvalCtx {
  stderr: string[];
  steps: number;
  maxSteps: number;
  depth: number;
  maxDepth: number;
  maxOutputs: number;
  truncated: boolean;
  hasNow: boolean;
  nowSecs: number;
}

function makeCtx(unlimited: boolean): EvalCtx {
  return {
    stderr: [],
    steps: 0,
    depth: 0,
    maxSteps: unlimited ? 1e12 : 400000,
    maxDepth: unlimited ? 10000 : 200,
    maxOutputs: unlimited ? 1e12 : 5000,
    truncated: false,
    hasNow: false,
    nowSecs: 0,
  };
}

function tick(ctx: EvalCtx): void {
  ctx.steps++;
  if (ctx.steps > ctx.maxSteps) {
    throw errRuntime('Execution step limit exceeded (possible infinite recursion or loop)');
  }
}

function pushOut(ctx: EvalCtx, out: JqValue[], v: JqValue): void {
  if (out.length >= ctx.maxOutputs) {
    ctx.truncated = true;
    return;
  }
  out.push(v);
}

type PathSeg = string | number;

function getPathValue(doc: JqValue, path: PathSeg[]): JqValue {
  let cur: JqValue = doc;
  for (const seg of path) {
    if (typeof seg === 'string') {
      if (isObj(cur)) cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur[seg] as JqValue) : null;
      else if (cur === null) cur = null;
      else return null;
    } else {
      if (Array.isArray(cur)) {
        const i = seg < 0 ? cur.length + seg : seg;
        cur = i >= 0 && i < cur.length ? (cur[i] as JqValue) : null;
      } else if (cur === null) cur = null;
      else return null;
    }
  }
  return cur;
}

function setPathValue(doc: JqValue, path: PathSeg[], val: JqValue): JqValue {
  if (path.length === 0) return cloneValue(val);
  const seg = path[0] as PathSeg;
  const rest = path.slice(1);
  if (typeof seg === 'string') {
    let obj: { [key: string]: JqValue };
    if (isObj(doc)) obj = { ...doc };
    else if (doc === null) obj = {};
    else throw errRuntime(`Cannot index ${jqType(doc)} with string "${seg}"`);
    const cur = Object.prototype.hasOwnProperty.call(obj, seg) ? (obj[seg] as JqValue) : null;
    obj[seg] = setPathValue(cur, rest, val);
    return obj;
  }
  let arr: JqValue[];
  if (Array.isArray(doc)) arr = [...doc];
  else if (doc === null) arr = [];
  else throw errRuntime(`Cannot index ${jqType(doc)} with number`);
  let idx = seg;
  if (idx < 0) idx = arr.length + idx;
  if (idx < 0) throw errRuntime('Out of bounds negative array index');
  while (arr.length <= idx) arr.push(null);
  arr[idx] = setPathValue(arr[idx] as JqValue, rest, val);
  return arr;
}

function deletePathValue(doc: JqValue, path: PathSeg[]): JqValue {
  if (path.length === 0) return doc;
  const seg = path[0] as PathSeg;
  const rest = path.slice(1);
  if (typeof seg === 'string') {
    if (!isObj(doc)) return doc;
    const obj = { ...doc };
    if (rest.length === 0) delete obj[seg];
    else if (Object.prototype.hasOwnProperty.call(obj, seg)) obj[seg] = deletePathValue(obj[seg] as JqValue, rest);
    return obj;
  }
  if (!Array.isArray(doc)) return doc;
  const arr = [...doc];
  const idx = seg < 0 ? arr.length + seg : seg;
  if (idx < 0 || idx >= arr.length) return doc;
  if (rest.length === 0) arr.splice(idx, 1);
  else arr[idx] = deletePathValue(arr[idx] as JqValue, rest);
  return arr;
}

function bindPattern(prog: Program, patIdx: number, val: JqValue, vars: Map<string, JqValue>): void {
  const pat = prog.patterns[patIdx] as Pattern;
  if (pat.kind === 'var') {
    vars.set(pat.name, cloneValue(val));
    return;
  }
  if (pat.kind === 'arr') {
    if (val !== null && !Array.isArray(val)) throw errRuntime(`Cannot index ${jqType(val)} with number`);
    pat.items.forEach((itemIdx, i) => {
      bindPattern(prog, itemIdx, Array.isArray(val) ? ((val[i] ?? null) as JqValue) : null, vars);
    });
    return;
  }
  // obj pattern
  if (val !== null && !isObj(val)) throw errRuntime(`Cannot index ${jqType(val)} with string`);
  for (const e of pat.entries) {
    const v = isObj(val) && Object.prototype.hasOwnProperty.call(val, e.key) ? (val[e.key] as JqValue) : null;
    bindPattern(prog, e.patIdx, v, vars);
  }
}

function cloneEnv(env: Env): Env {
  return { vars: new Map(env.vars), defs: new Map(env.defs) };
}

function evalCollect(prog: Program, nodeId: number, input: JqValue, env: Env, ctx: EvalCtx): JqValue[] {
  return evalCollectWithFlag(prog, nodeId, input, env, ctx).values;
}

/**
 * Collect with a private truncation frame: nested collects (pipe stages,
 * array construction, ...) must not poison the outer collection's
 * truncated flag. The flag is reported to the immediate caller instead.
 */
function evalCollectWithFlag(
  prog: Program,
  nodeId: number,
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
): { values: JqValue[]; truncated: boolean } {
  const out: JqValue[] = [];
  const saved = ctx.truncated;
  ctx.truncated = false;
  let hit = false;
  try {
    evalNode(prog, nodeId, input, env, ctx, out);
  } catch (e) {
    hit = ctx.truncated;
    ctx.truncated = saved;
    void hit;
    throw e;
  }
  hit = ctx.truncated;
  ctx.truncated = saved;
  return { values: out, truncated: hit };
}

function evalSingle(prog: Program, nodeId: number, input: JqValue, env: Env, ctx: EvalCtx): JqValue {
  const out = evalCollect(prog, nodeId, input, env, ctx);
  return out.length > 0 ? (out[0] as JqValue) : null;
}

function collectPaths(prog: Program, nodeId: number, input: JqValue, env: Env, ctx: EvalCtx): PathSeg[][] {
  tick(ctx);
  const node = prog.nodes[nodeId] as AstNode;
  switch (node.kind) {
    case 'identity':
      return [[]];
    case 'field': {
      const bases = collectPaths(prog, node.expr, input, env, ctx);
      return bases.map((p) => [...p, node.name]);
    }
    case 'index': {
      const bases = collectPaths(prog, node.expr, input, env, ctx);
      const out: PathSeg[][] = [];
      for (const bp of bases) {
        const baseVal = getPathValue(input, bp);
        for (const iv of evalCollect(prog, node.index, baseVal, env, ctx)) {
          if (typeof iv === 'string') out.push([...bp, iv]);
          else if (typeof iv === 'number') out.push([...bp, Math.trunc(iv)]);
          else throw errRuntime('Invalid path segment');
        }
      }
      return out;
    }
    case 'iterate': {
      const bases = collectPaths(prog, node.expr, input, env, ctx);
      const out: PathSeg[][] = [];
      for (const bp of bases) {
        const baseVal = getPathValue(input, bp);
        if (Array.isArray(baseVal)) baseVal.forEach((_, i) => out.push([...bp, i]));
        else if (isObj(baseVal)) for (const k of Object.keys(baseVal)) out.push([...bp, k]);
        else if (node.optional) continue;
        else throw errRuntime(`Cannot iterate over ${baseVal === null ? 'null' : jqType(baseVal)}`);
      }
      return out;
    }
    case 'pipe': {
      const lefts = collectPaths(prog, node.left, input, env, ctx);
      const out: PathSeg[][] = [];
      for (const lp of lefts) {
        const mid = getPathValue(input, lp);
        for (const rp of collectPaths(prog, node.right, mid, env, ctx)) out.push([...lp, ...rp]);
      }
      return out;
    }
    case 'comma':
      return [
        ...collectPaths(prog, node.left, input, env, ctx),
        ...collectPaths(prog, node.right, input, env, ctx),
      ];
    case 'optional':
      try {
        return collectPaths(prog, node.inner, input, env, ctx);
      } catch (e) {
        if (e instanceof JqError && e.kind !== 'break' && e.kind !== 'halt') return [];
        throw e;
      }
    case 'call': {
      if (node.name === 'path' && node.args.length === 1) {
        return collectPaths(prog, node.args[0] as number, input, env, ctx);
      }
      throw errRuntime('Invalid path expression');
    }
    default:
      throw errRuntime('Invalid path expression');
  }
}

function getFieldValue(base: JqValue, name: string): JqValue {
  if (isObj(base)) return Object.prototype.hasOwnProperty.call(base, name) ? (base[name] as JqValue) : null;
  if (base === null) return null;
  throw errRuntime(`Cannot index ${jqType(base)} with string "${name}"`);
}

function getIndexValue(base: JqValue, idx: JqValue): JqValue {
  if (typeof idx === 'string') return getFieldValue(base, idx);
  if (typeof idx === 'number') {
    if (Array.isArray(base)) {
      const i = Math.trunc(idx);
      const n = i < 0 ? base.length + i : i;
      return n >= 0 && n < base.length ? (base[n] as JqValue) : null;
    }
    if (base === null) return null;
    throw errRuntime(`Cannot index ${jqType(base)} with number`);
  }
  throw errRuntime(`Invalid index of type ${jqType(idx)}`);
}

function jqSplitStr(s: string, sep: string): string[] {
  if (s === '') return [];
  if (sep === '') return Array.from(s);
  return s.split(sep);
}

function sliceValue(base: JqValue, start: JqValue, end: JqValue): JqValue {
  if (base === null) return null;
  const toIdx = (v: JqValue, dflt: number, len: number, roundFn: (n: number) => number): number => {
    if (v === null) return dflt;
    if (typeof v !== 'number') throw errRuntime('Slice indices must be numbers');
    let i = roundFn(v);
    if (i < 0) i = len + i;
    return Math.max(0, Math.min(len, i));
  };
  if (Array.isArray(base)) {
    const s = toIdx(start, 0, base.length, Math.floor);
    const e = toIdx(end, base.length, base.length, Math.ceil);
    return e <= s ? [] : base.slice(s, e).map(cloneValue);
  }
  if (typeof base === 'string') {
    const chars = Array.from(base);
    const s = toIdx(start, 0, chars.length, Math.floor);
    const e = toIdx(end, chars.length, chars.length, Math.ceil);
    return e <= s ? '' : chars.slice(s, e).join('');
  }
  throw errRuntime(`Cannot index ${jqType(base)} with slice`);
}

function jqAdd(a: JqValue, b: JqValue): JqValue {
  if (a === null) return cloneValue(b);
  if (b === null) return cloneValue(a);
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  if (Array.isArray(a) && Array.isArray(b)) return [...a.map(cloneValue), ...b.map(cloneValue)];
  if (isObj(a) && isObj(b)) return { ...cloneValue(a) as object, ...cloneValue(b) as object } as JqValue;
  throw errRuntime(`${jqType(a)} (${formatCompact(a, false, false)}) and ${jqType(b)} (${formatCompact(b, false, false)}) cannot be added`);
}

function jqSub(a: JqValue, b: JqValue): JqValue {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.filter((x) => !b.some((y) => valuesEqual(x, y))).map(cloneValue);
  }
  throw errRuntime(`${jqType(a)} (${formatCompact(a, false, false)}) and ${jqType(b)} (${formatCompact(b, false, false)}) cannot be subtracted`);
}

function mergeDeep(a: { [key: string]: JqValue }, b: { [key: string]: JqValue }): { [key: string]: JqValue } {
  const out: { [key: string]: JqValue } = { ...a };
  for (const k of Object.keys(b)) {
    const bv = b[k] as JqValue;
    const av = Object.prototype.hasOwnProperty.call(out, k) ? (out[k] as JqValue) : undefined;
    out[k] = av !== undefined && isObj(av) && isObj(bv) ? mergeDeep(av, bv) : cloneValue(bv);
  }
  return out;
}

function jqMul(a: JqValue, b: JqValue): JqValue {
  if (typeof a === 'number' && typeof b === 'number') return a * b;
  if (typeof a === 'string' && typeof b === 'number') {
    if (b < 0) throw errRuntime('Cannot repeat a string with a negative count');
    if (Math.trunc(b) === 0) return null;
    return a.repeat(Math.trunc(b));
  }
  if (typeof a === 'number' && typeof b === 'string') return jqMul(b, a);
  if (isObj(a) && isObj(b)) return mergeDeep(a, b);
  throw errRuntime(`${jqType(a)} (${formatCompact(a, false, false)}) and ${jqType(b)} (${formatCompact(b, false, false)}) cannot be multiplied`);
}

function jqDiv(a: JqValue, b: JqValue): JqValue {
  if (typeof a === 'number' && typeof b === 'number') {
    if (b === 0) throw errRuntime('Division by zero');
    return a / b;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return jqSplitStr(a, b);
  }
  throw errRuntime(`${jqType(a)} (${formatCompact(a, false, false)}) and ${jqType(b)} (${formatCompact(b, false, false)}) cannot be divided`);
}

function jqMod(a: JqValue, b: JqValue): JqValue {
  if (typeof a === 'number' && typeof b === 'number') {
    const y = Math.trunc(b);
    if (y === 0) throw errRuntime('Division by zero');
    return Math.trunc(a) % y;
  }
  if (typeof a === 'string' && Array.isArray(b)) {
    let result = a;
    for (const item of b) result = result.replace('%s', () => toDisplayString(item));
    return result;
  }
  throw errRuntime(`${jqType(a)} and ${jqType(b)} cannot be divided (remainder)`);
}

function applyBinary(op: BinaryOp, a: JqValue, b: JqValue): JqValue {
  switch (op) {
    case 'add': return jqAdd(a, b);
    case 'sub': return jqSub(a, b);
    case 'mul': return jqMul(a, b);
    case 'div': return jqDiv(a, b);
    case 'mod': return jqMod(a, b);
    case 'eq': return valuesEqual(a, b);
    case 'ne': return !valuesEqual(a, b);
    case 'lt': return compareValues(a, b) < 0;
    case 'le': return compareValues(a, b) <= 0;
    case 'gt': return compareValues(a, b) > 0;
    case 'ge': return compareValues(a, b) >= 0;
    case 'and': return truthy(a) && truthy(b);
    case 'or': return truthy(a) || truthy(b);
    case 'alt': return truthy(a) ? a : b;
  }
}

function applyAssignOp(op: AssignOp, old: JqValue, rhs: JqValue, baseInput: JqValue): JqValue {
  switch (op) {
    case 'addAssign': return jqAdd(old, rhs);
    case 'subAssign': return jqSub(old, rhs);
    case 'mulAssign': return jqMul(old, rhs);
    case 'divAssign': return jqDiv(old, rhs);
    case 'modAssign': return jqMod(old, rhs);
    case 'altAssign': return truthy(old) ? old : cloneValue(rhs);
    default: return cloneValue(rhs);
  }
}

function evalNode(prog: Program, nodeId: number, input: JqValue, env: Env, ctx: EvalCtx, out: JqValue[]): void {
  if (ctx.truncated) return;
  tick(ctx);
  ctx.depth++;
  try {
    if (ctx.depth > ctx.maxDepth) throw errRuntime('Maximum evaluation depth exceeded');
    evalNodeInner(prog, nodeId, input, env, ctx, out);
  } finally {
    ctx.depth--;
  }
}

function evalNodeInner(prog: Program, nodeId: number, input: JqValue, env: Env, ctx: EvalCtx, out: JqValue[]): void {
  const node = prog.nodes[nodeId] as AstNode;
  switch (node.kind) {
    case 'identity':
      pushOut(ctx, out, cloneValue(input));
      return;
    case 'recurseDesc': {
      const walkRec = (v: JqValue): void => {
        if (ctx.truncated) return;
        pushOut(ctx, out, cloneValue(v));
        if (Array.isArray(v)) v.forEach(walkRec);
        else if (isObj(v)) Object.values(v).forEach(walkRec);
      };
      walkRec(input);
      return;
    }
    case 'lit':
      pushOut(ctx, out, cloneValue(node.value));
      return;
    case 'stringInterp':
      evalInterp(prog, node.parts, 0, '', input, env, ctx, out);
      return;
    case 'var': {
      if (!env.vars.has(node.name)) throw errRuntime(`$${node.name} is not defined`);
      pushOut(ctx, out, cloneValue(env.vars.get(node.name) as JqValue));
      return;
    }
    case 'format': {
      const bases = node.template !== null ? evalCollect(prog, node.template, input, env, ctx) : [input];
      for (const b of bases) pushOut(ctx, out, applyFormat(node.name, b));
      return;
    }
    case 'empty':
      return;
    case 'field': {
      if (node.optional) {
        try {
          for (const base of evalCollect(prog, node.expr, input, env, ctx)) {
            pushOut(ctx, out, cloneValue(getFieldValue(base, node.name)));
          }
        } catch (e) {
          if (e instanceof JqError && e.kind !== 'break' && e.kind !== 'halt') return;
          throw e;
        }
        return;
      }
      for (const base of evalCollect(prog, node.expr, input, env, ctx)) {
        pushOut(ctx, out, cloneValue(getFieldValue(base, node.name)));
      }
      return;
    }
    case 'index': {
      if (node.optional) {
        try {
          for (const base of evalCollect(prog, node.expr, input, env, ctx)) {
            for (const iv of evalCollect(prog, node.index, base, env, ctx)) {
              pushOut(ctx, out, cloneValue(getIndexValue(base, iv)));
            }
          }
        } catch (e) {
          if (e instanceof JqError && e.kind !== 'break' && e.kind !== 'halt') return;
          throw e;
        }
        return;
      }
      for (const base of evalCollect(prog, node.expr, input, env, ctx)) {
        for (const iv of evalCollect(prog, node.index, base, env, ctx)) {
          pushOut(ctx, out, cloneValue(getIndexValue(base, iv)));
        }
      }
      return;
    }
    case 'slice': {
      const runSlice = (): void => {
        const targets = evalCollect(prog, node.expr, input, env, ctx);
        const starts = node.start !== null ? evalCollect(prog, node.start, input, env, ctx) : [null];
        const ends = node.end !== null ? evalCollect(prog, node.end, input, env, ctx) : [null];
        for (const base of targets) {
          for (const s of starts) {
            for (const e of ends) pushOut(ctx, out, sliceValue(base, s, e));
          }
        }
      };
      if (node.optional) {
        try {
          runSlice();
        } catch (err) {
          if (err instanceof JqError && err.kind !== 'break' && err.kind !== 'halt') return;
          throw err;
        }
        return;
      }
      runSlice();
      return;
    }
    case 'iterate': {
      if (node.optional) {
        try {
          for (const base of evalCollect(prog, node.expr, input, env, ctx)) {
            if (Array.isArray(base)) for (const x of base) pushOut(ctx, out, cloneValue(x));
            else if (isObj(base)) for (const k of Object.keys(base)) pushOut(ctx, out, cloneValue(base[k] as JqValue));
          }
        } catch (e) {
          if (e instanceof JqError && e.kind !== 'break' && e.kind !== 'halt') return;
          throw e;
        }
        return;
      }
      for (const base of evalCollect(prog, node.expr, input, env, ctx)) {
        if (Array.isArray(base)) {
          for (const x of base) pushOut(ctx, out, cloneValue(x));
        } else if (isObj(base)) {
          for (const k of Object.keys(base)) pushOut(ctx, out, cloneValue(base[k] as JqValue));
        } else if (!node.optional) {
          throw errRuntime(`Cannot iterate over ${base === null ? 'null' : `${jqType(base)} (${formatCompact(base, false, false)})`}`);
        }
      }
      return;
    }
    case 'optional':
      try {
        evalNode(prog, node.inner, input, env, ctx, out);
      } catch (e) {
        if (e instanceof JqError && e.kind !== 'break' && e.kind !== 'halt') return;
        throw e;
      }
      return;
    case 'arr': {
      if (node.inner === null) {
        pushOut(ctx, out, []);
      } else {
        pushOut(ctx, out, evalCollect(prog, node.inner, input, env, ctx).map(cloneValue));
      }
      return;
    }
    case 'obj':
      evalObjEntries(prog, node.entries, 0, {}, input, env, ctx, out);
      return;
    case 'pipe': {
      for (const mid of evalCollect(prog, node.left, input, env, ctx)) {
        evalNode(prog, node.right, mid, env, ctx, out);
        if (ctx.truncated) return;
      }
      return;
    }
    case 'comma':
      evalNode(prog, node.left, input, env, ctx, out);
      evalNode(prog, node.right, input, env, ctx, out);
      return;
    case 'neg': {
      for (const v of evalCollect(prog, node.inner, input, env, ctx)) {
        if (typeof v !== 'number') throw errRuntime(`${jqType(v)} cannot be negated`);
        pushOut(ctx, out, -v);
      }
      return;
    }
    case 'binary': {
      if (node.op === 'alt') {
        const kept = evalCollect(prog, node.left, input, env, ctx).filter(truthy);
        if (kept.length > 0) {
          for (const v of kept) pushOut(ctx, out, v);
        } else {
          evalNode(prog, node.right, input, env, ctx, out);
        }
        return;
      }
      for (const l of evalCollect(prog, node.left, input, env, ctx)) {
        for (const r of evalCollect(prog, node.right, input, env, ctx)) {
          pushOut(ctx, out, applyBinary(node.op, l, r));
        }
      }
      return;
    }
    case 'assign': {
      const paths = collectPaths(prog, node.left, input, env, ctx);
      for (const path of paths) {
        if (node.op === 'update') {
          const old = getPathValue(input, path);
          for (const nv of evalCollect(prog, node.right, old, env, ctx)) {
            pushOut(ctx, out, setPathValue(input, path, nv));
          }
        } else if (node.op === 'set') {
          for (const nv of evalCollect(prog, node.right, input, env, ctx)) {
            pushOut(ctx, out, setPathValue(input, path, nv));
          }
        } else {
          const old = getPathValue(input, path);
          for (const rv of evalCollect(prog, node.right, input, env, ctx)) {
            pushOut(ctx, out, setPathValue(input, path, applyAssignOp(node.op, old, rv, input)));
          }
        }
        if (ctx.truncated) return;
      }
      return;
    }
    case 'call':
      evalCall(prog, node.name, node.args, input, env, ctx, out);
      return;
    case 'as': {
      for (const v of evalCollect(prog, node.expr, input, env, ctx)) {
        let bound = false;
        let lastErr: unknown = null;
        for (const patIdx of node.patIdxs) {
          const vars = new Map(env.vars);
          try {
            bindPattern(prog, patIdx, v, vars);
            evalNode(prog, node.body, input, { vars, defs: env.defs }, ctx, out);
            bound = true;
            break;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!bound) throw lastErr instanceof Error ? lastErr : errRuntime('Pattern binding failed');
      }
      return;
    }
    case 'if':
      evalIf(prog, node.branches, 0, node.elseNode, input, env, ctx, out);
      return;
    case 'try':
      try {
        evalNode(prog, node.body, input, env, ctx, out);
      } catch (e) {
        if (e instanceof JqError && e.kind !== 'break' && e.kind !== 'halt') {
          if (node.catchNode !== null) evalNode(prog, node.catchNode, e.val, env, ctx, out);
          return;
        }
        throw e;
      }
      return;
    case 'reduce': {
      const items = evalCollect(prog, node.expr, input, env, ctx);
      let accs = evalCollect(prog, node.init, input, env, ctx);
      for (const item of items) {
        const next: JqValue[] = [];
        for (const acc of accs) {
          const vars = new Map(env.vars);
          bindPattern(prog, node.patIdx, item, vars);
          next.push(...evalCollect(prog, node.update, acc, { vars, defs: env.defs }, ctx));
        }
        accs = next;
        if (accs.length === 0) break;
      }
      for (const a of accs) pushOut(ctx, out, a);
      return;
    }
    case 'foreach': {
      const items = evalCollect(prog, node.expr, input, env, ctx);
      let accs = evalCollect(prog, node.init, input, env, ctx);
      for (const item of items) {
        const next: JqValue[] = [];
        for (const acc of accs) {
          const vars = new Map(env.vars);
          bindPattern(prog, node.patIdx, item, vars);
          const updates = evalCollect(prog, node.update, acc, { vars, defs: env.defs }, ctx);
          for (const u of updates) {
            next.push(u);
            if (node.extract !== null) {
              for (const ex of evalCollect(prog, node.extract, u, { vars, defs: env.defs }, ctx)) {
                pushOut(ctx, out, ex);
              }
            } else {
              pushOut(ctx, out, cloneValue(u));
            }
          }
        }
        accs = next;
        if (accs.length === 0) break;
      }
      return;
    }
    case 'label':
      try {
        evalNode(prog, node.body, input, env, ctx, out);
      } catch (e) {
        if (e instanceof JqError && e.kind === 'break' && e.label === node.name) return;
        throw e;
      }
      return;
    case 'break':
      throw errBreak(node.name);
    case 'def': {
      const defs = new Map(env.defs);
      const def: UserDef = { params: node.params, body: node.body, defs };
      defs.set(`${node.name}/${node.params.length}`, def);
      evalNode(prog, node.rest, input, { vars: env.vars, defs }, ctx, out);
      return;
    }
  }
}

function evalIf(
  prog: Program,
  branches: IfBranch[],
  idx: number,
  elseNode: number,
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
  out: JqValue[],
): void {
  if (idx >= branches.length) {
    evalNode(prog, elseNode, input, env, ctx, out);
    return;
  }
  const branch = branches[idx] as IfBranch;
  for (const c of evalCollect(prog, branch.cond, input, env, ctx)) {
    if (truthy(c)) evalNode(prog, branch.thenNode, input, env, ctx, out);
    else evalIf(prog, branches, idx + 1, elseNode, input, env, ctx, out);
  }
}

function evalInterp(
  prog: Program,
  parts: StringPart[],
  idx: number,
  acc: string,
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
  out: JqValue[],
): void {
  if (idx >= parts.length) {
    pushOut(ctx, out, acc);
    return;
  }
  const part = parts[idx] as StringPart;
  if ('text' in part) {
    evalInterp(prog, parts, idx + 1, acc + part.text, input, env, ctx, out);
    return;
  }
  const exprId = Number.parseInt(part.expr, 10);
  for (const v of evalCollect(prog, exprId, input, env, ctx)) {
    evalInterp(prog, parts, idx + 1, acc + toDisplayString(v), input, env, ctx, out);
  }
}

function evalObjEntries(
  prog: Program,
  entries: ObjEntry[],
  idx: number,
  acc: { [key: string]: JqValue },
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
  out: JqValue[],
): void {
  if (ctx.truncated) return;
  if (idx >= entries.length) {
    pushOut(ctx, out, cloneValue(acc));
    return;
  }
  const entry = entries[idx] as ObjEntry;
  if ('shorthand' in entry) {
    const v = getFieldValue(input, entry.shorthand);
    evalObjEntries(prog, entries, idx + 1, { ...acc, [entry.shorthand]: cloneValue(v) }, input, env, ctx, out);
    return;
  }
  for (const kv of evalCollect(prog, entry.keyNode, input, env, ctx)) {
    if (typeof kv !== 'string') throw errRuntime('Object keys must be strings');
    for (const vv of evalCollect(prog, entry.valueNode, input, env, ctx)) {
      evalObjEntries(prog, entries, idx + 1, { ...acc, [kv]: cloneValue(vv) }, input, env, ctx, out);
    }
  }
}

function evalCall(
  prog: Program,
  name: string,
  args: number[],
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
  out: JqValue[],
): void {
  const key = `${name}/${args.length}`;
  const def = env.defs.get(key);
  if (def) {
    evalUserCall(prog, def, args, input, env, ctx, out);
    return;
  }
  // Filter-parameter shim with arguments: `def apply(f): f(x)` — the shim
  // registered under f/0 receives x as its input.
  if (args.length > 0) {
    for (const [k, shim] of env.defs) {
      if (k.startsWith(`${name}/`) && shim.params.length === 0) {
        const innerInputs = evalCollect(prog, args[0] as number, input, env, ctx);
        for (const innerInput of innerInputs) {
          evalNode(prog, shim.body, innerInput, { vars: env.vars, defs: shim.defs }, ctx, out);
        }
        return;
      }
    }
  }
  evalBuiltin(prog, name, args, input, env, ctx, out);
}

function evalUserCall(
  prog: Program,
  def: UserDef,
  args: number[],
  input: JqValue,
  callerEnv: Env,
  ctx: EvalCtx,
  out: JqValue[],
): void {
  const vars = new Map(callerEnv.vars);
  const filterParams = new Map<string, number>();
  def.params.forEach((param, i) => {
    const argNode = args[i] as number;
    if (param.startsWith('$')) {
      const vals = evalCollect(prog, argNode, input, callerEnv, ctx);
      vars.set(param.slice(1), vals.length > 0 ? vals[0] as JqValue : null);
    } else {
      filterParams.set(param, argNode);
    }
  });
  // Filter params are resolved at call sites inside the body by rewriting
  // through a defs shim: register each filter param as a nullary def whose
  // body is the caller's argument node (evaluated in the caller env).
  const defs = new Map(def.defs);
  for (const [pname, anode] of filterParams) {
    const shim: UserDef = { params: [], body: anode, defs: callerEnv.defs };
    defs.set(`${pname}/0`, shim);
  }
  const fnEnv: Env = { vars, defs };
  // Bodies that invoke a filter param with arguments go through the same
  // shim mechanism (arity preserved by wrapping arg nodes via def params).
  evalNode(prog, def.body, input, fnEnv, ctx, out);
}

/* ------------------------------------------------------------------ */
/* Formats (@text, @json, @csv, ... — mirrors jq_format in value.blood) */
/* ------------------------------------------------------------------ */

function shEscape(item: JqValue): string {
  if (item === null) return 'null';
  if (typeof item === 'boolean') return item ? 'true' : 'false';
  if (typeof item === 'number') return formatNumber(item);
  if (typeof item === 'string') return `'${item.replaceAll("'", `'\\''`)}'`;
  throw errRuntime(`${jqType(item)} (${formatCompact(item, false, false)}) cannot be escaped for shell`);
}

function applyFormat(name: string, v: JqValue): string {
  switch (name) {
    case 'text':
      return toDisplayString(v);
    case 'json':
      return formatCompact(v, false, false);
    case 'uri': {
      const s = toDisplayString(v);
      const bytes = new TextEncoder().encode(s);
      let out = '';
      for (const b of bytes) {
        const ch = String.fromCharCode(b);
        if (/[A-Za-z0-9\-_.~]/.test(ch)) out += ch;
        else out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
      }
      return out;
    }
    case 'urid': {
      const s = toDisplayString(v);
      try {
        return decodeURIComponent(s);
      } catch {
        throw errRuntime('Invalid URI escape sequence');
      }
    }
    case 'html':
      return toDisplayString(v)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll("'", '&apos;')
        .replaceAll('"', '&quot;');
    case 'sh':
      return Array.isArray(v) ? v.map(shEscape).join(' ') : shEscape(v);
    case 'csv': {
      if (!Array.isArray(v)) {
        throw errRuntime(`${jqType(v)} (${formatCompact(v, false, false)}) cannot be csv-formatted, only array`);
      }
      return v
        .map((x) => {
          if (x === null) return '';
          if (typeof x === 'boolean') return x ? 'true' : 'false';
          if (typeof x === 'number') return formatNumber(x);
          if (typeof x === 'string') return `"${x.replaceAll('"', '""')}"`;
          throw errRuntime(`${jqType(x)} (${formatCompact(x, false, false)}) is not valid in a csv row`);
        })
        .join(',');
    }
    case 'tsv': {
      if (!Array.isArray(v)) {
        throw errRuntime(`${jqType(v)} (${formatCompact(v, false, false)}) cannot be tsv-formatted, only array`);
      }
      return v
        .map((x) => {
          if (x === null) return '';
          if (typeof x === 'boolean') return x ? 'true' : 'false';
          if (typeof x === 'number') return formatNumber(x);
          if (typeof x === 'string') {
            return x
              .replaceAll('\\', '\\\\')
              .replaceAll('\t', '\\t')
              .replaceAll('\r', '\\r')
              .replaceAll('\n', '\\n');
          }
          throw errRuntime(`${jqType(x)} (${formatCompact(x, false, false)}) is not valid in a tsv row`);
        })
        .join('\t');
    }
    case 'base64': {
      const s = toDisplayString(v);
      const bytes = new TextEncoder().encode(s);
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    }
    case 'base64d': {
      const s = toDisplayString(v);
      try {
        const bin = atob(s);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return new TextDecoder().decode(bytes);
      } catch {
        throw errRuntime(`string (${formatCompact(v, false, false)}) is not valid base64 data`);
      }
    }
    default:
      throw errRuntime(`@${name}/0 is not defined`);
  }
}

/* ------------------------------------------------------------------ */
/* Regex (jq test/match/capture/scan/sub/gsub/splits)                  */
/* ------------------------------------------------------------------ */

interface RegexSpec {
  re: RegExp;
  global: boolean;
}

function buildRegex(pattern: string, flags: string): RegexSpec {
  let pat = pattern;
  const flagSet = new Set<string>(['d']);
  let global = false;
  for (const f of flags) {
    if (f === 'g') global = true;
    else if (f === 'i' || f === 'm' || f === 's') flagSet.add(f);
    else if (f === 'p') {
      flagSet.add('m');
      flagSet.add('s');
    } else if (f === 'x') {
      // crude extended mode: strip unescaped whitespace and #-comments
      let out = '';
      let inClass = false;
      for (let i = 0; i < pat.length; i++) {
        const c = pat[i] as string;
        if (c === '\\') {
          out += c + (pat[i + 1] ?? '');
          i++;
          continue;
        }
        if (c === '[') inClass = true;
        if (c === ']') inClass = false;
        if (!inClass && (c === ' ' || c === '\t' || c === '\n' || c === '\r')) continue;
        if (!inClass && c === '#') {
          while (i < pat.length && pat[i] !== '\n') i++;
          continue;
        }
        out += c;
      }
      pat = out;
    }
    // 'l' and 'n' are accepted no-ops (Blood `regex` parity).
  }
  if (global) flagSet.add('g');
  try {
    return { re: new RegExp(pat, Array.from(flagSet).join('')), global };
  } catch (e) {
    throw errRuntime(`Invalid regex: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function cpOffset(s: string, utf16Index: number): number {
  return codepointLength(s, utf16Index);
}

interface MatchInfo {
  index: number;
  text: string;
  groups: Array<string | undefined>;
  groupIndices: Array<[number, number] | undefined>;
  named: Map<string, string | undefined>;
}

function findMatches(input: string, spec: RegexSpec, stopAtFirst: boolean): MatchInfo[] {
  const out: MatchInfo[] = [];
  let searchFrom = 0;
  for (;;) {
    spec.re.lastIndex = searchFrom;
    const m = spec.re.exec(input);
    if (m === null) return out;
    const indices = m.indices;
    const groups: Array<string | undefined> = [];
    const groupIndices: Array<[number, number] | undefined> = [];
    for (let i = 1; i <= (m.length - 1); i++) {
      groups.push(m[i]);
      const gi = indices?.[i];
      groupIndices.push(gi ? [gi[0], gi[1]] : undefined);
    }
    const named = new Map<string, string | undefined>();
    if (m.groups) {
      for (const [k, val] of Object.entries(m.groups)) named.set(k, val as string | undefined);
    }
    out.push({ index: m.index, text: m[0] as string, groups, groupIndices, named });
    if (stopAtFirst || !spec.global) return out;
    searchFrom = m.index + Math.max(1, (m[0] as string).length);
    if (searchFrom > input.length) return out;
  }
}

function matchObject(input: string, m: MatchInfo): JqValue {
  const captures: JqValue[] = m.groups.map((g, i) => {
    if (g === undefined) return { offset: -1, length: 0, string: null, name: null };
    let name: string | null = null;
    for (const [k, v] of m.named) {
      if (v === g) {
        // confirm this group is the named one via index alignment below
        name = k;
      }
    }
    const gi = m.groupIndices[i];
    // Prefer the named group whose captured span equals this group's span.
    let resolvedName: string | null = name;
    if (m.named.size > 0 && gi) {
      resolvedName = null;
      for (const k of m.named.keys()) {
        // group order: named groups appear in pattern order; match by span text+position is unique enough here
        void k;
      }
      // Recompute by checking which named index aligns: use groups order vs named insertion is unreliable,
      // so derive names from groupIndices against named spans is not available; fall back to name found above.
    }
    void resolvedName;
    return {
      offset: cpOffset(input, gi ? gi[0] : m.index),
      length: cpOffset(input, gi ? gi[1] : m.index + m.text.length) - cpOffset(input, gi ? gi[0] : m.index),
      string: g,
      name,
    };
  });
  return {
    offset: cpOffset(input, m.index),
    length: codepointLength(m.text),
    string: m.text,
    captures,
  };
}

function namedCaptures(m: MatchInfo): { [key: string]: JqValue } {
  const out: { [key: string]: JqValue } = {};
  for (const [k, v] of m.named) out[k] = v ?? null;
  return out;
}

function requireString(v: JqValue, what: string): string {
  if (typeof v !== 'string') throw errRuntime(`${what} must be a string`);
  return v;
}

/* ------------------------------------------------------------------ */
/* Dates (UTC; mirrors jq_gmtime/jq_mktime/jq_strftime in value.blood) */
/* ------------------------------------------------------------------ */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function jqGmtime(sec: number): JqValue {
  const whole = Math.floor(sec);
  const d = new Date(whole * 1000);
  const secField = d.getUTCSeconds() + (sec - whole);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 0);
  const yday = Math.floor((d.getTime() - yearStart) / 86400000);
  return [
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    secField,
    d.getUTCDay(),
    yday,
  ];
}

function jqMktime(xs: JqValue[]): number {
  if (!Array.isArray(xs) || xs.length < 6) throw errRuntime('mktime requires broken-down time array');
  const nums = xs.map((x) => {
    if (typeof x !== 'number') throw errRuntime('mktime requires broken-down time array');
    return x;
  });
  const [y, mo, dd, h, mi, sec] = nums as number[];
  const wholeSec = Math.trunc(sec as number);
  return Date.UTC(y as number, mo as number, dd as number, h as number, mi as number, wholeSec) / 1000 + ((sec as number) - wholeSec);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function jqStrftime(sec: number, fmt: string): string {
  const whole = Math.floor(sec);
  const d = new Date(whole * 1000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  const wday = d.getUTCDay();
  const yday = Math.floor((d.getTime() - Date.UTC(year, 0, 0)) / 86400000);
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i] as string;
    if (c !== '%') {
      out += c;
      continue;
    }
    const n = fmt[++i] ?? '';
    switch (n) {
      case 'Y': out += String(year).padStart(4, '0'); break;
      case 'y': out += pad2(Math.abs(year) % 100); break;
      case 'm': out += pad2(month + 1); break;
      case 'd': out += pad2(day); break;
      case 'e': out += String(day).padStart(2, ' '); break;
      case 'H': out += pad2(hour); break;
      case 'k': out += String(hour).padStart(2, ' '); break;
      case 'I': out += pad2(hour12); break;
      case 'l': out += String(hour12).padStart(2, ' '); break;
      case 'M': out += pad2(minute); break;
      case 'S': out += pad2(second); break;
      case 'p': out += hour < 12 ? 'AM' : 'PM'; break;
      case 'P': out += hour < 12 ? 'am' : 'pm'; break;
      case 'j': out += String(yday).padStart(3, '0'); break;
      case 'a': out += DAYS_SHORT[wday] as string; break;
      case 'A': out += DAYS_LONG[wday] as string; break;
      case 'b': case 'h': out += MONTHS_SHORT[month] as string; break;
      case 'B': out += MONTHS_LONG[month] as string; break;
      case 'w': out += String(wday); break;
      case 'u': out += String(wday === 0 ? 7 : wday); break;
      case 's': out += String(whole); break;
      case 'F': out += `${String(year).padStart(4, '0')}-${pad2(month + 1)}-${pad2(day)}`; break;
      case 'T': out += `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`; break;
      case 'R': out += `${pad2(hour)}:${pad2(minute)}`; break;
      case 'r': out += `${pad2(hour12)}:${pad2(minute)}:${pad2(second)} ${hour < 12 ? 'AM' : 'PM'}`; break;
      case 'D': out += `${pad2(month + 1)}/${pad2(day)}/${pad2(Math.abs(year) % 100)}`; break;
      case 'z': out += '+0000'; break;
      case 'Z': out += 'UTC'; break;
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case '%': out += '%'; break;
      default: out += `%${n}`; break;
    }
  }
  return out;
}

function jqFromdateIso(s: string): number {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw errRuntime(`Invalid ISO8601 date: ${s}`);
  return t / 1000;
}

function jqTodateIso(sec: number): string {
  const ms = Math.round(sec * 1000);
  const iso = new Date(ms).toISOString();
  return iso.replace(/\.000Z$/, 'Z').replace(/(\.\d*[1-9])0+Z$/, '$1Z');
}

function streamEvents(v: JqValue, path: PathSeg[], out: JqValue[][]): void {
  // Mirrors to_stream_events in jq_blood/eval.blood: a non-empty container
  // emits its children's events, then one closing [path+lastKey] event.
  if (Array.isArray(v)) {
    if (v.length === 0) {
      out.push([cloneValue(path) as unknown as JqValue, []]);
      return;
    }
    v.forEach((x, i) => streamEvents(x, [...path, i], out));
    out.push([[...path, v.length - 1] as unknown as JqValue]);
    return;
  }
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length === 0) {
      out.push([cloneValue(path) as unknown as JqValue, {}]);
      return;
    }
    for (const k of keys) streamEvents(v[k] as JqValue, [...path, k], out);
    out.push([[...path, keys[keys.length - 1] as string] as unknown as JqValue]);
    return;
  }
  out.push([cloneValue(path) as unknown as JqValue, cloneValue(v)]);
}

/* ------------------------------------------------------------------ */
/* Builtins                                                            */
/* ------------------------------------------------------------------ */

function argSingle(prog: Program, args: number[], i: number, input: JqValue, env: Env, ctx: EvalCtx): JqValue {
  return evalSingle(prog, args[i] as number, input, env, ctx);
}

function argCollect(prog: Program, args: number[], i: number, input: JqValue, env: Env, ctx: EvalCtx): JqValue[] {
  return evalCollect(prog, args[i] as number, input, env, ctx);
}

function asNum(v: JqValue, what = 'expected number'): number {
  if (typeof v !== 'number') throw errRuntime(what);
  return v;
}

function asStr(v: JqValue, what = 'expected string'): string {
  if (typeof v !== 'string') throw errRuntime(what);
  return v;
}

function asArr(v: JqValue, what = 'expected array'): JqValue[] {
  if (!Array.isArray(v)) throw errRuntime(what);
  return v;
}

function sortedCopy(xs: JqValue[]): JqValue[] {
  return [...xs].sort(compareValues);
}

function sortByKeyFn(prog: Program, fNode: number, xs: JqValue[], env: Env, ctx: EvalCtx): JqValue[] {
  const decorated = xs.map((x) => ({ x, key: evalCollect(prog, fNode, x, env, ctx) }));
  decorated.sort((a, b) => compareValues(a.key, b.key));
  return decorated.map((d) => d.x);
}

function walkValue(prog: Program, fNode: number, v: JqValue, env: Env, ctx: EvalCtx): JqValue {
  tick(ctx);
  let transformed: JqValue;
  if (Array.isArray(v)) transformed = v.map((x) => walkValue(prog, fNode, x, env, ctx));
  else if (isObj(v)) {
    const out: { [key: string]: JqValue } = {};
    for (const k of Object.keys(v)) out[k] = walkValue(prog, fNode, v[k] as JqValue, env, ctx);
    transformed = out;
  } else transformed = cloneValue(v);
  return evalSingle(prog, fNode, transformed, env, ctx);
}

function flattenDepth(xs: JqValue[], depth: number): JqValue[] {
  const out: JqValue[] = [];
  for (const x of xs) {
    if (Array.isArray(x) && depth !== 0) out.push(...flattenDepth(x, depth - 1));
    else out.push(cloneValue(x));
  }
  return out;
}

function allPaths(v: JqValue, base: PathSeg[], leavesOnly: boolean, out: PathSeg[][]): void {
  if (Array.isArray(v)) {
    if (v.length === 0) {
      if (leavesOnly && base.length > 0) out.push(base);
      return;
    }
    v.forEach((x, i) => {
      const p = [...base, i];
      if (!leavesOnly) out.push(p);
      allPaths(x, p, leavesOnly, out);
    });
    return;
  }
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length === 0) {
      if (leavesOnly && base.length > 0) out.push(base);
      return;
    }
    for (const k of keys) {
      const p = [...base, k];
      if (!leavesOnly) out.push(p);
      allPaths(v[k] as JqValue, p, leavesOnly, out);
    }
    return;
  }
  if (leavesOnly && base.length > 0) out.push(base);
}

function pathExists(doc: JqValue, path: PathSeg[]): boolean {
  let cur: JqValue = doc;
  for (const seg of path) {
    if (typeof seg === 'string') {
      if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, seg)) return false;
      cur = cur[seg] as JqValue;
    } else {
      if (!Array.isArray(cur)) return false;
      const i = seg < 0 ? cur.length + seg : seg;
      if (i < 0 || i >= cur.length) return false;
      cur = cur[i] as JqValue;
    }
  }
  return true;
}

function regexArg(args: number[], idx: number, input: JqValue, env: Env, ctx: EvalCtx, prog: Program): string {
  return asStr(argSingle(prog, args, idx, input, env, ctx), 'regex pattern must be a string');
}

function flagsArg(args: number[], idx: number, input: JqValue, env: Env, ctx: EvalCtx, prog: Program): string {
  return asStr(argSingle(prog, args, idx, input, env, ctx), 'regex flags must be a string');
}

function evalBuiltin(
  prog: Program,
  name: string,
  args: number[],
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
  out: JqValue[],
): void {
  const key = `${name}/${args.length}`;
  const s0 = (): string => asStr(input, `${name} input must be a string`);
  const n0 = (): number => asNum(input, 'expected number');

  switch (key) {
    case 'empty/0':
      return;
    case 'not/0':
      pushOut(ctx, out, !truthy(input));
      return;
    case 'type/0':
      pushOut(ctx, out, jqType(input));
      return;
    case 'length/0': {
      if (input === null) pushOut(ctx, out, 0);
      else if (typeof input === 'number') pushOut(ctx, out, Math.abs(input));
      else if (typeof input === 'string') pushOut(ctx, out, codepointLength(input));
      else if (Array.isArray(input)) pushOut(ctx, out, input.length);
      else if (isObj(input)) pushOut(ctx, out, Object.keys(input).length);
      else throw errRuntime(`${jqType(input)} has no length`);
      return;
    }
    case 'utf8bytelength/0':
      pushOut(ctx, out, new TextEncoder().encode(s0()).length);
      return;
    case 'keys/0': {
      if (Array.isArray(input)) pushOut(ctx, out, input.map((_, i) => i));
      else if (isObj(input)) pushOut(ctx, out, Object.keys(input).sort());
      else throw errRuntime(`${jqType(input)} has no keys`);
      return;
    }
    case 'keys_unsorted/0': {
      if (Array.isArray(input)) pushOut(ctx, out, input.map((_, i) => i));
      else if (isObj(input)) pushOut(ctx, out, Object.keys(input));
      else throw errRuntime(`${jqType(input)} has no keys`);
      return;
    }
    case 'has/1': {
      const k = argSingle(prog, args, 0, input, env, ctx);
      if (typeof k === 'string' && isObj(input)) pushOut(ctx, out, Object.prototype.hasOwnProperty.call(input, k));
      else if (typeof k === 'number' && Array.isArray(input)) {
        const i = Math.trunc(k);
        pushOut(ctx, out, i >= 0 && i < input.length);
      } else throw errRuntime(`Cannot check whether ${jqType(input)} has a ${jqType(k)} key`);
      return;
    }
    case 'in/1': {
      const container = argSingle(prog, args, 0, input, env, ctx);
      if (typeof input === 'string' && isObj(container)) pushOut(ctx, out, Object.prototype.hasOwnProperty.call(container, input));
      else if (typeof input === 'number' && Array.isArray(container)) pushOut(ctx, out, Math.trunc(input) >= 0 && Math.trunc(input) < container.length);
      else throw errRuntime(`Cannot check whether ${jqType(container)} has a ${jqType(input)} key`);
      return;
    }
    case 'IN/1': {
      const vs = argCollect(prog, args, 0, input, env, ctx);
      pushOut(ctx, out, vs.some((v) => valuesEqual(v, input)));
      return;
    }
    case 'IN/2': {
      const srcs = argCollect(prog, args, 0, input, env, ctx);
      const ss = argCollect(prog, args, 1, input, env, ctx);
      pushOut(ctx, out, srcs.some((a) => ss.some((b) => valuesEqual(a, b))));
      return;
    }
    case 'env/0':
      pushOut(ctx, out, {});
      return;
    case 'now/0': {
      if (ctx.hasNow) pushOut(ctx, out, ctx.nowSecs);
      else throw errRuntime('now/0 requires Clock capability (see PORT_GAPS.md)');
      return;
    }
    case 'tostring/0':
      pushOut(ctx, out, toDisplayString(input));
      return;
    case 'tonumber/0': {
      if (typeof input === 'number') pushOut(ctx, out, input);
      else if (typeof input === 'string' && input.trim() !== '' && !Number.isNaN(Number(input))) pushOut(ctx, out, Number(input));
      else throw errRuntime(`${formatCompact(input, false, false)} cannot be parsed as a number`);
      return;
    }
    case 'toboolean/0': {
      if (typeof input === 'boolean') pushOut(ctx, out, input);
      else if (input === 'true') pushOut(ctx, out, true);
      else if (input === 'false') pushOut(ctx, out, false);
      else throw errRuntime(`${formatCompact(input, false, false)} is not a boolean`);
      return;
    }
    case 'tojson/0':
      pushOut(ctx, out, formatCompact(input, false, false));
      return;
    case 'fromjson/0': {
      const parsed = parseJsonStream(s0());
      if (parsed.length !== 1) throw errRuntime('fromjson requires a single JSON value');
      pushOut(ctx, out, parsed[0] as JqValue);
      return;
    }
    case 'ascii_upcase/0':
      pushOut(ctx, out, s0().replace(/[a-z]/g, (c) => c.toUpperCase()));
      return;
    case 'ascii_downcase/0':
      pushOut(ctx, out, s0().replace(/[A-Z]/g, (c) => c.toLowerCase()));
      return;
    case 'explode/0':
      pushOut(ctx, out, Array.from(s0()).map((c) => c.codePointAt(0) as number));
      return;
    case 'implode/0': {
      const xs = asArr(input, 'implode input must be an array');
      pushOut(ctx, out, xs.map((x) => String.fromCodePoint(asNum(x, 'implode entries must be numbers'))).join(''));
      return;
    }
    case 'add/0': {
      const xs = asArr(input, 'add input must be an array');
      let acc: JqValue = null;
      for (const x of xs) acc = jqAdd(acc, x);
      pushOut(ctx, out, acc);
      return;
    }
    case 'add/1': {
      let acc: JqValue = null;
      for (const x of argCollect(prog, args, 0, input, env, ctx)) acc = jqAdd(acc, x);
      pushOut(ctx, out, acc);
      return;
    }
    case 'any/0': {
      const xs = asArr(input);
      pushOut(ctx, out, xs.some(truthy));
      return;
    }
    case 'all/0': {
      const xs = asArr(input);
      pushOut(ctx, out, xs.every(truthy));
      return;
    }
    case 'any/1': {
      const xs = argCollect(prog, args, 0, input, env, ctx);
      pushOut(ctx, out, xs.some(truthy));
      return;
    }
    case 'all/1': {
      const xs = argCollect(prog, args, 0, input, env, ctx);
      pushOut(ctx, out, xs.every(truthy));
      return;
    }
    case 'any/2': {
      const xs = argCollect(prog, args, 0, input, env, ctx);
      pushOut(ctx, out, xs.some((x) => evalCollect(prog, args[1] as number, x, env, ctx).some(truthy)));
      return;
    }
    case 'all/2': {
      const xs = argCollect(prog, args, 0, input, env, ctx);
      pushOut(ctx, out, xs.every((x) => evalCollect(prog, args[1] as number, x, env, ctx).some(truthy)));
      return;
    }
    case 'sort/0':
      pushOut(ctx, out, sortedCopy(asArr(input, 'sort input must be an array')).map(cloneValue));
      return;
    case 'sort_by/1':
      pushOut(ctx, out, sortByKeyFn(prog, args[0] as number, asArr(input), env, ctx).map(cloneValue));
      return;
    case 'group_by/1': {
      const xs = sortByKeyFn(prog, args[0] as number, asArr(input), env, ctx);
      const groups: JqValue[][] = [];
      let curKey: JqValue[] | null = null;
      for (const x of xs) {
        const k = evalCollect(prog, args[0] as number, x, env, ctx);
        if (curKey === null || !valuesEqual(curKey, k)) {
          groups.push([]);
          curKey = k;
        }
        (groups[groups.length - 1] as JqValue[]).push(cloneValue(x));
      }
      pushOut(ctx, out, groups);
      return;
    }
    case 'unique/0': {
      const xs = sortedCopy(asArr(input));
      const dedup: JqValue[] = [];
      for (const x of xs) if (dedup.length === 0 || !valuesEqual(dedup[dedup.length - 1] as JqValue, x)) dedup.push(cloneValue(x));
      pushOut(ctx, out, dedup);
      return;
    }
    case 'unique_by/1': {
      const xs = sortByKeyFn(prog, args[0] as number, asArr(input), env, ctx);
      const dedup: JqValue[] = [];
      let lastKey: JqValue[] | null = null;
      for (const x of xs) {
        const k = evalCollect(prog, args[0] as number, x, env, ctx);
        if (lastKey === null || !valuesEqual(lastKey, k)) {
          dedup.push(cloneValue(x));
          lastKey = k;
        }
      }
      pushOut(ctx, out, dedup);
      return;
    }
    case 'min/0': {
      const xs = asArr(input);
      let best: JqValue = null;
      for (const x of xs) if (best === null || compareValues(x, best) < 0) best = x;
      pushOut(ctx, out, cloneValue(best));
      return;
    }
    case 'max/0': {
      const xs = asArr(input);
      let best: JqValue = null;
      for (const x of xs) if (best === null || compareValues(x, best) > 0) best = x;
      pushOut(ctx, out, cloneValue(best));
      return;
    }
    case 'min_by/1': {
      const xs = asArr(input);
      let best: JqValue = null;
      let bestKey: JqValue[] | null = null;
      for (const x of xs) {
        const k = evalCollect(prog, args[0] as number, x, env, ctx);
        if (bestKey === null || compareValues(k, bestKey) < 0) {
          best = x;
          bestKey = k;
        }
      }
      pushOut(ctx, out, cloneValue(best));
      return;
    }
    case 'max_by/1': {
      const xs = asArr(input);
      let best: JqValue = null;
      let bestKey: JqValue[] | null = null;
      for (const x of xs) {
        const k = evalCollect(prog, args[0] as number, x, env, ctx);
        if (bestKey === null || compareValues(k, bestKey) > 0) {
          best = x;
          bestKey = k;
        }
      }
      pushOut(ctx, out, cloneValue(best));
      return;
    }
    case 'reverse/0': {
      if (Array.isArray(input)) pushOut(ctx, out, [...input].reverse().map(cloneValue));
      else if (typeof input === 'string') pushOut(ctx, out, Array.from(input).reverse().join(''));
      else throw errRuntime(`${jqType(input)} cannot be reversed`);
      return;
    }
    case 'flatten/0': {
      const xs = asArr(input, 'flatten input must be an array');
      pushOut(ctx, out, flattenDepth(xs, -1));
      return;
    }
    case 'flatten/1': {
      const xs = asArr(input, 'flatten input must be an array');
      const d = Math.trunc(asNum(argSingle(prog, args, 0, input, env, ctx), 'flatten depth must be a number'));
      pushOut(ctx, out, flattenDepth(xs, d));
      return;
    }
    case 'contains/1':
      pushOut(ctx, out, containsDeep(input, argSingle(prog, args, 0, input, env, ctx)));
      return;
    case 'inside/1':
      pushOut(ctx, out, containsDeep(argSingle(prog, args, 0, input, env, ctx), input));
      return;
    case 'indices/1': {
      const needle = argSingle(prog, args, 0, input, env, ctx);
      const all = indicesOf(input, needle);
      pushOut(ctx, out, all);
      return;
    }
    case 'index/1': {
      const needle = argSingle(prog, args, 0, input, env, ctx);
      const all = indicesOf(input, needle);
      pushOut(ctx, out, all.length > 0 ? (all[0] as JqValue) : null);
      return;
    }
    case 'rindex/1': {
      const needle = argSingle(prog, args, 0, input, env, ctx);
      const all = indicesOf(input, needle);
      pushOut(ctx, out, all.length > 0 ? (all[all.length - 1] as JqValue) : null);
      return;
    }
    case 'startswith/1': {
      const p = asStr(argSingle(prog, args, 0, input, env, ctx));
      pushOut(ctx, out, s0().startsWith(p));
      return;
    }
    case 'endswith/1': {
      const p = asStr(argSingle(prog, args, 0, input, env, ctx));
      pushOut(ctx, out, s0().endsWith(p));
      return;
    }
    case 'ltrimstr/1': {
      const p = asStr(argSingle(prog, args, 0, input, env, ctx));
      const s = s0();
      pushOut(ctx, out, p !== '' && s.startsWith(p) ? s.slice(p.length) : s);
      return;
    }
    case 'rtrimstr/1': {
      const p = asStr(argSingle(prog, args, 0, input, env, ctx));
      const s = s0();
      pushOut(ctx, out, p !== '' && s.endsWith(p) ? s.slice(0, s.length - p.length) : s);
      return;
    }
    case 'trimstr/1': {
      const p = asStr(argSingle(prog, args, 0, input, env, ctx));
      const s = s0();
      if (p === '') pushOut(ctx, out, s);
      else if (s.startsWith(p)) pushOut(ctx, out, s.slice(p.length));
      else if (s.endsWith(p)) pushOut(ctx, out, s.slice(0, s.length - p.length));
      else pushOut(ctx, out, s);
      return;
    }
    case 'ltrim/0':
      pushOut(ctx, out, s0().trimStart());
      return;
    case 'rtrim/0':
      pushOut(ctx, out, s0().trimEnd());
      return;
    case 'trim/0':
      pushOut(ctx, out, s0().trim());
      return;
    case 'join/1': {
      const sep = asStr(argSingle(prog, args, 0, input, env, ctx), 'join separator must be a string');
      const xs = asArr(input, 'join input must be an array');
      const parts = xs.map((x) => {
        if (x === null) return '';
        if (typeof x === 'string') return x;
        if (typeof x === 'number' || typeof x === 'boolean') return String(x);
        throw errRuntime(`${jqType(x)} cannot be joined`);
      });
      pushOut(ctx, out, parts.join(sep));
      return;
    }
    case 'split/1': {
      const sep = argSingle(prog, args, 0, input, env, ctx);
      if (typeof sep !== 'string') throw errRuntime('split input and separator must be strings');
      pushOut(ctx, out, jqSplitStr(s0(), sep));
      return;
    }
    case 'split/2': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), flagsArg(args, 1, input, env, ctx, prog));
      pushOut(ctx, out, s0().split(spec.re));
      return;
    }
    case 'splits/1': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), '');
      for (const piece of s0().split(spec.re)) pushOut(ctx, out, piece);
      return;
    }
    case 'splits/2': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), flagsArg(args, 1, input, env, ctx, prog));
      for (const piece of s0().split(spec.re)) pushOut(ctx, out, piece);
      return;
    }
    case 'test/1': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), '');
      pushOut(ctx, out, spec.re.test(s0()));
      return;
    }
    case 'test/2': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), flagsArg(args, 1, input, env, ctx, prog));
      pushOut(ctx, out, spec.re.test(s0()));
      return;
    }
    case 'match/1': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), '');
      emitMatches(input, spec, out, ctx);
      return;
    }
    case 'match/2': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), flagsArg(args, 1, input, env, ctx, prog));
      emitMatches(input, spec, out, ctx);
      return;
    }
    case 'capture/1': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), '');
      emitCaptures(input, spec, out, ctx);
      return;
    }
    case 'capture/2': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), flagsArg(args, 1, input, env, ctx, prog));
      emitCaptures(input, spec, out, ctx);
      return;
    }
    case 'scan/1': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), '');
      emitScans(input, spec, out, ctx);
      return;
    }
    case 'scan/2': {
      const spec = buildRegex(regexArg(args, 0, input, env, ctx, prog), flagsArg(args, 1, input, env, ctx, prog));
      emitScans(input, spec, out, ctx);
      return;
    }
    case 'sub/2': {
      emitSub(prog, args, input, env, ctx, out, false, '');
      return;
    }
    case 'sub/3': {
      emitSub(prog, args, input, env, ctx, out, false, flagsArg(args, 2, input, env, ctx, prog));
      return;
    }
    case 'gsub/2': {
      emitSub(prog, args, input, env, ctx, out, true, '');
      return;
    }
    case 'gsub/3': {
      emitSub(prog, args, input, env, ctx, out, true, flagsArg(args, 2, input, env, ctx, prog));
      return;
    }
    case 'to_entries/0': {
      if (!isObj(input)) throw errRuntime(`Cannot iterate over ${input === null ? 'null' : jqType(input)}`);
      pushOut(ctx, out, Object.keys(input).map((k) => ({ key: k, value: cloneValue(input[k] as JqValue) })));
      return;
    }
    case 'from_entries/0': {
      const xs = asArr(input, 'from_entries input must be an array');
      const obj: { [key: string]: JqValue } = {};
      for (const e of xs) {
        if (isObj(e) && Object.prototype.hasOwnProperty.call(e, 'key')) {
          obj[String(e['key'])] = cloneValue((e['value'] ?? null) as JqValue);
        } else if (Array.isArray(e) && e.length >= 2) {
          obj[String(e[0])] = cloneValue(e[1] as JqValue);
        } else {
          throw errRuntime('from_entries entries must be objects with key/value');
        }
      }
      pushOut(ctx, out, obj);
      return;
    }
    case 'with_entries/1': {
      if (!isObj(input)) throw errRuntime(`Cannot iterate over ${input === null ? 'null' : jqType(input)}`);
      const entries = Object.keys(input).map((k) => ({ key: k, value: cloneValue(input[k] as JqValue) }));
      const mapped: JqValue[] = [];
      for (const e of entries) mapped.push(...evalCollect(prog, args[0] as number, e, env, ctx).map(cloneValue));
      const obj: { [key: string]: JqValue } = {};
      for (const e of mapped) {
        if (isObj(e) && Object.prototype.hasOwnProperty.call(e, 'key')) obj[String(e['key'])] = cloneValue((e['value'] ?? null) as JqValue);
        else if (Array.isArray(e) && e.length >= 2) obj[String(e[0])] = cloneValue(e[1] as JqValue);
        else throw errRuntime('with_entries entries must be objects with key/value');
      }
      pushOut(ctx, out, obj);
      return;
    }
    case 'map/1': {
      const f = args[0] as number;
      if (Array.isArray(input)) {
        pushOut(ctx, out, input.flatMap((x) => evalCollect(prog, f, x, env, ctx)).map(cloneValue));
      } else if (isObj(input)) {
        pushOut(ctx, out, Object.values(input).flatMap((x) => evalCollect(prog, f, x, env, ctx)).map(cloneValue));
      } else {
        throw errRuntime(`Cannot iterate over ${input === null ? 'null' : jqType(input)}`);
      }
      return;
    }
    case 'map_values/1': {
      const f = args[0] as number;
      if (Array.isArray(input)) {
        const res: JqValue[] = [];
        for (const x of input) {
          const vs = evalCollect(prog, f, x, env, ctx);
          if (vs.length > 0) res.push(cloneValue(vs[0] as JqValue));
        }
        pushOut(ctx, out, res);
      } else if (isObj(input)) {
        const res: { [key: string]: JqValue } = {};
        for (const k of Object.keys(input)) {
          const vs = evalCollect(prog, f, input[k] as JqValue, env, ctx);
          if (vs.length > 0) res[k] = cloneValue(vs[0] as JqValue);
        }
        pushOut(ctx, out, res);
      } else {
        pushOut(ctx, out, cloneValue(input));
      }
      return;
    }
    case 'select/1': {
      for (const v of evalCollect(prog, args[0] as number, input, env, ctx)) {
        if (truthy(v)) pushOut(ctx, out, cloneValue(input));
      }
      return;
    }
    case 'error/0':
      throw errRuntimeVal(input);
    case 'error/1':
      throw errRuntimeVal(argSingle(prog, args, 0, input, env, ctx));
    case 'halt/0':
      throw errHalt('', 0);
    case 'halt_error/0':
      throw errHalt(valToErrStr(input), 5);
    case 'halt_error/1': {
      const codeVal = argSingle(prog, args, 0, input, env, ctx);
      const code = typeof codeVal === 'number' ? Math.trunc(codeVal) : 5;
      throw errHalt(valToErrStr(input), code);
    }
    case 'debug/0': {
      ctx.stderr.push(`["DEBUG:",${formatCompact(input, false, false)}]`);
      pushOut(ctx, out, cloneValue(input));
      return;
    }
    case 'debug/1': {
      const dv = argSingle(prog, args, 0, input, env, ctx);
      ctx.stderr.push(`["DEBUG:",${formatCompact(dv, false, false)}]`);
      pushOut(ctx, out, cloneValue(input));
      return;
    }
    case 'range/1': {
      const to = asNum(argSingle(prog, args, 0, input, env, ctx), 'range bound must be a number');
      emitRange(0, to, 1, ctx, out);
      return;
    }
    case 'range/2': {
      const from = asNum(argSingle(prog, args, 0, input, env, ctx), 'range bound must be a number');
      const to = asNum(argSingle(prog, args, 1, input, env, ctx), 'range bound must be a number');
      emitRange(from, to, 1, ctx, out);
      return;
    }
    case 'range/3': {
      const from = asNum(argSingle(prog, args, 0, input, env, ctx), 'range bound must be a number');
      const to = asNum(argSingle(prog, args, 1, input, env, ctx), 'range bound must be a number');
      const by = asNum(argSingle(prog, args, 2, input, env, ctx), 'range bound must be a number');
      if (by === 0) throw errRuntime('range step must not be zero');
      emitRange(from, to, by, ctx, out);
      return;
    }
    case 'limit/2': {
      const nv = argSingle(prog, args, 0, input, env, ctx);
      const n = asNum(nv, 'limit count must be a number');
      if (n < 0) throw errRuntime("limit doesn't support negative count");
      const count = Math.trunc(n);
      // Cap the generator's own collection at `count` (mirrors Blood's
      // limit/2 save/restore of max_outputs) so infinite generators
      // terminate and the outer truncation flag is not poisoned.
      const savedMax = ctx.maxOutputs;
      ctx.maxOutputs = count;
      let produced: JqValue[] = [];
      try {
        produced = evalCollectWithFlag(prog, args[1] as number, input, env, ctx).values;
      } finally {
        ctx.maxOutputs = savedMax;
      }
      for (const v of produced) pushOut(ctx, out, v);
      return;
    }
    case 'skip/2': {
      const nv = argSingle(prog, args, 0, input, env, ctx);
      const n = Math.max(0, Math.trunc(asNum(nv, 'skip count must be a number')));
      const produced = evalCollect(prog, args[1] as number, input, env, ctx);
      for (const v of produced.slice(n)) pushOut(ctx, out, v);
      return;
    }
    case 'first/1': {
      const savedMax = ctx.maxOutputs;
      ctx.maxOutputs = 1;
      let vs: JqValue[] = [];
      try {
        vs = evalCollectWithFlag(prog, args[0] as number, input, env, ctx).values;
      } finally {
        ctx.maxOutputs = savedMax;
      }
      if (vs.length > 0) pushOut(ctx, out, vs[0] as JqValue);
      return;
    }
    case 'last/1': {
      const vs = argCollect(prog, args, 0, input, env, ctx);
      if (vs.length > 0) pushOut(ctx, out, vs[vs.length - 1] as JqValue);
      return;
    }
    case 'first/0':
      pushOut(ctx, out, cloneValue(getIndexValue(input, 0)));
      return;
    case 'last/0':
      pushOut(ctx, out, cloneValue(getIndexValue(input, -1)));
      return;
    case 'nth/1': {
      const n = Math.trunc(asNum(argSingle(prog, args, 0, input, env, ctx), 'nth index must be a number'));
      pushOut(ctx, out, cloneValue(getIndexValue(input, n)));
      return;
    }
    case 'nth/2': {
      const n = Math.trunc(asNum(argSingle(prog, args, 0, input, env, ctx), 'nth index must be a number'));
      const savedMax = ctx.maxOutputs;
      ctx.maxOutputs = n >= 0 ? n + 1 : 1;
      let vs: JqValue[] = [];
      try {
        vs = evalCollectWithFlag(prog, args[1] as number, input, env, ctx).values;
      } finally {
        ctx.maxOutputs = savedMax;
      }
      if (n >= 0 && n < vs.length) pushOut(ctx, out, vs[n] as JqValue);
      return;
    }
    case 'isempty/1': {
      try {
        const vs = argCollect(prog, args, 0, input, env, ctx);
        pushOut(ctx, out, vs.length === 0);
      } catch {
        pushOut(ctx, out, true);
      }
      return;
    }
    case 'recurse/0': {
      const walkRec = (v: JqValue): void => {
        if (ctx.truncated) return;
        pushOut(ctx, out, cloneValue(v));
        if (Array.isArray(v)) v.forEach(walkRec);
        else if (isObj(v)) Object.values(v).forEach(walkRec);
      };
      walkRec(input);
      return;
    }
    case 'recurse/1': {
      const rec = (v: JqValue): void => {
        if (ctx.truncated) return;
        pushOut(ctx, out, cloneValue(v));
        for (const nv of evalCollect(prog, args[0] as number, v, env, ctx)) rec(nv);
      };
      rec(input);
      return;
    }
    case 'recurse/2': {
      const rec = (v: JqValue): void => {
        if (ctx.truncated) return;
        const conds = evalCollect(prog, args[1] as number, v, env, ctx);
        if (!conds.some(truthy)) return;
        pushOut(ctx, out, cloneValue(v));
        for (const nv of evalCollect(prog, args[0] as number, v, env, ctx)) rec(nv);
      };
      rec(input);
      return;
    }
    case 'while/2': {
      let cur: JqValue = input;
      for (;;) {
        tick(ctx);
        if (!truthy(evalSingle(prog, args[0] as number, cur, env, ctx))) break;
        pushOut(ctx, out, cloneValue(cur));
        if (ctx.truncated) break;
        const nexts = evalCollect(prog, args[1] as number, cur, env, ctx);
        if (nexts.length === 0) break;
        cur = nexts[0] as JqValue;
      }
      return;
    }
    case 'until/2': {
      const rec = (v: JqValue): void => {
        if (ctx.truncated) return;
        tick(ctx);
        if (truthy(evalSingle(prog, args[0] as number, v, env, ctx))) {
          pushOut(ctx, out, cloneValue(v));
          return;
        }
        for (const nv of evalCollect(prog, args[1] as number, v, env, ctx)) rec(nv);
      };
      rec(input);
      return;
    }
    case 'repeat/1': {
      for (;;) {
        tick(ctx);
        const vs = evalCollect(prog, args[0] as number, input, env, ctx);
        for (const v of vs) pushOut(ctx, out, v);
        if (ctx.truncated) return;
      }
      return;
    }
    case 'walk/1':
      pushOut(ctx, out, walkValue(prog, args[0] as number, input, env, ctx));
      return;
    case 'transpose/0': {
      const rows = asArr(input, 'transpose input must be an array');
      const width = rows.reduce<number>((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0);
      const cols: JqValue[][] = [];
      for (let i = 0; i < width; i++) {
        cols.push(rows.map((r) => (Array.isArray(r) && i < r.length ? cloneValue(r[i] as JqValue) : null)));
      }
      pushOut(ctx, out, cols);
      return;
    }
    case 'combinations/0': {
      emitCombinations(asArr(input, 'combinations input must be an array'), ctx, out);
      return;
    }
    case 'combinations/1': {
      const rows = asArr(argSingle(prog, args, 0, input, env, ctx), 'combinations argument must be an array');
      emitCombinations(rows, ctx, out);
      return;
    }
    case 'bsearch/1': {
      const xs = asArr(input, 'bsearch input must be an array');
      const target = argSingle(prog, args, 0, input, env, ctx);
      let lo = 0;
      let hi = xs.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const c = compareValues(xs[mid] as JqValue, target);
        if (c < 0) lo = mid + 1;
        else if (c > 0) hi = mid;
        else {
          pushOut(ctx, out, mid);
          return;
        }
      }
      pushOut(ctx, out, -lo - 1);
      return;
    }
    case 'path/1': {
      for (const p of collectPaths(prog, args[0] as number, input, env, ctx)) {
        pushOut(ctx, out, cloneValue(p) as unknown as JqValue);
      }
      return;
    }
    case 'paths/0': {
      const ps: PathSeg[][] = [];
      allPaths(input, [], false, ps);
      for (const p of ps) pushOut(ctx, out, cloneValue(p) as unknown as JqValue);
      return;
    }
    case 'paths/1': {
      const ps: PathSeg[][] = [];
      allPaths(input, [], false, ps);
      for (const p of ps) {
        const v = getPathValue(input, p);
        if (evalCollect(prog, args[0] as number, v, env, ctx).some(truthy)) {
          pushOut(ctx, out, cloneValue(p) as unknown as JqValue);
        }
      }
      return;
    }
    case 'leaf_paths/0': {
      const ps: PathSeg[][] = [];
      allPaths(input, [], true, ps);
      for (const p of ps) pushOut(ctx, out, cloneValue(p) as unknown as JqValue);
      return;
    }
    case 'getpath/1': {
      const p = asArr(argSingle(prog, args, 0, input, env, ctx), 'path must be an array');
      const path = p.map((seg) => {
        if (typeof seg === 'string') return seg;
        if (typeof seg === 'number') return Math.trunc(seg);
        throw errRuntime('Invalid path segment');
      });
      pushOut(ctx, out, cloneValue(getPathValue(input, path)));
      return;
    }
    case 'setpath/2': {
      const p = asArr(argSingle(prog, args, 0, input, env, ctx), 'path must be an array');
      const path = p.map((seg) => {
        if (typeof seg === 'string') return seg;
        if (typeof seg === 'number') return Math.trunc(seg);
        throw errRuntime('Invalid path segment');
      });
      const v = argSingle(prog, args, 1, input, env, ctx);
      pushOut(ctx, out, setPathValue(input, path, v));
      return;
    }
    case 'delpaths/1': {
      const ps = asArr(argSingle(prog, args, 0, input, env, ctx), 'paths must be an array');
      let doc: JqValue = cloneValue(input);
      for (const p of ps) {
        const path = asArr(p, 'path must be an array').map((seg) => (typeof seg === 'string' ? seg : Math.trunc(asNum(seg, 'Invalid path segment'))));
        doc = deletePathValue(doc, path);
      }
      pushOut(ctx, out, doc);
      return;
    }
    case 'del/1': {
      let doc: JqValue = cloneValue(input);
      for (const path of collectPaths(prog, args[0] as number, input, env, ctx)) {
        doc = deletePathValue(doc, path);
      }
      pushOut(ctx, out, doc);
      return;
    }
    case 'pick/1': {
      let result: JqValue = {};
      for (const path of collectPaths(prog, args[0] as number, input, env, ctx)) {
        if (pathExists(input, path)) result = setPathValue(result, path, getPathValue(input, path));
      }
      pushOut(ctx, out, result);
      return;
    }
    case 'tostream/0': {
      const evs: JqValue[][] = [];
      streamEvents(input, [], evs);
      for (const e of evs) pushOut(ctx, out, e as unknown as JqValue);
      return;
    }
    case 'fromdate/0':
    case 'fromdateiso8601/0':
      pushOut(ctx, out, jqFromdateIso(requireString(input, 'fromdateiso8601 input')));
      return;
    case 'todate/0':
    case 'todateiso8601/0':
      pushOut(ctx, out, jqTodateIso(asNum(input, 'todateiso8601 input must be a number')));
      return;
    case 'gmtime/0':
    case 'localtime/0':
      pushOut(ctx, out, jqGmtime(asNum(input, `${name} input must be a number`)));
      return;
    case 'mktime/0':
      pushOut(ctx, out, jqMktime(asArr(input, 'mktime input must be an array')));
      return;
    case 'strftime/1':
    case 'strflocaltime/1': {
      const fmt = asStr(argSingle(prog, args, 0, input, env, ctx), 'strftime format must be a string');
      const sec = typeof input === 'number' ? input : jqMktime(asArr(input, 'strftime input must be a number or array'));
      pushOut(ctx, out, jqStrftime(sec, fmt));
      return;
    }
    case 'abs/0':
    case 'fabs/0':
      pushOut(ctx, out, Math.abs(n0()));
      return;
    case 'sin/0': pushOut(ctx, out, Math.sin(n0())); return;
    case 'cos/0': pushOut(ctx, out, Math.cos(n0())); return;
    case 'tan/0': pushOut(ctx, out, Math.tan(n0())); return;
    case 'asin/0': pushOut(ctx, out, Math.asin(n0())); return;
    case 'acos/0': pushOut(ctx, out, Math.acos(n0())); return;
    case 'atan/0': pushOut(ctx, out, Math.atan(n0())); return;
    case 'sqrt/0': pushOut(ctx, out, Math.sqrt(n0())); return;
    case 'exp/0': pushOut(ctx, out, Math.exp(n0())); return;
    case 'exp2/0': pushOut(ctx, out, Math.pow(2, n0())); return;
    case 'log/0': pushOut(ctx, out, Math.log(n0())); return;
    case 'log2/0': pushOut(ctx, out, Math.log2(n0())); return;
    case 'log10/0': pushOut(ctx, out, Math.log10(n0())); return;
    case 'floor/0': pushOut(ctx, out, Math.floor(n0())); return;
    case 'ceil/0': pushOut(ctx, out, Math.ceil(n0())); return;
    case 'trunc/0': pushOut(ctx, out, Math.trunc(n0())); return;
    case 'round/0': {
      const n = n0();
      pushOut(ctx, out, Math.sign(n) * Math.floor(Math.abs(n) + 0.5));
      return;
    }
    case 'pow/2': {
      const a = asNum(argSingle(prog, args, 0, input, env, ctx));
      const b = asNum(argSingle(prog, args, 1, input, env, ctx));
      pushOut(ctx, out, Math.pow(a, b));
      return;
    }
    case 'atan2/2': {
      const y = asNum(argSingle(prog, args, 0, input, env, ctx));
      const x = asNum(argSingle(prog, args, 1, input, env, ctx));
      pushOut(ctx, out, Math.atan2(y, x));
      return;
    }
    case 'fmod/2': {
      const a = asNum(argSingle(prog, args, 0, input, env, ctx));
      const b = asNum(argSingle(prog, args, 1, input, env, ctx));
      pushOut(ctx, out, a % b);
      return;
    }
    case 'remainder/2': {
      const a = asNum(argSingle(prog, args, 0, input, env, ctx));
      const b = asNum(argSingle(prog, args, 1, input, env, ctx));
      pushOut(ctx, out, a - Math.round(a / b) * b);
      return;
    }
    case 'isnan/0':
      pushOut(ctx, out, typeof input === 'number' && Number.isNaN(input));
      return;
    case 'isinfinite/0':
      pushOut(ctx, out, typeof input === 'number' && !Number.isFinite(input));
      return;
    case 'isfinite/0':
      pushOut(ctx, out, typeof input === 'number' && Number.isFinite(input));
      return;
    case 'isnormal/0':
      pushOut(ctx, out, typeof input === 'number' && Number.isFinite(input) && input !== 0);
      return;
    case 'infinite/0':
      pushOut(ctx, out, Infinity);
      return;
    case 'nan/0':
      pushOut(ctx, out, NaN);
      return;
    case 'nulls/0':
      if (input === null) pushOut(ctx, out, null);
      return;
    case 'booleans/0':
      if (typeof input === 'boolean') pushOut(ctx, out, input);
      return;
    case 'numbers/0':
      if (typeof input === 'number') pushOut(ctx, out, input);
      return;
    case 'strings/0':
      if (typeof input === 'string') pushOut(ctx, out, input);
      return;
    case 'arrays/0':
      if (Array.isArray(input)) pushOut(ctx, out, cloneValue(input));
      return;
    case 'objects/0':
      if (isObj(input)) pushOut(ctx, out, cloneValue(input));
      return;
    case 'iterables/0':
      if (Array.isArray(input) || isObj(input)) pushOut(ctx, out, cloneValue(input));
      return;
    case 'scalars/0':
      if (!Array.isArray(input) && !isObj(input)) pushOut(ctx, out, cloneValue(input));
      return;
    case 'values/0':
      if (input !== null) pushOut(ctx, out, cloneValue(input));
      return;
    case 'finites/0':
      if (typeof input === 'number' && Number.isFinite(input)) pushOut(ctx, out, input);
      return;
    case 'normals/0':
      if (typeof input === 'number' && Number.isFinite(input) && input !== 0) pushOut(ctx, out, input);
      return;
    default:
      throw errRuntime(`${name}/${args.length} is not defined`);
  }
}

function indicesOf(input: JqValue, needle: JqValue): number[] {
  if (typeof input === 'string' && typeof needle === 'string') {
    if (needle === '') return [];
    const hay = Array.from(input);
    const ndl = Array.from(needle);
    const out: number[] = [];
    for (let i = 0; i + ndl.length <= hay.length; i++) {
      if (ndl.every((c, j) => hay[i + j] === c)) out.push(i);
    }
    return out;
  }
  if (Array.isArray(input)) {
    const out: number[] = [];
    if (Array.isArray(needle)) {
      for (let i = 0; i + needle.length <= input.length; i++) {
        if (needle.every((n, j) => valuesEqual(input[i + j] as JqValue, n))) out.push(i);
      }
    } else {
      input.forEach((x, i) => {
        if (valuesEqual(x, needle)) out.push(i);
      });
    }
    return out;
  }
  throw errRuntime(`Cannot get indices of ${jqType(input)}`);
}

function emitMatches(input: JqValue, spec: RegexSpec, out: JqValue[], ctx: EvalCtx): void {
  const s = requireString(input, 'match input');
  const ms = findMatches(s, spec, false);
  if (spec.global) {
    for (const m of ms) pushOut(ctx, out, matchObject(s, m));
  } else if (ms.length > 0) {
    pushOut(ctx, out, matchObject(s, ms[0] as MatchInfo));
  } else {
    pushOut(ctx, out, null);
  }
}

function emitCaptures(input: JqValue, spec: RegexSpec, out: JqValue[], ctx: EvalCtx): void {
  const s = requireString(input, 'capture input');
  const ms = findMatches(s, spec, false);
  if (spec.global) {
    pushOut(ctx, out, ms.map((m) => namedCaptures(m)));
  } else {
    pushOut(ctx, out, ms.length > 0 ? namedCaptures(ms[0] as MatchInfo) : null);
  }
}

function emitScans(input: JqValue, spec: RegexSpec, out: JqValue[], ctx: EvalCtx): void {
  const s = requireString(input, 'scan input');
  const gspec: RegexSpec = { re: forceGlobal(spec.re), global: true };
  for (const m of findMatches(s, gspec, false)) {
    if (m.groups.length > 0) pushOut(ctx, out, m.groups.map((g) => g ?? null));
    else pushOut(ctx, out, m.text);
  }
}

function forceGlobal(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
}

function emitSub(
  prog: Program,
  args: number[],
  input: JqValue,
  env: Env,
  ctx: EvalCtx,
  out: JqValue[],
  global: boolean,
  flags: string,
): void {
  const s = requireString(input, 'sub input');
  const pat = regexArg(args, 0, input, env, ctx, prog);
  const spec = buildRegex(pat, global ? (flags.includes('g') ? flags : flags + 'g') : flags);
  const ms = findMatches(s, { re: forceGlobal(spec.re), global: true }, false);
  if (ms.length === 0) {
    pushOut(ctx, out, s);
    return;
  }
  let result = '';
  let last = 0;
  const count = global ? ms.length : 1;
  for (let i = 0; i < count; i++) {
    const m = ms[i] as MatchInfo;
    result += s.slice(last, m.index);
    const replInput = namedCaptures(m);
    const replVals = evalCollect(prog, args[1] as number, replInput, env, ctx);
    for (const rv of replVals) result += toDisplayString(rv);
    last = m.index + m.text.length;
  }
  result += s.slice(last);
  pushOut(ctx, out, result);
}

function emitRange(from: number, to: number, by: number, ctx: EvalCtx, out: JqValue[]): void {
  let x = from;
  let guard = 0;
  while (by > 0 ? x < to : x > to) {
    pushOut(ctx, out, x);
    if (ctx.truncated) return;
    x += by;
    if (++guard > 10000000) throw errRuntime('range iteration limit exceeded');
  }
}

function emitCombinations(rows: JqValue[], ctx: EvalCtx, out: JqValue[]): void {
  const rec = (idx: number, acc: JqValue[]): void => {
    if (ctx.truncated) return;
    if (idx >= rows.length) {
      pushOut(ctx, out, [...acc]);
      return;
    }
    const row = asArr(rows[idx] as JqValue, 'combinations expects array of arrays');
    for (const x of row) rec(idx + 1, [...acc, cloneValue(x)]);
  };
  rec(0, []);
}

/* ------------------------------------------------------------------ */
/* runJq (mirrors run_jq in jq_blood/runner.blood)                     */
/* ------------------------------------------------------------------ */

function splitRawLines(raw: string): string[] {
  if (raw === '') return [];
  let end = raw.length;
  if (raw[end - 1] === '\n') end--;
  if (end > 0 && raw[end - 1] === '\r') end--;
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < end; i++) {
    if (raw[i] === '\n') {
      const lineEnd = i > start && raw[i - 1] === '\r' ? i - 1 : i;
      lines.push(raw.slice(start, lineEnd));
      start = i + 1;
    }
  }
  lines.push(raw.slice(start, end));
  return lines;
}

function isBlank(s: string): boolean {
  return /^[ \t\r\n]*$/.test(s);
}

export function runJq(filter: string, rawInput: string, opts: JqOptions): JqRunResult {
  const started = performance.now();
  const done = (r: Omit<JqRunResult, 'durationMs'>): JqRunResult => ({
    ...r,
    durationMs: performance.now() - started,
  });
  const empty = (exitCode: number, error: string | null): JqRunResult =>
    done({ outputs: [], formatted: '', stderr: [], error, exitCode, truncated: false });

  if (isBlank(filter)) return empty(0, null);

  let prog: Program;
  try {
    prog = parseFilter(filter);
  } catch (e) {
    return empty(3, e instanceof JqError ? e.message : String(e));
  }

  const inputs: JqValue[] = [];
  let parseErr: string | null = null;
  if (opts.nullInput) {
    inputs.push(null);
  } else if (opts.rawInput) {
    if (opts.slurp) inputs.push(rawInput);
    else for (const line of splitRawLines(rawInput)) inputs.push(line);
  } else {
    try {
      const parsed = parseJsonStream(rawInput);
      if (opts.stream) {
        const evs: JqValue[] = [];
        for (const v of parsed) {
          const list: JqValue[][] = [];
          streamEvents(v, [], list);
          for (const e of list) evs.push(e as unknown as JqValue);
        }
        if (opts.slurp) inputs.push(evs);
        else inputs.push(...evs);
      } else if (opts.slurp) {
        inputs.push(parsed);
      } else {
        inputs.push(...parsed);
      }
    } catch (e) {
      parseErr = e instanceof JqError ? e.message : String(e);
    }
  }

  if (parseErr !== null) return empty(4, parseErr);

  const unlimited = Boolean(opts.unlimited);
  const ctx = makeCtx(unlimited);
  const vars = new Map<string, JqValue>();
  for (const [k, v] of Object.entries(opts.args)) vars.set(k, v);
  for (const [k, v] of Object.entries(opts.argJson)) vars.set(k, cloneValue(v));
  const env: Env = { vars, defs: new Map() };

  const allOutputs: JqValue[] = [];
  const allStderr: string[] = [];
  let truncated = false;
  let errorMsg: string | null = null;
  let exitCode = 0;

  for (const input of inputs) {
    const perCtx: EvalCtx = { ...ctx, stderr: [] };
    try {
      const { values: res, truncated: hitCap } = evalCollectWithFlag(prog, prog.root, input, env, perCtx);
      for (const v of res) allOutputs.push(v);
      allStderr.push(...perCtx.stderr);
      if (hitCap) {
        truncated = true;
        break;
      }
    } catch (e) {
      allStderr.push(...perCtx.stderr);
      if (e instanceof JqError) {
        if (e.kind === 'halt') {
          if (e.message !== '') errorMsg = e.message;
        } else {
          errorMsg = `jq: error: ${e.message}`;
        }
        exitCode = e.exitCode;
      } else {
        errorMsg = `jq: error: ${e instanceof Error ? e.message : String(e)}`;
        exitCode = 5;
      }
      break;
    }
  }

  const sep = opts.joinOutput ? '' : '\n';
  const formatted = allOutputs.map((v) => formatValue(v, opts)).join(sep);

  if (truncated && errorMsg === null) {
    errorMsg = 'jq: error: Output truncated at max_outputs safety cap (5000); pass --unlimited for large streams';
    exitCode = 5;
  }
  if (opts.exitStatus && errorMsg === null) {
    if (allOutputs.length === 0) exitCode = 4;
    else exitCode = truthy(allOutputs[allOutputs.length - 1] as JqValue) ? 0 : 1;
  }

  return done({
    outputs: allOutputs,
    formatted,
    stderr: allStderr,
    error: errorMsg,
    exitCode,
    truncated,
  });
}

/* ------------------------------------------------------------------ */
/* buildCliCommand (PlaygroundView "copy as CLI" helper)               */
/* ------------------------------------------------------------------ */

function shellQuote(s: string): string {
  if (s === '') return "''";
  if (/^[A-Za-z0-9_\-./:=]+$/.test(s)) return s;
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

export function buildCliCommand(filter: string, opts: JqOptions): string {
  const parts: string[] = ['jq'];
  if (opts.nullInput) parts.push('-n');
  if (opts.rawInput) parts.push('-R');
  if (opts.slurp) parts.push('-s');
  if (opts.compact) parts.push('-c');
  if (opts.rawOutput) parts.push('-r');
  if (opts.joinOutput) parts.push('-j');
  if (opts.sortKeys) parts.push('-S');
  if (opts.asciiOutput) parts.push('-a');
  if (opts.exitStatus) parts.push('-e');
  if (opts.colorOutput) parts.push('-C');
  if (opts.stream) parts.push('--stream');
  if (opts.tabIndent) parts.push('--tab');
  else if (!opts.compact && opts.indent !== 2) parts.push('--indent', String(opts.indent));
  for (const [k, v] of Object.entries(opts.args)) parts.push('--arg', shellQuote(k), shellQuote(v));
  for (const [k, v] of Object.entries(opts.argJson)) {
    parts.push('--argjson', shellQuote(k), shellQuote(formatCompact(v, false, false)));
  }
  parts.push(shellQuote(filter));
  return parts.join(' ');
}




