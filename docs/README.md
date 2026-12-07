# Cupel documentation

The documentation is published at **[vibernt.github.io/cupel](https://vibernt.github.io/cupel/)**. Start with the [README](../README.md) for an overview, the [support matrix](support.md) for the authoritative contract, and [CHANGELOG.md](../CHANGELOG.md) for releases (`0.1.0`–`0.9.2`).

## User guide

### Get started

- [Install Cupel](install.md): offline release tarball, source CLI, and Python collector wheel.
- [Workflow: review & guard](private-use.md): daily loop from `init`/`doctor` and `audit` to `diff` and `guard`.
- [Best practices](best-practices.md): what to run when, reading audit results, coding agents, mixed repos, Rust, and Workers.
- [Speed & CI](speed.md): automatic optimizations, reuse fingerprints, CI slicing, and GitHub Actions recipes.

### Runners

- **Core:** [node:test & JSX](node.md), [Vitest](vitest.md), [Jest](jest.md), [Python & pytest](python.md).
- **Preview:** [Rust](rust.md), [Go](go.md), [Ruby & Minitest](ruby.md), [Dart & Flutter](dart.md), [Cloudflare workerd](workerd.md).

### Reference

- [CLI reference](cli.md): every command, flag, SARIF 2.1.0 output, exit codes, baseline dependencies, and JUnit import.
- [Configuration](extending/config.md): `cupel.json` critical paths, scopes, `vm`/`eval`, and `builtInto`/`crossRunner`.
- [MCP for coding agents](mcp.md): Claude Code, Cursor, and Codex setup, tools, progress streaming, and report snapshots.
- [Support contract](support.md): exact tested versions, platform boundaries, and unverified gates.
- [GitHub Action wrapper](../action/README.md): local acceptance only; hosted enforcement is unverified.

## Extend & contribute

### Extend Cupel

- [Extension overview](extending/README.md): choose a config, input, collector, or framework-adapter extension.
- [Public input format](extending/input.md), [External collectors](extending/collectors.md), [Framework adapter template](extending/adapter-template.md), and [Version & compatibility](extending/stability.md).
- [unittest example](extending/unittest-example/README.md): reference framework adapter built from public specs.

### Internals, labs & contributor evidence

- [Selective PR checks (experimental)](selective-pr.md): opt-in Node 26.7.0+ profile outside first-release support.
- [Development & CI](development.md) and [Contributing](../CONTRIBUTING.md): local test suites, required fixture gates, hosted CI matrix, and site builds.
- [Spec](../spec/SPEC.md), [architecture](../plans/ARCHITECTURE.md), [locked decisions](../plans/DECISIONS.md), and [handoff](../plans/HANDOFF.md): normative rules, structure, owner approvals, and open work.
- [Jest real-repository acceptance](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md) and [audited benchmark](../bench/BENCHMARK.md).

New support claims belong in the [support matrix](support.md) and must link their evidence.
