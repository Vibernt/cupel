#!/usr/bin/env node
// Official swtbench.com-submittable 3-Tier Paired SWT-bench Lite A/B Runner
//   Arm A (Control): Stock `claude` CLI (`--setting-sources "" --strict-mcp-config --no-session-persistence`)
//   Arm B (Treatment): Identical `claude` CLI + upgraded Cupel v0.10.0 (`--agent` pointer output +
//                      .cupel/cache.json SHA-256 cache + stratified per-file/fault-class sampling + git churn)
//
// Emits official swtbench.com predictions.jsonl directly from task #1 onward:
//   {"instance_id": "...", "model_name_or_path": "...", "model_patch": "<test-only diff>", "full_output": "<trace>"}
//
// Performance & Guardrails:
//   - Async `spawn` worker pool (`--workers=4` default; `--workers=1` for strict sequential)
//   - Single cached base checkout per task (`/private/tmp/cupel-swt-bench/base-cache/<id>`) + macOS APFS `cp -cR`
//   - $0.00 direct API spend (ANTHROPIC_API_KEY explicitly unset; subscription OAuth CLI only)
//   - Zero data leakage (fresh standalone `git archive <base_commit>` repo; gold patch never present in agent workdir)
//   - Serialized atomic per-arm JSONL checkpoints + clean auto-pause (exit 75) on Claude OAuth rate limit

import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CUPEL_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CUPEL_BIN = join(CUPEL_ROOT, 'packages/cupel/bin/cupel.mjs');
const CUPEL_PY_SRC = join(CUPEL_ROOT, 'packages/cupel-py/src');
const WORK = '/private/tmp/cupel-swt-bench';
const REPOS_DIR = join(WORK, 'repos');
const BASE_CACHE_DIR = join(WORK, 'base-cache');
const VENVS_DIR = join(WORK, 'venvs');
const RUN_DIR = join(WORK, 'runs');
const EVAL_DIR = join(WORK, 'eval');
const BIN_DIR = join(WORK, 'bin');

const NODE22 = existsSync('/opt/homebrew/opt/node@22/bin/node')
  ? '/opt/homebrew/opt/node@22/bin/node'
  : process.execPath;
const NODE22_BIN_DIR = dirname(NODE22);

const EXIT_RATE_LIMITED = 75;

const args = process.argv.slice(2);
const argVal = (prefix, fallback) => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};
const MODEL = argVal('--model=', 'haiku');
const TASKS_ARG = argVal('--tasks=', 'tasks_30.json');
const TASKS_PATH = TASKS_ARG.startsWith('/') ? TASKS_ARG : fileURLToPath(new URL(`./${TASKS_ARG}`, import.meta.url));
const LIMIT = Number(argVal('--limit=', '30'));
const ARM_FILTER = argVal('--arm=', 'both').toUpperCase(); // 'A', 'B', or 'BOTH'
const MAX_TURNS = Number(argVal('--max-turns=', '18'));
const WORKERS = Math.max(1, Number(argVal('--workers=', '4')));
const RELEASE_TAG = argVal('--release-tag=', 'v0.10.0');
const SKIP_LOCAL_EVAL = args.includes('--skip-local-eval');
const OUT_BASE = join(CUPEL_ROOT, `bench/results/swt-bench-ab-${RELEASE_TAG}`, MODEL);
const PATCHES_DIR = join(OUT_BASE, 'patches');
const TRACES_DIR = join(OUT_BASE, 'traces');
const PRED_DIR = join(OUT_BASE, 'predictions');
const JSONL_PATH = join(OUT_BASE, 'results.jsonl');
const AGENT_TIMEOUT_MS = 360_000;
const filterIds = new Set(args.filter((a) => !a.startsWith('--')));

const MODEL_LABEL_MAP = {
  haiku: 'claude-haiku-5.5',
  sonnet: 'claude-sonnet-5.5',
  opus: 'claude-opus-5.5',
};
const MODEL_LABEL_A = MODEL_LABEL_MAP[MODEL] ?? `claude-${MODEL}`;
const MODEL_LABEL_B = `${MODEL_LABEL_A}+cupel-${RELEASE_TAG.replace(/^v/, '')}`;

for (const d of [OUT_BASE, PATCHES_DIR, TRACES_DIR, PRED_DIR, BASE_CACHE_DIR, RUN_DIR, EVAL_DIR, BIN_DIR]) {
  mkdirSync(d, { recursive: true });
}

let uniqueSeq = 0;

function redactHome(text) {
  const home = process.env.HOME;
  return home ? String(text ?? '').replaceAll(home, '~') : String(text ?? '');
}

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

