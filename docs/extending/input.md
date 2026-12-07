# Public input format

<p class="lead">Produce <code>cupel-spec/1</code> JSON from any test or coverage tool, validate it with <code>cupel validate</code>, and feed it directly into every Cupel engine command.</p>

<div class="meta-bar">
  <span class="badge">Developer track</span>
  <span class="badge badge-core">cupel-spec/1</span>
  <span class="badge">input.schema.json</span>
</div>

Every collector or importer writes one JSON document matching [input.schema.json](../../spec/schemas/input.schema.json) (see the worked [example-input.json](example-input.json)).

## Quick validation flow

```sh
cupel validate ./my-input.json
cupel import ./my-input.json --format cupel --out ./validated-input.json
cupel report --input ./validated-input.json --json
```

## Required fields

| Field | Contract |
| --- | --- |
| `spec` / `kind` | Must be `"cupel-spec/1"` and `"input"`. |
| `runtime` | Exact runtime name and version (guard refuses mismatched runtimes with exit 3). |
| `sources` | Repo-relative `/` paths mapping to `{ coverable: "2,4-6", hash?: "sha256:..." }`. Guard compares lost lines only when hashes are present and equal. |
| `tests` | Leaf tests with stable `id`, `file`, `name`, `status` (`passed` \| `failed` \| `skipped`), optional shared `unit` for parameterized rows ([K10](../../spec/SPEC.md#14-collector-obligations-proved-by-the-adapter-kit-not-by-engine-cases)), and `tags`. |
| `coverage` | At `test` granularity: `byTest` (test ID → covered lines) and `setup` (test file → module/file-hook lines) per [K1–K3](../../spec/SPEC.md#14-collector-obligations-proved-by-the-adapter-kit-not-by-engine-cases). At `file` granularity: `byFile` only (never label as `test`). |

## Optional evidence fields

Add `mutation`, `brittleness`, `shapes`, `functionSites`, `runStatuses`, `durationsMs`, and `runtimes` **only when actually measured**—an omitted observation is never treated as zero:

- Mutant IDs must be stable; a kill requires a reported test failure (process crashes are environment errors).
- Multi-runner inputs require globally unique test IDs and per-test `runner` fields (K14).
- For JUnit XML, `cupel import --format junit results.xml` already converts statuses and durations at `file` granularity with no invented coverage. Converters must preserve provenance and refuse malformed or incomplete data.
