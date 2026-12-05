import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';

// Resolve exact Node runtimes for the experimental selective-PR profile tests.
// Set CUPEL_TEST_NODE26 / CUPEL_TEST_NODE22 to override; runtime.mjs still requires a non-symlink regular file.
function resolveNode(envPath, major, candidates) {
  if (envPath) return existsSync(envPath) ? realpathSync(envPath) : envPath;
  if (process.versions.node.startsWith(`${major}.`)) return realpathSync(process.execPath);
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const resolved = realpathSync(candidate);
    const probe = spawnSync(resolved, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (probe.status === 0 && probe.stdout.trim().startsWith(`v${major}.`)) return resolved;
  }
  return candidates[0];
}

export const NODE26 = resolveNode(process.env.CUPEL_TEST_NODE26, 26, [
  '/opt/homebrew/opt/node/bin/node',
  '/opt/homebrew/bin/node',
  '/opt/homebrew/Cellar/node/26.7.0/bin/node',
]);
export const NODE22 = resolveNode(process.env.CUPEL_TEST_NODE22, 22, [
  '/opt/homebrew/opt/node@22/bin/node',
]);
