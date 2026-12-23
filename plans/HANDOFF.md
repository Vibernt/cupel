# Handoff: where Cupel stands and how to resume

Updated 2026-12-23. Read this first when picking the work up again; then
`AGENTS.md` (rules), `plans/DECISIONS.md` (why), `plans/ARCHITECTURE.md` (structure),
the [support matrix](../docs/support.md) (contract), and [CHANGELOG.md](../CHANGELOG.md) (release history & asset digests).

## Current state

- **Version:** npm package `@vibernt/cupel` **0.11.1** prepared locally (prior published npm release: `0.11.0` via OIDC Trusted Publishing at tag `v0.11.0` / commit `9f9358a`), Python collector `vibernt-cupel` **0.5.0** (GitHub Releases wheel).
- **`main`:** `@vibernt/cupel` `0.11.1` adds optional fast TypeScript mutant pre-filtering (`--typecheck off|auto|oj|tsgo|tsc`, `"typecheck"` / `"mutation": { "typecheck" }` in `cupel.json`, preferring `oj typecheck` > `tsgo --noEmit` > `tsc --noEmit --incremental false`, clean baseline guard, non-viable pruning without inflating `StrictKill`/`CoveredKill`, and `cupel doctor` TS accelerator reporting), plus commit `48d4a3f` (brace globs, variadic `--tests`, `scripts.test` discovery, workspace Vitest/Jest, optional pytest in doctor). Local unpushed commits ahead of `origin/main` hold `0.11.1` ready for Owner GO (`npm publish` + git tag `v0.11.1`).
- **npm & PyPI status:** `@vibernt/cupel` is published cleanly on npm (`v0.10.0` and `v0.11.0` via `.github/workflows/release-npm.yml` OIDC Trusted Publishing); `vibernt-cupel` (`0.5.0`) remains a GitHub Releases wheel (`Private :: Do Not Upload` on PyPI). Any new tag/push/email/Zenodo release requires explicit Owner approval.
- **Spec:** `cupel-spec/1`, 116 conformance cases (`node spec/conformance/build.mjs` regenerates them).
- **Hosted CI** passes on Linux, macOS and Windows with Node 22 and 26; Dart and Flutter run on Linux and macOS and refuse on Windows.

## What each version added

