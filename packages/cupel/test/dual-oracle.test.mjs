import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTestOutcomes,
  lintTestPatchStatic,
  evaluateCandidatePatch,
  selectBestCandidate,
  formatDualOracleAgent,
} from '../src/engine/dual-oracle.mjs';

describe('Dual-Oracle Invariance Guard (v0.11.0)', () => {
  it('classifies VERIFIED_INVARIANT, OVER_SPECIFIED, PRE_FIX_PINNED, and FIX_DEPENDENT deterministically', () => {
    const base = {
      t_repro: 'FAIL',
      t_over: 'FAIL',
      t_pinned: 'PASS',
      t_dep: 'FAIL',
      t_ok: 'PASS',
    };
    const fix1 = {
      t_repro: 'PASS',
      t_over: 'FAIL',
      t_pinned: 'FAIL',
      t_dep: 'PASS',
      t_ok: 'PASS',
    };
    const fix2 = {
      t_repro: 'PASS',
      t_over: 'FAIL',
      t_pinned: 'FAIL',
      t_dep: 'FAIL',
      t_ok: 'PASS',
    };
    const res = classifyTestOutcomes(base, [fix1, fix2]);
    assert.deepEqual(res.buckets.VERIFIED_INVARIANT, ['t_repro']);
    assert.deepEqual(res.buckets.OVER_SPECIFIED, ['t_over']);
    assert.deepEqual(res.buckets.PRE_FIX_PINNED, ['t_pinned']);
    assert.deepEqual(res.buckets.FIX_DEPENDENT, ['t_dep']);
    assert.deepEqual(res.buckets.NON_REPRODUCING_PASS, ['t_ok']);
  });

  it('catches brittle NaN equality, raw ANSI escapes, private symbols, and wide scope in static lint', () => {
    const diff = [
      '+++ b/tests/a.py',
      '+assert Decimal("NaN") == result',
      '+assert "\\x1b[91mWARN" == out',
      '+assert obj._internal_cache == 3',
      '+++ b/tests/b.py',
      '+assert True',
      '+++ b/tests/c.py',
      '+assert True',
    ].join('\n');
    const lint = lintTestPatchStatic(diff, { maxTestFiles: 2, maxAddedLines: 50 });
    const codes = lint.warnings.map((w) => w.code);
    assert.ok(codes.includes('SCOPE_MANY_TEST_FILES'));
    assert.ok(codes.includes('BRITTLE_NAN_EQUALITY'));
    assert.ok(codes.includes('BRITTLE_ANSI_STRING'));
    assert.ok(codes.includes('BRITTLE_PRIVATE_SYMBOL'));
  });

  it('deterministically ranks k candidates preferring clean invariance then higher StrictKill', () => {
    const c1 = evaluateCandidatePatch({
      candidateId: 'cand-1',
      baseOutcomes: { t1: 'FAIL', t2: 'FAIL' },
      fixOutcomesList: [{ t1: 'PASS', t2: 'FAIL' }, { t1: 'PASS', t2: 'FAIL' }],
      diffText: '+++ b/tests/t.py\n+def test_a(): pass\n',
      mutation: { evaluated: 10, killed: 10, timeouts: 0, survived: 0, noCoverage: 0, strictKillRate: 100, coveredKillRate: 100, coveragePct: 100 },
    });
    const c2 = evaluateCandidatePatch({
      candidateId: 'cand-2',
      baseOutcomes: { t1: 'FAIL' },
      fixOutcomesList: [{ t1: 'PASS' }, { t1: 'PASS' }],
      diffText: '+++ b/tests/t.py\n+def test_a(): pass\n',
      mutation: { evaluated: 10, killed: 7, timeouts: 0, survived: 2, noCoverage: 1, strictKillRate: 70, coveredKillRate: 77.78, coveragePct: 90 },
    });
    const c3 = evaluateCandidatePatch({
      candidateId: 'cand-3',
      baseOutcomes: { t1: 'FAIL' },
      fixOutcomesList: [{ t1: 'PASS' }, { t1: 'PASS' }],
      diffText: '+++ b/tests/t.py\n+def test_a(): pass\n',
      mutation: { evaluated: 10, killed: 9, timeouts: 0, survived: 1, noCoverage: 0, strictKillRate: 90, coveredKillRate: 90, coveragePct: 100 },
    });

    assert.equal(c1.verdict, 'OVER_SPECIFIED');
    assert.equal(c2.verdict, 'PASS_INVARIANT');
    assert.equal(c3.verdict, 'PASS_INVARIANT');

    const { selected, ranked } = selectBestCandidate([c1, c2, c3]);
    assert.equal(selected.candidateId, 'cand-3');
    assert.deepEqual(ranked.map((r) => r.candidateId), ['cand-3', 'cand-2', 'cand-1']);
  });

  it('emits compact <= 1000-char (<= 250-token) --agent diagnostic', () => {
    const ev = evaluateCandidatePatch({
      candidateId: 'cand-1',
      baseOutcomes: { t1: 'FAIL', t2: 'FAIL', t3: 'PASS' },
      fixOutcomesList: [{ t1: 'PASS', t2: 'FAIL', t3: 'FAIL' }, { t1: 'PASS', t2: 'FAIL', t3: 'FAIL' }],
      diffText: '+++ b/tests/t.py\n+assert Decimal("NaN") == x\n',
      mutation: { evaluated: 10, killed: 8, timeouts: 0, survived: 1, noCoverage: 1, strictKillRate: 80, coveredKillRate: 88.88, coveragePct: 90 },
    });
    const text = formatDualOracleAgent(ev);
    assert.ok(text.length <= 1001);
    assert.match(text, /cupel guard-invariance FAIL \(PRE_FIX_PINNED\)/);
    assert.match(text, /pin t3/);
    assert.match(text, /over t2/);
    assert.match(text, /lint BRITTLE_NAN_EQUALITY/);
  });

  it('prefers higher focusCoveragePct + strictKillRate among PASS_INVARIANT candidates', () => {
    const narrow = evaluateCandidatePatch({
      candidateId: 'cand-1',
      baseOutcomes: { t1: 'FAIL' },
      fixOutcomesList: [{ t1: 'PASS' }, { t1: 'PASS' }],
      diffText: '+++ b/tests/t.py\n+def test_a(): pass\n',
      mutation: { evaluated: 4, killed: 4, timeouts: 0, survived: 0, noCoverage: 0, strictKillRate: 100, coveredKillRate: 100, coveragePct: 80, focusCoveragePct: 40 },
    });
    const thorough = evaluateCandidatePatch({
      candidateId: 'cand-3',
      baseOutcomes: { t1: 'FAIL', t2: 'FAIL' },
      fixOutcomesList: [{ t1: 'PASS', t2: 'PASS' }, { t1: 'PASS', t2: 'PASS' }],
      diffText: '+++ b/tests/t.py\n+def test_a(): pass\n+def test_b(): pass\n',
      mutation: { evaluated: 6, killed: 5, timeouts: 0, survived: 1, noCoverage: 0, strictKillRate: 83.3, coveredKillRate: 83.3, coveragePct: 90, focusCoveragePct: 100 },
    });
    const { selected } = selectBestCandidate([narrow, thorough]);
    assert.equal(selected.candidateId, 'cand-3');
  });
});
