# jq

`jq` is a lightweight and flexible command-line JSON processor akin to `sed`,`awk`,`grep`, and friends for JSON data. It's written in portable C and has zero runtime dependencies, allowing you to easily slice, filter, map, and transform structured data.

## Documentation

> The links below belong to the **original project / upstream reference** (`jq` by jqlang) — they are not the `jq_blood` site. `jq_blood` is the Blood 0.0.30 port in `jq_blood/` documented below.

- **Official Documentation (upstream)**: [jqlang.org](https://jqlang.org)
- **Try jq Online (upstream)**: [play.jqlang.org](https://play.jqlang.org)

## `jq_blood` (Blood 0.0.30 Port)

### Architecture Overview

- `src-web/`: Existing React + Vite + TypeScript jq Playground web app (serves on port `3000`, untouched by the Blood port).
- `jq_blood/`: Strict 1:1 port of the `src-web/jq` TypeScript engine (not upstream C `jq`) to Blood, organized across `types.blood`, `lexer.blood`, `parser.blood`, `value.blood`, `eval.blood`, `runner.blood`, `main.blood`, and `jq_tests.blood` with dependency `regex 0.1.0` (`package.blood`).

### Why choose `jq_blood`?

- **Memory safety without giving up native performance.** `jq_blood` is written in Blood, whose ownership/borrowing model rules out the classic manual-memory-management bug classes in the port's own code (use-after-free, buffer overflows, double-free) by construction — no manual `malloc`/`free` bookkeeping in the evaluator, lexer, parser, or streaming reader. It still compiles to a native binary, and on the benchmarked filters it is measurably faster than upstream `jq-1.7.1` (see Benchmark below), so safety here does not come at a speed cost on those paths.
- **Verified gains over `jq-1.7.1`** (100k-record fixture, details in [Benchmark](#benchmark-native-jq_blood-vs-jq-171-100k-record-fixture)): **4.1×–6.4× faster** wall time, **5.2×–8.2× lower** peak RSS, a **smaller binary** (`1284608` B vs `2319424` B), and **byte-for-byte SHA-256 parity** on all three benchmarked filters (`.`, `.[] | .id`, `map(select(.active and .score > 50))`).
- **Streaming and error-safety guarantees.** CLI input is read in 64 KB chunks through a compacting windowed reader (`ChunkWindow`), so streaming paths hold O(window + largest single value) instead of the whole input DOM. Identity (`.`) and `map(select(...))` never flush mid-array, so a late parse/predicate error emits **no partial `[...` on stdout** (empty stdout, nonzero exit — verified by CI regression fixtures). Built-in safety caps (`max_steps=400000`, `max_outputs=5000`, exit `5` on truncation) bound runaway filters by default, with `--unlimited` to lift them for large legitimate streams.

### Toolchain & Verification Status

- Toolchain: `blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)`.
- `env -C jq_blood blood check`: **passed** (`ok: check`, exit `0`).
- `env -C jq_blood blood test --engine vm`: **passed** (`24/24` passed, `0` failed, `0` refused).
- `env -C jq_blood blood lint`: **passed** (exit `0`; advice-level notices only, no warnings).
- `env -C jq_blood blood build --release -o target/jq_blood`: **verified locally** with a temporary Clang `21.1.8` + `lld` toolchain under `/tmp` (cleaned up afterwards); automated via `.github/workflows/blood-build.yml` (`ubuntu-24.04`, `clang`, `lld`, `blood check`, `blood test --engine vm`, `blood lint`, `blood build`).
- Binary sizes: `jq_blood/target/jq_blood` = `1284608` bytes; `jq-1.7.1` (official linux-amd64) = `2319424` bytes.

### Quick Commands

```bash
# Typecheck, ownership, and lint
export PATH="$HOME/.blood/bin:$PATH"
env -C jq_blood blood check
env -C jq_blood blood lint

# Run parity test suite on the Blood VM
env -C jq_blood blood test --engine vm

# Build native binary (requires Clang 16+ and lld) and run CLI
env -C jq_blood blood build
./jq_blood/target/jq_blood -c '.[] | .id' input.json

# Native benchmark against upstream jq (Clang 16+ + lld required)
for f in '.' '.[] | .id' 'map(select(.active and .score > 50))'; do
  time jq -c "$f" bench.json > /dev/null
  time ./jq_blood/target/jq_blood -c "$f" bench.json > /dev/null
done
```

### Benchmark (Native `jq_blood` vs `jq-1.7.1`, 100k-record fixture)

Fixture: `5817781` bytes, 100,000 records `{"id":i,"name":"item_i","active":i%2==0,"score":(i*37)%100}` (compact JSON, single array). Measured 2027-01-01 on Linux `7.0.0-48-generic` x86_64: `jq_blood` = `1284608` bytes, `jq-1.7.1` = `2319424` bytes. Wall time = median of 5 runs (`perf_counter` around the child, output to file); peak RSS = median of 3 runs (`/usr/bin/time -v`, `Maximum resident set size` in KiB). `jq_blood` was run with `--unlimited -c` (lifts the `src-web/jq` safety caps); `jq-1.7.1` with `-c`. All three filters match `jq-1.7.1` byte-for-byte (identical SHA-256).

| Filter | Binary | Wall median (ms) | Peak RSS (KiB) | Exit | Out bytes | SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| `.` | `jq-1.7.1` | `276.89` | `78276` | `0` | `5817782` | `47591d5d3242f01cb4c06776e402e531f2d5cd662b10c10390f1ad4d88086ed9` |
| `.` | `jq_blood` | `53.67` | `14948` | `0` | `5817782` | `47591d5d3242f01cb4c06776e402e531f2d5cd662b10c10390f1ad4d88086ed9` |
| `.[] \| .id` | `jq-1.7.1` | `173.39` | `75200` | `0` | `588890` | `6b3cecf895b686a8659bbec06f0a84fc869b00a8d47684e494766b87260b878b` |
| `.[] \| .id` | `jq_blood` | `42.20` | `9160` | `0` | `588890` | `6b3cecf895b686a8659bbec06f0a84fc869b00a8d47684e494766b87260b878b` |
| `map(select(.active and .score > 50))` | `jq-1.7.1` | `280.66` | `73164` | `0` | `1386670` | `d6e32f60520710e69a6c6ce66b0c59201e753af56ebafff7d195434551c8735e` |
| `map(select(.active and .score > 50))` | `jq_blood` | `44.10` | `9024` | `0` | `1386670` | `d6e32f60520710e69a6c6ce66b0c59201e753af56ebafff7d195434551c8735e` |

Streaming notes: CLI input is read in 64 KB chunks (`Fs.read_at` / `Stdio.read_in_max`, UTF-8-safe) into a windowed reader that compacts as it consumes, so the streaming paths hold O(window + largest single value), not the whole input DOM. Identity (`.`) and `map(select(...))` hold one complete top-level output value before flushing, so a late parse/predicate error emits no partial `[...` on stdout (verified in CI). The `.[] | <rhs>` path also streams non-compact/pretty output. Remaining DOM fallbacks (`-n`, `-R`, `-s`, `--stream`, general filters, non-compact `.`/`map(select(...))`) are listed in `jq_blood/PORT_GAPS.md`.

### Parity Gaps (`jq_blood/PORT_GAPS.md`)

- Baseline: Ported 1:1 from `src-web/jq` TypeScript engine (not upstream C `jq`; original C sources were removed during migration). `24/24` VM tests pass; a 32-case CLI parity sweep vs `jq-1.7.1` matched stdout+exit on 26 cases, with the 6 differences below being pre-existing baseline behavior.
- Native build (`blood build --release`): Verified (Clang `21.1.8`/`lld` under `/tmp` locally; `ubuntu-24.04` CI). `jq_blood` binary = `1284608` bytes.
- CLI: `--help`/`-h` and `--version`/`-V` are supported (exit `0`; version prints `jq_blood 0.1.0`, not `jq-1.7.1`). Unknown options exit `3` (upstream `jq` uses `2`).
- Chunked streaming: Files/stdin are read in 64 KB chunks and consumed through a compacting window; no single whole-file `str` on the streaming paths. DOM fallback (whole-input materialization) remains for `-n`, `-R`, `-s`, `--stream`, general filters, and non-compact `.` / `map(select(...))`.
- Error-flush safety: Identity and `map(select(...))` hold a complete top-level array before flushing, so late errors emit no partial `[...` (exit `5`/`4` with empty stdout, as in upstream `jq`); `.[] | <rhs>` may emit earlier complete outputs before a later error, matching upstream streaming.
- Safety caps (`max_steps=400000`, `max_outputs=5000`): Preserved from `src-web/jq`; large streams stop with `truncated=true`, exit `5`, unless `--unlimited` is passed (an extension upstream `jq` does not have).
- `now/0`: Works in the native CLI — `main.blood` injects `std.time.wall_ns()` (via `std.sys.Clock` in `std.sys.Host`) into the evaluator. Pure VM evaluation without injection still returns runtime error exit `5`.
- Exit-code baseline differences vs upstream `jq-1.7.1` (locked by `src-web/jq` parity tests): JSON parse errors exit `4` (upstream `5`); undefined-function compile errors exit `5` (upstream `3`, plus upstream prints source context); unknown CLI options exit `3` (upstream `2`).
- VM host execution (`std.sys.Host`): Blood VM refuses host effects (`host effects require native execution`), so CLI file/stdin/stdout/clock paths cannot execute on `--engine vm`; those paths are covered by native smoke/CI steps instead.
- `localtime/0` and `strflocaltime/1`: Delegate to UTC (`gmtime`/`strftime`) because no local timezone database package is configured.
- `env/0`: Returns `{}` (matching `src-web/jq` baseline; CLI does not expose host environment variables).
- Regex flags `x`, `l`, `p`, `n`: Accepted as no-ops; `regex 0.1.0` syntax differs from Oniguruma on advanced features (e.g., backreferences, lookarounds).
- `-C` / `--color-output`: Accepted as a CLI flag but emits plain uncolored JSON output.
- Module system (`import`/`include`) and arbitrary-precision `decNumber` arithmetic: Absent in both `src-web/jq` baseline and `jq_blood`.

### FAQ

**How stable is `jq_blood` compared to the original `jq` repo?**
On the paths it supports, `jq_blood` is very stable and battle-checked: `blood check` passes, `blood test --engine vm` passes **24/24**, `blood lint` exits `0` with no warnings, and a 17-case native edge-case sweep passed 17/17 (empty input, deep nesting, invalid JSON, truncation/`--unlimited`, multi-file separation, `now`/`--help`/`--version`, late-error atomicity). That said, upstream `jq-1.7.1` remains the mature, full-spec standard: it implements the complete upstream feature surface (modules, arbitrary-precision numbers, full Oniguruma regex, local timezones, color output), while `jq_blood` is a strict port of the `src-web/jq` engine with the documented gaps in [`jq_blood/PORT_GAPS.md`](jq_blood/PORT_GAPS.md). For anything outside the supported/filter-benchmarked surface, upstream `jq` is the safer default.

**Does it have fewer bugs/issues than the original?**
It has fewer of a specific class on its supported paths, and documented gaps elsewhere — neither "fewer bugs overall" nor "more mature overall" would be honest. Specifically: Blood's ownership model eliminates use-after-free/buffer-overflow-style memory bugs in `jq_blood`'s own code by construction (the classic risk area of a C implementation), and its strict safety caps plus no-partial-output-on-error behavior fail closed in situations where a runaway filter could otherwise burn unbounded resources. Against that, `jq_blood` deliberately preserves `src-web/jq` baseline behaviors that still differ from upstream (e.g., parse-error exit `4` vs upstream `5`, undefined-function exit `5` vs `3`, unknown-option exit `3` vs `2`), and it lacks upstream features listed in `PORT_GAPS.md` (`import`/`include`, `decNumber`, advanced Oniguruma regex, real `env`/`localtime` semantics, colored `-C` output). Treat those as known, documented limitations — not hidden defects — and prefer upstream `jq` when you need them.

**When should I pick `jq_blood` vs original `jq`?**
Pick `jq_blood` when your workload sits on the supported, streaming paths (identity, `.[] | <rhs>`, `map(select(...))`, general filters via the DOM fallback) and you value lower memory footprint, smaller binary, the measured 4.1×–6.4× speed / 5.2×–8.2× RSS gains, strict runaway-filter caps, and memory-safety-by-construction — e.g., large JSON-lines/array pipelines in constrained environments. Pick original `jq` (the [upstream reference](https://jqlang.org)) when you need the full upstream spec: `import`/`include` modules, exact `decNumber` arithmetic, Oniguruma regex features, local-time/`env` semantics, color output, or the exact upstream exit-code surface. When in doubt, the parity gaps in [`jq_blood/PORT_GAPS.md`](jq_blood/PORT_GAPS.md) are the deciding checklist.

## Installation

### Prebuilt Binaries

Download the latest releases from the [GitHub release page](https://github.com/jqlang/jq/releases).
The platform-specific assets are standalone executables, not archives. On macOS and Linux,
rename the downloaded file to `jq` and make it executable with `chmod +x jq`.

### Docker Image

Pull the [jq image](https://github.com/jqlang/jq/pkgs/container/jq) to start quickly with Docker.

#### Run with Docker

##### Example: Extracting the version from a `package.json` file

```bash
docker run --rm -i ghcr.io/jqlang/jq:latest < package.json '.version'
```

##### Example: Extracting the version from a `package.json` file with a mounted volume

```bash
docker run --rm -i -v "$PWD:$PWD" -w "$PWD" ghcr.io/jqlang/jq:latest '.version' package.json
```

### Building from source

#### Dependencies

- libtool
- make
- automake
- autoconf

#### Instructions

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

Build a statically linked version:

```console
make clean
make LDFLAGS=-all-static
```

If you're not using the latest git version but instead building a released tarball (available on the release page), skip the `autoreconf` step, and flex or bison won't be needed.

##### Cross-Compilation

For details on cross-compilation, check out the [GitHub Actions file](.github/workflows/ci.yml) and the [cross-compilation wiki page](https://github.com/jqlang/jq/wiki/Cross-compilation).

## Community & Support

- Questions & Help: [Stack Overflow (jq tag)](https://stackoverflow.com/questions/tagged/jq)
- Chat & Community: [Join us on Discord](https://discord.gg/yg6yjNmgAC)
- Wiki & Advanced Topics: [Explore the Wiki](https://github.com/jqlang/jq/wiki)

## License

`jq` is released under the [MIT License](COPYING). `jq`'s documentation is
licensed under the [Creative Commons CC BY 3.0](COPYING).
`jq` uses parts of the open source C library "decNumber", which is distributed
under [ICU License](COPYING)
