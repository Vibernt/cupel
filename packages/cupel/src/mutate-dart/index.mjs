// Dart and Flutter fault testing (plans/DART.md, bounded preview).
//
// Faults are typed by Cupel's helper on the resolved program and rendered into a scratch copy, never the project.
// One switched build holds every fault behind a constant switch (`__cupel_f.on(N)`); the helper's resolved analysis
// checks it first, and a fault whose text does not type-check is compile-invalid; a source with an error no fault
// explains gives each of its faults their own build. Each test file's baseline runs once, with every switch off, when
// a fault first needs it; a test that fails there credits no catch.
// A fault runs only the passed tests whose coverage holds its line (setup lines: every test of that file), file by
// file, catch history first, and stops after two catching files (one for a first-catch guard head). A kill needs a
// reported failure of a test that passed unmutated (K5); survivors run twice more (K7).
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { effectiveConfig } from '../engine/config.mjs';
import { schemaDiagnostics, integrityDiagnostics, unitOf } from '../engine/integrity.mjs';
import { isCriticalSource } from '../engine/model.mjs';
import { anyGlobMatches } from '../engine/match.mjs';
import { lines as parseLines } from '../engine/lines.mjs';
import { cmp } from '../engine/order.mjs';
import { mutationModel } from '../mutate/model.mjs';
import { inspectPackage } from '../collect/dart/index.mjs';
import { parseEvents, runTests, testArgs } from '../collect/dart/run.mjs';
import { makeScratch, removeScratch } from '../collect/dart/scratch.mjs';
import { DartError, runHelper } from '../collect/dart/toolchain.mjs';
import { describe, faultImport, faultLibrary, render, siteId } from './render.mjs';

const SCHEMA = JSON.parse(readFileSync(new URL('../../schemas/config.schema.json', import.meta.url), 'utf8'));
const INPUT_SCHEMA = JSON.parse(readFileSync(new URL('../../schemas/input.schema.json', import.meta.url), 'utf8'));
const noop = () => {};
const expand = (ranges) => ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
const lineIn = (ranges, line) => ranges.some(([a, b]) => line >= a && line <= b);

function validate(input, config) {
  const problems = schemaDiagnostics(INPUT_SCHEMA, input, 'invalid-input', null);
  if (!problems.length) problems.push(...integrityDiagnostics(input));
  if (problems.length) throw new DartError(`Dart mutation input is invalid: ${problems[0].message}`);
  const { words: _w, ...declared } = config;
  const bad = schemaDiagnostics(SCHEMA, declared, 'invalid-config', null);
  if (bad.length) throw new DartError(`Dart mutation config is invalid: ${bad[0].message}`);
}

/** The lines faults are wanted on, and each targeted unit's own lines (as for Go). */
function scopeDart(input, cfg, scope) {
  if (scope.functions) throw new DartError('Dart function/body mutation scope is not implemented');
  const model = mutationModel(input, cfg, scope.targeted ?? []);
  const wanted = new Map();
  const add = (source, ranges) => {
    if (!model.sources.has(source) || input.sources[source].unmeasured !== undefined) return;
    const coverable = new Set(expand(model.sources.get(source).coverable));
    const target = wanted.get(source) ?? new Set();
    for (const line of expand(ranges)) if (coverable.has(line)) target.add(line);
    wanted.set(source, target);
  };
  if (scope.critical) for (const [source, row] of model.sources) if (isCriticalSource(source, cfg)) add(source, row.coverable);
  for (const [source, value] of Object.entries(scope.changed ?? {})) {
    if (!model.sources.has(source)) continue;
    const ranges = Array.isArray(value) ? value.map((n) => [n, n]) : parseLines(String(value ?? ''));
    add(source, ranges.length ? ranges : model.sources.get(source).coverable);
  }
  const own = new Map();
  for (const uid of scope.targeted ?? []) {
    const unit = model.unitById.get(uid);
    if (!unit) throw new DartError(`targeted Dart unit is absent from input: ${uid}`);
    own.set(uid, unit.own);
    for (const [source, ranges] of unit.own) add(source, ranges);
  }
  const include = cfg.scope?.include ?? ['**'];
  const exclude = cfg.scope?.exclude ?? [];
  for (const source of [...wanted.keys()]) if (!anyGlobMatches(include, source) || anyGlobMatches(exclude, source) || !wanted.get(source).size) wanted.delete(source);
  return { wanted, own };
}

