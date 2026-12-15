# Decisions

## Locked (owner, 2026-10-21)

| Id | Decision |
|---|---|
| L1 | Name: **Cupel**. npm `@vibernt/cupel` (command `cupel`), PyPI `vibernt-cupel`, GitHub `Vibernt/cupel` |
| L2 | Open source. CLI, local MCP server and GitHub Action only. No UI, no hosted service, no analytics, no telemetry |
| L3 | Built fully independent first; Vibernt Assay and CodeCrystal integrate later (opt-in connectors) |
| L4 | Deterministic: no model calls inside Cupel |
| L5 | The guard runs in CI, outside the agent's write scope; people approve retirements and anything critical |
| L6 | Repository starts **private** and becomes public only at launch, on the owner's approval. Publishing to npm or PyPI also needs the owner's approval |
| L7 | Do not use the Fable model for this work unless the owner asks |

## Decided

| Id | Decision | Date |
|---|---|---|
| D2 | Licence: **MIT** for first-party Cupel code. `LICENSE` is canonical; `NOTICE` records attribution and separate third-party provenance. Supersedes the original Apache-2.0 choice; see the owner decision below. | 2026-10-26 (owner) |
| D7 | Coverage granularity: **per-test is the v1 default for node:test.** One ordinary `node --test` run with an `--import` preload takes in-process V8 precise coverage (`node:inspector` `Session.connect()`, no port) between tests: about 1.4× a plain run on Assay (spike S2). Per-file is the fallback, when the hook cannot attach, and the report's summary level. Per-test processes (`--test-name-pattern`, 4–11×) only re-check retire candidates and tests that spawn node, which removes the in-process method's first-touch bias and child-process blind spot. The data model keys coverage by test id with `granularity: "file" \| "test"`. The default scope is the whole repository minus `tests/`, `node_modules` and dot-directories (spike S1). Verified on Node 22.23.3: hooks, counter reset and per-test attribution behave as on 26. Line sets differ slightly between Node versions, so `guard` must collect base and head on the same runtime | 2026-10-21, from S1 and S2 |
| D6 | JS parsing for mutation: **a zero-dependency textual lexer** for v1, with a standard-library validity filter (`vm.SourceTextModule`, falling back to `node --check`). On Assay it matches acorn on all 2 M tokens and on 99.85% of mutation sites, with no false sites and 0 invalid mutants (spike S3). acorn 8.19.0 (MIT, one 235 KB file, no dependencies) is the fallback if ternary-condition mutants or JSX are needed. The TypeScript compiler API is rejected: about 56 MB, and its JS API is unstable. TypeScript sources are mutated after `module.stripTypeScriptTypes`, which keeps offsets. Mutants are served in memory through a module load hook, never written to disk, so source-text pins earn no kills. A kill counts only when a test reports a failure; a crash is an environment error **JSX and TSX** (2026-10-22): when a project has `typescript` installed, Cupel uses that project's own TypeScript scanner (`ts.createScanner`, which keeps offsets) for line classification and mutation sites in `.tsx`/`.jsx`; otherwise those files are skipped with a note. Cupel itself still has no dependency | 2026-10-21, from S3; JSX 2026-10-22 |
| D10 | **The engine's input format is public**: a versioned JSON Schema in the spec, beside the report schema. `cupel import` reads it and supported tool formats. Every collector, native or third-party, emits it; existing mutation and coverage tools are imported rather than re-implemented. This is how Cupel reaches languages beyond JS and Python | 2026-10-21 (owner) |
| D11 | **Languages:** launch with JavaScript, TypeScript and Python. Then add Java and Kotlin, Go, .NET, Rust, Ruby and PHP, in that order, shipping each as it passes its conformance cases and a real-repository run | 2026-10-21 (owner) |
| D12 | **Frameworks:** coverage and mutation are built once per language. Per-file coverage works for every framework with no framework code. Per-test coverage uses a thin framework adapter that implements a contract in the spec (list, select, boundaries, tags) | 2026-10-21 |
| D13 | **Extensibility is first-class.** People extend Cupel through config (tier rules, brittleness patterns), the public input format, external collector commands and framework adapters, all **outside Cupel's process**: no third-party code is loaded into Cupel. Extensions prove themselves with the adapter conformance kit; `docs/extending/` documents every extension point, and one adapter is built from the docs alone before launch | 2026-10-21 (owner) |
| D4 | **Critical tier words** (owner approved the S6 revision): auth, permissions, tenancy, tokens, secrets, egress, billing, quotas, migrations, backups, deletion, public API, plus credential, crypto, leak, unsafe, sign-in, login, security, isolation, sandbox, privacy, integrity, redact, inject, traversal, hardening, admission, budget; title tags such as negative, tamper, forged, refuse, permission, token, secret. "Covers any critical line" guards against retirement; names, tags and unique critical lines decide the tier (spike S6) | 2026-10-21 (owner) |
| D5 | **No retire advice in v1** (owner, after S6b). Cupel never advises `retire`. In three measurements, deterministic signals could not tell a redundant test from one with unique assertions: S6 (coverage only, right 1 in 20), S8 (coverage "adds nothing", wrong 23 of 24) and S6b (mutation-backed, 0–4 % precision across two independent judges). Units that would have qualified get the review hint `no-unique-evidence`, never advice to remove. No further research on retire is planned | 2026-10-22 (owner) |
| D14 | **`check` never says a test adds nothing.** A test with no unique coverage and no unique kill gets the verdict `no-unique-evidence`, which is informational: `check` exits 1 only for `weakens`, `fails` or `not-run` | 2026-10-22 (owner, with D5) |
| D15 | **Cleanup review pack for agents** (owner, after S11 and the benchmark speed discussion). A new MCP tool and CLI command hand an LLM agent the evidence it needs to decide on deleting or merging tests: per candidate, its unique lines and kills, which other tests cover the same lines and kill the same mutants, assertion fingerprints, its same-shape group, tier, brittleness and pseudo-tested functions. It never advises removal (D5 stands): the pack states that no unique evidence is not proof of redundancy, and the agent's change must pass `guard` before it is committed | 2026-10-24 (owner) |
| D16 | **PR mode is the next milestone** (owner, open decision 1). Collect only the tests affected by a change (coverage map from main's saved report, plus new and changed test files, with a full run when non-code inputs change), compare against main's saved report, and mutate only changed critical lines. It starts with a safety spike that replays deliberately broken changes to measure missed failures | 2026-10-24 (owner) |
| D17 | **Collect once in CI** (owner, via the Assay integration, 2026-10-28). `cupel collect-node` runs node:test once with per-test coverage as the CI test step (real exit: 0 passed, 1 tests failed, 2 usage, 3 incomplete collection), with deterministic `--shard I/N` and strict `merge-inputs`, plus `cupel mutate` on a precollected input (`--base-input` keeps K7). Inputs record `collection` (runs, config digest, commit, shard or subset); guard warns `single-run` and refuses subsets (`subset-input`), which `check` accepts. Cupel runs `node --test` itself rather than wrapping the project's command through NODE_OPTIONS: reporters from NODE_OPTIONS are prepended to the CLI's, so a project `--test-reporter` without a destination fails on Node 22.23.3 and 26.7.0, and Cupel could not tell which files ran. **Mutation is not sharded**: the mutant set is chosen dynamically (invalid draws are replaced in seeded order until `maxMutants` valid mutants ran) and `maxSeconds` is wall-clock, so per-shard budgets would change what `sampled` and G6's "present at head" mean. Assay copy, 4,142 tests, 12-core Mac: plain `node --test` 43.6 s, collect-node one run 48.1 s, two runs 101.0 s; with two workers 120.5 s plain and 161.7 s collect-node | 2026-10-28 |
| D18 | **Loopback inspector for workerd coverage** (owner, 2026-11-23: "yes" to Cupel talking over 127.0.0.1 to the workerd process it started, and nothing else). When a test run Cupel is measuring starts workerd, Cupel's preload gives that one workerd `--inspector-addr=127.0.0.1:<port>` and talks to it over 127.0.0.1 only, from `packages/cupel/src/collect/node/workerd.mjs` alone. Exactly what happens (corrected after the independent review, which found the first wording overstated): to find a free port, a short child process binds a loopback socket and closes it at once, accepting nothing; workerd keeps `Profiler.enable` for itself (S30), so Cupel sends `Debugger` commands (never-pausing breakpoints) and `Runtime.enable`/`Runtime.evaluate` (to read and clear the breakpoints' hit record); that record lives under a symbol-keyed global in the measured Worker while it runs. Cupel never accepts connections and never connects anywhere else. `scripts/check.mjs` exempts that one file from the network rule and fails if any URL in it is not built on the `127.0.0.1` constant. No other network call is allowed (L2, the no-network rule) | 2026-11-23 (owner) |
| D19 | **Rust mutation imports cargo-mutants** (owner, 2026-11-23, approving the test-quality audit plan; ARCHITECTURE "Import cargo-mutants", D10). `report`, `check` and `guard` run the user's installed cargo-mutants (`runners.cargo.mutants`), and `cupel import --format cargo-mutants` reads a `mutants.out`. Cupel never downloads it. Imported rows record which tests caught each fault and how (`killKinds`). The restricted built-in mutator stays available as `backend: "cupel-rust"`, unchanged | 2026-11-23 (owner) |
| D20 | **Fault results are reused only on an unchanged basis** (owner, 2026-11-23, asking for faster fault testing that keeps reliability; SPEC K15). A row is copied from an earlier input only when a SHA-256 over its id, the tests that run its line, every project file those tests could read (sources and test files they never run left out) and the toolchain is unchanged. Only `killed`, `survived` and `no-coverage` are copied; timeouts and errors run again. The earlier input is an ordinary Cupel input, so CI on fresh machines keeps it in its cache and passes `--reuse`; a missing file runs everything. Gating commands (`guard`, `check`, `mutate`) reuse only an explicitly named input, because a basis is a checksum anyone can compute and the in-tree default could come from the change under review. pytest now stops once two units caught a fault, as JavaScript stopped after two catching files: this keeps the unique-kill fact; kill sets of untargeted units can be partial, so U4 groups by kills only targeted units. Stopping at the first catch (loses the unique-kill fact), testing faults in groups and re-collecting coverage only for changed tests were rejected | 2026-11-23 (owner) |
| D21 | **Cupel's own Rust fault runner** (owner, 2026-11-23, asking for faster Rust fault testing: A, B and C). `backend: "cupel"` takes cargo-mutants' fault list (same ids, same credit through the shared attribution; doctests are not run) and runs each fault with only the test targets and tests that run the faulty line, fastest first, stopping after two catching targets unless a targeted unit covers it; faults the rewriter can bound exactly are compiled into one build switched by `CUPEL_FAULT`, used only when every switch off leaves the covering tests behaving as unmodified; every other fault gets its own incremental build. cargo-mutants stays the default until the new runner has matched it on real repositories | 2026-11-23 (owner) |
| D22 | **Slices: Cupel plans, runs one and merges; CI runs the machines** (owner, 2026-11-23). Fan-out needs machines, credentials and network, which belong to the CI system; Cupel stays offline and offers `mutate --plan` (faults, an estimate and suggested slices per runner), `mutate --runner R --shard I/N` and `merge-mutations`, which refuses slices from different plans or inputs, missing or doubled slices and doubled faults. The default rule is one machine while the estimate fits the target time (10 minutes), else ceil(time / (target - startup)) slices, at most 20, per runner, so small JavaScript and Python suites never pay startup costs. Each run records `durationMs` per fault, which later plans use as the estimate | 2026-11-23 (owner) |
| D23 | **Guard's head stops at the first catch** (owner, 2026-11-23). On a private Rust workspace 60% of fault time went to proving a catch was unique, which only reports and audits use. G6 reads only whether each head fault was detected, so `guard` collects its head stopping at the first catching file, test or target (`guard.firstCatch`, default true; `mutate --first-catch`). The input is marked `mutation.catches: "first"`, and every command except guard (for its head) refuses it (I6); reuse and merge never mix it with full results. The base keeps full catches because G9 describes removed tests by their unique kills | 2026-11-23 (owner) |
| D24 | **Rust build sessions in the per-user cache** (owner, 2026-11-25: 10 GB cap with eviction). The `backend: "cupel"` build is kept between runs in `<cache>/rust-sessions/<id>`, never inside the assessed project; the id covers the real project path, toolchain, flags, runner config and Cupel version. Unmutated passes and the switches-off verdict are reused only when the project content, the test environment (less `CUPEL_*` and `sessionEnvIgnore`), every executable of the build and the named tests are all unchanged; the build is restored to the unmodified project after any switched build, because rebuilds are not bit-identical | 2026-11-25 (owner) |
| D25 | **Whole-function variants are opt-in, with a verify mode.** Regrouping operator faults can join the shared build as one-line body copies (`bodyVariants`), which move panic line numbers inside the body, so they are off by default; `CUPEL_RUST_VERIFY_SWITCHED=1` compares every switched answer with its own build (same status; the credited tests fail alone with the same kind) | 2026-11-25 |
| D26 | **Prepared CI slices.** `mutate --prepare` sets up the whole plan once; a slice of a session prepared for the same project content and whole plan sets up as the preparation did, so its builds are no-ops and its passes are reused; a moved session is refused. Fault numbers cover the whole scope so every slice renders the same sources | 2026-11-25 |
| D27 | **Likely catchers first, from inputs only.** In every runner a fault tries the tests that caught it in the previous input, then tests of its own source file, then the input order. Measured times of the run never decide order. Order changes credits before the stop rule and can turn a timed-out fault into a caught one (both detected), never a detected fault into an unnoticed one (on the private workspace: fault tests -54%, identical statuses) | 2026-11-25 |
| D28 | **Go joins the runners' rules and gets a switched build.** Covering packages and tests only, stop after two catching packages, reuse only when the basis holds every test file Go compiles; whole-function variants through `-overlay` with a switches-off check per package and individual builds as fallback. Ruby stops after two catches; its reuse stays off until the basis identifies installed gems and Bundler settings | 2026-11-25 (owner) |
| D29 | **Dart and Flutter: one `dart` runner on instrumented coverage and the analyzer.** The VM's coverage misses statement lines (S27), so a scratch copy is instrumented with probes from a helper on `package:analyzer` 14.x resolved from the project or the Flutter SDK, never downloaded; a package depending on the Flutter SDK runs `flutter test`. Faults live in one switched build checked by resolved analysis, with individual builds per source as fallback; faults on type-narrowing code, logging calls and identity arithmetic are not made. Dart counts as compiled for reuse (constants fold across files, so every Dart source is in the basis). POSIX-only: on Windows it refuses, since `flutter.bat` needs cmd.exe, whose quoting breaks fault runs' test-name patterns. Pinned to the latest stable at the time (Dart 3.14.1, Flutter 3.50.1); bounded preview ([docs/dart.md](../docs/dart.md), [HANDOFF.md](HANDOFF.md)) | 2026-11-29 (owner: "implement anyway", "Update to latest"; parser and one runner as recommended) |
| D8 | **Jest is required before release**, alongside node:test, Vitest and pytest. A working collector, real-runtime tests, mutation/guard integration and the PR safety cases must be verified before claiming Jest support. Other languages retain their separate real-repository acceptance gates | 2026-10-25 (owner) |

