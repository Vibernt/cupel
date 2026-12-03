import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { collectVitest } from '../src/collect/vitest/index.mjs';
import { collectJest } from '../src/collect/jest/index.mjs';
import { mutateNode, mutateVitest } from '../src/mutate/index.mjs';
import { VITEST4_TYPESCRIPT, VITEST5_REACT, VITEST_VERSIONS } from './support/vitest-paths.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const jestFixture = join(repo, 'spec/conformance/adapters/jest');
const hasJest = existsSync(join(jestFixture, 'node_modules/jest/package.json'));

function hashes(root) {
  const out = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (dir === root && (name === '.scratch' || name === '.git' || name === 'node_modules')) continue;
      const path = join(dir, name);
      if (lstatSync(path).isDirectory()) walk(path);
      else out[relative(root, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  walk(root);
  return out;
}

async function withEnv(key, value, fn) {
  const had = Object.hasOwn(process.env, key);
  const prev = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return await fn();
  } finally {
    if (had) process.env[key] = prev;
    else delete process.env[key];
  }
}

function makeVitestProject(modules) {
  mkdirSync(join(repo, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(repo, '.scratch/warm-vitest-'));
  const files = {
    'package.json': '{"private":true,"type":"module","devDependencies":{"vitest":"*"}}\n',
    'vitest.config.mjs': "export default { define: { __CUPEL_WARM_FLAG__: '42' }, test: { testTimeout: 1000 } };\n",
    'src/math.ts': `export function clamp(x: number): number {
  if (x > 10) return 10;
  if (x < 0) return 0;
  return x;
}
export function score(a: number, b: number): number {
  if (a === b) return a + b;
  return a > b ? a - b : b - a;
}
export function spin(n: number): number {
  let i = 0;
  while (i < n) i += 1;
  return i;
}
`,
    'src/widget.tsx': `interface Props { label: string }
export function helper(x: number): number {
  return x > 2 ? x : 2;
}
export function Widget(props: Props) { return <span>{props.label}</span>; }
`,
    'tests/math.test.ts': `import { test, expect } from 'vitest';
import { clamp, score, spin } from '../src/math';
test('clamp caps high and low', () => {
  expect(clamp(50)).toBe(10);
  expect(clamp(-5)).toBe(0);
});
test('clamp touches middle', () => { clamp(5); });
test('score computes distance', () => {
  expect(score(5, 5)).toBe(10);
  expect(score(9, 4)).toBe(5);
  expect(score(2, 7)).toBe(5);
});
test('spin counts up', () => { expect(spin(3)).toBe(3); });
test('config define is present', () => { expect(__CUPEL_WARM_FLAG__).toBe(42); });
`,
    'tests/widget.test.ts': `import { test, expect } from 'vitest';
import { helper } from '../src/widget';
test('helper high', () => { expect(helper(5)).toBe(5); });
test('helper low unasserted', () => { helper(1); });
`,
    'tests/unrelated.test.ts': `import { test, expect } from 'vitest';
test('unrelated', () => { expect(1).toBe(1); });
`,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  mkdirSync(join(root, 'node_modules'));
  symlinkSync(join(modules, 'vitest'), join(root, 'node_modules/vitest'));
  symlinkSync(VITEST4_TYPESCRIPT, join(root, 'node_modules/typescript'));
  symlinkSync(VITEST5_REACT, join(root, 'node_modules/react'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function makeJestProject() {
  mkdirSync(join(repo, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(repo, '.scratch/warm-jest-'));
  for (const name of ['package.json', 'jest.config.cjs', 'transform.cjs']) {
    const target = join(root, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(jestFixture, name), target);
  }
  symlinkSync(join(jestFixture, 'node_modules'), join(root, 'node_modules'), 'dir');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'tests'), { recursive: true });
  writeFileSync(join(root, 'src/typed.ts'), `export function adjust(x: number): number {
  if (x > 10) return 10;
  if (x < 0) return 0;
  return x + 1;
}
export function compare(a: number, b: number): number {
  if (a === b) return a + b;
  return a > b ? a - b : b - a;
}
export function spin(n: number): number {
  let i = 0;
  while (i < n) i += 1;
  return i;
}
`);
  writeFileSync(join(root, 'tests/typed.test.ts'), `const fs = require('node:fs');
const path = require('node:path');
const { adjust, compare, spin } = require('../src/typed.ts');

test('adjust behavior', () => {
  expect(adjust(20)).toBe(10);
  expect(adjust(-3)).toBe(0);
  expect(adjust(4)).toBe(5);
});

test('compare behavior', () => {
  expect(compare(4, 4)).toBe(8);
  expect(compare(8, 3)).toBe(5);
  expect(compare(2, 6)).toBe(4);
});

test('spin counts up', () => {
  expect(spin(3)).toBe(3);
});

test('source text pin', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/typed.ts'), 'utf8');
  expect(source).toContain('return x + 1;');
});
`);
  writeFileSync(join(root, 'tests/unrelated.test.cjs'), `test('unrelated', () => {
  expect(1 + 1).toBe(2);
});
`);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

for (const [version, modules] of VITEST_VERSIONS) {
  const available = existsSync(join(modules, 'vitest/package.json')) && existsSync(join(modules, 'typescript/package.json'));
  test(`Vitest ${version}: warm worker matches cold spawn with exact parity and measurable speedup`, {
    skip: !available && `Vitest ${version} or TypeScript unavailable`,
    timeout: 120000,
  }, async (t) => {
    const p = makeVitestProject(modules);
    t.after(p.cleanup);
    const before = hashes(p.root);
    const input = await collectVitest({ root: p.root, runs: 1 });
    const scope = { changed: { 'src/math.ts': '2-8', 'src/widget.tsx': '3' } };
    const config = { mutation: { maxMutants: 16, seed: 17, maxSeconds: 90 } };

    const tCold = performance.now();
    const cold = await withEnv('CUPEL_VITEST_COLD', '1', () =>
      mutateVitest({ root: p.root, input, config, scope, jobs: 1, timeoutFloorMs: 600, collectorKind: 'vitest' }));
    const coldMs = performance.now() - tCold;

    const tWarm1 = performance.now();
    const warm1 = await withEnv('CUPEL_VITEST_COLD', undefined, () =>
      mutateVitest({ root: p.root, input, config, scope, jobs: 1, timeoutFloorMs: 600, collectorKind: 'vitest' }));
    const warm1Ms = performance.now() - tWarm1;

    const tWarm2 = performance.now();
    const warm2 = await withEnv('CUPEL_VITEST_COLD', undefined, () =>
      mutateVitest({ root: p.root, input, config, scope, jobs: 2, timeoutFloorMs: 600, collectorKind: 'vitest' }));
    const warm2Ms = performance.now() - tWarm2;

    assert.ok(warm1.mutants.length >= 10, `expected >= 10 mutants, got ${warm1.mutants.length}`);
    assert.ok(warm1.mutants.some((m) => m.status === 'killed'), 'expected killed mutants');
    assert.ok(warm1.mutants.some((m) => m.status === 'survived'), 'expected survived mutants');
    assert.deepEqual(warm1, cold, 'warm (jobs=1) must match cold byte-for-byte');
    assert.deepEqual(warm2, cold, 'warm (jobs=2) must match cold byte-for-byte');
    assert.ok(warm1Ms < coldMs, `expected warm (${Math.round(warm1Ms)}ms) < cold (${Math.round(coldMs)}ms)`);

    // Timeout mutant + subsequent recovery on fresh worker
    const timeoutScope = { changed: { 'src/math.ts': '12' } };
    const warmTimeout = await withEnv('CUPEL_VITEST_COLD', undefined, () =>
      mutateVitest({ root: p.root, input, config, scope: timeoutScope, jobs: 1, timeoutFloorMs: 600, collectorKind: 'vitest' }));
    assert.equal(warmTimeout.mutants.find((m) => m.operator === 'arith')?.status, 'timeout');

    // Issue-18 seen proof: false coverage pointing only to an unrelated test must be reported as error, never survived
    const unrelated = 'tests/unrelated.test.ts::unrelated';
    const falseCoverage = {
      ...input,
      coverage: {
        ...input.coverage,
        byTest: Object.fromEntries(Object.entries(input.coverage.byTest).map(([id, lines]) => [id,
          id === unrelated ? { 'src/widget.tsx': '3' } : Object.fromEntries(Object.entries(lines).filter(([file]) => file !== 'src/widget.tsx'))])),
        setup: Object.fromEntries(Object.entries(input.coverage.setup).map(([file, lines]) => [file,
          Object.fromEntries(Object.entries(lines).filter(([source]) => source !== 'src/widget.tsx'))])),
      },
    };
    const notLoaded = await withEnv('CUPEL_VITEST_COLD', undefined, () =>
      mutateVitest({
        root: p.root,
        input: falseCoverage,
        config: { mutation: { maxMutants: 1, seed: 17, maxSeconds: 30 } },
        scope: { changed: { 'src/widget.tsx': '3' } },
        jobs: 1,
        timeoutFloorMs: 600,
        collectorKind: 'vitest',
      }));
    assert.equal(notLoaded.mutants[0].status, 'error', 'unloaded mutant must never be reported as survived');
    assert.deepEqual(hashes(p.root), before, 'project files must never be modified');

    t.diagnostic(`Vitest ${version} (${warm1.mutants.length} mutants): cold=${Math.round(coldMs)}ms warm(j=1)=${Math.round(warm1Ms)}ms (${(coldMs / warm1Ms).toFixed(2)}x) warm(j=2)=${Math.round(warm2Ms)}ms (${(coldMs / warm2Ms).toFixed(2)}x)`);
  });
}

test('Jest 30.2.0: warm worker + session cache matches cold spawn with exact parity, guardrails, and speedup', {
  skip: !hasJest && 'Jest 30.2.0 fixture unavailable',
  timeout: 120000,
}, async (t) => {
  const p = makeJestProject();
  t.after(p.cleanup);
  const before = hashes(p.root);
  const input = await collectJest({ root: p.root, runs: 1 });
  const scope = { changed: { 'src/typed.ts': '2-8' } };
  const config = { mutation: { maxMutants: 12, seed: 17, maxSeconds: 90 } };

  const tCold = performance.now();
  const cold = await withEnv('CUPEL_JEST_COLD', '1', () =>
    mutateNode({ root: p.root, input, config, scope, jobs: 1, timeoutFloorMs: 600, collectorKind: 'jest' }));
  const coldMs = performance.now() - tCold;

  const tWarm1 = performance.now();
  const warm1 = await withEnv('CUPEL_JEST_COLD', undefined, () =>
    mutateNode({ root: p.root, input, config, scope, jobs: 1, timeoutFloorMs: 600, collectorKind: 'jest' }));
  const warm1Ms = performance.now() - tWarm1;

  const tWarm2 = performance.now();
  const warm2 = await withEnv('CUPEL_JEST_COLD', undefined, () =>
    mutateNode({ root: p.root, input, config, scope, jobs: 2, timeoutFloorMs: 600, collectorKind: 'jest' }));
  const warm2Ms = performance.now() - tWarm2;

  assert.ok(warm1.mutants.length >= 10, `expected >= 10 mutants, got ${warm1.mutants.length}`);
  assert.ok(warm1.mutants.some((m) => m.status === 'killed'), 'expected killed mutants');
  assert.ok(warm1.mutants.some((m) => m.status === 'survived'), 'expected survived mutants');
  assert.deepEqual(warm1, cold, 'warm (jobs=1) must match cold byte-for-byte');
  assert.deepEqual(warm2, cold, 'warm (jobs=2) must match cold byte-for-byte');
  assert.ok(warm1Ms < coldMs, `expected warm (${Math.round(warm1Ms)}ms) < cold (${Math.round(coldMs)}ms)`);

  // Source-text pin test must NEVER credit a single kill
  for (const mutant of warm1.mutants) {
    assert.ok(!(mutant.killedBy ?? []).includes('tests/typed.test.ts::source text pin'),
      `source-text pin must never kill ${mutant.id}`);
  }

  // Timeout mutant + recovery
  const warmTimeout = await withEnv('CUPEL_JEST_COLD', undefined, () =>
    mutateNode({
      root: p.root,
      input,
      config: { mutation: { maxMutants: 5, seed: 17, maxSeconds: 60 } },
      scope: { changed: { 'src/typed.ts': '12' } },
      jobs: 1,
      timeoutFloorMs: 600,
      collectorKind: 'jest',
    }));
  assert.equal(warmTimeout.mutants.find((m) => m.operator === 'arith')?.status, 'timeout');

  // Issue-18 seen proof: false coverage pointing only to unrelated test must report error
  const unrelated = 'tests/unrelated.test.cjs::unrelated';
  const falseCoverage = {
    ...input,
    coverage: {
      ...input.coverage,
      byTest: Object.fromEntries(Object.entries(input.coverage.byTest).map(([id, lines]) => [id,
        id === unrelated ? { 'src/typed.ts': '2' } : Object.fromEntries(Object.entries(lines).filter(([file]) => file !== 'src/typed.ts'))])),
      setup: Object.fromEntries(Object.entries(input.coverage.setup).map(([file, lines]) => [file,
        Object.fromEntries(Object.entries(lines).filter(([source]) => source !== 'src/typed.ts'))])),
    },
  };
  const notLoaded = await withEnv('CUPEL_JEST_COLD', undefined, () =>
    mutateNode({
      root: p.root,
      input: falseCoverage,
      config: { mutation: { maxMutants: 1, seed: 17, maxSeconds: 30 } },
      scope: { changed: { 'src/typed.ts': '2' } },
      jobs: 1,
      timeoutFloorMs: 600,
      collectorKind: 'jest',
    }));
  assert.equal(notLoaded.mutants[0].status, 'error', 'unloaded Jest mutant must never be reported as survived');
  assert.deepEqual(hashes(p.root), before, 'project files must never be modified');

  t.diagnostic(`Jest 30.2.0 (${warm1.mutants.length} mutants): cold=${Math.round(coldMs)}ms warm(j=1)=${Math.round(warm1Ms)}ms (${(coldMs / warm1Ms).toFixed(2)}x) warm(j=2)=${Math.round(warm2Ms)}ms (${(coldMs / warm2Ms).toFixed(2)}x)`);
});

test('Jest transform wrapper getCacheKey caches untouched files and busts cache for the mutated file', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const wrapper = req('../src/mutate/jest/transform.cjs');
  mkdirSync(join(repo, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(repo, '.scratch/jest-cachekey-'));
  try {
    const aPath = join(root, 'a.js');
    const bPath = join(root, 'b.js');
    const seen1 = join(root, 'seen-1');
    const seen2 = join(root, 'seen-2');
    const spec1Path = join(root, 'spec-1.json');
    const spec2Path = join(root, 'spec-2.json');
    writeFileSync(aPath, 'module.exports = 1;\n');
    writeFileSync(bPath, 'module.exports = 2;\n');
    const { realpathSync } = await import('node:fs');
    writeFileSync(spec1Path, JSON.stringify({ path: realpathSync(aPath), text: 'module.exports = 10;\n', seen: seen1 }));
    writeFileSync(spec2Path, JSON.stringify({ path: realpathSync(aPath), text: 'module.exports = 20;\n', seen: seen2 }));

    const transformer = await wrapper.createTransformer({});
    const opts = { configString: '{}', instrument: false };

    const keyBBase = await withEnv('CUPEL_JEST_MUTANT_FILE', undefined, () =>
      withEnv('CUPEL_JEST_RUN_ID', '1', () => transformer.getCacheKey('module.exports = 2;\n', bPath, opts)));
    const keyBMut1 = await withEnv('CUPEL_JEST_MUTANT_FILE', spec1Path, () =>
      withEnv('CUPEL_JEST_RUN_ID', '2', () => transformer.getCacheKey('module.exports = 2;\n', bPath, opts)));
    const keyBMut2 = await withEnv('CUPEL_JEST_MUTANT_FILE', spec2Path, () =>
      withEnv('CUPEL_JEST_RUN_ID', '3', () => transformer.getCacheKey('module.exports = 2;\n', bPath, opts)));
    assert.equal(keyBMut1, keyBBase, 'untouched file must keep stable cache key across mutants');
    assert.equal(keyBMut2, keyBBase, 'untouched file must keep stable cache key across run IDs');

    const keyABase = await withEnv('CUPEL_JEST_MUTANT_FILE', undefined, () =>
      withEnv('CUPEL_JEST_RUN_ID', '1', () => transformer.getCacheKey('module.exports = 1;\n', aPath, opts)));
    const keyAMut1Run2 = await withEnv('CUPEL_JEST_MUTANT_FILE', spec1Path, () =>
      withEnv('CUPEL_JEST_RUN_ID', '2', () => transformer.getCacheKey('module.exports = 1;\n', aPath, opts)));
    const keyAMut1Run3 = await withEnv('CUPEL_JEST_MUTANT_FILE', spec1Path, () =>
      withEnv('CUPEL_JEST_RUN_ID', '3', () => transformer.getCacheKey('module.exports = 1;\n', aPath, opts)));
    const keyAMut2Run4 = await withEnv('CUPEL_JEST_MUTANT_FILE', spec2Path, () =>
      withEnv('CUPEL_JEST_RUN_ID', '4', () => transformer.getCacheKey('module.exports = 1;\n', aPath, opts)));
    assert.notEqual(keyAMut1Run2, keyABase, 'mutated file must bust unmutated cache key');
    assert.notEqual(keyAMut1Run3, keyAMut1Run2, 'mutated file must bust cache key across runs so spec.seen is written');
    assert.notEqual(keyAMut2Run4, keyAMut1Run2, 'distinct mutants must have distinct cache keys');

    const out = await withEnv('CUPEL_JEST_MUTANT_FILE', spec1Path, () =>
      transformer.process('module.exports = 1;\n', aPath, opts));
    assert.equal(out.code, 'module.exports = 10;\n');
    assert.equal(existsSync(seen1), true, 'process() must write spec.seen proof');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
