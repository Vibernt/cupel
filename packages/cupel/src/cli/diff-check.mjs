// `cupel diff`: fast, explicitly scoped local inner-loop check on changed lines.
// Never pretends to be a whole-suite `cupel guard` pass (`scoped: true, wholeGuardPass: false`).

import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  intersect, lines as parseLines, mapDiff, mapFrom, mapIntersect, mapSize, mapToObject, mapUnionAll,
} from '../engine/lines.mjs';
import { anyGlobMatches } from '../engine/match.mjs';
import { cmp } from '../engine/order.mjs';
import { pct } from '../engine/rational.mjs';
import { validate as schemaValidate } from '../engine/schema.mjs';
import { isDeclarationFile } from '../lang/js/declaration.mjs';
import { defaultNodeTestGlobs, resolveTestFiles } from '../collect/node/index.mjs';
import { previousInput } from '../mutate/reuse.mjs';
import { applyBuiltInto, applyScopeUnmeasured } from './built-into.mjs';
import { collectTree, mutate, requireCollector } from './collect.mjs';
import { stampCollection } from './collection.mjs';
import { EXIT_FAILED, EXIT_OK, environment, usage } from './errors.mjs';
import { changedLines, checkRef, realPath } from './git.mjs';
import { painter } from './human.mjs';
import { formatAgentDiff } from './agent.mjs';
import { detectRunners, detectedNodeFiles } from './runner-discovery.mjs';

export const DIFF_NOTICE = 'Scoped local feedback only; run `cupel guard` for a whole-suite check.';

const DEFAULT_NODE_TESTS = 'tests/**/*.test.mjs';
const SOURCE_EXT = /\.(mjs|cjs|js|mts|cts|ts|jsx|tsx)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_DIRS = new Set(['test', 'tests', '__tests__', '__test__']);

const posix = (p) => p.split(sep).join('/');

function parsePositiveInt(value, flag) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) throw usage(`${flag} needs a positive safe integer, got ${JSON.stringify(value)}`);
    return value;
  }
  const text = String(value);
  if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw usage(`${flag} needs a positive safe integer, got ${JSON.stringify(value)}`);
  }
  return Number(text);
}

/** Resolves `--files` entries to project-root-relative POSIX paths, mapped to `''` (all coverable lines). */
function resolveFileScope(ctx, files) {
  const rootReal = realPath(ctx.root);
  const out = {};
  for (const raw of files) {
    if (typeof raw !== 'string' || raw === '') throw usage(`--files needs a file path, got ${JSON.stringify(raw)}`);
    const fromCwd = resolve(ctx.cwd, raw);
    const fromRoot = resolve(ctx.root, raw);
    const candidate = existsSync(fromCwd) ? fromCwd : existsSync(fromRoot) ? fromRoot : null;
    if (!candidate) throw usage(`--files path does not exist: ${raw}`);
    let st;
    try { st = statSync(candidate); } catch (e) { throw usage(`cannot read --files path ${raw}: ${e.code ?? e.message}`); }
    if (!st.isFile()) throw usage(`--files path is not a file: ${raw}`);
    const rel = posix(relative(rootReal, realPath(candidate)));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw usage(`--files path is outside project root: ${raw}`);
    out[rel] = '';
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => cmp(a, b)));
}

/** Filters a `{ [relPath]: lineSet }` scope to files that currently exist on disk. */
function filterExistingScope(root, scope) {
  const out = {};
  for (const [rel, value] of Object.entries(scope ?? {}).sort(([a], [b]) => cmp(a, b))) {
    const full = join(root, rel);
    try {
      if (existsSync(full) && statSync(full).isFile()) out[rel] = value;
    } catch { /* deleted or unreadable */ }
  }
  return out;
}

/** Whether `rel` can be a measured JS/TS source under the node:test collector's rules. */
function isNodeSourceCandidate(rel, cfg, suiteSet) {
  if (suiteSet.has(rel)) return false;
  if (!SOURCE_EXT.test(rel) || isDeclarationFile(rel) || TEST_FILE.test(rel)) return false;
  const parts = rel.split('/');
  if (parts.some((p) => p.startsWith('.') || TEST_DIRS.has(p) || p === 'node_modules')) return false;
  const include = cfg.scope?.include ?? ['**'];
  const exclude = cfg.scope?.exclude ?? [];
  return anyGlobMatches(include, rel) && !anyGlobMatches(exclude, rel);
}

