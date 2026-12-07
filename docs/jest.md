# Jest

<p class="lead">Core full-guard runner for Jest 30.2.0 (single project, Node environment), with warm worker pools (3.3×–4.8× faster) and a mutant-aware session transform cache.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core runner</span>
  <span class="badge">Jest 30.2.0 (circus · node)</span>
  <span class="badge">Real-repo accepted</span>
  <span class="badge">Linux · macOS · Windows</span>
</div>

**Core full guard**, within the [support matrix](support.md). Cupel uses your project's installed Jest and adds no Jest dependency of its own. The verified combination is exact `jest`, `jest-circus`, and `jest-environment-node` **30.2.0**, single Jest project, Node environment.

## Quick start and configuration

Run directly from a Jest project root:

```sh
cupel report --runs 2
```

Cupel reads Jest's effective configuration (keeping your setup files, mocks, and transforms) and supports `runners.jest.env` in `cupel.json`:

```json
{
  "runners": {
    "jest": {
      "env": { "NODE_ENV": "test" }
    }
  }
}
```

## Collection and fault testing

- **Per-test collection:** lists files via Jest, runs the suite twice in separate processes, and uses a custom Node environment to record precise V8 coverage across setup, `beforeEach`, body, and `afterEach` (reducing V8 coverage compactly in memory). Overlapping concurrent intervals are attributed to every active test; lines that vary across runs land in `coverage.unstable`. Rechecks run in fresh processes selecting exact test IDs (including single duplicate-name occurrences).
- **Warm worker pools & transform cache:** mutants are syntax-checked in a persistent worker stream, pulled from a continuous work-stealing queue with per-file baseline deduplication, and served through a transform wrapper inside persistent warm workers (`readConfigs`, per-worker `HasteMap`, and `TestRunner` — **3.3×–4.8× faster**). A session-scoped transform cache under `.scratch/` caches untouched files while a mutant-aware `getCacheKey` busts the cache for each mutated file and run.
- **Safe mutant transfer & cold fallback:** mutant specs pass via a scratch file (`CUPEL_JEST_MUTANT_FILE`) instead of environment variables (avoiding OS `E2BIG` / Windows 32 KB limits). `globalSetup`/`globalTeardown`, `CUPEL_JEST_COLD=1`, or worker boot failures fall back automatically to cold Jest runs. Project source files are never modified.
- **Catch-history order:** covering files that caught the fault previously run first, followed by colocated/mirrored `.test`/`.spec` files, then coverage-count and input-duration order.

## Explicit refusals and limits

Rather than silently misreporting coverage or kills, Cupel refuses unsupported Jest configurations with exit 3:

| Refused setting or pattern | Reason |
| --- | --- |
| `runners.jest.command`, `tests`, `prepare`, `project` | Rejected explicitly instead of being ignored. |
| Jest versions other than `30.2.0` | Only `jest`, `jest-circus`, and `jest-environment-node` `30.2.0` are verified. |
| Custom / per-file environments, non-circus runners, multi-project configs | Outside the single-project Node environment boundary. |
| Native ESM test files, worker-thread tests, helper-registered parameterized rows | Outside the verified CommonJS / TypeScript adapter boundary. |
| Transformed sources without an inline source map | Mapping or result mismatch is an environment error; no partial input is returned. |
| Jest selective PR execution | Unsupported and outside the supported first release. |

## Verification & maintainer fixture

**Real-repository ordinary Jest acceptance passed** on the complete pinned `jest-junit` lane ([2026-10-26-jest-acceptance.md](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md)): all **51 original tests / 4 files**, original one-project Node config with `transform:{}`, and `NODE_OPTIONS=--experimental-vm-modules` for its dependencies. Both live Git guard controls matched installed CLI/MCP reports identically, a weakened assertion lost one credited kill, and separate 51 + 2 source-pin controls received zero kill credit.

<details>
<summary>Maintainer actual-runtime fixture command</summary>

The actual-runtime fixture lives in `spec/conformance/adapters/jest/` (pins Jest and TypeScript without adding dependencies to `@vibernt/cupel`):

```sh
npm ci --prefix spec/conformance/adapters/jest
CUPEL_REQUIRE_JEST=1 node --test packages/cupel/test/jest-runtime.test.mjs
```

Ordinary test runs skip these cases when the fixture's dependencies are not installed.

</details>
