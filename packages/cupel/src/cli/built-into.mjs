// Code built into an artifact that another language's tests run (test-quality
// audit, phase 7). `cupel.json` names it: { "builtInto": { "<source glob>":
// "<artifact path>" } }, for example Rust crates compiled to a WebAssembly
// module that JavaScript tests load in workerd. A matching source that no test
// of its own language covers is reported as `unmeasured`, with the artifact and
// how many tests loaded it (tests' `loads`), instead of looking untested.
import { anyGlobMatches } from '../engine/match.mjs';
import { mergeRunners, runnerParts } from './merge-runners.mjs';

const covers = (input, source) => Object.values(input.coverage?.byTest ?? {}).some((row) => (row[source] ?? '') !== '')
  || Object.values(input.coverage?.byFile ?? {}).some((row) => (row[source] ?? '') !== '')
  || Object.values(input.coverage?.setup ?? {}).some((row) => (row[source] ?? '') !== '');

/** Marks every source `reasonOf` names (and no test covers) as unmeasured, with that reason. */
function relabel(input, reasonOf) {
  let changed = false;
  const sources = { ...input.sources };
  for (const [source, entry] of Object.entries(sources)) {
    if (entry.unmeasured !== undefined || !entry.coverable) continue;
    const reason = reasonOf(source);
    if (!reason || covers(input, source)) continue;
    sources[source] = { ...entry, coverable: '', unmeasured: reason };
    changed = true;
  }
  if (!changed) return input;
  const unstable = Object.fromEntries(Object.entries(input.coverage?.unstable ?? {}).filter(([source]) => sources[source].unmeasured === undefined));
  return { ...input, sources, ...(input.coverage?.unstable ? { coverage: { ...input.coverage, unstable } } : {}) };
}

function label(input, rules, loaders) {
  return relabel(input, (source) => {
    const artifact = Object.entries(rules).find(([glob]) => anyGlobMatches([glob], source))?.[1];
    if (!artifact) return null;
    const n = loaders.get(artifact) ?? 0;
    return n
      ? `built into ${artifact}, which ${n} test${n === 1 ? '' : 's'} load; lines inside WebAssembly are not measured`
      : `built into ${artifact}; no measured test loads it`;
  });
}

/** Applies `cfg.builtInto` to a collected input, keeping runner parts consistent. */
export function applyBuiltInto(input, cfg) {
  const rules = cfg.builtInto ?? {};
  if (!Object.keys(rules).length) return input;
  const parts = runnerParts(input);
  const all = parts ? parts.flatMap((p) => p.input.tests) : input.tests;
  const loaders = new Map();
  for (const t of all) for (const artifact of t.loads ?? []) loaders.set(artifact, (loaders.get(artifact) ?? 0) + 1);
  if (!parts) return label(input, rules, loaders);
  const next = parts.map((p) => ({ name: p.name, input: label(p.input, rules, loaders) }));
  return next.every((p, i) => p.input === parts[i].input) ? input : mergeRunners(next);
}

/**
 * Applies `cfg.scope.unmeasured` (issue 19): sources a project's tests run in a way no runner can see, such as browser
 * scripts read and run through `eval` or `vm` without a filename. A listed source no test covers is reported as not
 * measured instead of uncovered; one a test does measure (vm given the file's name) keeps its coverage.
 */
export function applyScopeUnmeasured(input, cfg) {
  const globs = cfg.scope?.unmeasured ?? [];
  if (!globs.length) return input;
  const reason = 'listed in scope.unmeasured: run in a way the test runner cannot measure (for example through eval or vm without a filename)';
  const parts = runnerParts(input);
  if (!parts) return relabel(input, (source) => anyGlobMatches(globs, source) ? reason : null);
  const next = parts.map((p) => ({ name: p.name, input: relabel(p.input, (source) => anyGlobMatches(globs, source) ? reason : null) }));
  return next.every((p, i) => p.input === parts[i].input) ? input : mergeRunners(next);
}

