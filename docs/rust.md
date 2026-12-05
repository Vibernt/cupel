# Rust collector

**Bounded preview**, within the [support matrix](support.md). Coverage runs on
any OS with a rustup toolchain and matching LLVM tools. Mutation runs through
the user's installed [cargo-mutants](https://mutants.rs) by default (D19).
**Real-repository acceptance is unrun** as a recorded gate: coverage has matched
plain LLVM line for line on one private workspace (5,828 lines), and mutation
acceptance has been exercised on two private workspaces without a final recorded
acceptance gate yet. Until it is recorded, treat Rust results as preview
evidence. Native selective PR execution is unsupported.

The legacy restricted backend (`backend: "cupel-rust"`) is a separate integration
profile: it runs only with Homebrew Rust/Cargo **1.97.1** on
`aarch64-apple-darwin`. Its source and installed-package tests skip with that
exact reason when the profile is absent; `CUPEL_REQUIRE_RESTRICTED_RUST=1` turns
the skip into a failure for maintainer acceptance. Hosted CI uses rustup 1.97.1
for portable coverage and cargo-mutants tests and does not claim that restricted
profile.

## Coverage

Run `cupel collect-cargo --root DIR [--runs N] [--recheck UNIT…] [--out FILE] [-- cargo test args]`. Configure `runners.cargo` in `cupel.json` to select it for `report`, `check`, `guard`, `plan`, `label` and `review`. A configured `runners.cargo.tests` glob selects Cargo packages and test files and accepts brace alternatives; the direct CLI also accepts `--tests GLOB`. Cupel uses the user's Cargo and rustup environment without changing `CARGO_HOME` or `RUSTUP_HOME`. When `CARGO_TARGET_DIR` is set, builds use a repository-specific subdirectory inside it, so cached binaries from another checkout never attribute coverage to stale paths. Cargo is forced offline (`CARGO_NET_OFFLINE=true`, `--offline`): install dependencies first. A custom Cargo runner or build target (`.cargo/config.toml`, `--target`) is refused, because tests run directly on the host. The collector needs `llvm-profdata` and `llvm-cov` matching rustc's LLVM major version, resolved from the rustup sysroot (`rustup component add llvm-tools-preview`), the `rust-objcopy` symlink target directory, `PATH`, or (on macOS with Homebrew `rustc`) Homebrew's keg-only `llvm@<major>/bin` / `llvm/bin`; otherwise it exits 3 with that installation command.

How it runs:

1. **Build once.** `-C instrument-coverage` is appended to `RUSTFLAGS` and `cargo test --no-run --message-format=json --tests` builds every test binary and every workspace program the tests use (without a target choice of your own, `--tests` is what `cargo test` runs, minus doctests). Build scripts' and proc macros' profiles go to Cupel's scratch directory, never the project.
2. **Learn Cargo's environment.** One `cargo test ... -- --list` runs each test binary through a recording runner (`--config target.<host>.runner`). It records the working directory Cargo uses (the package directory) and the variables Cargo adds (`CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, the dynamic-library path, `[env]` entries). Values you already had are never recorded or written anywhere. Every test then runs exactly as `cargo test` would run it, on macOS, Linux and Windows.
3. **One process per test.** Each test runs alone (`--exact NAME --test-threads=1`) across `max(2, floor(cores / 2))` parallel workers, each with its own `LLVM_PROFILE_FILE`. `#[should_panic]` and `#[ignore]` are read from the harness output (`ignored` is `skipped`). A test that aborts its process has failed and has no coverage.
4. **Export.** Profiles are merged with `llvm-profdata merge -sparse` and exported with `llvm-cov export -format=lcov` over the test binary **and every workspace program**, streamed line by line in constant memory so a CLI that a test starts (`env!("CARGO_BIN_EXE_…")`) is covered by that test without buffering large LLVM JSON trees.
5. **Count everything.** Coverable lines come from one export over every test binary and program, so a crate with no tests, or a `main.rs` only tests start, counts in the denominator. A source under `src/` that defines functions but is compiled into nothing for this host (for example `#[cfg(target_arch = "wasm32")]` code) is listed with `unmeasured`, never as 0%.

`--runs` repeats the per-test run; line coverage is united across runs, and `coverage.unstable` holds lines present on some runs only. Each run contributes a duration.

