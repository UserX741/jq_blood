use crate::eval::{eval_truthy_fast, Env};
use crate::parser::{Expr, Program};
use crate::types::{JqErr, JqOptions};
use crate::value::{format_value_into, parse_one_value_from, Value};

/// Streaming top-level JSON array evaluator directly on `raw_input: &str`.
///
/// Handles the three dominant bulk-JSON patterns with O(1) DOM memory (one
/// array element alive at a time) instead of materializing millions of objects:
/// 1. Compact identity `.` (single-pass validate + direct slice copy)
/// 2. `.[] | .field` (parse one element, format field, drop element)
/// 3. Compact `map(select(pred))` (parse one element, keep raw slice if true)
///
/// Returns `Ok(Some(output_count))` when handled, or `Ok(None)` to fall back
/// to the standard DOM evaluator without modifying `out`.
pub fn try_stream_raw_fast(
    prog: &Program,
    raw_input: &str,
    env: &Env,
    opts: &JqOptions,
    indent: &str,
    out: &mut String,
) -> Result<Option<usize>, JqErr> {
    if opts.null_input || opts.raw_input || opts.slurp {
        return Ok(None);
    }

    let root = &prog.nodes[prog.root];
    let bytes = raw_input.as_bytes();
    let skip_ws = |mut p: usize| -> usize {
        while p < bytes.len() && matches!(bytes[p], b' ' | b'\n' | b'\r' | b'\t') {
            p += 1;
        }
        p
    };

    // Fast path 1: compact `.` with no key reordering or ASCII escaping.
    // Validates the JSON input in a single pass without building a DOM.
    if matches!(root, Expr::Identity)
        && opts.compact
        && !opts.sort_keys
        && !opts.ascii_output
    {
        let start = skip_ws(0);
        if start >= bytes.len() {
            return Ok(Some(0));
        }
        // Only take the zero-copy fast path for a single compact top-level value
        // (if there is trailing whitespace/second value or non-compact whitespace,
        // fall back safely).
        let end = match scan_json_value_span(bytes, start) {
            Some(e) => e,
            None => return Ok(None),
        };
        if skip_ws(end) == bytes.len() && !has_json_whitespace(&bytes[start..end]) {
            out.reserve(end - start);
            out.push_str(&raw_input[start..end]);
            return Ok(Some(1));
        }
        return Ok(None);
    }

    // Fast path 2: `.[] | .field` on a single top-level JSON array.
    if let Expr::Pipe { lhs, rhs } = root {
        if let Expr::Iterate { expr, optional: _ } = &prog.nodes[*lhs] {
            if matches!(prog.nodes[*expr], Expr::Identity) {
                if let Expr::Field { expr: fe, name, optional: fopt } = &prog.nodes[*rhs] {
                    if matches!(prog.nodes[*fe], Expr::Identity) {
                        let start = skip_ws(0);
                        if bytes.get(start) != Some(&b'[') {
                            return Ok(None);
                        }
                        let mut pos = skip_ws(start + 1);
                        if bytes.get(pos) == Some(&b']') {
                            if skip_ws(pos + 1) == bytes.len() {
                                return Ok(Some(0));
                            }
                            return Ok(None);
                        }
                        let sep = if opts.join_output { "" } else { "\n" };
                        let mut count = 0usize;
                        let max_out = if opts.unlimited { usize::MAX } else { 5_000 };
                        out.reserve(raw_input.len() / 8);

                        loop {
                            let (elem, next_pos) = match parse_one_value_from(raw_input, pos) {
                                Ok(pair) => pair,
                                Err(_) => {
                                    out.clear();
                                    return Ok(None);
                                }
                            };
                            if count >= max_out {
                                out.clear();
                                return Ok(None);
                            }
                            match &elem {
                                Value::Obj(_) => {
                                    let v = elem.obj_get(name).unwrap_or(&Value::Null);
                                    if count > 0 {
                                        out.push_str(sep);
                                    }
                                    format_value_into(out, v, opts, indent);
                                    count += 1;
                                }
                                Value::Null => {
                                    if count > 0 {
                                        out.push_str(sep);
                                    }
                                    format_value_into(out, &Value::Null, opts, indent);
                                    count += 1;
                                }
                                _ if *fopt => {}
                                _ => {
                                    out.clear();
                                    return Err(JqErr::runtime(format!(
                                        "Cannot index {} with string \"{}\"",
                                        elem.jq_type(),
                                        name
                                    )));
                                }
                            }
                            pos = skip_ws(next_pos);
                            match bytes.get(pos) {
                                Some(b',') => pos = skip_ws(pos + 1),
                                Some(b']') => {
                                    if skip_ws(pos + 1) == bytes.len() {
                                        return Ok(Some(count));
                                    }
                                    out.clear();
                                    return Ok(None);
                                }
                                _ => {
                                    out.clear();
                                    return Ok(None);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fast path 3: compact `map(select(pred))` on a single top-level JSON array.
    if opts.compact && !opts.sort_keys && !opts.ascii_output {
        if let Expr::Call { name, args } = root {
            if name == "map" && args.len() == 1 {
                if let Expr::Call { name: iname, args: iargs } = &prog.nodes[args[0]] {
                    if iname == "select" && iargs.len() == 1 {
                        let start = skip_ws(0);
                        if bytes.get(start) != Some(&b'[') {
                            return Ok(None);
                        }
                        let mut pos = skip_ws(start + 1);
                        if bytes.get(pos) == Some(&b']') {
                            if skip_ws(pos + 1) == bytes.len() {
                                out.push_str("[]");
                                return Ok(Some(1));
                            }
                            return Ok(None);
                        }
                        if !opts.unlimited {
                            // Keep safety-cap semantics identical via standard path on small inputs.
                            return Ok(None);
                        }
                        out.reserve(raw_input.len() / 2);
                        out.push('[');
                        let mut first = true;

                        loop {
                            let elem_start = pos;
                            let (elem, next_pos) = match parse_one_value_from(raw_input, pos) {
                                Ok(pair) => pair,
                                Err(_) => {
                                    out.clear();
                                    return Ok(None);
                                }
                            };
                            let elem_slice = &bytes[elem_start..next_pos];
                            if has_json_whitespace(elem_slice) {
                                out.clear();
                                return Ok(None);
                            }
                            match eval_truthy_fast(prog, iargs[0], &elem, env) {
                                Ok(Some(true)) => {
                                    if !first {
                                        out.push(',');
                                    }
                                    first = false;
                                    out.push_str(&raw_input[elem_start..next_pos]);
                                }
                                Ok(Some(false)) => {}
                                _ => {
                                    out.clear();
                                    return Ok(None);
                                }
                            }
                            pos = skip_ws(next_pos);
                            match bytes.get(pos) {
                                Some(b',') => pos = skip_ws(pos + 1),
                                Some(b']') => {
                                    if skip_ws(pos + 1) == bytes.len() {
                                        out.push(']');
                                        return Ok(Some(1));
                                    }
                                    out.clear();
                                    return Ok(None);
                                }
                                _ => {
                                    out.clear();
                                    return Ok(None);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(None)
}

/// Returns `true` if `bytes` contains JSON structural whitespace outside strings.
#[inline]
fn has_json_whitespace(bytes: &[u8]) -> bool {
    let mut i = 0usize;
    let mut in_str = false;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_str = false;
            }
        } else {
            match b {
                b'"' => in_str = true,
                b' ' | b'\n' | b'\r' | b'\t' => return true,
                _ => {}
            }
        }
        i += 1;
    }
    false
}

/// Fast single-pass structural validator returning the exclusive end index of a JSON value.
/// Returns `None` if input is invalid JSON or exceeds nesting depth 512.
fn scan_json_value_span(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    let mut depth = 0usize;
    let mut stack: Vec<u8> = Vec::new(); // b'}' or b']'

    loop {
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
            i += 1;
        }
        let &b = bytes.get(i)?;
        match b {
            b'{' => {
                depth += 1;
                if depth > 512 {
                    return None;
                }
                i += 1;
                while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
                    i += 1;
                }
                if bytes.get(i) == Some(&b'}') {
                    i += 1;
                    depth -= 1;
                } else {
                    if bytes.get(i) != Some(&b'"') {
                        return None;
                    }
                    i = scan_string(bytes, i)?;
                    while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
                        i += 1;
                    }
                    if bytes.get(i) != Some(&b':') {
                        return None;
                    }
                    i += 1;
                    stack.push(b'}');
                    continue;
                }
            }
            b'[' => {
                depth += 1;
                if depth > 512 {
                    return None;
                }
                i += 1;
                while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
                    i += 1;
                }
                if bytes.get(i) == Some(&b']') {
                    i += 1;
                    depth -= 1;
                } else {
                    stack.push(b']');
                    continue;
                }
            }
            b'"' => i = scan_string(bytes, i)?,
            b't' => {
                if bytes[i..].starts_with(b"true") {
                    i += 4;
                } else {
                    return None;
                }
            }
            b'f' => {
                if bytes[i..].starts_with(b"false") {
                    i += 5;
                } else {
                    return None;
                }
            }
            b'n' => {
                if bytes[i..].starts_with(b"null") {
                    i += 4;
                } else {
                    return None;
                }
            }
            b'-' | b'0'..=b'9' => i = scan_number(bytes, i)?,
            _ => return None,
        }

        // Unwind closed containers / advance to next sibling.
        loop {
            let Some(&close) = stack.last() else {
                return Some(i);
            };
            while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
                i += 1;
            }
            match bytes.get(i) {
                Some(&c) if c == close => {
                    stack.pop();
                    depth -= 1;
                    i += 1;
                }
                Some(b',') => {
                    i += 1;
                    if close == b'}' {
                        while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
                            i += 1;
                        }
                        if bytes.get(i) != Some(&b'"') {
                            return None;
                        }
                        i = scan_string(bytes, i)?;
                        while i < bytes.len() && matches!(bytes[i], b' ' | b'\n' | b'\r' | b'\t') {
                            i += 1;
                        }
                        if bytes.get(i) != Some(&b':') {
                            return None;
                        }
                        i += 1;
                    }
                    break;
                }
                _ => return None,
            }
        }
    }
}

#[inline]
fn scan_string(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start + 1;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            return Some(i + 1);
        }
        if b == b'\\' {
            i += 1;
            let &esc = bytes.get(i)?;
            match esc {
                b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => i += 1,
                b'u' => {
                    if i + 5 > bytes.len() {
                        return None;
                    }
                    if !bytes[i + 1..i + 5].iter().all(|d| d.is_ascii_hexdigit()) {
                        return None;
                    }
                    i += 5;
                }
                _ => return None,
            }
        } else if b < 0x20 {
            return None;
        } else {
            i += 1;
        }
    }
    None
}

#[inline]
fn scan_number(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    if bytes.get(i) == Some(&b'-') {
        i += 1;
    }
    let &first = bytes.get(i)?;
    if first == b'0' {
        i += 1;
        if bytes.get(i).is_some_and(|d| d.is_ascii_digit()) {
            return None;
        }
    } else if first.is_ascii_digit() {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    } else {
        return None;
    }
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        if !bytes.get(i).is_some_and(|d| d.is_ascii_digit()) {
            return None;
        }
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(bytes.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        if !bytes.get(i).is_some_and(|d| d.is_ascii_digit()) {
            return None;
        }
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    Some(i)
}