## Historical implementation progression (through 2026-10-25)

D16 implementation was **blocked by spike S12**: its experimental
selection produced a false green in each of node:test, Vitest, Jest and pytest.
No selective PR execution command shipped from S12. Concluding this candidate without that
feature was presented as an owner scope decision. The owner instead requested
implementing and validating safe selective PR mode if possible, authorizing a
bounded dependency-evidence follow-up. Public publication approval stays separate.
The owner subsequently approved Node-only validation first. S12b's strict Node
profile passed its safety matrix; practical acceptance is still required. The
owner also explicitly approved an opt-in opaque exclusion of the real Express
lane's exact root `.npmrc`: never read or hash its contents, forbid test access,
and preserve strict refusal for other private paths. The bounded policy and new
validation gates were recorded in S12b.
The final S12b matrices and real faults pass for the tested Node profile, but
the entire selection API is slower in all ten real timing pairs. The bounded
spike is concluded without production CLI/MCP promotion; full guard remains
authoritative. No additional performance research is part of this pass.
The owner then reopened performance work, asking to rethink flow, orchestration,
caching and reuse, and whether Rust could help. This authorized the S16
measured pass and performance-flow design. S12b's outcome and the accepted
private artifact remain unchanged until a new implementation passes equivalence,
safety and whole-call timing gates.
S16's request reuse improved old selective latency 23.6%/25.4% but still lost
every paired full-run comparison, so selective execution remains experimental.
Its pure-engine flow improvements and explicit historical MCP report snapshots
passed both required Node gates and installed acceptance and are in the refreshed
private artifact. General persistent caches, parse-worker pooling and Rust
kernels remain planned, not implemented.

