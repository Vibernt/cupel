# CLI reference

<p class="lead">Every Cupel command, option, output format, and exit code. All scoring commands run the same pure deterministic engine and write zero network traffic.</p>

<div class="meta-bar">
  <span class="badge badge-core">CLI v0.11.1</span>
  <span class="badge">cupel-spec/1</span>
  <span class="badge">text · json · sarif · agent</span>
  <span class="badge">Exit 0 · 1 · 2 · 3</span>
</div>

The [support matrix](support.md) defines all **7 Core runtimes** (JS/TS, Python, Rust, Go, Ruby Minitest, Dart &amp; Flutter, and Cloudflare `workerd`). Exact runtime limits and acceptance gates apply equally to source and installed entry points.

```sh
cupel <command> [options]
```

Cupel never substitutes mutant bytes into your original source or test files. Collection runs your project's tests and configured `prepare` commands (which keep their own side effects), and `report` writes `.cupel/input.json` unless `--out` names another path. `--json` prints the engine report matching [report.schema.json](../spec/schemas/report.schema.json).

## Commands

### Daily workflow & guarding

| Command | What it does |
| --- | --- |
| `cupel init [--root <dir>] [--write] [--force] [--json]` | Scans the project without running tests and proposes (or writes with `--write`) a minimal, schema-valid `cupel.json` for detected runners, critical paths, and `mutation.reuse.ignore`. Never overwrites without `--force`. |
| `cupel doctor [--root <dir>] [--config <file>] [--json]` | Fast (&lt; 1 s) read-only preflight of Git, `cupel.json`, runtimes, collectors, mutators, optional TypeScript pre-filter accelerator (`oj typecheck` / `tsgo` / `tsc` when `tsconfig.json` exists), and reuse hints without running project tests. Exits `0` if ready, `1` on blocking issues. |
| `cupel report [--input <file>] [--evidence] [--no-mutation] [--runs N] [--out <file>] [--format text\|json\|sarif]` | Scores every test and writes advice. Without `--input`, collects, mutates per config, and saves `.cupel/input.json`. `--evidence` re-checks and targets units needing more evidence. |
| `cupel audit [--input <file>] [--limit N] [--format text\|json\|sarif] [--json]` | Read-only suite audit (SPEC 11b): possibly wrong tests, tests catching nothing (or only via crashes), unnoticed faults with readable code snippets, overlap, tests to combine, coverage with unmeasured sources apart, slowest tests, and section 7 certifying witness &amp; unproven assumptions. |
| `cupel diff [--base <ref> \| --files <file>...] [--input <file>] [--runs N] [--no-mutation] [--max-mutants N] [--reuse <file> \| --no-reuse] [--json]` | Fast scoped inner-loop check on changed lines using a saved coverage map (default `.cupel/input.json`) and first-catch mutation. Separates timed-out faults from true kills (`strictKillRate`), emits `witness`, and always sets `wholeGuardPass: false`; run `cupel guard` before merging. |
| `cupel review [--input <file>] [--units <id-or-file> ...] [--limit N] [--assertions <file>] [--json]` | Builds a deterministic evidence pack (default cap 50) for reviewers or agents before changing tests. |
| `cupel check <ids or files…> [--base <ref> \| --base-input <file>] [--input <file>] [--format text\|json\|sarif]` | Reviews evidence for new or changed tests (file args expand to units). With a base, reports weakened tests. |
| `cupel guard (--base <ref> \| --base-input <file> \| --invariance <file>) [--head-input <file>] [--approvals <file>] [--format text\|json\|sarif\|agent] [--agent]` | Fails (`exit 1`) if coverage or critical fault protection dropped between base and head (including when a previously killed critical mutant degrades to a timeout), or if a critical test was removed/downgraded without approval. With `--invariance <file>` (`v0.11.0`), runs the pure deterministic dual-oracle invariance guard over candidate test patches with zero LLM calls. |
| `cupel plan [--changed <ref> \| --changed-lines <file>] [--input <file>]` | Outputs priority test order: critical first, then tests touching changed lines, then the rest. |
| `cupel label [--input <file>]` | Prints each unit's tier and reason; exits `1` on unknown tags. |

### CI collection, slicing & maintenance

