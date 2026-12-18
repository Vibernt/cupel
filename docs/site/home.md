# Know what your tests actually protect

<p class="lead">Cupel runs your own tests, records which lines each test executes, plants small faults in your code (such as flipping <code>&gt;=</code> to <code>&gt;</code> or <code>&amp;&amp;</code> to <code>||</code>), and checks which tests notice. Everything runs locally, offline, with zero dependencies—and Cupel never edits or deletes your tests or code.</p>

<div class="meta-bar">
  <span class="badge badge-core">v0.11.0 · MIT</span>
  <span class="badge badge-core">7/7 Core runtimes</span>
  <span class="badge">Zero dependencies</span>
  <span class="badge">100% offline</span>
  <span class="badge">Linux · macOS · Windows</span>
</div>

## Start in three steps

<div class="steps">
  <div class="step">
    <span class="step-num">1</span>
    <div class="step-body">
      <strong>Install and preflight</strong>
      <span>Install with <code>npm install -g @vibernt/cupel</code> or run directly via <code>npx @vibernt/cupel doctor</code> (or offline tarball in the <a href="install.html">Install guide</a>), then run <code>cupel init --write</code> and <code>cupel doctor</code> to generate a minimal <code>cupel.json</code> and verify your runtimes in under a second without running tests.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">2</span>
    <div class="step-body">
      <strong>Audit and iterate locally</strong>
      <span>From your Git root, run <code>cupel report</code> followed by <code>cupel audit --input .cupel/input.json</code> (add <code>--format sarif</code> for GitHub Code Scanning, or <code>--agent</code> for a compact &lt;=300-token pointer format). While editing, run <code>cupel diff</code> for fast changed-line feedback.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">3</span>
    <div class="step-body">
      <strong>Guard every pull request &amp; agent test patch</strong>
      <span>Run <code>cupel guard --base main</code> in CI or before merging (fails when coverage or a critical fault catch is lost—including <code>killed → timeout</code>—even when every test passes), and use <code>cupel guard --invariance</code> or MCP <code>cupel_guard_invariance</code> to rank candidate AI-written tests across independent plausible fixes with zero LLM calls. See <a href="private-use.html">Workflow: review &amp; guard</a> and <a href="mcp.html">MCP for coding agents</a>.</span>
    </div>
  </div>
</div>

## Explore the user guide

<div class="cards">
  <a class="card" href="install.html"><small class="card-kicker">Start here</small><strong>Install Cupel</strong><span><code>npm install -g @vibernt/cupel</code>, <code>npx</code>, offline release tarball, and Python collector wheel.</span></a>
  <a class="card" href="private-use.html"><small class="card-kicker">Start here</small><strong>Workflow: review &amp; guard</strong><span>Daily loop from preflight and audit to guarded pull requests.</span></a>
  <a class="card" href="best-practices.html"><small class="card-kicker">Start here</small><strong>Best practices</strong><span>What to run when, reading audit results, agents, and mixed repos.</span></a>
  <a class="card" href="speed.html"><small class="card-kicker">Performance</small><strong>Speed &amp; CI</strong><span>Content-hash cache, warm pools, stratified sampling, CI slicing, and GitHub Actions.</span></a>
  <a class="card" href="cli.html"><small class="card-kicker">Reference</small><strong>CLI reference</strong><span>Every command, flag, compact <code>--agent</code> output, SARIF rule, and exit code.</span></a>
  <a class="card" href="extending/config.html"><small class="card-kicker">Reference</small><strong>Configuration</strong><span>Critical paths, scopes, runner options, and reuse ignores in <code>cupel.json</code>.</span></a>
  <a class="card" href="mcp.html"><small class="card-kicker">Agents</small><strong>MCP for coding agents</strong><span>Local stdio server (including <code>cupel_guard_invariance</code>) for Claude Code, Cursor, and Codex CLI.</span></a>
  <a class="card" href="support.html"><small class="card-kicker">Contract</small><strong>Support contract</strong><span>Tested versions, platform boundaries, and real-repository acceptance gates.</span></a>
</div>

## Supported languages and runners

All **7 language runtimes** ship at **Core** support (0 Preview, 0 Experimental): full `cupel guard`, `.cupel/cache.json` SHA-256 mutant reuse, `cupel diff`, and recorded acceptance evidence. Hosted CI passes on Linux, macOS, and Windows (Node 22 and 26); see the [support contract](../support.md) for exact boundaries.

