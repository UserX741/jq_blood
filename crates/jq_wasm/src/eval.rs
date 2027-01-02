use std::collections::BTreeMap;

use regex::Regex;

use crate::parser::{AssignOp, BinOp, Expr, ObjEntry, Program};
use crate::types::JqErr;
use crate::value::{
    format_number, jq_add, jq_cmp, jq_contains, jq_div, jq_eq, jq_mod, jq_mul, jq_slice,
    jq_split_str, jq_sub, Value,
};

pub struct EvalCtx {
    pub steps: usize,
    pub max_steps: usize,
    pub max_outputs: usize,
    pub max_depth: usize,
    pub depth: usize,
    pub truncated: bool,
    pub unlimited: bool,
}

impl EvalCtx {
    pub fn new(unlimited: bool) -> Self {
        Self {
            steps: 0,
            max_steps: if unlimited { usize::MAX } else { 400_000 },
            max_outputs: if unlimited { usize::MAX } else { 5_000 },
            max_depth: if unlimited { usize::MAX } else { 200 },
            depth: 0,
            truncated: false,
            unlimited,
        }
    }

    #[inline(always)]
    fn tick(&mut self) -> Result<(), JqErr> {
        if !self.unlimited {
            self.steps += 1;
            if self.steps > self.max_steps {
                self.truncated = true;
                return Err(JqErr::runtime("Evaluation step limit exceeded"));
            }
        }
        Ok(())
    }

    #[inline(always)]
    fn push_out(&mut self, out: &mut Vec<Value>, val: Value) -> Result<(), JqErr> {
        if !self.unlimited && out.len() >= self.max_outputs {
            self.truncated = true;
            return Err(JqErr::runtime("Output limit exceeded"));
        }
        out.push(val);
        Ok(())
    }
}

pub type Env = BTreeMap<String, Value>;

/// Zero-allocation fast evaluator for single-value predicates (used by `select`, `if`, `and`, `or`).
/// Returns `Ok(Some(bool))` when evaluated without allocating, or `Ok(None)` to fall back to `eval_single`.
#[inline]
pub(crate) fn eval_truthy_fast(
    prog: &Program,
    node_id: usize,
    input: &Value,
    env: &Env,
) -> Result<Option<bool>, JqErr> {
    match &prog.nodes[node_id] {
        Expr::Identity => Ok(Some(input.truthy())),
        Expr::Lit(v) => Ok(Some(v.truthy())),
        Expr::Var(name) => match env.get(name) {
            Some(v) => Ok(Some(v.truthy())),
            None => Err(JqErr::runtime(format!("${} is not defined", name))),
        },
        Expr::Field { expr, name, optional } if matches!(prog.nodes[*expr], Expr::Identity) => {
            match input {
                Value::Obj(_) => Ok(Some(input.obj_get(name).map(|v| v.truthy()).unwrap_or(false))),
                Value::Null => Ok(Some(false)),
                _ if *optional => Ok(Some(false)),
                _ => Err(JqErr::runtime(format!(
                    "Cannot index {} with string \"{}\"",
                    input.jq_type(),
                    name
                ))),
            }
        }
        Expr::Bin { op: BinOp::And, lhs, rhs } => {
            if let Some(lv) = eval_truthy_fast(prog, *lhs, input, env)? {
                if !lv {
                    return Ok(Some(false));
                }
                return eval_truthy_fast(prog, *rhs, input, env);
            }
            Ok(None)
        }
        Expr::Bin { op: BinOp::Or, lhs, rhs } => {
            if let Some(lv) = eval_truthy_fast(prog, *lhs, input, env)? {
                if lv {
                    return Ok(Some(true));
                }
                return eval_truthy_fast(prog, *rhs, input, env);
            }
            Ok(None)
        }
        Expr::Bin { op, lhs, rhs }
            if matches!(
                op,
                BinOp::Eq | BinOp::Neq | BinOp::Lt | BinOp::Le | BinOp::Gt | BinOp::Ge
            ) =>
        {
            if let (Some(a), Some(b)) = (
                eval_ref_fast(prog, *lhs, input, env)?,
                eval_ref_fast(prog, *rhs, input, env)?,
            ) {
                let res = match op {
                    BinOp::Eq => jq_eq(a, b),
                    BinOp::Neq => !jq_eq(a, b),
                    BinOp::Lt => jq_cmp(a, b).is_lt(),
                    BinOp::Le => jq_cmp(a, b).is_le(),
                    BinOp::Gt => jq_cmp(a, b).is_gt(),
                    BinOp::Ge => jq_cmp(a, b).is_ge(),
                    _ => unreachable!(),
                };
                return Ok(Some(res));
            }
            Ok(None)
        }
        _ => Ok(None),
    }
}

/// Zero-allocation borrowed lookup for simple expressions (`.`, literals, `$var`, `.field`).
#[inline]
fn eval_ref_fast<'a>(
    prog: &'a Program,
    node_id: usize,
    input: &'a Value,
    env: &'a Env,
) -> Result<Option<&'a Value>, JqErr> {
    match &prog.nodes[node_id] {
        Expr::Identity => Ok(Some(input)),
        Expr::Lit(v) => Ok(Some(v)),
        Expr::Var(name) => match env.get(name) {
            Some(v) => Ok(Some(v)),
            None => Err(JqErr::runtime(format!("${} is not defined", name))),
        },
        Expr::Field { expr, name, optional } if matches!(prog.nodes[*expr], Expr::Identity) => {
            match input {
                Value::Obj(_) => Ok(Some(input.obj_get(name).unwrap_or(&Value::Null))),
                Value::Null => Ok(Some(&Value::Null)),
                _ if *optional => Ok(None),
                _ => Err(JqErr::runtime(format!(
                    "Cannot index {} with string \"{}\"",
                    input.jq_type(),
                    name
                ))),
            }
        }
        _ => Ok(None),
    }
}