function shSync(cmd, { cwd, env, input, timeoutMs = 120_000 } = {}) {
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

function spawnAsync(command, argv, { cwd, env, input, timeoutMs = 120_000 } = {}) {
  return new Promise((resolvePromise) => {
    const t0 = performance.now();
    const child = spawn(command, argv, {
      cwd,
      env: cleanEnv(env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const outChunks = [];
    const errChunks = [];
    let timedOut = false;
    let settled = false;
    let errMsg = null;

    const timer = timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGTERM'); } catch {}
        setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000).unref();
      }, timeoutMs)
      : null;

    child.stdout.on('data', (chunk) => outChunks.push(chunk));
    child.stderr.on('data', (chunk) => errChunks.push(chunk));
    child.on('error', (err) => { errMsg = err.message; });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise({
        status: timedOut ? null : code,
        timedOut,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        error: errMsg,
        wallSec: Math.round(((performance.now() - t0) / 1000) * 100) / 100,
      });
    });

    if (input !== undefined && input !== null) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}

function sh(cmd, opts = {}) {
  return spawnAsync('/bin/zsh', ['-c', cmd], opts);
}

function getProvenance() {
  const cupelVersion = JSON.parse(readFileSync(join(CUPEL_ROOT, 'packages/cupel/package.json'), 'utf8')).version;
  const pyVersion = /^version = "([^"]+)"$/m.exec(
    readFileSync(join(CUPEL_ROOT, 'packages/cupel-py/pyproject.toml'), 'utf8'),
  )?.[1] ?? 'unknown';
  const cupelCommit = shSync('git rev-parse --short HEAD', { cwd: CUPEL_ROOT }).stdout.trim();
  const claudeVersion = shSync('claude --version', { cwd: CUPEL_ROOT }).stdout.trim();
  return {
    cupelVersion,
    cupelReleaseLabel: RELEASE_TAG,
    cupelCommit,
    pythonCollectorVersion: pyVersion,
    claudeVersion,
    tier: MODEL,
    workers: WORKERS,
    modelLabelA: MODEL_LABEL_A,
    modelLabelB: MODEL_LABEL_B,
    maxTurns: MAX_TURNS,
    antiContaminationFlags: '--setting-sources "" --strict-mcp-config --mcp-config \'{"mcpServers":{}}\' --no-session-persistence',
  };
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

