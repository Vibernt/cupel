# Speed & CI

<p class="lead">Fault testing is the slow part of Cupel. Every optimization below skips work only when the answer is already known—never by trading away detection accuracy.</p>

<div class="callout callout-tip">
  <strong>No accuracy trade-offs</strong>
  A fault counts as caught only when a previously passing test fails on it. Anything Cupel skips is skipped because no unrun test could change the verdict.
</div>

## What Cupel does automatically

### 1. Smart selection and early stopping

| Optimization | How it saves time | Runners |
| --- | --- | --- |
| **Covering tests only** | A fault on line 40 runs only tests whose recorded coverage includes line 40. | node:test, Vitest, Jest, pytest, Ruby (Go & Rust: by package/target) |
| **Skip uncovered lines** | Faults on lines no passing test runs report `no-coverage` immediately without building or running anything. | All runners |
| **Likely catchers first** | Tries tests that caught the same fault in the prior input first, then tests named for the faulty source (`*.test`/`*.spec`, `test_<mod>.py`, `*_test.go`, `*_test.dart`, same-file Rust targets), then most-covering and fastest tests. Never turns a caught fault into unnoticed; pytest falls back to input order if a reordered baseline regresses. | node:test, Vitest, Jest, pytest, Ruby, Go, Dart, Rust (`backend: "cupel"`) |
| **Stop once answered** | Stops after **two** distinct catchers (files in JS/Dart, units in Python, tests in Ruby, packages in Go, targets in Rust) so unique catchers stay exact—or after **one** catcher on `guard` heads and `cupel diff`. Targeted review units always run every covering test. | node:test, Vitest, Jest, pytest, Ruby, Go, Dart, Rust (`backend: "cupel"`) |
| **Measured time limits** | Runs each selection unmutated once; fault runs get 3× that time (min 1 s) and one longer retry before counting as a timeout. | node:test, Vitest, Jest, pytest, Ruby, Go (cargo-mutants sets its own) |

### 2. Runner, worker, and engine optimizations

| Optimization | What it does | Runners |
| --- | --- | --- |
| **Warm Vitest & Jest pools** | Vitest 4/5 (`createVitest` + `invalidateFile`) and Jest 30 (`readConfigs` + per-worker `HasteMap` + `TestRunner` + session `.scratch/` transform cache with mutant-aware `getCacheKey`) keep workers warm across faults (**2.9×–5.0× faster**), recycling timed-out/crashed workers. Set `CUPEL_VITEST_COLD=1` or `CUPEL_JEST_COLD=1` to force cold runs for parity checks. | Vitest 4/5, Jest 30 |
| **Persistent JS validator & work-stealing** | Validates candidate JS/TS mutants in one persistent worker stream (**33× faster**) and pulls faults from a continuous work-stealing queue (no batch stragglers) with per-file baseline deduplication. | node:test, Vitest, Jest, pytest |
| **Optional TS typecheck pre-filter (`--typecheck`)** | Opt-in pre-execution check for `.ts`/`.tsx`/`.mts`/`.cts` mutants in a scratch mirror (`--typecheck auto\|oj\|tsgo\|tsc` or `"typecheck": "auto"` in `cupel.json`). In `auto` mode, prefers Lovable's Rust **`oj typecheck`** (`lovablelabs/oj`, 2–4× faster and ~6× lower peak RAM than `tsc`), then `tsgo --noEmit`, then `tsc --noEmit --incremental false`. Runs a clean baseline check first (disabling itself automatically if the repo has pre-existing TS errors) and prunes type-invalid mutants as non-viable—never inflating `StrictKill` or `CoveredKill`. | node:test, Vitest, Jest (TypeScript) |
| **In-process Go coverage** | Go 1.20+ runs all top-level tests of a package in one overlay-injected process using `runtime/coverage` and decodes binary `covmeta`/`covcounters` directly in JS (`CUPEL_GO_INPROCESS=0` forces subprocess fallback). | Go |
| **Streaming Rust LCOV & workers** | Streams compact `llvm-cov export -format=lcov` line by line in constant memory (**7.5× faster** on 50k lines) across `max(2, floor(cores / 2))` parallel workers. | Rust |
| **Switched builds (one build, many faults)** | Compiles safe faults into one switchable build/overlay (`CUPEL_FAULT` / `--dart-define`), falling back to individual builds when needed. | Rust (`backend: "cupel"`), Go (`schemata`), Dart / Flutter |
| **Scoped packages** | Go compiles only the faulty package and covering test packages (extending `-run` with Examples/Fuzz when present); Rust (`cargo-mutants`) runs `--test-package` for covering workspace crates unless `wholeWorkspace` is set. | Go, Rust |
| **Targeted Python monitoring** | Python collector `0.5.0` disables `LINE` events on non-project code permanently and re-arms only touched project code objects (`set_local_events`, **4.3× faster**) with `O(1)` pytest hooks. | Python |
| **Linear-time pure engine** | `reviewCandidate()` and bucketed/inverted-index `audit.combine()` scale linearly (**102×–246× faster** at 1,500–4,000 tests) with zero-allocation helpers and pre-parsed BigInt thresholds. | All runners |
| **Cryptographic reuse** | Copies unchanged answers when a fault's basis fingerprint matches the prior run; files &gt; 4 MiB stream-hash in chunks and `reuse.ignore` skips unmeasured files. See [Reuse earlier results](#reuse-earlier-results). | All runners except Ruby & restricted `cupel-rust` (which record fingerprints but rerun) |

