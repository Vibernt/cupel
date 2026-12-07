// Tests for the pure, deterministic SARIF 2.1.0 formatter (packages/cupel/src/cli/sarif.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { run } from '../src/engine/index.mjs';
import { cmp } from '../src/engine/order.mjs';
import { formatSarif, parseMutantId, RULES, SARIF_SCHEMA, SARIF_VERSION } from '../src/cli/sarif.mjs';
import { go, input, t, mutant, schemas } from './engine-helpers.mjs';

const SPEC = fileURLToPath(new URL('../../../spec/', import.meta.url));
const CASES = `${SPEC}conformance/cases/`;
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function runCase(dirName) {
  const p = (f) => `${CASES}${dirName}/${f}`;
  const read = (f) => JSON.parse(readFileSync(p(f), 'utf8'));
  const c = read('case.json');
  const inputs = existsSync(p('base.json'))
    ? { base: read('base.json'), head: read('head.json') }
    : { input: read('input.json') };
  if (existsSync(p('assertions.json'))) inputs.assertions = read('assertions.json');
  const config = existsSync(p('config.json')) ? read('config.json') : {};
  const { report, exit } = run(c.command, inputs, config, c.args ?? {}, schemas);
  return { c, report, exit };
}

/** Asserts core SARIF 2.1.0 structural, ordering, completeness, and D5 invariants. */
function assertValidSarif(sarif, { expectedVersion = PKG.version } = {}) {
  assert.equal(sarif.$schema, SARIF_SCHEMA);
  assert.equal(sarif.version, SARIF_VERSION);
  assert.ok(Array.isArray(sarif.runs) && sarif.runs.length === 1);

  const [sarifRun] = sarif.runs;
  const driver = sarifRun.tool?.driver;
  assert.equal(driver?.name, 'Cupel');
  assert.equal(driver?.version, expectedVersion);
  assert.equal(driver?.informationUri, 'https://vibernt.github.io/cupel/');
  assert.ok(Array.isArray(driver.rules));
  assert.ok(Array.isArray(sarifRun.results));

  // Rules are unique and sorted in code-point order.
  const ruleMap = new Map();
  for (let i = 0; i < driver.rules.length; i++) {
    const r = driver.rules[i];
    assert.equal(typeof r.id, 'string');
    assert.ok(!ruleMap.has(r.id), `duplicate rule ${r.id}`);
    ruleMap.set(r.id, i);
    if (i > 0) assert.ok(cmp(driver.rules[i - 1].id, r.id) < 0, `rules not sorted: ${driver.rules[i - 1].id} vs ${r.id}`);
    assert.ok(typeof r.shortDescription?.text === 'string' && r.shortDescription.text.length > 0);
    assert.ok(['error', 'warning', 'note'].includes(r.defaultConfiguration?.level));
    assertNoDeletionAdvice(r.shortDescription.text, `rule ${r.id} shortDescription`);
    if (r.fullDescription?.text) assertNoDeletionAdvice(r.fullDescription.text, `rule ${r.id} fullDescription`);
  }

  // Every result references an existing rule and has valid locations & sorting.
  const locKey = (res) => {
    const phys = res.locations?.[0]?.physicalLocation;
    return [
      res.ruleId,
      phys?.artifactLocation?.uri ?? '',
      phys?.region?.startLine ?? 0,
      phys?.region?.startColumn ?? 0,
      res.message.text,
    ];
  };
  for (let i = 0; i < sarifRun.results.length; i++) {
    const res = sarifRun.results[i];
    assert.ok(ruleMap.has(res.ruleId), `result ruleId ${res.ruleId} missing from driver.rules`);
    assert.equal(res.ruleIndex, ruleMap.get(res.ruleId), `ruleIndex mismatch for ${res.ruleId}`);
    assert.ok(['error', 'warning', 'note'].includes(res.level));
    assert.ok(typeof res.message?.text === 'string' && res.message.text.length > 0);
    assertNoDeletionAdvice(res.message.text, `result ${res.ruleId} message`);

    for (const loc of res.locations ?? []) {
      const phys = loc.physicalLocation;
      assert.ok(typeof phys?.artifactLocation?.uri === 'string' && phys.artifactLocation.uri.length > 0);
      assert.ok(!phys.artifactLocation.uri.includes('\\'), 'SARIF URI must use forward slashes');
      if (phys.region) {
        assert.ok(Number.isInteger(phys.region.startLine) && phys.region.startLine >= 1);
        if (phys.region.startColumn !== undefined) {
          assert.ok(Number.isInteger(phys.region.startColumn) && phys.region.startColumn >= 1);
        }
      }
    }
    if (i > 0) {
      const prev = locKey(sarifRun.results[i - 1]);
      const curr = locKey(res);
      const order = cmp(prev[0], curr[0]) || cmp(prev[1], curr[1]) || (prev[2] - curr[2]) || (prev[3] - curr[3]) || cmp(prev[4], curr[4]);
      assert.ok(order <= 0, `results out of deterministic order at index ${i}`);
    }
  }
}

