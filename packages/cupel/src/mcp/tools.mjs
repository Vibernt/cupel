// MCP tool contracts and the in-process bridge to the CLI command implementations.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { main } from '../cli/main.mjs';
import { summaryLine } from '../cli/human.mjs';
import { evaluateCandidatePatch, selectBestCandidate, formatDualOracleAgent } from '../engine/dual-oracle.mjs';
import { SnapshotError } from './report-snapshots.mjs';

const string = { type: 'string', minLength: 1 };
const paths = { input: string, baseInput: string, headInput: string, config: string };
const collectOpts = {
  runs: { type: 'integer', minimum: 1 },
  out: string,
};
const mutateOpts = {
  ...collectOpts,
  noMutation: { type: 'boolean' },
  typecheck: { enum: ['off', 'auto', 'oj', 'tsgo', 'tsc'] },
  reuse: string,
  noReuse: { type: 'boolean' },
};
const pages = {
  page: { type: 'integer', minimum: 1 },
  pageSize: { type: 'integer', minimum: 1, maximum: 200 },
};
const schema = (properties) => ({ type: 'object', properties, additionalProperties: false });

export const TOOLS = [
  {
    name: 'cupel_check',
    description: 'Before committing new or changed tests, review their evidence. Pass tests as test IDs or files. With no tests, check all collected units. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ ...paths, ...mutateOpts, tests: { type: 'array', items: string }, base: string }),
  },
  {
    name: 'cupel_report',
    description: 'Get the whole-suite picture: coverage, mutation, tiers and advice across all 7 Core runtimes (JS/TS, Python, Rust, Go, Ruby Minitest, Dart & Flutter, Cloudflare workerd). Set retain:true to save a historical report for page replay with snapshotId; ordinary calls remain fresh. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ input: string, config: string, ...mutateOpts, ...pages, retain: { type: 'boolean' }, snapshotId: string }),
  },
  {
    name: 'cupel_review',
    description: 'Before deleting or merging tests: get evidence per candidate, read the test code, propose a change, then run cupel_guard; Cupel never advises removal.',
    inputSchema: schema({ input: string, config: string, ...mutateOpts, units: { type: 'array', items: string }, limit: { type: 'integer', minimum: 0 }, assertions: string }),
  },
  {
    name: 'cupel_audit',
    description: 'Get a read-only signal on how to improve the test suite: possibly wrong tests, tests that run faulty code but catch nothing (or only by crashes), code that runs with faults unnoticed, tests protecting the same thing, tests to combine, coverage with unmeasured code apart, and where time goes. Cupel never advises removing tests; any change must pass cupel_guard.',
    inputSchema: schema({ input: string, config: string, ...mutateOpts, limit: { type: 'integer', minimum: 0 } }),
  },
  {
    name: 'cupel_guard',
    description: 'Before removing or rewriting tests, compare the base with the working tree or saved inputs across all 7 Core runtimes (JS/TS, Python, Rust, Go, Ruby Minitest, Dart & Flutter, Cloudflare workerd). With no base, compare HEAD. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ ...paths, ...mutateOpts, base: string, changed: string, allowRuntimeChange: { type: 'boolean' }, approvals: { anyOf: [string, { type: 'array', items: { type: 'object', properties: { action: { enum: ['remove', 'downgrade'] }, id: string, by: string }, required: ['action', 'id', 'by'], additionalProperties: false } }] } }),
  },
  {
    name: 'cupel_plan',
    description: 'Choose what to run first: critical and changed tests before the rest. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ input: string, config: string, ...collectOpts, changed: string }),
  },
  {
    name: 'cupel_label',
    description: 'Inspect test tiers and why each tier applies. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ input: string, config: string, ...collectOpts, ...pages }),
  },
  {
    name: 'cupel_diff',
    description: 'Fast, explicitly scoped inner-loop check on changed lines while editing (selects only covering tests from a saved coverage map and mutates changed lines only; wholeGuardPass is always false — run cupel_guard before merging). Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ input: string, config: string, base: string, files: { type: 'array', items: string }, runs: { type: 'integer', minimum: 1 }, noMutation: { type: 'boolean' }, typecheck: { enum: ['off', 'auto', 'oj', 'tsgo', 'tsc'] }, maxMutants: { type: 'integer', minimum: 1 }, reuse: string, noReuse: { type: 'boolean' } }),
  },
  {
    name: 'cupel_doctor',
    description: 'Fast read-only health check of project config, runtimes and collectors without running project tests. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({ config: string }),
  },
  {
    name: 'cupel_guard_invariance',
    description: 'Pure deterministic dual-oracle invariance guard (zero LLM calls, zero network). Classify candidate test patches across base_commit and independent plausible fixes (VERIFIED_INVARIANT, OVER_SPECIFIED, PRE_FIX_PINNED, FIX_DEPENDENT), lint brittle assertions, and deterministically rank candidates using invariance + bug-line focus coverage + StrictKill. Pass either inline candidates or a JSON file path in input. Cupel never advises removing tests; no-unique-evidence means a person may review, never delete.',
    inputSchema: schema({
      input: string,
      candidates: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            candidateId: string,
            baseOutcomes: { type: 'object' },
            fixOutcomesList: { type: 'array', items: { type: 'object' } },
            diffText: { type: 'string' },
            mutation: { type: 'object' },
            lintOpts: { type: 'object' },
          },
          additionalProperties: false,
        },
      },
    }),
  },
];

