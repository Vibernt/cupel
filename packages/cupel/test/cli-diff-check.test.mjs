import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveConfig } from '../src/engine/config.mjs';
import { loadConfig, loadSchemas, projectRoot, readJson } from '../src/cli/context.mjs';
import { CliError, EXIT_FAILED, EXIT_OK, EXIT_USAGE, environment, usage } from '../src/cli/errors.mjs';
import { loadModule } from '../src/cli/collect.mjs';
import { previousInput } from '../src/mutate/reuse.mjs';
import { collectNode } from '../src/collect/node/index.mjs';
import {
  DIFF_NOTICE,
  diffCommand,
  formatDiffReport,
  selectTestFilesFromMap,
  summarizeDiffCoverage,
  summarizeDiffMutation,
} from '../src/cli/diff-check.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

function makeProject(files, { git = true } = {}) {
  mkdirSync(join(REPO, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(REPO, '.scratch/diff-check-'));
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
  if (git) {
    const runGit = (args) => {
      const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    };
    runGit(['init', '-q']);
    runGit(['config', 'user.name', 'Cupel Test']);
    runGit(['config', 'user.email', 'cupel-test@example.com']);
    runGit(['add', '-A']);
    runGit(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'initial']);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Builds a Context-compatible object matching packages/cupel/src/cli/main.mjs. */
async function runDiff(options, { cwd, env = { ...process.env, NO_COLOR: '1' }, colour = false } = {}) {
  let out = '';
  let err = '';
  const schemas = loadSchemas();
  let cachedRoot;
  let cachedConfig;
  let cachedPrev;
  const ctx = {
    command: 'diff',
    o: { ...options },
    positionals: [],
    cwd,
    env,
    schemas,
    skipped: [],
    io: {
      cwd,
      env,
      colour,
      out: (s) => { out += s; },
      err: (s) => { err += s; },
    },
    log: options.quiet ? () => {} : (msg) => { err += `cupel: ${msg}\n`; },
    get root() {
      cachedRoot ??= this.o.root ? resolve(this.cwd, this.o.root) : projectRoot(this.cwd);
      return cachedRoot;
    },
    get config() {
      cachedConfig ??= loadConfig(this.root, this.cwd, this.o.config);
      return cachedConfig;
    },
    path(p) {
      return resolve(this.cwd, p);
    },
    readInput(p) {
      return readJson(this.path(p), 'input');
    },
    runs() {
      const r = this.o.runs;
      if (r === undefined) return 2;
      if (!/^[1-9][0-9]*$/.test(String(r)) || !Number.isSafeInteger(Number(r))) {
        throw usage(`--runs needs a positive safe integer, got ${JSON.stringify(r)}`);
      }
      return Number(r);
    },
    effective() {
      return effectiveConfig(this.config, this.schemas.config);
    },
    previous() {
      if (cachedPrev === undefined) {
        const off = !!this.o['no-reuse'];
        try {
          cachedPrev = previousInput({
            file: this.o.reuse === undefined ? undefined : this.path(this.o.reuse),
            off,
            root: this.root,
            log: this.log,
          });
        } catch (e) {
          throw usage(`--reuse: ${e.message}`);
        }
      }
      return cachedPrev;
    },
    ownFiles() {
      return [this.o.reuse, this.o.out].filter((p) => p !== undefined).map((p) => this.path(p));
    },
    async mutator() {
      if (this.o['no-mutation']) return null;
      const m = await loadModule('mutator', this.env);
      if (!m) throw environment('mutation not available; use --no-mutation only when intentionally collecting without it');
      return m;
    },
  };
  const exit = await diffCommand(ctx);
  return { exit, out, err };
}

async function writeSavedInput(root, config) {
  const input = await collectNode({ root, config, runs: 1 });
  mkdirSync(join(root, '.cupel'), { recursive: true });
  writeFileSync(join(root, '.cupel', 'input.json'), JSON.stringify(input));
  return input;
}

const PRICE_SOURCE = [
  'export function discountPrice(total, qty) {',
  '  if (qty > 10) {',
  '    return total * 0.9;',
  '  }',
  '  return total;',
  '}',
  '',
].join('\n');

const PRICE_TEST_STRONG = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { discountPrice } from '../src/price.mjs';",
  '',
  "test('discountPrice applies 10% discount only above 10 items', () => {",
  '  assert.equal(discountPrice(100, 10), 100);',
  '  assert.equal(discountPrice(100, 11), 90);',
  '  assert.equal(discountPrice(100, 1), 100);',
  '});',
  '',
].join('\n');

const PRICE_TEST_WEAK = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { discountPrice } from '../src/price.mjs';",
  '',
  "test('discountPrice runs without boundary assertion', () => {",
  '  assert.ok(discountPrice(100, 20) > 0);',
  '  assert.ok(discountPrice(100, 1) > 0);',
  '});',
  '',
].join('\n');

