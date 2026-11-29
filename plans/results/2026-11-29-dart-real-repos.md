# Dart and Flutter on real repositories (2026-11-29)

The owner asked to update to the latest toolchains, build Dart and Flutter support anyway, and try it on public
repositories: a regular Dart code base and a Flutter mobile app. Machine: macOS, Apple silicon, 10 cores, 16 GB.
Toolchains (downloaded with their published SHA-256): Dart **3.14.1**, Flutter **3.50.1** (Dart 3.14.0).
Cupel: branch `dart-runner` on top of 0.6.0.

| Repository | Commit | Kind | Tests |
| --- | --- | --- | --- |
| [petitparser/dart-petitparser](https://github.com/petitparser/dart-petitparser) | `0b798c8` (2026-11-25) | pure Dart library, package:test 1.33 | 18 files, 1,890 tests |
| [wger-project/flutter](https://github.com/wger-project/flutter) | `6fc0158` (2026-11-26) | Flutter mobile app (Android, iOS), generated code committed | 197 files, 2,200 tests |

Both were cloned shallow into `.scratch/repos`, resolved with `pub get`, and never edited; Cupel worked in scratch
copies. wger's tests ran with `TZ=Europe/Berlin`, as its CI does.

## Collection

| | PetitParser | wger |
| --- | --- | --- |
| Time (one run) | ~10 s | 4 min (2 test processes at a time) |
| Tests | 1,890, all passed | 2,200, all passed (also all passed in a plain `flutter test`) |
| Coverage | 88.35% (3,428 / 3,880) | 39.99% (25,014 / 62,540); about 82% without `lib/l10n/generated`, which wger's CI also leaves out |
| Test results under instrumentation | all as in a plain run | all 2,200 as in a plain `flutter test` |
| Lines the VM reports hit that Cupel misses | 0 of 2,715 | 1 of 18,965 (a constant field initializer), then fixed (below) |
| VM-hit lines Cupel does not count as code | 616 (annotations, const constructors) | 1,684 (the same kinds) |

## Fault testing

**PetitParser** (critical: `lib/src/parser/repeater/**`, `lib/src/parser/predicate/**`; defaults: at most 200
faults, a 300 s budget):

| Build | Result |
| --- | --- |
| One build per fault (before the switched build worked) | 46 faults in 300 s |
| Switched build, one fault at a time | 71 faults in 300 s: 62 caught, 6 survived, 3 timed out |
| Switched build, faults in parallel (5) | 200 faults in 4 min 11 s: 171 caught, 22 survived, 7 timed out; identical answers on the 71 faults both runs had |
| Final, with every fix below (no equivalent or duplicate faults) | 298 sites, 200 run: 177 caught, 16 survived, 7 timed out, score 92%; `cupel report` 4 min 41 s including collection |

Survivors found, for example: `count < max` -> `count <= max` in `separated.dart` and `limiter < 0` -> `limiter <= 0`
in `greedy.dart` are noticed by no test.

**wger** (critical: `lib/features/nutrition/models/**`, path words off; 60 faults, 900 s budget, 2 workers):
128 sites, 0 compile-invalid, 58 run in 15 min: 31 caught, 16 survived, 11 not covered. Each `flutter test` process
takes about 10 s here (about 1 s for `dart test`), so a Flutter app fits far fewer faults in Cupel's default 300 s:
the first default run of 535 sites answered 6, since every covering test file was baselined first; baselines now run
lazily, per worker. Survivors found, for example: in `nutritional_goals.dart` the percentage formulas
(`100 * protein! * ENERGY_PROTEIN` -> `/`) and the per-unit values (`energy! / v` -> `*`) are checked by no test;
in `nutritional_plan.dart` a matching condition (`&&` -> `||`) is not noticed; in `auth_card.dart` (an earlier run)
`_authMode == AuthMode.register` -> `!=` survives.

## Problems found on these repositories, and fixed

- **A test file calling another test file's `main`** (PetitParser's `parser_combinator_test.dart` runs the whole
  sequence suite in a group): the hooks were installed twice and records went to the wrong file. Now only the suite's
  own `main` installs them, and those tests belong to the suite that runs them.
- **Faults on type-narrowing code** (`if (x is Failure) return x;`): switching the condition broke promotion and the
  switched build did not compile, so every fault fell back to its own build. Such faults are not made now.
- **Analysis error offsets** were read without the inserted import, so errors could not be traced to their fault.
- **A failing `setUpAll`** is reported as a visible test, `<group> (setUpAll)`; it is setup now. It failed because the
  scratch copy left out `android/`, which a wger test reads: platform folders are copied now.
- **Language version:** the helper parsed with the newest Dart language version, which rejects `final` on parameters;
  wger declares 3.10. The helper now parses with the package's own language version.
- **Non-tier tags** (wger's `golden`) were passed on as Cupel tags and rejected by the report; only `critical`,
  `standard` and `minor` are kept.
- **A constant field initializer** (`static bool x = SOME_CONST;`) was probed, which made it lazy: a test that wrote
  the field first left the line uncovered although the VM counts it. Plain literal and name initializers get no probe.

- **A local bool carrying a narrowing** (`final canRetry = ... && request is http.Request; if (!canRetry) return;`):
  the `remove-not` fault broke it. Faults on a local `bool` are treated as narrowing too.
- **Logging calls:** removing `_logger.info(...)` "survived"; log calls are not faults now, as `console.*` in JS.
- **Equivalent arithmetic:** `energy * 1` -> `energy / 1`; swaps with an identity operand are not made.
- **Baselines ate the budget** on wger (above); they run when a fault first needs the file.

An independent review of the code found ten more problems (faults pulled in to replace compile-invalid ones were never
built and read as survived; a deadline cut recorded as a timeout; a `#!` script tag or first-import metadata broke the
inserted import; duplicate equivalent faults; parallel Flutter runs sharing one project folder; `~/` on doubles;
JavaScript `$&` in fault templates; skipped-while-running and retried tests; a stale switched build after the last
round). All are fixed, with tests where a fixture can show them.

## Cupel's own tests

`packages/cupel/test/collect-dart.test.mjs`: 10 pass with Dart 3.14.1 and Flutter 3.50.1 (`CUPEL_REQUIRE_DART=1`);
with this Mac's older Homebrew Dart 3.9.2 (analyzer 7) the five toolchain tests skip. The CLI, runner-selection,
multi-runner, release-support, metadata and site tests show no failure that `main` does not have on this machine
(the failures on both are missing local toolchains and Vitest modules). The full suite and hosted CI were not run.

## Not verified

- Linux and Windows; hosted CI does not install Dart or Flutter yet.
- Pub workspaces (flutter/samples is one), `integration_test`, web tests, `build_runner` projects without committed
  output.
- Other analyzer majors, older Dart and Flutter releases.
- Fault testing of a whole large Flutter app at defaults: Flutter's per-process cost needs batching (plan phase 8).
