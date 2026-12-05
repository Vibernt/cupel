# Cupel documentation

The documentation is also published at **[vibernt.github.io/cupel](https://vibernt.github.io/cupel/)**.
Start with the [README](../README.md) for what Cupel does and a first run. The
[support matrix](support.md) is the contract: core JS/TS/Python ordinary full guard,
bounded Go, Ruby, Rust and [Dart and Flutter](dart.md) previews, the workerd preview, and experimental selection
outside the supported first release. See the [changelog](../CHANGELOG.md) for all releases (`0.1.0`–`0.9.0`) and [HANDOFF.md](../plans/HANDOFF.md) for current state.

## Getting started

- [Install from the source checkout](install.md): source CLI, offline npm tarball and Python wheel.
- [Review and protect a change](private-use.md): installed workflow, baseline choice and artifact provenance.
- [Support matrix](support.md): exact tested versions, scope boundaries and unverified gates.
- [Best practices](best-practices.md): what to run when, how to read results, agents, mixed-language repositories, Rust and Workers.
- [Faster fault testing](speed.md): what Cupel skips on its own, the settings, reuse of earlier results, and CI recipes.

## Usage

- [CLI reference](cli.md): commands, configuration, exit codes, baseline dependencies and JUnit import.
- [Local MCP](mcp.md): client setup, tools, fresh reports and historical snapshot pages.
- [GitHub Action wrapper](../action/README.md): local acceptance only; hosted enforcement is unverified.
- [Selective PR experiment](selective-pr.md): experimental profile outside the supported first release.

## Runners

- Core: [Jest](jest.md), [Vitest](vitest.md), [Python/pytest](python.md); `node:test` uses the [CLI](cli.md) and [config](extending/config.md); [loaders and JSX](node.md).
- Bounded previews: [Go](go.md), [Ruby/Minitest](ruby.md), [Rust/Cargo](rust.md), [Dart and Flutter](dart.md). Each page retains its exact restrictions.
- Preview: [Worker code in workerd](workerd.md), per-test coverage of Worker code that node:test tests run in workerd.

## Extensions

- [Extension kit](extending/README.md): choose a data, collector or adapter extension.
- [Input contract](extending/input.md), [config](extending/config.md), [collectors](extending/collectors.md) and [stability](extending/stability.md).
- [Adapter template](extending/adapter-template.md) and [unittest example](extending/unittest-example/README.md).

## Developer evidence

- [Contributing](../CONTRIBUTING.md) and [development checks](development.md): targeted tests, required tools, optional fixture skips and artifact gates.
- [Spec](../spec/SPEC.md), [architecture](../plans/ARCHITECTURE.md), and [locked decisions](../plans/DECISIONS.md): normative behavior, structure, and constraints.
- [Handoff and open items](../plans/HANDOFF.md): current state, testing, releasing, and open work.
- [Jest real-repository acceptance](../packages/cupel/test/fixtures/jest-acceptance/2026-10-26-jest-acceptance.md): complete 51-test lane, mutants and negative guard control.
- [Audited benchmark](../bench/BENCHMARK.md): historical measurements and their limitations.

New support claims belong in the support matrix and must link their evidence.
