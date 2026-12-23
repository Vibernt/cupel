# Changelog

All notable changes to Cupel (`@vibernt/cupel` CLI/engine and `vibernt-cupel` Python collector) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Release digests and verification evidence are recorded per tag on GitHub Releases and summarized below.

## [0.11.1] - 2026-12-23

CLI `@vibernt/cupel` **0.11.1**, Python collector `vibernt-cupel` **0.5.0** (GitHub Releases wheel, unchanged). Release: [v0.11.1][0.11.1].

### Added
- **Optional fast TypeScript mutant pre-filter (`--typecheck off|auto|oj|tsgo|tsc`, `"typecheck"` / `"mutation": { "typecheck", "typecheckTimeoutSeconds" }` in `cupel.json`, `src/mutate/typecheck-filter.mjs`)**: Pre-filters `.ts`/`.tsx`/`.mts`/`.cts` mutants in an isolated scratch mirror before running expensive test suites—defaulting to `"off"` for 100% zero-regression parity. In `"auto"` mode, prefers Lovable's Rust **`oj typecheck`** (`lovablelabs/oj` / `tsrs`), then `tsgo --noEmit`, then `tsc --noEmit --incremental false` (preferring local `node_modules/.bin/tsc`). Enforces a clean-tree baseline check first (disabling itself with a warning on repos with pre-existing TS errors), spawns all checkers with `shell: false` and a safe 15s default timeout (failing open on checker timeout/crash), and prunes type-invalid mutants as non-viable (`invalid`) without ever crediting them as test `killed` (never inflating `StrictKill` or `CoveredKill`).
- **`cupel doctor` TypeScript accelerator check (`src/cli/doctor.mjs`)**: When `tsconfig.json` is present, reports whether `oj typecheck` is ready or `tsgo`/`tsc` fallback is available (with an optional `brew install lovable-oj` hint) without ever failing `doctor.ok`.
- **Self-Evaluated `SWT-bench Verified (433)` `v0.11.0-select` Bundle, Transcript Audit & Paper v2 (`paper/`, `bench/swt-bench-v011/audit_transcripts.py`, `bench/results/swt-bench-v011-verified/`)**: Completed full 433-task cross-tier generate-and-select evaluation (completed-session compute lower bounds across `2,648/3,178` completed sessions: `12,480` turns / `28.82`/task, `$206.50` list equiv, `155.7` summed agent-hours, with `530/3,178 = 16.7%` timed-out/`SIGKILL`'d sessions [`408` truncated] unbilled at `0` turns / `$0`, `~2,800` extra turns; test containers `--network none`, Claude Code `2.1.346` host-side without `--no-session-persistence`, hardened `audit_transcripts.py` [`14/14` `--self-test`] scanning all `3,178` transcripts / `12,716` tool calls / `409` truncated lines with `0` leaks) graded with unmodified `logic-star-ai/swt-bench` (`be12d4c8`) against ETH SRI `validate-verified-gold-1`: **`W = 100.00%` (`433/433`), `S = 92.15%` (`399/433`, 95% CI `[89.23%, 94.33%]`; `384/417 = 92.09%` excl. `16`-task `Lite-60` overlap; `396/433 = 91.45%` sensitivity excl. `3` `matplotlib` re-runs), `F->P = 93.07%`, `P->P = 2.08%`, `Δall = 69.75%` (`69.43%` true 432-mean, `-9.05 pp` vs `v0.10.0`), `288/295 = 97.63%` `PASS_INVARIANT` precision**, plus auxiliary module-level `Post-Fix CoveredKill` (`70.87%` pooled / `70.01%` macro on `377/433`, `<=14` sampled mutants across whole `test_files[0]`). Remediated Paper v2 (`paper/main.tex`, `paper/main.pdf`), `README.md`, `bench/README.md`, `docs/`, `eval_docker.py`, `plans/DECISIONS.md`, `AGENTS.md`, and `plans/HANDOFF.md`.

### Fixed
- **Brace globs, variadic `--tests`, `package.json` `scripts.test` discovery, monorepo workspaces, and optional pytest in `cupel doctor`** (`48d4a3f`): Added brace-expansion glob matching, variadic `--tests` arguments in `collect-node`, `scripts.test` discovery, workspace Vitest/Jest resolution, and non-blocking optional pytest warnings in polyglot repos without root Python manifests.

## [0.11.0] - 2026-12-14

CLI `@vibernt/cupel` **0.11.0** (public npm with OIDC provenance), Python collector `vibernt-cupel` **0.5.0** (GitHub Releases wheel, unchanged). Release: [v0.11.0][0.11.0].

### Added
- **Pure Dual-Oracle Invariance Guard (`cupel guard --invariance <file> [--agent | --json]`, `src/engine/dual-oracle.mjs`, exported from `@vibernt/cupel`)**: Zero-LLM, zero-network deterministic engine that classifies candidate test patches across `base_commit` and independent plausible fixes (`VERIFIED_INVARIANT`, `OVER_SPECIFIED`, `PRE_FIX_PINNED`, `FIX_DEPENDENT`, `NON_REPRODUCING_PASS`), lints brittle assertions (NaN equality, raw ANSI escapes, private `_attr` internals, wide test diff scope), deterministically ranks candidates by invariance, lint, bug-line `focusCoveragePct + strictKillRate`, and emits a `<= 250`-token `--agent` diagnostic.
- **MCP tool `cupel_guard_invariance` (`src/mcp/tools.mjs`)**: Exposes the pure dual-oracle invariance guard over local stdio JSON-RPC for Claude Code, Cursor, and Codex agents—accepting either inline `candidates` arrays (no temp files needed) or a JSON file path in `input`.
- **Cross-Model Generate-and-Select benchmark & post-fix mutation evaluator (`bench/swt-bench-v011/`)**: Added stratified `Lite-60` benchmark slice (`tasks_lite60.json`, exact proportional sample across all 12 SWT-bench Lite repos), deterministic AST `F`-only test stripper (`strip_tests_ast.py`), bug-line `--focus-lines` support in `cupel_stdlib_oracle.py`, cross-model generate-and-select runner (`run_v011_select.mjs`), and post-fix fault-strength evaluator (`eval_postfix_strictkill.py`). On paired stratified `Lite-60` (`N = 60`, unmodified `logic-star-ai/swt-bench` Docker eval, list-price API equiv `$8.71` Control / `$28.21` Treatment via Claude Code OAuth), `cupel-v011-select` differed in official `S` by **`+5.00 pp`** (`86.67%` vs `81.67%` bare Opus 5.5; `4:1` McNemar, `p = 0.3750`), drove `P->P` regressions to **`0.00%`** (vs `3.33%`), and achieved **`36/36 = 100.0%`** conditional resolution whenever cross-tier `PASS_INVARIANT` held (`Δall` was `64.63%` vs `68.76%` prior to the `focusCoveragePct` ranking upgrade; see `[Unreleased]` above for the completed `433`-task Verified evaluation).
- **Audit-remediated Paper v2 & Verified `v0.10.0` artifacts (`paper/`, `bench/swt-bench-verified/`)**: Published full source LaTeX, verified BibTeX, figure generator, and audit-remediated empirical disclosures (exact `StrictKill` vs `CoveredKill` formulas, `v0.10.0` Verified `433/433` official Docker results: `W = 100.0%`, `S = 88.22%`, `Δall = 78.80%`).

## [0.10.0] - 2026-12-11

CLI `@vibernt/cupel` **0.10.0** (public npm with OIDC provenance), Python collector `vibernt-cupel` **0.5.0** (GitHub Releases wheel). Release: [v0.10.0][0.10.0].

### Added
- **Content-hash mutant cache (`.cupel/cache.json` + `--no-cache`)**: SHA-256 keyed cache over `ReuseBasis` fingerprints (source bytes, covering test files, non-measured project files, runtime/env/lockfiles, and `firstCatch` mode). Measured **3.05×** faster on single-file repeat `guard` (`4,799 ms -> 1,572 ms`, `147/166` = `88.6%` cache hit) and **5.00×** faster on identical-tree repeat runs (`5,067 ms -> 1,014 ms`, `166/166` = `100%` hit), with `3/3` negative safety controls catching weakened edits, shared-helper edits, and untouched-source test weakenings (`0` false passes).
- **Stratified per-file & per-fault-class sampling (`src/mutate/sample.mjs`, `vibernt_cupel/mutation_run.py`)**: Balances mutant budgets across files and fault operator classes instead of letting one large file consume the cap. On a skewed 1-large + 3-small PR under budgets `16`/`24`/`40` across 5 seeds, small-file coverage rose from `20%/40%/53.33%` to `100%`, small-file regression catch rose from `13.33%` to `100%` (`7.5×`), and operator diversity rose from `5.0–6.4` to `7.0`.
- **Local `git log` churn prioritization (`src/cli/churn.mjs`)**: Zero-network, zero-dependency local commit-history scorer that prioritizes recently touched and fix-commit hotspot files when budgets are tight (`16.67% -> 66.67%` hotspot share and `0/2 -> 2/2` hotspot regressions caught at budget `6`; graceful `{}` fallback outside Git).
- **Compact pointer-first agent output (`--agent` / `--format agent`, `src/cli/agent.mjs`)**: Deterministic, D5-compliant `<= 300`-token format emitting exact `file:line:col:op | hint | tests` pointers across `report` (`218` tok, `-76.5%` vs JSON), `audit` (`215` tok, `-81.4%` vs JSON / `-89.9%` vs SARIF), `guard` (`237` tok, `-71.5%` vs JSON / `-90.0%` vs SARIF), `check`, and `diff` (`120` tok, `-75.5%` vs JSON).
- **Ruby (`Minitest`) safe cache & reuse (`src/mutate/reuse.mjs`, `ruby/lib/cupel/mutation/run.rb`)**: `ReuseBasis` now hashes `Gemfile.lock`, `BUNDLE_GEMFILE`/`BUNDLE_PATH`/`GEM_HOME`/`GEM_PATH`/`RUBYLIB`, and installed `.gemspec` digests so Ruby fault testing reuses unchanged outcomes via `--reuse` and `.cupel/cache.json` and invalidates immediately on any gem or lockfile change.
- **Cloudflare `workerd` file-scoped V8 breakpoints (`src/collect/node/workerd.mjs`, `src/collect/node/hook.mjs`)**: `WorkerdCoverage` accepts a `shouldInstrument` predicate so non-target Worker scripts avoid breakpoint overhead and stay V8-optimized, alongside verified scratch-mode `.cupel/cache.json` reuse and early-stop.
- **Explicit human opt-in `cupel doctor --check-updates`**: Checks `@vibernt/cupel` latest version on npm with a 3-second timeout and prints the GitHub Releases URL only when explicitly invoked by a human; refused with `--json`/`--agent` and skipped in `CI`. All default commands remain 100% offline with zero network calls.
- **Benchmarks & reproducible harness (`bench/`)**: Added `bench/state-of-ai-tests/` (11/15 public OSS audit: `20,679` tests including `152` skipped, `76.50%` `CoveredKill` vs `80.41%` naive, `+3.92 pp` timeout inflation) and `bench/swt-bench-ab/` (paired 3-tier `N = 90` runnable `SWT-bench Lite` A/B plus full `N = 276` official Docker-graded paired A/B via `eval_docker.py`).

### Fixed
- **Go mutation `go vet` compatibility (`src/mutate-go/runner.mjs`)**: Passed `-vet=off` to `go test -c` / `go test -json` so `go vet`'s `suspect and` analyzer no longer aborts valid `|| -> &&` Go mutants on real OSS repositories.
- **Rust `guard --changed` non-source diff filtering (`src/cli/collect.mjs`)**: Filtered `scope.changed` to measured Rust sources (`Object.hasOwn(input.sources, path)`) so non-source files like `Cargo.lock` in `git diff` no longer abort Rust mutation runs.
- **Ruby Minitest `test_*.rb` file support (`packages/cupel-ruby/lib/cupel/mutation/process.rb`)**: Accepted both `test/**/*_test.rb` and `test/**/test_*.rb` Minitest naming conventions during fault execution.

### Changed
- **All 7 runtimes graduated to Core (0 Preview, 0 Experimental)**: JavaScript/TypeScript (`node:test`, Vitest, Jest), Python (`pytest`), Rust (`Cargo` + `cargo-mutants` / persistent sessions), Go (`go test` + `runtime/coverage`), Ruby (`Minitest`), Dart & Flutter (`dart test` / `flutter test`, Linux & macOS), and Cloudflare `workerd` (`node:test` + Miniflare 5) all ship at Core support with recorded real-repository acceptance and fast-PR cache/diff/guard verification.
- **CLI help footer**: Added 1-line attribution footer (`Cupel v0.10.0 · MIT · Vibernt (https://vibernt.ai/cupel)`).

### Removed
- **Retired experimental Selective PR (`node-readonly-files-v2`)**: Removed the private experimental `pr-producer`, `pr-prepare`, and `pr` CLI commands, `cupel_pr_producer` / `cupel_pr_prepare` / `cupel_pr` MCP tools, `src/pr/`, `pr-result.schema.json`, and `docs/selective-pr.md`. Whole-suite `cupel guard` paired with `.cupel/cache.json` and `cupel diff` replaces it across all 7 Core runtimes without Node 26-only runtime pins or refusal fragility.

## [0.9.2] - 2026-12-08

CLI `@vibernt/cupel` **0.9.2**, Python collector `vibernt-cupel` **0.5.0** (unchanged). Release: [v0.9.2][0.9.2] (tag commit `e22da72`; `vibernt-cupel-0.9.2.tgz` sha256 `2ecc079b29342ad9250535d1c7ff3a33d38ee861cccc61912a6a37772dd7d664`; `vibernt_cupel-0.5.0-py3-none-any.whl` sha256 `8e1fd6b1c36e62ac91694a492906109e5353911c9b547bc79e7b31a902e28fa8`).

### Added
- **Certifying witness / "No Hidden `sorry`" disclosure (`report`, `audit`, `guard`, `diff`, `pr`, SARIF, MCP, JSON schemas)**: Every report, audit, guard, diff, and selective-PR result now emits a deterministic top-level `witness` object recording `killedCriticalMutants`, `killedMutants`, and every explicit unproven assumption (`timeouts`, `noCoverage`, `errors`, `unmeasuredSources`, `skippedTests`, `spawnsInterpreter`, `sampled`, `singleRun`, `partialCatches`, `mutationUnmeasured`, `runtimeChanged`, and PR `invalid`/`unexecutedFiles`/`wholeGuardPass: false`). Surfaced in CLI text output (including `audit` section 7), MCP summaries/paged `cupel_report`, and SARIF (`runs[0].properties.cupelWitness` + D5-compliant `cupel/timeout-mutant` warning).
- **Strict kill-rate breakdown (`strictKillRate`)**: `mutationScore` and PR comparison mutation summaries now report `killed`, `timeouts`, `survived`, `noCoverage`, `errors`, `evaluated`, and `strictKillRate` (`killed / evaluated`) separately from legacy `detected`/`undetected`/`score` fields.

### Changed
- **Documentation site restructure (`docs/`, `docs/site/`, `scripts/site/`)**: Reorganized the 25-page docs site into clear **User guide** and **Extend & contribute** navigation tracks with concise scannable pages, cards, tables, and Fire-token styling.

### Fixed
- **Strict timeout-vs-kill separation (`src/engine/commands.mjs`, `src/cli/diff-check.mjs`)**: Timed-out mutants are never silently counted as `killed` or `caught` in `cupel diff` or score summaries, and guard check G6 (`critical-mutation`) now fails when a baseline `killed` critical mutant degrades to `timeout` at head.
- **Docs Markdown renderer (`scripts/site/markdown.mjs`)**: Balanced nested HTML block tag depth (fixing broken `</div>` rendering inside `.steps`/cards) and rendered Markdown inside `<details>` blocks.

## [0.9.1] - 2026-12-06

CLI `@vibernt/cupel` **0.9.1**, Python collector `vibernt-cupel` **0.5.0** (unchanged). Release: [v0.9.1][0.9.1] (tag commit `7baf0c3`; `vibernt-cupel-0.9.1.tgz` sha256 `facd8d42c9b7fc1060895582d03964e387ca8caa8402dd1d548deeea45994afc`; `vibernt_cupel-0.5.0-py3-none-any.whl` sha256 `efd98893126bf8f3bf44808b1aafccd4d808e6d11a7e92e644aedb21ce884fcb`).

### Added
- **Root `CHANGELOG.md`**: Keep a Changelog history (`0.1.0` through `0.9.1`) with verified release digests and summaries.

### Changed
- **Documentation & repository hygiene**: Consolidated `plans/` down to its core three files (`ARCHITECTURE.md`, `DECISIONS.md`, `HANDOFF.md`), moved kept `s12` and `jest-acceptance` test fixtures under `packages/cupel/test/fixtures/`, synced `NOTICE` across root and packages, and refreshed all 25 documentation pages (`docs/`) and `README.md` for `0.9.0` optimizations and toolchain improvements.

### Fixed
- **Rust LLVM tool discovery (`src/collect/cargo/index.mjs`, `src/cli/doctor.mjs`)**: Automatically resolves `llvm-profdata` and `llvm-cov` matching `rustc`'s LLVM major version from the `rust-objcopy` symlink target directory and keg-only macOS Homebrew LLVM (`llvm@<major>/bin`, `llvm/bin`) in addition to the rustup sysroot and `PATH`.
- **Experimental selective-PR Node 26 runtime support (`src/pr/`, `test/support/node-paths.mjs`)**: Accepts Node `26.7.0+` (requiring baseline and request to match the exact Node 26 runtime version) and resolves canonical Node 26/22 binaries dynamically instead of hardcoding a single Homebrew patch path.
- **Go in-process benchmark stability (`test/collect-go-inprocess.test.mjs`)**: Widened the 100-test benchmark from `runs: 2` to `runs: 5` so subprocess launches reliably outnumber parallel CPU contention jitter under `npm test`.

## [0.9.0] - 2026-12-04

CLI `@vibernt/cupel` **0.9.0**, Python collector `vibernt-cupel` **0.5.0**. Release: [v0.9.0][0.9.0] (CI run `47210008124`, all 6 jobs green; `vibernt-cupel-0.9.0.tgz` sha256 `d95637e71d88de5aefb82b1666ee4fcd18eb0c678ad1db0041ee857bd7ddc3fb`; `vibernt_cupel-0.5.0-py3-none-any.whl` sha256 `57d027855a22835929066bc15d65b4bb7c7e8107c4f0b6f466232d5ea`).

### Added
- **`cupel init`**: read-only single- and multi-language project discovery proposing a minimal, schema-valid `cupel.json` (writes only with `--write`; never overwrites without `--force`).
- **`cupel doctor`**: fast (< 1 s) read-only preflight check of Git, config, runtimes, collectors, mutators, and reuse ignores without running project tests.
- **`cupel diff`**: fast, explicitly scoped inner-loop check on changed lines (`--base` or `--files`) using a saved coverage map to run only covering test files and mutate changed lines only (`wholeGuardPass: false`).
- **SARIF 2.1.0 output (`--format text|json|sarif`)** on `report`, `audit`, `check`, and `guard` for GitHub Code Scanning and IDE Problems panels (deterministic, D5-compliant).
- **Readable surviving mutant descriptions**: deterministic inline code-snippet descriptions across JS/TS and Python, shown in CLI text, JSON, `cupel diff`, and SARIF output.
- **MCP upgrades**: monorepo subpackage `--root` support, non-blocking `ping`/`tools/list`, `_meta.progressToken` → `notifications/progress` streaming, `notifications/cancelled` handling, `runs`/`out`/`noMutation`/`reuse`/`noReuse`/`changed` options, and new `cupel_diff` and `cupel_doctor` tools.

### Changed (Performance & Memory)
- **Warm Vitest 4/5 & Jest 30 mutation worker pools**: persistent IPC workers (`createVitest` + `invalidateFile`; Jest `readConfigs` + per-worker `HasteMap` + `TestRunner` + session `.scratch/` transform cache with mutant-aware `getCacheKey`) — **2.9×–5.0× faster** with 100% parity and automatic cold fallback.
- **Go in-process coverage (`runtime/coverage`)**: Go 1.20+ overlay-injected `TestMain` driver + pure-JS binary `covmeta`/`covcounters` decoding + package parallelism — **3.36×** on conformance fixture and **1.55×–2.09×** on 100–150 test packages (~21× faster marginal per-test execution), with automatic subprocess fallback.
- **Rust streaming LCOV & parallel workers**: `llvm-cov export -format=lcov` constant-memory line streaming (**7.5×** faster on 50k lines, streams inside 64 MB heap) and `max(2, floor(cores / 2))` per-test workers.
- **Pure engine (`src/engine/`)**: linear-time `reviewCandidate()` (**246×** at 1,500 tests) and bucketed/inverted-index `audit.combine()` (**102×** at 4,000 tests), zero-allocation interval/subset helpers, and pre-parsed BigInt rational threshold comparison.
- **Python collector `0.5.0`**: local `sys.monitoring` code-object re-arming (**4.3×**), `O(1)` pytest hooks, per-file AST line cache, continuous work-stealing `ThreadPoolExecutor`, and per-key baseline deduplication.
- **JS mutation & reuse**: persistent NDJSON syntax validity worker (**33×**), continuous work-stealing queues, per-file baseline dedup, compact Jest coverage reduction, streaming `ReuseBasis` hashing (**45×**), and process-tree cleanup on `SIGINT`/`SIGTERM`.

### Fixed
- Jest mutant payloads now pass via scratch file (`CUPEL_JEST_MUTANT_FILE`) rather than environment variables, avoiding OS `E2BIG` / Windows 32 KB limits.
- Go parallel package collection now drains in-flight workers before scratch cleanup on errors so `ENOTEMPTY` cannot mask the underlying test error.
- Windows Vitest warm-worker module invalidation now normalizes slash direction and drive-letter casing, and `Session.close()` synchronously closes warm worker pools before `rmSync`.

## [0.8.0] - 2026-12-02

CLI `@vibernt/cupel` **0.8.0**, Python collector `vibernt-cupel` **0.4.2**. Release: [v0.8.0][0.8.0].

### Added
- **Monorepo package roots (#15)**: `report`, `review`, `audit`, `check`, `guard`, `plan`, and `label` accept `--root` and default to the nearest folder with `cupel.json` up to the git root.
- **`vm` coverage & `scope.unmeasured` (#19)**: code run through `vm` with a relative filename is measured; `scope.unmeasured` lists code no runner can observe as unmeasured rather than uncovered.
- **Reuse invalidation diagnostics & working-folder hygiene (#20)**: reuse logs name changed files and candidate `reuse.ignore` entries; stale `.scratch/cupel-*` folders (> 1 day) are cleaned up and `.scratch/`/`.cupel/` added to `.git/info/exclude`.
- **`runners.pytest.tests` & subprocess reporting (#21)**: narrow pytest suites via glob; report and audit count tests that spawn another interpreter (`coverage.startsInterpreter`).
- **Release wheel asset (#25)**: GitHub releases attach the reproducible Python collector `.whl` beside the npm `.tgz` (`scripts/release-assets.mjs`).

### Fixed
- **Vitest 5 on-disk module cache (#18)**: disabled `fsModuleCache` during Cupel runs and fail fast with one setup error if no fault loads at all.
- **TypeScript `x! / y` lexing (#16)**: non-null assertion before division no longer misparsed as regex literal.
- **`mutate --input` runner selection (#17)**: preserves Vitest/Jest runners instead of falling back to plain Node.
- **`report --input --evidence` (#20)**: explicitly refused instead of silently ignoring `--evidence`.
- **pytest baseline error output (#21)**: includes pytest exit code, tail output, and `TMPDIR`/`XDG_CACHE_HOME` note.
- **Helper-assertion detection (#22)**: "checks nothing" follows one-line arrow helpers and same-file object methods.

## [0.7.0] - 2026-11-30

CLI `@vibernt/cupel` **0.7.0**, Python collector `vibernt-cupel` **0.4.1**. Release: [v0.7.0][0.7.0].

### Added
- **Dart and Flutter bounded preview (D29)**: per-test instrumented coverage in one process, one switched fault build checked by resolved `package:analyzer` 14.x, auto-detected from `pubspec.yaml`, `cupel collect-dart`, Linux and macOS support (refuses on Windows).

## [0.6.0] - 2026-11-29

CLI `@vibernt/cupel` **0.6.0**, Python collector `vibernt-cupel` **0.4.1**. Release: [v0.6.0][0.6.0].

### Added
- **node:test loaders & JSX/TSX**: measures loader-transformed `.ts`/`.jsx`/`.tsx` via inline source maps and verifies fault execution with a run proof; `.d.ts` files excluded from sources; unmeasurable sources listed apart instead of dropped.
- **Cross-platform hosted CI**: green 6-job matrix across Linux, macOS, and Windows (Node 22 and 26), including Python `0.4.1` Windows collection and mutation.

## [0.5.1] - 2026-11-26

CLI `@vibernt/cupel` **0.5.1**, Python collector `vibernt-cupel` **0.4.0**. Release: [v0.5.1][0.5.1].

### Fixed
- Runners sharing the same source files combine their mutant rows accurately (K14, issue #7); hosted CI setup fixes.

## [0.5.0] - 2026-11-25

CLI `@vibernt/cupel` **0.5.0**, Python collector `vibernt-cupel` **0.4.0**. Release: [v0.5.0][0.5.0].

### Added
- **Persistent Rust build sessions (D24–D26)**: `backend: "cupel"` retains its build session in the per-user cache between runs (`cupel clean --rust-sessions`), supports opt-in whole-function `bodyVariants`, and shares one prepared build across CI slices (`mutate --prepare`, `sessionEnvIgnore`).
- **Likely catchers first (D27)**: every runner tries tests that caught a fault previously and matching source test files first.
- **Go & Ruby parity (D28)**: Go switched fault builds (`schemata`), Go covering-only selection + stop-after-two, and Ruby stop-after-two.

## [0.4.0] - 2026-11-23

CLI `@vibernt/cupel` **0.4.0**, Python collector `vibernt-cupel` **0.3.0**. Release: [v0.4.0][0.4.0].

### Added
- **Cupel's own Rust fault runner (`backend: "cupel"`, D21)**: covering targets/tests only, switchable faults in one build with per-target trust, stop after two.
- **CI slicing (`mutate --plan`, `--runner R --shard I/N`, `merge-mutations`, D22)** and per-fault `durationMs`.
- **First-catch guard heads (D23, rule I6)**: `guard` stops head faults at the first catching test.

## [0.3.0] - 2026-11-23

CLI `@vibernt/cupel` **0.3.0**, Python collector `vibernt-cupel` **0.2.0**. Release: [v0.3.0][0.3.0].

### Added
- **Fault result reuse (K15, D20)**: cryptographic basis fingerprint per fault copies unchanged answers from prior inputs (`--reuse`, `--no-reuse`).
- **Early stop & scoping**: Python stops after two catching units; Rust skips uncovered lines, tests only covering workspace packages, and honours `maxMutants`.
- **`guard --out`**, **`guard --base-input … --changed`**, `docs/speed.md`, and `docs/best-practices.md`.

## [0.2.0] - 2026-11-23

CLI `@vibernt/cupel` **0.2.0**, Python collector `vibernt-cupel` **0.1.1**. Release: [v0.2.0][0.2.0].

### Added
- **`cupel audit` & `cupel_audit`** (six-question read-only suite audit, SPEC U1–U7).
- **Portable Rust coverage & cargo-mutants integration (D19)** across OSes.
- **`no-assertion` and `tautology` static findings** for JS/TS, Python, and Rust.
- **Cloudflare Workers (`workerd`) preview (D18)**: breakpoint-rebuilt per-test coverage matching V8 block coverage.
- **Mixed-language support**: `builtInto`, opt-in `crossRunner`, and `guard --allow-runtime-change`.

## [0.1.2] - 2026-10-28

### Fixed
- `cupel check` (rule C3) excludes observed unstable lines when comparing a unit's coverage between base and head.

## [0.1.1] - 2026-10-28

### Added
- **Collect-once CI workflow**: `cupel collect-node` (`--junit`, `--shard I/N`, `--tests`), `cupel merge-inputs`, and `cupel mutate --input`.

## [0.1.0] - 2026-10-27

CLI `@vibernt/cupel` **0.1.0**, Python collector `vibernt-cupel` **0.1.0**. Release: [v0.1.0][0.1.0] (`vibernt-cupel-0.1.0.tgz` sha256 `ed2361a2c0dc6f0c9faaac317ad8cf480906aacd725febcd0d1cde4461ab14a4`; `vibernt_cupel-0.1.0-py3-none-any.whl` sha256 `cf91eeb46dcdbbe1f498ad2ee5292f00b519b3fd8f1ffa994682bb450dbed917`).

### Added
- Initial public MIT source release: pure deterministic `cupel-spec/1` engine, `report`, `review`, `check`, `guard`, `plan`, `label`, `import`, `validate`, `conformance`, local stdio MCP server (`cupel mcp`), core `node:test`, Vitest, Jest 30.2.0, and Python/pytest runners, and bounded Go/Ruby/Rust previews.

[0.11.1]: https://github.com/Vibernt/cupel/releases/tag/v0.11.1
[0.11.0]: https://github.com/Vibernt/cupel/releases/tag/v0.11.0
[0.10.0]: https://github.com/Vibernt/cupel/releases/tag/v0.10.0
[0.9.2]: https://github.com/Vibernt/cupel/releases/tag/v0.9.2
[0.9.1]: https://github.com/Vibernt/cupel/releases/tag/v0.9.1
[0.9.0]: https://github.com/Vibernt/cupel/releases/tag/v0.9.0
[0.8.0]: https://github.com/Vibernt/cupel/releases/tag/v0.8.0
[0.7.0]: https://github.com/Vibernt/cupel/releases/tag/v0.7.0
[0.6.0]: https://github.com/Vibernt/cupel/releases/tag/v0.6.0
[0.5.1]: https://github.com/Vibernt/cupel/releases/tag/v0.5.1
[0.5.0]: https://github.com/Vibernt/cupel/releases/tag/v0.5.0
[0.4.0]: https://github.com/Vibernt/cupel/releases/tag/v0.4.0
[0.3.0]: https://github.com/Vibernt/cupel/releases/tag/v0.3.0
[0.2.0]: https://github.com/Vibernt/cupel/releases/tag/v0.2.0
[0.1.2]: https://github.com/Vibernt/cupel/releases/tag/v0.1.2
[0.1.1]: https://github.com/Vibernt/cupel/releases/tag/v0.1.1
[0.1.0]: https://github.com/Vibernt/cupel/releases/tag/v0.1.0
