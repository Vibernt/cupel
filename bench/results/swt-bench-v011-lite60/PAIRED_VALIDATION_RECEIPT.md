# Cupel v0.11.0-select Paired Stratified `Lite-60` Validation — 5-Gate Receipt

- **Date:** 2026-12-13
- **Repo / Branch:** `Vibernt/cupel` (`feat/v0.11-guard`; Arm A @ `e258e05`, Arm B @ `ce1be9b`; `main` / `v0.10.0` `packages/` untouched)
- **Dataset:** `bench/swt-bench-v011/tasks_lite60.json` (`n = 60`, exact proportional stratification across all 12 SWT-bench Lite repos, deterministic SHA-256 selection)
- **Compute / List-Price API Equivalent:** Arm A `$8.71` (`5.4` mean turns), Arm B `$28.21` (`$0.47/task`, `34.4` mean turns), executed via Claude Code OAuth (`env -u ANTHROPIC_API_KEY`).
- **Pilot Summary:** On this `60`-task stratified pilot, `v0.11.0-select` differed from bare Opus 5.5 by `+5.00 pp` in `S` (`86.67%` vs `81.67%`, exact two-sided McNemar `p = 0.3750`, `4:1`), reached `36/36 (100.0%)` conditional resolution within the `PASS_INVARIANT` subset, reduced `P->P` to `0.00%`, and traded off `-4.13 pp` in `Δall` (`64.63%` vs `68.76%`).

## 1. Headline Paired Results (Official Unmodified `logic-star-ai/swt-bench` Docker Eval, `n = 60`, `0` errors)

| Arm | `W` | `S` (Resolved) | `F->X` | `F->P` | `P->P` | `Δall` | `ΔS` | Mean Turns | Mean Wall | List USD Equiv |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Arm A (`control`, bare Opus 5.5)** | 100.00% | **81.67% (49/60)** | 98.33% | 81.67% | 3.33% | **68.76%** | 75.24% | 5.4 | 43.9s | $8.71 |
| **Arm B (`cupel-v011-select`)** | 100.00% | **86.67% (52/60)** | 98.33% | 86.67% | **0.00%** | **64.63%** | 68.95% | 34.4 | 345.2s | $28.21 ($0.47/task) |
| **Delta (`Arm B − Arm A`)** | 0.00 pp | **+5.00 pp** | 0.00 pp | **+5.00 pp** | **-3.33 pp** | **-4.13 pp** | -6.29 pp | 6.37× | 7.86× | 3.24× |

- **Exact 2×2 Paired McNemar (`n = 60`):** `both = 48`, **`cupel_only = 4`** (`django__django-12470`, `django__django-12747`, `psf__requests-3362`, `sympy__sympy-20322`), **`ctrl_only = 1`** (`pallets__flask-5063`), `neither = 7`, **exact two-sided `p = 0.3750`**.
- **Per-Repo Breakdown Across All 12 Repos:**
  - `django/django`: `83.3% (20/24)` -> `91.7% (22/24)` (`+8.3 pp`)
  - `sympy/sympy`: `75.0% (12/16)` -> `81.2% (13/16)` (`+6.2 pp`)
  - `psf/requests`: `0.0% (0/1)` -> `100.0% (1/1)` (`+100.0 pp`)
  - `pallets/flask`: `100.0% (1/1)` -> `0.0% (0/1)` (`-100.0 pp`, sole `ctrl_only` loss)
  - Ties on remaining 8 repos: `astropy` (1/1), `matplotlib` (4/5), `seaborn` (1/1), `xarray` (0/1), `pylint` (1/1), `pytest` (2/2), `scikit-learn` (5/5), `sphinx` (2/2).

## 2. Cross-Tier Invariance Verdict Signal

| Cross-Tier `cupel guard --invariance` Verdict | Tasks | Official SWT-Bench Resolved | Conditional Resolution |
|---|---:|---:|---:|
| **`PASS_INVARIANT` (`Opus fix` AND `Sonnet fix` agree)** | **36** | **36 / 36** | **100.0%** |
| `MISSED_REPRO` | 8 | 7 / 8 | 87.5% |
| `OVER_SPECIFIED` | 14 | 9 / 14 | 64.3% |
| `FIX_DEPENDENT_ONLY` | 2 | 0 / 2 | 0.0% |

- Moving from single-model Opus-on-Opus fixes (`Lite-30`: `23/25 = 92.0%`) to cross-tier `Opus 5.5 + Sonnet 5.5` fixes raised conditional resolution within `PASS_INVARIANT` to `36/36` (`100.0%`) on this 60-task pilot (both tiers belong to the Claude 5.5 family, so correlated specification priors remain possible on larger sets).
- The AST `F`-Only Gate drove `P->P` to `0.00%` (vs `3.33%` Control).

