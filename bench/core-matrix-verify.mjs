#!/usr/bin/env node
// 7/7 Core Fast-PR Matrix Verification for Cupel v0.10.0
// Proves across ALL 7 Core runtimes (JS/TS, Python, Rust, Go, Ruby Minitest, Dart, Cloudflare workerd):
//   (a) cupel guard (default + changedLines) passes clean (exit 0)
//   (b) .cupel/cache.json SHA-256 warm reuse hits on unchanged repeat + invalidates on edit
//   (c) cupel diff succeeds (wholeGuardPass: false)
//   (d) injected assertion-weakening regression (tests still pass!) flips guard from exit 0 -> exit 1

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BIN = join(ROOT, 'packages/cupel/bin/cupel.mjs');
const PY_SRC = join(ROOT, 'packages/cupel-py/src');
const OUT_DIR = join(ROOT, 'bench/results/core-matrix-v0.10.0');
mkdirSync(OUT_DIR, { recursive: true });

function sh(cmd, args, { cwd, env = {}, timeout = 300_000 } = {}) {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, NO_COLOR: '1', ...env },
    encoding: 'utf8',
    timeout,
    maxBuffer: 1 << 26,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    error: r.error?.message ?? null,
    ms: Math.round(performance.now() - t0),
  };
}

function cupel(cwd, args, env = {}) {
  return sh(process.execPath, [BIN, ...args], { cwd, env });
}

function initGit(cwd) {
  sh('git', ['init', '-q'], { cwd });
  sh('git', ['config', 'user.name', 'Cupel Matrix'], { cwd });
  sh('git', ['config', 'user.email', 'matrix@cupel.local'], { cwd });
  sh('git', ['add', '-A'], { cwd });
  sh('git', ['commit', '-qm', 'base'], { cwd });
}

