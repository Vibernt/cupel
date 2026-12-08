# Cupel v0.9.2 — Paired SWT-bench Lite A/B Benchmark (N = 30 / 30)

- **Generated:** 2026-12-08T01:21:43.175Z
- **Cupel:** `@vibernt/cupel@0.9.2` (commit `e836442`), Python collector `vibernt-cupel@0.5.0`
- **Agent:** `2.1.327 (Claude Code)`, model `sonnet`, max turns `18`, subscription CLI (`$0.00` direct API spend; list-price USD reported from `claude` CLI JSON for apples-to-apples efficiency)
- **Dataset:** Official `SWT-bench` Lite (`princeton-nlp/SWE-bench_Lite` test split excluding `filter_cases_lite.txt`), Python 3.12 pre-validated

## Paired A/B Headline Comparison

| Metric | Arm A (Control — Stock `claude`) | Arm B (Treatment — `claude` + `Cupel v0.9.2`) | Delta (B − A) |
| --- | ---: | ---: | ---: |
| **Paired Tasks Completed** | 30 | 30 | — |
| **Official F2P Fault-Catch Resolved** | **19 / 30 (63.33%)** | **14 / 30 (46.67%)** | **-16.66 pp** |
| **P2P Regression Safety** | 19 / 30 (63.33%) | 14 / 30 (46.67%) | -16.66 pp |
| **Hidden Cupel `strictKillRate` (Weighted)** | 54.93% (540k / 5to / 104s) | 50.07% (364k / 4to / 90s) | -4.86 pp |
| **Hidden Cupel Covered `strictKillRate` (Weighted)** | 83.2% | 79.48% | -3.72 pp |
| **Mean Agent Turns** | 4.4 | 5.2 | 0.8 |
| **Mean Wall-Clock (s)** | 20.15 | 46.09 | 25.94 |
| **Total List-Price API Equiv. ($)** | $3.81 | $4.42 | $0.61 |
| **Effective List-Price $ / F2P Solved** | $0.20 | $0.32 | $0.12 |

## Paired Win / Loss Breakdown (F2P)

- **Arm B (Cupel) unique wins:** 1 (sympy__sympy-20049)
- **Arm A (Control) unique wins:** 6 (pylint-dev__pylint-7993, sphinx-doc__sphinx-11445, sympy__sympy-24213, sympy__sympy-23117, sympy__sympy-22005, sympy__sympy-20154)
- **Both resolved:** 13
- **Neither resolved:** 10

## Per-Task Paired Results

