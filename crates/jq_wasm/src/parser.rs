use crate::lexer::{tokenize, Token, TokKind};
use crate::types::JqErr;
use crate::value::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Eq,
    Neq,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
    Alt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssignOp {
    Assign,
    Update,
    PlusEq,
    MinusEq,
    StarEq,
    SlashEq,
    PercentEq,
    AltEq,
}

#[derive(Debug, Clone)]
pub enum ObjEntry {
    Shorthand(String),
    Pair { key_expr: usize, val_expr: usize },
}

#[derive(Debug, Clone)]
pub enum Expr {
    Identity,
    Recurse,
    Lit(Value),
    Var(String),
    Field { expr: usize, name: String, optional: bool },
    Index { expr: usize, idx: usize, optional: bool },
    Slice { expr: usize, start: Option<usize>, end: Option<usize>, optional: bool },
    Iterate { expr: usize, optional: bool },
    Pipe { lhs: usize, rhs: usize },
    Comma { lhs: usize, rhs: usize },
    UnaryNeg(usize),
    Bin { op: BinOp, lhs: usize, rhs: usize },
    Assign { op: AssignOp, lhs: usize, rhs: usize },
    Array(Option<usize>),
    Object(Vec<ObjEntry>),
    If { cond: usize, then_b: usize, else_b: usize },
    Try { inner: usize, handler: Option<usize> },
    As { src: usize, name: String, body: usize },
    Call { name: String, args: Vec<usize> },
}

pub struct Program {
    pub nodes: Vec<Expr>,
    pub root: usize,
}

impl Program {
    pub fn push(&mut self, e: Expr) -> usize {
        let id = self.nodes.len();
        self.nodes.push(e);
        id
    }
}

struct Parser {
    toks: Vec<Token>,
    pos: usize,
    nodes: Vec<Expr>,
}

impl Parser {
    fn peek(&self) -> &TokKind {
        self.toks.get(self.pos).map(|t| &t.kind).unwrap_or(&TokKind::Eof)
    }

    fn bump(&mut self) -> TokKind {
        let tok = self.toks.get(self.pos).map(|t| t.kind.clone()).unwrap_or(TokKind::Eof);
        if self.pos < self.toks.len() {
            self.pos += 1;
        }
        tok
    }