/** Passed tests whose coverage holds (source, line), grouped by test file; setup lines select the whole file. */
function coveringTests(input, source, line) {
  const passed = input.tests.filter((t) => t.status === 'passed');
  const byFile = new Map();
  const add = (t) => { if (!byFile.has(t.file)) byFile.set(t.file, new Set()); byFile.get(t.file).add(t); };
  for (const t of passed) {
    const lines = input.coverage.byTest?.[t.id]?.[source];
    if (lines && lineIn(parseLines(lines), line)) add(t);
    const setup = input.coverage.setup?.[t.file]?.[source];
    if (setup && lineIn(parseLines(setup), line)) add(t);
  }
  return byFile;
}

/** Fault-test session: one scratch copy, its fault switch, and the measured baseline per test file. */
class DartSession {
  constructor(root, input, cfg, scope, log, deadline) {
    this.root = realpathSync(root); this.input = input; this.cfg = cfg; this.scope = scope; this.log = log; this.deadline = deadline;
    this.info = inspectPackage(root, { tests: cfg.runners?.dart?.tests });
    this.tc = this.info.tc;
    this.scratch = makeScratch(root, { flutter: this.tc.flutter });
    this.copies = [this.scratch]; // Flutter workers each get one: flutter test writes build files into the project
    this.baseline = new Map(); // file -> Promise<{ ms, failing: Set(full names) }>
    this.needed = new Map(); // file -> Set(input tests) the chosen faults may run
    this.individual = new Set(); // sources whose faults each get their own build
    this.switched = new Map(); // source -> switched text
    this.mode = 'switched';
    this.stats = { runs: 0, ms: 0 };
  }
  remaining() { return this.deadline - performance.now(); }
  close() { for (const dir of this.copies) removeScratch(dir); }

  /** Scratch copies for `n` parallel workers: one for Dart, one each for Flutter. */
  workers(n) {
    if (!this.tc.flutter) return n;
    while (this.copies.length < n) {
      const dir = makeScratch(this.root, { flutter: true });
      this.copies.push(dir);
    }
    this.writeSources(new Map());
    this.writeSwitch();
    return n;
  }

  /** The switch library: read at run time, or fixed off (individual builds hold only their own fault). */
  writeSwitch(fixed = null) { for (const dir of this.copies) writeFileSync(join(dir, 'lib', '__cupel_fault.dart'), faultLibrary(this.tc.flutter, fixed)); }

  /**
   * Writes every library with the fault import (a part's faults use its library's): `texts` first, then the switched
   * text of sources that keep one, else the project's text.
   */
  writeSources(texts) {
    for (const path of this.info.libraries) {
      const f = this.facts[path];
      if (!f || f.error) continue;
      const text = texts.get(path) ?? (this.mode === 'individual' || this.individual.has(path) ? null : this.switched.get(path)) ?? readFileSync(join(this.root, path), 'utf8');
      const out = f.part ? text : `${text.slice(0, f.importAt)}${faultImport(this.tc.pkg)}${text.slice(f.importAt)}`;
      for (const dir of this.copies) writeFileSync(join(dir, path), out);
    }
  }

  /**
   * The file's baseline with every switch off, run once, the first time a fault needs the file: the tests the chosen
   * faults may select. A test that passed when collected and fails here credits no catch.
   */
  baselineFor(file, worker = 0) {
    if (!this.baseline.has(file)) {
      this.baseline.set(file, (async () => {
        const names = [...new Set([...(this.needed.get(file) ?? [])].map(fullName))];
        if (!names.length) return { ms: 0, failing: new Set() };
        const r = await this.run(file, names, Math.max(1000, Math.min(this.remaining(), 1_800_000)), 0, worker);
        const failing = new Set();
        if (r.loadError || r.crashed || r.timedOut) for (const n of names) failing.add(n);
        for (const l of r.leaves) if (l.status !== 'passed' && names.includes(l.fullName)) failing.add(l.fullName);
        if (failing.size) this.log(`mutate-dart: ${file}: ${failing.size} test(s) that passed when collected fail unmutated${r.loadError ? ' (the file does not load)' : ''}; they credit no catch`);
        return { ms: r.ms, failing };
      })());
    }
    return this.baseline.get(file);
  }

