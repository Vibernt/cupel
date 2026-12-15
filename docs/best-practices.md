# Best practices

<p class="lead">How to get reliable, fast answers from Cupel across local development, pull requests, coding agents, and multi-language repositories—without weakening guardrails.</p>

## 1. Start with `init`, `doctor`, and an audit

Run `cupel init --write` to generate a minimal `cupel.json` for your detected runners, then `cupel doctor` to verify config, runtimes, and collectors in under a second without running tests. Next run `cupel report` once, then `cupel audit --input .cupel/input.json` (add `--format sarif` for GitHub Code Scanning or your IDE's Problems panel).

Read the audit findings in priority order:

<div class="cards cards-2">
  <div class="card">
    <small class="card-kicker">1 · Fix first</small>
    <strong>Possibly wrong tests</strong>
    <span>Tests that fail, skip, check nothing (<code>no-assertion</code>), or compare a value with itself (<code>tautology</code>) protect nothing today.</span>
  </div>
  <div class="card">
    <small class="card-kicker">2 · Strengthen</small>
    <strong>Tests that catch no faults</strong>
    <span>They execute code without noticing when it breaks. Strengthen their assertions—do not delete them.</span>
  </div>
  <div class="card">
    <small class="card-kicker">3 · Add coverage</small>
    <strong>Code with unnoticed faults</strong>
    <span>Exact lines and code snippets where a planted fault survived. Each points at a missing assertion.</span>
  </div>
  <div class="card">
    <small class="card-kicker">4 · Review last</small>
    <strong>Overlap and combining</strong>
    <span>Overlap is evidence, not proof: two tests hitting the same lines may verify different invariants. Read both before merging.</span>
  </div>
</div>

Every change to tests goes through `cupel guard` (section 4 below).

## 2. Tell Cupel what matters

- **Mark critical code** with `tiers.critical` path patterns (built-in path words such as `auth` already count). Critical source files get full fault testing, and `guard` fails when a fault caught there at base is missed at head. Mark single tests with `[critical]` in their titles. Keep the list focused: security, money, data loss, permissions.
- **Narrow the scope** with `scope.include` and `scope.exclude` so generated code, vendored code, and fixtures are not measured.
- **Keep `cupel.json` outside the change being judged.** `guard` reads policy from the base commit so a pull request cannot weaken its own rules.

## 3. Run the right amount at the right time

| Stage | Command | Fault scope |
| --- | --- | --- |
| **Setup / troubleshooting** | `cupel init --write`, `cupel doctor` | None (read-only preflight, &lt; 1 s) |
| **While editing (inner loop)** | `cupel diff` (uses `.cupel/input.json` map) | Changed lines only, first-catch (`wholeGuardPass: false`) |
| **Full local audit** | `cupel report`, then `cupel audit` | Critical files, reusing earlier results |
| **Every pull request** | `cupel guard --base origin/main` (or `--base-input` + `--changed`; add `--format sarif` for Code Scanning) | Changed lines only (`"critical": false`), capped by `maxMutants`, first-catch head |
| **Nightly or on `main`** | `cupel report --reuse … --out …` | Critical files in full |

See [Speed & CI](speed.md) for settings, result reuse, and GitHub Actions recipes.

## 4. Guard every test change

- Run `cupel guard` on every change that touches tests—by people or coding agents. It fails when coverage drops, when a critical fault caught at base is no longer caught, or when a critical test disappears without approval.
- Approvals for removing or downgrading a critical test are always a person's decision; Cupel never creates them.
- Keep the same runtime at base and head. Use `--allow-runtime-change` only during intentional toolchain upgrades (it reports line checks as not compared).
- Collect with at least two runs (`--runs 2`, the default) so timing-dependent lines are recorded in `coverage.unstable` and do not cause false guard failures.

## 5. Working with coding agents

- Give the agent the local MCP server (`cupel mcp --root …`) or CLI. Start with `cupel_doctor` to verify config and runtimes without running tests, then ask it to read `cupel_review` or `cupel_audit` before modifying tests.
- Use `cupel_diff` while iterating for fast changed-lines feedback (`wholeGuardPass: false`).
- **Pre-fix vs. post-fix boundary:** Never run unconstrained mutation hardening *pre-fix* on unfixed buggy code (our `v0.9.2` RCT showed agents add assertions that pin buggy behavior). Either harden **post-fix** on PR diffs (`cupel diff` / `cupel guard --base main`), or—when writing regression tests from an issue before a fix lands—use **`cupel guard --invariance`** / MCP **`cupel_guard_invariance`** (`v0.11.0`) across **independent plausible fixes** (different model tiers or prompts). Cross-tier agreement reduces brittle single-pass assertions (`36/36 = 100.0%` resolution within the `PASS_INVARIANT` subset on `Lite-60`; `288/295 = 97.63%` within `PASS_INVARIANT` inside a self-evaluated `399/433 = 92.15%` `SWT-bench Verified` pipeline), though models from the same family can still share correlated specification errors.
- Always require a fresh `cupel_guard` after the edit, and review the diff yourself.
- Treat "these tests overlap" as a question for the agent to verify by reading assertions—never as permission to delete.

## 6. Mixed-language repositories

- Configure each runner in one `cupel.json`; their evidence merges into one report. Runners may share sources (for example, `node:test` and Vitest testing the same `src/`): each fault runs against every runner's covering tests and counts as caught when any runner catches it.
- Label code executed by another language's tests with `builtInto` (such as Rust compiled to WebAssembly) so it reports as `unmeasured` instead of untested.
- Use `crossRunner` selectively for critical Rust files: each fault requires rebuilding the shared artifact.

## 7. Rust

- Install `cargo-mutants` yourself; Cupel never downloads it. Coverage streams compact `llvm-cov export -format=lcov` line by line across parallel workers and resolves rustup `llvm-tools-preview`, `PATH`, or (on macOS with Homebrew `rustc`) keg-only Homebrew LLVM automatically.
- Prefer `"backend": "cupel"`: it keeps its build session warm in your per-user cache between runs so repeat runs start in seconds. Clear it with `cupel clean --rust-sessions`; all sessions share a 10 GB cap (`sessionCapGB`).
- Pass the last result with `--reuse` (`cupel report` reads `.cupel/input.json` automatically): besides copying unchanged answers, it tries tests that caught each fault last time first.
- For sliced CI runs, run `mutate --prepare --cache-dir DIR` once, archive `DIR` with `tar` (preserving Cargo mtimes), and restore it at the exact same path in each slice. List unused CI variables (`GITHUB_*`, `RUNNER_*`) in `sessionEnvIgnore` so slices reuse unmutated baselines.
- Enable `bodyVariants` to fold regrouping operator faults into the switched build; leave it off if tests assert on exact panic line numbers.
- Without a prepared session, cache `target/` in CI, mark few files critical, and raise `jobs` (cargo-mutants backend) only with spare RAM. See [Rust](rust.md) for custom-target/runner restrictions.

## 8. Cloudflare Workers

- Per-test coverage inside `workerd` works for Worker files loaded as-is from the repository. Bundled or compiled Worker code reports as `unmeasured`, never as uncovered.
- Because breakpoint-based measurement runs unoptimised, use changed-line runs on pull requests and full collection nightly. See [Cloudflare workerd](workerd.md).

## 9. Reading results honestly

<div class="callout callout-info">
  <strong>What Cupel proves—and what it does not</strong>
  <ul>
    <li>Coverage says what ran; caught faults say what was noticed. Neither proves an expected value is right—that still requires human review.</li>
    <li><code>sampled: true</code> means <code>maxMutants</code> was reached; a guard pass covers the measured sample.</li>
    <li>A test with no unique lines or catches is not proven redundant.</li>
    <li>Reuse only files written by your own main-branch runs—never one from a pull request under review. Run once with <code>--no-reuse</code> if a result looks surprising.</li>
  </ul>
</div>