For development measurements, `CUPEL_MUTATION_TIMINGS=1` prints total wall time, unmutated baseline wall time, and baseline percentage for JS and Python runs. Measured times never affect results or ordering.

## Configuration settings

In `cupel.json` (full list in the [config schema](../spec/schemas/config.schema.json)):

```json
{
  "mutation": {
    "critical": true,
    "changedLines": true,
    "maxMutants": 200,
    "maxSeconds": 300,
    "seed": 20261021,
    "reuse": { "ignore": ["docs/**", "**/*.md"] }
  },
  "runners": { "cargo": { "mutants": { "jobs": 2 } } }
}
```

| Setting | Default | What it controls |
| --- | --- | --- |
| `mutation.critical` | `true` | Test faults in every critical file in full. Set `false` on pull requests to mutate only changed lines. |
| `mutation.changedLines` | `true` | Mutate touched lines on `guard --base`, `guard --base-input … --changed`, `check --base`, and `mutate --changed`. |
| `mutation.maxMutants` | `200` | Maximum faults per run (deterministic seeded sample beyond cap, reporting `sampled: true`; applies to Rust too). |
| `mutation.maxSeconds` | `300` | Stop starting new faults after N seconds (not enforced by `cargo-mutants`). |
| `mutation.seed` | fixed | Seed for reproducible sampling; keep fixed so runs stay comparable. |
| `typecheck` / `mutation.typecheck` | `"off"` | Optional TypeScript mutant typecheck pre-filter (`"off"`, `"auto"`, `"oj"`, `"tsgo"`, `"tsc"`). In `"auto"` mode, prefers `oj typecheck`, then `tsgo --noEmit`, then `tsc --noEmit --incremental false`. Non-viable type-invalid mutants are pruned before test execution and never credited as test kills. |
| `mutation.typecheckTimeoutSeconds` | `15` | Per-invocation timeout (seconds) for TypeScript mutant pre-filtering; checker timeouts fail open and proceed to test execution. |
| `mutation.reuse` | on | `false` disables reuse; `ignore` skips files no test reads; `env` adds test-affecting env vars to the basis. |
| `guard.firstCatch` | `true` | `guard` heads stop each fault at its first catching test (`false` records full catches). |
| `runners.go.mutants.schemata` | `true` | Compile safe Go faults into one switched overlay (`false` forces one build per fault). |
| `runners.cargo.mutants.jobs` | `1` | Parallel Rust fault jobs (each needs its own build and memory). |
| `runners.cargo.mutants.wholeWorkspace` | `false` | Test every workspace crate per Rust fault (enable if Cargo features differ per crate). |

