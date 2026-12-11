# Ruby & Minitest

<p class="lead">Core runner for direct-file MRI Ruby 4.0.7 and Minitest 6.0.0: bundled zero-dependency Ruby runtime, per-test <code>Coverage</code> attribution, in-memory fault execution, and Bundler/gemspec-aware cache reuse.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core</span>
  <span class="badge">MRI Ruby 4.0.7 · Minitest 6.0.0</span>
  <span class="badge">Direct-file loader</span>
</div>

**Core**, within the [support matrix](support.md). The MRI Ruby **4.0.7** / Minitest **6.0.0** direct-file profile includes full `cupel guard`, `.cupel/cache.json` SHA-256 reuse, `cupel diff`, and in-memory mutation. Rails, Rake, and custom mutation loaders are outside the direct-file Minitest scope.

## Auto-detection and quick start

Cupel auto-detects Ruby projects containing a `Gemfile` and `test/**/*_test.rb` (including alongside other runners). The npm CLI executes its bundled `ruby/bin` and `ruby/lib` runtime (byte-identical to `packages/cupel-ruby/`). Ruby and Minitest must already be installed; Cupel never installs gems or uses the network.

Run `cupel report` directly, or invoke the Ruby collector standalone:

```sh
ruby packages/cupel-ruby/bin/cupel-ruby collect \
  --root /path/to/project --runs 2 --out /path/to/input.json

# Recheck a specific test unit in isolation:
ruby packages/cupel-ruby/bin/cupel-ruby collect \
  --root /path/to/project --recheck 'test/models/user_test.rb::UserTest > test_name'
```

An explicit `runners.minitest.collector` in `cupel.json` must end in `collect` so Cupel can derive the matching `mutate` and `confirm` commands.

## Collection

- **Preloaded `Coverage`:** starts Ruby `Coverage` before application files load—method-loading coverage goes to `coverage.setup`; per-test setup, body, and teardown go to `coverage.byTest`. Generated rows share a `file::@line` unit.
- **Scope & tags:** excludes `test/`, `spec/`, `vendor/`, gems, and dot-directories. A `# cupel:critical` comment immediately above a test definition adds the `critical` tag. Records SHA-256 hashes of raw source bytes, body shapes, text-pin brittleness, and interpreter spawn markers.
- **Rails/Rake boundary:** passing `-- rake test` or `-- bin/rails test` to `cupel-ruby collect` is outside the supported direct-file Minitest full-guard profile and does not enable mutation or guard support.

## Fault testing & confirmation

Pinned to MRI Ruby **4.0.7** and Minitest **6.0.0** using direct test-file loading (`-Itest`, `-Ilib`, optional `-Ispec`, Bundler env, and Minitest name selection):

- **In-memory mutation:** compiles the replacement in memory under the original filename without modifying source files on disk (private temporary specs are removed after use).
- **Catch-history order & early stop:** runs only baseline-passed tests covering the site—prior catchers first, then `test/a/b_test.rb` / `test/b_test.rb` for `lib/a/b.rb`, then collected input order. Stops after **two** reported Minitest failures (**one** in first-catch mode; all for targeted review units).
- **Honest verdicts:** real catches take precedence over timeouts, timeouts over errors, and errors over survival. Runtime errors, unsupported loads, and crashes never earn kills. Timeouts require a fresh load receipt, passing unmutated probe, and a second timed-out run with a wider limit. Survivor confirmation runs twice more.
- **Explicit refusals:** refuses file-level coverage, source changes, symlinked/hardlinked source files, unsupported or wrapped `load`, and tests that cannot be isolated.
- **Safe cache & reuse (`.cupel/cache.json` / `--reuse`):** `ReuseBasis` tracks `Gemfile.lock`, `BUNDLE_GEMFILE`, `BUNDLE_PATH`, `GEM_HOME`, `GEM_PATH`, `RUBYLIB`, and installed `.gemspec` digests across active gem directories, so unchanged Ruby faults reuse cached outcomes and invalidate immediately when any gem, lockfile, source, or covering test changes.

<details>
<summary>Direct standalone mutation CLI &amp; maintainer parity checks</summary>

```sh
ruby packages/cupel-ruby/bin/cupel-ruby mutate \
  --root /path/to/project --input input.json --scope scope.json --config cupel.json --out mutation.json

ruby packages/cupel-ruby/bin/cupel-ruby confirm \
  --root /path/to/project --input input.json --mutation mutation.json --ids ruby:example-id --out confirmed.json
```

Keep the npm package's bundled Ruby copy synced with `node scripts/sync-ruby-runtime.mjs` (enforced by `scripts/ruby-runtime-parity.test.mjs` and `CUPEL_REQUIRE_RUBY_SMOKE=1`).

</details>