/// Fast borrowed streaming path for top-level `.`, `.[] | rhs`, and `map(select(pred))`.
/// Formats directly into `out` without cloning intermediate `Vec<Value>` trees.
pub fn try_eval_format_fast(
    prog: &Program,
    input: &Value,
    env: &Env,
    opts: &crate::types::JqOptions,
    indent: &str,
    out: &mut String,
) -> Result<Option<usize>, JqErr> {
    let sep = if opts.join_output { "" } else { "\n" };
    let root_node = &prog.nodes[prog.root];

    // Fast path 1: `.`
    if matches!(root_node, Expr::Identity) {
        crate::value::format_value_into(out, input, opts, indent);
        return Ok(Some(1));
    }

    // Fast path 2: `.[] | .field` (zero clone, direct format)
    if let Expr::Pipe { lhs, rhs } = root_node {
        if let Expr::Iterate { expr, optional } = &prog.nodes[*lhs] {
            if matches!(prog.nodes[*expr], Expr::Identity) {
                match input {
                    Value::Arr(xs) => {
                        let cap = if opts.unlimited { xs.len() } else { xs.len().min(5_000) };
                        if let Expr::Field { expr: fe, name, optional: fopt } = &prog.nodes[*rhs] {
                            if matches!(prog.nodes[*fe], Expr::Identity) {
                                out.reserve(cap * 8);
                                let mut count = 0usize;
                                for x in xs.iter().take(cap) {
                                    match x {
                                        Value::Obj(_) => {
                                            let v = x.obj_get(name).unwrap_or(&Value::Null);
                                            if count > 0 {
                                                out.push_str(sep);
                                            }
                                            crate::value::format_value_into(out, v, opts, indent);
                                            count += 1;
                                        }
                                        Value::Null => {
                                            if count > 0 {
                                                out.push_str(sep);
                                            }
                                            crate::value::format_value_into(out, &Value::Null, opts, indent);
                                            count += 1;
                                        }
                                        _ if *fopt => {}
                                        _ => {
                                            return Err(JqErr::runtime(format!(
                                                "Cannot index {} with string \"{}\"",
                                                x.jq_type(),
                                                name
                                            )));
                                        }
                                    }
                                }
                                if !opts.unlimited && xs.len() > cap {
                                    out.clear();
                                    return Ok(None); // Let standard evaluator handle truncation error
                                }
                                return Ok(Some(count));
                            }
                        }
                    }
                    Value::Obj(_) if *optional => return Ok(Some(0)),
                    _ => {}
                }
            }
        }
    }

    // Fast path 3: `map(select(pred))` (zero cloning of input array or rejected records)
    if let Expr::Call { name, args } = root_node {
        if name == "map" && args.len() == 1 {
            if let Expr::Call { name: inner_name, args: inner_args } = &prog.nodes[args[0]] {
                if inner_name == "select" && inner_args.len() == 1 {
                    if let Value::Arr(xs) = input {
                        if !opts.unlimited && xs.len() > 5_000 {
                            return Ok(None);
                        }
                        if indent.is_empty() {
                            out.reserve(xs.len() * 32);
                            out.push('[');
                            let mut first = true;
                            for x in xs {
                                match eval_truthy_fast(prog, inner_args[0], x, env)? {
                                    Some(true) => {
                                        if !first {
                                            out.push(',');
                                        }
                                        first = false;
                                        crate::value::push_json_value(
                                            out,
                                            x,
                                            indent,
                                            0,
                                            opts.sort_keys,
                                            opts.ascii_output,
                                        );
                                    }
                                    Some(false) => {}
                                    None => {
                                        out.clear();
                                        return Ok(None);
                                    }
                                }
                            }
                            out.push(']');
                            return Ok(Some(1));
                        }
                    }
                }
            }
        }
    }

    Ok(None)
}

fn index_value(target: &Value, idx: &Value) -> Result<Value, JqErr> {
    if matches!(target, Value::Null) {
        return Ok(Value::Null);
    }
    match (target, idx) {
        (Value::Obj(_), Value::Str(k)) => Ok(target.obj_get(k).cloned().unwrap_or(Value::Null)),
        (Value::Arr(xs), Value::Num(n)) => {
            if !n.is_finite() {
                return Ok(Value::Null);
            }
            let mut i = n.trunc() as i64;
            if i < 0 {
                i += xs.len() as i64;
            }
            if i < 0 || i as usize >= xs.len() {
                Ok(Value::Null)
            } else {
                Ok(xs[i as usize].clone())
            }
        }
        _ => Err(JqErr::runtime(format!(
            "Cannot index {} with {}",
            target.jq_type(),
            idx.jq_type()
        ))),
    }
}

fn compile_regex(pattern: &str, flags: &str) -> Result<(Regex, bool), JqErr> {
    let mut global = false;
    let mut inline = String::new();
    let mut has_i = false;
    let mut has_m = false;
    let mut has_s = false;
    for ch in flags.chars() {
        match ch {
            'g' => global = true,
            'i' => {
                if !has_i {
                    has_i = true;
                    inline.push('i');
                }
            }
            'm' => {
                if !has_m {
                    has_m = true;
                    inline.push('m');
                }
            }
            's' => {
                if !has_s {
                    has_s = true;
                    inline.push('s');
                }
            }
            'p' => {
                if !has_m {
                    has_m = true;
                    inline.push('m');
                }
                if !has_s {
                    has_s = true;
                    inline.push('s');
                }
            }
            'x' | 'l' | 'n' => {}
            _ => return Err(JqErr::runtime("Invalid regex modifier")),
        }
    }
    let full = if inline.is_empty() {
        pattern.to_string()
    } else {
        format!("(?{}){}", inline, pattern)
    };
    Regex::new(&full)
        .map(|re| (re, global))
        .map_err(|e| JqErr::runtime(format!("Invalid regex: {}", e)))
}

