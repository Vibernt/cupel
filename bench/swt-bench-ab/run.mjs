#!/usr/bin/env node
// Job 2: 30-Task Paired SWT-bench Lite A/B Benchmark (Arm A: Control vs Arm B: + Cupel v0.9.2).
// - Strictly sequential (1 worker, zero CPU overlap between agent runs & Cupel evaluations).
// - Zero direct API spend: invokes `claude` CLI on existing subscription only (`ANTHROPIC_API_KEY` unset).
// - Zero data leakage: each run executes inside a fresh `git archive <base_commit>` standalone repo.
// - Atomic per-task-arm JSONL checkpointing + auto-resume + polite exponential backoff on rate limits.
// - Hidden objective evaluation: official SWT-bench F2P + P2P + hidden Cupel v0.9.2 strictKillRate on gold-patched files.

import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CUPEL_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CUPEL_BIN = join(CUPEL_ROOT, 'packages/cupel/bin/cupel.mjs');
const CUPEL_PY_SRC = join(CUPEL_ROOT, 'packages/cupel-py/src');
const TASKS_PATH = fileURLToPath(new URL('./tasks_30.json', import.meta.url));
const OUT_DIR = join(CUPEL_ROOT, 'bench/results/swt-bench-ab-v0.9.2');
const PATCHES_DIR = join(OUT_DIR, 'patches');
const JSONL_PATH = join(OUT_DIR, 'results.jsonl');
const WORK = '/private/tmp/cupel-swt-bench';
const REPOS_DIR = join(WORK, 'repos');
const VENVS_DIR = join(WORK, 'venvs');
const RUN_DIR = join(WORK, 'runs');
const EVAL_DIR = join(WORK, 'eval');
const BIN_DIR = join(WORK, 'bin');

const NODE22 = existsSync('/opt/homebrew/opt/node@22/bin/node')
  ? '/opt/homebrew/opt/node@22/bin/node'
  : process.execPath;
const NODE22_BIN_DIR = dirname(NODE22);

for (const d of [OUT_DIR, PATCHES_DIR, RUN_DIR, EVAL_DIR, BIN_DIR]) {
  mkdirSync(d, { recursive: true });
}

const args = process.argv.slice(2);
const maxTasksArg = args.find((a) => a.startsWith('--limit='));
const LIMIT = maxTasksArg ? Number(maxTasksArg.split('=')[1]) : 30;
const MODEL = (args.find((a) => a.startsWith('--model=')) ?? '--model=sonnet').split('=')[1];
const MAX_TURNS = Number((args.find((a) => a.startsWith('--max-turns=')) ?? '--max-turns=18').split('=')[1]);
const AGENT_TIMEOUT_MS = 360_000; // 6 min per agent run
const filterIds = new Set(args.filter((a) => !a.startsWith('--')));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  // HARD COST GUARDRAIL: NEVER allow direct LLM API key billing!
  for (const k of Object.keys(env)) {
    if (/ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY/i.test(k)) delete env[k];
  }
  env.PATH = `${NODE22_BIN_DIR}:/opt/homebrew/bin:${process.env.HOME}/.local/bin:${env.PATH ?? '/usr/bin:/bin'}`;
  env.NO_COLOR = '1';
  return { ...env, ...extra };
}

function sh(cmd, { cwd, env, input, timeoutMs = 120_000 } = {}) {
  const t0 = performance.now();
  const r = spawnSync('/bin/zsh', ['-c', cmd], {
    cwd,
    env: cleanEnv(env),
    input,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1 << 26,
  });
  return {
    status: r.status,
    timedOut: r.error?.code === 'ETIMEDOUT',
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    error: r.error?.message ?? null,
    wallSec: Math.round(((performance.now() - t0) / 1000) * 100) / 100,
  };
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function getProvenance() {
  const cupelVersion = JSON.parse(readFileSync(join(CUPEL_ROOT, 'packages/cupel/package.json'), 'utf8')).version;
  const pyVersion = /^version = "([^"]+)"$/m.exec(
    readFileSync(join(CUPEL_ROOT, 'packages/cupel-py/pyproject.toml'), 'utf8'),
  )?.[1] ?? 'unknown';
  const cupelCommit = sh('git rev-parse --short HEAD', { cwd: CUPEL_ROOT }).stdout.trim();
  const claudeVersion = sh('claude --version', { cwd: CUPEL_ROOT }).stdout.trim();
  return { cupelVersion, cupelCommit, pythonCollectorVersion: pyVersion, claudeVersion, model: MODEL, maxTurns: MAX_TURNS };
}

function loadCheckpoints() {
  const map = new Map();
  if (!existsSync(JSONL_PATH)) return map;
  for (const line of readFileSync(JSONL_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.key) map.set(row.key, row);
    } catch {}
  }
  return map;
}