## 3. Auxiliary Diagnostic — Post-Fix CoveredKill (file-level, <=14 sampled mutants)

*Scope note:* `eval_postfix_strictkill.py` computes `CoveredKill = K / (K + T + S)` across covered lines of `src_files[0]` using the entire `test_files[0]` module (capped at `--max-mutants 14`), so it reflects whole-module fault sensitivity rather than isolating newly added tests alone.

| Arm | Measured | `K` | `T` | `S` | Eval | Pooled CoveredKill | Macro CoveredKill | Timeout Rate | Mean Source Cov |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Arm A (`control`)** | 53/60 | 433 | 1 | 162 | 596 | **72.65%** | **72.34%** | 0.17% | 87.16% |
| **Arm B (`cupel-v011-select`)** | 57/60 | 459 | 1 | 176 | 636 | **72.17%** | **72.66%** (+0.32 pp) | 0.16% | 84.12% |

- **Matched Pairs (`n = 52/60`):** Control `72.97%` pooled / `73.25%` macro vs `v0.11.0-select` `72.21%` pooled / `72.56%` macro (whole-module diagnostic; neither arm has a meaningful separation here).

## 4. Diagnosis of the `-4.13 pp` `Δall` Trade-off & Post-Pilot Changes

Inspection of the top coverage gaps (`matplotlib-23562`, `sklearn-11040`, `django-11742`, `django-12700`, `sympy-22840`) identified two design limits in the pilot runner:
- All 4 Stage 1 Sonnet prompts requested *"one concise minimal test function"*, and Cupel `--focus-lines` only ran on `rankedIds.slice(0, 2)` without weighting `focusCoveragePct`. On multi-branch bugs, Sonnet covered 1 branch (`focusCov = 35-40%`) while bare Opus covered 2-3 branches.
- The sole `ctrl_only` loss (`pallets__flask-5063`) occurred when `0/4` Sonnet candidates achieved `PASS_INVARIANT` (`OVER_SPECIFIED`).

**Changes applied before Verified (`433`) in commit `4820695`:**
1. Split Stage 1 `k=4` into `2` minimal + `2` issue-branch-coverage `F`-only Sonnet candidates.
2. Run Cupel `--focus-lines` bug-line coverage on all `PASS_INVARIANT` candidates and break ties by `focusCoveragePct + StrictKill`.
3. Add a conditional `1`-shot `Opus 5.5` candidate fallback exclusively when `0/4` Sonnet candidates reach `PASS_INVARIANT`.

## 5. Mandatory 5-Gate Verification Receipts

- **Gate 1 (Real Packages Only):** Evaluated via unmodified `logic-star-ai/swt-bench` (`be12d4c8e7a5315a6bd60b0cad72736e96a4af3e`), real `packages/cupel/bin/cupel.mjs guard --invariance`, and `cupel-stdlib-oracle v0.11.0` inside official prebuilt `swebench/sweb.eval.x86_64.*:latest` containers.
- **Gate 2 (Input, Metadata & Host/Container Execution Disclosure):** Both arms received identical `problem_statement` inputs and `git archive <base_commit>` zero-`.git`-history worktrees. Test execution containers ran with `--network none`; Claude Code inference ran host-side under `--permission-mode bypassPermissions --disallowedTools WebFetch,WebSearch --setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}'` (not inside OS-isolated agent sandboxes; host disk outside worktrees contained task files, and `--no-session-persistence` was not passed). Full `stream-json` transcripts were saved in both arms.
- **Gate 3 (Positive-Control Solvability):** Official `swt-bench` Lite gold baseline covers all 276 Lite tasks (and our Lite-30 gold check verified `30/30 = 100.0%` in this exact Docker environment); `59/60` tasks had non-null `coverage_delta_gold` computed directly inside `eval_docker.py`.
- **Gate 4 (Harness Confound & Environment Audit):** Colima verified at `CPUs=4 Mem=8307167232` (~8 GB), `0` errors across all 120 official Docker evals, `0` sleep confounds, `0` orphan containers after completion. Early Arm B runner bugs (`.candidates` vs `.ranked` + ANSI pytest codes) were caught at task 3/60, fixed cleanly in `ce1be9b`, stale Arm B outputs wiped, and Arm B re-run fresh from `0/60`.
- **Gate 5 (Raw-Log Traceability & Disclosure):** Every number computed directly from persisted raw files under `bench/results/swt-bench-v011-lite60/` (`swt-eval/`, `control/results.jsonl`, `cupel-v011-select/results.jsonl`, `pfsk_*.jsonl`).
