# Support contract

<p class="lead">The authoritative support matrix for Cupel 0.9.2 (Python collector 0.5.0): exact tested runtimes, platform boundaries, accepted evidence, and unverified gates.</p>

<div class="meta-bar">
  <span class="badge badge-core">CLI v0.9.2 · MIT</span>
  <span class="badge badge-core">Python collector v0.5.0</span>
  <span class="badge">Public GitHub source</span>
  <span class="badge">npm &amp; PyPI unpublished</span>
</div>

Owner direction: **2026-10-26**. This is the authoritative support matrix for
the first-release scope. It describes supported capabilities and their evidence.
The **0.9.2** source is MIT-licensed; **public GitHub source publication is
authorized** by the owner on **2026-10-26** for `Vibernt/cupel`. npm and PyPI
remain unpublished. Ordinary full guard is the whole-suite protection path.

## Runner support matrix

| Tier | Runner and exact tested boundary | Current evidence and remaining gates |
| --- | --- | --- |
| **Core — JavaScript / TypeScript** | node:test on Node **22.23.3 / 26.7.0**, within the existing source/transform restrictions | Collection, mutation, survivor confirmation and ordinary full guard have source and installed acceptance; Node 22+ is the supported minimum. Other exact runtime combinations are unverified. |
| **Core — JavaScript / TypeScript** | Vitest **4.1.11 / 5.0.1**, within [Vitest limits](vitest.md) | Collection, mutation, survivor confirmation and ordinary full guard are implemented and tested. |
| **Core — JavaScript / TypeScript** | Jest, jest-circus and jest-environment-node **30.2.0**, one project, Node environment, within [Jest limits](jest.md) | Actual-runtime fixtures and installed CLI/MCP acceptance pass. **Real-repository ordinary Jest acceptance passed** on the complete pinned jest-junit lane; see [accepted evidence](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md). Native ESM test files and arbitrary third-party transforms remain unsupported. |
| **Core — Python** | Python **3.12+** / pytest; current installed evidence is Python **3.14.8** / pytest **9.1.1**, within [Python limits](python.md) | Collection, mutation, survivor confirmation and ordinary full guard have source and installed acceptance. Other exact runtime combinations are unverified. |
| **Bounded preview — Go** | Go **1.27.1**, offline pure-Go profile, within [Go limits](go.md) | Source and installed fixture acceptance pass. **Real-repository acceptance is unrun**; broader Go support is unverified. |
| **Bounded preview — Dart and Flutter** | Dart **3.14.1** / package:test **1.33.0** and Flutter **3.50.1** (Dart 3.14.0) on macOS and Linux (refused on Windows), package:analyzer **14.x**, one package (no pub workspace), within [Dart limits](dart.md) | Coverage by instrumenting a scratch copy (the Dart VM's own coverage misses statement lines), per test in one process; fault testing in one switched build checked by resolved analysis. Source fixture acceptance passes; real-repository runs on PetitParser (pure Dart) and the wger app (Flutter) are recorded. The hosted CI runs the Dart and Flutter tests and the installed-package smoke on Linux and macOS; Windows refuses. |
| **Bounded preview — Ruby** | MRI Ruby **4.0.7** / Minitest **6.0.0**, direct-file loader, within [Ruby limits](ruby.md) | Source and installed fixture acceptance pass. **Real-repository acceptance is unrun**; Rails, Rake and custom mutation loaders are unclaimed. |
| **Bounded preview — Rust** | Coverage on any OS with rustup or Homebrew `rustc` and matching LLVM tools via streaming `llvm-cov export -format=lcov` and parallel workers (evidence: Rust **1.94.1** / LLVM 21 and Homebrew Rust **1.97.1** / LLVM 22 on `aarch64-apple-darwin`, plus hosted CI on rustup 1.97.1); mutation through the user's cargo-mutants (evidence: **27.1.0**) or `backend: "cupel"` persistent sessions; the restricted built-in mutator (`backend: "cupel-rust"`) keeps its Rust/Cargo **1.97.1** closed-grammar profile, within [Rust limits](rust.md) | Source fixture acceptance passes for workspace coverage and cargo-mutants import/run; installed fixture acceptance pass in prior runs for the restricted backend. **Real-repository acceptance is unrun** as a recorded gate: coverage matched plain LLVM line for line on one private 5,828-line workspace. cargo-mutants timeouts are re-run alone and never credit a test; the [timeout concern](rust.md) remains for the restricted backend. Linux and Windows real-repository gates remain unrun. |
| **Preview — Worker code in workerd** | node:test tests that start workerd (Miniflare 5 evidence), within [workerd limits](workerd.md) | Per-test coverage rebuilt from breakpoints matches V8 block coverage line for line in the permanent test except one named statement where V8 over-reports two lines and the rebuild is right (1,265 of 1,270 in a larger run); statuses and durations come from a plain rerun; fault testing runs in a scratch copy. One private Workers codebase: 17 of 17 tests unchanged. Real-repository acceptance is unrun as a recorded gate. |
| **Experimental — selective PR** | `node-readonly-files-v2` on Node **26.7.0+** (matching baseline/request runtime; tested on 26.7.0 in CI and 26.13.1 locally), on Linux and macOS (it refuses on Windows), within [selective PR limits](selective-pr.md) | Experimental CLI/MCP commands remain available, with installed fixtures and the derived 65-test Express lane. **Outside the supported first release**. Node 22 selective execution refuses. Jest, Vitest, pytest and native selective profiles are unsupported or blocked. |

## Scope boundaries & guarantees

- **Core contract:** covers the deterministic pure engine, CLI, local stdio MCP, `report`/`review`/`check`/`audit`, and ordinary full `guard`. A collector's existence does not promote a runner to core support; native preview fixture evidence does not establish real-repository acceptance.
- **`collect-node` scope:** node:test-only CI test step; its one-run, shard, and subset modes do not extend to Vitest, Jest, pytest, or native preview runners.
- **Loaders, JSX, and unmeasured sources:** under `node:test`, `.jsx`/`.tsx` and loader-transformed files are measured only when every loaded script carries an inline source map back to the unchanged file (using the project's `typescript` for JSX lines; `.d.ts`/`.d.mts`/`.d.cts` are excluded). Faults under loaders carry a run proof and fail as `error` if unexecuted ([fault testing](node.md#fault-testing)); Node binaries with probed module-hook bugs fail fast with exit 3 ([Node versions](node.md#node-versions)). Unmeasurable files are listed apart under `unmeasured` (never as 0%), combined across runners only when the non-measuring runner's tests never ran them, and flagged with `source-unmeasured` if dropped at guard head. The experimental Node PR profile refuses `.tsx` it cannot read.
- **No silent downgrade:** selective results always set `wholeGuardPass: false` and cannot approve a whole-suite guard. No automatic fallback, reduced inventory, or suppressed refusal changes a support tier. Correct selection can be slower: no generic CI speedup is claimed.

## Publication & governance boundaries

<div class="callout callout-warn">
  <strong>Unverified hosted enforcement &amp; unpublished registries</strong>
  The Action wrapper has local positive and negative acceptance only. <strong>Hosted required-check enforcement and branch protection remain unverified</strong> and are outside the first-release support claim. Public GitHub source publication is authorized; Registry uploads, publishing tags/releases and social posting still require separate explicit owner approval. npm stays <code>private: true</code>; Python keeps <code>Private :: Do Not Upload</code>; npm and PyPI remain unpublished.
</div>

## Current release & provenance

The current source release is **`@vibernt/cupel` 0.9.2** (MIT [LICENSE](../LICENSE)) paired with Python collector **`vibernt-cupel` 0.5.0**. See [CHANGELOG.md](../CHANGELOG.md) for the full `0.1.0`–`0.9.2` release history and verified archive SHA-256 digests, [Install](install.md) for offline installation, [Workflow: review & guard](private-use.md#artifact-provenance) for provenance notes, [HANDOFF.md](../plans/HANDOFF.md) for current state and open items, and [DECISIONS.md](../plans/DECISIONS.md) for owner approvals.

<details>
<summary>Historical real-repository Jest &amp; 0.0.0 candidate evidence records</summary>

Narrow Jest real-repository acceptance used the original `jest-junit` commit `f33e1f2c5bfb80e300cb5ed5734503d5d17f8ef0`: **51 original tests / 4 files**, all retained, unchanged one-project Node config with `transform:{}`, and `NODE_OPTIONS=--experimental-vm-modules`. Two installed collection runs matched all canonical rows. All **11 valid, unsampled critical mutants** on two declared original public API paths were killed (including two body-replace mutants). Weakening one original assertion kept all 51 tests and production coverage unchanged while losing one kill: live Git CLI guard flipped from exit 0 to 1, matching fresh MCP reports identically. Two supplemental confirmation iterations confirmed that survivor; separate **51 + 2** source-pin controls received zero kill credit.

The historical private **0.0.0** Jest candidate archive SHA-256 is `c17c2e3814015e277c882addeeb0e1416004fe78051b87360f6500594435c15f` (`.scratch/private-candidate/handoff-scope-ALquxx/handoff.json`). Its gates passed with **615 Node outcomes on each of Node 26 and Node 22**, **45 Python tests, no skips**, and **35 Ruby tests / 148 assertions**. Historical records certify only their named artifacts, never later source versions.

</details>
