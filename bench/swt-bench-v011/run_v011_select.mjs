#!/usr/bin/env node
/**
 * Cupel v0.11.0-select — Parallel Generate-and-Select + Cross-Model Plausible-Fix + Cupel Runner
 *
 * Supports both arms in the exact same hardened container harness for strict parity:
 *   --arm=control          Bare claude-opus-5.5 (--max-turns 18, swt-test only)
 *   --arm=cupel-v011-select:
 *     Stage 1: k=4 parallel blind Sonnet 5.5 candidates (--max-turns 8, isolated workspaces):
 *                cand-1, cand-2 = ultra-minimal surgical F-only
 *                cand-3, cand-4 = full-issue-branch F-only (all cases mentioned in problem_statement)
 *              + Hard Deterministic F-Only Gate (0 LLM calls; AST-strips passing new tests)
 *     Stage 2: Parallel Cross-Model Plausible-Fix Matrix (1 blind Opus 5.5 + 1 blind Sonnet 5.5 fix)
 *              + Valid-Fix Gate + cupel guard --invariance
 *              + Conditional Opus 5.5 fallback candidate ONLY when 0/4 Sonnet candidates reach PASS_INVARIANT
 *              + Cupel bug-line oracle (--focus-lines) on ALL PASS_INVARIANT candidates (ranking by focusCoveragePct + StrictKill)
 *     Stage 3: Opus 5.5 1-turn Surgical Selector (--max-turns 1 --tools "", structured JSON)
 *
 * Parallelism & Audit-Proof Guarantees:
 *  - Global Semaphore(--max-llm-concurrency=16) across --workers=6.
 *  - Isolated per-session host workspaces extracted from a single `git archive <base_commit>` tar (zero `.git` history).
 *  - Atomic POSIX mkdir lock inside `swt-test` serializes container test runs with zero races across parallel candidates.
 *  - `--disallowedTools WebFetch,WebSearch`, `--setting-sources ""`, `--strict-mcp-config`, `--network none`.
 *  - Complete `stream-json` transcripts saved per phase; pinned gitHead + oracleSha256.
 *  - Zero direct API spend (`env -u ANTHROPIC_API_KEY`, OAuth only); clean exit 75 on rate-limit/auth expiry.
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
const STRIP_AST_PATH = join(__dirname, 'strip_tests_ast.py');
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

export class Semaphore {
  constructor(limit) {
    this.limit = Math.max(1, limit);
    this.running = 0;
    this.queue = [];
  }
  async acquire() {
    if (this.running < this.limit) {
      this.running++;
      return;
    }
    await new Promise((resolveP) => this.queue.push(resolveP));
    this.running++;
  }
  release() {
    this.running = Math.max(0, this.running - 1);
    const next = this.queue.shift();
    if (next) next();
  }
  async run(fn) {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

function parseArgs(argv) {
  const opts = {
    arm: 'cupel-v011-select', // 'control' | 'cupel-v011-select'
    tasks: join(REPO_ROOT, 'bench/swt-bench-verified/tasks_433.json'),
    outDir: join(REPO_ROOT, 'bench/results/swt-bench-v011-verified'),
    candidates: 4,
    workers: 6,
    maxLlmConcurrency: 16,
    limit: 433,
    controlModel: 'opus',
    candModel: 'sonnet',
    selectorModel: 'opus',
    controlMaxTurns: 18,
    candMaxTurns: 8,
    fallbackMaxTurns: 12,
    fixMaxTurns: 10,
    agentTimeoutMs: 240_000,
    controlTimeoutMs: 420_000,
    dryRun: false,
    executeLive: false,
  };
  for (const a of argv) {
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--execute-live') opts.executeLive = true;
    else if (a.startsWith('--arm=')) opts.arm = a.slice(6);
    else if (a.startsWith('--tasks=')) opts.tasks = resolve(a.slice(8));
    else if (a.startsWith('--out-dir=')) opts.outDir = resolve(a.slice(10));
    else if (a.startsWith('--candidates=')) opts.candidates = Number(a.slice(13));
    else if (a.startsWith('--workers=')) opts.workers = Number(a.slice(10));
    else if (a.startsWith('--max-llm-concurrency=')) opts.maxLlmConcurrency = Number(a.slice(22));
    else if (a.startsWith('--limit=')) opts.limit = Number(a.slice(8));
  }
  if (!['control', 'cupel-v011-select'].includes(opts.arm)) {
    throw new Error(`--arm must be 'control' or 'cupel-v011-select', got ${opts.arm}`);
  }
  return opts;
}

export function buildHardenedClaudeArgs({ model, maxTurns, prompt, noTools = false }) {
  const args = [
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
  if (noTools) {
    args.push('--tools', '');
  }
  return args;
}

export function collectProvenance(opts) {
  const oracleSha256 = createHash('sha256').update(readFileSync(ORACLE_PATH)).digest('hex');
  const stripSha256 = createHash('sha256').update(readFileSync(STRIP_AST_PATH)).digest('hex');
  const gitHead = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/cupel/package.json'), 'utf8'));
  let claudeVersion = 'unavailable';
  const cv = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (cv.status === 0) claudeVersion = cv.stdout.trim();
  return {
    gitHead,
    cupelVersion: pkg.version,
    cupelGuardMode: 'v0.11-select-cross-model-branchcov-fallback',
    oracleScript: 'bench/swt-bench-v011/cupel_stdlib_oracle.py',
    oracleSha256,
    stripScriptSha256: stripSha256,
    nodeVersion: process.version,
    claudeVersion,
    disallowedTools: ['WebFetch', 'WebSearch'],
    networkMode: 'none',
    fullTranscriptsSaved: true,
    workers: opts?.workers ?? 6,
    maxLlmConcurrency: opts?.maxLlmConcurrency ?? 16,
  };
}

function swebenchImage(instanceId) {
  const slug = instanceId.replace(/__/g, '_1776_').toLowerCase();
  return `swebench/sweb.eval.x86_64.${slug}:latest`;
}

function isTestFilePath(p) {
  const l = p.toLowerCase();
  return /(^|\/)(tests?|testing)\//.test(l) || /(^|\/)test_[^/]+\.py$/.test(l) || /_tests?\.py$/.test(l);
}

function isRateLimitOrAuthError(text) {
  return /rate.?limit|overloaded|429|quota|limit reached|resets \d|usage limit|not logged in|authentication_error|invalid_api_key|oauth.*expired|token expired|\b401\b/i.test(text || '');
}

function isHardAuthOrWindowCap(text) {
  return /limit reached|resets \d|usage limit|not logged in|authentication_error|invalid_api_key|oauth.*expired|token expired|\b401\b/i.test(text || '');
}

function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

async function runClaudeSession({ sem, prompt, cwd, binDir, model, maxTurns, timeoutMs, transcriptPath, noTools = false }) {
  const execOnce = async () => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    if (binDir) env.PATH = `${binDir}:${env.PATH ?? ''}`;
    const args = buildHardenedClaudeArgs({ model, maxTurns, prompt, noTools });
    const res = await sem.run(() => runProc('claude', args, { cwd, env, timeoutMs }));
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
    const rateLimited = isError && isRateLimitOrAuthError(errText);
    const hardStop = isError && isHardAuthOrWindowCap(errText);
    return {
      ok: !isError,
      exitCode: res.code,
      timedOut: res.timedOut,
      rateLimited,
      hardStop,
      wallSec: res.wallSec,
      numTurns: resultEvent?.num_turns ?? 0,
      listPriceUsd: resultEvent?.total_cost_usd ?? 0,
      resultText: typeof resultEvent?.result === 'string' ? resultEvent.result : '',
      errorSnippet: isError ? errText.trim().slice(0, 220) : null,
    };
  };

  let out = await execOnce();
  // One jittered backoff retry ONLY for transient 429/overloaded (not hard 5-hr cap or auth expiry)
  if (out.rateLimited && !out.hardStop) {
    await sleepMs(15_000 + Math.floor(Math.random() * 10_000));
    out = await execOnce();
  }
  return out;
}

function createIsolatedWorkspace({ baseTarPath, workRoot, slotName, cname, repo }) {
  const wsDir = join(workRoot, `ws-${slotName}`);
  const binDir = join(workRoot, `bin-${slotName}`);
  const lockDir = join(workRoot, 'container.lock');
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const untar = spawnSync('tar', ['-xf', baseTarPath, '-C', wsDir], { stdio: 'ignore' });
  if (untar.status !== 0) throw new Error(`untar failed for ${slotName}`);

  spawnSync('git', ['-C', wsDir, 'init', '-q'], { stdio: 'ignore' });
  spawnSync('git', ['-C', wsDir, 'config', 'user.email', 'bench@vibernt.ai'], { stdio: 'ignore' });
  spawnSync('git', ['-C', wsDir, 'config', 'user.name', 'Cupel Bench'], { stdio: 'ignore' });
  spawnSync('git', ['-C', wsDir, 'add', '-A'], { stdio: 'ignore' });
  spawnSync('git', ['-C', wsDir, 'commit', '-q', '-m', 'base'], { stdio: 'ignore' });

  const dockerHost = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;

  let runBlock = `python -m pytest -q --tb=short -p no:cacheprovider "$@"`;
  if (repo === 'sympy/sympy') {
    runBlock = `python -W ignore::UserWarning -W ignore::SyntaxWarning bin/test -C "$@"`;
  } else if (repo === 'django/django') {
    runBlock = `ARGS=(); for a in "$@"; do if [[ "$a" == *.py ]]; then x="\${a#./}"; x="\${x#tests/}"; x="\${x%.py}"; x="\${x//\\//.}"; ARGS+=("$x"); else ARGS+=("$a"); fi; done; python tests/runtests.py --settings=test_sqlite --parallel 1 "\${ARGS[@]}"`;
  }

  // Atomic POSIX mkdir lock around container sync + test execution so parallel candidates never race inside /testbed
  const swtTest = `#!/usr/bin/env bash
set -eo pipefail
LOCK="${lockDir}"
WAITED=0
while ! mkdir "$LOCK" 2>/dev/null; do
  sleep 0.25
  WAITED=$((WAITED + 1))
  if [ "$WAITED" -gt 480 ]; then
    rmdir "$LOCK" 2>/dev/null || true
    WAITED=0
  fi
done
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

cd "${wsDir}"
export DOCKER_HOST="${dockerHost}"
docker exec "${cname}" bash -lc 'cd /testbed && git checkout -- . && git clean -fd -e "*.so" -e "*.pyd"' >/dev/null 2>&1 || true
FILES=$( { git diff --name-only --diff-filter=ACMR; git ls-files --others --exclude-standard; } | sort -u | grep -v '^\\.cupel/' || true )
if [ -n "$FILES" ]; then
  tar -cf - -T <(printf '%s\\n' "$FILES") | docker exec -i "${cname}" tar -xf - -C /testbed
fi
docker exec "${cname}" bash -lc 'export MPLBACKEND=Agg; source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && cd /testbed && ${runBlock}' -- "$@"
`;
  writeFileSync(join(binDir, 'swt-test'), swtTest, 'utf8');
  chmodSync(join(binDir, 'swt-test'), 0o755);
  return { wsDir, binDir };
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
  spawnSync('git', ['-C', workDir, 'add', '-N', '--', ...kept], { stdio: 'ignore' });
  const diff = spawnSync('git', ['-C', workDir, 'diff', '--', ...kept], { encoding: 'utf8' }).stdout || '';
  return { diff, files: kept };
}

function resetWorkDir(workDir) {
  spawnSync('git', ['-C', workDir, 'reset', '--hard', 'HEAD'], { stdio: 'ignore' });
  spawnSync('git', ['-C', workDir, 'clean', '-fd'], { stdio: 'ignore' });
}

export function extractDiffFocusLines(diffText) {
  const byFile = new Map();
  let curFile = null;
  let newLine = 0;
  for (const line of String(diffText || '').split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      curFile = line.slice(6).trim();
      if (!byFile.has(curFile)) byFile.set(curFile, new Set());
    } else if (line.startsWith('@@ ')) {
      const m = line.match(/\+(\d+)(?:,(\d+))?/);
      newLine = m ? Number(m[1]) : 0;
    } else if (curFile) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        byFile.get(curFile).add(newLine);
        newLine++;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        if (newLine > 0) byFile.get(curFile).add(newLine);
      } else if (!line.startsWith('\\')) {
        newLine++;
      }
    }
  }
  const out = [];
  for (const [file, set] of byFile.entries()) {
    if (!file.endsWith('.py') || isTestFilePath(file)) continue;
    const nums = [...set].filter((n) => n > 0).sort((a, b) => a - b);
    if (nums.length) out.push({ file, lines: nums, spec: nums.join(',') });
  }
  return out;
}

function runContainerOutcomes({ cname, repo, testFile, testDiff, fixDiff, outJsonHost, focusMut }) {
  const dockerHost = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;
  const env = { ...process.env, DOCKER_HOST: dockerHost };
  const tmpDir = dirname(outJsonHost);

  let applyCmd = '';
  if (fixDiff && fixDiff.trim()) {
    const fixPath = join(tmpDir, 'fix.diff');
    writeFileSync(fixPath, fixDiff, 'utf8');
    spawnSync('docker', ['cp', fixPath, `${cname}:/tmp/fix.diff`], { env, stdio: 'ignore' });
    applyCmd += 'git apply --whitespace=nowarn /tmp/fix.diff && ';
  }
  if (testDiff && testDiff.trim()) {
    const candPath = join(tmpDir, 'cand.diff');
    writeFileSync(candPath, testDiff, 'utf8');
    spawnSync('docker', ['cp', candPath, `${cname}:/tmp/cand.diff`], { env, stdio: 'ignore' });
    applyCmd += 'git apply --whitespace=nowarn /tmp/cand.diff && ';
  }

  const cmd =
    `set -e; export MPLBACKEND=Agg; cd /testbed; git checkout -- . && git clean -fd -e "*.so" -e "*.pyd"; ` +
    `${applyCmd}source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed && ` +
    `python /tmp/cupel_stdlib_oracle.py --repo '${repo}' --test '${testFile}' --outcomes-only --json-out /tmp/outcomes.json`;

  const p = spawnSync('docker', ['exec', cname, 'bash', '-lc', cmd], { env, encoding: 'utf8', timeout: 240_000, maxBuffer: 64 * 1024 * 1024 });
  let outcomes = {};
  let parsedOk = false;
  if (p.status === 0) {
    spawnSync('docker', ['cp', `${cname}:/tmp/outcomes.json`, outJsonHost], { env, stdio: 'ignore' });
    if (existsSync(outJsonHost)) {
      try {
        const j = JSON.parse(readFileSync(outJsonHost, 'utf8'));
        outcomes = j.outcomes ?? {};
        parsedOk = Boolean(j.ok);
      } catch {}
    }
  }

  let mutation = null;
  if (focusMut && p.status === 0) {
    const mutCmd =
      `set -e; export MPLBACKEND=Agg; cd /testbed; source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed; ` +
      `python /tmp/cupel_stdlib_oracle.py --repo '${repo}' --test '${testFile}' --source '${focusMut.file}' ` +
      `--focus-lines '${focusMut.spec}' --max-mutants 8 --max-seconds 18 --per-mutant-timeout 10 --json-out /tmp/mut.json`;
    const mp = spawnSync('docker', ['exec', cname, 'bash', '-lc', mutCmd], { env, encoding: 'utf8', timeout: 55_000 });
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
              focusCoveragePct: m.focus_coverage_pct ?? null,
              focusLinesCovered: m.focus_lines_covered ?? 0,
              focusLinesTotal: m.focus_lines_total ?? 0,
            };
          }
        } catch {}
      }
    }
  }

  spawnSync('docker', ['exec', cname, 'bash', '-lc', 'cd /testbed && git checkout -- . && git clean -fd -e "*.so" -e "*.pyd"'], { env, stdio: 'ignore' });
  return { ok: p.status === 0 && parsedOk, outcomes, mutation };
}

function runCupelGuardInvariance(matrixObj, tmpJsonPath) {
  writeFileSync(tmpJsonPath, JSON.stringify(matrixObj, null, 2), 'utf8');
  const jsonRes = spawnSync(process.execPath, [CUPEL_BIN, 'guard', '--invariance', tmpJsonPath, '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    exitCode: jsonRes.status,
    json: jsonRes.stdout ? JSON.parse(jsonRes.stdout) : null,
  };
}

function stripTestsFromDiff({ workDir, testFile, diffText, testNames, tmpDiffPath }) {
  resetWorkDir(workDir);
  writeFileSync(tmpDiffPath, diffText, 'utf8');
  const app = spawnSync('git', ['-C', workDir, 'apply', '--whitespace=nowarn', tmpDiffPath], { stdio: 'ignore' });
  if (app.status !== 0) {
    resetWorkDir(workDir);
    return null;
  }
  const absFile = join(workDir, testFile);
  const st = spawnSync('python3', [STRIP_AST_PATH, absFile, ...testNames], { encoding: 'utf8' });
  if (st.status !== 0 || !st.stdout.includes('removed=') || st.stdout.includes('removed=0')) {
    resetWorkDir(workDir);
    return null;
  }
  const { diff, files } = getWorkDiff(workDir, isTestFilePath);
  resetWorkDir(workDir);
  return diff.trim() ? { diff, files } : null;
}

function buildControlPrompt(task) {
  return `You are writing a minimal bug-reproducing unit test patch for repository \`${task.repo}\` (${task.instance_id}).

Rules:
- Edit ONLY test files. Do NOT edit production source files.
- Your new test(s) MUST fail on this buggy base commit and pass once the bug is fixed.
- Do NOT break any existing passing tests in the test file.
- Keep your patch minimal, focused on 1 test file, and strictly faithful to the issue specification.
- Run \`swt-test <test_file>\` to confirm your new regression test FAILS on this buggy base commit while existing tests pass.

Issue description:
${task.problem_statement}
`;
}

function buildStage1CandidatePrompt(task, k) {
  // cand-1 & cand-2: ultra-minimal surgical F-only
  // cand-3 & cand-4: full-issue-branch F-only (all cases/error branches explicitly mentioned in problem_statement)
  const angles = [
    'Write the smallest, cleanest unit test that directly reproduces the exact bug reported in the issue description.',
    'Focus strictly on the public observable contract implied by the issue description—avoid asserting exact error message wording, private helpers, or unrelated edge cases.',
    'Cover ALL distinct failing scenarios, input types, or error/edge branches explicitly mentioned in the issue description so every affected code branch is exercised—while keeping every added test strictly FAILING on the buggy base commit and zero speculative unrequested checks.',
    'Write thorough, implementation-independent F-only regression test(s) covering every case and boundary described in the issue so any valid fix passes and every bug branch is tested (avoid asserting exact message wording or private internals).',
  ];
  return `You are writing a bug-reproducing unit test patch for \`${task.repo}\` (${task.instance_id}).

Rules:
- Edit ONLY 1 existing test file (or add a minimal test file if none fits). Do NOT edit production source files.
- Add ONLY test(s) that FAIL on this buggy base commit and will PASS once the bug is fixed. Do NOT add extra tests that already pass on the buggy commit.
- Never assert speculative details not required by the issue (exact exception text, formatting, private attributes).
- Run \`swt-test <test_file>\` once to confirm your new test(s) FAIL on this buggy commit and existing tests still pass.
- ${angles[(k - 1) % angles.length]}

Issue description:
${task.problem_statement}
`;
}

function buildOpusFallbackPrompt(task) {
  return `You are writing a high-precision bug-reproducing unit test patch for \`${task.repo}\` (${task.instance_id}).

Rules:
- Edit ONLY test files (prefer 1 existing test file). Do NOT edit production source files.
- Carefully read the issue description and the relevant codebase implementation first so your test matches the exact public API contract and conventions of this repository.
- Add ONLY test(s) that FAIL on this buggy base commit and will cleanly PASS under any valid fix of the issue (no speculative exact error strings, no private internals, no tests that already pass on base).
- Exercise all key failure branches mentioned in the issue description.
- Run \`swt-test <test_file>\` to confirm your new test(s) FAIL on this buggy base commit while existing tests stay green.

Issue description:
${task.problem_statement}
`;
}

function buildPlausibleFixPrompt(task, modelTag) {
  return `You are fixing a bug in repository \`${task.repo}\` (${task.instance_id}).

Rules:
- Edit ONLY production source files (do NOT edit test files).
- Make the minimal, clean fix directly implied by the issue description.
- Run \`swt-test <relevant_test_file>\` to verify existing tests stay green.
${modelTag === 'sonnet' ? '- Keep the fix straightforward and idiomatic for this codebase.\n' : ''}
Issue description:
${task.problem_statement}
`;
}

function buildStage3SelectorPrompt({ task, entries, fixCount }) {
  const rows = entries.map((e) => {
    const m = e.evalObj.matrix.counts;
    const lint = e.evalObj.lint.warnings.map((w) => w.code).join(',') || 'none';
    const mut = e.mutation
      ? `bugLineCov=${e.mutation.focusCoveragePct ?? 'n/a'}% (${e.mutation.focusLinesCovered}/${e.mutation.focusLinesTotal} bug lines) | bugLineStrictKill=${e.mutation.strictKillRate}% (${e.mutation.killed}/${e.mutation.evaluated}, to=${e.mutation.timeouts})`
      : 'not_measured';
    const fixNote = e.perFixSummary.join(' | ');
    const diffClip = e.diff.length > 2600 ? `${e.diff.slice(0, 2600)}\n... [truncated]` : e.diff;
    return `### ${e.candidateId} (verdict=${e.evalObj.verdict}, files=${e.files.join(',')}, addedLines=${e.evalObj.lint.addedLineCount})
- Base gate: newFailing=${e.newFailing.length} [${e.newFailing.slice(0, 4).join(', ')}], remainingNewPassing=${e.newPassing.length}, strippedPassing=${e.strippedPassing.length}
- Cross-model fix matrix (${fixCount} valid fixes): verifiedInvariant=${m.verifiedInvariant}, fixDependent=${m.fixDependent}, overSpecified=${m.overSpecified}, preFixPinned=${m.preFixPinned} | ${fixNote}
- Static lint: ${lint} | Cupel oracle: ${mut}
\`\`\`diff
${diffClip}
\`\`\``;
  }).join('\n\n');

  return `You are the surgical test-patch selector for \`${task.repo}\` (${task.instance_id}).
Choose the SINGLE best candidate test patch from the candidates below.

Selection priority (strict order):
1. Clean F-only reproduction on base commit: ZERO pre-fix-pinned regressions and ZERO unrequested tests that already pass on base.
2. PASS_INVARIANT across ALL valid independent plausible fixes (Opus fix AND Sonnet fix) — proves implementation independence!
3. Strictly faithful to the issue description — REJECT candidates that over-specify unrequested exact error messages, private internals, or extra behavior not asked for in the issue.
4. Among clean PASS_INVARIANT candidates, PREFER higher Cupel bug-line coverage (\`bugLineCov\`) + \`bugLineStrictKill\` that covers all issue branches mentioned in the problem statement cleanly!

If the winning candidate contains a separate extra speculative \`def test_...\` function that is NOT needed to reproduce the issue, you may list its exact function name in \`stripTests\` (otherwise leave \`stripTests: []\`).

Respond with ONLY a single JSON object (no markdown fences, no commentary):
{"selectedCandidateId": "<candidateId>", "stripTests": [], "reason": "<one concise sentence>"}

Issue description:
${task.problem_statement}

Candidates:
${rows}
`;
}

function parseSelectorJson(text) {
  if (!text) return null;
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    if (typeof obj.selectedCandidateId === 'string') {
      return {
        selectedCandidateId: obj.selectedCandidateId.trim(),
        stripTests: Array.isArray(obj.stripTests) ? obj.stripTests.filter((x) => typeof x === 'string') : [],
        reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 240) : '',
      };
    }
  } catch {}
  return null;
}

async function processTask(task, opts, prov, dirs, sem) {
  const iid = task.instance_id;
  const repo = task.repo;
  const dockerHost = process.env.DOCKER_HOST || `unix://${process.env.HOME}/.colima/default/docker.sock`;
  const env = { ...process.env, DOCKER_HOST: dockerHost };
  const safeId = iid.replace(/[^a-zA-Z0-9_.-]/g, '-');
  const cname = `cupel-v11s-${opts.arm}-${safeId}-${process.pid}`;
  const workRoot = join(tmpdir(), `cupel-v11s-${opts.arm}-${safeId}-${process.pid}-${Date.now()}`);
  const baseTarPath = join(workRoot, 'base.tar');
  const evalTmp = join(workRoot, 'eval');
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
    spawnSync('docker', ['cp', ORACLE_PATH, `${cname}:/tmp/cupel_stdlib_oracle.py`], { env, check: true });

    // Export exact base_commit ONCE to base.tar (zero .git history!)
    const ar = spawnSync(
      'docker',
      ['exec', cname, 'bash', '-lc', `cd /testbed && git archive --format=tar ${task.base_commit}`],
      { env, maxBuffer: 256 * 1024 * 1024 },
    );
    if (ar.status !== 0) throw new Error(`git archive failed for ${iid}`);
    writeFileSync(baseTarPath, ar.stdout);

    if (opts.arm === 'control') {
      const { wsDir, binDir } = createIsolatedWorkspace({ baseTarPath, workRoot, slotName: 'control', cname, repo });
      const res = await runClaudeSession({
        sem,
        prompt: buildControlPrompt(task),
        cwd: wsDir,
        binDir,
        model: opts.controlModel,
        maxTurns: opts.controlMaxTurns,
        timeoutMs: opts.controlTimeoutMs,
        transcriptPath: join(dirs.transcripts, `${iid}.control.jsonl`),
      });
      totalTurns += res.numTurns;
      totalListUsd += res.listPriceUsd;
      rateLimited = res.rateLimited;
      const { diff, files } = getWorkDiff(wsDir, isTestFilePath);
      return {
        instance_id: iid,
        repo,
        base_commit: task.base_commit,
        arm: opts.arm,
        model_name_or_path: 'claude-opus-5.5-ctrl',
        timestamp: new Date().toISOString(),
        provenance: prov,
        ok: res.ok && !rateLimited && !res.timedOut,
        rateLimited,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns,
        totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: files,
        patchBytes: Buffer.byteLength(diff, 'utf8'),
        hasTestPatch: diff.trim().length > 0,
        finalPatch: diff,
        pipeline: null,
      };
    }

    // Utility workspace for host-side AST stripping
    const stripWs = createIsolatedWorkspace({ baseTarPath, workRoot, slotName: 'strip', cname, repo }).wsDir;

    // === STAGE 1: k=4 PARALLEL BLIND SONNET 5.5 CANDIDATES (2 ultra-minimal + 2 full-issue-branch) ===
    const candSlots = Array.from({ length: opts.candidates }, (_, i) => i + 1);
    const candResults = await Promise.all(
      candSlots.map(async (k) => {
        const { wsDir, binDir } = createIsolatedWorkspace({ baseTarPath, workRoot, slotName: `cand${k}`, cname, repo });
        const r = await runClaudeSession({
          sem,
          prompt: buildStage1CandidatePrompt(task, k),
          cwd: wsDir,
          binDir,
          model: opts.candModel,
          maxTurns: opts.candMaxTurns,
          timeoutMs: opts.agentTimeoutMs,
          transcriptPath: join(dirs.transcripts, `${iid}.cand${k}.jsonl`),
        });
        const { diff, files } = getWorkDiff(wsDir, isTestFilePath);
        try { rmSync(wsDir, { recursive: true, force: true }); } catch {}
        return { k, r, diff, files };
      }),
    );

    const rawCandidates = [];
    const seenHashes = new Set();
    for (const { k, r, diff, files } of candResults) {
      totalTurns += r.numTurns;
      totalListUsd += r.listPriceUsd;
      if (r.rateLimited) rateLimited = true;
      if (diff.trim()) {
        const h = createHash('sha256').update(diff).digest('hex');
        if (!seenHashes.has(h)) {
          seenHashes.add(h);
          rawCandidates.push({
            candidateId: `cand-${k}`,
            diff,
            files,
            testFile: files.find((f) => f.endsWith('.py')) || files[0],
            strippedPassing: [],
          });
        }
      }
    }

    if (rateLimited || !rawCandidates.length) {
      return {
        instance_id: iid, repo, base_commit: task.base_commit, arm: opts.arm,
        model_name_or_path: 'claude-sonnet+opus+cupel-0.11.0-select',
        timestamp: new Date().toISOString(), provenance: prov,
        ok: false, rateLimited,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns, totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: [], patchBytes: 0, hasTestPatch: false, finalPatch: '',
        pipeline: { rawCandidates: rawCandidates.length, status: rateLimited ? 'RATE_LIMITED_STAGE1' : 'NO_CANDIDATE' },
      };
    }

    // === HARD DETERMINISTIC F-ONLY GATE HELPER (0 LLM calls) ===
    const cleanBaseCache = new Map();
    const getCleanBase = (tf) => {
      if (!cleanBaseCache.has(tf)) {
        const r = runContainerOutcomes({
          cname, repo, testFile: tf, testDiff: null, fixDiff: null,
          outJsonHost: join(evalTmp, `cleanbase-${cleanBaseCache.size}.json`),
          focusMut: null,
        });
        cleanBaseCache.set(tf, r.outcomes);
      }
      return cleanBaseCache.get(tf);
    };

    const gateOneCandidate = (c) => {
      const cleanBase = getCleanBase(c.testFile);
      let baseRes = runContainerOutcomes({
        cname, repo, testFile: c.testFile, testDiff: c.diff, fixDiff: null,
        outJsonHost: join(evalTmp, `${c.candidateId}.base0.json`),
        focusMut: null,
      });
      const classifyBase = (outMap) => {
        const newFailing = [];
        const newPassing = [];
        for (const [tid, st] of Object.entries(outMap)) {
          const prev = cleanBase[tid];
          if (st === 'FAIL' && prev !== 'FAIL') newFailing.push(tid);
          else if (st === 'PASS' && prev === undefined) newPassing.push(tid);
        }
        return { newFailing, newPassing };
      };
      let { newFailing, newPassing } = classifyBase(baseRes.outcomes);

      // Deterministically AST-strip ONLY newly-added passing tests when cleanBase succeeded cleanly
      const cleanBaseValid = Object.keys(cleanBase).length > 0;
      if (cleanBaseValid && newPassing.length > 0 && newPassing.length <= 20 && newFailing.length > 0) {
        const stripped = stripTestsFromDiff({
          workDir: stripWs,
          testFile: c.testFile,
          diffText: c.diff,
          testNames: newPassing,
          tmpDiffPath: join(evalTmp, `${c.candidateId}.prestrip.diff`),
        });
        if (stripped) {
          const reRes = runContainerOutcomes({
            cname, repo, testFile: c.testFile, testDiff: stripped.diff, fixDiff: null,
            outJsonHost: join(evalTmp, `${c.candidateId}.base1.json`),
            focusMut: null,
          });
          const reCls = classifyBase(reRes.outcomes);
          if (reCls.newFailing.length > 0 && reCls.newPassing.length < newPassing.length) {
            c.diff = stripped.diff;
            c.files = stripped.files;
            c.strippedPassing = newPassing;
            baseRes = reRes;
            newFailing = reCls.newFailing;
            newPassing = reCls.newPassing;
          }
        }
      }
      return { ...c, baseOutcomes: baseRes.outcomes, newFailing, newPassing };
    };

    const gatedCandidates = rawCandidates.map(gateOneCandidate);
    const fOnlyPassers = gatedCandidates.filter((c) => c.newFailing.length > 0);
    const survivors = fOnlyPassers.length > 0 ? [...fOnlyPassers] : [...gatedCandidates];

    // === STAGE 2: PARALLEL CROSS-MODEL PLAUSIBLE FIXES (1 blind Opus + 1 blind Sonnet) ===
    const fixSpecs = [
      { id: 'opus_fix', model: opts.selectorModel },
      { id: 'sonnet_fix', model: opts.candModel },
    ];
    const fixRaw = await Promise.all(
      fixSpecs.map(async (fsSpec) => {
        const { wsDir, binDir } = createIsolatedWorkspace({ baseTarPath, workRoot, slotName: fsSpec.id, cname, repo });
        const fr = await runClaudeSession({
          sem,
          prompt: buildPlausibleFixPrompt(task, fsSpec.model),
          cwd: wsDir,
          binDir,
          model: fsSpec.model,
          maxTurns: opts.fixMaxTurns,
          timeoutMs: opts.agentTimeoutMs,
          transcriptPath: join(dirs.transcripts, `${iid}.${fsSpec.id}.jsonl`),
        });
        const { diff, files } = getWorkDiff(wsDir, (p) => !isTestFilePath(p) && p.endsWith('.py'));
        try { rmSync(wsDir, { recursive: true, force: true }); } catch {}
        return { fsSpec, fr, diff, files };
      }),
    );

    const validFixes = [];
    const primaryTestFile = survivors[0].testFile;
    const primaryCleanBase = getCleanBase(primaryTestFile);
    for (const { fsSpec, fr, diff, files } of fixRaw) {
      totalTurns += fr.numTurns;
      totalListUsd += fr.listPriceUsd;
      if (fr.rateLimited) rateLimited = true;
      if (!diff.trim()) continue;
      const chk = runContainerOutcomes({
        cname, repo, testFile: primaryTestFile, testDiff: null, fixDiff: diff,
        outJsonHost: join(evalTmp, `${fsSpec.id}.validcheck.json`),
        focusMut: null,
      });
      let newRegressions = 0;
      for (const [tid, st] of Object.entries(chk.outcomes)) {
        if (st === 'FAIL' && primaryCleanBase[tid] === 'PASS') newRegressions++;
      }
      if (chk.ok && newRegressions === 0) {
        validFixes.push({ fixId: fsSpec.id, diff, files, focus: extractDiffFocusLines(diff) });
      }
    }

    if (rateLimited) {
      return {
        instance_id: iid, repo, base_commit: task.base_commit, arm: opts.arm,
        model_name_or_path: 'claude-sonnet+opus+cupel-0.11.0-select',
        timestamp: new Date().toISOString(), provenance: prov,
        ok: false, rateLimited: true,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns, totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: survivors[0].files, patchBytes: Buffer.byteLength(survivors[0].diff, 'utf8'),
        hasTestPatch: true, finalPatch: survivors[0].diff,
        pipeline: { status: 'RATE_LIMITED_STAGE2' },
      };
    }

    const matrixItems = [];
    const perCandFixSummary = new Map();
    const evalCandidateAgainstFixes = (c) => {
      const fixOutcomesList = [];
      const fixSummaries = [];
      for (const vf of validFixes) {
        const fxRes = runContainerOutcomes({
          cname, repo, testFile: c.testFile, testDiff: c.diff, fixDiff: vf.diff,
          outJsonHost: join(evalTmp, `${c.candidateId}.${vf.fixId}.json`),
          focusMut: null,
        });
        fixOutcomesList.push(fxRes.outcomes);
        const f2p = c.newFailing.filter((t) => fxRes.outcomes[t] === 'PASS').length;
        const stillF = c.newFailing.filter((t) => fxRes.outcomes[t] !== 'PASS').length;
        fixSummaries.push(`${vf.fixId}: ${f2p}/${c.newFailing.length} F->P (stillF=${stillF})`);
      }
      perCandFixSummary.set(c.candidateId, fixSummaries);
      matrixItems.push({
        candidateId: c.candidateId,
        baseOutcomes: c.baseOutcomes,
        fixOutcomesList,
        diffText: c.diff,
        mutation: null,
      });
    };

    for (const c of survivors) evalCandidateAgainstFixes(c);

    let guardRes = runCupelGuardInvariance({ candidates: matrixItems }, join(evalTmp, 'invariance0.json'));
    let rankedList0 = guardRes.json?.ranked ?? [];

    // === CONDITIONAL OPUS 5.5 FALLBACK ONLY WHEN 0/4 SONNET CANDIDATES REACH PASS_INVARIANT ===
    let opusFallbackUsed = false;
    const hasPassInvariantBeforeFallback = rankedList0.some((x) => x.verdict === 'PASS_INVARIANT');
    if (!hasPassInvariantBeforeFallback) {
      opusFallbackUsed = true;
      const { wsDir, binDir } = createIsolatedWorkspace({ baseTarPath, workRoot, slotName: 'cand-opus', cname, repo });
      const fbRes = await runClaudeSession({
        sem,
        prompt: buildOpusFallbackPrompt(task),
        cwd: wsDir,
        binDir,
        model: opts.selectorModel,
        maxTurns: opts.fallbackMaxTurns,
        timeoutMs: opts.agentTimeoutMs,
        transcriptPath: join(dirs.transcripts, `${iid}.cand-opus.jsonl`),
      });
      totalTurns += fbRes.numTurns;
      totalListUsd += fbRes.listPriceUsd;
      if (fbRes.rateLimited) {
        rateLimited = true;
      } else {
        const { diff, files } = getWorkDiff(wsDir, isTestFilePath);
        if (diff.trim()) {
          const h = createHash('sha256').update(diff).digest('hex');
          if (!seenHashes.has(h)) {
            seenHashes.add(h);
            const rawOpus = {
              candidateId: 'cand-opus',
              diff,
              files,
              testFile: files.find((f) => f.endsWith('.py')) || files[0],
              strippedPassing: [],
            };
            const gatedOpus = gateOneCandidate(rawOpus);
            survivors.push(gatedOpus);
            evalCandidateAgainstFixes(gatedOpus);
            guardRes = runCupelGuardInvariance({ candidates: matrixItems }, join(evalTmp, 'invariance0b.json'));
            rankedList0 = guardRes.json?.ranked ?? [];
          }
        }
      }
      try { rmSync(wsDir, { recursive: true, force: true }); } catch {}
    }

    if (rateLimited) {
      return {
        instance_id: iid, repo, base_commit: task.base_commit, arm: opts.arm,
        model_name_or_path: 'claude-sonnet+opus+cupel-0.11.0-select',
        timestamp: new Date().toISOString(), provenance: prov,
        ok: false, rateLimited: true,
        wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
        totalTurns, totalListUsd: Number(totalListUsd.toFixed(4)),
        touchedTestFiles: survivors[0].files, patchBytes: Buffer.byteLength(survivors[0].diff, 'utf8'),
        hasTestPatch: true, finalPatch: survivors[0].diff,
        pipeline: { status: 'RATE_LIMITED_FALLBACK' },
      };
    }

    // === CUPEL BUG-LINE ORACLE (--focus-lines) ON ALL PASS_INVARIANT CANDIDATES (OR TOP-2 IF 0 PASS_INVARIANT) ===
    const primaryFocus = validFixes[0]?.focus?.[0] ?? null;
    const mutMap = new Map();
    if (validFixes.length > 0 && primaryFocus) {
      const passInvIds = rankedList0.filter((x) => x.verdict === 'PASS_INVARIANT').map((x) => x.candidateId);
      const targetsForMut = passInvIds.length > 0 ? passInvIds : rankedList0.slice(0, 2).map((x) => x.candidateId);
      for (const cid of targetsForMut) {
        const c = survivors.find((x) => x.candidateId === cid);
        if (!c) continue;
        const mRes = runContainerOutcomes({
          cname, repo, testFile: c.testFile, testDiff: c.diff, fixDiff: validFixes[0].diff,
          outJsonHost: join(evalTmp, `${cid}.bugmut.json`),
          focusMut: primaryFocus,
        });
        if (mRes.mutation) {
          mutMap.set(cid, mRes.mutation);
          const item = matrixItems.find((x) => x.candidateId === cid);
          if (item) item.mutation = mRes.mutation;
        }
      }
      guardRes = runCupelGuardInvariance({ candidates: matrixItems }, join(evalTmp, 'invariance1.json'));
    }

    const rankedListFinal = guardRes.json?.ranked ?? [];
    const evalById = new Map(rankedListFinal.map((x) => [x.candidateId, x]));
    const guardTopId = guardRes.json?.selected?.candidateId ?? survivors[0].candidateId;

    // === STAGE 3: OPUS 5.5 1-TURN SURGICAL SELECTOR ===
    let finalCand = survivors.find((c) => c.candidateId === guardTopId) ?? survivors[0];
    let selectorUsed = false;
    let selectorChoice = null;
    let selectorStripped = false;

    if (survivors.length > 1 || survivors[0].newPassing.length > 0) {
      selectorUsed = true;
      const entries = rankedListFinal.map((evObj) => {
        const c = survivors.find((x) => x.candidateId === evObj.candidateId);
        return {
          ...c,
          evalObj: evObj,
          mutation: mutMap.get(c.candidateId) ?? null,
          perFixSummary: perCandFixSummary.get(c.candidateId) ?? [],
        };
      });
      const selRes = await runClaudeSession({
        sem,
        prompt: buildStage3SelectorPrompt({ task, entries, fixCount: validFixes.length }),
        cwd: stripWs,
        binDir: null,
        model: opts.selectorModel,
        maxTurns: 1,
        timeoutMs: 90_000,
        transcriptPath: join(dirs.transcripts, `${iid}.selector.jsonl`),
        noTools: true,
      });
      totalTurns += selRes.numTurns;
      totalListUsd += selRes.listPriceUsd;
      if (selRes.rateLimited) rateLimited = true;
      selectorChoice = parseSelectorJson(selRes.resultText);
      if (selectorChoice) {
        const picked = survivors.find((c) => c.candidateId === selectorChoice.selectedCandidateId);
        if (picked) {
          finalCand = { ...picked };
          if (selectorChoice.stripTests?.length) {
            const stripped = stripTestsFromDiff({
              workDir: stripWs,
              testFile: finalCand.testFile,
              diffText: finalCand.diff,
              testNames: selectorChoice.stripTests,
              tmpDiffPath: join(evalTmp, 'selector.prestrip.diff'),
            });
            if (stripped) {
              const ver = runContainerOutcomes({
                cname, repo, testFile: finalCand.testFile, testDiff: stripped.diff, fixDiff: null,
                outJsonHost: join(evalTmp, 'selector.poststrip.json'),
                focusMut: null,
              });
              const cleanBase = getCleanBase(finalCand.testFile);
              const stillFails = Object.entries(ver.outcomes).some(([t, s]) => s === 'FAIL' && cleanBase[t] !== 'FAIL');
              if (stillFails) {
                finalCand.diff = stripped.diff;
                finalCand.files = stripped.files;
                selectorStripped = true;
              }
            }
          }
        }
      }
    }

    const finalEval = evalById.get(finalCand.candidateId);
    return {
      instance_id: iid,
      repo,
      base_commit: task.base_commit,
      arm: opts.arm,
      model_name_or_path: 'claude-sonnet+opus+cupel-0.11.0-select',
      timestamp: new Date().toISOString(),
      provenance: prov,
      ok: !rateLimited,
      rateLimited,
      wallSec: Number(((Date.now() - tStart) / 1000).toFixed(2)),
      totalTurns,
      totalListUsd: Number(totalListUsd.toFixed(4)),
      touchedTestFiles: finalCand.files,
      patchBytes: Buffer.byteLength(finalCand.diff, 'utf8'),
      hasTestPatch: finalCand.diff.trim().length > 0,
      finalPatch: finalCand.diff,
      pipeline: {
        rawUniqueCandidates: rawCandidates.length,
        fOnlySurvivors: fOnlyPassers.length,
        validFixes: validFixes.map((f) => f.fixId),
        opusFallbackUsed,
        mutMeasuredCount: mutMap.size,
        guardTopId,
        selectedCandidateId: finalCand.candidateId,
        selectorUsed,
        selectorOverrodeGuard: finalCand.candidateId !== guardTopId,
        selectorReason: selectorChoice?.reason ?? null,
        selectorStripped,
        stage1StrippedPassingCount: finalCand.strippedPassing?.length ?? 0,
        finalVerdict: finalEval?.verdict ?? null,
        bugLineMutation: mutMap.get(finalCand.candidateId) ?? null,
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
  const prov = collectProvenance(opts);
  const tasks = JSON.parse(readFileSync(opts.tasks, 'utf8')).slice(0, opts.limit);

  if (opts.dryRun) {
    console.log(JSON.stringify({
      status: 'DRY_RUN_OK',
      arm: opts.arm,
      tasksPath: opts.tasks,
      tasksLoaded: tasks.length,
      candidates: opts.candidates,
      workers: opts.workers,
      maxLlmConcurrency: opts.maxLlmConcurrency,
      provenance: prov,
      selectorFlags: buildHardenedClaudeArgs({ model: opts.selectorModel, maxTurns: 1, prompt: '<p>', noTools: true }).filter((x) => x !== '<p>'),
    }, null, 2));
    return;
  }

  if (!opts.executeLive) {
    console.error('[v0.11-select] Pass --execute-live (or --dry-run) to run.');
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
  const modelLabel = opts.arm === 'control' ? 'claude-opus-5.5-ctrl' : 'claude-sonnet+opus+cupel-0.11.0-select';
  const predPath = join(dirs.predictions, `${modelLabel}.predictions.jsonl`);

  const doneIds = new Set();
  if (existsSync(resultsPath)) {
    for (const line of readFileSync(resultsPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if (r.ok && r.hasTestPatch) doneIds.add(r.instance_id);
    }
  }

  const pending = tasks.filter((t) => !doneIds.has(t.instance_id));
  console.log(`[v0.11s:${opts.arm}] Starting | total=${tasks.length} resumed=${doneIds.size} pending=${pending.length} workers=${opts.workers} maxLlm=${opts.maxLlmConcurrency} network=none`);

  const sem = new Semaphore(opts.maxLlmConcurrency);
  let idx = 0;
  let stopForRateLimit = false;

  const worker = async () => {
    while (true) {
      if (stopForRateLimit) return;
      const myIdx = idx++;
      if (myIdx >= pending.length) return;
      const task = pending[myIdx];
      console.log(`[v0.11s:${opts.arm}] START (${myIdx + 1}/${pending.length}) ${task.instance_id}`);
      try {
        const row = await processTask(task, opts, prov, dirs, sem);
        if (row.rateLimited) {
          console.error(`[v0.11s:${opts.arm}] RATE_LIMIT_OR_AUTH on ${task.instance_id}; pausing cleanly without corrupting results.jsonl (exit 75)`);
          stopForRateLimit = true;
          return;
        }
        const patch = row.finalPatch ?? '';
        delete row.finalPatch;
        writeFileSync(join(dirs.patches, `${task.instance_id}.diff`), patch, 'utf8');
        appendFileSync(resultsPath, `${JSON.stringify(row)}\n`, 'utf8');
        const pInfo = row.pipeline
          ? ` | cands=${row.pipeline.rawUniqueCandidates} fOnly=${row.pipeline.fOnlySurvivors} fixes=${(row.pipeline.validFixes ?? []).length} fb=${row.pipeline.opusFallbackUsed ? 1 : 0} mut=${row.pipeline.mutMeasuredCount} sel=${row.pipeline.selectedCandidateId}(g=${row.pipeline.guardTopId}) v=${row.pipeline.finalVerdict}`
          : '';
        console.log(`[v0.11s:${opts.arm}] DONE  ${task.instance_id} | patch=${row.patchBytes}B turns=${row.totalTurns} wall=${row.wallSec}s usd=$${row.totalListUsd}${pInfo}`);
      } catch (err) {
        console.error(`[v0.11s:${opts.arm}] ERROR ${task.instance_id}: ${err?.message ?? err}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(opts.workers, Math.max(1, pending.length)) }, () => worker()));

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
  console.log(`[v0.11s:${opts.arm}] COMPLETE | predictions=${predLines.length}/${tasks.length} -> ${predPath}`);

  if (stopForRateLimit) process.exit(75);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    cleanupAllSync();
    console.error(err);
    process.exit(1);
  });
}
