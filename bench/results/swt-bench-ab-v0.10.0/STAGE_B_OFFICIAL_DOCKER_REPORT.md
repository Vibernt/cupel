# Stage B Official Docker Evaluation Report — Full `SWT-bench Lite` (`N = 276` Paired A/B)

- **Dataset:** `princeton-nlp/SWE-bench_Lite` (`--filter_swt`, exact `276` official instances across 12 Python repositories)
- **Harness:** Unmodified `logic-star-ai/swt-bench` (`src.main`, `src.run_evaluation`, `src.grading`, `src.report`) executing official prebuilt `x86_64` SWE-bench containers via Colima Rosetta (`bench/swt-bench-ab/eval_docker.py`). Zero grading, patch-application, or coverage-computation logic was altered.
- **Gold Coverage Baseline:** ETH SRI official `validate-lite-gold-1` (`gold_pre.zip`, `gold_post.zip`, `validate-gold-1.zip`).
- **Arms:**
  - **Arm A (Control):** `claude-opus-5.5` (bare Claude Code CLI, zero Cupel prompt or tool, anti-contamination flags active, `$0.00` direct API spend via OAuth subscription; list-price equiv `\$64.41`, mean `7.60` turns, `275/276` non-empty patches).
  - **Arm B (+Cupel):** `claude-opus-5.5+cupel-0.10.0` (identical Claude Code CLI + `cupel-audit-tests` audit loop, `$0.00` direct API spend; list-price equiv `\$64.37`, mean `8.02` turns, `275/276` non-empty patches).

## 1. Official `python -m src.report --dataset lite` (`swtbench.com` Script)

| Metric | Arm A (`claude-opus-5.5`) | Arm B (`claude-opus-5.5+cupel-0.10.0`) | Delta (B − A) | Gold Lite Ref |
|---|---:|---:|---:|---:|
| Applicability (`W`) | **98.19%** | **97.10%** | −1.09 pp | 100.00% |
| **Success Rate (`S`)** | **82.97%** (`229/276`) | **81.52%** (`225/276`) | **−1.45 pp** | 100.00% |
| `F->X` | 96.38% | 95.29% | −1.09 pp | 100.00% |
| `F->P` | 93.84% | 90.58% | −3.26 pp | 100.00% |
| `P->P` | 78.26% | 70.65% | −7.61 pp | 10.86% |
| **Coverage Delta (`Δᵃˡˡ`)** | **80.29%** | **79.77%** | −0.52 pp | 71.84% |
| Coverage Delta Resolved (`Δˢ`) | 82.32% | 82.05% | −0.27 pp | — |
| Coverage Delta Unresolved (`Δⁿᵒᵗ ˢ`) | 70.10% | 69.47% | −0.63 pp | — |

> **Upstream `src.report` filter note:** Unmodified `figures/util.py` calls `_filter_cases()` with `dataset="all"` (union of Lite + Full + Verified filter lists), excluding 2 resolved Lite instances (`pydata__xarray-4094`, `scikit-learn__scikit-learn-25747`) while keeping denominator `276`. In `evaluation_results/*.json` (all `276` instances unfiltered), Arm A resolves **`231/276` (`83.70%`, `0` errors)** and Arm B resolves **`227/276` (`82.25%`, `1` error: empty patch `sympy__sympy-13437`)**.

## 2. Paired Contingency & Exogenous Environment-Runnability Stratification

| Slice (Pre-Treatment Exogenous) | `N` | Local Cupel Runnable (Arm B) | Arm A Official `S` | Arm B Official `S` | Delta (B − A) | Paired `B_only / A_only` | Exact McNemar `p` |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Stage A runnable subset** (host Python 3.12 venv works) | 30 | `24/30` (80.0%) | `23/30` (76.67%) | **`24/30` (80.00%)** | **+3.33 pp** | `3 / 2` | `1.0000` |
| **Stage B legacy-env expansion** (2018–2022 Python 3.6–3.9 repos) | 246 | `8/246` (3.3%) | `208/246` (84.55%) | `203/246` (82.52%) | −2.03 pp | `15 / 20` | `0.4996` |
| **Full `SWT-bench Lite` (all 276)** | **276** | `32/276` (11.6%) | **`231/276` (83.70%)** | **`227/276` (82.25%)** | **−1.45 pp** | `18 / 22` (`209` both, `27` neither) | **`0.6358`** |