pub fn eval_collect(
    prog: &Program,
    node_id: usize,
    input: &Value,
    env: &Env,
    ctx: &mut EvalCtx,
) -> Result<Vec<Value>, JqErr> {
    let mut out = Vec::new();
    eval_into(prog, node_id, input, env, ctx, &mut out)?;
    Ok(out)
}

fn eval_single(
    prog: &Program,
    node_id: usize,
    input: &Value,
    env: &Env,
    ctx: &mut EvalCtx,
) -> Result<Value, JqErr> {
    if let Some(r) = eval_ref_fast(prog, node_id, input, env)? {
        ctx.tick()?;
        return Ok(r.clone());
    }
    let mut out = Vec::with_capacity(1);
    eval_into(prog, node_id, input, env, ctx, &mut out)?;
    Ok(out.into_iter().next().unwrap_or(Value::Null))
}

fn apply_bin(op: BinOp, a: Value, b: Value) -> Result<Value, JqErr> {
    Ok(match op {
        BinOp::Add => jq_add(a, b)?,
        BinOp::Sub => jq_sub(a, b)?,
        BinOp::Mul => jq_mul(a, b)?,
        BinOp::Div => jq_div(a, b)?,
        BinOp::Mod => jq_mod(a, b)?,
        BinOp::Eq => Value::Bool(jq_eq(&a, &b)),
        BinOp::Neq => Value::Bool(!jq_eq(&a, &b)),
        BinOp::Lt => Value::Bool(jq_cmp(&a, &b).is_lt()),
        BinOp::Le => Value::Bool(jq_cmp(&a, &b).is_le()),
        BinOp::Gt => Value::Bool(jq_cmp(&a, &b).is_gt()),
        BinOp::Ge => Value::Bool(jq_cmp(&a, &b).is_ge()),
        BinOp::And => Value::Bool(a.truthy() && b.truthy()),
        BinOp::Or => Value::Bool(a.truthy() || b.truthy()),
        BinOp::Alt => {
            if a.truthy() {
                a
            } else {
                b
            }
        }
    })
}

fn update_field(target: &Value, field: &str, f: &mut dyn FnMut(&Value) -> Result<Value, JqErr>) -> Result<Value, JqErr> {
    match target {
        Value::Null => {
            let mut entries = Vec::new();
            let v = f(&Value::Null)?;
            entries.push((field.to_string(), v));
            Ok(Value::Obj(entries))
        }
        Value::Obj(entries) => {
            let mut out = entries.clone();
            let old = out
                .iter()
                .find(|(k, _)| k == field)
                .map(|(_, v)| v.clone())
                .unwrap_or(Value::Null);
            let new_val = f(&old)?;
            Value::obj_set(&mut out, field.to_string(), new_val);
            Ok(Value::Obj(out))
        }
        _ => Err(JqErr::runtime(format!(
            "Cannot index {} with string \"{}\"",
            target.jq_type(),
            field
        ))),
    }
}

pub fn eval_into(
    prog: &Program,
    node_id: usize,
    input: &Value,
    env: &Env,
    ctx: &mut EvalCtx,
    out: &mut Vec<Value>,
) -> Result<(), JqErr> {
    ctx.tick()?;
    ctx.depth += 1;
    if !ctx.unlimited && ctx.depth > ctx.max_depth {
        ctx.depth -= 1;
        ctx.truncated = true;
        return Err(JqErr::runtime("Recursion depth limit exceeded"));
    }
    let res = eval_inner(prog, node_id, input, env, ctx, out);
    ctx.depth -= 1;
    res
}

