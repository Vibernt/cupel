// Optional fast TypeScript mutant pre-filter (`--typecheck off|auto|oj|tsgo|tsc`).
//
// Runs a TypeScript typechecker (`oj typecheck`, `tsgo --noEmit`, or `tsc --noEmit --incremental false`)
// against a scratch mirror of the project (never modifying the working tree):
//   1. Runs one baseline clean-tree check first. If the unmodified repo already fails typechecking,
//      logs a diagnostic warning and disables pre-filtering so valid mutants are never falsely pruned.
//   2. When baseline passes (exit 0), each mutated `.ts`/`.tsx`/`.mts`/`.cts` file is checked in the
//      scratch copy before expensive test-runner execution. Mutants that fail typechecking are pruned
//      as non-viable / compile-invalid (never credited as test kills, never inflating StrictKill/CoveredKill).
//   3. All child processes are spawned with `shell: false` and a bounded timeout; checker timeouts or
//      crashes fail open (proceed to test execution) rather than discarding valid mutants.

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { killLeftovers, killTree, trackChild } from '../process-tree.mjs';

export const TYPECHECK_MODES = Object.freeze(['off', 'auto', 'oj', 'tsgo', 'tsc']);
export const DEFAULT_TYPECHECK_TIMEOUT_MS = 15_000;

// Unused / unreachable lint diagnostics under strict tsconfig options (noUnusedLocals,
// noUnusedParameters, allowUnreachableCode: false, allowUnusedLabels: false): valid
// mutants such as statement deletion, `if (false)`, or early returns legitimately emit
// these and must NOT be pruned as compile-invalid.
export const LINT_ONLY_TS_CODES = Object.freeze(new Set([
  'TS6133', 'TS6138', 'TS6192', 'TS6196', 'TS6198', 'TS6199', 'TS6205', 'TS7027', 'TS7028',
]));
const RELAXED_LINT_FLAGS = Object.freeze([
  '--noUnusedLocals', 'false',
  '--noUnusedParameters', 'false',
  '--allowUnreachableCode', 'true',
  '--allowUnusedLabels', 'true',
]);

const TS_SOURCE_RE = /\.(?:[cm]?ts|tsx)$/i;
const PROBE_TIMEOUT_MS = 5_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const SKIP_MIRROR_DIRS = new Set(['.git', '.cupel', '.scratch', 'target']);
const noop = () => {};

/** Whether a project-relative source path is a TypeScript file eligible for typecheck pre-filtering. */
export function isTypeScriptSource(sourcePath) {
  return typeof sourcePath === 'string' && TS_SOURCE_RE.test(sourcePath);
}

/** Resolves effective typecheck mode from Cupel config (`mutation.typecheck` or top-level `typecheck`, default `'off'`). */
export function resolveTypecheckMode(cfg) {
  const mut = cfg?.mutation?.typecheck;
  if (typeof mut === 'string' && TYPECHECK_MODES.includes(mut) && mut !== 'off') return mut;
  const top = cfg?.typecheck;
  if (typeof top === 'string' && TYPECHECK_MODES.includes(top)) return top;
  return 'off';
}

function isCompositeTsConfig(root) {
  try {
    const raw = readFileSync(join(root, 'tsconfig.json'), 'utf8');
    return /"composite"\s*:\s*true\b/.test(raw);
  } catch {
    return false;
  }
}

function localBinCandidates(root, name) {
  const binDir = join(root, 'node_modules', '.bin');
  const candidates = [];
  if (process.platform === 'win32') {
    const exe = join(binDir, `${name}.exe`);
    if (existsSync(exe)) candidates.push(exe);
  } else {
    const bin = join(binDir, name);
    if (existsSync(bin)) candidates.push(bin);
  }
  return candidates;
}

function probeBinary(bin, args, { cwd, env }) {
  const r = spawnSync(bin, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    shell: false,
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return null;
  const line = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean) ?? '';
  return { ok: true, version: line };
}

function checkerArgs(name, composite) {
  if (name === 'oj') return ['typecheck', '--noEmit'];
  if (name === 'tsgo') return ['--noEmit'];
  return composite ? ['--noEmit'] : ['--noEmit', '--incremental', 'false'];
}

function detectOne(name, { root, env, composite }) {
  const candidates = [
    ...localBinCandidates(root, name).map((bin) => ({ bin, local: true })),
    { bin: name, local: false },
  ];
  const probeArgSets = name === 'oj' ? [['--version'], ['typecheck', '--version']] : [['--version']];
  for (const { bin, local } of candidates) {
    for (const probeArgs of probeArgSets) {
      const probed = probeBinary(bin, probeArgs, { cwd: root, env });
      if (probed?.ok) {
        return {
          name,
          bin,
          args: checkerArgs(name, composite),
          version: probed.version,
          local,
        };
      }
    }
  }
  return null;
}

