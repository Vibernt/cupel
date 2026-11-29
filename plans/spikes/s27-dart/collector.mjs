#!/usr/bin/env node
// Prototype Cupel external collector for Dart `package:test` (not Flutter yet).
// Contract: docs/extending/collectors.md. Usage: node collector.mjs --root DIR [--runs N] --out FILE [--recheck UNIT]...
// Zero dependencies. Runs `dart test` only; never edits the project except under .dart_tool/cupel/.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i < 0 ? fallback : argv[i + 1]; };
const root = resolve(opt('--root', process.cwd()));
const runs = Number(opt('--runs', '1'));
const out = opt('--out');
if (!out || !Number.isInteger(runs) || runs < 1) fail('usage: collector.mjs --root DIR [--runs N] --out FILE');
const work = join(root, '.dart_tool', 'cupel');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

function fail(message) { process.stderr.write(`cupel-dart: ${message}\n`); process.exit(2); }
const posix = (p) => p.split(sep).join('/');
const walk = (dir) => existsSync(dir) ? readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : [p];
}) : [];
const pkg = /^name:\s*(\S+)/m.exec(readFileSync(join(root, 'pubspec.yaml'), 'utf8'))?.[1] ?? fail('pubspec.yaml has no name');
const dartVersion = /Dart SDK version: (\S+)/.exec(spawnSync('dart', ['--version'], { encoding: 'utf8' }).stdout + '')?.[1] ?? fail('dart not found');
// A Flutter package (depends on the flutter SDK) runs under `flutter test`, which writes lcov instead of VM JSON.
const flutter = /^\s+flutter:\s*\n\s+sdk:\s*flutter/m.test(readFileSync(join(root, 'pubspec.yaml'), 'utf8'));
const tool = flutter ? 'flutter' : 'dart';
const testLibrary = flutter ? 'package:flutter_test/flutter_test.dart' : 'package:test/test.dart';
const flutterVersion = flutter ? /Flutter (\S+)/.exec(spawnSync('flutter', ['--version'], { encoding: 'utf8' }).stdout + '')?.[1] : null;

// One `dart test` / `flutter test` process with the JSON reporter; returns its parsed events.
function dartTest(args, coverageDir) {
  const coverage = !coverageDir ? [] : flutter ? ['--coverage', '--coverage-path', join(coverageDir, 'lcov.info')] : ['--coverage', coverageDir];
  const full = ['test', '--reporter', 'json', '--concurrency', '1', ...coverage, ...args];
  if (coverageDir) mkdirSync(coverageDir, { recursive: true });
  const r = spawnSync(tool, full, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20 });
  if (r.error) fail(`${tool} test could not start: ${r.error.message}`);
  const events = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  const done = events.find((e) => e.type === 'done');
  // Exit 1 means failing tests (a result); anything without a done event is an environment failure.
  if (!done) fail(`dart test ${args.join(' ')} ended without results (exit ${r.status}): ${r.stderr.slice(-800)}`);
  return events;
}

// Leaf tests with their suite path, from the JSON reporter's group and testStart events.
function leaves(events) {
  const groups = new Map(), tests = new Map();
  for (const e of events) {
    if (e.type === 'group') groups.set(e.group.id, e.group);
    if (e.type === 'testStart') tests.set(e.test.id, { ...e.test, start: e.time });
    if (e.type === 'testDone') Object.assign(tests.get(e.testID), { result: e.result, skipped: e.skipped, hidden: e.hidden, end: e.time });
  }
  return [...tests.values()].filter((t) => !t.hidden && t.url).map((t) => {
    // Each group's own title is its full name less its parent's full name.
    const path = [];
    let fullParent = '';
    for (const gid of t.groupIDs) {
      const g = groups.get(gid);
      if (!g.name) continue;
      path.push(g.name.slice(fullParent ? fullParent.length + 1 : 0));
      fullParent = g.name;
    }
    const title = fullParent ? t.name.slice(fullParent.length + 1) : t.name;
    // A test declared through a helper (Flutter's testWidgets) reports the helper as url; root_* is the caller.
    const where = t.root_url ? { url: t.root_url, line: t.root_line, column: t.root_column } : t;
    const file = posix(relative(root, fileURLToPath(where.url)));
    return { fullName: t.name, file, path, title, line: where.line, column: where.column,
      status: t.skipped ? 'skipped' : t.result === 'success' ? 'passed' : 'failed', ms: Math.max(0, (t.end ?? t.start) - t.start) };
  });
}

