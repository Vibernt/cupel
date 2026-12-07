# Rust

<p class="lead">Bounded preview runner for Cargo workspaces: portable per-test LLVM coverage via streaming LCOV export, fault testing through <code>cargo-mutants</code> or Cupel's own persistent switched-build runner (<code>backend: "cupel"</code>).</p>

<div class="meta-bar">
  <span class="badge badge-preview">Bounded preview</span>
  <span class="badge">Rust 1.94.1 · 1.97.1</span>
  <span class="badge">cargo-mutants 27.1.0</span>
  <span class="badge">Streaming LCOV</span>
</div>

**Bounded preview**, within the [support matrix](support.md). Coverage runs on any OS with rustup or Homebrew `rustc` and matching LLVM tools; mutation runs through the user's installed [cargo-mutants](https://mutants.rs) by default (D19) or `backend: "cupel"`. **Real-repository acceptance is unrun** as a recorded gate (coverage matched plain LLVM line for line on one private 5,828-line workspace, and mutation has been exercised on two private workspaces). Native selective PR execution is unsupported.

## Quick start & configuration

```sh
# Direct coverage collection:
cupel collect-cargo --root . --runs 2 --out .cupel/input.json

# Or configure in cupel.json for report / audit / diff / guard:
```

```json
{
  "runners": {
    "cargo": {
      "tests": "crates/*/tests/*.rs",
      "mutants": {
        "backend": "cupel",
        "jobs": 2,
        "sessionCapGB": 10,
        "sessionEnvIgnore": ["GITHUB_*", "RUNNER_*"]
      }
    }
  }
}
```

### Choose a mutation backend

| Backend | How it works | When to use |
| --- | --- | --- |
| Default (`cargo-mutants`) | Runs your installed `cargo-mutants` with `--test-package` scoping and `no-coverage` skipping. | Default; zero extra config once `cargo-mutants` is installed. |
| `"backend": "cupel"` | Uses `cargo-mutants --list` for fault IDs, compiles safe faults into one switched build (`CUPEL_FAULT`), keeps persistent warm sessions under `<cache>/rust-sessions/`, and stops after two catching targets (one on `guard` heads). | Recommended for speed on repeat local runs and sliced CI. |
| `"backend": "cupel-rust"` | Legacy closed-grammar built-in mutator pinned to Homebrew Rust/Cargo **1.97.1** on `aarch64-apple-darwin`. | Maintainer profile only (see collapsible section below). |

## Coverage collection

Cupel uses your Cargo/rustup environment without changing `CARGO_HOME` or `RUSTUP_HOME`, scopes `CARGO_TARGET_DIR` per repository, and forces Cargo offline (`CARGO_NET_OFFLINE=true`, `--offline` — install dependencies first). Custom Cargo runners or `--target` cross-targets (`.cargo/config.toml` or CLI) are refused because tests run directly on the host.

Matching `llvm-profdata` and `llvm-cov` (same LLVM major version as `rustc -vV`) are resolved automatically from:
1. the rustup sysroot (`rustup component add llvm-tools-preview`),
2. the `rust-objcopy` symlink target directory,
3. `PATH`, or
4. on macOS with Homebrew `rustc`, Homebrew's keg-only `llvm@<major>/bin` / `llvm/bin`.

### How collection runs

1. **Build once:** appends `-C instrument-coverage` to `RUSTFLAGS` and runs `cargo test --no-run --message-format=json --tests` (build-script/proc-macro profiles go to `.scratch/`, never the project).
2. **Learn Cargo's environment:** runs `cargo test … -- --list` through a recording runner shim to capture per-package `cwd`, `CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, library paths, and `[env]` entries without recording existing user variables.
3. **Parallel isolated tests:** runs each test alone (`--exact NAME --test-threads=1`) across `max(2, floor(cores / 2))` parallel workers, each with its own `LLVM_PROFILE_FILE`. `#[should_panic]` and `#[ignore]` (`skipped`) are read from harness output; aborted processes record as `failed` with no coverage.
4. **Streaming LCOV export:** merges profiles with `llvm-profdata merge -sparse` and streams `llvm-cov export -format=lcov` over the test binary **and every workspace program** (`env!("CARGO_BIN_EXE_…")`) line by line in constant memory (**7.5× faster** on 50k lines, staying inside a 64 MB heap).
5. **Complete denominator & line mapping:** every `DA:<line>,<hits>` record for an in-scope `src/**/*.rs` file marks a coverable line (`hits > 0` = covered). Source scope includes workspace `src/**/*.rs` and excludes `tests/`, `benches/`, `examples/`, `target/`, vendor, and dot-directories. Functions not compiled for this host (e.g. `#[cfg(target_arch = "wasm32")]`) report under `unmeasured`, never 0%.