/**
 * Probes available TypeScript typecheckers (`oj`, `tsgo`, `tsc`) in priority order.
 * Read-only, offline, zero shell invocation (`shell: false`).
 */
export function detectTypecheckers({ root, env = process.env }) {
  const hasTsConfig = existsSync(join(root, 'tsconfig.json'));
  const composite = hasTsConfig && isCompositeTsConfig(root);
  const oj = detectOne('oj', { root, env, composite });
  const tsgo = detectOne('tsgo', { root, env, composite });
  const tsc = detectOne('tsc', { root, env, composite });
  const preferred = oj ?? tsgo ?? tsc ?? null;
  return { hasTsConfig, oj, tsgo, tsc, preferred };
}

/**
 * Resolves the checker binary and argv for the requested `mode` (`auto | oj | tsgo | tsc`).
 * Returns `{ available, checker, reason }`.
 */
export function resolveTypechecker({ root, mode = 'auto', env = process.env }) {
  if (!mode || mode === 'off') return { available: false, checker: null, reason: 'disabled' };
  if (!existsSync(join(root, 'tsconfig.json'))) {
    return { available: false, checker: null, reason: 'no tsconfig.json in project root' };
  }
  const composite = isCompositeTsConfig(root);
  if (mode === 'auto') {
    for (const name of ['oj', 'tsgo', 'tsc']) {
      const found = detectOne(name, { root, env, composite });
      if (found) return { available: true, checker: found, reason: null };
    }
    return { available: false, checker: null, reason: 'no TypeScript checker found on PATH or in node_modules/.bin (tried oj, tsgo, tsc)' };
  }
  const found = detectOne(mode, { root, env, composite });
  if (!found) {
    return { available: false, checker: null, reason: `requested TypeScript checker "${mode}" was not found on PATH or in node_modules/.bin` };
  }
  return { available: true, checker: found, reason: null };
}

function mirrorProject(root, dest) {
  mkdirSync(dest, { recursive: true });
  const walk = (from, to) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (SKIP_MIRROR_DIRS.has(entry.name)) continue;
      const src = join(from, entry.name);
      const dst = join(to, entry.name);
      if (entry.name === 'node_modules' && entry.isDirectory()) {
        symlinkSync(src, dst, 'junction');
        continue;
      }
      if (entry.isSymbolicLink()) {
        symlinkSync(readlinkSync(src), dst);
        continue;
      }
      if (entry.isDirectory()) {
        mkdirSync(dst);
        walk(src, dst);
      } else if (entry.isFile()) {
        copyFileSync(src, dst);
      }
    }
  };
  walk(root, dest);
  return realpathSync(dest);
}

