use std::cmp::Ordering;
use std::fmt::Write;

use crate::types::{JqErr, JqOptions};

/// Order-preserving JSON value mirroring `jq_blood` / `src-web/jq`.
#[derive(Debug, Clone)]
pub enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Vec<(String, Value)>),
}

impl Value {
    #[inline]
    pub fn jq_type(&self) -> &'static str {
        match self {
            Value::Null => "null",
            Value::Bool(_) => "boolean",
            Value::Num(_) => "number",
            Value::Str(_) => "string",
            Value::Arr(_) => "array",
            Value::Obj(_) => "object",
        }
    }

    #[inline]
    pub fn truthy(&self) -> bool {
        !matches!(self, Value::Null | Value::Bool(false))
    }

    #[inline]
    pub fn obj_get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    #[inline]
    pub fn obj_set(entries: &mut Vec<(String, Value)>, key: String, val: Value) {
        if let Some((_, existing)) = entries.iter_mut().find(|(k, _)| *k == key) {
            *existing = val;
        } else {
            entries.push((key, val));
        }
    }
}

#[inline]
fn type_rank(v: &Value) -> u8 {
    match v {
        Value::Null => 0,
        Value::Bool(false) => 1,
        Value::Bool(true) => 2,
        Value::Num(_) => 3,
        Value::Str(_) => 4,
        Value::Arr(_) => 5,
        Value::Obj(_) => 6,
    }
}

pub fn jq_cmp(a: &Value, b: &Value) -> Ordering {
    let ra = type_rank(a);
    let rb = type_rank(b);
    if ra != rb {
        return ra.cmp(&rb);
    }
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => {
            if x.is_nan() && y.is_nan() {
                Ordering::Equal
            } else if x.is_nan() {
                Ordering::Less
            } else if y.is_nan() {
                Ordering::Greater
            } else {
                x.partial_cmp(y).unwrap_or(Ordering::Equal)
            }
        }
        (Value::Str(x), Value::Str(y)) => x.cmp(y),
        (Value::Arr(xs), Value::Arr(ys)) => {
            for (x, y) in xs.iter().zip(ys.iter()) {
                let c = jq_cmp(x, y);
                if c != Ordering::Equal {
                    return c;
                }
            }
            xs.len().cmp(&ys.len())
        }
        (Value::Obj(xa), Value::Obj(xb)) => {
            let mut ka: Vec<&str> = xa.iter().map(|(k, _)| k.as_str()).collect();
            let mut kb: Vec<&str> = xb.iter().map(|(k, _)| k.as_str()).collect();
            ka.sort_unstable();
            kb.sort_unstable();
            let kc = ka.cmp(&kb);
            if kc != Ordering::Equal {
                return kc;
            }
            for k in ka {
                let va = xa.iter().find(|(ek, _)| ek == k).map(|(_, v)| v).unwrap();
                let vb = xb.iter().find(|(ek, _)| ek == k).map(|(_, v)| v).unwrap();
                let vc = jq_cmp(va, vb);
                if vc != Ordering::Equal {
                    return vc;
                }
            }
            Ordering::Equal
        }
        _ => Ordering::Equal,
    }
}

pub fn jq_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Num(x), Value::Num(y)) => x == y,
        (Value::Str(x), Value::Str(y)) => x == y,
        (Value::Arr(xs), Value::Arr(ys)) => {
            xs.len() == ys.len() && xs.iter().zip(ys.iter()).all(|(x, y)| jq_eq(x, y))
        }
        (Value::Obj(xa), Value::Obj(xb)) => {
            if xa.len() != xb.len() {
                return false;
            }
            xa.iter().all(|(k, va)| {
                xb.iter()
                    .find(|(bk, _)| bk == k)
                    .map(|(_, vb)| jq_eq(va, vb))
                    .unwrap_or(false)
            })
        }
        _ => false,
    }
}

pub fn jq_split_str(s: &str, sep: &str) -> Vec<Value> {
    if s.is_empty() {
        return Vec::new();
    }
    if sep.is_empty() {
        return s.chars().map(|c| Value::Str(c.to_string())).collect();
    }
    s.split(sep).map(|p| Value::Str(p.to_string())).collect()
}