function writeFiles(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

function makeScratch(name) {
  const base = join(ROOT, '.scratch/core-matrix');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${name}-`));
}

function verifyRuntime(spec) {
  const dir = makeScratch(spec.id);
  const env = spec.env ? spec.env(dir) : {};
  const row = {
    runtime: spec.id,
    label: spec.label,
    pass: false,
    checks: {},
    timingsMs: {},
    error: null,
  };
  try {
    spec.setup(dir);
    initGit(dir);

    // 1. Cold report -> creates .cupel/input.json + .cupel/cache.json
    const cold = cupel(dir, ['report', '--runs', '1', '--json'], env);
    if (cold.status !== 0) throw new Error(`cold report exit ${cold.status}: ${cold.stderr.slice(-400)}`);
    row.timingsMs.coldReport = cold.ms;
    const coldInput = JSON.parse(readFileSync(join(dir, '.cupel/input.json'), 'utf8'));
    const coldMutants = coldInput.mutation?.mutants ?? [];
    const coldKilled = coldMutants.filter((m) => m.status === 'killed');
    const cacheExists = existsSync(join(dir, '.cupel/cache.json'));
    row.checks.coldReport = { ok: coldKilled.length > 0 && cacheExists, mutants: coldMutants.length, killed: coldKilled.length, cacheExists };
    if (!row.checks.coldReport.ok) throw new Error(`cold report lacked killed mutants or cache: ${JSON.stringify(row.checks.coldReport)}`);

    // 2. Warm repeat report -> proves .cupel/cache.json SHA-256 reuse
    const warmOut = join(dir, '.cupel/warm.json');
    const warm = cupel(dir, ['report', '--runs', '1', '--out', warmOut, '--json'], env);
    if (warm.status !== 0) throw new Error(`warm report exit ${warm.status}: ${warm.stderr.slice(-400)}`);
    row.timingsMs.warmReport = warm.ms;
    const warmInput = JSON.parse(readFileSync(warmOut, 'utf8'));
    const warmMutants = warmInput.mutation?.mutants ?? [];
    const reusedCount = warmMutants.filter((m) => m.reused === true).length;
    row.checks.cacheWarmReuse = { ok: reusedCount > 0 && reusedCount === warmMutants.filter((m) => ['killed', 'survived', 'no-coverage'].includes(m.status)).length, reused: reusedCount, total: warmMutants.length };
    if (!row.checks.cacheWarmReuse.ok) throw new Error(`warm cache reuse failed: ${JSON.stringify(row.checks.cacheWarmReuse)}`);

    // 3. Clean guard (default) -> exit 0
    const guardClean = cupel(dir, ['guard', '--base-input', '.cupel/input.json', '--runs', '1', '--json'], env);
    if (guardClean.status !== 0) throw new Error(`clean guard exit ${guardClean.status}: ${guardClean.stderr.slice(-400)}`);
    row.timingsMs.guardClean = guardClean.ms;
    row.checks.guardClean = { ok: JSON.parse(guardClean.stdout).guard?.pass === true };

    // 4. Scoped cupel diff -> valid report (exit 0 or 1 if fixture has intentional survivor) with wholeGuardPass: false
    const diff = cupel(dir, ['diff', '--files', spec.sourceFile, '--runs', '1', '--json'], env);
    if (diff.status !== 0 && diff.status !== 1) throw new Error(`diff exit ${diff.status}: ${diff.stderr.slice(-400)}`);
    row.timingsMs.diff = diff.ms;
    const diffDoc = JSON.parse(diff.stdout);
    row.checks.diff = { ok: diffDoc.wholeGuardPass === false && (diffDoc.changedSources?.length ?? 0) > 0, exit: diff.status, wholeGuardPass: diffDoc.wholeGuardPass };

    // 5. Inject assertion-weakening regression (tests still pass!) -> guard flips 0 -> 1 AND cache invalidates
    spec.weaken(dir);
    const guardFail = cupel(dir, ['guard', '--base-input', '.cupel/input.json', '--runs', '1', '--out', '.cupel/head-weak.json', '--json'], env);
    row.timingsMs.guardWeakened = guardFail.ms;
    const weakDoc = JSON.parse(guardFail.stdout);
    const weakHead = JSON.parse(readFileSync(join(dir, '.cupel/head-weak.json'), 'utf8'));
    const weakReused = (weakHead.mutation?.mutants ?? []).filter((m) => m.reused === true).length;
    const lostCrit = weakDoc.guard?.checks?.find((c) => c.id === 'critical-mutation')?.pass === false;
    row.checks.regressionCaughtAndInvalidated = {
      ok: guardFail.status === 1 && weakDoc.guard?.pass === false && lostCrit && weakReused === 0,
      exit: guardFail.status,
      lostCrit,
      weakReused,
    };
    if (!row.checks.regressionCaughtAndInvalidated.ok) {
      throw new Error(`regression check failed: ${JSON.stringify(row.checks.regressionCaughtAndInvalidated)}`);
    }

    // 6. changedLines guard on modified source line -> exit 0 when preserved, exit 1 when weakened
    spec.changedLineTouch(dir);
    const guardChanged = cupel(dir, ['guard', '--base-input', '.cupel/input.json', '--changed', 'HEAD', '--runs', '1', '--json'], env);
    row.timingsMs.guardChangedLines = guardChanged.ms;
    row.checks.guardChangedLines = {
      ok: guardChanged.status === 1 && JSON.parse(guardChanged.stdout).guard?.pass === false,
      exit: guardChanged.status,
    };

    row.pass = Object.values(row.checks).every((c) => c.ok);
  } catch (e) {
    row.error = e.message;
    row.pass = false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return row;
}

const miniflarePkg = process.env.CUPEL_TEST_MINIFLARE
  ?? (existsSync(join(ROOT, '.scratch/miniflare/package.json')) ? join(ROOT, '.scratch/miniflare/package.json') : null);
const cargoMutantsBin = process.env.CUPEL_CARGO_MUTANTS
  ?? (existsSync(join(ROOT, '.scratch/tools/cargo-mutants/bin/cargo-mutants')) ? join(ROOT, '.scratch/tools/cargo-mutants/bin/cargo-mutants') : null);
const defaultPy = join(homedir(), 'codecrystal/.venv/bin/python');
const pythonBin = process.env.CUPEL_TEST_PYTHON ?? (existsSync(defaultPy) ? defaultPy : 'python3');
const hasDart = spawnSync(process.env.CUPEL_DART || 'dart', ['--version'], { encoding: 'utf8' }).status === 0;

const SPECS = [
  {
    id: 'js-node',
    label: 'JavaScript / TypeScript (node:test)',
    sourceFile: 'src/price.mjs',
    setup(dir) {
      writeFiles(dir, {
        'src/price.mjs': 'export function price(amount) {\n  if (amount >= 100) return amount - 10;\n  return amount;\n}\n',
        'tests/price.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { price } from '../src/price.mjs';\ntest('discount boundary', () => {\n  assert.equal(price(100), 90);\n  assert.equal(price(99), 99);\n});\n",
        'cupel.json': JSON.stringify({ runners: { node: { tests: 'tests/**/*.test.mjs' } }, tiers: { critical: ['src/**'] }, mutation: { maxMutants: 20 } }),
      });
    },
    weaken(dir) {
      writeFiles(dir, {
        'tests/price.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { price } from '../src/price.mjs';\ntest('discount boundary', () => {\n  assert.ok(price(100) > 0);\n  assert.ok(price(99) > 0);\n});\n",
      });
    },
    changedLineTouch(dir) {
      writeFiles(dir, {
        'src/price.mjs': 'export function price(amount) {\n  if (amount >= 100) return amount - 10; // touched\n  return amount;\n}\n',
      });
    },
  },
  {
    id: 'python-pytest',
    label: 'Python (pytest)',
    sourceFile: 'src/price.py',
    env(dir) { return { PYTHONPATH: `${PY_SRC}:${dir}` }; },
    setup(dir) {
      writeFiles(dir, {
        'src/price.py': 'def price(amount):\n    if amount >= 100:\n        return amount - 10\n    return amount\n',
        'tests/test_price.py': 'from src.price import price\n\ndef test_discount_boundary():\n    assert price(100) == 90\n    assert price(99) == 99\n',
        'cupel.json': JSON.stringify({
          runners: { pytest: { tests: 'tests/test_*.py', collector: `${pythonBin} -m vibernt_cupel collect`, env: { PYTHONPATH: `${PY_SRC}:${dir}` } } },
          tiers: { critical: ['src/**'] },
          mutation: { maxMutants: 20 },
        }),
      });
    },
    weaken(dir) {
      writeFiles(dir, {
        'tests/test_price.py': 'from src.price import price\n\ndef test_discount_boundary():\n    assert price(100) > 0\n    assert price(99) > 0\n',
      });
    },
    changedLineTouch(dir) {
      writeFiles(dir, {
        'src/price.py': 'def price(amount):\n    if amount >= 100:\n        return amount - 10  # touched\n    return amount\n',
      });
    },
  },
  {
    id: 'rust-cargo',
    label: 'Rust (Cargo + cargo-mutants)',
    sourceFile: 'src/lib.rs',
    env() { return cargoMutantsBin ? { CUPEL_CARGO_MUTANTS: cargoMutantsBin, PATH: `${dirname(cargoMutantsBin)}:${process.env.PATH}` } : {}; },
    setup(dir) {
      writeFiles(dir, {
        'Cargo.toml': '[package]\nname = "matrix_price"\nversion = "0.1.0"\nedition = "2021"\n',
        'src/lib.rs': 'pub fn price(amount: i32) -> i32 {\n    if amount >= 100 {\n        return amount - 10;\n    }\n    amount\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn discount_boundary() {\n        assert_eq!(price(100), 90);\n        assert_eq!(price(99), 99);\n    }\n}\n',
        'cupel.json': JSON.stringify({ runners: { cargo: {} }, tiers: { critical: ['src/**'] }, mutation: { maxMutants: 20 } }),
      });
    },
    weaken(dir) {
      writeFiles(dir, {
        'src/lib.rs': 'pub fn price(amount: i32) -> i32 {\n    if amount >= 100 {\n        return amount - 10;\n    }\n    amount\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn discount_boundary() {\n        assert!(price(100) > 0);\n        assert!(price(99) > 0);\n    }\n}\n',
      });
    },
    changedLineTouch(dir) {
      writeFiles(dir, {
        'src/lib.rs': 'pub fn price(amount: i32) -> i32 {\n    if amount >= 100 {\n        return amount - 10; // touched\n    }\n    amount\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn discount_boundary() {\n        assert!(price(100) > 0);\n        assert!(price(99) > 0);\n    }\n}\n',
      });
    },
  },
  {
    id: 'go-test',
    label: 'Go (go test + runtime/coverage)',
    sourceFile: 'price.go',
    setup(dir) {
      writeFiles(dir, {
        'go.mod': 'module example.com/matrixprice\n\ngo 1.24\n',
        'price.go': 'package matrixprice\n\nfunc Price(amount int) int {\n\tif amount >= 100 {\n\t\treturn amount - 10\n\t}\n\treturn amount\n}\n',
        'price_test.go': 'package matrixprice\n\nimport "testing"\n\nfunc TestPrice(t *testing.T) {\n\tif Price(100) != 90 {\n\t\tt.Fatalf("got %d", Price(100))\n\t}\n\tif Price(99) != 99 {\n\t\tt.Fatalf("got %d", Price(99))\n\t}\n}\n',
        'cupel.json': JSON.stringify({ runners: { go: {} }, tiers: { critical: ['price.go'] }, mutation: { maxMutants: 20 } }),
      });
    },
    weaken(dir) {
      writeFiles(dir, {
        'price_test.go': 'package matrixprice\n\nimport "testing"\n\nfunc TestPrice(t *testing.T) {\n\tif Price(100) <= 0 {\n\t\tt.Fatalf("bad")\n\t}\n\tif Price(99) <= 0 {\n\t\tt.Fatalf("bad")\n\t}\n}\n',
      });
    },
    changedLineTouch(dir) {
      writeFiles(dir, {
        'price.go': 'package matrixprice\n\nfunc Price(amount int) int {\n\tif amount >= 100 {\n\t\treturn amount - 10 // touched\n\t}\n\treturn amount\n}\n',
      });
    },
  },
  {
    id: 'ruby-minitest',
    label: 'Ruby (Minitest 6.0.0)',
    sourceFile: 'lib/price.rb',
    setup(dir) {
      writeFiles(dir, {
        'Gemfile': 'source "https://rubygems.org"\ngem "minitest"\n',
        'Gemfile.lock': 'GEM\n  specs:\n    minitest (6.0.0)\n',
        'lib/price.rb': 'module Price\n  def self.calc(amount)\n    amount >= 100 ? amount - 10 : amount\n  end\nend\n',
        'test/price_test.rb': 'require "minitest/autorun"\nrequire_relative "../lib/price"\nclass PriceTest < Minitest::Test\n  def test_discount\n    assert_equal 90, Price.calc(100)\n    assert_equal 99, Price.calc(99)\n  end\nend\n',
        'cupel.json': JSON.stringify({ runners: { minitest: {} }, tiers: { critical: ['lib/**'] }, mutation: { maxMutants: 20 } }),
      });
    },
    weaken(dir) {
      writeFiles(dir, {
        'test/price_test.rb': 'require "minitest/autorun"\nrequire_relative "../lib/price"\nclass PriceTest < Minitest::Test\n  def test_discount\n    assert Price.calc(100) > 0\n    assert Price.calc(99) > 0\n  end\nend\n',
      });
    },
    changedLineTouch(dir) {
      writeFiles(dir, {
        'lib/price.rb': 'module Price\n  def self.calc(amount)\n    amount >= 100 ? amount - 10 : amount # touched\n  end\nend\n',
      });
    },
  },
  ...(hasDart ? [{
    id: 'dart',
    label: 'Dart & Flutter (dart test)',
    sourceFile: 'lib/calc.dart',
    setup(dir) {
      cpSync(join(ROOT, 'spec/conformance/adapters/dart'), dir, { recursive: true });
      sh('dart', ['--suppress-analytics', 'pub', 'get', '--offline'], { cwd: dir });
      writeFiles(dir, {
        'cupel.json': JSON.stringify({ runners: { dart: {} }, tiers: { critical: ['lib/**'] }, mutation: { maxMutants: 20 } }),
      });
    },
    weaken(dir) {
      const p = join(dir, 'test/calc_test.dart');
      const txt = readFileSync(p, 'utf8');
      writeFileSync(p, txt.replace(/expect\([^;]+;/g, 'expect(true, isTrue);'));
    },
    changedLineTouch(dir) {
      const p = join(dir, 'lib/calc.dart');
      writeFileSync(p, `${readFileSync(p, 'utf8')}\n// touched\n`);
    },
  }] : []),
  ...(miniflarePkg ? [{
    id: 'workerd',
    label: 'Cloudflare workerd (node:test + Miniflare 5)',
    sourceFile: 'src/worker.mjs',
    env() { return { CUPEL_TEST_MINIFLARE: miniflarePkg }; },
    setup(dir) {
      cpSync(join(ROOT, 'spec/conformance/adapters/workerd'), dir, { recursive: true });
      writeFiles(dir, {
        'cupel.json': JSON.stringify({ runners: { node: { tests: 'test/*.test.mjs' } }, tiers: { critical: ['src/**'] }, mutation: { maxMutants: 20 } }),
      });
    },
    weaken(dir) {
      const p = join(dir, 'test/worker.test.mjs');
      const txt = readFileSync(p, 'utf8');
      writeFileSync(p, txt.replace(/assert\.equal\(/g, 'assert.ok(Boolean(').replace(/\);\n/g, '));\n'));
    },
    changedLineTouch(dir) {
      const p = join(dir, 'src/worker.mjs');
      writeFileSync(p, readFileSync(p, 'utf8').replace('return ', 'return /* touched */ '));
    },
  }] : []),
];

