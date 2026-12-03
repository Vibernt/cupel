// Audit (SPEC 11b, U1-U7): one read-only report across six questions about a
// suite, as a signal for people and coding agents. Pure: no I/O, no clock.
// It never advises removing a test (D5): overlap and look-alikes are evidence.

import { cmp, sortedUnique } from './order.mjs';
import { diff, format, intersect, size, union } from './lines.mjs';
import { atLeastThreshold, coverageRatio } from './rational.mjs';
import { jaccard, lineJaccard } from './model.mjs';

export const AUDIT_NOTICE = 'A signal, not a verdict: no test is ever advised for removal. '
  + 'Overlap and look-alikes are evidence for a person or agent to read; any change to tests must pass guard. '
  + 'Coverage and caught faults show what ran and what was noticed, never whether an expectation is right.';

const PIN_KINDS = new Set(['source-text', 'css-class', 'doc-wording', 'file-snapshot']);
function hasLine(ranges, line) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = ranges[mid];
    if (line < a) hi = mid - 1;
    else if (line > b) lo = mid + 1;
    else return true;
  }
  return false;
}
const lineOf = (own, source, line) => {
  const ranges = own.get(source);
  return ranges !== undefined && hasLine(ranges, line);
};
const jaccardCanMeet = (aSize, bSize, check) => (aSize <= bSize ? check(aSize, bSize) : check(bSize, aSize));
const ext = (file) => (/\.(\w+)$/.exec(file)?.[1] ?? '').toLowerCase();
const FORMS = { rs: 'table-of-cases', py: 'parametrize', js: 'each', mjs: 'each', cjs: 'each', ts: 'each', mts: 'each', cts: 'each', tsx: 'each', jsx: 'each', go: 'table-of-cases', rb: 'table-of-cases' };
const formOf = (file) => FORMS[ext(file)] ?? 'table-of-cases';
const runnerOf = (u) => sortedUnique(u.rowTests.map((t) => t.runner ?? '')).join(',');

/** U2: possibly wrong tests. */
function wrong(model) {
  const out = [];
  for (const u of model.units) {
    const reasons = [];
    if (u.status === 'failed') reasons.push('fails');
    if (u.status === 'skipped') reasons.push('skipped');
    const statuses = u.rowTests.flatMap((t) => t.runStatuses ?? []);
    if (statuses.includes('passed') && statuses.includes('failed')) reasons.push('flaky');
    for (const f of u.findings) {
      if (PIN_KINDS.has(f.kind) && f.deliberate !== true) reasons.push(`pinned:${f.kind}`);
      if (f.kind === 'no-assertion' || f.kind === 'tautology') reasons.push(f.kind);
    }
    if (reasons.length) out.push({ unit: u.id, file: u.file, reasons: sortedUnique(reasons) });
  }
  return out;
}

/** U3: tests that catch no fault, or only by a crash in the code; code that runs with faults unnoticed. */
function falseTests(model, liveBySource, liveKillsByUnit) {
  if (!model.mutation) return { measured: false, units: [], unchecked: [], timeoutOnly: [] };
  const live = model.mutants.filter((m) => m.status !== 'error');
  const units = [];
  for (const u of model.units) {
    if (u.status !== 'passed' || model.fileLevel || !u.targeted) continue;
    let coveredCount = 0;
    for (const [source, ranges] of u.own) {
      const ms = liveBySource.get(source);
      if (!ms) continue;
      for (const m of ms) if (hasLine(ranges, m.line)) coveredCount++;
    }
    if (!coveredCount) continue;
    const caught = liveKillsByUnit.get(u.id) ?? [];
    const kinds = caught.map((m) => {
      const rows = u.rows.filter((r) => m.killKinds?.[r]);
      if (!rows.length) return null;
      return rows.some((r) => m.killKinds[r] === 'assertion') ? 'assertion' : 'panic';
    });
    const entry = { unit: u.id, file: u.file, coveredMutants: coveredCount, kills: caught.length,
      panicKills: kinds.filter((k) => k === 'panic').length };
    if (!caught.length) units.push({ ...entry, reason: 'catches-nothing' });
    else if (kinds.every((k) => k === 'panic')) units.push({ ...entry, reason: 'catches-only-by-panic' });
  }
  const bySource = new Map();
  for (const m of live) {
    if (m.status !== 'survived') continue;
    if (!bySource.has(m.source)) bySource.set(m.source, []);
    bySource.get(m.source).push(m);
  }
  const unchecked = [...bySource].sort(([a], [b]) => cmp(a, b)).map(([source, ms]) => ({
    source,
    lines: format(ms.reduce((set, m) => union(set, [[m.line, m.line]]), [])),
    mutants: ms.sort((a, b) => cmp(a.id, b.id)).map((m) => ({ id: m.id, line: m.line, ...(m.description ? { description: m.description } : {}) })),
  }));
  const timeoutOnly = live.filter((m) => m.status === 'timeout').map((m) => m.id).sort(cmp);
  return { measured: true, units, unchecked, timeoutOnly };
}

