# Review and protect a change

<p class="lead">The practical day-to-day workflow for using Cupel in a repository: configure once, audit your suite, iterate quickly on changed lines, and guard every pull request against lost protection.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core: JS · TS · Python</span>
  <span class="badge badge-preview">Preview: Rust · Go · Ruby · Dart · workerd</span>
  <span class="badge">CLI v0.9.2</span>
</div>

The [support matrix](support.md) defines JS/TS/Python core ordinary full guard and bounded Go/Ruby/Rust/Dart preview. Full `guard` is the whole-suite protection path. Experimental selective PR commands remain outside the supported first release; their scoped results always have `wholeGuardPass: false`, Node 22 selective execution refuses, and no generic CI speedup is claimed.

## Daily workflow

<div class="steps">
  <div class="step">
    <span class="step-num">1</span>
    <div class="step-body">
      <strong>Discover config and run preflight (&lt; 1 s)</strong>
      <span>Generate a minimal <code>cupel.json</code> for your detected runners and check runtimes, collectors, and mutators without running tests.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">2</span>
    <div class="step-body">
      <strong>Collect a baseline and audit the suite</strong>
      <span>Run <code>cupel report</code> once to save <code>.cupel/input.json</code>, then read <code>cupel audit</code> (or <code>cupel review</code> for candidate evidence packs) before touching any test.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">3</span>
    <div class="step-body">
      <strong>Iterate fast with <code>cupel diff</code></strong>
      <span>While editing, check only changed lines and their covering test files (<code>wholeGuardPass: false</code>).</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">4</span>
    <div class="step-body">
      <strong>Guard the change against a trusted baseline</strong>
      <span>Run <code>cupel guard --base HEAD</code> (or your base branch) to verify no coverage or critical fault catch was lost (including <code>killed → timeout</code> regressions)—even when every test still passes—and review the certifying <code>witness</code> summary for any unproven assumptions.</span>
    </div>
  </div>
</div>

From the Git root of the project being assessed (with `cupel` installed via the [install guide](install.md)):

```sh
# 1. Setup & preflight (no tests executed)
cupel init --write
cupel doctor

# 2. Full baseline report, six-question audit, and review pack
cupel report --runs 2
cupel audit --input .cupel/input.json
cupel review --input .cupel/input.json --limit 10 --json

# 3. Fast inner loop while editing (scoped, wholeGuardPass: false)
cupel diff

# 4. Whole-suite guard before committing or merging
cupel guard --base HEAD --runs 2
```

Add `--format sarif` on `report`, `audit`, `check`, or `guard` to emit SARIF 2.1.0 for GitHub Code Scanning or IDE Problems panels.

<div class="callout callout-warn">
  <strong>Keep mutation enabled and review before removing</strong>
  Read the named tests and their assertions. A <code>no-unique-evidence</code> hint is never proof that a test can be deleted. Missing mutation support exits <code>3</code>; Cupel does not silently drop down to <code>--no-mutation</code>. A person's explicit approval is required for removing or downgrading a critical test.
</div>

## Choosing the baseline and exit codes