| Command | What it does |
| --- | --- |
| `cupel collect-node [--root DIR] [--out FILE] [--junit FILE] [--runs N] [--shard I/N \| --tests FILE ...] [-- <node flags>]` | Runs `node:test` once as the CI test step and writes complete input (default `--runs 1`). |
| `cupel collect-go --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE] [-- packages…]` | Collects [Go](go.md) tests into `cupel-spec/1` input (default `./...`). |
| `cupel collect-cargo --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE] [-- cargo args]` | Collects [Rust](rust.md) tests with parallel streaming LLVM LCOV coverage. |
| `cupel collect-dart --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE]` | Collects [Dart & Flutter](dart.md) tests by instrumenting a scratch copy (POSIX only). |
| `cupel merge-inputs <shard.json...> --out FILE [--json]` | Validates and merges disjoint shards of one `collect-node` suite. |
| `cupel mutate --input FILE --out FILE [--base-input FILE] [--changed REF] [--runner NAME] [--shard I/N] [--first-catch] [--cache-dir DIR]` | Runs configured mutation on a precollected working-tree input (supports CI slices and K7 base-survivor confirmation). |
| `cupel mutate --input FILE --runner NAME --prepare [--cache-dir DIR] [--json]` | Prepares one persistent Rust `backend: "cupel"` session for CI slices without running faults. |
| `cupel mutate --input FILE --plan [--out FILE] [--runner NAME] [--cores N] [--startup-seconds S] [--target-minutes M] [--max-shards N] [--json]` | Estimates fault time per runner and suggests CI slice counts without running faults. |
| `cupel merge-mutations --input FILE --out FILE <part.json...>` | Merges CI mutation slices into one input; refuses mismatched, missing, or duplicate slices. |
| `cupel clean --rust-sessions [--project] [--root DIR]` | Removes persistent Rust build sessions in the per-user cache (skips locked active sessions). |

### Integration, validation & server

| Command | What it does |
| --- | --- |
| `cupel mcp [--root <dir>]` | Starts the [local MCP server](mcp.md) over stdio for coding agents. |
| `cupel import <file…> [--format cupel\|junit\|cargo-mutants] [--out <file>]` | Converts JUnit XML or `cargo-mutants` output (or checks a Cupel input) into a valid input. |
| `cupel validate <file>` | Validates an input, report, or config against the spec schemas plus engine integrity checks. |
| `cupel conformance --adapter "<cmd>" [--fixtures <dir>]` | Runs an adapter against `spec/conformance/adapters/` fixtures and checks `expected.json`. |

## Options

### Common options

| Option | Meaning |
| --- | --- |
| `--root <dir>` | Project directory to assess (`report`, `review`, `audit`, `diff`, `check`, `guard`, `plan`, `label`, `init`, `doctor`, `mutate`). Defaults to the nearest parent folder with `cupel.json` up to the Git root, else the Git root—supporting monorepo subpackages in place while reading diffs/base refs from the enclosing repo. |
| `--config <file>` | Config path (default: `cupel.json` at project root, or built-in defaults if absent). |
| `--json` | Shorthand for `--format json`; prints deterministic JSON output. |
| `--quiet`, `-q` | Suppresses progress lines on stderr. |
| `--help`, `-h` | Prints usage for Cupel or a specific command. |

### Command-specific options