const OTHER_SOURCE = 'export const double = (n) => n * 2;\n';

function unrelatedTestWithSentinel(sentinelPath) {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { writeFileSync } from 'node:fs';",
    "import { double } from '../src/other.mjs';",
    '',
    "test('unrelated slow test marks sentinel if executed', () => {",
    `  writeFileSync(${JSON.stringify(sentinelPath)}, 'RAN');`,
    '  assert.equal(double(4), 8);',
    '});',
    '',
  ].join('\n');
}

// ---- Unit tests for pure helpers ----

test('selectTestFilesFromMap selects covering tests + changed test files and falls back when unmapped', () => {
  const savedInput = {
    kind: 'input',
    tests: [
      { id: 'tests/a.test.mjs::t1', file: 'tests/a.test.mjs', status: 'passed' },
      { id: 'tests/b.test.mjs::t2', file: 'tests/b.test.mjs', status: 'passed' },
      { id: 'tests/deleted.test.mjs::t3', file: 'tests/deleted.test.mjs', status: 'passed' },
    ],
    coverage: {
      byTest: {
        'tests/a.test.mjs::t1': { 'src/a.mjs': '1-5' },
        'tests/b.test.mjs::t2': { 'src/b.mjs': '1-3' },
        'tests/deleted.test.mjs::t3': { 'src/a.mjs': '1-5' },
      },
      setup: {
        'tests/c.test.mjs': { 'src/c.mjs': '1' },
      },
    },
  };
  const suite = ['tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs'];

  // Covers src/a.mjs only -> skips deleted.test.mjs and tests/b.test.mjs
  const hit = selectTestFilesFromMap(savedInput, ['src/a.mjs'], suite);
  assert.equal(hit.usedCoverageMap, true);
  assert.deepEqual(hit.selectedTestFiles, ['tests/a.test.mjs']);

  // Also includes setup-covering file and changed test file
  const withChangedTest = selectTestFilesFromMap(savedInput, ['src/c.mjs', 'tests/b.test.mjs'], suite);
  assert.equal(withChangedTest.usedCoverageMap, true);
  assert.deepEqual(withChangedTest.selectedTestFiles, ['tests/b.test.mjs', 'tests/c.test.mjs']);

  // Uncovered/unknown source -> falls back (usedCoverageMap: false) so no test is silently skipped
  const miss = selectTestFilesFromMap(savedInput, ['src/unknown.mjs'], suite);
  assert.equal(miss.usedCoverageMap, false);
  assert.deepEqual(miss.selectedTestFiles, []);

  // Missing saved input -> falls back cleanly
  const noMap = selectTestFilesFromMap(null, ['src/a.mjs'], suite);
  assert.equal(noMap.usedCoverageMap, false);
  assert.deepEqual(noMap.selectedTestFiles, []);
});