/** Reads an explicit `--input` (strict) or optional `<root>/.cupel/input.json` (best-effort). */
function loadSavedCoverageMap(ctx) {
  if (ctx.o.input !== undefined) {
    const doc = ctx.readInput(ctx.o.input);
    if (!doc || typeof doc !== 'object' || doc.kind !== 'input' || !doc.coverage) {
      throw usage(`--input ${ctx.o.input} is not a valid Cupel input with coverage`);
    }
    return { savedInput: doc, label: ctx.o.input };
  }
  const defaultPath = join(ctx.root, '.cupel', 'input.json');
  if (!existsSync(defaultPath)) return { savedInput: null, label: null };
  try {
    const doc = JSON.parse(readFileSync(defaultPath, 'utf8'));
    if (doc && typeof doc === 'object' && doc.kind === 'input' && doc.coverage) {
      return { savedInput: doc, label: '.cupel/input.json' };
    }
  } catch {
    ctx.log('ignoring unreadable .cupel/input.json; falling back to full suite');
  }
  return { savedInput: null, label: null };
}

/**
 * Selects the test files covering `changedPaths` using `savedInput` plus any changed test files
 * in `suiteFiles`. Falls back (`usedCoverageMap: false`, empty `selectedTestFiles`) whenever no
 * saved map is available or no covering test file was found for changed non-test paths.
 */
export function selectTestFilesFromMap(savedInput, changedPaths, suiteFiles) {
  const suiteSet = new Set(suiteFiles);
  const changedTestFiles = changedPaths.filter((p) => suiteSet.has(p)).sort(cmp);
  const changedNonTest = changedPaths.filter((p) => !suiteSet.has(p));

  if (!savedInput || savedInput.kind !== 'input' || !savedInput.coverage) {
    return { selectedTestFiles: [], usedCoverageMap: false, fromMap: [], fromChanged: changedTestFiles };
  }

  const targetSet = new Set(changedNonTest);
  const fileOfTest = new Map();
  for (const t of savedInput.tests ?? []) {
    if (t && typeof t.id === 'string' && typeof t.file === 'string') fileOfTest.set(t.id, t.file);
  }

  const coveredFiles = new Set();
  const cov = savedInput.coverage;
  const coversTarget = (covMap) => {
    if (!covMap || typeof covMap !== 'object') return false;
    for (const source of targetSet) {
      if (Object.hasOwn(covMap, source) && typeof covMap[source] === 'string' && covMap[source] !== '') return true;
    }
    return false;
  };

  for (const [testId, covMap] of Object.entries(cov.byTest ?? {})) {
    const file = fileOfTest.get(testId);
    if (file && suiteSet.has(file) && coversTarget(covMap)) coveredFiles.add(file);
  }
  for (const index of [cov.byFile, cov.setup]) {
    for (const [file, covMap] of Object.entries(index ?? {})) {
      if (suiteSet.has(file) && coversTarget(covMap)) coveredFiles.add(file);
    }
  }

  const fromMap = [...coveredFiles].sort(cmp);
  // Never silently skip tests when changed source files have no covering entry in the saved map.
  if (changedNonTest.length > 0 && fromMap.length === 0) {
    return { selectedTestFiles: [], usedCoverageMap: false, fromMap: [], fromChanged: changedTestFiles };
  }

  const selectedTestFiles = [...new Set([...fromMap, ...changedTestFiles])].sort(cmp);
  return { selectedTestFiles, usedCoverageMap: selectedTestFiles.length > 0, fromMap, fromChanged: changedTestFiles };
}