| Option | Commands | Meaning |
| --- | --- | --- |
| `--input <file>` | `report`, `review`, `audit`, `diff`, `check`, `plan`, `label` | Replay a saved input without collecting (`diff` reads it as the coverage map, defaulting to `.cupel/input.json`). |
| `--out <file>` | `report`, `review`, `audit`, `check`, `guard`, `plan`, `label`, `import` | Output path for collected/imported input (`report`/`review`/`audit` default to `.cupel/input.json`). |
| `--runs N` | `report`, `review`, `audit`, `diff`, `check`, `guard`, `plan`, `label` | Collection passes for duration and instability detection (default `2`; `diff` defaults to `1`). |
| `--no-mutation` | `report`, `review`, `audit`, `diff`, `check`, `guard` | Explicitly skip mutation and `--evidence`. |
| `--typecheck off\|auto\|oj\|tsgo\|tsc` | `report`, `review`, `audit`, `diff`, `check`, `guard`, `mutate`, `pseudo` | Optional TypeScript mutant pre-filter (`v0.11.1`, default `off`). Checks `.ts`/`.tsx`/`.mts`/`.cts` mutants in a scratch copy before running tests (`auto` prefers `oj typecheck`, then `tsgo --noEmit`, then `tsc --noEmit --incremental false`). Skips automatically if the clean baseline fails typechecking; prunes type-invalid mutants as non-viable without counting them as test kills. |
| `--format text\|json\|sarif` | `report`, `audit`, `check`, `guard` | Output format (default `text`). `sarif` writes deterministic SARIF 2.1.0. |
| `--files <file>...`, `--max-mutants N` | `diff` | Target explicit files without Git (`--files`, repeatable); cap faults planted (`--max-mutants`). |
| `--write`, `--force` | `init` | Write proposed `cupel.json` (`--write`); allow overwrite (`--force`, requires `--write`). |
| `--units <id-or-file>`, `--limit N`, `--assertions <file>` | `review` | Select candidates, cap pack (default `50`), or load an S10b assertion sidecar. |
| `--evidence` | `report` | Re-check `no-unique-coverage-unverified` units in isolation and target mutation on their lines (refused with `--input`). |
| `--base <ref>`, `--base-input <file>`, `--head-input <file>`, `--invariance <file>` | `check`, `guard` | Compare against a clean `git archive <ref>` or saved inputs; `--invariance <file>` (`guard`, `v0.11.0`) evaluates and ranks candidate test patches across `base_commit` and plausible fixes. |
| `--approvals <file>`, `--allow-runtime-change` | `guard` | Human approvals JSON (`{ action: "remove"|"downgrade", id, by }`); allow intentional runtime upgrades. |
| `--changed <ref>`, `--changed-lines <file>` | `plan`, `guard`, `mutate` | Changed lines from `git diff --unified=0 <ref>` (or JSON map `{ "path": "line set" }` for `plan`). |
| `--reuse <file>`, `--no-reuse` | `report`, `review`, `audit`, `diff`, `check`, `guard`, `mutate` | Copy unchanged fault rows ([K15](../spec/SPEC.md), [Speed & CI](speed.md#reuse-earlier-results)); `--no-reuse` forces fresh runs. |
| `--first-catch`, `--prepare`, `--cache-dir <dir>` | `mutate` | First-catch head mode (I6); prepare persistent Rust session; override `CUPEL_CACHE_DIR`. |
| `--generated-at <text>` | `report`, `review`, `audit`, `check`, `guard`, `plan`, `label` | Explicit timestamp copied to output (Cupel never reads the wall clock). |
| `--format cupel\|junit\|cargo-mutants`, `--runtime-name`, `--runtime-version` | `import` | Import format and optional JUnit runtime metadata (default `unknown`). |

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | OK (`diff` exits `0` when all changed lines are covered and caught, or none are coverable). |
| `1` | Guardrail, audit/diff/check failure, unknown tier tag (`label`), schema/integrity error (`validate`), blocking issue (`doctor`), or conformance mismatch. |
| `2` | Usage error or invalid input/arguments. |
| `3` | Environment failure: runtime mismatch, collector/git error, missing mutator, or failed `prepare` (one-line cause on stderr). |

## Fast inner-loop check (`cupel diff`)

`cupel diff` gives sub-second to few-second feedback while editing:

1. Finds changed lines via `git diff --unified=0 <base>` (default `HEAD`), or all coverable lines of `--files` (no Git needed).
2. Reads a saved coverage map (`--input` or `.cupel/input.json`) to run **only** covering test files (plus changed test files), falling back to full collection if unmapped.
3. Mutates only changed coverable lines with first-catch stopping, printing uncovered lines and surviving faults with readable code snippets.

<div class="callout callout-warn">
  <strong>Not a whole-suite guard</strong>
  <code>cupel diff</code> always sets <code>"scoped": true</code> and <code>"wholeGuardPass": false</code>. Always run <code>cupel guard --base &lt;ref&gt;</code> before merging.
</div>

## SARIF 2.1.0 output (`--format sarif`)

`report`, `audit`, `check`, and `guard` emit deterministic, zero-dependency [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html) for GitHub Code Scanning (`github/codeql-action/upload-sarif`) and IDE Problems panels:

- **Stable rule IDs:** `cupel/surviving-mutant`, `cupel/timeout-mutant` (warning: timed-out faults are never counted as killed), `cupel/catches-nothing`, `cupel/catches-only-by-panic`, `cupel/critical-uncovered`, `cupel/no-assertion`, `cupel/tautology`, `cupel/never-passes`, `cupel/brittle-pin`, `cupel/test-fails`, `cupel/test-skipped`, `cupel/slow-low-value`, `cupel/no-unique-evidence`, `cupel/check-weakens`, `cupel/check-fails`, `cupel/check-not-run`, and `cupel/guard-*`, with exact file URIs, line/column regions, readable mutant snippets, and `runs[0].properties.cupelWitness`.
- **Deterministic & D5-compliant:** omits `invocations[].endTimeUtc` unless `--generated-at` is supplied, and never advises deleting a test.

## How commands collect and mutate

- **Auto-detection & merging:** discovers all 7 Core runtimes—[Vitest](vitest.md), [Jest](jest.md), `node:test`, [pytest](python.md), [Go](go.md), [Rust](rust.md), [Ruby](ruby.md), [Dart & Flutter](dart.md), and [Cloudflare workerd](workerd.md)—from project files or `cupel.json`, merging multi-runner inputs cleanly. External `runners.<name>.collector` commands run with `--out <temp>` and must return `cupel-spec/1` JSON.
- **Mutation:** runs per `cupel.json` across all 7 Core runtimes (`node:test`, Vitest, Jest, pytest, Rust `cargo-mutants` / `backend: "cupel"` / bounded `backend: "cupel-rust"`, Go, direct-file Minitest, Dart/Flutter, and `workerd`). Warm Vitest 4/5 and Jest 30 worker pools keep module graphs/transform caches warm in `.scratch/` without modifying project files. Missing mutation support exits `3`; use `--no-mutation` explicitly to skip.
- **Clean git baselines (`--base <ref>`):** extracts `git archive <ref>` into a fresh temp directory, runs `prepare` if configured, collects, and removes the temp directory—never checking out or stashing your repo. Base-caught survivors at head are re-confirmed (K7).
- **Changed lines (`--changed`):** added/modified lines use new-file line numbers; delete-only hunks mark the preceding line; new, untracked (non-ignored), renamed, and binary files count in full; deleted files are omitted.
- **Human output:** concise per command (`report` summary with `strictKillRate` breakdown, non-keep units, and certifying `witness`; `audit` six questions plus section 7 certifying witness &amp; unproven assumptions; `diff` uncovered lines, surviving faults, and timed-out faults counted separately from kills; `review` caution + candidate pack; `guard` pass/FAIL checks + `witness`; `check` per-verdict lines; `plan`/`label` ordered units; `init`/`doctor` config & preflight checks). Colour is used only on TTYs when `NO_COLOR` is unset.

### Collect once in CI (`collect-node`)

`collect-node` supports `node:test` only (default `--runs 1`, writes `.cupel/input.json`, optional `--junit FILE` from run 1). `--shard I/N` assigns sorted test files round-robin `(k mod N)+1`; `--tests FILE` collects a named subset (accepted by `check`, `plan`, `label`, `mutate`; refused by `guard`, `report`, `review`).

```sh
# Each CI container collects its shard:
cupel collect-node --junit results.xml --shard 1/3 --out shard-1.json

# Merge shards, run mutation with base survivor confirmation, then guard:
cupel merge-inputs shard-1.json shard-2.json shard-3.json --out head.json
cupel mutate --input head.json --out head-mutated.json --base-input base.json --changed BASE_COMMIT
cupel guard --base-input base.json --head-input head-mutated.json
```

<details>
<summary>Allowed Node flags after <code>--</code>, exit codes, and one-run variance notes</summary>

- **Allowed flags after `--`:** `--test-concurrency`, `--test-timeout`, `--test-force-exit`, paired `--test-reporter`/`--test-reporter-destination`, `--import`, `--require`/`-r`, `--conditions`/`-C`, `--env-file`, `--env-file-if-exists`, `--enable-source-maps`, `--experimental-strip-types`, `--experimental-transform-types`, `--no-experimental-strip-types`, `--no-warnings`, `--disable-warning`, `--max-old-space-size`, `--stack-size`, `--experimental-vm-modules`, `--experimental-test-module-mocks`, `--experimental-test-snapshots`, `--test-update-snapshots`. Test filters, `--test-shard`, isolation changes, watch, coverage, and inspectors are refused.
- **Exit codes:** `collect-node` exits `0` (all pass + input written), `1` (test failures + input written), `2` (usage), `3` (incomplete collection, no input). `merge-inputs` exits `3` on incompatible/incomplete shards, `2` on invalid/non-shard/mutated inputs.
- **One-run trade-offs:** `--runs 1` cannot populate `coverage.unstable` (and `guard` warns `single-run`), so a two-run base (`--runs 2`) is recommended to protect both `guard` (G4) and `check` (C3) against timing-dependent line moves.

</details>

## Baseline dependencies

`guard --base REF` unpacks a clean Git archive where ignored `node_modules`, venvs, and build artifacts do not exist. Cupel never installs dependencies—prepare them explicitly:

- For `node:test`, configure `runners.node.prepare` (do **not** add a dummy `runners.node` entry to a Jest or Vitest project; `runners.jest.prepare` is explicitly refused).
- For CommonJS Jest projects with local `node_modules`, supply `NODE_PATH` (plus any required flags like `NODE_OPTIONS=--experimental-vm-modules`):

```sh
NODE_PATH="$PWD/node_modules${NODE_PATH:+:$NODE_PATH}" \
  cupel guard --base HEAD --runs 2
```

Keep enforcement config outside a change's write scope; using saved `--base-input`/`--head-input` is an explicit caller-supplied comparison and does not prove a live Git baseline ran.

## Importing JUnit XML, `validate`, and `conformance`

- **`cupel import --format junit results.xml […]`** produces a `file`-granularity input with test statuses (`<failure>`/`<error>` = failed, `<skipped>` = skipped, else passed), rounded millisecond durations, and `[critical]`/`[standard]`/`[minor]` tags (multiple files append runs; DOCTYPE entities are refused).
- **`cupel validate <file>`** detects `input`, `report`, or config, runs schema + engine integrity/tier-word checks, and prints JSON pointers (`exit 0` valid, `1` invalid, `2` unreadable).
- **`cupel conformance --adapter "<cmd>" [--fixtures <dir>]`** runs the adapter across `spec/conformance/adapters/` and checks stdout against schema and `expected.json`.

<details>
<summary>Testing hooks (<code>NODE_ENV=test</code> only)</summary>

With `NODE_ENV=test`, `CUPEL_TEST_COLLECTOR` and `CUPEL_TEST_MUTATOR` replace `collectNode` and `mutateNode`/`confirmSurvivors` for unit tests. Both variables are ignored outside `NODE_ENV=test`.

</details>

## Dual-oracle invariance guard (`cupel guard --invariance`, `v0.11.0`)

`cupel guard --invariance <file> [--agent | --json]` runs a pure, zero-LLM, zero-network deterministic ranker over one or more candidate test patches evaluated against `base_commit` and independent plausible fixes:

```json
{
  "candidates": [
    {
      "candidateId": "cand-1",
      "baseOutcomes": { "test_repro": "FAIL", "test_existing": "PASS" },
      "fixOutcomesList": [
        { "test_repro": "PASS", "test_existing": "PASS" },
        { "test_repro": "PASS", "test_existing": "PASS" }
      ],
      "diffText": "+++ b/tests/test_bug.py\n+def test_repro(): ...",
      "mutation": {
        "evaluated": 6,
        "killed": 5,
        "timeouts": 0,
        "survived": 1,
        "strictKillRate": 83.3,
        "focusCoveragePct": 100
      }
    }
  ]
}
```

- **Classification buckets:** `VERIFIED_INVARIANT` (`FAIL` on base → `PASS` on all fixes), `OVER_SPECIFIED` (`FAIL` on base and all fixes), `PRE_FIX_PINNED` (`PASS` on base → `FAIL` on a fix), `FIX_DEPENDENT` (`PASS` on only a subset of fixes), and `NON_REPRODUCING_PASS` (`PASS` everywhere).
- **Static brittle-assertion lint:** flags NaN equality (`BRITTLE_NAN_EQUALITY`), raw ANSI escape assertions (`BRITTLE_ANSI_STRING`), private `_attr` assertions (`BRITTLE_PRIVATE_SYMBOL`), wide multi-file diffs (`SCOPE_MANY_TEST_FILES`), and oversized diffs (`SCOPE_LARGE_DIFF`).
- **Deterministic ranking & exit codes:** ranks candidates preferring `0` `PRE_FIX_PINNED` / `OVER_SPECIFIED`, `>= 1` `VERIFIED_INVARIANT`, fewer static lint warnings, and higher `focusCoveragePct + strictKillRate`. Exits `0` when the selected candidate verdict is `PASS_INVARIANT`, else `1`.
- **JS API exports (`@vibernt/cupel`):** `classifyTestOutcomes`, `lintTestPatchStatic`, `evaluateCandidatePatch`, `compareCandidates`, `selectBestCandidate`, and `formatDualOracleAgent`.

## Compact agent output (`--agent`) and optional update check

- **`--agent` / `--format agent`** on `report`, `audit`, `check`, `guard`, and `diff` prints a deterministic, D5-compliant `<= 300`-token summary with exact `file:line:col:op | hint | tests` pointers (71.5%–90.0% smaller than JSON or SARIF).
- **`--no-cache`** disables `.cupel/cache.json` content-hash cache reads and writes for a single command.
- **`cupel doctor --check-updates`** is strictly human opt-in: it checks the npm registry for newer `@vibernt/cupel` releases (3-second timeout) and prints the GitHub Releases URL. It is refused with `--json`/`--agent` and skipped in `CI`; all default commands remain 100% offline.

The former experimental selective PR commands (`pr-producer`, `pr-prepare`, `pr`) were retired in `v0.10.0` in favor of whole-suite `cupel guard` paired with `.cupel/cache.json` and `cupel diff`.