test('summarizeDiffCoverage and summarizeDiffMutation compute deterministic summaries', () => {
  const input = {
    sources: {
      'src/a.mjs': { coverable: '1-6' },
      'src/unmeasured.jsx': { coverable: '', unmeasured: 'not loaded' },
    },
    coverage: {
      byTest: { 'tests/a.test.mjs::ok': { 'src/a.mjs': '1-4' } },
      setup: { 'tests/a.test.mjs': { 'src/a.mjs': '1' } },
    },
  };
  const cov = summarizeDiffCoverage(input, { 'src/a.mjs': '2-6', 'src/unmeasured.jsx': '1-2', 'README.md': '1' });
  assert.deepEqual(cov.changedSources, ['src/a.mjs', 'src/unmeasured.jsx']);
  assert.deepEqual(cov.coverage, { changedLines: 5, covered: 3, uncovered: { 'src/a.mjs': '5-6' } });

  const mut = summarizeDiffMutation({
    sampled: false,
    mutants: [
      { id: 'm2', source: 'src/b.mjs', line: 10, operator: 'arith', status: 'survived', description: 'replace `+` with `-`' },
      { id: 'm1', source: 'src/a.mjs', line: 4, operator: 'boundary', status: 'survived', description: 'replace `>` with `>=`' },
      { id: 'm3', source: 'src/a.mjs', line: 2, operator: 'cmp-flip', status: 'killed' },
      { id: 'm4', source: 'src/a.mjs', line: 3, operator: 'logical', status: 'timeout' },
      { id: 'm5', source: 'src/a.mjs', line: 5, operator: 'arith', status: 'no-coverage' },
      { id: 'm6', source: 'src/a.mjs', line: 6, operator: 'arith', status: 'error' },
    ],
  });
  assert.equal(mut.total, 6);
  assert.equal(mut.killed, 1);
  assert.equal(mut.caught, 1);
  assert.equal(mut.timeouts, 1);
  assert.equal(mut.unnoticed, 2);
  assert.equal(mut.noCoverage, 1);
  assert.equal(mut.errors, 1);
  assert.equal(mut.evaluated, 5);
  assert.equal(mut.strictKillRate, 20);
  assert.deepEqual(mut.timedOut.map((t) => t.id), ['m4']);
  assert.deepEqual(mut.survivors.map((s) => `${s.source}:${s.line}`), ['src/a.mjs:4', 'src/b.mjs:10']);

  const text = formatDiffReport({
    kind: 'diff',
    scoped: true,
    wholeGuardPass: false,
    notice: DIFF_NOTICE,
    base: 'HEAD',
    changedSources: ['src/a.mjs'],
    selectedTestFiles: ['tests/a.test.mjs'],
    usedCoverageMap: true,
    coverage: cov.coverage,
    mutation: mut,
    pass: false,
  }, false, { totalTestFiles: 40, coverageMapLabel: '.cupel/input.json' });
  assert.match(text, /scoped diff check \(not a whole-suite guard\)/);
  assert.match(text, /ran 1 of 40 test files via \.cupel\/input\.json/);
  assert.match(text, /1\/6 killed, 1 timeout \(not counted as killed\), 2 unnoticed, 1 no-coverage, 1 error, strict kill rate 20%/);
  assert.match(text, /timed-out faults \(1, unproven\):/);
  assert.match(text, /src\/a\.mjs:5-6/);
  assert.match(text, /src\/a\.mjs:4\s+replace `>` with `>=`/);
  assert.match(text, /diff failed/);
});

// ---- End-to-end tests ----

test('fast coverage-map selection runs ONLY the covering test file and skips unrelated tests', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'src/other.mjs': OTHER_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  const sentinel = join(p.root, '.scratch-unrelated-ran');
  writeFileSync(join(p.root, 'tests/unrelated.test.mjs'), unrelatedTestWithSentinel(sentinel));
  spawnSync('git', ['add', '-A'], { cwd: p.root });
  spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'add unrelated test'], { cwd: p.root });

  // Generate saved .cupel/input.json (which runs both test files once) and remove sentinel.
  await writeSavedInput(p.root, cfg);
  assert.equal(existsSync(sentinel), true, 'initial full collection should have run unrelated test');
  rmSync(sentinel, { force: true });

  // Edit ONLY src/price.mjs (keep strong assertions valid).
  writeFileSync(join(p.root, 'src/price.mjs'), [
    'export function discountPrice(total, qty) {',
    '  if (qty > 10) {',
    '    return total * 0.9; // updated discount calculation',
    '  }',
    '  return total;',
    '}',
    '',
  ].join('\n'));

  const res = await runDiff({ root: p.root, json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_OK, res.err);
  const report = JSON.parse(res.out);
  assert.equal(report.kind, 'diff');
  assert.equal(report.scoped, true);
  assert.equal(report.wholeGuardPass, false);
  assert.equal(report.notice, DIFF_NOTICE);
  assert.equal(report.base, 'HEAD');
  assert.deepEqual(report.changedSources, ['src/price.mjs']);
  assert.deepEqual(report.selectedTestFiles, ['tests/price.test.mjs']);
  assert.equal(report.usedCoverageMap, true);
  assert.equal(report.coverage.changedLines, 1);
  assert.equal(report.coverage.covered, 1);
  assert.deepEqual(report.coverage.uncovered, {});
  assert.ok(report.mutation.total >= 1);
  assert.equal(report.mutation.unnoticed, 0);
  assert.equal(report.pass, true);

  // Critical proof: unrelated.test.mjs was NEVER executed during cupel diff!
  assert.equal(existsSync(sentinel), false, 'unrelated test file must not execute when coverage map narrows selection');

  // Verify human output mentions `ran 1 of 2 test files via .cupel/input.json`.
  const human = await runDiff({ root: p.root, quiet: true }, { cwd: p.root });
  assert.equal(human.exit, EXIT_OK, human.err);
  assert.match(human.out, /scoped diff check \(not a whole-suite guard\)/);
  assert.match(human.out, /ran 1 of 2 test files via \.cupel\/input\.json/);
  assert.match(human.out, /diff passed/);
  assert.equal(existsSync(sentinel), false);
});