const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));
const own = (value, key) => Object.hasOwn(value, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Validate the parameter types before passing any argument to the CLI. */
export function validateCall(name, args) {
  const tool = byName.get(name);
  if (!tool) return `unknown tool ${JSON.stringify(name)}`;
  if (!object(args)) return 'arguments must be an object';
  for (const required of tool.inputSchema.required ?? [])
    if (!own(args, required)) return `${required} is required`;
  if (name === 'cupel_report' && own(args, 'snapshotId')) {
    for (const key of Object.keys(args)) {
      if (!['snapshotId', 'page', 'pageSize'].includes(key)) return `snapshotId replay accepts only snapshotId, page and pageSize; ${JSON.stringify(key)} is an execution argument`;
    }
  }
  const properties = tool.inputSchema.properties;
  for (const [key, value] of Object.entries(args)) {
    if (!own(properties, key)) return `unknown argument ${JSON.stringify(key)}`;
    if (properties[key].enum && !properties[key].enum.includes(value))
      return `${key} must be ${properties[key].enum.join(' or ')}`;
    if (['page', 'pageSize', 'runs', 'maxMutants'].includes(key)) {
      if (!Number.isSafeInteger(value) || value < 1 || (key === 'pageSize' && value > 200)) return `${key} must be a positive integer${key === 'pageSize' ? ' at most 200' : ''}`;
    } else if (['retain', 'allowRuntimeChange', 'noMutation', 'noReuse'].includes(key)) {
      if (typeof value !== 'boolean') return `${key} must be a boolean`;
    } else if (key === 'tests' || key === 'units' || key === 'files') {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item)) return `${key} must be an array of non-empty strings`;
    } else if (key === 'limit') {
      if (!Number.isSafeInteger(value) || value < 0) return 'limit must be a nonnegative safe integer';
    } else if (key === 'approvals') {
      if (typeof value === 'string' && value) continue;
      if (!Array.isArray(value) || value.some((item) => !object(item) || !['remove', 'downgrade'].includes(item.action)
        || typeof item.id !== 'string' || !item.id || typeof item.by !== 'string' || !item.by
        || Object.keys(item).some((field) => !['action', 'id', 'by'].includes(field)))) return 'approvals must be a path or a list of { action, id, by }';
    } else if (key === 'candidates') {
      if (!Array.isArray(value) || value.length === 0) return 'candidates must be a non-empty array of candidate objects';
      for (const item of value) {
        if (!object(item)) return 'each candidate must be an object';
        for (const field of Object.keys(item)) {
          if (!['candidateId', 'baseOutcomes', 'fixOutcomesList', 'diffText', 'mutation', 'lintOpts'].includes(field)) {
            return `unknown candidate field ${JSON.stringify(field)}`;
          }
        }
        if (own(item, 'candidateId') && (typeof item.candidateId !== 'string' || !item.candidateId)) return 'candidateId must be a non-empty string';
        if (own(item, 'baseOutcomes') && !object(item.baseOutcomes)) return 'baseOutcomes must be an object';
        if (own(item, 'fixOutcomesList') && (!Array.isArray(item.fixOutcomesList) || item.fixOutcomesList.some((fx) => !object(fx)))) return 'fixOutcomesList must be an array of objects';
        if (own(item, 'diffText') && typeof item.diffText !== 'string') return 'diffText must be a string';
        if (own(item, 'mutation') && item.mutation !== null && !object(item.mutation)) return 'mutation must be an object';
        if (own(item, 'lintOpts') && !object(item.lintOpts)) return 'lintOpts must be an object';
      }
    } else if (typeof value !== 'string' || !value) return `${key} must be a non-empty string`;
  }
  if (name === 'cupel_guard_invariance') {
    if (own(args, 'input') && own(args, 'candidates')) return 'use either input or candidates';
    if (!own(args, 'input') && !own(args, 'candidates')) return 'cupel_guard_invariance requires either input or candidates';
  }
  if (own(args, 'input') && own(args, 'headInput')) return 'use either input or headInput';
  if (own(args, 'base') && own(args, 'baseInput')) return 'use either base or baseInput';
  if (own(args, 'base') && own(args, 'files')) return 'use either base or files';
  if (own(args, 'reuse') && args.noReuse === true) return 'use either reuse or noReuse';
  return null;
}