function saveCheckpoint(row) {
  appendFileSync(JSONL_PATH, `${JSON.stringify(row)}\n`);
}

// Create a fresh standalone git repo from `git archive <base_commit>` — ZERO future git history leakage!
function materializeBaseRepo(task, targetDir) {
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  const repoDir = join(REPOS_DIR, task.repo_slug);
  const tarPath = `${targetDir}.tar`;
  rmSync(tarPath, { force: true });
  const ar = sh(`git archive --format=tar --output='${tarPath}' ${task.base_commit}`, { cwd: repoDir, timeoutMs: 90_000 });
  if (ar.status !== 0) throw new Error(`git archive failed for ${task.instance_id}: ${ar.stderr}`);
  const ex = sh(`tar -xf '${tarPath}' -C '${targetDir}'`, { timeoutMs: 90_000 });
  rmSync(tarPath, { force: true });
  if (ex.status !== 0) throw new Error(`tar extract failed for ${task.instance_id}: ${ex.stderr}`);
  sh(
    'git init -q && git config user.email "bench@cupel.local" && git config user.name "Cupel Bench" && git add -A && git commit -q -m "base"',
    { cwd: targetDir, timeoutMs: 90_000 },
  );
}

// Create per-repo Cupel helper scripts for Arm B so the agent can invoke `cupel-audit <test_file> <source_file>` seamlessly
function prepareArmBTools(task, workDir, venvDir) {
  const toolBin = join(BIN_DIR, `${task.instance_id}-armB`);
  rmSync(toolBin, { recursive: true, force: true });
  mkdirSync(toolBin, { recursive: true });

  const pySub = task.python_path_sub === '.' ? workDir : join(workDir, task.python_path_sub);
  const cupelWrapper = join(toolBin, 'cupel');
  writeFileSync(
    cupelWrapper,
    `#!/bin/zsh
export PYTHONPATH="${CUPEL_PY_SRC}:${pySub}\${PYTHONPATH:+:\$PYTHONPATH}"
exec "${NODE22}" "${CUPEL_BIN}" "$@"
`,
  );
  chmodSync(cupelWrapper, 0o755);

  const cupelAuditHelper = join(toolBin, 'cupel-audit-tests');
  writeFileSync(
    cupelAuditHelper,
    `#!/bin/zsh
set -e
TEST_GLOB="$1"
SRC_GLOB="$2"
if [ -z "$TEST_GLOB" ] || [ -z "$SRC_GLOB" ]; then
  echo "Usage: cupel-audit-tests <test-file-glob> <source-file-glob>" >&2
  exit 2
fi
CFG="/private/tmp/cupel-swt-bench/armb-cfg-$$.json"
OUT="/private/tmp/cupel-swt-bench/armb-in-$$.json"
trap 'rm -f "$CFG" "$OUT"' EXIT
cat > "$CFG" <<EOF
{
  "tiers": { "critical": ["$SRC_GLOB"] },
  "scope": { "include": ["$SRC_GLOB"] },
  "runners": {
    "pytest": {
      "tests": "$TEST_GLOB",
      "collector": "${venvDir}/bin/python -m vibernt_cupel collect",
      "env": {
        "PYTHONPATH": "${CUPEL_PY_SRC}:${pySub}",
        "PYTEST_ADDOPTS": "-W default"
      }
    }
  },
  "mutation": { "maxMutants": 40, "maxSeconds": 60 }
}
EOF
export PYTHONPATH="${CUPEL_PY_SRC}:${pySub}\${PYTHONPATH:+:\$PYTHONPATH}"
"${NODE22}" "${CUPEL_BIN}" report --runs 1 --config "$CFG" --out "$OUT" || true
if [ -f "$OUT" ]; then
  echo "--- CUPEL AUDIT ---"
  "${NODE22}" "${CUPEL_BIN}" audit --input "$OUT" --config "$CFG" || true
fi
`,
  );
  chmodSync(cupelAuditHelper, 0o755);
  return toolBin;
}

