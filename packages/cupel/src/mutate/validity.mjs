// Validity filter for mutants (D6): every mutant must still parse. ES modules are parsed with
// `vm.SourceTextModule` (which needs --experimental-vm-modules, so a worker process with that flag does it when this
// process lacks it), CommonJS with `vm.compileFunction`. When the worker cannot run, `node --check` is the fallback.

import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const WORKER = fileURLToPath(new URL('./validate-worker.mjs', import.meta.url));
const CJS_PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

/** In-process parse of each { mode, text }: null when it parses, else the error message. */
export function parseErrors(items) {
  return items.map(({ mode, text }) => {
    try {
      if (mode === 'commonjs') vm.compileFunction(text, CJS_PARAMS);
      else new vm.SourceTextModule(text);
      return null;
    } catch (error) {
      return `${error?.name ?? 'Error'}: ${error?.message ?? error}`;
    }
  });
}

function run(argv, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: String(error) }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** One `node --check` per item, reading the text from standard input. */
async function checkEach(items) {
  const out = [];
  for (const { mode, text } of items) {
    const r = await run([`--input-type=${mode === 'commonjs' ? 'commonjs' : 'module'}`, '--check'], text);
    out.push(r.code === 0 ? null : (r.stderr.split('\n').find((l) => /Error/.test(l)) ?? `node --check exited ${r.code}`).trim());
  }
  return out;
}

/**
 * Parse errors of each { mode, text }, in order (null = valid). Returns { errors, method } where method names what
 * checked them: 'in-process', 'worker' or 'node --check'.
 */
export async function checkValidity(items) {
  if (items.length === 0) return { errors: [], method: 'none' };
  const needsModules = items.some((i) => i.mode !== 'commonjs');
  if (!needsModules || typeof vm.SourceTextModule === 'function') return { errors: parseErrors(items), method: 'in-process' };
  const r = await run(['--experimental-vm-modules', '--no-warnings', WORKER], JSON.stringify(items));
  if (r.code === 0) {
    try {
      const errors = JSON.parse(r.stdout);
      if (Array.isArray(errors) && errors.length === items.length) return { errors, method: 'worker' };
    } catch { /* fall through to node --check */ }
  }
  return { errors: await checkEach(items), method: 'node --check' };
}

/**
 * Long-lived parse-only worker for a single mutation session (PERFORMANCE-FLOW #6).
 * Avoids spawning a new `--experimental-vm-modules` child for every source probe or mutant batch.
 * Never executes target code; falls back to `checkValidity` if the worker cannot start or exits.
 */
export class ValiditySession {
  constructor() {
    this.child = null;
    this.rl = null;
    this.nextId = 0;
    this.pending = new Map();
    this.broken = false;
    this.closed = false;
  }

  _start() {
    if (this.child || this.broken || this.closed) return;
    const child = spawn(process.execPath, ['--experimental-vm-modules', '--no-warnings', WORKER, '--stream'], {
      cwd: tmpdir(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.child = child;
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl = rl;
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          entry.resolve(msg.errors);
        }
      } catch {
        this._failAll();
      }
    });
    const onStop = () => this._failAll();
    child.once('error', onStop);
    child.once('close', onStop);
    child.stdin.on('error', () => {});
  }

  _failAll() {
    this.broken = true;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) entry.reject(new Error('validity worker stopped'));
    if (this.rl) { this.rl.close(); this.rl = null; }
    this.child = null;
  }

  async check(items) {
    if (items.length === 0) return { errors: [], method: 'none' };
    const needsModules = items.some((i) => i.mode !== 'commonjs');
    if (!needsModules || typeof vm.SourceTextModule === 'function') {
      return { errors: parseErrors(items), method: 'in-process' };
    }
    if (this.broken || this.closed) return checkValidity(items);
    this._start();
    if (!this.child || this.broken) return checkValidity(items);
    const id = ++this.nextId;
    try {
      const errors = await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.child.stdin.write(`${JSON.stringify({ id, items })}\n`, (err) => {
          if (err && this.pending.has(id)) {
            this.pending.delete(id);
            reject(err);
          }
        });
      });
      if (Array.isArray(errors) && errors.length === items.length) return { errors, method: 'worker' };
    } catch { /* fall through to one-shot checkValidity */ }
    return checkValidity(items);
  }

  close() {
    this.closed = true;
    const child = this.child;
    if (this.rl) { this.rl.close(); this.rl = null; }
    this.child = null;
    if (child) {
      try { child.stdin.end(); } catch { /* ignore */ }
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch { /* ignore */ }
      }
    }
    for (const entry of this.pending.values()) entry.reject(new Error('validity session closed'));
    this.pending.clear();
  }
}