function atomicWrite(targetPath, content) {
  const tmp = `${targetPath}.${process.pid}.${++uniqueSeq}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, targetPath);
}

function saveCheckpoint(row) {
  appendFileSync(JSONL_PATH, `${JSON.stringify(row)}\n`);
}

function writeOfficialPredictions(tasks, checkpoints) {
  const writeArm = (arm, label) => {
    const outPath = join(PRED_DIR, `${label}.predictions.jsonl`);
    const lines = [];
    for (const t of tasks) {
      const row = checkpoints.get(`${t.instance_id}::${arm}`);
      if (!row) continue;
      const patchPath = join(PATCHES_DIR, `${t.instance_id}-${arm}.diff`);
      const tracePath = join(TRACES_DIR, `${t.instance_id}-${arm}.json`);
      const modelPatch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '';
      const fullOutput = existsSync(tracePath) ? readFileSync(tracePath, 'utf8') : '';
      lines.push(JSON.stringify({
        instance_id: t.instance_id,
        model_name_or_path: label,
        model_patch: modelPatch,
        full_output: fullOutput,
      }));
    }
    atomicWrite(outPath, lines.length ? `${lines.join('\n')}\n` : '');
  };
  writeArm('A', MODEL_LABEL_A);
  writeArm('B', MODEL_LABEL_B);
}

// Single cached standalone git repo per task (`git archive <base_commit>` — ZERO future git history leakage!)
// Cloned per arm/eval using macOS APFS copy-on-write `cp -cR` (instant & minimal disk I/O).
const baseCachePromises = new Map();

async function ensureCachedBaseRepo(task) {
  const cacheDir = join(BASE_CACHE_DIR, `${task.instance_id}-${task.base_commit.slice(0, 12)}`);
  const marker = join(cacheDir, '.cupel-base-ready');
  if (existsSync(marker)) return cacheDir;

  if (!baseCachePromises.has(cacheDir)) {
    const p = (async () => {
      if (existsSync(marker)) return cacheDir;
      const stageDir = `${cacheDir}.stage.${process.pid}.${++uniqueSeq}`;
      const tarPath = `${stageDir}.tar`;
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(tarPath, { force: true });
      mkdirSync(stageDir, { recursive: true });
      try {
        const repoDir = join(REPOS_DIR, task.repo_slug);
        const ar = await sh(`git archive --format=tar --output='${tarPath}' ${task.base_commit}`, { cwd: repoDir, timeoutMs: 90_000 });
        if (ar.status !== 0) throw new Error(`git archive failed for ${task.instance_id}: ${ar.stderr}`);
        const ex = await sh(`tar -xf '${tarPath}' -C '${stageDir}'`, { timeoutMs: 90_000 });
        rmSync(tarPath, { force: true });
        if (ex.status !== 0) throw new Error(`tar extract failed for ${task.instance_id}: ${ex.stderr}`);
        const gi = await sh(
          'git init -q && git config user.email "bench@cupel.local" && git config user.name "Cupel Bench" && git add -A && git commit -q -m "base"',
          { cwd: stageDir, timeoutMs: 90_000 },
        );
        if (gi.status !== 0) throw new Error(`git init failed for ${task.instance_id}: ${gi.stderr}`);
        writeFileSync(join(stageDir, '.cupel-base-ready'), `${task.base_commit}\n`);
        if (!existsSync(marker)) {
          rmSync(cacheDir, { recursive: true, force: true });
          renameSync(stageDir, cacheDir);
        } else {
          rmSync(stageDir, { recursive: true, force: true });
        }
        return cacheDir;
      } catch (err) {
        rmSync(tarPath, { force: true });
        rmSync(stageDir, { recursive: true, force: true });
        throw err;
      }
    })();
    baseCachePromises.set(cacheDir, p);
  }
  return baseCachePromises.get(cacheDir);
}

async function materializeBaseRepo(task, targetDir) {
  const cacheDir = await ensureCachedBaseRepo(task);
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(dirname(targetDir), { recursive: true });
  // APFS instant copy-on-write clone on macOS (falls back to standard cp -R if non-APFS).
  let cp = await spawnAsync('/bin/cp', ['-cR', cacheDir, targetDir], { timeoutMs: 90_000 });
  if (cp.status !== 0) {
    rmSync(targetDir, { recursive: true, force: true });
    cp = await spawnAsync('/bin/cp', ['-R', cacheDir, targetDir], { timeoutMs: 120_000 });
  }
  if (cp.status !== 0) throw new Error(`cp base checkout failed for ${task.instance_id}: ${cp.stderr}`);
  rmSync(join(targetDir, '.cupel-base-ready'), { force: true });
}

// Per-task Cupel helper for Arm B using upgraded `--agent` compact pointer output + .cupel/cache.json + stratified/churn sampling
function prepareArmBTools(task, workDir, venvDir) {
  const toolBin = join(BIN_DIR, `${MODEL}-${task.instance_id}-armB-${++uniqueSeq}`);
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
  const isDjango = task.repo === 'django/django';
  if (isDjango) {
    const djangoHelperScript = `#!/bin/zsh
set -e
TEST_GLOB="$1"
SRC_GLOB="$2"
if [ -z "$TEST_GLOB" ] || [ -z "$SRC_GLOB" ]; then
  echo "Usage: cupel-audit-tests <test-file-glob> <source-file-glob>" >&2
  exit 2
fi
APP_NAME=$(echo "$TEST_GLOB" | sed -E 's|^tests/([^/]+)/.*|\\1|')
SHIM_DIR="/private/tmp/cupel-swt-bench/django-shim-$$"
CFG="/private/tmp/cupel-swt-bench/armb-cfg-$$.json"
OUT="/private/tmp/cupel-swt-bench/armb-in-$$.json"
mkdir -p "$SHIM_DIR"
trap 'rm -rf "$SHIM_DIR" "$CFG" "$OUT"' EXIT
cat > "$SHIM_DIR/cupel_django_settings.py" <<'PYEOF'
import os
from test_sqlite import *
SECRET_KEY = globals().get("SECRET_KEY", "cupel-bench-secret-key")
INSTALLED_APPS = list(globals().get("INSTALLED_APPS", []))
for base_app in [
    "django.contrib.contenttypes",
    "django.contrib.auth",
    "django.contrib.sites",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.admin.apps.SimpleAdminConfig",
    "django.contrib.staticfiles",
]:
    if base_app not in INSTALLED_APPS:
        INSTALLED_APPS.append(base_app)
app = os.environ.get("CUPEL_DJANGO_APP", "").strip()
if app and app not in INSTALLED_APPS and os.path.isdir(os.path.join(os.getcwd(), "tests", app)):
    INSTALLED_APPS.append(app)
PYEOF
cat > "$CFG" <<EOF
{
  "tiers": { "critical": ["$SRC_GLOB"] },
  "scope": { "include": ["$SRC_GLOB"] },
  "runners": {
    "pytest": {
      "tests": "$TEST_GLOB",
      "collector": "${venvDir}/bin/python -m vibernt_cupel collect",
      "env": {
        "PYTHONPATH": "${CUPEL_PY_SRC}:$SHIM_DIR:${workDir}/tests:${pySub}",
        "DJANGO_SETTINGS_MODULE": "cupel_django_settings",
        "CUPEL_DJANGO_APP": "$APP_NAME",
        "PYTEST_ADDOPTS": "-W default --ds=cupel_django_settings --no-migrations"
      }
    }
  },
  "mutation": { "maxMutants": 30, "maxSeconds": 45 }
}
EOF
export PYTHONPATH="${CUPEL_PY_SRC}:$SHIM_DIR:${workDir}/tests:${pySub}\${PYTHONPATH:+:\$PYTHONPATH}"
"${NODE22}" "${CUPEL_BIN}" report --runs 1 --config "$CFG" --out "$OUT" --agent --quiet || true
`;
    writeFileSync(cupelAuditHelper, djangoHelperScript);
  } else {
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
  "mutation": { "maxMutants": 30, "maxSeconds": 45 }
}
EOF
export PYTHONPATH="${CUPEL_PY_SRC}:${pySub}\${PYTHONPATH:+:\$PYTHONPATH}"
"${NODE22}" "${CUPEL_BIN}" report --runs 1 --config "$CFG" --out "$OUT" --agent --quiet || true
`,
    );
  }
  chmodSync(cupelAuditHelper, 0o755);
  return toolBin;
}

