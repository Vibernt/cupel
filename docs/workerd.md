# Cloudflare workerd

<p class="lead">Core support for measuring and fault-testing Cloudflare Worker source files executed inside <code>workerd</code> by your <code>node:test</code> suite—zero config, file-scoped V8 breakpoints, and warm cache reuse.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core</span>
  <span class="badge">node:test + Miniflare 5 / wrangler / workerd</span>
  <span class="badge">Loopback 127.0.0.1 only</span>
</div>

**Core** (decision D18), within the [support matrix](support.md). When `node:test` tests launch `workerd` (through Miniflare 5, `wrangler`, or the `workerd` package), Cupel's `node:test` collector automatically attributes per-test coverage to in-scope Worker source files using file-scoped V8 breakpoints (leaving non-target scripts V8-optimized) and supports scratch-mode fault testing with likely-catchers-first early-stop and `.cupel/cache.json` SHA-256 reuse. Support for `@cloudflare/vitest-pool-workers` is planned for `v0.11.0`.

## How it works (zero config)

Run `cupel report` or `cupel collect-node` as usual. Whenever a measured test starts `workerd serve`, Cupel:

1. Appends `--inspector-addr=127.0.0.1:<free port>` to that `workerd` process and connects strictly over local loopback `127.0.0.1` (D18: the only socket connection Cupel ever makes).
2. Waits until the inspector attaches before `workerd` reports ready, so zero requests are missed.
3. Measures scripts whose text matches a repository file byte for byte (allowing Miniflare's appended `//# sourceURL=` line); bundled or transformed scripts report as unmeasured.
4. Snapshots hit lines at each test's end and just before the harness stops `workerd`.

### Breakpoint coverage & plain reruns

Because `workerd` reserves `Profiler.enable` for its own CPU profiler, V8 precise coverage cannot run inside it. Cupel sets never-pausing breakpoints at every V8 stoppable location and rebuilds V8-style block coverage from hits (matching V8 block coverage on 965/965 lines in the permanent test originally, and 1,265/1,270 in a larger run; since 0.5.0 the one 2-line difference is a V8 quirk where breakpoint rebuild is right—see [node:test](node.md)).

Because breakpoints run code unoptimised and can affect tight test timeouts, Cupel runs every test file that started `workerd` once more **without breakpoints** and takes test statuses and durations from that plain run while keeping coverage from the measured runs. Collector logs report any status changes or unmeasured scripts.

## Fault testing

Sources measured inside `workerd` carry `measuredIn: "workerd"`. Faults are planted one at a time in a scratch copy of your project loaded by your test harness into `workerd`—your repo is never written. Only covering tests run (after an unmutated baseline), and source-text pin tests receive no kill credit.

## Cost and limits

<div class="callout callout-warn">
  <strong>Performance &amp; scope limits</strong>
  <ul>
    <li><strong>Cost:</strong> unoptimised breakpoint runs add ~0.6 s on light tests and 10×–100× on request-heavy tests (on one private Workers codebase, 7 measured files took 71 min). Collect full suites nightly and use <code>changedLines</code> on pull requests.</li>
    <li><strong>WebAssembly (<code>.wasm</code>):</strong> V8 reports no lines inside Wasm. Cupel tracks which tests load each repo <code>.wasm</code> file so <a href="extending/config.html#code-that-another-languages-tests-run"><code>builtInto</code></a> labels those Rust sources as <code>unmeasured</code> and <code>crossRunner</code> can re-test their Rust faults with those Worker tests.</li>
    <li><strong>Not measured:</strong> bundled/compiled scripts, top-level module branches (module top-level counts when loaded), and tests executing inside <code>workerd</code> itself (<code>@cloudflare/vitest-pool-workers</code>).</li>
  </ul>
</div>