| Version | Highlights | Record |
| --- | --- | --- |
| 0.2.0 | `cupel audit` (six questions, rules U1–U7, MCP `cupel_audit`); Rust coverage on any OS; Rust fault testing through cargo-mutants (D19); `no-assertion` and `tautology` findings for Rust, JS/TS and Python; per-test coverage and fault testing of Worker code in workerd (D18, spike S30); `builtInto` and opt-in `crossRunner` for mixed-language repositories; `guard --allow-runtime-change` | [CHANGELOG](../CHANGELOG.md#020---2026-11-23) |
| 0.3.0 | Reuse of earlier fault results with a fingerprint per fault (K15, D20); pytest stops once two units caught a fault; Rust skips lines no test runs, tests only the packages that run the code, honours `maxMutants`; `guard --out`, `guard --base-input … --changed`; `docs/speed.md`, `docs/best-practices.md` | [CHANGELOG](../CHANGELOG.md#030---2026-11-23) |
| 0.4.0 | Cupel's own Rust fault runner `backend: "cupel"` (D21): only covering test targets and tests, ordered by the input, stop after two, switchable faults in one build with per-target trust; CI slices `mutate --plan`, `--runner R --shard I/N`, `merge-mutations` (D22); guard heads stop at the first catch (D23, rule I6); `durationMs` per fault | [CHANGELOG](../CHANGELOG.md#040---2026-11-23) |
| 0.5.0 | Rust build sessions in the per-user cache with reuse of unmutated passes (D24); opt-in whole-function variants and verify mode (D25); `mutate --prepare` CI slices, `sessionEnvIgnore` (D26); likely catchers first in every runner (D27); Go covering-only selection, stop after two and a switched build; Ruby stop after two (D28); Python collector 0.4.0 | [CHANGELOG](../CHANGELOG.md#050---2026-11-25) |
| 0.5.1 | Runners sharing a source combine their mutant rows (issue 7, K14); hosted CI setup fixes | [CHANGELOG](../CHANGELOG.md#051---2026-11-26) |
| 0.6.0 | node:test measures JSX and TypeScript a project loader runs (source maps) and tests their faults through the loader with a run proof; `.ts` faults under a loader no longer falsely caught; sources a runner cannot measure listed apart and counted in reports; `.d.ts` files are not sources (issue 9, K1, K2, K6, K14, R3); hosted CI green on Linux, macOS and Windows; Python collector 0.4.1 | [CHANGELOG](../CHANGELOG.md#060---2026-11-29) |
| 0.7.0 | Dart and Flutter runner, bounded preview (D29): coverage by instrumenting a scratch copy, per test in one process; fault testing in one switched build checked by resolved analysis, covering tests only, parallel workers; detected from `pubspec.yaml`; `cupel collect-dart` | [CHANGELOG](../CHANGELOG.md#070---2026-11-30) |
| 0.8.0 | Fixes for issues 15–22: Vitest 5's on-disk module cache no longer hides every fault; a monorepo package is the project (`--root`, nearest `cupel.json`); code run through `vm` with a filename is measured and `scope.unmeasured` lists what no runner sees; reuse names the changed files; stale `.scratch/cupel-*` folders are removed and `.scratch/`/`.cupel/` kept out of git status; pytest honours `tests`; `x! / y` lexes; `mutate --input` keeps Vitest/Jest | [CHANGELOG](../CHANGELOG.md#080---2026-12-02) |
| 0.9.0 | End-to-end execution speed, memory and daily workflow release: linear-time engine audit/review (102×–246× at 1.5k–4k tests), Python `sys.monitoring` local code-object re-arming (4.3×), streaming reuse hashing (45×), persistent JS syntax validity worker (33×), continuous work-stealing mutation queues, warm Vitest 4/5 and Jest 30 worker pools with mutant-aware transform caching (2.9×–5.0×), Go in-process `runtime/coverage` collection (1.55×–2.09×, ~21× marginal per test), Rust streaming LCOV exports (7.5×) with parallel workers; daily CLI/MCP tools: `cupel init`, `cupel doctor`, fast changed-lines `cupel diff` (`wholeGuardPass: false`), SARIF 2.1.0 output (`--format sarif`), readable surviving-mutant descriptions, and MCP progress/cancellation/`cupel_diff`/`cupel_doctor`; Python collector 0.5.0 | [CHANGELOG](../CHANGELOG.md#090---2026-12-04) |
| 0.9.1 | Toolchain compatibility and docs patch: Homebrew/sysroot Rust LLVM auto-discovery (`llvmCandidateDirs`), experimental selective-PR Node 26.7.0+ dynamic binary resolution, Go in-process benchmark contention margin (`runs: 5`), root `CHANGELOG.md`, `plans/` stripped to three core files, and full 25-page docs refresh; Python collector unchanged at 0.5.0 | [CHANGELOG](../CHANGELOG.md#091---2026-12-06) |
| 0.9.2 | Strict mutant timeout-vs-kill separation (`strictKillRate`, G6 `killed -> timeout` failure, `cupel diff` timeout separation), certifying `witness` / "No Hidden `sorry`" disclosure across CLI/PR/SARIF (`cupel/timeout-mutant` + `cupelWitness`)/MCP/schemas, and 25-page docs site restructure with nested HTML renderer fix; Python collector unchanged at 0.5.0 | [CHANGELOG](../CHANGELOG.md#092---2026-12-08) |
| README | Rewritten for 0.4.0; diagrams are code (Fire components) rendered by `scripts/render-readme-art.mjs` | [docs/assets/README.md](../docs/assets/README.md) |

## Decisions to know (details in DECISIONS.md)

- **D18** Loopback to workerd's inspector is the one network use, for Worker coverage.
- **D19** Rust fault testing imports cargo-mutants by default; Cupel never downloads it.
- **D20** Reuse only on an unchanged fingerprint; `guard`, `check` and `mutate` reuse only a file named with `--reuse`
  (an in-tree `.cupel/input.json` could come from the change under review).
- **D21** `backend: "cupel"` runs cargo-mutants' faults itself; cargo-mutants stays the default.
- **D22** Slices: Cupel plans, runs one and merges; CI starts machines. Default rule: one machine while the estimate
  fits 10 minutes, else ⌈time ÷ (target − startup)⌉ slices per runner, at most 20.
- **D24–D28** (0.5.0) Rust sessions in the user cache, reuse only when nothing changed; variants opt-in with
  verify mode; prepared CI slices; likely catchers first from inputs only; Go switched build and Go/Ruby stop rules.
- **D29** (0.7.0) Dart and Flutter: one `dart` runner, instrumented coverage, analyzer 14.x helper, one switched
  build; POSIX-only; Dart counts as compiled for reuse.
- **D23** Guard's head stops at the first catch; such input (`mutation.catches: "first"`) is refused everywhere
  except as guard's head (I6).
- Throughout: Cupel never changes or deletes the assessed project's tests or code and never advises deleting a test.

## Where the code is

| Area | Files |
| --- | --- |
| Engine (pure, no I/O) | `packages/cupel/src/engine/` (`audit.mjs`, `commands.mjs`, `integrity.mjs`, `index.mjs` for I6) |
| JS mutation, plans and slices | `packages/cupel/src/mutate/index.mjs` (`planOrSlice`, `STOP_AFTER_FILES`), `reuse.mjs` (K15) |
| Rust | `packages/cupel/src/mutate-cargo/`: `run.mjs` (cargo-mutants, plan, slices), `fast.mjs` (backend cupel), `schemata.mjs` (switchable faults), `import.mjs` (`attributeOutcomes`, shared credit) |
| Python | `packages/cupel-py/src/vibernt_cupel/mutation_run.py`, `mutant.py` (early stop, plan, `only`, `durationMs`) |
| CLI | `packages/cupel/src/cli/`: `collect.mjs` (mutate/confirm wrappers, reuse, runner parts), `main.mjs`, `collection-commands.mjs` (`mutate`, `merge-mutations`), `shard.mjs` (rule, assignment, merge) |
| workerd | `packages/cupel/src/collect/node/workerd.mjs`, `workerd-ranges.mjs` |
| Dart and Flutter | `packages/cupel/dart/cupel_dart_helper.dart` (analyzer helper: probes, fault sites, checks), `src/collect/dart/` (toolchain, instrument, run, scratch copy), `src/mutate-dart/` (render, switched build, fault runs) |

## How to test

- Quick: `node scripts/check.mjs`, then the test files you touched (`node --test packages/cupel/test/<file>.test.mjs`).
- Full: `npm run verify` (`check`, Node suite across `packages/cupel/test`, `scripts`, `bench`, plus `test:py` and `test:ruby`). Live Rust and workerd tests run when these are set:
  `CUPEL_CARGO_MUTANTS` (a cargo-mutants binary), `CUPEL_TEST_MINIFLARE` (a `package.json` with Miniflare installed),
  `CUPEL_TEST_NODE26` (a Node 26.7.0+ binary, defaulting to the host Homebrew Node 26), and `llvm-tools-preview` installed in `rustup`.
- Go 1.27.1 (go.dev archive, checked against its published SHA-256) and Ruby 4.0.7 (built from the ruby-lang.org
  tarball, which bundles Minitest 6.0.0) can live under `.scratch/tools/` (ignored by git); put their `bin` first on
  `PATH` with `CUPEL_REQUIRE_NATIVE_MUTATION=1` to run the live Go and Ruby tests instead of skipping them.

- Dart 3.14.1 and Flutter 3.50.1 (dart.dev and flutter.dev archives, checked against their published SHA-256) can
  live under `.scratch/tools/`; set `CUPEL_DART` and `CUPEL_FLUTTER` to them and `CUPEL_REQUIRE_DART=1` to run the
  Dart tests instead of skipping. Their fixtures resolve with `pub get --offline`, so fetch each fixture's locked
  packages once (`dart pub get` in a copy of `spec/conformance/adapters/dart`, `flutter pub get` for `flutter`).

## How to release (owner approval each time)

1. Bump `packages/cupel/package.json` and, if Python changed, `packages/cupel-py/pyproject.toml`; update the version in
   `README.md`, `docs/install.md` (tarball and wheel names), `docs/private-use.md`, `docs/support.md`, `CONTRIBUTING.md`,
   and the expectations in `packages/cupel/test/release-support.test.mjs`, `scripts/package-smoke.test.mjs` and
   `scripts/package-metadata.test.mjs`.
2. Update [CHANGELOG.md](../CHANGELOG.md) (what is new, verification evidence, asset SHA-256 digests, not verified) and add the owner's
   approval paragraph to `plans/DECISIONS.md`.
3. Merge to `main`, tag `vX.Y.Z` on the merge commit, then run
   `node scripts/release-assets.mjs vX.Y.Z --python <python with setuptools 80.9.0>`: it builds the npm tarball and
   the Python collector's wheel twice from `git archive vX.Y.Z`, refuses if the bytes differ, and prints both sha256.
   Install each offline (`npm install --offline`, `pip install --no-index`) and run `--version` / `--help`.
4. `gh release create vX.Y.Z <tarball> <wheel> --verify-tag` with notes stating both SHA-256 values, which collector
   version goes with this CLI version, and what is verified (issue 25: CI images pin release files by digest).

Keep private projects' names, paths and findings out of this public repository; describe them generically.

## Open items

- Go fault testing, the restricted Rust backend and the experimental Node PR profile on Windows (POSIX-only; they
  refuse there), and the Dart and Flutter runner (it refuses there). Everything else runs in the hosted CI on Linux,
  macOS and Windows from 0.6.0.
- A timed cargo-mutants run on the same input as the 0.4.0 Rust measurements (the 3-hour figure is an estimate).
- Slices on a real CI system; sharing one switched Rust build between slices (each slice builds its own today).
- Worker code bundled or compiled from TypeScript: map through source maps (now reported as not measured);
  tests running inside workerd (`@cloudflare/vitest-pool-workers`) are not supported.
- `crossRunner` end to end on a real project.
- In the switched Rust build, a faster switch check (time-budget tests currently fall back to per-fault builds) and
  regrouping operator faults rendered exactly (they get their own build today).
- Real-repository acceptance as a recorded gate for Rust and workerd.
- Dart and Flutter (phases 1–7 shipped in `0.7.0`, bounded preview; see [docs/dart.md](../docs/dart.md)):
  - **Design & real-repo evidence:** `cupel_dart_helper.dart` uses resolved `package:analyzer` 14.x from the project or Flutter SDK (`flutter_tools`); coverage instruments a scratch copy (`.scratch/cupel-dart/`), installs root `setUp`/`tearDown` first in each test file's `main`, suppresses analytics (`--suppress-analytics`), skips type-narrowing (`is`, `== null`, narrowing bools), logging calls, and identity arithmetic (`x * 1`), runs switched faults in parallel with lazy per-file baselines, and refuses on Windows (`flutter.bat` cmd.exe quoting breaks test-name patterns). Validated on `petitparser/dart-petitparser` (`0b798c8`: 18 files, 1,890 tests, 200/298 faults in 4 min 11 s, 92% score) and `wger-project/flutter` (`6fc0158`: 197 files, 2,200 tests, 58/128 faults in 15 min at ~10 s/process).
  - **Open (phase 8 & deferred):** batched faults per test process with verify mode (Flutter costs ~10 s per process; lazy top-level finals require care), pub workspaces (`resolution: workspace`), `integration_test` and web tests, golden-test brittleness tagging, and analyzer majors other than 14.
- ~~npm~~ (`@vibernt/cupel` `0.11.0` published on npm via OIDC Trusted Publishing) and PyPI publication: not approved (any new release/tag/PyPI upload requires explicit Owner approval).
