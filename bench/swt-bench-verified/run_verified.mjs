#!/usr/bin/env node
/**
 * SWT-Bench Verified (433 tasks, Unit Test Mode) — Docker-in-Loop Live Cupel Oracle Runner.
 * Single arm: `claude-opus-5.5+cupel-0.10.0` (Claude Code CLI OAuth, $0 cash).
 *
 * Key guarantees:
 * - Zero changes to released `packages/cupel` / `packages/cupel-py` v0.10.0 code.
 * - Anti-contamination isolation (`--setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}' --no-session-persistence`,
 *   base_commit git archive only, gold `patch` strictly withheld during inference).
 * - Each task runs its own official prebuilt SWE-bench x86_64 Docker container (via GHCR Epoch mirror)
 *   so `swt-test` and `cupel-audit-tests` execute inside the exact vintage conda `testbed` environment (~100% live oracle firing).
 * - Guaranteed 0 orphan containers (`try/finally` + SIGINT/SIGTERM cleanup).
 * - Resumable checkpoints (`results.jsonl`) + clean `exit 75` auto-pause on Claude OAuth 5h/weekly rate limits.
 * - Disk safety: optional batch image pruning when Colima `/var/lib/docker` exceeds `--prune-above-gb`.
 */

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

const __dirname = dirname(fileURLToPath(import.meta.url));
const CUPEL_ROOT = resolve(__dirname, '..', '..');
const ORACLE_PY = join(__dirname, 'cupel_container_oracle.py');
const TASKS_PATH = join(__dirname, 'tasks_433.json');

const TMP_ROOT = '/private/tmp/cupel-swt-bench';
const REPOS_DIR = join(TMP_ROOT, 'repos');
const BASE_CACHE_DIR = join(TMP_ROOT, 'verified-base-cache');
const WORK_ROOT = join(TMP_ROOT, 'verified-work');
const BIN_DIR = join(TMP_ROOT, 'verified-bin');

const DOCKER_HOST = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;
const DOCKER_ENV = { ...process.env, DOCKER_HOST };

function parseArg(name, defVal) {
  const pref = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : defVal;
}

const WORKERS = Math.max(1, Number(parseArg('workers', '3')));
const LIMIT = Number(parseArg('limit', '433'));
const MAX_TURNS = Number(parseArg('max-turns', '20'));
const AGENT_TIMEOUT_MS = Number(parseArg('agent-timeout-ms', String(10 * 60 * 1000)));
const MODEL = parseArg('model', 'opus');
const MODEL_LABEL = parseArg('model-label', 'claude-opus-5.5+cupel-0.10.0');
const IDS_FILTER = parseArg('ids', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const PRUNE_ABOVE_GB = Number(parseArg('prune-above-gb', '190'));
const OUT_DIR = resolve(
  parseArg('out-dir', join(CUPEL_ROOT, 'bench/results/swt-bench-verified-v0.10.0')),
);

const JSONL_PATH = join(OUT_DIR, 'results.jsonl');
const PATCHES_DIR = join(OUT_DIR, 'patches');
const TRACES_DIR = join(OUT_DIR, 'traces');
const PRED_DIR = join(OUT_DIR, 'predictions');
const SUMMARY_PATH = join(OUT_DIR, 'SUMMARY.md');

for (const d of [OUT_DIR, PATCHES_DIR, TRACES_DIR, PRED_DIR, BASE_CACHE_DIR, WORK_ROOT, BIN_DIR]) {
  mkdirSync(d, { recursive: true });
}

let uniqueSeq = 0;
const activeContainers = new Set();

function cleanupAllContainersSync() {
  for (const name of [...activeContainers]) {
    try {
      spawnSync('docker', ['rm', '-f', name], { env: DOCKER_ENV, stdio: 'ignore', timeout: 15_000 });
    } catch {}
    activeContainers.delete(name);
  }
}

process.on('SIGINT', () => {
  console.error('\n[VERIFIED] SIGINT received — cleaning active containers...');
  cleanupAllContainersSync();
  process.exit(130);
});
process.on('SIGTERM', () => {
  console.error('\n[VERIFIED] SIGTERM received — cleaning active containers...');
  cleanupAllContainersSync();
  process.exit(143);
});

function spawnAsync(cmd, args, { cwd, env, timeoutMs = 120_000, input } = {}) {
  return new Promise((resolveP) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
        }, timeoutMs)
      : null;

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    const done = (code, err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveP({
        status: code ?? (timedOut ? 124 : 1),
        stdout,
        stderr: err ? `${stderr}\n${err.message}` : stderr,
        timedOut,
        wallSec: Number(((Date.now() - t0) / 1000).toFixed(2)),
      });
    };
    child.on('error', (err) => done(1, err));
    child.on('close', (code) => done(code));
    if (input !== undefined && input !== null) child.stdin.write(input);
    child.stdin.end();
  });
}