Owner scope expansion, 2026-10-25: complete capabilities and selective PR support
for the seven grid runners: node:test, Vitest, Jest, pytest, Go testing,
Rust/Cargo and Ruby/Minitest, and report infeasible or blocked cases explicitly.
The owner approved named **opt-in isolated profiles**, with unsupported suites
refused, and approved correct opt-in selection **even when slower**, with honest
complete-cost reporting. This supersedes the earlier speed-win promotion gate
for the expanded scope, not safety, source integrity, provenance or required
execution. Ordinary full guard remains separate. Rust language support is in
scope; a Rust engine port remains deferred. Nothing here authorizes
publishing or automatic fallback.

## Owner release-scope direction (2026-10-26)

Owner licence and candidate-version decision, 2026-10-26: **MIT** supersedes D2's
earlier Apache-2.0 choice for Cupel's first-party code. `LICENSE` is the canonical
MIT text with Copyright (c) 2026 Vibernt; npm and Python carry identical copies.
`NOTICE` remains informational Vibernt attribution. This change does not relicense
third-party components or change their attribution and licence obligations.
The first release candidate is **0.1.0** in both `@vibernt/cupel` and
`vibernt-cupel`. It remains private: npm retains `"private": true` and Python
retains `Private :: Do Not Upload`. This selects the candidate's licence and
version only; it does not authorize publication, releases or publishing tags,
and does not reopen L1–L7.

