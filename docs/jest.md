# Jest 30.2.0 adapter

**Core full guard**, within the [support matrix](support.md). Actual-runtime
fixtures, installed CLI/MCP and **real-repository ordinary Jest acceptance
passed**. The [pinned jest-junit evidence](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md)
retains all 51 original tests / 4 files, original one-project Node config with
`transform:{}`, and documented `NODE_OPTIONS=--experimental-vm-modules` for its
dependency setup. Both fresh live Git guard controls have exact installed
CLI/MCP report parity; a passing weakened assertion loses one credited kill.
The separate 51 + 2 source-pin controls receive zero kill credit. This real CJS
lane complements the existing TypeScript fixtures; native ESM tests and arbitrary
third-party transforms remain unsupported. Jest selective PR execution is
unsupported and outside the supported first release.

Cupel uses the project's installed Jest. The verified combination is exactly
`jest`, `jest-circus`, and `jest-environment-node` 30.2.0, with one Jest project
and the Node test environment. Cupel adds no Jest product dependency.

Run `cupel report --runs 2` from the project. The adapter reads Jest's effective
config, lists files with Jest, runs the suite twice in separate processes, and
uses a custom Node environment to record V8 precise coverage from setup,
`beforeEach`, body, and `afterEach`. Overlapping concurrent intervals go to
every active test. The two runs are united and variable lines are marked
`coverage.unstable`. Requested rechecks use fresh processes and select exact
IDs, including a single duplicate-name occurrence. Mutants are syntax-checked in a persistent worker stream, scheduled from a
continuous work-stealing queue with per-file baseline deduplication, and given
to a wrapper before the project's transformer inside persistent warm worker
processes (`readConfigs`, per-worker `HasteMap`, and `TestRunner`, up to `jobs`
concurrent workers — 3.3×–4.8× faster), falling back to cold Jest runs for
`globalSetup`/`globalTeardown`, `CUPEL_JEST_COLD=1`, or worker boot failures. A
session-scoped transform cache under `.scratch/` caches untouched files while a
mutant-aware `getCacheKey` busts the cache for each mutated file and run,
keeping the load proof intact; mutant specs are passed via a scratch file
(`CUPEL_JEST_MUTANT_FILE`) rather than environment variables so large sources
never hit OS environment limits. Collection also reduces per-test V8 coverage
compactly in memory. Cupel never modifies project source files.

For each fault, covering files whose tests caught it in the previous input run
first. Next come colocated or mirrored `.test`/`.spec` files named for the faulty
source, then the existing coverage-count and input-duration order. Ordering can
change which catcher is credited before early stop, never the mutant status.

`runners.jest.env` is supported. This verified adapter rejects
`runners.jest.command`, `tests`, `prepare`, and `project` rather than ignoring
them. It also rejects other Jest versions, a custom or per-file environment,
non-circus runners, multiple Jest projects, native ESM test files, worker-thread
tests, parameterized registrations from helper modules, and transformed sources
without an inline map back to the original source. A mapping or result mismatch
is an environment error; no partial input is returned. The project's own
setup files, mocks and transforms remain in its effective Jest configuration.

The actual-runtime fixture is in
`spec/conformance/adapters/jest/`. Install its test-only dependencies with
`npm ci --prefix spec/conformance/adapters/jest`, then run
`CUPEL_REQUIRE_JEST=1 node --test packages/cupel/test/jest-runtime.test.mjs`.
This is a release gate; ordinary test runs explicitly skip these cases when
the fixture has not been installed. The fixture pins Jest and TypeScript to
exact versions and does not add dependencies to `@vibernt/cupel`.