**Line mapping.** `llvm-cov export -format=lcov` emits `SF:` file headers and `DA:<line>,<hits>` line execution records, streamed line by line in constant memory (7.5× faster than the earlier JSON export on 50k lines, staying inside a 64 MB heap). For each in-scope source file, every `DA` record marks a coverable line and any positive hit count marks it covered. Source scope is repository `.rs` files under a `src/` directory, including workspace crates, excluding `tests/`, `benches/`, `examples/`, `target/`, vendor and dot directories. Paths use `/` on every OS.

**Reading sources.** Only `.rs` files are read: hashed and scanned, never printed. A module called `secrets.rs` or a `credentials/` directory is ordinary Rust; key and credential files are never `.rs`, so they are never read. A symlinked or hard-linked `.rs` file is refused; other symlinks are not followed.

**Test ids and findings.** Ids are `<test source file>::<module > test name>`. Source scanning finds test functions with any run of attributes (`#[test]`, `#[tokio::test]`, `#[should_panic]`, `#[ignore]`, in any order), `// cupel:critical|standard|minor` tags on the line above, and four-token FNV-1a body shapes. Findings:

- `source-text` / `doc-wording`: the test asserts on text read from a source or document file (`include_str!`, `std::fs::read_to_string`).
- Ignored tests (`#[ignore]`) are not judged, and tests named for not panicking (`..._never_panics`, `no_panic_...`) need no assertion.
- `no-assertion`: the test checks nothing — no assertion macro, no `unwrap`/`expect`, no `?`, no `#[should_panic]`, no `Result` return, no check-named call, no same-file helper that checks. Reported only when that is certain: a custom macro or a call into `common::`, `helpers::` and similar test-helper modules suppresses it.
- `tautology`: an assertion that cannot fail, such as `assert!(true)`, `assert_eq!(x, x)` or `assert!(a == a)`.

## Mutation through cargo-mutants (default)

