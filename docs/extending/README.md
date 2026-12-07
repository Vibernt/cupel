# Extend Cupel

<p class="lead">Extend Cupel using external files, JSON schemas, and out-of-process CLI commands—Cupel never loads or executes third-party plugin code inside its own process.</p>

<div class="meta-bar">
  <span class="badge">Developer track</span>
  <span class="badge badge-core">cupel-spec/1</span>
  <span class="badge">Out-of-process only</span>
</div>

The normative contract lives in [SPEC.md](../../spec/SPEC.md) (especially sections 3, 4, 14, and 15) and the shipped schemas: [config](../../spec/schemas/config.schema.json), [input](../../spec/schemas/input.schema.json), and [report](../../spec/schemas/report.schema.json).

## Choose an extension point

<div class="cards cards-2">
  <a class="card" href="config.html"><small class="card-kicker">1 · Data only</small><strong>Configuration (<code>cupel.json</code>)</strong><span>Custom critical paths, title words, brittleness regex rules, and <code>builtInto</code> mappings.</span></a>
  <a class="card" href="input.html"><small class="card-kicker">2 · Importer</small><strong>Public input format</strong><span>Convert output from an existing test or coverage tool into validated <code>cupel-spec/1</code> JSON.</span></a>
  <a class="card" href="collectors.html"><small class="card-kicker">3 · CLI hook</small><strong>External collectors</strong><span>Wire another test runner via <code>runners.&lt;name&gt;.collector</code> and optional <code>prepare</code>.</span></a>
  <a class="card" href="adapter-template.html"><small class="card-kicker">4 · Full adapter</small><strong>Framework adapter template</strong><span>Implement list, exact select, per-test boundaries, and tags for a new framework.</span></a>
</div>

## Worked examples in this repository

| Example | What it proves | Scope boundary |
| --- | --- | --- |
| [example-input.json](example-input.json) | Schema-valid `cupel-spec/1` input (`cupel validate` + `cupel report --input`). | Illustrative static JSON; not a substitute for running tests. |
| [External collector demo](demo/) | Runs a tiny test and emits honest status-only input with absent coverage. | Command wiring demo, not a guard-capable adapter. |
| [unittest example](unittest-example/) | Built by a fresh agent using only public docs/spec: exercises list, select, boundaries, and tags, failing explicitly on unsupported recheck/multi-run. | Documentation acceptance example, not a production collector. |

## Acceptance levels

- **Status-only collector:** proves command wiring and schema-valid input without claiming per-test coverage or guard capability.
- **Full framework adapter:** implements all four operations in SPEC section 15 (list, select, boundaries, tags), passes `cupel validate` and [conformance](adapter-template.md#conformance), and tests each operation directly on a real repository.

See [Version & compatibility](stability.md) for schema stability rules. The spec and schemas always take precedence over examples.
