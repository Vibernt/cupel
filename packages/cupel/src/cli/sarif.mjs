// Pure, deterministic SARIF 2.1.0 formatter for Cupel reports (audit, report, guard, check).
// Zero external dependencies, no I/O, no clock reads (uses report.generatedAt only when present).
// Follows D5: no rule description or message ever advises deleting or removing tests.

import { cmp } from '../engine/order.mjs';
import { parse as parseLines } from '../engine/lines.mjs';

export const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
export const SARIF_VERSION = '2.1.0';
const INFORMATION_URI = 'https://vibernt.github.io/cupel/';
const DEFAULT_VERSION = '0.9.2';

function rule(id, name, level, shortText, fullText) {
  return Object.freeze({
    id,
    name,
    shortDescription: Object.freeze({ text: shortText }),
    fullDescription: Object.freeze({ text: fullText }),
    defaultConfiguration: Object.freeze({ level }),
    helpUri: INFORMATION_URI,
  });
}

export const RULES = Object.freeze({
  'cupel/brittle-pin': rule(
    'cupel/brittle-pin',
    'BrittlePin',
    'warning',
    'Test pins implementation details rather than behavior',
    'This test matches source text, CSS classes, documentation wording, or file snapshots without a deliberate pin. Consider rewriting it to assert observable behavior.',
  ),
  'cupel/catches-nothing': rule(
    'cupel/catches-nothing',
    'CatchesNothing',
    'warning',
    'Test runs mutated code without catching any fault',
    'This test executes code containing injected faults but fails to catch any of them. Strengthen its assertions so behavioral regressions fail the test.',
  ),
  'cupel/catches-only-by-panic': rule(
    'cupel/catches-only-by-panic',
    'CatchesOnlyByPanic',
    'warning',
    'Test catches faults only through crashes or panics',
    'This test detects injected faults only because the code crashed rather than through explicit assertions. Add targeted assertions on expected outputs or state.',
  ),
  'cupel/check-weakens': rule(
    'cupel/check-weakens',
    'CheckWeakens',
    'error',
    'Checked test weakens coverage or fault detection',
    'Compared with the base revision, this test no longer covers lines or catches faults that it previously protected.',
  ),
  'cupel/critical-uncovered': rule(
    'cupel/critical-uncovered',
    'CriticalUncovered',
    'note',
    'Critical source file has uncovered lines',
    'A source file classified as critical has coverable lines that were not executed by the test suite.',
  ),
  'cupel/guard-coverage-drop': rule(
    'cupel/guard-coverage-drop',
    'GuardCoverageDrop',
    'error',
    'Coverage ratio dropped below the guard baseline or target',
    'Overall coverage ratio or critical-source coverage fell below the base revision or configured critical coverage threshold.',
  ),
  'cupel/guard-head-fails': rule(
    'cupel/guard-head-fails',
    'GuardHeadFails',
    'error',
    'Test unit newly fails at head',
    'A test unit that passed at the base revision now fails at head.',
  ),
  'cupel/guard-lost-coverage': rule(
    'cupel/guard-lost-coverage',
    'GuardLostCoverage',
    'error',
    'Unchanged source lost previously covered lines',
    'An unchanged source file lost stable line coverage compared with the base revision.',
  ),
  'cupel/guard-lost-mutant': rule(
    'cupel/guard-lost-mutant',
    'GuardLostMutant',
    'error',
    'Previously caught critical fault is no longer caught',
    'A fault in a critical source that was detected at the base revision is no longer detected at head, or head lacks mutation data.',
  ),
  'cupel/guard-unapproved-change': rule(
    'cupel/guard-unapproved-change',
    'GuardUnapprovedChange',
    'error',
    'Critical test unit changed without approval',
    'A critical test unit is no longer present or was downgraded from the critical tier without an explicit guard approval.',
  ),
  'cupel/no-assertion': rule(
    'cupel/no-assertion',
    'NoAssertion',
    'warning',
    'Test has no assertion',
    'Static inspection found no assertions in this test unit. Add assertions that check expected outcomes.',
  ),
  'cupel/no-unique-evidence': rule(
    'cupel/no-unique-evidence',
    'NoUniqueEvidence',
    'note',
    'Test has no unique coverage or mutation evidence',
    'This test shares its covered lines and caught faults with other tests. Cupel never advises deleting tests; read its assertions and treat this as evidence for review or consolidation.',
  ),
  'cupel/slow-low-value': rule(
    'cupel/slow-low-value',
    'SlowLowValue',
    'warning',
    'Slow test with little unique coverage evidence',
    'This test takes significant runtime while contributing few uniquely covered lines. Consider rewriting or focusing it for faster feedback.',
  ),
  'cupel/tautology': rule(
    'cupel/tautology',
    'Tautology',
    'warning',
    'Test has an assertion that cannot fail',
    'Static inspection detected a tautological assertion that always passes regardless of behavior. Replace it with a meaningful behavioral check.',
  ),
  'cupel/test-fails': rule(
    'cupel/test-fails',
    'TestFails',
    'error',
    'Test unit failed',
    'This test unit failed during collection.',
  ),
  'cupel/test-flaky': rule(
    'cupel/test-flaky',
    'TestFlaky',
    'warning',
    'Test unit is flaky across runs',
    'This test unit both passed and failed across repeated runs in the same collection.',
  ),
  'cupel/test-not-run': rule(
    'cupel/test-not-run',
    'TestNotRun',
    'error',
    'Checked test unit did not run',
    'This checked test unit was skipped and produced no passing run.',
  ),
  'cupel/test-skipped': rule(
    'cupel/test-skipped',
    'TestSkipped',
    'note',
    'Test unit was skipped',
    'This test unit was skipped during collection and did not verify behavior.',
  ),
  'cupel/timeout-mutant': rule(
    'cupel/timeout-mutant',
    'TimeoutMutant',
    'warning',
    'Mutant timed out without a credited test kill',
    'A mutant exceeded the execution time limit rather than failing an assertion. Timeouts are disclosed separately from strict kills and remain unproven assumptions.',
  ),
  'cupel/unnoticed-fault': rule(
    'cupel/unnoticed-fault',
    'UnnoticedFault',
    'warning',
    'Fault went unnoticed by the test suite',
    'A mutant injected into executed source code survived the test suite without being caught.',
  ),
});