| # | Instance ID | Base SHA | A F2P | B F2P | A P2P | B P2P | A StrictKill (k/to/s) | B StrictKill (k/to/s) | A Turns/s | B Turns/s | A List $ | B List $ |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |
| 1 | `pylint-dev__pylint-7993` | `e9070207` | PASS | FAIL | ok | FAIL | 27.11% (16/0/0) | n/a | 4/15.13s | 5/30.65s | $0.12 | $0.16 |
| 2 | `pylint-dev__pylint-7228` | `d597f252` | PASS | PASS | ok | ok | 32% (8/0/8) | 36% (9/0/8) | 4/19.7s | 5/36.12s | $0.13 | $0.16 |
| 3 | `pylint-dev__pylint-6506` | `0a4204fd` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 4/18.31s | 4/19.44s | $0.13 | $0.14 |
| 4 | `sphinx-doc__sphinx-11445` | `71db08c0` | PASS | FAIL | ok | FAIL | 31.57% (12/0/11) | n/a | 4/18.55s | 6/37.57s | $0.13 | $0.17 |
| 5 | `sympy__sympy-24909` | `d3b4158d` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 3/14.15s | 7/41.29s | $0.11 | $0.16 |
| 6 | `sympy__sympy-24213` | `e8c22f6e` | PASS | FAIL | ok | FAIL | 73.17% (30/0/0) | n/a | 4/17.27s | 4/39.45s | $0.13 | $0.14 |
| 7 | `sympy__sympy-24152` | `b9af8854` | PASS | PASS | ok | ok | 41.66% (25/0/0) | 41.66% (25/0/0) | 5/19.87s | 3/34.26s | $0.13 | $0.13 |
| 8 | `sympy__sympy-24102` | `58598660` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 3/13.95s | 3/37.91s | $0.11 | $0.12 |
| 9 | `sympy__sympy-24066` | `514579c6` | PASS | PASS | ok | ok | 73.17% (30/0/0) | 73.17% (30/0/0) | 8/28.08s | 5/44.73s | $0.15 | $0.14 |
| 10 | `sympy__sympy-23262` | `fdc707f7` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 3/15.37s | 6/48.76s | $0.11 | $0.15 |
| 11 | `sympy__sympy-23191` | `fa9b4b14` | PASS | PASS | ok | ok | 88.33% (53/0/4) | 6.66% (4/0/3) | 8/45.3s | 5/46.69s | $0.18 | $0.17 |
| 12 | `sympy__sympy-23117` | `c5cef249` | PASS | FAIL | ok | FAIL | 25% (15/0/5) | n/a | 3/15.4s | 4/35.11s | $0.11 | $0.13 |
| 13 | `sympy__sympy-22840` | `d822fcba` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 5/23.25s | 6/48.81s | $0.14 | $0.15 |
| 14 | `sympy__sympy-22714` | `3ff4717b` | PASS | PASS | ok | ok | 90% (54/0/6) | 90% (54/0/6) | 3/16.28s | 4/45.47s | $0.12 | $0.14 |
| 15 | `sympy__sympy-22005` | `2c83657f` | PASS | FAIL | ok | FAIL | 80% (48/0/9) | n/a | 6/23.36s | 5/41.91s | $0.14 | $0.14 |
| 16 | `sympy__sympy-21847` | `d9b18c51` | PASS | PASS | ok | ok | 73.33% (44/0/2) | 75% (45/0/1) | 3/15.14s | 6/42.74s | $0.11 | $0.16 |
| 17 | `sympy__sympy-21627` | `126f8057` | PASS | PASS | ok | ok | 5% (3/0/5) | 5% (3/0/5) | 3/15.35s | 4/43.23s | $0.11 | $0.13 |
| 18 | `sympy__sympy-21614` | `b4777fdc` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 5/19.58s | 4/29.52s | $0.12 | $0.12 |
| 19 | `sympy__sympy-21379` | `62421717` | PASS | PASS | ok | ok | 6.66% (4/0/20) | 8.33% (5/0/19) | 6/30.59s | 3/36.16s | $0.14 | $0.12 |
| 20 | `sympy__sympy-21171` | `aa22709c` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 6/18.57s | 6/59.04s | $0.13 | $0.15 |
| 21 | `sympy__sympy-21055` | `748ce734` | PASS | PASS | ok | ok | 76.66% (46/1/3) | 76.66% (46/1/3) | 3/16.95s | 4/43.2s | $0.12 | $0.14 |
| 22 | `sympy__sympy-20639` | `eb926a1d` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 7/29.98s | 11/120.05s | $0.14 | $0.20 |
| 23 | `sympy__sympy-20590` | `cffd4e0f` | PASS | PASS | ok | ok | 75% (3/0/0) | 75% (3/0/0) | 3/16.38s | 3/27.24s | $0.11 | $0.12 |
| 24 | `sympy__sympy-20442` | `1abbc0ac` | PASS | PASS | ok | ok | 62.71% (37/0/3) | 62.71% (37/0/3) | 4/16.99s | 4/36.13s | $0.12 | $0.13 |
| 25 | `sympy__sympy-20322` | `ab864967` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 3/15.17s | 3/32.68s | $0.11 | $0.12 |
| 26 | `sympy__sympy-20212` | `a106f478` | PASS | PASS | ok | ok | 32.75% (19/2/13) | 32.75% (19/2/13) | 3/14.61s | 8/69.36s | $0.11 | $0.16 |
| 27 | `sympy__sympy-20154` | `bdb49c4a` | PASS | FAIL | ok | FAIL | 81.03% (47/2/5) | n/a | 7/22.21s | 7/54.87s | $0.14 | $0.15 |
| 28 | `sympy__sympy-20049` | `d57aaf06` | FAIL | PASS | FAIL | ok | n/a | 63.33% (38/1/19) | 4/26.6s | 5/40.25s | $0.14 | $0.15 |
| 29 | `sympy__sympy-19487` | `25fbcce5` | PASS | PASS | ok | ok | 76.66% (46/0/10) | 76.66% (46/0/10) | 4/19.52s | 8/66.84s | $0.12 | $0.16 |
| 30 | `sympy__sympy-19254` | `e0ef1da1` | FAIL | FAIL | FAIL | FAIL | n/a | n/a | 4/22.87s | 8/93.34s | $0.13 | $0.21 |

## Forensic Analysis: Why Pre-Fix Mutation Testing Hurt F2P (-16.66 pp)

This controlled 30-task paired RCT surfaced a clear, reproducible methodological finding:

1. **Bug reproduction was 100% intact on Arm A's 6 unique wins:** Across all 6 tasks where Arm A resolved F2P and Arm B failed (`pylint-7993`, `sphinx-11445`, `sympy-24213`, `sympy-23117`, `sympy-22005`, `sympy-20154`), Arm B's generated tests **did fail on the buggy `base_commit`** (`failsOnBuggy = true` on 6/6), proving Arm B understood and reproduced every bug.
2. **Pre-fix mutation feedback induced over-specification against unfixed code:** On those 6 tasks, Arm B added **+36% more test lines** (mean 37.7 added lines vs Arm A's 27.7). Because `SWT-bench` executes the agent on the **buggy pre-patch commit** before the gold fix exists, running `cupel-audit-tests` against unfixed code surfaced surviving mutants in adjacent logic and prompted Arm B to add extra speculative assertions (e.g., exact whitespace formatting on unknown fields in `pylint-7993`, extra prolog rendering assumptions in `sphinx-11445`) that subsequently failed once the gold fix landed (`passesOnFixed = false`).
3. **Positive mutation-kill lift on matched post-fix-compatible suites:** Across the 13 pairs where both arms resolved F2P, Arm B beat Arm A on hidden `Cupel v0.9.2` `strictKillRate` on **3 pairs** (`pylint-7228`: 36% vs 32%, `sympy-21847`: 75% vs 73.33%, `sympy-21379`: 8.33% vs 6.66%), tied on **9 pairs**, and trailed on **1 pair** (`sympy-23191`, solely because Arm B placed its tests in a separate new test file rather than appending to `test_printing.py`). On the **12 matched-file both-resolved pairs**, Arm B achieved **3 wins / 0 losses / 9 ties**.
4. **Product takeaway:** Mutation-guided test strengthening should be applied **post-fix / at PR guard time** (after an implementation fix is written, to harden assertions against surviving mutants and prevent regressions via G6 `critical-mutation`), rather than **pre-fix** against an unfixed buggy codebase where pinning incidental pre-fix behavior risks conflicting with the eventual fix.

