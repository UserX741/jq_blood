# Contributing to `jq_blood`

> **First, a naming note.** Links to `jqlang.org` and `play.jqlang.org`
> anywhere in this repo belong to the **original project / upstream
> reference** (`jq` by jqlang) — they are not `jq_blood` pages.
> `jq_blood` is the Blood 0.0.30 port in [`jq_blood/`](jq_blood/),
> documented in the [README](README.md). Upstream `jq-1.7.1` is the
> full-spec reference implementation we benchmark and parity-check
> against; it is not the codebase being edited here.

`jq_blood/` is a strict 1:1 port of the `src-web/jq` TypeScript engine to
[Blood](https://blood-lang.org) 0.0.30. A Rust implementation of the same
engine lives in `crates/jq_wasm/` (compiled to WebAssembly; streaming fast
paths in `stream.rs`), bridged from TypeScript by
`src-web/jq/wasmBridge.ts`. Keep TS / Blood / WASM behaviour in parity;
`jq_blood/*.blood` stays untouched by WASM/docs-only work.

---

## Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| Blood | `0.0.30` (`#b47e811c, store vintage #0a10e4f8`) | check / test / lint / build |
| Clang + `lld` | Clang 16+ | native binary (`blood build`) only |
| `jq` | `1.7.1` | benchmark/parity comparison only (optional locally; CI installs it) |
| Rust + `wasm-pack` | stable, target `wasm32-unknown-unknown` | WASM tests/build (`cargo test`, `npm run build:wasm`) |
| Node.js + `npm` | current LTS | TS lint/build and the TS-vs-WASM benchmark harness |

Install Blood:

```bash
curl -fsSL https://blood-lang.org/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"
blood --version   # blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)
```

Before writing Blood code, consult the official Blood skill (upstream
reference, not vendored into this repo):
<https://raw.githubusercontent.com/anomalyco/blood/dev/skills/blood/SKILL.md>
and run `blood guide` / `blood guide std` / `blood guide list` locally.

---

## Setup & verification (run after every edit)

```bash
export PATH="$HOME/.blood/bin:$PATH"

env -C jq_blood blood check                 # ok: check
env -C jq_blood blood test --engine vm      # 24/24 passed, 0 failed, 0 refused
env -C jq_blood blood lint                  # exit 0 (advice only, no warnings)
env -C jq_blood blood build --release -o target/jq_blood   # native binary (Clang 16+ + lld)

cargo test --manifest-path crates/jq_wasm/Cargo.toml            # 7/7 passed
npm install && npm run build:wasm                               # WASM pkg (retry CARGO_BUILD_JOBS=1 on transient rustc SIGSEGV)
npm run lint && npm run build                                   # TS 7.1 typecheck + Vite build
BENCH_RECORDS=50000 BENCH_RUNS=7 npx tsx scripts/benchmark.mjs  # TS vs WASM harness (README has the 100 MiB run)
```

CI (`.github/workflows/blood-build.yml`, `ubuntu-24.04`) runs exactly these
gates plus the benchmark and smoke assertions below.

### Native edge checks (after building)

```bash
B=./jq_blood/target/jq_blood

printf ''        | $B -c .                                   # empty input: ec 0, no output
printf '[1,2,]'  | $B -c .; echo $?                          # invalid JSON: ec 4
$B -n 'range(0; 5001)' >/dev/null; echo $?                  # safety cap: ec 5
$B --unlimited -n 'range(0; 5001)' | wc -l                   # 5001 (caps lifted)
printf '1' > /tmp/a.json; printf '2' > /tmp/b.json
$B -c . /tmp/a.json /tmp/b.json                             # "1\n2" (multi-file separator)
$B -R -s -c . /tmp/a.json /tmp/b.json                       # "\"12\"" (no separator with -R -s)
$B -n -c now                                                # epoch seconds (native only)
$B --help >/dev/null; echo $?                               # 0
$B --version                                                # jq_blood 0.1.0
```

Late-error atomicity (must emit **0 bytes** on stdout):

```bash
$B --unlimited -c 'map(select(.active and .score > 50))' leak.json  # predicate errors on a late element: ec 5, empty stdout
$B --unlimited -c '.' truncarr.json                                # truncated array: ec 4, empty stdout
```

---

## File map

### Key directories

| Path | What it is | Your rules |
| --- | --- | --- |
| `jq_blood/` | The Blood port | Edit `*.blood` here only for Blood work; keep out of WASM/docs commits |
| `src-web/` | React + Vite + TypeScript jq Playground; TS engine baseline in `src-web/jq/` (`runner.ts`, `types.ts`) + WASM bridge | Keep TS/Blood/WASM parity. Bridge (`wasmBridge.ts`): `run_jq_wasm_formatted`, `handle.free()` in `finally`, TS fallback |
| `crates/jq_wasm/` | Rust/WASM engine (`lib.rs` exports; `stream.rs` fast paths) | `cargo test` 7/7; `npm run build:wasm` (`CARGO_BUILD_JOBS=1` fallback). Never commit `pkg/`/`target/` |
| `scripts/benchmark.mjs` | TS-vs-WASM benchmark harness | Warmup + timed runs, SHA-256 check; fixtures only under `/tmp`, delete after |
| `.github/workflows/blood-build.yml` | CI: check/test/lint/build/benchmark/smoke | Keep benchmark SHA assertions intact |
| `docs/`, `public/`, `vendor/`, `build/` | Upstream/web project assets | Leave as-is unless your change is about them |
| (repo root files) | `README.md`, `jq_blood/PORT_GAPS.md`, this file, `package.json`, `vite.config.ts`, `index.html`, `COPYING`, `Dockerfile`, `metadata.json`, `tsconfig.json` | Docs stay consistent with verified numbers |

### `jq_blood/` files

| File | Responsibility | Entry points | Safety / parity notes |
| --- | --- | --- | --- |
| `jq_blood/package.blood` | Package manifest | `name: "jq_blood"`, `entry: "jq_blood.main"`, dep `regex 0.1.0` | Bump version deliberately; keep dep pinned |
| `jq_blood/types.blood` | Core types: `Value`, `PathSeg`, `JqErr` + constructors, `TokenKind`/`Token`, AST (`AstNode`, `Program`), `Options` (incl. `now_secs`/`has_now`, `unlimited`), `RunResult` | `default_options()`, `err_runtime/syntax/parse/halt/break` | `Options` shape is the CLI↔evaluator contract — change with care |
| `jq_blood/lexer.blood` | Filter lexer: tokens, string-interpolation parts, numbers, keywords | `lex_next`, `LexerState` | Syntax errors exit `3`; keep `src-web/jq` tokenisation parity |
| `jq_blood/parser.blood` | Recursive-descent parser → `Program` (nodes + patterns) | `parse_filter` | Precedence/associativity must match `src-web/jq` exactly |
| `jq_blood/value.blood` | JSON value operations: compare/equality, indexing, slicing, path set/get, object merge, walk helpers, number/string formatting, date helpers | `push_json_value`, `jq_index_value`, `jq_set_path`, `value_clone` | Depth-capped recursion (`jq_*_depth`); object key order = insertion order (unseeded `Map` — see `PORT_GAPS.md`) |
| `jq_blood/eval.blood` | Evaluator + all builtins (`map`, `select`, `sort_by`, `group_by`, regex ops, dates, math…), `EvalCtx` with caps | `eval_filter_with_caps[_now]`, `eval_node_direct`, `make_eval_ctx` | Caps live here (`max_steps=400000`, `max_outputs=5000`, exit `5` on truncation); `now/0` only answers when a clock was injected into `EvalCtx` |
| `jq_blood/runner.blood` | JSON stream reader (`JsonReader`), windowed chunk reader (`ChunkWindow`), formatting (`format_jq_value`), DOM runner + streaming CLI | `parse_json_stream`, `run_jq`, `run_jq_cli_stream_chunks` | Streaming fast paths (compact `.`, `map(select(...))`, `.[] \| rhs`): never flush mid-array for `.`/`map(select(...))` — late errors must emit 0 stdout bytes |
| `jq_blood/main.blood` | CLI: argument parsing, `--help`/`--version`, 64 KB chunked file/stdin loading (UTF-8-safe), multi-file `\n` joining, `now` injection | `pub fn main()`, `parse_cli`, `load_file_chunks`, `load_stdin_chunks` | The only `std.sys.Host` boundary; keep whole-file `str` buffering out of streaming paths |
| `jq_blood/jq_tests.blood` | VM parity test suite + test helpers | `test "..."` blocks (24), `jq_eval_compact/raw` | Runs on `--engine vm` (no host effects); test names must not collide with `fn` names |
| `jq_blood/PORT_GAPS.md` | Honest gap list vs upstream `jq-1.7.1` | — | Update in the same PR as any behaviour change; keep verified numbers exact |
| `jq_blood/package.lock` | Locked dependency (`regex 0.1.0`) | — | Regenerate via `blood` tooling, never hand-edit |

---

## Parity expectations vs `jq-1.7.1`

- **Byte-for-byte on benchmarked filters.** On the 100k-record fixture
  (`5817781` B), all three filters (`.`, `.[] | .id`,
  `map(select(.active and .score > 50))`) produce identical SHA-256 to
  `jq-1.7.1 -c` (see README benchmark table). CI asserts this — a mismatch
  is a regression, full stop.
- **32-case CLI sweep:** 26/32 cases match upstream stdout+exit exactly.
  The 6 differences are documented baseline behaviour, **not** bugs to
  “fix” casually: parse-error exit `4` (upstream `5`), undefined-function
  exit `5` (upstream `3`), unknown-option exit `3` (upstream `2`), safety
  caps (exit `5` unless `--unlimited`, which upstream rejects), and the
  `jq_blood 0.1.0` version string.
- **Verified numbers (keep docs consistent):** binary `1284608` B vs
  `jq-1.7.1` `2319424` B; **4.1×–6.4× faster**, **5.2×–8.2× lower** peak
  RSS on the benchmarked filters; VM tests **24/24**; native edge sweep
  **17/17**; `blood lint` exit `0`, zero warnings.
- **TS vs Rust/WASM (100 MiB):** fixture 104,857,671 B / 1,479,004 records
  (generated in `/tmp`, deleted after via `EXIT` trap); TS vs WASM ratios
  **5.16×** (`.`) / **3.97×** (`.[] | .id`) / **3.77×**
  (`map(select(...))`), all 30 runs SHA-256 identical — full table in
  README. Rust tests **7/7**; `npm run build:wasm`, `npm run lint`,
  `npm run build` pass.
- **Feature gaps are documented, not hidden:** `import`/`include`,
  `decNumber`, advanced Oniguruma regex, real `env/0`, UTC-only
  `localtime`, plain `-C` output — see `jq_blood/PORT_GAPS.md` before
  claiming parity for any of them.

## Blood coding rules (from the official skill)

- `let` bindings only (no `let mut`); borrow by default, `mut`/`move` to own.
- Propagate failures with `?`, `??`, or `catch` — never `.unwrap()`.
- `catch` arms qualify variants (`NotFound {}`, `JqErr { .. }`); no trailing `_ =>` when exhaustive.
- `//`/`///` comments only — `/* */` block comments are refused.
- `defer` for structured cleanup (e.g. `close_quiet`), not for trap paths.
- After edits: `blood check`, `blood test --engine vm`, `blood lint` (all three).
- Unseeded `Map`/`Set` caveat: input-controlled keys (JSON objects) are not
  hash-flooding resistant — see `PORT_GAPS.md`; don’t claim otherwise.

## License

Repo-originated code (`jq_blood/`, `crates/jq_wasm/`, `src-web/`, docs/CI) is licensed
**GPL-3.0-only** — see [`LICENSE`](LICENSE). Upstream-derived material
keeps its terms in [`COPYING`](COPYING) (upstream `jq` MIT / docs CC BY 3.0 /
`decNumber` ICU), and `vendor/oniguruma` keeps its own submodule terms.
Do not add files under other license terms without updating `LICENSE`.

## Repository hygiene (strict)

- **No AI/tooling clutter in the repo:** no assistant configs
  (`.claude/`, `.cursor/`, IDE settings), agent-prompt files, skill
  snapshots, chat/session logs, or local compiler wrappers may be committed.
  `.gitignore` already excludes `.claude/`, `.trail/`, `graft/`, logs, and
  caches — keep it that way and delete such dirs if a tool recreates them.
- **No secrets, ever:** no tokens/PATs/credentials in files, commit
  messages, remote URLs, or `.git/config`; no `.env*` files. Push with
  one-shot env/askpass auth only.
- **No build output in git:** `jq_blood/target/jq_blood` is built by CI and
  released separately — it is gitignored and must not be re-added. Same
  for `crates/jq_wasm/pkg/`, `crates/jq_wasm/target/`, `node_modules/`,
  and `dist/`.
- **`jq_blood/*.blood` untouched by WASM/docs work:** stage Blood files
  only in dedicated Blood commits; WASM/docs commits must not include
  `*.blood` changes.
- **Git identity is pinned repo-locally** (`git config --local user.name /
  user.email`); never overwrite global git config for this repo, and keep
  `origin` token-free (`https://github.com/UserX741/blood-jq`).

## Pull-request checklist

- [ ] `blood check`, `blood test --engine vm` (24/24), `blood lint` (exit 0);
      `cargo test --manifest-path crates/jq_wasm/Cargo.toml` (7/7);
      `npm run lint` + `npm run build` + `npm run build:wasm`
- [ ] Native edge checks pass (or “native unavailable” stated with reason)
- [ ] Benchmark SHA-256 still identical to `jq-1.7.1` on all 3 filters
- [ ] No `jq_blood/*.blood`, secrets, or build output (`node_modules/`,
      `dist/`, `*/target/`, `crates/jq_wasm/pkg/`) staged
- [ ] `PORT_GAPS.md` + README numbers updated if behaviour changed
- [ ] Commit message summarises behaviour, safety, and verification impact
