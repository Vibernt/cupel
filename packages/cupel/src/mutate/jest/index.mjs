import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { effectiveJestConfig, reportPath, resolveJest, runJest, JestCollectorError } from '../../collect/jest/process.mjs';
import { WarmWorkerPool, runWarmWorkerLoop } from '../js-schemata.mjs';

let counter = 0;
const SELF_PATH = fileURLToPath(import.meta.url);
const environment = fileURLToPath(new URL('../../collect/jest/environment.cjs', import.meta.url));
const wrapper = fileURLToPath(new URL('./transform.cjs', import.meta.url));

function wrappedTransforms(config) {
  const transforms = {};
  for (const [pattern, original, originalOptions] of config.transform ?? [])
    transforms[pattern] = [wrapper, { cupelOriginal: original, cupelOptions: originalOptions ?? {} }];
  // Files without a project transformer still need the in-memory load boundary.
  if (!Object.hasOwn(transforms, '^.+\\.[cm]?[jt]sx?$')) transforms['^.+\\.[cm]?[jt]sx?$'] = [wrapper, {}];
  return JSON.stringify(transforms);
}

function evictTransformed(transformedFiles, targetRealPath) {
  if (!targetRealPath || !transformedFiles?.size) return;
  for (const key of [...transformedFiles.keys()]) {
    const file = key.replace(/_\d+(?:_instrumented)?$/, '');
    if (file === targetRealPath) {
      transformedFiles.delete(key);
      continue;
    }
    try {
      if (realpathSync(file) === targetRealPath) transformedFiles.delete(key);
    } catch { /* ignore */ }
  }
}

export class JestMutantRunner {
  constructor(root, cfg, tmp) {
    this.root = root;
    this.tmp = tmp;
    this.jest = resolveJest(root);
    this.mutants = new Map();
    this.env = { ...process.env, ...(cfg.runners?.jest?.env ?? {}) };
    for (const key of ['CUPEL_JEST_MUTANT', 'CUPEL_JEST_MUTANT_FILE', 'CUPEL_JEST_RUN_ID', 'CUPEL_JEST_SETTINGS', 'NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE']) delete this.env[key];
    // Resolve the transformer only when a mutant or warm worker needs it. An unawaited probe
    // can outlive a temporary Git baseline and start Jest in a deleted cwd.
    this.config = null;
    this.transformJson = null;
    this.cacheDir = join(tmp, 'jest-cache');
    this.pool = null;
    this.warmInitPromise = null;
  }

  spec(spec, text) {
    const parsed = JSON.parse(readFileSync(spec.path, 'utf8'));
    const payload = { path: realpathSync(fileURLToPath(parsed.url)), text, seen: spec.seen };
    writeFileSync(spec.path, JSON.stringify(payload));
    this.mutants.set(spec.path, payload);
  }

  async _ensurePool() {
    if (process.env.CUPEL_JEST_COLD === '1') return null;
    if (this.pool) return this.pool.disabled ? null : this.pool;
    if (!this.warmInitPromise) {
      this.warmInitPromise = (async () => {
        const config = await (this.config ??= effectiveJestConfig(this.root, this.jest, this.env));
        mkdirSync(this.cacheDir, { recursive: true });
        this.transformJson ??= wrappedTransforms(config);
        const workerConfigPath = join(this.tmp, 'jest-warm-worker.json');
        writeFileSync(workerConfigPath, JSON.stringify({
          root: this.root,
          tmp: this.tmp,
          cacheDir: this.cacheDir,
          environment,
          transform: this.transformJson,
        }));
        this.pool = new WarmWorkerPool({
          cwd: this.root,
          env: this.env,
          script: SELF_PATH,
          args: ['--cupel-jest-worker', workerConfigPath],
        });
        return this.pool;
      })();
    }
    const pool = await this.warmInitPromise;
    return pool.disabled ? null : pool;
  }