/** U4: tests that protect the same thing: equal caught-fault sets (targeted units), or equal own lines. */
function overlap(model, allKillsByUnit) {
  const passed = model.units.filter((u) => u.status === 'passed' && !model.fileLevel);
  const groups = new Map();
  for (const u of passed) {
    let key = null; let basis = null;
    // Only a targeted unit has a complete kill set: a mutant run stops once two test files (or
    // units) caught it, so other units' kill sets can be partial. Those group by own lines.
    if (model.mutation && u.targeted) {
      const kills = (allKillsByUnit.get(u.id) ?? []).map((m) => m.id).sort(cmp);
      if (kills.length) { key = `k${JSON.stringify(kills)}`; basis = 'kills'; }
    }
    if (!key && u.ownLines > 0) {
      key = `l${JSON.stringify([...u.own].sort(([a], [b]) => cmp(a, b)).map(([s, r]) => [s, format(r)]))}`; basis = 'lines';
    }
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { basis, units: [] });
    groups.get(key).units.push(u);
  }
  return [...groups.values()].filter((g) => g.units.length > 1).map((g) => ({
    basis: g.basis,
    units: g.units.map((u) => u.id).sort(cmp),
    crossRunner: new Set(g.units.map(runnerOf)).size > 1,
  })).sort((a, b) => cmp(a.units[0], b.units[0]));
}

