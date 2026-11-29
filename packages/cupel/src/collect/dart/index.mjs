// `cupel collect-dart`: per-test coverage for Dart (`dart test`) and Flutter (`flutter test`) packages
// (plans/DART.md, bounded preview).
//
// The Dart VM's own coverage leaves out statement lines (spike S27), so the collector instruments a scratch copy:
// one probe per block, statement and expression body, placed by Cupel's Dart helper on the real parser. One process
// runs every test file; a root setUp/tearDown pair installed first in each file's `main` gives each test its own
// lines (SPEC K3) without one process per test. Lines are coverable when a probe owns a code character on them (K1).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { anyGlobMatches } from '../../engine/match.mjs';
import { applyEdits, coverageLibrary, probeEdits, testEdits, testLibrary } from './instrument.mjs';
import { parseEvents, runTests, testArgs } from './run.mjs';
import { makeScratch, removeScratch, walk } from './scratch.mjs';
import { DartError, helperPackages, refuse, runHelper, toolchain } from './toolchain.mjs';

const DEFAULT_TESTS = 'test/**/*_test.dart';
const TIERS = new Set(['critical', 'standard', 'minor']);
const GENERATED = /\.(g|freezed|mocks|gr|config|chopper|pb|pbenum|pbjson|pbserver|gen)\.dart$/;
const SPAWNS = /\bProcess\.(run|start|runSync)\s*\(\s*['"](dart|flutter)['"]|Platform\.resolvedExecutable/;

export const isDartSource = (path) => /^(lib|bin)\//.test(path) && path.endsWith('.dart') && !GENERATED.test(path) && !path.startsWith('lib/__cupel_');
const isGeneratedText = (text) => /^\s*\/\/ GENERATED CODE - DO NOT MODIFY BY HAND/m.test(text.slice(0, 400));

export function lineSet(values) {
  const xs = [...values].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    parts.push(i === j ? `${xs[i]}` : `${xs[i]}-${xs[j]}`);
    i = j;
  }
  return parts.join(',');
}

/** Everything the collector and the mutator need to know about the package before running anything. */
export function inspectPackage(root, { tests: testGlob, env = process.env } = {}) {
  const tc = toolchain(root, env);
  const tests = walk(root, 'test').filter((f) => f.endsWith('.dart') && anyGlobMatches([testGlob || DEFAULT_TESTS], f));
  if (!tests.length) refuse(`no Dart test files match ${testGlob || DEFAULT_TESTS}`);
  const libraries = [...walk(root, 'lib'), ...walk(root, 'bin')].filter((f) => f.endsWith('.dart') && !f.startsWith('lib/__cupel_'));
  const packages = helperPackages(root, tc);
  return { tc, tests, libraries, packages };
}

/** The helper's facts for the package's libraries (probes, sites) and test files (calls, main). */
export function analyze(root, info, { resolve = false } = {}) {
  const request = { root, resolve, files: [
    ...info.libraries.map((path) => ({ path, role: 'source' })),
    ...info.tests.map((path) => ({ path, role: 'test' })),
  ] };
  return runHelper(info.tc, info.packages, request).files;
}

function sha(path) {
  return `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
}

/**
 * Writes the instrumented copy: probes in every in-scope source, the import in every library (a part's probes use
 * its library's import), the hooks in every test file. Returns { index: Map source -> file index, sizes, owned }.
 */
function instrument(scratch, root, info, facts, outDir) {
  const sources = info.libraries.filter((p) => isDartSource(p) && !facts[p]?.error && !isGeneratedText(readFileSync(join(root, p), 'utf8')));
  const index = new Map(sources.map((p, i) => [p, i]));
  const sizes = sources.map((p) => facts[p].probes.reduce((n, x) => Math.max(n, x.id), 0));
  for (const path of info.libraries) {
    const f = facts[path];
    if (!f || f.error) continue;
    const text = readFileSync(join(root, path), 'utf8');
    const edits = index.has(path) ? probeEdits(f, index.get(path), info.tc.pkg)
      : f.part ? [] : probeEdits({ ...f, probes: [] }, -1, info.tc.pkg);
    if (edits.length) writeFileSync(join(scratch, path), applyEdits(text, edits));
  }
  const testIndex = new Map(info.tests.map((p, i) => [p, i]));
  const unhooked = [];
  for (const path of info.tests) {
    const f = facts[path];
    if (!f || f.error) { unhooked.push(path); continue; }
    const edits = testEdits(f, testIndex.get(path), info.tc.pkg);
    if (!edits) { unhooked.push(path); continue; }
    writeFileSync(join(scratch, path), applyEdits(readFileSync(join(root, path), 'utf8'), edits));
  }
  writeFileSync(join(scratch, 'lib', '__cupel_cov.dart'), coverageLibrary(sizes));
  writeFileSync(join(scratch, 'lib', '__cupel_test.dart'), testLibrary({ flutter: info.tc.flutter, outDir }));
  const owned = sources.map((p) => new Map(facts[p].probes.map((x) => [x.id, x.lines])));
  return { sources, index, testIndex, owned, unhooked };
}

function readRecords(outDir, fileIndex) {
  const path = join(outDir, `${fileIndex}.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function linesOf(hits, plan) {
  const out = new Map();
  for (const code of hits) {
    const f = Math.floor(code / 1048576), p = code % 1048576;
    const source = plan.sources[f];
    const lines = plan.owned[f]?.get(p);
    if (!source || !lines) continue;
    if (!out.has(source)) out.set(source, new Set());
    for (const n of lines) out.get(source).add(n);
  }
  return out;
}

/** One instrumented run: leaf tests with their own lines, and setup lines per test file. */
async function collectRun(scratch, info, plan, outDir, { files = info.tests, names = null, log }) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const r = await runTests(info.tc, scratch, testArgs(info.tc, files, { names }), { timeoutMs: 3_600_000 });
  if (!r.events.some((e) => e.type === 'done')) refuse(`${info.tc.flutter ? 'flutter' : 'dart'} test ended without results (exit ${r.code}${r.timedOut ? ', timed out' : ''}): ${r.stderr.trim().split('\n').slice(-3).join(' ')}`);
  const parsed = parseEvents(r.events, scratch);
  // A suite that fails to load (a compile error) is never a test result; with instrumentation it may be Cupel's.
  for (const h of parsed.hidden) {
    if (h.status === 'failed' && /^loading /.test(h.fullName)) {
      const detail = h.errors.map((e) => e.error).join(' ').split('\n').slice(0, 6).join(' ');
      refuse(`${h.fullName.replace(/^loading /, '')} did not load under instrumentation: ${detail}`);
    }
  }
  for (const h of parsed.hidden) {
    if (h.status === 'failed' && /\((setUpAll|tearDownAll)\)$/.test(h.fullName)) {
      log(`dart: ${h.suite}: "${h.fullName}" failed, so its group's tests did not run: ${(h.errors[0]?.error ?? '').split('\n')[0].slice(0, 200)}`);
    }
  }
  const byFile = new Map();
  for (const t of parsed.leaves) {
    if (!byFile.has(t.suite)) byFile.set(t.suite, []);
    byFile.get(t.suite).push(t);
  }
  const own = new Map(), setup = new Map();
  for (const [file, leaves] of byFile) {
    const records = readRecords(outDir, plan.testIndex.get(file));
    const ran = leaves.filter((t) => t.status === 'passed' || t.status === 'failed');
    const tests = records.filter((r) => !r.setup);
    // Each run test wrote exactly one record, named for it; same-named tests match in run order.
    const queue = new Map();
    for (const rec of tests) { if (!queue.has(rec.n)) queue.set(rec.n, []); queue.get(rec.n).push(rec); }
    if (!plan.unhooked.includes(file)) {
      for (const t of ran) {
        const rec = queue.get(t.fullName)?.shift();
        if (!rec) refuse(`${file}: no coverage record for "${t.fullName}" (a test that ends its isolate, or a hook the file overrides)`);
        own.set(t, linesOf(rec.h, plan));
      }
      // A test skipped while running (markTestSkipped) still ran its tearDown: its record is dropped. A retried test
      // wrote one record per attempt: the last attempt's lines stand.
      for (const t of leaves.filter((x) => x.status === 'skipped')) queue.get(t.fullName)?.shift();
      for (const [name, recs] of queue) {
        if (!recs.length) continue;
        const t = [...ran].reverse().find((x) => x.fullName === name);
        if (!t) refuse(`${file}: ${recs.length} coverage record(s) match no test (${name})`);
        own.set(t, linesOf(recs.at(-1).h, plan));
        recs.length = 0;
      }
    }
    const s = records.filter((r) => r.setup).flatMap((r) => r.h);
    setup.set(file, linesOf(s, plan));
  }
  return { leaves: parsed.leaves, own, setup, success: parsed.success };
}

function testIds(leaves, facts, root) {
  const posixRel = (url) => relative(root, fileURLToPath(url)).split(sep).join('/');
  // SPEC K10: file :: suite path > title; " #2" for a repeated name; rows of one definition share a unit, titled as
  // written in source. Tags: the call's literal `tags:`, its groups', and the file's @Tags.
  const seen = new Map(), defs = new Map();
  const callAt = (file, line, col) => facts[file]?.calls?.find((c) => c.line === line && c.col === col);
  for (const t of leaves) {
    const base = `${t.file}::${[...t.path, t.title].join(' > ')}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    t.cupelId = n > 1 ? `${base} #${n}` : base;
    const key = `${t.defFile}:${t.line}:${t.column}\u0000${t.path.join('\u0000')}`;
    if (!defs.has(key)) defs.set(key, []);
    defs.get(key).push(t);
    const tags = new Set(facts[t.file]?.libraryTags ?? []);
    for (const g of t.groups) for (const tag of callAt(g.url?.startsWith('file:') ? posixRel(g.url) : t.file, g.line, g.column)?.tags ?? []) tags.add(tag);
    for (const tag of callAt(t.defFile, t.line, t.column)?.tags ?? []) tags.add(tag);
    // Only tier names are Cupel tags; package:test tags such as `golden` are the project's own categories.
    t.tags = [...tags].filter((tag) => TIERS.has(tag));
  }
  for (const rows of defs.values()) {
    if (rows.length < 2) continue;
    const t = rows[0];
    const written = callAt(t.defFile, t.line, t.column)?.title;
    if (!written) continue;
    const unit = `${t.file}::${[...t.path, written].join(' > ')}`;
    for (const row of rows) row.unit = unit;
  }
}

export async function collectDart({ root: given, runs = 1, tests: testGlob, recheck = [], log = () => {} }) {
  if (!Number.isSafeInteger(runs) || runs < 1) refuse('--runs must be a positive integer');
  const root = realpathSync(resolve(given));
  const info = inspectPackage(root, { tests: testGlob });
  log(`dart: ${info.tc.flutter ? `flutter ${info.tc.flutterVersion}` : 'dart'} ${info.tc.dartVersion}; ${info.tests.length} test files, ${info.libraries.length} libraries`);
  const facts = analyze(root, info);
  const scratch = makeScratch(root, { flutter: info.tc.flutter });
  const outDir = join(scratch, '.dart_tool', 'cupel-records');
  try {
    const plan = instrument(scratch, root, info, facts, outDir);
    if (plan.unhooked.length) log(`dart: ${plan.unhooked.length} test file(s) have no main Cupel can hook; their tests get no coverage: ${plan.unhooked.slice(0, 3).join(', ')}`);
    const results = [];
    for (let i = 0; i < runs; i++) results.push(await collectRun(scratch, info, plan, outDir, { log }));
    const first = results[0];
    testIds(first.leaves, facts, scratch);
    const key = (t) => `${t.suite}\u0000${t.fullName}\u0000${t.cupelId}`;
    const perRun = results.map((r) => {
      // Later runs list the same tests; ids come from the first run's order.
      const ids = new Map();
      const counter = new Map();
      for (const t of r.leaves) {
        const k = `${t.suite}\u0000${t.fullName}`;
        const n = (counter.get(k) ?? 0) + 1;
        counter.set(k, n);
        ids.set(t, `${k}#${n}`);
      }
      return { r, ids };
    });
    const byKey = (run) => new Map(run.r.leaves.map((t) => [run.ids.get(t), t]));
    const runMaps = perRun.map(byKey);
    const firstIds = perRun[0].ids;

    // Rechecks: each requested unit's tests run alone, and their coverage replaces the shared run's (K4).
    const rechecked = [];
    const replaced = new Map();
    for (const uid of recheck) {
      const rows = first.leaves.filter((t) => (t.unit ?? t.cupelId) === uid);
      if (!rows.length) refuse(`--recheck: no unit ${uid}`);
      const alone = await collectRun(scratch, info, plan, outDir, { files: [rows[0].suite], names: [...new Set(rows.map((t) => t.fullName))], log });
      for (const row of rows) {
        const match = alone.leaves.find((t) => t.fullName === row.fullName);
        if (match && alone.own.has(match)) replaced.set(row, alone.own.get(match));
      }
      rechecked.push(uid);
    }

    const sources = {};
    for (const path of info.libraries.filter(isDartSource)) {
      const f = facts[path];
      const text = readFileSync(join(root, path), 'utf8');
      if (isGeneratedText(text)) continue;
      if (f?.error) { sources[path] = { coverable: '', hash: sha(join(root, path)), unmeasured: f.error }; continue; }
      const idx = plan.index.get(path);
      const coverable = new Set(plan.owned[idx] ? [...plan.owned[idx].values()].flat() : []);
      sources[path] = { coverable: lineSet(coverable), hash: sha(join(root, path)) };
    }
    const byTest = {}, setup = {}, unstable = {};
    const addUnstable = (s, n) => { (unstable[s] ??= new Set()).add(n); };
    const tests = [];
    for (const t of first.leaves) {
      const k = firstIds.get(t);
      const rows = runMaps.map((m) => m.get(k)).filter(Boolean);
      const statuses = rows.map((x) => x.status === 'unfinished' ? 'failed' : x.status);
      const status = statuses.includes('failed') ? 'failed' : statuses[0];
      const covers = rows.map((x, i) => (i === 0 && replaced.has(t) ? replaced.get(t) : results[i].own.get(x)) ?? new Map());
      const union = new Map();
      for (const c of covers) for (const [s, ls] of c) { if (!union.has(s)) union.set(s, new Set()); for (const n of ls) union.get(s).add(n); }
      // K13: a line some runs covered and others did not.
      if (covers.length > 1) for (const [s, ls] of union) for (const n of ls) if (covers.some((c) => !c.get(s)?.has(n))) addUnstable(s, n);
      if (status !== 'skipped') byTest[t.cupelId] = Object.fromEntries([...union].filter(([s]) => sources[s]).map(([s, ls]) => [s, lineSet(ls)]));
      const text = readFileSync(join(root, t.file), 'utf8');
      tests.push({ id: t.cupelId, file: t.file, name: [...t.path, t.title].join(' > '), ...(t.unit ? { unit: t.unit } : {}),
        ...(t.tags.length ? { tags: t.tags } : {}), status, runStatuses: statuses, durationsMs: rows.filter((x) => x.status !== 'skipped').map((x) => x.ms),
        ...(SPAWNS.test(text) ? { spawnsInterpreter: true } : {}) });
    }
    for (const file of info.tests) {
      const merged = new Map();
      for (const r of results) for (const [s, ls] of r.setup.get(file) ?? []) { if (!merged.has(s)) merged.set(s, new Set()); for (const n of ls) merged.get(s).add(n); }
      const lines = Object.fromEntries([...merged].filter(([s, ls]) => sources[s] && ls.size).map(([s, ls]) => [s, lineSet(ls)]));
      if (Object.keys(lines).length) setup[file] = lines;
    }
    tests.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const input = {
      spec: 'cupel-spec/1', kind: 'input', runtime: info.tc.runtime, collection: { runs },
      sources, tests,
      coverage: { granularity: 'test', byTest, setup, ...(rechecked.length ? { rechecked: [...new Set(rechecked)].sort() } : {}),
        ...(Object.keys(unstable).length ? { unstable: Object.fromEntries(Object.entries(unstable).map(([s, ls]) => [s, lineSet(ls)])) } : {}) },
    };
    log(`dart: ${tests.length} tests, ${Object.keys(sources).length} sources, ${runs} run(s)`);
    return input;
  } finally {
    removeScratch(scratch);
  }
}

export { DartError };
