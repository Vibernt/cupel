# MCP for coding agents

<p class="lead">Give Claude Code, Cursor, or Codex CLI direct, local access to Cupel's preflight, audit, fast changed-lines diff, review packs, and merge guard over stdio—with zero network or model calls.</p>

<div class="meta-bar">
  <span class="badge badge-core">MCP 2025-06-18 · 2025-03-26</span>
  <span class="badge">Local stdio JSON-RPC 2.0</span>
  <span class="badge">Progress &amp; cancellation</span>
  <span class="badge">Zero network calls</span>
</div>

The [support matrix](support.md) defines **JS/TS/Python core full guard**, **bounded Go/Ruby/Rust/Dart preview**, and **experimental selective PR** commands outside the supported first release.

`cupel mcp` runs over stdio (one JSON-RPC 2.0 message per line on stdout; diagnostics only on stderr). While a long-running tool executes, the server remains responsive to `ping` and `tools/list`, streams `notifications/progress` whenever the client sends `_meta.progressToken`, and honours `notifications/cancelled`. Pass `--root /path/to/repo` (or a monorepo package directory with its own `cupel.json`); omitted `--root` defaults to the nearest `cupel.json` up to the Git root.

## Connect your coding agent

The npm package remains unpublished (`private: true`); point your client at your installed `cupel` binary or local `node /path/to/packages/cupel/bin/cupel.mjs mcp`.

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
| `cupel_check` | Review evidence for specific new or changed test IDs/files (default: all units). | `tests`, `input`/`headInput`, `baseInput`/`base`, `config`, `runs`, `out`, `noMutation`, `reuse`, `noReuse` |
| `cupel_report` | Whole-suite scores, tiers, and advice (supports paged historical snapshot replay). | `input`, `config`, `runs`, `out`, `noMutation`, `reuse`, `noReuse`, `page`, `pageSize`, `retain`, `snapshotId` |
| `cupel_plan` | Priority run order: critical, changed, then rest. | `input`, `changed`, `config`, `runs`, `out` |
| `cupel_label` | Inspect each unit's tier and reason (paged). | `input`, `config`, `runs`, `out`, `page`, `pageSize` |

### Response format

- Every tool returns two text content items: a **one-line summary** (including strict kill/timeout counts and certifying witness status on `report`, `audit`, `guard`, and `diff`) and **compact JSON**.
- A guard or check failure is a normal tool result (`isError: false`) carrying the full engine report; usage and environment errors set `isError: true`.
- `cupel_report` pages `units` (default `50`, max `200`) as `{ suite, units, groups, witness, page, pages }`, and `cupel_label` pages as `{ suite, units, groups, page, pages }`.
- `approvals` accepts a JSON file path or an array of `{ "action": "remove" | "downgrade", "id", "by" }` supplied by a person; Cupel never creates approvals. Missing assertion sidecars or pseudo-test `functionSites` simply omit those optional fields.

## Replaying pages of a large report

Ordinary `cupel_report` calls are always fresh. To page through a large report without re-running collection or mutation:

1. Call `cupel_report` with `retain: true` → returns `snapshotId` and `snapshot: { "kind": "report", "replay": false, "historical": true }`.
2. Request additional pages with **only** `snapshotId`, `page`, and `pageSize` (any execution argument like `input`, `config`, or `retain` is rejected).

Snapshots live strictly in memory inside the server process, bound to its Git root (max 8 reports / 32 MiB UTF-8 total, LRU-evicted; lost on server restart). A replay is a **historical view**, never fresh evidence—always run a fresh `cupel_guard` before approving a change.

## Experimental selective PR tools

<div class="callout callout-exp">
  <strong>Outside the supported first release</strong>
  Experimental selective PR tools require independent trust pins, return scoped results (<code>wholeGuardPass: false</code>), and refuse on Node 22.
</div>

Outside the supported first release, `cupel_pr_producer`, `cupel_pr_prepare`, and `cupel_pr` expose the experimental Node 26.7.0+ selective profile. See [Selective PR checks](selective-pr.md) for the exact preparation and request contract.
