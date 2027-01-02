use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::value::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ErrKind {
    Syntax,
    Parse,
    Runtime,
    Break(String),
    Halt(u8),
}

#[derive(Debug, Clone)]
pub struct JqErr {
    pub kind: ErrKind,
    pub msg: String,
    pub exit_code: u8,
}

impl JqErr {
    pub fn syntax(msg: impl Into<String>) -> Self {
        Self {
            kind: ErrKind::Syntax,
            msg: format!("jq: error: {}", msg.into()),
            exit_code: 3,
        }
    }

    pub fn parse(msg: impl Into<String>) -> Self {
        Self {
            kind: ErrKind::Parse,
            msg: format!("jq: parse error: {}", msg.into()),
            exit_code: 4,
        }
    }

    pub fn runtime(msg: impl Into<String>) -> Self {
        Self {
            kind: ErrKind::Runtime,
            msg: format!("jq: error: {}", msg.into()),
            exit_code: 5,
        }
    }

    pub fn break_label(label: String) -> Self {
        Self {
            kind: ErrKind::Break(label),
            msg: String::new(),
            exit_code: 5,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JqOptions {
    pub null_input: bool,
    pub raw_input: bool,
    pub slurp: bool,
    pub compact: bool,
    pub raw_output: bool,
    pub join_output: bool,
    pub sort_keys: bool,
    pub ascii_output: bool,
    pub exit_status: bool,
    pub color_output: bool,
    pub tab_indent: bool,
    pub indent: usize,
    pub stream: bool,
    pub unlimited: bool,
    pub args: BTreeMap<String, String>,
    pub arg_json: BTreeMap<String, serde_json::Value>,
}

impl Default for JqOptions {
    fn default() -> Self {
        Self {
            null_input: false,
            raw_input: false,
            slurp: false,
            compact: false,
            raw_output: false,
            join_output: false,
            sort_keys: false,
            ascii_output: false,
            exit_status: false,
            color_output: false,
            tab_indent: false,
            indent: 2,
            stream: false,
            unlimited: false,
            args: BTreeMap::new(),
            arg_json: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JqRunResult {
    pub outputs: Vec<serde_json::Value>,
    pub formatted: String,
    pub stderr: Vec<String>,
    pub error: Option<String>,
    pub exit_code: u8,
    pub truncated: bool,
    pub duration_ms: f64,
}

impl JqRunResult {
    pub fn err_result(msg: String, exit_code: u8, duration_ms: f64) -> Self {
        Self {
            outputs: Vec::new(),
            formatted: String::new(),
            stderr: vec![msg.clone()],
            error: Some(msg),
            exit_code,
            truncated: false,
            duration_ms,
        }
    }
}

pub fn json_to_value(v: &serde_json::Value) -> Value {
    match v {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(b) => Value::Bool(*b),
        serde_json::Value::Number(n) => Value::Num(n.as_f64().unwrap_or(0.0)),
        serde_json::Value::String(s) => Value::Str(s.clone()),
        serde_json::Value::Array(xs) => Value::Arr(xs.iter().map(json_to_value).collect()),
        serde_json::Value::Object(map) => {
            let mut entries = Vec::with_capacity(map.len());
            for (k, val) in map {
                entries.push((k.clone(), json_to_value(val)));
            }
            Value::Obj(entries)
        }
    }
}

pub fn value_to_json(v: &Value) -> serde_json::Value {
    match v {
        Value::Null => serde_json::Value::Null,
        Value::Bool(b) => serde_json::Value::Bool(*b),
        Value::Num(n) => {
            if !n.is_finite() {
                serde_json::Value::Null
            } else if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
                serde_json::Value::Number(serde_json::Number::from(*n as i64))
            } else {
                serde_json::Number::from_f64(*n)
                    .map(serde_json::Value::Number)
                    .unwrap_or(serde_json::Value::Null)
            }
        }
        Value::Str(s) => serde_json::Value::String(s.clone()),
        Value::Arr(xs) => serde_json::Value::Array(xs.iter().map(value_to_json).collect()),
        Value::Obj(entries) => {
            let mut map = serde_json::Map::with_capacity(entries.len());
            for (k, val) in entries {
                map.insert(k.clone(), value_to_json(val));
            }
            serde_json::Value::Object(map)
        }
    }
}