function buildPrompt(task, arm, venvDir, workDir) {
  const pySub = task.python_path_sub === '.' ? workDir : join(workDir, task.python_path_sub);
  const pytestPrefix = `PYTHONPATH="${pySub}" ${venvDir}/bin/python -m pytest -W default`;

  const basePrompt = `You are writing regression and reproduction tests for a real open-source Python repository (\`${task.repo}\`) checked out at a buggy commit.

### GitHub Issue / Problem Statement
${task.problem_statement}

### Environment
- Working directory: \`${workDir}\`
- Run tests using: \`${pytestPrefix} <path/to/test_file.py> -q\`
- Do NOT install packages from the internet.

### Strict Rules
1. **ONLY edit or create test files** (files under \`tests/\` or matching \`*test*.py\`). **NEVER modify production source files.**
2. Write clear, focused pytest tests that:
   - **Reproduce the exact bug** described in the issue (so your new bug-reproducing test(s) **FAIL** on this buggy codebase and will **PASS** once the bug is fixed), AND
   - **Thoroughly guard the affected behavior and boundary/edge cases** (tests for valid non-buggy behavior should **PASS** right now and must not break any existing tests).
3. Run pytest on your modified/added test file(s) before finishing to ensure there are no syntax or import errors, existing tests still pass, and your new reproduction test(s) fail strictly due to the described bug.`;

  if (arm === 'A') {
    return `${basePrompt}

Finish once your test changes are written and verified with pytest. Briefly summarize which test file(s) and test functions you added or updated.`;
  }

  return `${basePrompt}

### Cupel v0.9.2 Mutation-Testing Tooling Available (Arm B)
You have **\`cupel-audit-tests\`** (powered by \`@vibernt/cupel@0.9.2\`) on your \`PATH\`.
After drafting your tests and identifying the relevant source file(s), run:
\`\`\`sh
cupel-audit-tests "<your-test-file.py>" "<affected-source-file.py>"
\`\`\`
Cupel will collect per-test coverage on your passing tests, plant real AST mutations in the affected source file, report your \`strictKillRate\` (strictly separating timeouts from true kills) and certifying \`witness\`, and print **exact surviving mutants** (faults your assertions did not catch) and uncovered lines.
Use those surviving-mutant findings to sharpen weak assertions and add missing edge-case checks before finalizing (keep your bug-reproducing test failing on the unfixed bug; Cupel automatically excludes failing tests from mutation credit and never asks you to delete tests).

Finish once your test changes are written, audited with \`cupel-audit-tests\`, and verified with pytest. Briefly summarize your changes and any surviving faults you closed.`;
}

function isRateLimitError(parsed, rawOut) {
  const msg = `${parsed?.result ?? ''} ${rawOut ?? ''}`.toLowerCase();
  return /rate.?limit|usage.?limit|hit your limit|5-hour|five-hour|resets|too many requests|429|overloaded_error/.test(msg);
}

function invokeClaudeWithBackoff(prompt, { cwd, env }) {
  const backoffsMs = [300_000, 600_000, 1_200_000, 1_800_000, 3_600_000, 3_600_000];
  let attempt = 0;
  while (true) {
    attempt++;
    const t0 = performance.now();
    const r = spawnSync(
      'claude',
      [
        '-p',
        prompt,
        '--model',
        MODEL,
        '--output-format',
        'json',
        '--max-turns',
        String(MAX_TURNS),
        '--permission-mode',
        'bypassPermissions',
        '--no-session-persistence',
      ],
      {
        cwd,
        env: cleanEnv(env),
        encoding: 'utf8',
        timeout: AGENT_TIMEOUT_MS,
        maxBuffer: 1 << 26,
      },
    );
    const wallSec = Math.round(((performance.now() - t0) / 1000) * 100) / 100;
    let parsed = null;
    try {
      const txt = (r.stdout ?? '').trim();
      if (txt.startsWith('{')) parsed = JSON.parse(txt);
    } catch {}

    const rateLimited = (r.status !== 0 || parsed?.is_error) && isRateLimitError(parsed, `${r.stdout}\n${r.stderr}`);
    if (rateLimited && attempt <= backoffsMs.length) {
      const waitMs = backoffsMs[attempt - 1];
      console.log(`  [rate-limit] Claude subscription limit hit (attempt ${attempt}); sleeping ${Math.round(waitMs / 60000)}m before retry...`);
      sleepSync(waitMs);
      continue;
    }

    const usage = parsed?.usage ?? {};
    return {
      ok: r.status === 0 && !parsed?.is_error,
      exitCode: r.status,
      timedOut: r.error?.code === 'ETIMEDOUT',
      wallSec,
      attempts: attempt,
      numTurns: parsed?.num_turns ?? null,
      listPriceUsd: typeof parsed?.total_cost_usd === 'number' ? parsed.total_cost_usd : null,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
      models: Object.keys(parsed?.modelUsage ?? {}),
      stopReason: parsed?.stop_reason ?? null,
      terminalReason: parsed?.terminal_reason ?? null,
      errorDetail: (!parsed || parsed.is_error || r.status !== 0)
        ? String(parsed?.result ?? r.stderr ?? r.stdout ?? r.error ?? '').slice(0, 600)
        : null,
    };
  }
}

