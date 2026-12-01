// Cupel's working folders inside the assessed project: `.scratch/` (temporary work that some runners need inside the
// project to resolve modules) and `.cupel/` (collected inputs). Issue 20: a crash, Ctrl-C or failed collector can leave
// `.scratch/cupel-*` folders behind, and git then shows the folders as untracked.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

// mkdtemp names: `cupel-<kind>-` plus six characters. Nothing else in `.scratch/` is ever touched.
const OWN_TEMP = /^cupel-[a-z0-9-]+-[A-Za-z0-9]{6}$/;
export const STALE_MS = 24 * 60 * 60 * 1000;

/** Removes Cupel temporary folders in `<root>/.scratch` untouched for a day: left by a run that did not finish. */
export function removeStale(root, now = Date.now()) {
  const dir = join(root, '.scratch');
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const removed = [];
  for (const name of names) {
    if (!OWN_TEMP.test(name)) continue;
    const path = join(dir, name);
    try {
      const st = statSync(path);
      if (!st.isDirectory() || now - st.mtimeMs < STALE_MS) continue;
      rmSync(path, { recursive: true, force: true });
      removed.push(name);
    } catch { /* gone or not ours to remove */ }
  }
  return removed;
}

/**
 * Adds `.scratch/` and `.cupel/` to the repository's local exclude file (`.git/info/exclude`, never committed, this
 * clone only) when git does not already ignore them. Returns the patterns added.
 */
export function excludeOwnFolders(root) {
  const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  const where = git('rev-parse', '--git-path', 'info/exclude');
  if (where.error || where.status !== 0) return [];
  const missing = ['.scratch', '.cupel'].filter((name) => git('check-ignore', '-q', '--no-index', `${name}/cupel-check`).status === 1);
  if (!missing.length) return [];
  const raw = where.stdout.trim();
  const file = isAbsolute(raw) ? raw : resolve(root, raw);
  try {
    const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const lines = missing.map((name) => `${name}/`);
    appendFileSync(file, `${before && !before.endsWith('\n') ? '\n' : ''}# Cupel's working folders (added by Cupel; local to this clone)\n${lines.join('\n')}\n`);
    return lines;
  } catch {
    return [];
  }
}
