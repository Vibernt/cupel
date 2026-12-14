// Pure deterministic Dual-Oracle Invariance Guard (Cupel v0.11.0).
// Zero I/O, zero randomness, zero LLM calls. Classifies test outcomes across
// (base_commit, plausible_fix_1..M), lints brittle test patches, ranks k
// candidate test patches deterministically, and emits <= 250-token --agent output.

import { cmp } from './order.mjs';

const MAX_AGENT_CHARS = 1000; // <= 250 tokens under ceil(chars/4)

/**
 * Classifies every test id present in baseOutcomes or any plausible fix run.
 * Outcomes per test id: 'PASS' | 'FAIL' | 'ERROR' | 'SKIP' | 'MISSING'.
 */
export function classifyTestOutcomes(baseOutcomes = {}, fixOutcomesList = []) {
  const allIds = new Set(Object.keys(baseOutcomes ?? {}));
  for (const fx of fixOutcomesList ?? []) {
    for (const id of Object.keys(fx ?? {})) allIds.add(id);
  }
  const sortedIds = [...allIds].sort(cmp);
  const fixCount = (fixOutcomesList ?? []).length;

  const buckets = {
    VERIFIED_INVARIANT: [],
    OVER_SPECIFIED: [],
    PRE_FIX_PINNED: [],
    FIX_DEPENDENT: [],
    NON_REPRODUCING_PASS: [],
    OTHER: [],
  };

  const isFail = (s) => s === 'FAIL' || s === 'ERROR';
  const isPass = (s) => s === 'PASS';

  for (const id of sortedIds) {
    const base = baseOutcomes?.[id] ?? 'MISSING';
    const fixes = (fixOutcomesList ?? []).map((fx) => fx?.[id] ?? 'MISSING');
    const passCount = fixes.filter(isPass).length;
    const failCount = fixes.filter(isFail).length;

    if (isFail(base)) {
      if (fixCount > 0 && passCount === fixCount) {
        buckets.VERIFIED_INVARIANT.push(id);
      } else if (fixCount > 0 && failCount === fixCount) {
        buckets.OVER_SPECIFIED.push(id);
      } else if (fixCount > 0 && passCount > 0) {
        buckets.FIX_DEPENDENT.push(id);
      } else {
        buckets.OVER_SPECIFIED.push(id);
      }
    } else if (isPass(base)) {
      if (failCount > 0) {
        buckets.PRE_FIX_PINNED.push(id);
      } else {
        buckets.NON_REPRODUCING_PASS.push(id);
      }
    } else {
      buckets.OTHER.push(id);
    }
  }

  return {
    fixCount,
    totalTests: sortedIds.length,
    buckets,
    counts: {
      verifiedInvariant: buckets.VERIFIED_INVARIANT.length,
      overSpecified: buckets.OVER_SPECIFIED.length,
      preFixPinned: buckets.PRE_FIX_PINNED.length,
      fixDependent: buckets.FIX_DEPENDENT.length,
      nonReproducingPass: buckets.NON_REPRODUCING_PASS.length,
      other: buckets.OTHER.length,
    },
  };
}

/**
 * Deterministic static pre-check on a unified diff test patch.
 * General software-engineering rules only (zero benchmark-specific heuristics):
 *  - scope/runtime budget guard (too many test files or added lines)
 *  - brittle assertion lint (NaN equality, ANSI/raw header equality, private _helper assertions)
 */
