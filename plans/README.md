# Cupel plans

**Resuming? Read [HANDOFF.md](HANDOFF.md) first** (state at 0.9.0, decisions, testing, releasing, open items).

**Cupel**: know which tests protect you. A cupel is the dish assayers use in cupellation: it shows what a sample is really made of. Cupel assays a test suite: which tests actually catch faults, where the gaps are, and whether a change has weakened it.

A private, MIT-licensed local tool for people and coding agents. It measures test evidence, labels tests critical, standard or minor, finds observed protection gaps, and compares suite changes. It never advises test removal (D5). Selective PR execution remains experimental and outside the supported first release. Public launch is a future owner decision.

## Current release and implementation

Start with [the support contract](../docs/support.md) for accepted capabilities,
[the changelog](../CHANGELOG.md) for release history (`0.1.0`–`0.9.0`),
and [the documentation index](../docs/README.md) for usage.

| File | What it holds |
| --- | --- |
| [HANDOFF.md](HANDOFF.md) | Current state (`0.9.0`), architecture map, Dart/Flutter status, testing, releasing, open items |
| [FIRST-RELEASE-CHECKLIST.md](FIRST-RELEASE-CHECKLIST.md) | Consolidated `0.1.0` release scope, verification gates, runner capability matrix, and selective-PR boundaries |
| [PERFORMANCE-FLOW.md](PERFORMANCE-FLOW.md) | Reuse, measurement and deferred optimization decisions |
| [results/](results/) | [0.9.0 release record](results/2026-12-04-0.9.0-release.md) and [real-repository Jest acceptance](results/2026-10-26-jest-acceptance.md) |
| [spikes/](spikes/) | Reproducible spike verdicts (`S1.md`–`S30.md`) plus preserved `s4` and `s12` fixtures |

## Design and historical context

The documents below include original goals. Current acceptance and owner
decisions take precedence over unfinished roadmap items and old prompts.

Built fully independent first. Vibernt Assay (history, gates, dashboards) and CodeCrystal (the agent authoring loop) integrate with it later.

| File | What it holds |
|---|---|
| [PRODUCT.md](PRODUCT.md) | Why it exists, scope, principles, tiers, how it feeds Assay and CodeCrystal |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Spec, engine, collectors, CLI, MCP tools, GitHub Action, report format, config |
| [SPIKES.md](SPIKES.md) | Original pre-build research plan; subsequent work is in spikes/ |
| [ROADMAP.md](ROADMAP.md) | Historical M0–M8 milestone roadmap and first-release scope |
| [DECISIONS.md](DECISIONS.md) | Locked and open decisions |
| [RESEARCH.md](RESEARCH.md) | What the research found: the problem, the market, the two source codebases |
| [research/market-2026-10-21.md](research/market-2026-10-21.md) | The full market scan with sources |