  /** Runs `names` (full names) of one test file under the current fault. */
  async run(file, names, timeoutMs, fault = 0, worker = 0) {
    const cwd = this.copies[worker] ?? this.scratch;
    const started = performance.now();
    const extra = this.tc.flutter ? [`--dart-define=CUPEL_FAULT=${fault}`] : [];
    const env = this.tc.flutter ? process.env : { ...process.env, CUPEL_FAULT: String(fault) };
    const r = await runTests(this.tc, cwd, testArgs(this.tc, [file], { names, concurrency: 1, extra }), { timeoutMs, env });
    this.stats.runs++; this.stats.ms += performance.now() - started;
    const parsed = parseEvents(r.events, cwd);
    const loadError = parsed.hidden.find((h) => h.status === 'failed' && /^loading /.test(h.fullName));
    return { ...parsed, timedOut: r.timedOut, loadError, ms: r.ms, crashed: !r.events.some((e) => e.type === 'done') && !r.timedOut };
  }
}

/** Parallel fault runs: CUPEL_DART_FAULT_WORKERS, else half the cores for Dart and a quarter for Flutter. */
function faultWorkers(tc) {
  const n = Number(process.env.CUPEL_DART_FAULT_WORKERS);
  if (Number.isSafeInteger(n) && n > 0) return n;
  return Math.max(1, Math.floor(availableParallelism() / (tc.flutter ? 4 : 2)));
}

/** Full names (as the runner reports them) of input tests: file :: a > b > c is "a b c". */
const fullName = (t) => t.name.split(' > ').join(' ');

function orderFiles(byFile, site, catchers, input) {
  const files = [...byFile.keys()];
  const near = `test/${basename(site.source).replace(/\.dart$/, '_test.dart')}`;
  const placed = [];
  const place = (f) => { if (byFile.has(f) && !placed.includes(f)) placed.push(f); };
  for (const id of catchers ?? []) place(input.tests.find((t) => t.id === id)?.file);
  for (const f of files.filter((f) => f === near || f.endsWith(`/${basename(near)}`))) place(f);
  const ms = (f) => [...byFile.get(f)].reduce((n, t) => n + (t.durationsMs?.[0] ?? 0), 0);
  for (const f of files.sort((a, b) => byFile.get(b).size - byFile.get(a).size || ms(a) - ms(b) || cmp(a, b))) place(f);
  return placed;
}

const isAlone = (session, site) => session.mode === 'individual' || session.individual.has(site.source);

async function checkSite(session, site, worker = 0) {
  const { input, scope } = session;
  const byFile = coveringTests(input, site.source, site.line);
  if (!byFile.size) return { status: 'no-coverage' };
  const targeted = (scope.targeted ?? []).some((uid) => session.own.get(uid)?.get(site.source) && lineIn(session.own.get(uid).get(site.source), site.line));
  const files = orderFiles(byFile, site, scope.catchers?.[site.id], input);
  const killedBy = new Set();
  const kinds = {};
  let catching = 0, timedOut = false, errored = false;
  const alone = isAlone(session, site);
  // An individual build rewrites the source: its files' baselines come first, from the unrewritten copy.
  if (alone) for (const file of files) await session.baselineFor(file, worker);
  if (alone) {
    const texts = new Map([[site.source, render(session.text(site.source), [], { mode: 'single', only: site }).text]]);
    session.writeSources(texts);
  }
  const fault = alone ? 0 : site.n;
  const started = performance.now();
  for (const file of files) {
    if (session.remaining() < 1000) return null;
    const base = await session.baselineFor(file, worker);
    const tests = [...byFile.get(file)].filter((t) => !base?.failing.has(fullName(t)));
    if (!tests.length) continue;
    const wanted = Math.max(20_000, 3 * (base?.ms ?? 10_000) + 10_000);
    const capped = session.remaining() < wanted;
    const timeoutMs = Math.min(session.remaining(), wanted);
    const r = await session.run(file, [...new Set(tests.map(fullName))], timeoutMs, fault, worker);
    // Stopped by the run's own deadline, not the fault's timeout: no answer.
    if (r.timedOut && capped) return null;
    if (r.timedOut) { timedOut = true; continue; }
    if (r.loadError) {
      // Individual builds only: the faulty text does not compile.
      if (alone) return { invalid: true };
      errored = true; continue;
    }
    if (r.crashed) { errored = true; continue; }
    const failed = r.leaves.filter((l) => l.status === 'failed' && tests.some((t) => fullName(t) === l.fullName));
    if (failed.length) {
      catching++;
      for (const l of failed) {
        const t = tests.find((x) => fullName(x) === l.fullName);
        killedBy.add(t.id);
        kinds[t.id] = l.errors.some((e) => e.isFailure) ? 'assertion' : 'panic';
      }
      if (!targeted && catching >= (scope.firstCatch ? 1 : 2)) break;
    }
  }
  const durationMs = Math.round(performance.now() - started);
  if (killedBy.size) return { status: 'killed', killedBy: [...killedBy].sort(), killKinds: kinds, durationMs };
  if (timedOut) return { status: 'timeout', durationMs };
  if (errored) return { status: 'error', durationMs };
  return { status: 'survived', durationMs };
}

