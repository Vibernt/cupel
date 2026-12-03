// Vitest's in-memory mutant transport. The shared mutation session owns selection and classification.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { resolveVitest, splitCommand } from '../collect/vitest/index.mjs';
import { findVitestWorkspace } from '../collect/vitest/projects.mjs';
import { copyInjectedVitestModules } from '../collect/vitest/injected.mjs';
import { killLeftovers, killTree, trackChild } from '../process-tree.mjs';
import { WarmWorkerPool, runWarmWorkerLoop } from './js-schemata.mjs';

let counter = 0;
const SELF_PATH = fileURLToPath(import.meta.url);

function parseMarks(path) {
  const started = [], ended = [];
  if (path && existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.startsWith('S ')) started.push(line.slice(2));
      else if (line.startsWith('E ')) ended.push(line.slice(2));
    }
  }
  return { started, ended };
}

function parseReport(path) {
  return path && existsSync(path)
    ? readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    })
    : [];
}

export class VitestMutantRunner {
  constructor(root, cfg, tmp) {
    this.root = root;
    this.tmp = tmp;
    const injected = copyInjectedVitestModules(tmp);
    this.reporter = injected.module('mutate/vitest-reporter.mjs');
    const vitest = resolveVitest(root);
    const runner = cfg.runners?.vitest ?? {};
    this.projects = runner.project === undefined ? [] : Array.isArray(runner.project) ? runner.project : [runner.project];
    if (this.projects.some((project) => typeof project !== 'string' || !project)) throw new Error('runners.vitest.project must be a name or list of names');
    this.customCommand = !!runner.command;
    this.command = runner.command ? splitCommand(runner.command) : [process.execPath, vitest.entry];
    if (!this.command[0]) throw new Error('runners.vitest.command is empty');
    this.importUrl = vitest.importUrl;
    this.env = { ...process.env, ...(runner.env ?? {}) };
    for (const key of ['NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE', 'CUPEL_MUTANT', 'CUPEL_MARKS', 'CUPEL_REPORT']) delete this.env[key];
    const cache = join(tmp, 'cache');
    mkdirSync(cache, { recursive: true });
    Object.assign(this.env, { TMPDIR: cache, XDG_CACHE_HOME: cache, CUPEL_VITEST_IMPORT: this.importUrl });
    const original = ['vitest.config.mts', 'vitest.config.ts', 'vitest.config.mjs', 'vitest.config.js',
      'vite.config.mts', 'vite.config.ts', 'vite.config.mjs', 'vite.config.js'].find((f) => existsSync(join(root, f)));
    const originalPath = original ? join(root, original) : null;
    this.config = join(tmp, 'vitest.config.mjs');
    const pluginModule = pathToFileURL(injected.module('mutate/vitest-plugin.mjs')).href;
    const workspaceFile = vitest.version.startsWith('3.') ? findVitestWorkspace(root) : undefined;
    writeFileSync(this.config, `import { loadOriginalVitestConfig } from ${JSON.stringify(pathToFileURL(injected.module('collect/vitest/config-loader.mjs')).href)};\nimport { injectVitestProjects } from ${JSON.stringify(pathToFileURL(injected.module('collect/vitest/projects.mjs')).href)};\n` +
      `import { createMutantPlugin } from ${JSON.stringify(pluginModule)};\n` +
      `export default async (env) => { const base = await loadOriginalVitestConfig(${JSON.stringify(originalPath)}, ${JSON.stringify(root)}, env);\n` +
      `  return { ...await injectVitestProjects(base, { root: ${JSON.stringify(root)}, work: ${JSON.stringify(tmp)}, setupFile: ${JSON.stringify(injected.module('mutate/vitest-setup.mjs'))}, plugin: createMutantPlugin(), pluginModule: ${JSON.stringify(pluginModule)}, workspaceFile: ${JSON.stringify(workspaceFile)}, packageDir: ${JSON.stringify(injected.packageDir)} }), cacheDir: ${JSON.stringify(join(cache, 'vite'))} }; };\n`);

    this.realPaths = new Map();
    const nodeEntry = join(dirname(vitest.entry), 'dist/node.js');
    const useWarm = !this.customCommand
      && process.env.CUPEL_VITEST_COLD !== '1'
      && !vitest.version.startsWith('3.')
      && existsSync(nodeEntry);
    if (useWarm) {
      const workerConfigPath = join(tmp, 'vitest-warm-worker.json');
      writeFileSync(workerConfigPath, JSON.stringify({
        root: this.root,
        config: this.config,
        projects: this.projects,
        reporter: this.reporter,
        tmp: this.tmp,
        nodeUrl: pathToFileURL(nodeEntry).href,
      }));
      this.pool = new WarmWorkerPool({
        cwd: this.root,
        env: this.env,
        script: SELF_PATH,
        args: ['--cupel-vitest-worker', workerConfigPath],
        prepareWorker: (workerId) => {
          const marksPath = join(this.tmp, `vitest-worker-${workerId}-marks.txt`);
          return {
            env: { CUPEL_VITEST_MUTATION_MARKS: marksPath },
            meta: { marksPath },
          };
        },
      });
    } else {
      this.pool = null;
    }
  }

