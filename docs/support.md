# Support contract

<p class="lead">The authoritative support matrix for Cupel 0.11.1 (Python collector 0.5.0): all 7 Core runtimes (0 Preview, 0 Experimental), pure dual-oracle invariance guard, optional TypeScript mutant pre-filtering, exact tested versions, platform boundaries, and recorded acceptance gates.</p>

<div class="meta-bar">
  <span class="badge badge-core">CLI v0.11.1 · MIT</span>
  <span class="badge badge-core">Python collector v0.5.0</span>
  <span class="badge badge-core">7/7 Core runtimes</span>
  <span class="badge">Public GitHub source</span>
  <span class="badge">npm: @vibernt/cupel</span>
</div>

Owner direction: **2026-10-26**. This is the authoritative support matrix for
Cupel **0.11.1**. All seven language runtimes ship at **Core** support (zero
Preview, zero Experimental; the former experimental selective PR commands were
retired in `v0.10.0`). The **0.11.1** source is MIT-licensed; **public GitHub
source publication is authorized** by the owner on **2026-10-26** for
`Vibernt/cupel`. **`@vibernt/cupel@0.11.1` publishes to npm** via OIDC provenance; PyPI remains
unpublished (the Python collector wheel is distributed via GitHub Releases).
Ordinary full guard is the whole-suite protection path; `cupel guard --invariance`
and MCP `cupel_guard_invariance` (`v0.11.0`) add pure zero-LLM dual-oracle
invariance scoring for candidate test patches.

## Runner support matrix

| Tier | Runner and exact tested boundary | Current evidence and remaining gates |
| --- | --- | --- |
| **Core — JavaScript / TypeScript** | node:test on Node **22.23.3 / 26.7.0**, within the existing source/transform restrictions | Collection, mutation, `.cupel/cache.json` SHA-256 reuse, `cupel diff`, survivor confirmation, and ordinary full guard have source and installed acceptance; Node 22+ is the supported minimum. |
| **Core — JavaScript / TypeScript** | Vitest **4.1.11 / 5.0.1**, within [Vitest limits](vitest.md) | Warm worker-pool mutation, `.cupel/cache.json` reuse, `cupel diff`, survivor confirmation, and ordinary full guard are implemented and tested across OSes. |
| **Core — JavaScript / TypeScript** | Jest, jest-circus and jest-environment-node **30.2.0**, one project, Node environment, within [Jest limits](jest.md) | Actual-runtime fixtures and installed CLI/MCP acceptance pass. **Real-repository ordinary Jest acceptance passed** on the complete pinned jest-junit lane; see [accepted evidence](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md). Native ESM test files and arbitrary third-party transforms remain unsupported. |
| **Core — Python** | Python **3.12+** / pytest; current installed evidence is Python **3.14.8** / pytest **9.1.1**, within [Python limits](python.md) | Collection, mutation, `.cupel/cache.json` reuse, `cupel diff`, survivor confirmation, and ordinary full guard have source, installed, and public OSS audit acceptance. |
| **Core — Rust** | Cargo workspaces on any OS with rustup or Homebrew `rustc` and matching LLVM tools via streaming `llvm-cov export -format=lcov` (evidence: Rust **1.94.1** / **1.97.1** + LLVM 21/22); mutation via `cargo-mutants` (**27.1.0**) or `backend: "cupel"` persistent sessions (optional `backend: "cupel-rust"` remains bounded to its closed-grammar profile), within [Rust limits](rust.md) | Source and installed fixture acceptance pass across OSes; public OSS crate real-repository acceptance gate and 7/7 Core fast-PR matrix verified (`guard`, `.cupel/cache.json` warm reuse + invalidation, `diff`, injected regression catch). |
| **Core — Go** | Go **1.27.1** (`go test` + in-process `runtime/coverage` + switched overlay fault builds), POSIX fault testing (refuses on Windows), within [Go limits](go.md) | Source and installed fixture acceptance pass; public pure-Go OSS real-repository acceptance gate and 7/7 Core fast-PR matrix verified (`guard`, `.cupel/cache.json` warm reuse + invalidation, `diff`, injected regression catch). |
| **Core — Ruby** | MRI Ruby **4.0.7** / Minitest **6.0.0**, direct-file loader (Rails/Rake outside direct-file Minitest scope), within [Ruby limits](ruby.md) | Source and installed fixture acceptance pass; `ReuseBasis` tracks `Gemfile.lock`, Bundler/Gem env selectors (`BUNDLE_GEMFILE`, `BUNDLE_PATH`, `GEM_HOME`, `GEM_PATH`), and installed `.gemspec` digests for safe `.cupel/cache.json` reuse; public pure-Ruby Minitest gem real-repository acceptance gate and 7/7 Core fast-PR matrix verified. |
| **Core — Dart and Flutter** | Dart **3.14.1** / package:test **1.33.0** and Flutter **3.50.1** (Dart 3.14.0) on macOS and Linux (refused on Windows), package:analyzer **14.x**, one package (no pub workspace), within [Dart limits](dart.md) | Instrumented scratch coverage per test in one process; single switched fault build checked by resolved analysis; hosted CI passes on Linux and macOS; real-repository runs on PetitParser (pure Dart) and wger (Flutter) recorded alongside 7/7 Core fast-PR matrix verification. |
| **Core — Cloudflare workerd** | `node:test` suites running Worker code inside `workerd` (Miniflare 5 evidence; `@cloudflare/vitest-pool-workers` tracked as future work), within [workerd limits](workerd.md) | File-scoped V8 breakpoints over loopback `127.0.0.1` keep non-target scripts V8-optimized; scratch-mode fault execution supports likely-catchers-first early-stop and `.cupel/cache.json` SHA-256 reuse; public reproducible `node:test` + Miniflare 5 acceptance gate and 7/7 Core fast-PR matrix verified. |

