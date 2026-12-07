# Know what your tests actually protect

<p class="lead">Cupel runs your own tests, records which lines each test executes, plants small faults in your code (such as flipping <code>&gt;=</code> to <code>&gt;</code> or <code>&amp;&amp;</code> to <code>||</code>), and checks which tests notice. Everything runs locally, offline, with zero dependencies—and Cupel never edits or deletes your tests or code.</p>

<div class="meta-bar">
  <span class="badge badge-core">v0.9.2 · MIT</span>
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
      <span>Download the release tarball (<a href="install.html">Install guide</a>), then run <code>cupel init --write</code> and <code>cupel doctor</code> to generate a minimal <code>cupel.json</code> and check your runtimes in under a second without running tests.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">2</span>
    <div class="step-body">
      <strong>Audit and iterate locally</strong>
      <span>From your Git root, run <code>cupel report</code> followed by <code>cupel audit --input .cupel/input.json</code> (add <code>--format sarif</code> for GitHub Code Scanning or IDE Problems panels). While editing, run <code>cupel diff</code> for fast changed-line feedback.</span>
    </div>
  </div>
  <div class="step">
    <span class="step-num">3</span>
    <div class="step-body">
      <strong>Guard every pull request</strong>
      <span>Run <code>cupel guard --base main</code> in CI or before merging. It fails when coverage or a critical fault catch is lost—even when every test still passes. See <a href="private-use.html">Workflow: review &amp; guard</a>.</span>
    </div>
  </div>
</div>

## Explore the user guide

<div class="cards">
  <a class="card" href="install.html"><small class="card-kicker">Start here</small><strong>Install Cupel</strong><span>Offline release tarball, source CLI, and Python collector wheel.</span></a>
  <a class="card" href="private-use.html"><small class="card-kicker">Start here</small><strong>Workflow: review &amp; guard</strong><span>Daily loop from preflight and audit to guarded pull requests.</span></a>
  <a class="card" href="best-practices.html"><small class="card-kicker">Start here</small><strong>Best practices</strong><span>What to run when, reading audit results, agents, and mixed repos.</span></a>
  <a class="card" href="speed.html"><small class="card-kicker">Performance</small><strong>Speed &amp; CI</strong><span>Warm pools, reuse fingerprints, CI slicing, and GitHub Actions recipes.</span></a>
  <a class="card" href="cli.html"><small class="card-kicker">Reference</small><strong>CLI reference</strong><span>Every command, flag, SARIF rule, and exit code.</span></a>
  <a class="card" href="extending/config.html"><small class="card-kicker">Reference</small><strong>Configuration</strong><span>Critical paths, scopes, runner options, and reuse ignores in <code>cupel.json</code>.</span></a>
  <a class="card" href="mcp.html"><small class="card-kicker">Agents</small><strong>MCP for coding agents</strong><span>Local stdio server for Claude Code, Cursor, and Codex CLI.</span></a>
  <a class="card" href="support.html"><small class="card-kicker">Contract</small><strong>Support contract</strong><span>Tested versions, platform boundaries, and verification gates.</span></a>
</div>

## Supported languages and runners

*Core* runners provide ordinary full guard with installed acceptance; *Preview* runners are bounded to their documented profile. Hosted CI passes on Linux, macOS, and Windows (Node 22 and 26); see the [support contract](../support.md) for exact boundaries.

