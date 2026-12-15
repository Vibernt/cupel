# Cupel v0.11.0-select — `SWT-Bench Verified (433)` Verification Receipt

- **Date:** 2026-12-15
- **Status:** Self-evaluated using unmodified `logic-star-ai/swt-bench` (`be12d4c8`); not yet submitted. **STRICT LOCAL HOLD** until external re-audit + Owner GO.
- **Provenance & Commits:** `/Users/vid/vibernt/cupel`; branch at run time `feat/v0.11-guard` (`4820695` for `430` tasks, `edce863` for `3` `matplotlib` tasks; cherry-picked to local `main` at `0f82314`, unpushed; `origin/main` at `9f9358a` / `v0.11.0`). All `433` rows of `results.jsonl` record `provenance.cupelVersion: "0.10.0"` because `package.json` was bumped afterward; `dual-oracle.mjs` and `cupel_stdlib_oracle.py` (`53cc50c3...` on 430 tasks) are byte-identical to `v0.11.0`.
- **Host & Evaluator Setup:** Claude Code `2.1.346` ran host-side on Apple M2 Max (`arm64`, macOS `26.6.2`, Node `v26.13.1`) under `--permission-mode bypassPermissions --disallowedTools WebFetch,WebSearch --setting-sources "" --strict-mcp-config --no-session-persistence`, inside worktrees exported via `git archive <base_commit>` (note `tasks_433.json` and prior run outputs existed on host disk outside session worktrees). Test execution containers ran `--network none` using Epoch AI's public GHCR mirror (`ghcr.io/epoch-research/swe-bench.eval.x86_64.*`, Docker Hub fallback) retagged `swebench/sweb.eval.x86_64.*` under Rosetta `linux/amd64` emulation.

## 1. Official Unmodified `logic-star-ai/swt-bench` Docker Evaluation (`n = 433`, `0` errors)

| Metric | `v0.11.0-select` (Verified 433) | Exact Basis / True Mean / CI | `v0.10.0` Single-Pass | Difference / Notes |
|---|---:|---:|---:|---:|
| **Applicability ($\mathcal{W}$)** | **100.00%** | `433 / 433` | 100.00% (`433/433`) | `0.00 pp` |
| **Success Rate ($S$)** | **92.15%** | **`399 / 433`** (95% Wilson CI `[89.23%, 94.33%]`) | 88.22% (`382/433`, CI `[84.84%, 90.93%]`) | **`+3.93 pp`** system-level (`p = 0.0396`, `39` vs `22`) |
| **Non-overlapping Verified-417** | **92.09%** | **`384 / 417`** (excluding `16` tasks shared with `Lite-60`) | — | Confirms negligible tuning-overlap effect |
| **Sensitivity without 3 `matplotlib` re-runs** | **91.45%** | **`396 / 433`** (95% Wilson CI `[88.44%, 93.74%]`) | — | Counting the 3 `edce863` re-runs as failures |
| **$\text{F}\to\text{X}$** | **97.92%** | `424 / 433` | 99.08% (`429/433`) | `-1.15 pp` |
| **$\text{F}\to\text{P}$** | **93.07%** | `403 / 433` | 95.61% (`414/433`) | `-2.54 pp` |
| **$\text{P}\to\text{P}$** | **2.08%** | `9 / 433` | 70.67% (`306/433`) | `-68.59 pp` (side effect of AST `F`-Only Gate) |
| **Coverage Delta ($\Delta^{\text{all}}$, `src.report`)** | **69.75%** | `299.9306 / 430` (`69.43%` 432-mean; `69.42%` matched-430) | **78.80%** (`338.82/430`; `78.61%` 431-mean) | **`-9.05 pp` regression** (`F`-only gate); vs native Gold `70.27%` (`delta_gold` `70.76%`; README Gold `69.12%`) |
| **Coverage Delta Resolved ($\Delta^{S}$)** | **71.50%** | `285.2657 / 399` | 79.65% | `-8.15 pp` |
| **Coverage Delta Unresolved ($\Delta^{\text{not }S}$)** | **47.31%** | `14.6649 / 31` (`44.44%` true 33-mean) | 71.99% | `-24.68 pp` (`validate-verified-gold-1` omits `2` requests tasks) |