  spec(spec) {
    const parsed = JSON.parse(readFileSync(spec.path, 'utf8'));
    const realPath = realpathSync(fileURLToPath(parsed.url));
    writeFileSync(spec.path, JSON.stringify({ ...parsed, realPath }));
    this.realPaths.set(spec.path, realPath);
  }

  async runTestFile({ file, mutantSpec = null, timeoutMs, stopAt = Infinity }) {
    if (this.pool && !this.pool.disabled) {
      const n = ++counter;
      const report = join(this.tmp, `vitest-report-${n}.jsonl`);
      const realPath = mutantSpec ? this.realPaths.get(mutantSpec) ?? null : null;
      const res = await this.pool.run({ file, report, mutantSpec, realPath }, { timeoutMs, stopAt });
      if (!res.fallback) {
        const results = parseReport(report);
        const marks = res.result ? { started: res.result.started ?? [], ended: res.result.ended ?? [] } : parseMarks(res.meta?.marksPath);
        return {
          code: res.code,
          signal: res.signal,
          timedOut: res.timedOut,
          cut: res.cut,
          wallMs: res.wallMs,
          results,
          started: marks.started,
          ended: marks.ended,
          stderr: res.stderr,
        };
      }
    }
    return this._runCold({ file, mutantSpec, timeoutMs, stopAt });
  }

  _runCold({ file, mutantSpec = null, timeoutMs, stopAt = Infinity }) {
    const n = ++counter;
    const report = join(this.tmp, `vitest-report-${n}.jsonl`);
    const marks = join(this.tmp, `vitest-marks-${n}.txt`);
    const env = { ...this.env, CUPEL_VITEST_MUTATION_REPORT: report, CUPEL_VITEST_MUTATION_MARKS: marks };
    if (mutantSpec) env.CUPEL_MUTANT = mutantSpec;
    return new Promise((resolve) => {
      const started = performance.now();
      const args = [...this.command.slice(1), 'run', '--root', this.root, '--config', this.config,
        '--pool=forks', '--reporter', this.reporter,
        ...this.projects.flatMap((project) => ['--project', project]), file];
      const child = trackChild(spawn(this.command[0], args, { cwd: this.root, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] }));
      let stderr = '', timedOut = false, cut = false, finished = false;
      child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-4000); });
      const budget = stopAt - started;
      const byBudget = budget < timeoutMs;
      const timer = setTimeout(() => {
        if (byBudget) cut = true; else timedOut = true;
        killTree(child);
      }, Math.max(1, Math.round(Math.min(timeoutMs, budget))));
      const finish = (code, signal) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        killLeftovers(child);
        const results = parseReport(report);
        const parsedMarks = parseMarks(marks);
        resolve({ code, signal, timedOut, cut, wallMs: Math.round(performance.now() - started),
          results, started: parsedMarks.started, ended: parsedMarks.ended, stderr });
      };
      child.on('error', (error) => { stderr += String(error); finish(-1, null); });
      child.on('close', finish);
    });
  }

  close() {
    this.pool?.close();
  }
}

