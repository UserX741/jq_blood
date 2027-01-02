# Parity gaps — `jq_blood` vs upstream `jq-1.7.1`

> Honest scope, in one page. `jq_blood` is a strict 1:1 port of the
> `src-web/jq` TypeScript engine to Blood 0.0.30 — **not** upstream C `jq`.
> Where behaviour differs from upstream `jq-1.7.1`, it is listed here, with
> the reason. Anything not listed here matches the `src-web/jq` baseline.
>
> Naming: `jqlang.org` / `play.jqlang.org` are the **original project /
> upstream reference** — not `jq_blood` pages.

## Verified baseline (measured, do not paraphrase loosely)

| Fact | Value |
| --- | --- |
| Toolchain | Blood `0.0.30 (#b47e811c, store vintage #0a10e4f8)` |
| `blood check` | ✅ `ok: check`, exit `0` |
| `blood test --engine vm` | ✅ **24/24** passed, 0 failed, 0 refused |
| `blood lint` | ✅ exit `0`, advice only, **0 warnings** |
| Native binary | ✅ `jq_blood/target/jq_blood` = **1284608 B** (Clang 21.1.8 + `lld` locally; `ubuntu-24.04` CI) |
| Upstream binary | `jq-1.7.1` linux-amd64 = **2319424 B** |
| Benchmark fixture | 100,000 records, **5817781 B** compact JSON |
| Benchmark result | **4.1×–6.4× faster**, **5.2×–8.2× lower** peak RSS; **SHA-256 identical** on `.`, `.[] \| .id`, `map(select(.active and .score > 50))` (full table in `../README.md`) |
| CLI parity sweep | 26/32 exact stdout+exit vs `jq-1.7.1`; 6 differences = the baseline items in §2 |
| Native edge sweep | **17/17** (empty input, deep nesting, invalid JSON, caps/`--unlimited`, multi-file, `now`/`--help`/`--version`, late-error atomicity) |
| Rust/WASM (reference, §6) | `cargo test` **7/7**; `npm run build:wasm` + TS lint/build pass; TS-vs-WASM 100 MiB ratios **5.16× / 3.97× / 3.77×**, SHA-256 identical (full table in `../README.md`) |

## 1. Upstream features not implemented

