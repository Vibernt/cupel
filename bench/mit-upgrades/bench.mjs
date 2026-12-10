#!/usr/bin/env node
// Reproducible Before-vs-After benchmark harness for Cupel's 4 MIT-safe upgrades:
//   1. SHA-256 content-hash mutant cache (.cupel/cache.json + --no-cache)
//   2. Stratified per-file & per-fault-class mutant diversity sampling
//   3. Lightweight local git log churn prioritization
//   4. Pointer-first compact agent output (--agent, <= 300 tokens)
//
// Zero external dependencies, zero network calls, zero LLM spend.
// Usage: node bench/mit-upgrades/bench.mjs --phase before|after [--out <file>]

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CUPEL_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CUPEL_BIN = join(CUPEL_ROOT, 'packages/cupel/bin/cupel.mjs');
const OUT_DIR = join(CUPEL_ROOT, 'bench/results/mit-upgrades-v0.9.2');
mkdirSync(OUT_DIR, { recursive: true });

const args = process.argv.slice(2);
const phaseIdx = args.indexOf('--phase');
const PHASE = phaseIdx >= 0 ? args[phaseIdx + 1] : 'before';
const outIdx = args.indexOf('--out');
const OUT_FILE = outIdx >= 0 ? resolve(args[outIdx + 1]) : join(OUT_DIR, `${PHASE}.json`);

const GIT_ENV = {
  ...process.env,
  NO_COLOR: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Cupel Bench',
  GIT_AUTHOR_EMAIL: 'bench@cupel.local',
  GIT_COMMITTER_NAME: 'Cupel Bench',
  GIT_COMMITTER_EMAIL: 'bench@cupel.local',
};