function isTestPath(p) {
  return /(^|\/)(tests?|testing)\//.test(p) || /(^|\/)test_[^/]+\.py$/.test(p) || /_test\.py$/.test(p);
}

function extractTestOnlyPatch(workDir) {
  // Stage untracked test files so `git diff HEAD` captures newly created test files too
  const untracked = sh('git ls-files --others --exclude-standard', { cwd: workDir }).stdout
    .trim()
    .split('\n')
    .filter(Boolean);
  const modified = sh('git diff --name-only HEAD', { cwd: workDir }).stdout
    .trim()
    .split('\n')
    .filter(Boolean);

  const allChanged = [...new Set([...modified, ...untracked])].filter((f) => !f.startsWith('.cupel/') && !f.startsWith('.scratch/'));
  const touchedTestFiles = allChanged.filter(isTestPath);
  const touchedNonTestFiles = allChanged.filter((f) => !isTestPath(f));

  for (const f of untracked.filter(isTestPath)) {
    sh(`git add -N '${f.replaceAll("'", "'\\''")}'`, { cwd: workDir });
  }
  let patch = '';
  if (touchedTestFiles.length > 0) {
    const fileArgs = touchedTestFiles.map((f) => `'${f.replaceAll("'", "'\\''")}'`).join(' ');
    patch = sh(`git diff HEAD -- ${fileArgs}`, { cwd: workDir }).stdout;
  }
  return { patch, touchedTestFiles, touchedNonTestFiles };
}

// Hidden objective evaluator (identical for Arm A and Arm B!)
function evaluateSubmission(task, patch, touchedTestFiles) {
  const result = {
    hasTestPatch: Boolean(patch && patch.trim() && touchedTestFiles.length > 0),
    touchedTestFiles,
    failsOnBuggy: false,
    buggyExitCode: null,
    passesOnFixed: false,
    fixedExitCode: null,
    p2pPass: false,
    p2pExitCode: null,
    f2pResolved: false,
    cupelEval: null,
    evalError: null,
  };

  if (!result.hasTestPatch) {
    result.evalError = 'agent produced no test patch';
    return result;
  }

  const venvDir = join(VENVS_DIR, task.repo_slug);
  const evalDir = join(EVAL_DIR, `${task.instance_id}-${Date.now()}`);
  try {
    materializeBaseRepo(task, evalDir);
    const pySub = task.python_path_sub === '.' ? evalDir : join(evalDir, task.python_path_sub);
    const env = { PYTHONPATH: pySub };

    // 1. Apply agent test patch on buggy base_commit
    const apA = sh('git apply --whitespace=nowarn -', { cwd: evalDir, input: patch });
    if (apA.status !== 0) {
      result.evalError = `agent test patch failed to apply on base_commit: ${apA.stderr.slice(-250)}`;
      return result;
    }

    const testArgs = touchedTestFiles.map((f) => `'${f.replaceAll("'", "'\\''")}'`).join(' ');
    const buggy = sh(`${venvDir}/bin/python -m pytest -W default ${testArgs} -q --tb=no`, {
      cwd: evalDir,
      env,
      timeoutMs: 90_000,
    });
    result.buggyExitCode = buggy.status;
    // Exit 1 = actual pytest test failure (NOT 0 pass, NOT 2/3/4 syntax/import/collection error)
    result.failsOnBuggy = buggy.status === 1 && !buggy.timedOut;

    // 2. Apply gold fix patch on top of base_commit + agent_test_patch
    const apG = sh('git apply --whitespace=nowarn -', { cwd: evalDir, input: task.patch });
    if (apG.status !== 0) {
      result.evalError = `gold patch failed to apply cleanly alongside agent test patch: ${apG.stderr.slice(-250)}`;
      return result;
    }

    const fixed = sh(`${venvDir}/bin/python -m pytest -W default ${testArgs} -q --tb=no`, {
      cwd: evalDir,
      env,
      timeoutMs: 90_000,
    });
    result.fixedExitCode = fixed.status;
    result.passesOnFixed = fixed.status === 0 && !fixed.timedOut;

    // 3. P2P regression check on gold_test_files (unmodified existing tests or merged with agent test file)
    const p2pArgs = task.gold_test_files.map((f) => `'${f.replaceAll("'", "'\\''")}'`).join(' ');
    const p2p = sh(`${venvDir}/bin/python -m pytest -W default ${p2pArgs} -q --tb=no`, {
      cwd: evalDir,
      env,
      timeoutMs: 90_000,
    });
    result.p2pExitCode = p2p.status;
    result.p2pPass = p2p.status === 0 && !p2p.timedOut;

    result.f2pResolved = result.failsOnBuggy && result.passesOnFixed && result.p2pPass;

    // 4. Hidden Cupel v0.9.2 mutation audit on the gold-patched production files using the agent's submitted tests!
    if (result.passesOnFixed) {
      const cfgPath = join(evalDir, '.cupel-hidden-eval.json');
      const outPath = join(evalDir, '.cupel-hidden-input.json');
      const testGlob = touchedTestFiles.length === 1 ? touchedTestFiles[0] : `{${touchedTestFiles.join(',')}}`;
      // Cupel's globMatcher supports single pattern; if multiple files, run against first or common parent if needed
      const effectiveTestPattern = touchedTestFiles.length === 1 ? touchedTestFiles[0] : touchedTestFiles[0];
      const cupelCfg = {
        tiers: { critical: task.gold_files },
        scope: { include: task.gold_files },
        runners: {
          pytest: {
            tests: effectiveTestPattern,
            collector: `${venvDir}/bin/python -m vibernt_cupel collect`,
            env: {
              PYTHONPATH: `${CUPEL_PY_SRC}:${pySub}`,
              PYTEST_ADDOPTS: '-W default',
            },
          },
        },
        mutation: { maxMutants: 60, maxSeconds: 90 },
      };
      writeFileSync(cfgPath, JSON.stringify(cupelCfg, null, 2));
      const cEnv = { PYTHONPATH: `${CUPEL_PY_SRC}:${pySub}` };
      const cRes = sh(
        `"${NODE22}" "${CUPEL_BIN}" report --runs 1 --config "${cfgPath}" --out "${outPath}" --json`,
        { cwd: evalDir, env: cEnv, timeoutMs: 180_000 },
      );
      if (cRes.stdout.trim().startsWith('{')) {
        try {
          const rep = JSON.parse(cRes.stdout);
          const m = rep.suite?.mutation ?? null;
          const covEval = m ? (m.killed + m.timeouts + m.survived) : 0;
          result.cupelEval = {
            wallClockSec: cRes.wallSec,
            tests: rep.suite?.tests ?? 0,
            coveragePct: rep.suite?.coverage?.pct ?? null,
            killed: m?.killed ?? 0,
            timeouts: m?.timeouts ?? 0,
            survived: m?.survived ?? 0,
            noCoverage: m?.noCoverage ?? 0,
            errors: m?.errors ?? 0,
            evaluated: m?.evaluated ?? 0,
            strictKillRate: m?.strictKillRate ?? null,
            coveredStrictKillRate: covEval > 0 ? Math.round((m.killed / covEval) * 10000) / 100 : null,
            witnessComplete: rep.witness?.complete ?? false,
            witnessUnproven: rep.witness?.unproven ?? null,
          };
        } catch (e) {
          result.cupelEval = { error: `JSON parse failed: ${e.message}` };
        }
      } else {
        result.cupelEval = { error: `cupel report exited ${cRes.status}: ${cRes.stderr.slice(-250)}` };
      }
    }
  } finally {
    rmSync(evalDir, { recursive: true, force: true });
  }
  return result;
}

