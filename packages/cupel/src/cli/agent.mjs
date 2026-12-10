// Pointer-first compact output (`--agent` / `--format agent`) for coding agents.
// Deterministic, D5-compliant (never advises deleting tests), capped to <= 300 tokens (~1120 chars).

import { lines as parseLines } from '../engine/lines.mjs';
import { cmp } from '../engine/order.mjs';

const MAX_CHARS = 1120; // <= ~280 tokens (ceil(chars / 4) <= 280, safely under 300 tokens)

function hasLine(intervals, line) {
  for (const [a, b] of intervals) {
    if (line >= a && line <= b) return true;
    if (line < a) return false;
  }
  return false;
}

/** Builds a fast `(source, line) -> sorted covering test files` lookup from a Cupel input. */
function buildCoverIndex(input) {
  if (!input?.coverage) return null;
  const bySource = new Map();
  const add = (source, file, spec) => {
    if (!spec) return;
    const iv = parseLines(String(spec));
    if (!iv.length) return;
    let list = bySource.get(source);
    if (!list) { list = []; bySource.set(source, list); }
    list.push({ file, iv });
  };
  const fileOfTest = new Map((input.tests ?? []).map((t) => [t.id, t.file]));
  for (const [tid, covMap] of Object.entries(input.coverage.byTest ?? {})) {
    const file = fileOfTest.get(tid);
    if (!file || !covMap) continue;
    for (const [src, spec] of Object.entries(covMap)) add(src, file, spec);
  }
  for (const bucket of [input.coverage.byFile, input.coverage.setup]) {
    for (const [file, covMap] of Object.entries(bucket ?? {})) {
      if (!covMap) continue;
      for (const [src, spec] of Object.entries(covMap)) add(src, file, spec);
    }
  }
  return (source, line) => {
    const files = new Set();
    for (const entry of bySource.get(source) ?? []) {
      if (hasLine(entry.iv, line)) files.add(entry.file);
    }
    return [...files].sort(cmp);
  };
}

function parseMutantPointer(id) {
  const m = /^(.+):(\d+):(\d+):([^:]+)(?::[^:]+)?$/.exec(String(id ?? ''));
  if (!m) return { source: null, line: null, short: String(id ?? '') };
  return { source: m[1], line: Number(m[2]), short: `${m[1]}:${m[2]}:${m[3]}:${m[4]}` };
}

