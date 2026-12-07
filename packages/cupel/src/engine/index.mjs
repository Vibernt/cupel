// The Cupel engine (cupel-spec/1): a pure function from command, inputs, config and arguments to
// a report and an exit code. No I/O, no clock, no randomness. See spec/SPEC.md.

import { cmp } from './order.mjs';
import { effectiveConfig } from './config.mjs';
import { schemaDiagnostics, integrityDiagnostics, argumentDiagnostics, testArgumentDiagnostics } from './integrity.mjs';
import { buildModel } from './model.mjs';
import { advise, fileSummaries } from './advice.mjs';
import { suiteSection, unitEntry, planSection, checkSection, guardSection, witnessSection } from './commands.mjs';
import { orderKeys } from './keyorder.mjs';
import { tokens } from './match.mjs';
import { reviewSection } from './review.mjs';
import { auditSection } from './audit.mjs';
import { analyseReviewAssertions } from '../analysis/assertions.mjs';

export const SPEC_VERSION = 'cupel-spec/1';
export const COMMANDS = Object.freeze(['report', 'plan', 'check', 'guard', 'label', 'validate', 'review', 'audit']);

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const EXIT_ENVIRONMENT = 3;

const diagnosticOrder = (a, b) =>
  cmp(a.code, b.code) || cmp(a.path ?? '', b.path ?? '') || cmp(a.test ?? '', b.test ?? '') || cmp(a.message ?? '', b.message ?? '');

function finish(schemas, base, extra, diagnostics, exit) {
  const sorted = [];
  const seen = new Set();
  for (const d of [...diagnostics].sort(diagnosticOrder)) {
    const key = JSON.stringify([d.code, d.severity, d.path, d.test, d.message]);
    if (!seen.has(key)) sorted.push(d);
    seen.add(key);
  }
  const report = { ...base, ...extra, diagnostics: sorted };
  return { report: orderKeys(schemas.report, schemas.report, report), exit };
}

/**
 * Runs one command.
 * @param {'report'|'plan'|'check'|'guard'|'label'|'validate'|'review'|'audit'} command
 * @param {{ input?: object, base?: object, head?: object, assertions?: object }} inputs
 * @param {object} config the parsed cupel.json, or {}
 * @param {{ changed?: object, tests?: string[], units?: string[], limit?: number, approvals?: object[], generatedAt?: string }} args
 * @param {{ input: object, config: object, report: object }} schemas
 * @returns {{ report: object, exit: number }}
 */
