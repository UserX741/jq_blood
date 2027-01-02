# `jq_blood`

> **A memory-safe, native-speed reimplementation of `jq` in Blood.**
> Same filters you love — `.[], map(select(...)), pipes, destructuring` —
> compiled to a small native binary that streams large JSON in 64 KB chunks,
> uses **5.2×–8.2× less peak memory**, runs **4.1×–6.4× faster** on the
> benchmarked filters, and never leaks a partial `[...` to stdout when a
> late element fails.

![Blood](https://img.shields.io/badge/Blood-0.0.30-8b5cf6)
![VM tests](https://img.shields.io/badge/VM%20tests-24%2F24%20passing-brightgreen)
![Native edge sweep](https://img.shields.io/badge/Native%20edge%20sweep-17%2F17-brightgreen)
![jq_blood binary](https://img.shields.io/badge/jq_blood%20binary-1284608%20bytes-blue)
![vs jq-1.7.1](https://img.shields.io/badge/jq--1.7.1-2319424%20bytes-lightgrey)

**`jq_blood` in one line:** all the everyday power of `jq` — slice, filter,
map, and transform JSON from the command line — with memory-safety
guarantees a C implementation cannot offer, and lower measured memory
footprint than upstream `jq-1.7.1` on every benchmarked filter.

> **Naming note.** The links in [Upstream reference](#upstream-reference-original-project)
> (`jqlang.org`, `play.jqlang.org`) belong to the **original project /
> upstream reference** (`jq` by jqlang) — they are not the `jq_blood` site.
> `jq_blood` is the Blood 0.0.30 port in [`jq_blood/`](jq_blood/) documented here.

---

## Contents

- [Try it in 60 seconds](#try-it-in-60-seconds)
- [Why choose `jq_blood`?](#why-choose-jq_blood)
- [`jq_blood` vs `jq-1.7.1` at a glance](#jq_blood-vs-jq-171-at-a-glance)
- [How it works](#how-it-works)
- [Quickstart](#quickstart)
- [Benchmark (Native `jq_blood` vs `jq-1.7.1`, 100k-record fixture)](#benchmark-native-jq_blood-vs-jq-171-100k-record-fixture)
- [TypeScript vs Rust/WASM benchmark (100 MiB)](#typescript-vs-rustwasm-benchmark-100-mib)
- [Verification status](#verification-status)
- [Known gaps (the honest list)](#known-gaps-the-honest-list)
- [FAQ](#faq)
- [Upstream reference (original project)](#upstream-reference-original-project)

---

## Try it in 60 seconds

```console
$ echo '{"name":"jq","items":[1,2,3],"active":true}' \
    | ./jq_blood/target/jq_blood -c '{name, total: (.items | add)}'
{"name":"jq","total":6}

$ echo '[{"id":1,"active":true},{"id":2,"active":false},{"id":3,"active":true}]' \
    | ./jq_blood/target/jq_blood -c 'map(select(.active)) | map(.id)'
[1,3]

$ ./jq_blood/target/jq_blood --version
jq_blood 0.1.0
```

That’s the whole idea: write a `jq` filter, get the **byte-for-byte same
answer** (SHA-256 verified below) — from a smaller, memory-safe binary.

---

## Why choose `jq_blood`?

### Memory safety, without giving up native performance

`jq_blood` is written in **Blood**, whose ownership/borrowing model rules
out the classic manual-memory-management bug classes in the port’s own code
— **use-after-free, buffer overflows, double-free** — by construction.
There is no manual `malloc`/`free` bookkeeping in the evaluator, lexer,
parser, or streaming reader. And it still compiles to a native binary that,
on the benchmarked filters, is measurably **faster** than upstream
`jq-1.7.1`. Safety here does not come at a speed cost on those paths.

### Verified gains over `jq-1.7.1`

On a 100,000-record fixture (details and full SHA-256 evidence in
[Benchmark](#benchmark-native-jq_blood-vs-jq-171-100k-record-fixture)):

| Win | Result |
| --- | --- |
| ⚡ **Speed** | **4.1×–6.4× faster** wall time |
| 🗜️ **Memory** | **5.2×–8.2× lower** peak RSS |
| 📦 **Binary size** | **1,284,608 B** vs 2,319,424 B (≈45% smaller) |
| 🔒 **Correctness** | **Byte-for-byte SHA-256 parity** on all 3 benchmarked filters |

### Streaming & error safety you can rely on

- **64 KB chunked I/O.** Files (`Fs.read_at`) and stdin (`Stdio.read_in_max`)
  are read in 64 KB, UTF-8-safe chunks through a compacting windowed reader
  (`ChunkWindow`) — streaming paths hold O(window + largest single value),
  not the whole input DOM.
- **No partial-output leaks.** Identity (`.`) and `map(select(...))` never
  flush mid-array: a late parse/predicate error emits **zero bytes** on
  stdout (nonzero exit), instead of a corrupt half-written `[...`. Verified
  by CI regression fixtures.
- **Fail-closed caps.** `max_steps=400000`, `max_outputs=5000` bound runaway
  filters by default (exit `5` on truncation); `--unlimited` lifts them for
  large legitimate streams.

---

## `jq_blood` vs `jq-1.7.1` at a glance

| | `jq_blood` | `jq-1.7.1` (upstream) |
| --- | --- | --- |
| Language / memory model | Blood — ownership-checked, no manual free | C — manual memory management |
| Binary size | **1,284,608 B** | 2,319,424 B |
| Benchmark wall time (100k) | **42–54 ms** | 173–281 ms |
| Benchmark peak RSS (100k) | **9–15 MB** | 73–78 MB |
| Large-input streaming | 64 KB chunked window, no whole-file DOM on streaming paths | Full-spec streaming engine |
| Late-error stdout | **Never partial** for `.` / `map(select(...))` (0 bytes) | Atomic per top-level value |
| Runaway-filter safety caps | Built-in (exit `5`), `--unlimited` opt-out | No equivalent caps |
| `now/0` | ✅ native CLI (injected `std.time.wall_ns()`) | ✅ |
| `--help` / `--version` | ✅ (`jq_blood 0.1.0`) | ✅ (`jq-1.7.1`) |
| `import` / `include` | ❌ (see [gaps](#known-gaps-the-honest-list)) | ✅ |
| `decNumber` precision | ❌ (`f64`) | ✅ |
| Oniguruma regex extras | ⚠️ subset (`regex 0.1.0`) | ✅ full |
| Colored `-C` output | ⚠️ accepted, plain output | ✅ |

> **Rule of thumb:** pick `jq_blood` for large everyday pipelines where
> memory, speed, and fail-closed safety matter; pick upstream `jq` when you
> need the complete upstream spec. The [FAQ](#faq) spells this out.

---

## How it works

```mermaid
flowchart LR
    A[Files / stdin<br/>64 KB chunks] --> B[ChunkWindow<br/>compacting reader]
    B --> C[JsonReader<br/>zero-copy values]
    C --> D{Streaming<br/>fast path?}
    D -- yes --> E[Evaluator<br/>per element]
    E --> F[Hold-until-complete<br/>64 KB stdout flush]
    D -- no --> G[DOM fallback<br/>-n / -R / -s / --stream]
    G --> E
    F --> H[stdout]
```

- `src-web/`: the existing React + Vite + TypeScript jq Playground web app
  (port `3000`). `src-web/jq/` holds the TypeScript engine baseline
  (`runner.ts` / `types.ts`) plus the optional Rust/WASM bridge
  (`wasmBridge.ts`, see below).
- [`CONTRIBUTING.md`](CONTRIBUTING.md): contributor setup, verification
  commands, the full file map, and parity/hygiene rules.
- `jq_blood/`: a strict 1:1 port of the `src-web/jq` TypeScript engine
  (not upstream C `jq`) to Blood:

| File | Role |
| --- | --- |
| `types.blood` | `Value`, AST, `Options`, error types |
| `lexer.blood` / `parser.blood` | filter tokenising & parsing |
| `value.blood` | JSON values, paths, updates, formatting |
| `eval.blood` | evaluator, builtins, safety caps |
| `runner.blood` | `JsonReader`, `ChunkWindow`, streaming CLI paths |
| `main.blood` | CLI parsing, chunked file/stdin loading, `now` injection |
| `jq_tests.blood` | parity test suite (24 VM tests) |

Dependency: `regex 0.1.0` (`package.blood`).

- `crates/jq_wasm/`: a Rust implementation of the same engine, compiled
  to WebAssembly with `wasm-pack` (`--target web`). `src/lib.rs` exposes
  `run_jq_wasm_formatted` (zero-double-serialization formatted fast
  path), `run_jq_wasm`, and `parse_json_stream_wasm`;
  `lexer.rs` / `parser.rs` / `value.rs` / `eval.rs` / `types.rs` mirror
  the TS engine structure, and `stream.rs` adds streaming fast paths
  (`.`, `.[] | <rhs>`, `map(select(...))`) that fall back to standard
  evaluation safely. Tests: `cargo test --manifest-path
  crates/jq_wasm/Cargo.toml` (**7/7**). Build: `npm run build:wasm` —
  if `rustc` segfaults transiently during the release build, retry with
  `CARGO_BUILD_JOBS=1 npm run build:wasm`.
- `src-web/jq/wasmBridge.ts`: lazy TypeScript bridge to the WASM pkg. It
  loads `crates/jq_wasm/pkg/` on demand, calls `run_jq_wasm_formatted`,
  reads the handle fields, and frees the handle in a `try`/`finally`
  (`handle.free()`); when WASM is unavailable it falls back to the
  TypeScript runner. `scripts/benchmark.mjs` is the TS-vs-WASM harness
  (`BENCH_RECORDS` / `BENCH_RUNS`, run via `npx tsx scripts/benchmark.mjs`).

---

## Quickstart

```bash
# Toolchain: Blood 0.0.30 (see Verification status)
export PATH="$HOME/.blood/bin:$PATH"

# Typecheck, lint, and test
env -C jq_blood blood check
env -C jq_blood blood lint
env -C jq_blood blood test --engine vm        # 24/24

# Build the native binary (requires Clang 16+ and lld)
env -C jq_blood blood build --release -o target/jq_blood
./jq_blood/target/jq_blood -c '.[] | .id' input.json

# Run the benchmark yourself (see below)
for f in '.' '.[] | .id' 'map(select(.active and .score > 50))'; do
  time jq -c "$f" bench.json > /dev/null
  time ./jq_blood/target/jq_blood --unlimited -c "$f" bench.json > /dev/null
done

# Rust/WASM engine (browser fast path; see 100 MiB benchmark below)
npm install
cargo test --manifest-path crates/jq_wasm/Cargo.toml   # 7/7
npm run build:wasm   # retry with CARGO_BUILD_JOBS=1 on transient rustc SIGSEGV
npm run lint && npm run build
```

Common flags: `-c` compact · `-n` null input · `-R` raw input · `-s` slurp ·
`-r`/`-j` raw/join output · `-S` sort keys · `-a` ASCII output · `-e` exit
status · `--arg`/`--argjson` · `--stream` · `--indent n`/`--tab` · `--unlimited`
(lift safety caps) · `-h`/`--help` · `-V`/`--version`.

---

## Benchmark (Native `jq_blood` vs `jq-1.7.1`, 100k-record fixture)

Fixture: `5817781` bytes, 100,000 records
`{"id":i,"name":"item_i","active":i%2==0,"score":(i*37)%100}` (compact JSON,
single array). Measured 2027-01-01 on Linux `7.0.0-48-generic` x86_64:
`jq_blood` = `1284608` bytes, `jq-1.7.1` = `2319424` bytes. Wall time =
median of 5 runs (`perf_counter` around the child, output to file); peak
RSS = median of 3 runs (`/usr/bin/time -v`, `Maximum resident set size` in
KiB). `jq_blood` was run with `--unlimited -c` (lifts the `src-web/jq`
safety caps); `jq-1.7.1` with `-c`. All three filters match `jq-1.7.1`
byte-for-byte (identical SHA-256).

| Filter | Binary | Wall median (ms) | Peak RSS (KiB) | Exit | Out bytes | SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| `.` | `jq-1.7.1` | `276.89` | `78276` | `0` | `5817782` | `47591d5d3242f01cb4c06776e402e531f2d5cd662b10c10390f1ad4d88086ed9` |
| `.` | `jq_blood` | `53.67` | `14948` | `0` | `5817782` | `47591d5d3242f01cb4c06776e402e531f2d5cd662b10c10390f1ad4d88086ed9` |
| `.[] \| .id` | `jq-1.7.1` | `173.39` | `75200` | `0` | `588890` | `6b3cecf895b686a8659bbec06f0a84fc869b00a8d47684e494766b87260b878b` |
| `.[] \| .id` | `jq_blood` | `42.20` | `9160` | `0` | `588890` | `6b3cecf895b686a8659bbec06f0a84fc869b00a8d47684e494766b87260b878b` |
| `map(select(.active and .score > 50))` | `jq-1.7.1` | `280.66` | `73164` | `0` | `1386670` | `d6e32f60520710e69a6c6ce66b0c59201e753af56ebafff7d195434551c8735e` |
| `map(select(.active and .score > 50))` | `jq_blood` | `44.10` | `9024` | `0` | `1386670` | `d6e32f60520710e69a6c6ce66b0c59201e753af56ebafff7d195434551c8735e` |

Per-filter gains: `.` — **5.2× faster, 5.2× less RSS** · `.[] | .id` —
**4.1× faster, 8.2× less RSS** · `map(select(...))` — **6.4× faster, 8.1×
less RSS**. Streaming notes: identity (`.`) and `map(select(...))` hold one
complete top-level output value before flushing, so a late error emits no
partial `[...` on stdout (verified in CI); `.[] | <rhs>` also streams
non-compact/pretty output. Remaining DOM fallbacks (`-n`, `-R`, `-s`,
`--stream`, general filters, non-compact `.`/`map(select(...))`) are listed
in [`jq_blood/PORT_GAPS.md`](jq_blood/PORT_GAPS.md).

---

## TypeScript vs Rust/WASM benchmark (100 MiB)

Fixture: `/tmp/bench-100mb.json` — **104,857,671 bytes (100.00 MiB),
1,479,004 records**, single compact JSON array of
`{"id":int,"active":bool,"score":int,"name":"user_<id>","group":int}`
(generated outside the repo; deleted after the run via an `EXIT` trap).
Method: 1 warmup + 5 timed runs per engine/filter, `unlimited: true` on
both engines, engine-only timing, `MB/s = input MiB / median s`, peak
RSS = `VmHWM` (max of runs). All 30 timed runs are **SHA-256 identical**
across engines. The WASM streaming fast paths (`stream.rs`, via
`run_jq_wasm_formatted`) avoid full-DOM materialization on these three
filters, which is where the RSS and speed win comes from; the TS runner
still parses the whole input into a DOM.

| Filter | Engine | Median ms | MB/s | Peak RSS (MiB) | Ratio (TS/WASM) | SHA-256 match |
| --- | --- | ---: | ---: | ---: | ---: | :-: |
| `.` | TS (`src-web/jq/runner.ts`) | 5937.43 | 16.84 | 1151.9 | 5.16× | YES |
| `.` | WASM (`crates/jq_wasm`) | 1149.86 | 86.97 | 578.0 | 5.16× | YES |
| `.[] \| .id` | TS | 5713.56 | 17.50 | 933.0 | 3.97× | YES |
| `.[] \| .id` | WASM | 1438.28 | 69.53 | 312.7 | 3.97× | YES |
| `map(select(.active and .score > 50))` | TS | 6883.87 | 14.53 | 588.1 | 3.77× | YES |
| `map(select(.active and .score > 50))` | WASM | 1828.35 | 54.69 | 353.2 | 3.77× | YES |

Reproduce with the harness in `scripts/benchmark.mjs` (generate the
fixture under `/tmp`, run warmup + timed runs, delete the fixture and
any temp outputs when done — e.g. under a shell `EXIT` trap).

---

## Verification status

| Check | Result |
| --- | --- |
| Toolchain | `blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)` |
| `blood check` | ✅ `ok: check`, exit `0` |
| `blood test --engine vm` | ✅ **24/24** passed, 0 failed, 0 refused |
| `blood lint` | ✅ exit `0`, advice only, no warnings |
| Native edge sweep | ✅ **17/17** (empty input, deep nesting, invalid JSON, caps/`--unlimited`, multi-file, `now`/`--help`/`--version`, late-error atomicity) |
| `blood build --release` | ✅ verified locally (temporary Clang `21.1.8` + `lld` under `/tmp`, cleaned up) and in CI (`.github/workflows/blood-build.yml`, `ubuntu-24.04`) |
| CLI parity sweep vs `jq-1.7.1` | 26/32 exact stdout+exit; 6 differences are documented baseline items below |
| Rust/WASM tests | ✅ `cargo test --manifest-path crates/jq_wasm/Cargo.toml` — **7/7** passed (incl. `fast_paths_match_standard_eval`, `streaming_fast_paths_match_dom_and_fallback_safely`) |
| WASM build | ✅ `npm run build:wasm` (`CARGO_BUILD_JOBS=1` fallback for transient `rustc` SIGSEGV) |
| TS lint / build | ✅ `npm run lint` (TypeScript 7.1, `tsc --noEmit`), `npm run build` (Vite) |
| TS vs Rust/WASM 100 MiB bench | ✅ **5.16× / 3.97× / 3.77×** faster (WASM), all SHA-256 identical — see [above](#typescript-vs-rustwasm-benchmark-100-mib) |

---

## Known gaps (the honest list)

Full detail: [`jq_blood/PORT_GAPS.md`](jq_blood/PORT_GAPS.md). The short version:

- **Not implemented (upstream features):** `import`/`include` modules,
  arbitrary-precision `decNumber` arithmetic (numbers are `f64`), advanced
  Oniguruma regex (flags `x,l,p,n` are accepted no-ops), real `env/0`
  (returns `{}`), local-timezone `localtime` (delegates to UTC), colored
  `-C` output (accepted, plain).
- **Baseline exit-code differences** (locked by `src-web/jq` parity tests):
  parse errors exit `4` (upstream `5`); undefined functions exit `5`
  (upstream `3`); unknown options exit `3` (upstream `2`).
- **By design:** safety caps (`max_outputs=5000`, exit `5`) unless
  `--unlimited`; VM test runs cannot execute host-effect CLI paths
  (covered by native/CI smoke tests instead); unseeded-`Map` hash-flooding
  caveat for input-controlled keys (documented in `PORT_GAPS.md`).

---

## FAQ

**How stable is `jq_blood` compared to the original `jq` repo?**
On the paths it supports, `jq_blood` is very stable and battle-checked:
`blood check` passes, `blood test --engine vm` passes **24/24**, `blood lint`
exits `0` with no warnings, and a 17-case native edge-case sweep passed
17/17 (empty input, deep nesting, invalid JSON, truncation/`--unlimited`,
multi-file separation, `now`/`--help`/`--version`, late-error atomicity).
That said, upstream `jq-1.7.1` remains the mature, full-spec standard: it
implements the complete upstream feature surface (modules,
arbitrary-precision numbers, full Oniguruma regex, local timezones, color
output), while `jq_blood` is a strict port of the `src-web/jq` engine with
the documented gaps in [`jq_blood/PORT_GAPS.md`](jq_blood/PORT_GAPS.md). For
anything outside the supported/benchmarked surface, upstream `jq` is the
safer default.

**Does it have fewer bugs/issues than the original?**
It has fewer of a specific class on its supported paths, and documented
gaps elsewhere — neither “fewer bugs overall” nor “more mature overall”
would be honest. Specifically: Blood’s ownership model eliminates
use-after-free/buffer-overflow-style memory bugs in `jq_blood`’s own code
by construction (the classic risk area of a C implementation), and its
strict safety caps plus no-partial-output-on-error behavior fail closed
where a runaway filter could otherwise burn unbounded resources. Against
that, `jq_blood` deliberately preserves `src-web/jq` baseline behaviors
that still differ from upstream (parse-error exit `4` vs `5`,
undefined-function exit `5` vs `3`, unknown-option exit `3` vs `2`), and it
lacks upstream features listed in `PORT_GAPS.md` (`import`/`include`,
`decNumber`, advanced Oniguruma regex, real `env`/`localtime` semantics,
colored `-C` output). Treat those as known, documented limitations — not
hidden defects — and prefer upstream `jq` when you need them.

**When should I pick `jq_blood` vs original `jq`?**
Pick `jq_blood` when your workload sits on the supported, streaming paths
(identity, `.[] | <rhs>`, `map(select(...))`, general filters via the DOM
fallback) and you value lower memory footprint, smaller binary, the
measured 4.1×–6.4× speed / 5.2×–8.2× RSS gains, strict runaway-filter caps,
and memory-safety-by-construction — e.g., large JSON pipelines in
constrained environments. Pick original `jq` (the
[upstream reference](https://jqlang.org)) when you need the full upstream
spec: `import`/`include` modules, exact `decNumber` arithmetic, Oniguruma
regex features, local-time/`env` semantics, color output, or the exact
upstream exit-code surface. When in doubt, the parity gaps in
[`jq_blood/PORT_GAPS.md`](jq_blood/PORT_GAPS.md) are the deciding checklist.

---

## Upstream reference (original project)

> Everything below this heading describes the **original `jq` project**
> (C implementation by jqlang), kept for reference. It is **not**
> `jq_blood`: `jq_blood` is built from `jq_blood/*.blood` with the Blood
> toolchain — see [Quickstart](#quickstart) above.

- **Official Documentation (upstream)**: [jqlang.org](https://jqlang.org)
- **Try jq Online (upstream)**: [play.jqlang.org](https://play.jqlang.org)

### Installation (upstream `jq`)

#### Prebuilt Binaries

Download the latest releases from the [GitHub release page](https://github.com/jqlang/jq/releases).
The platform-specific assets are standalone executables, not archives. On macOS and Linux,
rename the downloaded file to `jq` and make it executable with `chmod +x jq`.

#### Docker Image

Pull the [jq image](https://github.com/jqlang/jq/pkgs/container/jq) to start quickly with Docker.

##### Running with Docker

```bash
docker run --rm -i ghcr.io/jqlang/jq:latest < package.json '.version'
docker run --rm -i -v "$PWD:$PWD" -w "$PWD" ghcr.io/jqlang/jq:latest '.version' package.json
```

#### Building from source (upstream C `jq`)

Dependencies: libtool, make, automake, autoconf.

```console
git submodule update --init    # if building from git to get oniguruma
autoreconf -i                  # if building from git
./configure --with-oniguruma=builtin
make clean                     # if upgrading from a version previously built from source
make -j8
make check
sudo make install
sudo ldconfig                  # on Linux, if jq cannot find libjq.so
```

Build a statically linked version: `make clean && make LDFLAGS=-all-static`.
For details on cross-compilation, check out the [GitHub Actions file](.github/workflows/ci.yml) and the [cross-compilation wiki page](https://github.com/jqlang/jq/wiki/Cross-compilation).

### Community & Support (upstream `jq`)

- Questions & Help: [Stack Overflow (jq tag)](https://stackoverflow.com/questions/tagged/jq)
- Chat & Community: [Join us on Discord](https://discord.gg/yg6yjNmgAC)
- Wiki & Advanced Topics: [Explore the Wiki](https://github.com/jqlang/jq/wiki)

### License

**This repository’s own code** (`jq_blood/`, `src-web/`, docs/CI) is licensed
under the **GNU GPL v3.0 only** (`GPL-3.0-only`) — see [`LICENSE`](LICENSE)
for the full official text and scope notes.

Upstream-derived material kept in this tree keeps its original terms in
[`COPYING`](COPYING): upstream `jq` is released under the MIT License,
`jq`’s documentation is licensed under CC BY 3.0, and `jq` uses parts of
the open source C library “decNumber” under the ICU License. The
`vendor/oniguruma` submodule is governed by its own upstream license.
Upstream `jq` (`jqlang.org` / `play.jqlang.org`) is referenced here as the
original project only — see [Upstream reference](#upstream-reference-original-project).
