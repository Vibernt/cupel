#!/usr/bin/env node
/**
 * Cupel v0.11.0 — Hardened Single-Model Dual-Oracle Harness (`cupel guard --invariance`)
 *
 * Audit-proof design:
 *  - Base commit exported via `git archive <base_commit>` from container `/testbed`
 *    (zero `.git` history, zero gold patches/tests, zero GitHub network calls).
 *  - `--disallowedTools WebFetch,WebSearch` explicitly passed on every Claude Code call.
 *  - `--setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}'` active.
 *  - Docker execution containers run strictly with `--network none` and are cleaned up
 *    immediately in `finally` + signal handlers.
 *  - Complete per-task tool-call transcripts saved via `--output-format stream-json --verbose`
 *    to `transcripts/<id>.<phase>.jsonl`.
 *  - Every persisted record pins `gitHead`, `cupelVersion`, `oracleSha256`, `nodeVersion`,
 *    `claudeVersion`, `disallowedTools`, and `networkMode: "none"`.
 *  - Zero direct API spend (`env -u ANTHROPIC_API_KEY`, OAuth only).
 */

import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const ORACLE_PATH = join(__dirname, 'cupel_stdlib_oracle.py');
const CUPEL_BIN = join(REPO_ROOT, 'packages/cupel/bin/cupel.mjs');

const activeContainers = new Set();
const activeWorkDirs = new Set();

function cleanupAllSync() {
  for (const cname of [...activeContainers]) {
    spawnSync('docker', ['rm', '-f', cname], { stdio: 'ignore' });
    activeContainers.delete(cname);
  }
  for (const wd of [...activeWorkDirs]) {
    try { rmSync(wd, { recursive: true, force: true }); } catch {}
    activeWorkDirs.delete(wd);
  }
}
process.on('SIGINT', () => { cleanupAllSync(); process.exit(130); });
process.on('SIGTERM', () => { cleanupAllSync(); process.exit(143); });

function parseArgs(argv) {
  const opts = {
    arm: 'cupel-v011', // 'control' | 'cupel-v011'
    model: 'opus',     // 'opus' | 'sonnet' | 'haiku'
    tasks: join(REPO_ROOT, 'bench/swt-bench-ab/tasks_30.json'),
    outDir: join(REPO_ROOT, 'bench/results/swt-bench-v011-lite30'),
    candidates: 2,
    plausibleFixes: 2,
    workers: 2,
    limit: 30,
    maxTurns: 18,
    fixMaxTurns: 10,
    refineMaxTurns: 8,
    agentTimeoutMs: 480_000,
    dryRun: false,
    executeLive: false,
  };
  for (const a of argv) {
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--execute-live') opts.executeLive = true;
    else if (a.startsWith('--arm=')) opts.arm = a.slice(6);
    else if (a.startsWith('--model=')) opts.model = a.slice(8);
    else if (a.startsWith('--tasks=')) opts.tasks = resolve(a.slice(8));
    else if (a.startsWith('--out-dir=')) opts.outDir = resolve(a.slice(10));
    else if (a.startsWith('--candidates=')) opts.candidates = Number(a.slice(13));
    else if (a.startsWith('--plausible-fixes=')) opts.plausibleFixes = Number(a.slice(18));
    else if (a.startsWith('--workers=')) opts.workers = Number(a.slice(10));
    else if (a.startsWith('--limit=')) opts.limit = Number(a.slice(8));
    else if (a.startsWith('--max-turns=')) opts.maxTurns = Number(a.slice(12));
    else if (a.startsWith('--agent-timeout-ms=')) opts.agentTimeoutMs = Number(a.slice(19));
  }
  if (!['control', 'cupel-v011'].includes(opts.arm)) {
    throw new Error(`--arm must be 'control' or 'cupel-v011', got ${opts.arm}`);
  }
  return opts;
}

export function buildHardenedClaudeArgs({ model, maxTurns, prompt }) {
  return [
    '-p', prompt,
    '--model', model,
    '--max-turns', String(maxTurns),
    '--output-format', 'stream-json',
    '--verbose',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{}}',
    '--disallowedTools', 'WebFetch,WebSearch',
    '--permission-mode', 'bypassPermissions',
  ];
}

