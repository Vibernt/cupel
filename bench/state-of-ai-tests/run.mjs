#!/usr/bin/env node
// Sequential, zero-LLM-cost Cupel v0.9.2 "State of AI-Written Tests" OSS audit runner.
// Strictly sequential (1 repo at a time) so strictKillRate vs timeouts is uncontaminated.
// Atomic per-repo JSONL checkpointing + auto-resume; full provenance + witness disclosure.

import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CUPEL_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CUPEL_BIN = join(CUPEL_ROOT, 'packages/cupel/bin/cupel.mjs');
const CUPEL_PY_SRC = join(CUPEL_ROOT, 'packages/cupel-py/src');
const REPOS_PATH = fileURLToPath(new URL('./repos.json', import.meta.url));
const OUT_DIR = join(CUPEL_ROOT, 'bench/results/state-of-ai-tests-v0.9.2');
const RAW_DIR = join(OUT_DIR, 'raw');
const JSONL_PATH = join(OUT_DIR, 'results.jsonl');
const WORK_ROOT = '/private/tmp/cupel-bench-v0.9.2';
const REPOS_DIR = join(WORK_ROOT, 'repos');
const VENVS_DIR = join(WORK_ROOT, 'venvs');
const CFG_DIR = join(WORK_ROOT, 'configs');
const INPUTS_DIR = join(WORK_ROOT, 'inputs');
const WORKTREES_DIR = join(WORK_ROOT, 'worktrees');

const NODE22 = existsSync('/opt/homebrew/opt/node@22/bin/node')
  ? '/opt/homebrew/opt/node@22/bin/node'
  : process.execPath;
const NODE22_BIN_DIR = resolve(NODE22, '..');
const PY312 = existsSync('/opt/homebrew/bin/python3.12')
  ? '/opt/homebrew/bin/python3.12'
  : 'python3';

for (const d of [OUT_DIR, RAW_DIR, REPOS_DIR, VENVS_DIR, CFG_DIR, INPUTS_DIR, WORKTREES_DIR]) {
  mkdirSync(d, { recursive: true });
}

const args = process.argv.slice(2);
const filterSlugs = new Set(args.filter((a) => !a.startsWith('--')));
const forceRerun = args.includes('--force');
const reportOnly = args.includes('--report-only');

function baseEnv(extra = {}) {
  const env = { ...process.env };
  // Never pass any LLM API keys into benchmark runs
  for (const k of Object.keys(env)) {
    if (/ANTHROPIC|OPENAI|GEMINI|CLAUDE/i.test(k)) delete env[k];
  }
  env.PATH = `${NODE22_BIN_DIR}:/opt/homebrew/bin:${process.env.HOME}/.local/bin:${env.PATH ?? '/usr/bin:/bin'}`;
  env.PYTHONPATH = CUPEL_PY_SRC + (env.PYTHONPATH ? `:${env.PYTHONPATH}` : '');
  env.CI = '1';
  env.NO_COLOR = '1';
  return { ...env, ...extra };
}

function runShell(cmd, { cwd, env, timeoutMs = 600_000 } = {}) {
  const t0 = performance.now();
  const r = spawnSync('/bin/zsh', ['-c', cmd], {
    cwd,
    env: baseEnv(env),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1 << 26,
  });
  return {
    status: r.status,
    signal: r.signal,
    timedOut: r.error?.code === 'ETIMEDOUT',
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    error: r.error?.message ?? null,
    wallSec: Math.round(((performance.now() - t0) / 1000) * 100) / 100,
  };
}

function runCupel(cupelArgs, { cwd, env, timeoutMs = 900_000 } = {}) {
  const t0 = performance.now();
  const r = spawnSync(NODE22, [CUPEL_BIN, ...cupelArgs], {
    cwd,
    env: baseEnv(env),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1 << 27,
  });
  let json = null;
  if (r.stdout && r.stdout.trim().startsWith('{')) {
    try { json = JSON.parse(r.stdout); } catch {}
  }
  return {
    status: r.status,
    signal: r.signal,
    timedOut: r.error?.code === 'ETIMEDOUT',
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    json,
    error: r.error?.message ?? null,
    wallSec: Math.round(((performance.now() - t0) / 1000) * 100) / 100,
  };
}