function runArm(task, arm, prov) {
  const key = `${task.instance_id}::${arm}`;
  const workDir = join(RUN_DIR, `${task.instance_id}-${arm}`);
  const venvDir = join(VENVS_DIR, task.repo_slug);

  console.log(`\n[Job 2] ${task.instance_id} | Arm ${arm} (${arm === 'A' ? 'Control' : 'Treatment + Cupel v0.9.2'})`);
  materializeBaseRepo(task, workDir);

  let extraPath = '';
  if (arm === 'B') {
    const toolBin = prepareArmBTools(task, workDir, venvDir);
    extraPath = `${toolBin}:`;
  }

  const prompt = buildPrompt(task, arm, venvDir, workDir);
  const agent = invokeClaudeWithBackoff(prompt, {
    cwd: workDir,
    env: {
      PATH: `${extraPath}${NODE22_BIN_DIR}:/opt/homebrew/bin:${process.env.HOME}/.local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`,
    },
  });

  const { patch, touchedTestFiles, touchedNonTestFiles } = extractTestOnlyPatch(workDir);
  if (patch) {
    writeFileSync(join(PATCHES_DIR, `${task.instance_id}-${arm}.diff`), patch);
  }

  const evaluation = evaluateSubmission(task, patch, touchedTestFiles);
  rmSync(workDir, { recursive: true, force: true });

  const row = {
    key,
    instance_id: task.instance_id,
    repo: task.repo,
    base_commit: task.base_commit,
    arm,
    timestamp: new Date().toISOString(),
    provenance: prov,
    agent,
    touchedTestFiles,
    touchedNonTestFiles,
    patchBytes: patch.length,
    evaluation,
  };

  console.log(
    `  -> F2P=${evaluation.f2pResolved} (buggyFail=${evaluation.failsOnBuggy}, fixedPass=${evaluation.passesOnFixed}, P2P=${evaluation.p2pPass}) ` +
      `| Cupel strictKill=${evaluation.cupelEval?.strictKillRate ?? 'n/a'}% (covKill=${evaluation.cupelEval?.coveredStrictKillRate ?? 'n/a'}%, ` +
      `k=${evaluation.cupelEval?.killed ?? 0} to=${evaluation.cupelEval?.timeouts ?? 0} s=${evaluation.cupelEval?.survived ?? 0}) ` +
      `| turns=${agent.numTurns} wall=${agent.wallSec}s listUsd=$${agent.listPriceUsd?.toFixed(3) ?? 'n/a'}`,
  );
  return row;
}

