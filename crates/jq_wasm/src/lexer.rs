use crate::types::JqErr;

#[derive(Debug, Clone, PartialEq)]
pub enum TokKind {
    Dot,
    DotDot,
    Pipe,
    Comma,
    Semicolon,
    Colon,
    Question,
    LParen,
    RParen,
    LBracket,
    RBracket,
    LBrace,
    RBrace,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Eq,
    EqEq,
    Neq,
    Lt,
    Le,
    Gt,
    Ge,
    Alt,
    UpdatePipe,
    PlusEq,
    MinusEq,
    StarEq,
    SlashEq,
    PercentEq,
    AltEq,
    Ident(String),
    Var(String),
    Num(f64),
    Str(String),
    Eof,
}

#[derive(Debug, Clone)]
pub struct Token {
    pub kind: TokKind,
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn parse_string(src: &str, mut i: usize) -> Result<(String, usize), JqErr> {
    let bytes = src.as_bytes();
    i += 1; // skip opening '"'
    let mut out = String::new();
    while i < bytes.len() {
        let ch = src[i..].chars().next().unwrap();
        i += ch.len_utf8();
        if ch == '"' {
            return Ok((out, i));
        }
        if ch == '\\' {
            let esc = src[i..]
                .chars()
                .next()
                .ok_or_else(|| JqErr::syntax("Unterminated escape sequence"))?;
            i += esc.len_utf8();
            match esc {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                '/' => out.push('/'),
                'b' => out.push('\x08'),
                'f' => out.push('\x0c'),
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                'u' => {
                    if i + 4 > bytes.len() {
                        return Err(JqErr::syntax("Incomplete \\u escape"));
                    }
                    let hex = &src[i..i + 4];
                    i += 4;
                    let code = u16::from_str_radix(hex, 16)
                        .map_err(|_| JqErr::syntax("Invalid \\u escape"))?;
                    if (0xd800..=0xdbff).contains(&code)
                        && i + 6 <= bytes.len()
                        && &src[i..i + 2] == "\\u"
                    {
                        let lo = u16::from_str_radix(&src[i + 2..i + 6], 16)
                            .map_err(|_| JqErr::syntax("Invalid surrogate pair"))?;
                        i += 6;
                        let full = 0x10000 + (((code as u32 - 0xd800) << 10) | (lo as u32 - 0xdc00));
                        if let Some(c) = char::from_u32(full) {
                            out.push(c);
                        }
                    } else if let Some(c) = char::from_u32(code as u32) {
                        out.push(c);
                    }
                }
                other => out.push(other),
            }
        } else {
            out.push(ch);
        }
    }
    Err(JqErr::syntax("Unterminated string literal"))
}

pub fn tokenize(src: &str) -> Result<Vec<Token>, JqErr> {
    let bytes = src.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'#' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        let next = bytes.get(i + 1).copied();
        let next2 = bytes.get(i + 2).copied();

        let tok = match (b, next, next2) {
            (b'.', Some(b'.'), _) => {
                i += 2;
                TokKind::DotDot
            }
            (b'.', Some(c), _) if c.is_ascii_digit() => {
                let start = i;
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
                    i += 1;
                    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                        i += 1;
                    }
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                let n: f64 = src[start..i]
                    .parse()
                    .map_err(|_| JqErr::syntax("Invalid number literal"))?;
                TokKind::Num(n)
            }
            (b'.', _, _) => {
                i += 1;
                TokKind::Dot
            }
            (b'|', Some(b'='), _) => {
                i += 2;
                TokKind::UpdatePipe
            }
            (b'|', _, _) => {
                i += 1;
                TokKind::Pipe
            }
            (b'/', Some(b'/'), Some(b'=')) => {
                i += 3;
                TokKind::AltEq
            }
            (b'/', Some(b'/'), _) => {
                i += 2;
                TokKind::Alt
            }
            (b'/', Some(b'='), _) => {
                i += 2;
                TokKind::SlashEq
            }
            (b'/', _, _) => {
                i += 1;
                TokKind::Slash
            }
            (b'=', Some(b'='), _) => {
                i += 2;
                TokKind::EqEq
            }
            (b'=', _, _) => {
                i += 1;
                TokKind::Eq
            }
            (b'!', Some(b'='), _) => {
                i += 2;
                TokKind::Neq
            }
            (b'<', Some(b'='), _) => {
                i += 2;
                TokKind::Le
            }
            (b'<', _, _) => {
                i += 1;
                TokKind::Lt
            }
            (b'>', Some(b'='), _) => {
                i += 2;
                TokKind::Ge
            }
            (b'>', _, _) => {
                i += 1;
                TokKind::Gt
            }
            (b'+', Some(b'='), _) => {
                i += 2;
                TokKind::PlusEq
            }
            (b'+', _, _) => {
                i += 1;
                TokKind::Plus
            }
            (b'-', Some(b'='), _) => {
                i += 2;
                TokKind::MinusEq
            }
            (b'-', _, _) => {
                i += 1;
                TokKind::Minus
            }
            (b'*', Some(b'='), _) => {
                i += 2;
                TokKind::StarEq
            }
            (b'*', _, _) => {
                i += 1;
                TokKind::Star
            }
            (b'%', Some(b'='), _) => {
                i += 2;
                TokKind::PercentEq
            }
            (b'%', _, _) => {
                i += 1;
                TokKind::Percent
            }
            (b',', _, _) => {
                i += 1;
                TokKind::Comma
            }
            (b';', _, _) => {
                i += 1;
                TokKind::Semicolon
            }
            (b':', _, _) => {
                i += 1;
                TokKind::Colon
            }
            (b'?', _, _) => {
                i += 1;
                TokKind::Question
            }
            (b'(', _, _) => {
                i += 1;
                TokKind::LParen
            }
            (b')', _, _) => {
                i += 1;
                TokKind::RParen
            }
            (b'[', _, _) => {
                i += 1;
                TokKind::LBracket
            }
            (b']', _, _) => {
                i += 1;
                TokKind::RBracket
            }
            (b'{', _, _) => {
                i += 1;
                TokKind::LBrace
            }
            (b'}', _, _) => {
                i += 1;
                TokKind::RBrace
            }
            (b'"', _, _) => {
                let (s, ni) = parse_string(src, i)?;
                i = ni;
                TokKind::Str(s)
            }
            (b'$', Some(c), _) if is_ident_start(c) => {
                let start = i + 1;
                i = start + 1;
                while i < bytes.len() && is_ident_cont(bytes[i]) {
                    i += 1;
                }
                TokKind::Var(src[start..i].to_string())
            }
            (b'@', Some(c), _) if is_ident_start(c) => {
                let start = i;
                i += 2;
                while i < bytes.len() && is_ident_cont(bytes[i]) {
                    i += 1;
                }
                TokKind::Ident(src[start..i].to_string())
            }
            (c, _, _) if c.is_ascii_digit() => {
                let start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b'.' && bytes.get(i + 1).is_some_and(|d| d.is_ascii_digit()) {
                    i += 1;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
                    i += 1;
                    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                        i += 1;
                    }
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                let n: f64 = src[start..i]
                    .parse()
                    .map_err(|_| JqErr::syntax("Invalid number literal"))?;
                TokKind::Num(n)
            }
            (c, _, _) if is_ident_start(c) => {
                let start = i;
                i += 1;
                while i < bytes.len() && is_ident_cont(bytes[i]) {
                    i += 1;
                }
                TokKind::Ident(src[start..i].to_string())
            }
            _ => {
                let ch = src[i..].chars().next().unwrap();
                return Err(JqErr::syntax(format!("Unexpected character '{}'", ch)));
            }
        };
        out.push(Token { kind: tok });
    }
    out.push(Token { kind: TokKind::Eof });
    Ok(out)
}
