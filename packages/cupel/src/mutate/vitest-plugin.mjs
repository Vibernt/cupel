import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function createMutantPlugin() {
  let cachedPath = null;
  let cachedSpec = null;
  const realPaths = new Map();
  const realOf = (target) => {
    if (realPaths.has(target)) return realPaths.get(target);
    let value = null;
    try { value = realpathSync(target); } catch { value = null; }
    realPaths.set(target, value);
    return value;
  };
  return { name: 'cupel-mutant', enforce: 'pre', load(id) {
    const path = process.env.CUPEL_MUTANT;
    if (!path) {
      cachedPath = null;
      cachedSpec = null;
      return null;
    }
    if (path !== cachedPath) {
      cachedSpec = JSON.parse(readFileSync(path, 'utf8'));
      cachedPath = path;
    }
    let target = id.split('?')[0].split('#')[0];
    if (target.startsWith('/@fs/')) target = target.slice(5);
    if (target.startsWith('file:')) target = fileURLToPath(target);
    if (realOf(target) !== cachedSpec.realPath) return null;
    appendFileSync(cachedSpec.seen, 'loaded\n');
    return readFileSync(cachedSpec.sourcePath, 'utf8');
  } };
}
