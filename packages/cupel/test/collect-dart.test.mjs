import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDart } from '../src/collect/dart/index.mjs';
import { applyEdits, probeEdits, testEdits } from '../src/collect/dart/instrument.mjs';
import { escapeName, parseEvents, testArgs } from '../src/collect/dart/run.mjs';
import { DartError, helperPackages, toolchain } from '../src/collect/dart/toolchain.mjs';
import { mutateDart } from '../src/mutate-dart/index.mjs';
import { render, siteId } from '../src/mutate-dart/render.mjs';
import { match } from '../src/conformance/match.mjs';
import { validate } from '../src/engine/schema.mjs';
import { run } from '../src/engine/index.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const schemas = Object.fromEntries(['input', 'config', 'report'].map((name) => [name,
  JSON.parse(readFileSync(join(repo, `spec/schemas/${name}.schema.json`), 'utf8'))]));
const dart = process.env.CUPEL_DART || 'dart';
const flutter = process.env.CUPEL_FLUTTER || 'flutter';
const hasDart = spawnSync(dart, ['--version'], { encoding: 'utf8' }).status === 0;
const hasFlutter = spawnSync(flutter, ['--suppress-analytics', '--no-version-check', '--version'], { encoding: 'utf8' }).status === 0;
const need = (has, what) => {
  if (process.platform === 'win32') return 'the Dart runner is POSIX-only (it refuses on Windows)';
  if (has) return false;
  if (process.env.CUPEL_REQUIRE_DART === '1') assert.fail(`${what} unavailable`);
  return `${what} unavailable`;
};

/** A copy of a fixture outside the repository, resolved offline (packages must already be in the pub cache). */
function fixture(name, { tool = dart, extra = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), `cupel-${name}-`));
  cpSync(join(repo, 'spec/conformance/adapters', name), root, { recursive: true });
  const args = tool === flutter ? ['--suppress-analytics', '--no-version-check', 'pub', 'get', '--offline'] : ['--suppress-analytics', 'pub', 'get', '--offline'];
  const r = spawnSync(tool, args, { cwd: root, encoding: 'utf8', env: { ...process.env, FLUTTER_SUPPRESS_ANALYTICS: 'true' } });
  for (const [path, text] of extra) { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); }
  if (r.status !== 0) return { root, resolved: false, why: `pub get --offline failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ')}` };
  // A toolchain whose analyzer the helper was not written against skips (or fails with CUPEL_REQUIRE_DART=1).
  try { helperPackages(root, toolchain(root)); }
  catch (e) { if (process.env.CUPEL_REQUIRE_DART === '1') throw e; return { root, resolved: false, why: e.message }; }
  return { root, resolved: true };
}

test('the Dart runner refuses on Windows instead of misreading fault runs', () => {
  assert.throws(() => toolchain('/nowhere', {}, 'win32'), (e) => e instanceof DartError && /POSIX-only/.test(e.message));
});

