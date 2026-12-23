# MCP for coding agents

<p class="lead">Give Claude Code, Cursor, or Codex CLI direct, local access to Cupel's preflight, audit, fast changed-lines diff, review packs, dual-oracle invariance guard, and merge guard over stdio—with zero network or model calls.</p>

<div class="meta-bar">
  <span class="badge badge-core">CLI v0.11.1</span>
  <span class="badge badge-core">MCP 2025-06-18 · 2025-03-26</span>
  <span class="badge">Local stdio JSON-RPC 2.0</span>
  <span class="badge">Progress &amp; cancellation</span>
  <span class="badge">Zero network calls</span>
</div>

The [support matrix](support.md) defines all **7 Core runtimes** (JS/TS, Python, Rust, Go, Ruby Minitest, Dart &amp; Flutter, and Cloudflare `workerd`). Every MCP tool runs locally with zero LLM calls and zero API keys (`$0.00` verifier tax).

`cupel mcp` runs over stdio (one JSON-RPC 2.0 message per line on stdout; diagnostics only on stderr). While a long-running tool executes, the server remains responsive to `ping` and `tools/list`, streams `notifications/progress` whenever the client sends `_meta.progressToken`, and honours `notifications/cancelled`. Pass `--root /path/to/repo` (or a monorepo package directory with its own `cupel.json`); omitted `--root` defaults to the nearest `cupel.json` up to the Git root.

## Connect your coding agent

Install `@vibernt/cupel` globally (`npm install -g @vibernt/cupel`), run via `npx -y @vibernt/cupel mcp`, or point your client at an offline-installed `cupel` binary or local `node /path/to/packages/cupel/bin/cupel.mjs mcp`.

### Claude Code

```sh
claude mcp add cupel -- node /path/to/packages/cupel/bin/cupel.mjs mcp --root /path/to/repo
```

### Cursor

Add to `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "cupel": {
      "command": "node",
      "args": ["/path/to/packages/cupel/bin/cupel.mjs", "mcp", "--root", "/path/to/repo"]
    }
  }
}
```