test('detects surviving mutants on weakened tests, exits 1 with readable description and wholeGuardPass: false', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_WEAK,
  });
  t.after(p.cleanup);

  await writeSavedInput(p.root, cfg);

  // Modify the condition and return line so mutants are planted on lines 2-3.
  writeFileSync(join(p.root, 'src/price.mjs'), [
    'export function discountPrice(total, qty) {',
    '  if (qty > 10) { // changed',
    '    return total * 0.9; // changed',
    '  }',
    '  return total;',
    '}',
    '',
  ].join('\n'));

  const res = await runDiff({ root: p.root, json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_FAILED);
  const report = JSON.parse(res.out);
  assert.equal(report.kind, 'diff');
  assert.equal(report.scoped, true);
  assert.equal(report.wholeGuardPass, false);
  assert.equal(report.pass, false);
  assert.ok(report.mutation.unnoticed > 0, 'expected surviving mutants on weakened test');
  assert.equal(report.mutation.survivors.length, report.mutation.unnoticed);
  for (const s of report.mutation.survivors) {
    assert.equal(s.source, 'src/price.mjs');
    assert.ok(s.line === 2 || s.line === 3);
    assert.ok(typeof s.description === 'string' && s.description.length > 0, 'survivor must have readable description');
    assert.ok(typeof s.id === 'string' && s.id.length > 0);
    assert.ok(typeof s.operator === 'string' && s.operator.length > 0);
  }

  const human = await runDiff({ root: p.root, quiet: true }, { cwd: p.root });
  assert.equal(human.exit, EXIT_FAILED);
  assert.match(human.out, /scoped diff check \(not a whole-suite guard\)/);
  assert.match(human.out, /surviving faults/);
  assert.match(human.out, /src\/price\.mjs:(2|3)/);
  assert.match(human.out, /diff failed/);
});

test('clean pass when all changed-line faults are caught (exits 0, wholeGuardPass still false)', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  // No .cupel/input.json -> verifies full-suite fallback works cleanly too.
  writeFileSync(join(p.root, 'src/price.mjs'), [
    'export function discountPrice(total, qty) {',
    '  if (qty > 10) { // modified',
    '    return total * 0.9;',
    '  }',
    '  return total;',
    '}',
    '',
  ].join('\n'));

  const res = await runDiff({ root: p.root, json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_OK, res.err);
  const report = JSON.parse(res.out);
  assert.equal(report.usedCoverageMap, false);
  assert.deepEqual(report.selectedTestFiles, ['tests/price.test.mjs']);
  assert.equal(report.coverage.changedLines, 1);
  assert.equal(report.coverage.covered, 1);
  assert.ok(report.mutation.total >= 2);
  assert.equal(report.mutation.caught, report.mutation.total);
  assert.equal(report.mutation.unnoticed, 0);
  assert.equal(report.pass, true);
  assert.equal(report.wholeGuardPass, false);
});

test('--files mode mutates all coverable lines without requiring git', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  }, { git: false });
  t.after(p.cleanup);

  const res = await runDiff({ root: p.root, files: ['src/price.mjs'], json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_OK, res.err);
  const report = JSON.parse(res.out);
  assert.equal(report.base, null);
  assert.equal(report.scoped, true);
  assert.equal(report.wholeGuardPass, false);
  assert.deepEqual(report.changedSources, ['src/price.mjs']);
  assert.ok(report.coverage.changedLines >= 3, 'all coverable lines of the file should be in scope');
  assert.equal(report.coverage.covered, report.coverage.changedLines);
  assert.ok(report.mutation.total >= 3);
  assert.equal(report.mutation.unnoticed, 0);
  assert.equal(report.pass, true);
});

test('empty diff exits 0 cleanly without running tests', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  const res = await runDiff({ root: p.root, json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_OK, res.err);
  const report = JSON.parse(res.out);
  assert.equal(report.kind, 'diff');
  assert.equal(report.scoped, true);
  assert.equal(report.wholeGuardPass, false);
  assert.deepEqual(report.changedSources, []);
  assert.deepEqual(report.selectedTestFiles, []);
  assert.equal(report.usedCoverageMap, false);
  assert.deepEqual(report.coverage, { changedLines: 0, covered: 0, uncovered: {} });
  assert.equal(report.pass, true);

  const human = await runDiff({ root: p.root, quiet: true }, { cwd: p.root });
  assert.equal(human.exit, EXIT_OK, human.err);
  assert.match(human.out, /scoped diff check \(not a whole-suite guard\)/);
  assert.match(human.out, /0 changed source lines in scope/);
});

