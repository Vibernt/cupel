# Cupel documentation

The documentation is published at **[vibernt.github.io/cupel](https://vibernt.github.io/cupel/)**. Start with the [README](../README.md) for an overview and benchmarks, the [support matrix](support.md) for the authoritative contract, and [CHANGELOG.md](../CHANGELOG.md) for releases (`0.1.0`–`0.10.0`).

## User guide

### Get started

- [Install Cupel](install.md): `npm install -g @vibernt/cupel`, `npx @vibernt/cupel`, offline release tarball, source CLI, and Python collector wheel.
- [Workflow: review & guard](private-use.md): daily loop from `init`/`doctor` and `audit` to `diff` and `guard`.
- [Best practices](best-practices.md): what to run when, reading audit results, coding agents, mixed repos, Rust, and Workers.
- [Speed & CI](speed.md): content-hash cache, stratified sampling, local churn priority, warm pools, CI slicing, and GitHub Actions recipes.

### Core runners (7/7)

All seven language runtimes ship at **Core** support (0 Preview, 0 Experimental):

- [node:test & JSX](node.md), [Vitest](vitest.md), [Jest](jest.md), [Python & pytest](python.md), [Rust](rust.md), [Go](go.md), [Ruby & Minitest](ruby.md), [Dart & Flutter](dart.md), [Cloudflare workerd](workerd.md).

### Reference

- [CLI reference](cli.md): every command, flag, compact `--agent` output, SARIF 2.1.0 output, exit codes, baseline dependencies, and JUnit import.
- [Configuration](extending/config.md): `cupel.json` critical paths, scopes, `vm`/`eval`, and `builtInto`/`crossRunner`.
- [MCP for coding agents](mcp.md): Claude Code, Cursor, and Codex setup, tools, progress streaming, and report snapshots.
- [Support contract](support.md): exact tested versions, platform boundaries, and recorded acceptance gates.
- [GitHub Action wrapper](../action/README.md): local acceptance only; hosted enforcement is unverified.

## Extend & contribute

### Extend Cupel

- [Extension overview](extending/README.md): choose a config, input, collector, or framework-adapter extension.
- [Public input format](extending/input.md), [External collectors](extending/collectors.md), [Framework adapter template](extending/adapter-template.md), and [Version & compatibility](extending/stability.md).
- [unittest example](extending/unittest-example/README.md): reference framework adapter built from public specs.

### Benchmarks & contributor evidence

- [Development & CI](development.md) and [Contributing](../CONTRIBUTING.md): local test suites, required fixture gates, hosted CI matrix, and site builds.
- [Spec](../spec/SPEC.md), [architecture](../plans/ARCHITECTURE.md), [locked decisions](../plans/DECISIONS.md), and [handoff](../plans/HANDOFF.md): normative rules, structure, owner approvals, and open work.
- [Benchmarks & reproduction](../bench/README.md), [Jest real-repository acceptance](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md), and [audited benchmark](../bench/BENCHMARK.md).

New support claims belong in the [support matrix](support.md) and must link their evidence.
