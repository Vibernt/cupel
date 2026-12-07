# node:test, loaders & JSX

<p class="lead">Cupel measures plain JS/TS under <code>node:test</code> out of the box, and also measures and fault-tests <code>.jsx</code>, <code>.tsx</code>, and loader-transformed sources when your loader emits an inline source map.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core runner</span>
  <span class="badge">Node 22.23.3 · 26.7.0+</span>
  <span class="badge">Linux · macOS · Windows</span>
</div>

For plain JavaScript and Node-native TypeScript (`node:test`), run `cupel report` directly—see [CLI reference](cli.md) and [Configuration](extending/config.md). This page covers project loaders (`--import tsx`, `@swc-node/register`, `@babel/register`, `module.register` / `registerHooks`) and `.jsx`/`.tsx` files. Anything Cupel cannot prove it measured or ran is listed apart or refused; it never guesses lines or scores an unverified fault.

## Setting up a loader

Put the loader in `runners.node.env.NODE_OPTIONS` in `cupel.json` so both collection and fault testing run with it:

```json
{
  "runners": {
    "node": {
      "tests": "tests/**/*.test.mjs",
      "env": { "NODE_OPTIONS": "--import tsx" }
    }
  }
}
```

<div class="callout callout-info">
  <strong>Tip: pass loaders via <code>NODE_OPTIONS</code></strong>
  <code>cupel collect-node -- --import tsx</code> works for collection alone, but trailing flags are not forwarded to <code>cupel mutate</code>. Put loaders in <code>runners.node.env.NODE_OPTIONS</code> when running fault tests.
</div>

## What is measured

A `.jsx`/`.tsx` source—or any `.ts`/`.js` file transformed by a loader—is **measured** when a test process loads it and every script the loader produced carries an **inline** source map (`//# sourceMappingURL=data:…`) pointing back to the unchanged file on disk (when `sourcesContent` is embedded, it must equal the file):

- **Coverable lines (JSX/TSX):** parsed with the project's own resolvable `typescript` package (the same scanner Vitest and Jest use); Cupel adds no TypeScript dependency of its own.
- **Line mapping:** the collector reads the transformed text via V8's `Debugger.getScriptSource` as soon as the script loads and maps V8's per-test block coverage back through the inline map (SPEC K1). Mapping operates at source-map segment granularity, so esbuild (`tsx`) and TypeScript can differ slightly on closing braces.
- **Zero overhead without a loader:** when no preload, `--loader`, `--experimental-transform-types`, `module.register`, `registerHooks`, `Module._extensions` edit, or patched `Module.prototype._compile` / `Module.wrap` is active, Cupel reads nothing extra and measures plain files identically to before.

### Unmeasured sources (never counted as 0%)

A source Cupel cannot measure is listed under `unmeasured` with its exact cause and counted apart from the coverage percentage:

| Reason | When it occurs |
| --- | --- |
| `JSX not loaded by any test: …` | No test process imported it and no test starts a child `node` process. |
| `JSX not loaded in any test process Cupel measures, but tests start node processes …` | Not loaded directly, but a test starts a child `node` process (K11) that may run it with its own loader. |
| `JSX loaded without a usable source map, …: <cause>` | Missing inline map, map lacks the file, embedded source differs from disk, or unreadable text. |
| `JSX lines come from the project's typescript, which is not resolvable …` | Loaded, but no `typescript` package resolves from the project root. |
| `JSX the project's typescript cannot parse, …: <cause>` | Loaded, but TypeScript reports a syntax error. |
| `transformed by a loader without a usable source map, …: <cause>` | Any `.ts`/`.js` source transformed by a loader without a usable inline map. |

### Shards, mixed runners, and known limits

