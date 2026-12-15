# SWT-bench Verified (433) Local Submission Bundle — `claude-sonnet+opus+cupel-0.11.0-select` (HOLD FOR AUDIT + OWNER GO)

## Provenance & Method Disclosure
- **Model Identifier (`model_name_or_path`):** `claude-sonnet+opus+cupel-0.11.0-select`
- **Status:** Self-evaluated using unmodified `logic-star-ai/swt-bench` (`be12d4c8`, clean `git status`); not yet submitted.
- **Code Provenance:** Run executed on branch `feat/v0.11-guard` at `4820695` (`430` tasks) and `edce863` (`3` `matplotlib` tasks re-run with `210s` timeout / `64 MB` buffer; only `edce863` was cherry-picked to local `main` at `0f82314`, unpushed; `origin/main` is `9f9358a`). All `433` rows in `results.jsonl` record `provenance.cupelVersion: "0.10.0"` (bump occurred later in `5a1282a`), while `dual-oracle.mjs` and the `430`-task oracle (`53cc50c3...`) are byte-identical to `v0.11.0`.
- **Architecture:** Cross-model generate-and-select (`k=4` Claude Sonnet 5.5 candidates -> AST fail-only filter -> Claude Opus 5.5 + Sonnet 5.5 blind plausible fixes -> conditional Opus 5.5 fallback on `164/433` -> `cupel guard --invariance` + bug-line mutation oracle on `221/433` tasks [`522` mutants] -> 1-turn Opus 5.5 selector [`192/433` guard overrides]). Completed-session compute lower bounds (`2,648/3,178` completed sessions): `12,480` turns (`28.82`/task), `$206.50` list-price API equiv (`$0.48`/task), `155.7` summed agent-hours (`530/3,178 = 16.7%` timed-out/`SIGKILL`'d sessions—`408` truncated—booked as `0` turns / `$0`, logging `3,860` assistant messages / `2,640` tool calls / `~2,800` extra turns, `~+22%`). (Contrast: single-pass `v0.10.0` averaged `6.71` turns, `$89.67` list equiv.)
- **Environment & Image Substitution:** Agent inference (`Claude Code 2.1.346`) ran host-side on Apple M2 Max (`arm64`, macOS `26.6.2`) with `--permission-mode bypassPermissions --disallowedTools WebFetch,WebSearch --setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}'` (`--no-session-persistence` was not passed; `sandbox_enabled: false`; host tools `Task`, `Workflow`, `SendMessage`, `ListAgents`, `RemoteTrigger`, and Docker socket were available but unused) and `git archive <base_commit>` worktrees (test containers ran `--network none`; host disk outside worktree held `tasks_433.json`). Official `eval_docker.py` (`L50-125`) pulled prebuilt x86_64 images first from Epoch AI's public GHCR mirror (`ghcr.io/epoch-research/swe-bench.eval.x86_64.*`, Docker Hub fallback), retagged `swebench/sweb.eval.x86_64.*`, and executed via Rosetta `linux/amd64` emulation (`0` changes to grading/coverage/report code).

## Official Unmodified `python -m src.report --dataset verified` Results
| Metric | `v0.11.0-select` (Verified 433) | Exact Count / CI / True Mean | `v0.10.0` Single-Pass |
|---|---:|---:|---:|
| **Applicability ($\mathcal{W}$)** | **100.00%** | `433 / 433` (`0` errors) | 100.00% (`433/433`) |
| **Success Rate ($S$)** | **92.15%** (`92.1478%`) | **`399 / 433`** (`95%` CI `[89.23%, 94.33%]`) | 88.22% (`382/433`, CI `[84.84%, 90.93%]`) |
| **Non-overlapping Verified-417** | **92.09%** | `384 / 417` (excl. `16` shared with `Lite-60`) | — |
| **Sensitivity excl. 3 `matplotlib` re-runs** | **91.45%** | `396 / 433` (`95%` CI `[88.44%, 93.74%]`) | — |
| **$\text{F}\to\text{X}$ / $\text{F}\to\text{P}$** | **97.92%** / **93.07%** | `424 / 433` / `403 / 433` | 99.08% / 95.61% |
| **$\text{P}\to\text{P}$** | **2.08%** | `9 / 433` (Hard `F`-Only Gate) | 70.67% (`306/433`) |
| **Coverage Delta ($\Delta^{\text{all}}$, `src.report`)** | **69.75%** (`69.43%` 432-mean) | `299.9306 / 430` (`-9.05 pp` vs `v0.10.0`) | **78.80%** (`78.61%` 431-mean) |
| **Gold Baseline Reference** | `70.27%` native / `69.12%` README | `70.76%` `validate-verified-gold-1` `delta_gold` (`65.29%` stale `pred`) | — |
| **$\Delta^{S}$ / $\Delta^{\text{not }S}$** | **71.50%** / **47.31%** | `285.2657 / 399` & `14.6649 / 31` (`44.44%` 33-mean) | 79.65% / 71.99% |

- **System-Level Difference vs. `v0.10.0` (`n = 433`):** Exact `2x2` McNemar `+3.93 pp` (`360` both, `39` `v0.11`-only, `22` `v0.10`-only, `12` neither, `p = 0.039617`); not an isolated guard ablation because models, prompts, turn budgets (`>=4.3x` completed-session lower bound), list cost (`>=2.3x` completed-session lower bound), and `WebSearch` policy changed together.
- **Auxiliary Diagnostic — Post-Fix CoveredKill (file-level, <=14 sampled mutants):** `K/(K+T+S)` on `test_files[0]` (median `41` pre-existing passing tests, `--max-mutants 14`, `345/377` sampled, `154` `covered_lines > coverable_lines`): `measured = 377/433`, `K = 3,083`, `T = 24`, `S = 1,243`, `Eval = 4,350`, Pooled `70.87%`, Macro `70.01%`, Timeout Rate `0.55%`, Mean Source Cov `85.08%` (`56` unmeasured: `23` timeout, `22` `base_passed==0`, `9` `covered_lines==0`, `2` no AST lines). Does not isolate newly added tests alone.

## Post-Hoc Transcript Audit & Confounds
1. **Transcript Audit (`bench/swt-bench-v011/audit_transcripts.py`):** Post-hoc scan across all `3,178` session transcripts (`2,648` completed; `530` timed-out, `408` truncated on `SIGKILL`; `409` truncated lines scanned raw; `12,716` tool calls across all tool names case-insensitively) verified **0** `WebFetch`/`WebSearch`, **0** `tasks_433.json`/`tasks_*`/`FAIL_TO_PASS`/`hints_text`/`bench/results` accesses, **0** external network (`curl`/`wget`/`pip install`/`urllib`/`requests.*`/`nc`/`ssh`/`git fetch|pull|clone`) calls, and **0** foreign-container `docker exec` calls (`59` sessions/`94` calls invoked `docker exec` on own `/testbed`; `14` sessions/`16` calls ran `git log` on single-commit/`<=base_commit` trees).
2. **Phase 1 & 2 Recoveries & Denominator Offset:** Documented `3` `matplotlib` re-runs (`edce863`, oracle SHA `a314732fdfc369e1f6c1eb3853b98c909c2d7c2b6ab01b368c8c71059557f5b3`), `django__django-13417` Phase 2 container recovery, and the `-2` `psf/requests` upstream `validate-verified-gold-1` denominator offset (`+0.32 pp` on `Δall`).

## Files in This Bundle (`SHA256SUMS.txt` covers all artifacts except `SUBMISSION_EMAIL_DRAFT.md`)
- `claude-sonnet+opus+cupel-0.11.0-select.predictions.jsonl.zip`
- `evaluation_results/claude-sonnet+opus+cupel-0.11.0-select.cupel_v011_select_verified.json`
- `src_report_verified.txt`, `src_report_verified_latex.txt`
- `run_instance_swt_logs_verified.tar.gz`
- `transcripts_3178_verified_v011.tar.gz` (`3,178` regular `.jsonl` session files, zero macOS `._*` AppleDouble files, `27 MB`)
- `pfsk_verified_v011.jsonl` (auxiliary file-level Post-Fix CoveredKill JSONL)
- `VERIFIED_433_SUMMARY.json`, `README.md`, `SHA256SUMS.txt`
- `SUBMISSION_EMAIL_DRAFT.md` *(excluded from `SHA256SUMS.txt` so inserting live hosted URLs before sending never invalidates the manifest)*
