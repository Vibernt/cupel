// Mutation for Node (plans/ARCHITECTURE.md; SPEC 3.5, K5 to K7; decisions D5 and D6).
//
//   mutateNode({ root, config, input, scope, log }) -> Promise<mutation>
//   confirmSurvivors({ root, input, mutation, ids }) -> Promise<mutation>
//
// Mutants come from the S3 operators over the shared lexer, are filtered for validity, capped and sampled with
// `config.mutation.seed`, and served in memory by a module load hook (never written to the project). Tests are
// selected by the input's coverage. A kill needs a reported failing test (K5); a crash is re-run once, then `error`.
// Optional extras on the argument object: `jobs` (parallel processes, default half the cores) and
// `timeoutFloorMs` (the least a file run may take before it counts as a timeout, default 1000), and
// `metrics` (a caller-owned counter object used by smoke tests, never part of the mutation result).

import { readFileSync, realpathSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readdirSync, symlinkSync, readlinkSync, copyFileSync } from 'node:fs';
import { skipFile } from '../collect/skipped.mjs';
import { cpus, availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { effectiveConfig } from '../engine/config.mjs';
import { median } from '../engine/model.mjs';
import { anyGlobMatches } from '../engine/match.mjs';
import { lines as parseLines } from '../engine/lines.mjs';
import { cmp, sortedUnique } from '../engine/order.mjs';
import { unitOf } from '../engine/integrity.mjs';
import { generateMutants, applyMutant, sample, prng } from './operators.mjs';
import { stratifiedOrder } from './sample.mjs';
import { candidateValidity, enumerateSites, sourceMutants } from './sites.mjs';
import { ValiditySession } from './validity.mjs';
import { mutationModel } from './model.mjs';
import { EnvironmentError, testEnv, pool, runTestFile, isFileFailure, hookBugs } from './runner.mjs';
import { VitestMutantRunner } from './vitest.mjs';
import { JestMutantRunner } from './jest/index.mjs';
import { SourceFacts } from './source-facts.mjs';
import { orderTestFiles } from './order.mjs';
import { eventsAfter, markedSource } from './jsx-mark.mjs';
import { projectTypeScript } from '../lang/js/project-typescript.mjs';
import { TypecheckFilter, isTypeScriptSource, resolveTypecheckMode } from './typecheck-filter.mjs';

export { EnvironmentError } from './runner.mjs';
export { generateMutants, applyMutant, sample, OPERATORS } from './operators.mjs';

const CONFIG_SCHEMA = JSON.parse(readFileSync(new URL('../../schemas/config.schema.json', import.meta.url), 'utf8'));
const TIMEOUT_FACTOR = 3; // a mutant run may take 3x the file's baseline time
const RECHECK_FACTOR = 3; // a timed-out run is re-run once with 3x the limit (or of a fresh unmutated time, if longer)
const STOP_AFTER_FILES = 2; // spike S3: a unique kill needs exactly one killing file
const BASELINE_TIMEOUT_MS = 10 * 60 * 1000;

const noop = () => {};
const JSX_SOURCE = /\.[jt]sx$/;
// Failure codes of the two module-hook bugs, when this Node has them.
const BUG_CODES = { ERR_INVALID_RETURN_PROPERTY_VALUE: 'asyncCjs', ERR_UNKNOWN_FILE_EXTENSION: 'unknownExtension' };
// Loaders a test process reported (hook.mjs): with any of them in play, every fault carries a run proof. A preload
// (--import or --require besides Cupel's) counts: it runs before Cupel's hook and may install a loader unseen.
/** A failed run's output in one line: its first error line (often the cause) and its last lines. */
function stderrSummary(stderr) {
  const lines = stderr.trim().split('\n');
  const first = lines.find((line) => /\b(?:[A-Z][A-Za-z]*Error|ERR_[A-Z_]+)\b/.test(line));
  const tail = lines.slice(-3);
  return [...(first && !tail.includes(first) ? [first.trim(), '…'] : []), ...tail].join(' | ');
}

/** Why a run failed when it wrote nothing to stderr (node:test reports a file that failed to load as a failing test). */
function failureSummary(results) {
  const failed = results.filter((x) => x.s === 'fail').slice(0, 2);
  return failed.map((x) => `${x.t} failed${x.code ? ` (${x.code})` : ''}${x.m ? `: ${x.m}` : ''}`).join(' | ');
}

const LOADER_KINDS = ['register', 'registerHooks', 'loader-flag', 'extensions', 'preload'];
// Half the cores: each mutant runs a whole test file, and real suites have test processes that peak at several GB.
const defaultJobs = () => Math.max(1, Math.floor((typeof availableParallelism === 'function' ? availableParallelism() : cpus().length) / 2));

const readText = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };

/**
 * A working copy of the project for scratch-mode mutation: every file, except
 * version control, build output and Cupel's own folders; node_modules folders are
 * linked, not copied. Returns the copy's real path.
 */
export function copyProject(root, dest) {
  const SKIP = new Set(['.git', '.cupel', '.scratch', 'target']);
  mkdirSync(dest, { recursive: true });
  const walk = (from, to) => {
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const src = join(from, e.name); const dst = join(to, e.name);
      if (e.name === 'node_modules' && e.isDirectory()) { symlinkSync(src, dst, 'junction'); continue; }
      if (e.isSymbolicLink()) { symlinkSync(readlinkSync(src), dst); continue; }
      if (e.isDirectory()) { mkdirSync(dst); walk(src, dst); }
      else if (e.isFile()) copyFileSync(src, dst);
    }
  };
  walk(root, dest);
  return realpathSync(dest);
}

/** Whether a sorted interval list holds line n. */
function hasLine(intervals, n) {
  let lo = 0, hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e] = intervals[mid];
    if (n < s) hi = mid - 1;
    else if (n > e) lo = mid + 1;
    else return true;
  }
  return false;
}

const intervalsOf = (lineSet) => (Array.isArray(lineSet) ? lineSet.map((n) => [n, n]).sort((a, b) => a[0] - b[0]) : parseLines(String(lineSet ?? '')));

function* each(intervals) {
  for (const [s, e] of intervals) for (let n = s; n <= e; n++) yield n;
}