// Lines of in-scope sources from a `dart test --coverage` directory: { source: { covered:Set, coverable:Set } }.
function readCoverage(dir) {
  const result = {};
  // lcov (flutter test): SF:<path relative to the package>, DA:<line>,<hits>. Like VM JSON, hits are per position.
  for (const file of walk(dir).filter((f) => f.endsWith('.info'))) {
    let lines = null;
    for (const row of readFileSync(file, 'utf8').split('\n')) {
      if (row.startsWith('SF:')) { const s = posix(row.slice(3)); lines = inScope(s) ? (result[s] ??= { covered: new Set(), coverable: new Set() }) : null; }
      else if (row.startsWith('DA:') && lines) { const [n, c] = row.slice(3).split(',').map(Number); lines.coverable.add(n); if (c > 0) lines.covered.add(n); }
    }
  }
  for (const file of walk(dir).filter((f) => f.endsWith('.vm.json'))) {
    for (const entry of JSON.parse(readFileSync(file, 'utf8')).coverage) {
      let source;
      if (entry.source.startsWith(`package:${pkg}/`)) source = `lib/${entry.source.slice(pkg.length + 9)}`;
      else if (entry.source.startsWith('file:')) source = posix(relative(root, fileURLToPath(entry.source)));
      else continue;
      if (!inScope(source)) continue;
      const lines = result[source] ??= { covered: new Set(), coverable: new Set() };
      for (let i = 0; i < entry.hits.length; i += 2) {
        lines.coverable.add(entry.hits[i]);
        if (entry.hits[i + 1] > 0) lines.covered.add(entry.hits[i]);
      }
    }
  }
  return result;
}
// Production Dart under lib/ and bin/, without generated files.
const inScope = (p) => /^(lib|bin)\//.test(p) && p.endsWith('.dart') && !/\.(g|freezed|mocks|gr|config)\.dart$/.test(p);

const lineSet = (set) => {
  const xs = [...set].sort((a, b) => a - b), parts = [];
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    parts.push(i === j ? `${xs[i]}` : `${xs[i]}-${xs[j]}`);
    i = j;
  }
  return parts.join(',');
};
const escapeRe = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

// 1. Inventory and statuses: one plain run of every test file.
const testFiles = walk(join(root, 'test')).filter((f) => f.endsWith('_test.dart')).map((f) => posix(relative(root, f))).sort();
if (!testFiles.length) fail('no test/**/_test.dart files');
const inventory = leaves(dartTest(testFiles));

// 2. Tags: package:test's JSON reporter does not report tags, so ask the runner which tests carry each tier tag.
const tags = new Map();
for (const tag of ['critical', 'standard', 'minor']) {
  const e = dartTest(['--tags', tag, ...testFiles]);
  for (const t of leaves(e)) tags.set(`${t.file}::${t.fullName}`, [...(tags.get(`${t.file}::${t.fullName}`) ?? []), tag]);
}