function shortHint(desc, maxLen = 48) {
  if (!desc) return '';
  const clean = String(desc).replace(/\s+in\s+`[^`]*`$/, '').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function witnessTag(w) {
  if (!w) return 'n/a';
  if (w.complete) return 'complete';
  const u = w.unproven ?? {};
  const parts = [];
  if (u.timeouts?.length) parts.push(`to:${u.timeouts.length}`);
  if (u.noCoverage) parts.push(`nc:${u.noCoverage}`);
  if (u.errors) parts.push(`err:${u.errors}`);
  if (u.unmeasuredSources?.length) parts.push(`unm:${u.unmeasuredSources.length}`);
  if (u.skippedTests) parts.push(`skip:${u.skippedTests}`);
  if (u.sampled) parts.push('sampled');
  if (u.singleRun) parts.push('1run');
  if (u.partialCatches) parts.push('1st-catch');
  if (u.mutationUnmeasured) parts.push('no-mut');
  if (u.runtimeChanged) parts.push('rt-chg');
  if (u.scoped) parts.push('scoped');
  return `unproven(${parts.join(',') || 'yes'})`;
}

function scoreFromInput(input) {
  const mutants = input?.mutation?.mutants;
  if (!Array.isArray(mutants) || !mutants.length) return null;
  let killed = 0, timeouts = 0, survived = 0, noCoverage = 0;
  for (const m of mutants) {
    if (m.status === 'killed') killed++;
    else if (m.status === 'timeout') timeouts++;
    else if (m.status === 'survived') survived++;
    else if (m.status === 'no-coverage') noCoverage++;
  }
  const evaluated = killed + timeouts + survived + noCoverage;
  const strictKillRate = evaluated > 0 ? Math.floor((killed * 10000) / evaluated) / 100 : null;
  return { killed, timeouts, survived, noCoverage, strictKillRate };
}

function mutTag(m, input = null) {
  const src = m ?? scoreFromInput(input);
  if (!src) return 'mut=n/a';
  const rate = src.strictKillRate === null || src.strictKillRate === undefined ? 'n/a' : `${src.strictKillRate}%`;
  const surv = src.survived ?? src.survivors?.length ?? src.unnoticed ?? 0;
  return `strictKill=${rate} (${src.killed ?? 0}k/${src.timeouts ?? 0}to/${surv}s${src.noCoverage ? `/${src.noCoverage}nc` : ''})`;
}

/** Greedily packs header + pointer lines within MAX_CHARS (<= ~280 tokens). */
function packBudget(header, pointers) {
  const out = [header];
  let len = header.length + 1;
  let omitted = 0;
  for (let i = 0; i < pointers.length; i++) {
    const line = pointers[i];
    const reserve = i < pointers.length - 1 ? 24 : 0;
    if (len + line.length + 1 + reserve > MAX_CHARS) {
      omitted = pointers.length - i;
      break;
    }
    out.push(line);
    len += line.length + 1;
  }
  if (omitted > 0) out.push(`... +${omitted} more`);
  return `${out.join('\n')}\n`;
}

function formatPointer(tag, m, coverOf) {
  const parsed = parseMutantPointer(m.id ?? m);
  const src = m.source ?? parsed.source;
  const line = m.line ?? parsed.line;
  const hint = shortHint(m.description);
  const tests = coverOf && src && line ? coverOf(src, line).slice(0, 2) : [];
  const parts = [`${tag} ${parsed.short}`];
  if (hint) parts.push(`hint: ${hint}`);
  if (tests.length) parts.push(`tests: ${tests.join(', ')}`);
  return parts.join(' | ');
}

/** Formats `report`, `audit`, `guard`, or `check` engine output as pointer-first agent text. */
export function formatAgent(command, report, { input = null } = {}) {
  const coverOf = buildCoverIndex(input);
  const pointers = [];

  if (command === 'guard') {
    const g = report.guard;
    const failed = (g?.checks ?? []).filter((c) => !c.pass && !c.notCompared);
    const header = `cupel guard ${g?.pass ? 'PASS' : 'FAIL'} | failed=[${failed.map((c) => c.id).join(',') || 'none'}] | ${mutTag(report.suite?.mutation, input)} | witness=${witnessTag(report.witness)}`;
    for (const c of failed) {
      if (c.lost?.mutants?.length) {
        for (const id of c.lost.mutants) {
          const rawM = input?.mutation?.mutants?.find((x) => x.id === id);
          pointers.push(formatPointer(`lost(${c.id})`, rawM ?? { id }, coverOf));
        }
      } else if (c.lost?.lines && Object.keys(c.lost.lines).length) {
        for (const [src, lns] of Object.entries(c.lost.lines)) pointers.push(`lost(${c.id}) ${src}:${lns}`);
      } else if (c.units?.length) {
        pointers.push(`fail(${c.id}) units: ${c.units.slice(0, 3).join(', ')}`);
      } else if (c.sources?.length) {
        pointers.push(`fail(${c.id}) sources: ${c.sources.slice(0, 3).join(', ')}`);
      } else {
        pointers.push(`fail(${c.id})${c.missing ? ' head has no mutation data' : ''}`);
      }
    }
    for (const id of report.witness?.unproven?.timeouts ?? []) {
      pointers.push(formatPointer('timeout', { id }, coverOf));
    }
    return packBudget(header, pointers);
  }

  if (command === 'audit') {
    const a = report.audit;
    const cov = report.suite?.coverage?.pct ?? a?.coverage?.overall?.pct;
    const header = `cupel audit | cov=${cov ?? 'n/a'}% | ${mutTag(report.suite?.mutation, input)} | witness=${witnessTag(report.witness)}`;
    for (const w of a?.wrong ?? []) {
      pointers.push(`wrong ${w.unit} | ${w.reasons.join(',')}`);
    }
    for (const f of a?.falseTests?.unchecked ?? []) {
      for (const m of f.mutants ?? []) {
        pointers.push(formatPointer('surv', { ...m, source: f.source }, coverOf));
      }
    }
    for (const u of a?.falseTests?.units ?? []) {
      pointers.push(`weak ${u.unit} | ${u.kind}`);
    }
    for (const id of report.witness?.unproven?.timeouts ?? []) {
      pointers.push(formatPointer('timeout', { id }, coverOf));
    }
    return packBudget(header, pointers);
  }

  if (command === 'check') {
    const verdicts = report.check?.verdicts ?? [];
    const bad = verdicts.filter((v) => !['adds-value', 'no-unique-evidence'].includes(v.verdict));
    const header = `cupel check ${bad.length === 0 ? 'PASS' : 'FAIL'} | verdicts=${verdicts.length} | issues=${bad.length}`;
    for (const v of verdicts) {
      if (v.verdict === 'adds-value') continue;
      const extra = [];
      if (v.lost?.mutants?.length) extra.push(`lost:${v.lost.mutants.slice(0, 2).map((id) => parseMutantPointer(id).short).join(',')}`);
      if (v.brittle?.length) extra.push(`brittle:${v.brittle.join(',')}`);
      pointers.push(`${v.verdict} ${v.id}${extra.length ? ` | ${extra.join(' ')}` : ''}`);
    }
    return packBudget(header, pointers);
  }

  // Default: `report`
  const s = report.suite ?? {};
  const header = `cupel report | tests=${s.tests ?? 0} | cov=${s.coverage?.pct ?? 'n/a'}% | ${mutTag(s.mutation)} | witness=${witnessTag(report.witness)}`;
  const rawMutants = input?.mutation?.mutants ?? [];
  for (const m of rawMutants) {
    if (m.status === 'survived') pointers.push(formatPointer('surv', m, coverOf));
  }
  for (const m of rawMutants) {
    if (m.status === 'timeout') pointers.push(formatPointer('timeout', m, coverOf));
  }
  for (const u of report.units ?? []) {
    if (u.advice && u.advice !== 'keep') pointers.push(`unit(${u.advice}) ${u.id} | ${u.reasons.join(',')}`);
  }
  return packBudget(header, pointers);
}

/** Formats `cupel diff` result as pointer-first agent text (<= ~280 tokens). */
export function formatAgentDiff(result, { input = null } = {}) {
  const coverOf = buildCoverIndex(input);
  const cov = result.coverage ?? { covered: 0, changedLines: 0, uncovered: {} };
  const header = `cupel diff ${result.pass ? 'PASS' : 'FAIL'} (scoped) | cov=${cov.covered}/${cov.changedLines} | ${mutTag(result.mutation)} | witness=${witnessTag(result.witness)}`;
  const pointers = [];
  for (const tid of result.failedTests ?? []) pointers.push(`fail-test ${tid}`);
  for (const [src, lns] of Object.entries(cov.uncovered ?? {})) pointers.push(`uncov ${src}:${lns}`);
  for (const m of result.mutation?.survivors ?? []) pointers.push(formatPointer('surv', m, coverOf));
  for (const m of result.mutation?.timedOut ?? []) pointers.push(formatPointer('timeout', m, coverOf));
  return packBudget(header, pointers);
}