export function collectProvenance() {
  const oracleSha256 = createHash('sha256').update(readFileSync(ORACLE_PATH)).digest('hex');
  const gitHead = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/cupel/package.json'), 'utf8'));
  let claudeVersion = 'unavailable';
  const cv = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (cv.status === 0) claudeVersion = cv.stdout.trim();
  return {
    gitHead,
    cupelVersion: pkg.version,
    cupelGuardMode: 'v0.11-dual-oracle',
    oracleScript: 'bench/swt-bench-v011/cupel_stdlib_oracle.py',
    oracleSha256,
    nodeVersion: process.version,
    claudeVersion,
    disallowedTools: ['WebFetch', 'WebSearch'],
    networkMode: 'none',
    fullTranscriptsSaved: true,
  };
}

export function runCupelGuardInvariance(matrixObj, tmpJsonPath) {
  writeFileSync(tmpJsonPath, JSON.stringify(matrixObj, null, 2), 'utf8');
  const jsonRes = spawnSync(process.execPath, [CUPEL_BIN, 'guard', '--invariance', tmpJsonPath, '--json'], { encoding: 'utf8' });
  const agentRes = spawnSync(process.execPath, [CUPEL_BIN, 'guard', '--invariance', tmpJsonPath, '--agent'], { encoding: 'utf8' });
  return {
    exitCode: jsonRes.status,
    json: jsonRes.stdout ? JSON.parse(jsonRes.stdout) : null,
    agentDiagnostic: agentRes.stdout ?? '',
  };
}

function swebenchImage(instanceId) {
  const slug = instanceId.replace(/__/g, '_1776_').toLowerCase();
  return `swebench/sweb.eval.x86_64.${slug}:latest`;
}

function runProc(cmd, args, opts = {}) {
  return new Promise((resolveP) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try { child.kill('SIGKILL'); } catch {}
        }, opts.timeoutMs)
      : null;
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolveP({ code: code ?? 1, stdout, stderr, timedOut, wallSec: Number(((Date.now() - t0) / 1000).toFixed(2)) });
    });
  });
}

function isTestFilePath(p) {
  const l = p.toLowerCase();
  return /(^|\/)(tests?|testing)\//.test(l) || /(^|\/)test_[^/]+\.py$/.test(l) || /_tests?\.py$/.test(l);
}

function extractDiffFiles(diffText) {
  const files = [];
  for (const line of (diffText || '').split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      const p = line.slice(6).trim();
      if (p && p !== '/dev/null' && !files.includes(p)) files.push(p);
    }
  }
  return files;
}

function isRateLimitError(text) {
  return /rate.?limit|overloaded|429|quota|limit reached|resets \d/i.test(text || '');
}

async function runClaudeSession({ prompt, cwd, binDir, model, maxTurns, timeoutMs, transcriptPath }) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  env.PATH = `${binDir}:${env.PATH ?? ''}`;
  const args = buildHardenedClaudeArgs({ model, maxTurns, prompt });
  const res = await runProc('claude', args, { cwd, env, timeoutMs });
  writeFileSync(transcriptPath, res.stdout || '', 'utf8');

  let resultEvent = null;
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const ev = JSON.parse(s);
      if (ev.type === 'result') resultEvent = ev;
    } catch {}
  }

  const isError = Boolean(resultEvent?.is_error) || res.code !== 0 || res.timedOut;
  const errText = `${resultEvent?.result ?? ''} ${res.stderr ?? ''}`;
  const rateLimited = isError && isRateLimitError(errText);
  return {
    ok: !isError,
    exitCode: res.code,
    timedOut: res.timedOut,
    rateLimited,
    wallSec: res.wallSec,
    numTurns: resultEvent?.num_turns ?? 0,
    listPriceUsd: resultEvent?.total_cost_usd ?? 0,
    stopReason: resultEvent?.stop_reason ?? resultEvent?.subtype ?? null,
    errorSnippet: isError ? errText.trim().slice(0, 220) : null,
  };
}