/** Computes changed-line coverage against `input` for `targetScope`. */
export function summarizeDiffCoverage(input, targetScope) {
  const sources = input.sources ?? {};
  const changedSources = Object.keys(targetScope).filter((p) => Object.hasOwn(sources, p)).sort(cmp);

  const targetMap = new Map();
  for (const rel of changedSources) {
    const entry = sources[rel];
    if (!entry || entry.unmeasured !== undefined) continue;
    const coverable = parseLines(entry.coverable ?? '');
    if (!coverable.length) continue;
    const raw = targetScope[rel];
    const wanted = raw === '' ? coverable : intersect(parseLines(raw), coverable);
    if (wanted.length) targetMap.set(rel, wanted);
  }

  const cov = input.coverage ?? {};
  const coveredMaps = [
    ...Object.values(cov.byTest ?? {}).map(mapFrom),
    ...Object.values(cov.byFile ?? {}).map(mapFrom),
    ...Object.values(cov.setup ?? {}).map(mapFrom),
  ];
  const coveredAll = mapUnionAll(coveredMaps);
  const coveredTarget = mapIntersect(targetMap, coveredAll);
  const uncoveredTarget = mapDiff(targetMap, coveredAll);

  return {
    changedSources,
    coverage: {
      changedLines: mapSize(targetMap),
      covered: mapSize(coveredTarget),
      uncovered: mapToObject(uncoveredTarget),
    },
  };
}

/** Summarizes mutation output into deterministic counts, strict kill rate, and sorted survivors/timeouts. */
export function summarizeDiffMutation(mutationResult) {
  const mutants = mutationResult?.mutants ?? [];
  let killed = 0;
  let timeouts = 0;
  let unnoticed = 0;
  let noCoverage = 0;
  let errors = 0;
  const survivors = [];
  const timedOut = [];

  for (const m of mutants) {
    if (m.status === 'killed') killed++;
    else if (m.status === 'timeout') {
      timeouts++;
      timedOut.push({
        id: m.id,
        source: m.source,
        line: m.line,
        operator: m.operator,
        description: m.description ?? m.operator,
      });
    } else if (m.status === 'survived') {
      unnoticed++;
      survivors.push({
        id: m.id,
        source: m.source,
        line: m.line,
        operator: m.operator,
        description: m.description ?? m.operator,
      });
    } else if (m.status === 'no-coverage') noCoverage++;
    else if (m.status === 'error') errors++;
  }

  survivors.sort((a, b) => cmp(a.source, b.source) || a.line - b.line || cmp(a.id, b.id));
  timedOut.sort((a, b) => cmp(a.source, b.source) || a.line - b.line || cmp(a.id, b.id));
  const evaluated = killed + timeouts + unnoticed + noCoverage;
  return {
    total: mutants.length,
    killed,
    caught: killed,
    timeouts,
    unnoticed,
    noCoverage,
    errors,
    evaluated,
    strictKillRate: pct(killed, evaluated),
    sampled: Boolean(mutationResult?.sampled),
    survivors,
    timedOut,
  };
}

const EMPTY_MUTATION = Object.freeze({
  total: 0, killed: 0, caught: 0, timeouts: 0, unnoticed: 0, noCoverage: 0, errors: 0, evaluated: 0, strictKillRate: null, sampled: false, survivors: [], timedOut: [],
});

