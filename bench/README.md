# Cupel Benchmarks & Reproduction Guide

Every benchmark in this directory is reproducible from this repository with zero hidden exclusions and full raw logs. All measurements follow Vibernt's **No Hidden `sorry`** disclosure standard: exact denominators, strict timeout-vs-kill separation (`strictKillRate` vs naive kill rate), cost and latency alongside accuracy, and explicit disclosure of every excluded repository or task.

## 1. State of AI-Written & Modern OSS Tests (`bench/state-of-ai-tests/`)

Measures real-world test protection across public TypeScript/JavaScript and Python repositories with green CI suites (`$0.00` LLM spend, Cupel `v0.9.2`).

### Headline results (`11/15` audited cleanly, `4/15` explicitly excluded)

- **Audited repos:** `11` (`5` JS/TS + `6` Python), **`20,679`** collected tests (including `152` skipped), **`2,030`** evaluated mutants (`1,353` covered, `677` no-coverage; plus `22` errored).
- **Strict vs naive kill rate (covered):** `1,035` killed (`76.50%` `CoveredKill`; `50.99%` overall `StrictKill`), `53` timeouts strictly separated (`+3.92 pp` naive inflation to `80.41%`), `265` survived.
- **Notable findings:**
  - `ai/nanoid`: `32/124` covered mutants timed out (`+25.81 pp` inflation under naive kill rates).
  - `jd/tenacity`: `17/178` covered mutants timed out (`+9.55 pp` inflation; `196` evaluated including `18` uncovered).
  - `punkpeye/fastmcp`: PR guard exited `1` despite `2,208` green tests (sampled run with unproven witness; lost mutant outside diff).
  - `czlonkowski/n8n-mcp`: certifying `witness` disclosed `202` unmeasured sources (`0%` coverage in this run; an earlier audit measured `61.24%`, indicating a likely collector/config interaction).
- **Excluded (`4/15`):** `apify/apify-mcp-server` (`EBADDEVENGINES` requiring `pnpm 11.11.0`), `modelcontextprotocol/python-sdk` (baseline `pytest-asyncio` fixture loop error), `pmndrs/zustand` (Vitest 5.1 collected 0 tests under wrapper), `pallets/jinja` (disclosed a real Cupel pytest dynamic-nodeid lookup edge case).

### Reproduce in one command

```sh
node bench/state-of-ai-tests/run.mjs
```

Artifacts and raw summaries: [`bench/results/state-of-ai-tests-v0.9.2/REPORT.md`](results/state-of-ai-tests-v0.9.2/REPORT.md).

---

## 2. Four MIT-Safe `v0.10.0` Upgrades (`bench/results/mit-upgrades-v0.9.2/`)

Controlled before-vs-after micro-benchmarks for the four MIT-safe `v0.10.0` engine upgrades (zero dependencies, zero telemetry):

| Upgrade | Measured Before | Measured After | Safety / Determinism |
| --- | --- | --- | --- |
| SHA-256 mutant cache (`.cupel/cache.json`), 1 of 4 files edited | `4,799 ms` | `1,572 ms` (**3.05× faster**, `147/166` = `88.6%` hit) | `3/3` negative controls caught (`0` false passes) |
| SHA-256 mutant cache, identical tree repeat | `5,067 ms` | `1,014 ms` (**5.00× faster**, `166/166` = `100%` hit) | Invalidates on source, helper, or test edits |
| Stratified per-file & per-fault-class sampling (budgets `16/24/40`, 5 seeds) | `20%/40%/53.33%` small-file coverage; `13.33%` small-file catch | `100%` small-file coverage; `100%` catch (**7.5×**); `7.0` operator diversity | Deterministic per seed |
| Local `git log` churn prioritization (10 files, 2 fix-hotspots last) | `16.67%` hotspot share; `0/2` caught at budget `6` | `66.67%` hotspot share (**4.0×**); `2/2` caught (`100%`) | `0` network calls; `{}` outside Git |
| Pointer-first `--agent` output (`report`/`audit`/`guard`/`diff`) | `928–2,367` tokens (JSON / SARIF) | `120–237` tokens (**71.5%–90.0% smaller**) | All `<= 300` tokens, D5-compliant |

Full report: [`bench/results/mit-upgrades-v0.9.2/REPORT.md`](results/mit-upgrades-v0.9.2/REPORT.md).