pub fn jq_slice(target: &Value, start: Option<f64>, end: Option<f64>) -> Result<Value, JqErr> {
    if matches!(target, Value::Null) {
        return Ok(Value::Null);
    }
    let norm = |v: Option<f64>, default: i64, len: i64, ceil_mode: bool| -> i64 {
        let mut i = match v {
            None => default,
            Some(n) => {
                if ceil_mode {
                    n.ceil() as i64
                } else {
                    n.floor() as i64
                }
            }
        };
        if i < 0 {
            i += len;
        }
        i.clamp(0, len)
    };
    match target {
        Value::Arr(xs) => {
            let len = xs.len() as i64;
            let s = norm(start, 0, len, false) as usize;
            let e = norm(end, len, len, true) as usize;
            if e <= s {
                Ok(Value::Arr(Vec::new()))
            } else {
                Ok(Value::Arr(xs[s..e].to_vec()))
            }
        }
        Value::Str(text) => {
            let chars: Vec<char> = text.chars().collect();
            let len = chars.len() as i64;
            let s = norm(start, 0, len, false) as usize;
            let e = norm(end, len, len, true) as usize;
            if e <= s {
                Ok(Value::Str(String::new()))
            } else {
                Ok(Value::Str(chars[s..e].iter().collect()))
            }
        }
        _ => Err(JqErr::runtime(format!("Cannot slice {}", target.jq_type()))),
    }
}

pub fn jq_add(a: Value, b: Value) -> Result<Value, JqErr> {
    match (a, b) {
        (Value::Null, other) | (other, Value::Null) => Ok(other),
        (Value::Num(x), Value::Num(y)) => Ok(Value::Num(x + y)),
        (Value::Str(mut x), Value::Str(y)) => {
            x.push_str(&y);
            Ok(Value::Str(x))
        }
        (Value::Arr(mut xs), Value::Arr(ys)) => {
            xs.extend(ys);
            Ok(Value::Arr(xs))
        }
        (Value::Obj(mut xa), Value::Obj(xb)) => {
            for (k, v) in xb {
                Value::obj_set(&mut xa, k, v);
            }
            Ok(Value::Obj(xa))
        }
        (x, y) => Err(JqErr::runtime(format!(
            "{} and {} cannot be added",
            x.jq_type(),
            y.jq_type()
        ))),
    }
}

pub fn jq_sub(a: Value, b: Value) -> Result<Value, JqErr> {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Ok(Value::Num(x - y)),
        (Value::Arr(xs), Value::Arr(ys)) => Ok(Value::Arr(
            xs.into_iter().filter(|x| !ys.iter().any(|y| jq_eq(x, y))).collect(),
        )),
        (x, y) => Err(JqErr::runtime(format!(
            "{} and {} cannot be subtracted",
            x.jq_type(),
            y.jq_type()
        ))),
    }
}

fn merge_deep(mut a: Vec<(String, Value)>, b: Vec<(String, Value)>) -> Vec<(String, Value)> {
    for (k, bv) in b {
        if let Some((_, av)) = a.iter_mut().find(|(ak, _)| *ak == k) {
            if let (Value::Obj(ao), Value::Obj(bo)) = (av.clone(), bv.clone()) {
                *av = Value::Obj(merge_deep(ao, bo));
                continue;
            }
            *av = bv;
        } else {
            a.push((k, bv));
        }
    }
    a
}

pub fn jq_mul(a: Value, b: Value) -> Result<Value, JqErr> {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Ok(Value::Num(x * y)),
        (Value::Str(s), Value::Num(n)) | (Value::Num(n), Value::Str(s)) => {
            const MAX_STR_REPEAT_BYTES: usize = 64 * 1024 * 1024;
            if n <= 0.0 || n.is_nan() {
                Ok(Value::Null)
            } else if s.is_empty() {
                Ok(Value::Str(String::new()))
            } else if !n.is_finite() || n.floor() > (MAX_STR_REPEAT_BYTES / s.len()) as f64 {
                Err(JqErr::runtime("String multiplication exceeds memory limit"))
            } else {
                Ok(Value::Str(s.repeat(n.floor() as usize)))
            }
        }
        (Value::Obj(xa), Value::Obj(xb)) => Ok(Value::Obj(merge_deep(xa, xb))),
        (x, y) => Err(JqErr::runtime(format!(
            "{} and {} cannot be multiplied",
            x.jq_type(),
            y.jq_type()
        ))),
    }
}