<div class="cards cards-3">
  <a class="card" href="node.html"><small class="card-kicker is-core">Core</small><strong>node:test &amp; JSX</strong><span>Built-in Node runner, TypeScript, loaders, and JSX/TSX source maps.</span></a>
  <a class="card" href="vitest.html"><small class="card-kicker is-core">Core</small><strong>Vitest</strong><span>Vitest 4/5 with warm worker pools and in-memory mutant loading.</span></a>
  <a class="card" href="jest.html"><small class="card-kicker is-core">Core</small><strong>Jest</strong><span>Jest 30.2.0 with warm workers and mutant-aware transform caching.</span></a>
  <a class="card" href="python.html"><small class="card-kicker is-core">Core</small><strong>Python &amp; pytest</strong><span>Python 3.12+ via <code>sys.monitoring</code> and work-stealing mutation.</span></a>
  <a class="card" href="rust.html"><small class="card-kicker is-core">Core</small><strong>Rust</strong><span>Streaming LLVM LCOV, <code>cargo-mutants</code>, and persistent switched sessions.</span></a>
  <a class="card" href="go.html"><small class="card-kicker is-core">Core</small><strong>Go</strong><span>Go 1.20+ in-process <code>runtime/coverage</code> and switched overlay builds.</span></a>
  <a class="card" href="ruby.html"><small class="card-kicker is-core">Core</small><strong>Ruby &amp; Minitest</strong><span>Direct-file MRI Ruby 4.0.7 / Minitest 6.0.0 with Bundler/gemspec-aware cache reuse.</span></a>
  <a class="card" href="dart.html"><small class="card-kicker is-core">Core</small><strong>Dart &amp; Flutter</strong><span>Instrumented scratch copies and single switched builds (Linux &amp; macOS).</span></a>
  <a class="card" href="workerd.html"><small class="card-kicker is-core">Core</small><strong>Cloudflare workerd</strong><span>File-scoped V8 breakpoints, scratch-mode fault runs, and warm cache reuse (Miniflare 5).</span></a>
</div>

## Why it is fast enough

<div class="cards cards-2">
  <div class="card">
    <small class="card-kicker">Content-hash cache</small>
    <strong>Skip what cannot change</strong>
    <span>Runs only tests covering the mutated line, tries prior catchers first, stops early when answered, and reuses unchanged fault outcomes across runs via <code>.cupel/cache.json</code> (3.05×–5.00× faster on repeat guards, 0 false passes).</span>
  </div>
  <div class="card">
    <small class="card-kicker">Stratified &amp; churn-aware</small>
    <strong>Catch regressions in small PR files</strong>
    <span>Balances mutant budgets across files and fault classes (raising small-file regression catches from 13.33% to 100%) and prioritizes recent local <code>git log</code> fix-hotspots without touching the network.</span>
  </div>
  <div class="card">
    <small class="card-kicker">Warm workers &amp; compiled builds</small>
    <strong>Avoid cold startups</strong>
    <span>Vitest 4/5 and Jest 30 reuse warm worker pools (2.9×–5.0× faster), Rust/Go/Dart compile many faults into one switched build, Go collects in-process via <code>runtime/coverage</code>, and Python re-arms only touched code objects.</span>
  </div>
  <div class="card">
    <small class="card-kicker">Dual-oracle invariance (v0.11.0)</small>
    <strong>Catch over-specified AI tests offline</strong>
    <span><code>cupel guard --invariance</code> &amp; MCP <code>cupel_guard_invariance</code> run deterministically with 0 LLM calls. Inside a cross-tier Sonnet/Opus generate-and-select harness (completed-session lower bounds <code>&gt;=28.8</code> mean turns, <code>&gt;=$206.50</code> list equiv across 2,648/3,178 completed sessions; <code>155.7</code> agent-hours), <code>PASS_INVARIANT</code> reached <code>36/36 (100%)</code> on <code>Lite-60</code> and <code>288/295 (97.63%)</code> within a self-evaluated <code>92.15% (399/433)</code> <code>SWT-bench Verified</code> run (<code>-9.05 pp</code> <code>Δall</code> trade-off). Preprint DOI: <a href="https://doi.org/10.5281/zenodo.25265553">10.5281/zenodo.25265553</a> · <a href="https://pub-7fae3e4db1ab4cd49b9228dad685b922.r2.dev/cupel/v0.11.0-select/SHA256SUMS.txt">SHA256SUMS.txt</a>.</span>
  </div>
  <div class="card">
    <small class="card-kicker">Pure engine &amp; compact agent output</small>
    <strong>Linear-time scoring, &lt;=300 tokens</strong>
    <span>Engine review and audit combine run in 24–56 ms across 1,500–4,000 tests (102×–246× faster), and <code>--agent</code> packs actionable <code>file:line:col:op</code> pointers in 120–237 tokens (71.5%–90.0% smaller than JSON/SARIF).</span>
  </div>
</div>

## Extend or contribute to Cupel

Building a custom collector, integrating another test framework, or working on Cupel itself? Use the developer track:

<div class="cards cards-2">
  <a class="card" href="extending/README.html"><small class="card-kicker">Extend</small><strong>Extend Cupel</strong><span>Public <code>cupel-spec/1</code> input contract, external collectors, and adapter template.</span></a>
  <a class="card" href="development.html"><small class="card-kicker">Contributors</small><strong>Development &amp; CI</strong><span>Local test suites, required fixture gates, hosted CI matrix, and site builds.</span></a>
</div>

<div class="callout callout-info">
  <strong>Honest limits</strong>
  Coverage shows what ran and caught faults show what was noticed; neither proves an expected value is right. A test with no unique catches is not proven redundant, and Cupel never advises deleting a test. Built by <a href="https://vibernt.ai/cupel">Vibernt</a>; source, issues, and releases live on <a href="https://github.com/Vibernt/cupel">GitHub</a> under the MIT license.
</div>