---

## 3. Paired 3-Tier `SWT-bench Lite` A/B (`bench/swt-bench-ab/`)

Evaluates coding agents generating regression tests from issue descriptions on official `SWT-bench Lite` (`princeton-nlp/SWE-bench_Lite` / `eth-sri/SWT-bench_Lite`) in two paired arms:

- **Control (Arm A):** Agent writes tests directly with zero Cupel tooling.
- **Treatment (Arm B):** Same model and prompt budget + read-only `cupel audit --agent` (`v0.10.0`) after drafting tests (post-fix / PR-hardening workflow boundary).
- **Anti-contamination isolation:** `--setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}' --no-session-persistence`, `ANTHROPIC_API_KEY` unset, official `swtbench.com` `predictions.jsonl` emitted for every arm.

### Historical negative finding (`v0.9.2` Sonnet, `N=30`)

In our initial `v0.9.2` paired RCT (`30` tasks), running mutation hardening *pre-fix* on unfixed buggy code caused the agent to add `+36%` extra assertions that pinned unfixed behavior, lowering F2P from `19/30` (`63.33%`) to `14/30` (`46.67%`, `-16.67 pp`), with `3–1–9` `strictKillRate` outcomes across all `13` matched both-F2P pairs. That negative finding established Cupel's exact workflow boundary: **harden post-fix / PR diffs, never pin unfixed code pre-fix**. Report: [`bench/results/swt-bench-ab-v0.9.2/REPORT.md`](results/swt-bench-ab-v0.9.2/REPORT.md).

### `v0.10.0` 3-Tier Paired A/B (`Haiku 5.5` / `Sonnet 5.5` / `Opus 5.5`, `N = 30/30` per tier = `90` paired tasks / `180` runs)

All 180 runs completed with `0` rate limits, `0` infra errors, `$7.08 -> $7.97` list-price API equiv, and official `swtbench.com` `predictions.jsonl` emitted for every arm (`bench/results/swt-bench-ab-v0.10.0/`). On the **54 matched pairs measured in both arms (`2,866` identical mutants/arm)**, matched `StrictKill` rose `+2.86 pp` (`58.48% -> 61.34%`; `+1.81 pp` `CoveredKill` `87.66% -> 89.47%`; `11-1-39` on `51` both-F2P pairs, exact two-sided sign test `p = 0.00635`):

| Tier (`30` / `M`) | Arm A F2P (Stock) | Arm B F2P (`+ Cupel v0.10.0`) | F2P Delta | Matched `StrictKill` (A → B) | Matched `CoveredKill` (A → B) | Both-F2P `StrictKill` (B / A / tie) | Mean Turns (A → B) | List-Price Equiv. (A → B) |
| --- | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| **Haiku 5.5** (`30`/`18`) | `18/30` (`60.00%`) | **`18/30` (`60.00%`)** | `0.00 pp` | `52.74% → 61.50%` (**`+8.76 pp`**) | `85.8% → 90.3%` (`+4.5 pp`) | **`4 / 0 / 13`** | `9.13 → 10.93` | `$0.26 → $0.33` |
| **Sonnet 5.5** (`30`/`15`) | `16/30` (`53.33%`) | **`17/30` (`56.67%`)** | **`+3.33 pp`** | `54.58% → 54.58%` (`0.00 pp`) | `86.9% → 86.9%` (`0.0 pp`) | `0 / 0 / 14` | `3.83 → 3.63` (`-0.20`) | `$1.71 → $1.82` |
| **Opus 5.5** (`30`/`21`) | `22/30` (`73.33%`) | **`23/30` (`76.67%`)** | **`+3.33 pp`** | `65.88% → 65.79%` (`-0.09 pp`) | `89.4% → 90.4%` (`+1.0 pp`) | **`7 / 1 / 12`** | `5.30 → 5.97` | `$5.11 → $5.81` |
| **Aggregate (`90`/`54`)** | **`56/90` (`62.22%`)** | **`58/90` (`64.44%`)** | **`+2.22 pp`** | **`58.48% → 61.34%` (`+2.86 pp`)** | **`87.66% → 89.47%` (`+1.81 pp`)** | **`11 / 1 / 39`** (`p = 0.00635`) | `6.09 → 6.84` | `$7.08 → $7.97` |