const normUri = (uri) => (typeof uri === 'string' && uri.length > 0 ? uri.replaceAll('\\', '/') : null);
const posInt = (n) => (Number.isInteger(n) && n >= 1 ? n : null);

/** Parses Cupel mutant ids formatted as `<source>:<line>:<col>:<operator>...` or `<source>:<line>:<operator>...`. */
export function parseMutantId(id) {
  if (typeof id !== 'string') return null;
  const withCol = /^(.+?):([1-9][0-9]*):([1-9][0-9]*):(.+)$/.exec(id);
  if (withCol) {
    const line = Number(withCol[2]);
    const col = Number(withCol[3]);
    if (Number.isSafeInteger(line) && Number.isSafeInteger(col)) {
      return { source: normUri(withCol[1]), line, col };
    }
  }
  const withLine = /^(.+?):([1-9][0-9]*):(.+)$/.exec(id);
  if (withLine) {
    const line = Number(withLine[2]);
    if (Number.isSafeInteger(line)) {
      return { source: normUri(withLine[1]), line, col: null };
    }
  }
  return null;
}

function firstLineOf(lineSet) {
  const ranges = parseLines(lineSet).set;
  return ranges.length ? ranges[0][0] : null;
}

function makeLocation(uri, line = null, col = null) {
  const cleanUri = normUri(uri);
  if (!cleanUri) return null;
  const startLine = posInt(line);
  const startColumn = startLine !== null ? posInt(col) : null;
  const physicalLocation = {
    artifactLocation: { uri: cleanUri },
    ...(startLine !== null ? { region: { startLine, ...(startColumn !== null ? { startColumn } : {}) } } : {}),
  };
  return { physicalLocation };
}

function makeResult(ruleId, level, text, location = null, relatedLocations = null) {
  const res = {
    ruleId,
    level,
    message: { text },
  };
  if (location) res.locations = [location];
  if (relatedLocations && relatedLocations.length) res.relatedLocations = relatedLocations;
  return res;
}

const pctText = (r) => (r == null || r.pct === null || r.pct === undefined ? 'n/a' : `${r.pct}%`);

