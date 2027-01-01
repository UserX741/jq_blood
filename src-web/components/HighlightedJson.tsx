import React, { useMemo } from 'react';

interface Props {
  text: string;
  colorize: boolean;
}

interface Token {
  kind: 'key' | 'string' | 'number' | 'bool' | 'null' | 'punct' | 'plain';
  text: string;
}

// Safe single-pass JSON tokenizer (no dangerouslySetInnerHTML)
function tokenizeJsonOutput(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];

    // String (check if followed by `:` to classify as object key)
    if (ch === '"') {
      let j = i + 1;
      let esc = false;
      while (j < len) {
        const c = text[j];
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') {
          j++;
          break;
        }
        j++;
      }
      const str = text.slice(i, j);
      let k = j;
      while (k < len && (text[k] === ' ' || text[k] === '\t')) k++;
      const isKey = text[k] === ':';
      tokens.push({ kind: isKey ? 'key' : 'string', text: str });
      i = j;
      continue;
    }

    // Number
    if (
      (ch >= '0' && ch <= '9') ||
      (ch === '-' && i + 1 < len && text[i + 1] >= '0' && text[i + 1] <= '9')
    ) {
      let j = i + 1;
      while (j < len && /[0-9.eE+\-]/.test(text[j])) j++;
      tokens.push({ kind: 'number', text: text.slice(i, j) });
      i = j;
      continue;
    }

    // Keywords
    if (text.startsWith('true', i) && !/[a-zA-Z0-9_]/.test(text[i + 4] ?? '')) {
      tokens.push({ kind: 'bool', text: 'true' });
      i += 4;
      continue;
    }
    if (text.startsWith('false', i) && !/[a-zA-Z0-9_]/.test(text[i + 5] ?? '')) {
      tokens.push({ kind: 'bool', text: 'false' });
      i += 5;
      continue;
    }
    if (text.startsWith('null', i) && !/[a-zA-Z0-9_]/.test(text[i + 4] ?? '')) {
      tokens.push({ kind: 'null', text: 'null' });
      i += 4;
      continue;
    }

    // Punctuation
    if ('{}[],:'.includes(ch)) {
      tokens.push({ kind: 'punct', text: ch });
      i++;
      continue;
    }

    // Whitespace / plain runs
    let j = i + 1;
    while (j < len && !'"{}[],:-0123456789tfn'.includes(text[j])) j++;
    tokens.push({ kind: 'plain', text: text.slice(i, j) });
    i = j;
  }

  return tokens;
}

const COLOR_MAP: Record<Token['kind'], string> = {
  key: 'text-blue-700 dark:text-sky-400 font-medium',
  string: 'text-emerald-700 dark:text-emerald-400',
  number: 'text-amber-700 dark:text-amber-300',
  bool: 'text-purple-700 dark:text-purple-400 font-medium',
  null: 'text-zinc-500 dark:text-zinc-500 font-medium',
  punct: 'text-zinc-600 dark:text-zinc-400',
  plain: '',
};

export const HighlightedJson: React.FC<Props> = ({ text, colorize }) => {
  const tokens = useMemo(() => {
    if (!colorize || text.length > 150_000) return null;
    return tokenizeJsonOutput(text);
  }, [text, colorize]);

  if (!tokens) {
    return (
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-zinc-900 dark:text-zinc-100">
        {text}
      </pre>
    );
  }

  return (
    <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed">
      {tokens.map((tok, idx) =>
        tok.kind === 'plain' ? (
          <React.Fragment key={idx}>{tok.text}</React.Fragment>
        ) : (
          <span key={idx} className={COLOR_MAP[tok.kind]}>
            {tok.text}
          </span>
        )
      )}
    </pre>
  );
};
