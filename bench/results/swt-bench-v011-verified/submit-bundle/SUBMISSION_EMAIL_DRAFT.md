# SWT-Bench Verified Submission Email Draft (LOCAL HOLD — DO NOT SEND BEFORE EXTERNAL RE-AUDIT + OWNER GO)

## Pre-Send Owner Checklist (Complete Before Sending)
- [ ] Push local commits (`0f82314` / `swt-verified-433` tag) and publish `submit-bundle` + `transcripts_3178_verified_v011.tar.gz` to Cloudflare R2 / GitHub Release
- [ ] Mint Zenodo DOI for `paper/main.pdf` (`v0.11.0`)
- [ ] Replace the hosted URL lines in Section 3 below with the live links (never send placeholder tokens)

---

- **To:** `submit@swtbench.com`
- **Subject:** `SWT-Bench Verified Submission: claude-sonnet+opus+cupel-0.11.0-select (92.15% S, 69.75% Δall)`

---

Hello Niels, Mark, and the SWT-Bench team,

We would like to submit our evaluation results on **SWT-Bench Verified (`433` official instances)** for **Cupel (`v0.11.0`, MIT)** (`https://github.com/Vibernt/cupel`).

### 1. Method & Architecture (`claude-sonnet+opus+cupel-0.11.0-select`)