/** Formats a diff result for people. */
export function formatDiffReport(result, colour = false, { totalTestFiles = null, coverageMapLabel = null } = {}) {
  const c = painter(colour);
  const out = [c.bold('scoped diff check (not a whole-suite guard)')];

  if (!result.changedSources.length && !result.selectedTestFiles.length) {
    out.push('0 changed source lines in scope');
    out.push('', `${c.green('diff passed')}  ${c.dim(result.notice)}`);
    return `${out.join('\n')}\n`;
  }

  if (result.changedSources.length) {
    out.push(`changed sources (${result.changedSources.length}): ${result.changedSources.join(', ')}`);
  } else {
    out.push('0 changed source lines in scope');
  }

  const ran = result.selectedTestFiles.length;
  if (result.usedCoverageMap) {
    const hasTotal = totalTestFiles !== null && totalTestFiles >= ran;
    const countLabel = hasTotal
      ? `${ran} of ${totalTestFiles} test file${totalTestFiles === 1 ? '' : 's'}`
      : `${ran} test file${ran === 1 ? '' : 's'}`;
    out.push(`tests: ran ${countLabel} via ${coverageMapLabel ?? '.cupel/input.json'}`);
  } else {
    out.push(`tests: ran ${ran} test file${ran === 1 ? '' : 's'} (full suite)`);
  }

  if (result.failedTests?.length) {
    out.push('', c.red(`failing tests (${result.failedTests.length}):`));
    for (const id of result.failedTests) out.push(`  ${c.red('FAIL')}  ${id}`);
  }

  const cov = result.coverage;
  if (cov.changedLines === 0) {
    if (result.changedSources.length) out.push('coverage: 0 coverable changed lines');
  } else {
    const ratio = `${cov.covered}/${cov.changedLines}`;
    out.push(`coverage: ${cov.covered === cov.changedLines ? c.green(ratio) : c.red(ratio)} changed lines covered`);
    const uncovEntries = Object.entries(cov.uncovered);
    if (uncovEntries.length) {
      out.push('', c.red('uncovered changed lines:'));
      for (const [source, lineSet] of uncovEntries) out.push(`  ${source}:${lineSet}`);
    }
  }

  if (result.mutation === null) {
    if (result.failedTests?.length) out.push(c.dim('mutation: skipped (fix failing tests first)'));
    else if (cov.changedLines > 0) out.push(c.dim('mutation: skipped (--no-mutation)'));
  } else {
    const m = result.mutation;
    const killed = m.killed ?? m.caught;
    const parts = [`${killed}/${m.total} killed`];
    if (m.timeouts) parts.push(`${m.timeouts} timeout${m.timeouts === 1 ? '' : 's'} (not counted as killed)`);
    parts.push(`${m.unnoticed} unnoticed`);
    if (m.noCoverage) parts.push(`${m.noCoverage} no-coverage`);
    if (m.errors) parts.push(`${m.errors} error${m.errors === 1 ? '' : 's'}`);
    if (m.strictKillRate !== null && m.strictKillRate !== undefined) parts.push(`strict kill rate ${m.strictKillRate}%`);
    if (m.sampled) parts.push('sampled');
    out.push(`mutation: ${parts.join(', ')}`);
    if (m.survivors.length) {
      out.push('', c.red(`surviving faults (${m.survivors.length}):`));
      for (const s of m.survivors) out.push(`  ${c.red(`${s.source}:${s.line}`)}  ${s.description}`);
    }
    if (m.timedOut?.length) {
      out.push('', c.yellow(`timed-out faults (${m.timedOut.length}, unproven):`));
      for (const t of m.timedOut) out.push(`  ${c.yellow(`${t.source}:${t.line}`)}  ${t.description}`);
    }
  }

  const verdict = result.pass ? c.green('diff passed') : c.red('diff failed');
  out.push('', `${verdict}  ${c.dim(result.notice)}`);
  return `${out.join('\n')}\n`;
}

function resolvePrevious(ctx, savedInput) {
  if (ctx.o['no-reuse']) return null;
  if (ctx.o.reuse !== undefined) {
    if (typeof ctx.previous === 'function') return ctx.previous();
    try { return previousInput({ file: ctx.path(ctx.o.reuse), off: false, root: ctx.root, log: ctx.log }); }
    catch (e) { throw usage(`--reuse: ${e.message}`); }
  }
  const prev = typeof ctx.previous === 'function'
    ? ctx.previous()
    : previousInput({ off: false, root: ctx.root, log: ctx.log });
  if (prev) return prev;
  if (savedInput && Array.isArray(savedInput.mutation?.mutants)) return savedInput;
  return null;
}

async function collectDiffInput(collector, { root, cfg, files, runs, log, diagnostics }) {
  if (files?.length) {
    log(`collecting ${files.length} selected test file${files.length === 1 ? '' : 's'} in ${root}`);
    let input;
    try {
      input = await collector.collectNode({ root, config: cfg, files, runs, recheck: [], log, diagnostics });
    } catch (e) {
      throw environment(`collector failed: ${String(e?.message ?? e).split('\n')[0]}`);
    }
    return stampCollection(applyScopeUnmeasured(applyBuiltInto(input, cfg), cfg), root, cfg);
  }
  return collectTree(collector, { root, cfg, runs, recheck: [], log, diagnostics });
}