function firstDiagnostic(stdout, stderr) {
  const combined = `${stdout ?? ''}\n${stderr ?? ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const nonLintTsErr = combined.find((line) => {
    const m = /\berror\s+(TS\d+)\b/i.exec(line);
    return m && !LINT_ONLY_TS_CODES.has(m[1].toUpperCase());
  });
  const tsErr = nonLintTsErr ?? combined.find((line) => /\berror\s+TS\d+\b/i.test(line));
  return (tsErr ?? combined[0] ?? '').slice(0, 240);
}

/** Extracts all emitted TypeScript diagnostic codes (e.g. `TS2322`, `TS6133`) from checker output. */
export function extractTsErrorCodes(stdout, stderr) {
  const combined = `${stdout ?? ''}\n${stderr ?? ''}`;
  const codes = [];
  for (const match of combined.matchAll(/\berror\s+(TS\d+)\b/gi)) {
    codes.push(match[1].toUpperCase());
  }
  return codes;
}

function isContainedPath(rootReal, candidateReal) {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep)[0] !== '..');
}

function validateScratchTarget(workReal, source) {
  const target = resolve(workReal, source);
  const rel = relative(workReal, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep)[0] === '..') {
    return { ok: false, reason: 'path outside workspace' };
  }
  let st;
  try { st = lstatSync(target); } catch { return { ok: false, reason: 'file absent in mirror' }; }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, reason: 'symlink-target-refused' };
  }
  let parentReal;
  let targetReal;
  try {
    parentReal = realpathSync(dirname(target));
    targetReal = realpathSync(target);
  } catch {
    return { ok: false, reason: 'symlink-escape-refused' };
  }
  if (!isContainedPath(workReal, parentReal) || !isContainedPath(workReal, targetReal)) {
    return { ok: false, reason: 'symlink-escape-refused' };
  }
  return { ok: true, target };
}

/** Spawns a typechecker command with `shell: false`, bounded capture, and timeout cleanup. */
export function runCheckerProcess({ bin, args, cwd, env, timeoutMs = DEFAULT_TYPECHECK_TIMEOUT_MS }) {
  return new Promise((resolveRun) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    const started = performance.now();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      resolveRun({ ...result, durationMs: Math.round(performance.now() - started) });
    };

    let child;
    try {
      child = spawn(bin, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (error) {
      finish({ code: null, signal: null, timedOut: false, error: error?.message ?? String(error), stdout: '', stderr: '' });
      return;
    }

    trackChild(child);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_CAPTURE_BYTES) stdout += chunk.slice(0, MAX_CAPTURE_BYTES - stdout.length);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_CAPTURE_BYTES) stderr += chunk.slice(0, MAX_CAPTURE_BYTES - stderr.length);
    });

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    timer.unref?.();

    child.once('error', (error) => {
      killLeftovers(child);
      finish({ code: null, signal: null, timedOut, error: error?.message ?? String(error), stdout, stderr });
    });

    child.once('close', (code, signal) => {
      killLeftovers(child);
      finish({ code, signal, timedOut, error: null, stdout, stderr });
    });
  });
}

/**
 * Session-scoped TypeScript mutant pre-filter.
 * Creates one isolated scratch mirror, runs a baseline clean-tree check once, and checks mutated
 * `.ts`/`.tsx`/`.mts`/`.cts` files serially without ever modifying the project working tree.
 */
export class TypecheckFilter {
  constructor({
    root,
    mode = 'off',
    tmpDir = null,
    timeoutMs = DEFAULT_TYPECHECK_TIMEOUT_MS,
    env = process.env,
    log = noop,
    metrics = null,
  }) {
    this.root = realpathSync(root);
    this.mode = mode;
    this.tmpDir = tmpDir;
    this.timeoutMs = timeoutMs;
    this.env = env;
    this.log = log;
    this.metrics = metrics;
    this.checker = null;
    this.activeArgs = null;
    this.workDir = null;
    this.ownedWorkDir = false;
    this.enabled = false;
    this.prepared = false;
    this.baselinePassed = null;
    this.skipReason = null;
    this.checked = 0;
    this.pruned = 0;
    this._originals = new Map();
    this._queue = Promise.resolve();
  }

  /** Resolves checker, mirrors project into scratch, and verifies baseline passes cleanly. */
  async prepare() {
    if (this.prepared) {
      return { enabled: this.enabled, checker: this.checker?.name ?? null, baselinePassed: this.baselinePassed, reason: this.skipReason };
    }
    this.prepared = true;
    if (!this.mode || this.mode === 'off') {
      this.skipReason = 'disabled';
      return { enabled: false, checker: null, baselinePassed: null, reason: this.skipReason };
    }

    const resolved = resolveTypechecker({ root: this.root, mode: this.mode, env: this.env });
    if (!resolved.available) {
      this.skipReason = resolved.reason;
      this.log(`mutate: typecheck pre-filter skipped (${resolved.reason})`);
      return { enabled: false, checker: null, baselinePassed: null, reason: this.skipReason };
    }

    this.checker = resolved.checker;
    const baseParent = this.tmpDir ?? (() => {
      const scratch = join(this.root, '.scratch');
      mkdirSync(scratch, { recursive: true });
      return mkdtempSync(join(scratch, 'cupel-typecheck-'));
    })();
    this.ownedWorkDir = !this.tmpDir;
    const targetDir = this.tmpDir ? join(baseParent, 'typecheck') : join(baseParent, 'project');
    this.workDir = mirrorProject(this.root, targetDir);
    if (this.ownedWorkDir) this._ownedContainer = baseParent;

    // Prefer relaxed unused/unreachable lint flags so strict tsconfig options never prune
    // viable statement-deletion / early-return mutants; fall back cleanly to base args if
    // the checker rejects any flag on baseline.
    const relaxedArgs = [...this.checker.args, ...RELAXED_LINT_FLAGS];
    let activeArgs = relaxedArgs;
    let base = await runCheckerProcess({
      bin: this.checker.bin,
      args: relaxedArgs,
      cwd: this.workDir,
      env: this.env,
      timeoutMs: this.timeoutMs,
    });
    if (base.code !== 0 && !base.timedOut && !base.signal && !base.error) {
      const plain = await runCheckerProcess({
        bin: this.checker.bin,
        args: this.checker.args,
        cwd: this.workDir,
        env: this.env,
        timeoutMs: this.timeoutMs,
      });
      if (plain.code === 0 && !plain.timedOut && !plain.signal && !plain.error) {
        activeArgs = this.checker.args;
        base = plain;
      }
    }
    if (this.metrics) this.metrics.typecheckBaselineMs = base.durationMs;

    if (base.error || base.timedOut || base.signal || base.code !== 0) {
      const detail = base.error || (base.timedOut ? `timed out after ${this.timeoutMs}ms` : firstDiagnostic(base.stdout, base.stderr));
      this.baselinePassed = false;
      this.skipReason = `baseline ${this.checker.name} failed (exit ${base.code ?? 'error'}${base.signal ? `, ${base.signal}` : ''}${detail ? `: ${detail}` : ''})`;
      this.log(`mutate: typecheck pre-filter disabled — ${this.skipReason}`);
      this.close();
      return { enabled: false, checker: this.checker.name, baselinePassed: false, reason: this.skipReason };
    }

    this.activeArgs = activeArgs;
    this.baselinePassed = true;
    this.enabled = true;
    if (this.metrics) this.metrics.typecheckChecker = this.checker.name;
    this.log(`mutate: typecheck pre-filter active (${this.checker.name}, baseline ok in ${base.durationMs}ms)`);
    return { enabled: true, checker: this.checker.name, baselinePassed: true, baselineMs: base.durationMs, reason: null };
  }

  /** Checks one mutated TS source file against the scratch mirror. Serialized for safety. */
  checkMutant(source, mutatedText) {
    if (!this.enabled || !isTypeScriptSource(source)) {
      return Promise.resolve({ valid: true, skipped: true });
    }
    const task = this._queue.then(() => this._checkOne(source, mutatedText));
    this._queue = task.catch(() => {});
    return task;
  }

  async _checkOne(source, mutatedText) {
    if (!this.enabled || !this.workDir || !this.checker) return { valid: true, skipped: true };
    const workReal = realpathSync(this.workDir);
    const safe = validateScratchTarget(workReal, source);
    if (!safe.ok) {
      return { valid: true, skipped: true, reason: safe.reason };
    }
    const { target } = safe;

    let original = this._originals.get(source);
    if (original === undefined) {
      original = readFileSync(target, 'utf8');
      this._originals.set(source, original);
    }

    writeFileSync(target, mutatedText, 'utf8');
    try {
      this.checked++;
      if (this.metrics) this.metrics.typecheckCalls = (this.metrics.typecheckCalls ?? 0) + 1;
      const res = await runCheckerProcess({
        bin: this.checker.bin,
        args: this.activeArgs ?? this.checker.args,
        cwd: this.workDir,
        env: this.env,
        timeoutMs: this.timeoutMs,
      });
      if (res.timedOut || res.signal || res.error) {
        const why = res.timedOut ? `timed out after ${this.timeoutMs}ms` : (res.error || `signal ${res.signal}`);
        this.log(`mutate: typecheck (${this.checker.name}) inconclusive on ${source} (${why}); proceeding to test runner`);
        return { valid: true, skipped: true, reason: res.timedOut ? 'timeout' : 'checker-error' };
      }
      if (res.code === 0) {
        return { valid: true, checker: this.checker.name, durationMs: res.durationMs };
      }
      // Standard TypeScript / oj / tsgo compile-diagnostic exit codes are 1 or 2; any other exit
      // code (e.g. > 2 crash/panic/OOM) fails open so a crashed checker never drops valid mutants.
      if (res.code !== 1 && res.code !== 2) {
        this.log(`mutate: typecheck (${this.checker.name}) crashed on ${source} (exit ${res.code}); proceeding to test runner`);
        return { valid: true, skipped: true, reason: 'checker-crash', code: res.code };
      }
      const codes = extractTsErrorCodes(res.stdout, res.stderr);
      if (codes.length === 0) {
        this.log(`mutate: typecheck (${this.checker.name}) exited ${res.code} on ${source} without TS diagnostics; proceeding to test runner`);
        return { valid: true, skipped: true, reason: 'no-ts-diagnostic', code: res.code };
      }
      if (codes.every((code) => LINT_ONLY_TS_CODES.has(code))) {
        return { valid: true, checker: this.checker.name, reason: 'lint-only-diagnostics', durationMs: res.durationMs };
      }
      this.pruned++;
      if (this.metrics) this.metrics.typecheckInvalid = (this.metrics.typecheckInvalid ?? 0) + 1;
      return {
        valid: false,
        status: 'compile_error',
        unviable: true,
        checker: this.checker.name,
        code: res.code,
        durationMs: res.durationMs,
        diagnostic: firstDiagnostic(res.stdout, res.stderr),
      };
    } finally {
      try {
        if (validateScratchTarget(workReal, source).ok) writeFileSync(target, original, 'utf8');
      } catch { /* ignore cleanup error */ }
    }
  }

  close() {
    this.enabled = false;
    const toRemove = this._ownedContainer ?? this.workDir;
    this.workDir = null;
    this._ownedContainer = null;
    this._originals.clear();
    if (toRemove) {
      rmSync(toRemove, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