## Pull requests: stop at the first catch

A pull request guard only asks one question per fault: *was it caught?* It does not need every catching test or unique-catcher attribution. Therefore `guard` collects its head stopping each fault at the **first** catching test file (JS), unit (Python), test (Ruby), package (Go), or target (Rust) instead of the second. Statuses are identical; the `killedBy` list is shorter.

This helps most when a single test uniquely catches a fault (proving uniqueness otherwise requires running every other covering test—on a private Rust workspace, 60% of total mutation time).

- Head inputs collected this way carry `mutation.catches: "first"`. Every command except `guard` (for its head) refuses them (SPEC rule I6); reuse and `merge-mutations` never mix them with full inputs.
- `guard`'s base side always collects full catches so removed tests can be described by their unique catches.
- Turn off via `"guard": { "firstCatch": false }`, or produce a first-catch head explicitly in CI with `cupel mutate --first-catch`. `report`, `audit`, `review`, and `check` always collect full catches. (The default `cargo-mutants` backend runs every test regardless; the gain applies to JS, Python, Go, Ruby, Dart, and Rust `backend: "cupel"`.)
- Catch-history ordering runs prior catchers first, then matching source test files—this can change which catcher is credited first, never whether the fault is caught.

## Reuse earlier results

Every fault row Cupel writes carries a `basis` fingerprint covering everything that could change its outcome:

- the fault itself and the tests covering its line, with their source files;
- project files those tests could read (helpers, fixtures, configs, lock files, and git-ignored files like `.env` or build output—excluding `node_modules/`, `target/`, `.cupel/`, `.scratch/`, `--reuse`, and `--out`);
- installed package records (`node_modules` for npm/pnpm/Yarn, packages in a Python venv) and parent directory files for nested packages;
- Cupel version, OS, runtime versions, runner config, and test-affecting environment variables (`NODE_OPTIONS`, `NODE_ENV`, `PYTHONOPTIMIZE`, `PYTEST_ADDOPTS`, `RUSTFLAGS`, `CI`, plus `reuse.env`).

Unrelated source and test files are excluded so editing an unrelated module keeps prior results valid. Compiled languages (Rust, Go, Dart) and test files that spawn another interpreter or run end-to-end include every source file conservatively.

On the next run, matching fingerprints copy their earlier result (`reused`) instead of running again—except timeouts, errors, cross-runner catches, targeted review units, and base-caught survivors re-checked by `guard` (K7). Copied faults still count toward `maxMutants` so sampling stays identical to a fresh run. Even when a row cannot be reused, its `killedBy` list seeds catch-history ordering.

| Command group | Reuse source |
| --- | --- |
| `report`, `review`, `audit`, `diff` | Uses `.cupel/input.json` automatically when present (or explicit `--reuse <file>`). |
| `guard`, `check`, `mutate` | Only an explicit `--reuse <file>` (never reads the in-tree default, which could come from the PR under review). |
| Missing `--reuse` file | Not an error—every fault runs cleanly (ideal for cold CI caches). |
| Disable reuse | `--no-reuse` or `"mutation": { "reuse": false }`. |

<div class="callout callout-warn">
  <strong>Trust boundary and <code>reuse.ignore</code></strong>
  A fingerprint is a checksum, not a cryptographic signature. Reuse only inputs written by your own main-branch runs—never one produced by a pull request under review. Add docs or assets no test reads to <code>mutation.reuse.ignore</code> (never ignore fixtures or snapshots). When reuse invalidates, Cupel logs which files changed and suggests non-code candidates (using <code>.cupel/reuse-files.json</code> when saving under <code>.cupel/</code>).
</div>

## Recipes

### Local inner loop while editing

```sh
cupel report                           # first time: build .cupel/input.json & full audit
cupel audit --input .cupel/input.json
cupel diff                             # fast inner loop: covering tests & changed lines only
```

`cupel diff` always reports `wholeGuardPass: false`—run `cupel guard` before merging.

### Pull requests