export function run(command, inputs = {}, config = {}, args = {}, schemas) {
  if (!COMMANDS.includes(command)) throw new TypeError(`unknown command: ${command}`);
  if (!schemas || !schemas.input || !schemas.config || !schemas.report) throw new TypeError('schemas.input, schemas.config and schemas.report are required');
  inputs = inputs ?? {};
  args = args ?? {};
  const base = { spec: SPEC_VERSION, kind: 'report', command };
  // After exit 2 or 3 only spec, kind, command and diagnostics are present (report schema).
  const stop = (diagnostics, exit) => finish(schemas, base, {}, diagnostics, exit);

  // Which documents this command reads.
  const docs = [];
  if (command === 'guard') {
    docs.push(['base', inputs.base], ['head', inputs.head]);
  } else if (command === 'check' && inputs.base !== undefined) {
    docs.push(['base', inputs.base], ['head', inputs.head ?? inputs.input]);
  } else {
    docs.push([null, inputs.input ?? inputs.head]);
  }
  const diagnostics = [];
  for (const [label, doc] of docs) {
    if (doc === undefined || doc === null) {
      diagnostics.push({ code: 'missing-input', severity: 'error', message: `${command} needs ${label ? `a ${label} input` : 'an input'}` });
    }
  }
  // I1
  diagnostics.push(...schemaDiagnostics(schemas.config, config ?? {}, 'invalid-config', null));
  diagnostics.push(...emptyWordDiagnostics(config ?? {}));
  for (const [label, doc] of docs) {
    if (doc !== undefined && doc !== null) diagnostics.push(...schemaDiagnostics(schemas.input, doc, 'invalid-input', label));
  }
  diagnostics.push(...argumentDiagnostics(command, args));
  if (diagnostics.length) return stop(diagnostics, EXIT_USAGE);

  if (command === 'guard' || command === 'report' || command === 'review' || command === 'audit') {
    for (const [label, doc] of docs) if (doc.collection?.subset) diagnostics.push({
      code: 'subset-input', severity: 'error', path: '/collection/subset',
      message: `${label ? `${label}: ` : ''}subset input cannot be used by ${command}`,
    });
    if (diagnostics.length) return stop(diagnostics, EXIT_USAGE);
  }

  // I6: fault results that stopped at the first catch have partial catching-test lists. Only guard's
  // head may use them: G6 reads whether each fault was caught, never who caught it.
  if (command !== 'validate') {
    for (const [label, doc] of docs) {
      if (doc.mutation?.catches !== 'first' || (command === 'guard' && label === 'head')) continue;
      diagnostics.push({ code: 'partial-catches', severity: 'error', path: '/mutation/catches',
        message: `${label ? `${label}: ` : ''}these fault results stopped at the first catching test, so who caught each fault is incomplete; only guard's head can use them` });
    }
    if (diagnostics.length) return stop(diagnostics, EXIT_USAGE);
  }

  // I2, I3
  for (const [label, doc] of docs) diagnostics.push(...integrityDiagnostics(doc, label));
  if (command === 'check') {
    const [label, head] = docs[docs.length - 1];
    diagnostics.push(...testArgumentDiagnostics(head, args.tests, label));
  }
  if (command === 'review') {
    const doc = docs[0][1];
    if (args.units) {
      const names = new Set(doc.tests.flatMap((t) => [t.id, t.unit ?? t.id, t.file]));
      args.units.forEach((name, i) => {
        if (!names.has(name)) diagnostics.push({ code: 'unknown-unit', severity: 'error', path: `/units/${i}`, message: `argument units[${i}]: ${JSON.stringify(name)} is neither a unit, row nor test file` });
      });
    }
    if (doc.functionSites) diagnostics.push(...functionSiteDiagnostics(doc));
    if (inputs.assertions !== undefined) {
      try { analyseReviewAssertions(doc, inputs.assertions); }
      catch (error) { diagnostics.push({ code: 'invalid-assertions', severity: 'error', message: error.message }); }
    }
  }
  if (diagnostics.length) return stop(diagnostics, EXIT_USAGE);

  // G1
  if (command === 'guard') {
    const [b, h] = [inputs.base.runtime, inputs.head.runtime];
    const baseRuntimes = inputs.base.runtimes;
    const headRuntimes = inputs.head.runtimes;
    const mismatch = baseRuntimes && headRuntimes
      ? headRuntimes.map((r) => [baseRuntimes.find((x) => x.runner === r.runner), r]).find(([x, y]) => x && (x.name !== y.name || x.version !== y.version))
      : (b.name !== h.name || b.version !== h.version ? [b, h] : null);
    if (mismatch) {
      const [before, after] = mismatch;
      const what = `${after.runner ? `runner ${after.runner}: ` : ''}base ran on ${before.name} ${before.version}, head on ${after.name} ${after.version}`;
      // G1: only an explicit allowRuntimeChange compares across runtimes, and then never by lines.
      if (args.allowRuntimeChange !== true) {
        return stop([{ code: 'runtime-mismatch', severity: 'error', message: `${what}; guard never compares across runtimes` }], EXIT_ENVIRONMENT);
      }
      diagnostics.push({ code: 'runtime-changed', severity: 'warning', message: `${what}; line-based checks are not compared` });
      args = { ...args, runtimeChanged: true };
    }
  }

  const cfg = effectiveConfig(config ?? {}, schemas.config);
  const models = docs.map(([label, doc]) => {
    const m = buildModel(doc, cfg, label);
    // Guard reads model signals and shape similarity, and validate reads diagnostics.
    // Neither command emits units, advice, groups or review candidates.
    if (command !== 'guard' && command !== 'validate') m.groups = advise(m, cfg).groups;
    return m;
  });
  for (const m of models) diagnostics.push(...m.diagnostics);
  // G4: a source measured at base that head could not measure; say why its coverage changed.
  if (command === 'guard') for (const [src, s] of Object.entries(inputs.head.sources ?? {}).sort(([a], [b]) => cmp(a, b))) {
    const before = inputs.base.sources?.[src];
    if (s.unmeasured !== undefined && before && before.unmeasured === undefined && before.coverable) diagnostics.push({
      code: 'source-unmeasured', severity: 'warning', path: `/sources/${String(src).replace(/~/g, '~0').replace(/\//g, '~1')}`,
      message: `head: ${src} was measured at base but not at head (${s.unmeasured})`,
    });
  }
  if (command === 'guard') for (const [label, doc] of docs) if (doc.collection?.runs === 1) diagnostics.push({
    code: 'single-run', severity: 'warning', path: '/collection/runs',
    message: `${label}: coverage and test statuses come from one run`,
  });
  const head = models[models.length - 1];

  const out = {};
  if (args.generatedAt !== undefined) out.generatedAt = args.generatedAt;
  out.runtime = { name: head.input.runtime.name, version: head.input.runtime.version };
  if (head.input.runtimes) out.runtimes = head.input.runtimes.map(({ runner, name, version }) => ({ runner, name, version }));
  const analysis = () => {
    out.suite = suiteSection(head);
    out.units = head.units.map(unitEntry);
    out.groups = head.groups;
    const files = fileSummaries(head);
    if (files) out.files = files;
  };

  let exit = EXIT_OK;
  switch (command) {
    case 'validate':
      break;
    case 'report':
      analysis();
      out.witness = witnessSection(head);
      break;
    case 'review':
      out.review = reviewSection(head, args, inputs.assertions);
      break;
    case 'audit':
      out.audit = auditSection(head, cfg, args);
      out.witness = witnessSection(head);
      break;
    case 'label':
      analysis();
      if (diagnostics.some((d) => d.code === 'unknown-tag')) exit = EXIT_FAILED; // T2, L1
      break;
    case 'plan':
      analysis();
      out.plan = planSection(head, args.changed);
      break;
    case 'check': {
      analysis();
      const r = checkSection(head, models.length === 2 ? models[0] : null, args.tests);
      out.check = r.section;
      exit = r.exit;
      break;
    }
    case 'guard': {
      const r = guardSection(models[0], head, cfg, args.approvals ?? [], { runtimeChanged: args.runtimeChanged === true });
      out.guard = r.section;
      out.witness = witnessSection(head, { base: models[0], runtimeChanged: args.runtimeChanged === true });
      exit = r.exit;
      break;
    }
  }
  return finish(schemas, base, out, diagnostics, exit);
}