function tail(s, n = 600) {
  return String(s ?? '').trim().slice(-n);
}

function substituteVenv(obj, venvDir) {
  return JSON.parse(JSON.stringify(obj).replaceAll('$VENV', venvDir));
}

function loadCheckpoints() {
  const map = new Map();
  if (!existsSync(JSONL_PATH)) return map;
  for (const line of readFileSync(JSONL_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.slug) map.set(row.slug, row);
    } catch {}
  }
  return map;
}

function saveCheckpoint(row) {
  appendFileSync(JSONL_PATH, `${JSON.stringify(row)}\n`);
}

function getCupelProvenance() {
  const version = JSON.parse(readFileSync(join(CUPEL_ROOT, 'packages/cupel/package.json'), 'utf8')).version;
  const pyVersion = /^version = "([^"]+)"$/m.exec(
    readFileSync(join(CUPEL_ROOT, 'packages/cupel-py/pyproject.toml'), 'utf8'),
  )?.[1] ?? 'unknown';
  const commit = runShell('git rev-parse --short HEAD', { cwd: CUPEL_ROOT }).stdout.trim();
  const nodeVersion = runShell(`${NODE22} -v`, { cwd: CUPEL_ROOT }).stdout.trim();
  const pyVersionRuntime = runShell(`${PY312} --version`, { cwd: CUPEL_ROOT }).stdout.trim();
  return { cupelVersion: version, cupelCommit: commit, pythonCollectorVersion: pyVersion, nodeVersion, pythonVersion: pyVersionRuntime };
}

function findRecentSourceCommit(repoDir, coveredSources) {
  const log = runShell('git log -n 25 --pretty=format:%H', { cwd: repoDir });
  if (log.status !== 0) return null;
  const commits = log.stdout.trim().split('\n').filter(Boolean);
  const coveredSet = new Set(coveredSources);
  let fallback = null;
  for (let i = 0; i < commits.length - 1; i++) {
    const sha = commits[i];
    const parent = commits[i + 1];
    const diff = runShell(`git diff --name-only ${parent} ${sha}`, { cwd: repoDir });
    if (diff.status !== 0) continue;
    const files = diff.stdout.trim().split('\n').filter(Boolean);
    const touchedCovered = files.filter((f) => coveredSet.has(f));
    const lockChanged = files.some((f) => /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|pyproject\.toml|uv\.lock|requirements.*\.txt)$/.test(f));
    if (touchedCovered.length > 0 && touchedCovered.length <= 10) {
      const candidate = { commit: sha, parent, touchedCovered, lockChanged };
      if (!lockChanged) return candidate;
      if (!fallback) fallback = candidate;
    }
  }
  return fallback;
}