fn eval_inner(
    prog: &Program,
    node_id: usize,
    input: &Value,
    env: &Env,
    ctx: &mut EvalCtx,
    out: &mut Vec<Value>,
) -> Result<(), JqErr> {
    match &prog.nodes[node_id] {
        Expr::Identity => ctx.push_out(out, input.clone()),
        Expr::Recurse => {
            ctx.push_out(out, input.clone())?;
            match input {
                Value::Arr(xs) => {
                    for x in xs {
                        eval_into(prog, node_id, x, env, ctx, out)?;
                    }
                }
                Value::Obj(entries) => {
                    for (_, v) in entries {
                        eval_into(prog, node_id, v, env, ctx, out)?;
                    }
                }
                _ => {}
            }
            Ok(())
        }
        Expr::Lit(v) => ctx.push_out(out, v.clone()),
        Expr::Var(name) => match env.get(name) {
            Some(v) => ctx.push_out(out, v.clone()),
            None => Err(JqErr::runtime(format!("${} is not defined", name))),
        },
        Expr::Field { expr, name, optional } => {
            if matches!(prog.nodes[*expr], Expr::Identity) {
                match input {
                    Value::Obj(_) => {
                        return ctx.push_out(out, input.obj_get(name).cloned().unwrap_or(Value::Null));
                    }
                    Value::Null => return ctx.push_out(out, Value::Null),
                    _ if *optional => return Ok(()),
                    _ => {
                        return Err(JqErr::runtime(format!(
                            "Cannot index {} with string \"{}\"",
                            input.jq_type(),
                            name
                        )));
                    }
                }
            }
            let targets = match eval_collect(prog, *expr, input, env, ctx) {
                Ok(v) => v,
                Err(_) if *optional => return Ok(()),
                Err(e) => return Err(e),
            };
            for t in targets {
                match t.obj_get(name) {
                    Some(v) => ctx.push_out(out, v.clone())?,
                    None if matches!(t, Value::Null | Value::Obj(_)) => {
                        ctx.push_out(out, Value::Null)?;
                    }
                    None if *optional => {}
                    None => {
                        return Err(JqErr::runtime(format!(
                            "Cannot index {} with string \"{}\"",
                            t.jq_type(),
                            name
                        )));
                    }
                }
            }
            Ok(())
        }
        Expr::Index { expr, idx, optional } => {
            let targets = eval_collect(prog, *expr, input, env, ctx)?;
            let idxs = eval_collect(prog, *idx, input, env, ctx)?;
            for t in &targets {
                for iv in &idxs {
                    match index_value(t, iv) {
                        Ok(v) => ctx.push_out(out, v)?,
                        Err(_) if *optional => {}
                        Err(e) => return Err(e),
                    }
                }
            }
            Ok(())
        }
        Expr::Slice { expr, start, end, optional } => {
            let targets = eval_collect(prog, *expr, input, env, ctx)?;
            let starts: Vec<Option<f64>> = match start {
                Some(sn) => eval_collect(prog, *sn, input, env, ctx)?
                    .into_iter()
                    .map(|v| match v {
                        Value::Null => Ok(None),
                        Value::Num(n) => Ok(Some(n)),
                        _ => Err(JqErr::runtime("Start index must be a number")),
                    })
                    .collect::<Result<_, _>>()?,
                None => vec![None],
            };
            let ends: Vec<Option<f64>> = match end {
                Some(en) => eval_collect(prog, *en, input, env, ctx)?
                    .into_iter()
                    .map(|v| match v {
                        Value::Null => Ok(None),
                        Value::Num(n) => Ok(Some(n)),
                        _ => Err(JqErr::runtime("End index must be a number")),
                    })
                    .collect::<Result<_, _>>()?,
                None => vec![None],
            };
            for t in &targets {
                for &s in &starts {
                    for &e in &ends {
                        match jq_slice(t, s, e) {
                            Ok(v) => ctx.push_out(out, v)?,
                            Err(_) if *optional => {}
                            Err(err) => return Err(err),
                        }
                    }
                }
            }
            Ok(())
        }
        Expr::Iterate { expr, optional } => {
            let targets = eval_collect(prog, *expr, input, env, ctx)?;
            for t in targets {
                match t {
                    Value::Arr(xs) => {
                        for x in xs {
                            ctx.push_out(out, x)?;
                        }
                    }
                    Value::Obj(entries) => {
                        for (_, v) in entries {
                            ctx.push_out(out, v)?;
                        }
                    }
                    _ if *optional => {}
                    other => {
                        return Err(JqErr::runtime(format!(
                            "Cannot iterate over {}",
                            other.jq_type()
                        )));
                    }
                }
            }
            Ok(())
        }
        Expr::Pipe { lhs, rhs } => {
            // Fast path: `.[] | rhs` iterates by reference without cloning the entire array
            if let Expr::Iterate { expr, optional } = &prog.nodes[*lhs] {
                if matches!(prog.nodes[*expr], Expr::Identity) {
                    return match input {
                        Value::Arr(xs) => {
                            for x in xs {
                                eval_into(prog, *rhs, x, env, ctx, out)?;
                            }
                            Ok(())
                        }
                        Value::Obj(entries) => {
                            for (_, v) in entries {
                                eval_into(prog, *rhs, v, env, ctx, out)?;
                            }
                            Ok(())
                        }
                        _ if *optional => Ok(()),
                        other => Err(JqErr::runtime(format!(
                            "Cannot iterate over {}",
                            other.jq_type()
                        ))),
                    };
                }
            }
            let mid = eval_collect(prog, *lhs, input, env, ctx)?;
            for m in mid {
                eval_into(prog, *rhs, &m, env, ctx, out)?;
            }
            Ok(())
        }
        Expr::Comma { lhs, rhs } => {
            eval_into(prog, *lhs, input, env, ctx, out)?;
            eval_into(prog, *rhs, input, env, ctx, out)
        }
        Expr::UnaryNeg(inner) => {
            for v in eval_collect(prog, *inner, input, env, ctx)? {
                match v {
                    Value::Num(n) => ctx.push_out(out, Value::Num(-n))?,
                    other => {
                        return Err(JqErr::runtime(format!(
                            "{} cannot be negated",
                            other.jq_type()
                        )));
                    }
                }
            }
            Ok(())
        }
        Expr::Bin { op, lhs, rhs } => {
            if *op == BinOp::Alt {
                let ls = eval_collect(prog, *lhs, input, env, ctx)?;
                let mut produced = false;
                for v in ls {
                    if v.truthy() {
                        ctx.push_out(out, v)?;
                        produced = true;
                    }
                }
                if !produced {
                    eval_into(prog, *rhs, input, env, ctx, out)?;
                }
                return Ok(());
            }
            // Zero-alloc fast path for comparisons & logical ops on simple operands
            if let Some(b) = eval_truthy_fast(prog, node_id, input, env)? {
                return ctx.push_out(out, Value::Bool(b));
            }
            let ls = eval_collect(prog, *lhs, input, env, ctx)?;
            let rs = eval_collect(prog, *rhs, input, env, ctx)?;
            for a in &ls {
                for b in &rs {
                    ctx.push_out(out, apply_bin(*op, a.clone(), b.clone())?)?;
                }
            }
            Ok(())
        }
        Expr::Assign { op, lhs, rhs } => {
            let rhs_val = eval_single(prog, *rhs, input, env, ctx)?;
            match &prog.nodes[*lhs] {
                Expr::Field { expr, name, .. } if matches!(prog.nodes[*expr], Expr::Identity) => {
                    let next = update_field(input, name, &mut |old| match op {
                        AssignOp::Assign => Ok(rhs_val.clone()),
                        AssignOp::Update => eval_single(prog, *rhs, old, env, ctx),
                        AssignOp::PlusEq => jq_add(old.clone(), rhs_val.clone()),
                        AssignOp::MinusEq => jq_sub(old.clone(), rhs_val.clone()),
                        AssignOp::StarEq => jq_mul(old.clone(), rhs_val.clone()),
                        AssignOp::SlashEq => jq_div(old.clone(), rhs_val.clone()),
                        AssignOp::PercentEq => jq_mod(old.clone(), rhs_val.clone()),
                        AssignOp::AltEq => Ok(if old.truthy() {
                            old.clone()
                        } else {
                            rhs_val.clone()
                        }),
                    })?;
                    ctx.push_out(out, next)
                }
                Expr::Identity => {
                    let next = match op {
                        AssignOp::Assign => rhs_val,
                        AssignOp::Update => eval_single(prog, *rhs, input, env, ctx)?,
                        AssignOp::PlusEq => jq_add(input.clone(), rhs_val)?,
                        AssignOp::MinusEq => jq_sub(input.clone(), rhs_val)?,
                        AssignOp::StarEq => jq_mul(input.clone(), rhs_val)?,
                        AssignOp::SlashEq => jq_div(input.clone(), rhs_val)?,
                        AssignOp::PercentEq => jq_mod(input.clone(), rhs_val)?,
                        AssignOp::AltEq => {
                            if input.truthy() {
                                input.clone()
                            } else {
                                rhs_val
                            }
                        }
                    };
                    ctx.push_out(out, next)
                }
                _ => Err(JqErr::runtime("Unsupported assignment target")),
            }
        }
        Expr::Array(None) => ctx.push_out(out, Value::Arr(Vec::new())),
        Expr::Array(Some(inner)) => {
            let xs = eval_collect(prog, *inner, input, env, ctx)?;
            ctx.push_out(out, Value::Arr(xs))
        }
        Expr::Object(entries) => {
            let mut acc: Vec<Vec<(String, Value)>> = vec![Vec::new()];
            for entry in entries {
                let mut next_acc = Vec::new();
                match entry {
                    ObjEntry::Shorthand(name) => {
                        let val = input.obj_get(name).cloned().unwrap_or(Value::Null);
                        for mut obj in acc {
                            Value::obj_set(&mut obj, name.clone(), val.clone());
                            next_acc.push(obj);
                        }
                    }
                    ObjEntry::Pair { key_expr, val_expr } => {
                        let keys = eval_collect(prog, *key_expr, input, env, ctx)?;
                        let vals = eval_collect(prog, *val_expr, input, env, ctx)?;
                        for obj in &acc {
                            for k in &keys {
                                let ks = match k {
                                    Value::Str(s) => s.clone(),
                                    other => {
                                        return Err(JqErr::runtime(format!(
                                            "Cannot use {} as object key",
                                            other.jq_type()
                                        )));
                                    }
                                };
                                for v in &vals {
                                    let mut o = obj.clone();
                                    Value::obj_set(&mut o, ks.clone(), v.clone());
                                    next_acc.push(o);
                                }
                            }
                        }
                    }
                }
                acc = next_acc;
            }
            for obj in acc {
                ctx.push_out(out, Value::Obj(obj))?;
            }
            Ok(())
        }
        Expr::If { cond, then_b, else_b } => {
            if let Some(b) = eval_truthy_fast(prog, *cond, input, env)? {
                return if b {
                    eval_into(prog, *then_b, input, env, ctx, out)
                } else {
                    eval_into(prog, *else_b, input, env, ctx, out)
                };
            }
            for c in eval_collect(prog, *cond, input, env, ctx)? {
                if c.truthy() {
                    eval_into(prog, *then_b, input, env, ctx, out)?;
                } else {
                    eval_into(prog, *else_b, input, env, ctx, out)?;
                }
            }
            Ok(())
        }
        Expr::Try { inner, handler } => match eval_collect(prog, *inner, input, env, ctx) {
            Ok(vals) => {
                for v in vals {
                    ctx.push_out(out, v)?;
                }
                Ok(())
            }
            Err(e) => {
                if let Some(h) = handler {
                    let msg = Value::Str(e.msg);
                    eval_into(prog, *h, &msg, env, ctx, out)
                } else {
                    Ok(())
                }
            }
        },
        Expr::As { src, name, body } => {
            for v in eval_collect(prog, *src, input, env, ctx)? {
                let mut next_env = env.clone();
                next_env.insert(name.clone(), v);
                eval_into(prog, *body, input, &next_env, ctx, out)?;
            }
            Ok(())
        }
        Expr::Call { name, args } => call_builtin(prog, name, args, input, env, ctx, out),
    }
}

