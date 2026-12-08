#!/usr/bin/env node
// Deterministic pre-validator for 30 official SWT-bench Lite tasks (subset of princeton-nlp/SWE-bench_Lite
// excluding logic-star-ai/swt-bench/dataset/filter_cases_lite.txt) on Python 3.12 + pytest.
// Zero cherry-picking: selects newest tasks per pure-Python repo and verifies gold F2P reproducibility
// (gold test_patch FAILS on base_commit and PASSES on base_commit + gold patch) before any LLM call.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CUPEL_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WORK = '/private/tmp/cupel-swt-bench';
const REPOS_DIR = join(WORK, 'repos');
const VENVS_DIR = join(WORK, 'venvs');
const WT_DIR = join(WORK, 'validate-wt');
const OUT_TASKS = join(CUPEL_ROOT, 'bench/swt-bench-ab/tasks_30.json');
const OUT_DISCLOSURE = join(CUPEL_ROOT, 'bench/swt-bench-ab/prepare_disclosure.json');
const PY312 = existsSync('/opt/homebrew/bin/python3.12') ? '/opt/homebrew/bin/python3.12' : 'python3';

for (const d of [REPOS_DIR, VENVS_DIR, WT_DIR]) mkdirSync(d, { recursive: true });

const REPO_SPECS = {
  'pallets/flask': {
    slug: 'flask',
    maxPick: 2,
    deps: "'pytest<8' 'werkzeug>=2.2,<3' 'jinja2>=3.1' 'click>=8.1' 'itsdangerous>=2.1' blinker markupsafe",
    pythonPathSub: 'src',
  },
  'pylint-dev/pylint': {
    slug: 'pylint',
    maxPick: 6,
    deps: "'pytest<8' 'astroid>=2.12.13,<2.16' dill isort mccabe platformdirs tomlkit typing-extensions colorama",
    pythonPathSub: '.',
  },
  'sphinx-doc/sphinx': {
    slug: 'sphinx',
    maxPick: 4,
    deps: "'pytest<8' 'docutils>=0.18,<0.20' 'jinja2>=3.0' pygments snowballstemmer babel alabaster imagesize requests packaging sphinxcontrib-applehelp sphinxcontrib-devhelp sphinxcontrib-htmlhelp sphinxcontrib-jsmath sphinxcontrib-qthelp sphinxcontrib-serializinghtml html5lib",
    pythonPathSub: '.',
  },
  'sympy/sympy': {
    slug: 'sympy',
    maxPick: 26,
    deps: "'pytest<8' mpmath setuptools",
    pythonPathSub: '.',
  },
};

