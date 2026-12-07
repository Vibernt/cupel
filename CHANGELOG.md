# Changelog

All notable changes to Cupel (`@vibernt/cupel` CLI/engine and `vibernt-cupel` Python collector) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Release digests and verification evidence are recorded per tag on GitHub Releases and summarized below.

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
