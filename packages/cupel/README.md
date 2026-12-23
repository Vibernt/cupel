<p align="center">
  <img src="https://raw.githubusercontent.com/Vibernt/cupel/main/docs/assets/cupel-logo.png" alt="Cupel logo: a code-bracket assay cup holding a fault marker" width="88" height="88">
</p>

<h1 align="center">Cupel</h1>

<p align="center">
  <strong>Know what your tests actually protect, and catch lost protection before it merges.</strong>
</p>

<p align="center">
  <a href="https://github.com/Vibernt/cupel/blob/main/LICENSE">MIT</a> · version <code>0.11.1</code> · zero dependencies · 100% offline · 7/7 Core runtimes
</p>

<p align="center">
  <a href="https://vibernt.github.io/cupel/">Documentation</a> ·
  <a href="#measured-benchmarks">Benchmarks</a> ·
  <a href="#install-with-your-coding-agent-mcp">Agent MCP Prompt</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#77-core-languages">Languages</a> ·
  <a href="https://github.com/Vibernt/cupel/releases">Releases</a>
</p>

## What Cupel does (in plain English)

Passing tests and high line coverage do not prove your tests catch bugs. A weakened assertion, a deleted boundary check, or an AI-generated test that executes lines without checking results leaves every test green and line coverage unchanged.

**Cupel** runs your existing test suite, records which lines each test executes, then plants small faults in your changed code (flipping `>=` to `>`, `&&` to `||`, `+` to `-`) and checks which tests fail.

- **Guard pull requests (`cupel guard --base main`):** exits `1` when coverage drops, a critical fault is no longer killed, a killed fault degrades to a timeout, or a protected test is removed without explicit human approval—even when every test passes.
- **Guard AI-written test invariance (`cupel guard --invariance` & MCP `cupel_guard_invariance`, new in `v0.11.0`):** zero-LLM, deterministic dual-oracle ranker that classifies candidate tests across `base_commit` and independent plausible fixes (`VERIFIED_INVARIANT`, `OVER_SPECIFIED`, `PRE_FIX_PINNED`, `FIX_DEPENDENT`), lints brittle assertions, and ranks clean invariant candidates by bug-line coverage and `StrictKill`.
- **Audit weak spots (`cupel audit`):** surfaces tests that catch nothing, lines where faults go unnoticed, overlap, and slow tests in plain text, JSON, SARIF 2.1.0, or a `<= 300`-token `--agent` pointer format.
- **Fast TypeScript mutant pre-filtering (`--typecheck auto|oj|tsgo|tsc`, new in `v0.11.1`):** opt-in pre-execution filter that checks `.ts`/`.tsx`/`.mts`/`.cts` mutants in an isolated scratch mirror before running tests—preferring Lovable's Rust **`oj typecheck`** (`lovablelabs/oj`), then `tsgo --noEmit`, then `tsc --noEmit --incremental false`. Verifies clean baseline first and prunes type-invalid mutants as non-viable without inflating `StrictKill` or `CoveredKill`.
- **Zero lock-in, zero telemetry:** MIT-licensed, zero runtime dependencies, zero model calls (`$0.00` verifier tax), zero network traffic by default. Cupel never edits or deletes your tests or source code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Vibernt/cupel/main/docs/assets/protection-dark.png">
  <img src="https://raw.githubusercontent.com/Vibernt/cupel/main/docs/assets/protection.png" width="100%" alt="Green tests can hide lost protection. An edit weakens one assertion; ordinary CI still shows 51 of 51 tests passing and coverage at 92.75%. Cupel's guard keeps coverage but finds critical faults caught dropping from 11 to 10, so the guard fails with exit 1. Measured on a real Jest repository.">
</picture>

---

## Measured benchmarks

