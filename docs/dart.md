# Dart and Flutter

**Bounded preview**, within the [support matrix](support.md): Dart **3.14.1** (`dart test`, package:test
**1.33.0**) and Flutter **3.50.1** with its Dart 3.14.0 (`flutter test`), on macOS and Linux (it refuses on Windows). One runner, `dart`, covers both:
a package whose `pubspec.yaml` depends on `flutter: sdk: flutter` runs `flutter test`, any other runs `dart test`.
Design and status notes live in [HANDOFF.md](../plans/HANDOFF.md#open-items).

```sh
cupel report            # detected from pubspec.yaml and test/**/*_test.dart
cupel collect-dart --root . --runs 2 --out .cupel/input.json
```

`CUPEL_DART` and `CUPEL_FLUTTER` name the executables (default `dart` and `flutter` on PATH). Cupel never runs
`pub get` and never downloads: run `dart pub get` / `flutter pub get` first. Every `dart` and `flutter` call gets
`--suppress-analytics` (and `--no-version-check` for Flutter), so a run makes no network call of its own and changes
none of your saved settings.

## Coverage by instrumentation

The Dart VM's own coverage does not meet SPEC K1: it reports only lines that hold a call or an operator, so lines
such as `return lo;` or `var total = 0;` never appear, and its per-line numbers count positions, not runs (Dart spike
S27). Cupel therefore instruments a **scratch copy** of the package (under
`.scratch/`, deleted after the run; the project is never written):

- one probe per block (after `{`), per statement in a block (before it), per lone branch (wrapped as
  `{probe; statement}`), and per expression body, top-level or field initializer and switch-expression arm
  (as `(probe ? (e) : throw 0)`, which keeps `e`'s type and allows a `void` `e`);
- nothing in constant code (const constructors and their classes, enums, `const` collections, annotations, default
  values, patterns), which cannot run a call;
- every insertion stays on its line, so line numbers in the copy are the project's.

The probes come from Cupel's Dart helper (`dart/cupel_dart_helper.dart` in the package), which parses with the real
Dart parser, `package:analyzer` **14.x**, from the project's `.dart_tool/package_config.json` (plain Dart packages
get it through `test_core`) or the Flutter SDK's own tools. Another analyzer major is refused, naming what was found.

**Line rule.** A line is coverable when a probe owns a code character on it (string text counts, comments and
whitespace do not), and covered when such a probe ran. A block's braces belong to the block, so a `}` is covered when
its block was entered. Declarations that run no statement (a field without initializer, an `@override` line, a
constructor without a body) are not coverable. Checked on PetitParser: every line the VM reports as hit is covered
here (0 of 2,715 missed); the VM's other 616 hit lines are such declarations.

**Per test, in one process.** `install()` is inserted first in each test file's `main`: a root `setUp` that moves
what ran since the last test to setup, and a root `tearDown` that writes what the test, its `setUp` and its
`tearDown` ran (K3). What runs outside any test (`main` itself, `setUpAll`, `tearDownAll`) is that file's `setup`.
All test files run in one `dart test` / `flutter test` process (half the cores, or `CUPEL_DART_CONCURRENCY`). A file
that calls another test file's `main` inside a group (PetitParser does) keeps its own hooks: only the suite's own
`main` installs them, and those tests belong to the suite that runs them.

**Ids and units (K10).** `test/x_test.dart::group > test`. Tests from one definition (a loop) share a unit titled as
written in source (`clamp > keeps $x in range`). Tags come from literal `tags:` on the test and its groups and from
`@Tags([...])`. `--recheck UNIT` runs that unit's tests alone and lists it in `rechecked`. `--runs N` repeats the run
and reports `unstable` lines (K13). A test that starts `dart` or `flutter` (`Process.run('dart', ...)`) is marked
`spawnsInterpreter`.

**Flutter.** Widget tests run in `flutter_tester`; `testWidgets` reports flutter_test's helper as its location, so
the caller's location (`root_url`) is used. Platform folders (`android/`, `ios/`, ...) are copied, since tests may read them. Golden tests
run like other tests: their pixel comparisons are platform-dependent pins, not marked apart in this release.

## Fault testing

- **Faults** are typed on the resolved program, with the JavaScript runner's operators where Dart has them:
  `cmp-flip`, `boundary` and `arith` only on numbers (and `*` / `~/` for ints, since `/` makes a double),
  `logical`, `bool-literal`, `negate-cond`, `remove-not`, `return-value` (a bool's negation, a number's zero, an empty
  string) and `remove-call` (a call statement whose type is not `Never`; never a logging call such as `print`,
  `debugPrint` or `_logger.info`, which no test should pin). Faults on code that narrows a type (an `is` test,
  `== null`, or a local `bool` that may carry one, as in `final ok = x is T; if (!ok) return;`) are not made: changing
  or switching it breaks the narrowing the following code relies on. A condition that already gets `cmp-flip` or
  `remove-not` gets no `negate-cond`, which would behave the same.
- **One switched build.** In a scratch copy every fault becomes `(__cupel_f.on(N) ? (faulty) : (original))`; the
  helper's resolved analysis checks it, and a fault whose own text holds an error is compile-invalid. A source with an
  error no fault explains gives each of its faults their own build. Each test file's baseline runs once, with every
  switch off, the first time a fault needs it; a test that passed when collected and fails there credits no catch.
- **Running a fault:** only the passed tests whose coverage holds its line (a setup line selects the whole file), file
  by file: last run's catchers first, then `foo_test.dart` for `foo.dart`, then most covering tests. It stops after
  two catching files (one for a first-catch guard head; never for a targeted unit). A kill needs a reported failure of
  a test that passed unmutated (`assertion` for a failed expectation, `panic` for an exception); survivors run twice
  more (K7). Faults of the switched build run side by side (half the cores for Dart, a quarter for Flutter, or
  `CUPEL_DART_FAULT_WORKERS`); the switch is read at run time (Dart: the environment of `dart test`; Flutter:
  `--dart-define`); Flutter workers each get their own scratch copy, since `flutter test` writes build files into the
  project.
- **Cost.** Each fault is one test process per covering file. `dart test` takes about 1 s per process here, so
  PetitParser runs Cupel's default 200 faults in about 4 minutes; `flutter test` takes about 10 s per process on the
  wger app, so a Flutter app fits far fewer faults in the default 300 s: raise `mutation.maxSeconds`, narrow the
  critical paths, or use `--changed`. Running several faults in one process is not built yet.
- Reuse (K15) works as for other runners: `pubspec.lock` and `.dart_tool/package_config.json` are project files in
  the basis. Dart counts as compiled, as Go and Rust do: constant code runs no probe and is folded into the code that
  uses it, so every Dart source is in the basis and any `.dart` edit answers its faults afresh. `DART_VM_OPTIONS`,
  `FLUTTER_ROOT` and `PUB_CACHE` are part of the environment basis.

## Not supported in this release

- Pub workspaces (`resolution: workspace`, such as flutter/samples): the package config sits at the workspace root.
- `integration_test/` on a device, `flutter test --platform chrome`, and Dart web tests: only the VM.
- Code generation: generated files (`*.g.dart`, `*.freezed.dart`, `*.mocks.dart`, files marked `GENERATED CODE`) are
  not sources, and Cupel does not run `build_runner`; commit generated files or generate them before running.
- Faults in constant code, in a constructor's initializer list, or in code that narrows a type.
- Config `scope` narrows the faults, not the coverage figure: the collector runs as a command and lists every source
  under `lib/` and `bin/` (wger's generated `lib/l10n/generated` counts in its coverage).
- A test title that itself holds ` > `: a fault run selects tests by full name, which joins titles with spaces.
- Windows: the runner refuses. On Windows `flutter` is a `.bat` that runs only through cmd.exe, whose quoting breaks
  the test-name patterns fault runs pass, so faults would read as survived. The hosted CI runs the Dart and Flutter
  tests and the installed-package smoke on Linux and macOS.
- Analyzer majors other than 14.

## Evidence

The fixtures in `spec/conformance/adapters/dart` and `spec/conformance/adapters/flutter` and
`packages/cupel/test/collect-dart.test.mjs` (they skip without a toolchain, or fail with `CUPEL_REQUIRE_DART=1`).
Real repositories ([0.7.0](https://github.com/Vibernt/cupel/releases/tag/v0.7.0) / [changelog](../CHANGELOG.md#070---2026-11-30)):
`petitparser/dart-petitparser` (`0b798c8`, 18 files, 1,890 tests: ~10 s collection, 200/298 faults run in 4 min 11 s with 92% score) and `wger-project/flutter` (`6fc0158`, 197 files, 2,200 tests: 4 min collection, 58/128 faults run in 15 min at ~10 s/process).