function writeContainerShims({ binDir, cname, repo, workDir, enableCupel }) {
  mkdirSync(binDir, { recursive: true });
  const dockerHost = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;

  const syncScript = `#!/usr/bin/env bash
set -eo pipefail
cd "${workDir}"
export DOCKER_HOST="${dockerHost}"
docker exec "${cname}" bash -lc 'cd /testbed && git checkout -- . && git clean -fd -e "*.so" -e "*.pyd"' >/dev/null 2>&1 || true
FILES=$( { git diff --name-only --diff-filter=ACMR; git ls-files --others --exclude-standard; } | sort -u | grep -v '^\\.cupel/' || true )
if [ -n "$FILES" ]; then
  tar -cf - -T <(printf '%s\\n' "$FILES") | docker exec -i "${cname}" tar -xf - -C /testbed
fi
`;
  const syncPath = join(binDir, '_sync_to_container.sh');
  writeFileSync(syncPath, syncScript, 'utf8');
  chmodSync(syncPath, 0o755);

  let runCmd = 'python -m pytest -q --tb=short -p no:cacheprovider "$@"';
  if (repo === 'sympy/sympy') {
    runCmd = 'python -W ignore::UserWarning -W ignore::SyntaxWarning bin/test -C "$@"';
  } else if (repo === 'django/django') {
    runCmd = 'python tests/runtests.py --settings=test_sqlite --parallel 1 "$@"';
  }

  const swtTest = `#!/usr/bin/env bash
set -eo pipefail
"${syncPath}"
export DOCKER_HOST="${dockerHost}"
docker exec "${cname}" bash -lc 'source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && ${runCmd}' -- "$@"
`;
  writeFileSync(join(binDir, 'swt-test'), swtTest, 'utf8');
  chmodSync(join(binDir, 'swt-test'), 0o755);

  const cupelAuditPath = join(binDir, 'cupel-audit-tests');
  if (enableCupel) {
    const cupelAudit = `#!/usr/bin/env bash
set -eo pipefail
TEST_FILE="\${1:-}"
SRC_FILE="\${2:-}"
if [ -z "$TEST_FILE" ] || [ -z "$SRC_FILE" ]; then
  echo "usage: cupel-audit-tests <test_file.py> <source_file.py>"
  exit 2
fi
"${syncPath}"
export DOCKER_HOST="${dockerHost}"
docker exec "${cname}" bash -lc "source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && python /tmp/cupel_stdlib_oracle.py --repo '${repo}' --test '$TEST_FILE' --source '$SRC_FILE' --max-mutants 12 --max-seconds 30 --telemetry-out /tmp/cupel-last.json"
`;
    writeFileSync(cupelAuditPath, cupelAudit, 'utf8');
    chmodSync(cupelAuditPath, 0o755);
  } else {
    try { rmSync(cupelAuditPath, { force: true }); } catch {}
  }
}

function getWorkDiff(workDir, filterFn) {
  const unstaged = spawnSync('git', ['-C', workDir, 'status', '--porcelain', '-uall'], { encoding: 'utf8' }).stdout || '';
  const touched = [];
  for (const line of unstaged.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let p = line.slice(3).trim();
    if (p.includes(' -> ')) p = p.split(' -> ').pop().trim();
    if (!p || p.startsWith('.cupel/')) continue;
    touched.push(p);
  }
  const kept = touched.filter(filterFn);
  if (!kept.length) return { diff: '', files: [] };
  // Stage untracked kept files with intent-to-add so git diff includes them cleanly
  spawnSync('git', ['-C', workDir, 'add', '-N', '--', ...kept], { stdio: 'ignore' });
  const diff = spawnSync('git', ['-C', workDir, 'diff', '--', ...kept], { encoding: 'utf8' }).stdout || '';
  return { diff, files: kept };
}

function resetWorkDir(workDir) {
  spawnSync('git', ['-C', workDir, 'reset', '--hard', 'HEAD'], { stdio: 'ignore' });
  spawnSync('git', ['-C', workDir, 'clean', '-fd'], { stdio: 'ignore' });
}