/** The lines to mutate per source, from the scope: critical sources, changed lines, targeted units. */
function scopeLines({ input, cfg, model, scope, scratch = false }) {
  const out = new Map();
  const add = (source, intervals) => {
    const info = model.sources.get(source);
    if (!info) return;
    if (!out.has(source)) out.set(source, new Set());
    const set = out.get(source);
    for (const n of each(intervals)) if (hasLine(info.coverable, n)) set.add(n);
  };
  if (scope?.critical) {
    for (const [path, info] of model.sources) if (info.critical) add(path, info.coverable);
  }
  if (scope?.functions) {
    for (const test of input.tests) {
      if (test.status !== 'passed') continue;
      for (const [path, value] of Object.entries(model.byTest[test.id] ?? {})) add(path, parseLines(value));
    }
  }
  for (const [path, lineSet] of Object.entries(scope?.changed ?? {})) {
    if (!model.sources.has(path)) continue;
    const ranges = intervalsOf(lineSet);
    add(path, ranges.length === 0 && (lineSet === '' || (Array.isArray(lineSet) && lineSet.length === 0)) ? model.sources.get(path).coverable : ranges);
  }
  const own = new Map();
  for (const uid of scope?.targeted ?? []) {
    const u = model.unitById.get(uid);
    if (!u) throw new TypeError(`scope.targeted: unknown unit ${JSON.stringify(uid)}`);
    own.set(uid, u.own);
    for (const [source, intervals] of u.own) add(source, intervals);
  }
  // Config scope (K2): the collector already narrowed `sources`; keep mutation inside it too.
  const include = cfg.scope?.include ?? ['**'];
  const exclude = cfg.scope?.exclude ?? [];
  for (const path of [...out.keys()]) {
    if (!anyGlobMatches(include, path) || anyGlobMatches(exclude, path) || out.get(path).size === 0) out.delete(path);
    // Code measured inside workerd is loaded there by the harness, not through this
    // runner's module loader: a mutant served here would never run, and would look
    // unnoticed. It is left out until workerd mutation exists.
    // In the ordinary mode they are left out; scratch mode (Phase 5) tests exactly them,
    // by writing each mutant into a scratch copy of the project that the harness loads.
    else if (!!input.sources[path]?.measuredIn !== scratch) out.delete(path);
  }
  return { lines: new Map([...out].sort((a, b) => cmp(a[0], b[0]))), own };
}

/** Shared machinery of one mutation session: test selection, baselines and the kill check. */
class Session {
  constructor({ root, input, cfg, model, targetedUnits, jobs, timeoutFloorMs, log,
    collectorKind, sourceFacts, scratch = false }) {
    this.root = realpathSync(root);
    this.scratch = scratch;
    this.input = input;
    this.model = model;
    this.targetedUnits = targetedUnits;
    this.jobs = jobs ?? defaultJobs();
    this.timeoutFloorMs = timeoutFloorMs ?? 1000;
    this.log = log;
    this.sourceFacts = sourceFacts;
    const scratchDir = join(this.root, '.scratch');
    mkdirSync(scratchDir, { recursive: true });
    this.tmp = mkdtempSync(join(scratchDir, 'cupel-mutate-'));
    // Scratch mode: tests run in a copy of the project, so a mutant written there
    // reaches code the harness loads itself (workerd). The original is never written.
    this.runRoot = this.scratch ? copyProject(this.root, join(this.tmp, 'project')) : this.root;
    try { this.runner = collectorKind === 'vitest' ? new VitestMutantRunner(this.root, cfg, this.tmp) :
      collectorKind === 'jest' ? new JestMutantRunner(this.root, cfg, this.tmp) : null; }
    catch (error) { rmSync(this.tmp, { recursive: true, force: true }); throw error; }
    this.env = { ...(this.runner?.env ?? testEnv(cfg.runners?.node?.env ?? {})), TMPDIR: this.tmp, XDG_CACHE_HOME: this.tmp };
    // Test processes note the loaders they see (hook.mjs). Faults served through a loader, and every JSX fault, carry
    // a run proof (jsx-mark.mjs); baselines run under the same hooks, so a test the hooks break is never a catch.
    this.proofs = !this.runner && !this.scratch;
    if (this.proofs) {
      this.loaderLog = join(this.tmp, 'loaders.txt');
      this.env.CUPEL_LOADERS = this.loaderLog;
    }
    this.tests = new Map(input.tests.map((t) => [t.id, t]));
    this.passedByFile = new Map();
    for (const t of input.tests) {
      if (t.status !== 'passed') continue;
      if (!this.passedByFile.has(t.file)) this.passedByFile.set(t.file, []);
      this.passedByFile.get(t.file).push(t);
    }
    this.baselines = new Map();
    this.baselinePromises = new Map();
    this.baselineElapsedMs = 0;
    this.deadline = Infinity; // performance.now() time when the budget (maxSeconds) ends
    this.urls = new Map();
    this.specs = 0;
    // Pre-index coverage by source once per session so select() is O(covering tests) instead of scanning all tests.
    this.passedBySource = new Map();
    const parsedCov = new Map();
    const getIntervals = (value) => {
      let iv = parsedCov.get(value);
      if (!iv) { iv = parseLines(value); parsedCov.set(value, iv); }
      return iv;
    };
    for (const t of input.tests) {
      if (t.status !== 'passed') continue;
      const testCov = model.byTest[t.id];
      if (!testCov) continue;
      for (const [source, value] of Object.entries(testCov)) {
        const iv = getIntervals(value);
        if (!iv.length) continue;
        let list = this.passedBySource.get(source);
        if (!list) { list = []; this.passedBySource.set(source, list); }
        list.push({ t, iv });
      }
    }
    this.fileCovBySource = new Map();
    for (const index of [model.setup, model.byFile]) {
      for (const [file, cov] of index) {
        if (!this.passedByFile.has(file)) continue;
        for (const [source, value] of Object.entries(cov)) {
          const iv = getIntervals(value);
          if (!iv.length) continue;
          let list = this.fileCovBySource.get(source);
          if (!list) { list = []; this.fileCovBySource.set(source, list); }
          list.push({ file, iv });
        }
      }
    }
    this.selectCache = new Map();
  }