/** Prepares sites, the switched build and baselines; shared by mutate and confirm. */
async function prepare(session, wanted, log) {
  const sources = [...wanted.keys()].sort(cmp);
  const request = { root: session.root, resolve: true, files: [
    ...session.info.libraries.map((path) => ({ path, role: 'source', resolve: wanted.has(path) })),
  ] };
  const facts = runHelper(session.tc, session.info.packages, request).files;
  session.facts = facts;
  const texts = new Map();
  session.text = (source) => { if (!texts.has(source)) texts.set(source, readFileSync(join(session.root, source), 'utf8')); return texts.get(source); };
  const sites = [];
  for (const source of sources) {
    const f = facts[source];
    if (!f || f.error) { log(`mutate-dart: ${source}: ${f?.error ?? 'no facts'}; no faults`); continue; }
    if (!f.typed) log(`mutate-dart: ${source}: not resolved (${f.resolveError ?? 'unknown'}); only faults that need no types`);
    const text = session.text(source);
    for (const s of f.sites) {
      const site = { ...s, source, id: siteId(source, s, text) };
      site.description = describe(site, text);
      sites.push(site);
    }
  }
  const unique = new Map();
  for (const s of sites) if (!unique.has(s.id)) unique.set(s.id, s);
  const all = [...unique.values()];
  all.forEach((s, i) => { s.n = i + 1; });
  return all;
}

/**
 * Renders the switched build of `sites` and drops faults the resolved analysis rejects. A source with an analysis
 * error no fault's text explains gives each of its faults their own build.
 */
async function switchedBuild(session, sites, log) {
  const invalid = new Set();
  const bySource = (list) => {
    const m = new Map();
    for (const s of list) { if (!m.has(s.source)) m.set(s.source, []); m.get(s.source).push(s); }
    return m;
  };
  const importLength = faultImport(session.tc.pkg).length;
  let live = sites;
  for (let round = 0; round < 5; round++) {
    const rendered = new Map();
    for (const [source, list] of bySource(live)) if (!session.individual.has(source)) rendered.set(source, render(session.text(source), list));
    session.switched = new Map([...rendered].map(([s, r]) => [s, r.text]));
    session.writeSources(new Map());
    session.writeSwitch();
    if (!rendered.size) break;
    let checks;
    try {
      checks = runHelper(session.tc, session.info.packages, { root: session.scratch, files: [], checkRoot: session.scratch,
        check: [...rendered.keys()].map((path) => ({ path })) }).checks;
    } catch (e) { log(`mutate-dart: switched build not checked by analysis: ${e.message}`); break; }
    let changed = false;
    for (const [source, r] of rendered) {
      const result = checks?.[source];
      if (!result || result.error) { log(`mutate-dart: ${source}: switched build not checked: ${result?.error ?? 'no result'}`); continue; }
      const importAt = session.facts[source].part ? Infinity : session.facts[source].importAt;
      let unexplained = 0;
      for (const err of result.errors ?? []) {
        // Offsets are in the written file, which holds the fault import at importAt.
        const offset = err.offset >= importAt + importLength ? err.offset - importLength : err.offset;
        let best = null;
        for (const s of bySource(live).get(source) ?? []) {
          for (const [a, b] of r.spans.get(s.n) ?? []) if (offset >= a && offset < b && (!best || b - a < best.len)) best = { s, len: b - a };
        }
        if (best) { if (!invalid.has(best.s.id)) { invalid.add(best.s.id); changed = true; } continue; }
        unexplained++;
        if (unexplained <= 2) {
          const line = r.text.slice(0, offset).split('\n').length;
          log(`mutate-dart: ${source}:${line}: switched build error no fault explains: ${err.message}`);
        }
      }
      if (unexplained) { session.individual.add(source); changed = true; log(`mutate-dart: ${source}: each fault gets its own build`); }
    }
    live = live.filter((s) => !invalid.has(s.id));
    if (!changed) break;
  }
  // The written build is the final set's, even when the last round still dropped faults.
  const final = new Map();
  for (const [source, list] of bySource(live)) if (!session.individual.has(source)) final.set(source, render(session.text(source), list).text);
  session.switched = final;
  session.writeSources(new Map());
  session.writeSwitch();
  return invalid;
}