pub fn jq_div(a: Value, b: Value) -> Result<Value, JqErr> {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => {
            if y == 0.0 {
                Err(JqErr::runtime(format!(
                    "number ({}) and number (0) cannot be divided because the divisor is zero",
                    format_number(x)
                )))
            } else {
                Ok(Value::Num(x / y))
            }
        }
        (Value::Str(sa), Value::Str(sb)) => Ok(Value::Arr(jq_split_str(&sa, &sb))),
        (x, y) => Err(JqErr::runtime(format!(
            "{} and {} cannot be divided",
            x.jq_type(),
            y.jq_type()
        ))),
    }
}

pub fn jq_mod(a: Value, b: Value) -> Result<Value, JqErr> {
    match (a, b) {
        (Value::Num(na), Value::Num(nb)) => {
            let yb = nb as i64;
            if yb == 0 {
                return Err(JqErr::runtime(format!(
                    "number ({}) and number ({}) cannot be divided (remainder) because the divisor is zero",
                    format_number(na),
                    format_number(nb)
                )));
            }
            let xa = na as i64;
            if xa == i64::MIN && yb == -1 {
                return Ok(Value::Num(0.0));
            }
            Ok(Value::Num((xa % yb) as f64))
        }
        (x, y) => Err(JqErr::runtime(format!(
            "{} and {} cannot be divided (remainder)",
            x.jq_type(),
            y.jq_type()
        ))),
    }
}

pub fn jq_contains(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Str(sa), Value::Str(sb)) => sa.contains(sb.as_str()),
        (Value::Arr(xa), Value::Arr(xb)) => {
            xb.iter().all(|eb| xa.iter().any(|ea| jq_contains(ea, eb)))
        }
        (Value::Obj(xa), Value::Obj(xb)) => xb.iter().all(|(kb, vb)| {
            xa.iter()
                .find(|(ka, _)| ka == kb)
                .map(|(_, va)| jq_contains(va, vb))
                .unwrap_or(false)
        }),
        _ => jq_eq(a, b),
    }
}

#[inline]
pub fn format_number(n: f64) -> String {
    let mut out = String::with_capacity(24);
    push_number(&mut out, n);
    out
}

#[inline]
fn push_i64_fast(out: &mut String, mut n: i64) {
    if n == 0 {
        out.push('0');
        return;
    }
    let mut buf = [0u8; 20];
    let mut i = 20usize;
    let neg = n < 0;
    if neg {
        if n == i64::MIN {
            out.push_str("-9223372036854775808");
            return;
        }
        n = -n;
    }
    while n > 0 {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
    }
    if neg {
        i -= 1;
        buf[i] = b'-';
    }
    if let Ok(s) = std::str::from_utf8(&buf[i..]) {
        out.push_str(s);
    }
}

#[inline]
pub fn push_number(out: &mut String, n: f64) {
    if n.is_nan() || !n.is_finite() {
        out.push_str("null");
        return;
    }
    if n == 0.0 {
        out.push('0');
        return;
    }
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        push_i64_fast(out, n as i64);
        return;
    }
    let _ = write!(out, "{}", n);
}

#[inline]
pub fn push_json_str(out: &mut String, s: &str, ascii_only: bool) {
    out.push('"');
    push_json_str_content(out, s, ascii_only);
    out.push('"');
}

#[inline]
pub fn push_json_str_content(out: &mut String, s: &str, ascii_only: bool) {
    let bytes = s.as_bytes();
    let mut last = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b >= 0x20 && b != b'"' && b != b'\\' && (!ascii_only || b <= 0x7e) {
            i += 1;
            continue;
        }
        if i > last {
            out.push_str(&s[last..i]);
        }
        match b {
            b'"' => {
                out.push_str("\\\"");
                i += 1;
            }
            b'\\' => {
                out.push_str("\\\\");
                i += 1;
            }
            b'\n' => {
                out.push_str("\\n");
                i += 1;
            }
            b'\r' => {
                out.push_str("\\r");
                i += 1;
            }
            b'\t' => {
                out.push_str("\\t");
                i += 1;
            }
            0x08 => {
                out.push_str("\\b");
                i += 1;
            }
            0x0c => {
                out.push_str("\\f");
                i += 1;
            }
            c if c < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c);
                i += 1;
            }
            _ => {
                let ch = s[i..].chars().next().unwrap();
                let cp = ch as u32;
                if cp <= 0xffff {
                    let _ = write!(out, "\\u{:04x}", cp);
                } else {
                    let adj = cp - 0x10000;
                    let hi = 0xd800 + (adj >> 10);
                    let lo = 0xdc00 + (adj & 0x3ff);
                    let _ = write!(out, "\\u{:04x}\\u{:04x}", hi, lo);
                }
                i += ch.len_utf8();
            }
        }
        last = i;
    }
    if last < bytes.len() {
        out.push_str(&s[last..]);
    }
}

