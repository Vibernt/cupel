// Lightweight local `git log` churn prioritization for mutant sampling.
// Pure local git invocation (no network, no dependencies). Graceful `{}` no-op when
// outside a git repo, shallow/single-commit history, or git is unavailable.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { cmp } from '../engine/order.mjs';

const FIX_RE = /\b(fix|fixes|fixed|bug|hotfix|regress|regression|security|patch|revert)\b/i;

/**
 * Computes per-file churn scores from recent local `git log` history (up to `maxCommits`).
 * Each commit touching a file adds:
 *   - recency weight: 2 for the most recent 10 commits, 1 for commits 11..maxCommits
 *   - fix boost: +2 if the commit subject looks like a bug/security/regression fix
 *
 * Returns `{}` when not in a git repo, when history has <= 1 commit, or on any git error.
 */
export function gitChurnScores(root, { maxCommits = 50, timeoutMs = 5000 } = {}) {
  if (!root) return {};
  try {
    const topRes = spawnSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (topRes.error || topRes.status !== 0) return {};
    const real = realpathSync.native ?? realpathSync;
    const gitTop = real(topRes.stdout.trim());
    const rootReal = real(root);
    const prefix = relative(gitTop, rootReal).split(sep).join('/');
    if (prefix.startsWith('..')) return {};

    const logRes = spawnSync(
      'git',
      ['-c', 'core.quotePath=false', 'log', `-n`, String(maxCommits), '--no-merges', '--format=%x1e%s', '--name-only', '--', '.'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 1 << 24,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    if (logRes.error || logRes.status !== 0 || !logRes.stdout) return {};

    const records = logRes.stdout.split('\x1e').filter((r) => r.trim().length > 0);
    // Single-commit (or shallow depth-1) repo has no meaningful churn differentiation.
    if (records.length <= 1) return {};

    const scores = new Map();
    const prefixSlash = prefix ? `${prefix}/` : '';
    records.forEach((rec, idx) => {
      const lines = rec.split('\n');
      const subject = lines[0] ?? '';
      const weight = (idx < 10 ? 2 : 1) + (FIX_RE.test(subject) ? 2 : 0);
      const seen = new Set();
      for (let i = 1; i < lines.length; i++) {
        let rel = lines[i].trim();
        if (!rel) continue;
        if (prefixSlash) {
          if (!rel.startsWith(prefixSlash)) continue;
          rel = rel.slice(prefixSlash.length);
        }
        if (!rel || seen.has(rel)) continue;
        seen.add(rel);
        scores.set(rel, (scores.get(rel) ?? 0) + weight);
      }
    });

    if (!scores.size) return {};
    return Object.fromEntries([...scores.entries()].sort(([a], [b]) => cmp(a, b)));
  } catch {
    return {};
  }
}
