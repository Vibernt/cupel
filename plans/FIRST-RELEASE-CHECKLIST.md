# First release (`0.1.0`): scope, runner matrix, and candidate gates

*Consolidated historical record of the `0.1.0` first-release checklist, source release readiness, and seven-runner completion matrix (for `0.9.0` current state, see [HANDOFF.md](HANDOFF.md) and [CHANGELOG.md](../CHANGELOG.md)).*

Owner direction: **2026-10-26**. Scope is frozen as JS/TS/Python core full guard,
bounded Go/Ruby/Rust preview, and experimental selective PR outside the
supported first release. The authoritative [support matrix](../docs/support.md)
defines exact versions and limits. The owner authorized public GitHub source
publication for **Vibernt/cupel**, version **0.1.0 / MIT**, on **2026-10-26**.
Registry uploads, publishing tags/releases and social posting remain separate
approval decisions. L1–L7 stay locked; historical spike outcomes are preserved.

## Frozen scope

Core covers the deterministic engine, CLI, local MCP, report/review/check and
ordinary full guard for node:test on Node 22+, Vitest **4.1.11 / 5.0.1**, narrow
Jest **30.2.0** (jest-circus / jest-environment-node **30.2.0**), and pytest on
Python **3.12+**. The exact Node gates are **22.23.3 / 26.7.0**; installed
Python evidence is **3.14.8 / pytest 9.1.1**. Existing runtime and transform
restrictions apply. [Real-repository ordinary Jest acceptance](results/2026-10-26-jest-acceptance.md)
passed for the historical private 0.0.0 artifact on the complete 51-test / 4-file
jest-junit lane with its original config and documented VM-module dependency
setup. The accepted historical 0.0.0 tarball SHA-256 is
`c17c2e3814015e277c882addeeb0e1416004fe78051b87360f6500594435c15f`.

Go **1.27.1**, MRI **4.0.7 / Minitest 6.0.0**, and closed-grammar macOS
Rust/Cargo **1.97.1** were frozen at `0.1.0` as bounded preview (Dart & Flutter
joined later in `0.7.0`). They have installed fixture evidence; their
real-repository acceptance is unrun. Broader language claims require those
additional gates. Preview is not a claim of general native-language support.

Node **26.7.0** experimental CLI/MCP selective commands remain available.
Their warnings, refusals and scoped results stay visible; Node 22 selective
execution refuses. Selective execution is outside the supported first release,
including unfinished Jest/Vitest/pytest/native profiles. Full guard remains the
whole-suite protection path. No generic CI speedup or hosted required-check
claim is included.

## Seven-runner capability and selective-PR boundary (`0.1.0`)

| Runner | Collection / mutation / ordinary guard | Selective PR |
| --- | --- | --- |
| node:test | Core full guard; Node 22 ordinary gates pass | Node 26.7.0 v2 installed CLI/MCP accepted; 65-test derived Express acceptance passes with 7 explicit TSX exclusions; Node 22 selective refuses |
| Jest 30.2.0 | Core full guard, narrow collection/mutation/guard; pinned real Jest acceptance passed (2026-10-26) | Pure-JS resolver choice resolved ([S29](spikes/S29.md)); blocked by eager watcher/cache and mutable-stack trust defect; no promotion |
| Vitest 4.1.11, 5.0.1 | Core full guard; tested collection/mutation/guard support | Requires separately pinned parent/worker and transform bridges; unsupported |
| pytest, Python 3.12+ | Core full guard; whole-file mutation identity checks ([S21](spikes/S21.md)) | Blocked after [S28](spikes/S28.md): native callable recovery, raw directory-entry descriptors and statvfs bypass trace |
| Go 1.27.1, bounded pure Go | Bounded preview: AST/overlay mutation and confirmation ([S20](spikes/S20.md)); fixture gates pass; real-repository acceptance unrun | Blocked: complete native I/O enforcement unproved |
| MRI 4.0.7 / Minitest 6.0.0 | Bounded preview: in-memory mutation and confirmation ([S22](spikes/S22.md)); fixture gates pass; real-repository acceptance unrun | Blocked: complete native I/O enforcement unproved |
| Cargo / Rust 1.97.1 | Bounded preview: closed-grammar stdlib-only mutation/confirmation on aarch64 macOS pass fixture gates; real repository unrun; broader Rust unsupported | Blocked: complete native I/O enforcement unproved |

Completion rules: report collection, mutation, survivor confirmation, full guard,
and selective profile support independently; an explicit refusal is safety
behavior, not completion of a missing runner. Scoped PR results never establish a
whole-suite guard pass (`wholeGuardPass: false`).

## `0.1.0 / MIT` candidate acceptance & release gates

Its artifact acceptance ran as a private candidate before public GitHub source
authorization (`vibernt-cupel-0.1.0.tgz` SHA-256
`ed2361a2c0dc6f0c9faaac317ad8cf480906aacd725febcd0d1cde4461ab14a4`;
`vibernt_cupel-0.1.0-py3-none-any.whl` SHA-256
`cf91eeb46dcdbbe1f498ad2ee5292f00b519b3fd8f1ffa994682bb450dbed917`). Full Node 26
verify and Node 22 tests passed **630 Node tests each, zero skips**, plus **45 Python
tests** and **35 Ruby tests / 148 assertions**, with zero skips. Required
Jest/native/package gates ran, including fresh controls on `jest-junit`
(`f33e1f2c5bfb80e300cb5ed5734503d5d17f8ef0`: 51/51 tests, 11/11 critical kills,
exit 0 -> 1 on weakened control, exact CLI/MCP parity). Its local handoff is
`.scratch/private-candidate/release-0.1.0/handoff.json`; earlier private
handoffs (`handoff-grid-IGHL17`, `handoff-scope-ALquxx`, `handoff-s17s18-t7sjeq6w`)
and historical S12/S12b/S16–S19 optimization checkpoints ([performance flow](PERFORMANCE-FLOW.md))
remain immutable historical evidence.

1. **Reviewed commit.** Commit intended source/docs/tests/legal assets with the
   required trailer after inspecting staged paths and diff. No scratch,
   dependency, credential or packaged archive material enters Git.
2. **Public GitHub source launch authorized.** Publish only the reviewed source
   commit to `Vibernt/cupel` and verify repository visibility/licence and the
   documented source installation. The owner's **2026-10-26** approval fulfills
   L6 for GitHub repository visibility; no further source-visibility approval is
   required for that request.
3. **Registry and posting approval remain separate.** npm and PyPI are
   unpublished. Retain npm `private: true` and Python `Private :: Do Not Upload`.
   Registry uploads, publishing tags/releases and posting prepared launch copy
   need separate explicit owner approval.

Hosted Action enforcement/branch protection is unverified and outside this
release claim. If it is later advertised, first run the wrapper as an actual
required check in an authorized private repository with trusted base config,
passing/failing controls and branch enforcement. Local wrapper tests establish
only local behavior.

## Separate feature queue

Selective profile completion, native real-repository promotion, a Rust engine
port, further caching research and generic performance claims are not gates for
this frozen supported scope. Their historical failures and limits remain visible.