pub fn push_json_value(
    out: &mut String,
    v: &Value,
    indent_str: &str,
    depth: usize,
    sort_keys: bool,
    ascii_only: bool,
) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Num(n) => push_number(out, *n),
        Value::Str(s) => push_json_str(out, s, ascii_only),
        Value::Arr(xs) => {
            if xs.is_empty() {
                out.push_str("[]");
                return;
            }
            if indent_str.is_empty() {
                out.push('[');
                for (i, x) in xs.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    push_json_value(out, x, indent_str, depth + 1, sort_keys, ascii_only);
                }
                out.push(']');
            } else {
                out.push_str("[\n");
                for (i, x) in xs.iter().enumerate() {
                    if i > 0 {
                        out.push_str(",\n");
                    }
                    for _ in 0..(depth + 1) {
                        out.push_str(indent_str);
                    }
                    push_json_value(out, x, indent_str, depth + 1, sort_keys, ascii_only);
                }
                out.push('\n');
                for _ in 0..depth {
                    out.push_str(indent_str);
                }
                out.push(']');
            }
        }
        Value::Obj(entries) => {
            if entries.is_empty() {
                out.push_str("{}");
                return;
            }
            if indent_str.is_empty() && !sort_keys {
                out.push('{');
                for (pos, (k, val)) in entries.iter().enumerate() {
                    if pos > 0 {
                        out.push(',');
                    }
                    push_json_str(out, k, ascii_only);
                    out.push(':');
                    push_json_value(out, val, indent_str, depth + 1, false, ascii_only);
                }
                out.push('}');
                return;
            }
            let mut order: Vec<usize> = (0..entries.len()).collect();
            if sort_keys {
                order.sort_by(|&a, &b| entries[a].0.cmp(&entries[b].0));
            }
            if indent_str.is_empty() {
                out.push('{');
                for (pos, idx) in order.into_iter().enumerate() {
                    if pos > 0 {
                        out.push(',');
                    }
                    push_json_str(out, &entries[idx].0, ascii_only);
                    out.push(':');
                    push_json_value(
                        out,
                        &entries[idx].1,
                        indent_str,
                        depth + 1,
                        sort_keys,
                        ascii_only,
                    );
                }
                out.push('}');
            } else {
                out.push_str("{\n");
                for (pos, idx) in order.into_iter().enumerate() {
                    if pos > 0 {
                        out.push_str(",\n");
                    }
                    for _ in 0..(depth + 1) {
                        out.push_str(indent_str);
                    }
                    push_json_str(out, &entries[idx].0, ascii_only);
                    out.push_str(": ");
                    push_json_value(
                        out,
                        &entries[idx].1,
                        indent_str,
                        depth + 1,
                        sort_keys,
                        ascii_only,
                    );
                }
                out.push('\n');
                for _ in 0..depth {
                    out.push_str(indent_str);
                }
                out.push('}');
            }
        }
    }
}

#[inline]
pub fn format_value_into(out: &mut String, v: &Value, opts: &JqOptions, indent: &str) {
    if opts.raw_output || opts.join_output {
        if let Value::Str(s) = v {
            if opts.ascii_output {
                push_json_str_content(out, s, true);
            } else {
                out.push_str(s);
            }
            return;
        }
    }
    push_json_value(out, v, indent, 0, opts.sort_keys, opts.ascii_output);
}

#[inline]
pub fn indent_for_opts(opts: &JqOptions) -> String {
    if opts.compact {
        String::new()
    } else if opts.tab_indent {
        "\t".to_string()
    } else {
        " ".repeat(opts.indent.min(7))
    }
}

pub fn format_value(v: &Value, opts: &JqOptions) -> String {
    let indent = indent_for_opts(opts);
    let mut out = String::new();
    format_value_into(&mut out, v, opts, &indent);
    out
}

