# CLI reference

The [support matrix](support.md) defines **JS/TS/Python core full guard**,
**bounded Go/Ruby/Rust/Dart preview**, and **experimental selective PR**
commands outside the supported first release. Exact runtime limits and pending
acceptance gates apply equally to source and installed entry points.

```
cupel <command> [options]
```

Cupel's shipped runtime makes no network calls and does not substitute mutant
bytes into your original test/source files. Collection executes project tests
and configured preparation commands, which retain their own side effects. It writes
reports and temporary data; `report` saves `.cupel/input.json` unless `--out`
selects another path. Every command that scores tests runs the same pure engine,
so `--json` prints exactly the engine's report (`spec/schemas/report.schema.json`).

## Commands

| Command | Does |
|---|---|
| `cupel report [--input <file>] [--evidence] [--no-mutation] [--runs N] [--out <file>] [--format text\|json\|sarif]` | Scores every test and gives advice. Without `--input` it collects the suite, runs mutation per config, and writes the input to `.cupel/input.json` (or `--out`). `--evidence` also re-checks and targets units needing more evidence |
| `cupel review [--input <file>] [--units <id-or-file> ...] [--limit N] [--assertions <file>] [--json]` | Builds a deterministic evidence pack for an agent to inspect before changing tests. Without `--input`, collects like `report`. Default limit 50; repeat `--units` to select units, rows or test files |
| `cupel audit [--input FILE] [--limit N] [--format text\|json\|sarif] [--json]` | One read-only report across six questions (SPEC 11b): possibly wrong tests, tests that catch no faults (or only through crashes), code that runs with faults unnoticed (with readable code-snippet descriptions), tests of the same thing (across languages too), tests to combine (in a file or across files), coverage with unmeasured sources apart, and where time goes. Exits 0 unless input or collection fails |
| `cupel diff [--base <ref> \| --files <file>...] [--input <file>] [--runs N] [--no-mutation] [--max-mutants N] [--reuse <file> \| --no-reuse] [--json]` | Fast, explicitly scoped inner-loop check on changed lines while editing. Uses a saved coverage map (default `.cupel/input.json`) to run only covering test files and mutates only changed lines with first-catch stopping. Always reports `wholeGuardPass: false`; run `cupel guard` before merging |
| `cupel check <test ids or files…> [--base <ref> \| --base-input <file>] [--input <file>] [--format text\|json\|sarif]` | Reviews evidence for a new or changed test. A file argument expands to the units of the tests in that file. With a base, also reports tests that got weaker |
| `cupel guard --base <ref> [--approvals <file>] [--format text\|json\|sarif]` | Fails if coverage or critical mutation fell between the base and the working tree. `--base-input <file>` and `--head-input <file>` replace either side with a saved input |
| `cupel plan [--changed <ref> \| --changed-lines <file>] [--input <file>]` | Priority order for a run: critical first, then tests affected by the change, then the rest |
| `cupel label [--input <file>]` | Shows each unit's tier and why. Exits 1 on an unknown tag |
| `cupel init [--root <dir>] [--write] [--force] [--json]` | Scans the project without running tests and proposes (or writes with `--write`) a minimal, schema-valid `cupel.json` for all detected runners, critical paths and `mutation.reuse.ignore` |
| `cupel doctor [--root <dir>] [--config <file>] [--json]` | Fast read-only health check of project config, runtimes, collectors, mutators and reuse hints without running project tests |
| `cupel clean --rust-sessions` | Removes the persistent Rust build sessions in the per-user cache (`--project`: only this project's; sessions in use are left) |
| `cupel import <file…> [--format cupel\|junit] [--out <file>]` | Writes a valid input to standard output or `--out` |
| `cupel validate <file>` | Checks an input, report or config against the spec schemas |
| `cupel conformance --adapter "<command>" [--fixtures <dir>]` | Runs an adapter in each fixture of `spec/conformance/adapters/` and matches its output against `expected.json` |
| `cupel collect-go --root DIR [--runs N] [--recheck UNIT…] [--out FILE] [-- packages…]` | Collects [Go](go.md) tests into `cupel-spec/1` input; default package pattern `./...` |
| `cupel collect-dart --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE]` | Collects [Dart and Flutter](dart.md) tests (`dart test`, or `flutter test` for a Flutter package) into `cupel-spec/1` input by instrumenting a scratch copy; Linux and macOS (refuses on Windows) |
| `cupel collect-cargo --root DIR [--runs N] [--recheck UNIT…] [--out FILE] [-- cargo test args]` | Collects [Rust](rust.md) tests with isolated LLVM coverage |
| `cupel collect-node [--root DIR] [--out FILE] [--junit FILE] [--runs N] [--shard I/N \| --tests FILE ...] [-- <node test flags>...]` | Runs node:test as the CI test step and writes complete collection input; default one run |
| `cupel merge-inputs <shard.json...> --out FILE [--json]` | Validates and merges all disjoint shards of one suite |
| `cupel mutate --input FILE --out FILE [--base-input FILE] [--changed REF] [--root DIR] [--runner NAME] [--shard I/N] [--cache-dir DIR]` | Runs configured mutation on a fresh precollected working-tree input; with `--base-input`, re-runs survivors that base detected (K7). `--runner` limits it to one runner; `--shard I/N` runs slice I of the plan's N slices ([slicing](speed.md#slicing-across-ci-machines)) |
| `cupel mutate --input FILE --runner NAME --prepare [--cache-dir DIR] [--json]` | For a Rust runner with `mutants.backend: "cupel"`, prepares the persistent build session for the whole fault plan without running a fault or writing mutation output. Prints the session path and id; JSON is `{ sessionDir, sessionId, cacheDir }` |
| `cupel mutate --input FILE --plan [--out FILE] [--runner NAME] [--cores N] [--startup-seconds S] [--target-minutes M] [--max-shards N] [--json]` | Plans fault testing without running it: faults per runner, an estimate and the suggested number of slices |
| `cupel merge-mutations --input FILE --out FILE <part.json...>` | Joins slices and whole runs of the same collected input into one input; refuses mismatched, missing or doubled slices |

`cupel mcp [--root <dir>]` starts the [local MCP server](mcp.md) over stdio.

## Options

Common to every command:

| Option | Meaning |
|---|---|
| `--root <dir>` | The project to assess (`report`, `review`, `audit`, `diff`, `check`, `guard`, `plan`, `label`, `init`, `doctor`, `mutate`). Default: the nearest folder from the working directory up to the git root that holds a `cupel.json`, else the git root. A package of a monorepo is assessed in place this way: its runner, `node_modules` and TypeScript come from it, while changed lines and `guard --base` are read from the enclosing repository |
| `--config <file>` | The config. Default: `cupel.json` at the project root, or none (the defaults) when it is absent |
| `--json` | Print the engine report unchanged, as JSON |
| `--quiet`, `-q` | No progress messages on standard error |
| `--help`, `-h` | Help for the command |

Per command:

| Option | Commands | Meaning |
|---|---|---|
| `--input <file>` | report, review, audit, diff, check, plan, label | Read the input instead of collecting (`diff` uses it as the coverage map to select covering test files, defaulting to `.cupel/input.json`). `report --input`, `review --input` and `audit --input` replay a saved input as is: no collection, no mutation, no second pass |
| `--out <file>` | report, review, audit, check, guard, plan, label, import | Where to write the collected (or imported) input. `report`, `review` and `audit` write `.cupel/input.json` by default; the others write it only when asked |
| `--runs N` | report, review, audit, diff, check, guard, plan, label | Collection repeats, for durations. Default 2 (`diff` defaults to 1) |
| `--no-mutation` | report, review, audit, diff, check, guard | Skip mutation and the optional evidence pass |
| `--format text\|json\|sarif` | report, audit, check, guard | Output format (default `text`; `--json` is shorthand for `--format json`). `sarif` writes deterministic SARIF 2.1.0 for GitHub Code Scanning and IDE Problems panels |
| `--files <file>...`, `--max-mutants N` | diff | Explicitly name source files to check instead of git diff (`--files`, repeatable); cap faults planted on changed lines (`--max-mutants`) |
| `--write`, `--force` | init | Write the proposed `cupel.json` (`--write`); overwrite an existing `cupel.json` (`--force`, requires `--write`) |
| `--units <id-or-file>`, `--limit N` | review | Select candidates and cap the pack after sorting; default cap 50 |
| `--assertions <file>` | review | Read an S10b sidecar. With `--input`, Cupel also reads `<input>.assertions.json` when present. A supplied or present sidecar with a mismatched identity is an error |
| `--evidence` | report | Re-check units with `no-unique-coverage-unverified` and run targeted mutation; needs collection and mutation, so it is refused with `--input` |
| `--base <ref>` | check, guard | Collect the base from a git ref |
| `--base-input <file>`, `--head-input <file>` | check, guard | Saved inputs for either side (`check` also takes the head as `--input`) |
| `--approvals <file>` | guard | A JSON list of `{ "action": "remove" \| "downgrade", "id", "by" }`, or an object with that list as `approvals` |
| `--changed <ref>` | plan, guard, mutate | Changed lines from `git diff --unified=0 <ref>`. For guard, only with `--base-input` (with `--base`, the base ref gives them) |
| `--first-catch` | mutate | Stop each fault at its first catching test; the result (`mutation.catches: "first"`) is accepted only as guard's head (I6). `guard` does this for its own head unless config `guard.firstCatch` is false |
| `--prepare` | mutate | Prepare one persistent `backend: "cupel"` Rust session for every slice of the selected runner. Refused with `--shard`, `session: false`, a non-Cupel backend, or without `--runner`; it runs no fault and writes no mutation input |
| `--cache-dir <dir>` | mutate | Use this absolute cache folder, as `CUPEL_CACHE_DIR` would. A folder inside the assessed project is refused |
| `--reuse <file>` | report, review, audit, diff, check, guard, mutate | Copy fault results from this earlier input when nothing they depend on changed ([K15](../spec/SPEC.md), [reuse](speed.md#reuse-earlier-results)). Default for `report`, `review`, `audit`, `diff`: `.cupel/input.json` when present. A missing file means every fault runs |
| `--no-reuse` | report, review, audit, diff, check, guard, mutate | Run every fault |
| `--changed-lines <file>` | plan | Changed lines as JSON: `{ "path": "line set" }`, `""` for a whole file |
| `--generated-at <text>` | report, review, check, guard, plan, label | Copied into the report as `generatedAt`. Cupel never reads the clock for a report |
| `--format cupel\|junit` | import | Default `cupel` |
| `--runtime-name <n>`, `--runtime-version <v>` | import | The runtime recorded by a JUnit import (default `unknown`) |
| `--adapter "<command>"`, `--fixtures <dir>` | conformance | The adapter command (run through the shell), and the fixtures directory |

## Exit codes

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | A guardrail or check failed (`check`, `guard`, `label` on unknown tags, `validate` on an invalid file, `conformance` on a mismatch) |
| 2 | Usage error or invalid input |
| 3 | Environment: a runtime mismatch, a collector or git failure, `collector not available`, a failed `prepare`. The reason is one line on standard error |

## How the commands collect

### Collect once in CI

`collect-node` supports node:test only. It resolves the configured `runners.node.tests` suite, runs the selected files with the coverage hook, and streams the ordinary `spec` reporter. `--junit FILE` writes JUnit from the first run. Its default output is `.cupel/input.json` under the project root. `--runs` defaults to 1 here; `report` and `guard` still default to 2. Each selected file must finish with a node:test per-file summary, and each non-skipped leaf must have hook coverage. A zero-test file's synthetic pass is not counted as a test; Node 22.23.3 and 26.7.0 both produced a per-file summary under the Cupel hook.

`--shard I/N` sorts all configured test files by code-point order and assigns the zero-based file at position `k` to shard `(k mod N)+1`. Empty shards are valid. Repeated `--tests FILE` arguments collect a named subset; duplicates collapse, non-suite files are refused, and `--tests` cannot be combined with `--shard`. Check, plan, label and mutate accept subsets. Guard, report and review refuse them because they lack the whole suite.

After `--`, allowed Node flags are `--test-concurrency`, `--test-timeout`, `--test-force-exit`, paired `--test-reporter` and `--test-reporter-destination`, `--import`, `--require`/`-r`, `--conditions`/`-C`, `--env-file`, `--env-file-if-exists`, `--enable-source-maps`, `--experimental-strip-types`, `--experimental-transform-types`, `--no-experimental-strip-types`, `--no-warnings`, `--disable-warning`, `--max-old-space-size`, `--stack-size`, `--experimental-vm-modules`, `--experimental-test-module-mocks`, `--experimental-test-snapshots`, and `--test-update-snapshots`. Value flags accept `--flag=value` or a separate value. Test filters (`--test-name-pattern`, `--test-skip-pattern`, `--test-only`), Node's `--test-shard`, isolation changes, watch, coverage reporters, inspectors, other flags and positional files are refused.

Use `collect-node --junit results.xml --shard 1/3 --out shard-1.json` as each container's test step, with the index changed per container. After all three finish, run `cupel merge-inputs shard-1.json shard-2.json shard-3.json --out head.json`, then `cupel mutate --input head.json --out head-mutated.json --base-input base.json --changed BASE_COMMIT`, then `cupel guard --base-input base.json --head-input head-mutated.json`. `guard --head-input` does not re-run survivors itself, so pass `--base-input` to `mutate` to keep K7's flake confirmation. Merge verifies runtime, config and commit identity, source facts, shard indices, file hashes and test ownership. Mutation follows the merge: invalid mutant draws are replaced in seeded order until `maxMutants` valid mutants run, and `maxSeconds` is a wall-clock budget. Per-shard budgets would change `sampled` and G6's “present at head” meaning.

For `collect-node`, exit 0 means all tests passed and input was written; 1 means tests failed and input was written; 2 means usage error; 3 means incomplete collection and no input. It removes any previous output input and `skipped.json` before starting. For `merge-inputs`, incompatible or incomplete shard sets exit 3, while invalid input, non-shards, subsets or mutation-bearing shards exit 2. For `mutate`, invalid, already mutated or shard inputs exit 2; unavailable mutation or stale source hashes exit 3.

**What one run loses.** One run has no `coverage.unstable`: a timing-dependent line covered at base but not at head can falsely fail `coverage-lines`; changed sources can move `coverage-ratio` or `critical-coverage` either way. A two-run base excludes its observed unstable lines from both sides, protecting a one-run head on those lines. An intermittent test appears passed or failed from one observation. `durationsMs` has one value, so A6 slow-low-value advice needs `advice.minRuns` (default 2) and is not given. `runStatuses` has one value, so V1 `never-passes` rests on one observation. Lost lines and mutants remain detectable, with a risk of false failures from timing-dependent lines. Use the same run count at base and head where possible; guard warns `single-run` without changing its result.

**Per-test variance and shards.** Each test file runs in its own process whether or not the suite is sharded, so sharding does not change how coverage is attributed; what differs between any two collections is ordinary run-to-run variance. On a 4,142-test suite, a four-shard merge and an unsharded run differed in the per-test coverage of 72 tests; 694 of the 766 differing lines were in a two-run collection's `coverage.unstable`, and the rest were lines that moved between tests of one file (first touch of a lazily initialised path). Guard's G4 compares the union of all covered lines, so a line that moves between tests does not count as lost: the suite-level covered sets differed by one line, which was unstable. A line that some run covers with no test at all is the timing-dependent case `coverage.unstable` exists for, and a one-run side cannot report it. `check`'s C3 compares a unit's own lines and, like G4, leaves out lines that are unstable at base or at head, so a move the base's runs observed is not reported. C3 cannot see a move nobody observed: with a one-run base (and a one-run head) there are no unstable lines, so a line that moved to another test of the same file is still reported as lost, and a two-run base only covers the moves its two runs happened to show. Collect the base with `--runs 2` or more when `check` gates pull requests. The exclusion also means a real loss of an unstable line is not reported.

- **Collection** uses the configured `runners` entries, or discovers runners
  from project metadata and test files. [Vitest](vitest.md) is detected by its
  package dependency, `vitest.config.*`, or a Vite config containing a test
  block. [Jest](jest.md) is detected by its package dependency or
  `jest.config.*`; its supported version/environment is checked explicitly.
  Files importing `node:test` select Node's runner. Python test files select
  [pytest](python.md), run with `python3 -m vibernt_cupel collect`. Go, Rust,
  Ruby, and Dart/Flutter have bounded preview collector and mutation capabilities. Multiple configured or
  detected runners are collected and merged; unavailable collectors exit 3 with
  the cause. An external `runners.<name>.collector` command runs at the repository
  root with `--out <temporary file>` and must return `cupel-spec/1` input.
  Commands with `--input`, `--base-input` or `--head-input` can read saved inputs
  without starting a collector.
- **Mutation** follows config `mutation` for core node:test, Vitest, Jest and pytest, preview workerd, and bounded preview Rust (`cargo-mutants`, `backend: "cupel"`, and restricted `backend: "cupel-rust"`), Go, direct-file Minitest, and Dart/Flutter:
  critical sources, and for `check` and `guard` with `--base` (or `guard --base-input … --changed <ref>`), changed lines.
  Results of an earlier input whose basis still holds are copied instead of run (K15, `--reuse`, `--no-reuse`); see [Faster fault testing](speed.md).
  Vitest 4/5 serves mutants through an in-memory Vite plugin inside persistent warm
  worker processes (falling back to cold `vitest run` when needed); Jest 30 supplies
  mutants to its transform wrapper inside persistent warm workers with a session-scoped
  cache under `.scratch/` that caches untouched files and busts the cache per mutated file.
  Original project files are never modified. A missing mutation
  module stops collection with exit 3. `--no-mutation` explicitly requests
  collection without mutation; it is not selected automatically after a failure.
- **`--base <ref>`** runs `git archive <ref>` and unpacks it into a fresh directory under the system temp directory, runs the selected runner's `prepare` command there if configured, collects, and removes the directory. It never checks out, stashes or writes anything in your repository. Mutants detected at base that survive at head are re-run (K7).
- **Optional review evidence.** With `--evidence`, `report` runs the engine once, takes the units that end with hint `no-unique-coverage-unverified` (at most `mutation.maxMutants` of them, by id), re-checks each in its own process, runs targeted mutation on their own lines, and runs the engine again. This needs both the collector and the mutation module. It is skipped with `--no-mutation`. Without `--evidence`, report collects and runs mutation per config once.
- **Review evidence.** `review` uses the report's existing groups, `no-unique-evidence` hint and brittleness. The `never-passes` reason needs per-run `runStatuses` for every row; an aggregate failure alone is insufficient. Node, Vitest, Jest and pytest collection record these statuses. Assertion fingerprints appear only when an S10b sidecar is supplied; merged inputs accept the multi-runner sidecar from `cupel assertions`, and runners without recordings have no assertion field. Pseudo-test reasons appear only when the input contains both function-scope `body-replace` mutation results and matching `functionSites`; ordinary collection does not create those sites. When either optional observation is absent, its field and reason are omitted. Missing observations are never counted as zero evidence. Collection without `--no-mutation` stops with exit 3 if the mutation module is unavailable.
- **Changed lines** (`--changed`): added or modified lines count by their line numbers in the new file. A hunk that only deletes lines marks the line before it. New, untracked (not ignored) and binary files count as changed in full. Deleted files are left out. Renames count as a new file.

## Baseline dependencies

`guard --base REF` extracts a fresh Git archive. Ignored dependencies such as
`node_modules`, virtual environments and build output are absent there. Prepare
the dependency/build environment explicitly before a live baseline comparison.
Cupel does not install or download project dependencies.

For an existing `node:test` runner, `runners.node.prepare` runs in the extracted
archive before collection. Do not add a dummy `runners.node` entry to a Jest or
Vitest project: configured runner entries select runners and can change the
inventory. Jest's own `runners.jest.prepare` is refused.

The accepted narrow CommonJS Jest lane supplied its existing dependencies through
`NODE_PATH` when starting Cupel. From that project's root, with its pinned local
`node_modules` already prepared and `CUPEL` set to the installed executable:

```sh
NODE_PATH="$PWD/node_modules${NODE_PATH:+:$NODE_PATH}" \
  "$CUPEL" guard --base HEAD --runs 2
```

Retain any flags required by the project's original setup; the accepted
jest-junit lane also required `NODE_OPTIONS=--experimental-vm-modules`.
`NODE_PATH` is a CommonJS resolution mechanism, not a general solution for every
ESM loader, transform or build. Other runners need their own validated preparation.
Configured commands execute as written and can have their own side effects.
A preparation or dependency failure exits 3 with the cause.

Keep effective enforcement config outside a proposed change's write scope. If a
target cannot be prepared for a Git baseline, report that missing prerequisite.
Choosing saved `--base-input`/`--head-input` is an explicit data comparison, with
provenance and freshness supplied by the caller; it does not prove a live Git
baseline ran.

## Importing JUnit XML

`cupel import --format junit results.xml [more.xml…]` turns JUnit XML into an input with tests, statuses and `durationsMs`, empty `sources`, and `file` granularity coverage with no `byFile`. The engine can then plan, label and report. Cupel never advises removing a test.

- **Ids** are `<file or classname>::<name>`. The first part is the testcase's `file` attribute, else its `classname`, else the nearest enclosing testsuite's `file`, else its `name`.
- **Status**: a `<failure>` or `<error>` child means failed, `<skipped>` means skipped, anything else passed (including surefire's `<flakyFailure>`).
- **Several files** (or the same id twice) are several runs of a test: durations are appended, a test failed if any run failed, and is skipped only if every run was skipped.
- **Durations**: `time` in seconds, rounded to milliseconds. A `time` with only a decimal comma (`0,5`) is ambiguous and recorded as no duration.
- **Tags**: `[critical]`, `[standard]` or `[minor]` in a test name becomes a tier tag.
- Nested testsuites are supported. DOCTYPE entity declarations are refused.

## Validate

`cupel validate <file>` picks the schema from the `kind` field: `input`, `report`, or a config when there is no `kind`. Inputs also get the engine's integrity checks (unknown tests, lines that are not coverable, and so on), and configs the tier-word check. Each error is printed with its JSON pointer. `--json` prints `{ file, kind, valid, errors: [{ path, code?, message }] }`. Exit 0 when valid, 1 when not, 2 when the file cannot be read.

## Conformance

`cupel conformance --adapter "<command>"` runs the command in each fixture directory, parses its standard output as an input, checks it against the input schema, and matches it against the fixture's `expected.json` (spec section 16). It prints `pass` or `FAIL` per fixture with every mismatch. The fixtures are read from the repository's `spec/conformance/adapters/`; outside the repository, pass `--fixtures <dir>`.

## Onboarding and preflight (`init` and `doctor`)

- `cupel init [--root <dir>] [--write] [--force] [--json]` scans the project without running tests, detects single- or multi-language runners (Node, Vitest, Jest, pytest, Cargo, Go, Ruby/Minitest, Dart/Flutter), finds likely critical path prefixes (`auth`, `billing`, `payment`, `security`, etc.) and doc/Markdown folders for `mutation.reuse.ignore`, validates the proposed config against the Cupel schema, and prints it. Nothing is written unless `--write` is passed; an existing `cupel.json` is never overwritten without `--write --force`.
- `cupel doctor [--root <dir>] [--config <file>] [--json]` checks Git, `cupel.json` schema/tier-word rules, every detected or configured runner's binary/version/collector/mutator readiness, `mutation.reuse.ignore`, and `.cupel/input.json` status in under a second without running any project tests or touching the network. Exits 0 when ready, 1 when blocking issues are found.

## Fast inner-loop diff check (`cupel diff`)

`cupel diff [--base <ref> | --files <file>...] [--input <file>] [--runs N] [--no-mutation] [--max-mutants N] [--reuse <file> | --no-reuse] [--json]` gives sub-second to few-second feedback on the lines you are currently editing:

1. Determines changed source lines from `git diff --unified=0 <base>` (default `HEAD`), or all coverable lines of the paths passed to `--files` (no Git required).
2. Reads a saved coverage map (`--input` or `.cupel/input.json` when present) to run **only** test files whose recorded coverage touches the changed sources (plus any changed test files), falling back to full collection when no map covers them.
3. Plants faults only on changed coverable lines with first-catch stopping, printing uncovered changed lines and surviving faults with readable code snippets.

`cupel diff` is strictly a fast local editing check: its JSON output always includes `"scoped": true` and `"wholeGuardPass": false`. It never certifies a whole-suite guard — run `cupel guard --base <ref>` before merging. Exits 0 when all changed lines are covered and all changed-line faults are caught (or when the diff has no coverable source lines), 1 when tests fail, changed lines are uncovered, or a fault survives.

## SARIF 2.1.0 output (`--format sarif`)

`report`, `audit`, `check`, and `guard` accept `--format text|json|sarif` (default `text`; `--json` is shorthand for `--format json`). `--format sarif` writes a deterministic, zero-dependency [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html) log suitable for GitHub Code Scanning (`github/codeql-action/upload-sarif`) and IDE Problems panels (such as the VS Code SARIF Viewer):

- **Stable rule catalog:** maps audit findings (`cupel/surviving-mutant`, `cupel/catches-nothing`, `cupel/catches-only-by-panic`, `cupel/critical-uncovered`, `cupel/no-assertion`, `cupel/tautology`, `cupel/never-passes`, `cupel/brittle-pin`, `cupel/test-fails`, `cupel/test-skipped`), report hints (`cupel/slow-low-value`, `cupel/no-unique-evidence`), check verdicts (`cupel/check-weakens`, `cupel/check-fails`, `cupel/check-not-run`), and failing guard checks (`cupel/guard-*`) with exact source file URIs, line/column regions, and readable mutant descriptions.
- **Deterministic:** omits `invocations[].endTimeUtc` unless `--generated-at` is supplied; never reads the clock.
- **D5-compliant:** no rule description or result message advises deleting or removing a test.

## Output

Human output is short:
- `report`: a summary line (tests, units, coverage, mutation score), the units whose advice is not `keep` grouped by advice, then a count of each hint.
- `audit`: six read-only sections (possibly wrong tests, tests that catch no faults or only by crashes, code with unnoticed faults including readable code-snippet descriptions, overlap, tests to combine, coverage with unmeasured sources apart, and slowest tests).
- `diff`: changed coverable lines, uncovered changed lines, and surviving changed-line faults with readable code-snippet descriptions (`wholeGuardPass: false`).
- `review`: the fixed caution, candidate counts, source line sets, overlaps, groups and available observations.
- `guard`: each check with `pass` or `FAIL`, the removed units, and the verdict.
- `check`: one line per verdict.
- `plan`: the order with buckets and durations; `label`: each unit's tier and reason.
- `init`: proposed (or written) `cupel.json` and detected runners; `doctor`: one pass/warn/fail line per preflight check with remediation hints.

Diagnostics follow, one per line. Colour is used only when standard output is a terminal and `NO_COLOR` is not set.

## Testing hooks

With `NODE_ENV=test` only, `CUPEL_TEST_COLLECTOR` and `CUPEL_TEST_MUTATOR` name module paths that replace the collector (`collectNode`) and the mutation module (`mutateNode`, `confirmSurvivors`). A path that does not exist counts as not available. Both variables are ignored otherwise.

## Experimental selective PR commands

Outside the supported first release, `pr-producer`, `pr-prepare` and `pr` retain the explicit experimental Node 26.7.0+ profile.
They require independent trust pins and return scoped evidence, with
`wholeGuardPass: false`. See [selective PR checks](selective-pr.md) for commands,
trust boundaries, costs, refusals and the separate full guard requirement.