export function lintTestPatchStatic(diffText = '', opts = {}) {
  const maxTestFiles = opts.maxTestFiles ?? 2;
  const maxAddedLines = opts.maxAddedLines ?? 220;
  const warnings = [];
  const files = new Set();
  const addedLines = [];

  for (const line of String(diffText ?? '').split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      files.add(line.slice(6).trim());
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      addedLines.push(line.slice(1));
    }
  }

  if (files.size > maxTestFiles) {
    warnings.push({
      code: 'SCOPE_MANY_TEST_FILES',
      detail: `Patch modifies ${files.size} test files (cap ${maxTestFiles}); narrow scope to avoid slow unrelated suites.`,
    });
  }
  if (addedLines.length > maxAddedLines) {
    warnings.push({
      code: 'SCOPE_LARGE_DIFF',
      detail: `Patch adds ${addedLines.length} lines (cap ${maxAddedLines}); keep reproduction tests focused.`,
    });
  }

  let nanEq = 0;
  let ansiRaw = 0;
  let privateAttr = 0;
  for (const l of addedLines) {
    if (/(?:Decimal\(['"]NaN['"]\)|float\(['"]nan['"]\)|math\.nan).*(?:==|!=)|(?:==|!=|assertEqual|assert_equal)\s*.*(?:Decimal\(['"]NaN['"]\)|float\(['"]nan['"]\)|math\.nan)/i.test(l)) {
      nanEq++;
    }
    if (/\\x1b\[|\\033\[/.test(l) && /assert/i.test(l)) {
      ansiRaw++;
    }
    if (/assert.*\._[a-zA-Z][a-zA-Z0-9_]*/.test(l) && !/\.__[a-zA-Z0-9_]+__/.test(l)) {
      privateAttr++;
    }
  }

  if (nanEq > 0) {
    warnings.push({
      code: 'BRITTLE_NAN_EQUALITY',
      detail: `${nanEq} added assertion(s) compare NaN with equality (use math.isnan / Decimal.is_nan).`,
    });
  }
  if (ansiRaw > 0) {
    warnings.push({
      code: 'BRITTLE_ANSI_STRING',
      detail: `${ansiRaw} added assertion(s) match raw ANSI escape sequences directly.`,
    });
  }
  if (privateAttr > 0) {
    warnings.push({
      code: 'BRITTLE_PRIVATE_SYMBOL',
      detail: `${privateAttr} added assertion(s) inspect private _attribute internals; prefer public observable behavior.`,
    });
  }

  return {
    touchedFiles: [...files].sort(cmp),
    addedLineCount: addedLines.length,
    warnings,
  };
}

/**
 * Evaluates a single candidate test patch deterministically using base/plausible-fix
 * outcomes, static lint, and optional Cupel mutation summary.
 */
export function evaluateCandidatePatch({
  candidateId = 'cand-1',
  baseOutcomes = {},
  fixOutcomesList = [],
  diffText = '',
  mutation = null,
  lintOpts = {},
}) {
  const matrix = classifyTestOutcomes(baseOutcomes, fixOutcomesList);
  const lint = lintTestPatchStatic(diffText, lintOpts);
  const c = matrix.counts;

  let verdict = 'PASS_INVARIANT';
  if (c.preFixPinned > 0) {
    verdict = 'PRE_FIX_PINNED';
  } else if (c.overSpecified > 0) {
    verdict = 'OVER_SPECIFIED';
  } else if (c.verifiedInvariant === 0) {
    verdict = c.fixDependent > 0 ? 'FIX_DEPENDENT_ONLY' : 'MISSED_REPRO';
  }

  const strictKill = typeof mutation?.strictKillRate === 'number' ? mutation.strictKillRate : 0;
  const coveredKill = typeof mutation?.coveredKillRate === 'number' ? mutation.coveredKillRate : strictKill;
  const coveragePct = typeof mutation?.coveragePct === 'number' ? mutation.coveragePct : 0;
  const focusCoveragePct = typeof mutation?.focusCoveragePct === 'number' ? mutation.focusCoveragePct : null;

  return {
    candidateId,
    verdict,
    pass: verdict === 'PASS_INVARIANT',
    matrix,
    lint,
    mutation: mutation
      ? {
          evaluated: mutation.evaluated ?? 0,
          killed: mutation.killed ?? 0,
          timeouts: mutation.timeouts ?? 0,
          survived: mutation.survived ?? 0,
          noCoverage: mutation.noCoverage ?? 0,
          strictKillRate: strictKill,
          coveredKillRate: coveredKill,
          coveragePct,
          focusCoveragePct,
        }
      : null,
  };
}

/**
 * Purely deterministic ranking of k candidate evaluations (never uses gold patches).
 * Priority order:
 *  1. Zero PRE_FIX_PINNED and zero OVER_SPECIFIED tests
 *  2. Has >= 1 VERIFIED_INVARIANT test
 *  3. Fewer PRE_FIX_PINNED + OVER_SPECIFIED + FIX_DEPENDENT issues
 *  4. Fewer static lint warnings
 *  5. Higher Cupel StrictKill, then CoveredKill, then CoveragePct
 *  6. More VERIFIED_INVARIANT tests (capped at 4 to discourage bloat)
 *  7. Smaller touched file count and added line count
 */
export function compareCandidates(a, b) {
  const cleanA = a.matrix.counts.preFixPinned === 0 && a.matrix.counts.overSpecified === 0 ? 1 : 0;
  const cleanB = b.matrix.counts.preFixPinned === 0 && b.matrix.counts.overSpecified === 0 ? 1 : 0;
  if (cleanA !== cleanB) return cleanB - cleanA;

  const invHasA = a.matrix.counts.verifiedInvariant > 0 ? 1 : 0;
  const invHasB = b.matrix.counts.verifiedInvariant > 0 ? 1 : 0;
  if (invHasA !== invHasB) return invHasB - invHasA;

  const badA = a.matrix.counts.preFixPinned * 3 + a.matrix.counts.overSpecified * 2 + a.matrix.counts.fixDependent;
  const badB = b.matrix.counts.preFixPinned * 3 + b.matrix.counts.overSpecified * 2 + b.matrix.counts.fixDependent;
  if (badA !== badB) return badA - badB;

  if (a.lint.warnings.length !== b.lint.warnings.length) {
    return a.lint.warnings.length - b.lint.warnings.length;
  }

  const skA = a.mutation?.strictKillRate ?? 0;
  const skB = b.mutation?.strictKillRate ?? 0;
  const fcA = typeof a.mutation?.focusCoveragePct === 'number' ? a.mutation.focusCoveragePct : null;
  const fcB = typeof b.mutation?.focusCoveragePct === 'number' ? b.mutation.focusCoveragePct : null;
  if (fcA !== null || fcB !== null) {
    const scoreA = (fcA ?? 0) + skA;
    const scoreB = (fcB ?? 0) + skB;
    if (scoreA !== scoreB) return scoreB - scoreA;
    if ((fcA ?? 0) !== (fcB ?? 0)) return (fcB ?? 0) - (fcA ?? 0);
  }
  if (skA !== skB) return skB - skA;

  const ckA = a.mutation?.coveredKillRate ?? 0;
  const ckB = b.mutation?.coveredKillRate ?? 0;
  if (ckA !== ckB) return ckB - ckA;

  const covA = a.mutation?.coveragePct ?? 0;
  const covB = b.mutation?.coveragePct ?? 0;
  if (covA !== covB) return covB - covA;

  const invCapA = Math.min(4, a.matrix.counts.verifiedInvariant);
  const invCapB = Math.min(4, b.matrix.counts.verifiedInvariant);
  if (invCapA !== invCapB) return invCapB - invCapA;

  if (a.lint.touchedFiles.length !== b.lint.touchedFiles.length) {
    return a.lint.touchedFiles.length - b.lint.touchedFiles.length;
  }
  if (a.lint.addedLineCount !== b.lint.addedLineCount) {
    return a.lint.addedLineCount - b.lint.addedLineCount;
  }
  return cmp(a.candidateId, b.candidateId);
}

export function selectBestCandidate(evaluations = []) {
  if (!evaluations.length) return { selected: null, ranked: [] };
  const ranked = [...evaluations].sort(compareCandidates);
  return { selected: ranked[0], ranked };
}

/**
 * Formats a Dual-Oracle evaluation into a compact <= 250-token (<= 1,000-char)
 * --agent diagnostic. Never advises deleting user tests blindly.
 */
export function formatDualOracleAgent(evaluation) {
  const c = evaluation.matrix.counts;
  const mutStr = evaluation.mutation
    ? ` | strictKill=${evaluation.mutation.strictKillRate}% (${evaluation.mutation.killed}k/${evaluation.mutation.timeouts}to/${evaluation.mutation.survived}s/${evaluation.mutation.noCoverage}nc)`
    : '';
  const header =
    `cupel guard-invariance ${evaluation.pass ? 'PASS' : 'FAIL'} (${evaluation.verdict})` +
    ` | inv=${c.verifiedInvariant} over=${c.overSpecified} pin=${c.preFixPinned} fixdep=${c.fixDependent}` +
    ` | lint=${evaluation.lint.warnings.length}${mutStr}`;

  const lines = [header];
  const addItems = (tag, ids, advice) => {
    for (const id of ids.slice(0, 4)) {
      lines.push(`${tag} ${id} | ${advice}`);
    }
    if (ids.length > 4) lines.push(`${tag} ... +${ids.length - 4} more`);
  };

  addItems('pin', evaluation.matrix.buckets.PRE_FIX_PINNED, 'passed on base but failed on plausible fix (likely pinned pre-fix behavior)');
  addItems('over', evaluation.matrix.buckets.OVER_SPECIFIED, 'failed on base and all plausible fixes (likely over-specified assertion)');
  addItems('fixdep', evaluation.matrix.buckets.FIX_DEPENDENT, 'passed only one plausible fix (check implementation-specific assumption)');
  for (const w of evaluation.lint.warnings.slice(0, 3)) {
    lines.push(`lint ${w.code} | ${w.detail}`);
  }
  if (evaluation.verdict === 'MISSED_REPRO') {
    lines.push('repro none | add a minimal test that fails on base_commit and passes once the bug is fixed');
  }

  let out = '';
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length > MAX_AGENT_CHARS) break;
    out = next;
  }
  return out + '\n';
}