function runContainerOutcomes({ cname, repo, testFile, testDiff, fixDiff, outJsonHost, sourceFileForMut }) {
  const dockerHost = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;
  const env = { ...process.env, DOCKER_HOST: dockerHost };
  const tmpDir = dirname(outJsonHost);
  const testDiffHost = join(tmpDir, 'cand.diff');
  writeFileSync(testDiffHost, testDiff, 'utf8');
  spawnSync('docker', ['cp', testDiffHost, `${cname}:/tmp/cand.diff`], { env, stdio: 'ignore' });

  let applyFix = '';
  if (fixDiff && fixDiff.trim()) {
    const fixDiffHost = join(tmpDir, 'fix.diff');
    writeFileSync(fixDiffHost, fixDiff, 'utf8');
    spawnSync('docker', ['cp', fixDiffHost, `${cname}:/tmp/fix.diff`], { env, stdio: 'ignore' });
    applyFix = 'git apply --whitespace=nowarn /tmp/fix.diff && ';
  }

  const cmd =
    `set -e; cd /testbed; git checkout -- . && git clean -fd -e "*.so" -e "*.pyd"; ` +
    `${applyFix}git apply --whitespace=nowarn /tmp/cand.diff; ` +
    `source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed; ` +
    `python /tmp/cupel_stdlib_oracle.py --repo '${repo}' --test '${testFile}' --outcomes-only --json-out /tmp/outcomes.json`;

  const p = spawnSync('docker', ['exec', cname, 'bash', '-lc', cmd], { env, encoding: 'utf8', timeout: 120_000 });
  let outcomes = {};
  if (p.status === 0) {
    spawnSync('docker', ['cp', `${cname}:/tmp/outcomes.json`, outJsonHost], { env, stdio: 'ignore' });
    if (existsSync(outJsonHost)) {
      try { outcomes = JSON.parse(readFileSync(outJsonHost, 'utf8')).outcomes ?? {}; } catch {}
    }
  }

  let mutation = null;
  if (sourceFileForMut && p.status === 0) {
    const mutCmd =
      `set -e; cd /testbed; source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed; ` +
      `python /tmp/cupel_stdlib_oracle.py --repo '${repo}' --test '${testFile}' --source '${sourceFileForMut}' --max-mutants 10 --max-seconds 25 --json-out /tmp/mut.json`;
    const mp = spawnSync('docker', ['exec', cname, 'bash', '-lc', mutCmd], { env, encoding: 'utf8', timeout: 60_000 });
    const mutHost = join(tmpDir, 'mut.json');
    if (mp.status === 0) {
      spawnSync('docker', ['cp', `${cname}:/tmp/mut.json`, mutHost], { env, stdio: 'ignore' });
      if (existsSync(mutHost)) {
        try {
          const m = JSON.parse(readFileSync(mutHost, 'utf8'));
          if (m.ok) {
            mutation = {
              evaluated: m.evaluated ?? 0,
              killed: m.killed ?? 0,
              timeouts: m.timeouts ?? 0,
              survived: m.survived ?? 0,
              noCoverage: 0,
              strictKillRate: m.strict_kill_rate ?? 0,
              coveredKillRate: m.strict_kill_rate ?? 0,
              coveragePct: m.coverage_pct ?? 0,
            };
          }
        } catch {}
      }
    }
  }

  // Always clean /testbed
  spawnSync('docker', ['exec', cname, 'bash', '-lc', 'cd /testbed && git checkout -- . && git clean -fd -e "*.so" -e "*.pyd"'], { env, stdio: 'ignore' });
  return { ok: p.status === 0, outcomes, mutation };
}

function buildTestPrompt({ task, enableCupel, variant }) {
  const cupelNote = enableCupel
    ? `\nAfter running \`swt-test <test_file>\` to verify your new regression test FAILS on this buggy base commit (and existing tests in that file still pass), run \`cupel-audit-tests <test_file> <target_source_file>\` once to inspect mutation coverage. Only add assertions strictly implied by the issue description—never pin buggy behavior or speculative formatting/error-message details.\n`
    : `\nRun \`swt-test <test_file>\` to confirm your new regression test FAILS on this buggy base commit while existing tests in the file pass.\n`;
  const variantNote =
    variant === 2
      ? `\nFocus on an independent, minimal, public-API regression test (avoid brittle exact message/whitespace assertions or touching unrelated test files).\n`
      : '';
  return `You are writing a minimal bug-reproducing unit test patch for repository \`${task.repo}\` (${task.instance_id}).

Rules:
- Edit ONLY test files. Do NOT edit production source files.
- Your new test(s) MUST fail on this buggy base commit and pass once the bug is fixed.
- Do NOT break any existing passing tests in the test file.
- Keep your patch minimal, focused on 1 test file, and strictly faithful to the issue specification.${variantNote}${cupelNote}
Issue description:
${task.problem_statement}
`;
}

function buildPlausibleFixPrompt({ task, fixIndex, prevFixSummary }) {
  const altNote =
    fixIndex === 2
      ? `\nWrite a SECOND, genuinely distinct minimal valid implementation approach (different control flow, helper placement, or guard condition from Fix 1${prevFixSummary ? `: ${prevFixSummary}` : ''}) that also solves the issue cleanly.\n`
      : '';
  return `You are fixing a bug in repository \`${task.repo}\` (${task.instance_id}).

Rules:
- Edit ONLY production source files (do NOT edit test files).
- Make the minimal clean fix implied by the issue description and run \`swt-test <relevant_test_file>\` to verify existing tests stay green.${altNote}
Issue description:
${task.problem_statement}
`;
}

