// Tests for the 4 MIT-safe upgrades:
//   1. SHA-256 content-hash mutant cache (.cupel/cache.json + --no-cache)
//   2. Stratified per-file & per-fault-class mutant diversity sampling
//   3. Lightweight local git log churn prioritization (with non-git graceful no-op)
//   4. Pointer-first compact agent output (--agent / --format agent, <= 300 tokens, D5-compliant)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookupMutantCache, readMutantCache, writeMutantCache } from '../src/mutate/cache.mjs';
import { ReuseBasis, stampBasis } from '../src/mutate/reuse.mjs';
import { faultClassOf, stratifiedOrder, stratifiedSample } from '../src/mutate/sample.mjs';
import { gitChurnScores } from '../src/cli/churn.mjs';
import { formatAgent, formatAgentDiff } from '../src/cli/agent.mjs';
import { makeProject } from './mutate-helpers.mjs';

const BIN = fileURLToPath(new URL('../bin/cupel.mjs', import.meta.url));
const GIT_ENV = {
  ...process.env,
  NO_COLOR: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

test('content-hash cache stores REUSABLE rows only, isolates first-catch, and invalidates on edits', (t) => {
  const p = makeProject({ 'src/helper.mjs': 'export const k = 1;\n', 'package.json': '{"name":"t","type":"module"}\n' });
  t.after(p.cleanup);
  const basis = new ReuseBasis({ root: p.root, input: p.input, cfg: {}, env: {} });
  const rows = [
    { id: 'src/calc.mjs:2:9:boundary:a', source: 'src/calc.mjs', line: 2, operator: 'boundary', status: 'killed', killedBy: ['tests/calc.test.mjs::clamp caps big values'] },
    { id: 'src/calc.mjs:2:12:logical:b', source: 'src/calc.mjs', line: 2, operator: 'logical', status: 'timeout' },
    { id: 'src/calc.mjs:3:5:arith:c', source: 'src/calc.mjs', line: 3, operator: 'arith', status: 'error' },
  ];
  const stamped = stampBasis({ mutants: rows, catches: 'first' }, basis);
  assert.equal(writeMutantCache(p.root, stamped), true);
  assert.equal(existsSync(join(p.root, '.cupel/cache.json')), true);

  // Only killed/survived/no-coverage rows are persisted (never timeout/error).
  const doc = readMutantCache(p.root);
  assert.equal(Object.keys(doc.entries).length, 1);

  // First-catch entry serves first-catch lookups, never full-catch lookups.
  const hitFirst = lookupMutantCache({ cacheRoot: p.root, basis, firstCatch: true });
  assert.equal(Object.keys(hitFirst).length, 1);
  assert.equal(hitFirst['src/calc.mjs:2:9:boundary:a'].reused, true);
  const missFull = lookupMutantCache({ cacheRoot: p.root, basis, firstCatch: false });
  assert.equal(Object.keys(missFull).length, 0);

  // Editing package.json or any local helper invalidates the SHA-256 basis -> guaranteed miss.
  writeFileSync(join(p.root, 'package.json'), '{"name":"t","type":"module","v":2}\n');
  const basisAfter = new ReuseBasis({ root: p.root, input: p.input, cfg: {}, env: {} });
  assert.equal(Object.keys(lookupMutantCache({ cacheRoot: p.root, basis: basisAfter, firstCatch: true })).length, 0);
});

test('stratifiedOrder prevents a large file from starving smaller files and diversifies fault classes', () => {
  const candidates = [];
  for (let i = 0; i < 60; i++) {
    candidates.push({ id: `src/big.mjs:${i}:1:arith:${i}`, source: 'src/big.mjs', operator: 'arith', line: i + 1 });
  }
  for (const small of ['src/auth.mjs', 'src/billing.mjs', 'src/limits.mjs']) {
    candidates.push({ id: `${small}:1:1:boundary:1`, source: small, operator: 'boundary', line: 1 });
    candidates.push({ id: `${small}:2:1:logical:2`, source: small, operator: 'logical', line: 2 });
    candidates.push({ id: `${small}:3:1:return-value:3`, source: small, operator: 'return-value', line: 3 });
  }
  const picked = stratifiedSample(candidates, 12, { seed: 7 });
  assert.equal(picked.length, 12);
  // Every single one of the 4 files must receive fair representation (3 each under cap 12!).
  const byFile = new Map();
  for (const m of picked) byFile.set(m.source, (byFile.get(m.source) ?? 0) + 1);
  assert.equal(byFile.size, 4);
  for (const small of ['src/auth.mjs', 'src/billing.mjs', 'src/limits.mjs']) {
    assert.equal(byFile.get(small), 3);
  }
  // All 4 fault classes covered across the sample.
  assert.deepEqual([...new Set(picked.map((m) => faultClassOf(m.operator)))].sort(), ['boundary', 'logical', 'other', 'return']);
  // Deterministic across repeated calls.
  assert.deepEqual(stratifiedOrder(candidates, { seed: 7 }), stratifiedOrder(candidates, { seed: 7 }));
});

test('gitChurnScores prioritizes recent fix commits and no-ops cleanly outside git', (t) => {
  const noGit = mkdtempSync(join(tmpdir(), 'cupel-churn-nogit-'));
  t.after(() => rmSync(noGit, { recursive: true, force: true }));
  assert.deepEqual(gitChurnScores(noGit), {});

  const repo = mkdtempSync(join(tmpdir(), 'cupel-churn-git-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src/stable.mjs'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src/hotspot.mjs'), 'export const b = 1;\n');
  for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'initial']]) {
    assert.equal(spawnSync('git', a, { cwd: repo, env: GIT_ENV }).status, 0);
  }
  // Single-commit repo returns {} (no differentiation).
  assert.deepEqual(gitChurnScores(repo), {});

  for (let i = 0; i < 3; i++) {
    writeFileSync(join(repo, 'src/hotspot.mjs'), `export const b = ${i + 2};\n`);
    spawnSync('git', ['add', '-A'], { cwd: repo, env: GIT_ENV });
    spawnSync('git', ['commit', '-qm', `fix: bug #${i}`], { cwd: repo, env: GIT_ENV });
  }
  const scores = gitChurnScores(repo);
  assert.ok((scores['src/hotspot.mjs'] ?? 0) > (scores['src/stable.mjs'] ?? 0));
});