function commandArgs(name, p, { quiet = true } = {}) {
  const cmd = name.slice('cupel_'.length).replaceAll('_', '-');
  const args = [cmd, '--json', ...(quiet ? ['--quiet'] : [])];
  const option = (key, value) => { if (value !== undefined) args.push(`--${key}`, value); };
  option('config', p.config);
  if (cmd === 'doctor') return args;
  if (cmd === 'diff') {
    option('base', p.base);
    for (const file of p.files ?? []) option('files', file);
    option('input', p.input);
    if (p.runs !== undefined) option('runs', String(p.runs));
    if (p.noMutation === true) args.push('--no-mutation');
    if (p.typecheck !== undefined) option('typecheck', p.typecheck);
    if (p.maxMutants !== undefined) option('max-mutants', String(p.maxMutants));
    if (p.reuse !== undefined) option('reuse', p.reuse);
    if (p.noReuse === true) args.push('--no-reuse');
    return args;
  }
  if (p.runs !== undefined) option('runs', String(p.runs));
  if (p.out !== undefined) option('out', p.out);
  if (p.noMutation === true) args.push('--no-mutation');
  if (p.typecheck !== undefined) option('typecheck', p.typecheck);
  if (p.reuse !== undefined) option('reuse', p.reuse);
  if (p.noReuse === true) args.push('--no-reuse');
  if (cmd === 'guard') {
    option('base', p.base ?? (p.baseInput === undefined ? 'HEAD' : undefined));
    option('base-input', p.baseInput);
    option('head-input', p.headInput ?? p.input);
    option('changed', p.changed);
    if (typeof p.approvals === 'string') option('approvals', p.approvals);
    if (p.allowRuntimeChange === true) args.push('--allow-runtime-change');
  } else if (cmd === 'check') {
    option('input', p.input);
    option('head-input', p.headInput);
    option('base', p.base);
    option('base-input', p.baseInput);
    args.push(...(p.tests ?? []));
  } else {
    option('input', p.input);
    if (cmd === 'plan') option('changed', p.changed);
    if (cmd === 'audit') option('limit', p.limit === undefined ? undefined : String(p.limit));
    if (cmd === 'review') {
      for (const unit of p.units ?? []) option('units', unit);
      option('limit', p.limit === undefined ? undefined : String(p.limit));
      option('assertions', p.assertions);
    }
  }
  return args;
}

function pageReport(report, p) {
  if (!Array.isArray(report.units)) return report;
  const page = p.page ?? 1;
  const size = p.pageSize ?? 50;
  return {
    ...(report.runtimes ? { runtime: report.runtime, runtimes: report.runtimes } : {}),
    suite: report.suite,
    units: report.units.slice((page - 1) * size, page * size),
    groups: report.groups,
    ...(report.witness ? { witness: report.witness } : {}),
    page,
    pages: Math.ceil(report.units.length / size),
  };
}