- **Model identifier (`model_name_or_path`):** `claude-sonnet+opus+cupel-0.11.0-select`
- **Multi-candidate cross-model generate-and-select workflow:**
  - *Stage 1 (Generation + Deterministic `F`-Only Gate):* `Claude Sonnet 5.5` generates `k = 4` blind candidate test patches (`2` minimal reproduction candidates, `2` issue-branch coverage candidates) from `git archive <base_commit>` worktrees (`--disallowedTools WebFetch,WebSearch`, MCP disabled). A deterministic AST filter (`bench/swt-bench-v011/strip_tests_ast.py`) removes any newly added test that already passes on `base_commit`.
  - *Stage 2 (Cross-Model Plausible Fixes + Bug-Line Mutation):* Independent blind fixes from `Claude Opus 5.5` and `Claude Sonnet 5.5` (preserving pre-existing tests) test candidate invariance across implementations (`cupel guard --invariance`). If `0/4` Sonnet candidates achieve `PASS_INVARIANT`, a conditional single `Claude Opus 5.5` candidate fallback runs (`164/433` tasks). Cupel's stdlib oracle (`cupel_stdlib_oracle.py`, `--focus-lines`) measures bug-line coverage and strict mutation kills on `PASS_INVARIANT` candidates (`221/433` tasks reached mutant evaluation, `522` mutants total).
  - *Stage 3 (Selection & Compute):* `Claude Opus 5.5` (`--max-turns 1 --tools ""`) selects the final patch from the ranked candidate matrix (`192/433` tasks overrode the guard's top candidate). Across all `433` tasks: `12,480` total turns (`28.82`/task), `$206.50` total list-price API equivalent (`$0.48`/task), and `155.7` summed agent-hours. Cupel itself performs zero LLM or network calls.
- **Full environment & provenance disclosures:**
  1. *Host agent execution + post-hoc transcript audit:* Test containers ran with `--network none`; Claude Code (`2.1.346`) ran host-side on Apple M2 Max (`arm64`, macOS `26.6.2`) under `--permission-mode bypassPermissions --disallowedTools WebFetch,WebSearch` (`tasks_433.json` existed on host disk outside the exported `git archive` worktree). Our reproducible post-hoc audit script (`bench/swt-bench-v011/audit_transcripts.py`) verified across all `3,178` saved `stream-json` transcripts (`12,716` tool calls): `0` `WebFetch`/`WebSearch`, `0` gold-file/sibling-result accesses, `0` external `curl`/`wget`/`git fetch|clone` calls, and `0` foreign-container `docker exec` calls (`59` sessions/`94` calls used `docker exec` inside own `/testbed`).
  2. *Docker evaluation environment:* Unmodified `logic-star-ai/swt-bench` (`be12d4c8`, clean `git status`) invoked via `bench/swt-bench-ab/eval_docker.py`, which overrides only prebuilt image lookup (`L50-125`), pulling public Epoch AI GHCR mirror images (`ghcr.io/epoch-research/swe-bench.eval.x86_64.*`, Docker Hub fallback), retagging `swebench/sweb.eval.x86_64.*`, and running `linux/amd64` containers under Rosetta on `arm64`.
  3. *Recorded version string & `3`-task `matplotlib` re-run:* Rows of `results.jsonl` log `provenance.cupelVersion: "0.10.0"` because `package.json` was bumped after the run (`dual-oracle.mjs` at run commit `4820695` and `edce863` is byte-identical to `v0.11.0`). Three `matplotlib` tasks (`25122`, `24026`, `26208`) errored/over-stripped on default `1 MB` / `90s` bounds and were re-run after raising bounds to `64 MB` / `210s` (`edce863`), changing sensitivity from `396/433` (`91.45%`) to `399/433` (`92.15%`). (For `Lite-60` non-overlap: `384/417 = 92.09%` on tasks outside `Lite-60`.)

### 2. Official `logic-star-ai/swt-bench` Results (`--dataset verified`, `N = 433`)

Graded against ETH SRI `validate-verified-gold-1` (`--compute_coverage true --timeout 1800`, `0` errors):

| Metric | `claude-sonnet+opus+cupel-0.11.0-select` | Notes / Exact Basis |
|---|---:|---|
| **Applicability ($\mathcal{W}$)** | **100.00%** (`433 / 433`) | `0` errors (`433` completed) |
| **Success Rate ($S$)** | **92.15%** (`92.1478%`) | **`399 / 433`** (`95%` Wilson CI `[89.23%, 94.33%]`) |
| **$\text{F}\to\text{X}$** | **97.92%** (`97.9215%`) | `424 / 433` |
| **$\text{F}\to\text{P}$** | **93.07%** (`93.0716%`) | `403 / 433` |
| **$\text{P}\to\text{P}$** | **2.08%** (`2.0785%`) | `9 / 433` (Hard `F`-Only Gate) |
| **Coverage Delta ($\Delta^{\text{all}}$, `src.report`)** | **69.75%** (`69.7513%`) | `299.9306 / 430` (`69.43%` true 432-mean; native Gold `70.27%`; README Gold `69.12%`) |
| **Coverage Delta Resolved ($\Delta^{S}$)** | **71.50%** (`71.4952%`) | `285.2657 / 399` |
| **Coverage Delta Unresolved ($\Delta^{\text{not }S}$)** | **47.31%** (`47.3061%`) | `14.6649 / 31` (`44.44%` true 33-task unresolved mean) |

*(Upstream `src.report` divides summed coverage deltas across `432` natively countable tasks by `430` from `validate-verified-gold-1`, which omits `psf__requests-1142` and `psf__requests-2931`; both tasks resolved cleanly in native Docker logs with gold deltas `0.6667` and `0.7500`.)*

### 3. Repository, Trajectories & Artifacts

- **Repository (MIT):** `https://github.com/Vibernt/cupel` (tag `swt-verified-433`, engine `v0.11.0`)
- **Documentation:** `https://vibernt.github.io/cupel/`
- **Transcript & Evaluation Bundles (archived offline with SHA-256 verification):**
  - Attached (`submit-bundle`): `claude-sonnet+opus+cupel-0.11.0-select.predictions.jsonl.zip`, `evaluation_results/claude-sonnet+opus+cupel-0.11.0-select.cupel_v011_select_verified.json`, `src_report_verified.txt`, `src_report_verified_latex.txt`, `VERIFIED_433_SUMMARY.json`
  - **Hosted Archives Required Before Send (`run_instance_swt_logs_verified.tar.gz` + `transcripts_3178_verified_v011.tar.gz` + Zenodo Paper PDF):** *(Insert live Cloudflare R2 / GitHub Release / Zenodo URLs per checklist above before sending)*

### 4. SHA-256 Digests (`submit-bundle/SHA256SUMS.txt`)

- `claude-sonnet+opus+cupel-0.11.0-select.predictions.jsonl.zip`: `833f0e6060c95ebe7cf4cf89217caa03f4a14a1900aa0048a653115bda172ec1`
- `evaluation_results/claude-sonnet+opus+cupel-0.11.0-select.cupel_v011_select_verified.json`: `e2132e0dd1ca1630f9a3cf3418d4d8a54701181fd65cb580ea4cbcd7c7184f93`
- `src_report_verified.txt`: `ccf3f36dabe9909387868fd53592cf115f50c0a775db3132bfd777b64001134b`
- `src_report_verified_latex.txt`: `d894ee125e29591fb65b2b24362e60cfae2ccdda52c12feb45d906b511e3ef9a`
- `run_instance_swt_logs_verified.tar.gz`: `0a8d578082e0e3048e3117bd8c4911a1d493e984c0e10790215d2f050e647c76`
- `transcripts_3178_verified_v011.tar.gz`: `305cb9680b8d698032e9b38d49d37445307ada711d2c71169df42fd804a9f8cc`
- `pfsk_verified_v011.jsonl`: `207b69ae5c163f19605698e0fcaa17bb8f9f9667813d51726aa2065a2ae4d408`
- `VERIFIED_433_SUMMARY.json`: `df929ea810634a8924c45e9a82689073eea807425c7bec3f19cc7ee15879af5a`

Please let us know if you need any additional logs or reproduction details.

Best regards,
Vidhata Nand
Founder, Vibernt (`https://vibernt.ai`)