The first-release contract is **JS/TS/Python core full guard**, with **bounded
Go/Ruby/Rust preview**. **Selective PR execution is outside the supported first
release**. The existing private experimental Node 26.7.0 CLI/MCP commands remain
available with their warnings and strict refusals. This direction scopes the
first release and does not alter L1–L7, D5, historical spike outcomes or the
separate seven-runner completion queue.

The authoritative [support matrix](../docs/support.md) records exact runtime,
framework, source and transform limits. Narrow Jest 30.2.0 passed its
[real-repository ordinary guard acceptance gate](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md)
on the complete original 51-test / 4-file pinned jest-junit lane. This does not
broaden the native ESM test or arbitrary-transform boundary. Go 1.27.1, MRI 4.0.7 /
Minitest 6.0.0 and closed-grammar macOS Rust/Cargo 1.97.1 retain installed fixture
evidence only; native real-repository acceptance remains unrun. No generic CI
speedup, hosted required-check enforcement or public release is claimed. npm
and Python remain private. No alternate runner, reduced inventory, suppressed
warning or automatic fallback is authorized.

Next best action: freeze source/artifacts, consolidate the incoming private
handoff, and rerun the exact required gates (`0.1.0` candidate SHA-256 digests and
summary are recorded in [CHANGELOG.md](../CHANGELOG.md#010---2026-10-27)).
Publication approval is still a later explicit owner decision.

## Dependencies

The owner retained per-test coverage and required narrowing or blocking Node 22
selective execution after its inspector permission failure. Production v2 is
therefore pinned to Node 26.7.0; ordinary Node 22 collection/guard remain in
scope. Edited critical tests in the opt-in profile additionally retain their
own compatible line and kill evidence (check-like comparison), explicitly
stronger than ordinary full guard's aggregate comparison. This never changes
the result into a whole-suite guard pass.

The owner authorized a separate Python metadata-interception boundary test,
with the explicit instruction to stop if incomplete. That does not authorize
dropping missed channels, weakening audit enforcement or claiming pytest
selective support from metadata unit tests alone.

There are none yet. Each dependency must be pinned to an exact version and justified here; `scripts/check.mjs` enforces both.

Jest validation: the test-only fixture in `spec/conformance/adapters/jest/`
pins `jest` **30.2.0** as its project-owned runner and `typescript` **5.9.3**
to produce the transformed-source fixture and its inline source map. They are
installed only in that fixture or ignored scratch projects, never as Cupel
package dependencies. The verified gate targets that exact Jest version,
jest-circus and the Node environment; other environments/versions are not
claimed without actual-runtime verification.

Installed-artifact validation uses an isolated scratch tool environment with
`setuptools` **80.9.0** (the existing build backend), `wheel` **0.48.0**, `pytest`
**9.1.1** and `pluggy` **1.6.0**. These are test/build tools only; neither package
gains a production dependency. The actual wheel build and clean installation run
offline after this environment is explicitly prepared. Python package metadata
now requires **3.12+**, matching the collector's existing `sys.monitoring` check.

## Open

| Id | Question | Recommendation |
|---|---|---|
| D3 | Coverage target wording | 100% line and branch on critical modules, a ratchet elsewhere |
| D9 | Report schema versioning | `cupel-spec/1`, semver-style, breaking changes bump the major |

## Owner public GitHub launch authorization (2026-10-26)

The owner explicitly approved making **Vibernt/cupel public on GitHub** with
first-party **MIT** licensing at version **0.1.0**, and requested a developer
README plus LinkedIn launch copy. This fulfills the repository-launch condition
in L6; L1–L7 remain locked. It supersedes earlier pending-approval statements for
GitHub source visibility only. Historical private handoffs, hashes and acceptance
records retain their original status and provenance.

**npm and PyPI remain unpublished.** npm packages keep `"private": true` and the
Python package keeps `Private :: Do Not Upload`. Registry uploads, publishing
tags/releases and posting the launch copy require separate explicit approval;
preparing copy does not authorize posting. The support contract remains
JS/TS/Python ordinary full guard with bounded Go/Ruby/Rust previews. Selective
PR commands remain experimental and outside the supported first release; public
source visibility does not promote their capabilities or weaken any refusal.

## Owner v0.1.1 release approval (2026-10-28)

The owner approved, in chat, bumping the npm package to **0.1.1** (collect-once,
D17) and committing, tagging and pushing **v0.1.1** on the public repository. The
Python collector package is unchanged and stays at 0.1.0. npm and PyPI publishing
remain unapproved; packages keep `"private": true` and `Private :: Do Not Upload`.

## Owner v0.1.2 release approval (2026-10-28)

The owner approved, in chat, bumping the npm package to **0.1.2** (`check`'s C3
leaves out lines unstable at base or head, as G4 does) and committing, tagging
and pushing **v0.1.2**. The Python collector stays at 0.1.0. npm and PyPI
publishing remain unapproved.

## Owner v0.3.0 release approval (2026-11-23)

The owner asked, in chat, for faster fault testing (stop early, skip lines no test
runs, time limits, reuse of earlier results, Rust tests only where they run the
code), updated docs with a best-practice guide, and a new release. That covers
bumping the npm package to **0.3.0** and the Python collector to **0.2.0**,
merging, tagging **v0.3.0** and a GitHub release. npm and PyPI publishing remain
unapproved.

## Owner v0.5.0 release approval (2026-11-25)

The owner asked, in chat, for the Rust build reuse, the Go and Ruby runner work, likely-catchers-first order in
every runner, a rewritten README with a documentation site on GitHub Pages, and hosted CI on GitHub Actions for
Linux, Windows and macOS; then approved pushing the branch with `--no-verify` (the local hook fails only on known
missing-tool tests), opening the pull request, and "merge and deploy and release": merging, enabling GitHub
Pages for the documentation, tagging **v0.5.0** and a GitHub release with the npm tarball. npm 0.5.0 and the
Python collector 0.4.0. npm and PyPI publishing remain unapproved.

## Owner v0.5.1 release approval (2026-11-26)

The owner asked, in chat, to look at the GitHub issue that was filed (issue 7, runners sharing a source stopped with
`duplicate mutant id across runners`), fix it and release. That covers the fix, the hosted CI setup fixes, bumping
the npm package to **0.5.1**, merging, tagging **v0.5.1** and a GitHub release. The Python collector stays 0.4.0.
npm and PyPI publishing remain unapproved.

## Owner v0.6.0 release approval (2026-11-27)

The owner asked, in chat, about the GitHub issue that was filed (issue 9: under node:test `.tsx` was skipped as
"Unterminated regex", `.jsx` silently, and reports did not say sources were left out), then asked to fix it and
release, and asked whether `.d.ts` files count as uncovered code (they did). The owner then asked for JSX that
node:test runs through a loader to be measured in a parallel session, for both pieces to ship in one release
("Wait, ship both"), and for the older coverage bug of loader-transformed `.ts`/`.js` sources to be fixed in it too
("Yes, include it"). That covers listing sources a runner cannot measure apart (SPEC K2, R3), leaving declaration
files out of sources, measuring and fault-testing loader-run JSX and TypeScript (K1, K6, K14), the fix for `.ts`
faults falsely reported caught under a loader, bumping the npm package to **0.6.0**, merging, tagging **v0.6.0** and
a GitHub release. npm and PyPI publishing remain unapproved.

Asked why the hosted CI had never passed, the owner said to create the tool lockfiles, install what this machine can,
"run those tests and fix all of them", and approved pushing with `--no-verify` "until green". That covers the CI
lockfiles and the Linux, macOS and Windows fixes in this release, and the Python collector **0.4.1** they required
(other-drive files, safe opens and timeouts on Windows). The owner also asked for the parallel session's pirates
require-hook test to be included ("Yes, include it").

## Owner v0.7.0 release candidate request (2026-11-29)

The owner asked to update the Dart and Flutter toolchains to the latest stable releases, to implement Dart and
Flutter support "anyway" (ahead of the plan's open decisions) and to try it on public repositories, a regular Dart
code base and a Flutter mobile app; then to commit it and open a pull request (Vibernt/cupel#12, pushed with
`--no-verify` on the owner's yes). Asked whether that makes a release, the owner chose to "prepare a 0.7.0 release
candidate". That covers bumping the npm package to **0.7.0** (the Python collector stays 0.4.1), the release record,
Dart and Flutter in the hosted CI, and the installed-package Dart smoke. Then, asked about the earlier text still in git history, the owner approved (2026-11-30) rewriting the whole
history to remove the maintainer's home-folder paths, private project names, a private product name and the author
email (replaced by the GitHub no-reply address), force-pushing `main` and every tag and deleting the old branches;
and approved merging this release, tagging **v0.7.0** and a GitHub release with the reproducible tarball. npm and
PyPI publishing remain unapproved.

## Owner v0.8.0 release approval (2026-12-01)

Eight issues (15 to 22) were filed from the owner's account by a session auditing a private project with Cupel 0.7.0.
The owner asked which were quick fixes and chose those (issues 16, 17, the first point of 20, and points 1 and 3 of
21), then pointed to the filing session for issue 18 (Vitest 5's on-disk module cache hid every fault), which was fixed
too. Asked, with options, how to handle the rest, the owner chose for each the recommended one: `--root` plus the
nearest `cupel.json` for a monorepo package (15); measuring code run through `vm` with a filename plus a
`scope.unmeasured` setting (19); naming the files that broke reuse (20, point 2); hiding `.scratch/` and `.cupel/`
from git through the clone's local exclude and removing stale working folders (20, point 3); honouring
`runners.pytest.tests` (21, point 2); saying in reports which tests start another interpreter (21, point 4); following
one-line arrow helpers and object methods for "checks nothing" (22). The owner approved pushing with `--no-verify`
until green, then "Merge, release 0.8.0": merging PRs 23 and 24, bumping the npm package to **0.8.0** and the Python
collector to **0.4.2** (its pytest error now says what pytest printed), tagging **v0.8.0** and a GitHub release with
the reproducible tarball. npm and PyPI publishing remain unapproved.

## Owner v0.9.0 release approval (2026-12-04)

Following an execution-speed, CPU/memory, and daily developer workflow audit of 0.8.0 across all supported languages
and multi-language repositories, the owner approved implementing P0 quick wins, P1 engine/worker/MCP/onboarding
improvements, and all five P2 architectural lanes (`cupel diff`, Rust streaming LCOV + parallel workers, Go in-process
`runtime/coverage` collection, warm Vitest/Jest worker pools with mutant-aware caching, and deterministic SARIF 2.1.0
output). The owner approved updating all CLI/MCP documentation, README, and documentation website, bumping the npm
package to **0.9.0** and the Python collector to **0.5.0**, pushing the branch so hosted GitHub CI runs the full
Linux/macOS/Windows matrix, and upon green CI merging to `main`, tagging **v0.9.0**, and publishing the GitHub release
with reproducible tarball and Python wheel assets. npm and PyPI publishing remain unapproved (L6).

## Owner v0.9.1 release approval (2026-12-06)

Following documentation consolidation (`plans/` reduced to `ARCHITECTURE.md`, `DECISIONS.md`, `HANDOFF.md`; root
`CHANGELOG.md`; all 25 docs pages updated for `0.9.0`), Homebrew/sysroot Rust LLVM auto-discovery, and Node `26.7.0+`
unpinning for experimental selective-PR checks, the owner approved cutting **v0.9.1** (`@vibernt/cupel` **0.9.1**,
Python collector `vibernt-cupel` unchanged at **0.5.0**): bumping versions, tagging **v0.9.1** on `main`, building
reproducible tarball and wheel assets via `scripts/release-assets.mjs` (`setuptools 80.9.0`), and publishing the GitHub
release with verified SHA-256 digests. npm and PyPI publishing remain unapproved (L6).

## Owner v0.9.2 release approval (2026-12-08)

Following the documentation site restructure and nested-HTML renderer fix (`69fa993`, `b08a5be`) and the strict
timeout-vs-kill separation plus certifying `witness` / "No Hidden `sorry`" implementation (`2535baf`: `strictKillRate`,
G6 `killed -> timeout` failure, `cupel/timeout-mutant` SARIF warning + `runs[0].properties.cupelWitness`, and synced
report/PR schemas), the owner approved cutting **v0.9.2** (`@vibernt/cupel` **0.9.2**, Python collector `vibernt-cupel`
unchanged at **0.5.0**): syncing docs, bumping versions, tagging **v0.9.2** on `main`, building reproducible tarball and
wheel assets via `scripts/release-assets.mjs` (`setuptools 80.9.0`), and publishing the GitHub release with verified
SHA-256 digests. npm and PyPI publishing remain unapproved (L6).

## Owner public npm publication & v0.10.0 / v0.11.0 release record (2026-12-11 – 2026-12-15)

The owner authorized public npm publishing for `@vibernt/cupel` under MIT via GitHub Actions OIDC Trusted Publishing
(`.github/workflows/release-npm.yml`), removing `"private": true` from `packages/cupel/package.json` and fulfilling
the npm publication condition in L6:

- **`@vibernt/cupel@0.10.0` (2026-12-11, tag `v0.10.0`):** Published live on public npm with OIDC provenance (`ReuseBasis`
  content-hash cache, stratified sampling, local `git log` churn, `--agent` pointer format, Ruby reuse, `workerd`
  file-scoped breakpoints, and retirement of experimental Selective PR).
- **`@vibernt/cupel@0.11.0` (2026-12-14, tag `v0.11.0` / commit `9f9358a`):** Published live on public npm with OIDC
  provenance (`cupel guard --invariance`, MCP `cupel_guard_invariance`, and `focusCoveragePct` ranking). Verified live
  via `npm view @vibernt/cupel versions` returning `["0.0.0-stage", "0.10.0", "0.11.0"]`.
- **Python collector (`vibernt-cupel` `0.5.0`):** Remains distributed as a reproducible GitHub Releases wheel
  (`Private :: Do Not Upload` on PyPI; PyPI publication remains unapproved under L6). Any future npm/PyPI publish,
  git push, release tag, Zenodo mint, or external benchmark submission still requires explicit owner approval.