  async runTestFile({ file, mutantSpec = null, timeoutMs, stopAt = Infinity }) {
    const start = performance.now();
    const runId = ++counter;
    const out = join(this.tmp, `jest-${runId}`);
    mkdirSync(out);
    const settings = join(out, 'settings.json');
    writeFileSync(settings, JSON.stringify({ root: this.root, out, sources: [], selected: null }));
    const resultPath = join(out, 'results.json');
    const abs = resolve(this.root, file);
    if (mutantSpec && !this.mutants.has(mutantSpec)) throw new JestCollectorError('unknown Jest mutant spec');
    const mutatedPath = mutantSpec ? this.mutants.get(mutantSpec).path : null;

    let run = null;
    const pool = await this._ensurePool();
    if (pool) {
      const warm = await pool.run(
        { abs, out, settings, resultPath, mutantSpec, mutatedPath, runId },
        { timeoutMs, stopAt },
      );
      if (!warm.fallback) {
        if (warm.timedOut || warm.cut) {
          return {
            code: warm.code,
            signal: warm.signal,
            timedOut: warm.timedOut,
            cut: warm.cut,
            wallMs: warm.wallMs,
            results: [],
            started: [],
            ended: [],
            stderr: warm.stderr.slice(-4000),
          };
        }
        run = {
          code: warm.code,
          signal: warm.signal,
          timedOut: false,
          cut: false,
          wallMs: warm.wallMs,
          stderr: warm.stderr,
        };
      }
    }

    let byBudget = false;
    if (!run) {
      mkdirSync(this.cacheDir, { recursive: true });
      const env = { ...this.env, CUPEL_JEST_SETTINGS: settings, CUPEL_JEST_RUN_ID: String(runId) };
      const args = ['--runInBand', '--cache', '--cacheDirectory', this.cacheDir, '--no-coverage', '--json', '--outputFile', resultPath,
        '--env', environment, '--rootDir', this.root, '--runTestsByPath', abs];
      if (mutantSpec) {
        env.CUPEL_JEST_MUTANT_FILE = mutantSpec;
        const config = await (this.config ??= effectiveJestConfig(this.root, this.jest, this.env));
        this.transformJson ??= wrappedTransforms(config);
        args.unshift('--transform', this.transformJson);
      }
      const timeLeft = stopAt - start;
      byBudget = timeLeft < timeoutMs;
      run = await runJest(this.root, this.jest.entry, args, env, Math.max(1, Math.min(timeoutMs, timeLeft)));
      if (run.timedOut) return { code: run.code, signal: run.signal, timedOut: !byBudget, cut: byBudget,
        wallMs: run.wallMs, results: [], started: [], ended: [], stderr: run.stderr.slice(-4000) };
    }

    let tests = [];
    const path = reportPath(out, abs);
    if (!existsSync(path)) throw new JestCollectorError(`Jest mutation hook data missing for ${file}: ${run.stderr.trim().slice(-300)}`);
    if (existsSync(path)) {
      let data;
      try { data = JSON.parse(readFileSync(path, 'utf8')); }
      catch { throw new JestCollectorError(`malformed Jest mutation hook for ${file}`); }
      if (!Array.isArray(data.tests) || !data.tests.length || data.tests.some(t => !t.id || !t.status))
        throw new JestCollectorError(`incomplete Jest mutation hook for ${file}`);
      tests = data.tests;
    }
    if (existsSync(resultPath)) {
      let summary;
      try { summary = JSON.parse(readFileSync(resultPath, 'utf8')); }
      catch { throw new JestCollectorError(`malformed Jest mutation result for ${file}`); }
      if (!Array.isArray(summary.testResults) || summary.testResults.length !== 1 ||
          summary.testResults[0].assertionResults?.length !== tests.length)
        throw new JestCollectorError(`incomplete Jest mutation result for ${file}`);
      const statuses = new Map();
      for (const row of summary.testResults[0].assertionResults) {
        const name = [...(row.ancestorTitles ?? []), row.title].join(' > ');
        const list = statuses.get(name) ?? [];
        list.push(row.status === 'pending' || row.status === 'todo' ? 'skipped' : row.status);
        statuses.set(name, list);
      }
      for (const row of tests) if (statuses.get(row.fullName)?.shift() !== row.status)
        throw new JestCollectorError(`Jest mutation result status mismatch for ${row.id}`);
    } else throw new JestCollectorError(`Jest mutation result missing for ${file}`);
    return { code: run.code, signal: run.signal, timedOut: run.timedOut && !byBudget, cut: run.timedOut && byBudget,
      wallMs: run.wallMs, results: tests.map(t => ({ s: t.status === 'failed' ? 'fail' : t.status === 'passed' ? 'pass' : 'skip', t: t.name })),
      started: tests.map(t => t.name), ended: tests.filter(t => t.status).map(t => t.name), stderr: run.stderr.slice(-4000) };
  }

  close() {
    this.pool?.close();
  }
}