function wrongLine(w, reason, unitById) {
  if (posInt(w.line) !== null) return w.line;
  const kind = reason.startsWith('pinned:') ? reason.slice(7) : reason;
  const findings = Array.isArray(w.findings) ? w.findings : unitById.get(w.unit)?.findings;
  if (Array.isArray(findings)) {
    const found = findings.find((f) => f && f.kind === kind && posInt(f.line) !== null);
    if (found) return found.line;
  }
  const uLine = unitById.get(w.unit)?.line;
  return posInt(uLine);
}

function collectAudit(report, out) {
  const a = report.audit;
  const unitById = new Map((report.units ?? []).map((u) => [u.id, u]));

  // Surviving mutants (unchecked faults).
  for (const s of a.falseTests?.unchecked ?? []) {
    for (const m of s.mutants ?? []) {
      const parsed = parseMutantId(m.id);
      const col = parsed && parsed.line === m.line ? parsed.col : null;
      const detail = m.description ?? m.id;
      out.push(makeResult(
        'cupel/unnoticed-fault',
        'warning',
        `Surviving mutant went unnoticed: ${detail}`,
        makeLocation(s.source, m.line, col),
      ));
    }
  }

  // False tests (units catching nothing or only by panic).
  for (const u of a.falseTests?.units ?? []) {
    if (u.reason === 'catches-nothing') {
      out.push(makeResult(
        'cupel/catches-nothing',
        'warning',
        `Test unit "${u.unit}" covers ${u.coveredMutants} fault(s) but catches none (${u.kills} kills).`,
        makeLocation(u.file),
      ));
    } else if (u.reason === 'catches-only-by-panic') {
      out.push(makeResult(
        'cupel/catches-only-by-panic',
        'warning',
        `Test unit "${u.unit}" catches ${u.kills} of ${u.coveredMutants} covered fault(s) only by crash/panic (${u.panicKills} panic kills), not by assertions.`,
        makeLocation(u.file),
      ));
    }
  }

  // Possibly wrong tests.
  for (const w of a.wrong ?? []) {
    for (const reason of w.reasons ?? []) {
      const line = wrongLine(w, reason, unitById);
      const loc = makeLocation(w.file, line);
      if (reason === 'no-assertion') {
        out.push(makeResult('cupel/no-assertion', 'warning', `Test unit "${w.unit}" has no assertions.`, loc));
      } else if (reason === 'tautology') {
        out.push(makeResult('cupel/tautology', 'warning', `Test unit "${w.unit}" has an assertion that cannot fail.`, loc));
      } else if (reason === 'fails') {
        out.push(makeResult('cupel/test-fails', 'error', `Test unit "${w.unit}" fails.`, loc));
      } else if (reason === 'flaky') {
        out.push(makeResult('cupel/test-flaky', 'warning', `Test unit "${w.unit}" passed and failed across runs.`, loc));
      } else if (reason === 'skipped') {
        out.push(makeResult('cupel/test-skipped', 'note', `Test unit "${w.unit}" was skipped.`, loc));
      } else if (reason.startsWith('pinned:')) {
        const kind = reason.slice('pinned:'.length);
        out.push(makeResult(
          'cupel/brittle-pin',
          'warning',
          `Test unit "${w.unit}" pins ${kind}; consider asserting behavior instead.`,
          loc,
        ));
      }
    }
  }

  // Critical files with uncovered lines.
  for (const f of a.coverage?.files ?? []) {
    if (!f.critical || !f.uncovered) continue;
    const startLine = firstLineOf(f.uncovered);
    if (startLine === null) continue;
    out.push(makeResult(
      'cupel/critical-uncovered',
      'note',
      `Critical file ${f.source} has uncovered lines ${f.uncovered} (${f.covered}/${f.coverable} covered, ${pctText(f)}).`,
      makeLocation(f.source, startLine),
    ));
  }

  // Timed-out mutants (strictly disclosed as unproven rather than true kills).
  const timeouts = a.falseTests?.timeoutOnly ?? report.witness?.unproven?.timeouts ?? [];
  for (const id of timeouts) {
    const parsed = parseMutantId(id);
    out.push(makeResult(
      'cupel/timeout-mutant',
      'warning',
      `Mutant ${id} timed out without a credited test kill (unproven; excluded from strict kill rate).`,
      parsed ? makeLocation(parsed.source, parsed.line, parsed.col) : null,
    ));
  }
}

