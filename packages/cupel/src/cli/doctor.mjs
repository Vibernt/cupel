// `cupel doctor`: fast (<1s), offline preflight check of project config, runtimes, and collectors.
// Read-only: never writes files, never runs project tests, never touches the network.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveConfig } from '../engine/config.mjs';
import { run } from '../engine/index.mjs';
import { defaultNodeTestGlobs, resolveTestFiles } from '../collect/node/index.mjs';
import { resolveVitest } from '../collect/vitest/index.mjs';
import { resolveJest } from '../collect/jest/process.mjs';
import { llvmCandidateDirs } from '../collect/cargo/index.mjs';
import { EXIT_FAILED, EXIT_OK, usage } from './errors.mjs';
import { gitRoot } from './git.mjs';
import { painter } from './human.mjs';
import { detectRunners, detectedConfig, workspaceDirs } from './runner-discovery.mjs';
import { detectTypecheckers } from '../mutate/typecheck-filter.mjs';

const PY_SRC = fileURLToPath(new URL('../../../cupel-py/src/', import.meta.url));
const CUPEL_VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const RELEASES_URL = 'https://github.com/Vibernt/cupel/releases';
const NPM_LATEST_URL = 'https://registry.npmjs.org/@vibernt/cupel/latest';
const STUB_INPUT = Object.freeze({
  spec: 'cupel-spec/1', kind: 'input', runtime: { name: 'stub', version: '0' },
  sources: {}, tests: [], coverage: { granularity: 'test' },
});

