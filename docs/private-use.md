# Use Cupel from the source checkout

The owner authorized public GitHub source publication under MIT on **2026-10-26**.
npm and PyPI remain unpublished; use the local source or artifact workflow below.
The historical filename of this page preserves existing links.

The [support matrix](support.md) defines JS/TS/Python core ordinary full guard
and bounded Go/Ruby/Rust/Dart preview. Experimental selective PR commands
remain outside the supported first release; their scoped results always have
`wholeGuardPass: false`, and Node 22 selective execution refuses. Full `guard`
is the whole-suite protection path. No generic CI speedup is claimed.

## Choose an executable

Build/install the current **0.9.1 source release** using [the local installation
guide](install.md). Its examples set an absolute `CUPEL` executable in
`.scratch/local-install`. To use the maintainer's retained accepted installation:

```sh
CUPEL="$CUPEL_REPO/.scratch/cupel-install/node_modules/.bin/cupel"
"$CUPEL" --version
```

Check the version and corresponding handoff before relying on that stable path.
It may contain an older artifact. Node 22+ and your project's dependencies must
be on `PATH` or resolvable from the project; Cupel installs no runner.
Jest support is exactly Jest, jest-circus and jest-environment-node **30.2.0**,
one project, Node environment, within [Jest limits](jest.md).

## Review and protect a change

From the Git root of the project being assessed, with `CUPEL` set:

```sh
"$CUPEL" init --write
"$CUPEL" doctor
"$CUPEL" report --runs 2
"$CUPEL" audit --input .cupel/input.json
"$CUPEL" review --input .cupel/input.json --limit 10 --json
```

`init` and `doctor` set up and verify your config and runtimes in under a second
without running tests. Add `--format sarif` on `report`, `audit`, `check`, or
`guard` to emit SARIF 2.1.0 for GitHub Code Scanning or IDE Problems panels.
While iterating on edits, `"$CUPEL" diff` runs a fast scoped check on changed
lines only (`wholeGuardPass: false`).

Read the named tests and their assertions. A `no-unique-evidence` hint is not
proof that a test can be removed. After editing, compare with the commit that
still contains the original protection. For an uncommitted change:

```sh
"$CUPEL" guard --base HEAD --runs 2
```

For an already committed change, supply its actual earlier baseline ref. The
Git archive used for the baseline needs its own prepared dependencies/build;
see [baseline dependencies](cli.md#baseline-dependencies). Keep mutation enabled.
Missing mutation support exits 3; Cupel does not silently select `--no-mutation`.
Exit 1 means a guardrail failed, 2 means invalid usage/input, and 3 means an
environment failure. A person's explicit approval is required for a protected
removal or downgrade. A guard only establishes its measured scope and rules.

Mutation checks source bytes and paths before and after execution. Source changes,
opaque hashes, unsafe/hardlinked paths or missing required `O_NOFOLLOW` filesystem
capability refuse with exit 3 (Windows has no `O_NOFOLLOW`: there the opened file's
identity is checked against its path instead). Current artifact acceptance covers
macOS, Linux and Windows on Node 22.23.3 and 26.7.0 (the hosted CI, from 0.6.0).

## Local MCP and Python

Start the same executable over stdio with the target root:

```sh
"$CUPEL" mcp --root /absolute/path/to/project
```

The [MCP guide](mcp.md) lists client configuration and tools, including
`cupel_doctor` (read-only preflight), `cupel_diff` (fast changed-lines inner
loop, `wholeGuardPass: false`), progress notifications and cancellation. For
report paging, `cupel_report` with `retain: true` returns a `snapshotId`;
subsequent pages from that snapshot are historical report views, with no
collection or mutation. Use a fresh guard for protection checks.

For pytest, use Python 3.12+ with pytest and the installed collector, putting
that environment's `bin` first on `PATH`. The verified interpreter for a handoff
is recorded in its `handoff.json`; do not assume an old temporary environment
still exists. See [installation](install.md) and [Python limits](python.md).

## Artifact provenance

The current source version is **0.9.1** (Python collector **0.5.0**); see the
[changelog](../CHANGELOG.md#091---2026-12-06) for verified `0.9.1`,
[0.9.0](../CHANGELOG.md#090---2026-12-04), and
[0.1.0](../CHANGELOG.md#010---2026-10-27) release archive SHA-256 digests and CI
runs. The 0.1.0 verified handoff is
`.scratch/private-candidate/release-0.1.0/handoff.json`; the stable executable
above contains 0.1.0, with the prior installation retained for rollback. A
source version and the tests of an older artifact do not certify a newly packed
archive. Use its actual handoff and SHA-256 to identify an accepted installation.

The earlier `.scratch/private-candidate/handoff-scope-ALquxx/handoff.json`
describes a **historical private 0.0.0 artifact**. Its Jest-accepted tarball hash
is `c17c2e3814015e277c882addeeb0e1416004fe78051b87360f6500594435c15f`.
It passed **615 Node outcomes on each of Node 26 and Node 22**, **45 Python tests,
no skips**, and **35 Ruby tests / 148 assertions**. Its predecessor is retained
in that handoff's `previous-install/`; the preceding grid handoff is
`.scratch/private-candidate/handoff-grid-IGHL17/handoff.json`.
These records remain historical after the source version/licence changes.
Current source and artifact gates belong in [the support contract](support.md) and [HANDOFF.md](../plans/HANDOFF.md).

The [real-repository ordinary Jest acceptance](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md)
passed on the complete original **51 tests / 4 files**, with **11 valid unsampled
critical mutants killed**, a weakened-assertion negative control and exact live
CLI/MCP parity. Native preview fixture acceptance does not establish native
real-repository acceptance. Hosted Action checks/branch protection remain
unverified. [Selective PR evidence](selective-pr.md) belongs to the separate
experiment and does not expand first-release support.