test('agent output (--agent) stays <= 300 tokens, includes covering test pointers, and respects D5', () => {
  const input = {
    tests: [{ id: 'tests/billing.test.mjs::discount', file: 'tests/billing.test.mjs', status: 'passed' }],
    coverage: { byTest: { 'tests/billing.test.mjs::discount': { 'src/billing.mjs': '4' } } },
    mutation: {
      mutants: [
        { id: 'src/billing.mjs:4:24:arith:deadbeef', source: 'src/billing.mjs', line: 4, operator: 'arith', status: 'survived', description: 'replace `-` with `+` in `return gross - 10`' },
        { id: 'src/billing.mjs:4:10:boundary:cafebabe', source: 'src/billing.mjs', line: 4, operator: 'boundary', status: 'timeout', description: 'replace `>=` with `>` in `if (gross >= 100)`' },
      ],
    },
  };
  const report = {
    suite: { tests: 1, coverage: { pct: 100 }, mutation: { killed: 5, timeouts: 1, survived: 1, noCoverage: 0, strictKillRate: 71.42 } },
    guard: { pass: false, checks: [{ id: 'critical-mutation', pass: false, lost: { mutants: ['src/billing.mjs:4:24:arith:deadbeef'] } }] },
    witness: { complete: false, killedCriticalMutants: [], killedMutants: 5, unproven: { timeouts: ['src/billing.mjs:4:10:boundary:cafebabe'] } },
  };
  const guardOut = formatAgent('guard', report, { input });
  assert.ok(Math.ceil(guardOut.length / 4) <= 300, `expected <= 300 tokens, got ${Math.ceil(guardOut.length / 4)}`);
  assert.match(guardOut, /cupel guard FAIL/);
  assert.match(guardOut, /src\/billing\.mjs:4:24:arith/);
  assert.match(guardOut, /tests: tests\/billing\.test\.mjs/);
  assert.match(guardOut, /timeout src\/billing\.mjs:4:10:boundary/);
  assert.doesNotMatch(guardOut, /\b(retire|remove|delete|redundant)\b/i);

  const diffOut = formatAgentDiff({
    pass: false,
    coverage: { changedLines: 4, covered: 3, uncovered: { 'src/billing.mjs': '5' } },
    mutation: { killed: 2, timeouts: 1, survived: 1, strictKillRate: 50, survivors: [input.mutation.mutants[0]], timedOut: [input.mutation.mutants[1]] },
    witness: { complete: false, unproven: { timeouts: ['src/billing.mjs:4:10:boundary:cafebabe'], scoped: true } },
  }, { input });
  assert.ok(Math.ceil(diffOut.length / 4) <= 300);
  assert.match(diffOut, /strictKill=50% \(2k\/1to\/1s\)/);
  assert.match(diffOut, /uncov src\/billing\.mjs:5/);
  assert.match(diffOut, /surv src\/billing\.mjs:4:24:arith/);
  assert.match(diffOut, /tests: tests\/billing\.test\.mjs/);
  assert.doesNotMatch(diffOut, /\b(retire|remove|delete|redundant)\b/i);
});

test('CLI guard uses .cupel/cache.json on repeat runs and respects --no-cache and --agent', (t) => {
  const p = makeProject({ 'cupel.json': JSON.stringify({ tiers: { critical: ['src/calc.mjs'] } }) });
  t.after(p.cleanup);
  for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'init']]) {
    assert.equal(spawnSync('git', a, { cwd: p.root, env: GIT_ENV }).status, 0);
  }
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: p.root, env: GIT_ENV, encoding: 'utf8' });

  const first = cli('guard', '--base', 'main', '--runs', '1', '--agent');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^cupel guard PASS/);
  assert.ok(Math.ceil(first.stdout.length / 4) <= 300);
  assert.equal(existsSync(join(p.root, '.cupel/cache.json')), true);

  const second = cli('guard', '--base', 'main', '--runs', '1', '--agent');
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stderr, /cache: \d+ fault result\(s\) served from \.cupel\/cache\.json/);

  const noCache = cli('guard', '--base', 'main', '--runs', '1', '--no-cache', '--agent');
  assert.equal(noCache.status, 0, noCache.stderr);
  assert.doesNotMatch(noCache.stderr, /served from \.cupel\/cache\.json/);
});