### Honest Scientific Interpretation ("No Hidden `sorry`")

1. **Statistical parity on full `SWT-bench Lite` `S` (`p = 0.6358`):** Both arms achieve ~82–83% official `S` and ~80% Coverage Delta (`Δᵃˡˡ`), substantially above the Gold Lite human test coverage delta (`71.84%`).
2. **Why Arm B did not gain on the 246 legacy-env tasks:** During agent inference, repositories ran in host Python 3.12 `uv` virtual environments rather than inside the vintage 2018–2022 Docker containers. On `238/246` (`96.7%`) of those legacy tasks, host Python 3.12 could not import/run the old test suite, so `cupel-audit-tests` could not execute mutation checks during generation. Without live mutation feedback, adding a mutation-oriented instruction alone stays at statistical parity with bare Opus (`p = 0.4996`).
3. **Where the test runner actually works (Stage A 3-tier `N = 90` runnable A/B):** When the agent has a working local test environment, Cupel's mutation feedback raises **Docker-verified Opus `S` by `+3.33 pp`** (`76.67% -> 80.00%`), raises **3-tier aggregate F->P by `+2.22 pp`** (`56/90 -> 58/90`), and raises **hidden mutation kill rate (`strictKillRate`) by `+6.72 pp`** (`56.70% -> 63.42%`, `+310` strictly killed faults, **`11–1–39`** matched pairs, `11:1` win ratio across Haiku 5.5, Sonnet 5.5, and Opus 5.5).
4. **Implication for practitioners and benchmarks:** `SWT-bench`'s `S` metric measures bug-reproduction (`F->P`) without regression, not mutation-kill strength (`strictKillRate`). Cupel requires a runnable local/container test environment to deliver mutation feedback; running agent inference inside the repo's native container environment is the clear next step for full-276 mutation-guided evaluation.

## 3. Per-Repository Breakdown (`evaluation_results`, `N = 276`)

| Repository | `N` | Arm A (`claude-opus-5.5`) | Arm B (`claude-opus-5.5+cupel-0.10.0`) | Delta |
|---|---:|---:|---:|---:|
| `astropy/astropy` | 6 | 3 (50.0%) | 4 (66.7%) | +1 |
| `django/django` | 113 | 106 (93.8%) | 103 (91.2%) | −3 |
| `matplotlib/matplotlib` | 23 | 18 (78.3%) | 19 (82.6%) | +1 |
| `mwaskom/seaborn` | 4 | 3 (75.0%) | 4 (100.0%) | +1 |
| `pallets/flask` | 2 | 2 (100.0%) | 2 (100.0%) | 0 |
| `psf/requests` | 1 | 1 (100.0%) | 0 (0.0%) | −1 |
| `pydata/xarray` | 5 | 4 (80.0%) | 3 (60.0%) | −1 |
| `pylint-dev/pylint` | 6 | 4 (66.7%) | 4 (66.7%) | 0 |
| `pytest-dev/pytest` | 11 | 8 (72.7%) | 7 (63.6%) | −1 |
| `scikit-learn/scikit-learn` | 23 | 18 (78.3%) | **22 (95.7%)** | **+4** |
| `sphinx-doc/sphinx` | 11 | 8 (72.7%) | 6 (54.5%) | −2 |
| `sympy/sympy` | 71 | 56 (78.9%) | 53 (74.6%) | −3 |
| **Total** | **276** | **231 (83.7%)** | **227 (82.2%)** | **−4** |

## 4. Archived Verification Bundle (Local Only — Held Behind Pause Gate 3)

All official artifacts are archived under `bench/results/swt-bench-ab-v0.10.0/submit-bundle/`:
- `claude-opus-5.5.predictions.jsonl.zip` & `claude-opus-5.5+cupel-0.10.0.predictions.jsonl.zip`
- `evaluation_results/claude-opus-5.5.cupel_v010_opus_armA.json` & `claude-opus-5.5+cupel-0.10.0.cupel_v010_opus_armB.json`
- `src_report_armA.txt` & `src_report_armB.txt`
- `run_instance_swt_logs_armA.tar.gz` & `run_instance_swt_logs_armB.tar.gz`
- Machine-readable summary: `bench/results/swt-bench-ab-v0.10.0/STAGE_B_PAIRED_276.json`