Install [cargo-mutants](https://mutants.rs) yourself (for example `cargo install --locked cargo-mutants`); Cupel never downloads it. `report`, `guard` and `check` then run it on the lines in scope (critical sources, changed lines, targeted units):

```json
{ "runners": { "cargo": { "mutants": { "command": "cargo-mutants", "jobs": 2, "args": ["--exclude-re", "impl Debug"] } } } }
```

All keys are optional: `command` defaults to `cargo-mutants` on `PATH`, `jobs` to 1. cargo-mutants mutates a copy of the project, never the project itself, and writes its output to Cupel's scratch directory.

What runs:

1. **List.** `cargo mutants --list --json` names every mutant. In scope is each one that `--in-diff` would pick for the lines in scope and whose line the coverage input can count.
2. **Skip lines no test runs.** A mutant on lines that no passed test covers (by the input's per-test coverage, and the setup and whole-file coverage of test files with passed tests) is recorded as `no-coverage` straight away, with the same id and fields an import would give it, and is not built or run. No test Cupel credits runs that code. Two differences from running it: a fault there that would not compile is counted as `no-coverage` instead of being left out, and a doctest (which Cupel does not credit anyway) is not run.
3. **Cap.** `mutation.maxMutants` (default 200) and `mutation.seed` apply as for JavaScript and Python. Mutants on targeted units' own lines come first (whole units when those alone exceed the cap), then a seeded sample of the rest. `no-coverage` mutants do not count. When anything is left out, the result has `sampled: true` and the `seed`, and a unit with an unsampled mutant on its own lines is not `targeted` (complete evidence).
4. **Reuse.** A mutant with a still-valid earlier result (K15) is not run; the earlier row is copied unchanged and counts toward the cap as if it ran. When every chosen mutant is reused, cargo-mutants never starts a run (only the listing).
5. **Run.** Cupel runs `cargo mutants --no-shuffle --cargo-test-arg=--no-fail-fast --in-diff <lines> --re <each chosen mutant>` and tests only the packages that hold a passed test covering the mutated lines, plus the package that owns each mutated file so its own programs are rebuilt with the fault (`--test-package`, read with `cargo metadata --no-deps`). A test in any other package never runs those lines, so it cannot catch the fault, and the list of catching tests stays complete. When every package is needed, or the packages cannot be read, it uses `--test-workspace=true`. Building one package alone can enable different Cargo features than building the workspace; if your workspace depends on that, set `runners.cargo.mutants.wholeWorkspace: true` to test every package for every fault.

`mutation.maxSeconds` does **not** apply to cargo-mutants: once started, the run goes to the end. Use `maxMutants`, `jobs` or a narrower scope to bound it.

Then Cupel:

- records **which tests caught each fault** from cargo-mutants' logs, and **how**: `assertion` when the failure came from the test's own code (an assertion, an unmet `should_panic`, a returned error), `panic` when the code under test panicked and the test merely ran it;
- re-runs every **timeout** once, alone, with ten times the limit, and keeps that result. A timeout never credits a test;
- gives **no credit** to a test that reads source text (K6: pins never earn kills);
- leaves out faults on lines the coverage input cannot count (code not built for this host), which cargo-mutants would otherwise call missed, and marks missed faults on lines no test covers as `no-coverage`;
- refuses results whose sources changed since the run, runs without `--no-fail-fast`, single-package test runs in a multi-package workspace (whatever the outcome; only a run Cupel itself limited to the packages above is accepted), nextest logs (not readable per test yet), logs it cannot attribute, and catching tests the coverage input does not have;
- counts a fault caught by a test binary that crashed, or only by a timeout, as detected without crediting any test, and then no test whose lines hold it is treated as complete evidence (it is never called "catches nothing").

`cupel import --format cargo-mutants` reads a `mutants.out` you produced yourself, with the same rules (see the [CLI reference](cli.md)).

On Apple Silicon, an Intel-only cargo-mutants runs under Rosetta and its child processes inherit Intel; Cupel then starts Cargo natively so C build scripts target the right architecture.

## Cupel's own fault runner (`backend: "cupel"`)

`"runners": { "cargo": { "mutants": { "backend": "cupel" } } }` keeps cargo-mutants'
fault list (it must be installed) and the same rows and catch credit, but runs the
faults itself in a scratch copy with its own `target/` folder:

- only the test targets (each `tests/*.rs` file, or the library's unit tests) that
  hold a passed test running the faulty line are built, and only those tests run,
  by exact name;
- targets run most relevant and fastest first, and a fault stops after two
  targets caught it (all run when a targeted unit covers it);
- faults the rewriter can bound exactly are compiled into one build and switched
  on one at a time with `CUPEL_FAULT`. Trust is decided per test target: a
  target is used with the switched build only if, with every switch off, its tests
  pass and fail exactly as unmodified. A target that differs (typically a test with
  a time budget, since every switch adds a check) runs only for the faults that
  still need it after the others, on a build of that fault alone. Faults inside
  macros, `const` code, attributes, patterns or types, and operands it cannot
  bound exactly, get their own incremental build. A batch build that fails drops
  the faults near each error and tries again; a file that fails twice runs all its
  faults one build each. `"schemata": false` turns switching off.

### Persistent build sessions

By default the runner keeps its build between runs. The copy of the project, its
`target/` folder and the unmutated test results live in
`<cache>/rust-sessions/<id>/` in the per-user cache folder (`CUPEL_CACHE_DIR`, else `$XDG_CACHE_HOME/cupel`, else `~/Library/Caches/cupel` on macOS, `%LOCALAPPDATA%\cupel` on Windows, `~/.cache/cupel`), never in the project, where the id is a hash of the project path,
`rustc -vV`, the cargo version, the host, the Rust flags Cupel builds with, the
`runners.cargo` config (without `mutants`) and Cupel's version. It is not a hash of the
sources, so a later commit finds the same session warm. A run:

- takes an exclusive lock (a second run waits a few seconds, then refuses). The lock is a
  file made only if absent (`wx`) that holds a unique token; a lock of a process that no
  longer exists is reclaimed by renaming it to a unique name (only one contender's rename
  succeeds) and creating it again, and the token is read back after taking it. Releasing
  removes only a lock that still holds the run's own token;
- first brings the session's copy of the project in line with the project: only files
  whose size, time or content changed are copied, files that no longer exist are
  deleted, and a file a crashed run left modified is restored. Before Cupel writes any
  file of the copy (switch rewrites, the switch module, a fault's mutation, restoring)
  it stores the file's path in `dirty.json` of the session (written and flushed first);
  the next sync compares every listed path with the project byte for byte, whatever its
  size and time say (a crash that left an equal-width change with the old time is
  caught), copies the ones that differ and clears the list. The assessed project is
  only read;
- refuses a cache folder (`CUPEL_CACHE_DIR` or the derived one) inside the assessed project;
- reuses the two unmutated passes only when **nothing at all changed**. A test target's
  baseline is reused when the key over its test executable (SHA-256) is the same, together
  with a digest of the complete synced project (the path, mode and content hash of every
  file the sync copies, taken while syncing), a digest of the test environment Cupel
  passes (every variable except Cupel's own `CUPEL_*` and the ones listed in
  `runners.cargo.mutants.sessionEnvIgnore`), a digest of **all** executables the
  build produced (a program a test starts through `CARGO_BIN_EXE_*` can change outcomes
  while the test executable stays the same), and the same named tests. Anything different
  is measured as before. Reuse never crosses sessions. Files written into the project
  between runs count as a changed project, a test could read them: keep `--out` and `--reuse` files
  under `.cupel/` (never copied or digested), or outside the project, so they do not stop reuse. The
  sync trusts a file only when size, mtime, ctime and inode are all unchanged. The timing
  line ends with `session warm|cold`, `prepared true|false`, `baselines reused n/m` and
  `switches-off reused n/m`.
- keeps the switches-off verdict under a digest of the session, the project and
  environment digests, the selector table, the exact rewritten sources and each target's
  recorded baseline key, so with nothing changed it repeats across runs
  (`switches-off reused n/m`); the switched executable's own hash never repeats.

All sessions of all projects on the machine together stay under 10 GB: after a run the least recently
used ones are removed until they fit (never the current one; each session is locked, without waiting, before it is
removed, and one that cannot be locked is skipped, as in `cupel clean`; a removed session is first renamed to
`<id>.deleting-<random>` while locked, then deleted, and leftovers are swept later). A stale lock is broken in two
phases through a `lock.break` file, so a live run that takes the place is never removed. Set
`runners.cargo.mutants.sessionCapGB` to change the cap, `"session": false` for the
throwaway scratch copy of earlier versions, and run `cupel clean --rust-sessions`
to remove every session (`--project`: only the current project's).

### Sharing one build between slices

For `backend: "cupel"`, one CI job can prepare the persistent session for the
whole mutation plan and give that session to every slice:

```sh
DIR=/opt/cupel-cache                 # the same absolute path in every job
cupel mutate --input .cupel/collected.json --runner cargo \
  --prepare --cache-dir "$DIR" --json > prepared.json
tar -C "$DIR" -cf rust-sessions.tar rust-sessions

# In each slice job, after restoring both files:
mkdir -p "$DIR"
tar -C "$DIR" -xf rust-sessions.tar
cupel mutate --input .cupel/collected.json --runner cargo \
  --shard "$INDEX/$TOTAL" --cache-dir "$DIR" --out "slice-$INDEX.json"

# In the merge job:
cupel merge-mutations --input .cupel/collected.json \
  --out .cupel/head.json slice-*.json
```

Use the same OS image, Rust toolchain, Cupel/config/flags, checkout path and
cache path in every job. Preserve the archive's mtimes: Cargo's freshness check
needs them, so use `tar`; zip-based artifact uploads may reset them. A different
OS, toolchain, Cupel/config/flags or checkout path produces a different session
id and Cupel builds a new cold session. If a selected session folder's recorded
absolute project or cache path differs, Cupel refuses it and explains that the
bundle moved; compiled tests can embed paths such as `CARGO_MANIFEST_DIR`.
Byte-identical restored project files are not rewritten even when their inode or
ctime changed, so their session-copy mtimes remain usable.

A slice of a prepared session sets up exactly as the preparation did (the same
test targets and test names for the whole plan and the same faults), so it skips the
cold build (only the crates holding faults are rebuilt when the switches go in) and
reuses the unmutated passes and the switches-off verdict; it still runs only its own
faults. The session copy leaves out `node_modules` (Cargo builds and tests do not need
it, and a link to the project's own would let a build script write into it). A link whose
chain ends inside the project points to the same place in the copy, so nothing run there
can write into the project; a copy with a link to anything outside the project reuses no
earlier pass, because that content is not in the digest. Cupel's own run-control
variables (`CUPEL_RUST_TIMINGS`, `CUPEL_DEBUG_RUST` and the like) are removed from the
tests' environment, and every other variable counts toward the environment digest. The timing line says `prepared true` when that happened. Reuse needs
the same test environment too, and CI jobs differ in variables such as
`GITHUB_JOB`, `RUNNER_NAME` or job ids. List the ones your tests, build scripts and
started programs never read:

```json
{ "runners": { "cargo": { "mutants": { "backend": "cupel",
  "sessionEnvIgnore": ["GITHUB_*", "RUNNER_*", "INDEX", "HOSTNAME"] } } } }
```

Without them a slice still skips the cold build, but measures the unmutated passes
again. A wrong entry (a variable a test does read) can reuse a stale pass, so name
only variables you know are unused.

Every run must show its work: each named test has to report `ok`, `FAILED` or
`ignored`. If a run that did not time out and caught nothing reports no result for
some named test (a name filter that matched nothing, a binary that died
silently), it is never counted as survived: the unmutated run refuses with the
missing names (Cupel's test id to libtest name mapping does not fit the project),
and a fault run is tried once more, then refused for that target.

The run ends with a `mutate-rust: timings ...` line: the first build, the baseline
run, the switched builds, the switches-off check, the per-fault build and test
time, the number and total time of cargo calls, whether this exact project digest
was prepared, and the baseline/switches-off reuse counts. For development,
`CUPEL_RUST_TIMINGS=<path>` also writes them as JSON (with per-fault times).

An operator fault whose new operator binds differently from the original
(`&&`↔`||`, `&`/`|`/`^`, `+`→`*`, `-`→`/`, `%`→`+`) cannot be switched around its
operands: changing the source text lets Rust regroup the whole expression
(`a && b && c && d` with one `&&` made `||` reads `(a && b) || (c && d)`). Such a
fault gets its own build by default. With `runners.cargo.mutants.bodyVariants: true` (opt-in, because
a variant changes panic line numbers, see below, which a panic hook or backtrace can show) it is
answered in the same switched build by a **body variant**: the whole
function body is parsed again with the replacement applied and chosen at function
entry (`match crate::__cupel_faults::active() { 7 => return { ... }, _ => {} }`, on
the line of the opening brace, so line numbers outside the body do not move). At most 8 per function (in
fault order); the rest, functions with `const`/`async`/`impl`-or-`!` returns, nested
items, inner attributes, `line!`/`column!`/`file!`, multi-line literals, bodies over
16 KB and functions marked `#[track_caller]` get an individual build; so does every
regrouping fault of a project whose Rust sources (those with listed faults) mention
`Location::caller` or `panic::Location`. The remaining difference: the body of a variant
is on one line, so a panic location (and a backtrace line) inside a variant reports the line
of the body's opening brace, not the line of the panic. Tests that compare panic line
numbers inside such a body are not what this is for; the other cases give identical results. A unary minus deleted before a literal is not a
regrouping fault and gets its own build too.

Switch numbers are stable: they count over cargo-mutants' whole listing of every file
of the whole scope (every file with a listed fault in scope, sorted by file, line, column),
before reuse and slicing, and every listed fault of those files that the rewriters accept
is rendered, so the switched sources and the numbers are identical whatever subset, reuse
or CI slice runs (a slice holding only `b.rs` does not number it from 1); only the faults
to run are evaluated.
The timing line reports `switched n (operators a, bodies b)` and `individual m`.

To check the switched answers, set `CUPEL_RUST_VERIFY_SWITCHED=1`: every fault that used
the switched build (operator switches and body variants, also those continued on their own
build for timing-sensitive targets) is run again standalone, on its own build, with the same stop
rule and mode. Which tests a run credits depends on target order and the stop rule, so the
check is about meaning: the status must match (caught and timed out are both detected), and
on that same individual build the tests the switched build credited are run on their own and
each must fail, with the same catch kind. Otherwise the run refuses, naming the fault and both outcomes. It logs
`mutate-rust: verified N switched fault(s) against individual builds: all agree`. This
is slow (one build per fault); use it to validate Cupel changes, not in CI.

Catch-history order (targets whose tests caught the fault last time go first) only uses
real catching tests (`killedBy`), so it can only find a real catch sooner. Without history,
targets holding a test written in the fault's own source file (the module's unit tests) go
next, then the rest by the input rule; broad integration suites cover nearly everything and
are often the slowest, so trying them last finds most catches sooner. With the
stop-after rule, a fault whose earlier targets only timed out may then be reported caught
instead of timed out; both mean the fault is detected.

Time limits: a fault's run of a test target may take three times that target's unmutated
time, at least 10 seconds. A run that hits the limit is tried once more with three times
the limit, because a busy machine can look like a hang, unless it had already caught the
fault: a test that passes unmutated reported `FAILED` before the limit. A catch decides the
status whatever the rest of the target does, so the retry could only add credits; the
credited tests are the ones that failed before the limit. The timing JSON counts these as
`caughtBeforeTimeout`.

With `guard` (or `cupel mutate --first-catch`), each fault stops at its first
catching target instead of the second (see [Faster fault testing](speed.md#pull-requests-stop-at-the-first-catch)).

Known differences from one build per fault: a switched operator's temporaries are
dropped at the end of the switch, not at the end of the statement, and panic
columns (not lines) can shift. `#![no_std]` crates cannot read `CUPEL_FAULT`; their
faults run one build each. Doctests are not run (Cupel does not credit them).

## Restricted built-in mutator (`backend: "cupel-rust"`)

The earlier built-in mutator remains available with `"mutants": { "backend": "cupel-rust" }`. It is unchanged, accepts only the closed grammar below, and needs the fixed toolchain it was built against.

Rust mutation uses the fixed local Homebrew Rust/Cargo **1.97.1** tools on `aarch64-apple-darwin`. The backend runs the complete ordinary suite serially with `cargo test --offline --locked -- --test-threads=1`, requiring exact test-ID/status parity with collection before accepting a mutant. It uses fresh scratch Cargo/home/target directories and never downloads a toolchain or dependency. Source substitution happens only in scratch through a checked `RUSTC_WRAPPER` invocation; original sources remain unchanged. This establishes the stated serial profile, not parity with Cargo's default parallel scheduling.

The admitted input is one dependency-free ordinary library at `src/lib.rs`, edition 2021 or 2024, with at most 64 ASCII `.rs` files in a complete ordinary module graph. External `mod name;` declarations occupy isolated lines; external modules inside inline modules refuse. Every graph file, including test-only and nonexecuted files, requires a matching canonical raw `sha256:` input hash. Source, test, manifest and lock bytes and path identities are rechecked around every child process. The collector now records raw hashes for every safely inventoried `.rs` file; a file without LLVM executable regions has `coverable: ""`, without invented coverage.

The closed grammar accepts bounded functions, primitive/String/reference/tuple/array types, `let`, `return`, `if`, primitive expressions, calls, and methods. Its standard macro whitelist is `assert!`, `assert_eq!`, `assert_ne!`, the corresponding `debug_assert` forms, `panic!`, `println!`, `eprintln!`, `concat!`, `env!("CARGO_MANIFEST_DIR")`, `include_str!`, `include_bytes!`, `file!`, `module_path!`, `line!` and `column!`. Include macros name an original Rust basename in that source directory. The only native file readers admitted are direct `std::fs::read`/`read_to_string` calls naming a pinned graph source with a literal `"src/path.rs"` or `concat!(env!("CARGO_MANIFEST_DIR"), "/src/path.rs")`. Computed, external, missing and aliased read targets refuse. Other environment accessors refuse, including compiler-wrapper and receipt environment variables.

Unknown tokens and grammar refuse: dependencies, workspaces, Cargo configuration, custom compiler environment or runner behavior, build scripts, features/cfg, custom or procedural macros, `include!`, existing path attributes, generated files, doctests/documentation comments, raw strings, block comments, `use`, user-defined types/traits/implementations, generics, async, loops and match are outside this initial profile. Canonical regular single-link files are required; private paths, symlinks, orphan modules and incomplete input inventories refuse before mutation.

Sites use equal-width comparison, logical and `+`/`-` replacements and retain line breaks. Ancestor module rewrites remain on their isolated original lines. Pristine original-basename symlinks and exact compiler-path remaps preserve runtime source reads, source includes and source-position macros. A kill requires a complete reported harness result with a previously passing test failure. Crashes and missing results remain errors; timeouts have no invented killer. A compiler rejection is excluded only after a successful unmutated compile and a target-source Rust diagnostic. Survivors run twice more, and historical confirmation regenerates pinned sites and performs two further repetitions. Explicit changed ranges are validated; an empty range selects nothing, malformed ranges and unknown changed paths refuse. Sampling/caps never establish completeness for unfinished units.

This profile has deterministic nested-module smoke evidence for a behavior kill, an executed survivor, exact source/macro pins, invalid compilation, no coverage, freshness/refusal controls and inherited process-group timeout cleanup. It does not establish general Rust support, arbitrary native I/O containment, a native selective PR execution profile, whole-call speed improvements, or a Rust engine port. Source/full-suite and installed CLI/MCP fixture gates pass; real-repository acceptance remains unrun. The [support matrix](support.md) and [HANDOFF.md](../plans/HANDOFF.md) record these separate evidence levels.