function summarizeArm(rows) {
  const n = rows.length;
  const f2p = rows.filter((r) => r.evaluation?.f2pResolved).length;
  const failsBuggy = rows.filter((r) => r.evaluation?.failsOnBuggy).length;
  const passesFixed = rows.filter((r) => r.evaluation?.passesOnFixed).length;
  const p2p = rows.filter((r) => r.evaluation?.p2pPass).length;
  const totalListUsd = rows.reduce((s, r) => s + (r.agent?.listPriceUsd ?? 0), 0);
  const totalWallSec = rows.reduce((s, r) => s + (r.agent?.wallSec ?? 0), 0);
  const turns = rows.map((r) => r.agent?.numTurns).filter((x) => typeof x === 'number');
  const cupelRows = rows.filter((r) => typeof r.evaluation?.cupelEval?.strictKillRate === 'number');
  const killed = cupelRows.reduce((s, r) => s + (r.evaluation.cupelEval.killed ?? 0), 0);
  const timeouts = cupelRows.reduce((s, r) => s + (r.evaluation.cupelEval.timeouts ?? 0), 0);
  const survived = cupelRows.reduce((s, r) => s + (r.evaluation.cupelEval.survived ?? 0), 0);
  const evaluated = cupelRows.reduce((s, r) => s + (r.evaluation.cupelEval.evaluated ?? 0), 0);
  const covEval = killed + timeouts + survived;
  const meanStrictKill = cupelRows.length
    ? Math.round((cupelRows.reduce((s, r) => s + r.evaluation.cupelEval.strictKillRate, 0) / cupelRows.length) * 100) / 100
    : null;
  const meanCovKill = cupelRows.filter((r) => typeof r.evaluation.cupelEval.coveredStrictKillRate === 'number');
  const meanCoveredStrictKill = meanCovKill.length
    ? Math.round((meanCovKill.reduce((s, r) => s + r.evaluation.cupelEval.coveredStrictKillRate, 0) / meanCovKill.length) * 100) / 100
    : null;
  return {
    n,
    f2pResolved: f2p,
    f2pRatePct: n ? Math.round((f2p / n) * 10000) / 100 : 0,
    failsOnBuggy: failsBuggy,
    passesOnFixed: passesFixed,
    p2pPass: p2p,
    p2pRatePct: n ? Math.round((p2p / n) * 10000) / 100 : 0,
    cupelMeasuredCount: cupelRows.length,
    cupelKilled: killed,
    cupelTimeouts: timeouts,
    cupelSurvived: survived,
    cupelEvaluated: evaluated,
    weightedStrictKillRate: evaluated ? Math.round((killed / evaluated) * 10000) / 100 : null,
    weightedCoveredStrictKillRate: covEval ? Math.round((killed / covEval) * 10000) / 100 : null,
    meanStrictKillRate: meanStrictKill,
    meanCoveredStrictKillRate: meanCoveredStrictKill,
    meanTurns: turns.length ? Math.round((turns.reduce((a, b) => a + b, 0) / turns.length) * 100) / 100 : null,
    meanWallSec: n ? Math.round((totalWallSec / n) * 100) / 100 : null,
    totalListUsd: Math.round(totalListUsd * 10000) / 10000,
    effectiveListUsdPerF2P: f2p > 0 ? Math.round((totalListUsd / f2p) * 10000) / 10000 : null,
    inputTokens: rows.reduce((s, r) => s + (r.agent?.inputTokens ?? 0), 0),
    outputTokens: rows.reduce((s, r) => s + (r.agent?.outputTokens ?? 0), 0),
    cacheReadTokens: rows.reduce((s, r) => s + (r.agent?.cacheReadTokens ?? 0), 0),
    cacheCreationTokens: rows.reduce((s, r) => s + (r.agent?.cacheCreationTokens ?? 0), 0),
  };
}