function functionSiteDiagnostics(input) {
  const out = [];
  const mutants = new Map((input.mutation?.mutants ?? []).map((m) => [m.id, m]));
  const seen = new Set();
  input.functionSites.forEach((site, i) => {
    const mutant = mutants.get(site.id);
    if (seen.has(site.id) || !mutant || mutant.operator !== 'body-replace' || mutant.source !== site.source ||
        site.startLine > site.endLine || !input.sources[site.source] ||
        mutant.line < site.startLine || mutant.line > site.endLine) {
      out.push({ code: 'invalid-function-site', severity: 'error', path: `/functionSites/${i}`,
        message: `function site ${JSON.stringify(site.id)} must match one body-replace mutant and a source range containing its line` });
    }
    seen.add(site.id);
  });
  return out;
}

/** I1: a tier word with no tokens would match every path, so it is an invalid config. */
function emptyWordDiagnostics(config) {
  const out = [];
  for (const key of ['pathWords', 'titleWords', 'extraPathWords', 'extraTitleWords']) {
    const words = config?.tiers?.[key];
    if (!Array.isArray(words)) continue;
    words.forEach((w, i) => {
      if (typeof w === 'string' && tokens(w).length === 0) {
        out.push({ code: 'invalid-config', severity: 'error', path: `/tiers/${key}/${i}`, message: `word ${JSON.stringify(w)} has no letters or digits` });
      }
    });
  }
  return out;
}