function invalidateTarget(vitest, targetPath) {
  if (!targetPath) return;
  const posix = targetPath.replaceAll('\\', '/');
  vitest.invalidateFile(posix);
  if (posix !== targetPath) vitest.invalidateFile(targetPath);
  // Windows can differ on slash direction or drive-letter casing between realpathSync and Vite's moduleGraph.
  const lower = process.platform === 'win32' ? posix.toLowerCase() : null;
  for (const project of vitest.projects ?? []) {
    const envs = project?.vite?.environments ? Object.values(project.vite.environments) : [];
    for (const environment of envs) {
      const graph = environment?.moduleGraph;
      const byFile = graph?.fileToModulesMap;
      if (!byFile) continue;
      for (const [fileKey, mods] of byFile.entries()) {
        if (!mods) continue;
        const normKey = fileKey.replaceAll('\\', '/');
        if (normKey === posix || (lower && normKey.toLowerCase() === lower)) {
          for (const mod of mods) {
            graph.invalidateModule(mod);
            vitest._fsCache?.invalidateCachePath?.(environment, mod.id);
          }
        }
      }
    }
  }
}

async function startVitestWorker(configFile) {
  const cfg = JSON.parse(readFileSync(configFile, 'utf8'));
  const marksPath = process.env.CUPEL_VITEST_MUTATION_MARKS;
  await runWarmWorkerLoop({
    tmp: cfg.tmp,
    async init() {
      delete process.env.CUPEL_MUTANT;
      const mod = await import(cfg.nodeUrl);
      if (typeof mod.createVitest !== 'function') throw new Error('vitest/node does not export createVitest');
      const cliOptions = {
        root: cfg.root,
        config: cfg.config,
        watch: false,
        pool: 'forks',
        maxWorkers: 1,
        fileParallelism: false,
        reporters: [cfg.reporter],
        ...(cfg.projects?.length ? { project: cfg.projects } : {}),
      };
      const vitest = await mod.createVitest('test', cliOptions);
      if (typeof vitest.standalone !== 'function'
        || typeof vitest.globTestSpecifications !== 'function'
        || typeof vitest.runTestSpecifications !== 'function'
        || typeof vitest.invalidateFile !== 'function') {
        try { await vitest.close?.(); } catch { /* ignore */ }
        throw new Error('Vitest instance lacks warm runner methods');
      }
      await vitest.standalone();
      return { vitest, marksPath, specsCache: new Map(), lastMutatedRealPath: null };
    },
    async run(state, { file, report, mutantSpec, realPath }) {
      if (state.marksPath) writeFileSync(state.marksPath, '');
      process.env.CUPEL_VITEST_MUTATION_REPORT = report;
      if (state.lastMutatedRealPath) invalidateTarget(state.vitest, state.lastMutatedRealPath);
      let targetReal = null;
      if (mutantSpec) {
        targetReal = realPath ?? JSON.parse(readFileSync(mutantSpec, 'utf8')).realPath;
        process.env.CUPEL_MUTANT = mutantSpec;
        if (targetReal) invalidateTarget(state.vitest, targetReal);
      } else {
        delete process.env.CUPEL_MUTANT;
      }
      let specs = state.specsCache.get(file);
      if (!specs) {
        specs = await state.vitest.globTestSpecifications([file]);
        if (specs.length) state.specsCache.set(file, specs);
      }
      if (!specs.length) {
        delete process.env.CUPEL_MUTANT;
        state.lastMutatedRealPath = targetReal;
        return { code: 1, started: [], ended: [], stderr: `Vitest found no test specification for ${file}` };
      }
      process.exitCode = 0;
      let runResult;
      try {
        runResult = await state.vitest.runTestSpecifications(specs);
      } finally {
        delete process.env.CUPEL_MUTANT;
        state.lastMutatedRealPath = targetReal;
      }
      const specIds = new Set(specs.map((s) => s.moduleId));
      const currentModules = (runResult?.testModules ?? []).filter((m) => specIds.has(m.moduleId));
      const hasModuleFailure = currentModules.length === 0 || currentModules.some((m) =>
        (m.errors?.()?.length ?? 0) > 0 || m.state?.() === 'failed' || m.ok?.() === false);
      const hasUnhandled = (runResult?.unhandledErrors?.length ?? 0) > 0;
      const code = hasModuleFailure || hasUnhandled ? 1 : 0;
      process.exitCode = 0;
      const marks = parseMarks(state.marksPath);
      return { code, started: marks.started, ended: marks.ended };
    },
    async close(state) {
      await state?.vitest?.close?.();
    },
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(SELF_PATH) && process.argv[2] === '--cupel-vitest-worker') {
  startVitestWorker(process.argv[3]);
}