function collectReport(report, out) {
  for (const u of report.units ?? []) {
    const loc = makeLocation(u.file);
    if (u.status === 'failed') {
      out.push(makeResult('cupel/test-fails', 'error', `Test unit "${u.id}" failed.`, loc));
    }
    if (u.advice === 'rewrite') {
      for (const reason of u.reasons ?? []) {
        if (reason.startsWith('brittle:')) {
          const kind = reason.slice('brittle:'.length);
          out.push(makeResult(
            'cupel/brittle-pin',
            'warning',
            `Test unit "${u.id}" pins ${kind}; consider rewriting it to assert behavior.`,
            loc,
          ));
        } else if (reason === 'slow-low-value') {
          const ms = u.signals?.durationMs ?? 0;
          const unique = u.signals?.uniqueLines ?? 0;
          out.push(makeResult(
            'cupel/slow-low-value',
            'warning',
            `Test unit "${u.id}" is slow (${ms} ms) with little unique coverage (${unique} unique lines); consider rewriting for faster feedback.`,
            loc,
          ));
        }
      }
    }
    if ((u.hints ?? []).includes('no-unique-evidence')) {
      const dup = u.duplicateOf ? ` (overlaps "${u.duplicateOf}")` : '';
      out.push(makeResult(
        'cupel/no-unique-evidence',
        'note',
        `Test unit "${u.id}" has no unique coverage or mutation evidence${dup}. Cupel never advises deleting tests; read its assertions before making changes.`,
        loc,
      ));
    }
  }
}

function collectGuard(report, out) {
  const g = report.guard;
  for (const k of g.checks ?? []) {
    if (k.pass) continue;
    if (k.id === 'critical-mutation') {
      if (k.missing) {
        out.push(makeResult(
          'cupel/guard-lost-mutant',
          'error',
          'Guard check critical-mutation failed: head has no mutation data for critical sources.',
        ));
      } else {
        const lost = k.lost?.mutants ?? [];
        if (lost.length) {
          for (const id of lost) {
            const parsed = parseMutantId(id);
            const loc = parsed ? makeLocation(parsed.source, parsed.line, parsed.col) : null;
            out.push(makeResult(
              'cupel/guard-lost-mutant',
              'error',
              `Previously caught critical mutant is no longer detected: ${id}`,
              loc,
            ));
          }
        } else {
          out.push(makeResult('cupel/guard-lost-mutant', 'error', 'Guard check critical-mutation failed.'));
        }
      }
    } else if (k.id === 'coverage-lines') {
      const entries = Object.entries(k.lost?.lines ?? {});
      if (entries.length) {
        for (const [source, lineSet] of entries) {
          const startLine = firstLineOf(lineSet);
          out.push(makeResult(
            'cupel/guard-lost-coverage',
            'error',
            `Unchanged source ${source} lost coverage on lines ${lineSet}.`,
            makeLocation(source, startLine),
          ));
        }
      } else {
        out.push(makeResult('cupel/guard-lost-coverage', 'error', 'Guard check coverage-lines failed.'));
      }
    } else if (k.id === 'head-passes') {
      const units = k.units ?? [];
      if (units.length) {
        for (const id of units) {
          out.push(makeResult('cupel/guard-head-fails', 'error', `Test unit "${id}" newly fails at head.`));
        }
      } else {
        out.push(makeResult('cupel/guard-head-fails', 'error', 'Guard check head-passes failed.'));
      }
    } else if (k.id === 'critical-removed') {
      const units = k.units ?? [];
      if (units.length) {
        for (const id of units) {
          out.push(makeResult(
            'cupel/guard-unapproved-change',
            'error',
            `Critical test unit "${id}" is absent at head without approval.`,
          ));
        }
      } else {
        out.push(makeResult('cupel/guard-unapproved-change', 'error', 'Guard check critical-removed failed.'));
      }
    } else if (k.id === 'critical-downgraded') {
      const units = k.units ?? [];
      if (units.length) {
        for (const id of units) {
          out.push(makeResult(
            'cupel/guard-unapproved-change',
            'error',
            `Critical test unit "${id}" was downgraded from critical tier without approval.`,
          ));
        }
      } else {
        out.push(makeResult('cupel/guard-unapproved-change', 'error', 'Guard check critical-downgraded failed.'));
      }
    } else if (k.id === 'coverage-ratio') {
      const base = k.base;
      const head = k.head;
      const detail = base && head
        ? `Coverage ratio dropped from ${pctText(base)} (${base.covered}/${base.coverable}) to ${pctText(head)} (${head.covered}/${head.coverable}).`
        : 'Coverage ratio dropped below the base revision.';
      out.push(makeResult('cupel/guard-coverage-drop', 'error', detail));
    } else if (k.id === 'critical-coverage') {
      const sources = k.sources ?? [];
      if (sources.length) {
        for (const src of sources) {
          out.push(makeResult(
            'cupel/guard-coverage-drop',
            'error',
            `Critical source ${src} failed the critical coverage guard.`,
            makeLocation(src),
          ));
        }
      } else {
        out.push(makeResult(
          'cupel/guard-coverage-drop',
          'error',
          'Aggregate critical coverage failed the critical coverage guard.',
        ));
      }
    }
  }
}