Test only changed lines, compare against base, and reuse `main`'s results:

```json
{ "mutation": { "critical": false, "changedLines": true, "maxMutants": 100 } }
```

```sh
# Collect base from git archive:
cupel guard --base origin/main --reuse .cupel/main.json --out .cupel/head.json

# Or skip re-collecting base when CI caches main's input:
cupel guard --base-input .cupel/main.json --changed origin/main \
  --reuse .cupel/main.json --out .cupel/head.json
```

Keep `"critical": true` on pull requests only when it fits your time budget; otherwise run full critical checks nightly.

### Nightly or on `main`

```sh
cupel report --reuse .cupel/main.json --out .cupel/main.json
```

### CI machines that start empty (GitHub Actions)

```yaml
- uses: actions/cache/restore@v4
  with:
    path: .cupel/main.json
    key: cupel-main-${{ github.sha }}
    restore-keys: cupel-main-
- run: cupel guard --base-input .cupel/main.json --changed origin/main --reuse .cupel/main.json --out .cupel/head.json
  if: github.event_name == 'pull_request'
- run: cupel report --reuse .cupel/main.json --out .cupel/main.json
  if: github.ref == 'refs/heads/main'
- uses: actions/cache/save@v4
  if: github.ref == 'refs/heads/main'
  with:
    path: .cupel/main.json
    key: cupel-main-${{ github.sha }}
```

Write the cache only from runs on `main`, never from pull requests.

### Rust and Cloudflare Workers quick tips

- **Rust:** Cache Cargo's `target/` and registry (e.g. `Swatinem/rust-cache`), mark few files critical, raise `jobs` only with spare RAM, and prefer `backend: "cupel"` (below). See [Rust](rust.md).
- **workerd:** Each fault restarts `workerd` in a scratch copy—keep critical Worker files small and use `changedLines` on PRs. See [Cloudflare workerd](workerd.md).

## Rust: Cupel's own fault runner

With `"runners": { "cargo": { "mutants": { "backend": "cupel" } } }`, Cupel reads `cargo-mutants`'s fault list (so IDs and catch credit match; doctests are not run) and executes faults itself in a scratch copy with its own `target/`:

1. **Covering targets only:** builds only test targets holding a covering test and runs only those exact test names.
2. **Fastest first, stop after two:** runs most relevant and quickest targets first, stopping after two catching targets (one on `guard` heads; all for targeted review units).
3. **One switched build:** compiles safe faults into one build switched via `CUPEL_FAULT`. Each target is trusted on the switched build only if switches-off matches unmodified results; macros, `const` code, or timing-sensitive targets fall back to incremental per-fault builds (`"schemata": false` disables switching).

By default, that copy persists under `<cache>/rust-sessions/` (`CUPEL_CACHE_DIR`), so repeat runs skip cold dependency builds and reuse unchanged baselines (`session warm`, `baselines reused n/m`). All projects share a 10 GB cap (`sessionCapGB`); clear with `cupel clean --rust-sessions` (`--project` for one repo) or disable with `"session": false`. Keep `--out` and `--reuse` files under `.cupel/` or outside the project so writing them does not invalidate session baselines. `cargo-mutants` must still be installed for fault listing.

## Slicing across CI machines

Every fault is independent. Cupel plans, runs one slice, and merges; your CI starts machines and moves files (Cupel never starts machines or uses the network).

### 1. Estimate slices

```sh
cupel report --no-mutation --out .cupel/collected.json
cupel mutate --input .cupel/collected.json --plan --reuse .cupel/main.json
```

Each runner's estimate uses measured `durationMs` from `--reuse` when available, else covering test durations. Default rule: **1 machine** if the estimate fits `--target-minutes` (default 10 min), else `⌈time ÷ (target − startup)⌉` slices up to `--max-shards` (default 20; `--startup-seconds` default 60 s; `--cores` sets machine cores). Most JS/TS and Python suites fit on 1 machine; Rust benefits most.

### 2. Run slices and merge

Use the exact same `--input`, config, Cupel version, and `--reuse` file on every machine:

