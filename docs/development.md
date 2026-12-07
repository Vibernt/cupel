# Development & CI

<p class="lead">Contributor guide for testing Cupel locally, running required runner fixture gates, inspecting hosted CI, and building the documentation site.</p>

<div class="meta-bar">
  <span class="badge">Contributors</span>
  <span class="badge">Node 22+ · Zero build step</span>
  <span class="badge">6-job Hosted CI</span>
</div>

Read [CONTRIBUTING.md](../CONTRIBUTING.md) and the [support matrix](support.md) first. The JavaScript source runs directly on Node 22+ with no build step and zero product npm dependencies. Never install tools implicitly after a failing test or treat a skip as acceptance.

## Everyday checks

From the repository root:

```sh
npm run -s check
node --test packages/cupel/test/release-support.test.mjs
npm test
npm run -s test:py
npm run -s test:ruby
```

- Run individual test files (`node --test packages/cupel/test/<file>.test.mjs`) while iterating.
- `npm run verify` runs `check`, `npm test`, `test:py`, and `test:ruby` in order and is enforced by `.githooks/pre-push` before every push to `main`.
- `test:py` runs `python3 -m unittest` (POSIX) / `python -m unittest` (Windows); `test:ruby` requires Minitest and skips if Ruby is absent. Always inspect output for skips, and never modify read-only reference repositories (`/Users/vid/vibernt/codecrystal`, compat symlink `~/codecrystal`, or `/Users/vid/vibernt/assay`).

### Local multi-runtime notes

- **Restricted Rust (`backend: "cupel-rust"`):** requires Homebrew Rust/Cargo **1.97.1** and matching LLVM tools on `aarch64-apple-darwin` (Cupel auto-resolves keg-only Homebrew LLVM matching `rustc`'s LLVM major version).
- **Selective PR tests on Node 22 hosts:** require Node **26.7.0+** (`packages/cupel/test/support/node-paths.mjs` resolves canonical Node 26/22 binaries dynamically; override via `CUPEL_PR_NODE`, `CUPEL_TEST_NODE26`, `CUPEL_TEST_NODE22`):

```sh
CUPEL_PR_NODE=/opt/homebrew/bin/node \
  PATH=/opt/homebrew/opt/node@22/bin:$PATH npm test
```

## Runner fixture gates

Missing tooling must be prepared explicitly—no alternate runtime, reduced inventory, or coverage-only mode satisfies a gate:

| Tooling | Ordinary behavior | Required acceptance gate |
| --- | --- | --- |
| **Jest** | Skips when fixture deps are absent. | `npm ci --prefix spec/conformance/adapters/jest`, then `CUPEL_REQUIRE_JEST=1 node --test packages/cupel/test/jest-runtime.test.mjs`. |
| **Vitest** | Uses `CUPEL_TEST_VITEST4_MODULES` / `CUPEL_TEST_VITEST5_MODULES` (defaulting to maintainer read-only CodeCrystal `node_modules`). | Both Vitest **4.1.11** and **5.0.1** must execute (inspect for skips). |
| **Python** | Uses `CUPEL_TEST_PYTHON` (defaulting to maintainer read-only CodeCrystal Python). | Actual pytest fixtures must execute on Python 3.12+ (CI uses Python 3.14 / pytest 9.1.1). |
| **Go & Ruby** | Native CLI cases skip without exact Go 1.27.1 or MRI 4.0.7 / Minitest 6.0.0. | `CUPEL_REQUIRE_NATIVE_MUTATION=1` turns skips into failures. |
| **Rust** | Portable rustup/Homebrew coverage & `cargo-mutants` run when available; restricted backend skips if profile absent. | `CUPEL_REQUIRE_RESTRICTED_RUST=1` on the exact Homebrew `aarch64-apple-darwin` profile ([Rust](rust.md)). |

## Hosted CI

`.github/workflows/ci.yml` runs on pushes to `main`, PRs, manual dispatches, and nightly across **Ubuntu, macOS and Windows** with Node **22.23.3** and **26.7.0** (6-job matrix, read-only permissions, uploads `.scratch` on failure).

Each job installs exact versions from `scripts/ci-tools/` lockfiles: Go **1.27.1**, Ruby **4.0.7** / Minitest **6.0.0**, Python **3.14** / pytest **9.1.1** / setuptools **80.9.0**, rustup Rust/Cargo **1.97.1** + `llvm-tools-preview`, `cargo-mutants` **27.1.0**, Jest **30.2.0**, Vitest **4.1.11** & **5.0.1**, TypeScript **5.9.3**, React **19.2.0**, and Miniflare **5.20261101.0-beta**.

CI enforces explicit acceptance gates so missing prerequisites fail instead of skipping:
- `CUPEL_REQUIRE_NATIVE_MUTATION=1` (Go & Ruby fixtures)
- `CUPEL_REQUIRE_JEST=1` (Jest runtime fixture)
- `CUPEL_REQUIRE_PACKAGE_SMOKE=1`, `CUPEL_REQUIRE_RUBY_SMOKE=1`, `CUPEL_REQUIRE_GO_SMOKE=1` (installed-artifact acceptance)

Env vars exported by CI: `CUPEL_TEST_NODE22`, `CUPEL_TEST_NODE26`, `CUPEL_PR_NODE`, `CUPEL_CARGO_MUTANTS`, `CUPEL_TEST_MINIFLARE`, `CUPEL_TEST_PYTHON`, `CUPEL_PACKAGE_PYTHON`, `CUPEL_PACKAGE_WHEELS`, `CUPEL_JEST_MODULES`, `CUPEL_TEST_VITEST4_MODULES`, `CUPEL_TEST_VITEST5_MODULES`. The only host-profile skip in CI is restricted `backend: "cupel-rust"` (Homebrew-only; rustup 1.97.1 is not equivalent). Go mutation is POSIX-only by contract, so Windows Go mutation cases expose that refusal explicitly.

## Installed artifact gates

Run full offline npm tarball + Python wheel smoke after preparing its explicit tools:

```sh
CUPEL_REQUIRE_PACKAGE_SMOKE=1 \
CUPEL_REQUIRE_RUBY_SMOKE=1 \
CUPEL_REQUIRE_GO_SMOKE=1 \
CUPEL_REQUIRE_RESTRICTED_RUST=1 \
CUPEL_PR_NODE=/opt/homebrew/bin/node \
node --test scripts/package-smoke.test.mjs
```

`CUPEL_REQUIRE_PACKAGE_SMOKE=1` expects prepared local tools (or overrides via `CUPEL_PACKAGE_PYTHON`, `CUPEL_PACKAGE_WHEELS`, `CUPEL_JEST_MODULES`):
- `.scratch/package-tools/runtime/bin/python` with setuptools **80.9.0**, pytest **9.1.1**, and pip;
- `.scratch/package-tools/wheels` with pytest and complete offline dependency wheels;
- `.scratch/jest-runtime/node_modules` with Jest **30.2.0**.

Each run writes to a fresh `.scratch/package-smoke/run-*/` without overwriting prior outputs. Inspect `result.json` and `python-result.json` when running without gate flags.

## Documentation checks

```sh
node --test packages/cupel/test/release-support.test.mjs \
  packages/cupel/test/release-support-source.test.mjs \
  scripts/site/build.test.mjs
node scripts/site/build.mjs
```

These verify support tiers, accepted evidence, source/licence wording, local links, CLI/MCP scope text, and a byte-identical build of all 25 static documentation pages (`docs/site/nav.json`) with zero broken links or missing anchors.