function compareSemver(a, b) {
  const pa = String(a).split('-')[0].split('.').map(Number);
  const pb = String(b).split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function checkUpdates(env) {
  const ci = env?.CI;
  if (ci && ci !== '0' && ci !== 'false') {
    return { id: 'updates', status: 'warn', message: 'skipped in CI (--check-updates is for interactive human checks only)' };
  }
  try {
    const res = await fetch(NPM_LATEST_URL, { signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' } }); // cupel-allow-network
    if (res.status === 404) {
      return { id: 'updates', status: 'ok', message: `Cupel v${CUPEL_VERSION} (not yet published on npm; see ${RELEASES_URL})` };
    }
    if (!res.ok) {
      return { id: 'updates', status: 'warn', message: `could not check npm registry (HTTP ${res.status}); see ${RELEASES_URL}` };
    }
    const data = await res.json();
    const latest = typeof data?.version === 'string' ? data.version : null;
    if (!latest) {
      return { id: 'updates', status: 'warn', message: `npm registry returned no version field; see ${RELEASES_URL}` };
    }
    if (compareSemver(latest, CUPEL_VERSION) > 0) {
      return { id: 'updates', status: 'warn', message: `update available: v${CUPEL_VERSION} -> v${latest} (${RELEASES_URL})`, remedy: `Upgrade with \`npm i -g @vibernt/cupel@${latest}\` or see ${RELEASES_URL}` };
    }
    return { id: 'updates', status: 'ok', message: `Cupel v${CUPEL_VERSION} is up to date (latest: v${latest}; ${RELEASES_URL})` };
  } catch (e) {
    return { id: 'updates', status: 'warn', message: `offline or registry unreachable (${e?.name === 'TimeoutError' ? 'timeout' : (e?.message ?? 'network error')}); see ${RELEASES_URL}` };
  }
}

function probe(cmd, args, { cwd, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 5000 });
  return { ok: !r.error && r.status === 0, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim(), error: r.error?.message };
}

function hasRootPythonProject(root) {
  try {
    return readdirSync(root).some((name) =>
      name === 'pyproject.toml'
      || name === 'pytest.ini'
      || name === 'setup.cfg'
      || name === 'setup.py'
      || name === 'tox.ini'
      || /^requirements(?:[-_.].+)?\.txt$/i.test(name),
    );
  } catch {
    return false;
  }
}

function checkNodeRunner(root, cfg, autoDetected) {
  const glob = cfg.runners?.node?.tests ?? (autoDetected ? detectedConfig(root, 'node').tests : undefined) ?? defaultNodeTestGlobs(root);
  const globLabel = Array.isArray(glob) ? glob.join(', ') : glob;
  const files = resolveTestFiles(root, null, glob);
  if (!files.length) {
    return { id: 'runner:node', status: 'fail', message: `node:test matched 0 files for "${globLabel}"`, remedy: 'Set runners.node.tests in cupel.json to your test file glob.' };
  }
  return { id: 'runner:node', status: 'ok', message: `node:test ready (${files.length} test file${files.length === 1 ? '' : 's'} matched for "${globLabel}")` };
}

function checkVitestRunner(root) {
  try {
    const v = resolveVitest(root);
    return { id: 'runner:vitest', status: 'ok', message: `Vitest ${v.version} resolved` };
  } catch (e) {
    for (const dir of workspaceDirs(root)) {
      try {
        const v = resolveVitest(dir);
        return { id: 'runner:vitest', status: 'ok', message: `Vitest ${v.version} resolved (workspace)` };
      } catch {
        // try next workspace
      }
    }
    return { id: 'runner:vitest', status: 'fail', message: e.message, remedy: 'Install Vitest 3, 4 or 5 in the project dependencies.' };
  }
}

function checkJestRunner(root) {
  try {
    const j = resolveJest(root);
    const note = j.version === '30.2.0' ? '' : ' (verified support target is 30.2.0)';
    return { id: 'runner:jest', status: j.version === '30.2.0' ? 'ok' : 'warn', message: `Jest ${j.version} resolved${note}` };
  } catch (e) {
    for (const dir of workspaceDirs(root)) {
      try {
        const j = resolveJest(dir);
        const note = j.version === '30.2.0' ? '' : ' (verified support target is 30.2.0)';
        return { id: 'runner:jest', status: j.version === '30.2.0' ? 'ok' : 'warn', message: `Jest ${j.version} resolved (workspace)${note}` };
      } catch {
        // try next workspace
      }
    }
    return { id: 'runner:jest', status: 'fail', message: e.message, remedy: 'Install Jest 30.2.0 with jest-environment-node in the project dependencies.' };
  }
}

function checkPytestRunner(root, env, { optional = false } = {}) {
  const pyEnv = { ...env, PYTHONPATH: [PY_SRC, env.PYTHONPATH].filter(Boolean).join(delimiter), PYTHONDONTWRITEBYTECODE: '1' };
  const failStatus = optional ? 'warn' : 'fail';
  const wrapMsg = (msg) => (optional ? `optional pytest skipped (no root pyproject.toml/pytest.ini/requirements*.txt; ${msg})` : msg);
  const ver = probe('python3', ['-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")'], { cwd: root, env: pyEnv });
  if (!ver.ok) return { id: 'runner:pytest', status: failStatus, message: wrapMsg('python3 not found on PATH'), remedy: 'Install Python 3.12+ and make python3 available on PATH.' };
  const [maj, min] = ver.stdout.split('.').map(Number);
  if (maj < 3 || (maj === 3 && min < 12)) {
    return { id: 'runner:pytest', status: failStatus, message: wrapMsg(`Python ${ver.stdout} is below 3.12 (sys.monitoring required)`), remedy: 'Use Python 3.12 or newer.' };
  }
  const mods = probe('python3', ['-c', 'import vibernt_cupel, pytest; print(pytest.__version__)'], { cwd: root, env: pyEnv });
  if (!mods.ok) {
    const detail = mods.stderr.split('\n').at(-1) || mods.error || 'import failed';
    return { id: 'runner:pytest', status: failStatus, message: wrapMsg(`Python ${ver.stdout}: ${detail}`), remedy: 'Install pytest and the vibernt-cupel Python collector wheel into the active environment.' };
  }
  return { id: 'runner:pytest', status: 'ok', message: `Python ${ver.stdout} + pytest ${mods.stdout} + vibernt_cupel ready` };
}

function checkCargoRunner(root, env) {
  const rustc = probe('rustc', ['-vV'], { cwd: root, env });
  if (!rustc.ok) return { id: 'runner:cargo', status: 'fail', message: 'rustc not found on PATH', remedy: 'Install Rust via rustup.' };
  const version = /^release: (.+)$/m.exec(rustc.stdout)?.[1] ?? 'unknown';
  const host = /^host: (.+)$/m.exec(rustc.stdout)?.[1] ?? '';
  const sysroot = probe('rustc', ['--print', 'sysroot'], { cwd: root, env }).stdout;
  const major = /^LLVM version: (\d+)/m.exec(rustc.stdout)?.[1] ?? '';
  const binDir = host && sysroot ? join(sysroot, 'lib', 'rustlib', host, 'bin') : '';
  const exe = process.platform === 'win32' ? '.exe' : '';
  const hasLlvm = llvmCandidateDirs(binDir, env, rustc.stdout).some((dir) => {
    const cov = join(dir, `llvm-cov${exe}`);
    if (!existsSync(cov)) return false;
    const ver = probe(cov, ['--version'], { cwd: root, env });
    return ver.ok && (!major || new RegExp(`\\bversion ${major}(?:\\.|\\b)`).test(ver.stdout));
  });
  const hasMutants = Boolean(env.CUPEL_CARGO_MUTANTS && existsSync(env.CUPEL_CARGO_MUTANTS)) || probe('cargo', ['mutants', '--version'], { cwd: root, env }).ok;
  if (!hasLlvm) return { id: 'runner:cargo', status: 'fail', message: `Rust ${version}: llvm-cov / llvm-tools-preview missing`, remedy: 'Run: rustup component add llvm-tools-preview' };
  if (!hasMutants) return { id: 'runner:cargo', status: 'warn', message: `Rust ${version} coverage ready; cargo-mutants not found (needed for fault testing)`, remedy: 'Install cargo-mutants or set CUPEL_CARGO_MUTANTS.' };
  return { id: 'runner:cargo', status: 'ok', message: `Rust ${version} + llvm-tools + cargo-mutants ready` };
}

function checkGoRunner(root, env) {
  const g = probe('go', ['version'], { cwd: root, env });
  if (!g.ok) return { id: 'runner:go', status: 'fail', message: 'go not found on PATH', remedy: 'Install Go and add it to PATH.' };
  if (process.platform === 'win32') return { id: 'runner:go', status: 'warn', message: `${g.stdout}: Go fault testing is POSIX-only (refuses on Windows)` };
  return { id: 'runner:go', status: 'ok', message: `${g.stdout} ready` };
}

function checkRubyRunner(root, env) {
  const r = probe('ruby', ['--version'], { cwd: root, env });
  if (!r.ok) return { id: 'runner:minitest', status: 'fail', message: 'ruby not found on PATH', remedy: 'Install Ruby and Minitest.' };
  return { id: 'runner:minitest', status: 'ok', message: `${r.stdout} ready` };
}

function checkDartRunner(root, env) {
  if (process.platform === 'win32') return { id: 'runner:dart', status: 'fail', message: 'Dart and Flutter runner is POSIX-only (refuses on Windows)' };
  const d = probe(env.CUPEL_DART || 'dart', ['--version'], { cwd: root, env });
  if (!d.ok) return { id: 'runner:dart', status: 'fail', message: 'dart not found on PATH', remedy: 'Install the Dart SDK or set CUPEL_DART.' };
  return { id: 'runner:dart', status: 'ok', message: `${(d.stdout || d.stderr).split('\n')[0]} ready` };
}

function checkTypeScriptAccelerator(root, env) {
  const found = detectTypecheckers({ root, env });
  if (found.oj) {
    return {
      id: 'ts-typecheck',
      status: 'ok',
      message: `oj typecheck detected (${found.oj.version || 'ready'}) — fast Rust TypeScript mutant pre-filter available (--typecheck auto|oj)`,
    };
  }
  if (found.tsgo) {
    return {
      id: 'ts-typecheck',
      status: 'ok',
      message: `tsgo detected (${found.tsgo.version || 'ready'}) for --typecheck auto|tsgo; oj not found (optional faster Rust pre-filter)`,
      remedy: 'Optional accelerator: brew install lovable-oj (then use --typecheck auto or "typecheck": "auto" in cupel.json).',
    };
  }
  if (found.tsc) {
    return {
      id: 'ts-typecheck',
      status: 'ok',
      message: `tsc fallback detected (${found.tsc.version || 'ready'}) for --typecheck auto|tsc; oj not found (optional faster Rust pre-filter)`,
      remedy: 'Optional accelerator: brew install lovable-oj (then use --typecheck auto or "typecheck": "auto" in cupel.json).',
    };
  }
  return {
    id: 'ts-typecheck',
    status: 'warn',
    message: 'tsconfig.json found, but no TypeScript checker (oj, tsgo, tsc) found for optional --typecheck pre-filter',
    remedy: 'Optional accelerator: brew install lovable-oj (or install typescript for tsc fallback).',
  };
}

export async function doctorCommand(ctx) {
  if (ctx.o['check-updates'] && (ctx.o.json || ctx.o.agent)) {
    throw usage('--check-updates is for interactive human checks only and cannot be combined with --json or --agent');
  }
  const checks = [];
  const root = ctx.root;
  const top = gitRoot(root);
  if (!top) {
    checks.push({ id: 'git', status: 'warn', message: `${root} is not inside a git repository (guard --base requires git)` });
  } else if (top !== root) {
    checks.push({ id: 'git', status: 'ok', message: `monorepo package ${root} (git root: ${top})` });
  } else {
    checks.push({ id: 'git', status: 'ok', message: `git root ${root}` });
  }

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.push(nodeMajor >= 22
    ? { id: 'node-runtime', status: 'ok', message: `Node ${process.versions.node} (>= 22)` }
    : { id: 'node-runtime', status: 'fail', message: `Node ${process.versions.node} is below supported minimum 22`, remedy: 'Upgrade to Node 22 or newer.' });

  // Config check (validates schema + tier words).
  let rawCfg = {};
  let cfg = null;
  const configPath = ctx.o.config ? ctx.path(ctx.o.config) : join(root, 'cupel.json');
  const hasConfig = existsSync(configPath);
  try {
    rawCfg = ctx.config;
    const validated = run('validate', { input: STUB_INPUT }, rawCfg, {}, ctx.schemas);
    const bad = validated.report.diagnostics.filter((d) => d.code === 'invalid-config');
    if (bad.length) {
      checks.push({ id: 'config', status: 'fail', message: `invalid config: ${bad[0].message}`, remedy: 'Fix cupel.json or run `cupel validate cupel.json`.' });
    } else {
      cfg = effectiveConfig(rawCfg, ctx.schemas.config);
      checks.push({ id: 'config', status: 'ok', message: hasConfig ? `valid config (${configPath})` : 'using default config (no cupel.json; run `cupel init` to customize)' });
    }
  } catch (e) {
    checks.push({ id: 'config', status: 'fail', message: e.message, remedy: 'Fix JSON syntax in cupel.json.' });
  }

  // Runners check (configured or auto-detected, supporting multi-language repos).
  const configured = Object.keys(cfg?.runners ?? {});
  const runners = configured.length ? configured : detectRunners(root, cfg ?? {});
  if (!runners.length) {
    checks.push({ id: 'runners', status: 'warn', message: 'no test runners auto-detected', remedy: 'Run `cupel init` or configure `runners` in cupel.json.' });
  } else {
    checks.push({ id: 'runners', status: 'ok', message: `${configured.length ? 'configured' : 'detected'} runner(s): ${runners.join(', ')}` });
    for (const name of runners) {
      if (name === 'node') checks.push(checkNodeRunner(root, cfg ?? {}, !configured.length));
      else if (name === 'vitest') checks.push(checkVitestRunner(root));
      else if (name === 'jest') checks.push(checkJestRunner(root));
      else if (name === 'pytest') {
        const optional = !configured.includes('pytest') && !hasRootPythonProject(root) && runners.some((r) => r !== 'pytest');
        checks.push(checkPytestRunner(root, ctx.env, { optional }));
      }
      else if (name === 'cargo') checks.push(checkCargoRunner(root, ctx.env));
      else if (name === 'go') checks.push(checkGoRunner(root, ctx.env));
      else if (name === 'minitest') checks.push(checkRubyRunner(root, ctx.env));
      else if (name === 'dart') checks.push(checkDartRunner(root, ctx.env));
      else checks.push({ id: `runner:${name}`, status: cfg?.runners?.[name]?.collector ? 'ok' : 'fail', message: cfg?.runners?.[name]?.collector ? `external collector configured (${cfg.runners[name].collector})` : `runner ${name} has no collector command` });
    }
  }

  // Optional TypeScript mutant pre-filter accelerator (never fails doctor.ok).
  if (existsSync(join(root, 'tsconfig.json'))) {
    checks.push(checkTypeScriptAccelerator(root, ctx.env));
  }

  // Reuse / saved input hint.
  const ignore = cfg?.mutation?.reuse && typeof cfg.mutation.reuse === 'object' ? (cfg.mutation.reuse.ignore ?? []) : [];
  let hasDocs = false;
  try { hasDocs = readdirSync(root, { withFileTypes: true }).some((e) => (e.isDirectory() && e.name === 'docs') || (e.isFile() && /\.md$/i.test(e.name))); } catch { /* ignore */ }
  if (cfg && cfg.mutation?.reuse !== false && !ignore.length && hasDocs) {
    checks.push({ id: 'reuse', status: 'warn', message: 'mutation.reuse.ignore is empty while Markdown/docs exist (doc edits will invalidate mutant reuse)', remedy: 'Add "mutation": { "reuse": { "ignore": ["**/*.md", "docs/**"] } } to cupel.json.' });
  }
  const savedPath = join(root, '.cupel', 'input.json');
  if (existsSync(savedPath)) {
    try {
      const saved = JSON.parse(readFileSync(savedPath, 'utf8'));
      const tCount = saved.tests?.length ?? 0;
      const mCount = saved.mutation?.mutants?.length ?? 0;
      checks.push({ id: 'saved-input', status: 'ok', message: `.cupel/input.json present (${tCount} tests, ${mCount} faults)` });
    } catch {
      checks.push({ id: 'saved-input', status: 'warn', message: '.cupel/input.json is not valid JSON', remedy: 'Re-run `cupel report` to regenerate it.' });
    }
  }

  if (ctx.o['check-updates']) {
    checks.push(await checkUpdates(ctx.env));
  }

  const ok = checks.every((c) => c.status !== 'fail');
  const payload = { ok, root, gitRoot: top, runners, checks };
  ctx.io.result?.({ report: payload });
  if (ctx.o.json) {
    ctx.io.out(`${JSON.stringify(payload, null, 2)}\n`);
    return ok ? EXIT_OK : EXIT_FAILED;
  }
  const c = painter(ctx.io.colour);
  const badge = (s) => (s === 'ok' ? c.green('ok  ') : s === 'warn' ? c.yellow('warn') : c.red('FAIL'));
  for (const item of checks) {
    ctx.io.out(`${badge(item.status)}  ${item.id.padEnd(16)}  ${item.message}\n`);
    if (item.remedy) ctx.io.out(`      ${c.dim(`→ ${item.remedy}`)}\n`);
  }
  ctx.io.out(`\n${ok ? c.green('doctor: ready') : c.red('doctor: blocking issues found')}\n`);
  return ok ? EXIT_OK : EXIT_FAILED;
}