function filesFor(input, sites) {
  const files = new Map();
  for (const s of sites) for (const [file, tests] of coveringTests(input, s.source, s.line)) {
    if (!files.has(file)) files.set(file, new Set());
    for (const t of tests) files.get(file).add(t);
  }
  return files;
}

function entry(site, result) {
  if (result.row) return { ...result.row };
  return { id: site.id, source: site.source, line: site.line, operator: site.operator, status: result.status,
    ...(result.killedBy?.length ? { killedBy: result.killedBy, killKinds: result.killKinds } : {}),
    description: site.description, ...(Number.isInteger(result.durationMs) ? { durationMs: result.durationMs } : {}) };
}

export async function mutateDart({ root, input, config = {}, scope = {}, log = noop } = {}) {
  const started = performance.now();
  validate(input, config);
  const cfg = effectiveConfig(config, SCHEMA);
  const { maxMutants, maxSeconds, seed } = cfg.mutation;
  const { wanted, own } = scopeDart(input, cfg, scope);
  if (!wanted.size) return { mutants: [], targeted: [], seed, sampled: false };
  const session = new DartSession(root, input, cfg, scope, log, started + maxSeconds * 1000);
  session.own = own;
  try {
    const all = await prepare(session, wanted, log);
    const sites = all.filter((s) => wanted.get(s.source)?.has(s.line));
    // Faults on targeted units' lines first (they need complete answers), then a seeded shuffle of the rest.
    const mine = (s) => [...own.values()].some((m) => m.has(s.source) && lineIn(m.get(s.source), s.line));
    const shuffled = shuffle(sites.filter((s) => !mine(s)), seed);
    const ordered = [...sites.filter(mine), ...shuffled];
    const reuse = scope.reuse ?? {};
    const prior = (s) => !mine(s) && Object.hasOwn(reuse, s.id) ? reuse[s.id] : null;
    const toRun = ordered.slice(0, maxMutants).filter((s) => !prior(s));
    const invalid = toRun.length ? await switchedBuild(session, toRun, log) : new Set();
    session.needed = filesFor(input, toRun.filter((s) => !invalid.has(s.id)));
    const results = new Map();
    let reused = 0;
    // Which faults this run answers: the first maxMutants in order, reused rows included (they count, K15).
    // Only faults rendered and baselined above: a fault taken further down the order to replace a compile-invalid
    // one would not be in the switched build, and would read as survived.
    const chosen = ordered.slice(0, maxMutants).filter((s) => !invalid.has(s.id));
    for (const site of chosen) { const p = prior(site); if (p) { results.set(site.id, { row: p, status: p.status }); reused++; } }
    const answer = async (site, worker = 0) => {
      let result = await checkSite(session, site, worker);
      if (!result) return false;
      if (result.invalid) { invalid.add(site.id); return true; }
      for (let rep = 0; rep < 2 && result.status === 'survived'; rep++) {
        const again = await checkSite(session, site, worker);
        if (!again) return false;
        if (again.status !== 'survived') { result = { ...again, durationMs: result.durationMs + (again.durationMs ?? 0) }; break; }
      }
      results.set(site.id, result);
      return true;
    };
    const todo = chosen.filter((s) => !results.has(s.id));
    // Faults of the switched build share one scratch copy and run side by side; individual builds rewrite a source,
    // so they run one at a time, after the others.
    const together = todo.filter((s) => !isAlone(session, s));
    const apart = todo.filter((s) => isAlone(session, s));
    const workers = session.workers(Math.max(1, Math.min(together.length, faultWorkers(session.tc))));
    let next = 0, stop = false;
    await Promise.all(Array.from({ length: workers }, async (_, worker) => {
      while (!stop && next < together.length && session.remaining() >= 1000) {
        const site = together[next++];
        if (!(await answer(site, worker))) stop = true;
      }
    }));
    for (const site of apart) {
      if (stop || session.remaining() < 1000) break;
      if (!(await answer(site))) break;
    }
    if (apart.length) { session.writeSources(new Map()); session.writeSwitch(); }
    const mutants = sites.filter((s) => results.has(s.id)).map((s) => entry(s, results.get(s.id)));
    const sampled = sites.some((s) => !results.has(s.id) && !invalid.has(s.id));
    const targeted = [...own].filter(([, rows]) => {
      const candidates = sites.filter((s) => !invalid.has(s.id) && rows.has(s.source) && lineIn(rows.get(s.source), s.line));
      return candidates.length > 0 && candidates.every((s) => ['killed', 'survived', 'no-coverage'].includes(results.get(s.id)?.status));
    }).map(([uid]) => uid).sort();
    log(`mutate-dart: ${sites.length} sites, ${invalid.size} compile-invalid, ${mutants.length - reused} run${reused ? `, ${reused} reused` : ''}; ${session.mode} build; ${session.stats.runs} test run(s) in ${Math.round(session.stats.ms / 1000)}s`);
    return { mutants, targeted, seed, sampled };
  } finally {
    session.close();
  }
}