These exist in upstream `jq-1.7.1` and are absent here. Prefer upstream
`jq` (the [upstream reference](https://jqlang.org)) when you need them.

| Feature | `jq_blood` behaviour | Notes |
| --- | --- | --- |
| `import` / `include` | ❌ No module system | Absent in `src-web/jq` baseline too |
| `decNumber` arithmetic | ❌ Numbers are `f64` | No arbitrary-precision decimal |
| Oniguruma regex extras | ⚠️ `regex 0.1.0` subset | Backreferences, lookarounds etc. differ; flags `x`, `l`, `p`, `n` accepted as no-ops |
| `env/0` | Returns `{}` | Matches `src-web/jq` baseline; host environment is not exposed (even though Blood 0.0.30 has `std.os.environ_bytes()`) |
| `localtime/0`, `strflocaltime/1` | Delegate to UTC (`gmtime`/`strftime`) | No local timezone database configured; no UTC-vs-local distinction exposed |
| `-C` / `--color-output` | Accepted, plain uncolored output | Flag parses; no ANSI colour emission |

## 2. Baseline behaviour deltas vs `jq-1.7.1`

Locked in by `src-web/jq` parity tests — changing these is a deliberate
baseline decision, not a drive-by fix.

| Behaviour | `jq_blood` | `jq-1.7.1` |
| --- | --- | --- |
| JSON parse error exit | `4` | `5` |
| Undefined-function error exit | `5` (own message) | `3` (with source context) |
| Unknown CLI option exit | `3` | `2` |
| Runtime error (`error`, `1/0`, …) exit | `5` | `5` ✅ |
| `--version` output | `jq_blood 0.1.0` (exit `0`) | `jq-1.7.1` (exit `0`) |
| `--unlimited` | ✅ lifts safety caps (exit `0` on huge streams) | ❌ unknown option (exit `2`) |
| Safety caps | `max_steps=400000`, `max_outputs=5000`, `max_depth=200`; truncation → exit `5` | none |
| `now/0` | ✅ native CLI (injected `std.time.wall_ns()` via `std.sys.Clock`); ❌ pure VM eval → exit `5` | ✅ always |

## 3. Streaming paths vs DOM fallbacks

CLI input is read in **64 KB chunks** (`std.sys.Fs.read_at` /
`std.sys.Stdio.read_in_max`, UTF-8-safe: incomplete trailing sequences stay
buffered), joined across files with a `\n` separator chunk (except
`-R -s`), and consumed by a compacting windowed reader (`ChunkWindow` in
`runner.blood`). No single whole-file `str` is buffered on streaming paths.

| Path | Engine | Flush / error behaviour |
| --- | --- | --- |
| Compact `.` | Streaming | Holds one complete top-level value; late parse error → **0 stdout bytes**, exit `4` |
| Compact `map(select(...))` | Streaming | Holds one complete array; late predicate error → **0 stdout bytes**, exit `5` |
| `.[] \| <rhs>` (compact **and** pretty) | Streaming | Emits each complete output as produced; later element error preserves earlier outputs (matches upstream streaming) |
| `-n`, `-R` (±`-s`), `-s`, `--stream`, general filters, non-compact `.` / `map(select(...))` | **DOM fallback** (whole input materialised, full DOM) | Atomic per input value; higher memory by design |

Non-array top-level values on streaming paths are evaluated per value via
the standard evaluator, so errors never emit partial values.

## 4. Safety caveats (read before embedding)

- **Safety caps fail closed.** `eval.blood` enforces step/output/depth caps
  inherited from `src-web/jq`. Over-cap streams stop with `truncated=true`
  and CLI exit `5` unless `--unlimited` is passed. JSON nesting depth >512
  is a parse error (exit `4`).
- **Unseeded `Map` on untrusted keys.** JSON object keys are
  input-controlled and stored in unseeded `Map<str, Value>` (insertion-order
  preserving, `src-web/jq` parity). Per the Blood skill’s pitfalls,
  unseeded maps do **not** mitigate crafted-key hash-collision
  (hash-flooding) denial of service. `std.SecureMap` would need the
  `std.sys.Random` host service inside the pure evaluator (incompatible
  with `--engine vm` tests), so this is an accepted, documented caveat for
  a local CLI — do not claim hash-flooding resistance.
- **VM runs cannot touch the host.** `blood test --engine vm` refuses host
  effects (`host effects require native execution`): the CLI clock/file/
  stdin/stdout paths are verified by native smoke checks and CI, not by VM
  tests. `now/0` in pure VM evaluation therefore still exits `5`.
- **Memory-safety claim, scoped honestly.** Blood’s ownership model rules
  out use-after-free/buffer-overflow/double-free in `jq_blood`’s own code
  by construction. It does not claim upstream-spec completeness (§1) or
  immunity to logic bugs — see the 24/24 VM suite + 17/17 native sweep for
  the actual tested surface.

## 5. CI (`.github/workflows/blood-build.yml`)

`ubuntu-24.04`: installs `clang`, `lld`, GNU `time`, `jq-1.7.1`; runs
`blood check`, `blood test --engine vm`, `blood lint`; builds `--release`
(binary size echoed; `jq_blood/target/jq_blood` is built here and released
separately — it is **not tracked in git**); benchmarks all three filters
asserting exit `0` and **identical SHA-256** vs `jq-1.7.1`, plus
chunked-stdin == chunked-file output; asserts multi-file `\n` separation,
truncation exit `5`, `--help`/`--version`/`-n now` smoke, and the
no-partial-array-output regressions (late `map(select(...))` error and
truncated identity array both emit 0 stdout bytes).

## 6. TypeScript vs Rust/WASM streaming benchmark (100 MiB, reference only)

This section does **not** change the `jq_blood` gaps in §§1–4; it records
the separate TS-vs-WASM measurement so the two are never conflated.

- Fixture: `/tmp/bench-100mb.json` — **104,857,671 B (100.00 MiB),
  1,479,004 records**, generated outside the repo and **deleted after
  the run via an `EXIT` trap** (fixture/outputs are never committed).
- Method: 1 warmup + 5 timed runs per engine/filter, `unlimited: true`,
  engine-only timing, `MB/s = input MiB / median s`, peak RSS = `VmHWM`.
- Result (all 30 runs SHA-256 identical): `.` TS 5937.43 ms (16.84 MB/s,
  1151.9 MiB) vs WASM 1149.86 ms (86.97 MB/s, 578.0 MiB) — **5.16×**;
  `.[] | .id` TS 5713.56 ms (17.50 MB/s, 933.0 MiB) vs WASM 1438.28 ms
  (69.53 MB/s, 312.7 MiB) — **3.97×**; `map(select(.active and .score >
  50))` TS 6883.87 ms (14.53 MB/s, 588.1 MiB) vs WASM 1828.35 ms
  (54.69 MB/s, 353.2 MiB) — **3.77×**. Full table in `../README.md`.
- WASM side: `crates/jq_wasm/src/lib.rs` (`run_jq_wasm_formatted`) with
  `stream.rs` fast paths and safe fallback to standard evaluation
  (pinned by `streaming_fast_paths_match_dom_and_fallback_safely`);
  `cargo test` **7/7**, `npm run build:wasm` passes (`CARGO_BUILD_JOBS=1`
  fallback for transient `rustc` SIGSEGV). TS bridge hygiene:
  `src-web/jq/wasmBridge.ts` frees the WASM handle in `try`/`finally`.
- No `jq_blood/*.blood` change is implied or required by this benchmark.
