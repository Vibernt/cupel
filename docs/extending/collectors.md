# External collectors

<p class="lead">Wire any external test runner into <code>cupel report</code>, <code>audit</code>, <code>check</code>, and <code>guard</code> by pointing <code>runners.&lt;name&gt;.collector</code> at a local executable.</p>

<div class="meta-bar">
  <span class="badge">Developer track</span>
  <span class="badge">Out-of-process CLI</span>
  <span class="badge">Exit 3 on failure</span>
</div>

## Configuration

```json
{
  "spec": "cupel-spec/1",
  "runners": {
    "myrunner": {
      "collector": "node ./tools/cupel-myrunner.mjs",
      "prepare": "node ./tools/build-tests.mjs",
      "env": { "MY_RUNNER_FLAG": "1" }
    }
  }
}
```

## Try the runnable demo

The [executable demo](demo/) ([collector.mjs](demo/collector.mjs)) runs a tiny test and emits honest status-only input with absent coverage:

```sh
node packages/cupel/bin/cupel.mjs report \
  --config docs/extending/demo/cupel.json --no-mutation --runs 1 \
  --out .scratch/extending-demo-input.json
node packages/cupel/bin/cupel.mjs validate .scratch/extending-demo-input.json
```

To build a full guard-capable framework adapter with per-test coverage and exact selection, follow the [Framework adapter template](adapter-template.md).

## Invocation contract

When Cupel invokes your collector from the project root, it appends these arguments:

| Argument | Responsibility |
| --- | --- |
| `--root <path>` | Target repository root for source paths and runner working directory. |
| `--runs <N>` | Number of measured collection passes for durations and instability. |
| `--out <path>` | Temporary JSON output path where your collector **must** write valid `cupel-spec/1` input (stdout is not the input channel). |
| `--recheck <unit>` *(0 or more)* | Re-run the unit alone in a separate process, replace its shared-process coverage, and record it in `coverage.rechecked` (exit nonzero if exact selection is unsupported). |
| `--tests <glob>` *(built-in external collectors only)* | Forwarded today to Go, Cargo, Minitest, and Dart external collectors—not arbitrary custom commands. |

### Error handling & trust boundary

- **Strict failure:** a nonzero exit code, invalid JSON, or missing `--out` file stops Cupel with exit `3` (environment error); Cupel never falls back silently to another collector.
- **Preparation & clean baselines:** `prepare` runs before collection (failures abort collection). During `guard --base`, Cupel extracts a clean Git archive and runs the same config—ensure dependencies are available offline.
- **Trust:** collector commands execute locally at the same trust level as repository tests. Keep guard policy and approvals in trusted CI scope (see [Action](../../action/README.md)); Cupel itself makes no network calls or installations.
- Validate outputs with `cupel validate <file>` and test against [conformance](adapter-template.md#conformance). See [Public input format](input.md) for JSON field contracts.