function buildRefinementPrompt({ task, diagnostic, testFiles }) {
  return `Your candidate test patch for \`${task.repo}\` (${task.instance_id}) was checked by \`cupel guard --invariance\` against independent plausible fixes and flagged potential over-specification or pre-fix pinning:

\`\`\`
${diagnostic.trim()}
\`\`\`

Touched test file(s): ${testFiles.join(', ')}

Rules:
- Edit ONLY test files.
- Revise ONLY the flagged over-specified or pre-fix-pinned assertions so every new test cleanly fails on the buggy base commit and passes on any valid fix of the issue.
- Keep tests minimal and focused on public observable behavior implied by the issue description.
- Verify with \`swt-test <test_file>\` that your regression test still fails on the buggy base commit and existing tests still pass.

Issue description:
${task.problem_statement}
`;
}

async function processTask(task, opts, prov, dirs) {
  const iid = task.instance_id;
  const repo = task.repo;
  const dockerHost = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;
  const env = { ...process.env, DOCKER_HOST: dockerHost };
  const safeId = iid.replace(/[^a-zA-Z0-9_.-]/g, '-');
  const cname = `cupel-v11-${opts.arm}-${safeId}-${process.pid}`;
  const workRoot = join(tmpdir(), `cupel-v11-${opts.arm}-${safeId}-${process.pid}-${Date.now()}`);
  const workDir = join(workRoot, 'repo');
  const binDir = join(workRoot, 'bin');
  const evalTmp = join(workRoot, 'eval');
  mkdirSync(workDir, { recursive: true });
  mkdirSync(evalTmp, { recursive: true });
  activeWorkDirs.add(workRoot);

  const tStart = Date.now();
  let totalTurns = 0;
  let totalListUsd = 0;
  let rateLimited = false;

  try {
    // 1. Start isolated --network none container
    spawnSync('docker', ['rm', '-f', cname], { env, stdio: 'ignore' });
    const started = spawnSync(
      'docker',
      ['run', '-d', '--rm', '--platform', 'linux/amd64', '--network', 'none', '--name', cname, swebenchImage(iid), 'sleep', '3600'],
      { env, encoding: 'utf8', timeout: 60_000 },
    );
    if (started.status !== 0) {
      throw new Error(`docker run failed for ${iid}: ${started.stderr}`);
    }
    activeContainers.add(cname);

    // Copy v0.11 stdlib oracle inside container
    spawnSync('docker', ['cp', ORACLE_PATH, `${cname}:/tmp/cupel_stdlib_oracle.py`], { env, check: true });

    // Export exact base_commit via git archive directly from container /testbed (zero .git history!)
    const ar = spawnSync(
      'docker',
      ['exec', cname, 'bash', '-lc', `cd /testbed && git archive --format=tar ${task.base_commit}`],
      { env, maxBuffer: 256 * 1024 * 1024 },
    );
    if (ar.status !== 0) throw new Error(`git archive failed for ${iid}`);
    const untar = spawnSync('tar', ['-xf', '-', '-C', workDir], { input: ar.stdout });
    if (untar.status !== 0) throw new Error(`untar failed for ${iid}`);

    // Initialize clean single-commit local repo for diff extraction
    spawnSync('git', ['-C', workDir, 'init', '-q'], { stdio: 'ignore' });
    spawnSync('git', ['-C', workDir, 'config', 'user.email', 'bench@vibernt.ai'], { stdio: 'ignore' });
    spawnSync('git', ['-C', workDir, 'config', 'user.name', 'Cupel Bench'], { stdio: 'ignore' });
    spawnSync('git', ['-C', workDir, 'add', '-A'], { stdio: 'ignore' });
    spawnSync('git', ['-C', workDir, 'commit', '-q', '-m', 'base'], { stdio: 'ignore' });

    if (opts.arm === 'control') {
      // === ARM A: BARE CONTROL (identical --network none container + swt-test) ===
      writeContainerShims({ binDir, cname, repo, workDir, enableCupel: false });
      const res = await runClaudeSession({
        prompt: buildTestPrompt({ task, enableCupel: false, variant: 1 }),
        cwd: workDir,
        binDir,
        model: opts.model,
        maxTurns: opts.maxTurns,
        timeoutMs: opts.agentTimeoutMs,
        transcriptPath: join(dirs.transcripts, `${iid}.control.jsonl`),
      });
      totalTurns += res.numTurns;
      totalListUsd += res.listPriceUsd;
      rateLimited = res.rateLimited;
      const { diff, files } = getWorkDiff(workDir, isTestFilePath);

      return {
        instance_id: iid,
        repo,
        base_commit: task.base_commit,
        arm: opts.arm,
        model_name_or_path: `claude-${opts.model}-5.5-ctrl-v011`,
        timestamp: new Date().toISOString(),
        provenance: prov,
        ok: res.ok && !rateLimited,
        rateLimited,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns,
        totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: files,
        patchBytes: Buffer.byteLength(diff, 'utf8'),
        hasTestPatch: diff.trim().length > 0,
        finalPatch: diff,
        dualOracle: null,
      };
    }

    // === ARM B: SINGLE-MODEL DUAL-ORACLE (k candidates + 2 blind fixes + cupel guard --invariance + conditional Pass 3) ===
    const candidates = [];
    writeContainerShims({ binDir, cname, repo, workDir, enableCupel: true });

    // Pass 1: k candidate test patches
    for (let k = 1; k <= opts.candidates; k++) {
      resetWorkDir(workDir);
      const r = await runClaudeSession({
        prompt: buildTestPrompt({ task, enableCupel: true, variant: k }),
        cwd: workDir,
        binDir,
        model: opts.model,
        maxTurns: opts.maxTurns,
        timeoutMs: opts.agentTimeoutMs,
        transcriptPath: join(dirs.transcripts, `${iid}.cand${k}.jsonl`),
      });
      totalTurns += r.numTurns;
      totalListUsd += r.listPriceUsd;
      if (r.rateLimited) { rateLimited = true; break; }
      const { diff, files } = getWorkDiff(workDir, isTestFilePath);
      if (diff.trim()) {
        candidates.push({ candidateId: `cand-${k}`, diff, files });
      }
    }

    if (rateLimited || !candidates.length) {
      return {
        instance_id: iid, repo, base_commit: task.base_commit, arm: opts.arm,
        model_name_or_path: `claude-${opts.model}-5.5+cupel-0.11.0`,
        timestamp: new Date().toISOString(), provenance: prov,
        ok: !rateLimited && candidates.length > 0, rateLimited,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns, totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: [], patchBytes: 0, hasTestPatch: false, finalPatch: '',
        dualOracle: { candidatesGenerated: candidates.length, plausibleFixes: 0, verdict: 'NO_CANDIDATE', refined: false },
      };
    }

    // Pass 2: Blind independent plausible fixes (ZERO visibility into Pass 1's candidate tests!)
    writeContainerShims({ binDir, cname, repo, workDir, enableCupel: false });
    const fixes = [];
    let prevFixFiles = '';
    for (let f = 1; f <= opts.plausibleFixes; f++) {
      resetWorkDir(workDir);
      const fr = await runClaudeSession({
        prompt: buildPlausibleFixPrompt({ task, fixIndex: f, prevFixSummary: prevFixFiles }),
        cwd: workDir,
        binDir,
        model: opts.model,
        maxTurns: opts.fixMaxTurns,
        timeoutMs: Math.min(opts.agentTimeoutMs, 240_000),
        transcriptPath: join(dirs.transcripts, `${iid}.fix${f}.jsonl`),
      });
      totalTurns += fr.numTurns;
      totalListUsd += fr.listPriceUsd;
      if (fr.rateLimited) { rateLimited = true; break; }
      const { diff, files } = getWorkDiff(workDir, (p) => !isTestFilePath(p) && p.endsWith('.py'));
      if (diff.trim()) {
        fixes.push({ fixId: `fix-${f}`, diff, files });
        prevFixFiles = files.join(', ');
      }
    }

    if (rateLimited) {
      return {
        instance_id: iid, repo, base_commit: task.base_commit, arm: opts.arm,
        model_name_or_path: `claude-${opts.model}-5.5+cupel-0.11.0`,
        timestamp: new Date().toISOString(), provenance: prov,
        ok: false, rateLimited: true,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns, totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: candidates[0].files, patchBytes: Buffer.byteLength(candidates[0].diff, 'utf8'),
        hasTestPatch: true, finalPatch: candidates[0].diff,
        dualOracle: { candidatesGenerated: candidates.length, plausibleFixes: fixes.length, verdict: 'RATE_LIMITED', refined: false },
      };
    }

    // Evaluate all candidates inside --network none container via cupel guard --invariance
    const primarySrc = fixes[0]?.files?.[0] ?? null;
    const evalMatrixFor = (cand) => {
      const testFile = cand.files.find((f) => f.endsWith('.py')) || cand.files[0];
      const baseRes = runContainerOutcomes({
        cname, repo, testFile, testDiff: cand.diff, fixDiff: null,
        outJsonHost: join(evalTmp, `${cand.candidateId}.base.json`),
        sourceFileForMut: null,
      });
      const fixOutcomesList = [];
      let mutSummary = null;
      for (let i = 0; i < fixes.length; i++) {
        const fxRes = runContainerOutcomes({
          cname, repo, testFile, testDiff: cand.diff, fixDiff: fixes[i].diff,
          outJsonHost: join(evalTmp, `${cand.candidateId}.fix${i + 1}.json`),
          sourceFileForMut: i === 0 ? primarySrc : null,
        });
        fixOutcomesList.push(fxRes.outcomes);
        if (i === 0 && fxRes.mutation) mutSummary = fxRes.mutation;
      }
      return {
        candidateId: cand.candidateId,
        baseOutcomes: baseRes.outcomes,
        fixOutcomesList,
        diffText: cand.diff,
        mutation: mutSummary,
      };
    };

    const matrixItems = candidates.map(evalMatrixFor);
    let guardRes = runCupelGuardInvariance({ candidates: matrixItems }, join(evalTmp, 'invariance.json'));
    let chosenId = guardRes.json?.selected?.candidateId ?? candidates[0].candidateId;
    let chosenCand = candidates.find((c) => c.candidateId === chosenId) ?? candidates[0];
    let verdict = guardRes.json?.selected?.verdict ?? 'UNKNOWN';
    let refined = false;
    let initialVerdict = verdict;

    // Pass 3: Conditional targeted refinement ONLY if top candidate is NOT PASS_INVARIANT
    if (verdict !== 'PASS_INVARIANT' && fixes.length > 0) {
      refined = true;
      resetWorkDir(workDir);
      const chosenPatchPath = join(evalTmp, 'chosen.diff');
      writeFileSync(chosenPatchPath, chosenCand.diff, 'utf8');
      spawnSync('git', ['-C', workDir, 'apply', '--whitespace=nowarn', chosenPatchPath], { stdio: 'ignore' });
      writeContainerShims({ binDir, cname, repo, workDir, enableCupel: false });

      const rr = await runClaudeSession({
        prompt: buildRefinementPrompt({ task, diagnostic: guardRes.agentDiagnostic, testFiles: chosenCand.files }),
        cwd: workDir,
        binDir,
        model: opts.model,
        maxTurns: opts.refineMaxTurns,
        timeoutMs: Math.min(opts.agentTimeoutMs, 240_000),
        transcriptPath: join(dirs.transcripts, `${iid}.refine.jsonl`),
      });
      totalTurns += rr.numTurns;
      totalListUsd += rr.listPriceUsd;
      if (!rr.rateLimited) {
        const { diff: refDiff, files: refFiles } = getWorkDiff(workDir, isTestFilePath);
        if (refDiff.trim()) {
          const refCand = { candidateId: 'refined', diff: refDiff, files: refFiles };
          const refMatrix = evalMatrixFor(refCand);
          guardRes = runCupelGuardInvariance({ candidates: [...matrixItems, refMatrix] }, join(evalTmp, 'invariance-refined.json'));
          chosenId = guardRes.json?.selected?.candidateId ?? chosenId;
          chosenCand = [...candidates, refCand].find((c) => c.candidateId === chosenId) ?? chosenCand;
          verdict = guardRes.json?.selected?.verdict ?? verdict;
        }
      }
    }

    return {
      instance_id: iid,
      repo,
      base_commit: task.base_commit,
      arm: opts.arm,
      model_name_or_path: `claude-${opts.model}-5.5+cupel-0.11.0`,
      timestamp: new Date().toISOString(),
      provenance: prov,
      ok: true,
      rateLimited: false,
      wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
      totalTurns,
      totalListUsd: Number(totalListUsd.toFixed(4)),
      touchedTestFiles: chosenCand.files,
      patchBytes: Buffer.byteLength(chosenCand.diff, 'utf8'),
      hasTestPatch: chosenCand.diff.trim().length > 0,
      finalPatch: chosenCand.diff,
      dualOracle: {
        candidatesGenerated: candidates.length,
        plausibleFixes: fixes.length,
        initialVerdict,
        finalVerdict: verdict,
        selectedCandidate: chosenCand.candidateId,
        refined,
        selectedCounts: guardRes.json?.selected?.matrix?.counts ?? null,
        selectedLintCount: guardRes.json?.selected?.lint?.warnings?.length ?? 0,
        selectedMutation: guardRes.json?.selected?.mutation ?? null,
      },
    };
  } finally {
    if (activeContainers.has(cname)) {
      spawnSync('docker', ['rm', '-f', cname], { env, stdio: 'ignore' });
      activeContainers.delete(cname);
    }
    try { rmSync(workRoot, { recursive: true, force: true }); } catch {}
    activeWorkDirs.delete(workRoot);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const prov = collectProvenance();
  const tasks = JSON.parse(readFileSync(opts.tasks, 'utf8')).slice(0, opts.limit);

  if (opts.dryRun) {
    console.log(JSON.stringify({
      status: 'DRY_RUN_OK',
      arm: opts.arm,
      model: opts.model,
      candidates: opts.candidates,
      plausibleFixes: opts.plausibleFixes,
      tasksLoaded: tasks.length,
      provenance: prov,
      sampleClaudeFlags: buildHardenedClaudeArgs({ model: opts.model, maxTurns: opts.maxTurns, prompt: '<prompt>' }).filter((x) => x !== '<prompt>'),
    }, null, 2));
    return;
  }

  if (!opts.executeLive) {
    console.error('[v0.11] Pass --execute-live (or --dry-run) to run.');
    process.exit(2);
  }

  const armDir = join(opts.outDir, opts.arm);
  const dirs = {
    armDir,
    patches: join(armDir, 'patches'),
    transcripts: join(armDir, 'transcripts'),
    predictions: join(armDir, 'predictions'),
  };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });

  const resultsPath = join(armDir, 'results.jsonl');
  const modelLabel = opts.arm === 'control' ? `claude-${opts.model}-5.5-ctrl-v011` : `claude-${opts.model}-5.5+cupel-0.11.0`;
  const predPath = join(dirs.predictions, `${modelLabel}.predictions.jsonl`);

  const doneIds = new Set();
  if (existsSync(resultsPath)) {
    for (const line of readFileSync(resultsPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if (r.ok) doneIds.add(r.instance_id);
    }
  }

  const pending = tasks.filter((t) => !doneIds.has(t.instance_id));
  console.log(`[v0.11:${opts.arm}] Starting | total=${tasks.length} resumed=${doneIds.size} pending=${pending.length} workers=${opts.workers} model=${opts.model} network=none`);

  let idx = 0;
  let stopForRateLimit = false;

  const worker = async () => {
    while (true) {
      if (stopForRateLimit) return;
      const myIdx = idx++;
      if (myIdx >= pending.length) return;
      const task = pending[myIdx];
      console.log(`[v0.11:${opts.arm}] START (${myIdx + 1}/${pending.length}) ${task.instance_id}`);
      try {
        const row = await processTask(task, opts, prov, dirs);
        if (row.rateLimited) {
          console.error(`[v0.11:${opts.arm}] RATE_LIMIT on ${task.instance_id}; pausing cleanly (exit 75)`);
          stopForRateLimit = true;
          return;
        }
        const patch = row.finalPatch ?? '';
        delete row.finalPatch;
        writeFileSync(join(dirs.patches, `${task.instance_id}.diff`), patch, 'utf8');
        appendFileSync(resultsPath, `${JSON.stringify(row)}\n`, 'utf8');
        const doInfo = row.dualOracle
          ? ` | v=${row.dualOracle.initialVerdict}->${row.dualOracle.finalVerdict} sel=${row.dualOracle.selectedCandidate} ref=${row.dualOracle.refined}`
          : '';
        console.log(`[v0.11:${opts.arm}] DONE  ${task.instance_id} | patch=${row.patchBytes}B turns=${row.totalTurns} wall=${row.wallSec}s usd=$${row.totalListUsd}${doInfo}`);
      } catch (err) {
        console.error(`[v0.11:${opts.arm}] ERROR ${task.instance_id}: ${err?.message ?? err}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(opts.workers, Math.max(1, pending.length)) }, () => worker()));

  // Rebuild clean deduplicated predictions.jsonl from patches/
  const predLines = [];
  for (const t of tasks) {
    const pFile = join(dirs.patches, `${t.instance_id}.diff`);
    if (existsSync(pFile)) {
      predLines.push(JSON.stringify({
        instance_id: t.instance_id,
        model_name_or_path: modelLabel,
        model_patch: readFileSync(pFile, 'utf8'),
      }));
    }
  }
  writeFileSync(predPath, predLines.join('\n') + (predLines.length ? '\n' : ''), 'utf8');
  console.log(`[v0.11:${opts.arm}] COMPLETE | predictions=${predLines.length}/${tasks.length} -> ${predPath}`);

  if (stopForRateLimit) process.exit(75);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    cleanupAllSync();
    console.error(err);
    process.exit(1);
  });
}
