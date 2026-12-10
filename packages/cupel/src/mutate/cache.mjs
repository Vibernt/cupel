// SHA-256 content-hash mutant verdict cache (.cupel/cache.json).
//
// Builds directly on Cupel's K15 ReuseBasis cryptographic digest:
//   sha256(cupel_version + platform + runtime + runner_config + relevant_env
//          + mutant_id + source + line + covering_tests + covering_test_files
//          + sha256(covered_sources) + sha256(covering_test_files)
//          + sha256(other_project_files_and_package_json) + sha256(dep_records))
//
// Safety invariants:
//   - Only deterministic REUSABLE statuses (`killed`, `survived`, `no-coverage`) are cached.
//     Timeouts and errors ALWAYS re-run (never hidden behind a cache hit).
//   - Any edit to the mutated source, any imported local helper covered by those tests,
//     any covering test file, package.json, cupel.json, lockfiles/deps, or test env
//     changes the SHA-256 basis -> guaranteed cache miss.
//   - A `first`-catch entry can ONLY serve another `first`-catch run; a `full` entry can
//     serve both `full` and `first`-catch runs.
//   - Atomic temp+rename writes; I/O errors never fail a run.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REUSABLE } from './reuse.mjs';

export const CACHE_FORMAT = 'cupel-cache/1';
export const CACHE_FILE = 'cache.json';
const MAX_ENTRIES = 5000;

export function cachePath(cacheRoot) {
  return join(cacheRoot, '.cupel', CACHE_FILE);
}

/** Reads `.cupel/cache.json` safely; returns an empty cache object if absent or corrupt. */
export function readMutantCache(cacheRoot) {
  if (!cacheRoot) return { format: CACHE_FORMAT, entries: {} };
  try {
    const doc = JSON.parse(readFileSync(cachePath(cacheRoot), 'utf8'));
    if (doc?.format === CACHE_FORMAT && doc.entries && typeof doc.entries === 'object' && !Array.isArray(doc.entries)) {
      return doc;
    }
  } catch { /* absent or unreadable: treat as empty cache */ }
  return { format: CACHE_FORMAT, entries: {} };
}

/**
 * Looks up cached mutant verdicts whose K15 `ReuseBasis` matches the current workspace.
 * Returns a plain `{ [mutantId]: row }` map (marked `reused: true`), skipping any ID
 * already supplied by `existing`.
 */
export function lookupMutantCache({ cacheRoot, basis, firstCatch = false, existing = {} }) {
  const doc = readMutantCache(cacheRoot);
  const out = {};
  for (const entry of Object.values(doc.entries)) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.basis !== 'string') continue;
    if (!REUSABLE.includes(entry.status)) continue;
    if (Object.hasOwn(existing, entry.id) || Object.hasOwn(out, entry.id)) continue;
    // A first-catch entry has partial catcher lists: only reuse it for another first-catch run.
    if (entry.catches === 'first' && !firstCatch) continue;
    if (basis.of(entry) === entry.basis && basis.killersInRun(entry)) {
      const { catches: _catches, ...row } = entry;
      out[entry.id] = { ...row, reused: true };
    }
  }
  return out;
}

/**
 * Persists freshly verified REUSABLE mutant rows into `<cacheRoot>/.cupel/cache.json`.
 * Never caches timeouts or errors. Uses atomic temp+rename and caps total entries.
 */
export function writeMutantCache(cacheRoot, mutation) {
  if (!cacheRoot || !mutation?.mutants?.length) return false;
  const catches = mutation.catches === 'first' ? 'first' : 'full';
  const doc = readMutantCache(cacheRoot);
  const entries = { ...doc.entries };
  let added = 0;

  for (const row of mutation.mutants) {
    if (!REUSABLE.includes(row.status) || typeof row.basis !== 'string') continue;
    const key = `${row.basis}|${catches}`;
    const stored = {
      id: row.id,
      source: row.source,
      line: row.line,
      operator: row.operator,
      status: row.status,
      ...(row.killedBy?.length ? { killedBy: row.killedBy } : {}),
      ...(row.description ? { description: row.description } : {}),
      ...(Number.isInteger(row.durationMs) ? { durationMs: row.durationMs } : {}),
      basis: row.basis,
      catches,
    };
    // Refresh insertion order for simple bounded FIFO/LRU eviction.
    if (Object.hasOwn(entries, key)) delete entries[key];
    entries[key] = stored;
    added++;
  }
  if (!added) return false;

  const keys = Object.keys(entries);
  if (keys.length > MAX_ENTRIES) {
    for (const oldKey of keys.slice(0, keys.length - MAX_ENTRIES)) delete entries[oldKey];
  }

  try {
    const dir = join(cacheRoot, '.cupel');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, CACHE_FILE);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ format: CACHE_FORMAT, entries })}\n`);
    try {
      renameSync(tmp, target);
    } catch {
      rmSync(tmp, { force: true });
      writeFileSync(target, `${JSON.stringify({ format: CACHE_FORMAT, entries })}\n`);
    }
    return true;
  } catch {
    return false;
  }
}