function summary(cmd, report, exit, error) {
  if (!report) return `${cmd}: ${error.trim().split('\n')[0] || `failed (exit ${exit})`}`;
  if (exit >= 2) return `${cmd}: ${report.diagnostics?.[0]?.message ?? `failed (exit ${exit})`}`;
  if (cmd === 'diff') {
    const m = report.mutation;
    const killed = m ? (m.killed ?? m.caught) : 0;
    const timeouts = m?.timeouts ? `, ${m.timeouts} timeout(s)` : '';
    const mut = m ? `, ${killed}/${m.total} faults killed${timeouts}, ${m.unnoticed} unnoticed` : '';
    return `diff ${report.pass ? 'passed' : 'failed'}: ${report.changedSources.length} changed source(s), ${report.coverage.covered}/${report.coverage.changedLines} changed lines covered${mut}; wholeGuardPass=false`;
  }
  if (cmd === 'doctor') {
    const failed = (report.checks ?? []).filter((c) => c.status === 'fail').length;
    const warned = (report.checks ?? []).filter((c) => c.status === 'warn').length;
    return `doctor: ${report.ok ? 'ready' : `${failed} failing check(s)`}${warned ? `, ${warned} warning(s)` : ''}`;
  }
  if (cmd === 'guard') {
    const w = report.witness;
    const witness = w ? `; witness ${w.killedCriticalMutants.length} killed critical${w.unproven?.timeouts?.length ? `, ${w.unproven.timeouts.length} timeout(s)` : ''}${w.complete ? '' : ' (unproven assumptions disclosed)'}` : '';
    return `guard ${report.guard.pass ? 'passed' : 'failed'}; ${report.guard.checks.length} checks${witness}`;
  }
  if (cmd === 'check') return `check ${exit === 1 ? 'failed' : 'passed'}; ${report.check.verdicts.length} verdicts`;
  if (cmd === 'plan') return `plan: ${report.plan.order.length} units, expected ${report.plan.expectedMs} ms`;
  if (cmd === 'audit') {
    const a = report.audit;
    return `audit: ${a.wrong.length} possibly wrong, ${a.falseTests.measured ? `${a.falseTests.units.length} catching nothing, ${a.falseTests.unchecked.reduce((n, s) => n + s.mutants.length, 0)} unnoticed faults` : 'fault catching not measured'}, ${a.overlap.length} overlap groups, ${a.combine.groups.length + a.combine.acrossFiles.length} to combine, ${a.coverage.unmeasured.length} unmeasured sources; read the evidence, then run cupel_guard on any change`;
  }
  if (cmd === 'review') return `review: ${report.review.candidates.length} candidates (${report.review.critical} critical); read code, then run cupel_guard`;
  const line = summaryLine(report.suite);
  return cmd === 'label' && exit === 1 ? `label failed: ${line}` : line;
}

function snapshotFailure(cause) {
  const message = `${cause.message}; call cupel_report without snapshotId for a fresh report`;
  return {
    content: [
      { type: 'text', text: `report snapshot error: ${message}` },
      { type: 'text', text: JSON.stringify({ error: { code: cause.code, message } }) },
    ],
    isError: true,
  };
}

const snapshotMetadata = (snapshotId, replay) => ({ snapshotId,
  snapshot: { kind: 'report', replay, historical: true } });