function sh(cmd, opts = {}) {
  return spawnAsync('/bin/zsh', ['-c', cmd], opts);
}

function swebenchImageKey(instanceId) {
  const slug = instanceId.replace(/__/g, '_1776_').toLowerCase();
  return `swebench/sweb.eval.x86_64.${slug}:latest`;
}

function epochGhcrKey(instanceId) {
  return `ghcr.io/epoch-research/swe-bench.eval.x86_64.${instanceId.toLowerCase()}:latest`;
}

const pullLocks = new Map();
async function ensureImage(instanceId) {
  const target = swebenchImageKey(instanceId);
  const ghcr = epochGhcrKey(instanceId);
  if (pullLocks.has(target)) return pullLocks.get(target);

  const p = (async () => {
    const chk = await spawnAsync('docker', ['image', 'inspect', target], { env: DOCKER_ENV, timeoutMs: 15_000 });
    if (chk.status === 0) return target;

    const chkG = await spawnAsync('docker', ['image', 'inspect', ghcr], { env: DOCKER_ENV, timeoutMs: 15_000 });
    if (chkG.status === 0) {
      await spawnAsync('docker', ['tag', ghcr, target], { env: DOCKER_ENV, timeoutMs: 15_000 });
      return target;
    }

    let lastErr = '';
    for (const cand of [ghcr, target]) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const pr = await spawnAsync('docker', ['pull', '--platform', 'linux/amd64', cand], {
          env: DOCKER_ENV,
          timeoutMs: 300_000,
        });
        if (pr.status === 0) {
          if (cand !== target) {
            await spawnAsync('docker', ['tag', cand, target], { env: DOCKER_ENV, timeoutMs: 15_000 });
          }
          return target;
        }
        lastErr = `${pr.stdout}\n${pr.stderr}`.trim();
        if (/not found|manifest unknown/i.test(lastErr)) break;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 5000 * attempt));
      }
    }
    throw new Error(`Failed to pull Docker image for ${instanceId}: ${lastErr.slice(-400)}`);
  })();

  pullLocks.set(target, p);
  try {
    return await p;
  } finally {
    pullLocks.delete(target);
  }
}

async function maybePruneDockerDisk() {
  if (!PRUNE_ABOVE_GB || PRUNE_ABOVE_GB <= 0) return;
  const df = await sh(`colima ssh -- df -BG /var/lib/docker | awk 'NR==2 {gsub("G","",$3); print $3}'`, { timeoutMs: 15_000 });
  const usedGb = Number(df.stdout.trim());
  if (!Number.isFinite(usedGb) || usedGb < PRUNE_ABOVE_GB) return;
  console.log(`[VERIFIED] Colima /var/lib/docker at ${usedGb} GB (>= ${PRUNE_ABOVE_GB} GB) — pruning unused images...`);
  await spawnAsync('docker', ['image', 'prune', '-a', '-f'], { env: DOCKER_ENV, timeoutMs: 120_000 });
}

const repoLocks = new Map();
async function ensureRepoHasCommit(repo, baseCommit) {
  const shortName = repo.split('/')[1];
  const repoDir = join(REPOS_DIR, shortName);
  const prev = repoLocks.get(repoDir) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    if (!existsSync(repoDir)) {
      const cl = await sh(`git clone --filter=blob:none --no-checkout https://github.com/${repo}.git '${repoDir}'`, {
        timeoutMs: 300_000,
      });
      if (cl.status !== 0) throw new Error(`git clone ${repo} failed: ${cl.stderr}`);
    }
    const hasObj = await sh(`git cat-file -e ${baseCommit}^{commit}`, { cwd: repoDir, timeoutMs: 30_000 });
    if (hasObj.status !== 0) {
      await sh(`git fetch origin ${baseCommit}`, { cwd: repoDir, timeoutMs: 120_000 });
    }
    return repoDir;
  });
  repoLocks.set(repoDir, next);
  return next;
}