function compareLocation(a, b) {
  const pa = a.physicalLocation;
  const pb = b.physicalLocation;
  return (
    cmp(pa?.artifactLocation?.uri ?? '', pb?.artifactLocation?.uri ?? '') ||
    (pa?.region?.startLine ?? 0) - (pb?.region?.startLine ?? 0) ||
    (pa?.region?.startColumn ?? 0) - (pb?.region?.startColumn ?? 0) ||
    cmp(a.message?.text ?? '', b.message?.text ?? '')
  );
}

function collectCheck(report, out) {
  const fileByUnit = new Map((report.units ?? []).map((u) => [u.id, u.file]));
  for (const v of report.check?.verdicts ?? []) {
    const unitLoc = makeLocation(fileByUnit.get(v.id));
    if (v.verdict === 'fails') {
      out.push(makeResult('cupel/test-fails', 'error', `Checked test unit "${v.id}" fails.`, unitLoc));
    } else if (v.verdict === 'not-run') {
      out.push(makeResult('cupel/test-not-run', 'error', `Checked test unit "${v.id}" was skipped and did not run.`, unitLoc));
    } else if (v.verdict === 'weakens') {
      const parts = [];
      const related = [];
      for (const [src, lineSet] of Object.entries(v.lost?.lines ?? {}).sort(([a], [b]) => cmp(a, b))) {
        parts.push(`${src}:${lineSet}`);
        const loc = makeLocation(src, firstLineOf(lineSet));
        if (loc) related.push({ ...loc, message: { text: `Lost coverage on ${src} lines ${lineSet}` } });
      }
      if (v.lost?.mutants?.length) {
        const sortedMutants = [...v.lost.mutants].sort(cmp);
        parts.push(`mutants ${sortedMutants.join(', ')}`);
        for (const id of sortedMutants) {
          const parsed = parseMutantId(id);
          const loc = parsed ? makeLocation(parsed.source, parsed.line, parsed.col) : null;
          if (loc) related.push({ ...loc, message: { text: `Lost mutant ${id}` } });
        }
      }
      related.sort(compareLocation);
      const numberedRelated = related.map((r, i) => ({ id: i + 1, ...r }));
      const detail = parts.length ? ` (lost ${parts.join('; ')})` : '';
      const primaryLoc = unitLoc ?? (numberedRelated.length ? { physicalLocation: numberedRelated[0].physicalLocation } : null);
      out.push(makeResult(
        'cupel/check-weakens',
        'error',
        `Checked test unit "${v.id}" weakens coverage or fault detection${detail}.`,
        primaryLoc,
        numberedRelated,
      ));
    } else if (v.verdict === 'no-unique-evidence') {
      const ext = v.extend ? ` (overlaps "${v.extend}")` : '';
      out.push(makeResult(
        'cupel/no-unique-evidence',
        'note',
        `Checked test unit "${v.id}" has no unique coverage or mutation evidence${ext}. Cupel never advises deleting tests; read its assertions or consider extending an existing test.`,
        unitLoc,
      ));
    }
  }
}

function locationSortKey(r) {
  const phys = r.locations?.[0]?.physicalLocation;
  return {
    uri: phys?.artifactLocation?.uri ?? '',
    startLine: phys?.region?.startLine ?? 0,
    startColumn: phys?.region?.startColumn ?? 0,
  };
}

