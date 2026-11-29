# Plan: Dart and Flutter (2026-11-29)

Owner request: can Cupel work with Flutter and Dart code bases? A prototype answered yes, with limits
([S27](spikes/s27-dart/README.md)); the owner then asked for a plan. This plan adds one runner, `dart`, which runs
`dart test` for Dart packages and `flutter test` for Flutter packages. It covers coverage collection, fault testing,
docs, CI and acceptance. Target tier: **bounded preview**, like Go and Ruby (see [support](../docs/support.md)).

## Status (2026-11-29): phases 1 to 5 and 7 built, phase 6 in the 0.7.0 release candidate; D29 recorded

The owner asked to update the toolchains to the latest stable releases and to build it ("implement anyway"), then
try it on public repositories. Decisions taken by default, as recommended below: the real Dart parser (analyzer),
one `dart` runner with Flutter detected, toolchains pinned to the latest stable (Dart 3.14.1, Flutter 3.50.1 with
Dart 3.14.0, downloaded with checksums into `.scratch/tools`), bounded preview. What changed from the design below
while building it:

- **Line rule in the helper, not a JavaScript lexer.** The helper assigns every code token to the innermost probe
  region and marks the lines holding its non-whitespace characters, so phase 1 merged into phase 2.
- **Runtime identity:** `{ name: "dart", version: "3.14.1" }`, or `"3.14.0+flutter.3.50.1"` for Flutter, so one
  runtime name drives mutation while guard (G1) still never compares toolchains.
- **No separate wrapper file:** the hooks are installed by one call inserted first in each test file's own `main`
  (a wrapper would change the suite path and lose `@Tags`); only the suite's own `main` installs, since a test file
  may call another test file's `main` (found on PetitParser).
- **Faults on type-narrowing code are not made.** Switching or negating an `is` test or a null comparison breaks
  the promotion later code relies on; the switched build would not compile (found on PetitParser).
- **Analysis errors are traced to sites** by marker-tracked spans, and a source whose switched build has an error no
  fault explains falls back alone to individual builds.
- **Faults run in parallel** in the switched build: the switch is read at run time (`--dart-define` for Flutter, the
  environment for Dart), which took PetitParser from 71 to 200 faults in the same five minutes, with identical
  answers on the 71 both runs had.
- **Analytics off:** every `dart` / `flutter` call gets `--suppress-analytics` (and `--no-version-check`).
- **Baselines are lazy:** each test file's switches-off baseline runs the first time a fault needs it (on wger,
  baselining every covering file first used the whole budget).
- **Not made:** faults on logging calls, swaps with an identity operand (`x * 1`), `negate-cond` where `cmp-flip`
  or `remove-not` already covers the condition, and faults on a local `bool` that may carry a narrowing.
- **Phase 6 (0.7.0 candidate):** hosted CI installs Dart and Flutter on Linux and macOS, with fixture lockfiles
  pinning package:test 1.33.0 and analyzer 14.7.0; the installed-package smoke runs the Dart fixture. **Windows
  refuses:** `flutter.bat` needs cmd.exe, whose quoting breaks fault runs' test-name patterns. **Reuse:** Dart counts
  as compiled (constants fold across files), so every Dart source is in the basis.
- **Not done:** pub workspaces, Windows, brittleness and shapes, golden tests marked apart, phase 8 (batched faults
  in one process).

Results: [plans/results/2026-11-29-dart-real-repos.md](results/2026-11-29-dart-real-repos.md). Docs: [docs/dart.md](../docs/dart.md).

## What the prototype established

- An external collector with no Cupel change already gives valid input. On the Dart fixture, `cupel report` ran and
  `cupel guard` caught a removed assertion (lost lines, ratio 80% to 60%, a downgraded unit). On the Flutter fixture,
  a `testWidgets` test collected correctly.
- The JSON reporter (`--reporter json`) gives everything needed to list and select tests:
  - groups, full names and file/line/column;
  - for helper-declared tests (`testWidgets`), `root_url` / `root_line`;
  - statuses, skips and times.
  Anchored `--name '^…$'` selects one test exactly; the collector checks that.