function auditRepo(spec, prov) {
  const repoDir = join(REPOS_DIR, spec.slug);
  const venvDir = join(VENVS_DIR, spec.slug);
  const cfgPath = join(CFG_DIR, `${spec.slug}.json`);
  const headInputPath = join(INPUTS_DIR, `${spec.slug}-head.json`);
  const baseInputPath = join(INPUTS_DIR, `${spec.slug}-base.json`);

  console.log(`\n============================================================`);
  console.log(`[Job 1] Auditing ${spec.repo} (${spec.language} / ${spec.runner})`);
  console.log(`============================================================`);

  const record = {
    slug: spec.slug,
    repo: spec.repo,
    url: spec.url,
    category: spec.category,
    language: spec.language,
    runner: spec.runner,
    timestamp: new Date().toISOString(),
    provenance: prov,
    commitSha: null,
    commitDate: null,
    status: 'pending',
    failureStage: null,
    failureDetail: null,
    baseline: null,
    report: null,
    audit: null,
    prDiff: null,
    prGuard: null,
  };

  // 1. Clone (or reuse existing clean clone)
  if (!existsSync(join(repoDir, '.git'))) {
    rmSync(repoDir, { recursive: true, force: true });
    const cl = runShell(`git clone --depth 30 ${spec.url}.git ${repoDir}`, { timeoutMs: 300_000 });
    if (cl.status !== 0) {
      record.status = 'clone_failed';
      record.failureStage = 'clone';
      record.failureDetail = tail(cl.stderr || cl.stdout || cl.error);
      return record;
    }
  } else {
    runShell('git reset --hard HEAD && git clean -fdx -e node_modules', { cwd: repoDir });
  }

  record.commitSha = runShell('git rev-parse HEAD', { cwd: repoDir }).stdout.trim();
  record.commitDate = runShell('git show -s --format=%cI HEAD', { cwd: repoDir }).stdout.trim();
  console.log(`  pinned SHA: ${record.commitSha} (${record.commitDate})`);

  // 2. Install deps
  if (spec.runner === 'pytest') {
    if (!existsSync(join(venvDir, 'bin/python'))) {
      const mk = runShell(`uv venv --python ${PY312} ${venvDir}`, { cwd: repoDir, timeoutMs: 120_000 });
      if (mk.status !== 0) {
        record.status = 'install_failed';
        record.failureStage = 'venv';
        record.failureDetail = tail(mk.stderr || mk.stdout);
        return record;
      }
    }
    const instCmd = spec.pythonInstall.replaceAll('$VENV', venvDir);
    const inst = runShell(instCmd, { cwd: repoDir, timeoutMs: 420_000 });
    if (inst.status !== 0) {
      record.status = 'install_failed';
      record.failureStage = 'install';
      record.failureDetail = tail(inst.stderr || inst.stdout || inst.error);
      return record;
    }
    console.log(`  python install ok (${inst.wallSec}s)`);
  } else {
    const inst = runShell(spec.install, { cwd: repoDir, timeoutMs: 420_000 });
    if (inst.status !== 0) {
      record.status = 'install_failed';
      record.failureStage = 'install';
      record.failureDetail = tail(inst.stderr || inst.stdout || inst.error);
      return record;
    }
    console.log(`  js install ok (${inst.wallSec}s)`);
  }

  // 3. Baseline green CI verification
  const baseCmd = spec.baseline.replaceAll('$VENV', venvDir);
  const baseRun = runShell(baseCmd, { cwd: repoDir, timeoutMs: 300_000 });
  record.baseline = {
    command: spec.baseline,
    passed: baseRun.status === 0,
    exitCode: baseRun.status,
    timedOut: baseRun.timedOut,
    wallClockSec: baseRun.wallSec,
  };
  console.log(`  baseline: ${baseRun.status === 0 ? 'GREEN' : 'FAILED'} (exit ${baseRun.status}, ${baseRun.wallSec}s)`);
  if (baseRun.status !== 0) {
    record.status = 'baseline_failed';
    record.failureStage = 'baseline';
    record.failureDetail = tail(`${baseRun.stdout}\n${baseRun.stderr}`, 1000);
    return record;
  }

  // 4. Write external Cupel config (keeps repo working tree clean)
  const cfg = substituteVenv(spec.cupelConfig, venvDir);
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  // 5. Cupel v0.9.2 report (--runs 2)
  rmSync(headInputPath, { force: true });
  const rep = runCupel(
    ['report', '--runs', '2', '--config', cfgPath, '--out', headInputPath, '--json'],
    { cwd: repoDir, timeoutMs: 900_000 },
  );
  if (!rep.json || rep.status === 2 || rep.status === 3 || rep.timedOut) {
    record.status = 'report_failed';
    record.failureStage = 'cupel_report';
    record.failureDetail = tail(rep.stderr || rep.stdout || rep.error, 1000);
    return record;
  }
  writeFileSync(join(RAW_DIR, `${spec.slug}-report.json`), JSON.stringify(rep.json, null, 2));
  const m = rep.json.suite?.mutation ?? null;
  const cov = rep.json.suite?.coverage ?? null;
  record.report = {
    exitCode: rep.status,
    wallClockSec: rep.wallSec,
    tests: rep.json.suite?.tests ?? 0,
    units: rep.json.suite?.units ?? 0,
    coveragePct: cov?.pct ?? null,
    coveredLines: cov?.covered ?? 0,
    coverableLines: cov?.coverable ?? 0,
    unmeasuredSources: rep.json.suite?.unmeasured ?? 0,
    mutation: m
      ? {
          killed: m.killed,
          timeouts: m.timeouts,
          survived: m.survived,
          noCoverage: m.noCoverage,
          errors: m.errors,
          evaluated: m.evaluated,
          strictKillRate: m.strictKillRate,
          legacyScore: m.score,
        }
      : null,
    witness: rep.json.witness ?? null,
    diagnosticsCount: rep.json.diagnostics?.length ?? 0,
  };
  console.log(
    `  cupel report (${rep.wallSec}s): ${record.report.tests} tests, cov ${cov?.pct ?? 'n/a'}%, ` +
      `mutants eval=${m?.evaluated ?? 0} killed=${m?.killed ?? 0} timeouts=${m?.timeouts ?? 0} ` +
      `survived=${m?.survived ?? 0} strictKillRate=${m?.strictKillRate ?? 'n/a'}% ` +
      `witnessComplete=${rep.json.witness?.complete}`,
  );

  // 6. Cupel audit on saved input
  const aud = runCupel(
    ['audit', '--input', headInputPath, '--config', cfgPath, '--json'],
    { cwd: repoDir, timeoutMs: 120_000 },
  );
  if (aud.json?.audit) {
    writeFileSync(join(RAW_DIR, `${spec.slug}-audit.json`), JSON.stringify(aud.json, null, 2));
    const a = aud.json.audit;
    const falseUnits = a.falseTests?.units ?? [];
    record.audit = {
      wallClockSec: aud.wallSec,
      wrongTests: a.wrong?.length ?? 0,
      catchesNothing: falseUnits.filter((u) => u.kind === 'catches-nothing' || !u.kind).length,
      catchesOnlyByPanic: falseUnits.filter((u) => u.kind === 'catches-only-by-panic').length,
      timeoutOnlyTests: a.falseTests?.timeoutOnly?.length ?? 0,
      unnoticedFaults: (a.falseTests?.unchecked ?? []).reduce((n, f) => n + (f.mutants?.length ?? 0), 0),
      unnoticedFiles: a.falseTests?.unchecked?.length ?? 0,
      overlapGroups: a.overlap?.groups?.length ?? 0,
      combineGroups: a.combine?.length ?? 0,
    };
    console.log(
      `  cupel audit (${aud.wallSec}s): wrong=${record.audit.wrongTests} catchesNothing=${record.audit.catchesNothing} ` +
        `panicOnly=${record.audit.catchesOnlyByPanic} timeoutOnly=${record.audit.timeoutOnlyTests} ` +
        `unnoticedFaults=${record.audit.unnoticedFaults}`,
    );
  }

  // 7. Realistic PR-diff (`cupel diff`) and PR `cupel guard` on a recent source-changing commit
  let coveredSources = [];
  try {
    const rawInput = JSON.parse(readFileSync(headInputPath, 'utf8'));
    coveredSources = Object.keys(rawInput.sources ?? {});
  } catch {}

  const targetCommit = findRecentSourceCommit(repoDir, coveredSources);
  if (targetCommit) {
    console.log(
      `  recent source commit for PR-diff/guard: ${targetCommit.parent.slice(0, 8)}..${targetCommit.commit.slice(0, 8)} ` +
        `(${targetCommit.touchedCovered.length} covered files)`,
    );
    // 7a. cupel diff against parent of the recent commit (using HEAD's saved coverage map)
    const diffRes = runCupel(
      ['diff', '--base', targetCommit.parent, '--input', headInputPath, '--config', cfgPath, '--max-mutants', '50', '--json'],
      { cwd: repoDir, timeoutMs: 300_000 },
    );
    if (diffRes.json) {
      writeFileSync(join(RAW_DIR, `${spec.slug}-diff.json`), JSON.stringify(diffRes.json, null, 2));
      record.prDiff = {
        baseCommit: targetCommit.parent,
        headCommit: record.commitSha,
        touchedCoveredFiles: targetCommit.touchedCovered,
        exitCode: diffRes.status,
        wallClockSec: diffRes.wallSec,
        changedLines: diffRes.json.changedLines ?? null,
        uncoveredLines: diffRes.json.uncovered?.length ?? 0,
        mutation: diffRes.json.mutation ?? null,
        witness: diffRes.json.witness ?? null,
      };
      console.log(
        `  cupel diff (${diffRes.wallSec}s): exit=${diffRes.status} ` +
          `strictKillRate=${diffRes.json.mutation?.strictKillRate ?? 'n/a'}% timeouts=${diffRes.json.mutation?.timeouts ?? 0}`,
      );
    } else {
      record.prDiff = {
        baseCommit: targetCommit.parent,
        exitCode: diffRes.status,
        wallClockSec: diffRes.wallSec,
        error: tail(diffRes.stderr || diffRes.stdout, 400),
      };
    }

    // 7b. Realistic PR `cupel guard` (base worktree at parent with K15 reuse from head)
    if (!targetCommit.lockChanged) {
      const wtDir = join(WORKTREES_DIR, `${spec.slug}-base`);
      rmSync(wtDir, { recursive: true, force: true });
      runShell(`git worktree prune`, { cwd: repoDir });
      const wt = runShell(`git worktree add --detach ${wtDir} ${targetCommit.parent}`, { cwd: repoDir });
      if (wt.status === 0) {
        try {
          if (spec.runner !== 'pytest' && existsSync(join(repoDir, 'node_modules')) && !existsSync(join(wtDir, 'node_modules'))) {
            symlinkSync(join(repoDir, 'node_modules'), join(wtDir, 'node_modules'));
          }
          rmSync(baseInputPath, { force: true });
          const baseRep = runCupel(
            ['report', '--runs', '1', '--config', cfgPath, '--reuse', headInputPath, '--out', baseInputPath, '--json'],
            { cwd: wtDir, timeoutMs: 420_000 },
          );
          if (baseRep.json && existsSync(baseInputPath)) {
            const gd = runCupel(
              ['guard', '--base-input', baseInputPath, '--head-input', headInputPath, '--config', cfgPath, '--json'],
              { cwd: repoDir, timeoutMs: 120_000 },
            );
            if (gd.json?.guard) {
              writeFileSync(join(RAW_DIR, `${spec.slug}-guard.json`), JSON.stringify(gd.json, null, 2));
              const g6 = (gd.json.guard.checks ?? []).find((c) => c.id === 'critical-mutation');
              record.prGuard = {
                baseCommit: targetCommit.parent,
                headCommit: record.commitSha,
                baseCollectWallSec: baseRep.wallSec,
                guardEvalWallSec: gd.wallSec,
                totalGuardWallSec: Math.round((baseRep.wallSec + gd.wallSec) * 100) / 100,
                pass: gd.json.guard.pass,
                exitCode: gd.status,
                g6CriticalMutation: g6 ?? null,
                failedChecks: (gd.json.guard.checks ?? []).filter((c) => !c.pass && !c.notCompared).map((c) => c.id),
                witness: gd.json.witness ?? null,
              };
              console.log(
                `  cupel guard (${record.prGuard.totalGuardWallSec}s): pass=${gd.json.guard.pass} ` +
                  `G6=${g6?.pass ?? 'n/a'} failed=[${record.prGuard.failedChecks.join(',')}]`,
              );
            }
          } else {
            record.prGuard = {
              baseCommit: targetCommit.parent,
              skipped: true,
              reason: `base collection failed: ${tail(baseRep.stderr || baseRep.stdout, 300)}`,
            };
          }
        } finally {
          runShell(`git worktree remove --force ${wtDir}`, { cwd: repoDir });
          rmSync(wtDir, { recursive: true, force: true });
        }
      }
    } else {
      record.prGuard = {
        baseCommit: targetCommit.parent,
        skipped: true,
        reason: 'lockfile changed between base and head',
      };
    }
  }

  record.status = 'ok';
  return record;
}

