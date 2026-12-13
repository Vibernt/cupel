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

In our initial `v0.9.2` paired RCT (`30` tasks), running mutation hardening *pre-fix* on unfixed buggy code caused the agent to add `+36%` extra assertions that pinned unfixed behavior, lowering F2P from `19/30` (`63.33%`) to `14/30` (`46.67%`, `-16.66 pp`), even though Arm B won `3/0/9` on `strictKillRate` across the `12` matched-file both-resolved pairs. That negative finding established Cupel's exact workflow boundary: **harden post-fix / PR diffs, never pin unfixed code pre-fix**. Report: [`bench/results/swt-bench-ab-v0.9.2/REPORT.md`](results/swt-bench-ab-v0.9.2/REPORT.md).

### `v0.10.0` 3-Tier Paired A/B (`Haiku 5.5` / `Sonnet 5.5` / `Opus 5.5`, `N = 30/30` per tier = `90` paired tasks / `180` runs)

All 180 runs completed with `0` rate limits, `0` infra errors, `$0.00` direct API spend (OAuth subscription), and official `swtbench.com` `predictions.jsonl` emitted for every arm (`bench/results/swt-bench-ab-v0.10.0/`):

| Tier | Arm A F2P (Stock) | Arm B F2P (`+ Cupel v0.10.0`) | F2P Delta | P2P (A → B) | Weighted `strictKillRate` (A → B) | Covered `strictKillRate` (A → B) | Both-Resolved `strictKillRate` (B / A / tie) | Mean Turns (A → B) | List-Price Equiv. (A → B) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| **Haiku 5.5** (`30/30`) | `18/30` (`60.00%`) | **`18/30` (`60.00%`)** | `0.00 pp` | `63.33% → 63.33%` | `54.62% → 63.86%` (**`+9.24 pp`**) | `86.34% → 89.97%` (`+3.63 pp`) | **`4 / 0 / 13`** | `9.13 → 10.93` | `$0.26 → $0.33` |
| **Sonnet 5.5** (`30/30`) | `16/30` (`53.33%`) | **`17/30` (`56.67%`)** | **`+3.34 pp`** | `60.00% → 56.67%` | `51.40% → 57.44%` (**`+6.04 pp`**) | `85.66% → 86.11%` (`+0.45 pp`) | `0 / 0 / 14` | `3.83 → 3.63` (`-0.20`) | `$1.71 → $1.82` |
| **Opus 5.5** (`30/30`) | `22/30` (`73.33%`) | **`23/30` (`76.67%`)** | **`+3.34 pp`** | `73.33% → 80.00%` (`+6.67 pp`) | `62.27% → 67.36%` (**`+5.09 pp`**) | `88.32% → 90.33%` (`+2.01 pp`) | **`7 / 1 / 12`** | `5.30 → 5.97` | `$5.11 → $5.81` |
| **Aggregate (`90` pairs)** | `56/90` (`62.22%`) | **`58/90` (`64.44%`)** | **`+2.22 pp`** | `65.56% → 66.67%` (`+1.11 pp`) | `56.70% → 63.42%` (**`+6.72 pp`**) | `87.00% → 89.10%` (`+2.10 pp`) | **`11 / 1 / 39`** (`p = 0.006`) | `6.09 → 6.84` | `$7.08 → $7.97` (`$0.00` billed) |

### Full `N = 276` Official Docker-Graded `SWT-bench Lite` Paired A/B (`Opus 5.5`)

Evaluated all `276/276` official `princeton-nlp/SWE-bench_Lite` (`--filter_swt`) instances for both Control (`claude-opus-5.5`) and Treatment (`claude-opus-5.5+cupel-0.10.0`) using unmodified `logic-star-ai/swt-bench` grading/coverage/reporting (`bench/swt-bench-ab/eval_docker.py`) and ETH SRI's official `validate-lite-gold-1` baseline (`$0.00` direct API spend; list-price equiv `\$64.41` vs `\$64.37`, mean `7.60` vs `8.02` turns):

| Metric / Exogenous Slice | Arm A (`claude-opus-5.5`) | Arm B (`claude-opus-5.5+cupel-0.10.0`) | Delta / Exact Test |
| --- | ---: | ---: | --- |
| Official `src.report` Applicability (`W`) | `98.19%` | `97.10%` | `-1.09 pp` |
| Official `src.report` Success Rate (`S`) | `82.97%` (`229/276`) | `81.52%` (`225/276`) | `-1.45 pp` |
| Official `src.report` `F->X` / `F->P` / `P->P` | `96.38%` / `93.84%` / `78.26%` | `95.29%` / `90.58%` / `70.65%` | `-1.09` / `-3.26` / `-7.61 pp` |
| Official Coverage Delta (`Δᵃˡˡ`; Gold Lite `71.84%`) | `80.29%` (`Δˢ = 82.32%`) | `79.77%` (`Δˢ = 82.05%`) | `-0.52 pp` |
| Unfiltered `276/276` (`evaluation_results/*.json`) | `231/276` (`83.70%`, `0` err) | `227/276` (`82.25%`, `1` empty patch) | McNemar `p = 0.6358` (`18` vs `22`) |
| Pre-treatment Stage A runnable (`N=30`; Cupel ran `24/30`) | `23/30` (`76.67%`) | `24/30` (`80.00%`) | `+3.33 pp` (directional, McNemar `p = 1.0`) |
| Pre-treatment Stage B legacy-env (`N=246`; Cupel ran `8/246`) | `208/246` (`84.55%`) | `203/246` (`82.52%`) | `-2.03 pp` (`p = 0.4996`) |

- **Disclosure:** Upstream `logic-star-ai/swt-bench` `figures/util.py` defaults `_filter_cases()` to `"all"` (Lite+Full+Verified union), excluding 2 resolved Lite instances (`pydata__xarray-4094`, `scikit-learn__scikit-learn-25747`) from `src.report` while keeping denominator `276`. Agent inference ran on host Python 3.12 `uv` venvs; on the `246` legacy 2018–2022 tasks where host Python 3.12 prevented local Cupel execution on `96.7%` of tasks, Arm B received no live mutation feedback and landed at statistical parity (`p = 0.4996`). Full report: [`bench/results/swt-bench-ab-v0.10.0/STAGE_B_OFFICIAL_DOCKER_REPORT.md`](results/swt-bench-ab-v0.10.0/STAGE_B_OFFICIAL_DOCKER_REPORT.md).

### Reproduce in one command

```sh
# 1. Prepare deterministic 30-task stratified subset (or full 276 Lite split)
node bench/swt-bench-ab/prepare.mjs

# 2. Run paired A/B for any tier (haiku | sonnet | opus)
node bench/swt-bench-ab/run.mjs --model=haiku --limit=30 --release-tag=v0.10.0
```