export async function callTool(name, params, { root, env, reportSnapshots, executeMain = main, onProgress = null }) {
  if (name === 'cupel_guard_invariance') {
    let items;
    if (own(params, 'input')) {
      try {
        const raw = JSON.parse(readFileSync(resolve(root, params.input), 'utf8'));
        items = Array.isArray(raw?.candidates) ? raw.candidates : [raw];
      } catch (cause) {
        const msg = `guard-invariance: could not read ${params.input}: ${cause?.message ?? cause}`;
        return {
          content: [
            { type: 'text', text: msg.replaceAll('\n', ' ') },
            { type: 'text', text: JSON.stringify({ error: { code: 'invalid_input', message: msg } }) },
          ],
          isError: true,
        };
      }
    } else {
      items = params.candidates;
    }
    const evaluations = items.map((item, idx) =>
      evaluateCandidatePatch({
        candidateId: item?.candidateId ?? `cand-${idx + 1}`,
        baseOutcomes: item?.baseOutcomes ?? {},
        fixOutcomesList: item?.fixOutcomesList ?? [],
        diffText: item?.diffText ?? '',
        mutation: item?.mutation ?? null,
        lintOpts: item?.lintOpts ?? {},
      }),
    );
    const { selected, ranked } = selectBestCandidate(evaluations);
    const agentDiagnostic = selected ? formatDualOracleAgent(selected) : '';
    const payload = { kind: 'guard-invariance', selected, ranked, agentDiagnostic };
    const passing = ranked.filter((r) => r.pass).length;
    const c = selected?.matrix?.counts ?? { verifiedInvariant: 0, overSpecified: 0, preFixPinned: 0, fixDependent: 0 };
    const line = selected
      ? `guard-invariance ${selected.pass ? 'PASS' : 'FAIL'} (${selected.verdict}): selected ${selected.candidateId} (${passing}/${ranked.length} passing; inv=${c.verifiedInvariant} over=${c.overSpecified} pin=${c.preFixPinned} fixdep=${c.fixDependent})`
      : 'guard-invariance FAIL: no candidates evaluated';
    return {
      content: [
        { type: 'text', text: line.replaceAll('\n', ' ') },
        { type: 'text', text: JSON.stringify(payload) },
      ],
      isError: false,
    };
  }
  const cmd = name.slice('cupel_'.length).replaceAll('_', '-');
  if (cmd === 'report' && own(params, 'snapshotId')) {
    try {
      if (!reportSnapshots) throw new SnapshotError('unavailable', 'report snapshots are unavailable in this server context');
      const { report, exit } = reportSnapshots.get(params.snapshotId, root);
      return {
        content: [
          { type: 'text', text: `historical report replay; ${summary(cmd, report, exit, '')}` },
          { type: 'text', text: JSON.stringify({ ...pageReport(report, params), ...snapshotMetadata(params.snapshotId, true) }) },
        ],
        isError: false,
      };
    } catch (cause) {
      if (cause instanceof SnapshotError) return snapshotFailure(cause);
      throw cause;
    }
  }
  let result;
  let stderr = '';
  let errBuf = '';
  const exit = await executeMain(commandArgs(name, params, { quiet: !onProgress }), {
    cwd: root,
    env,
    out: () => {},
    err: (chunk) => {
      stderr += chunk;
      if (onProgress) {
        errBuf += chunk;
        let nl;
        while ((nl = errBuf.indexOf('\n')) !== -1) {
          const text = errBuf.slice(0, nl).trim();
          errBuf = errBuf.slice(nl + 1);
          if (text) onProgress(text);
        }
      }
    },
    colour: false,
    result: (value) => { result = value; },
    strictDependencies: true,
    allTests: cmd === 'check' && params.tests === undefined,
    approvals: Array.isArray(params.approvals) ? params.approvals : undefined,
  });
  const report = result?.report;
  let data = report === undefined ? { exit, error: stderr.trim() } :
    ['report', 'label'].includes(cmd) ? pageReport(report, params) : report;
  let line = summary(cmd, report, exit, stderr).replaceAll('\n', ' ');
  if (cmd === 'report' && params.retain === true && (exit === 0 || exit === 1)) {
    try {
      if (!reportSnapshots) throw new SnapshotError('unavailable', 'report snapshots are unavailable in this server context');
      const snapshotId = reportSnapshots.put(report, exit);
      data = { ...data, ...snapshotMetadata(snapshotId, false) };
      line = `saved historical report; ${line}`;
    } catch (cause) {
      if (cause instanceof SnapshotError) return snapshotFailure(cause);
      throw cause;
    }
  }
  return {
    content: [
      { type: 'text', text: line },
      { type: 'text', text: JSON.stringify(data) },
    ],
    isError: exit === 2 || exit === 3,
  };
}
