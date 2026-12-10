# Cupel `v0.9.2` — 4 MIT-Safe Upgrades Before-vs-After Benchmark

- **Branch:** `feat/mit-upgrades-bench` (HOLD push / release / `npm publish` until Owner review)
- **License / Deps / Telemetry:** 100% MIT · **0 external dependencies** · **0 telemetry** · **0 proprietary Lattice/Prill code**
- **Harness:** [bench/mit-upgrades/bench.mjs](../../mit-upgrades/bench.mjs)
- **Raw data:** [before.json](before.json) (`v0.9.2` baseline) · [after.json](after.json) (all 4 upgrades combined)

## 1. SHA-256 Content-Hash Mutant Cache (`.cupel/cache.json` + `--no-cache`)
4-module critical JS/TS project (`src/{auth,billing,limits,pricing}.mjs` + shared `src/helper.mjs`, 166 total base+head mutants on `cupel guard --base main --runs 1`):

| Metric | Before (`v0.9.2`) | After (`.cupel/cache.json`) | Delta / Speedup |
| --- | ---: | ---: | ---: |
| **Cold `cupel guard`** | 4,866 ms (`166` run, `0` reused) | 5,575 ms (`166` run, `0` reused) | — (`--no-cache`: 5,520 ms) |
| **Repeat `guard` (1 of 4 files edited)** | **4,799 ms** (`166` run, `0` reused) | **1,572 ms** (`19` run, **`147` reused**) | **`3.05×` faster vs Before (`3.55×` vs cold)** |
| **Repeat `guard` (identical working tree)** | **5,067 ms** (`166` run, `0` reused) | **1,014 ms** (`0` run, **`166` reused**) | **`5.00×` faster vs Before (`5.50×` vs cold)** |
| **Safety control 1:** weakened assertion in edited file | Caught (`exit 1`) | Caught (`exit 1`) | **0 false passes** |
| **Safety control 2:** edited shared `src/helper.mjs` (untouched `billing.mjs`) | Caught (`exit 1`) | Invalidated & Caught (`exit 1`) | **0 false passes** |
| **Safety control 3:** weakened test of untouched source | Caught (`exit 1`) | Invalidated & Caught (`exit 1`) | **0 false passes** |

## 2. Stratified Per-File & Per-Fault-Class Mutant Diversity Sampling
Skewed multi-file PR (1 large 120-site file `src/engine-core.mjs` + 3 small 8-site critical files `auth-check.mjs`, `billing-cap.mjs`, `rate-limit.mjs`, each with a weakened assertion across `boundary` / `logical` / `return-value`), averaged across 5 seeds (`1, 2, 3, 7, 42`):

| Budget (`maxMutants`) | Metric | Before (Uniform Fisher-Yates) | After (Stratified File × Fault-Class) | Delta |
| ---: | --- | ---: | ---: | ---: |
| **16** | Small-file coverage | 20.00% | **100.00%** | **+80.00 pp** |
| **16** | Small-file regression catch rate | 13.33% | **100.00%** | **+86.67 pp (`7.5×`)** |
| **16** | Operator diversity (mean) | 5.00 | **7.00** | **+2.00** |
| **24** | Small-file coverage | 40.00% | **100.00%** | **+60.00 pp** |
| **24** | Small-file regression catch rate | 13.33% | **100.00%** | **+86.67 pp (`7.5×`)** |
| **24** | Operator diversity (mean) | 6.00 | **7.00** | **+1.00** |
| **40** | Small-file coverage | 53.33% | **100.00%** | **+46.67 pp** |
| **40** | Small-file regression catch rate | 13.33% | **100.00%** | **+86.67 pp (`7.5×`)** |
| **40** | Operator diversity (mean) | 6.40 | **7.00** | **+0.60** |

## 3. Lightweight Local `git log` Churn Prioritization
10-file repo where 2 bug-fix hotspot files (`src/z-hot-a.mjs`, `src/z-hot-b.mjs` — sorted LAST alphabetically) have 6 recent `fix:` commits and weakened assertions, while 8 stable files have 1 initial commit:

| Budget (`maxMutants`) | Metric | Before (`v0.9.2`) | After (`git log` Churn) | Delta |
| ---: | --- | ---: | ---: | ---: |
| **6** | Hotspot mutant share | 16.67% (`1/6`) | **66.67% (`4/6`)** | **+50.00 pp (`4.0×`)** |
| **6** | Hotspot files covered | 1 / 2 | **2 / 2** | **+100%** |
| **6** | Hotspot regressions caught | 0 / 2 (0%) | **2 / 2 (100%)** | **+100 pp** |
| **10** | Hotspot mutant share | 30.00% (`3/10`) | **40.00% (`4/10`)** | **+10.00 pp** |
| **10** | Hotspot regressions caught | 1 / 2 (50%) | **2 / 2 (100%)** | **+50 pp** |
| **Non-git dir** | Graceful no-op fallback | OK (`exit 0`) | OK (`exit 0`, `{}`) | **0 errors** |

## 4. Pointer-First Compact Agent Output (`--agent` / `--format agent`)
Measured on 2-module failing fixture with 8 surviving mutants (`ceil(chars / 4)` estimated tokens, D5-compliant):

| Command | `--format text` | `--json` | `--format sarif` | **`--agent` (After)** | Savings vs JSON / SARIF | `<= 300` tok? |
| --- | ---: | ---: | ---: | ---: | --- | :---: |
| `cupel report` | 69 *(no pointers)* | 929 | 496 | **218** | **−76.5% / −56.0%** | **YES** |
| `cupel audit` | 745 | 1,156 | 2,135 | **215** | **−81.4% / −89.9%** | **YES** |
| `cupel guard` | 200 | 832 | 2,360 | **237** | **−71.5% / −90.0%** | **YES** |
| `cupel diff` | 186 | 490 | — | **120** | **−75.5%** (vs text: **−35.5%**) | **YES** |

Every `--agent` output includes exact `file:line:col:operator | hint: ... | tests: <covering_test_file>` pointers, `strictKillRate`, and `witness` status in `<= 237` tokens with zero forbidden D5 vocabulary.
