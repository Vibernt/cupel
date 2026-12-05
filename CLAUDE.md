@AGENTS.md

## Code map

- `plans/`: architecture (`ARCHITECTURE.md`), decisions (`DECISIONS.md`), and handoff (`HANDOFF.md`). Read before changing scope.
- `spec/`: `cupel-spec/1`, plus conformance cases in `spec/conformance/`.
- `packages/cupel/`: the JS implementation (Node 22+, ESM, no dependencies). The CLI is in `bin/cupel.mjs`, the library in `src/`, the Dart helper in `dart/`, and the tests in `test/`.
- `packages/cupel-py/`: the pytest collector (stdlib only). The code is in `src/vibernt_cupel/`.
- `packages/cupel-ruby/`: the Ruby/Minitest collector (`bin/`, `lib/`, `test/`).
- `docs/`: user & extension documentation and the 25-page static site (`docs/site/`, built by `scripts/site/`).
- `action/`: the GitHub Action (M5).
- `bench/`: isolated Docker benchmark harness (`run.mjs`, `report.mjs`, `BENCHMARK.md`).
- `scripts/check.mjs`: repository rule checks (no network, determinism, pinned deps, still private).
- `.scratch/`: git-ignored scratch copies and test artifacts.

## Commands

```bash
npm run check      # repository rule checks
npm test           # Node tests, quiet
npm run test:py    # Python tests
npm run test:ruby  # Ruby tests
npm run verify     # all of the above; runs before every push via .githooks/pre-push
```

Hosted CI runs on GitHub Actions (`.github/workflows/ci.yml` across Linux, macOS, and Windows on Node 22 and 26, plus `.github/workflows/pages.yml` for the docs site). Enable the local pre-push hook once per clone with `git config core.hooksPath .githooks`.