*(Unmatched pooled totals across all 30/30 tasks per tier in [`STAGE_A_SUMMARY.md`](results/swt-bench-ab-v0.10.0/STAGE_A_SUMMARY.md) show larger gaps because different subsets were measured per arm; the paper reports strictly the `54` matched pairs.)*

### Full `N = 276` Official Docker-Graded `SWT-bench Lite` Paired A/B (`Opus 5.5`)

Evaluated all `276/276` official `princeton-nlp/SWE-bench_Lite` (`--filter_swt`) instances for both Control (`claude-opus-5.5`) and Treatment (`claude-opus-5.5+cupel-0.10.0`) using unmodified `logic-star-ai/swt-bench` grading/coverage/reporting (`bench/swt-bench-ab/eval_docker.py`) and ETH SRI's official `validate-lite-gold-1` baseline (`$64.41` vs `$64.37` list-price equiv, mean `7.63` vs `8.17` turns excl. timeouts):

| Metric / Exogenous Slice | Arm A (`claude-opus-5.5`) | Arm B (`claude-opus-5.5+cupel-0.10.0`) | Delta / Exact Test |
| --- | ---: | ---: | --- |
| Official `src.report` Applicability (`W`) | `98.19%` | `97.10%` | `-1.09 pp` |
| Official `src.report` Success Rate (`S`) | `82.97%` (`229/276`) | `81.52%` (`225/276`) | `-1.45 pp` |
| Official `src.report` `F->X` / `F->P` / `P->P` | `96.38%` / `93.84%` / `78.26%` | `95.29%` / `90.58%` / `70.65%` | `-1.09` / `-3.26` / `-7.61 pp` |
| Official Coverage Delta (`Δᵃˡˡ`; local Gold `71.97%`, README `71.84%`) | `80.29%` (`Δˢ = 82.32%`) | `79.77%` (`Δˢ = 82.05%`) | `-0.52 pp` |
| Unfiltered `276/276` (`evaluation_results/*.json`) | `231/276` (`83.70%`, `0` err) | `227/276` (`82.25%`, `1` empty patch) | McNemar `p = 0.6358` (`18` vs `22`) |
| Stage A runnable (`N=30`; `>=20/30` clean traces) | `23/30` (`76.67%`) | `24/30` (`80.00%`) | `+3.33 pp` (parity, McNemar `p = 1.0`) |
| Stage B legacy-env (`N=246`; `>=82/246` clean traces) | `208/246` (`84.55%`) | `203/246` (`82.52%`) | `-2.03 pp` (`p = 0.4996`) |

- **Disclosure:** Upstream `logic-star-ai/swt-bench` `figures/util.py` defaults `_filter_cases()` to `"all"` (Lite+Full+Verified union), excluding 2 resolved Lite instances (`pydata__xarray-4094`, `scikit-learn__scikit-learn-25747`) from `src.report` while keeping denominator `276`. Agent inference ran on host Python 3.12 `uv` venvs (`32/276` measured by post-hoc host evaluator; `>=102/276` clean `cupel-audit-tests` runs and `117/276` host-environment failures in final response traces). Full report: [`bench/results/swt-bench-ab-v0.10.0/STAGE_B_OFFICIAL_DOCKER_REPORT.md`](results/swt-bench-ab-v0.10.0/STAGE_B_OFFICIAL_DOCKER_REPORT.md).

### Reproduce in one command

```sh
# 1. Prepare deterministic 30-task stratified subset (or full 276 Lite split)
node bench/swt-bench-ab/prepare.mjs

# 2. Run paired A/B for any tier (haiku | sonnet | opus)
node bench/swt-bench-ab/run.mjs --model=haiku --limit=30 --release-tag=v0.10.0
```

---

## 4. `Lite-30` Negative Pilot & Stratified `SWT-bench Lite-60` (`v0.11.0-select`, `bench/swt-bench-v011/`)

- **Negative `Lite-30` pilot (`commit 90ce91a`, single-model fixes):** Early `v0.11` prototype scored `27/30` (`90.0%`, `Δᵃˡˡ 59.99%`) vs bare Opus control `28/30` (`93.3%`, `Δᵃˡˡ 63.05%`, McNemar `p = 1.0`; [`PAIRED_SUMMARY.json`](results/swt-bench-v011-lite30/PAIRED_SUMMARY.json)), motivating AST `F`-only isolation and cross-tier plausible fixes before `Lite-60`.
- **Paired Stratified `Lite-60` (`commits e258e05` Arm A / `ce1be9b` Arm B, `60` tasks across all `12` Lite repos, unmodified `swt-bench` `be12d4c8`):**

