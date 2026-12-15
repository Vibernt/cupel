# Agent rules for Cupel

**Resuming work? Start with [`plans/HANDOFF.md`](plans/HANDOFF.md)**: current state, what each version added, decisions, how to test and release, open items.

The plans in `plans/` are the source of truth. The locked decisions in `plans/DECISIONS.md` (L1 to L7) are not to be reopened.

## Rules

- **No telemetry, no analytics, no network calls.** The only network call Cupel will ever make is the opt-in `--assay` connector, and it is not part of this build. `scripts/check.mjs` enforces this.
- **No model calls inside Cupel.** It must be deterministic: the same inputs give the same report. The engine may not read the clock or use randomness unless a seed or time is passed in. The engine is pure: it does no I/O and imports no `node:` modules and no `process`, so the same engine can run inside Vibernt Assay on Cloudflare Workers. `scripts/check.mjs` enforces this for `packages/cupel/src/engine/`.
- **Keep dependencies minimal.** Each one must be pinned to an exact version and justified in `plans/DECISIONS.md`. Prefer the Node and Python standard libraries.
- **Never weaken a guardrail to make a test pass.** Every rule in the spec has a conformance case, including negative cases.
- **Public GitHub source authorized (owner, 2026-10-26) & npm `@vibernt/cupel` published.** The owner approved making `Vibernt/cupel` public under MIT (satisfying L6's repository launch approval) and subsequently authorized public npm publishing for `@vibernt/cupel` (`0.10.0` and `0.11.0` via OIDC Trusted Publishing; `plans/DECISIONS.md`), while the Python collector (`vibernt-cupel`) remains a GitHub Releases wheel (`Private :: Do Not Upload` on PyPI). Registry uploads to npm or PyPI, publishing releases/tags, and social posting still require separate explicit owner approval in chat.
- **Never modify `/Users/vid/vibernt/assay` or `/Users/vid/vibernt/codecrystal`; only read them.** Do not run their deploy, publish or migration scripts. When a spike needs to change their files, use a scratch copy under `.scratch/`, which is git-ignored.
- **Never read, print or commit secrets or credential files.**
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. PR descriptions end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- Do not use the Fable model for this work unless the owner asks.

## How to work

- Keep test runs quiet and targeted while iterating. Run the full suite (`npm run verify`) before each commit to `main`. Hosted CI runs the gated matrix in `docs/development.md`; the pre-push hook (`.githooks/pre-push`) also runs `verify`. Cupel supports Node 22+: before merging work that spawns Node or uses newer Node APIs, also run the Node tests on Node 22 (`PATH=/opt/homebrew/opt/node@22/bin:$PATH npm test`).
- Record key architectural decisions and release approvals in `plans/DECISIONS.md` and current status/open items in `plans/HANDOFF.md`.
- Report at each milestone with what was done, the numbers, the decisions made, what needs the owner's decision, and what was not verified.
