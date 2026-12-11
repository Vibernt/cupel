# Dart & Flutter

<p class="lead">Core runner for Dart 3.14.1 and Flutter 3.50.1 on macOS and Linux: per-test instrumented coverage in one process, resolved single-build fault testing, and SHA-256 cache reuse.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core</span>
  <span class="badge">Dart 3.14.1 · Flutter 3.50.1</span>
  <span class="badge">package:analyzer 14.x</span>
  <span class="badge">Linux · macOS (refuses Windows)</span>
</div>

**Core**, within the [support matrix](support.md): one runner (`dart`) handles both plain Dart (`dart test`, `package:test` **1.33.0**) and Flutter (`flutter test`, detected when `pubspec.yaml` depends on `flutter: sdk: flutter`), with full `cupel guard`, `.cupel/cache.json` reuse, and `cupel diff`. Real-repository runs on PetitParser (pure Dart) and wger (Flutter) are recorded alongside hosted CI on Linux and macOS. Design status and open work live in [HANDOFF.md](../plans/HANDOFF.md#open-items).

## Quick start

Prepare dependencies offline first (`dart pub get` or `flutter pub get`; Cupel never downloads packages). Every invocation passes `--suppress-analytics` (and `--no-version-check` for Flutter):

```sh
cupel report                                                # auto-detected from pubspec.yaml + test/**/*_test.dart
cupel collect-dart --root . --runs 2 --out .cupel/input.json
```

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `CUPEL_DART` / `CUPEL_FLUTTER` | `dart` / `flutter` on `PATH` | Explicit SDK executables. |
| `CUPEL_DART_CONCURRENCY` | half the CPU cores | Parallel test suites during collection. |
| `CUPEL_DART_FAULT_WORKERS` | half cores (Dart) / quarter cores (Flutter) | Parallel fault processes during mutation. |

## Coverage by instrumentation

Because the Dart VM's built-in coverage omits non-call statements (`return lo;`, `var total = 0;`) and counts positions rather than runs, Cupel instruments a **scratch copy** of your package under `.scratch/` (deleted after the run; your project is never modified):

- **Resolved AST probes:** `dart/cupel_dart_helper.dart` parses with `package:analyzer` **14.x** from `.dart_tool/package_config.json` or Flutter SDK tools (other analyzer majors are refused). Inserts same-line probes per block, statement, branch, expression body, initializer, and switch arm (never in `const` code, annotations, defaults, or patterns), preserving original line numbers.
- **Line rule:** a line is coverable when a probe owns a code character on it (checked on PetitParser: 0 of 2,715 VM-hit lines missed). Declarations without statements (bodyless constructors, `@override`, uninitialized fields) are not coverable.
- **Single-process per-test boundaries:** injects root `setUp`/`tearDown` hooks into each suite's `main()` so file-level hooks (`setUpAll`/`tearDownAll`) land in `coverage.setup` and per-test execution lands in `coverage.byTest`. Runs all files in one `dart test` / `flutter test` process.
- **IDs, tags & Flutter:** IDs are `test/x_test.dart::group > test` (loop rows share a source-title unit). Tags read literal `tags:` and `@Tags([...])`. `--recheck UNIT` isolates one unit; `--runs N` records `coverage.unstable`; `Process.run('dart'|'flutter', …)` sets `spawnsInterpreter`. For Flutter, `testWidgets` uses caller `root_url`, copies platform folders (`android/`, `ios/`, …), and runs golden tests normally.

## Fault testing

- **Typed operators:** `cmp-flip`, `boundary`, `arith` (`*`/`~/` on `int`), `logical`, `bool-literal`, `negate-cond`, `remove-not`, `return-value`, and `remove-call` (excluding `Never` and logging calls like `print`/`debugPrint`/`_logger.info`). Skips type-narrowing checks (`is`, `== null`, narrowing locals) and duplicate `negate-cond` where `cmp-flip`/`remove-not` applies.
- **One switched build:** rewrites faults into `(__cupel_f.on(N) ? (faulty) : (original))` in a scratch copy and validates with resolved analysis (faults with own errors are compile-invalid; unexplained file errors fall back to per-fault builds). Switched via `CUPEL_FAULT` env (Dart) or `--dart-define` (Flutter, per-worker scratch copy).
- **Fast selection & reuse:** runs only passed covering tests file by file—prior catchers first, then `foo_test.dart`, then most covering tests—stopping after two catching files (one on `guard` heads; all for targeted units). Survivors rerun twice (K7). K15 reuse treats Dart as compiled (`pubspec.lock`, `package_config.json`, all `.dart` sources, `DART_VM_OPTIONS`, `FLUTTER_ROOT`, `PUB_CACHE`).
- **Time budget tip:** `dart test` takes ~1 s/process (~4 min for 200 faults on PetitParser), while `flutter test` takes ~10 s/process (wger app). For Flutter apps, raise `mutation.maxSeconds`, narrow `tiers.critical`, or use `--changed`.

## Not supported in this release

| Unsupported area | Details |
| --- | --- |
| **Windows** | Runner refuses on Windows (`flutter.bat` through `cmd.exe` breaks test-name pattern quoting). Hosted CI runs Dart/Flutter on Linux and macOS. |
| **Pub workspaces & web/device tests** | `resolution: workspace`, `integration_test/`, `flutter test --platform chrome`, and Dart web tests are unsupported (VM only). |
| **Code generation & const code** | `*.g.dart`, `*.freezed.dart`, `*.mocks.dart`, and `GENERATED CODE` files are excluded; no `build_runner` execution; no faults in `const` code or initializer lists. |
| **Config `scope` & titles** | `scope` narrows faults, not the collector's `lib/`/`bin/` coverage denominator; test titles containing literal ` > ` are unsupported. |
| **Analyzer majors ≠ 14** | Only `package:analyzer` 14.x is admitted. |

## Evidence

Fixtures in `spec/conformance/adapters/dart` and `spec/conformance/adapters/flutter` verified by `packages/cupel/test/collect-dart.test.mjs` (`CUPEL_REQUIRE_DART=1`). Real-repository runs ([v0.7.0](https://github.com/Vibernt/cupel/releases/tag/v0.7.0) / [CHANGELOG.md](../CHANGELOG.md#070---2026-11-30)):
- **`petitparser/dart-petitparser`** (`0b798c8`, 18 files, 1,890 tests): ~10 s collection, 200/298 faults in 4 min 11 s (92% score).
- **`wger-project/flutter`** (`6fc0158`, 197 files, 2,200 tests): 4 min collection, 58/128 faults in 15 min (~10 s/process).