/** D5: no rule description or message may advise deleting, removing, or retiring a test. */
function assertNoDeletionAdvice(text, context) {
  assert.doesNotMatch(
    text,
    /\b(delete|remove|retire|drop)\s+(this|the|these|redundant|unused|duplicate)?\s*tests?\b/i,
    `D5 violation in ${context}: ${text}`,
  );
  assert.doesNotMatch(
    text,
    /\b(should|can|consider)\s+(be\s+)?(deleted|removed|retired|dropped)\b/i,
    `D5 violation in ${context}: ${text}`,
  );
}

test('parseMutantId parses <source>:<line>:<col>:<operator>... and handles synthetic ids', () => {
  assert.deepEqual(
    parseMutantId('src/calc.mjs:14:9:boundary:a1b2c3d4'),
    { source: 'src/calc.mjs', line: 14, col: 9 },
  );
  assert.deepEqual(
    parseMutantId('src/nested/auth.ts:102:15:cmp-flip:deadbeef'),
    { source: 'src/nested/auth.ts', line: 102, col: 15 },
  );
  assert.deepEqual(
    parseMutantId('src/a.mjs:3:cmp-flip:abc123'),
    { source: 'src/a.mjs', line: 3, col: null },
  );
  assert.equal(parseMutantId('m1'), null);
  assert.equal(parseMutantId(''), null);
});