/* ------------------------------------------------------------------ */
/* Direct single-pass byte-slice JSON parser -> Value (no serde tree)  */
/* ------------------------------------------------------------------ */

struct JsonParser<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    #[inline]
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\n' | b'\r' | b'\t' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn parse_string(&mut self) -> Result<String, JqErr> {
        self.pos += 1; // skip opening '"'
        let start = self.pos;
        // Fast path: scan for '"' or '\\' without allocating intermediate buffer
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                let s = self.src[start..self.pos].to_string();
                self.pos += 1;
                return Ok(s);
            }
            if b == b'\\' {
                break;
            }
            if b < 0x20 {
                return Err(JqErr::parse("Unescaped control character in string"));
            }
            self.pos += 1;
        }
        if self.pos >= self.bytes.len() {
            return Err(JqErr::parse("Unterminated string"));
        }
        let mut out = String::from(&self.src[start..self.pos]);
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.pos += 1;
                if self.pos >= self.bytes.len() {
                    return Err(JqErr::parse("Unterminated escape"));
                }
                let esc = self.bytes[self.pos];
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0c'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        if self.pos + 4 > self.bytes.len() {
                            return Err(JqErr::parse("Incomplete \\u escape"));
                        }
                        let code = u16::from_str_radix(&self.src[self.pos..self.pos + 4], 16)
                            .map_err(|_| JqErr::parse("Invalid \\u escape"))?;
                        self.pos += 4;
                        if (0xd800..=0xdbff).contains(&code)
                            && self.pos + 6 <= self.bytes.len()
                            && &self.bytes[self.pos..self.pos + 2] == b"\\u"
                        {
                            let lo = u16::from_str_radix(&self.src[self.pos + 2..self.pos + 6], 16)
                                .map_err(|_| JqErr::parse("Invalid surrogate pair"))?;
                            self.pos += 6;
                            let full = 0x10000 + (((code as u32 - 0xd800) << 10) | (lo as u32 - 0xdc00));
                            if let Some(c) = char::from_u32(full) {
                                out.push(c);
                            }
                        } else if let Some(c) = char::from_u32(code as u32) {
                            out.push(c);
                        }
                    }
                    _ => return Err(JqErr::parse("Invalid escape character")),
                }
            } else {
                let run_start = self.pos;
                while self.pos < self.bytes.len() {
                    let c = self.bytes[self.pos];
                    if c == b'"' || c == b'\\' {
                        break;
                    }
                    if c < 0x20 {
                        return Err(JqErr::parse("Unescaped control character in string"));
                    }
                    self.pos += 1;
                }
                out.push_str(&self.src[run_start..self.pos]);
            }
        }
        Err(JqErr::parse("Unterminated string"))
    }

    #[inline]
    fn parse_number(&mut self) -> Result<f64, JqErr> {
        let start = self.pos;
        let mut neg = false;
        if self.pos < self.bytes.len() && self.bytes[self.pos] == b'-' {
            neg = true;
            self.pos += 1;
        }
        if self.pos >= self.bytes.len() || !self.bytes[self.pos].is_ascii_digit() {
            return Err(JqErr::parse("Invalid number"));
        }
        // Fast integer path (handles ~95% of real JSON numbers with zero float parsing)
        let mut int_val: i64 = 0;
        let mut digits = 0usize;
        if self.bytes[self.pos] == b'0' {
            self.pos += 1;
            digits = 1;
            if self.bytes.get(self.pos).is_some_and(|d| d.is_ascii_digit()) {
                return Err(JqErr::parse("Leading zero in number"));
            }
        } else {
            while self.pos < self.bytes.len() {
                let b = self.bytes[self.pos];
                if b.is_ascii_digit() {
                    if digits < 15 {
                        int_val = int_val * 10 + (b - b'0') as i64;
                    }
                    digits += 1;
                    self.pos += 1;
                } else {
                    break;
                }
            }
        }
        let next = self.bytes.get(self.pos).copied();
        if digits <= 15 && !matches!(next, Some(b'.' | b'e' | b'E')) {
            return Ok(if neg { -(int_val as f64) } else { int_val as f64 });
        }
        if self.pos < self.bytes.len() && self.bytes[self.pos] == b'.' {
            self.pos += 1;
            if self.pos >= self.bytes.len() || !self.bytes[self.pos].is_ascii_digit() {
                return Err(JqErr::parse("Invalid fraction in number"));
            }
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }
        if self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b'e' | b'E') {
            self.pos += 1;
            if self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b'+' | b'-') {
                self.pos += 1;
            }
            if self.pos >= self.bytes.len() || !self.bytes[self.pos].is_ascii_digit() {
                return Err(JqErr::parse("Invalid exponent in number"));
            }
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }
        self.src[start..self.pos]
            .parse::<f64>()
            .map_err(|_| JqErr::parse("Invalid number"))
    }

    fn parse_value(&mut self, depth: usize) -> Result<Value, JqErr> {
        if depth > 512 {
            return Err(JqErr::parse("Exceeds maximum nesting depth"));
        }
        self.skip_ws();
        let &b = self
            .bytes
            .get(self.pos)
            .ok_or_else(|| JqErr::parse("Unexpected end of JSON input"))?;
        match b {
            b'"' => Ok(Value::Str(self.parse_string()?)),
            b'{' => {
                self.pos += 1;
                self.skip_ws();
                let mut entries = Vec::new();
                if self.bytes.get(self.pos) == Some(&b'}') {
                    self.pos += 1;
                    return Ok(Value::Obj(entries));
                }
                loop {
                    self.skip_ws();
                    if self.bytes.get(self.pos) != Some(&b'"') {
                        return Err(JqErr::parse("Expected string key in object"));
                    }
                    let key = self.parse_string()?;
                    self.skip_ws();
                    if self.bytes.get(self.pos) != Some(&b':') {
                        return Err(JqErr::parse("Expected ':' after object key"));
                    }
                    self.pos += 1;
                    let val = self.parse_value(depth + 1)?;
                    Value::obj_set(&mut entries, key, val);
                    self.skip_ws();
                    match self.bytes.get(self.pos) {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => {
                            self.pos += 1;
                            return Ok(Value::Obj(entries));
                        }
                        _ => return Err(JqErr::parse("Expected ',' or '}' in object")),
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                self.skip_ws();
                let mut items = Vec::new();
                if self.bytes.get(self.pos) == Some(&b']') {
                    self.pos += 1;
                    return Ok(Value::Arr(items));
                }
                loop {
                    items.push(self.parse_value(depth + 1)?);
                    self.skip_ws();
                    match self.bytes.get(self.pos) {
                        Some(b',') => self.pos += 1,
                        Some(b']') => {
                            self.pos += 1;
                            return Ok(Value::Arr(items));
                        }
                        _ => return Err(JqErr::parse("Expected ',' or ']' in array")),
                    }
                }
            }
            b't' => {
                if self.bytes[self.pos..].starts_with(b"true") {
                    self.pos += 4;
                    Ok(Value::Bool(true))
                } else {
                    Err(JqErr::parse("Invalid literal"))
                }
            }
            b'f' => {
                if self.bytes[self.pos..].starts_with(b"false") {
                    self.pos += 5;
                    Ok(Value::Bool(false))
                } else {
                    Err(JqErr::parse("Invalid literal"))
                }
            }
            b'n' => {
                if self.bytes[self.pos..].starts_with(b"null") {
                    self.pos += 4;
                    Ok(Value::Null)
                } else {
                    Err(JqErr::parse("Invalid literal"))
                }
            }
            b'-' | b'0'..=b'9' => Ok(Value::Num(self.parse_number()?)),
            _ => Err(JqErr::parse("Invalid numeric literal or unexpected character")),
        }
    }
}

pub fn parse_one_value_from(input: &str, pos: usize) -> Result<(Value, usize), JqErr> {
    let mut p = JsonParser {
        src: input,
        bytes: input.as_bytes(),
        pos,
    };
    let val = p.parse_value(0)?;
    Ok((val, p.pos))
}

pub fn parse_json_stream(input: &str) -> Result<Vec<Value>, JqErr> {
    let mut p = JsonParser {
        src: input,
        bytes: input.as_bytes(),
        pos: 0,
    };
    let mut out = Vec::new();
    loop {
        p.skip_ws();
        if p.pos >= p.bytes.len() {
            return Ok(out);
        }
        out.push(p.parse_value(0)?);
    }
}
