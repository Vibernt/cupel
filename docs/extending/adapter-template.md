# Framework adapter template

<p class="lead">Blueprint for building a full guard-capable Cupel adapter for a new test framework: the four required operations, module layout, fixture design, and conformance checks.</p>

<div class="meta-bar">
  <span class="badge">Developer track</span>
  <span class="badge">SPEC §15 · K1–K14</span>
</div>

A framework adapter connects a runner to the [public input format](input.md) as an out-of-process CLI command. Normative requirements live in [SPEC.md section 15](../../spec/SPEC.md#15-framework-adapter-contract-d12) and collector obligations [K1–K14](../../spec/SPEC.md#14-collector-obligations-proved-by-the-adapter-kit-not-by-engine-cases).

## Four required operations

<div class="cards cards-2">
  <div class="card">
    <small class="card-kicker">1 · List</small>
    <strong>Enumerate leaf tests</strong>
    <span>Emit stable, sorted IDs (<code>&lt;file&gt;::&lt;full name&gt;</code>, suite separator <code> &gt; </code>). Parameterized rows share a definition-level <code>unit</code>; never use line numbers as IDs.</span>
  </div>
  <div class="card">
    <small class="card-kicker">2 · Select</small>
    <strong>Exact test selection</strong>
    <span>Translate exact IDs/units to runner filters and verify the executed set equals the requested set (reject extras or omissions). Set <code>spawnsInterpreter: true</code> when child coverage is invisible.</span>
  </div>
  <div class="card">
    <small class="card-kicker">3 · Boundaries</small>
    <strong>Per-test coverage &amp; hooks</strong>
    <span>Attribute module load and file-level hooks to <code>coverage.setup</code>; attribute <code>beforeEach</code>, body, and <code>afterEach</code> to the test. Overlapping concurrent hits go to every active test.</span>
  </div>
  <div class="card">
    <small class="card-kicker">4 · Tags</small>
    <strong>Preserve tier idioms</strong>
    <span>Map native title, marker, annotation, or group idioms to <code>critical</code>, <code>standard</code>, or <code>minor</code>. Leave unknown explicit tags visible so <code>cupel label</code> rejects them.</span>
  </div>
</div>

Additional runtime obligations:
- `--recheck <unit>`: re-run alone in a fresh process, replace shared coverage, and list in `coverage.rechecked`.
- `--runs N`: run `N` passes, record `runStatuses` and `durationsMs`, and put inconsistent lines in `coverage.unstable` (K13).
- File-granularity mode must be explicit (`byFile`, never labeled `test`). Crashes before test results are environment errors; mutation kills require reported failing tests, never a bare process exit code.

## Recommended module layout

Cupel calls your external command with `--root`, `--runs`, `--out`, and repeated `--recheck` (see [External collectors](collectors.md)). Keep responsibilities isolated:

```text
tools/cupel-myframework/
  main.mjs        parse args, write JSON to --out, surface errors
  list.mjs        enumerate leaf tests and stable IDs
  select.mjs      exact selection and executed-set verification
  coverage.mjs    source mapping and hook boundaries
  tags.mjs        framework tag mapping
```

Your output must pass `cupel validate <out-file>` and must never read `expected.json` from a fixture to manufacture a pass.

## Designing a conformance fixture

Inspect the checked-in [node:test fixture](../../spec/conformance/adapters/node-test/) (`tests/math.test.mjs` + `expected.json`) for a concrete reference covering tagged tests, parameterized rows sharing a `unit`, nested suites, original-source lines, and setup hooks (read [K10](../../spec/SPEC.md#14-collector-obligations-proved-by-the-adapter-kit-not-by-engine-cases) so moving unrelated lines never alters IDs).

For a new framework, create a tiny fixture with one source file covering: a pass, failure, skip, nested suite, parameterized rows, file setup hooks, per-test hooks, a critical tag, and exact selection—plus negative tests for missing requested tests, crashes, and unsupported coverage modes.

## Conformance

Run the conformance checker from the Cupel repository root:

```sh
node packages/cupel/bin/cupel.mjs conformance \
  --adapter "node /absolute/path/to/my-adapter.mjs" \
  --fixtures spec/conformance/adapters --json
```

`cupel conformance` runs the command in each fixture directory, parses **stdout** as input JSON, validates the schema, and matches `expected.json` (`exit 1` on mismatch, `exit 3` on unavailable command/fixture). Pass `--fixtures <dir>` to target only your framework's fixture.

<div class="callout callout-info">
  <strong>Fixture-output vs. full adapter acceptance</strong>
  <code>cupel conformance</code> checks emitted input JSON; it does not call list/select/boundaries/tags separately. Report status-only passes as <strong>fixture-output acceptance</strong>; claim <strong>full adapter acceptance</strong> only after direct tests prove all four operations, hook boundaries, and tag preservation on a real repository.
</div>