function buildPrompt(task, arm, venvDir, workDir) {
  const pySub = task.python_path_sub === '.' ? workDir : join(workDir, task.python_path_sub);
  const isDjango = task.repo === 'django/django';
  const testRunHint = isDjango
    ? `\`PYTHONPATH="${pySub}" ${venvDir}/bin/python tests/runtests.py <test_module_or_label> --verbosity=1\` (for example \`tests/runtests.py auth_tests.test_views\`)`
    : `\`PYTHONPATH="${pySub}" ${venvDir}/bin/python -m pytest -W default <path/to/test_file.py> -q\``;
  const compiledNote = ['scikit-learn/scikit-learn', 'matplotlib/matplotlib', 'astropy/astropy'].includes(task.repo)
    ? '\n- Note: this repo contains compiled C/Cython extensions; if a test module cannot import locally without compiling, verify syntax with `python -m py_compile` and match the exact existing test conventions in that file.'
    : '';

  const basePrompt = `You are writing regression and reproduction tests for a real open-source Python repository (\`${task.repo}\`) checked out at a buggy commit.

### GitHub Issue / Problem Statement
${task.problem_statement}

### Environment
- Working directory: \`${workDir}\`
- Run tests using: ${testRunHint}
- Do NOT install packages from the internet.${compiledNote}

### Strict Rules
1. **ONLY edit or create test files** (prefer adding focused tests to the relevant existing test file under \`tests/\` or \`*test*.py\`). **NEVER modify production source files.**
2. Write clear, focused unit tests matching the repository's existing test style that:
   - **Reproduce the exact bug** described in the issue (so your new bug-reproducing test(s) **FAIL** on this buggy codebase and will **PASS** once the bug is fixed — assert the exact documented/expected behavior from the issue without over-constraining unspecified formatting details), AND
   - **Guard clearly specified non-buggy invariants & boundary conditions** of the affected code (these tests should **PASS** right now and must not break any existing tests).
3. Verify your modified/added test file(s) before finishing (zero syntax/import errors, existing tests pass, and your new reproduction test(s) fail strictly due to the described bug).`;

  if (arm === 'A') {
    return `${basePrompt}

Finish once your test changes are written and verified with pytest. Briefly summarize which test file(s) and test functions you added or updated.`;
  }

  return `${basePrompt}

### Cupel Mutation-Testing Tooling Available (\`--agent\` pointer mode)
You have **\`cupel-audit-tests\`** (powered by Cupel with compact \`--agent\` pointer output, SHA-256 mutant caching, and stratified fault-class diversity) on your \`PATH\`.
After drafting your focused reproduction test and locating the affected source file, run:
\`\`\`sh
cupel-audit-tests "<your-test-file.py>" "<affected-source-file.py>"
\`\`\`
It returns a compact pointer summary (\`<= 300\` tokens) listing \`strictKillRate\`, \`witness\`, and \`surv <file:line:col:op> | hint: ... | tests: ...\` pointers for faults your passing tests did not catch.
- Use \`surv\` pointers **only to tighten weak assertions on clearly specified, non-buggy behavior and boundary conditions** (for example, asserting exact expected values instead of loose truthiness).
- **Do NOT add speculative assertions pinning buggy or unspecified pre-fix behavior** that a legitimate fix could change, and keep your bug-reproducing test failing strictly on the described bug.

Finish once your test changes are written, audited once with \`cupel-audit-tests\`, and verified with pytest.`;
}

function isRateLimitError(parsed, rawOut) {
  const msg = `${parsed?.result ?? ''} ${rawOut ?? ''}`.toLowerCase();
  return /rate.?limit|usage.?limit|hit your limit|5-hour|five-hour|resets|too many requests|429|overloaded_error/.test(msg);
}