## Scope boundaries & guarantees

- **Core contract (7/7):** covers the deterministic pure engine, CLI, local stdio MCP, `report`/`review`/`check`/`audit`/`diff`, and ordinary full `guard` with `.cupel/cache.json` SHA-256 reuse and certifying `witness` output across all seven runtimes.
- **`collect-node` scope:** `node:test`-only CI test step; its one-run, shard, and subset modes do not extend to Vitest, Jest, pytest, or native runners.
- **Loaders, JSX, and unmeasured sources:** under `node:test`, `.jsx`/`.tsx` and loader-transformed files are measured only when every loaded script carries an inline source map back to the unchanged file (using the project's `typescript` for JSX lines; `.d.ts`/`.d.mts`/`.d.cts` are excluded). Faults under loaders carry a run proof and fail as `error` if unexecuted ([fault testing](node.md#fault-testing)); Node binaries with probed module-hook bugs fail fast with exit 3 ([Node versions](node.md#node-versions)). Unmeasurable files are listed apart under `unmeasured` (never as 0%), combined across runners only when the non-measuring runner's tests never ran them, and flagged with `source-unmeasured` if dropped at guard head.
- **No silent downgrade:** `cupel diff` always sets `wholeGuardPass: false` and never approves a whole-suite guard. No automatic fallback, reduced inventory, or suppressed refusal changes a support tier; no generic CI speedup is claimed outside measured workloads.
- **Offline by default:** all default commands make zero network calls and collect zero telemetry. Only `cupel doctor --check-updates` (strictly human opt-in, refused with `--json`/`--agent` and skipped in `CI`) queries the npm registry.

## Publication & governance boundaries

<div class="callout callout-warn">
  <strong>Unverified hosted enforcement &amp; registry status</strong>
  The Action wrapper has local positive and negative acceptance only. <strong>Hosted required-check enforcement and branch protection remain unverified</strong> and are outside the release support claim. Public GitHub source publication is authorized, and <code>@vibernt/cupel@0.11.0</code> is published on npm with OIDC Trusted Publisher provenance. The Python collector wheel (<code>vibernt-cupel</code>) keeps <code>Private :: Do Not Upload</code> and is distributed via GitHub Releases; PyPI remains unpublished.
</div>

## Current release & provenance

The current source release is **`@vibernt/cupel` 0.11.0** (MIT [LICENSE](../LICENSE)) paired with Python collector **`vibernt-cupel` 0.5.0**. See [CHANGELOG.md](../CHANGELOG.md) for the full `0.1.0`–`0.11.0` release history and verified archive SHA-256 digests, [Install](install.md) for offline installation, [Workflow: review & guard](private-use.md#artifact-provenance) for provenance notes, [HANDOFF.md](../plans/HANDOFF.md) for current state and open items, and [DECISIONS.md](../plans/DECISIONS.md) for owner approvals.

<details>
<summary>Historical real-repository Jest &amp; 0.0.0 candidate evidence records</summary>

Narrow Jest real-repository acceptance used the original `jest-junit` commit `f33e1f2c5bfb80e300cb5ed5734503d5d17f8ef0`: **51 original tests / 4 files**, all retained, unchanged one-project Node config with `transform:{}`, and `NODE_OPTIONS=--experimental-vm-modules`. Two installed collection runs matched all canonical rows. All **11 valid, unsampled critical mutants** on two declared original public API paths were killed (including two body-replace mutants). Weakening one original assertion kept all 51 tests and production coverage unchanged while losing one kill: live Git CLI guard flipped from exit 0 to 1, matching fresh MCP reports identically. Two supplemental confirmation iterations confirmed that survivor; separate **51 + 2** source-pin controls received zero kill credit.

The historical private **0.0.0** Jest candidate archive SHA-256 is `c17c2e3814015e277c882addeeb0e1416004fe78051b87360f6500594435c15f` (`.scratch/private-candidate/handoff-scope-ALquxx/handoff.json`). Its gates passed with **615 Node outcomes on each of Node 26 and Node 22**, **45 Python tests, no skips**, and **35 Ruby tests / 148 assertions**. Historical records certify only their named artifacts, never later source versions.

</details>