test('audit: wrong tests map to exact SARIF rules, levels, and file locations', () => {
  const { report } = runCase('098-audit-wrong-tests');
  const sarif = formatSarif('audit', report, { version: PKG.version });
  assertValidSarif(sarif);

  const results = sarif.runs[0].results;
  const byRule = (id) => results.filter((r) => r.ruleId === id);

  assert.equal(byRule('cupel/test-fails').length, 1);
  assert.equal(byRule('cupel/test-fails')[0].level, 'error');
  assert.equal(byRule('cupel/test-fails')[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/a.test.mjs');

  assert.equal(byRule('cupel/test-flaky').length, 1);
  assert.equal(byRule('cupel/test-flaky')[0].level, 'warning');
  assert.equal(byRule('cupel/test-flaky')[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/c.test.mjs');

  assert.equal(byRule('cupel/no-assertion').length, 1);
  assert.equal(byRule('cupel/no-assertion')[0].level, 'warning');
  assert.equal(byRule('cupel/no-assertion')[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/d.test.mjs');

  assert.equal(byRule('cupel/brittle-pin').length, 1);
  assert.equal(byRule('cupel/brittle-pin')[0].level, 'warning');
  assert.equal(byRule('cupel/brittle-pin')[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/d.test.mjs');
  assert.match(byRule('cupel/brittle-pin')[0].message.text, /source-text/);

  assert.equal(byRule('cupel/tautology').length, 1);
  assert.equal(byRule('cupel/tautology')[0].level, 'warning');
  assert.equal(byRule('cupel/tautology')[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/e.test.mjs');

  assert.equal(byRule('cupel/test-skipped').length, 1);
  assert.equal(byRule('cupel/test-skipped')[0].level, 'note');
  assert.equal(byRule('cupel/test-skipped')[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/b.test.mjs');
});

test('audit: falseTests maps surviving mutants (with description & col), catches-nothing, and catches-only-by-panic', () => {
  const { report } = runCase('100-audit-false-tests');
  const sarif = formatSarif('audit', report, { version: PKG.version });
  assertValidSarif(sarif);

  const results = sarif.runs[0].results;
  const unnoticed = results.filter((r) => r.ruleId === 'cupel/unnoticed-fault');
  assert.equal(unnoticed.length, 1);
  assert.equal(unnoticed[0].level, 'warning');
  assert.equal(unnoticed[0].locations[0].physicalLocation.artifactLocation.uri, 'src/a.mjs');
  assert.deepEqual(unnoticed[0].locations[0].physicalLocation.region, { startLine: 3 });
  assert.match(unnoticed[0].message.text, /replace > with >=/);

  const nothing = results.filter((r) => r.ruleId === 'cupel/catches-nothing');
  assert.equal(nothing.length, 1);
  assert.equal(nothing[0].level, 'warning');
  assert.equal(nothing[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/a.test.mjs');

  const panic = results.filter((r) => r.ruleId === 'cupel/catches-only-by-panic');
  assert.equal(panic.length, 1);
  assert.equal(panic[0].level, 'warning');
  assert.equal(panic[0].locations[0].physicalLocation.artifactLocation.uri, 'tests/b.test.mjs');
});

test('audit: surviving mutant parses startColumn from id and falls back to id when description is absent', () => {
  const doc = input({
    sources: { 'src/auth.mjs': { coverable: '1-50' } },
    tests: [t('t1')],
    cov: { t1: { 'src/auth.mjs': '1-20' } },
    mutants: [
      {
        id: 'src/auth.mjs:14:9:boundary:a1b2c3d4',
        source: 'src/auth.mjs',
        line: 14,
        operator: 'boundary',
        status: 'survived',
        description: 'replace > with >= in if (age > 18)',
      },
      {
        id: 'src/auth.mjs:18:5:bool-literal:deadbeef',
        source: 'src/auth.mjs',
        line: 18,
        operator: 'bool-literal',
        status: 'survived',
      },
    ],
  });
  const { report, exit } = go('audit', { input: doc }, { tiers: { critical: ['src/auth.mjs'] } });
  assert.equal(exit, 0);
  const sarif = formatSarif('audit', report, { version: PKG.version });
  assertValidSarif(sarif);

  const unnoticed = sarif.runs[0].results.filter((r) => r.ruleId === 'cupel/unnoticed-fault');
  assert.equal(unnoticed.length, 2);

  assert.equal(unnoticed[0].locations[0].physicalLocation.artifactLocation.uri, 'src/auth.mjs');
  assert.deepEqual(unnoticed[0].locations[0].physicalLocation.region, { startLine: 14, startColumn: 9 });
  assert.match(unnoticed[0].message.text, /replace > with >= in if \(age > 18\)/);

  assert.equal(unnoticed[1].locations[0].physicalLocation.artifactLocation.uri, 'src/auth.mjs');
  assert.deepEqual(unnoticed[1].locations[0].physicalLocation.region, { startLine: 18, startColumn: 5 });
  assert.match(unnoticed[1].message.text, /src\/auth\.mjs:18:5:bool-literal:deadbeef/);

  // Critical file also has uncovered lines 21-50 -> startLine 21.
  const uncovered = sarif.runs[0].results.filter((r) => r.ruleId === 'cupel/critical-uncovered');
  assert.equal(uncovered.length, 1);
  assert.equal(uncovered[0].level, 'note');
  assert.equal(uncovered[0].locations[0].physicalLocation.artifactLocation.uri, 'src/auth.mjs');
  assert.deepEqual(uncovered[0].locations[0].physicalLocation.region, { startLine: 21 });
  assert.match(uncovered[0].message.text, /21-50/);
});

test('audit: non-critical uncovered files do not emit cupel/critical-uncovered', () => {
  const { report } = runCase('106-audit-coverage');
  const sarif = formatSarif('audit', report, { version: PKG.version });
  assertValidSarif(sarif);
  assert.equal(sarif.runs[0].results.filter((r) => r.ruleId === 'cupel/critical-uncovered').length, 0);
});

test('audit: attaches startLine to wrong entries when line or findings provide it', () => {
  const syntheticReport = {
    spec: 'cupel-spec/1',
    kind: 'report',
    command: 'audit',
    diagnostics: [],
    audit: {
      notice: 'A signal, not a verdict.',
      wrong: [
        {
          unit: 'u1',
          file: 'tests/u1.test.mjs',
          reasons: ['no-assertion', 'pinned:source-text'],
          findings: [
            { kind: 'no-assertion', line: 12 },
            { kind: 'source-text', line: 27 },
          ],
        },
      ],
      falseTests: { measured: false, units: [], unchecked: [], timeoutOnly: [] },
      overlap: [],
      combine: { groups: [], acrossFiles: [] },
      coverage: { files: [], unmeasured: [] },
      speed: { slowest: [], slowLowValue: [], mutationCostMs: null, flaky: [] },
    },
  };
  const sarif = formatSarif('audit', syntheticReport, { version: PKG.version });
  assertValidSarif(sarif);

  const noAssert = sarif.runs[0].results.find((r) => r.ruleId === 'cupel/no-assertion');
  const brittle = sarif.runs[0].results.find((r) => r.ruleId === 'cupel/brittle-pin');
  assert.deepEqual(noAssert.locations[0].physicalLocation.region, { startLine: 12 });
  assert.deepEqual(brittle.locations[0].physicalLocation.region, { startLine: 27 });
});

test('report: maps brittle-pin, slow-low-value, test-fails, and no-unique-evidence (with D5 notice)', () => {
  const brittleCase = runCase('017-brittleness');
  const brittleSarif = formatSarif('report', brittleCase.report, { version: PKG.version });
  assertValidSarif(brittleSarif);
  const pins = brittleSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/brittle-pin');
  assert.ok(pins.length >= 1);
  assert.equal(pins[0].level, 'warning');

  const slowCase = runCase('021-slow-low-value');
  const slowSarif = formatSarif('report', slowCase.report, { version: PKG.version });
  assertValidSarif(slowSarif);
  const slow = slowSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/slow-low-value');
  assert.ok(slow.length >= 1);
  assert.equal(slow[0].level, 'warning');

  const failedCase = runCase('029-failed-and-skipped');
  const failedSarif = formatSarif('report', failedCase.report, { version: PKG.version });
  assertValidSarif(failedSarif);
  const fails = failedSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/test-fails');
  assert.ok(fails.length >= 1);
  assert.equal(fails[0].level, 'error');

  const noUniqueCase = runCase('022-review-candidate-mutation-path');
  const noUniqueSarif = formatSarif('report', noUniqueCase.report, { version: PKG.version });
  assertValidSarif(noUniqueSarif);
  const notes = noUniqueSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/no-unique-evidence');
  assert.ok(notes.length >= 1);
  assert.equal(notes[0].level, 'note');
  assert.match(notes[0].message.text, /never advises deleting tests/i);
});

test('report: includes invocations.endTimeUtc only when report.generatedAt is present', () => {
  const withTs = runCase('051-ratios-and-timestamp');
  const sarifWithTs = formatSarif('report', withTs.report, { version: '1.2.3' });
  assertValidSarif(sarifWithTs, { expectedVersion: '1.2.3' });
  assert.equal(sarifWithTs.runs[0].invocations?.length, 1);
  assert.equal(sarifWithTs.runs[0].invocations[0].executionSuccessful, true);
  assert.equal(sarifWithTs.runs[0].invocations[0].endTimeUtc, '2026-10-21T00:00:00Z');

  const withoutTs = runCase('001-report-minimal');
  const sarifWithoutTs = formatSarif('report', withoutTs.report, { version: PKG.version });
  assertValidSarif(sarifWithoutTs);
  assert.equal(sarifWithoutTs.runs[0].invocations, undefined);
});

test('guard: passing guard produces zero results (even with warning diagnostics)', () => {
  const passCase = runCase('040-guard-pass');
  const passSarif = formatSarif('guard', passCase.report, { version: PKG.version });
  assertValidSarif(passSarif);
  assert.deepEqual(passSarif.runs[0].results, []);
  assert.deepEqual(passSarif.runs[0].tool.driver.rules, []);

  const warnCase = runCase('079-guard-head-single-run');
  const warnSarif = formatSarif('guard', warnCase.report, { version: PKG.version });
  assertValidSarif(warnSarif);
  assert.deepEqual(warnSarif.runs[0].results, []);
  assert.equal(warnSarif.runs[0].invocations?.[0]?.toolExecutionNotifications?.length, 1);
  assert.equal(warnSarif.runs[0].invocations[0].toolExecutionNotifications[0].descriptor.id, 'cupel/diagnostic/single-run');
});

test('guard: maps every failing guard check to its SARIF error rule and locations', () => {
  // coverage-lines + coverage-ratio
  const covLost = runCase('041-guard-coverage-lost');
  const covSarif = formatSarif('guard', covLost.report, { version: PKG.version });
  assertValidSarif(covSarif);
  const lostCov = covSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-lost-coverage');
  assert.equal(lostCov.length, 1);
  assert.equal(lostCov[0].level, 'error');
  assert.equal(lostCov[0].locations[0].physicalLocation.artifactLocation.uri, 'src/a.mjs');
  assert.deepEqual(lostCov[0].locations[0].physicalLocation.region, { startLine: 3 });
  assert.equal(covSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-coverage-drop').length, 1);

  // critical-mutation lost mutant (synthetic id)
  const mutLost = runCase('043-guard-critical-mutant-lost');
  const mutSarif = formatSarif('guard', mutLost.report, { version: PKG.version });
  assertValidSarif(mutSarif);
  const lostMut = mutSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-lost-mutant');
  assert.equal(lostMut.length, 1);
  assert.equal(lostMut[0].level, 'error');
  assert.match(lostMut[0].message.text, /m1/);

  // critical-mutation missing head mutation
  const mutMissing = runCase('044-guard-critical-mutation-missing');
  const mutMissingSarif = formatSarif('guard', mutMissing.report, { version: PKG.version });
  assertValidSarif(mutMissingSarif);
  assert.equal(mutMissingSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-lost-mutant').length, 1);

  // critical-removed & critical-downgraded
  for (const dir of ['045-guard-critical-removed', '047-guard-critical-downgraded']) {
    const c = runCase(dir);
    const s = formatSarif('guard', c.report, { version: PKG.version });
    assertValidSarif(s);
    const unapproved = s.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-unapproved-change');
    assert.ok(unapproved.length >= 1, `${dir} should emit cupel/guard-unapproved-change`);
    assert.equal(unapproved[0].level, 'error');
  }

  // head-passes
  const headFails = runCase('049-guard-head-fails');
  const headSarif = formatSarif('guard', headFails.report, { version: PKG.version });
  assertValidSarif(headSarif);
  const hf = headSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-head-fails');
  assert.ok(hf.length >= 1);
  assert.equal(hf[0].level, 'error');

  // critical-coverage (per-source and aggregate)
  const critTarget = runCase('050-guard-critical-coverage-target');
  const critTargetSarif = formatSarif('guard', critTarget.report, { version: PKG.version });
  assertValidSarif(critTargetSarif);
  const drops = critTargetSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-coverage-drop');
  assert.ok(drops.some((r) => r.locations?.[0]?.physicalLocation?.artifactLocation?.uri));

  const critAgg = runCase('053-guard-critical-aggregate');
  const critAggSarif = formatSarif('guard', critAgg.report, { version: PKG.version });
  assertValidSarif(critAggSarif);
  assert.ok(critAggSarif.runs[0].results.some((r) => r.ruleId === 'cupel/guard-coverage-drop' && /Aggregate critical coverage/.test(r.message.text)));
});

test('guard: critical-mutation extracts source, startLine, and startColumn from standard mutant ids', () => {
  const mid = 'src/billing.mjs:42:12:cmp-flip:9a8b7c6d';
  const base = input({
    sources: { 'src/billing.mjs': { coverable: '1-60', hash: 'h1' } },
    tests: [t('t1')],
    cov: { t1: { 'src/billing.mjs': '1-60' } },
    mutants: [mutant(mid, 42, ['t1'], 'killed', 'src/billing.mjs')],
  });
  const head = input({
    sources: { 'src/billing.mjs': { coverable: '1-60', hash: 'h1' } },
    tests: [t('t1')],
    cov: { t1: { 'src/billing.mjs': '1-60' } },
    mutants: [mutant(mid, 42, [], 'survived', 'src/billing.mjs')],
  });
  const { report, exit } = go('guard', { base, head }, { tiers: { critical: ['src/billing.mjs'] } });
  assert.equal(exit, 1);
  const sarif = formatSarif('guard', report, { version: PKG.version });
  assertValidSarif(sarif);

  const lost = sarif.runs[0].results.filter((r) => r.ruleId === 'cupel/guard-lost-mutant');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].level, 'error');
  assert.equal(lost[0].locations[0].physicalLocation.artifactLocation.uri, 'src/billing.mjs');
  assert.deepEqual(lost[0].locations[0].physicalLocation.region, { startLine: 42, startColumn: 12 });
});

test('check: maps weakens, fails, not-run to error and no-unique-evidence to note; adds-value yields 0 results', () => {
  const adds = runCase('036-check-all-add-value');
  const addsSarif = formatSarif('check', adds.report, { version: PKG.version });
  assertValidSarif(addsSarif);
  assert.deepEqual(addsSarif.runs[0].results, []);

  const noUnique = runCase('035-check-no-unique-evidence');
  const noUniqueSarif = formatSarif('check', noUnique.report, { version: PKG.version });
  assertValidSarif(noUniqueSarif);
  assert.equal(noUniqueSarif.runs[0].results.length, 1);
  assert.equal(noUniqueSarif.runs[0].results[0].ruleId, 'cupel/no-unique-evidence');
  assert.equal(noUniqueSarif.runs[0].results[0].level, 'note');
  assert.match(noUniqueSarif.runs[0].results[0].message.text, /never advises deleting tests/i);
  assert.ok(noUniqueSarif.runs[0].results[0].locations?.[0]?.physicalLocation?.artifactLocation?.uri);

  const weakens = runCase('037-check-weakens');
  const weakensSarif = formatSarif('check', weakens.report, { version: PKG.version });
  assertValidSarif(weakensSarif);
  assert.equal(weakensSarif.runs[0].results.length, 1);
  assert.equal(weakensSarif.runs[0].results[0].ruleId, 'cupel/check-weakens');
  assert.equal(weakensSarif.runs[0].results[0].level, 'error');
  assert.equal(weakensSarif.runs[0].results[0].relatedLocations?.[0]?.physicalLocation?.artifactLocation?.uri, 'src/a.mjs');
  assert.deepEqual(weakensSarif.runs[0].results[0].relatedLocations?.[0]?.physicalLocation?.region, { startLine: 4 });

  const failsNotRun = runCase('039-check-fails-not-run');
  const fnrSarif = formatSarif('check', failsNotRun.report, { version: PKG.version });
  assertValidSarif(fnrSarif);
  assert.equal(fnrSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/test-fails' && r.level === 'error').length, 1);
  assert.equal(fnrSarif.runs[0].results.filter((r) => r.ruleId === 'cupel/test-not-run' && r.level === 'error').length, 1);
});

test('all conformance cases format cleanly, validate SARIF 2.1.0 invariants, and are byte-for-byte deterministic', () => {
  const dirs = readdirSync(CASES).sort();
  assert.ok(dirs.length >= 100);
  for (const dir of dirs) {
    const { c, report } = runCase(dir);
    const a = formatSarif(c.command, report, { version: PKG.version });
    const b = formatSarif(c.command, report, { version: PKG.version });
    assert.equal(JSON.stringify(a), JSON.stringify(b), `byte-for-byte determinism failed for ${dir}`);
    assertValidSarif(a);
  }
});

test('D5 compliance: every rule in the SARIF catalog avoids advising test deletion', () => {
  for (const [id, r] of Object.entries(RULES)) {
    assert.equal(r.id, id);
    assertNoDeletionAdvice(r.shortDescription.text, `${id} shortDescription`);
    assertNoDeletionAdvice(r.fullDescription.text, `${id} fullDescription`);
  }
  assert.match(RULES['cupel/no-unique-evidence'].fullDescription.text, /never advises deleting tests/i);
});

test('SARIF discloses timed-out mutants via cupel/timeout-mutant and attaches cupelWitness', () => {
  const doc = input({
    sources: { 'src/auth.mjs': { coverable: '1-4', hash: 'h1' } },
    tests: [t('crit', { tags: ['critical'] })],
    cov: { crit: { 'src/auth.mjs': '1-4' } },
    mutants: [
      mutant('src/auth.mjs:2:5:cmp-flip:11111111', 2, ['crit'], 'killed', 'src/auth.mjs'),
      mutant('src/auth.mjs:3:7:arith:22222222', 3, [], 'timeout', 'src/auth.mjs'),
    ],
  });
  for (const cmd of ['report', 'audit']) {
    const r = go(cmd, { input: doc }).report;
    const sarif = formatSarif(cmd, r, { version: PKG.version });
    assertValidSarif(sarif);
    const timeoutResults = sarif.runs[0].results.filter((res) => res.ruleId === 'cupel/timeout-mutant');
    assert.equal(timeoutResults.length, 1);
    assert.equal(timeoutResults[0].level, 'warning');
    assert.equal(timeoutResults[0].locations[0].physicalLocation.artifactLocation.uri, 'src/auth.mjs');
    assert.deepEqual(timeoutResults[0].locations[0].physicalLocation.region, { startLine: 3, startColumn: 7 });
    assert.deepEqual(sarif.runs[0].properties.cupelWitness, r.witness);
  }
});