const baseCachePromises = new Map();
async function ensureCachedBaseRepo(task) {
  const cacheDir = join(BASE_CACHE_DIR, `${task.instance_id}-${task.base_commit.slice(0, 12)}`);
  const marker = join(cacheDir, '.cupel-base-ready');
  if (existsSync(marker)) return cacheDir;

  if (!baseCachePromises.has(cacheDir)) {
    const p = (async () => {
      if (existsSync(marker)) return cacheDir;
      const repoDir = await ensureRepoHasCommit(task.repo, task.base_commit);
      const stageDir = `${cacheDir}.stage.${process.pid}.${++uniqueSeq}`;
      const tarPath = `${stageDir}.tar`;
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(tarPath, { force: true });
      mkdirSync(stageDir, { recursive: true });
      try {
        const ar = await sh(`git archive --format=tar --output='${tarPath}' ${task.base_commit}`, {
          cwd: repoDir,
          timeoutMs: 120_000,
        });
        if (ar.status !== 0) throw new Error(`git archive failed for ${task.instance_id}: ${ar.stderr}`);
        const ex = await sh(`tar -xf '${tarPath}' -C '${stageDir}'`, { timeoutMs: 120_000 });
        rmSync(tarPath, { force: true });
        if (ex.status !== 0) throw new Error(`tar extract failed for ${task.instance_id}: ${ex.stderr}`);
        const gi = await sh(
          'git init -q && git config user.email "bench@cupel.local" && git config user.name "Cupel Bench" && git add -A && git commit -q -m "base"',
          { cwd: stageDir, timeoutMs: 120_000 },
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
  let cp = await spawnAsync('/bin/cp', ['-cR', cacheDir, targetDir], { timeoutMs: 90_000 });
  if (cp.status !== 0) {
    rmSync(targetDir, { recursive: true, force: true });
    cp = await spawnAsync('/bin/cp', ['-R', cacheDir, targetDir], { timeoutMs: 120_000 });
  }
  if (cp.status !== 0) throw new Error(`cp base checkout failed for ${task.instance_id}: ${cp.stderr}`);
  rmSync(join(targetDir, '.cupel-base-ready'), { force: true });
}

function isTestFilePath(relPath) {
  const p = relPath.replace(/\\/g, '/');
  return /(^|\/)(tests?|testing)\/|test_[^/]*\.py$|_tests?\.py$|conftest\.py$/i.test(p);
}

function prepareDockerTools(task, workDir, containerName, telemetryLogPath) {
  const toolBin = join(BIN_DIR, `${task.instance_id}-${process.pid}-${++uniqueSeq}`);
  rmSync(toolBin, { recursive: true, force: true });
  mkdirSync(toolBin, { recursive: true });

  const syncHelper = join(toolBin, '_sync_to_container.sh');
  writeFileSync(
    syncHelper,
    `#!/bin/zsh
set -eo pipefail
export DOCKER_HOST="${DOCKER_HOST}"
cd "${workDir}"

# Reset tracked edits & untracked non-ignored test files inside container (NEVER git clean -fdx, keep .so C-extensions!)
docker exec "${containerName}" bash -c 'cd /testbed && git checkout -- . && git clean -fd -- tests test 2>/dev/null || true' >/dev/null

# Collect modified + untracked non-ignored files from host workDir
FILES=($(git diff --name-only --diff-filter=ACMR; git ls-files --others --exclude-standard | grep -v '^\\.cupel-' || true))
if [ \${#FILES[@]} -gt 0 ]; then
  tar -cf - "\${FILES[@]}" | docker exec -i "${containerName}" tar -xf - -C /testbed
fi
`,
  );
  chmodSync(syncHelper, 0o755);

  const swtTest = join(toolBin, 'swt-test');
  const isDjango = task.repo === 'django/django';
  const isSympy = task.repo === 'sympy/sympy';

  let containerRunnerCmd;
  if (isDjango) {
    containerRunnerCmd = `ARGS=()
for a in "$@"; do
  if [[ "$a" == *.py ]]; then
    a="\${a%.py}"
    a="\${a#tests/}"
    a="\${a//\\//.}"
  fi
  ARGS+=("$a")
done
docker exec "${containerName}" bash -c 'source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && ./tests/runtests.py --verbosity 2 --settings=test_sqlite --parallel 1 "$@"' _ "\${ARGS[@]}"`;
  } else if (isSympy) {
    containerRunnerCmd = `docker exec "${containerName}" bash -c 'source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && PYTHONWARNINGS="ignore::UserWarning,ignore::SyntaxWarning" bin/test -C --verbose "$@"' _ "$@"`;
  } else {
    containerRunnerCmd = `docker exec "${containerName}" bash -c 'source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && pytest -rA --tb=short -p no:cacheprovider "$@"' _ "$@"`;
  }

  writeFileSync(
    swtTest,
    `#!/bin/zsh
set -uo pipefail
export DOCKER_HOST="${DOCKER_HOST}"
if [ $# -eq 0 ]; then
  echo "Usage: swt-test <test-file-or-django-label> [extra args...]" >&2
  exit 2
fi
"${syncHelper}"
${containerRunnerCmd}
`,
  );
  chmodSync(swtTest, 0o755);

  const cupelAudit = join(toolBin, 'cupel-audit-tests');
  writeFileSync(
    cupelAudit,
    `#!/bin/zsh
set -uo pipefail
export DOCKER_HOST="${DOCKER_HOST}"
TEST_ARG="\${1:-}"
SRC_ARG="\${2:-}"
if [ -z "$TEST_ARG" ] || [ -z "$SRC_ARG" ]; then
  echo "Usage: cupel-audit-tests <test-file.py> <affected-source-file.py>" >&2
  exit 2
fi
"${syncHelper}"
docker exec "${containerName}" bash -c 'source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && python /root/cupel_container_oracle.py --repo "$1" --test "$2" --source "$3" --max-mutants 14 --max-seconds 35 --telemetry-out /tmp/cupel-oracle-last.json' _ "${task.repo}" "$TEST_ARG" "$SRC_ARG"
RC=$?
docker exec "${containerName}" cat /tmp/cupel-oracle-last.json 2>/dev/null >> "${telemetryLogPath}" || true
echo "" >> "${telemetryLogPath}"
exit $RC
`,
  );
  chmodSync(cupelAudit, 0o755);

  return toolBin;
}

function buildPrompt(task, workDir) {
  const isDjango = task.repo === 'django/django';
  const testHint = isDjango
    ? '`swt-test tests/path/to/test_file.py` (or Django module label like `swt-test auth_tests.test_views`)'
    : '`swt-test path/to/test_file.py`';

  return `You are writing regression and reproduction tests for a real open-source Python repository (\`${task.repo}\`) checked out at a buggy commit.

### GitHub Issue / Problem Statement
${task.problem_statement}

### Environment (Live Official Docker Test Container Attached)
- Working directory: \`${workDir}\` (use native file read/edit tools here).
- Run tests in the repository's exact vintage conda environment using: ${testHint}
  (\`swt-test\` automatically syncs your test edits into the live container with all compiled C extensions and exact Python dependencies installed.)
- Do NOT install packages from the internet and do NOT invoke \`pytest\` directly on the host.

### Strict Rules
1. **ONLY edit or create test files** (prefer adding focused tests to the relevant existing test file under \`tests/\` or \`*test*.py\`). **NEVER modify production source files.**
2. Write clear, focused unit tests matching the repository's existing test style that:
   - **Reproduce the exact bug** described in the issue (so your new bug-reproducing test(s) **FAIL** on this buggy codebase and will **PASS** once the bug is fixed — assert the exact documented/expected behavior from the issue without over-constraining unspecified formatting/error-message details), AND
   - **Guard clearly specified non-buggy invariants & boundary conditions** of the affected code (these tests must **PASS** right now and must not break any existing tests).
3. Verify your modified/added test file(s) with \`swt-test\` before finishing (zero syntax/import errors, all existing tests pass, and your new reproduction test(s) fail strictly due to the described bug).

### Cupel Live Mutation-Testing Oracle (\`--agent\` pointer mode, Docker-in-loop)
You have **\`cupel-audit-tests\`** on your \`PATH\`, executing live inside the task's official container environment.
After drafting your focused reproduction test and locating the affected production source file, run:
\`\`\`sh
cupel-audit-tests "<your-test-file.py>" "<affected-source-file.py>"
\`\`\`
It returns a compact pointer summary (\`<= 300\` tokens) listing coverage on the target source file, \`strictKillRate\`, \`witness\`, and \`surv <file:line:col:op> | orig -> mut | hint\` pointers for faults your passing tests did not catch.
- Use \`surv\` pointers **only to tighten weak assertions on clearly specified, non-buggy behavior and boundary conditions** (for example, asserting exact expected values instead of loose truthiness).
- **Do NOT add speculative assertions pinning buggy or unspecified pre-fix behavior** that a legitimate fix could change, and keep your bug-reproducing test failing strictly on the described bug.

Finish once your test changes are written, audited once with \`cupel-audit-tests\`, and verified with \`swt-test\`. Briefly summarize which test file(s) and test functions you added or updated.`;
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
    { cwd, env, timeoutMs: AGENT_TIMEOUT_MS },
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
    stopReason: parsed?.stop_reason ?? null,
    resultText: parsed?.result ?? rawStdout.slice(-800),
    rawJson: rawStdout,
  };
}

function loadCheckpoints() {
  const map = new Map();
  if (!existsSync(JSONL_PATH)) return map;
  for (const line of readFileSync(JSONL_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.instance_id) map.set(row.instance_id, row);
    } catch {}
  }
  return map;
}

function atomicWrite(targetPath, content) {
  const tmp = `${targetPath}.${process.pid}.${++uniqueSeq}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, targetPath);
}

function writePredictions(tasks, checkpoints) {
  const outPath = join(PRED_DIR, `${MODEL_LABEL}.predictions.jsonl`);
  const lines = [];
  for (const t of tasks) {
    if (!checkpoints.has(t.instance_id)) continue;
    const patchPath = join(PATCHES_DIR, `${t.instance_id}.diff`);
    const tracePath = join(TRACES_DIR, `${t.instance_id}.json`);
    lines.push(
      JSON.stringify({
        instance_id: t.instance_id,
        model_name_or_path: MODEL_LABEL,
        model_patch: existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '',
        full_output: existsSync(tracePath) ? readFileSync(tracePath, 'utf8') : '',
      }),
    );
  }
  atomicWrite(outPath, lines.length ? `${lines.join('\n')}\n` : '');
}

async function runSingleTask(task) {
  const workDir = join(WORK_ROOT, `${task.instance_id}-${process.pid}-${++uniqueSeq}`);
  const containerName = `cupel-ver-${process.pid}-${++uniqueSeq}`;
  const telemetryLog = join(TMP_ROOT, `oracle-tel-${task.instance_id}-${process.pid}-${uniqueSeq}.jsonl`);
  let toolBin = null;
  let containerStarted = false;

  try {
    const [imageName] = await Promise.all([
      ensureImage(task.instance_id),
      materializeBaseRepo(task, workDir),
    ]);

    const runC = await spawnAsync(
      'docker',
      ['run', '-d', '--platform', 'linux/amd64', '--name', containerName, imageName, 'tail', '-f', '/dev/null'],
      { env: DOCKER_ENV, timeoutMs: 60_000 },
    );
    if (runC.status !== 0) {
      throw new Error(`docker run failed for ${task.instance_id}: ${runC.stderr}`);
    }
    containerStarted = true;
    activeContainers.add(containerName);

    const cpO = await spawnAsync('docker', ['cp', ORACLE_PY, `${containerName}:/root/cupel_container_oracle.py`], {
      env: DOCKER_ENV,
      timeoutMs: 30_000,
    });
    if (cpO.status !== 0) {
      throw new Error(`docker cp oracle failed: ${cpO.stderr}`);
    }

    toolBin = prepareDockerTools(task, workDir, containerName, telemetryLog);
    const agentEnv = { ...process.env, PATH: `${toolBin}:${process.env.PATH}` };
    delete agentEnv.ANTHROPIC_API_KEY;

    const prompt = buildPrompt(task, workDir);
    const agentRes = await invokeClaude(prompt, { cwd: workDir, env: agentEnv });
    if (agentRes.rateLimited) {
      return { rateLimited: true, error: agentRes.resultText };
    }

    // Extract clean test-only git diff from host workDir (exclude any untracked non-test files & revert prod edits if any)
    await sh('git add -N .', { cwd: workDir, timeoutMs: 30_000 });
    const diffNames = (await sh('git diff --name-only', { cwd: workDir, timeoutMs: 30_000 })).stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const testFiles = diffNames.filter((f) => isTestFilePath(f));
    const nonTestFiles = diffNames.filter((f) => !isTestFilePath(f));

    let modelPatch = '';
    if (testFiles.length > 0) {
      const quoted = testFiles.map((f) => `'${f.replace(/'/g, "'\\''")}'`).join(' ');
      const diffRes = await sh(`git diff -- ${quoted}`, { cwd: workDir, timeoutMs: 30_000 });
      modelPatch = diffRes.stdout ?? '';
    }

    // Parse live Cupel oracle telemetry calls
    const oracleCalls = [];
    if (existsSync(telemetryLog)) {
      for (const line of readFileSync(telemetryLog, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          oracleCalls.push(JSON.parse(line));
        } catch {}
      }
    }
    const okCalls = oracleCalls.filter((c) => c.ok);
    const lastOk = okCalls.at(-1) ?? null;

    writeFileSync(join(PATCHES_DIR, `${task.instance_id}.diff`), modelPatch);
    writeFileSync(join(TRACES_DIR, `${task.instance_id}.json`), agentRes.rawJson || '{}');

    return {
      rateLimited: false,
      row: {
        instance_id: task.instance_id,
        repo: task.repo,
        version: task.version,
        base_commit: task.base_commit,
        model_name_or_path: MODEL_LABEL,
        timestamp: new Date().toISOString(),
        agent: {
          ok: agentRes.ok,
          exitCode: agentRes.exitCode,
          timedOut: agentRes.timedOut,
          wallSec: agentRes.wallSec,
          numTurns: agentRes.numTurns,
          listPriceUsd: agentRes.listPriceUsd,
          inputTokens: agentRes.inputTokens,
          outputTokens: agentRes.outputTokens,
          cacheReadTokens: agentRes.cacheReadTokens,
          cacheCreationTokens: agentRes.cacheCreationTokens,
          stopReason: agentRes.stopReason,
        },
        oracle: {
          calls: oracleCalls.length,
          okCalls: okCalls.length,
          fired: okCalls.length > 0,
          evaluated: lastOk?.evaluated ?? 0,
          killed: lastOk?.killed ?? 0,
          timeouts: lastOk?.timeouts ?? 0,
          survived: lastOk?.survived ?? 0,
          strictKillRate: lastOk?.strict_kill_rate ?? null,
          coveragePct: lastOk?.coverage_pct ?? null,
          wallSec: lastOk?.wall_sec ?? null,
          allCalls: oracleCalls,
        },
        touchedTestFiles: testFiles,
        touchedNonTestFiles: nonTestFiles,
        patchBytes: Buffer.byteLength(modelPatch, 'utf8'),
        hasTestPatch: modelPatch.trim().length > 0,
      },
    };
  } finally {
    if (containerStarted) {
      await spawnAsync('docker', ['rm', '-f', containerName], { env: DOCKER_ENV, timeoutMs: 20_000 });
      activeContainers.delete(containerName);
    }
    rmSync(workDir, { recursive: true, force: true });
    if (toolBin) rmSync(toolBin, { recursive: true, force: true });
    rmSync(telemetryLog, { force: true });
  }
}