test('instrumentation edits stay on their lines and nest: openings outer first, closings inner first', () => {
  const text = 'void f() {\n  if (a) return b;\n}\nint g() => 1;\n';
  const facts = { part: false, importAt: 0, probes: [
    { id: 1, kind: 'block', at: 10 },
    { id: 2, kind: 'stmt', at: 13 },
    { id: 3, kind: 'wrap', at: 20, after: 29 },
    { id: 4, kind: 'expr', at: 43, after: 44 },
  ] };
  const out = applyEdits(text, probeEdits(facts, 0, 'p'));
  assert.equal(out.split('\n').length, text.split('\n').length);
  assert.match(out, /^ import 'package:p\/__cupel_cov\.dart' as __cupel; void f\(\) \{__cupel\.h\(0, 1\);/);
  assert.match(out, /__cupel\.h\(0, 2\);if \(a\) \{__cupel\.h\(0, 3\); return b;\}/);
  assert.match(out, /=> \(__cupel\.t\(0, 4\) \? \(1\) : throw 0\);/);
  // An arrow main becomes a block with the hooks first, on the same lines.
  const main = applyEdits('void main() => group();\n', testEdits({ importAt: 0, main: { kind: 'arrow', start: 12, exprStart: 15, exprEnd: 22, end: 23, void: true } }, 3, 'p'));
  assert.match(main, /void main\(\) \{ __cupel_t\.install\(3\); +group\(\); \}\n$/);
});

test('switched rendering nests faults, keeps lines, and records every place a fault landed', () => {
  const text = 'int f(int a, int b) {\n  return a + b < 3;\n}\n';
  const start = text.indexOf('a + b'), plusEnd = start + 5, ltEnd = text.indexOf(';');
  const lt = { start, end: ltEnd, kind: 'binary', opStart: plusEnd + 1, opEnd: plusEnd + 2, to: '<=', n: 1 };
  const plus = { start, end: plusEnd, kind: 'binary', opStart: start + 2, opEnd: start + 3, to: '-', n: 2 };
  const r = render(text, [lt, plus]);
  assert.equal(r.text.split('\n').length, text.split('\n').length);
  assert.ok(r.text.includes('(__cupel_f.on(1) ? ((__cupel_f.on(2) ? (a - b) : (a + b)) <= 3) : ((__cupel_f.on(2) ? (a - b) : (a + b)) < 3))'));
  assert.equal(r.spans.get(2).length, 2);
  for (const [a, b] of r.spans.get(2)) assert.equal(r.text.slice(a, b), '(__cupel_f.on(2) ? (a - b) : (a + b))');
  assert.equal(render(text, [lt, plus], { mode: 'single', only: plus }).text, 'int f(int a, int b) {\n  return (a - b) < 3;\n}\n');
  const statement = { start: 0, end: 4, kind: 'statement', n: 7 };
  assert.equal(render('f();', [statement]).text, '{if (!__cupel_f.on(7)) f();}');
  assert.match(siteId('lib/a.dart', { ...plus, line: 2, col: 10, operator: 'arith' }, text), /^lib\/a\.dart:2:10:arith:[0-9a-f]{8}$/);
});

test('test selection is an anchored, escaped alternation of exact names', () => {
  const args = testArgs({ flutter: false }, ['test/a_test.dart'], { names: ['a (b) c', 'x.y'], concurrency: 1 });
  assert.deepEqual(args.slice(args.indexOf('--name'), args.indexOf('--name') + 2), ['--name', '^(?:a \\(b\\) c|x\\.y)$']);
  assert.ok(args.includes('--suppress-analytics') && args.includes('--platform'));
  assert.equal(escapeName('a+b'), 'a\\+b');
  const flutterArgs = testArgs({ flutter: true }, ['t.dart'], { concurrency: 2 });
  assert.ok(flutterArgs.includes('--no-version-check') && flutterArgs.includes('--no-pub') && !flutterArgs.includes('--platform'));
});

test('a test declared through a helper is filed under the suite that runs it, its definition kept apart', { skip: process.platform === 'win32' && 'POSIX file URLs; the Dart runner refuses on Windows' }, () => {
  const cwd = '/p';
  const events = [
    { type: 'suite', suite: { id: 0, path: 'test/outer_test.dart' } },
    { type: 'group', group: { id: 1, name: '', parentID: null } },
    { type: 'group', group: { id: 2, name: 'seq', parentID: 1, line: 3, column: 3, url: 'file:///p/test/outer_test.dart' } },
    { type: 'testStart', test: { id: 3, name: 'seq copy', suiteID: 0, groupIDs: [1, 2], line: 10, column: 3, url: 'file:///p/test/utils.dart', root_line: 4, root_column: 5, root_url: 'file:///p/test/inner_test.dart' }, time: 1 },
    { type: 'testDone', testID: 3, result: 'success', skipped: false, hidden: false, time: 4 },
    { type: 'done', success: true },
  ];
  const { leaves } = parseEvents(events, cwd);
  assert.equal(leaves.length, 1);
  assert.equal(leaves[0].file, 'test/outer_test.dart');
  assert.equal(leaves[0].defFile, 'test/inner_test.dart');
  assert.deepEqual(leaves[0].path, ['seq']);
  assert.equal(leaves[0].title, 'copy');
  assert.equal(leaves[0].line, 4);
});

test('the helper refuses an analyzer it was not written against, naming what it found', () => {
  const root = mkdtempSync(join(tmpdir(), 'cupel-dart-analyzer-'));
  try {
    const pkg = join(root, 'analyzer-13.0.0');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'pubspec.yaml'), 'name: analyzer\nversion: 13.0.0\n');
    mkdirSync(join(root, '.dart_tool'));
    writeFileSync(join(root, '.dart_tool', 'package_config.json'), JSON.stringify({ configVersion: 2, packages: [{ name: 'analyzer', rootUri: '../analyzer-13.0.0', packageUri: 'lib/' }] }));
    assert.throws(() => helperPackages(root, { flutterRoot: null }), (e) => e instanceof DartError && /analyzer 14\.x/.test(e.message) && /13\.0\.0/.test(e.message));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Dart fixture: instrumented collection matches the hand-checked input, schema and report', { skip: need(hasDart, 'dart') }, async (t) => {
  const { root, resolved, why } = fixture('dart');
  try {
    if (!resolved) return t.skip(why);
    const expected = JSON.parse(readFileSync(join(root, 'expected.json'), 'utf8'));
    const input = await collectDart({ root, runs: 2 });
    assert.deepEqual(match(expected, input), []);
    assert.deepEqual(validate(schemas.input, input), []);
    const { report, exit } = run('report', { input }, {}, {}, schemas);
    assert.equal(exit, 0, JSON.stringify(report.diagnostics));
    assert.ok(input.tests.filter((x) => x.status !== 'skipped').every((x) => x.durationsMs.length === 2 && x.runStatuses.length === 2));
    assert.equal(input.coverage.unstable, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Dart: a test file that runs another test file\'s main installs the hooks once and files its tests under itself', { skip: need(hasDart, 'dart') }, async (t) => {
  const outer = "import 'package:test/test.dart';\nimport 'calc_test.dart' as calc;\n\nvoid main() {\n  group('again', calc.main);\n}\n";
  const { root, resolved, why } = fixture('dart', { extra: [['test/outer_test.dart', outer]] });
  try {
    if (!resolved) return t.skip(why);
    const input = await collectDart({ root, runs: 1 });
    const again = input.tests.filter((x) => x.file === 'test/outer_test.dart');
    assert.equal(again.length, 7);
    assert.ok(again.some((x) => x.id === 'test/outer_test.dart::again > adds'));
    assert.deepEqual(input.coverage.byTest['test/outer_test.dart::again > adds'], { 'lib/calc.dart': '2' });
    assert.deepEqual(input.coverage.byTest['test/calc_test.dart::adds'], { 'lib/calc.dart': '2' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Dart: a #! script, @TestOn metadata, a test skipped while running and a retried test all collect', { skip: need(hasDart, 'dart') }, async (t) => {
  const tool = '#!/usr/bin/env dart\nint twice(int n) => n * 2;\nvoid main() => print(twice(2));\n';
  const edge = "@TestOn('vm')\nimport 'package:test/test.dart';\nimport '../bin/tool.dart' as tool;\n\nvar tries = 0;\nvoid main() {\n  test('twice', () => expect(tool.twice(2), 4));\n  test('skipped while running', () { markTestSkipped('later'); });\n  test('flaky', () { tries++; expect(tries, 2); }, retry: 1);\n}\n";
  const { root, resolved, why } = fixture('dart', { extra: [['bin/tool.dart', tool], ['test/edge_test.dart', edge]] });
  try {
    if (!resolved) return t.skip(why);
    const input = await collectDart({ root, runs: 1 });
    assert.equal(input.sources['bin/tool.dart'].coverable, '2-3');
    assert.deepEqual(input.coverage.byTest['test/edge_test.dart::twice'], { 'bin/tool.dart': '2' });
    assert.equal(input.tests.find((x) => x.id === 'test/edge_test.dart::skipped while running').status, 'skipped');
    assert.equal(input.tests.find((x) => x.id === 'test/edge_test.dart::flaky').status, 'passed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Dart fixture: fault testing in one switched build, with the answers the tests imply', { skip: need(hasDart, 'dart') }, async (t) => {
  const { root, resolved, why } = fixture('dart');
  try {
    if (!resolved) return t.skip(why);
    const input = await collectDart({ root, runs: 1 });
    const logs = [];
    const mutation = await mutateDart({ root, input, config: { tiers: { critical: ['lib/calc.dart'] } }, scope: { critical: true }, log: (m) => logs.push(m) });
    assert.ok(logs.some((l) => /switched build/.test(l) && /0 compile-invalid/.test(l)), logs.join('\n'));
    const by = (line, operator) => mutation.mutants.filter((m) => m.line === line && m.operator === operator).map((m) => m.status);
    assert.deepEqual(by(2, 'arith'), ['killed']);
    // clamp's tests only assert that the result lies in 0-10: replacing a returned bound with 0 goes unnoticed.
    assert.deepEqual(by(6, 'return-value'), ['survived']);
    assert.deepEqual(by(11, 'return-value'), ['survived']);
    assert.deepEqual(by(5, 'cmp-flip'), ['killed']);
    // isEven's only test fails, so it catches nothing; untested() has no tests.
    assert.deepEqual(by(15, 'cmp-flip'), ['no-coverage']);
    assert.deepEqual(by(28, 'return-value'), ['no-coverage']);
    const killed = mutation.mutants.find((m) => m.line === 2);
    assert.deepEqual(killed.killedBy, ['test/calc_test.dart::adds']);
    assert.deepEqual(killed.killKinds, { 'test/calc_test.dart::adds': 'assertion' });
    assert.deepEqual(validate(schemas.input, { ...input, mutation }), []);
    // K15: a rerun given every reusable row answers from them and runs nothing for those faults.
    const reusable = mutation.mutants.filter((m) => ['killed', 'survived', 'no-coverage'].includes(m.status));
    const again = [];
    const second = await mutateDart({ root, input, config: { tiers: { critical: ['lib/calc.dart'] } },
      scope: { critical: true, reuse: Object.fromEntries(reusable.map((m) => [m.id, m])) }, log: (m) => again.push(m) });
    assert.ok(again.some((l) => l.includes(`, ${reusable.length} reused`)), again.join('\n'));
    assert.deepEqual(second.mutants.map((m) => [m.id, m.status]), mutation.mutants.map((m) => [m.id, m.status]));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Flutter fixture: widget tests are measured and fault-tested in flutter_tester', { skip: need(hasFlutter, 'flutter') }, async (t) => {
  const { root, resolved, why } = fixture('flutter', { tool: flutter });
  try {
    if (!resolved) return t.skip(why);
    const input = await collectDart({ root, runs: 1 });
    assert.match(input.runtime.version, /^\d+\.\d+\.\d+\+flutter\.\d+\.\d+\.\d+$/);
    assert.deepEqual(input.tests.map((x) => [x.id, x.status]), [
      ['test/flutter_sample_test.dart::doubles', 'passed'],
      ['test/flutter_sample_test.dart::tapping counts', 'passed'],
    ]);
    assert.deepEqual(input.coverage.byTest['test/flutter_sample_test.dart::doubles'], { 'lib/flutter_sample.dart': '3' });
    // The tap handler and setState (13-17) and build (20-25); `int count = 0;` (12) is a literal initializer, not code.
    assert.equal(input.coverage.byTest['test/flutter_sample_test.dart::tapping counts']['lib/flutter_sample.dart'], '3,8,13-17,20-25');
    assert.equal(input.sources['lib/flutter_sample.dart'].coverable, '3,8,13-17,20-25');
    const mutation = await mutateDart({ root, input, config: { tiers: { critical: ['lib/**'] } }, scope: { critical: true } });
    const removal = mutation.mutants.find((m) => m.operator === 'remove-call');
    assert.equal(removal.status, 'killed');
    assert.deepEqual(removal.killedBy, ['test/flutter_sample_test.dart::tapping counts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