- **The Dart VM's coverage is not good enough for SPEC K1.** It reports only lines holding a coverage position:
  - 5 of 17 statement lines in the fixture never appear, although they ran;
  - its per-line values count positions, not executions;
  - it reports only libraries a test loaded.
  Branch coverage and the VM service's token-level report narrow the gap but do not close it (code after an `if`
  that returns early stays unknown). **So the collector instruments the source itself**, as `go test -cover` does.
- `package:test` projects already depend on `analyzer` (through `test_core`); Flutter projects do not, but the Flutter
  SDK's own tools resolve it (`<flutter>/packages/flutter_tools/.dart_tool/package_config.json`). A Dart helper can
  therefore parse with the real Dart parser without any download.
- Cost on this Mac (Dart 3.9.2, Flutter 3.35.5): `dart test` about 1 s per process, `flutter test` about 3.6 s
  (5.8 s of start-up in a full run). One process per test does not scale for Flutter, so the design below runs one
  process per test file.

## Design

### Runner and detection

- Runner name `dart`. It is detected when `pubspec.yaml` exists and `test/` holds `*_test.dart` files.
- Flutter mode is chosen when the pubspec depends on `flutter: sdk: flutter`; `runners.dart.flutter` overrides it.
- Command `cupel collect-dart --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE]`, wired in
  `cli/collect.mjs`, `runner-discovery.mjs`, `runner-capabilities.mjs` and `merge-runners.mjs` like Go.
- `runtime`: `{ name: "dart", version: "<Dart SDK>" }`, or `{ name: "flutter", version: "<Flutter>+dart.<Dart SDK>" }`,
  so guard (G1) and reuse (K15) never mix toolchains.
- Scope:
  - default `lib/**` and `bin/**`;
  - generated files left out (`*.g.dart`, `*.freezed.dart`, `*.mocks.dart`, `*.gr.dart`, `*.config.dart`, and
    files whose first line says `GENERATED CODE`);
  - `integration_test/` and `test_driver/` are never test files in this release.

### The helper (`src/mutate-dart/helper/`)

- A Dart program shipped in the package, like Go's `ast-helper`. It runs on the project's own SDK with a package
  config that resolves `analyzer`, in this order:
  1. the project's `.dart_tool/package_config.json`;
  2. the Flutter SDK's `flutter_tools` package config.
  It refuses, naming the cause, if neither resolves an `analyzer` within its supported major versions.
  It never runs `pub get` and never downloads.
- One call per run returns JSON for every in-scope file:
  - **blocks:** statement spans with nesting, for instrumentation;
  - **coverable lines** under K1;
  - **tests:** test, group, `testWidgets` and `testGoldens`-style definitions with the title as written, literal
    `tags:` and `@Tags([...])`;
  - **fault sites;**
  - **const contexts and other spans where no code may be inserted.**
- A file it cannot parse is listed `unmeasured` with the parser's message (as for JSX in 0.6.0).

### Coverage by instrumentation (K1, K3, K4, K13)

- **Where:** in a scratch copy under `.scratch/cupel-dart/` that keeps `.dart_tool/package_config.json` and
  excludes `build/`.
- **What is inserted:**
  - one probe per basic block, `__cupel.h(<file>, <block>);`, on the block's first line, so no line moves;
  - `=>` bodies and field initializers wrapped as `__cupel.m(<file>, <block>, expr)`, a generic identity function;
  - nothing in const contexts. Those lines are coverable only through their enclosing block.
  - One import of `package:<pkg>/__cupel_cov.dart` is added on the first directive's line. A `part` file uses its
    library's import.
- **Line rule:** like the Go collector. A line is coverable when it holds a code character (Dart lexer in
  `lang/dart/lexer.mjs`: `//`, `///`, nested `/* */`, strings with `${}` interpolation, raw strings), and it is
  covered when a block that touches it ran.
