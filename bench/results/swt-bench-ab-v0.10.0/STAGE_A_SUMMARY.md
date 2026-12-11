# Cupel v0.10.0 — Stage A 3-Tier Paired SWT-bench Lite Summary (`N = 30/30` per tier, `90` paired tasks = `180` runs)

- **Generated:** 2026-12-10
- **Cupel:** `v0.10.0` (`--agent` pointer output `<= 300` tok, `.cupel/cache.json` SHA-256 cache, stratified per-file/fault-class sampling, local `git log` churn; commit `3b2802a`)
- **Agent & Anti-Contamination:** Claude Code `2.1.327`, `--max-turns 18`, `--setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}' --no-session-persistence`, `$0.00` direct API spend (OAuth subscription only), `0` rate limits, `0` infrastructure errors.
- **Official Format:** `swtbench.com` `predictions.jsonl` emitted for every arm (`30` lines per file, `6` files total).

## 3-Tier Headline Table

| Tier | Arm A F2P (Stock) | Arm B F2P (+ Cupel v0.10.0) | F2P Delta | P2P (A -> B) | Weighted `strictKillRate` (A -> B) | Covered `strictKillRate` (A -> B) | Both-Resolved `strictKillRate` (B win / A win / tie) | Mean Turns (A -> B) | List-Price Equiv. (A -> B) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| **Haiku 5.5** (`30/30`) | `18/30` (`60.00%`) | **`18/30` (`60.00%`)** | `0.00 pp` | `63.33% -> 63.33%` | `54.62% -> 63.86%` (**`+9.24 pp`**) | `86.34% -> 89.97%` (**`+3.63 pp`**) | **`4 / 0 / 13`** | `9.13 -> 10.93` | `$0.26 -> $0.33` |
| **Sonnet 5.5** (`30/30`) | `16/30` (`53.33%`) | **`17/30` (`56.67%`)** | **`+3.34 pp`** | `60.00% -> 56.67%` | `51.40% -> 57.44%` (**`+6.04 pp`**) | `85.66% -> 86.11%` (**`+0.45 pp`**) | `0 / 0 / 14` | `3.83 -> 3.63` (**`-0.20`**) | `$1.71 -> $1.82` |
| **Opus 5.5** (`30/30`) | `22/30` (`73.33%`) | **`23/30` (`76.67%`)** | **`+3.34 pp`** | `73.33% -> 80.00%` (**`+6.67 pp`**) | `62.27% -> 67.36%` (**`+5.09 pp`**) | `88.32% -> 90.33%` (**`+2.01 pp`**) | **`7 / 1 / 12`** | `5.30 -> 5.97` | `$5.11 -> $5.81` |
| **Aggregate (`90` pairs)** | **`56/90` (`62.22%`)** | **`58/90` (`64.44%`)** | **`+2.22 pp`** | `65.56% -> 66.67%` (**`+1.11 pp`**) | **`56.70% -> 63.42%` (`+6.72 pp`)** | **`87.00% -> 89.10%` (`+2.10 pp`)** | **`11 / 1 / 39`** | `6.09 -> 6.84` | `$7.08 -> $7.97` (`$0.00` billed) |

## Key Takeaways & Historical Comparison

1. **Pre-fix over-specification completely resolved:** Compared to our `v0.9.2` Sonnet RCT (`-16.66 pp` F2P drop due to verbose reports + unconstrained pre-fix assertion pinning), `v0.10.0` (`--agent` pointer output + guarded prompt) swung Sonnet F2P by **`+20.00 pp`** (`-16.66 pp -> +3.34 pp`) and delivered **positive or equal F2P across all three tiers** (`0.00 pp` Haiku, `+3.34 pp` Sonnet, `+3.34 pp` Opus).
2. **Consistent fault-protection lift on every single tier:** Weighted `strictKillRate` rose **`+9.24 pp`** (Haiku), **`+6.04 pp`** (Sonnet), and **`+5.09 pp`** (Opus) — **`+310` more strictly killed faults** across 90 pairs (`1,774 -> 2,084`), with **fewer timeouts** (`17 -> 16`) and **fewer survivors** (`248 -> 239`).
3. **11-to-1 win ratio on matched both-resolved pairs (`51` pairs):** On identical tasks where both Control and Treatment resolved official F2P, Cupel Arm B won `11`, lost `1`, and tied `39` (standouts: Haiku `sympy__sympy-21379` `6.66% -> 90.00%`, Haiku `sympy__sympy-23117` `46.66% -> 90.00%`, Opus `sympy__sympy-20590` `0% -> 75.00%` / `100%` covered).
4. **Top candidate for Stage B (`276/276` official `swtbench.com` submission):** **`claude-opus-5.5+cupel-0.10.0`** (`76.67%` F2P, `80.00%` P2P, `90.33%` covered `strictKillRate`, `7–1–12` matched kills, `21m55s` for 60 runs at `--workers=4`, `$0.00` direct API spend).

## Per-Tier Artifact Paths

- Haiku 5.5: [`haiku/REPORT.md`](haiku/REPORT.md), [`haiku/SUMMARY.json`](haiku/SUMMARY.json), `haiku/predictions/*.predictions.jsonl`
- Sonnet 5.5: [`sonnet/REPORT.md`](sonnet/REPORT.md), [`sonnet/SUMMARY.json`](sonnet/SUMMARY.json), `sonnet/predictions/*.predictions.jsonl`
- Opus 5.5: [`opus/REPORT.md`](opus/REPORT.md), [`opus/SUMMARY.json`](opus/SUMMARY.json), `opus/predictions/*.predictions.jsonl`
