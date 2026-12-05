# Know what your tests actually protect

Cupel runs your own tests, records which lines each test runs, then plants small faults
in the code (a `>=` becomes `>`, a `&&` becomes `||`) and records which tests notice. A
fault that no test notices points at a weak spot, even when coverage says 100%. From that
evidence Cupel guards changes, audits the suite, and shows reviewers and agents what each
test is worth. It never changes your tests or code and sends nothing off your machine.

## Start in three steps

1. **Install & check.** Download the release tarball and install it offline
   ([Install Cupel](../install.md)), then run `cupel init --write` and `cupel doctor`
   to generate a minimal `cupel.json` and check your runtimes without running tests.
2. **Look & iterate.** In your project's Git root run `cupel report`, then
   `cupel audit --input .cupel/input.json` (or `--format sarif` for GitHub Code Scanning
   and IDE Problems panels). While editing, use `cupel diff` for a fast changed-lines check.
3. **Guard.** In every pull request run `cupel guard --base main`: it fails when
   coverage or a critical catch is lost, even when every test still passes.
   [Review and protect a change](../private-use.md).

<div class="cards">
  <a class="card" href="best-practices.html"><strong>Best practices</strong><span>What to run when, how to read results, agents, mixed repositories.</span></a>
  <a class="card" href="speed.html"><strong>Faster fault testing</strong><span>What Cupel skips on its own, reuse, slices and CI recipes.</span></a>
  <a class="card" href="cli.html"><strong>CLI reference</strong><span>Every command, option and exit code.</span></a>
  <a class="card" href="extending/config.html"><strong>Configuration</strong><span>Critical code, runners and settings in cupel.json.</span></a>
  <a class="card" href="mcp.html"><strong>Coding agents</strong><span>The local MCP server for Claude Code, Cursor and Codex.</span></a>
  <a class="card" href="support.html"><strong>Support contract</strong><span>Tested versions, scope and what is not verified.</span></a>
</div>

## Languages

| Language | Support | Guide |
| --- | --- | --- |
| JavaScript and TypeScript (node:test, Vitest, Jest) | Core | [node:test loaders and JSX](../node.md), [Vitest](../vitest.md), [Jest](../jest.md), [CLI](../cli.md) |
| Python (pytest) | Core | [Python](../python.md) |
| Rust (Cargo) | Preview | [Rust](../rust.md) |
| Go | Preview | [Go](../go.md) |
| Ruby (Minitest) | Preview | [Ruby](../ruby.md) |
| Dart and Flutter | Preview | [Dart and Flutter](../dart.md) |
| Worker code in workerd | Preview | [workerd](../workerd.md) |

*Core* runs the full guard with installed acceptance; a *preview* is bounded to the
documented profile. Hosted CI passes on Linux, macOS and Windows (Node 22 and 26); see
the [support contract](../support.md) for per-runner platform boundaries.

## Why it is fast enough

A fault runs only the tests that run its line, the tests that caught it last time go
first, it stops after two catches (one in a pull-request guard or `cupel diff`),
unchanged answers are reused, Vitest 4/5 and Jest 30 reuse warm worker pools across
faults (2.9×–5.0× faster), JS/TS syntax checks share one persistent worker and
continuous work-stealing queues avoid batch stragglers, Go collects per-test coverage
in-process via `runtime/coverage`, Rust streams compact LLVM LCOV exports across
parallel workers and compiles many faults into one build, Python re-arms
`sys.monitoring` only on code objects each test actually ran, and the pure engine
scales linearly across multi-thousand-test suites.
[Faster fault testing](../speed.md) explains each step.

## Honest limits

Coverage says what ran and caught faults say what was noticed; neither proves an expected
value is right. A test with no unique catches is not proven redundant, and Cupel never
advises deleting a test. Source, issues and releases are on
[GitHub](https://github.com/Vibernt/cupel); the code is MIT-licensed.