test('uncovered changed lines fail with exit 1 even with --no-mutation', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  writeFileSync(join(p.root, 'src/price.mjs'), [
    'export function discountPrice(total, qty) {',
    '  if (qty > 10) {',
    '    return total * 0.9;',
    '  }',
    '  if (qty < 0) {',
    '    return 0;',
    '  }',
    '  return total;',
    '}',
    '',
  ].join('\n'));

  const res = await runDiff({ root: p.root, 'no-mutation': true, json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_FAILED);
  const report = JSON.parse(res.out);
  assert.equal(report.pass, false);
  assert.equal(report.mutation, null);
  assert.ok(report.coverage.changedLines > report.coverage.covered);
  assert.match(report.coverage.uncovered['src/price.mjs'], /^6(?:-7)?$/);
});

test('--max-mutants caps mutants and --input uses explicit coverage map path', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'src/other.mjs': OTHER_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  const sentinel = join(p.root, '.scratch-custom-input-sentinel');
  writeFileSync(join(p.root, 'tests/unrelated.test.mjs'), unrelatedTestWithSentinel(sentinel));
  spawnSync('git', ['add', '-A'], { cwd: p.root });
  spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'add unrelated'], { cwd: p.root });

  // Write saved coverage map to a custom path (NOT .cupel/input.json).
  const full = await collectNode({ root: p.root, config: cfg, runs: 1 });
  const customMap = join(p.root, 'custom-map.json');
  writeFileSync(customMap, JSON.stringify(full));
  rmSync(sentinel, { force: true });

  const res = await runDiff({
    root: p.root,
    files: ['src/price.mjs'],
    input: 'custom-map.json',
    'max-mutants': '1',
    json: true,
    quiet: true,
  }, { cwd: p.root });
  assert.equal(res.exit, EXIT_OK, res.err);
  const report = JSON.parse(res.out);
  assert.equal(report.usedCoverageMap, true);
  assert.deepEqual(report.selectedTestFiles, ['tests/price.test.mjs']);
  assert.equal(report.mutation.total, 1);
  assert.equal(report.mutation.sampled, true);
  assert.equal(existsSync(sentinel), false, 'explicit --input must skip unrelated test file');
});

test('failing test exits 1 and skips mutation cleanly', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  // Break the implementation so the existing test fails.
  writeFileSync(join(p.root, 'src/price.mjs'), [
    'export function discountPrice(total, qty) {',
    '  if (qty > 10) {',
    '    return total * 0.5;',
    '  }',
    '  return total;',
    '}',
    '',
  ].join('\n'));

  const res = await runDiff({ root: p.root, json: true, quiet: true }, { cwd: p.root });
  assert.equal(res.exit, EXIT_FAILED);
  const report = JSON.parse(res.out);
  assert.equal(report.pass, false);
  assert.equal(report.mutation, null);
  assert.ok(Array.isArray(report.failedTests) && report.failedTests.length === 1);
});

test('validates conflicting and invalid options with EXIT_USAGE', async (t) => {
  const cfg = { runners: { node: { tests: 'tests/**/*.test.mjs' } } };
  const p = makeProject({
    'cupel.json': JSON.stringify(cfg),
    'src/price.mjs': PRICE_SOURCE,
    'tests/price.test.mjs': PRICE_TEST_STRONG,
  });
  t.after(p.cleanup);

  await assert.rejects(
    () => runDiff({ root: p.root, base: 'HEAD', files: ['src/price.mjs'] }, { cwd: p.root }),
    (e) => e instanceof CliError && e.exit === EXIT_USAGE,
  );
  await assert.rejects(
    () => runDiff({ root: p.root, runs: '0' }, { cwd: p.root }),
    (e) => e instanceof CliError && e.exit === EXIT_USAGE,
  );
  await assert.rejects(
    () => runDiff({ root: p.root, 'max-mutants': '-2' }, { cwd: p.root }),
    (e) => e instanceof CliError && e.exit === EXIT_USAGE,
  );
  await assert.rejects(
    () => runDiff({ root: p.root, files: ['src/does-not-exist.mjs'] }, { cwd: p.root }),
    (e) => e instanceof CliError && e.exit === EXIT_USAGE,
  );
});