function emitDiff(ctx, result, meta) {
  ctx.io.result?.({ report: result });
  if (ctx.o.agent) ctx.io.out(formatAgentDiff(result, { input: meta?.input ?? null }));
  else if (ctx.o.json) ctx.io.out(`${JSON.stringify(result, null, 2)}\n`);
  else ctx.io.out(formatDiffReport(result, ctx.io.colour, meta));
  return result.pass ? EXIT_OK : EXIT_FAILED;
}

/**
 * `cupel diff`: fast, explicitly scoped local check on changed lines (or `--files`).
 * Returns EXIT_OK (0) on pass or empty scope, EXIT_FAILED (1) on failures/gaps/survivors.
 */
export async function diffCommand(ctx) {
  const o = ctx.o ?? {};
  const filesOpt = Array.isArray(o.files) ? o.files : o.files !== undefined ? [o.files] : [];
  if (o.base !== undefined && filesOpt.length > 0) throw usage('use either --base or --files, not both');
  if (o['no-reuse'] && o.reuse !== undefined) throw usage('use either --reuse or --no-reuse, not both');
  if (o.agent && o.json) throw usage('use either --agent or --json, not both');

  const runs = o.runs === undefined ? 1 : parsePositiveInt(o.runs, '--runs');
  const maxMutants = o['max-mutants'] === undefined ? undefined : parsePositiveInt(o['max-mutants'], '--max-mutants');

  const configErrors = schemaValidate(ctx.schemas.config, ctx.config);
  if (configErrors.length) throw usage(`invalid config: ${configErrors[0].path}: ${configErrors[0].message}`);
  const cfg = ctx.effective();

  const baseRef = filesOpt.length > 0 ? null : (o.base ?? 'HEAD');
  if (baseRef !== null) checkRef(baseRef, '--base');

  // 1. Determine target scope: --files or git diff against baseRef (filtered to non-deleted files).
  const rawScope = filesOpt.length > 0 ? resolveFileScope(ctx, filesOpt) : changedLines(ctx.root, baseRef);
  const targetScope = filterExistingScope(ctx.root, rawScope);
  const targetPaths = Object.keys(targetScope);

  // Validate --input up front even on empty diffs so typos fail immediately.
  const { savedInput, label: coverageMapLabel } = loadSavedCoverageMap(ctx);

  const emptyResult = () => ({
    kind: 'diff',
    scoped: true,
    wholeGuardPass: false,
    notice: DIFF_NOTICE,
    base: baseRef,
    changedSources: [],
    selectedTestFiles: [],
    usedCoverageMap: false,
    coverage: { changedLines: 0, covered: 0, uncovered: {} },
    mutation: o['no-mutation'] ? null : { ...EMPTY_MUTATION, survivors: [] },
    pass: true,
  });

  if (targetPaths.length === 0) return emitDiff(ctx, emptyResult(), {});

  // 2. Determine runner and fast coverage-map test selection for node:test.
  const configuredRunners = Object.keys(cfg.runners ?? {});
  const activeRunners = configuredRunners.length ? configuredRunners : detectRunners(ctx.root, cfg);
  const collector = await requireCollector(ctx.env, ctx.root, cfg);
  const isNodeOnly = (activeRunners.length === 0 || (activeRunners.length === 1 && activeRunners[0] === 'node'))
    && !cfg.runners?.node?.collector
    && !collector.kind;
  const usingTestCollector = ctx.env?.NODE_ENV === 'test' && Boolean(ctx.env?.CUPEL_TEST_COLLECTOR);

  let suiteFiles = [];
  let selectedTestFiles = [];
  let usedCoverageMap = false;

  if (isNodeOnly) {
    const configuredGlob = cfg.runners?.node?.tests;
    suiteFiles = resolveTestFiles(ctx.root, null, configuredGlob ?? defaultNodeTestGlobs(ctx.root, ctx.log, ctx.skipped), ctx.log, ctx.skipped);
    if (!suiteFiles.length && !configuredGlob) suiteFiles = detectedNodeFiles(ctx.root).sort(cmp);
    const suiteSet = new Set(suiteFiles);

    // If no changed file is a JS/TS source candidate or a test file, short-circuit cleanly.
    if (!usingTestCollector) {
      const relevant = targetPaths.some((p) => suiteSet.has(p) || isNodeSourceCandidate(p, cfg, suiteSet));
      if (!relevant) return emitDiff(ctx, emptyResult(), {});
    }

    const selection = selectTestFilesFromMap(savedInput, targetPaths, suiteFiles);
    if (selection.usedCoverageMap) {
      selectedTestFiles = selection.selectedTestFiles;
      usedCoverageMap = true;
    }
  }

  // 3. Collect only selected test files (when coverage map matched on node), else fall back to full suite.
  const input = await collectDiffInput(collector, {
    root: ctx.root,
    cfg,
    files: usedCoverageMap ? selectedTestFiles : undefined,
    runs,
    log: ctx.log,
    diagnostics: ctx.skipped,
  });

  const actualTestFiles = usedCoverageMap
    ? selectedTestFiles
    : [...new Set((input.tests ?? []).map((t) => t.file).filter(Boolean))].sort(cmp);

  const failedTests = (input.tests ?? [])
    .filter((t) => t.status === 'failed')
    .map((t) => t.id)
    .sort(cmp);

  // 4. Compute changed-line coverage.
  const { changedSources, coverage } = summarizeDiffCoverage(input, targetScope);

  // 5. Run mutation strictly on changed coverable lines with firstCatch: true (unless --no-mutation or tests failed).
  let mutation = null;
  if (!o['no-mutation'] && failedTests.length === 0) {
    const changedSourceScope = Object.fromEntries(
      changedSources
        .filter((rel) => input.sources?.[rel]?.unmeasured === undefined)
        .map((rel) => [rel, targetScope[rel]]),
    );
    if (coverage.changedLines > 0 && Object.keys(changedSourceScope).length > 0) {
      const mutator = await ctx.mutator();
      const mutCfg = maxMutants !== undefined
        ? { ...cfg, mutation: { ...cfg.mutation, maxMutants } }
        : cfg;
      const previous = resolvePrevious(ctx, savedInput);
      const ownFiles = [
        ...(typeof ctx.ownFiles === 'function' ? ctx.ownFiles() : []),
        ...(o.input !== undefined ? [ctx.path(o.input)] : []),
      ];
      const cacheRoot = typeof ctx.cacheRoot === 'function'
        ? ctx.cacheRoot()
        : (o['no-cache'] || o['no-reuse'] ? null : ctx.root);
      const rawMutation = await mutate(mutator, {
        previous,
        ownFiles,
        cacheRoot,
        root: ctx.root,
        cfg: mutCfg,
        input,
        scope: { critical: false, changed: changedSourceScope, firstCatch: true },
        log: ctx.log,
        collectorKind: collector.kind,
        diagnostics: ctx.skipped,
        environment: ctx.env,
      });
      mutation = summarizeDiffMutation(rawMutation);
    } else {
      mutation = { ...EMPTY_MUTATION, survivors: [], timedOut: [] };
    }
  }

  const unmeasuredSources = changedSources
    .filter((rel) => input.sources?.[rel]?.unmeasured !== undefined)
    .sort(cmp);
  const witness = {
    complete: false,
    killedMutants: mutation?.killed ?? 0,
    unproven: {
      timeouts: (mutation?.timedOut ?? []).map((t) => t.id),
      noCoverage: mutation?.noCoverage ?? 0,
      errors: mutation?.errors ?? 0,
      unmeasuredSources,
      sampled: Boolean(mutation?.sampled),
      mutationUnmeasured: mutation === null,
      scoped: true,
      wholeGuardPass: false,
    },
  };

  const uncoveredCount = Object.keys(coverage.uncovered).length;
  const unnoticed = mutation?.unnoticed ?? 0;
  const pass = failedTests.length === 0 && uncoveredCount === 0 && unnoticed === 0;

  const result = {
    kind: 'diff',
    scoped: true,
    wholeGuardPass: false,
    notice: DIFF_NOTICE,
    base: baseRef,
    changedSources,
    selectedTestFiles: actualTestFiles,
    usedCoverageMap,
    coverage,
    mutation,
    witness,
    ...(failedTests.length ? { failedTests } : {}),
    pass,
  };

  return emitDiff(ctx, result, {
    totalTestFiles: isNodeOnly ? suiteFiles.length : null,
    coverageMapLabel,
    input,
  });
}
