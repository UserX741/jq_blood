#![forbid(unsafe_code)]

pub mod eval;
pub mod lexer;
pub mod parser;
pub mod stream;
pub mod types;
pub mod value;

#[cfg(not(target_arch = "wasm32"))]
#[inline]
fn timer_start() -> std::time::Instant {
    std::time::Instant::now()
}

#[cfg(not(target_arch = "wasm32"))]
#[inline]
fn timer_elapsed_ms(start: std::time::Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

#[cfg(target_arch = "wasm32")]
#[inline]
fn timer_start() {}

#[cfg(target_arch = "wasm32")]
#[inline]
fn timer_elapsed_ms(_start: ()) -> f64 {
    0.0
}

use wasm_bindgen::prelude::*;

use crate::eval::{eval_into, try_eval_format_fast, Env, EvalCtx};
use crate::parser::parse_filter;
use crate::types::{json_to_value, value_to_json, JqOptions, JqRunResult};
use crate::value::{format_value_into, indent_for_opts, parse_json_stream, Value};

#[wasm_bindgen]
pub struct WasmRunOutput {
    formatted: String,
    output_count: usize,
    error: Option<String>,
    exit_code: u8,
    truncated: bool,
    duration_ms: f64,
}

#[wasm_bindgen]
impl WasmRunOutput {
    #[wasm_bindgen(getter)]
    pub fn formatted(&self) -> String {
        self.formatted.clone()
    }

    #[wasm_bindgen(js_name = takeFormatted)]
    pub fn take_formatted(&mut self) -> String {
        std::mem::take(&mut self.formatted)
    }

    #[wasm_bindgen(getter, js_name = outputCount)]
    pub fn output_count(&self) -> usize {
        self.output_count
    }

    #[wasm_bindgen(getter)]
    pub fn error(&self) -> Option<String> {
        self.error.clone()
    }

    #[wasm_bindgen(getter, js_name = exitCode)]
    pub fn exit_code(&self) -> u8 {
        self.exit_code
    }

    #[wasm_bindgen(getter)]
    pub fn truncated(&self) -> bool {
        self.truncated
    }

    #[wasm_bindgen(getter, js_name = durationMs)]
    pub fn duration_ms(&self) -> f64 {
        self.duration_ms
    }
}

fn build_env(opts: &JqOptions) -> Env {
    let mut env = Env::new();
    for (k, v) in &opts.args {
        env.insert(k.clone(), Value::Str(v.clone()));
    }
    for (k, v) in &opts.arg_json {
        env.insert(k.clone(), json_to_value(v));
    }
    env
}

fn parse_inputs(raw_input: &str, opts: &JqOptions) -> Result<Vec<Value>, crate::types::JqErr> {
    if opts.null_input {
        Ok(vec![Value::Null])
    } else if opts.raw_input {
        if opts.slurp {
            Ok(vec![Value::Str(raw_input.to_string())])
        } else {
            Ok(raw_input
                .lines()
                .map(|l| Value::Str(l.to_string()))
                .collect())
        }
    } else {
        let vals = parse_json_stream(raw_input)?;
        if opts.slurp {
            Ok(vec![Value::Arr(vals)])
        } else {
            Ok(vals)
        }
    }
}

fn format_outputs_into(out: &mut String, outputs: &[Value], opts: &JqOptions, indent: &str) {
    if outputs.is_empty() {
        return;
    }
    let sep = if opts.join_output { "" } else { "\n" };
    for (i, v) in outputs.iter().enumerate() {
        if i > 0 {
            out.push_str(sep);
        }
        format_value_into(out, v, opts, indent);
    }
}

/// Fast zero-double-serialization WASM entry point returning `formatted` directly.
#[wasm_bindgen]
pub fn run_jq_wasm_formatted(filter: &str, raw_input: &str, options_json: &str) -> WasmRunOutput {
    let start = timer_start();
    let elapsed_ms = || timer_elapsed_ms(start);
    let opts: JqOptions = serde_json::from_str(options_json).unwrap_or_default();

    let prog = match parse_filter(filter) {
        Ok(p) => p,
        Err(e) => {
            return WasmRunOutput {
                formatted: String::new(),
                output_count: 0,
                error: Some(e.msg),
                exit_code: e.exit_code,
                truncated: false,
                duration_ms: elapsed_ms(),
            };
        }
    };

    let env = build_env(&opts);
    let indent = indent_for_opts(&opts);

    // O(1)-DOM streaming fast path directly on raw_input bytes (no DOM allocation)
    {
        let mut stream_out = String::new();
        match stream::try_stream_raw_fast(&prog, raw_input, &env, &opts, &indent, &mut stream_out) {
            Ok(Some(count)) => {
                let exit_code = if opts.exit_status && count == 0 { 4 } else { 0 };
                return WasmRunOutput {
                    formatted: stream_out,
                    output_count: count,
                    error: None,
                    exit_code,
                    truncated: false,
                    duration_ms: elapsed_ms(),
                };
            }
            Ok(None) => {}
            Err(e) => {
                return WasmRunOutput {
                    formatted: String::new(),
                    output_count: 0,
                    error: Some(e.msg),
                    exit_code: e.exit_code,
                    truncated: false,
                    duration_ms: elapsed_ms(),
                };
            }
        }
    }

    let inputs = match parse_inputs(raw_input, &opts) {
        Ok(v) => v,
        Err(e) => {
            return WasmRunOutput {
                formatted: String::new(),
                output_count: 0,
                error: Some(e.msg),
                exit_code: e.exit_code,
                truncated: false,
                duration_ms: elapsed_ms(),
            };
        }
    };

    // Zero-intermediate-allocation streaming fast path for common filters
    if inputs.len() == 1 {
        let mut fast_out = String::with_capacity(raw_input.len().min(8 * 1024 * 1024));
        match try_eval_format_fast(&prog, &inputs[0], &env, &opts, &indent, &mut fast_out) {
            Ok(Some(count)) => {
                let exit_code = if opts.exit_status && count == 0 { 4 } else { 0 };
                return WasmRunOutput {
                    formatted: fast_out,
                    output_count: count,
                    error: None,
                    exit_code,
                    truncated: false,
                    duration_ms: elapsed_ms(),
                };
            }
            Ok(None) => {}
            Err(e) => {
                return WasmRunOutput {
                    formatted: String::new(),
                    output_count: 0,
                    error: Some(e.msg),
                    exit_code: e.exit_code,
                    truncated: false,
                    duration_ms: elapsed_ms(),
                };
            }
        }
    }

    let mut ctx = EvalCtx::new(opts.unlimited);
    let mut outputs: Vec<Value> = Vec::new();
    for inp in &inputs {
        if let Err(e) = eval_into(&prog, prog.root, inp, &env, &mut ctx, &mut outputs) {
            let mut formatted = String::with_capacity(raw_input.len().min(4 * 1024 * 1024));
            if ctx.truncated {
                format_outputs_into(&mut formatted, &outputs, &opts, &indent);
            }
            return WasmRunOutput {
                formatted,
                output_count: outputs.len(),
                error: Some(e.msg),
                exit_code: e.exit_code,
                truncated: ctx.truncated,
                duration_ms: elapsed_ms(),
            };
        }
    }

    let mut formatted = String::with_capacity(raw_input.len().min(8 * 1024 * 1024));
    format_outputs_into(&mut formatted, &outputs, &opts, &indent);
    let exit_code = if opts.exit_status {
        match outputs.last() {
            None => 4,
            Some(v) if !v.truthy() => 1,
            Some(_) => 0,
        }
    } else {
        0
    };

    WasmRunOutput {
        formatted,
        output_count: outputs.len(),
        error: None,
        exit_code,
        truncated: ctx.truncated,
        duration_ms: elapsed_ms(),
    }
}

pub fn run_jq_native(filter: &str, raw_input: &str, opts: &JqOptions) -> JqRunResult {
    let start = timer_start();
    let elapsed_ms = || timer_elapsed_ms(start);

    let prog = match parse_filter(filter) {
        Ok(p) => p,
        Err(e) => return JqRunResult::err_result(e.msg, e.exit_code, elapsed_ms()),
    };

    let inputs = match parse_inputs(raw_input, opts) {
        Ok(v) => v,
        Err(e) => return JqRunResult::err_result(e.msg, e.exit_code, elapsed_ms()),
    };

    let env = build_env(opts);
    let indent = indent_for_opts(opts);
    let mut ctx = EvalCtx::new(opts.unlimited);
    let mut outputs: Vec<Value> = Vec::new();

    for inp in &inputs {
        if let Err(e) = eval_into(&prog, prog.root, inp, &env, &mut ctx, &mut outputs) {
            let mut formatted = String::new();
            if ctx.truncated {
                format_outputs_into(&mut formatted, &outputs, opts, &indent);
                return JqRunResult {
                    outputs: outputs.iter().map(value_to_json).collect(),
                    formatted,
                    stderr: vec![e.msg.clone()],
                    error: Some(e.msg),
                    exit_code: e.exit_code,
                    truncated: true,
                    duration_ms: elapsed_ms(),
                };
            }
            return JqRunResult::err_result(e.msg, e.exit_code, elapsed_ms());
        }
    }

    let mut formatted = String::with_capacity(raw_input.len().min(8 * 1024 * 1024));
    format_outputs_into(&mut formatted, &outputs, opts, &indent);
    let exit_code = if opts.exit_status {
        match outputs.last() {
            None => 4,
            Some(v) if !v.truthy() => 1,
            Some(_) => 0,
        }
    } else {
        0
    };

    JqRunResult {
        outputs: outputs.iter().map(value_to_json).collect(),
        formatted,
        stderr: Vec::new(),
        error: None,
        exit_code,
        truncated: ctx.truncated,
        duration_ms: elapsed_ms(),
    }
}

#[wasm_bindgen]
pub fn run_jq_wasm(filter: &str, raw_input: &str, options_json: &str) -> String {
    let opts: JqOptions = serde_json::from_str(options_json).unwrap_or_default();
    let res = run_jq_native(filter, raw_input, &opts);
    serde_json::to_string(&res).unwrap_or_else(|e| {
        format!(
            r#"{{"outputs":[],"formatted":"","stderr":["{}"],"error":"{}","exitCode":5,"truncated":false,"durationMs":0}}"#,
            e, e
        )
    })
}

#[wasm_bindgen]
pub fn parse_json_stream_wasm(input: &str) -> Result<String, JsValue> {
    let vals = parse_json_stream(input).map_err(|e| JsValue::from_str(&e.msg))?;
    let json_vals: Vec<serde_json::Value> = vals.iter().map(value_to_json).collect();
    serde_json::to_string(&json_vals).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compact(filter: &str, input: &str) -> String {
        let opts = JqOptions {
            compact: true,
            ..Default::default()
        };
        let r = run_jq_native(filter, input, &opts);
        assert!(r.error.is_none(), "unexpected error: {:?}", r.error);
        r.formatted
    }

    #[test]
    fn split_and_div_edge_cases() {
        assert_eq!(compact(r#"split(",")"#, r#""""#), "[]");
        assert_eq!(compact(r#"split("")"#, r#""abc""#), r#"["a","b","c"]"#);
        assert_eq!(compact(r#"split(".")"#, r#""a.b.c""#), r#"["a","b","c"]"#);
        assert_eq!(compact(r#""" / ",""#, "null"), "[]");
    }

    #[test]
    fn slice_floor_ceil() {
        assert_eq!(compact(".[1.9:3.1]", "[0,1,2,3,4]"), "[1,2,3]");
        assert_eq!(compact(".[-1.5:]", "[0,1,2,3,4]"), "[3,4]");
    }

    #[test]
    fn mod_fractional_divisor_no_panic() {
        let r = run_jq_native("1 % 0.5", "null", &JqOptions::default());
        assert_eq!(r.exit_code, 5);
        assert!(r.error.is_some());
    }

    #[test]
    fn fast_paths_match_standard_eval() {
        let data = r#"[{"id":1,"active":true,"score":80},{"id":2,"active":false,"score":90},{"id":3,"active":true,"score":40}]"#;
        let opts = JqOptions {
            compact: true,
            unlimited: true,
            ..Default::default()
        };
        let opts_json = r#"{"compact":true,"unlimited":true}"#;
        for f in &[".", ".[] | .id", "map(select(.active and .score > 50))"] {
            let std_res = run_jq_native(f, data, &opts);
            let fast_res = run_jq_wasm_formatted(f, data, opts_json);
            assert_eq!(fast_res.formatted, std_res.formatted, "mismatch on {}", f);
            assert_eq!(fast_res.output_count, std_res.outputs.len(), "count mismatch on {}", f);
        }
    }

    #[test]
    fn fast_path_fallback_leaves_no_partial_output() {
        let data = r#"[{"id":1,"active":true,"score":80},{"id":2,"active":true,"score":90}]"#;
        let opts_json = r#"{"compact":true,"unlimited":true}"#;
        let res = run_jq_wasm_formatted("map(select((.score + 1) > 85))", data, opts_json);
        assert!(res.error.is_none());
        assert_eq!(res.formatted, r#"[{"id":2,"active":true,"score":90}]"#);
    }

    #[test]
    fn rejects_leading_zero_and_huge_string_repeat() {
        assert_eq!(run_jq_native(".", "01", &JqOptions::default()).exit_code, 4);
        assert_eq!(run_jq_native(r#""a" * 1e12"#, "null", &JqOptions::default()).exit_code, 5);
    }

    #[test]
    fn streaming_fast_paths_match_dom_and_fallback_safely() {
        let data = r#"[{"id":0,"active":true,"score":0,"name":"user_0","group":0},{"id":1,"active":false,"score":37,"name":"user_1","group":1},{"id":2,"active":true,"score":74,"name":"user_2","group":2}]"#;
        let opts = JqOptions {
            compact: true,
            unlimited: true,
            ..Default::default()
        };
        let opts_json = r#"{"compact":true,"unlimited":true}"#;
        for f in &[".", ".[] | .id", "map(select(.active and .score > 50))"] {
            let dom = run_jq_native(f, data, &opts);
            let s = run_jq_wasm_formatted(f, data, opts_json);
            assert!(s.error.is_none());
            assert_eq!(s.formatted, dom.formatted, "stream mismatch on {}", f);
            assert_eq!(s.output_count, dom.outputs.len(), "stream count mismatch on {}", f);
        }
        // Invalid JSON must fall back and report parse error exit 4
        let bad = run_jq_wasm_formatted(".", "[1, 2,]", opts_json);
        assert_eq!(bad.exit_code, 4);
        // Pretty JSON must still return compact output identical to DOM
        let pretty = r#"[ { "id": 1 } ]"#;
        let pr = run_jq_wasm_formatted(".", pretty, opts_json);
        assert!(pr.error.is_none());
        assert_eq!(pr.formatted, r#"[{"id":1}]"#);
    }
}