async function startJestWorker(configFile) {
  const cfg = JSON.parse(readFileSync(configFile, 'utf8'));
  const workerRequire = createRequire(import.meta.url);
  await runWarmWorkerLoop({
    tmp: cfg.tmp,
    async init() {
      delete process.env.CUPEL_JEST_MUTANT_FILE;
      delete process.env.CUPEL_JEST_MUTANT;
      delete process.env.CUPEL_JEST_RUN_ID;
      mkdirSync(cfg.cacheDir, { recursive: true });
      const requireProject = createRequire(join(cfg.root, 'package.json'));
      const { readConfigs } = requireProject('jest-config');
      const Runtime = requireProject('jest-runtime').default;
      const TestRunner = requireProject('jest-runner').default;
      const { createScriptTransformer } = requireProject('@jest/transform');
      const { globalConfig, configs } = await readConfigs({
        runInBand: true,
        cache: true,
        cacheDirectory: cfg.cacheDir,
        coverage: false,
        env: cfg.environment,
        rootDir: cfg.root,
        transform: cfg.transform,
        silent: true,
        _: [],
        $0: 'jest',
      }, [cfg.root]);
      if (configs.length !== 1) throw new Error('Jest warm worker requires a single project config');
      if (globalConfig.globalSetup || globalConfig.globalTeardown) {
        throw new Error('Jest warm worker defers to cold spawn for globalSetup/globalTeardown');
      }
      const projectConfig = configs[0];
      const hasteCacheDir = join(cfg.cacheDir, `haste-${process.pid}`);
      mkdirSync(hasteCacheDir, { recursive: true });
      const hasteMap = await Runtime.createHasteMap({ ...projectConfig, cacheDirectory: hasteCacheDir }, {
        console: globalThis.console,
        maxWorkers: 1,
        resetCache: false,
        watch: false,
        watchman: false,
      });
      const hasteFS = await hasteMap.build();
      const context = {
        config: projectConfig,
        hasteFS: hasteFS.hasteFS,
        moduleMap: hasteFS.moduleMap,
        resolver: Runtime.createResolver(projectConfig, hasteFS.moduleMap),
      };
      const runner = new TestRunner(globalConfig, {});
      let currentOutcome = null;
      runner.on('test-file-success', ([, res]) => {
        if (currentOutcome) currentOutcome.result = res;
      });
      runner.on('test-file-failure', ([, err]) => {
        if (currentOutcome) currentOutcome.failure = err;
      });
      const envRealPath = realpathSync(cfg.environment);
      return {
        projectConfig,
        context,
        runner,
        createScriptTransformer,
        envPath: cfg.environment,
        envRealPath,
        lastMutatedPath: null,
        setOutcome: (holder) => { currentOutcome = holder; },
      };
    },
    async run(state, { abs, settings, resultPath, mutantSpec, mutatedPath, runId }) {
      process.env.CUPEL_JEST_SETTINGS = settings;
      process.env.CUPEL_JEST_RUN_ID = String(runId);
      if (mutantSpec) process.env.CUPEL_JEST_MUTANT_FILE = mutantSpec;
      else delete process.env.CUPEL_JEST_MUTANT_FILE;

      // CupelJestEnvironment reads CUPEL_JEST_SETTINGS at module load time; clear its require cache entry.
      delete workerRequire.cache[state.envPath];
      delete workerRequire.cache[state.envRealPath];
      try { delete workerRequire.cache[workerRequire.resolve(state.envPath)]; } catch { /* ignore */ }

      // Evict only the previously/currently mutated source (and env module) from @jest/transform's in-memory cache;
      // every untouched test, helper, and dependency stays cached in RAM and on disk.
      const st = await state.createScriptTransformer(state.projectConfig);
      const transformedFiles = st?._cache?.transformedFiles;
      evictTransformed(transformedFiles, state.lastMutatedPath);
      evictTransformed(transformedFiles, mutatedPath);
      evictTransformed(transformedFiles, state.envRealPath);

      const outcome = { result: null, failure: null };
      state.setOutcome(outcome);
      try {
        await state.runner.runTests(
          [{ context: state.context, path: abs }],
          { isInterrupted: () => false },
          { serial: true },
        );
      } finally {
        state.setOutcome(null);
        delete process.env.CUPEL_JEST_MUTANT_FILE;
        delete process.env.CUPEL_JEST_RUN_ID;
        state.lastMutatedPath = mutatedPath ?? null;
      }

      const res = outcome.result;
      if (res) {
        const assertionResults = (res.testResults ?? []).map((row) => ({
          ancestorTitles: row.ancestorTitles ?? [],
          title: row.title,
          status: row.status,
        }));
        writeFileSync(resultPath, JSON.stringify({ testResults: [{ assertionResults }] }));
      }
      const failed = !!outcome.failure || !res || (res.numFailingTests ?? 0) > 0 || !!res.testExecError;
      const errText = outcome.failure
        ? String(outcome.failure?.stack || outcome.failure?.message || outcome.failure)
        : res?.failureMessage ? String(res.failureMessage) : '';
      return { code: failed ? 1 : 0, stderr: errText.slice(-4000) };
    },
    async close() {},
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(SELF_PATH) && process.argv[2] === '--cupel-jest-worker') {
  startJestWorker(process.argv[3]);
}