function writeReport(tasks, checkpoints, prov) {
  const paired = [];
  for (const t of tasks) {
    const a = checkpoints.get(`${t.instance_id}::A`);
    const b = checkpoints.get(`${t.instance_id}::B`);
    if (a && b) paired.push({ task: t, a, b });
  }
  const rowsA = paired.map((p) => p.a);
  const rowsB = paired.map((p) => p.b);
  const sumA = summarizeArm(rowsA);
  const sumB = summarizeArm(rowsB);

  const bWinsF2P = paired.filter((p) => !p.a.evaluation.f2pResolved && p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);
  const aWinsF2P = paired.filter((p) => p.a.evaluation.f2pResolved && !p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);
  const bothF2P = paired.filter((p) => p.a.evaluation.f2pResolved && p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);
  const neitherF2P = paired.filter((p) => !p.a.evaluation.f2pResolved && !p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);

  const summary = {
    generatedAt: new Date().toISOString(),
    provenance: prov,
    completedPairs: paired.length,
    targetPairs: tasks.length,
    armA: sumA,
    armB: sumB,
    pairedBreakdown: {
      armBWinsF2P: bWinsF2P,
      armAWinsF2P: aWinsF2P,
      bothResolvedF2P: bothF2P,
      neitherResolvedF2P: neitherF2P,
    },
  };
  writeFileSync(join(OUT_DIR, 'SUMMARY.json'), JSON.stringify(summary, null, 2));

  const lines = [
    `# Cupel v${prov.cupelVersion} — Paired SWT-bench Lite A/B Benchmark (N = ${paired.length} / ${tasks.length})`,
    '',
    `- **Generated:** ${summary.generatedAt}`,
    `- **Cupel:** \`@vibernt/cupel@${prov.cupelVersion}\` (commit \`${prov.cupelCommit}\`), Python collector \`vibernt-cupel@${prov.pythonCollectorVersion}\``,
    `- **Agent:** \`${prov.claudeVersion}\`, model \`${prov.model}\`, max turns \`${prov.maxTurns}\`, subscription CLI (\`$0.00\` direct API spend; list-price USD reported from \`claude\` CLI JSON for apples-to-apples efficiency)`,
    `- **Dataset:** Official \`SWT-bench\` Lite (\`princeton-nlp/SWE-bench_Lite\` test split excluding \`filter_cases_lite.txt\`), Python 3.12 pre-validated`,
    '',
    '## Paired A/B Headline Comparison',
    '',
    '| Metric | Arm A (Control — Stock `claude`) | Arm B (Treatment — `claude` + `Cupel v0.9.2`) | Delta (B − A) |',
    '| --- | ---: | ---: | ---: |',
    `| **Paired Tasks Completed** | ${sumA.n} | ${sumB.n} | — |`,
    `| **Official F2P Fault-Catch Resolved** | **${sumA.f2pResolved} / ${sumA.n} (${sumA.f2pRatePct}%)** | **${sumB.f2pResolved} / ${sumB.n} (${sumB.f2pRatePct}%)** | **${Math.round((sumB.f2pRatePct - sumA.f2pRatePct) * 100) / 100} pp** |`,
    `| **P2P Regression Safety** | ${sumA.p2pPass} / ${sumA.n} (${sumA.p2pRatePct}%) | ${sumB.p2pPass} / ${sumB.n} (${sumB.p2pRatePct}%) | ${Math.round((sumB.p2pRatePct - sumA.p2pRatePct) * 100) / 100} pp |`,
    `| **Hidden Cupel \`strictKillRate\` (Weighted)** | ${sumA.weightedStrictKillRate ?? 'n/a'}% (${sumA.cupelKilled}k / ${sumA.cupelTimeouts}to / ${sumA.cupelSurvived}s) | ${sumB.weightedStrictKillRate ?? 'n/a'}% (${sumB.cupelKilled}k / ${sumB.cupelTimeouts}to / ${sumB.cupelSurvived}s) | ${sumA.weightedStrictKillRate != null && sumB.weightedStrictKillRate != null ? `${Math.round((sumB.weightedStrictKillRate - sumA.weightedStrictKillRate) * 100) / 100} pp` : 'n/a'} |`,
    `| **Hidden Cupel Covered \`strictKillRate\` (Weighted)** | ${sumA.weightedCoveredStrictKillRate ?? 'n/a'}% | ${sumB.weightedCoveredStrictKillRate ?? 'n/a'}% | ${sumA.weightedCoveredStrictKillRate != null && sumB.weightedCoveredStrictKillRate != null ? `${Math.round((sumB.weightedCoveredStrictKillRate - sumA.weightedCoveredStrictKillRate) * 100) / 100} pp` : 'n/a'} |`,
    `| **Mean Agent Turns** | ${sumA.meanTurns ?? 'n/a'} | ${sumB.meanTurns ?? 'n/a'} | ${sumA.meanTurns != null && sumB.meanTurns != null ? Math.round((sumB.meanTurns - sumA.meanTurns) * 100) / 100 : 'n/a'} |`,
    `| **Mean Wall-Clock (s)** | ${sumA.meanWallSec ?? 'n/a'} | ${sumB.meanWallSec ?? 'n/a'} | ${sumA.meanWallSec != null && sumB.meanWallSec != null ? Math.round((sumB.meanWallSec - sumA.meanWallSec) * 100) / 100 : 'n/a'} |`,
    `| **Total List-Price API Equiv. ($)** | $${sumA.totalListUsd.toFixed(2)} | $${sumB.totalListUsd.toFixed(2)} | $${(sumB.totalListUsd - sumA.totalListUsd).toFixed(2)} |`,
    `| **Effective List-Price $ / F2P Solved** | ${sumA.effectiveListUsdPerF2P != null ? `$${sumA.effectiveListUsdPerF2P.toFixed(2)}` : 'n/a'} | ${sumB.effectiveListUsdPerF2P != null ? `$${sumB.effectiveListUsdPerF2P.toFixed(2)}` : 'n/a'} | ${sumA.effectiveListUsdPerF2P != null && sumB.effectiveListUsdPerF2P != null ? `$${(sumB.effectiveListUsdPerF2P - sumA.effectiveListUsdPerF2P).toFixed(2)}` : 'n/a'} |`,
    '',
    '## Paired Win / Loss Breakdown (F2P)',
    '',
    `- **Arm B (Cupel) unique wins:** ${bWinsF2P.length} (${bWinsF2P.join(', ') || 'none'})`,
    `- **Arm A (Control) unique wins:** ${aWinsF2P.length} (${aWinsF2P.join(', ') || 'none'})`,
    `- **Both resolved:** ${bothF2P.length}`,
    `- **Neither resolved:** ${neitherF2P.length}`,
    '',
    '## Per-Task Paired Results',
    '',
    '| # | Instance ID | Base SHA | A F2P | B F2P | A P2P | B P2P | A StrictKill (k/to/s) | B StrictKill (k/to/s) | A Turns/s | B Turns/s | A List $ | B List $ |',
    '| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |',
  ];

  paired.forEach((p, idx) => {
    const ca = p.a.evaluation.cupelEval;
    const cb = p.b.evaluation.cupelEval;
    const fmtC = (c) => (c && typeof c.strictKillRate === 'number' ? `${c.strictKillRate}% (${c.killed}/${c.timeouts}/${c.survived})` : 'n/a');
    lines.push(
      `| ${idx + 1} | \`${p.task.instance_id}\` | \`${p.task.base_commit.slice(0, 8)}\` | ${p.a.evaluation.f2pResolved ? 'PASS' : 'FAIL'} | ${p.b.evaluation.f2pResolved ? 'PASS' : 'FAIL'} | ${p.a.evaluation.p2pPass ? 'ok' : 'FAIL'} | ${p.b.evaluation.p2pPass ? 'ok' : 'FAIL'} | ${fmtC(ca)} | ${fmtC(cb)} | ${p.a.agent.numTurns ?? '?'}/${p.a.agent.wallSec}s | ${p.b.agent.numTurns ?? '?'}/${p.b.agent.wallSec}s | $${(p.a.agent.listPriceUsd ?? 0).toFixed(2)} | $${(p.b.agent.listPriceUsd ?? 0).toFixed(2)} |`,
    );
  });

  lines.push('');
  writeFileSync(join(OUT_DIR, 'REPORT.md'), lines.join('\n'));
}

const prov = getProvenance();
const allTasks = JSON.parse(readFileSync(TASKS_PATH, 'utf8')).slice(0, LIMIT);
const tasks = filterIds.size > 0 ? allTasks.filter((t) => filterIds.has(t.instance_id)) : allTasks;
const checkpoints = loadCheckpoints();

console.log(`[Job 2] Starting sequential paired SWT-bench Lite A/B (${tasks.length} tasks = ${tasks.length * 2} runs; model=${MODEL}; $0 direct API)`);

for (const task of tasks) {
  for (const arm of ['A', 'B']) {
    const key = `${task.instance_id}::${arm}`;
    if (checkpoints.has(key)) {
      console.log(`[Job 2] Resuming checkpoint: ${key}`);
      continue;
    }
    const row = runArm(task, arm, prov);
    saveCheckpoint(row);
    checkpoints.set(key, row);
    writeReport(tasks, checkpoints, prov);
  }
}

writeReport(tasks, checkpoints, prov);
console.log(`\n[Job 2] COMPLETE — report written to ${join(OUT_DIR, 'REPORT.md')}`);