fn call_builtin(
    prog: &Program,
    name: &str,
    args: &[usize],
    input: &Value,
    env: &Env,
    ctx: &mut EvalCtx,
    out: &mut Vec<Value>,
) -> Result<(), JqErr> {
    let arity = args.len();
    match (name, arity) {
        ("empty", 0) => Ok(()),
        ("not", 0) => ctx.push_out(out, Value::Bool(!input.truthy())),
        ("type", 0) => ctx.push_out(out, Value::Str(input.jq_type().to_string())),
        ("length", 0) => {
            let n = match input {
                Value::Null => 0.0,
                Value::Str(s) => s.chars().count() as f64,
                Value::Arr(xs) => xs.len() as f64,
                Value::Obj(e) => e.len() as f64,
                Value::Num(x) => x.abs(),
                Value::Bool(_) => return Err(JqErr::runtime("boolean has no length")),
            };
            ctx.push_out(out, Value::Num(n))
        }
        ("utf8bytelength", 0) => match input {
            Value::Str(s) => ctx.push_out(out, Value::Num(s.len() as f64)),
            _ => Err(JqErr::runtime("utf8bytelength expects string")),
        },
        ("keys", 0) | ("keys_unsorted", 0) => {
            let sorted = name == "keys";
            match input {
                Value::Obj(entries) => {
                    let mut ks: Vec<String> = entries.iter().map(|(k, _)| k.clone()).collect();
                    if sorted {
                        ks.sort();
                    }
                    ctx.push_out(out, Value::Arr(ks.into_iter().map(Value::Str).collect()))
                }
                Value::Arr(xs) => ctx.push_out(
                    out,
                    Value::Arr((0..xs.len()).map(|i| Value::Num(i as f64)).collect()),
                ),
                _ => Err(JqErr::runtime(format!("{} has no keys", input.jq_type()))),
            }
        }
        ("values", 0) => {
            if !matches!(input, Value::Null) {
                ctx.push_out(out, input.clone())?;
            }
            Ok(())
        }
        ("select", 1) => {
            if let Some(b) = eval_truthy_fast(prog, args[0], input, env)? {
                if b {
                    ctx.push_out(out, input.clone())?;
                }
                return Ok(());
            }
            let c = eval_single(prog, args[0], input, env, ctx)?;
            if c.truthy() {
                ctx.push_out(out, input.clone())?;
            }
            Ok(())
        }
        ("map", 1) => match input {
            Value::Arr(xs) => {
                let mut res = Vec::with_capacity(xs.len());
                for x in xs {
                    eval_into(prog, args[0], x, env, ctx, &mut res)?;
                }
                ctx.push_out(out, Value::Arr(res))
            }
            _ => Err(JqErr::runtime("Cannot iterate over non-array in map")),
        },
        ("map_values", 1) => match input {
            Value::Arr(xs) => {
                let mut res = Vec::with_capacity(xs.len());
                for x in xs {
                    let vs = eval_collect(prog, args[0], x, env, ctx)?;
                    if let Some(first) = vs.into_iter().next() {
                        res.push(first);
                    }
                }
                ctx.push_out(out, Value::Arr(res))
            }
            Value::Obj(entries) => {
                let mut res = Vec::with_capacity(entries.len());
                for (k, v) in entries {
                    let vs = eval_collect(prog, args[0], v, env, ctx)?;
                    if let Some(first) = vs.into_iter().next() {
                        res.push((k.clone(), first));
                    }
                }
                ctx.push_out(out, Value::Obj(res))
            }
            _ => Err(JqErr::runtime("Cannot iterate over input in map_values")),
        },
        ("add", 0) => match input {
            Value::Arr(xs) => {
                let mut acc = Value::Null;
                for x in xs {
                    acc = jq_add(acc, x.clone())?;
                }
                ctx.push_out(out, acc)
            }
            _ => Err(JqErr::runtime("add expects an array")),
        },
        ("reverse", 0) => match input {
            Value::Arr(xs) => {
                let mut r = xs.clone();
                r.reverse();
                ctx.push_out(out, Value::Arr(r))
            }
            Value::Str(s) => ctx.push_out(out, Value::Str(s.chars().rev().collect())),
            _ => Err(JqErr::runtime("Cannot reverse input")),
        },
        ("sort", 0) => match input {
            Value::Arr(xs) => {
                let mut r = xs.clone();
                r.sort_by(jq_cmp);
                ctx.push_out(out, Value::Arr(r))
            }
            _ => Err(JqErr::runtime("sort expects an array")),
        },
        ("sort_by", 1) => match input {
            Value::Arr(xs) => {
                let mut keyed: Vec<(Vec<Value>, Value)> = Vec::with_capacity(xs.len());
                for x in xs {
                    keyed.push((eval_collect(prog, args[0], x, env, ctx)?, x.clone()));
                }
                keyed.sort_by(|(ka, _), (kb, _)| {
                    for (a, b) in ka.iter().zip(kb.iter()) {
                        let c = jq_cmp(a, b);
                        if !c.is_eq() {
                            return c;
                        }
                    }
                    ka.len().cmp(&kb.len())
                });
                ctx.push_out(out, Value::Arr(keyed.into_iter().map(|(_, v)| v).collect()))
            }
            _ => Err(JqErr::runtime("sort_by expects an array")),
        },
        ("unique", 0) => match input {
            Value::Arr(xs) => {
                let mut r = xs.clone();
                r.sort_by(jq_cmp);
                r.dedup_by(|a, b| jq_eq(a, b));
                ctx.push_out(out, Value::Arr(r))
            }
            _ => Err(JqErr::runtime("unique expects an array")),
        },
        ("has", 1) => {
            let k = eval_single(prog, args[0], input, env, ctx)?;
            let res = match (input, k) {
                (Value::Obj(_), Value::Str(ks)) => input.obj_get(&ks).is_some(),
                (Value::Arr(xs), Value::Num(n)) => {
                    let i = n as i64;
                    i >= 0 && (i as usize) < xs.len()
                }
                _ => false,
            };
            ctx.push_out(out, Value::Bool(res))
        }
        ("in", 1) => {
            let container = eval_single(prog, args[0], input, env, ctx)?;
            let res = match (&container, input) {
                (Value::Obj(_), Value::Str(ks)) => container.obj_get(ks).is_some(),
                (Value::Arr(xs), Value::Num(n)) => {
                    let i = *n as i64;
                    i >= 0 && (i as usize) < xs.len()
                }
                _ => false,
            };
            ctx.push_out(out, Value::Bool(res))
        }
        ("contains", 1) => {
            let other = eval_single(prog, args[0], input, env, ctx)?;
            ctx.push_out(out, Value::Bool(jq_contains(input, &other)))
        }
        ("inside", 1) => {
            let other = eval_single(prog, args[0], input, env, ctx)?;
            ctx.push_out(out, Value::Bool(jq_contains(&other, input)))
        }
        ("split", 1) => {
            let sep = eval_single(prog, args[0], input, env, ctx)?;
            match (input, sep) {
                (Value::Str(s), Value::Str(sp)) => ctx.push_out(out, Value::Arr(jq_split_str(s, &sp))),
                _ => Err(JqErr::runtime("split input and separator must be strings")),
            }
        }
        ("split", 2) | ("splits", 1) | ("splits", 2) => {
            let Value::Str(s) = input else {
                return Err(JqErr::runtime(format!("{} requires string input", name)));
            };
            let Value::Str(pat) = eval_single(prog, args[0], input, env, ctx)? else {
                return Err(JqErr::runtime(format!("{} regex must be a string", name)));
            };
            let fl = if arity == 2 {
                match eval_single(prog, args[1], input, env, ctx)? {
                    Value::Str(f) => f,
                    _ => String::new(),
                }
            } else {
                String::new()
            };
            let (re, _) = compile_regex(&pat, &fl)?;
            if name == "split" {
                ctx.push_out(out, Value::Arr(re.split(s).map(|p| Value::Str(p.to_string())).collect()))
            } else {
                for p in re.split(s) {
                    ctx.push_out(out, Value::Str(p.to_string()))?;
                }
                Ok(())
            }
        }
        ("join", 1) => {
            let Value::Str(sep) = eval_single(prog, args[0], input, env, ctx)? else {
                return Err(JqErr::runtime("join separator must be a string"));
            };
            let Value::Arr(xs) = input else {
                return Err(JqErr::runtime("join expects an array"));
            };
            let mut parts = Vec::with_capacity(xs.len());
            for x in xs {
                match x {
                    Value::Null => parts.push(String::new()),
                    Value::Bool(b) => parts.push(if *b { "true" } else { "false" }.to_string()),
                    Value::Num(n) => parts.push(format_number(*n)),
                    Value::Str(s) => parts.push(s.clone()),
                    other => {
                        return Err(JqErr::runtime(format!(
                            "{} cannot be joined",
                            other.jq_type()
                        )));
                    }
                }
            }
            ctx.push_out(out, Value::Str(parts.join(&sep)))
        }
        ("startswith", 1) => {
            let Value::Str(s) = input else { return Err(JqErr::runtime("startswith expects string")); };
            let Value::Str(p) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("startswith expects string")); };
            ctx.push_out(out, Value::Bool(s.starts_with(p.as_str())))
        }
        ("endswith", 1) => {
            let Value::Str(s) = input else { return Err(JqErr::runtime("endswith expects string")); };
            let Value::Str(p) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("endswith expects string")); };
            ctx.push_out(out, Value::Bool(s.ends_with(p.as_str())))
        }
        ("ltrimstr", 1) => {
            let Value::Str(s) = input else { return Err(JqErr::runtime("ltrimstr expects string")); };
            let Value::Str(p) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("ltrimstr expects string")); };
            ctx.push_out(out, Value::Str(s.strip_prefix(p.as_str()).unwrap_or(s).to_string()))
        }
        ("rtrimstr", 1) => {
            let Value::Str(s) = input else { return Err(JqErr::runtime("rtrimstr expects string")); };
            let Value::Str(p) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("rtrimstr expects string")); };
            ctx.push_out(out, Value::Str(s.strip_suffix(p.as_str()).unwrap_or(s).to_string()))
        }
        ("ascii_downcase", 0) => match input {
            Value::Str(s) => ctx.push_out(out, Value::Str(s.to_ascii_lowercase())),
            _ => Err(JqErr::runtime("ascii_downcase expects string")),
        },
        ("ascii_upcase", 0) => match input {
            Value::Str(s) => ctx.push_out(out, Value::Str(s.to_ascii_uppercase())),
            _ => Err(JqErr::runtime("ascii_upcase expects string")),
        },
        ("tonumber", 0) => match input {
            Value::Num(n) => ctx.push_out(out, Value::Num(*n)),
            Value::Str(s) => s
                .trim()
                .parse::<f64>()
                .map(|n| ctx.push_out(out, Value::Num(n)))
                .map_err(|_| JqErr::runtime(format!("Cannot parse '{}' as number", s)))?,
            _ => Err(JqErr::runtime("Cannot convert to number")),
        },
        ("tostring", 0) => match input {
            Value::Str(s) => ctx.push_out(out, Value::Str(s.clone())),
            other => {
                let mut s = String::new();
                crate::value::push_json_value(&mut s, other, "", 0, false, false);
                ctx.push_out(out, Value::Str(s))
            }
        },
        ("tojson", 0) => {
            let mut s = String::new();
            crate::value::push_json_value(&mut s, input, "", 0, false, false);
            ctx.push_out(out, Value::Str(s))
        }
        ("fromjson", 0) => match input {
            Value::Str(s) => {
                let vals = crate::value::parse_json_stream(s)?;
                match vals.into_iter().next() {
                    Some(v) => ctx.push_out(out, v),
                    None => Err(JqErr::parse("empty JSON string")),
                }
            }
            _ => Err(JqErr::runtime("fromjson expects string")),
        },
        ("to_entries", 0) => match input {
            Value::Obj(entries) => ctx.push_out(
                out,
                Value::Arr(
                    entries
                        .iter()
                        .map(|(k, v)| {
                            Value::Obj(vec![
                                ("key".to_string(), Value::Str(k.clone())),
                                ("value".to_string(), v.clone()),
                            ])
                        })
                        .collect(),
                ),
            ),
            _ => Err(JqErr::runtime("to_entries expects object")),
        },
        ("from_entries", 0) => match input {
            Value::Arr(xs) => {
                let mut entries = Vec::with_capacity(xs.len());
                for x in xs {
                    let k = x
                        .obj_get("key")
                        .or_else(|| x.obj_get("Key"))
                        .or_else(|| x.obj_get("name"))
                        .or_else(|| x.obj_get("Name"))
                        .and_then(|v| match v {
                            Value::Str(s) => Some(s.clone()),
                            _ => None,
                        })
                        .ok_or_else(|| JqErr::runtime("from_entries entry missing key"))?;
                    let v = x
                        .obj_get("value")
                        .or_else(|| x.obj_get("Value"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    Value::obj_set(&mut entries, k, v);
                }
                ctx.push_out(out, Value::Obj(entries))
            }
            _ => Err(JqErr::runtime("from_entries expects array")),
        },
        ("test", 1) | ("test", 2) => {
            let Value::Str(s) = input else { return Err(JqErr::runtime("test requires string input")); };
            let Value::Str(pat) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("test regex must be string")); };
            let fl = if arity == 2 {
                match eval_single(prog, args[1], input, env, ctx)? {
                    Value::Str(f) => f,
                    _ => String::new(),
                }
            } else {
                String::new()
            };
            let (re, _) = compile_regex(&pat, &fl)?;
            ctx.push_out(out, Value::Bool(re.is_match(s)))
        }
        ("sub", 2) | ("sub", 3) | ("gsub", 2) | ("gsub", 3) => {
            let Value::Str(s) = input else { return Err(JqErr::runtime("sub/gsub requires string input")); };
            let Value::Str(pat) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("regex must be string")); };
            let Value::Str(rep) = eval_single(prog, args[1], input, env, ctx)? else { return Err(JqErr::runtime("replacement must be string")); };
            let fl = if arity == 3 {
                match eval_single(prog, args[2], input, env, ctx)? {
                    Value::Str(f) => f,
                    _ => String::new(),
                }
            } else {
                String::new()
            };
            let (re, _) = compile_regex(&pat, &fl)?;
            let out_s = if name == "gsub" {
                re.replace_all(s, rep.as_str()).into_owned()
            } else {
                re.replace(s, rep.as_str()).into_owned()
            };
            ctx.push_out(out, Value::Str(out_s))
        }
        ("floor", 0) => match input {
            Value::Num(n) => ctx.push_out(out, Value::Num(n.floor())),
            _ => Err(JqErr::runtime("expected number")),
        },
        ("ceil", 0) => match input {
            Value::Num(n) => ctx.push_out(out, Value::Num(n.ceil())),
            _ => Err(JqErr::runtime("expected number")),
        },
        ("round", 0) => match input {
            Value::Num(n) => ctx.push_out(out, Value::Num(n.round())),
            _ => Err(JqErr::runtime("expected number")),
        },
        ("fabs", 0) => match input {
            Value::Num(n) => ctx.push_out(out, Value::Num(n.abs())),
            _ => Err(JqErr::runtime("expected number")),
        },
        ("sqrt", 0) => match input {
            Value::Num(n) => ctx.push_out(out, Value::Num(n.sqrt())),
            _ => Err(JqErr::runtime("expected number")),
        },
        ("range", 1) | ("range", 2) | ("range", 3) => {
            let (from, to, step) = if arity == 1 {
                let Value::Num(t) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("range requires numbers")); };
                (0.0, t, 1.0)
            } else {
                let Value::Num(f) = eval_single(prog, args[0], input, env, ctx)? else { return Err(JqErr::runtime("range requires numbers")); };
                let Value::Num(t) = eval_single(prog, args[1], input, env, ctx)? else { return Err(JqErr::runtime("range requires numbers")); };
                let s = if arity == 3 {
                    let Value::Num(sv) = eval_single(prog, args[2], input, env, ctx)? else { return Err(JqErr::runtime("range requires numbers")); };
                    sv
                } else {
                    1.0
                };
                (f, t, s)
            };
            if step == 0.0 {
                return Ok(());
            }
            let mut cur = from;
            while (step > 0.0 && cur < to) || (step < 0.0 && cur > to) {
                ctx.push_out(out, Value::Num(cur))?;
                cur += step;
            }
            Ok(())
        }
        ("error", 0) => Err(JqErr::runtime(format!("{:?}", input))),
        ("error", 1) => {
            let v = eval_single(prog, args[0], input, env, ctx)?;
            match v {
                Value::Str(s) => Err(JqErr::runtime(s)),
                other => Err(JqErr::runtime(format!("{:?}", other))),
            }
        }
        _ => Err(JqErr::runtime(format!("{}/{} is not defined", name, arity))),
    }
}