| Arm (`N = 60`, `0` errors) | `W` | `S` (Resolved, `95%` CI) | `F->P` | `P->P` | `Δᵃˡˡ` | Auxiliary Module CoveredKill (`<=14` mut.) | Mean Turns / List USD Equiv |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Arm A (`control`, bare `Opus 5.5`)** | `100.00%` | `81.67%` (`49/60`, `[70.08%, 89.44%]`) | `81.67%` | `3.33%` | **`68.76%`** | **`72.65%`** pooled / `72.34%` macro (`53/60`) | `5.4` turns / `$8.71` |
| **Arm B (`cupel-v011-select`)** | `100.00%` | **`86.67%` (`52/60`, `[75.83%, 93.09%]`, `+5.00 pp`)** | **`86.67%`** | **`0.00%`** | `64.63%` | `72.17%` pooled / `72.66%` macro (`57/60`) | `34.4` turns / `$28.21` |

- **Exact McNemar (`n = 60`):** `both = 48`, `cupel_only = 4`, `ctrl_only = 1`, `neither = 7` (`p = 0.3750`); cross-tier `PASS_INVARIANT` resolution precision **`36/36 (100.0%)`**.
- **Trade-off & post-Lite-60 change (`4820695`):** `Δᵃˡˡ` trailed `-4.13 pp` because all 4 Stage 1 prompts requested minimal single functions; commit `4820695` split prompts (2 minimal + 2 branch-covering), added `focusCoveragePct` tie-breaking in `dual-oracle.mjs`, and added a conditional `Opus 5.5` fallback when `0/4` Sonnet candidates reach `PASS_INVARIANT`. Full receipt: [`bench/results/swt-bench-v011-lite60/PAIRED_VALIDATION_RECEIPT.md`](results/swt-bench-v011-lite60/PAIRED_VALIDATION_RECEIPT.md).

---

## 5. Self-Evaluated `SWT-bench Verified` (`N = 433`): Single-Pass `v0.10.0` vs Cross-Tier `v0.11.0-select`

Not yet submitted. Graded with unmodified `logic-star-ai/swt-bench` (`be12d4c8`) against ETH SRI's `validate-verified-gold-1` via `bench/swt-bench-ab/eval_docker.py` (Epoch AI GHCR mirror first, Docker Hub fallback, retagged `swebench/sweb.eval.x86_64.*`, `linux/amd64` under Rosetta on Apple M2 Max `arm64`). Test containers ran `--network none`; Claude Code (`2.1.346`) ran host-side (`--disallowedTools WebFetch,WebSearch`, `git archive` worktrees; `tasks_433.json` outside worktrees; `--no-session-persistence` was not passed and `sandbox_enabled` was `false`), with post-hoc transcript auditing across all `3,178` sessions (`2,648` completed; `530` timed-out, `408` truncated on `SIGKILL`; `409` truncated lines scanned raw; `14/14` `--self-test`) confirming `0` leaks (`audit_transcripts.py`).

| Method (`N = 433` Verified) | Mode | `W` | `S` (Resolved, `95%` CI) | `F->P` | `P->P` | `Δᵃˡˡ` (`src.report` / native) | Turns · List Cost · Hours |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **`v0.11.0-select` (`Sonnet+Opus+Cupel`)** | Multi-cand. (`k=4` + AST `F`-gate + cond. `Opus`) | `100.00%` | **`92.15%` (`399/433`, `[89.23%, 94.33%]`)** | `93.07%` | **`2.08%`** | `69.75%` (`69.43%` 432-mean; **`-9.05 pp`**) | `>=28.82`† · `>=$206.50`† · `155.7h` |
| **`v0.10.0` (`Opus 5.5 + Cupel`)** | Single-pass `Opus 5.5` + `cupel-stdlib-oracle` | `100.00%` | `88.22%` (`382/433`, `[84.84%, 90.93%]`) | **`95.61%`** | `70.67%` | **`78.80%`** (`78.61%` 431-mean) | `6.71` · `$89.67` |
| Bugstack (`swtbench.com`) | External multi-cand. (`Sonnet 5.5 + Opus 5.5`) | — | `91.5%` | — | — | `72.2%` | — |
| Bare Opus 5.5 (`swtbench.com`) | External single-pass baseline | — | `87.8%` | — | — | `70.0%` | — |
| DPIAgent GPT-5 (with test selection) | External leaderboard entry | — | `87.5%` | — | — | `71.6%` | — |
| Human Gold (`Verified`) | Native Gold (`432`) / `delta_gold` (`430`) / README | `99.54%` | `99.08%` | `99.54%` | `14.09%` | `70.27%` / `70.76%` / `69.12%` | — |