async function main() {
  const allTasks = JSON.parse(readFileSync(TASKS_PATH, 'utf8'));
  let tasks = IDS_FILTER.length > 0
    ? allTasks.filter((t) => IDS_FILTER.includes(t.instance_id))
    : allTasks.slice(0, LIMIT);

  const checkpoints = loadCheckpoints();
  const pending = tasks.filter((t) => !checkpoints.has(t.instance_id));

  console.log(
    `[VERIFIED] Starting SWT-Bench Verified Docker-in-loop (${tasks.length} selected, ${pending.length} pending, ${checkpoints.size} resumed, workers=${WORKERS}, model=${MODEL_LABEL}; $0 cash OAuth)`,
  );

  let idx = 0;
  let rateLimitedFlag = false;
  let rateLimitMsg = '';
  let completedThisRun = 0;

  async function worker() {
    while (!rateLimitedFlag) {
      const myIdx = idx++;
      if (myIdx >= pending.length) break;
      const task = pending[myIdx];
      console.log(`[VERIFIED] START (${myIdx + 1}/${pending.length}) ${task.instance_id} [${task.repo}]`);
      try {
        const res = await runSingleTask(task);
        if (res.rateLimited) {
          rateLimitedFlag = true;
          rateLimitMsg = res.error || 'rate limited';
          console.error(`[VERIFIED] RATE_LIMITED on ${task.instance_id}: ${rateLimitMsg.slice(0, 200)}`);
          break;
        }
        const row = res.row;
        checkpoints.set(row.instance_id, row);
        appendFileSync(JSONL_PATH, `${JSON.stringify(row)}\n`);
        writePredictions(allTasks, checkpoints);
        completedThisRun++;
        console.log(
          `[VERIFIED] DONE  ${row.instance_id} | patch=${row.patchBytes}B | oracleFired=${row.oracle.fired} (calls=${row.oracle.okCalls}/${row.oracle.calls}, cov=${row.oracle.coveragePct ?? 'n/a'}%, sk=${row.oracle.killed}/${row.oracle.evaluated}) | turns=${row.agent.numTurns} wall=${row.agent.wallSec}s listUsd=$${(row.agent.listPriceUsd ?? 0).toFixed(3)}`,
        );
        if (completedThisRun % 25 === 0) {
          await maybePruneDockerDisk();
        }
      } catch (err) {
        console.error(`[VERIFIED] ERROR on ${task.instance_id}: ${err.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: WORKERS }, () => worker()));
  writePredictions(allTasks, checkpoints);

  const doneRows = tasks.map((t) => checkpoints.get(t.instance_id)).filter(Boolean);
  const fired = doneRows.filter((r) => r.oracle?.fired).length;
  const patched = doneRows.filter((r) => r.hasTestPatch).length;
  const meanWall = doneRows.length ? doneRows.reduce((s, r) => s + (r.agent.wallSec || 0), 0) / doneRows.length : 0;
  const meanTurns = doneRows.length ? doneRows.reduce((s, r) => s + (r.agent.numTurns || 0), 0) / doneRows.length : 0;
  const sumUsd = doneRows.reduce((s, r) => s + (r.agent.listPriceUsd || 0), 0);

  const md = [
    `# SWT-Bench Verified Docker-in-Loop Generation Summary`,
    ``,
    `- **Model:** \`${MODEL_LABEL}\``,
    `- **Completed:** \`${doneRows.length} / ${tasks.length}\` (\`${patched}\` non-empty test patches)`,
    `- **Live Cupel Oracle Firing Rate:** **\`${fired} / ${doneRows.length}\` (${doneRows.length ? ((100 * fired) / doneRows.length).toFixed(1) : '0.0'}%)**`,
    `- **Mean Turns / Wall Time:** \`${meanTurns.toFixed(2)}\` turns · \`${meanWall.toFixed(1)}s\``,
    `- **List-Price Equivalent:** \`$${sumUsd.toFixed(2)}\` (\`$0.00\` direct API spend via OAuth)`,
    `- **Predictions JSONL:** \`${join(PRED_DIR, `${MODEL_LABEL}.predictions.jsonl`)}\``,
    ``,
  ].join('\n');
  atomicWrite(SUMMARY_PATH, md);
  console.log(`\n${md}`);

  if (rateLimitedFlag) {
    console.error(`[VERIFIED] Paused cleanly (exit 75) with ${checkpoints.size} completed tasks: ${rateLimitMsg.slice(0, 160)}`);
    process.exit(75);
  }
}

main().catch((err) => {
  console.error(err);
  cleanupAllContainersSync();
  process.exit(1);
});
