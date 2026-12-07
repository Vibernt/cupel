# Configuration (`cupel.json`)

<p class="lead">Declarative JSON rules for scope, critical tiers, fault budgets, result reuse, and per-runner settings. Data only—Cupel never executes config files as code.</p>

<div class="meta-bar">
  <span class="badge badge-core">cupel-spec/1</span>
  <span class="badge">Schema-validated</span>
  <span class="badge">Auto-generated via cupel init</span>
</div>

Run `cupel init --write` at your repository (or monorepo package) root to generate a minimal starting `cupel.json`, then check it with `cupel validate cupel.json` or `cupel doctor`. Every allowed key is defined in [config.schema.json](../../spec/schemas/config.schema.json).

## Starter example

```json
{
  "spec": "cupel-spec/1",
  "scope": {
    "include": ["src/**"],
    "exclude": ["src/generated/**"]
  },
  "tiers": {
    "critical": ["tests/auth/**", "src/billing/**"],
    "minor": ["tests/examples/**"],
    "extraPathWords": ["settlement"],
    "extraTitleWords": ["fraud"]
  },
  "mutation": {
    "critical": true,
    "changedLines": true,
    "maxMutants": 200,
    "maxSeconds": 300,
    "reuse": { "ignore": ["docs/**", "**/*.md"] }
  }
}
```

## Key reference

| Section | Keys | What it controls |
| --- | --- | --- |
| `scope` | `include`, `exclude`, `unmeasured` | Narrows measured source files; `unmeasured` lists files executed without filenames (e.g. `eval`) so they report as unmeasured rather than 0%. |
| `tiers` | `critical`, `minor`, `extraPathWords`, `extraTitleWords`, `pathWords`, `titleWords` | Path globs and keywords defining critical/minor code and tests (`extra*` adds to built-in words; `pathWords`/`titleWords` replaces defaults). |
| `mutation` | `critical`, `changedLines`, `maxMutants`, `maxSeconds`, `seed`, `reuse` | Controls fault scope, cap (default `200`), time budget (default `300` s, not Cargo), deterministic seed, and K15 reuse (`false`, `ignore`, `env`). |
| `guard` | `firstCatch` | Default `true`: stops `guard` head faults at the first catching test (`false` records full catches). |
| `brittleness` | `patterns` | Custom regex rules (`kind`, `language`, `pattern`, `description`) interpreted by supporting collectors to flag source pins. |
| `runners` | `node`, `vitest`, `jest`, `pytest`, `cargo`, `go`, `minitest`, `dart`, `<custom>` | Per-runner `tests` globs, `env`, `collector` commands, `prepare`, and runner-specific `mutants` options. |
| `builtInto` | `{ "<source glob>": "<artifact path>" }` | Labels sources compiled into a cross-language artifact (e.g. Rust → `.wasm` loaded in `workerd`). |

## Tiers and brittleness rules

- **Precedence:** title tags (`[critical]`, `[standard]`, `[minor]`) mark individual tests; unknown explicit tags fail `cupel label` rather than being ignored. Empty-token words are invalid. See [SPEC.md section 5](../../spec/SPEC.md).
- **Custom brittleness patterns:** collectors evaluate regex strings against test source and emit `{ "test": "<id>", "kind": "source-text" }` (the pure engine never executes regexes). Mark intentional source pins with `deliberate: true`.
- **Trusted guard policy:** keep `cupel.json` outside a pull request's write scope—the [GitHub Action](../../action/README.md) and `cupel guard --base` read policy from the base commit. Test tier rules with `cupel label --input <file> --config cupel.json --json`.

## Fault testing settings

```json
{
  "mutation": {
    "critical": true,
    "changedLines": true,
    "maxMutants": 200,
    "maxSeconds": 300,
    "reuse": { "ignore": ["docs/**", "**/*.md"] }
  }
}
```

See [Speed & CI](../speed.md) for pull-request, nightly, and CI caching recipes.

## Code tests run through `eval` or `vm`

Under `node:test`, code executed via `vm.runInContext(text, context, { filename: 'public/game.js' })` (relative or absolute filename) is measured automatically. Code run without a filename cannot be mapped back to a file; list those globs in `scope.unmeasured` so they report as unmeasured instead of 0% (files a test *does* measure keep their coverage):

```json
{ "scope": { "unmeasured": ["public/**/*.js"] } }
```

## Code that another language's tests run

When sources in one language compile into an artifact tested by another language (such as Rust crates built into a `.wasm` module loaded by a Worker in `workerd`), map them with `builtInto`:

```json
{ "builtInto": { "crates/wasm/**": "worker/src/core.wasm" } }
```

The `workerd` collector records loaded repository `.wasm` artifacts per test (`loads`). Matching sources with no native coverage then report as `unmeasured` (e.g. `"built into worker/src/core.wasm, which 72 tests load; lines inside WebAssembly are not measured"`), and native Rust faults there are skipped.

### Re-testing Rust faults with artifact-loading tests (`crossRunner`)

Opt in to give surviving Rust faults in shared sources a second chance against tests that load the compiled artifact (capped because each fault rebuilds the artifact):

```json
{
  "runners": {
    "cargo": {
      "mutants": {
        "crossRunner": {
          "sources": "crates/core/**",
          "artifact": "worker/src/core.wasm",
          "build": "sh tools/build-wasm.sh",
          "maxMutants": 20
        }
      }
    }
  }
}
```

In a scratch copy, Cupel plants each fault, runs `build`, and runs test files that loaded `artifact` after one unmutated baseline. Build rejections are skipped; sources that are only `unmeasured` are not re-tested.