function run(cmd, { cwd, env, input, timeoutMs = 120_000 } = {}) {
  const e = { ...process.env, ...env };
  for (const k of Object.keys(e)) if (/ANTHROPIC|OPENAI|GEMINI|CLAUDE/i.test(k)) delete e[k];
  e.PATH = `/opt/homebrew/bin:${process.env.HOME}/.local/bin:${e.PATH ?? '/usr/bin:/bin'}`;
  const r = spawnSync('/bin/zsh', ['-c', cmd], {
    cwd,
    env: e,
    input,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1 << 25,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', timedOut: r.error?.code === 'ETIMEDOUT' };
}

function parsePatchFiles(diffText) {
  const files = new Set();
  for (const line of String(diffText ?? '').split('\n')) {
    const m = /^\+\+\+ b\/(.+)$/.exec(line);
    if (m && m[1] !== '/dev/null') files.add(m[1]);
  }
  return [...files];
}

function ensureRepo(repo, spec) {
  const dir = join(REPOS_DIR, spec.slug);
  if (!existsSync(join(dir, '.git'))) {
    console.log(`[prepare] Cloning ${repo} (blobless)...`);
    const r = run(`git clone --filter=blob:none https://github.com/${repo}.git ${dir}`, { timeoutMs: 300_000 });
    if (r.status !== 0) throw new Error(`clone failed for ${repo}: ${r.stderr}`);
  }
  const venv = join(VENVS_DIR, spec.slug);
  if (!existsSync(join(venv, 'bin/pytest'))) {
    console.log(`[prepare] Creating Python 3.12 venv for ${repo}...`);
    const mk = run(`uv venv --python ${PY312} ${venv}`, { timeoutMs: 120_000 });
    if (mk.status !== 0) throw new Error(`venv failed for ${repo}: ${mk.stderr}`);
    const inst = run(`uv pip install --python ${venv}/bin/python ${spec.deps}`, { timeoutMs: 300_000 });
    if (inst.status !== 0) throw new Error(`deps failed for ${repo}: ${inst.stderr}`);
  }
  return { dir, venv };
}

function validateTask(task, repoDir, venvDir, spec) {
  const wt = join(WT_DIR, task.instance_id);
  rmSync(wt, { recursive: true, force: true });
  run('git worktree prune', { cwd: repoDir });
  const add = run(`git worktree add --detach ${wt} ${task.base_commit}`, { cwd: repoDir, timeoutMs: 60_000 });
  if (add.status !== 0) return { ok: false, reason: `worktree add failed: ${add.stderr.slice(-200)}` };

  try {
    const pyPath = spec.pythonPathSub === '.' ? wt : join(wt, spec.pythonPathSub);
    const testFiles = parsePatchFiles(task.test_patch);
    const goldFiles = parsePatchFiles(task.patch);
    if (!testFiles.length || !goldFiles.length) return { ok: false, reason: 'empty patch or test_patch files' };

    // 1. Apply gold test_patch on buggy base_commit -> MUST fail with exit 1 (assertion/test failure, not collection error)
    const apT = run('git apply --whitespace=nowarn -', { cwd: wt, input: task.test_patch });
    if (apT.status !== 0) return { ok: false, reason: `gold test_patch apply failed: ${apT.stderr.slice(-200)}` };

    const env = { PYTHONPATH: pyPath };
    const pytestCmd = `${venvDir}/bin/python -m pytest -W default ${testFiles.map((f) => `'${f}'`).join(' ')} -q --tb=short`;
    const buggyRun = run(pytestCmd, { cwd: wt, env, timeoutMs: 60_000 });
    if (buggyRun.timedOut) return { ok: false, reason: 'buggy baseline pytest timed out (>60s)' };
    if (buggyRun.status !== 1) {
      return { ok: false, reason: `gold test_patch on base_commit exited ${buggyRun.status} (expected 1): ${(buggyRun.stdout + buggyRun.stderr).slice(-250)}` };
    }

    // 2. Apply gold patch -> MUST pass with exit 0
    const apP = run('git apply --whitespace=nowarn -', { cwd: wt, input: task.patch });
    if (apP.status !== 0) return { ok: false, reason: `gold patch apply failed: ${apP.stderr.slice(-200)}` };

    const fixedRun = run(pytestCmd, { cwd: wt, env, timeoutMs: 60_000 });
    if (fixedRun.timedOut) return { ok: false, reason: 'fixed pytest timed out (>60s)' };
    if (fixedRun.status !== 0) {
      return { ok: false, reason: `gold test_patch on fixed commit exited ${fixedRun.status} (expected 0): ${(fixedRun.stdout + fixedRun.stderr).slice(-250)}` };
    }

    return { ok: true, testFiles, goldFiles, pythonPathSub: spec.pythonPathSub };
  } finally {
    run(`git worktree remove --force ${wt}`, { cwd: repoDir });
    rmSync(wt, { recursive: true, force: true });
  }
}

const filter = new Set(readFileSync(join(WORK, 'filter_cases_lite.txt'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean));
const all = JSON.parse(readFileSync(join(WORK, 'swe_bench_lite_300.json'), 'utf8')).filter((r) => !filter.has(r.instance_id));

const selected = [];
const excluded = [];
const TARGET = 30;

for (const [repo, spec] of Object.entries(REPO_SPECS)) {
  if (selected.length >= TARGET) break;
  const { dir, venv } = ensureRepo(repo, spec);
  const candidates = all
    .filter((r) => r.repo === repo)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  let pickedForRepo = 0;
  for (const task of candidates) {
    if (selected.length >= TARGET || pickedForRepo >= spec.maxPick) break;
    const v = validateTask(task, dir, venv, spec);
    if (v.ok) {
      pickedForRepo++;
      selected.push({
        instance_id: task.instance_id,
        repo: task.repo,
        repo_slug: spec.slug,
        base_commit: task.base_commit,
        created_at: task.created_at,
        version: task.version,
        problem_statement: task.problem_statement,
        patch: task.patch,
        test_patch: task.test_patch,
        gold_files: v.goldFiles,
        gold_test_files: v.testFiles,
        python_path_sub: v.pythonPathSub,
        fail_to_pass: JSON.parse(task.FAIL_TO_PASS),
        pass_to_pass: JSON.parse(task.PASS_TO_PASS),
      });
      console.log(`  [${selected.length}/${TARGET}] VERIFIED ${task.instance_id} (${task.created_at.slice(0, 10)}) | tests: ${v.testFiles.join(', ')}`);
    } else {
      excluded.push({ instance_id: task.instance_id, repo: task.repo, reason: v.reason });
      console.log(`  [skip] ${task.instance_id}: ${v.reason.replaceAll('\n', ' ').slice(0, 140)}`);
    }
  }
}

writeFileSync(OUT_TASKS, JSON.stringify(selected, null, 2));
writeFileSync(OUT_DISCLOSURE, JSON.stringify({ generatedAt: new Date().toISOString(), selectedCount: selected.length, excluded }, null, 2));
console.log(`\n[prepare] Done: ${selected.length} verified official SWT-bench Lite tasks saved to ${OUT_TASKS} (${excluded.length} excluded).`);