- **System-Level Difference vs. `v0.10.0` & Completed-Session Lower Bounds (†):** `+3.93 pp` (`360` both, `39` `v0.11`-only, `22` `v0.10`-only, `12` neither, exact two-sided McNemar `p = 0.039617`); differs across models, prompts, turn budget (`>=4.3×` completed-session lower bound), list cost (`>=2.3×` completed-session lower bound), and `WebSearch` policy. `12,480` turns (`28.82/task`) and `$206.50` list equiv reflect the `2,648/3,178` completed sessions (`530/3,178 = 16.7%` timed-out/`SIGKILL`'d sessions—`408` truncated—booked as `0` turns / `$0`, logging `3,860` assistant messages / `2,640` tool calls / `~2,800` extra turns, `~+22%`). The Opus selector overrode the guard on `192/433` (`44.3%`) tasks, conditional Opus fallback ran on `164/433`, bug-line mutation evaluated `522` mutants across `221/433` tasks, and `42/433` had `0` valid plausible fixes.
- **Overlap, Sensitivity & Provenance:** Non-overlapping **Verified-417** resolves **`384/417 = 92.09%`**. Three `matplotlib` tasks re-run at `edce863` (cherry-picked to local `main` at `0f82314`) with `210s` / `64 MB` limits give **`396/433 = 91.45%`** sensitivity if counted as unresolved. `results.jsonl` records `provenance.cupelVersion: "0.10.0"` (`dual-oracle.mjs` is byte-identical to `v0.11.0`).
- **Verdict breakdown:** `PASS_INVARIANT` `288/295` (**`97.63%`** within that subset), `OVER_SPECIFIED` `64/78` (`82.05%`; `38/78` via `fixCount == 0` default), `MISSED_REPRO` `36/45` (`80.0%`; `4/45` under `fixCount == 0`), `FIX_DEPENDENT_ONLY` `10/14` (`71.43%`), `PRE_FIX_PINNED` `1/1`.
- **Auxiliary Diagnostic — `Post-Fix CoveredKill` (file-level, `<=14` sampled mutants):** Evaluates `K/(K+T+S)` on `src_files[0]` across the whole `test_files[0]` module (median `41` pre-existing tests, `345/377` sampled, `154` rows `covered_lines > coverable_lines`): `377/433` measured, `K = 3,083`, `T = 24`, `S = 1,243`, `Eval = 4,350`, Pooled `70.87%`, Macro `70.01%`, `0.55%` timeouts, `85.08%` cov (`56` unmeasured: `23` 60s timeout, `22` `base_passed==0`, `9` `covered_lines==0`, `2` no AST lines). Full receipt & manifests: [`VERIFIED_433_RECEIPT.md`](results/swt-bench-v011-verified/VERIFIED_433_RECEIPT.md), [`VERIFIED_433_SUMMARY.json`](results/swt-bench-v011-verified/VERIFIED_433_SUMMARY.json), [`submit-bundle/README.md`](results/swt-bench-v011-verified/submit-bundle/README.md) · Preprint DOI: [`10.5281/zenodo.25265553`](https://doi.org/10.5281/zenodo.25265553) · Public R2 mirror: [`SHA256SUMS.txt`](https://pub-7fae3e4db1ab4cd49b9228dad685b922.r2.dev/cupel/v0.11.0-select/SHA256SUMS.txt).

```sh
# Reproduce cross-tier generate-and-select, transcript audit, or auxiliary file-level module kill check:
node bench/swt-bench-v011/run_v011_select.mjs --help
python3 bench/swt-bench-v011/audit_transcripts.py --dir bench/results/swt-bench-v011-verified/cupel-v011-select/transcripts
python3 bench/swt-bench-v011/eval_postfix_strictkill.py --help
```