## 2. Auxiliary Diagnostic — `Post-Fix CoveredKill (file-level, <=14 sampled mutants)`
- **Scope & Limitation:** `eval_postfix_strictkill.py` measures $K / (K + T + S)$ (`CoveredKill` per Eq. 1) across covered lines of `src_files[0]` on gold-fixed repos, capped at `--max-mutants 14` (`345/377` measured tasks sampled) and running the **entire `test_files[0]` module** (median `41` pre-existing passing tests, mean `72.6`), so scores reflect module-level fault sensitivity rather than isolating added tests alone. (`154` rows logged `covered_lines > coverable_lines`.) On paired `Lite-60`, bare-Opus control scored `72.65%` pooled vs `v0.11.0-select` `72.17%`.
- **Measured (`377 / 433`, `87.1%`):** `K = 3,083`, `T = 24`, `S = 1,243`, `Eval = 4,350`, **Pooled `70.87%`**, **Macro `70.01%`**, Timeout Rate `0.55%`, Mean Source Cov `85.08%`.
- **Unmeasured (`56 / 433`):** `23` `baseline_60s_timeout`, `22` `base_passed == 0`, `9` `covered_lines == 0`, `2` `no_mutable_ast_lines`.

## 3. Pipeline Telemetry, Guard Activity & Resource Accounting
- **Cross-Model `PASS_INVARIANT` (`Opus 5.5` + `Sonnet 5.5` tiers within Claude 5.5):** Within the `295/433 (68.1%)` tasks receiving `PASS_INVARIANT`, conditional resolution precision was **`288 / 295 = 97.63%`** (measuring cross-tier agreement with the gold fix). Verdicts on remaining tasks: `OVER_SPECIFIED` `64/78` (`82.05%`; **`38/78` triggered the `fixCount == 0` default**), `MISSED_REPRO` `36/45` (`80.0%`), `FIX_DEPENDENT_ONLY` `10/14` (`71.43%`), `PRE_FIX_PINNED` `1/1`. (`42/433` tasks had `0` valid plausible fixes.)
- **Confound / Guard Attribution Note:** `v0.11.0-select` differs from `v0.10.0` at the **system level** (`Sonnet k=4` + Opus fixes/fallback/selector, prompts, `WebSearch` disabled in `v0.11` vs allowed in `v0.10`, `4.3x` turns, `2.3x` list cost). Inside `v0.11.0-select`, the Opus selector overrode `cupel guard`'s top pick on `192/433` (`44.3%`) tasks (`169/192 = 88.02%` resolved), conditional Opus fallback fired on `164/433` (`136/164 = 82.93%`), and bug-line mutation evaluated mutants on `221/433` tasks (`522` mutants total).
- **Compute:** `12,480` turns (`28.82/task`), **`$206.50`** list-price API equivalent (`$0.48/task`), **`155.7` summed agent-hours** (`3,178` raw `stream-json` transcripts saved).

## 4. Verification Checklist (Reproducible Transcript Audit & Confounds)
- **Automated Transcript Audit (`bench/swt-bench-v011/audit_transcripts.py`):** Scanned all `3,178` transcripts (`12,716` tool calls): `0` `WebFetch`/`WebSearch`, `0` gold-file (`tasks_433.json` / `FAIL_TO_PASS` / `hints_text` / `bench/results`) accesses, `0` external HTTP (`curl`/`wget`/`urllib`/`http.client` / `git fetch|pull|clone`) calls, `0` foreign-container `docker exec` calls; `59` sessions (`94` calls) used `docker exec` on own `/testbed`; `14` sessions (`16` calls) ran `git log` against single-commit/`<=base_commit` trees.
- **Re-runs & Recovery:** `3/433` `matplotlib` tasks (`matplotlib__matplotlib-25122`, `24026`, `26208`) failed `1 MB` `maxBuffer` or `90s` empty-`cleanBase` timeouts at `4820695` and passed after raising limits to `64 MB` / `210s` at `edce863` (oracle SHA `a314732fdfc369e1f6c1eb3853b98c909c2d7c2b6ab01b368c8c71059557f5b3`). Phase 2 recovered `django__django-13417` after an empty `0.15s` `pred_pre/test_output.txt` container drop (`0` remaining errors, `0` orphan containers).