function compareResults(a, b) {
  const la = locationSortKey(a);
  const lb = locationSortKey(b);
  return (
    cmp(a.ruleId, b.ruleId) ||
    cmp(la.uri, lb.uri) ||
    la.startLine - lb.startLine ||
    la.startColumn - lb.startColumn ||
    cmp(a.message.text, b.message.text)
  );
}

function buildInvocations(report) {
  const hasTimestamp = typeof report?.generatedAt === 'string' && report.generatedAt.length > 0;
  const diags = Array.isArray(report?.diagnostics) ? report.diagnostics : [];
  if (!hasTimestamp && !diags.length) return null;

  const notifications = diags.map((d) => {
    const where = [d.path, d.test].filter(Boolean).join(' ');
    const text = `${d.code}${where ? ` (${where})` : ''}${d.message ? `: ${d.message}` : ''}`;
    return {
      descriptor: { id: `cupel/diagnostic/${d.code}` },
      level: d.severity === 'error' ? 'error' : 'warning',
      message: { text },
    };
  }).sort((a, b) => (
    cmp(a.descriptor.id, b.descriptor.id) ||
    cmp(a.level, b.level) ||
    cmp(a.message.text, b.message.text)
  ));

  const invocation = {
    executionSuccessful: !diags.some((d) => d.severity === 'error'),
    ...(hasTimestamp ? { endTimeUtc: report.generatedAt } : {}),
    ...(notifications.length ? { toolExecutionNotifications: notifications } : {}),
  };
  return [invocation];
}

/**
 * Formats a Cupel engine report as a deterministic SARIF 2.1.0 log object.
 * @param {'audit'|'report'|'guard'|'check'|string} command
 * @param {object} report
 * @param {{ version?: string }} [options]
 * @returns {object}
 */
export function formatSarif(command, report, { version } = {}) {
  const cmd = command ?? report?.command;
  const rawResults = [];

  if (cmd === 'audit' && report?.audit) collectAudit(report, rawResults);
  else if (cmd === 'report' && Array.isArray(report?.units)) {
    collectReport(report, rawResults);
    for (const id of report.witness?.unproven?.timeouts ?? []) {
      const parsed = parseMutantId(id);
      rawResults.push(makeResult(
        'cupel/timeout-mutant',
        'warning',
        `Mutant ${id} timed out without a credited test kill (unproven; excluded from strict kill rate).`,
        parsed ? makeLocation(parsed.source, parsed.line, parsed.col) : null,
      ));
    }
  } else if (cmd === 'guard' && report?.guard) {
    collectGuard(report, rawResults);
    for (const id of report.witness?.unproven?.timeouts ?? []) {
      const parsed = parseMutantId(id);
      rawResults.push(makeResult(
        'cupel/timeout-mutant',
        'warning',
        `Mutant ${id} timed out without a credited test kill (unproven; excluded from strict kill rate).`,
        parsed ? makeLocation(parsed.source, parsed.line, parsed.col) : null,
      ));
    }
  } else if (cmd === 'check' && report?.check) collectCheck(report, rawResults);

  rawResults.sort(compareResults);

  const ruleIds = [...new Set(rawResults.map((r) => r.ruleId))].sort(cmp);
  const rules = ruleIds.map((id) => RULES[id]);
  const ruleIndexById = new Map(rules.map((r, i) => [r.id, i]));

  const results = rawResults.map((r) => {
    const entry = {
      ruleId: r.ruleId,
      ruleIndex: ruleIndexById.get(r.ruleId),
      level: r.level,
      message: r.message,
    };
    if (r.locations) entry.locations = r.locations;
    if (r.relatedLocations) entry.relatedLocations = r.relatedLocations;
    return entry;
  });

  const driverVersion = typeof version === 'string' && version.length > 0 ? version : DEFAULT_VERSION;
  const run = {
    tool: {
      driver: {
        name: 'Cupel',
        version: driverVersion,
        informationUri: INFORMATION_URI,
        rules,
      },
    },
    results,
  };

  const invocations = buildInvocations(report);
  if (invocations) run.invocations = invocations;
  if (report?.witness) run.properties = { cupelWitness: report.witness };

  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [run],
  };
}