  close() {
    this.runner?.close?.();
    rmSync(this.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  async run(options) {
    const { source, ...runOptions } = options;
    if (source) this.sourceFacts?.assertFresh(source);
    else this.sourceFacts?.assertAllFresh();
    const result = await (this.runner ? this.runner.runTestFile(runOptions) : runTestFile(runOptions));
    if (source) this.sourceFacts?.assertFresh(source);
    else this.sourceFacts?.assertAllFresh();
    return result;
  }

  /** The covering passed tests of a mutant's line, and the test files to run (coverage selection). */
  select(m) {
    const key = `${m.source}\0${m.line}`;
    const cached = this.selectCache.get(key);
    if (cached) return cached;
    const tests = [];
    const counts = new Map();
    for (const entry of this.passedBySource.get(m.source) ?? []) {
      if (hasLine(entry.iv, m.line)) {
        tests.push(entry.t);
        counts.set(entry.t.file, (counts.get(entry.t.file) ?? 0) + 1);
      }
    }
    for (const entry of this.fileCovBySource.get(m.source) ?? []) {
      if (hasLine(entry.iv, m.line) && !counts.has(entry.file)) counts.set(entry.file, 0);
    }
    const needsFull = tests.some((t) => this.targetedUnits.has(unitOf(t)));
    const out = { tests, counts, needsFull };
    this.selectCache.set(key, out);
    return out;
  }

  /** History first, then own-file tests, then the existing relevance/input-duration/path rule. */
  order(m, counts) {
    return orderTestFiles({ counts, inputMs: (file) => this.fileMs(file), source: m.source,
      previousCatchers: this.catchers?.[m.id] ?? [], fileOfTest: (id) => this.tests.get(id)?.file });
  }

  /** A test file's duration by the input: the sum of its tests' median durations (S4). */
  fileMs(file) {
    if (!this.fileDurations) {
      this.fileDurations = new Map();
      for (const t of this.input.tests) this.fileDurations.set(t.file, (this.fileDurations.get(t.file) ?? 0) + median(t.durationsMs));
    }
    return this.fileDurations.get(file) ?? 0;
  }

  /** The loader kinds test processes of this session reported so far (hook.mjs), sorted. */
  loaders() {
    if (!this.loaderLog) return [];
    return [...eventsAfter(readText(this.loaderLog), 0).keys()].filter((kind) => LOADER_KINDS.includes(kind)).sort(cmp);
  }

  /**
   * The module-hook bug this Node has, when this session could run into it; else null. With a bug present, any
   * loader, preload or extension entry in play counts: a test can catch the bug's failure and fall back (the code
   * never surfaces), so error codes cannot be relied on, and such Node releases are below the supported minimum.
   * An unmutated run failing with a bug's code (`codes`) counts too. Probed only when there is something to check,
   * so plain projects never pay for it.
   */
  hookBug(codes = new Set()) {
    if (!this.proofs) return null;
    const kinds = this.loaders();
    const coded = [...codes].filter((code) => Object.hasOwn(BUG_CODES, code));
    if (!kinds.length && !coded.length) return null;
    const bugs = hookBugs(join(this.tmp, 'probe'));
    if (kinds.length) return bugs.asyncCjs ? 'asyncCjs' : bugs.unknownExtension ? 'unknownExtension' : null;
    return coded.map((code) => BUG_CODES[code]).find((bug) => bugs[bug]) ?? null;
  }

  /** Fault testing refused: this Node's module-hook bug makes tests fail only under Cupel's hooks. */
  loaderRefusal(bug, file) {
    const what = bug === 'asyncCjs' ? 'CommonJS imports while sync and async module hooks are both registered (nodejs/node#59929; fixed in 22.22.3, 24.11.1, 25.1.0)'
      : 'require() of a file extension only a loader handles while a sync module hook is registered';
    const kinds = this.loaders();
    return new EnvironmentError(`Node ${process.versions.node} breaks ${what}, and these tests run ${kinds.length ? `with a loader or preload in play (${kinds.join(', ')})` : 'into it'} under Cupel's hooks${file ? ` (the unmutated run of ${file} failed)` : ''}: a test could fail only because of the hooks, even inside a try/catch, and its faults would look unnoticed, so fault testing is refused; use a Node release without the bug (22.23 or later, or 26)`);
  }

  /** Runs one file unmutated once (deduplicated across concurrent workers). */
  async _runBaselineFile(file) {
    const started = performance.now();
    try {
      let r;
      for (let attempt = 0; attempt < 2; attempt++) {
        r = await this.run({ root: this.runRoot, file, env: this.env, tmp: this.tmp, timeoutMs: BASELINE_TIMEOUT_MS, stopAt: this.deadline });
        if (r.cut || !this.baselineBroken(r, file)) break;
      }
      if (r.cut) return; // out of time: mutants that need this file are not run
      if (this.baselineBroken(r, file)) {
        // Node 22 before 22.23 breaks module loading under Cupel's sync hook together with a project loader (CommonJS
        // imports beside async hooks, require() of extensions only a loader knows): every run fails, mutated or not.
        const codes = new Set([...r.results.map((x) => x.code), ...(r.stderr.match(/ERR_[A-Z_]+/g) ?? [])]);
        const bug = this.hookBug(codes);
        if (bug) throw this.loaderRefusal(bug, file);
        throw new EnvironmentError(`the unmutated run of ${file} did not complete (exit ${r.code}${r.signal ? `, ${r.signal}` : ''}${r.timedOut ? ', timed out' : ''}, ${r.results.length} tests reported): ${stderrSummary(r.stderr) || failureSummary(r.results) || 'the test run printed no error'}`);
      }
      const baselineCodes = new Set();
      for (const x of r.results) if (x.s === 'fail' && x.code) baselineCodes.add(x.code);
      const failing = new Set(r.results.filter((x) => x.s === 'fail').map((x) => (x.suite ? `suite:${x.t}` : x.t)));
      if (failing.size) this.log(`mutate: ${file} fails unmutated (${[...failing].join(', ')}); those failures are not kills`);
      this.baselines.set(file, { wallMs: r.wallMs, code: r.code, failing, count: r.results.filter((x) => !x.suite).length });
      // With this Node's module-hook bug in play, a test can fail only under Cupel's hooks, inside its body, in baselines
      // and mutant runs alike: its faults would look unnoticed. Refuse before anything is scored.
      const bug = this.hookBug(baselineCodes);
      if (bug) throw this.loaderRefusal(bug);
      // Keep the fastest clean file as the known-good probe.
      if (failing.size === 0) {
        if (!this.probeFile || r.wallMs < this.baselines.get(this.probeFile).wallMs ||
            (r.wallMs === this.baselines.get(this.probeFile).wallMs && cmp(file, this.probeFile) < 0)) {
          this.probeFile = file;
        }
      }
    } finally {
      this.baselineElapsedMs += performance.now() - started;
    }
  }

  /** Ensures baselines for `files` have completed, deduplicating concurrent requests per file. */
  async ensureBaselines(files) {
    const todo = [...new Set(files)].filter((f) => !this.baselines.has(f)).sort(cmp);
    if (!todo.length) return;
    const wait = [];
    for (const file of todo) {
      let p = this.baselinePromises.get(file);
      if (!p) {
        p = this._runBaselineFile(file);
        this.baselinePromises.set(file, p);
      }
      wait.push(p);
    }
    await Promise.all(wait);
  }

  /** Runs each file once unmutated: its time sets the timeout, and a crash means the environment is broken. */
  async baseline(files) {
    const todo = files.filter((f) => !this.baselines.has(f)).sort(cmp);
    if (!todo.length) return;
    await pool(todo, this.jobs, (file) => this.ensureBaselines([file]));
  }

  /** An unmutated run that crashed, timed out, reported nothing or could not load the file. */
  baselineBroken(r, file) {
    if (r.timedOut || r.signal || r.results.length === 0) return true;
    if (r.results.some((x) => x.s === 'fail' && isFileFailure(file, x) && !this.tests.has(`${file}::${x.t}`))) return true;
    return r.code !== 0 && !r.results.some((x) => x.s === 'fail');
  }

  /**
   * S3's lesson: before trusting an `error`, check a known-good file still passes unmutated. Returns true when it
   * does, false when the time budget ended first, and throws EnvironmentError when it fails.
   */
  async knownGood() {
    if (!this.probeFile) return true;
    const base = this.baselines.get(this.probeFile);
    const r = await this.run({ root: this.runRoot, file: this.probeFile, env: this.env, tmp: this.tmp, timeoutMs: Math.max(TIMEOUT_FACTOR * RECHECK_FACTOR * base.wallMs, 60000), stopAt: this.deadline });
    if (r.cut) return false;
    const failing = r.results.filter((x) => x.s === 'fail').length;
    if (this.baselineBroken(r, this.probeFile) || r.code !== base.code || failing !== base.failing.size) {
      throw new EnvironmentError(`the known-good file ${this.probeFile} no longer passes unmutated (exit ${r.code}); the environment changed during the run`);
    }
    return true;
  }

  url(source) {
    if (!this.urls.has(source)) this.urls.set(source, pathToFileURL(realpathSync(join(this.root, source))).href);
    return this.urls.get(source);
  }

  /** Writes the hook's spec for a mutant (in the temporary directory, never in the project). */
  spec(m, text) {
    if (this.scratch) {
      // Write the mutant into the copy; restore the original right after its runs.
      const target = join(this.runRoot, m.source);
      const original = readFileSync(target, 'utf8');
      const seen = join(this.tmp, `seen-${++this.specs}`);
      writeFileSync(target, text);
      writeFileSync(seen, '');
      return { path: null, sourcePath: null, seen, restore: () => writeFileSync(target, original) };
    }
    const k = ++this.specs;
    const path = join(this.tmp, `mutant-${k}.json`);
    const sourcePath = join(this.tmp, `source-${k}`);
    const seen = join(this.tmp, `seen-${k}`);
    let proof = null;
    if (this.proofs && (JSX_SOURCE.test(m.source) || this.loaders().length)) {
      if (this.ts === undefined) { try { this.ts = projectTypeScript(this.root); } catch { this.ts = null; } }
      if (JSX_SOURCE.test(m.source) && !this.ts) throw new EnvironmentError('typescript is not resolvable from the project root, and JSX faults need it');
      const mark = `cupel-ran-${basename(this.tmp).replace(/[^A-Za-z0-9]/g, '')}-${k}`;
      const ran = join(this.tmp, `ran-${k}`);
      const marked = markedSource(this.ts, m.source, text, { mark, ranPath: ran });
      // Without a safe place for the proof the fault is served unmarked; the hook then refuses it under a loader.
      if (marked !== null) { proof = { mark, ran }; text = marked; }
    }
    if (!(this.runner instanceof JestMutantRunner)) writeFileSync(sourcePath, text);
    writeFileSync(path, JSON.stringify({ url: this.url(m.source), ...(this.runner instanceof JestMutantRunner ? {} : { sourcePath }), seen, ...(proof ? { mark: proof.mark } : {}) }));
    const spec = { path, sourcePath: this.runner instanceof JestMutantRunner ? null : sourcePath, seen, ...(proof ?? {}) };
    this.runner?.spec(spec, text);
    return spec;
  }

  /** The input's test ids for a failing reporter line of `file`. */
  killersOf(file, line, base) {
    const passed = (this.passedByFile.get(file) ?? []).filter((t) => !base.failing.has(t.name));
    if (line.suite) return passed.filter((t) => t.name.startsWith(`${line.t} > `)).map((t) => t.id);
    const id = `${file}::${line.t}`;
    if (this.tests.has(id)) return passed.some((t) => t.id === id) ? [id] : [];
    if (isFileFailure(file, line)) return passed.map((t) => t.id);
    return [];
  }

  /** Classifies one run of a file: killed, timeout, crash or survived, with the killing test ids. */
  classify(file, r, base, covering) {
    // Failures that never count: tests that fail unmutated here, and tests the input does not list as passed (A1:
    // a failing or flaky test's results are not trusted).
    const untrusted = (x) => {
      if (base.failing.has(x.suite ? `suite:${x.t}` : x.t)) return true;
      const t = x.suite ? null : this.tests.get(`${file}::${x.t}`);
      return t !== undefined && t !== null && t.status !== 'passed';
    };
    const allFails = r.results.filter((x) => x.s === 'fail');
    const fails = allFails.filter((x) => !untrusted(x));
    const ignored = allFails.length - fails.length;
    const killers = new Set(fails.flatMap((x) => this.killersOf(file, x, base)));
    // A kill is a failure credited to a test the input lists as passed (K5). A failure no input test accounts for
    // (a test the input does not know, or a renamed one) is not a kill: the run counts as a crash, is re-run once,
    // then ends as error.
    const credited = killers.size > 0;
    if (fails.length && !credited) this.log(`mutate: ${file}: failures no input test accounts for: ${fails.map((x) => x.t).join(', ')}`);
    if (r.timedOut) {
      const open = [...r.started];
      for (const e of r.ended) {
        const k = open.indexOf(e);
        if (k >= 0) open.splice(k, 1);
      }
      let hung = sortedUnique(open).map((name) => `${file}::${name}`).filter((id) => this.tests.has(id));
      if (hung.length === 0) hung = covering.filter((t) => t.file === file).map((t) => t.id);
      if (hung.length === 0) hung = (this.passedByFile.get(file) ?? []).map((t) => t.id);
      for (const id of hung) killers.add(id);
      // A test that reported a failure before the time ran out is a kill in its own right (K5).
      return { kind: credited && fails.length ? 'killed' : 'timeout', killers };
    }
    if (credited) return { kind: 'killed', killers };
    if (fails.length) return { kind: 'crash', killers };
    const tested = r.results.filter((x) => !x.suite).length;
    // Exit 1 is what node:test gives for an ignored failure; any other change of exit code is a crash.
    const codeOk = r.code === base.code || (ignored > 0 && r.code === 1);
    if (r.signal || !codeOk || tested < base.count) return { kind: 'crash', killers };
    return { kind: 'survived', killers };
  }

  /** One file with one mutant: a timeout is re-run once with a longer limit, a crash is re-run once, then `error`. */
  async runFile(m, spec, file, covering) {
    const deadline = this.deadline;
    // The input says the test process itself ran the file (in-process coverage: a test outside the re-checked units,
    // whose lines may come from children, or this file's setup): then that process must run the fault, so a test
    // process that evaluates the file some other way (vm, eval of the file's text) cannot borrow a child's proof.
    const rechecked = new Set(this.input.coverage?.rechecked ?? []);
    const setupLines = this.model.setup.get(file)?.[m.source];
    const inProcess = covering.some((t) => t.file === file && !rechecked.has(unitOf(t))) ||
      (setupLines !== undefined && hasLine(parseLines(setupLines), m.line));
    const CUT = { kind: 'cut', killers: new Set() };
    const base = this.baselines.get(file);
    const limit = Math.max(TIMEOUT_FACTOR * base.wallMs, this.timeoutFloorMs);
    const go = async (timeoutMs) => {
      const before = this.proofs ? { seen: readText(spec.seen).length, ran: spec.ran ? readText(spec.ran).length : 0 } : null;
      const r = await this.run({ root: this.runRoot, file, env: this.env, tmp: this.tmp,
        mutantSpec: spec.path, timeoutMs, stopAt: deadline, source: m.source });
      if (r.cut) return CUT;
      const out = this.classify(file, r, base, covering);
      if (before) {
        // What ran must be the fault (hook.mjs, jsx-mark.mjs), or nothing this run did counts. A timeout or crash is
        // re-run first (a run killed between loading and running the module proves nothing); the run that decides the
        // result must carry the proof. Every fault: no process reported that it could not serve it (U) or that a
        // loader compiled the file itself (B). A marked fault also: it ran in this run (in the test process or a
        // child it started, K11; the test process itself when the input says it ran the file), and every process
        // that loaded it ran it (a module imported and also required loads twice but runs once, so a load is matched
        // per process, not per call).
        const events = eventsAfter(readText(spec.seen), before.seen);
        out.unproven = events.has('U') || events.has('B');
        if (spec.mark && !out.unproven) {
          const ran = eventsAfter(readText(spec.ran), before.ran).get(spec.mark) ?? new Map();
          out.unproven = !ran.size || [...(events.get('L') ?? new Map()).keys()].some((pid) => !ran.get(pid)) ||
            (inProcess && !ran.get(String(r.pid)));
        }
      }
      return out;
    };
    let out = await go(limit);
    if (out.kind === 'cut' || ((out.kind === 'timeout' || out.kind === 'crash') && performance.now() > deadline)) return CUT;
    if (out.kind === 'timeout') {
      // A timeout may be the machine, not the mutant: time the file unmutated now, under the current load, and give
      // the mutant 3x the larger of the two limits before calling it a timeout.
      const fresh = await this.run({ root: this.runRoot, file, env: this.env, tmp: this.tmp, timeoutMs: BASELINE_TIMEOUT_MS, stopAt: deadline });
      if (fresh.cut) return CUT;
      if (this.baselineBroken(fresh, file)) return (await this.knownGood()) ? { kind: 'error', killers: new Set() } : CUT;
      out = await go(RECHECK_FACTOR * Math.max(limit, TIMEOUT_FACTOR * fresh.wallMs));
      if (out.kind === 'cut') return CUT;
    }
    if (out.kind === 'crash') out = await go(limit);
    if (out.kind === 'cut') return CUT;
    if (out.unproven) return { kind: 'unproven', killers: new Set(), ended: out.kind };
    if (out.kind === 'crash') return (await this.knownGood()) ? { kind: 'error', killers: new Set() } : CUT;
    return out;
  }

  /**
   * The kill check of one mutant: its selected files, once each, stopping after 2 killing files unless a targeted
   * unit covers the mutant (then every file runs, so its kill data is exact). Returns null when the deadline cut it.
   */
  async killCheck(m, text) {
    const started = performance.now();
    const out = await this.killCheckRuns(m, text);
    if (out && this.timings && out.status !== 'no-coverage') out.durationMs = Math.round(performance.now() - started);
    return out;
  }

  async killCheckRuns(m, text) {
    const sel = this.select(m);
    if (sel.counts.size === 0) return { status: 'no-coverage', killedBy: [] };
    if ([...sel.counts.keys()].some((f) => !this.baselines.has(f))) return null; // the budget ended before its baseline
    const spec = this.spec(m, text);
    try {
      const outcomes = [];
      let killing = 0;
      for (const file of this.order(m, sel.counts)) {
        if (!sel.needsFull && killing >= (this.firstCatch ? 1 : STOP_AFTER_FILES)) break;
        if (performance.now() > this.deadline) return null;
        const out = await this.runFile(m, spec, file, sel.tests);
        if (out.kind === 'cut') return null;
        outcomes.push(out);
        if (out.kind === 'unproven') break;
        if (out.kind === 'killed' || out.kind === 'timeout') killing++;
      }
      const kinds = new Set(outcomes.map((o) => o.kind));
      const loaded = existsSync(spec.seen);
      if (kinds.has('unproven')) {
        const ended = outcomes.find((o) => o.kind === 'unproven').ended;
        this.log(`mutate: ${m.id} was loaded but never shown to run: the project's loader did not run the served fault, or a test process ran the file without it (the run ended as ${ended}); reported as error`);
        return { status: 'error', killedBy: [] };
      }
      const status = !loaded ? 'error' : kinds.has('killed') ? 'killed' : kinds.has('timeout') ? 'timeout' : kinds.has('error') ? 'error' : 'survived';
      if (!loaded) this.log(`mutate: ${m.id} was never loaded by its tests; reported as error`);
      // Coverage showed these tests run each fault's file, so a fault never loaded is a setup failure, not a result.
      // When it keeps happening across files and no fault has loaded at all, stop with that (issue 18).
      if (outcomes.length) {
        if (loaded) this.loadedFaults = (this.loadedFaults ?? 0) + 1;
        else (this.unloadedSources ??= new Map()).set(m.source, (this.unloadedSources.get(m.source) ?? 0) + 1);
        const unloaded = [...(this.unloadedSources?.values() ?? [])].reduce((a, b) => a + b, 0);
        if (!this.loadedFaults && unloaded >= 5 && this.unloadedSources.size >= 2) {
          throw new EnvironmentError(`none of the first ${unloaded} faults (in ${this.unloadedSources.size} files) was loaded by the tests that run its file: the test runner did not take Cupel's served sources (a module cache or a custom loader in the project's configuration may serve the original instead)`);
        }
      }
      const killedBy = status === 'error' ? [] : sortedUnique(outcomes.filter((o) => o.kind === 'killed' || o.kind === 'timeout').flatMap((o) => [...o.killers]));
      return { status, killedBy };
    } finally {
      spec.restore?.();
      if (spec.path) rmSync(spec.path, { force: true });
      if (spec.sourcePath) rmSync(spec.sourcePath, { force: true });
      rmSync(spec.seen, { force: true });
      if (spec.ran) rmSync(spec.ran, { force: true });
    }
  }
}

const entry = (m, r) => {
  if (r.row) return { ...r.row };
  const out = { id: m.id, source: m.source, line: m.line, operator: m.operator, status: r.status };
  if (m.description) out.description = m.description;
  if (r.killedBy.length) out.killedBy = r.killedBy;
  if (r.durationMs !== undefined) out.durationMs = r.durationMs;
  return out;
};

/** Whether every eligible mutant on a unit's own lines ended with a usable result. */
function targetedUnits({ own, eligible, results, skipped }) {
  const out = [];
  for (const [uid, lines] of own) {
    if ([...lines.keys()].some((s) => skipped.has(s))) continue;
    const mine = eligible.filter((m) => lines.has(m.source) && hasLine(lines.get(m.source), m.line));
    if (mine.every((m) => results.has(m.id) && results.get(m.id).status !== 'error')) out.push(uid);
  }
  return out.sort(cmp);
}

function seededOrder(items, seed) {
  const out = [...items];
  const rand = prng(seed);
  for (let k = out.length - 1; k > 0; k--) {
    const j = Math.floor(rand() * (k + 1));
    [out[k], out[j]] = [out[j], out[k]];
  }
  return out;
}

/**
 * When targeted sites exceed the cap, take whole units, smallest first (then by unit id), so as many units as
 * possible have every own-line mutant run (D5 needs complete evidence per unit). Sites shared by units count once.
 */
export function wholeUnits(sites, own, cap) {
  const perUnit = [...own.entries()]
    .map(([uid, lines]) => ({ uid, sites: sites.filter((m) => lines.has(m.source) && hasLine(lines.get(m.source), m.line)) }))
    .filter((u) => u.sites.length > 0)
    .sort((a, b) => a.sites.length - b.sites.length || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  const chosen = new Set();
  for (const u of perUnit) {
    const extra = u.sites.filter((m) => !chosen.has(m));
    if (chosen.size + extra.length > cap) continue;
    for (const m of extra) chosen.add(m);
  }
  return sites.filter((m) => chosen.has(m));
}

/**
 * Slices for CI (`cupel mutate --plan`, `--shard`): the faults a run with no time limit would choose,
 * decided before anything runs, so every machine agrees. With `scope.plan` it returns
 * { plan: [{ id, source, line, kind: 'run' | 'reused' | 'no-coverage', estimateMs }], sampled, seed };
 * with `scope.only` (ids) it runs just those of the chosen faults, and a unit is targeted when its
 * faults in this slice all have results (the other slices answer for theirs).
 */
async function planOrSlice({ scope, ordered, candidates, maxMutants, seed, skipped, facts, root, metrics, diagnostics, log, session, reuse, reusable, own, deadline, validitySession, typecheckFilter }) {
  if (scope.functions) throw new TypeError('plans and slices are not available for function-scope mutation');
  const chosen = [];
  const invalid = new Set();
  for (let k = 0; k < ordered.length && chosen.length < maxMutants;) {
    const batch = ordered.slice(k, k + 64);
    k += batch.length;
    const texts = new Map();
    const built = [];
    for (const m of batch) {
      if (skipped.has(m.source) || reusable(m)) continue;
      try {
        if (!texts.has(m.source)) texts.set(m.source, facts.assertFresh(m.source));
        built.push({ m, text: applyMutant(texts.get(m.source), m) });
      } catch (error) { skipped.add(m.source); skipFile(diagnostics, log, 'mutate', m.source, error); }
    }
    const validity = built.length ? await candidateValidity(root, built, metrics, validitySession) : { errors: [] };
    const textOf = new Map();
    for (let i = 0; i < built.length; i++) {
      const { m, text } = built[i];
      if (validity.errors[i] !== null) { invalid.add(m.id); continue; }
      if (typecheckFilter?.enabled && isTypeScriptSource(m.source)) {
        const tc = await typecheckFilter.checkMutant(m.source, text);
        if (!tc.valid) { invalid.add(m.id); continue; }
      }
      textOf.set(m.id, text);
    }
    for (const m of batch) {
      if (chosen.length >= maxMutants) break;
      if (skipped.has(m.source)) continue;
      if (reusable(m)) chosen.push({ m, reused: true });
      else if (textOf.has(m.id)) chosen.push({ m, text: textOf.get(m.id) });
    }
  }
  const picked = new Set(chosen.map(({ m }) => m.id));
  const sampled = candidates.some((m) => !picked.has(m.id) && !invalid.has(m.id));
  if (scope.plan) {
    const history = scope.history ?? {};
    const plan = chosen.map(({ m, reused }) => {
      const sel = session.select(m);
      const kind = reused ? 'reused' : sel.counts.size === 0 ? 'no-coverage' : 'run';
      // Estimate: the measured time of this fault last time, or its test files' durations plus a process start each.
      const estimateMs = kind !== 'run' ? 0 : Math.round(history[m.id] ?? [...sel.counts.keys()].reduce((n, f) => n + session.fileMs(f) + 300, 0));
      return { id: m.id, source: m.source, line: m.line, kind, estimateMs };
    });
    return { plan, sampled, seed };
  }
  const only = new Set(scope.only);
  const mine = chosen.filter(({ m }) => only.has(m.id));
  const byId = new Map();
  for (const { m, reused } of mine) if (reused) byId.set(m.id, { status: reuse[m.id].status, killedBy: reuse[m.id].killedBy ?? [], row: reuse[m.id] });
  const toRun = mine.filter(({ reused }) => !reused);
  const files = new Set();
  for (const { m } of toRun) for (const f of session.select(m).counts.keys()) files.add(f);
  await session.baseline([...files]);
  facts.assertAllFresh();
  const results = await pool(toRun, session.jobs, async ({ m, text }) => (performance.now() > deadline ? null : session.killCheck(m, text)));
  facts.assertAllFresh();
  toRun.forEach(({ m }, k) => { if (results[k]) byId.set(m.id, results[k]); });
  log(`mutate: slice of ${mine.length} of ${chosen.length} chosen faults; ${toRun.length} run, ${mine.length - toRun.length} reused`);
  const mutants = candidates.filter((m) => byId.has(m.id)).map((m) => entry(m, byId.get(m.id)));
  // As in a whole run: faults left out by the cap are missing evidence; chosen faults in other slices are theirs.
  const settled = new Map(byId);
  for (const { m } of chosen) if (!only.has(m.id)) settled.set(m.id, { status: 'elsewhere', killedBy: [] });
  const targeted = targetedUnits({ own, eligible: candidates.filter((m) => !invalid.has(m.id)), results: settled, skipped });
  return { mutants, targeted, seed, sampled };
}

/**
 * Mutation testing of the scope's lines. Returns `input.mutation`: { mutants, targeted, seed, sampled }.
 * Throws EnvironmentError when the unmutated tests do not run cleanly.
 */
export async function mutateNode({ root, config = {}, input, scope = {}, log = noop, jobs, timeoutFloorMs, metrics, collectorKind, diagnostics = [], scratch = false, env = process.env }) {
  const started = performance.now();
  const cfg = effectiveConfig(config ?? {}, CONFIG_SCHEMA);
  const { maxMutants, maxSeconds, seed } = cfg.mutation;
  const deadline = started + maxSeconds * 1000;
  const model = mutationModel(input, cfg, scope?.targeted ?? []);
  const { lines, own } = scopeLines({ input, cfg, model, scope, scratch });
  if (scratch && !lines.size) return null;
  if (metrics) Object.assign(metrics, { sourceReads: 0, sourceBytesHashed: 0,
    sourceChecks: 0, factSources: 0, factBytes: 0, factHits: 0,
    lexScans: 0, bracketScans: 0, typescriptScans: 0,
    validityCalls: 0, validityItems: 0, typecheckCalls: 0, typecheckInvalid: 0 });
  const facts = new SourceFacts(root, input, metrics);
  const validitySession = new ValiditySession();
  try {
  const { candidates, skipped, stats } = await enumerateSites({ root, lines, log,
    diagnostics, functions: !!scope.functions, facts, metrics, validitySession });
  if (metrics) Object.assign(metrics, { generated: stats.generated, sites: candidates.length,
    textBuilds: 0, valid: 0, invalid: 0, run: 0 });

  // Sampling: mutants on targeted units' own lines first, so those units can be complete; the rest fill the cap.
  const onTargeted = (m) => [...own.values()].some((o) => o.has(m.source) && hasLine(o.get(m.source), m.line));
  const first = candidates.filter(onTargeted);
  const rest = candidates.filter((m) => !onTargeted(m));
  const primaryByFunction = new Map(candidates.filter((m) => m.variant === 0).map((m) => [m.functionKey, m.id]));
  let ordered = candidates;
  if (scope.functions) {
    const primary = candidates.filter((m) => m.variant === 0);
    const secondary = candidates.filter((m) => m.variant === 1);
    const targeted = primary.filter(onTargeted);
    const other = primary.filter((m) => !onTargeted(m));
    if (primary.length > maxMutants) {
      const preferred = targeted.length >= maxMutants ? wholeUnits(targeted, own, maxMutants) :
        [...targeted, ...sample(other, maxMutants - targeted.length, seed)];
      const chosen = new Set(preferred);
      ordered = [...preferred, ...seededOrder(targeted.filter((m) => !chosen.has(m)), seed),
        ...seededOrder(other.filter((m) => !chosen.has(m)), seed), ...secondary];
    } else ordered = [...primary, ...secondary];
  } else if (candidates.length > maxMutants) {
    // Stratified per-file & per-fault-class sampling with optional local git churn priority.
    // Targeted units' own lines still go first; remaining candidates follow deterministic stratified order
    // so invalid-site replacements preserve per-file and per-fault-class diversity.
    if (first.length >= maxMutants) {
      const preferred = wholeUnits(first, own, maxMutants);
      const chosen = new Set(preferred);
      ordered = [
        ...candidates.filter((m) => chosen.has(m)),
        ...stratifiedOrder(first.filter((m) => !chosen.has(m)), { seed, churn: scope.churn }),
        ...stratifiedOrder(rest, { seed, churn: scope.churn }),
      ];
    } else {
      ordered = [...first, ...stratifiedOrder(rest, { seed, churn: scope.churn })];
    }
  } else if (scope.churn && Object.keys(scope.churn).length) {
    // Even within maxMutants, order by churn + diversity so high-churn files finish first if maxSeconds triggers.
    ordered = [...first, ...stratifiedOrder(rest, { seed, churn: scope.churn })];
  }

  const session = new Session({ root, input, cfg, model, targetedUnits: new Set(own.keys()),
    jobs: scratch ? 1 : jobs, timeoutFloorMs, log, collectorKind, sourceFacts: facts, scratch });
  session.deadline = deadline;
  session.timings = !!scope.timings;
  session.catchers = scope.catchers ?? {};
  // Guard's head only needs whether each fault was caught: stop at the first catching file (mutation.catches 'first').
  session.firstCatch = !!scope.firstCatch;
  const reuse = scope.reuse && Object.keys(scope.reuse).length ? scope.reuse : null;
  let reusedCount = 0;
  const reusable = (m) => !!reuse && !skipped.has(m.source) && Object.hasOwn(reuse, m.id) && !session.select(m).needsFull;
  const typecheckMode = resolveTypecheckMode(cfg);
  const hasFreshTsCandidate = typecheckMode !== 'off' && candidates.some((m) => isTypeScriptSource(m.source) && !reusable(m));
  const typecheckFilter = hasFreshTsCandidate
    ? new TypecheckFilter({
      root,
      mode: typecheckMode,
      tmpDir: session.tmp,
      timeoutMs: (cfg.mutation.typecheckTimeoutSeconds ?? 15) * 1000,
      env,
      log,
      metrics,
    })
    : null;
  try {
    if (typecheckFilter) await typecheckFilter.prepare();
    if (scope.plan || scope.only) return await planOrSlice({ scope, ordered, candidates, maxMutants, seed, skipped, facts, root,
      metrics, diagnostics, log, session, reuse, reusable, own, deadline, validitySession, typecheckFilter });
    const invalid = new Set();
    const byId = new Map();
    let claimed = 0;
    let drawnTotal = 0;
    let caughtCount = 0;
    let survivedCount = 0;
    let lastProgress = 0;
    const noteProgress = () => {
      const done = byId.size;
      if (done >= lastProgress + 25) {
        lastProgress = done - (done % 25);
        log(`mutate: ${done}/${maxMutants} (${caughtCount} caught, ${survivedCount} unnoticed${reusedCount ? `, ${reusedCount} reused` : ''})`);
      }
    };
    // Continuous work-stealing worker pool: no lockstep batch barrier, while drawing strictly in seeded order up to maxMutants.
    const runPhase = async (phaseItems) => {
      let cursor = 0;
      let failed = false;
      let claimChain = Promise.resolve();
      const claimNext = () => {
        const next = claimChain.then(async () => {
          while (!failed && cursor < phaseItems.length && claimed < maxMutants && performance.now() < deadline) {
            const m = phaseItems[cursor++];
            drawnTotal++;
            if (skipped.has(m.source)) continue;
            // K15: a mutant whose earlier result still holds is copied, not run (it was valid then, on the same text).
            if (reusable(m)) {
              const row = reuse[m.id];
              byId.set(m.id, { status: row.status, killedBy: row.killedBy ?? [], row });
              claimed++;
              reusedCount++;
              if (row.status === 'killed' || row.status === 'timeout') caughtCount++;
              else if (row.status === 'survived') survivedCount++;
              if (metrics) metrics.run = byId.size;
              noteProgress();
              continue;
            }
            let text;
            try {
              const src = facts.assertFresh(m.source);
              if (metrics) metrics.factHits++;
              text = applyMutant(src, m);
            } catch (error) {
              if (error?.name === 'SourceChangedError') throw error;
              skipped.add(m.source);
              skipFile(diagnostics, log, 'mutate', m.source, error);
              continue;
            }
            if (metrics) metrics.textBuilds++;
            const validity = await candidateValidity(root, [{ m, text }], metrics, validitySession);
            if (validity.errors[0] !== null) {
              invalid.add(m.id);
              if (metrics) metrics.invalid++;
              continue;
            }
            if (typecheckFilter?.enabled && isTypeScriptSource(m.source)) {
              const tc = await typecheckFilter.checkMutant(m.source, text);
              if (!tc.valid) {
                invalid.add(m.id);
                if (metrics) metrics.invalid++;
                continue;
              }
            }
            if (metrics) metrics.valid++;
            claimed++;
            return { m, text };
          }
          return null;
        });
        claimChain = next.catch(() => {});
        return next;
      };
      const workerCount = Math.max(1, Math.min(session.jobs, maxMutants, phaseItems.length));
      const workers = Array.from({ length: workerCount }, async () => {
        while (!failed) {
          let item;
          try { item = await claimNext(); }
          catch (error) { failed = true; throw error; }
          if (!item) break;
          try {
            const files = [...session.select(item.m).counts.keys()];
            if (files.length) await session.ensureBaselines(files);
            facts.assertAllFresh();
            const res = performance.now() > deadline ? null : await session.killCheck(item.m, item.text);
            facts.assertAllFresh();
            if (res) {
              byId.set(item.m.id, res);
              if (res.status === 'killed' || res.status === 'timeout') caughtCount++;
              else if (res.status === 'survived') survivedCount++;
              if (metrics) metrics.run = byId.size;
              noteProgress();
            }
          } catch (error) {
            failed = true;
            throw error;
          }
        }
      });
      const settled = await Promise.allSettled(workers);
      const rejected = settled.find((s) => s.status === 'rejected');
      if (rejected) throw rejected.reason;
    };

    if (scope.functions) {
      await runPhase(ordered.filter((m) => m.variant === 0));
      const secondary = ordered.filter((m) => m.variant === 1 && byId.get(primaryByFunction.get(m.functionKey))?.status === 'survived');
      if (secondary.length) await runPhase(secondary);
    } else {
      await runPhase(ordered);
    }
    facts.assertAllFresh();
    const mutants = candidates.filter((m) => byId.has(m.id)).map((m) => entry(m, byId.get(m.id)));
    const eligible = scope.functions ? candidates.filter((m) => m.variant === 0 ||
      byId.get(primaryByFunction.get(m.functionKey))?.status === 'survived') : candidates;
    const sampled = eligible.some((m) => !byId.has(m.id) && !invalid.has(m.id));
    if (sampled) log(`mutate: sampled ${mutants.length} of ${eligible.length - invalid.size} known valid sites (seed ${seed})`);
    if (performance.now() >= deadline) log(`mutate: maxSeconds (${maxSeconds}) reached; ${ordered.length - drawnTotal} sites not drawn`);
    const tcPruned = typecheckFilter?.pruned ?? 0;
    log(`mutate: ${metrics?.valid ?? byId.size} valid, ${invalid.size} invalid${tcPruned ? ` (${tcPruned} typecheck-invalid)` : ''}, ${mutants.length - reusedCount} run with ${session.jobs} processes${reusedCount ? `, ${reusedCount} reused from an earlier run` : ''}`);
    const targeted = targetedUnits({ own, eligible: eligible.filter((m) => !invalid.has(m.id)), results: byId, skipped });
    return { mutants, targeted, seed, sampled };
  } finally {
    if (process.env.CUPEL_MUTATION_TIMINGS === '1') {
      const total = Math.round(performance.now() - started);
      const baseline = Math.round(session.baselineElapsedMs);
      log(`mutate: timings total ${total}ms, baseline ${baseline}ms (${total ? Math.round(100 * baseline / total) : 0}%)`);
    }
    typecheckFilter?.close();
    session.close();
  }
  } finally {
    validitySession.close();
  }
}

export const mutateVitest = (options) => mutateNode({ ...options, collectorKind: 'vitest' });

/**
 * K7: re-runs the given survived mutants twice more and keeps `survived` only when they survive every time.
 * A detection in a re-run replaces the status and `killedBy`; a re-run that ends in `error` makes the mutant `error`
 * and drops the targeted units whose own lines hold it. Mutants not `survived` are left as they are.
 */
export async function confirmSurvivors({ root, input, mutation, ids, config = {}, log = noop,
  jobs, timeoutFloorMs, collectorKind, metrics }) {
  const cfg = effectiveConfig(config ?? {}, CONFIG_SCHEMA);
  const model = mutationModel(input, cfg, mutation.targeted ?? []);
  const index = new Map(mutation.mutants.map((m, k) => [m.id, k]));
  for (const id of ids) if (!index.has(id)) throw new TypeError(`confirmSurvivors: ${JSON.stringify(id)} is not in mutation.mutants`);
  const todo = sortedUnique(ids).filter((id) => mutation.mutants[index.get(id)].status === 'survived');
  const out = { ...mutation, mutants: mutation.mutants.map((m) => ({ ...m })) };
  if (todo.length === 0) return out;

  // Confirmation is a new request: read current source bytes and regenerate ids.
  if (metrics) Object.assign(metrics, { sourceReads: 0, sourceBytesHashed: 0,
    sourceChecks: 0, factSources: 0, factBytes: 0, factHits: 0,
    lexScans: 0, bracketScans: 0, typescriptScans: 0 });
  const facts = new SourceFacts(root, input, metrics);
  const generated = new Map();
  const mutants = todo.map((id) => {
    const source = mutation.mutants[index.get(id)].source;
    if (!generated.has(source)) {
      const initial = facts.readInitial(source);
      generated.set(source, new Map(sourceMutants(root, source, initial.text,
        undefined, false, metrics).map((m) => [m.id, m])));
      facts.retain(source, initial);
    }
    const m = generated.get(source).get(id);
    if (!m) throw new Error(`confirmSurvivors: ${id} cannot be regenerated; ${source} changed since the mutation run`);
    return m;
  });

  const targetedIds = new Set(mutation.targeted ?? []);
  const session = new Session({ root, input, cfg, model, targetedUnits: targetedIds,
    jobs, timeoutFloorMs, log, collectorKind, sourceFacts: facts });
  try {
    const files = new Set();
    for (const m of mutants) for (const f of session.select(m).counts.keys()) files.add(f);
    await session.baseline([...files]);
    facts.assertAllFresh();
    const results = await pool(mutants, session.jobs, async (m) => {
      let last = { status: 'survived', killedBy: [] };
      for (let rep = 0; rep < 2; rep++) {
        const text = facts.assertFresh(m.source);
        if (metrics) metrics.factHits++;
        last = await session.killCheck(m, applyMutant(text, m));
        facts.assertFresh(m.source);
        if (last.status !== 'survived') break;
      }
      return last;
    });
    facts.assertAllFresh();
    const errored = [];
    mutants.forEach((m, k) => {
      const r = results[k];
      if (r.status === 'survived') return;
      log(`mutate: ${m.id} did not survive a re-run: ${r.status}`);
      const prev = out.mutants[index.get(m.id)];
      out.mutants[index.get(m.id)] = entry({ ...m, description: prev.description }, r);
      if (r.status === 'error') errored.push(m);
    });
    if (out.targeted && errored.length) {
      out.targeted = out.targeted.filter((uid) => {
        const own = model.unitById.get(uid)?.own;
        return !own || !errored.some((m) => own.has(m.source) && hasLine(own.get(m.source), m.line));
      });
    }
    return out;
  } finally {
    session.close();
  }
}