`--runs` repeats per-test runs (uniting lines and recording `coverage.unstable`). Only `.rs` files are read; symlinked or hard-linked `.rs` files are refused.

### Test IDs and static findings

IDs are `<test file>::<module > test name>` (supports any attribute order including `#[tokio::test]`, `#[should_panic]`, `#[ignore]`; `// cupel:critical|standard|minor` comments set tier tags; 4-token FNV-1a body shapes). Static findings flag `source-text`/`doc-wording` (`include_str!`, `std::fs::read_to_string`), `tautology` (`assert!(true)`, `assert_eq!(x, x)`), and `no-assertion` (ignoring `#[ignore]`, `no_panic` tests, custom macros, and `common::`/`helpers::` calls).

## Mutation through `cargo-mutants` (default)

Install [cargo-mutants](https://mutants.rs) yourself (`cargo install --locked cargo-mutants`); Cupel never downloads it. Optional config keys: `command` (default `cargo-mutants`), `jobs` (default `1`), `args` (e.g. `["--exclude-re", "impl Debug"]`), `wholeWorkspace` (default `false`).

1. **List & skip uncovered:** `cargo mutants --list --json` enumerates sites in scope; lines no passed test runs report `no-coverage` immediately without compiling.
2. **Cap & reuse:** honours `mutation.maxMutants` (default 200), `mutation.seed`, and K15 basis reuse (when every chosen mutant is reused, `cargo-mutants` never runs tests). Note: `mutation.maxSeconds` does **not** apply to `cargo-mutants`.
3. **Package-scoped execution:** runs `cargo mutants --no-shuffle --cargo-test-arg=--no-fail-fast` targeting only `--test-package` crates holding covering tests plus the mutated file's owning crate (set `wholeWorkspace: true` if per-package Cargo features differ). On Apple Silicon, Cupel starts Cargo natively even if `cargo-mutants` runs under Rosetta.
4. **Honest attribution:** credits `assertion` (test failure/error/unmet `should_panic`) vs `panic` (code under test panicked), re-runs every timeout once alone at 10× limit (timeouts never credit a test), withholds credit from source-text pins (K6), and refuses missing `--no-fail-fast`, nextest logs, or mid-run source edits. Use `cupel import --format cargo-mutants` to import an existing `mutants.out` under the same rules.

## Cupel's own fault runner (`backend: "cupel"`)

Set `"runners": { "cargo": { "mutants": { "backend": "cupel" } } }` (requires `cargo-mutants` installed for fault listing):

- **Covering targets only & early stop:** compiles and runs only the test targets (`tests/*.rs` or unit-test binaries) covering the mutated line, exact test names only, stopping after two catching targets (one on `guard` heads / `--first-catch`; all for targeted review units). Prior catchers and same-file unit tests run first.
- **One switched build (`CUPEL_FAULT`):** folds safe operator faults into one build; per-target trust checks switches-off parity against unmodified baselines (timing-sensitive targets, macros, `const` code, attributes/patterns, or `#![no_std]` crates fall back cleanly to individual builds; `"schemata": false` disables switching).
- **Opt-in `bodyVariants`:** set `runners.cargo.mutants.bodyVariants: true` to fold regrouping operator faults (`&&`↔`||`, `+`→`*`, etc.) into the switched build via single-line function body variants (up to 8 per function; skipped for `const`/`async`/`impl`-return/`#[track_caller]`/`Location::caller` or bodies > 16 KB). Leave off if tests assert exact panic line numbers.
- **Timeouts & verification:** per-target limit is 3× baseline (min 10 s), retried once at 3× unless a previously passing test already reported `FAILED` before timeout (`caughtBeforeTimeout`). Set `CUPEL_RUST_VERIFY_SWITCHED=1` (slow, for Cupel dev validation) to cross-check every switched fault against an individual build, or `CUPEL_RUST_TIMINGS=<path>` for JSON timings.

### Persistent build sessions

Sessions live in `<cache>/rust-sessions/<id>/` (`CUPEL_CACHE_DIR`, else `$XDG_CACHE_HOME/cupel`, `~/Library/Caches/cupel`, `%LOCALAPPDATA%\cupel`, `~/.cache/cupel`), keyed by project path, `rustc -vV`, Cargo version, host, build flags, runner config, and Cupel version:

- **Safe locking & crash recovery:** uses atomic `wx` token locks, syncs only changed files, and records every modified session file in flushed `dirty.json` so crashed runs restore byte-for-byte on next sync. The assessed repo is strictly read-only; cache paths inside the repo are refused.
- **Strict baseline reuse:** reuses unmutated baselines and switches-off verdicts only when the test binary, all built binaries (`CARGO_BIN_EXE_*`), complete synced project digest, and test environment digest (excluding `CUPEL_*` and `sessionEnvIgnore`) are identical (`baselines reused n/m`, `switches-off reused n/m`). Keep `--out`/`--reuse` files under `.cupel/` or outside the repo so they don't bust reuse.
- **Disk cap & cleanup:** LRU-evicts across all projects under `sessionCapGB` (default 10 GB); clear with `cupel clean --rust-sessions [--project]` or disable with `"session": false`.

### Sharing one prepared build across CI slices

```sh
DIR=/opt/cupel-cache                 # identical absolute path in every job
cupel mutate --input .cupel/collected.json --runner cargo \
  --prepare --cache-dir "$DIR" --json > prepared.json
tar -C "$DIR" -cf rust-sessions.tar rust-sessions

# In each slice job (same OS, toolchain, checkout path, and cache path):
mkdir -p "$DIR"
tar -C "$DIR" -xf rust-sessions.tar
cupel mutate --input .cupel/collected.json --runner cargo \
  --shard "$INDEX/$TOTAL" --cache-dir "$DIR" --out "slice-$INDEX.json"

# Merge all slices:
cupel merge-mutations --input .cupel/collected.json \
  --out .cupel/head.json slice-*.json
```

Use `tar` (not zip) to preserve file mtimes for Cargo, and list job-specific unused variables (such as `GITHUB_*`, `RUNNER_*`, `HOSTNAME`) in `sessionEnvIgnore` so slices reuse prepared baselines (`prepared true`).

<details>
<summary>Legacy restricted built-in mutator (<code>backend: "cupel-rust"</code> — maintainer profile)</summary>

The legacy restricted backend (`"mutants": { "backend": "cupel-rust" }`) runs solely with fixed Homebrew Rust/Cargo **1.97.1** on `aarch64-apple-darwin` (hosted CI uses rustup 1.97.1 and skips this profile; `CUPEL_REQUIRE_RESTRICTED_RUST=1` turns the skip into a failure for maintainer acceptance).

- Runs `cargo test --offline --locked -- --test-threads=1` in fresh scratch Cargo/home/target directories with a checked `RUSTC_WRAPPER` (original sources unchanged).
- Admits one dependency-free `src/lib.rs` library (edition 2021/2024, ≤ 64 ASCII `.rs` files, isolated `mod name;` lines, canonical `sha256:` hashes, closed primitive grammar and standard macro whitelist; refuses workspaces, dependencies, generics, `use`, `async`, loops, `match`, custom macros, symlinks).
- Equal-width comparison, logical, and `+`/`-` replacements; survivors confirmed twice; explicit changed ranges validated. Source and installed CLI/MCP fixture gates pass; real-repository acceptance remains unrun. See [support matrix](support.md) and [HANDOFF.md](../plans/HANDOFF.md).

</details>
