import { availableParallelism } from 'node:os';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execute, goEnvironment, jsonObjects, parallel } from './process.mjs';
import { covered, lineSet, profile, subtract, combineRuns } from './coverage.mjs';
import { definitions } from './tests.mjs';
import { matchesGoTestFile } from './test-globs.mjs';
import { collectPackageInProcess, supportsInProcess } from './inprocess.mjs';

const topLevel = (name) => /^Test[A-Z0-9_]/.test(name);
const anchored = (name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

function result(output, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lines = [...output.matchAll(new RegExp(`^\\s*--- (PASS|FAIL|SKIP): ${escaped} \\(([0-9.]+)s\\)`, 'gm'))];
  const last = lines.at(-1);
  if (!last) throw new Error(`Go test ${name} exited without a top-level result: ${output.trim()}`);
  return { status: { PASS: 'passed', FAIL: 'failed', SKIP: 'skipped' }[last[1]], duration: Math.round(Number(last[2]) * 1000) };
}

async function collectPackageSubprocess({ pkg, pi, defs, modulePackages, root, coverpkg, coverMode, coverModes, runs, testGlob, scratch, env, cache, concurrency }) {
  const binary = join(scratch, `package-${pi}.test`);
  await execute('go', ['test', '-c', `-covermode=${coverMode}`, `-coverpkg=${coverpkg}`, '-o', binary, pkg.ImportPath], { root, env });
  const listed = (await execute(binary, ['-test.list', '.*'], { root, env })).stdout.split('\n').filter(topLevel)
    .filter((name) => !testGlob || (defs.has(name) && matchesGoTestFile(testGlob, defs.get(name).file)));
  for (const name of listed) if (!defs.has(name)) throw new Error(`listed Go test ${name} has no source definition in ${pkg.ImportPath}`);
  const setupRuns = [];
  for (let r = 0; r < runs; r++) {
    const setupFile = join(scratch, `setup-${pi}-${r}.cover`);
    await execute(binary, ['-test.run', '^$', '-test.coverprofile', setupFile], { root, env });
    setupRuns.push(profile(setupFile, modulePackages, root, cache, { modes: coverModes }));
  }
  const taskList = listed.flatMap((name) => Array.from({ length: runs }, (_, r) => ({ name, r })));
  const outputs = await parallel(taskList, concurrency, async ({ name, r }, ti) => {
    const file = join(scratch, `test-${pi}-${ti}.cover`);
    const run = await execute(binary, ['-test.run', anchored(name), '-test.coverprofile', file, '-test.v'], { root, env, allowFailure: true });
    const actual = result(run.stdout, name);
    const subtests = [...run.stdout.matchAll(/^=== RUN\s+([^\n]+)$/gm)].map((match) => match[1]).filter((subtest) => subtest.startsWith(`${name}/`));
    return { name, r, ...actual, subtests, coverage: subtract(profile(file, modulePackages, root, cache, { modes: coverModes }), setupRuns[r]) };
  });
  return { defs, listed, setupRecords: setupRuns.map(covered), outputs };
}

export async function collectGo({ root, runs = 2, recheck = [], packages: patterns = ['./...'], tests: testGlob, note = () => {} }) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');
  if (!patterns.length || patterns.some((p) => p.startsWith('-'))) throw new Error('Go package arguments must be non-option package patterns');
  const env = goEnvironment(root);
  const allPattern = patterns.length === 1 && patterns[0] === './...';
  const [versionOut, pkgOut, modOut] = await Promise.all([
    execute('go', ['version'], { root, env }),
    execute('go', ['list', '-json', ...patterns], { root, env }),
    allPattern ? Promise.resolve(null) : execute('go', ['list', '-json', './...'], { root, env }),
  ]);
  const version = versionOut.stdout.trim().match(/go([0-9][^ ]*)/)?.[1];
  if (!version) throw new Error('could not read exact Go version');
  const useInProcess = supportsInProcess(version, env);
  const coverMode = useInProcess ? 'atomic' : 'count';
  const coverModes = useInProcess ? ['count', 'atomic'] : ['count'];
  const packages = jsonObjects(pkgOut.stdout);
  if (!packages.length) throw new Error('go list returned no packages');
  const modulePackages = allPattern ? packages : jsonObjects(modOut.stdout);
  if (!modulePackages.length) throw new Error('go list returned no module packages');
  const coverpkg = modulePackages.map((p) => p.ImportPath).join(',');
  const cache = new Map();
  const scratch = mkdtempSync(join(env.TMPDIR, 'cupel-go-'));
  const sources = {};
  const tests = [];
  const byTest = {};
  const setupByFile = {};
  const shapes = {};
  const brittleness = [];
  const unstable = new Map();
  try {
    const testPackages = packages.filter((pkg) => pkg.TestGoFiles?.length || pkg.XTestGoFiles?.length);
    const maxConcurrency = Math.max(1, Math.floor(availableParallelism() / 2));
    const subConcurrency = Math.max(1, Math.floor(maxConcurrency / Math.min(maxConcurrency, Math.max(1, testPackages.length))));
    const pkgResults = await parallel(testPackages, maxConcurrency, async (pkg, pi) => {
      const defs = definitions(pkg, root);
      if (useInProcess) {
        const fast = await collectPackageInProcess({
          pkg, pi, defs, modulePackages, root, coverpkg, runs, testGlob, scratch, env, cache,
          parseResult: result, topLevel, matchesGoTestFile,
        });
        if (fast) return { defs, ...fast };
      }
      return collectPackageSubprocess({
        pkg, pi, defs, modulePackages, root, coverpkg, coverMode, coverModes, runs, testGlob, scratch, env, cache,
        concurrency: subConcurrency,
      });
    });
    const seenPkgPaths = new Set();
    for (const { defs, listed, setupRecords, outputs, metaSources, metaPkgPaths } of pkgResults) {
      if (metaPkgPaths) for (const p of metaPkgPaths) seenPkgPaths.add(p);
      if (metaSources) {
        for (const [path, lines] of metaSources) {
          if (!sources[path]) sources[path] = new Set();
          for (const n of lines) sources[path].add(n);
        }
      }
      for (const file of new Set(listed.map((name) => defs.get(name).file))) setupByFile[file] = combineRuns(setupRecords, unstable);
      for (const name of listed) {
        const def = defs.get(name);
        const runsForTest = outputs.filter((item) => item.name === name);
        const subtests = [...new Set(runsForTest.flatMap((item) => item.subtests))].sort((a, b) => (a > b) - (a < b));
        if (subtests.length) note(`${def.id}: subtests ${subtests.join(', ')}`);
        tests.push({ id: def.id, file: def.file, name, ...(def.tags ? { tags: def.tags } : {}), status: runsForTest.some((r) => r.status === 'failed') ? 'failed' : runsForTest.every((r) => r.status === 'skipped') ? 'skipped' : 'passed', durationsMs: runsForTest.map((r) => r.duration), ...(def.spawnsInterpreter ? { spawnsInterpreter: true } : {}) });
        byTest[def.id] = combineRuns(runsForTest.map((item) => item.coverage), unstable);
        shapes[def.id] = def.shape;
        brittleness.push(...def.brittleness);
      }
    }
    const missingSourcePackages = modulePackages.filter(
      (pkg) => (pkg.GoFiles?.length || pkg.CgoFiles?.length) && !seenPkgPaths.has(pkg.ImportPath),
    );
    if (missingSourcePackages.length) {
      const allFile = join(scratch, 'all-packages.cover');
      await execute('go', ['test', `-covermode=${coverMode}`, `-coverpkg=${coverpkg}`, '-run=^$', '-coverprofile', allFile, './...'], { root, env, allowFailure: true });
      for (const [path, lines] of profile(allFile, modulePackages, root, cache, { modes: coverModes })) sources[path] = lines.all;
    }
  } finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  tests.sort((a, b) => (a.id > b.id) - (a.id < b.id));
  if (testGlob && !tests.length) throw new Error(`no Go test files match ${testGlob}`);
  const ids = new Set(tests.map((t) => t.id));
  for (const id of recheck) if (!ids.has(id)) throw new Error(`unknown Go recheck unit: ${id}`);
  return {
    spec: 'cupel-spec/1', kind: 'input', runtime: { name: 'go', version },
    sources: Object.fromEntries(Object.entries(sources).sort(([a], [b]) => (a > b) - (a < b)).map(([path, lines]) => [path, {
      coverable: lineSet(lines), hash: `sha256:${createHash('sha256').update(readFileSync(join(root, path))).digest('hex')}`,
    }])),
    tests, coverage: { granularity: 'test', byTest, setup: setupByFile, ...(runs > 1 ? { unstable: Object.fromEntries([...unstable].sort(([a], [b]) => (a > b) - (a < b)).map(([source, lines]) => [source, lineSet(lines)])) } : {}), rechecked: tests.map((t) => t.id) },
    brittleness, shapes,
  };
}