function writeSummaryReport(records, prov) {
  const ok = records.filter((r) => r.status === 'ok' && r.report?.mutation);
  const failed = records.filter((r) => r.status !== 'ok');

  const agg = (list) => {
    const evaluated = list.reduce((s, r) => s + (r.report.mutation.evaluated ?? 0), 0);
    const killed = list.reduce((s, r) => s + (r.report.mutation.killed ?? 0), 0);
    const timeouts = list.reduce((s, r) => s + (r.report.mutation.timeouts ?? 0), 0);
    const survived = list.reduce((s, r) => s + (r.report.mutation.survived ?? 0), 0);
    const noCoverage = list.reduce((s, r) => s + (r.report.mutation.noCoverage ?? 0), 0);
    const errors = list.reduce((s, r) => s + (r.report.mutation.errors ?? 0), 0);
    const rates = list.map((r) => r.report.mutation.strictKillRate).filter((x) => typeof x === 'number').sort((a, b) => a - b);
    const median = rates.length ? (rates.length % 2 ? rates[(rates.length - 1) / 2] : Math.round(((rates[rates.length / 2 - 1] + rates[rates.length / 2]) / 2) * 100) / 100) : null;
    const coveredEval = killed + timeouts + survived;
    const weightedStrictKillRate = evaluated > 0 ? Math.round((killed / evaluated) * 10000) / 100 : null;
    const weightedCoveredStrictKillRate = coveredEval > 0 ? Math.round((killed / coveredEval) * 10000) / 100 : null;
    const weightedNaiveWithTimeouts = coveredEval > 0 ? Math.round(((killed + timeouts) / coveredEval) * 10000) / 100 : null;
    return {
      count: list.length,
      evaluated,
      coveredEval,
      killed,
      timeouts,
      survived,
      noCoverage,
      errors,
      weightedStrictKillRate,
      weightedCoveredStrictKillRate,
      weightedNaiveWithTimeouts,
      medianStrictKillRate: median,
    };
  };

  const summary = {
    generatedAt: new Date().toISOString(),
    provenance: prov,
    totals: agg(ok),
    byCategory: {
      aiMcp: agg(ok.filter((r) => r.category === 'ai-mcp')),
      mainstreamJs: agg(ok.filter((r) => r.category === 'mainstream-js')),
      mainstreamPy: agg(ok.filter((r) => r.category === 'mainstream-py')),
    },
    completedCount: ok.length,
    failedOrExcludedCount: failed.length,
    records,
  };
  writeFileSync(join(OUT_DIR, 'SUMMARY.json'), JSON.stringify(summary, null, 2));

  const lines = [
    `# Cupel v${prov.cupelVersion} — "State of AI-Written Tests" OSS Audit`,
    '',
    `- **Generated:** ${summary.generatedAt}`,
    `- **Cupel:** \`@vibernt/cupel@${prov.cupelVersion}\` (commit \`${prov.cupelCommit}\`), Python collector \`vibernt-cupel@${prov.pythonCollectorVersion}\``,
    `- **Runtimes:** Node \`${prov.nodeVersion}\`, \`${prov.pythonVersion}\` (strictly sequential execution, \`$0.00\` LLM spend)`,
    `- **Completed:** **${ok.length} / ${records.length}** repositories audited cleanly (${failed.length} failed/excluded — disclosed below)`,
    '',
    '## Aggregate Findings (Timeouts Strictly Separated from Kills)',
    '',
    '| Cohort | Repos | Evaluated | Covered Eval | Killed | Timeouts (Unproven) | Survived | No-Cov | Overall `strictKillRate` | Covered `strictKillRate` | Naive (if Timeouts=Kill) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  const rowAgg = (label, a) =>
    `| **${label}** | ${a.count} | ${a.evaluated} | ${a.coveredEval} | ${a.killed} | ${a.timeouts} | ${a.survived} | ${a.noCoverage} | ${a.weightedStrictKillRate ?? 'n/a'}% | ${a.weightedCoveredStrictKillRate ?? 'n/a'}% | ${a.weightedNaiveWithTimeouts ?? 'n/a'}% |`;
  lines.push(rowAgg('All Completed Repos', summary.totals));
  lines.push(rowAgg('AI / MCP Ecosystem', summary.byCategory.aiMcp));
  lines.push(rowAgg('Mainstream JS / TS', summary.byCategory.mainstreamJs));
  lines.push(rowAgg('Mainstream Python', summary.byCategory.mainstreamPy));

  lines.push(
    '',
    '## Per-Repository Audit Table',
    '',
    '| Repo | Cohort | Lang / Runner | Pinned SHA | Baseline | Tests | Cov % | Eval | Killed | Timeouts | Survived | `strictKillRate` | Covered Kill % | Timeout Inflation | Audit Unnoticed | G6 Guard | Report (s) | PR-Diff (s) | Witness |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |',
  );

  for (const r of ok) {
    const rep = r.report;
    const m = rep.mutation;
    const shaShort = r.commitSha?.slice(0, 8) ?? 'n/a';
    const covEval = (m.killed ?? 0) + (m.timeouts ?? 0) + (m.survived ?? 0);
    const covKill = covEval > 0 ? `${Math.round((m.killed / covEval) * 10000) / 100}%` : 'n/a';
    const inflation = covEval > 0 && m.timeouts > 0 ? `+${Math.round((m.timeouts / covEval) * 10000) / 100} pp` : '0 pp';
    const g6 = r.prGuard?.g6CriticalMutation
      ? (r.prGuard.g6CriticalMutation.pass ? 'PASS' : 'FAIL')
      : (r.prGuard?.skipped ? 'skip' : 'n/a');
    const diffSec = r.prDiff?.wallClockSec ?? 'n/a';
    const wit = rep.witness?.complete
      ? 'complete'
      : `unproven(${[
          rep.witness?.unproven?.timeouts?.length ? `to:${rep.witness.unproven.timeouts.length}` : '',
          rep.witness?.unproven?.noCoverage ? `nc:${rep.witness.unproven.noCoverage}` : '',
          rep.witness?.unproven?.sampled ? 'sampled' : '',
          rep.witness?.unproven?.skippedTests ? `skip:${rep.witness.unproven.skippedTests}` : '',
          rep.witness?.unproven?.unmeasuredSources?.length ? `unm:${rep.witness.unproven.unmeasuredSources.length}` : '',
        ].filter(Boolean).join(',') || 'other'})`;
    lines.push(
      `| [${r.repo}](${r.url}) | ${r.category} | ${r.language} / ${r.runner} | \`${shaShort}\` | ${r.baseline?.passed ? 'GREEN' : 'FAIL'} | ${rep.tests} | ${rep.coveragePct ?? 'n/a'}% | ${m.evaluated} | ${m.killed} | ${m.timeouts} | ${m.survived} | **${m.strictKillRate ?? 'n/a'}%** | ${covKill} | ${inflation} | ${r.audit?.unnoticedFaults ?? 'n/a'} | ${g6} | ${rep.wallClockSec} | ${diffSec} | ${wit} |`,
    );
  }

  lines.push('', '## Witness & Failure / Exclusion Disclosure', '');
  if (failed.length === 0) {
    lines.push('- Zero repository failures or exclusions.');
  } else {
    lines.push('| Repo | Status | Failure Stage | Exact Reason |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of failed) {
      const reason = String(f.failureDetail ?? '').replaceAll('\n', ' ').replaceAll('|', '\\|').slice(0, 240);
      lines.push(`| [${f.repo}](${f.url}) | \`${f.status}\` | \`${f.failureStage}\` | ${reason} |`);
    }
  }

  lines.push('');
  writeFileSync(join(OUT_DIR, 'REPORT.md'), lines.join('\n'));
  console.log(`\n[Job 1] Summary written to ${join(OUT_DIR, 'REPORT.md')}`);
}

const prov = getCupelProvenance();
const specs = JSON.parse(readFileSync(REPOS_PATH, 'utf8'));
const checkpoints = loadCheckpoints();
const finalRecords = [];

if (!reportOnly) {
  for (const spec of specs) {
    if (filterSlugs.size > 0 && !filterSlugs.has(spec.slug)) continue;
    if (!forceRerun && checkpoints.has(spec.slug) && checkpoints.get(spec.slug).status === 'ok') {
      console.log(`[Job 1] Resuming checkpoint (already ok): ${spec.slug}`);
      finalRecords.push(checkpoints.get(spec.slug));
      continue;
    }
    const row = auditRepo(spec, prov);
    saveCheckpoint(row);
    checkpoints.set(spec.slug, row);
    finalRecords.push(row);
    // Update incremental summary after every repo so partial progress is always inspectable
    writeSummaryReport([...checkpoints.values()], prov);
  }
}

writeSummaryReport(
  specs.map((s) => checkpoints.get(s.slug)).filter(Boolean),
  prov,
);