<div class="cards cards-3">
  <a class="card" href="node.html"><small class="card-kicker is-core">Core</small><strong>node:test &amp; JSX</strong><span>Built-in Node runner, TypeScript, loaders, and JSX/TSX source maps.</span></a>
  <a class="card" href="vitest.html"><small class="card-kicker is-core">Core</small><strong>Vitest</strong><span>Vitest 4/5 with warm worker pools and in-memory mutant loading.</span></a>
  <a class="card" href="jest.html"><small class="card-kicker is-core">Core</small><strong>Jest</strong><span>Jest 30.2.0 with warm workers and mutant-aware transform caching.</span></a>
  <a class="card" href="python.html"><small class="card-kicker is-core">Core</small><strong>Python &amp; pytest</strong><span>Python 3.12+ via <code>sys.monitoring</code> and work-stealing mutation.</span></a>
  <a class="card" href="rust.html"><small class="card-kicker is-preview">Preview</small><strong>Rust</strong><span>Streaming LLVM LCOV, <code>cargo-mutants</code>, and persistent switched sessions.</span></a>
  <a class="card" href="go.html"><small class="card-kicker is-preview">Preview</small><strong>Go</strong><span>Go 1.20+ in-process <code>runtime/coverage</code> and switched overlay builds.</span></a>
  <a class="card" href="ruby.html"><small class="card-kicker is-preview">Preview</small><strong>Ruby &amp; Minitest</strong><span>Direct-file MRI Ruby 4.0.7 / Minitest 6.0.0 with in-memory mutation.</span></a>
  <a class="card" href="dart.html"><small class="card-kicker is-preview">Preview</small><strong>Dart &amp; Flutter</strong><span>Instrumented scratch copies and single switched builds (POSIX).</span></a>
  <a class="card" href="workerd.html"><small class="card-kicker is-preview">Preview</small><strong>Cloudflare workerd</strong><span>Per-test Worker coverage inside <code>workerd</code> via local inspector.</span></a>
</div>

## Why it is fast enough

<div class="cards cards-2">
  <div class="card">
    <small class="card-kicker">Selection &amp; reuse</small>
    <strong>Skip what cannot change</strong>
    <span>Runs only tests covering the mutated line, tries prior catchers first, stops after two catches (one on <code>guard</code> heads and <code>cupel diff</code>), and reuses unchanged results via cryptographic basis fingerprints.</span>
  </div>
  <div class="card">
    <small class="card-kicker">Warm workers &amp; in-process</small>
    <strong>Avoid cold startups</strong>
    <span>Vitest 4/5 and Jest 30 reuse warm worker pools (2.9×–5.0× faster), JS syntax validation shares one persistent worker, Go collects in-process via <code>runtime/coverage</code>, and Python re-arms only touched code objects.</span>
  </div>
  <div class="card">
    <small class="card-kicker">Compiled languages</small>
    <strong>One build for many faults</strong>
    <span>Rust (<code>backend: "cupel"</code>), Go, and Dart compile many faults into one switched build; Rust streams compact LCOV exports in constant memory and keeps build sessions warm between runs.</span>
  </div>
  <div class="card">
    <small class="card-kicker">Pure engine</small>
    <strong>Linear-time scoring</strong>
    <span>Engine review and audit combine scale linearly across multi-thousand-test suites (102×–246× faster at 1,500–4,000 tests). See <a href="speed.html">Speed &amp; CI</a>.</span>
  </div>
</div>

## Extend or contribute to Cupel

Building a custom collector, integrating another test framework, or working on Cupel itself? Use the developer track:

<div class="cards cards-3">
  <a class="card" href="extending/README.html"><small class="card-kicker">Extend</small><strong>Extend Cupel</strong><span>Public <code>cupel-spec/1</code> input contract, external collectors, and adapter template.</span></a>
  <a class="card" href="selective-pr.html"><small class="card-kicker is-exp">Experimental</small><strong>Selective PR checks</strong><span>Opt-in Node 26.7.0+ read-only selective profile outside first-release support.</span></a>
  <a class="card" href="development.html"><small class="card-kicker">Contributors</small><strong>Development &amp; CI</strong><span>Local test suites, required fixture gates, hosted CI matrix, and site builds.</span></a>
</div>

<div class="callout callout-info">
  <strong>Honest limits</strong>
  Coverage shows what ran and caught faults show what was noticed; neither proves an expected value is right. A test with no unique catches is not proven redundant, and Cupel never advises deleting a test. Source, issues, and releases live on <a href="https://github.com/Vibernt/cupel">GitHub</a> under the MIT license.
</div>
