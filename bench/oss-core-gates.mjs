#!/usr/bin/env node
// Real-repository OSS acceptance gates for graduating Rust, Go, Ruby (Minitest), and Cloudflare workerd to Core (v0.10.0).
// Runs locally against pinned public upstream commits (or reproducible Miniflare 5 Worker) and records
// cold report, warm .cupel/cache.json reuse, scoped `cupel diff`, clean `cupel guard`, and injected
// assertion-weakening regression catch (exit 0 -> exit 1) with exact commit SHAs and counts.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BIN = join(ROOT, 'packages/cupel/bin/cupel.mjs');
const OUT_DIR = join(ROOT, 'bench/results/oss-core-gates-v0.10.0');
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

function cloneShallow(url, dir) {
  const r = sh('git', ['clone', '--depth', '1', url, dir], { timeout: 120_000 });
  if (r.status !== 0) throw new Error(`git clone ${url} failed: ${r.stderr}`);
  return sh('git', ['rev-parse', 'HEAD'], { cwd: dir }).stdout.trim();
}

function runGate(gate) {
  const base = join(ROOT, '.scratch/oss-core-gates');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, `${gate.id}-`));
  const row = {
    id: gate.id,
    runtime: gate.runtime,
    repo: gate.repo,
    url: gate.url,
    commit: null,
    pass: false,
    metrics: {},
    error: null,
  };
  try {
    row.commit = gate.prepare(dir);
    const env = gate.env ? gate.env(dir) : {};

    // 1. Cold report
    const cold = cupel(dir, ['report', '--runs', '1', '--json'], env);
    if (cold.status !== 0) throw new Error(`cold report exit ${cold.status}: ${cold.stderr.slice(-500)}`);
    const coldRep = JSON.parse(cold.stdout);
    const coldInput = JSON.parse(readFileSync(join(dir, '.cupel/input.json'), 'utf8'));
    const muts = coldInput.mutation?.mutants ?? [];
    const killed = muts.filter((m) => m.status === 'killed');
    if (killed.length === 0) throw new Error(`0 killed mutants in cold report (${JSON.stringify(coldRep.suite?.mutation)})`);

    // 2. Warm repeat report -> verify .cupel/cache.json SHA-256 reuse
    const warmOut = join(dir, '.cupel/warm.json');
    const warm = cupel(dir, ['report', '--runs', '1', '--out', warmOut, '--json'], env);
    if (warm.status !== 0) throw new Error(`warm report exit ${warm.status}: ${warm.stderr.slice(-500)}`);
    const warmInput = JSON.parse(readFileSync(warmOut, 'utf8'));
    const warmMuts = warmInput.mutation?.mutants ?? [];
    const reused = warmMuts.filter((m) => m.reused === true).length;

    // 3. Clean guard -> exit 0
    const cleanGuard = cupel(dir, ['guard', '--base-input', '.cupel/input.json', '--runs', '1', '--json'], env);
    if (cleanGuard.status !== 0) throw new Error(`clean guard exit ${cleanGuard.status}: ${cleanGuard.stderr.slice(-500)}`);

    // 4. Scoped cupel diff -> valid report (exit 0 or 1 on upstream surviving faults) with wholeGuardPass: false
    const diff = cupel(dir, ['diff', '--files', gate.diffFile, '--runs', '1', '--json'], env);
    if (diff.status !== 0 && diff.status !== 1) throw new Error(`diff exit ${diff.status}: ${diff.stderr.slice(-500)}`);
    const diffDoc = JSON.parse(diff.stdout);

    // 5. Injected regression (tests still pass, protection weakened) -> guard flips exit 0 -> 1
    gate.injectWeakening(dir, killed);
    const weakGuard = cupel(dir, ['guard', '--base-input', '.cupel/input.json', '--runs', '1', '--json'], env);
    const weakDoc = weakGuard.stdout.trim().startsWith('{') ? JSON.parse(weakGuard.stdout) : null;

    row.metrics = {
      tests: coldRep.suite?.tests ?? 0,
      coveragePct: coldRep.suite?.coverage?.pct ?? null,
      mutantsTotal: muts.length,
      killed: killed.length,
      timeouts: muts.filter((m) => m.status === 'timeout').length,
      survived: muts.filter((m) => m.status === 'survived').length,
      strictKillRate: coldRep.suite?.mutation?.strictKillRate ?? null,
      coldMs: cold.ms,
      warmMs: warm.ms,
      cacheReused: reused,
      cleanGuardExit: cleanGuard.status,
      diffExit: diff.status,
      diffWholeGuardPass: diffDoc.wholeGuardPass,
      weakenedGuardExit: weakGuard.status,
      weakenedGuardPass: weakDoc?.guard?.pass ?? null,
    };

    row.pass = (
      killed.length > 0 &&
      reused > 0 &&
      cleanGuard.status === 0 &&
      (diff.status === 0 || diff.status === 1) &&
      diffDoc.wholeGuardPass === false &&
      weakGuard.status === 1 &&
      weakDoc?.guard?.pass === false
    );
    if (!row.pass) throw new Error(`gate invariant failed: ${JSON.stringify(row.metrics)}`);
  } catch (e) {
    row.error = e.message;
    row.pass = false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return row;
}