- **Uncommitted changes:** compare with `cupel guard --base HEAD --runs 2`.
- **Committed branch / pull request:** supply the earlier baseline ref (`--base origin/main`) or a trusted main-branch input (`--base-input .cupel/main.json --changed origin/main`).
- **Baseline dependencies:** `guard --base <ref>` unpacks a clean `git archive` that has no ignored `node_modules` or build output; prepare dependencies explicitly (see [baseline dependencies](cli.md#baseline-dependencies)).

| Exit code | Meaning |
| --- | --- |
| `0` | Passed within the measured scope and rules. |
| `1` | Guardrail or check failed (lost coverage, lost critical kill, or unapproved critical removal/downgrade). |
| `2` | Invalid usage, config, or input. |
| `3` | Environment failure (missing runner/mutator, runtime mismatch, source modified mid-run, unsafe/hardlinked path, or missing `O_NOFOLLOW` on POSIX). |

Mutation verifies source bytes and paths before and after execution (on Windows, which lacks `O_NOFOLLOW`, the opened file's identity is checked against its path). Current artifact acceptance covers macOS, Linux, and Windows on Node 22.23.3 and 26.7.0 (hosted CI from 0.6.0).

## Using with coding agents (MCP) and Python

Start the local MCP server over stdio targeting your repository or monorepo package:

```sh
cupel mcp --root /absolute/path/to/project
```

The [MCP guide](mcp.md) covers Claude Code, Cursor, and Codex setup plus all tools—including `cupel_doctor` (read-only preflight), `cupel_diff` (fast changed-lines loop, `wholeGuardPass: false`), progress streaming, and cancellation. For paging large reports, `cupel_report` with `retain: true` returns a `snapshotId` for historical page views (no collection or mutation); always run a fresh `cupel_guard` for protection decisions.

For pytest projects, use Python **3.12+** with `pytest` and the installed `vibernt-cupel` collector (`bin` first on `PATH`, or `runners.pytest.collector` in `cupel.json`). See [Install](install.md) and [Python & pytest](python.md). For Jest projects, support is exact Jest, `jest-circus`, and `jest-environment-node` **30.2.0**, one project, Node environment; see [Jest](jest.md).

## Artifact provenance

<div class="callout callout-info">
  <strong>Source release vs. installed artifact</strong>
  The owner authorized public GitHub source publication under MIT on <strong>2026-10-26</strong>; npm and PyPI remain unpublished. The current source version is <strong>0.9.2</strong> (Python collector <strong>0.5.0</strong>). See <a href="https://github.com/Vibernt/cupel/blob/main/CHANGELOG.md#092---2026-12-08">CHANGELOG.md</a> for verified <code>0.9.2</code>, <code>0.9.1</code>, <code>0.9.0</code>, and <code>0.1.0</code> archive SHA-256 digests.
</div>

<details>
<summary>Maintainer retained install path &amp; historical provenance records (0.0.0 / 0.1.0)</summary>

Build/install the current **0.9.2 source release** using [the local installation guide](install.md), which installs to `.scratch/local-install`. To use a maintainer's retained local installation:

```sh
CUPEL="$CUPEL_REPO/.scratch/cupel-install/node_modules/.bin/cupel"
"$CUPEL" --version
```

Check the version and corresponding handoff before relying on that stable path—it may contain an older artifact. The 0.1.0 verified handoff is `.scratch/private-candidate/release-0.1.0/handoff.json` (the stable executable above contains 0.1.0, with the prior installation retained for rollback). A source version and the tests of an older artifact do not certify a newly packed archive; use its actual handoff and SHA-256.

The earlier `.scratch/private-candidate/handoff-scope-ALquxx/handoff.json` describes a **historical private 0.0.0 artifact**. Its Jest-accepted tarball hash is `c17c2e3814015e277c882addeeb0e1416004fe78051b87360f6500594435c15f`. It passed **615 Node outcomes on each of Node 26 and Node 22**, **45 Python tests, no skips**, and **35 Ruby tests / 148 assertions**. Its predecessor is retained in that handoff's `previous-install/`; the preceding grid handoff is `.scratch/private-candidate/handoff-grid-IGHL17/handoff.json`. These records remain historical after the source version/licence changes. Current source and artifact gates belong in [the support contract](support.md) and [HANDOFF.md](../plans/HANDOFF.md).

The [real-repository ordinary Jest acceptance](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md) passed on the complete original **51 tests / 4 files**, with **11 valid unsampled critical mutants killed**, a weakened-assertion negative control, and exact live CLI/MCP parity. Native preview fixture acceptance does not establish native real-repository acceptance. Hosted Action checks/branch protection remain unverified. [Selective PR evidence](selective-pr.md) belongs to the separate experiment and does not expand first-release support.

The historical filename (`private-use.md`) is preserved so existing documentation links remain valid.

</details>
