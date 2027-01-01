# Parity Gaps (`jq_blood`)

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

## Native Build CI Workflow (`.github/workflows/blood-build.yml`)

```yaml
name: blood-build
on: [push, pull_request]
jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - run: sudo apt-get update && sudo apt-get install -y clang lld
      - run: curl -fsSL https://blood-lang.org/install.sh | sh
      - run: export PATH="$HOME/.blood/bin:$PATH" && env -C jq_blood blood check && env -C jq_blood blood test --engine vm && env -C jq_blood blood build
```