// Ids per SPEC K10: file :: suite path > title, " #2" for repeated names; rows of one definition share a unit.
const seen = new Map(), defs = new Map();
for (const t of inventory) {
  const base = `${t.file}::${[...t.path, t.title].join(' > ')}`;
  const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
  t.id = n > 1 ? `${base} #${n}` : base;
  const def = `${t.file}:${t.line}:${t.column}`;
  defs.set(def, [...(defs.get(def) ?? []), t]);
}
for (const rows of defs.values()) {
  if (rows.length < 2) continue;
  const t = rows[0];
  // The title as written: the first string literal after `test(` at the definition's position.
  const lineText = readFileSync(join(root, t.file), 'utf8').split('\n')[t.line - 1].slice(t.column - 1);
  const written = /^\w+\(\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(lineText)?.[2] ?? fail(`cannot read the title of ${t.file}:${t.line}`);
  for (const row of rows) row.unit = `${t.file}::${[...t.path, written].join(' > ')}`;
}

// 3. Setup per test file: a probe that runs the file's main() plus one empty test, so file-level setUpAll and main's
// own code run while no test of the file does.
const setup = {};
for (const file of testFiles) {
  const probe = join(work, 'probe', `${file.replace(/\//g, '__')}`);
  mkdirSync(join(work, 'probe'), { recursive: true });
  writeFileSync(probe, `import '${testLibrary}';\nimport '${posix(relative(join(work, 'probe'), join(root, file)))}' as t;\nvoid main() {\n  t.main();\n  test('__cupel_probe__', () {});\n}\n`);
  const events = dartTest(['--name', '^__cupel_probe__$', posix(relative(root, probe))], join(work, 'cov-probe', file));
  const ran = leaves(events);
  if (ran.length !== 1 || ran[0].status !== 'passed') fail(`setup probe for ${file} ran ${ran.length} tests`);
  setup[file] = readCoverage(join(work, 'cov-probe', file));
}

// 4. Every test alone, `runs` times, with an anchored exact name; the executed set must equal the requested one.
const byTest = {}, unstable = {}, sources = {};
const note = (cov) => { for (const [s, l] of Object.entries(cov)) { const x = sources[s] ??= new Set(); for (const n of l.coverable) x.add(n); } };
for (const s of Object.values(setup)) note(s);
const repeated = new Set([...seen].filter(([, n]) => n > 1).map(([base]) => base));
for (const t of inventory) {
  t.runStatuses = []; t.durationsMs = [];
  if (t.status === 'skipped') { t.runStatuses = Array(runs).fill('skipped'); continue; }
  if (repeated.has(t.id.replace(/ #\d+$/, ''))) fail(`${t.id}: two tests share this name, so it cannot be selected alone`);
  const perRun = [];
  for (let r = 0; r < runs; r++) {
    const dir = join(work, 'cov-test', String(inventory.indexOf(t)), String(r));
    const ran = leaves(dartTest(['--name', `^${escapeRe(t.fullName)}$`, t.file], dir));
    if (ran.length !== 1 || ran[0].fullName !== t.fullName) fail(`selecting ${t.id} ran ${ran.length} tests: ${ran.map((x) => x.fullName).join(', ')}`);
    t.runStatuses.push(ran[0].status); t.durationsMs.push(ran[0].ms);
    const cov = readCoverage(dir); note(cov);
    // A line the file's setup reaches is setup coverage (SPEC K3), not this test's: hits are per line, not counts.
    const own = {};
    for (const [s, l] of Object.entries(cov)) {
      const lines = [...l.covered].filter((n) => !setup[t.file][s]?.covered.has(n));
      if (lines.length) own[s] = new Set(lines);
    }
    perRun.push(own);
  }
  const union = {};
  for (const own of perRun) for (const [s, l] of Object.entries(own)) for (const n of l) (union[s] ??= new Set()).add(n);
  // K13: a line covered in some runs but not all is unstable.
  for (const [s, l] of Object.entries(union)) for (const n of l) if (perRun.some((own) => !own[s]?.has(n))) (unstable[s] ??= new Set()).add(n);
  byTest[t.id] = Object.fromEntries(Object.entries(union).map(([s, l]) => [s, lineSet(l)]));
  if (t.runStatuses.some((s) => s !== t.status)) t.status = t.runStatuses.includes('failed') ? 'failed' : t.status;
}

// Sources: every in-scope file. The VM reports only libraries a test loaded, so a file no test loaded is unmeasured.
const input = {
  spec: 'cupel-spec/1', kind: 'input', runtime: flutter ? { name: 'flutter', version: `${flutterVersion}+dart.${dartVersion}` } : { name: 'dart', version: dartVersion }, collection: { runs },
  sources: {}, tests: [],
  coverage: { granularity: 'test', byTest, setup: {}, rechecked: [] },
};
for (const file of [...walk(join(root, 'lib')), ...walk(join(root, 'bin'))].map((f) => posix(relative(root, f))).filter(inScope).sort()) {
  const hash = `sha256:${createHash('sha256').update(readFileSync(join(root, file))).digest('hex')}`;
  input.sources[file] = sources[file]
    ? { coverable: lineSet(sources[file]), hash }
    : { coverable: '', hash, unmeasured: 'Dart not loaded by any test: the Dart VM reports coverage only for libraries a test loaded, so its lines are not measured' };
}
for (const [file, cov] of Object.entries(setup)) {
  const lines = Object.fromEntries(Object.entries(cov).filter(([, l]) => l.covered.size).map(([s, l]) => [s, lineSet(l.covered)]));
  input.coverage.setup[file] = lines;
}
if (Object.keys(unstable).length) input.coverage.unstable = Object.fromEntries(Object.entries(unstable).map(([s, l]) => [s, lineSet(l)]));
for (const t of [...inventory].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
  input.tests.push({ id: t.id, file: t.file, name: [...t.path, t.title].join(' > '), ...(t.unit ? { unit: t.unit } : {}),
    ...(tags.get(`${t.file}::${t.fullName}`) ? { tags: tags.get(`${t.file}::${t.fullName}`) } : {}),
    status: t.status, runStatuses: t.runStatuses, durationsMs: t.durationsMs });
  // Each unit's coverage came from its own process (like the Go collector), so every run unit is rechecked.
  if (t.status !== 'skipped') input.coverage.rechecked.push(t.unit ?? t.id);
}
input.coverage.rechecked = [...new Set(input.coverage.rechecked)].sort();
writeFileSync(out, `${JSON.stringify(input, null, 2)}\n`);
process.stderr.write(`cupel-dart: ${input.tests.length} tests, ${Object.keys(input.sources).length} sources, ${runs} run(s)\n`);