- **Shards (`collect-node --shard`):** `merge-inputs` reconciles shards that disagree solely on the loader reasons above (with matching file hashes): a shard that loaded a file without being able to measure it wins (`unmeasured`), else a measuring shard, else "not loaded". Any other disagreement refuses the merge.
- **Combined with Vitest or Jest (K14):** another runner's lines for a JSX source are accepted only when `node:test` reported "not loaded by any test". If `node:test` may have executed it unseen (missing source map or child process), Cupel refuses rather than testing faults without those tests.
- **Not measured:** JSX run inside child `node` processes started by tests (child V8 coverage files hold no script text to map) and external `.map` files.
- **V8 block-coverage quirk:** in one rare pattern—an unexecuted statement after `continue`, `break`, or `return` containing a ternary `?:` inside a template literal—V8 can report the tail as covered. Fault results are unaffected (faults there still survive). Worker code measured in [workerd](workerd.md) (via breakpoints) does not have this quirk.

## Fault testing

Faults are served in memory ahead of your loader—project files on disk are never modified. Cupel places its mutant hook first in `NODE_OPTIONS` and tracks every active loader (`module.register`, `registerHooks`, `--loader`, `Module._extensions`, preloads):

- **Where faults are served:** on the project's first `module.register` call (e.g. `tsx` 4.21), Cupel registers an innermost async hook right before it; synchronous `registerHooks` (e.g. `tsx` 4.23 on Node 26) and CJS `Module._extensions` handlers transforming Node-read text receive Cupel's mutated text directly.
- **Never past a lower loader:** `--require` preloads and `--loader` hooks sit below Cupel's hook. Cupel serves a fault there only if the bytes coming up are unchanged from disk (pass-through loaders like Yarn PnP); otherwise the fault reports `error`.
- **Run proof:** every JSX fault—and every fault while a loader is active—injects a same-line marker statement after any directive prologue (`'use strict'`, `'use client'`) without shifting line numbers. A fault is scored only when every process that loaded the file actually executed the mutated statement (and no CJS compile missed it); otherwise it reports `error`, never a false `killed` or `survived`.
- **Same hooks on baseline:** unmutated baseline runs use the exact same hooks so a hook-induced test failure is never mistaken for a catch.

### Verified loader setups

Tested on macOS (Node 26.7.0, 22.23.1, 22.22.0; fixture loaders plus `pirates 4.0.7` and `tsx` 4.21.0 / 4.23.15):

| Loader setup | Fault verdict | Evidence |
| --- | --- | --- |
| ESM `import` via async `module.register` (`--import` or in tests) | Scored | Fixture loader; `tsx` 4.21.0 |
| ESM `import` via sync `registerHooks` registered after Cupel | Scored | Fixture loader; `tsx` 4.23.15 |
| CJS `require` via `Module._extensions` compiling Node-read text | Scored | Fixture hook; `pirates` 4.0.7 (used by Babel/SWC) |
| `.ts` faults under an async loader | Scored | Fixture loader |
| Plain files passed through unchanged by `--loader` | Scored | Fixture loader |
| Transforming loader registered via `--require` | `error` | Fixture loaders |
| CJS handler that reads the file itself (`tsx` CJS path) | `error` | Fixture; `tsx` 4.21.0 / 4.23.15 |
| Loader that ignores handed text and re-reads disk | `error` | Fixture loader |
| Transforming `--experimental-loader` hooks | Env error (`--test-isolation=none`) | Fixture loader |
| `@babel/register` / `@swc-node/register` directly | Untested (`pirates` tested; run proof catches stale cache as `error`) | None |

## Node versions

When a loader is active, Cupel probes the running Node binary once (two tiny processes) for two upstream module-hook bugs rather than trusting a version table:

- **Sync + async hook bug (`nodejs/node#59929`):** ESM `import` of a CJS package throws `ERR_INVALID_RETURN_PROPERTY_VALUE` (fixed in Node 22.22.3, 24.11.1, 25.1.0; never in 23.x).
- **Sync hook + custom extension bug:** `require()` of a loader-only extension (`.tsx`) throws `ERR_UNKNOWN_FILE_EXTENSION` (seen on 22.16.0 and 22.22.0; absent on 22.23.1 and 26.7.0).

If either bug is present while a loader/preload/`Module._extensions` entry is active, fault testing stops with an environment error (exit 3) before scoring anything, preventing hidden hook errors from looking like caught or surviving faults. Collection is unaffected.