Every number below is reproducible from [`bench/`](https://github.com/Vibernt/cupel/blob/main/bench/README.md) with raw logs and explicit disclosures (strict timeout-vs-kill separation via `strictKillRate`, exact denominators, and zero hidden exclusions).

### 1. SWT-bench Verified & Lite dual-oracle invariance (`v0.11.0`)

- **Self-evaluated `433/433` official Docker-graded `SWT-bench Verified` (not yet submitted; unmodified `logic-star-ai/swt-bench` `be12d4c8` via Epoch AI GHCR mirror / Docker Hub fallback + Rosetta `linux/amd64` + ETH SRI `validate-verified-gold-1`):**

| System / Architecture | Mode (`433` Official Verified) | `W` | `S` (Resolved, `95%` Wilson CI) | `F->P` | `P->P` | `Δᵃˡˡ` (`src.report` / native) | Mean Turns · Cost / Hours |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **`v0.11.0-select` (`Sonnet+Opus+Cupel`)** | Cross-tier multi-cand. (`k=4` + AST `F`-gate + cond. `Opus`) | `100.00%` | **`92.15%` (`399/433`, `[89.23%, 94.33%]`)** | `93.07%` | **`2.08%`** | `69.75%` (`69.43%` 432-mean, **`-9.05 pp`** vs `v0.10`) | `>=28.8`† · `>=$206.50`† · `155.7h` |
| **`v0.10.0` (`Opus 5.5 + Cupel`)** | Single-pass `Opus 5.5` + `cupel --agent` | `100.00%` | `88.22%` (`382/433`, `[84.84%, 90.93%]`) | **`95.61%`** | `70.67%` | **`78.80%`** (`78.61%` 431-mean) | `6.71` · `$89.67` equiv |
| Bugstack (`swtbench.com` `runs.csv`) | External multi-cand. (`Sonnet 5.5 + Opus 5.5` tiers) | — | `91.5%` | — | — | `72.2%` | — |
| Bare Claude Code Opus 5.5 (`swtbench.com`) | External single-pass baseline | — | `87.8%` | — | — | `70.0%` | — |
| DPIAgent GPT-5 (with test selection) | External leaderboard entry | — | `87.5%` | — | — | `71.6%` | — |
| Human Gold (`Verified` reference) | Native Docker Gold (`432`) / `delta_gold` (`430`) / README | `99.54%` | `99.08%` | `99.54%` | `14.09%` | `70.27%` / `70.76%` / `69.12%` | — |

  *Method, confound & provenance disclosures:*
  1. **System-level comparison & completed-session compute lower bounds (†):** `v0.11.0-select` differs from `v0.10.0` across models (`Sonnet k=4` + `Opus` fixes/fallback/selector within the Claude 5.5 family), prompts, turn budget (`>=4.3×` completed-session lower bound), list cost (`>=2.3×` completed-session lower bound), and `WebSearch` disabled (`+3.93 pp`, exact McNemar `p = 0.039617`, `39` vs `22`, uncorrected across multiple runs). The `12,480` turns (`28.82/task`) and `$206.50` list-price API equiv are **completed-session lower bounds** across `2,648/3,178` completed sessions (`530/3,178 = 16.7%` timed-out/`SIGKILL`'d sessions—`408` truncated—booked as `0` turns / `$0`, logging `3,860` assistant messages / `2,640` tool calls / `~2,800` extra turns, `~+22%`). Meanwhile, `Δᵃˡˡ` regressed **`-9.05 pp`** (`78.80% → 69.75%`, trailing native Gold `70.27%` and comparators `70.0%–72.2%`) as a side effect of the Hard `F`-Only Gate collapsing `P→P` from `70.67%` to `2.08%`. The Opus selector overrode the guard's top candidate on `192/433` (`44.3%`) tasks, conditional Opus fallback ran on `164/433`, bug-line mutation evaluated `522` mutants across `221/433` tasks, and `42/433` tasks had `0` valid plausible fixes (`38` `OVER_SPECIFIED`, `4` `MISSED_REPRO`); isolating the guard's standalone contribution on Verified requires a guard-off ablation.
  2. **Overlap, sensitivity & provenance:** Excluding `16` tasks overlapping `Lite-60`, non-overlapping **Verified-417** resolves **`384/417 = 92.09%`**. Three `matplotlib` tasks errored/over-stripped on default `1 MB` / `90s` bounds at `4820695` (`430` tasks) and resolved after raising limits to `64 MB` / `210s` (`edce863`, cherry-picked to local `main` at `0f82314`); sensitivity counting those `3` as unresolved gives **`396/433 = 91.45%`** (95% CI `[88.44%, 93.74%]`). `results.jsonl` logs `provenance.cupelVersion: "0.10.0"` (`package.json` was bumped afterward; `dual-oracle.mjs` is byte-identical to `v0.11.0`).
  3. **Host execution + reproducible transcript audit:** Test containers ran with `--network none`; Claude Code (`2.1.346`) ran host-side (`git archive` worktrees without `.git`, `WebFetch`/`WebSearch` disabled, `tasks_433.json` outside session worktrees; `--no-session-persistence` was not passed, `sandbox_enabled: false`, and host tools such as `Task`/`Workflow`/`SendMessage`/Docker socket were available but unused). Post-hoc auditing ([`audit_transcripts.py`](https://github.com/Vibernt/cupel/blob/main/bench/swt-bench-v011/audit_transcripts.py), verified `14/14` via `--self-test`) across all `3,178` session transcripts (`2,648` completed; `530` timed-out, `408` truncated on `SIGKILL`; `409` truncated lines scanned raw; `12,716` tool calls across all tool names case-insensitively) found **0** leaks, external downloads, or foreign container accesses.
  4. **Auxiliary diagnostic (`Post-Fix CoveredKill`, file-level, `<=14` sampled mutants):** Evaluating `K/(K+T+S)` over covered lines of `src_files[0]` across the whole `test_files[0]` module (median `41` pre-existing passing tests, capped at `14` mutants with `345/377` sampled) measured `70.87%` pooled / `70.01%` macro across `377/433` tasks (`56` unmeasured: `23` 60s timeout, `22` `base_passed==0`, `9` `covered_lines==0`, `2` no AST lines). Because this runs existing module tests rather than isolating added tests alone (and bare-Opus scored `72.65%` vs `72.17%` on `Lite-60`), it is an auxiliary module-level diagnostic rather than a measure of added tests. Full receipt: [`bench/results/swt-bench-v011-verified/VERIFIED_433_RECEIPT.md`](https://github.com/Vibernt/cupel/blob/main/bench/results/swt-bench-v011-verified/VERIFIED_433_RECEIPT.md) · Preprint DOI: [`10.5281/zenodo.25265553`](https://doi.org/10.5281/zenodo.25265553) · Public R2 mirror: [`SHA256SUMS.txt`](https://pub-7fae3e4db1ab4cd49b9228dad685b922.r2.dev/cupel/v0.11.0-select/SHA256SUMS.txt).

- **`v0.11.0` Pilot & Paired Ablation (`Lite-30` negative pilot & `Lite-60` stratified paired A/B, unmodified `logic-star-ai/swt-bench` Docker eval):**
  - *Negative `Lite-30` pilot:* Running single-model plausible fixes reached `27/30` (`90.0%`, `Δᵃˡˡ 59.99%`) vs bare Opus control `28/30` (`93.3%`, `Δᵃˡˡ 63.05%`, `p = 1.0`), prompting cross-tier fixes and AST fail-only filtering ([summary](https://github.com/Vibernt/cupel/blob/main/bench/results/swt-bench-v011-lite30/PAIRED_SUMMARY.json)).
  - *Stratified `Lite-60` paired A/B (`N = 60` across all 12 Lite repos, commits `e258e05` / `ce1be9b`):*

| Arm (`N = 60` across all 12 Lite repos, `0` errors) | `W` | `S` (Resolved, `95%` CI) | `F->P` | `P->P` | `Δᵃˡˡ` | Cross-Tier `PASS_INVARIANT` Precision |
| --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **Arm A (`control`, bare `Opus 5.5`)** | `100.00%` | `81.67%` (`49/60`, `[70.08%, 89.44%]`) | `81.67%` | `3.33%` | **`68.76%`** | — |
| **Arm B (`cupel-v011-select`)** | `100.00%` | **`86.67%` (`52/60`, `[75.83%, 93.09%]`, `+5.00 pp`)** | **`86.67%`** | **`0.00%`** | `64.63%` | **`36 / 36` (`100.0%`)** |

  *Honest disclosure:* Paired McNemar `4` wins vs `1` loss (`both = 48`, `neither = 7`, exact `p = 0.3750`); `Δᵃˡˡ` trailed bare Opus by `-4.13 pp` because all 4 Stage 1 prompts requested single-function minimal tests before `focusCoveragePct` ranking (`4820695`) and conditional Opus fallback were added for Verified (`34.4` turns / `$28.21` list equiv vs `5.4` turns / `$8.71` Control).

### 2. Speed, sampling & agent-context benchmarks (measured on `v0.10.0`, unchanged in `v0.11.0`)

Measured locally on Apple silicon (macOS) on `v0.10.0` (core cache, sampling, churn, `--agent`, warm-pool, and engine paths remain unchanged in `v0.11.0`); raw JSON and methodology in [`bench/results/mit-upgrades-v0.9.2/REPORT.md`](https://github.com/Vibernt/cupel/blob/main/bench/results/mit-upgrades-v0.9.2/REPORT.md) and [`CHANGELOG.md`](https://github.com/Vibernt/cupel/blob/main/CHANGELOG.md):

| Workload | Before | After | Safety / Verification |
| --- | --- | --- | --- |
| Repeat `guard` (1 of 4 files edited, `.cupel/cache.json`) | `4,799 ms` | **`1,572 ms` (`3.05×` faster)** | `147/166` (`88.6%`) cache hit; `3/3` safety controls caught (`0` false passes) |
| Repeat `guard` (identical tree, `.cupel/cache.json`) | `5,067 ms` | **`1,014 ms` (`5.00×` faster)** | `166/166` (`100%`) cache hit; invalidates on source/helper/test edits |
| Stratified sampling (1 large + 3 small PR files, budgets `16/24/40`) | `20/40/53.3%` small-file cov; `13.33%` catch | **`100%` small-file cov; `100%` catch (`7.5×`)** | `7.0` operator diversity across 5 seeds |
| Local `git log` churn priority (10 files, 2 fix-hotspots) | `16.67%` share; `0/2` caught at budget `6` | **`66.67%` share (`4.0×`); `2/2` caught** | `0` network calls; graceful `{}` fallback outside Git |
| Compact `--agent` output (`report`/`audit`/`guard`/`diff`) | `928–2,367` tokens (JSON / SARIF) | **`120–237` tokens (`-71.5%` to `-90.0%`)** | All `<= 300` tokens, exact `file:line:col:op` pointers, D5-compliant |
| Warm Vitest 4/5 & Jest 30 mutation pools | `7.2–9.7 s` (cold spawn) | **`1.6–2.9 s` (`2.9×–5.0×` faster)** | `100%` parity vs cold runs |
| Engine `audit`/`review` (1,500–4,000 tests) | `5.7–5.9 s` (`O(U²)`) | **`24–56 ms` (`102×–246×` faster)** | Identical reports |

### 3. Prior `SWT-bench Lite` coding-agent A/B evaluations (`v0.9.2`–`v0.10.0`)

- **Workflow boundary observed in initial RCT (`v0.9.2` Sonnet, `N=30`):** running unconstrained mutation hardening *pre-fix* on unfixed buggy code caused agents to add `+36%` extra assertions pinning buggy behavior, lowering F2P from `19/30` (`63.33%`) to `14/30` (`46.67%`, `-16.67 pp`), with `3–1–9` `strictKillRate` outcomes across all `13` matched both-F2P pairs ([report](https://github.com/Vibernt/cupel/blob/main/bench/results/swt-bench-ab-v0.9.2/REPORT.md)).
- **3-Tier `v0.10.0` paired A/B (`N=30` per tier = `90` paired tasks / `180` runs, list-price equiv `$7.08 → $7.97`, anti-contamination isolated, official `swtbench.com` `predictions.jsonl`):** pairing compact `--agent` pointer output (`<= 300` tok) with guarded prompting avoided pre-fix over-specification (matching or improving F2P on every tier) and raised matched `StrictKill` on the **54 matched pairs measured in both arms (`2,866` identical mutants/arm)** by **`+2.86 pp`** (`58.48% → 61.34%`, `+82` strictly killed faults: `53` via higher coverage + `29` via assertions; **`11–1–39`** on `51` matched both-F2P pairs, exact two-sided sign test `p = 0.00635`):

| Tier (`30` pairs / matched `M`) | Arm A F2P (Stock) | Arm B F2P (`+ Cupel v0.10.0`) | F2P Delta | Matched `StrictKill` (A → B) | Matched `CoveredKill` (A → B) | Both-F2P `StrictKill` (B win / A win / tie) |
| --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **Haiku 5.5** (`30` / `18`) | `18/30` (`60.00%`) | **`18/30` (`60.00%`)** | `0.00 pp` | `52.74% → 61.50%` (**`+8.76 pp`**) | `85.8% → 90.3%` (`+4.5 pp`) | **`4 / 0 / 13`** |
| **Sonnet 5.5** (`30` / `15`) | `16/30` (`53.33%`) | **`17/30` (`56.67%`)** | **`+3.33 pp`** | `54.58% → 54.58%` (`0.00 pp`) | `86.9% → 86.9%` (`0.0 pp`) | `0 / 0 / 14` |
| **Opus 5.5** (`30` / `21`) | `22/30` (`73.33%`) | **`23/30` (`76.67%`)** | **`+3.33 pp`** | `65.88% → 65.79%` (`-0.09 pp`) | `89.4% → 90.4%` (`+1.0 pp`) | **`7 / 1 / 12`** |
| **Aggregate (`90` / `54`)** | `56/90` (`62.22%`) | **`58/90` (`64.44%`)** | **`+2.22 pp`** | `58.48% → 61.34%` (**`+2.86 pp`**) | `87.66% → 89.47%` (`+1.81 pp`) | **`11 / 1 / 39`** (`p = 0.00635`) |

- **Full `276/276` official Docker-graded `SWT-bench Lite` paired A/B (`Opus 5.5`, unmodified `logic-star-ai/swt-bench` harness + ETH SRI `validate-lite-gold-1` baseline):**

| Metric / Exogenous Slice | Arm A (`claude-opus-5.5`) | Arm B (`claude-opus-5.5+cupel-0.10.0`) | Delta / Exact Test |
| --- | ---: | ---: | --- |
| Official `src.report` Applicability (`W`) | `98.19%` | `97.10%` | `-1.09 pp` |
| Official `src.report` Success Rate (`S`) | **`82.97%`** (`229/276`) | **`81.52%`** (`225/276`) | `-1.45 pp` (parity) |
| Official Coverage Delta (`Δᵃˡˡ`; local Gold Lite `71.97%`, README `71.84%`) | **`80.29%`** | **`79.77%`** | `-0.52 pp` |
| Unfiltered `276/276` resolved (`evaluation_results`) | `231/276` (`83.70%`, `0` err) | `227/276` (`82.25%`, `1` empty patch) | McNemar `p = 0.6358` (`18` vs `22`) |
| Stage A runnable (`N=30`; `>=20/30` clean traces) | `23/30` (`76.67%`) | **`24/30` (`80.00%`)** | `+3.33 pp` (statistically indistinguishable, McNemar `p = 1.0`) |
| Stage B legacy-env (`N=246`; `>=82/246` clean traces) | `208/246` (`84.55%`) | `203/246` (`82.52%`) | `-2.03 pp` (`p = 0.4996`) |

  *Honest boundary disclosure:* Agent inference ran in host Python 3.12 venvs rather than inside vintage 2018–2022 Docker containers. Post-hoc host evaluation measured only `32/276` (`11.6%`) Treatment patches, while final response trace scans logged `>=102/276` (`37.0%`: `>=20/30` modern and `>=82/246` legacy) clean `cupel-audit-tests` runs alongside `117/276` (`42.4%`) host-environment failures (`p = 0.6358` overall; no causal claim on `N=30` `p = 1.0`). Upstream `src.report` excludes 2 resolved Lite instances (`pydata__xarray-4094`, `scikit-learn__scikit-learn-25747`) via its `all` filter union while retaining denominator `276`.

### 4. Real-world OSS audit (`11/15` public repos, `v0.9.2`, `$0.00` LLM spend)

Audited 15 public TypeScript/JavaScript and Python repositories with green CI (`v0.9.2`; 4/15 excluded for monorepo/native build prerequisites or a disclosed pytest dynamic-nodeid edge case on `pallets/jinja`). Full report: [`bench/results/state-of-ai-tests-v0.9.2/REPORT.md`](https://github.com/Vibernt/cupel/blob/main/bench/results/state-of-ai-tests-v0.9.2/REPORT.md).

| Metric | Measured Result |
| --- | --- |
| Collected tests audited (`11` repos) | **20,679** tests (including `152` skipped) across **5** JS/TS + **6** Python repos |
| Mutants evaluated (`covered` / `total`) | **1,353** covered / **2,030** evaluated (`677` no-coverage; plus `22` errored) |
| `CoveredKill` (`K/(K+T+S)`) vs naive kill rate | **76.50%** (`1,035` killed; `50.99%` overall `StrictKill = K/(K+T+S+NC)`) vs **80.41%** naive (**+3.92 pp** timeout inflation; `53` timeouts strictly separated) |
| Worst timeout inflation | `ai/nanoid`: **32/124** covered timeouts (**+25.81 pp**); `jd/tenacity`: **17/178** covered timeouts (**+9.55 pp**; `196` evaluated incl. `18` uncovered) |
| Real PR G6 failure behind green CI | `punkpeye/fastmcp` failed guard G6 (`exit 1`) despite **2,208** passing tests (sampled run with unproven witness; lost mutant outside diff) |
| Certifying witness transparency | `czlonkowski/n8n-mcp` disclosed **202** unmeasured sources up front |

---

## Install with your coding agent (MCP)

Copy and paste this prompt into **Claude Code**, **Cursor**, **Codex**, or any MCP-compatible coding agent to install Cupel locally and wire up its stdio MCP server in your repo:

```text
Install Cupel v0.11.1 locally (MIT, zero dependencies, 100% offline runtime) and connect its MCP server for this repository:

1. Check Node >= 22 (`node -v`) and Git (`git --version`).
2. Install `@vibernt/cupel` from npm:
   npm install -g @vibernt/cupel
   (Air-gapped / offline alternative: download `vibernt-cupel-0.11.1.tgz` from https://github.com/Vibernt/cupel/releases/tag/v0.11.1 and install with `npm install --offline --ignore-scripts --no-audit --no-fund --prefix ~/.cupel ./vibernt-cupel-0.11.1.tgz`. For Python/pytest repos, also install `vibernt_cupel-0.5.0-py3-none-any.whl` into the project's Python 3.12+ environment.)
3. Register the local stdio MCP server for this project:
   - Name: `cupel`
   - Command: `cupel` (or `npx`, args `["-y", "@vibernt/cupel", "mcp", "--root", "<ABSOLUTE_PATH_TO_THIS_REPO>"]`)
   - Args: `["mcp", "--root", "<ABSOLUTE_PATH_TO_THIS_REPO>"]`
   (For Claude Code: `claude mcp add cupel -- cupel mcp --root "$PWD"`.)
4. Verify setup by calling `cupel_doctor` (read-only, runs in <1s without executing tests).
5. Workflow rule for this repo: after implementing a fix or test change, run `cupel_diff` while iterating, `cupel_guard_invariance` when ranking candidate regression test patches across plausible fixes, and `cupel_guard` before committing. Never delete a test solely because it has no unique catches; inspect its code and keep human approval for any critical test removal.
```

Full MCP configuration examples for Claude Code, Cursor, and Codex: [`docs/mcp.md`](https://github.com/Vibernt/cupel/blob/main/docs/mcp.md).

---

## Quick start

You need Node **22+** and Git, with your project's own dependencies installed (pytest projects also need Python **3.12+** and the `vibernt-cupel` wheel from GitHub Releases). Install from npm:

```sh
npm install -g @vibernt/cupel
```

Or install air-gapped from the [v0.11.1 release tarball](https://github.com/Vibernt/cupel/releases/tag/v0.11.1):

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --prefix ~/.cupel ./vibernt-cupel-0.11.1.tgz
alias cupel=~/.cupel/node_modules/.bin/cupel
```

From the Git root of your project:

```sh
cupel init --write                    # propose or write a minimal cupel.json
cupel doctor                          # <1s offline preflight (add --check-updates manually to check releases)
cupel report                          # collect coverage, plant faults, save .cupel/input.json + .cupel/cache.json
cupel audit --input .cupel/input.json # six questions + certifying witness (add --agent or --format sarif)
cupel diff                            # fast changed-lines inner loop while editing
cupel guard --base main               # PR merge gate: exit 1 if protection drops
cupel guard --invariance matrix.json --agent # rank candidate test patches across plausible fixes (0 LLM calls)
```

Example output on a two-test project with 100% line coverage where weakening `equal(..., 90)` to `ok(... > 0)` leaves every test green:

```console
$ cupel guard --base HEAD
pass  head-passes
pass  coverage-ratio  100% -> 100%
FAIL  critical-mutation  lost mutants src/price.mjs:2:14:cmp-flip:fcf391f9, ...
guard failed                                              # exit code 1
```

Exit codes: `0` ok, `1` guard/check failed, `2` usage/invalid input, `3` environment problem. More installation methods (source checkout, Python wheel, Rust tools): [`docs/install.md`](https://github.com/Vibernt/cupel/blob/main/docs/install.md).

---

## 7/7 Core languages

All **7 language runtimes** ship at **Core** support (`0` Preview, `0` Experimental) with full `cupel guard`, `.cupel/cache.json` SHA-256 reuse, `cupel diff`, and recorded acceptance gates. See the authoritative [support matrix](https://github.com/Vibernt/cupel/blob/main/docs/support.md) for exact tested versions and boundaries.

| Language (runner) | Support | Covering tests only | Prior catchers + early stop | Switched single build | SHA-256 cache & reuse | Guide |
| --- | --- | --- | --- | --- | --- | --- |
| JavaScript / TypeScript (`node:test`, Vitest 4/5, Jest 30.2.0) | **Core** | Yes | Yes | Not needed | Yes | [node:test](https://github.com/Vibernt/cupel/blob/main/docs/node.md) · [Vitest](https://github.com/Vibernt/cupel/blob/main/docs/vitest.md) · [Jest](https://github.com/Vibernt/cupel/blob/main/docs/jest.md) |
| Python (`pytest`, Python 3.12+) | **Core** | Yes | Yes | Not needed | Yes | [Python](https://github.com/Vibernt/cupel/blob/main/docs/python.md) |
| Rust (`Cargo` + `cargo-mutants` / persistent sessions) | **Core** | Yes | Yes | Yes, kept between runs | Yes | [Rust](https://github.com/Vibernt/cupel/blob/main/docs/rust.md) |
| Go (`go test` + in-process `runtime/coverage`) | **Core** | Yes | Yes | Yes | Yes | [Go](https://github.com/Vibernt/cupel/blob/main/docs/go.md) |
| Ruby (`Minitest`, MRI 4.0.7 / Minitest 6.0.0) | **Core** | Yes | Yes | Not needed | Yes (Gemfile.lock + gemspecs) | [Ruby](https://github.com/Vibernt/cupel/blob/main/docs/ruby.md) |
| Dart & Flutter (`dart test`, `flutter test`, Linux & macOS) | **Core** | Yes | Yes | Yes | Yes | [Dart & Flutter](https://github.com/Vibernt/cupel/blob/main/docs/dart.md) |
| Cloudflare Workers (`workerd` via `node:test` + Miniflare 5) | **Core** | Yes | Yes | Not needed | Yes (scratch mode) | [workerd](https://github.com/Vibernt/cupel/blob/main/docs/workerd.md) |

One `cupel.json` merges multiple languages in the same repository.

---

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Vibernt/cupel/main/docs/assets/how-it-works-dark.png">
  <img src="https://raw.githubusercontent.com/Vibernt/cupel/main/docs/assets/how-it-works.png" width="100%" alt="How Cupel works in four stages: Collect per-test coverage, Plant faults only against covering tests with reuse and early-stop, Decide via guard/audit/MCP, and Scale in CI with --plan and --shard.">
</picture>

1. **Collect.** Run your test runner and attribute executed lines to each test.
2. **Plant faults.** Mutate changed or critical lines, reusing unchanged SHA-256 cached results and running only tests that cover each line.
3. **Decide.** Emit a deterministic `cupel-spec/1` report, SARIF 2.1.0, `--agent` pointers, or MCP response with an explicit certifying `witness`.
4. **Scale.** Plan and shard large mutation runs across CI workers (`cupel mutate --plan`, `--shard I/N`, `merge-mutations`).

---

## Honest limits

- Coverage shows what ran and caught faults show what was noticed; neither proves an expected value is right. That still requires human review.
- A test with no unique coverage or catches is not proven redundant. Cupel never advises deleting a test.
- Timeouts are never counted as kills (`strictKillRate` separates them, and `guard` G6 fails if a killed critical mutant degrades to a timeout).
- Flaky tests make any mutation signal unreliable; Cupel reports unstable coverage lines it sees across two runs, but cannot fix flakiness.
- Mark critical files deliberately and use `changedLines` mode on pull requests ([best practices](https://github.com/Vibernt/cupel/blob/main/docs/best-practices.md)).

---

## Documentation & contributing

- **Docs site:** [vibernt.github.io/cupel](https://vibernt.github.io/cupel/) and [`docs/`](https://github.com/Vibernt/cupel/blob/main/docs/README.md)
- **Research & benchmarks:** [`bench/README.md`](https://github.com/Vibernt/cupel/blob/main/bench/README.md) and [`paper/main.tex`](https://github.com/Vibernt/cupel/blob/main/paper/main.tex)
- **Changelog & decisions:** [`CHANGELOG.md`](https://github.com/Vibernt/cupel/blob/main/CHANGELOG.md) and [`plans/DECISIONS.md`](https://github.com/Vibernt/cupel/blob/main/plans/DECISIONS.md)
- **Contributing:** [`CONTRIBUTING.md`](https://github.com/Vibernt/cupel/blob/main/CONTRIBUTING.md) and [`docs/development.md`](https://github.com/Vibernt/cupel/blob/main/docs/development.md)

---

<p align="center">
  Built by <a href="https://vibernt.ai/cupel">Vibernt</a> · <a href="https://github.com/Vibernt/cupel/blob/main/LICENSE">MIT License</a> · <a href="https://github.com/Vibernt/cupel/blob/main/NOTICE">NOTICE</a>
</p>
