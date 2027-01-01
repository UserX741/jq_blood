# Parity Gaps (`jq_blood`)

Verified with Blood `0.0.30 (#b47e811c, store vintage #0a10e4f8)`:
`blood check` ok, `blood test --engine vm` 24/24 passed, `blood lint` exit 0
(advice only), `blood build --release` ok. Native binary
`target/jq_blood` = `1284608` bytes (upstream `jq-1.7.1` linux-amd64 =
`2319424` bytes). Local native verification used a temporary Clang 21.1.8 +
lld toolchain under `/tmp` (removed afterwards); CI uses `ubuntu-24.04`
with `clang`/`lld` (`.github/workflows/blood-build.yml`).

- Baseline: Ported 1:1 from `src-web/jq` TypeScript engine (not upstream C
  `jq`; original C sources were removed during migration). 24/24 VM tests
  pass. A 32-case CLI parity sweep vs `jq-1.7.1` matched stdout+exit on 26
  cases; the 6 differences are the pre-existing baseline items below
  (parse-error exit, compile-error exit, unknown-option exit, safety caps,
  and the `--unlimited` extension).
- CLI help/version: `--help`/`-h` prints usage and `--version`/`-V` prints
  `jq_blood 0.1.0`, both exit 0. The version string intentionally does not
  claim to be upstream `jq-1.7.1`.
- Chunked input (streaming paths): `main.blood` reads files with
  `std.sys.Fs.read_at` and stdin with `std.sys.Stdio.read_in_max` in 64 KB
  chunks (UTF-8-safe: incomplete trailing sequences stay buffered), joins
  multiple files with a `\n` chunk separator (except `-R -s`), and feeds
  `Vec<str>` chunks to a compacting windowed reader in `runner.blood`.
  No single whole-file `str` is buffered on these paths.
- DOM fallbacks (whole input materialized, full DOM built): `-n`,
  `-R` (with or without `-s`), `-s`, `--stream`, general filters, and
  non-compact `.` / `map(select(...))`. Compact `.`, compact
  `map(select(...))`, and `.[] | <rhs>` (compact or pretty) stream.
  Identity/`map(select(...))` still hold one complete top-level output
  value in memory before flushing (output-sized, one element DOM at a
  time), which is what makes late-error atomicity possible.
- Error-flush safety: identity and `map(select(...))` never flush
  mid-array, so a parse error or predicate error after >64 KB of would-be
  output emits zero bytes on stdout (verified by CI regression fixtures);
  `.[] | <rhs>` emits earlier complete outputs before a later element
  errors, matching upstream `jq` streaming behavior.
- Safety caps (`max_steps=400000`, `max_outputs=5000`, `max_depth=200`):
  Preserved from `src-web/jq` in `eval.blood`; large streams stop early
  with `truncated=true` and CLI exit code 5 unless `--unlimited` is passed
  (`--unlimited` is a `jq_blood` extension; upstream `jq` rejects it).
- `now/0`: Works in the native CLI. `main.blood` reads
  `std.time.wall_ns()` (backed by `std.sys.Clock` in `std.sys.Host`) and
  injects seconds into `EvalCtx`/`Options`; no `needs { std.sys.Clock }`
  propagation through the pure evaluator was required. Pure VM evaluation
  without injection still fails with runtime error exit 5 (asserted in
  tests), because the VM refuses host effects.
- VM host execution (`std.sys.Host`): Blood VM refuses host effects
  (`host effects require native execution`), so CLI file/stdin/stdout/clock
  paths cannot execute on `--engine vm`; they are covered by native
  smoke tests in CI instead.
- Exit-code baseline differences vs upstream `jq-1.7.1` (locked by
  `src-web/jq` parity tests): JSON parse errors exit 4 (upstream 5);
  undefined-function errors exit 5 (upstream 3, with source context);
  unknown CLI options exit 3 (upstream 2).
- `localtime/0` and `strflocaltime/1`: Delegate to UTC
  (`gmtime`/`strftime`) because no local timezone database package is
  configured. No UTC-vs-local distinction is currently exposed.
- `env/0`: Returns `{}` (matching `src-web/jq` baseline; CLI does not
  expose host environment variables, even though `std.os.environ_bytes()`
  exists in Blood 0.0.30).
- Unseeded `Map` for JSON object keys (Blood skill audit): JSON object
  keys are input-controlled, and `jq_blood` stores them in unseeded
  `Map<str, Value>` (preserving `src-web/jq` insertion-order semantics).
  Per the Blood skill's pitfalls, unseeded maps do not mitigate
  crafted-key hash-collision (hash-flooding) denial of service.
  `std.SecureMap` would require the `std.sys.Random` host service inside
  the pure evaluator (incompatible with `--engine vm` tests), so this is
  an accepted, documented caveat for a local CLI rather than a silent
  claim of hash-flooding resistance.
- Regex flags `x`, `l`, `p`, `n`: Accepted as no-ops; `regex 0.1.0` syntax
  differs from Oniguruma on advanced features (e.g., backreferences,
  lookarounds).
- `-C` / `--color-output`: Accepted as a CLI flag but emits plain
  uncolored JSON output.
- Module system (`import`/`include`) and arbitrary-precision `decNumber`
  arithmetic: Absent in both `src-web/jq` baseline and `jq_blood`
  (numbers are `f64`).

## Benchmark (100k records, vs `jq-1.7.1`)

Fixture 5817781 bytes; wall = median of 5 runs, RSS = median of 3 runs
(`/usr/bin/time -v` KiB). Full table with SHA-256 in `../README.md`
("Benchmark (Native `jq_blood` vs `jq-1.7.1`, 100k-record fixture)").

## Native Build CI Workflow (`.github/workflows/blood-build.yml`)

Installs `clang`, `lld`, GNU `time`, and `jq-1.7.1`; runs
`blood check`, `blood test --engine vm`, `blood lint`; builds
`--release`; benchmarks all three filters (asserting exit 0 and identical
SHA-256 vs `jq-1.7.1`, plus chunked-stdin == chunked-file output);
asserts multi-file `\n` separation, truncation exit 5, `--help`/`--version`/
`-n now` smoke, and the no-partial-array-output regressions.