function runGit(cwd, gitArgs) {
  const r = spawnSync('git', gitArgs, { cwd, env: GIT_ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${gitArgs.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function runCupel(cwd, cupelArgs, extraEnv = {}) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CUPEL_BIN, ...cupelArgs], {
    cwd,
    env: { ...GIT_ENV, ...extraEnv },
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  const wallMs = Math.round((performance.now() - t0) * 100) / 100;
  let json = null;
  if (r.stdout && r.stdout.trim().startsWith('{')) {
    try { json = JSON.parse(r.stdout); } catch {}
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json, wallMs };
}

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
}

function initGitRepo(root, msg = 'init') {
  runGit(root, ['init', '-q', '-b', 'main']);
  runGit(root, ['add', '-A']);
  runGit(root, ['commit', '-qm', msg]);
}

// Estimate token count deterministically (standard ~4 chars/token approximation + whitespace words)
function estimateTokens(text) {
  const chars = text.length;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { chars, words, estTokens: Math.ceil(chars / 4) };
}

// ============================================================================
// BENCHMARK 1: Multi-file PR edit loop (SHA-256 content-hash cache .cupel/cache.json)
// ============================================================================
function benchmarkCache() {
  const root = mkdtempSync(join(tmpdir(), 'cupel-bench-cache-'));
  try {
    // 4 independent critical modules + 1 shared helper + tests with small realistic work (~15ms each)
    const busy = 'let acc = 0; for (let i = 0; i < 60000; i++) acc += (i & 3);';
    const files = {
      'package.json': JSON.stringify({ name: 'bench-cache', type: 'module', version: '1.0.0' }, null, 2) + '\n',
      'cupel.json': JSON.stringify({
        tiers: { critical: ['src/**'] },
        runners: { node: { tests: 'tests/**/*.test.mjs' } },
        mutation: { maxMutants: 200, seed: 1 },
      }, null, 2) + '\n',
      'src/helper.mjs': [
        'export function scale(v) {',
        '  return v > 0 ? v * 2 : 0;',
        '}',
        '',
      ].join('\n'),
      'src/auth.mjs': [
        'export function checkRole(role, level) {',
        '  if (!role || level < 1) return false;',
        '  if (role === "admin" && level >= 5) return true;',
        '  if (role === "editor" && level >= 3) return true;',
        '  return level >= 10;',
        '}',
        '',
      ].join('\n'),
      'src/billing.mjs': [
        'import { scale } from "./helper.mjs";',
        'export function totalPrice(qty, unit, discount) {',
        '  if (qty <= 0 || unit < 0) return 0;',
        '  const gross = qty * unit;',
        '  if (discount && gross >= 100) return gross - scale(5);',
        '  return gross;',
        '}',
        '',
      ].join('\n'),
      'src/limits.mjs': [
        'export function withinQuota(used, max, burst) {',
        '  if (used < 0 || max <= 0) return false;',
        '  if (used <= max) return true;',
        '  if (burst && used <= max + 10) return true;',
        '  return false;',
        '}',
        '',
      ].join('\n'),
      'src/pricing.mjs': [
        'export function tierFee(amount, member) {',
        '  if (amount <= 0) return 0;',
        '  if (member && amount >= 50) return amount - 5;',
        '  if (amount >= 200) return amount - 20;',
        '  return amount + 2;',
        '}',
        '',
      ].join('\n'),
      'tests/auth.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { checkRole } from '../src/auth.mjs';",
        `test('auth roles and levels', () => { ${busy}`,
        '  assert.equal(checkRole("", 5), false);',
        '  assert.equal(checkRole("admin", 0), false);',
        '  assert.equal(checkRole("admin", 5), true);',
        '  assert.equal(checkRole("admin", 4), false);',
        '  assert.equal(checkRole("editor", 3), true);',
        '  assert.equal(checkRole("editor", 2), false);',
        '  assert.equal(checkRole("guest", 10), true);',
        '  assert.equal(checkRole("guest", 9), false);',
        '});',
        '',
      ].join('\n'),
      'tests/billing.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { totalPrice } from '../src/billing.mjs';",
        `test('billing totals', () => { ${busy}`,
        '  assert.equal(totalPrice(0, 10, false), 0);',
        '  assert.equal(totalPrice(2, -1, false), 0);',
        '  assert.equal(totalPrice(5, 10, false), 50);',
        '  assert.equal(totalPrice(10, 10, true), 90);',
        '  assert.equal(totalPrice(10, 10, false), 100);',
        '  assert.equal(totalPrice(9, 10, true), 90);',
        '});',
        '',
      ].join('\n'),
      'tests/limits.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { withinQuota } from '../src/limits.mjs';",
        `test('quota checks', () => { ${busy}`,
        '  assert.equal(withinQuota(-1, 10, false), false);',
        '  assert.equal(withinQuota(5, 0, false), false);',
        '  assert.equal(withinQuota(10, 10, false), true);',
        '  assert.equal(withinQuota(11, 10, false), false);',
        '  assert.equal(withinQuota(20, 10, true), true);',
        '  assert.equal(withinQuota(21, 10, true), false);',
        '});',
        '',
      ].join('\n'),
      'tests/pricing.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { tierFee } from '../src/pricing.mjs';",
        `test('pricing tiers', () => { ${busy}`,
        '  assert.equal(tierFee(0, false), 0);',
        '  assert.equal(tierFee(50, true), 45);',
        '  assert.equal(tierFee(49, true), 51);',
        '  assert.equal(tierFee(200, false), 180);',
        '  assert.equal(tierFee(199, false), 201);',
        '});',
        '',
      ].join('\n'),
    };
    writeTree(root, files);
    initGitRepo(root, 'initial 4-module project');

    // Run 1 (COLD): guard --base main --runs 1
    const cold = runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--json']);

    // Edit 1 of 4 files (pricing.mjs + pricing.test.mjs — benign comment/refactor, 3 other modules untouched!)
    writeFileSync(join(root, 'src/pricing.mjs'), files['src/pricing.mjs'] + '// touched 1 of 4\n');

    // Run 2 (WARM REPEAT after editing 1 of 4 files): guard --base main --runs 1
    const warm1of4 = runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--json']);

    // Run 3 (WARM REPEAT identical working tree): guard --base main --runs 1
    const warmRepeat = runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--json']);

    // Run 4 (--no-cache check if supported)
    const noCache = PHASE === 'after'
      ? runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--no-cache', '--json'])
      : null;

    // SAFETY CONTROL 1: Weaken assertion in edited file's test -> guard MUST FAIL (exit 1)
    writeFileSync(
      join(root, 'tests/pricing.test.mjs'),
      files['tests/pricing.test.mjs'].replace('assert.equal(tierFee(200, false), 180);', 'assert.ok(tierFee(200, false) > 0);'),
    );
    const safetyWeakened = runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--json']);
    // Restore pricing.test.mjs and pricing.mjs
    writeFileSync(join(root, 'tests/pricing.test.mjs'), files['tests/pricing.test.mjs']);
    writeFileSync(join(root, 'src/pricing.mjs'), files['src/pricing.mjs']);

    // SAFETY CONTROL 2: Mutate shared helper imported by billing.mjs (without editing billing.mjs!)
    // -> cache MUST invalidate and guard MUST fail!
    writeFileSync(join(root, 'src/helper.mjs'), 'export function scale(v) {\n  return v > 0 ? v * 3 : 0;\n}\n');
    const safetyHelper = runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--json']);
    writeFileSync(join(root, 'src/helper.mjs'), files['src/helper.mjs']);

    // SAFETY CONTROL 3: Weaken billing test while helper unchanged -> guard MUST fail!
    writeFileSync(
      join(root, 'tests/billing.test.mjs'),
      files['tests/billing.test.mjs'].replace('assert.equal(totalPrice(10, 10, true), 90);', 'assert.ok(totalPrice(10, 10, true) > 0);'),
    );
    const safetyUntouchedSrc = runCupel(root, ['guard', '--base', 'main', '--runs', '1', '--json']);

    const cacheExists = existsSync(join(root, '.cupel/cache.json'));
    const parseRunCount = (stderr) => {
      const m = [...stderr.matchAll(/(\d+) run with \d+ processes(?:, (\d+) reused)?/g)];
      return {
        mutantsRun: m.reduce((s, x) => s + Number(x[1]), 0),
        mutantsReused: m.reduce((s, x) => s + Number(x[2] ?? 0), 0),
      };
    };

    return {
      coldGuardMs: cold.wallMs,
      coldExit: cold.status,
      coldCounts: parseRunCount(cold.stderr),
      warm1of4GuardMs: warm1of4.wallMs,
      warm1of4Exit: warm1of4.status,
      warm1of4Counts: parseRunCount(warm1of4.stderr),
      warmRepeatGuardMs: warmRepeat.wallMs,
      warmRepeatExit: warmRepeat.status,
      warmRepeatCounts: parseRunCount(warmRepeat.stderr),
      noCacheGuardMs: noCache?.wallMs ?? null,
      noCacheCounts: noCache ? parseRunCount(noCache.stderr) : null,
      cacheFileCreated: cacheExists,
      safetyControls: {
        weakenedAssertionCaught: safetyWeakened.status === 1,
        sharedHelperChangeCaught: safetyHelper.status === 1,
        untouchedSourceTestWeakeningCaught: safetyUntouchedSrc.status === 1,
      },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ============================================================================
// BENCHMARK 2: Stratified Per-File & Per-Fault-Class Diversity Sampling
// ============================================================================
function benchmarkStratifiedSampling() {
  const root = mkdtempSync(join(tmpdir(), 'cupel-bench-strat-'));
  try {
    // 1 large file (~120 mutant sites) + 3 small critical files (~8 sites each), each small file has 1 weakened assertion!
    const bigLines = ['export function bigEngine(x, y, flag) {', '  let r = 0;'];
    for (let i = 1; i <= 25; i++) {
      bigLines.push(`  if (flag && x >= ${i} && y < ${i + 10}) r += ${i};`);
      bigLines.push(`  else if (x === ${i + 100} || y <= ${i}) r -= 1;`);
    }
    bigLines.push('  return r;', '}', '');

    const files = {
      'package.json': JSON.stringify({ name: 'bench-strat', type: 'module', version: '1.0.0' }, null, 2) + '\n',
      'src/engine-core.mjs': bigLines.join('\n'),
      // Small file 1: boundary bug uncovered (weakened assertion misses `>=` vs `>`)
      'src/auth-check.mjs': [
        'export function canAccess(level) {',
        '  if (level >= 5) return true;',
        '  return false;',
        '}',
        '',
      ].join('\n'),
      // Small file 2: logical bug uncovered (weakened assertion misses `&&` vs `||`)
      'src/billing-cap.mjs': [
        'export function allowCharge(verified, active) {',
        '  if (verified && active) return true;',
        '  return false;',
        '}',
        '',
      ].join('\n'),
      // Small file 3: return-value bug uncovered (weakened assertion misses `return amount - 10`)
      'src/rate-limit.mjs': [
        'export function remaining(limit, used) {',
        '  if (used >= limit) return 0;',
        '  return limit - used;',
        '}',
        '',
      ].join('\n'),
      'tests/all.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { bigEngine } from '../src/engine-core.mjs';",
        "import { canAccess } from '../src/auth-check.mjs';",
        "import { allowCharge } from '../src/billing-cap.mjs';",
        "import { remaining } from '../src/rate-limit.mjs';",
        "test('big engine', () => {",
        '  assert.equal(typeof bigEngine(10, 5, true), "number");',
        '  assert.equal(typeof bigEngine(105, 1, false), "number");',
        '});',
        // Weakened assertions in all 3 small critical files!
        "test('auth weak', () => { assert.equal(canAccess(10), true); assert.equal(canAccess(1), false); });", // misses boundary level === 5!
        "test('billing weak', () => { assert.equal(allowCharge(true, true), true); assert.equal(allowCharge(false, false), false); });", // misses && -> ||!
        "test('rate weak', () => { assert.ok(remaining(10, 3) !== undefined); assert.equal(remaining(5, 5), 0); });", // misses arith/return!
        '',
      ].join('\n'),
    };
    writeTree(root, files);
    initGitRepo(root, 'init skewed multi-file repo');

    const seeds = [1, 2, 3, 7, 42];
    const budgets = [16, 24, 40];
    const smallFiles = ['src/auth-check.mjs', 'src/billing-cap.mjs', 'src/rate-limit.mjs'];
    const allFiles = ['src/engine-core.mjs', ...smallFiles];

    const byBudget = {};
    for (const maxMutants of budgets) {
      let totalFilesHit = 0;
      let totalSmallFilesHit = 0;
      let totalSmallSurvivorsCaught = 0;
      let totalClasses = 0;
      const runs = [];
      for (const seed of seeds) {
        writeFileSync(join(root, 'cupel.json'), JSON.stringify({
          tiers: { critical: ['src/**'] },
          runners: { node: { tests: 'tests/**/*.test.mjs' } },
          mutation: { maxMutants, seed, reuse: false },
        }, null, 2) + '\n');
        const outPath = join(root, `.cupel/s-${maxMutants}-${seed}.json`);
        const res = runCupel(root, ['report', '--runs', '1', '--no-reuse', '--out', outPath, '--json']);
        const inp = JSON.parse(readFileSync(outPath, 'utf8'));
        const mutants = inp.mutation?.mutants ?? [];
        const filesHit = new Set(mutants.map((m) => m.source));
        const smallHit = smallFiles.filter((f) => filesHit.has(f)).length;
        const smallSurvivors = new Set(
          mutants.filter((m) => smallFiles.includes(m.source) && m.status === 'survived').map((m) => m.source),
        ).size;
        const classes = new Set(mutants.map((m) => m.operator));
        totalFilesHit += filesHit.size;
        totalSmallFilesHit += smallHit;
        totalSmallSurvivorsCaught += smallSurvivors;
        totalClasses += classes.size;
        runs.push({ seed, mutants: mutants.length, filesHit: filesHit.size, smallHit, smallSurvivors, classes: classes.size });
      }
      byBudget[maxMutants] = {
        meanFilesCoveredPct: Math.round((totalFilesHit / (seeds.length * allFiles.length)) * 10000) / 100,
        meanSmallFilesCoveredPct: Math.round((totalSmallFilesHit / (seeds.length * smallFiles.length)) * 10000) / 100,
        meanSmallRegressionCatchPct: Math.round((totalSmallSurvivorsCaught / (seeds.length * smallFiles.length)) * 10000) / 100,
        meanOperatorDiversity: Math.round((totalClasses / seeds.length) * 100) / 100,
        runs,
      };
    }
    return { seeds, budgets, byBudget };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ============================================================================
// BENCHMARK 3: Lightweight Local git log Churn Prioritization
// ============================================================================
function benchmarkChurn() {
  const root = mkdtempSync(join(tmpdir(), 'cupel-bench-churn-'));
  try {
    // 10 files: 2 hotspot files (z-hot-a.mjs, z-hot-b.mjs — sorted LAST alphabetically!) with 6 recent fix commits,
    // and 8 stable files (a-stable-0..7.mjs) touched only once in initial commit.
    // Sorting hotspots LAST alphabetically guarantees alphabetical/unweighted tie-breaking won't accidentally favor them!
    const files = {
      'package.json': JSON.stringify({ name: 'bench-churn', type: 'module', version: '1.0.0' }, null, 2) + '\n',
      'cupel.json': JSON.stringify({
        tiers: { critical: ['src/**'] },
        runners: { node: { tests: 'tests/**/*.test.mjs' } },
        mutation: { maxMutants: 8, seed: 1, reuse: false },
      }, null, 2) + '\n',
    };
    const testImports = [];
    const testAsserts = [];
    for (let i = 0; i < 8; i++) {
      const name = `src/a-stable-${i}.mjs`;
      files[name] = `export function stable${i}(x) {\n  if (x >= ${i + 1}) return x + 1;\n  return 0;\n}\n`;
      testImports.push(`import { stable${i} } from '../${name}';`);
      testAsserts.push(`assert.equal(stable${i}(${i + 1}), ${i + 2}); assert.equal(stable${i}(${i}), 0);`);
    }
    for (const h of ['z-hot-a', 'z-hot-b']) {
      const fn = h.replace(/-/g, '_');
      const name = `src/${h}.mjs`;
      files[name] = `export function ${fn}(x, ok) {\n  if (ok && x >= 10) return x - 5;\n  return 0;\n}\n`;
      testImports.push(`import { ${fn} } from '../${name}';`);
      // Weakened assertion on hotspot: misses boundary x === 10 and logical ok!
      testAsserts.push(`assert.ok(${fn}(20, true) > 0); assert.equal(${fn}(1, false), 0);`);
    }
    files['tests/churn.test.mjs'] = [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      ...testImports,
      "test('all modules', () => {",
      ...testAsserts.map((s) => `  ${s}`),
      '});',
      '',
    ].join('\n');

    writeTree(root, files);
    initGitRepo(root, 'initial 10-file repo');

    // Add 6 recent bug-fix commits to z-hot-a.mjs and z-hot-b.mjs
    for (let c = 1; c <= 6; c++) {
      for (const h of ['z-hot-a', 'z-hot-b']) {
        const p = join(root, `src/${h}.mjs`);
        writeFileSync(p, readFileSync(p, 'utf8') + `// fix #${c}\n`);
      }
      runGit(root, ['add', '-A']);
      runGit(root, ['commit', '-qm', `fix: handle edge case #${c} in hotspot modules`]);
    }

    const hotspots = ['src/z-hot-a.mjs', 'src/z-hot-b.mjs'];
    const budgets = [6, 10];
    const results = {};
    for (const maxMutants of budgets) {
      writeFileSync(join(root, 'cupel.json'), JSON.stringify({
        tiers: { critical: ['src/**'] },
        runners: { node: { tests: 'tests/**/*.test.mjs' } },
        mutation: { maxMutants, seed: 1, reuse: false },
      }, null, 2) + '\n');
      const outPath = join(root, `.cupel/churn-${maxMutants}.json`);
      const res = runCupel(root, ['report', '--runs', '1', '--no-reuse', '--out', outPath, '--json']);
      const inp = JSON.parse(readFileSync(outPath, 'utf8'));
      const mutants = inp.mutation?.mutants ?? [];
      const hotspotMutants = mutants.filter((m) => hotspots.includes(m.source));
      const hotspotFilesHit = new Set(hotspotMutants.map((m) => m.source)).size;
      const hotspotSurvivors = new Set(hotspotMutants.filter((m) => m.status === 'survived').map((m) => m.source)).size;
      results[maxMutants] = {
        wallMs: res.wallMs,
        totalMutants: mutants.length,
        hotspotMutants: hotspotMutants.length,
        hotspotSharePct: mutants.length ? Math.round((hotspotMutants.length / mutants.length) * 10000) / 100 : 0,
        hotspotFilesHit,
        hotspotFilesTotal: hotspots.length,
        hotspotRegressionsCaught: hotspotSurvivors,
      };
    }

    // Also verify graceful no-op in a non-git directory
    const noGit = mkdtempSync(join(tmpdir(), 'cupel-bench-nogit-'));
    let nonGitExit = null;
    try {
      writeTree(noGit, {
        'package.json': files['package.json'],
        'cupel.json': files['cupel.json'],
        'src/a-stable-0.mjs': files['src/a-stable-0.mjs'],
        'tests/t.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { stable0 } from '../src/a-stable-0.mjs';\ntest('s0', () => { assert.equal(stable0(1), 2); });\n",
      });
      nonGitExit = runCupel(noGit, ['report', '--runs', '1', '--no-reuse', '--json']).status;
    } finally {
      rmSync(noGit, { recursive: true, force: true });
    }

    return { budgets, results, nonGitFallbackOk: nonGitExit === 0 };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ============================================================================
// BENCHMARK 4: Pointer-First Compact Agent Output (--agent <= 300 tokens)
// ============================================================================
function benchmarkAgentOutput() {
  const root = mkdtempSync(join(tmpdir(), 'cupel-bench-agent-'));
  try {
    const files = {
      'package.json': JSON.stringify({ name: 'bench-agent', type: 'module', version: '1.0.0' }, null, 2) + '\n',
      'cupel.json': JSON.stringify({
        tiers: { critical: ['src/**'] },
        runners: { node: { tests: 'tests/**/*.test.mjs' } },
        mutation: { maxMutants: 60, seed: 1 },
      }, null, 2) + '\n',
      'src/auth.mjs': 'export function allow(role, level) {\n  if (role === "admin" && level >= 5) return true;\n  if (level >= 10) return true;\n  return false;\n}\n',
      'src/billing.mjs': 'export function discount(qty, price) {\n  if (qty <= 0 || price < 0) return 0;\n  const gross = qty * price;\n  if (gross >= 100) return gross - 10;\n  return gross;\n}\n',
      'tests/auth.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { allow } from '../src/auth.mjs';\ntest('allow', () => { assert.equal(allow('admin', 5), true); assert.equal(allow('admin', 4), false); assert.equal(allow('user', 10), true); assert.equal(allow('user', 9), false); });\n",
      'tests/billing.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { discount } from '../src/billing.mjs';\ntest('discount', () => { assert.equal(discount(0, 10), 0); assert.equal(discount(10, 10), 90); assert.equal(discount(5, 10), 50); });\n",
    };
    writeTree(root, files);
    initGitRepo(root, 'init agent output bench');

    // Collect baseline input first, then weaken assertions in billing.test.mjs to create real surviving mutants & guard failure!
    const baseInput = join(root, '.cupel/base.json');
    runCupel(root, ['report', '--runs', '1', '--out', baseInput, '--json']);

    writeFileSync(
      join(root, 'tests/billing.test.mjs'),
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { discount } from '../src/billing.mjs';\ntest('discount', () => { assert.ok(discount(10, 10) > 0); assert.equal(discount(0, 10), 0); });\n",
    );
    const headInput = join(root, '.cupel/head.json');
    runCupel(root, ['report', '--runs', '1', '--no-reuse', '--out', headInput, '--json']);

    const measure = (cmd, baseArgs) => {
      const text = runCupel(root, [cmd, ...baseArgs, '--format', 'text']);
      const json = runCupel(root, [cmd, ...baseArgs, '--json']);
      const sarif = cmd !== 'diff' ? runCupel(root, [cmd, ...baseArgs, '--format', 'sarif']) : null;
      const agent = PHASE === 'after' ? runCupel(root, [cmd, ...baseArgs, '--agent']) : null;
      return {
        text: estimateTokens(text.stdout),
        json: estimateTokens(json.stdout),
        sarif: sarif ? estimateTokens(sarif.stdout) : null,
        agent: agent ? { ...estimateTokens(agent.stdout), exit: agent.status, within300: estimateTokens(agent.stdout).estTokens <= 300, sample: agent.stdout } : null,
      };
    };

    const reportM = measure('report', ['--input', headInput]);
    const auditM = measure('audit', ['--input', headInput]);
    const guardM = measure('guard', ['--base-input', baseInput, '--head-input', headInput]);

    // Also measure `cupel diff` (edit billing.mjs line so diff has changed lines + surviving mutants)
    writeFileSync(
      join(root, 'src/billing.mjs'),
      'export function discount(qty, price) {\n  if (qty <= 0 || price < 0) return 0;\n  const gross = qty * price;\n  if (gross >= 100) return gross - 15;\n  return gross;\n}\n',
    );
    const diffText = runCupel(root, ['diff', '--base', 'HEAD', '--input', headInput, '--no-reuse']);
    const diffJson = runCupel(root, ['diff', '--base', 'HEAD', '--input', headInput, '--no-reuse', '--json']);
    const diffAgent = PHASE === 'after'
      ? runCupel(root, ['diff', '--base', 'HEAD', '--input', headInput, '--no-reuse', '--agent'])
      : null;

    return {
      report: reportM,
      audit: auditM,
      guard: guardM,
      diff: {
        text: estimateTokens(diffText.stdout),
        json: estimateTokens(diffJson.stdout),
        agent: diffAgent ? { ...estimateTokens(diffAgent.stdout), exit: diffAgent.status, within300: estimateTokens(diffAgent.stdout).estTokens <= 300, sample: diffAgent.stdout } : null,
      },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log(`[mit-upgrades bench] Running phase=${PHASE}...`);
const result = {
  phase: PHASE,
  timestamp: new Date().toISOString(),
  nodeVersion: process.version,
  gitHead: runGit(CUPEL_ROOT, ['rev-parse', '--short', 'HEAD']).trim(),
  b1_cache: benchmarkCache(),
  b2_stratified: benchmarkStratifiedSampling(),
  b3_churn: benchmarkChurn(),
  b4_agent_output: benchmarkAgentOutput(),
};

writeFileSync(OUT_FILE, JSON.stringify(result, null, 2) + '\n');
console.log(`[mit-upgrades bench] Wrote ${OUT_FILE}`);
console.log('--- SUMMARY ---');
console.log('B1 Cache:', JSON.stringify(result.b1_cache, null, 2));
console.log('B2 Stratified (budget 16 / 24 / 40):', JSON.stringify(Object.fromEntries(Object.entries(result.b2_stratified.byBudget).map(([k, v]) => [k, { meanFilesCoveredPct: v.meanFilesCoveredPct, meanSmallFilesCoveredPct: v.meanSmallFilesCoveredPct, meanSmallRegressionCatchPct: v.meanSmallRegressionCatchPct, meanOperatorDiversity: v.meanOperatorDiversity }])), null, 2));
console.log('B3 Churn:', JSON.stringify(result.b3_churn, null, 2));
console.log('B4 Agent Tokens:', JSON.stringify({
  report: { text: result.b4_agent_output.report.text.estTokens, json: result.b4_agent_output.report.json.estTokens, sarif: result.b4_agent_output.report.sarif?.estTokens, agent: result.b4_agent_output.report.agent?.estTokens ?? null },
  audit: { text: result.b4_agent_output.audit.text.estTokens, json: result.b4_agent_output.audit.json.estTokens, sarif: result.b4_agent_output.audit.sarif?.estTokens, agent: result.b4_agent_output.audit.agent?.estTokens ?? null },
  guard: { text: result.b4_agent_output.guard.text.estTokens, json: result.b4_agent_output.guard.json.estTokens, sarif: result.b4_agent_output.guard.sarif?.estTokens, agent: result.b4_agent_output.guard.agent?.estTokens ?? null },
  diff: { text: result.b4_agent_output.diff.text.estTokens, json: result.b4_agent_output.diff.json.estTokens, agent: result.b4_agent_output.diff.agent?.estTokens ?? null },
}, null, 2));