const cargoMutants = process.env.CUPEL_CARGO_MUTANTS
  ?? (existsSync(join(ROOT, '.scratch/tools/cargo-mutants/bin/cargo-mutants'))
    ? join(ROOT, '.scratch/tools/cargo-mutants/bin/cargo-mutants')
    : null);
const miniflarePkg = process.env.CUPEL_TEST_MINIFLARE
  ?? (existsSync(join(ROOT, '.scratch/miniflare/package.json'))
    ? join(ROOT, '.scratch/miniflare/package.json')
    : null);

const GATES = [
  {
    id: 'go-pretty',
    runtime: 'Go',
    repo: 'tidwall/pretty',
    url: 'https://github.com/tidwall/pretty.git',
    diffFile: 'pretty.go',
    prepare(dir) {
      const sha = cloneShallow('https://github.com/tidwall/pretty.git', dir);
      const dl = sh('go', ['mod', 'download'], { cwd: dir });
      if (dl.status !== 0) throw new Error(`go mod download failed: ${dl.stderr}`);
      writeFileSync(join(dir, 'cupel.json'), JSON.stringify({
        runners: { go: {} },
        tiers: { critical: ['pretty.go'] },
        mutation: { maxMutants: 8, maxSeconds: 90 },
      }));
      return sha;
    },
    injectWeakening(dir) {
      const p = join(dir, 'pretty_test.go');
      const txt = readFileSync(p, 'utf8');
      writeFileSync(p, txt.replace(/t\.Fatal\(/g, 't.Log(').replace(/t\.Fatalf\(/g, 't.Logf(').replace(/t\.Error\(/g, 't.Log(').replace(/t\.Errorf\(/g, 't.Logf('));
    },
  },
  {
    id: 'ruby-connection-pool',
    runtime: 'Ruby (Minitest)',
    repo: 'mperham/connection_pool',
    url: 'https://github.com/mperham/connection_pool.git',
    diffFile: 'lib/connection_pool/timed_stack.rb',
    env(dir) { return { BUNDLE_PATH: join(dir, 'vendor/bundle') }; },
    prepare(dir) {
      const sha = cloneShallow('https://github.com/mperham/connection_pool.git', dir);
      const bi = sh('bundle', ['install', '--quiet'], { cwd: dir, env: { BUNDLE_PATH: join(dir, 'vendor/bundle') } });
      if (bi.status !== 0) throw new Error(`bundle install failed: ${bi.stderr || bi.stdout}`);
      writeFileSync(join(dir, 'cupel.json'), JSON.stringify({
        runners: { minitest: { tests: 'test/test_connection_pool_timed_stack.rb' } },
        tiers: { critical: ['lib/connection_pool/timed_stack.rb'] },
        mutation: { maxMutants: 8, maxSeconds: 90 },
      }));
      return sha;
    },
    injectWeakening(dir) {
      const p = join(dir, 'test/test_connection_pool_timed_stack.rb');
      const txt = readFileSync(p, 'utf8');
      writeFileSync(p, txt.replace(/assert_equal\b[^\n]+/g, 'assert true').replace(/assert_raises\b[^\n]+/g, 'assert true'));
    },
  },
  {
    id: 'rust-hex',
    runtime: 'Rust (Cargo switched build)',
    repo: 'KokaKiwi/rust-hex',
    url: 'https://github.com/KokaKiwi/rust-hex.git',
    diffFile: 'src/lib.rs',
    env() { return cargoMutants ? { CUPEL_CARGO_MUTANTS: cargoMutants, PATH: `${dirname(cargoMutants)}:${process.env.PATH}` } : {}; },
    prepare(dir) {
      const sha = cloneShallow('https://github.com/KokaKiwi/rust-hex.git', dir);
      const cf = sh('cargo', ['fetch'], { cwd: dir });
      if (cf.status !== 0) throw new Error(`cargo fetch failed: ${cf.stderr}`);
      writeFileSync(join(dir, 'cupel.json'), JSON.stringify({
        runners: { cargo: { mutants: { backend: 'cupel' } } },
        tiers: { critical: ['src/lib.rs'] },
        mutation: { maxMutants: 8, maxSeconds: 90 },
      }));
      return sha;
    },
    injectWeakening(dir) {
      const p = join(dir, 'src/lib.rs');
      const txt = readFileSync(p, 'utf8');
      writeFileSync(p, txt.replace(/assert_eq!\(([^;]+)\);/g, 'assert!(true); /* weakened */'));
    },
  },
  ...(miniflarePkg ? [{
    id: 'workerd-edge-auth',
    runtime: 'Cloudflare workerd (node:test + Miniflare 5)',
    repo: 'reproducible-edge-worker-gate',
    url: 'reproducible multi-module Worker (node:test + Miniflare 5)',
    diffFile: 'src/auth.mjs',
    env() { return { CUPEL_TEST_MINIFLARE: miniflarePkg }; },
    prepare(dir) {
      mkdirSync(join(dir, 'src'), { recursive: true });
      mkdirSync(join(dir, 'test'), { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'edge-worker-gate', type: 'module', private: true }));
      writeFileSync(join(dir, 'src/auth.mjs'), [
        'export function authorize(header, minTier) {',
        '  if (!header || !header.startsWith("Bearer ")) return { ok: false, status: 401 };',
        '  const parts = header.slice(7).split(":");',
        '  const tier = Number(parts[1] ?? 0);',
        '  if (parts[0] !== "valid" || tier < minTier) return { ok: false, status: 403 };',
        '  return { ok: true, status: 200, tier };',
        '}',
        '',
      ].join('\n'));
      writeFileSync(join(dir, 'src/worker.mjs'), [
        'import { authorize } from "./auth.mjs";',
        'export default {',
        '  async fetch(request) {',
        '    const url = new URL(request.url);',
        '    const minTier = url.pathname.startsWith("/admin") ? 2 : 1;',
        '    const res = authorize(request.headers.get("authorization"), minTier);',
        '    return new Response(JSON.stringify(res), { status: res.status, headers: { "content-type": "application/json" } });',
        '  },',
        '};',
        '',
      ].join('\n'));
      writeFileSync(join(dir, 'test/worker.test.mjs'), [
        "import assert from 'node:assert/strict';",
        "import { readFileSync } from 'node:fs';",
        "import { createRequire } from 'node:module';",
        "import { test } from 'node:test';",
        "const { Miniflare } = createRequire(process.env.CUPEL_TEST_MINIFLARE)('miniflare');",
        "async function start(t) {",
        "  const workerSrc = readFileSync(new URL('../src/worker.mjs', import.meta.url), 'utf8');",
        "  const authSrc = readFileSync(new URL('../src/auth.mjs', import.meta.url), 'utf8');",
        "  const mf = new Miniflare({",
        "    cf: false, telemetry: { enabled: false }, enableDevRegistry: false,",
        "    workers: [{ config: { name: 'edge', compatibilityDate: '2026-10-01', manifest: {",
        "      mainModule: 'src/worker.mjs',",
        "      modules: {",
        "        'src/worker.mjs': { type: 'esm', contents: workerSrc },",
        "        'src/auth.mjs': { type: 'esm', contents: authSrc },",
        "      },",
        "    } } }],",
        "  });",
        "  await mf.ready;",
        "  t.after(() => mf.dispose());",
        "  return mf;",
        "}",
        "test('rejects missing bearer token with 401', async (t) => {",
        "  const mf = await start(t);",
        "  const r = await mf.dispatchFetch('http://example.com/api');",
        "  assert.equal(r.status, 401);",
        "});",
        "test('enforces admin tier boundary 403 vs 200', async (t) => {",
        "  const mf = await start(t);",
        "  const denied = await mf.dispatchFetch('http://example.com/admin', { headers: { authorization: 'Bearer valid:1' } });",
        "  assert.equal(denied.status, 403);",
        "  const ok = await mf.dispatchFetch('http://example.com/admin', { headers: { authorization: 'Bearer valid:2' } });",
        "  assert.equal(ok.status, 200);",
        "});",
        '',
      ].join('\n'));
      writeFileSync(join(dir, 'cupel.json'), JSON.stringify({
        runners: { node: { tests: 'test/*.test.mjs' } },
        tiers: { critical: ['src/auth.mjs'] },
        mutation: { maxMutants: 8, maxSeconds: 90 },
      }));
      sh('git', ['init', '-q'], { cwd: dir });
      sh('git', ['config', 'user.name', 'Cupel Gate'], { cwd: dir });
      sh('git', ['config', 'user.email', 'gate@cupel.local'], { cwd: dir });
      sh('git', ['add', '-A'], { cwd: dir });
      sh('git', ['commit', '-qm', 'base'], { cwd: dir });
      return sh('git', ['rev-parse', 'HEAD'], { cwd: dir }).stdout.trim();
    },
    injectWeakening(dir) {
      const p = join(dir, 'test/worker.test.mjs');
      const txt = readFileSync(p, 'utf8');
      writeFileSync(p, txt.replace(/assert\.equal\(r\.status, 401\);/, 'assert.ok(r.status >= 200);').replace(/assert\.equal\(denied\.status, 403\);/, 'assert.ok(denied.status >= 200);').replace(/assert\.equal\(ok\.status, 200\);/, 'assert.ok(ok.status >= 200);'));
    },
  }] : []),
];

const results = [];
for (const gate of GATES) {
  console.log(`\n[OSS-GATE] Running ${gate.runtime} :: ${gate.repo}...`);
  const r = runGate(gate);
  results.push(r);
  console.log(`  -> ${r.pass ? 'PASS' : 'FAIL'} (${r.commit?.slice(0, 10) ?? 'n/a'}) ${JSON.stringify(r.metrics)}${r.error ? ` | ERROR: ${r.error}` : ''}`);
}

const summary = {
  generatedAt: new Date().toISOString(),
  passed: results.filter((r) => r.pass).length,
  total: results.length,
  results,
};
writeFileSync(join(OUT_DIR, 'SUMMARY.json'), `${JSON.stringify(summary, null, 2)}\n`);
const md = [
  '# Cupel v0.10.0 — Real-Repository OSS Core Acceptance Gates',
  '',
  `- **Generated:** ${summary.generatedAt}`,
  `- **Result:** **${summary.passed} / ${summary.total} gates passed**`,
  '',
  '| Runtime | Repository | Commit | Tests | Killed / Total | Cold -> Warm (Reused) | Clean Guard | `diff` | Weakened Guard | Verdict |',
  '| --- | --- | --- | ---: | --- | --- | --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.runtime} | \`${r.repo}\` | \`${r.commit?.slice(0, 10) ?? 'n/a'}\` | ${r.metrics.tests ?? 'n/a'} | ${r.metrics.killed ?? 0} / ${r.metrics.mutantsTotal ?? 0} (${r.metrics.strictKillRate ?? 'n/a'}%) | ${r.metrics.coldMs ?? 'n/a'}ms -> ${r.metrics.warmMs ?? 'n/a'}ms (${r.metrics.cacheReused ?? 0}) | exit ${r.metrics.cleanGuardExit ?? 'n/a'} | exit ${r.metrics.diffExit ?? 'n/a'} (\`wholeGuardPass:${r.metrics.diffWholeGuardPass}\`) | exit ${r.metrics.weakenedGuardExit ?? 'n/a'} | **${r.pass ? 'PASS' : 'FAIL'}** |`),
  '',
].join('\n');
writeFileSync(join(OUT_DIR, 'REPORT.md'), md);
console.log(`\n[OSS-GATE] COMPLETE: ${summary.passed}/${summary.total} passed -> ${OUT_DIR}/REPORT.md`);
if (summary.passed !== summary.total) process.exit(1);