- **Per-test attribution in one process per file:**
  - a generated wrapper per test file declares a root `setUp` that clears the hit set and a root `tearDown` that
    writes it, then calls the file's `main()`. The root `setUp` runs first and the root `tearDown` last, so
    `beforeEach`/`afterEach` work goes to the test (K3);
  - hits outside any test (`main`'s body, `setUpAll`, `tearDownAll`) go to `setup`;
  - records are matched to tests by the JSON reporter's order and names, and a count mismatch refuses the file.
- **`--recheck`:** runs a unit alone with `--name '^…$'` and lists it in `rechecked`.
- **`--runs N`:** repeats, filling `unstable` (K13).
- **Gate:** every line the VM reports as hit must be covered by instrumentation, on every fixture. Instrumentation
  may add lines the VM misses, never drop one.

### Flutter

- `flutter test --reporter json`, with the same wrapper (it imports `flutter_test`).
- Widget tests run in `flutter_tester`, so the instrumentation works there.
- Golden tests (`matchesGoldenFile`) are listed with a brittleness note (pixel pins, platform-dependent); they are
  never counted as strong catches without a decision on how.
- Refused, with a reason:
  - `--platform chrome`;
  - `integration_test` on a device;
  - tests that need a connected device.

### Fault testing (K5 to K7, K15)

- **Fault sites** come from the helper, using the operators the JS runner uses where Dart has them: arithmetic,
  relational and boundary, logical, `!`, return values, removed calls of `void` functions, `??`, and constant
  boundaries. Each fault carries a stable id (`source:line:col:operator:hash`).
- **Switched build:** in the scratch copy, every site is rendered as
  `(__cupel.f == N ? mutant : original)`, or as a guarded statement. `__cupel.f` reads `CUPEL_FAULT` once.
  - Per test file, the switched build is trusted only when it compiles and its covering tests, with the switch
    unset, give exactly the baseline result (as Go, D28).
  - A site whose switched form does not type-check, or a file that fails the check, goes to individual builds:
    one scratch rewrite per fault.
  - A fault is "build-invalid" only when the unmutated build compiles and the compiler's error points at the
    mutated span.
- **Running a fault:**
  - only the covering tests, with exact names, file by file;
  - catch-history order (D27), stopping after two catching files (one for a first-catch guard head);
  - a kill needs a reported failure of a test that passed at baseline;
  - timeouts kill the process tree;
  - survivors run twice more (K7).
- **Reuse (K15):**
  - the basis adds `pubspec.lock`, `.dart_tool/package_config.json`, and the Dart and Flutter versions;
  - the environment adds `DART_VM_OPTIONS`, `FLUTTER_ROOT` and `PUB_CACHE`.
  - Dart is not treated as a compiled language for "every source counts", because faults run in the JIT; the
    decision is recorded in DECISIONS with the reason.
- **Later, optional:** batch several faults in one process (one group per fault, the switch set in `setUpAll`), with
  a verify mode comparing every batched answer with its own process, as `CUPEL_GO_VERIFY_SWITCHED`. It stays off by
  default, because lazy top-level finals keep the first fault's value.

### Spec and schema changes

- **SPEC K1:** a Dart line rule paragraph.
- **SPEC K2:** Dart scope and generated files.
- **SPEC K6:** faults are served through a scratch copy with switches, never written to the project (as for
  workerd).
- **SPEC K15:** the Dart basis and environment entries.
- **Brittleness:** golden tests. Either an existing kind fits, or a new kind is added to the input schema; decide in
  phase 5.
- **Not changed:** the schema `runtime` and `runner` fields need no change. New conformance fixture
  `spec/conformance/adapters/dart/` (from S27's sample) with `expected.json`.

## Phases

| Phase | Work | Gate |
| --- | --- | --- |
| 0 | Owner decisions below; pin the Dart and Flutter versions; record D29 | Decisions in DECISIONS.md |
| 1 | `lang/dart/lexer.mjs` and the K1 line rule; adapter fixture with hand-checked `expected.json` | Lexer tests on comments, nested comments, strings, interpolation, raw strings |
| 2 | Helper: analyzer resolution and refusal, blocks, tests and titles, tags, const contexts | Helper output for both fixtures checked by hand; refusal tests (no analyzer, unsupported version, parse error) |
| 3 | `collect-dart` with instrumentation, per-file wrapper, setup, `--recheck`, `--runs`, sharding as for `collect-node` | Fixture `expected.json` matches; the VM-never-contradicted gate; time per file measured |
| 4 | Flutter mode; golden note; refusals for web and device tests | Flutter fixture matches; a `testWidgets` id and unit come from the caller |
| 5 | Fault testing: sites, switched build, switches-off check, individual fallback, run, order, stop rule, confirm, reuse | Every switched answer equals its individual build on both fixtures (verify mode); a deliberately weak test leaves a known fault surviving; a fault-free rerun reuses every row |
| 6 | Docs (`docs/dart.md`, support row, install), hosted CI (Dart and Flutter on Linux, macOS and Windows, versions pinned), package smoke on the installed tarball | CI green on all six jobs |
| 7 | Acceptance on real repositories: one pure Dart package and one Flutter app, chosen by the owner, on copies (never the originals) | Results recorded in `plans/results/`, with what was not verified |
| 8 | Optional: batched faults with verify mode; file-granularity mode for very large Flutter suites | Only if phase 7 timings call for it |

- **Order:** 1, 2 and 6's docs skeleton can run in parallel (different files). 3 needs 1 and 2; 4 and 5 need 3.
- **This Mac:** one heavy run at a time.
- **Review:** each phase gets an independent review round, with findings fixed by a test that fails first.

## Decisions for the owner

1. **Parser.** Recommended: the real Dart parser (`analyzer`), resolved from the project or the Flutter SDK, never
   downloaded. The alternative, a Dart parser written in JavaScript, avoids the dependency but is large and would
   lag the language.
2. **Toolchain versions.** This Mac has Dart 3.9.2 and Flutter 3.35.5 (Homebrew, about a year old). Cupel pins exact
   versions (Go 1.27.1, Ruby 4.0.7), so either pin these, or download the current stable Dart and Flutter. A
   download needs your OK and about 2 to 3 GB of disk, and free disk is short today.
3. **One runner** (`dart`, Flutter detected) rather than two (`dart` and `flutter`). Recommended: one.
4. **Real repositories** for phase 7.
5. **Tier:** bounded preview at first; core only after real-repository acceptance.

## Risks

- **Instrumentation changing behaviour:**
  - inserted calls can change type inference (`m(expr)` is generic, but inference contexts differ);
  - stack traces keep lines but gain frames;
  - tests that read their own source or stack frames could change.
  Mitigation: the switches-off check compares the instrumented baseline with a plain run's statuses before anything
  is scored.
- **`analyzer` version spread:** the helper uses a small AST surface and is tested on the oldest and newest supported
  majors; otherwise it refuses.
- **Lazy top-level and static finals:** a fault in an initializer runs only if that test process initializes it.
  Each process starts fresh, so this matters only for the optional batching.
- **Flutter cost:** start-up of several seconds per process. One process per test file and per fault-file pair; slices
  (D22) for large apps.
- **Plugins and platform channels:** widget tests that call native plugins without mocks fail at baseline already, and
  are listed as failing, not scored.
- **Disk:** a Flutter scratch copy can be large. The copy skips `build/`, `.dart_tool/` except `package_config.json`,
  and platform folders (`ios/`, `android/`, `macos/`, `windows/`, `linux/`, `web/`), which tests under `flutter_tester`
  do not read; the copy is deleted after each run.

## Evidence so far

[S27](spikes/s27-dart/README.md): the prototype collector, both fixtures, the VM service probe and the measurements
quoted above. Nothing from S27 ships; phase 3 replaces its VM-based coverage with instrumentation.