/** U5: tests to combine: same-file groups (A9), and same-language look-alikes across files. */
function combine(model, cfg) {
  const groups = (model.groups ?? []).map((g) => ({ group: g.id, file: g.file, units: g.units, form: formOf(g.file) }));
  const eligible = model.fileLevel ? [] : model.units.filter((u) => u.status === 'passed' && u.findings.length === 0 && u.shape);
  const shapeCheck = atLeastThreshold(cfg.advice.shapeSimilarity);
  const lineCheck = atLeastThreshold(cfg.advice.lineJaccard);
  const parent = new Map(eligible.map((u) => [u.id, u.id]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  // Only units with the same extension and criticality can link across files.
  const buckets = new Map();
  for (const u of eligible) {
    const e = ext(u.file);
    if (!buckets.has(e)) buckets.set(e, new Map());
    const byCrit = buckets.get(e);
    if (!byCrit.has(u.critical)) byCrit.set(u.critical, []);
    byCrit.get(u.critical).push(u);
  }
  const requireOverlap = !lineCheck(0, 1);
  for (const byCrit of buckets.values()) {
    for (const peers of byCrit.values()) {
      const link = (u, v) => {
        if (u.file === v.file) return;
        const a = find(u.id); const b = find(v.id);
        if (a === b) return;
        if (!jaccardCanMeet(u.shape.size, v.shape.size, shapeCheck)) return;
        if (!jaccardCanMeet(u.ownLines, v.ownLines, lineCheck)) return;
        const s = jaccard(u.shape, v.shape);
        if (!shapeCheck(s.num, s.den)) return;
        const l = lineJaccard(u.own, v.own, u.ownLines, v.ownLines);
        if (!lineCheck(l.num, l.den)) return;
        parent.set(cmp(a, b) < 0 ? b : a, cmp(a, b) < 0 ? a : b);
      };
      if (requireOverlap && peers.length > 64) {
        // When lineJaccard threshold > 0, two units can only link if they share at least one source.
        const bySource = new Map();
        for (let idx = 0; idx < peers.length; idx++) {
          for (const src of peers[idx].own.keys()) {
            let list = bySource.get(src);
            if (!list) { list = []; bySource.set(src, list); }
            list.push(idx);
          }
        }
        const seen = new Int32Array(peers.length).fill(-1);
        for (let i = 0; i < peers.length; i++) {
          const u = peers[i];
          if (u.ownLines === 0) continue;
          for (const src of u.own.keys()) {
            const list = bySource.get(src);
            for (let k = 0; k < list.length; k++) {
              const j = list[k];
              if (j <= i || seen[j] === i) continue;
              seen[j] = i;
              link(u, peers[j]);
            }
          }
        }
      } else {
        for (let i = 0; i < peers.length; i++) {
          for (let j = i + 1; j < peers.length; j++) link(peers[i], peers[j]);
        }
      }
    }
  }
  const comps = new Map();
  for (const u of eligible) { const r = find(u.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(u); }
  const acrossFiles = [...comps.values()].filter((c) => c.length > 1)
    .map((c) => ({ units: c.map((u) => u.id).sort(cmp), files: sortedUnique(c.map((u) => u.file)), form: 'shared-helper' }))
    .sort((a, b) => cmp(a.units[0], b.units[0]));
  return { groups, acrossFiles };
}

/** U6: coverage per source; sources that could not be measured are listed apart. */
function coverage(model) {
  const files = [];
  const unmeasured = [];
  for (const [source, s] of [...model.sources].sort(([a], [b]) => cmp(a, b))) {
    const reason = model.input.sources[source]?.unmeasured;
    if (reason !== undefined) { unmeasured.push({ source, reason }); continue; }
    if (!size(s.coverable)) continue;
    const covered = intersect(model.covered.get(source) ?? [], s.coverable);
    files.push({ source, critical: s.critical === true, ...coverageRatio(size(covered), size(s.coverable)), uncovered: format(diff(s.coverable, covered)) });
  }
  // Tests that start another interpreter (a Python subprocess, say): what that process runs is not measured, so it
  // can look uncovered (issue 21).
  const startsInterpreter = (model.input.tests ?? []).filter((t) => t.spawnsInterpreter === true && t.status !== 'skipped').length;
  return { files, unmeasured, ...(startsInterpreter ? { startsInterpreter } : {}) };
}

/** U7: where test time goes. */
function speed(model, limit) {
  const slowest = [...model.units].filter((u) => u.durationMs > 0)
    .sort((a, b) => b.durationMs - a.durationMs || cmp(a.id, b.id)).slice(0, limit)
    .map((u) => ({ unit: u.id, durationMs: u.durationMs }));
  const slowLowValue = model.units.filter((u) => (u.reasons ?? []).includes('slow-low-value')).map((u) => u.id).sort(cmp);
  let mutationCostMs = null;
  if (model.mutation) {
    const unitsBySource = new Map();
    for (const u of model.units) {
      if (!u.durationMs) continue;
      for (const source of u.own.keys()) {
        if (!unitsBySource.has(source)) unitsBySource.set(source, []);
        unitsBySource.get(source).push(u);
      }
    }
    mutationCostMs = 0;
    for (const m of model.mutants) {
      if (m.status === 'error') continue;
      for (const u of unitsBySource.get(m.source) ?? []) {
        if (lineOf(u.own, m.source, m.line)) mutationCostMs += u.durationMs;
      }
    }
  }
  return { slowest, slowLowValue, mutationCostMs };
}

/** The audit section (SPEC 11b). `args.limit` bounds `speed.slowest` (default 10). */
export function auditSection(model, cfg, args = {}) {
  const limit = args.limit ?? 10;
  const w = wrong(model);
  const liveBySource = new Map();
  const liveKillsByUnit = new Map();
  const allKillsByUnit = new Map();
  if (model.mutation) {
    for (const m of model.mutants) {
      if (m.detected) {
        for (const uid of m.killerUnits) {
          if (!allKillsByUnit.has(uid)) allKillsByUnit.set(uid, []);
          allKillsByUnit.get(uid).push(m);
        }
      }
      if (m.status === 'error') continue;
      if (!liveBySource.has(m.source)) liveBySource.set(m.source, []);
      liveBySource.get(m.source).push(m);
      if (m.detected) {
        for (const uid of m.killerUnits) {
          if (!liveKillsByUnit.has(uid)) liveKillsByUnit.set(uid, []);
          liveKillsByUnit.get(uid).push(m);
        }
      }
    }
  }
  return {
    notice: AUDIT_NOTICE,
    wrong: w,
    falseTests: falseTests(model, liveBySource, liveKillsByUnit),
    overlap: overlap(model, allKillsByUnit),
    combine: combine(model, cfg),
    coverage: coverage(model),
    speed: { ...speed(model, limit), flaky: w.filter((x) => x.reasons.includes('flaky')).map((x) => x.unit) },
  };
}