    fn eat(&mut self, target: &TokKind) -> bool {
        if self.peek() == target {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn expect(&mut self, target: &TokKind, msg: &str) -> Result<(), JqErr> {
        if self.eat(target) {
            Ok(())
        } else {
            Err(JqErr::syntax(msg))
        }
    }

    fn push(&mut self, e: Expr) -> usize {
        let id = self.nodes.len();
        self.nodes.push(e);
        id
    }

    fn parse_pipe(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_comma()?;
        while self.eat(&TokKind::Pipe) {
            let rhs = self.parse_comma()?;
            lhs = self.push(Expr::Pipe { lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_comma(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_assign()?;
        while self.eat(&TokKind::Comma) {
            let rhs = self.parse_assign()?;
            lhs = self.push(Expr::Comma { lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_assign(&mut self) -> Result<usize, JqErr> {
        let lhs = self.parse_alt()?;
        let op = match self.peek() {
            TokKind::Eq => Some(AssignOp::Assign),
            TokKind::UpdatePipe => Some(AssignOp::Update),
            TokKind::PlusEq => Some(AssignOp::PlusEq),
            TokKind::MinusEq => Some(AssignOp::MinusEq),
            TokKind::StarEq => Some(AssignOp::StarEq),
            TokKind::SlashEq => Some(AssignOp::SlashEq),
            TokKind::PercentEq => Some(AssignOp::PercentEq),
            TokKind::AltEq => Some(AssignOp::AltEq),
            _ => None,
        };
        if let Some(op) = op {
            self.bump();
            let rhs = self.parse_assign()?;
            return Ok(self.push(Expr::Assign { op, lhs, rhs }));
        }
        if matches!(self.peek(), TokKind::Ident(s) if s == "as") {
            self.bump();
            let name = match self.bump() {
                TokKind::Var(v) => v,
                _ => return Err(JqErr::syntax("Expected $variable after 'as'")),
            };
            self.expect(&TokKind::Pipe, "Expected '|' after 'as $var'")?;
            let body = self.parse_pipe()?;
            return Ok(self.push(Expr::As { src: lhs, name, body }));
        }
        Ok(lhs)
    }

    fn parse_alt(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_or()?;
        while self.eat(&TokKind::Alt) {
            let rhs = self.parse_or()?;
            lhs = self.push(Expr::Bin { op: BinOp::Alt, lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_or(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_and()?;
        while matches!(self.peek(), TokKind::Ident(s) if s == "or") {
            self.bump();
            let rhs = self.parse_and()?;
            lhs = self.push(Expr::Bin { op: BinOp::Or, lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_and(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_cmp()?;
        while matches!(self.peek(), TokKind::Ident(s) if s == "and") {
            self.bump();
            let rhs = self.parse_cmp()?;
            lhs = self.push(Expr::Bin { op: BinOp::And, lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_cmp(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_add()?;
        loop {
            let op = match self.peek() {
                TokKind::EqEq => BinOp::Eq,
                TokKind::Neq => BinOp::Neq,
                TokKind::Lt => BinOp::Lt,
                TokKind::Le => BinOp::Le,
                TokKind::Gt => BinOp::Gt,
                TokKind::Ge => BinOp::Ge,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_add()?;
            lhs = self.push(Expr::Bin { op, lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_add(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_mul()?;
        loop {
            let op = match self.peek() {
                TokKind::Plus => BinOp::Add,
                TokKind::Minus => BinOp::Sub,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_mul()?;
            lhs = self.push(Expr::Bin { op, lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_mul(&mut self) -> Result<usize, JqErr> {
        let mut lhs = self.parse_unary()?;
        loop {
            let op = match self.peek() {
                TokKind::Star => BinOp::Mul,
                TokKind::Slash => BinOp::Div,
                TokKind::Percent => BinOp::Mod,
                _ => break,
            };
            self.bump();
            let rhs = self.parse_unary()?;
            lhs = self.push(Expr::Bin { op, lhs, rhs });
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<usize, JqErr> {
        if self.eat(&TokKind::Minus) {
            let inner = self.parse_unary()?;
            return Ok(self.push(Expr::UnaryNeg(inner)));
        }
        self.parse_postfix()
    }

    fn parse_postfix(&mut self) -> Result<usize, JqErr> {
        let mut expr = self.parse_primary()?;
        loop {
            match self.peek() {
                TokKind::Dot => {
                    self.bump();
                    let name = match self.peek().clone() {
                        TokKind::Ident(s) => {
                            self.bump();
                            s
                        }
                        TokKind::Str(s) => {
                            self.bump();
                            s
                        }
                        TokKind::LBracket => {
                            expr = self.parse_bracket_suffix(expr)?;
                            continue;
                        }
                        _ => return Err(JqErr::syntax("Expected field name after '.'")),
                    };
                    let optional = self.eat(&TokKind::Question);
                    expr = self.push(Expr::Field { expr, name, optional });
                }
                TokKind::LBracket => {
                    expr = self.parse_bracket_suffix(expr)?;
                }
                TokKind::Question => {
                    self.bump();
                    expr = self.push(Expr::Try { inner: expr, handler: None });
                }
                _ => break,
            }
        }
        Ok(expr)
    }

    fn parse_bracket_suffix(&mut self, expr: usize) -> Result<usize, JqErr> {
        self.bump(); // '['
        if self.eat(&TokKind::RBracket) {
            let optional = self.eat(&TokKind::Question);
            return Ok(self.push(Expr::Iterate { expr, optional }));
        }
        if self.eat(&TokKind::Colon) {
            let end = if self.peek() == &TokKind::RBracket {
                None
            } else {
                Some(self.parse_pipe()?)
            };
            self.expect(&TokKind::RBracket, "Expected ']' in slice")?;
            let optional = self.eat(&TokKind::Question);
            return Ok(self.push(Expr::Slice { expr, start: None, end, optional }));
        }
        let first = self.parse_pipe()?;
        if self.eat(&TokKind::Colon) {
            let end = if self.peek() == &TokKind::RBracket {
                None
            } else {
                Some(self.parse_pipe()?)
            };
            self.expect(&TokKind::RBracket, "Expected ']' in slice")?;
            let optional = self.eat(&TokKind::Question);
            return Ok(self.push(Expr::Slice { expr, start: Some(first), end, optional }));
        }
        self.expect(&TokKind::RBracket, "Expected ']' in index")?;
        let optional = self.eat(&TokKind::Question);
        Ok(self.push(Expr::Index { expr, idx: first, optional }))
    }

    fn parse_if_tail(&mut self) -> Result<usize, JqErr> {
        let cond = self.parse_pipe()?;
        if !matches!(self.peek(), TokKind::Ident(s) if s == "then") {
            return Err(JqErr::syntax("Expected 'then' in if expression"));
        }
        self.bump();
        let then_b = self.parse_pipe()?;
        let else_b = if matches!(self.peek(), TokKind::Ident(s) if s == "elif") {
            self.bump();
            self.parse_if_tail()?
        } else if matches!(self.peek(), TokKind::Ident(s) if s == "else") {
            self.bump();
            let e = self.parse_pipe()?;
            if !matches!(self.peek(), TokKind::Ident(s) if s == "end") {
                return Err(JqErr::syntax("Expected 'end' in if expression"));
            }
            self.bump();
            e
        } else if matches!(self.peek(), TokKind::Ident(s) if s == "end") {
            self.bump();
            self.push(Expr::Identity)
        } else {
            return Err(JqErr::syntax("Expected 'elif', 'else', or 'end'"));
        };
        Ok(self.push(Expr::If { cond, then_b, else_b }))
    }

    fn parse_primary(&mut self) -> Result<usize, JqErr> {
        match self.bump() {
            TokKind::Dot => {
                if let TokKind::Ident(s) = self.peek().clone() {
                    self.bump();
                    let optional = self.eat(&TokKind::Question);
                    let id = self.push(Expr::Identity);
                    return Ok(self.push(Expr::Field { expr: id, name: s, optional }));
                }
                if let TokKind::Str(s) = self.peek().clone() {
                    self.bump();
                    let optional = self.eat(&TokKind::Question);
                    let id = self.push(Expr::Identity);
                    return Ok(self.push(Expr::Field { expr: id, name: s, optional }));
                }
                if self.peek() == &TokKind::LBracket {
                    let id = self.push(Expr::Identity);
                    return self.parse_bracket_suffix(id);
                }
                Ok(self.push(Expr::Identity))
            }
            TokKind::DotDot => Ok(self.push(Expr::Recurse)),
            TokKind::Num(n) => Ok(self.push(Expr::Lit(Value::Num(n)))),
            TokKind::Str(s) => Ok(self.push(Expr::Lit(Value::Str(s)))),
            TokKind::Var(v) => Ok(self.push(Expr::Var(v))),
            TokKind::LParen => {
                let inner = self.parse_pipe()?;
                self.expect(&TokKind::RParen, "Expected ')'")?;
                Ok(inner)
            }
            TokKind::LBracket => {
                if self.eat(&TokKind::RBracket) {
                    return Ok(self.push(Expr::Array(None)));
                }
                let inner = self.parse_pipe()?;
                self.expect(&TokKind::RBracket, "Expected ']'")?;
                Ok(self.push(Expr::Array(Some(inner))))
            }
            TokKind::LBrace => {
                let mut entries = Vec::new();
                if !self.eat(&TokKind::RBrace) {
                    loop {
                        let entry = if self.eat(&TokKind::LParen) {
                            let key_expr = self.parse_pipe()?;
                            self.expect(&TokKind::RParen, "Expected ')' in computed object key")?;
                            self.expect(&TokKind::Colon, "Expected ':' after computed key")?;
                            let val_expr = self.parse_alt()?;
                            ObjEntry::Pair { key_expr, val_expr }
                        } else {
                            let key_name = match self.bump() {
                                TokKind::Ident(s) | TokKind::Str(s) => s,
                                _ => return Err(JqErr::syntax("Expected object key")),
                            };
                            if self.eat(&TokKind::Colon) {
                                let key_expr = self.push(Expr::Lit(Value::Str(key_name)));
                                let val_expr = self.parse_alt()?;
                                ObjEntry::Pair { key_expr, val_expr }
                            } else {
                                ObjEntry::Shorthand(key_name)
                            }
                        };
                        entries.push(entry);
                        if !self.eat(&TokKind::Comma) {
                            break;
                        }
                        if self.peek() == &TokKind::RBrace {
                            break;
                        }
                    }
                    self.expect(&TokKind::RBrace, "Expected '}'")?;
                }
                Ok(self.push(Expr::Object(entries)))
            }
            TokKind::Ident(name) => match name.as_str() {
                "null" => Ok(self.push(Expr::Lit(Value::Null))),
                "true" => Ok(self.push(Expr::Lit(Value::Bool(true)))),
                "false" => Ok(self.push(Expr::Lit(Value::Bool(false)))),
                "if" => self.parse_if_tail(),
                "try" => {
                    let inner = self.parse_unary()?;
                    let handler = if matches!(self.peek(), TokKind::Ident(s) if s == "catch") {
                        self.bump();
                        Some(self.parse_unary()?)
                    } else {
                        None
                    };
                    Ok(self.push(Expr::Try { inner, handler }))
                }
                _ => {
                    let mut args = Vec::new();
                    if self.eat(&TokKind::LParen) {
                        if !self.eat(&TokKind::RParen) {
                            loop {
                                args.push(self.parse_pipe()?);
                                if !self.eat(&TokKind::Semicolon) {
                                    break;
                                }
                            }
                            self.expect(&TokKind::RParen, "Expected ')' after call arguments")?;
                        }
                    }
                    Ok(self.push(Expr::Call { name, args }))
                }
            },
            other => Err(JqErr::syntax(format!("Unexpected token {:?}", other))),
        }
    }
}

pub fn parse_filter(src: &str) -> Result<Program, JqErr> {
    let toks = tokenize(src)?;
    let mut p = Parser {
        toks,
        pos: 0,
        nodes: Vec::new(),
    };
    let root = p.parse_pipe()?;
    if p.peek() != &TokKind::Eof {
        return Err(JqErr::syntax(format!("Unexpected trailing token {:?}", p.peek())));
    }
    Ok(Program { nodes: p.nodes, root })
}
