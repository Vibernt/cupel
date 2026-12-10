// Stratified per-file & per-fault-class mutant diversity sampling with optional git churn priority.
// Pure, zero-I/O, deterministic for the same (list, seed, churn). Zero external dependencies.

import { cmp } from '../engine/order.mjs';
import { prng } from './operators.mjs';

export const FAULT_CLASSES = Object.freeze(['boundary', 'return', 'logical', 'other']);

/** Maps a Cupel mutation operator name into one of 4 canonical fault classes. */
export function faultClassOf(operator) {
  switch (operator) {
    case 'boundary':
    case 'cmp-flip':
      return 'boundary';
    case 'logical':
    case 'negate-cond':
    case 'remove-not':
    case 'bool-literal':
      return 'logical';
    case 'return-value':
    case 'body-replace':
      return 'return';
    default:
      return 'other';
  }
}

/** Deterministic seeded Fisher-Yates shuffle returning a new array. */
function seededShuffle(items, rand) {
  const out = [...items];
  for (let k = out.length - 1; k > 0; k--) {
    const j = Math.floor(rand() * (k + 1));
    [out[k], out[j]] = [out[j], out[k]];
  }
  return out;
}

/**
 * Produces a deterministic priority ordering of all candidate mutants that:
 *   1. Stratifies fairly across files (so one large file never starves smaller changed files).
 *   2. Stratifies across fault classes (`boundary`, `logical`, `return`, `other`) within each file.
 *   3. Prioritizes higher-churn / recently-fixed files (when `churn` map is provided),
 *      giving clearly elevated-churn hotspots 2 fault-class draws per round vs 1 for quiet files.
 *
 * Taking the first `cap` items yields a diverse, reproducible sample; remaining items continue
 * in the same stratified order so invalid-site replacements preserve diversity.
 */
export function stratifiedOrder(list, { seed = 1, churn = null } = {}) {
  if (list.length <= 1) return [...list];
  const rand = prng(seed);

  // 1. Group candidates by source file.
  const byFile = new Map();
  for (const item of list) {
    const src = item.source ?? '';
    let arr = byFile.get(src);
    if (!arr) { arr = []; byFile.set(src, arr); }
    arr.push(item);
  }

  // 2. Determine file order: churn descending, then deterministic seeded tie-break.
  const fileEntries = [...byFile.keys()].sort(cmp).map((source) => ({
    source,
    score: churn && typeof churn[source] === 'number' && churn[source] > 0 ? churn[source] : 0,
    tie: rand(),
  }));

  // Compute median churn score to identify genuinely elevated hotspots (only when churn varies).
  const scores = fileEntries.map((f) => f.score).sort((a, b) => a - b);
  const maxScore = scores[scores.length - 1] ?? 0;
  const minScore = scores[0] ?? 0;
  const medianScore = scores[Math.floor(scores.length / 2)] ?? 0;
  const hasChurnSignal = maxScore > minScore;

  fileEntries.sort((a, b) => (b.score - a.score) || (a.tie - b.tie) || cmp(a.source, b.source));

  // 3. Within each file, interleave fault classes (`boundary` -> `logical` -> `return` -> `other`)
  //    with deterministic seeded shuffle inside each (file, faultClass) bucket.
  const queues = fileEntries.map(({ source, score }) => {
    const items = byFile.get(source);
    const buckets = new Map(FAULT_CLASSES.map((c) => [c, []]));
    for (const item of items) buckets.get(faultClassOf(item.operator)).push(item);
    const classQueues = FAULT_CLASSES
      .map((c) => seededShuffle(buckets.get(c), rand))
      .filter((q) => q.length > 0);
    const interleaved = [];
    let progress = true;
    while (progress) {
      progress = false;
      for (const q of classQueues) {
        if (q.length > 0) {
          interleaved.push(q.shift());
          progress = true;
        }
      }
    }
    // Elevated churn hotspots get 2 fault-class-diverse draws per round vs 1 for quiet files.
    const weight = hasChurnSignal && score > medianScore && score >= 4 ? 2 : 1;
    return { source, items: interleaved, cursor: 0, weight };
  });

  // 4. Round-robin across files using each file's weight until all candidates are placed.
  const ordered = [];
  let remaining = list.length;
  while (remaining > 0) {
    for (const q of queues) {
      for (let w = 0; w < q.weight && q.cursor < q.items.length; w++) {
        ordered.push(q.items[q.cursor++]);
        remaining--;
      }
    }
  }
  return ordered;
}

/** Returns a stratified diverse subset of up to `cap` items, preserving original list order. */
export function stratifiedSample(list, cap, { seed = 1, churn = null } = {}) {
  if (list.length <= cap) return [...list];
  const picked = new Set(stratifiedOrder(list, { seed, churn }).slice(0, cap));
  return list.filter((item) => picked.has(item));
}