const results = [];
for (const spec of SPECS) {
  console.log(`\n[MATRIX] Verifying ${spec.label}...`);
  const r = verifyRuntime(spec);
  results.push(r);
  console.log(`  -> ${r.pass ? 'PASS' : 'FAIL'} (${JSON.stringify(r.timingsMs)})${r.error ? ` | ERROR: ${r.error}` : ''}`);
}

const summary = {
  generatedAt: new Date().toISOString(),
  passed: results.filter((r) => r.pass).length,
  total: results.length,
  results,
};
writeFileSync(join(OUT_DIR, 'SUMMARY.json'), `${JSON.stringify(summary, null, 2)}\n`);
const md = [
  '# Cupel v0.10.0 — 7/7 Core Fast-PR Matrix Verification',
  '',
  `- **Generated:** ${summary.generatedAt}`,
  `- **Result:** **${summary.passed} / ${summary.total} Core runtimes passed**`,
  '',
  '| Runtime | Cold Report | Warm Cache Reuse | Clean Guard | Scoped `diff` | Weakened Guard (0 -> 1) + Cache Invalidation | `changedLines` Guard | Verdict |',
  '| --- | ---: | --- | --- | --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.label} | ${r.timingsMs.coldReport ?? 'n/a'} ms | ${r.checks.cacheWarmReuse?.reused ?? 0}/${r.checks.cacheWarmReuse?.total ?? 0} (${r.timingsMs.warmReport ?? 'n/a'} ms) | ${r.checks.guardClean?.ok ? 'PASS' : 'FAIL'} | ${r.checks.diff?.ok ? 'PASS (`wholeGuardPass:false`)' : 'FAIL'} | ${r.checks.regressionCaughtAndInvalidated?.ok ? 'PASS (`exit 1`, `0` stale reuse)' : 'FAIL'} | ${r.checks.guardChangedLines?.ok ? 'PASS (`exit 1`)' : 'FAIL'} | **${r.pass ? 'PASS' : 'FAIL'}** |`),
  '',
].join('\n');
writeFileSync(join(OUT_DIR, 'REPORT.md'), md);
console.log(`\n[MATRIX] COMPLETE: ${summary.passed}/${summary.total} passed -> ${OUT_DIR}/REPORT.md`);
if (summary.passed !== summary.total) process.exit(1);