### Codex CLI

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.cupel]
command = "node"
args = ["/path/to/packages/cupel/bin/cupel.mjs", "mcp", "--root", "/path/to/repo"]
```

In non-interactive `codex exec` runs, pass `--approve-for-me` so Codex routes MCP tool calls to its automatic reviewer instead of blocking on interactive approval (verified with Codex CLI 0.163).

## Recommended agent workflow

<div class="steps">
  <div class="step">
    <span class="step-num">1</span>
    <div class="step-body">
      <strong>Preflight with <code>cupel_doctor</code></strong>
      <span>Verify config, runtimes, and collectors in under a second without executing project tests.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">2</span>
    <div class="step-body">
      <strong>Inspect evidence with <code>cupel_audit</code> or <code>cupel_review</code></strong>
      <span>Read the named tests and their assertions before changing anything—Cupel never advises removing a test.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">3</span>
    <div class="step-body">
      <strong>Iterate fast with <code>cupel_diff</code></strong>
      <span>Run covering tests and mutate only changed lines while editing (<code>wholeGuardPass: false</code>).</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">4</span>
    <div class="step-body">
      <strong>Verify protection with a fresh <code>cupel_guard</code></strong>
      <span>Compare against base before committing; any critical removal or downgrade requires human-supplied <code>approvals</code>.</span>
    </div>
  </div>
</div>

## Available tools

| Tool | Purpose | Key inputs |
| --- | --- | --- |
| `cupel_doctor` | Fast read-only preflight of config, runtimes, and collectors (no tests run). | `config` |
| `cupel_diff` | Fast scoped changed-lines inner-loop check (`wholeGuardPass: false`). | `base` or `files`, `input`, `config`, `runs`, `noMutation`, `maxMutants`, `reuse`, `noReuse` |
| `cupel_audit` | Six-question read-only suite audit (wrong tests, zero-catch tests, unnoticed faults, overlap, combining, coverage, speed). | `input`, `config`, `limit` (default 10), `runs`, `out`, `noMutation`, `reuse`, `noReuse` |
| `cupel_review` | Candidate evidence pack before refactoring or merging tests. | `input`, `config`, `units`, `limit` (default 50), `assertions`, `runs`, `out`, `noMutation`, `reuse`, `noReuse` |
| `cupel_guard` | Whole-suite protection check against base (default `HEAD`). | `baseInput`, `headInput`/`input`, `base`, `changed`, `allowRuntimeChange`, `approvals`, `config`, `runs`, `out`, `noMutation`, `reuse`, `noReuse` |
| `cupel_guard_invariance` | Pure deterministic dual-oracle invariance guard (`v0.11.0`, zero LLM calls): classifies candidate test patches across `base_commit` and independent plausible fixes, lints brittle assertions, and ranks by invariance + bug-line coverage + `StrictKill`. | `candidates` (inline array) or `input` (JSON file path) |
| `cupel_check` | Review evidence for specific new or changed test IDs/files (default: all units). | `tests`, `input`/`headInput`, `baseInput`/`base`, `config`, `runs`, `out`, `noMutation`, `reuse`, `noReuse` |
| `cupel_report` | Whole-suite scores, tiers, and advice (supports paged historical snapshot replay). | `input`, `config`, `runs`, `out`, `noMutation`, `reuse`, `noReuse`, `page`, `pageSize`, `retain`, `snapshotId` |
| `cupel_plan` | Priority run order: critical, changed, then rest. | `input`, `changed`, `config`, `runs`, `out` |
| `cupel_label` | Inspect each unit's tier and reason (paged). | `input`, `config`, `runs`, `out`, `page`, `pageSize` |

### Response format

- Every tool returns two text content items: a **one-line summary** (including strict kill/timeout counts and certifying witness status on `report`, `audit`, `guard`, and `diff`) and **compact JSON**.
- A guard or check failure is a normal tool result (`isError: false`) carrying the full engine report; usage and environment errors set `isError: true`.
- `cupel_report` pages `units` (default `50`, max `200`) as `{ suite, units, groups, witness, page, pages }`, and `cupel_label` pages as `{ suite, units, groups, page, pages }`.
- `approvals` accepts a JSON file path or an array of `{ "action": "remove" | "downgrade", "id", "by" }` supplied by a person; Cupel never creates approvals. Missing assertion sidecars or pseudo-test `functionSites` simply omit those optional fields.

## Cross-Model Generate-and-Select workflow (`v0.11.0`)

When a coding agent is asked to write regression tests from a bug report before a fix lands, running mutation hardening directly on unfixed code risks pinning buggy behavior. Use `cupel_guard_invariance` inside a lean cross-model loop (Cupel itself remains 100% local and zero-LLM):

1. **Generate `k = 4` blind candidate test patches** with a fast generator model (2 ultra-minimal `F`-only candidates + 2 full-issue-branch `F`-only candidates), stripping any newly added test that already passes on `base_commit`.
2. **Generate 2 independent plausible fixes** from two model tiers within one family or across providers (e.g., `Claude Opus 5.5` + `Claude Sonnet 5.5`, both blind to the candidate tests) and keep only fixes that preserve existing tests.
3. **Call `cupel_guard_invariance`** with the per-test `(baseOutcomes, fixOutcomesList)`, candidate `diffText`, and bug-line mutation summary (`focusCoveragePct`, `strictKillRate`).
4. **Select the winning patch** from the `PASS_INVARIANT` set—preferring higher bug-line coverage + `StrictKill` and zero unrequested assertions.

Copy-pasteable inline MCP call example:

```json
{
  "name": "cupel_guard_invariance",
  "arguments": {
    "candidates": [
      {
        "candidateId": "cand-1",
        "baseOutcomes": { "test_bug": "FAIL" },
        "fixOutcomesList": [{ "test_bug": "PASS" }, { "test_bug": "PASS" }],
        "diffText": "+++ b/tests/test_bug.py\n+def test_bug(): assert f(0) == 1\n",
        "mutation": { "evaluated": 6, "killed": 5, "timeouts": 0, "survived": 1, "strictKillRate": 83.3, "focusCoveragePct": 100 }
      }
    ]
  }
}
```

On our stratified 60-task `SWT-bench Lite` paired validation across all 12 repositories, cross-tier `PASS_INVARIANT` achieved **36/36 (`100.0%`)** resolution precision within its `PASS_INVARIANT` subset, differed by **`+5.00 pp`** `S` overall (`86.67%` vs `81.67%` bare Opus 5.5, `p = 0.3750`), and reduced `P->P` regressions to `0.00%` (trading off `-4.13 pp` coverage delta). In a self-evaluated `433`-task `SWT-bench Verified` run (`v0.11.0-select`, completed-session lower bounds `>=28.82` mean turns / `>=$206.50` list equiv across `2,648/3,178` completed sessions [`530` timed-out unbilled, `~2,800` extra turns], `155.7` agent-hours; unmodified `logic-star-ai/swt-bench`), `PASS_INVARIANT` conditional resolution was **288/295 (`97.63%`)**, reaching **`92.15%` (`399/433`)** official `S` (`2.08%` `P->P`, `69.75%` `Δall` `src.report` / `-9.05 pp` vs `v0.10.0` single-pass).

## Replaying pages of a large report

Ordinary `cupel_report` calls are always fresh. To page through a large report without re-running collection or mutation:

1. Call `cupel_report` with `retain: true` → returns `snapshotId` and `snapshot: { "kind": "report", "replay": false, "historical": true }`.
2. Request additional pages with **only** `snapshotId`, `page`, and `pageSize` (any execution argument like `input`, `config`, or `retain` is rejected).

Snapshots live strictly in memory inside the server process, bound to its Git root (max 8 reports / 32 MiB UTF-8 total, LRU-evicted; lost on server restart). A replay is a **historical view**, never fresh evidence—always run a fresh `cupel_guard` before approving a change.

The former experimental selective PR tools (`cupel_pr_producer`, `cupel_pr_prepare`, `cupel_pr`) were retired in `v0.10.0`. Use `cupel_diff` while iterating and `cupel_guard` before committing.