/** K7 on request: re-runs the named survivors twice; a changed answer replaces the row. */
export async function confirmDart({ root, input, mutation, ids, config = {}, log = noop } = {}) {
  validate(input, config);
  const cfg = effectiveConfig(config, SCHEMA);
  const byId = new Map(mutation.mutants.map((row, i) => [row.id, i]));
  const todo = [...new Set(ids)].sort().filter((id) => mutation.mutants[byId.get(id)]?.status === 'survived');
  const output = { ...mutation, mutants: mutation.mutants.map((row) => ({ ...row })) };
  if (!todo.length) return output;
  const rows = todo.map((id) => mutation.mutants[byId.get(id)]);
  const wanted = new Map();
  for (const r of rows) { if (!wanted.has(r.source)) wanted.set(r.source, new Set()); wanted.get(r.source).add(r.line); }
  const session = new DartSession(root, input, cfg, { targeted: mutation.targeted ?? [] }, log, performance.now() + cfg.mutation.maxSeconds * 1000);
  session.own = new Map();
  try {
    const all = await prepare(session, wanted, log);
    const sites = todo.map((id) => all.find((s) => s.id === id) ?? (() => { throw new DartError(`Dart mutant cannot be regenerated: ${id}`); })());
    const invalid = await switchedBuild(session, sites, log);
    session.needed = filesFor(input, sites);
    for (const site of sites) {
      if (invalid.has(site.id)) throw new DartError(`Dart mutant became compile-invalid on confirmation: ${site.id}`);
      for (let rep = 0; rep < 2; rep++) {
        const result = await checkSite(session, site);
        if (!result || result.invalid) throw new DartError(`Dart mutant confirmation did not complete: ${site.id}`);
        if (result.status !== 'survived') { output.mutants[byId.get(site.id)] = entry(site, result); log(`mutate-dart: confirmation changed ${site.id} to ${result.status}`); break; }
      }
    }
    return output;
  } finally {
    session.close();
  }
}

function shuffle(items, seed) {
  const out = [...items];
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export { unitOf };