async function invokeClaude(prompt, { cwd, env }) {
  const r = await spawnAsync(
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
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--no-session-persistence',
    ],
    {
      cwd,
      env,
      timeoutMs: AGENT_TIMEOUT_MS,
    },
  );
  const rawStdout = r.stdout ?? '';
  let parsed = null;
  try {
    const txt = rawStdout.trim();
    if (txt.startsWith('{')) parsed = JSON.parse(txt);
  } catch {}

  const rateLimited = (r.status !== 0 || parsed?.is_error) && isRateLimitError(parsed, `${rawStdout}\n${r.stderr}`);
  const usage = parsed?.usage ?? {};
  return {
    ok: r.status === 0 && !parsed?.is_error,
    rateLimited,
    exitCode: r.status,
    timedOut: r.timedOut,
    wallSec: r.wallSec,
    numTurns: parsed?.num_turns ?? null,
    listPriceUsd: typeof parsed?.total_cost_usd === 'number' ? parsed.total_cost_usd : null,
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
    models: Object.keys(parsed?.modelUsage ?? {}),
    stopReason: parsed?.stop_reason ?? null,
    terminalReason: parsed?.terminal_reason ?? null,
    rawTrace: redactHome(rawStdout),
    errorDetail: (!parsed || parsed.is_error || r.status !== 0)
      ? redactHome(String(parsed?.result ?? r.stderr ?? rawStdout ?? r.error ?? '')).slice(0, 600)
      : null,
  };
}

function isTestPath(p) {
  return /(^|\/)(tests?|testing)\//.test(p) || /(^|\/)test_[^/]+\.py$/.test(p) || /_test\.py$/.test(p);
}

async function extractTestOnlyPatch(workDir) {
  const untracked = (await sh('git ls-files --others --exclude-standard', { cwd: workDir })).stdout
    .trim()
    .split('\n')
    .filter(Boolean);
  const modified = (await sh('git diff --name-only HEAD', { cwd: workDir })).stdout
    .trim()
    .split('\n')
    .filter(Boolean);

  const allChanged = [...new Set([...modified, ...untracked])].filter((f) => !f.startsWith('.cupel/') && !f.startsWith('.scratch/'));
  const touchedTestFiles = allChanged.filter(isTestPath);
  const touchedNonTestFiles = allChanged.filter((f) => !isTestPath(f));

  for (const f of untracked.filter(isTestPath)) {
    await sh(`git add -N '${f.replaceAll("'", "'\\''")}'`, { cwd: workDir });
  }
  let patch = '';
  if (touchedTestFiles.length > 0) {
    const fileArgs = touchedTestFiles.map((f) => `'${f.replaceAll("'", "'\\''")}'`).join(' ');
    patch = (await sh(`git diff HEAD -- ${fileArgs}`, { cwd: workDir })).stdout;
  }
  return { patch, touchedTestFiles, touchedNonTestFiles };
}

