# Selective PR checks (experimental)

<p class="lead">An opt-in, strictly pinned experimental profile (<code>node-readonly-files-v2</code>) for scoped PR test selection on Node 26.7.0+ (POSIX only). Outside the supported first release.</p>

<div class="meta-bar">
  <span class="badge badge-exp">Experimental</span>
  <span class="badge">Node 26.7.0+ only</span>
  <span class="badge">Linux · macOS (refuses Windows)</span>
  <span class="badge">wholeGuardPass: false</span>
</div>

<div class="callout callout-exp">
  <strong>Outside the supported first release</strong>
  These experimental commands remain available with strict trust pins and refusal paths, separate from ordinary full guard in the <a href="support.html">support matrix</a>. Every result emits <code>spec: "cupel-pr-result/1"</code> and <code>wholeGuardPass: false</code>—never a whole-suite guard approval. Run ordinary <code>cupel guard</code> when whole-suite protection approval is required. Correct selection can take longer than full execution; no CI speed gain is promised.
</div>

## Profile requirements

| Requirement | Rule |
| --- | --- |
| **Profile & runtime** | `node-readonly-files-v2` on Node **26.7.0+** (preparation and request must run on the exact same Node 26 runtime version; tested on 26.7.0 in CI and 26.13.1 locally). Node 22 selective execution refuses. |
| **OS** | POSIX-only (Linux and macOS); refuses on Windows before running anything. |
| **Supported `node:test` paths** | CJS, ESM, and native erasable TypeScript. Rejects custom collectors, command/prepare/env overrides, other runners, native extensions, arbitrary loaders, subprocesses, workers, and network/external services. |
| **Input policy** | Default `strict-v1`. Opt-in `--input-policy express-root-npmrc-opaque-v1` excludes an opaque root `.npmrc` without reading/hashing its contents (subject access refuses; both prepare and request must match). |
| **Other runners** | Jest, Vitest, Python, Go, Rust, and Ruby selective profiles are unsupported or blocked. |

## Step 1: Trusted preparation (`pr-prepare`)

Run preparation inside your trusted baseline workflow. Inspect the installed producer with `cupel pr-producer --json`, approve it, and store its `producerHash` outside the proposing agent's write scope. The base must be an exact clean Git commit matching the index and working tree:

```sh
cupel pr-prepare --profile node-readonly-files-v2 \
  --base EXACT_COMMIT --producer-sha256 TRUSTED_PRODUCER_PIN \
  --work-dir /trusted/new-preparation-directory \
  --out /trusted/baseline.json --json
```

- Pass an actual canonical (non-symlink regular file) Node 26.7.0+ executable via `--node` (or run Cupel with it).
- `--work-dir` and `--out` must be **new paths outside the subject repository** (existing artifacts are never overwritten).
- Retain the returned baseline SHA-256 independently of the file. Preparation runs two profile passes + two normal-runner reference passes, reconciles rows, and runs exhaustive critical mutation within caps. Producer changes require a new baseline (earlier pre-v2 experimental artifacts are incompatible).

## Step 2: Execute a scoped PR request (`pr`)

The checkout must be a clean committed descendant of the baseline with matching tracked `cupel.json` and unchanged dependencies:

```sh
cupel pr --profile node-readonly-files-v2 \
  --base EXACT_BASE_COMMIT --producer-sha256 TRUSTED_PRODUCER_PIN \
  --baseline /trusted/baseline.json --baseline-sha256 TRUSTED_BASELINE_PIN \
  --work-dir /private/new-request-directory \
  --out /private/request-result.json --json
```

- **Conservative selection:** runs critical files, new/changed test files, proven source owners, and conservative filesystem observers. Non-code changes take the declared `profile-full` route; unsupported code or missing dependency evidence refuses; historical passing rows are never substituted for unexecuted files.
- **Scoped mutation & edited critical tests:** compares compatible baseline kills against fresh HEAD mutation (with two survivor confirmations). Edited critical tests must retain their own compatible line and kill evidence on unchanged sources—stronger than aggregate guard comparison.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Completed scoped success (**never** a whole-suite guard approval). |
| `1` | Executed test failure or scoped protection regression. |
| `2` | Invalid invocation. |
| `3` | Unsupported, stale, refused, or incomplete evidence. |

## MCP tools

MCP exposes equivalent strict tools: `cupel_pr_producer`, `cupel_pr_prepare`, and `cupel_pr` (same required pins, external output paths, and distinct scoped output with no paging or cached replay). Acceptance status is tracked in the [support matrix](support.md) and [HANDOFF.md](../plans/HANDOFF.md).
