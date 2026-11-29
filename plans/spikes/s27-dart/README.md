# S27: Dart and Flutter collector prototype (2026-11-29)

A prototype external collector (`collector.mjs`, about 230 lines of Node, no dependencies) runs `dart test` or
`flutter test` and writes `cupel-spec/1` input. Cupel 0.6.0 (the released tarball, unmodified) runs it through
`runners.dart.collector`. Nothing in the Cupel repository changed. This Mac: Dart 3.9.2, Flutter 3.35.5,
package:test 1.26.2, package:coverage 1.14.1. Everything resolved offline from the pub cache; nothing was downloaded.

## What works

| Check | Result |
| --- | --- |
| Dart sample (`sample/`): 7 tests in groups, a loop of 3 rows, `setUpAll`, a tag, a skip, a failure | `cupel validate` passes; `cupel report --no-mutation`: `7 tests, 5 units, coverage 80% (12/15)`; the failing and skipped tests are flagged |
| Ids and units (SPEC K10) | `test/calc_test.dart::clamp > keeps -5 in range`; the three loop rows share unit `…::clamp > keeps $x in range`, read from the source as written |
| Tags | `adds` carries `critical` (from `tags: ['critical']`) |
| Setup (K3) | `Config.load()` called in a file-level `setUpAll` goes to `coverage.setup`, not to the test that uses it |
| Per-test coverage | each test owns only the lines it ran (for example `adds` → line 2; `shouts` → 18-20) |
| Guard | removing one assertion in a copy: `coverage-lines lost lib/calc.dart:18-20`, `coverage-ratio 80% -> 60%`, `critical-coverage` and `critical-downgraded` fail, exit 1 |
| Flutter sample (`flutter_sample/`): a `testWidgets` tap test and a plain test | valid input; runtime `flutter 3.35.5+dart.3.9.2`; the widget test's id comes from `root_url` (the JSON reporter names flutter_test's helper as `url`) |

How it collects:
1. One plain run of all test files gives the inventory and statuses, from the JSON reporter.
2. One run per tier tag (`--tags critical|standard|minor`), because the reporter does not report tags.
3. A probe per test file. It is a generated file that calls the file's `main()` and adds one empty test, so file-level `setUpAll` and `main`'s own code run while none of the file's tests do. That coverage is `setup`.
4. Each test runs alone, `--runs` times, with an anchored `--name '^…$'`. The executed set must equal the requested test, or the collector refuses. Lines the file's setup reaches are left out of the test's own lines.

## Problems found (in order of importance)

1. **The Dart VM's coverage does not cover every line of code.**
   - It reports only lines that hold a coverage position (a call, an operator, a function entry).
   - In `lib/calc.dart`, 5 of 17 statement lines never appear, not even as missed: `return lo;`, `return hi;`, `return x;`, `var total = 0;` and `return total;`. All three `clamp` branches ran.
   - Branch coverage (`package:coverage -b`) does not fix it.
   - The position-level report from the VM service (`getSourceReport` with token positions, `probe/report.mjs`) shows that an `if` block was entered (its `{` token), but has nothing for code after an `if` that returns early.
   - Consequences:
     - coverage percentages use the VM's smaller line set, not SPEC K1's "any code character" rule;
     - a future fault on a missing line would find no covering test and be reported as `no-coverage` when it is tested.
   - **Fix for a real adapter:** instrument the source in a scratch copy, as `go test -cover` does. Use the `analyzer` package to insert one probe per statement and collect the hits. That gives exact lines and real counts.
2. **Hit values are positions, not execution counts.** Line 2 (`add`) shows 2 because it has two positions; `clamp` ran three times and shows 1. So setup cannot be subtracted by counts. The prototype separates it with the probe run instead. That is safe for Cupel: a fault on a setup line runs every test in that file.
3. **The VM reports only libraries some test loaded.** A `lib/` file no test imports is listed as `unmeasured` with a reason, not as 0% (as Cupel 0.6.0 does for JSX that no test loads). Instrumentation (1) would give its lines.
4. **Cost.** Every test is its own process:
   - Dart: about 1 s per process (11 processes, 11.3 s, for 7 tests).
   - Flutter: about 3.6 s per process (7 processes, 25 s, for 2 tests); 5.8 s of a full run was start-up.

   The three tag runs could be replaced by reading `tags:` from the source with the analyzer. A large Flutter app would need sharding (Cupel already has `--shard`), or file granularity as an explicit, weaker mode.
5. **Two tests with the same full name** cannot be selected alone with `--name`, so the collector refuses. Ids still get ` #2`.
6. **Generated files** (`.g.dart`, `.freezed.dart`, `.mocks.dart`, `.gr.dart`, `.config.dart`) are left out of scope. Faults in annotated classes would not reach generated code unless `build_runner` ran again.

## Not built (what a real Dart or Flutter release still needs)

- **Fault testing:** a native module in Cupel.
  - Fault sites from `analyzer`, run with the project's own SDK, the way the Go module uses Go's parser.
  - Faults in a scratch copy, or one switched build (Dart has no `-overlay`).
  - Run only the covering tests with `--name`, stop after two catches, reuse results by basis.
- Brittleness and shapes, `--recheck` beyond "every unit already ran alone", shards, Windows.
- Flutter `integration_test` on a device and Flutter web tests in Chrome: outside VM coverage, the same as browser tests elsewhere.
- Golden (pixel) tests: should be marked as weak, text-pin-like evidence.
- Acceptance on a real repository.

## Files

- `collector.mjs`: the prototype collector.
- `probe/report.mjs`: the VM service position-report probe.
- `sample/`, `flutter_sample/`: the fixtures; `sample/cupel.json` wires the collector.
- Run it: `cd sample && dart pub get --offline && node <cupel 0.6.0>/bin/cupel.mjs report --config cupel.json --no-mutation --runs 1`.
