# Vitest

<p class="lead">Core full-guard runner for Vitest 4 and 5, using persistent warm worker pools (2.9×–5.0× faster) and an in-memory Vite plugin that never modifies project files.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core runner</span>
  <span class="badge">Vitest 4.1.11 · 5.0.1</span>
  <span class="badge">Linux · macOS · Windows</span>
</div>

Core ordinary full guard follows the [support matrix](support.md), tested with Vitest **4.1.11** and **5.0.1** (Vitest 3 is version-detected but has no local runtime acceptance). Cupel uses your project's installed Vitest and never downloads it.

## Auto-detection and configuration

Cupel auto-detects Vitest from a `vitest` dependency, `vitest.config.*`, a `vite.config.*` containing a `test` block, or `runners.vitest` in `cupel.json`. Plain Node projects keep `node:test`.

Optional `cupel.json` settings:

```json
{
  "runners": {
    "vitest": {
      "tests": "tests/**/*.test.ts",
      "command": "node ./node_modules/vitest/vitest.mjs",
      "env": { "NODE_ENV": "test" }
    }
  }
}
```

| Option | Purpose |
| --- | --- |
| `runners.vitest.tests` | Glob narrowing test file discovery. |
| `runners.vitest.command` | Custom executable prefix (supports quoted paths with spaces); Cupel appends `run`, generated config, reporter, pool, and selected files. |
| `runners.vitest.env` | Additional environment variables passed to Vitest runs. |

Cupel still resolves Vitest from the project root to verify its version and load matching test APIs. Temporary configs and caches live under `.scratch/` and are cleaned up after each run.

## Collection

`cupel report` runs `vitest run` using the `forks` pool, a setup hook, and a custom reporter (Vitest's own coverage is disabled):

- **Exact per-test boundaries:** an in-process V8 inspector session captures precise coverage at test boundaries and maps Vite's evaluated ranges back to original lines through inline source maps.
- **Rich evidence:** captures individual tests, `test.each` rows sharing a unit, tags, durations, source hashes, setup coverage, brittleness findings, and body shapes.
- **TypeScript & JSX:** TypeScript-only lines are excluded from coverable lines. `.ts`/`.mts`/`.cts` use `module.stripTypeScriptTypes` with the shared lexer; `.tsx`/`.jsx` use `createScanner` from your project's resolvable `typescript` package (no Cupel TypeScript dependency). Missing `typescript`, unreadable files, or unmappable source maps list the file under `unmeasured` (never as 0%). Declaration files (`.d.ts`, `.d.mts`, `.d.cts`) are excluded.
- **Programmatic API:** `collectVitest({ root, config, files, runs, recheck, log })` re-checks individual units via `vitest run <file> -t <full name>` in isolation and replaces shared-run coverage only when all rows match their original status.

## Fault testing

Vitest mutation honours the same `critical`, `changedLines`, `maxMutants`, `maxSeconds`, `seed`, timeout, reuse, and survivor-confirmation settings as `node:test`:

- **Warm worker pools (Vitest 4/5):** runs faults in persistent worker processes (`createVitest` + `vitest.invalidateFile` + `runTestSpecifications`, up to `jobs` workers) so Vite's module graph stays warm (**2.9×–5.0× faster**). Timed-out or crashed workers are killed and recycled.
- **Automatic cold fallback:** Vitest 3, custom `runners.vitest.command`, `CUPEL_VITEST_COLD=1`, or worker boot failures fall back automatically to cold `vitest run --pool=forks`.
- **Fast scheduling:** candidate mutants are syntax-checked in one persistent worker stream and pulled from a continuous work-stealing queue with per-file unmutated baseline deduplication.
- **Catch-history order:** covering files that caught the fault in the prior input run first, then colocated/mirrored `.test`/`.spec` files, then coverage-count and duration order.
- **In-memory plugin & Vitest 5 cache guard:** a temporary wrapper loads your Vite/Vitest config, adds a pre-load plugin serving each mutant in memory, and disables Vitest 5's `fsModuleCache` (which would otherwise serve stale disk bytecode). Every mutant must prove it loaded; if no fault loads across multiple files, Cupel stops with a setup error.
- **Credit rule:** a kill requires a test that passed in the collected input to report failure. `--evidence` also re-checks and targets Vitest units.

## Limits

<div class="callout callout-warn">
  <strong>Current boundaries</strong>
  <ul>
    <li>Vitest 3 is recognized by version but has not been runtime-verified locally.</li>
    <li>Re-checks flag tests that spawn child Node processes but do not yet merge child-process coverage into their line sets.</li>
    <li>If Vitest is not resolvable from the project root, collection exits 3 with the cause.</li>
  </ul>
</div>
