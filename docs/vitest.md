# Vitest collection

Core ordinary full guard follows the [support matrix](support.md), with tested
Vitest **4.1.11 / 5.0.1**. Cupel uses the project's installed Vitest; version 3 is
recognized but has no local runtime acceptance. It detects Vitest from a `vitest` dependency, `vitest.config.*`, a `vite.config.*` with a `test` block, or `runners.vitest` in `cupel.json`. A plain Node project keeps node:test.

`cupel report` runs `vitest run` with the `forks` pool, a setup hook and a reporter. Vitest's own coverage is disabled. The hook uses an in-process inspector session to take precise V8 coverage at test boundaries; the collector maps ranges from Vite's evaluated code through its inline source map to original lines. TypeScript-only lines do not count as coverable. The input holds individual tests, `test.each` rows sharing a unit, tags, durations, source hashes, per-test coverage, setup coverage, brittleness and shapes.

Mutation runs for Vitest projects with the same critical, changed-line, targeted-unit, cap, seed, timeout, and survivor-confirmation settings as node:test. Candidate mutants are syntax-checked in a single persistent worker stream, and workers pull faults from a continuous work-stealing queue with per-file unmutated baseline deduplication. Cupel selects test files from collected coverage and, for Vitest 4 and 5, executes faults in persistent warm worker processes (`createVitest` + `vitest.invalidateFile` + `runTestSpecifications`, up to `jobs` concurrent workers) so Vite's module graph stays warm across faults (2.9×–5.0× faster); Vitest 3, custom `runners.vitest.command`, `CUPEL_VITEST_COLD=1`, or worker boot failures fall back automatically to cold `vitest run --pool=forks`, and any worker that times out or crashes is killed and recycled. Files containing tests that caught the same fault in the previous input run first, followed by colocated or mirrored `.test`/`.spec` files named for the faulty source, then the existing coverage-count and input-duration order. This ordering can change catcher credit before early stop, never the mutant status. A temporary wrapper loads the project's Vitest or Vite config and adds a pre-load plugin that serves each mutant in memory. The plugin records whether the source was loaded; a mutant never loaded by a selected test is an error, and when no fault loads at all across several files the run stops with a setup error instead. Cupel's runs turn off Vitest's on-disk module cache (`fsModuleCache`, on by default in Vitest 5), which would otherwise serve the cached original module and bypass the plugin. A kill requires a test that passed in the input to report failure. `--evidence` also re-checks and targets Vitest units.

For `.ts`, `.mts`, and `.cts`, mutation sites come from the shared lexer after `module.stripTypeScriptTypes`; edits are applied to the original source at the same offsets. For `.tsx` and `.jsx`, Cupel uses `createScanner` from the project's own resolvable `typescript` package for coverable lines and mutation sites. When TypeScript is absent, each JSX/TSX source is listed as not measured (`unmeasured` in the input, with the cause) and logged once; reports count it beside the coverage percentage and never as uncovered. The same holds for a source Cupel cannot read, and for one whose coverage cannot be mapped back through a source map. Declaration files (`.d.ts`, `.d.mts`, `.d.cts`) are not sources. If a resolved package does not expose the scanner API, Cupel reports that error. Cupel has no TypeScript dependency of its own.

All Vitest cache and generated config files go under the project's `.scratch/` directory and are removed after collection. Cupel does not download Vitest. If it is not resolvable from the project root, collection fails with a cause.

Optional `cupel.json` settings:

```json
{
  "runners": {
    "vitest": {
      "tests": "tests/**/*.test.ts",
      "command": "node ./node_modules/vitest/vitest.mjs"
    }
  }
}
```

`tests` narrows test file discovery; `command` replaces the executable portion of the run command. It accepts quoted paths with spaces, then Cupel adds `run`, the generated config, reporter, pool and selected files. `runners.vitest.env` supplies test-run environment variables. Cupel still resolves Vitest from the project root to verify its version and load the matching test APIs.

The collector has a programmatic interface: `collectVitest({ root, config, files, runs, recheck, log })`. `recheck` selects a unit with `vitest run <file> -t <full name>` in its own process and replaces its shared-run coverage only when all rows execute with their original status.

Current limits: Vitest 3 is version-detected but has not been run locally. Re-checks mark tests that spawn Node but do not yet add child-process coverage to their line sets.