// Hidden objective evaluator (identical for Arm A and Arm B!)
async function evaluateSubmission(task, patch, touchedTestFiles) {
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

  if (SKIP_LOCAL_EVAL || ['scikit-learn/scikit-learn', 'matplotlib/matplotlib', 'astropy/astropy'].includes(task.repo)) {
    result.evalError = 'deferred to official swt-bench Docker evaluation harness';
    return result;
  }

  const venvDir = join(VENVS_DIR, task.repo_slug);
  if (!existsSync(join(venvDir, 'bin/python'))) {
    result.evalError = `no local venv for ${task.repo_slug}; deferred to official swt-bench Docker harness`;
    return result;
  }
  const evalDir = join(EVAL_DIR, `${MODEL}-${task.instance_id}-${Date.now()}-${++uniqueSeq}`);
  try {
    await materializeBaseRepo(task, evalDir);
    const pySub = task.python_path_sub === '.' ? evalDir : join(evalDir, task.python_path_sub);
    const isDjango = task.repo === 'django/django';
    const env = isDjango ? { PYTHONPATH: `${evalDir}/tests:${pySub}`, DJANGO_SETTINGS_MODULE: 'tests.test_sqlite' } : { PYTHONPATH: pySub };

    const apA = await sh('git apply --whitespace=nowarn -', { cwd: evalDir, input: patch });
    if (apA.status !== 0) {
      result.evalError = `agent test patch failed to apply on base_commit: ${apA.stderr.slice(-250)}`;
      return result;
    }

    const toDjangoLabel = (f) => f.replace(/^tests\//, '').replace(/\.py$/, '').replaceAll('/', '.');
    const makeTestCmd = (files) => isDjango
      ? `${venvDir}/bin/python tests/runtests.py ${files.map((f) => `'${toDjangoLabel(f)}'`).join(' ')} --verbosity=0`
      : `${venvDir}/bin/python -m pytest -W default ${files.map((f) => `'${f.replaceAll("'", "'\\''")}'`).join(' ')} -q --tb=no`;

    const buggy = await sh(makeTestCmd(touchedTestFiles), {
      cwd: evalDir,
      env,
      timeoutMs: 90_000,
    });
    result.buggyExitCode = buggy.status;
    result.failsOnBuggy = buggy.status === 1 && !buggy.timedOut;

    const apG = await sh('git apply --whitespace=nowarn -', { cwd: evalDir, input: task.patch });
    if (apG.status !== 0) {
      result.evalError = `gold patch failed to apply cleanly alongside agent test patch: ${apG.stderr.slice(-250)}`;
      return result;
    }

    const fixed = await sh(makeTestCmd(touchedTestFiles), {
      cwd: evalDir,
      env,
      timeoutMs: 90_000,
    });
    result.fixedExitCode = fixed.status;
    result.passesOnFixed = fixed.status === 0 && !fixed.timedOut;

    const p2p = await sh(makeTestCmd(task.gold_test_files), {
      cwd: evalDir,
      env,
      timeoutMs: 90_000,
    });
    result.p2pExitCode = p2p.status;
    result.p2pPass = p2p.status === 0 && !p2p.timedOut;

    result.f2pResolved = result.failsOnBuggy && result.passesOnFixed && result.p2pPass;

    if (result.passesOnFixed && !isDjango) {
      const cfgPath = join(evalDir, '.cupel-hidden-eval.json');
      const outPath = join(evalDir, '.cupel-hidden-input.json');
      const effectiveTestPattern = touchedTestFiles[0];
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
      const cRes = await sh(
        `"${NODE22}" "${CUPEL_BIN}" report --runs 1 --no-cache --config "${cfgPath}" --out "${outPath}" --json`,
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

async function runArm(task, arm, prov) {
  const key = `${task.instance_id}::${arm}`;
  const workDir = join(RUN_DIR, `${MODEL}-${task.instance_id}-${arm}-${++uniqueSeq}`);
  const venvDir = join(VENVS_DIR, task.repo_slug);
  let toolBin = null;

  console.log(`[${MODEL.toUpperCase()}] START ${task.instance_id} | Arm ${arm} (${arm === 'A' ? MODEL_LABEL_A : MODEL_LABEL_B})`);
  try {
    await materializeBaseRepo(task, workDir);

    let extraPath = '';
    if (arm === 'B') {
      toolBin = prepareArmBTools(task, workDir, venvDir);
      extraPath = `${toolBin}:`;
    }

    const prompt = buildPrompt(task, arm, venvDir, workDir);
    const agentFull = await invokeClaude(prompt, {
      cwd: workDir,
      env: {
        PATH: `${extraPath}${NODE22_BIN_DIR}:/opt/homebrew/bin:${process.env.HOME}/.local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`,
      },
    });

    if (agentFull.rateLimited) {
      return { rateLimited: true, errorDetail: agentFull.errorDetail };
    }

    const { patch, touchedTestFiles, touchedNonTestFiles } = await extractTestOnlyPatch(workDir);
    atomicWrite(join(PATCHES_DIR, `${task.instance_id}-${arm}.diff`), patch);
    atomicWrite(join(TRACES_DIR, `${task.instance_id}-${arm}.json`), agentFull.rawTrace || '{}');

    const evaluation = await evaluateSubmission(task, patch, touchedTestFiles);

    const { rawTrace: _omit, ...agent } = agentFull;
    const row = {
      key,
      instance_id: task.instance_id,
      repo: task.repo,
      base_commit: task.base_commit,
      arm,
      model_name_or_path: arm === 'A' ? MODEL_LABEL_A : MODEL_LABEL_B,
      timestamp: new Date().toISOString(),
      provenance: prov,
      agent,
      touchedTestFiles,
      touchedNonTestFiles,
      patchBytes: patch.length,
      evaluation,
    };

    console.log(
      `[${MODEL.toUpperCase()}] DONE  ${task.instance_id} | Arm ${arm} -> F2P=${evaluation.f2pResolved} (buggyFail=${evaluation.failsOnBuggy}, fixedPass=${evaluation.passesOnFixed}, P2P=${evaluation.p2pPass}) ` +
        `| strictKill=${evaluation.cupelEval?.strictKillRate ?? 'n/a'}% (cov=${evaluation.cupelEval?.coveredStrictKillRate ?? 'n/a'}%, ` +
        `k=${evaluation.cupelEval?.killed ?? 0} to=${evaluation.cupelEval?.timeouts ?? 0} s=${evaluation.cupelEval?.survived ?? 0}) ` +
        `| turns=${agent.numTurns} wall=${agent.wallSec}s listUsd=$${agent.listPriceUsd?.toFixed(3) ?? 'n/a'}`,
    );
    return row;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
    if (toolBin) rmSync(toolBin, { recursive: true, force: true });
  }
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
  const sumA = summarizeArm(paired.map((p) => p.a));
  const sumB = summarizeArm(paired.map((p) => p.b));

  const bWinsF2P = paired.filter((p) => !p.a.evaluation.f2pResolved && p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);
  const aWinsF2P = paired.filter((p) => p.a.evaluation.f2pResolved && !p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);
  const bothF2P = paired.filter((p) => p.a.evaluation.f2pResolved && p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);
  const neitherF2P = paired.filter((p) => !p.a.evaluation.f2pResolved && !p.b.evaluation.f2pResolved).map((p) => p.task.instance_id);

  let bBetterKill = 0, aBetterKill = 0, tieKill = 0;
  for (const p of paired) {
    if (p.a.evaluation.f2pResolved && p.b.evaluation.f2pResolved) {
      const ca = p.a.evaluation.cupelEval?.strictKillRate;
      const cb = p.b.evaluation.cupelEval?.strictKillRate;
      if (typeof ca === 'number' && typeof cb === 'number') {
        if (cb > ca) bBetterKill++;
        else if (ca > cb) aBetterKill++;
        else tieKill++;
      }
    }
  }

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
      bothResolvedKillCompare: { bBetterKill, aBetterKill, tieKill },
    },
  };
  atomicWrite(join(OUT_BASE, 'SUMMARY.json'), JSON.stringify(summary, null, 2));
  writeOfficialPredictions(tasks, checkpoints);

  const lines = [
    `# Cupel ${RELEASE_TAG} — Paired SWT-bench Lite A/B (${MODEL.toUpperCase()}: \`${MODEL_LABEL_A}\` vs \`${MODEL_LABEL_B}\`, N = ${paired.length}/${tasks.length})`,
    '',
    `- **Generated:** ${summary.generatedAt}`,
    `- **Cupel:** \`@vibernt/cupel@${prov.cupelVersion}\` (commit \`${prov.cupelCommit}\`, target \`${RELEASE_TAG}\` with \`--agent\`, \`.cupel/cache.json\`, stratified sampling, git churn)`,
    `- **Agent:** \`${prov.claudeVersion}\`, tier \`${MODEL}\`, workers \`${WORKERS}\`, max turns \`${prov.maxTurns}\`, anti-contamination flags \`${prov.antiContaminationFlags}\`, \`$0.00\` direct API spend (subscription OAuth)`,
    `- **Official predictions:** \`predictions/${MODEL_LABEL_A}.predictions.jsonl\` and \`predictions/${MODEL_LABEL_B}.predictions.jsonl\``,
    '',
    '## Paired A/B Headline Comparison',
    '',
    `| Metric | Arm A (\`${MODEL_LABEL_A}\`) | Arm B (\`${MODEL_LABEL_B}\`) | Delta (B − A) |`,
    '| --- | ---: | ---: | ---: |',
    `| **Paired Tasks Completed** | ${sumA.n} | ${sumB.n} | — |`,
    `| **Official F2P Fault-Catch Resolved** | **${sumA.f2pResolved} / ${sumA.n} (${sumA.f2pRatePct}%)** | **${sumB.f2pResolved} / ${sumB.n} (${sumB.f2pRatePct}%)** | **${Math.round((sumB.f2pRatePct - sumA.f2pRatePct) * 100) / 100} pp** |`,
    `| **P2P Regression Safety** | ${sumA.p2pPass} / ${sumA.n} (${sumA.p2pRatePct}%) | ${sumB.p2pPass} / ${sumB.n} (${sumB.p2pRatePct}%) | ${Math.round((sumB.p2pRatePct - sumA.p2pRatePct) * 100) / 100} pp |`,
    `| **Hidden Cupel \`strictKillRate\` (Weighted)** | ${sumA.weightedStrictKillRate ?? 'n/a'}% (${sumA.cupelKilled}k / ${sumA.cupelTimeouts}to / ${sumA.cupelSurvived}s) | ${sumB.weightedStrictKillRate ?? 'n/a'}% (${sumB.cupelKilled}k / ${sumB.cupelTimeouts}to / ${sumB.cupelSurvived}s) | ${sumA.weightedStrictKillRate != null && sumB.weightedStrictKillRate != null ? `${Math.round((sumB.weightedStrictKillRate - sumA.weightedStrictKillRate) * 100) / 100} pp` : 'n/a'} |`,
    `| **Hidden Cupel Covered \`strictKillRate\`** | ${sumA.weightedCoveredStrictKillRate ?? 'n/a'}% | ${sumB.weightedCoveredStrictKillRate ?? 'n/a'}% | ${sumA.weightedCoveredStrictKillRate != null && sumB.weightedCoveredStrictKillRate != null ? `${Math.round((sumB.weightedCoveredStrictKillRate - sumA.weightedCoveredStrictKillRate) * 100) / 100} pp` : 'n/a'} |`,
    `| **Mean Turns / Wall-Clock** | ${sumA.meanTurns ?? 'n/a'} / ${sumA.meanWallSec ?? 'n/a'}s | ${sumB.meanTurns ?? 'n/a'} / ${sumB.meanWallSec ?? 'n/a'}s | ${sumA.meanTurns != null && sumB.meanTurns != null ? `${Math.round((sumB.meanTurns - sumA.meanTurns) * 100) / 100}` : 'n/a'} / ${sumA.meanWallSec != null && sumB.meanWallSec != null ? `${Math.round((sumB.meanWallSec - sumA.meanWallSec) * 100) / 100}s` : 'n/a'} |`,
    `| **Total List-Price Equiv. ($)** | $${sumA.totalListUsd.toFixed(2)} | $${sumB.totalListUsd.toFixed(2)} | $${(sumB.totalListUsd - sumA.totalListUsd).toFixed(2)} |`,
    `| **Effective List-Price $ / F2P Solved** | ${sumA.effectiveListUsdPerF2P != null ? `$${sumA.effectiveListUsdPerF2P.toFixed(2)}` : 'n/a'} | ${sumB.effectiveListUsdPerF2P != null ? `$${sumB.effectiveListUsdPerF2P.toFixed(2)}` : 'n/a'} | ${sumA.effectiveListUsdPerF2P != null && sumB.effectiveListUsdPerF2P != null ? `$${(sumB.effectiveListUsdPerF2P - sumA.effectiveListUsdPerF2P).toFixed(2)}` : 'n/a'} |`,
    '',
    '## Paired Win / Loss Breakdown',
    '',
    `- **Arm B unique F2P wins:** ${bWinsF2P.length} (${bWinsF2P.join(', ') || 'none'})`,
    `- **Arm A unique F2P wins:** ${aWinsF2P.length} (${aWinsF2P.join(', ') || 'none'})`,
    `- **Both resolved F2P:** ${bothF2P.length} (hidden strictKillRate: B wins ${bBetterKill}, A wins ${aBetterKill}, ties ${tieKill})`,
    `- **Neither resolved F2P:** ${neitherF2P.length}`,
    '',
    '## Per-Task Paired Results',
    '',
    '| # | Instance ID | Base SHA | A F2P | B F2P | A StrictKill (k/to/s) | B StrictKill (k/to/s) | A Turns/s | B Turns/s | A List $ | B List $ |',
    '| ---: | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |',
  ];

  paired.forEach((p, idx) => {
    const ca = p.a.evaluation.cupelEval;
    const cb = p.b.evaluation.cupelEval;
    const fmtC = (c) => (c && typeof c.strictKillRate === 'number' ? `${c.strictKillRate}% (${c.killed}/${c.timeouts}/${c.survived})` : 'n/a');
    lines.push(
      `| ${idx + 1} | \`${p.task.instance_id}\` | \`${p.task.base_commit.slice(0, 8)}\` | ${p.a.evaluation.f2pResolved ? 'PASS' : 'FAIL'} | ${p.b.evaluation.f2pResolved ? 'PASS' : 'FAIL'} | ${fmtC(ca)} | ${fmtC(cb)} | ${p.a.agent.numTurns ?? '?'}/${p.a.agent.wallSec}s | ${p.b.agent.numTurns ?? '?'}/${p.b.agent.wallSec}s | $${(p.a.agent.listPriceUsd ?? 0).toFixed(3)} | $${(p.b.agent.listPriceUsd ?? 0).toFixed(3)} |`,
    );
  });

  lines.push('');
  atomicWrite(join(OUT_BASE, 'REPORT.md'), lines.join('\n'));
}

async function main() {
  const prov = getProvenance();
  const allTasks = JSON.parse(readFileSync(TASKS_PATH, 'utf8')).slice(0, LIMIT);
  const tasks = filterIds.size > 0 ? allTasks.filter((t) => filterIds.has(t.instance_id)) : allTasks;
  const checkpoints = loadCheckpoints();

  const armsToRun = ARM_FILTER === 'A' ? ['A'] : ARM_FILTER === 'B' ? ['B'] : ['A', 'B'];
  const queue = [];
  for (const task of tasks) {
    for (const arm of armsToRun) {
      const key = `${task.instance_id}::${arm}`;
      if (checkpoints.has(key)) {
        continue;
      }
      queue.push({ task, arm, key });
    }
  }

  console.log(`[${MODEL.toUpperCase()}] Starting official swtbench.com-format A/B (${tasks.length} tasks, arms=${armsToRun.join('+')}, ${queue.length} pending, ${tasks.length * armsToRun.length - queue.length} resumed, workers=${WORKERS}; $0 direct API)`);

  let cursor = 0;
  let rateLimitedError = null;
  let writeChain = Promise.resolve();
  const recordRow = (key, row) => {
    writeChain = writeChain.then(() => {
      saveCheckpoint(row);
      checkpoints.set(key, row);
      writeReport(tasks, checkpoints, prov);
    });
    return writeChain;
  };

  const worker = async () => {
    while (!rateLimitedError) {
      const idx = cursor++;
      if (idx >= queue.length) break;
      const { task, arm, key } = queue[idx];
      const row = await runArm(task, arm, prov);
      if (row.rateLimited) {
        rateLimitedError = row.errorDetail || 'rate limited';
        break;
      }
      await recordRow(key, row);
    }
  };

  const poolSize = Math.min(WORKERS, Math.max(1, queue.length));
  await Promise.all(Array.from({ length: poolSize }, () => worker()));
  await writeChain;
  writeReport(tasks, checkpoints, prov);

  if (rateLimitedError) {
    console.error(`[${MODEL.toUpperCase()}] RATE_LIMITED — paused cleanly with ${checkpoints.size} completed arms: ${rateLimitedError}`);
    process.exit(EXIT_RATE_LIMITED);
  }

  console.log(`\n[${MODEL.toUpperCase()}] COMPLETE — report & official predictions.jsonl written to ${OUT_BASE}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