```sh
cupel mutate --input .cupel/collected.json --runner cargo --shard 3/8 --reuse .cupel/main.json --out slice-3.json
cupel mutate --input .cupel/collected.json --runner node --reuse .cupel/main.json --out node.json

cupel merge-mutations --input .cupel/collected.json --out .cupel/head.json node.json slice-*.json
cupel guard --base-input .cupel/main.json --head-input .cupel/head.json
```

`merge-mutations` refuses mismatched collected inputs, differing plans, missing/doubled slices, or overlapping faults.

```yaml
jobs:
  plan:
    outputs:
      slices: ${{ steps.plan.outputs.slices }}
    steps:
      # checkout, toolchains, restore .cupel/main.json from main-branch cache
      - run: cupel report --no-mutation --out .cupel/collected.json
      - id: plan
        run: |
          cupel mutate --input .cupel/collected.json --plan --runner cargo --reuse .cupel/main.json --json > plan.json
          echo "slices=$(jq -c '[range(1; .runners[0].suggestedShards + 1)]' plan.json)" >> "$GITHUB_OUTPUT"
      - uses: actions/upload-artifact@v4
        with: { name: collected, path: .cupel/collected.json }
  rust:
    needs: plan
    strategy:
      matrix:
        index: ${{ fromJSON(needs.plan.outputs.slices) }}
    steps:
      # checkout, toolchains, same .cupel/main.json, download collected artifact
      - run: cupel mutate --input .cupel/collected.json --runner cargo --shard ${{ matrix.index }}/${{ strategy.job-total }} --reuse .cupel/main.json --out slice-${{ matrix.index }}.json
      - uses: actions/upload-artifact@v4
        with: { name: 'slice-${{ matrix.index }}', path: 'slice-${{ matrix.index }}.json' }
  merge:
    needs: rust
    steps:
      # download every slice artifact and the collected input
      - run: cupel merge-mutations --input .cupel/collected.json --out .cupel/head.json slice-*.json
```

### Sharing one prepared Rust build across slices

With `backend: "cupel"`, prepare the session once and transfer it via `tar` (preserving mtimes Cargo relies on):

```sh
DIR=/opt/cupel-cache
cupel mutate --input .cupel/collected.json --runner cargo \
  --prepare --cache-dir "$DIR" --json > prepared.json
tar -C "$DIR" -cf rust-sessions.tar rust-sessions

# Each slice restores at the exact same absolute path:
mkdir -p "$DIR"
tar -C "$DIR" -xf rust-sessions.tar
cupel mutate --input .cupel/collected.json --runner cargo \
  --shard "$INDEX/$TOTAL" --cache-dir "$DIR" --out "slice-$INDEX.json"

cupel merge-mutations --input .cupel/collected.json \
  --out .cupel/head.json slice-*.json
```

Every job must share the same OS image, Rust toolchain, Cupel/config/flags, absolute checkout path, and absolute cache path (mismatched paths refuse because compiled tests may embed `CARGO_MANIFEST_DIR`).

## Python collection note

Python collection traces every executed line via `sys.monitoring`, so it still costs more than plain pytest (pre-0.5.0 collector on a 580-test suite: ~15 min vs ~60 s). From collector **0.5.0**, local `sys.monitoring` code-object re-arming (**4.3× faster**), `O(1)` pytest hooks, and per-file AST line caching cut that overhead substantially. Even so, collect once and reuse the input; see [Python & pytest](python.md).

## What is not done, and why

- **First-catch stopping on full reports and baselines.** `guard` heads and `cupel diff` *do* stop at the first catch because they only ask whether a fault was caught. Full `report`, `audit`, `review`, `check`, and `guard`'s base stop at the second catch so Cupel still identifies tests that uniquely catch a fault.
- **Batching multiple faults together.** Most faults are caught, so grouped faults would almost always fail and require re-splitting.
- **Re-collecting coverage only for changed tests.** That is how a suite can look green while missing regressions; `cupel diff` always sets `wholeGuardPass: false` and never replaces a full `cupel guard`.
