# jq

`jq` is a lightweight and flexible command-line JSON processor akin to `sed`,`awk`,`grep`, and friends for JSON data. It's written in portable C and has zero runtime dependencies, allowing you to easily slice, filter, map, and transform structured data.

## Documentation

- **Official Documentation**: [jqlang.org](https://jqlang.org)
- **Try jq Online**: [play.jqlang.org](https://play.jqlang.org)

## `jq_blood` (Blood 0.0.30 Port)

### Architecture Overview

- `src-web/`: Existing React + Vite + TypeScript jq Playground web app (serves on port `3000`, untouched by the Blood port).
- `jq_blood/`: Strict 1:1 port of the `src-web/jq` TypeScript engine (not upstream C `jq`) to Blood, organized across `types.blood`, `lexer.blood`, `parser.blood`, `value.blood`, `eval.blood`, `runner.blood`, `main.blood`, and `jq_tests.blood` with dependency `regex 0.1.0` (`package.blood`).

### Toolchain & Verification Status

- Toolchain: `blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)`.
- `env -C jq_blood blood check`: **passed** (`ok: check`).
- `env -C jq_blood blood test --engine vm`: **passed** (`16/16` passed, `0` failed, `0` refused).
- `env -C jq_blood blood lint`: **passed** (exit `0`, warnings/advice only).
- `env -C jq_blood blood build`: **pending / unverified in this environment** — requires Clang 16+ (`NO_CLANG`); automated via `.github/workflows/blood-build.yml` (`ubuntu-24.04`, `clang`, `lld`, `blood check`, `blood test --engine vm`, `blood build`).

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

# Native benchmark against upstream jq (once built by CI or on a Clang 16+ host)
for f in '.' '.[] | .id' 'map(select(.active and .score > 50))'; do
  time jq -c "$f" bench.json > /dev/null
  time ./jq_blood/target/jq_blood -c "$f" bench.json > /dev/null
done
```

### Benchmark Summary (VM vs Native `jq-1.7.1`)

Measurements compare upstream `jq-1.7.1 -c` (native) against `jq_blood` running under `blood test --engine vm` (**NOT native speed**; VM noop startup baseline is `1269.12 ms`). Output byte counts matched `jq-1.7.1` exactly on all 43 KB filters (CLI `jq` adds 1 trailing newline byte). The 4.9 MB (85,000-record) fixture was skipped in the VM because `jq_blood` preserves `src-web/jq`'s safety caps (`max_steps=400000`, `max_outputs=5000`), which truncate 85k-row outputs.

| Input / Filter | `jq-1.7.1 -c` (native) | `jq_blood` (VM total / net) | Out bytes (`jq` / `jq_blood`) | Exit |
| --- | --- | --- | --- | --- |
| 4.9 MB (85k) `.` | `724.40 ms` | skipped (VM caps) | `4941782` / — | `0` / — |
| 4.9 MB (85k) `.[] \| .id` | `434.36 ms` | skipped (VM caps) | `498890` / — | `0` / — |
| 4.9 MB (85k) `map(select(.active and .score > 50))` | `589.45 ms` | skipped (VM caps) | `1177870` / — | `0` / — |
| 43 KB (800) `.` | `9.12 ms` | `5015.68 ms` (~`3747 ms` net) | `43302` / `43301` | `0` / `0` |
| 43 KB (800) `.[] \| .id` | `8.11 ms` | `4599.35 ms` (~`3330 ms` net) | `3090` / `3089` | `0` / `0` |
| 43 KB (800) `map(select(.active and .score > 50))` | `12.30 ms` | `5279.91 ms` (~`4011 ms` net) | `10318` / `10317` | `0` / `0` |

### Parity Gaps (`jq_blood/PORT_GAPS.md`)

- Baseline: Ported 1:1 from `src-web/jq` TypeScript engine (not upstream C `jq`; original C sources were removed during migration). Golden cross-checks matched `src-web/jq` 16/16 test groups with zero new semantic mismatches.
- Native build (`blood build`): Unverified in this environment — Clang 16+ is missing (`NO_CLANG`). Verified via `blood check`, `blood lint`, and `blood test --engine vm`; native build runs in `.github/workflows/blood-build.yml`.
- VM host execution (`std.sys.Host`): Blood VM refuses host effects (`host effects require native execution`), so CLI file/stdin/stdout/clock paths cannot execute on `--engine vm`.
- Safety caps (`max_steps=400000`, `max_outputs=5000`): Preserved from `src-web/jq` in `eval.blood`, causing large streams (such as 85k-row `.[] | .id`) to stop early with `truncated=true`.
- `now/0`: Returns runtime error (exit `5`). `std.time.wall_ns()` / `std.sys.Clock.Live` is available in `std.sys.Host`, but left un-wired to avoid propagating `needs { std.sys.Clock }` through the pure evaluator API and all tests.
- `localtime/0` and `strflocaltime/1`: Delegate to UTC (`gmtime`/`strftime`) because no local timezone database package is configured.
- `env/0`: Returns `{}` (matching `src-web/jq` baseline; CLI does not expose host environment variables).
- Regex flags `x`, `l`, `p`, `n`: Accepted as no-ops; `regex 0.1.0` syntax differs from Oniguruma on advanced features (e.g., backreferences, lookarounds).
- `-C` / `--color-output`: Accepted as a CLI flag but emits plain uncolored JSON output.
- Module system (`import`/`include`) and arbitrary-precision `decNumber` arithmetic: Absent in both `src-web/jq` baseline and `jq_blood`.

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
