# Go

<p class="lead">Bounded preview runner for offline pure-Go modules: Go 1.20+ in-process coverage via <code>runtime/coverage</code> (zero <code>go tool covdata</code> subprocesses) and switched overlay fault builds.</p>

<div class="meta-bar">
  <span class="badge badge-preview">Bounded preview</span>
  <span class="badge">Go 1.27.1 (in-process: Go 1.20+)</span>
  <span class="badge">POSIX mutation</span>
</div>

**Bounded preview**, within the [support matrix](support.md). The Go **1.27.1** offline pure-Go profile has source and installed fixture acceptance; **real-repository acceptance is unrun**. Native selective PR execution is unsupported and outside the supported first release.

## Quick start & configuration

Cupel auto-detects repositories with a root `go.mod` and Go test files (including alongside other runners). Run `cupel report` directly, or collect standalone:

```sh
cupel collect-go --root . --runs 2 --out .cupel/input.json -- ./...
```

Go collection forces `GOPROXY=off` and `GOSUMDB=off` while inheriting your `GOTOOLCHAIN`, Go caches, and `GOPATH` (scratch temp dir under `.scratch/cupel-go/`). Go mutation additionally forces `GOTOOLCHAIN=local`. An explicit `runners.go.collector` takes precedence; disable switched builds with:

```json
{
  "runners": {
    "go": { "mutants": { "schemata": false } }
  }
}
```

## Coverage collection

Cupel runs `go list -json` to map import paths to repo files and compiles one instrumented test binary per package with tests (parallelized across packages up to half the available cores):

- **In-process collection (Go 1.20+ default):** injects an overlay `TestMain` driver (`-overlay`, never writing to your repo) compiled with `-covermode=atomic`. It captures `init()` setup counters once, runs every selected top-level test in-process via `testing.RunTests` bracketed by `runtime/coverage.ClearCounters()` / `WriteCounters()`, and decodes binary `covmeta` and `covcounters` directly in JS (**3.36× faster** on the conformance fixture; ~21× faster marginal per-test execution).
- **Automatic subprocess fallback:** triggers whenever `CUPEL_GO_INPROCESS=0`, Go &lt; 1.20, a package defines its own `TestMain` or cgo/native files, an overlay build fails, or a test panics / calls `os.Exit`. On any package error, in-flight parallel workers drain before scratch cleanup so errors are never masked.
- **Line mapping:** both `-covermode=atomic` binary decoding and `-covermode=count` text coverprofiles share the same statement-block classifier (`startLine.startCol,endLine.endCol`, exclusive end; byte offsets converted to character positions; comments and whitespace excluded; string/rune literals count as code). Empty-run setup counts are subtracted per block. Source scope excludes `_test.go`, `vendor/`, `testdata/`, and dot-directories.
- **IDs, tags, and static checks:** IDs are `<test file>::TestName`. Top-level `TestX` functions are units (subtest coverage belongs to the parent; subtest names print as a stderr note). `// cupel:critical|standard|minor` comments above `func TestX` set tags. 4-token FNV-1a shapes mask strings/runes/numbers. Static checks flag `.go`/doc pins and `exec.Command("go", …)` / `.test` spawns (`spawnsInterpreter`). Every unit is recorded in `coverage.rechecked`; `--runs` captures durations and `coverage.unstable`.

## Fault testing

Live `cupel report`, `check`, and `guard` invoke native `mutateGo` / `confirmGo` using Go's `-overlay` (project files are never modified):

- **Scoped package compilation:** compiles the faulty source's package first, then only packages holding covering tests, selecting exact recorded `TestX` functions via anchored `-run` (setup/file coverage expands to the whole package). If a selected package defines Examples or fuzz functions, `-run` extends with `^Example` / `^Fuzz` so failures report `error` instead of silent passes.
- **One switched build (`schemata`, default on):** numbers every fault deterministically and injects `0000_cupel_fault.go` via overlay to read `CUPEL_FAULT` at package init. Safe whole-function variants share one `go test -c` per needed package; packages with colliding filenames, `:=` redeclarations of params/results, directives, compile failures, or switches-off baseline mismatches fall back cleanly to individual builds.
- **Order, early stop, and reuse:** packages run prior catchers first, then colocated `foo_test.go`, then most selected tests, durations, and package name. Stops after **two** catching packages (**one** for first-catch `guard` heads; all for targeted review units). Survivors rerun twice; K15 reuse copies matching basis rows only when every collected `_test.go` file in every compiled package is in the basis.
- **Diagnostics:** `CUPEL_GO_VERIFY_SWITCHED=1` cross-checks every switched answer on an individual build; `CUPEL_GO_TIMINGS=<path>` writes dev-only timing JSON.

## Limits & verification

<div class="callout callout-warn">
  <strong>Bounded profile restrictions</strong>
  Verified on <strong>Go 1.27.1</strong> on POSIX hosts with process-group termination (Windows Go mutation is unsupported). Requires offline module resolution and rejects Go workspaces, build tags, cgo/embed/assembly, custom compiler flags, cross-targets, <code>scope.functions</code>, nested subtest mutation, and partial test inventories.
</div>

The fixtures in `spec/conformance/adapters/go/` and `packages/cupel/test/collect-go*.test.mjs` verify collection, in-process parity, schema validation, and mutation gates.
