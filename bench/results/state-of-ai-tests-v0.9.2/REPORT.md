# Cupel v0.9.2 — "State of AI-Written Tests" OSS Audit

- **Generated:** 2026-12-08T00:17:08.477Z
- **Cupel:** `@vibernt/cupel@0.9.2` (commit `e836442`), Python collector `vibernt-cupel@0.5.0`
- **Runtimes:** Node `v22.23.5`, `Python 3.12.13` (strictly sequential execution, `$0.00` LLM spend)
- **Completed:** **11 / 15** repositories audited cleanly (4 failed/excluded — disclosed below)

## Aggregate Findings (Timeouts Strictly Separated from Kills)

| Cohort | Repos | Evaluated | Covered Eval | Killed | Timeouts (Unproven) | Survived | No-Cov | Overall `strictKillRate` | Covered `strictKillRate` | Naive (if Timeouts=Kill) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **All Completed Repos** | 11 | 2030 | 1353 | 1035 | 53 | 265 | 677 | 50.99% | 76.5% | 80.41% |
| **AI / MCP Ecosystem** | 4 | 733 | 310 | 239 | 0 | 71 | 423 | 32.61% | 77.1% | 77.1% |
| **Mainstream JS / TS** | 3 | 521 | 432 | 304 | 36 | 92 | 89 | 58.35% | 70.37% | 78.7% |
| **Mainstream Python** | 4 | 776 | 611 | 492 | 17 | 102 | 165 | 63.4% | 80.52% | 83.31% |

## Per-Repository Audit Table

| Repo | Cohort | Lang / Runner | Pinned SHA | Baseline | Tests | Cov % | Eval | Killed | Timeouts | Survived | `strictKillRate` | Covered Kill % | Timeout Inflation | Audit Unnoticed | G6 Guard | Report (s) | PR-Diff (s) | Witness |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| [czlonkowski/n8n-mcp](https://github.com/czlonkowski/n8n-mcp) | ai-mcp | TypeScript / vitest | `12fa823e` | GREEN | 7713 | 0% | 200 | 0 | 0 | 0 | **0%** | n/a | 0 pp | 0 | skip | 119.64 | 60.01 | unproven(nc:200,sampled,skip:35,unm:202) |
| [punkpeye/fastmcp](https://github.com/punkpeye/fastmcp) | ai-mcp | TypeScript / vitest | `357e5630` | GREEN | 2208 | 71.04% | 136 | 88 | 0 | 19 | **64.7%** | 82.24% | 0 pp | 19 | FAIL | 386.78 | 42.87 | unproven(nc:29,sampled) |
| [immerjs/immer](https://github.com/immerjs/immer) | mainstream-js | TypeScript / vitest | `b80ac347` | GREEN | 74 | 23.21% | 197 | 72 | 1 | 51 | **36.54%** | 58.06% | +0.81 pp | 51 | PASS | 190.81 | 62.91 | unproven(to:1,nc:73,sampled) |
| [ai/nanoid](https://github.com/ai/nanoid) | mainstream-js | JavaScript / node | `ad8bc48d` | GREEN | 88 | 69.32% | 124 | 75 | 32 | 17 | **60.48%** | 60.48% | +25.81 pp | 17 | PASS | 58.97 | 7.14 | unproven(to:32) |
| [fastify/fast-json-stringify](https://github.com/fastify/fast-json-stringify) | mainstream-js | JavaScript / node | `bcde1864` | GREEN | 739 | 64.37% | 200 | 157 | 3 | 24 | **78.5%** | 85.33% | +1.63 pp | 24 | PASS | 107.93 | 4.41 | unproven(to:3,nc:16,sampled) |
| [54yyyu/zotero-mcp](https://github.com/54yyyu/zotero-mcp) | ai-mcp | Python / pytest | `c0193115` | GREEN | 5824 | 75.41% | 198 | 140 | 0 | 32 | **70.7%** | 81.4% | 0 pp | 32 | PASS | 526.82 | 181.33 | unproven(nc:26,sampled,skip:89) |
| [567-labs/instructor](https://github.com/567-labs/instructor) | ai-mcp | Python / pytest | `b01fff4e` | GREEN | 67 | 15.8% | 199 | 11 | 0 | 20 | **5.52%** | 35.48% | 0 pp | 20 | PASS | 29.48 | 3.39 | unproven(nc:168,sampled,skip:1) |
| [encode/httpx](https://github.com/encode/httpx) | mainstream-py | Python / pytest | `e347fb5e` | GREEN | 831 | 48.22% | 198 | 69 | 0 | 21 | **34.84%** | 76.67% | 0 pp | 21 | PASS | 26.56 | 4.82 | unproven(nc:108,sampled) |
| [pallets/click](https://github.com/pallets/click) | mainstream-py | Python / pytest | `08b803cf` | GREEN | 2653 | 72.16% | 191 | 129 | 0 | 28 | **67.53%** | 82.17% | 0 pp | 28 | PASS | 135.32 | 61.98 | unproven(nc:34,sampled,skip:26) |
| [jd/tenacity](https://github.com/jd/tenacity) | mainstream-py | Python / pytest | `72a0d432` | GREEN | 185 | 80.18% | 196 | 136 | 17 | 25 | **69.38%** | 76.4% | +9.55 pp | 25 | PASS | 82.42 | 9.69 | unproven(to:17,nc:18,sampled,skip:1) |
| [pallets/itsdangerous](https://github.com/pallets/itsdangerous) | mainstream-py | Python / pytest | `672971d6` | GREEN | 297 | 83.65% | 191 | 158 | 0 | 28 | **82.72%** | 84.95% | 0 pp | 28 | PASS | 22.09 | 1.8 | unproven(nc:5) |

## Witness & Failure / Exclusion Disclosure

| Repo | Status | Failure Stage | Exact Reason |
| --- | --- | --- | --- |
| [apify/apify-mcp-server](https://github.com/apify/apify-mcp-server) | `install_failed` | `install` | or code EBADDEVENGINES npm error EBADDEVENGINES The developer of this package has specified the following through devEngines npm error EBADDEVENGINES Invalid devEngines.packageManager npm error EBADDEVENGINES Invalid name "pnpm" does not ma |
| [pmndrs/zustand](https://github.com/pmndrs/zustand) | `report_failed` | `cupel_report` | cupel: added .scratch/ and .cupel/ to this clone's .git/info/exclude, so git does not list Cupel's working folders (never committed) cupel: collecting /private/tmp/cupel-bench-v0.9.2/repos/zustand (node:3774) ExperimentalWarning: stripTypeS |
| [modelcontextprotocol/python-sdk](https://github.com/modelcontextprotocol/python-sdk) | `baseline_failed` | `baseline` | k/lib/python3.12/site-packages/pluggy/_execution.py", line 147, in _multicall INTERNALERROR>     res = hook_impl.function(*args) INTERNALERROR>           ^^^^^^^^^^^^^^^^^^^^^^^^^ INTERNALERROR>   File "/private/tmp/cupel-bench-v0.9.2/venvs |
| [pallets/jinja](https://github.com/pallets/jinja) | `report_failed` | `cupel_report` | cupel: added .scratch/ and .cupel/ to this clone's .git/info/exclude, so git does not list Cupel's working folders (never committed) cupel: collecting /private/tmp/cupel-bench-v0.9.2/repos/jinja cupel: external collector: pytest cupel: muta |
