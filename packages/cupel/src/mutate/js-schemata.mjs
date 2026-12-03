// Persistent warm worker pool for Vitest and Jest mutation runners.
// Keeps the test runner process warm across mutants (one request at a time per worker,
// up to session.jobs workers concurrently), kills and discards any worker that times out
// or crashes, and unrefs idle workers so Node never hangs after a mutation session ends.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { killLeftovers, killTree, trackChild } from '../process-tree.mjs';

const DEFAULT_IDLE_MS = 1500;
const WORKER_IDLE_EXIT_MS = 2000;
const BOOT_TIMEOUT_MS = 30000;

const liveWorkers = new Set();
let exitHookInstalled = false;

function registerLiveChild(child) {
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => {
      for (const proc of [...liveWorkers]) {
        killTree(proc);
        liveWorkers.delete(proc);
      }
    });
  }
  liveWorkers.add(child);
  const cleanup = () => liveWorkers.delete(child);
  child.once('close', cleanup);
  child.once('exit', cleanup);
  child.once('error', cleanup);
}

function setWorkerRef(worker, ref) {
  const fn = ref ? 'ref' : 'unref';
  try { worker.child[fn]?.(); } catch { /* ignore */ }
  try { worker.child.channel?.[fn]?.(); } catch { /* ignore */ }
  try { worker.child.stderr?.[fn]?.(); } catch { /* ignore */ }
}

/**
 * Pool of persistent warm worker processes for one mutation session.
 * Workers are spawned lazily on demand (at most one per concurrent runTestFile call)
 * and fall back cleanly when boot fails.
 */
export class WarmWorkerPool {
  constructor({ cwd, env, script, args = [], idleMs = DEFAULT_IDLE_MS, prepareWorker = null }) {
    this.cwd = cwd;
    this.env = env;
    this.script = script;
    this.args = args;
    this.idleMs = idleMs;
    this.prepareWorker = prepareWorker;
    this.idle = [];
    this.workers = new Set();
    this.nextWorkerId = 0;
    this.nextReqId = 0;
    this.disabled = false;
    this.everBooted = false;
  }

  _discard(worker) {
    worker.dead = true;
    clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
    clearTimeout(worker.retireKillTimer);
    worker.retireKillTimer = null;
    const idx = this.idle.indexOf(worker);
    if (idx >= 0) this.idle.splice(idx, 1);
    this.workers.delete(worker);
    try { worker.child.disconnect?.(); } catch { /* ignore */ }
    killTree(worker.child);
    killLeftovers(worker.child);
  }

  _retireIdle(worker) {
    if (worker.dead || worker.busy) return;
    worker.dead = true;
    clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
    const idx = this.idle.indexOf(worker);
    if (idx >= 0) this.idle.splice(idx, 1);
    try {
      if (worker.child.connected) worker.child.send({ type: 'shutdown' });
    } catch { /* ignore */ }
    try { worker.child.disconnect?.(); } catch { /* ignore */ }
    worker.retireKillTimer = setTimeout(() => {
      this.workers.delete(worker);
      killTree(worker.child);
      killLeftovers(worker.child);
    }, 500);
    worker.retireKillTimer.unref();
  }

  _release(worker) {
    if (worker.dead || !worker.child.connected || worker.child.exitCode !== null || worker.child.signalCode !== null) {
      this._discard(worker);
      return;
    }
    worker.busy = false;
    setWorkerRef(worker, false);
    clearTimeout(worker.idleTimer);
    worker.idleTimer = setTimeout(() => this._retireIdle(worker), this.idleMs);
    worker.idleTimer.unref();
    this.idle.push(worker);
  }

  _spawn(bootBudgetMs) {
    const workerId = ++this.nextWorkerId;
    const extra = this.prepareWorker ? this.prepareWorker(workerId) : {};
    const workerEnv = { ...this.env, ...(extra.env ?? {}) };
    const workerArgs = [this.script, ...this.args, ...(extra.args ?? [])];
    const child = trackChild(spawn(process.execPath, workerArgs, {
      cwd: this.cwd,
      env: workerEnv,
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    }));
    registerLiveChild(child);
    const worker = {
      id: workerId,
      meta: extra.meta ?? {},
      child,
      busy: true,
      dead: false,
      stderr: '',
      idleTimer: null,
      retireKillTimer: null,
    };
    this.workers.add(worker);
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      worker.stderr = (worker.stderr + chunk).slice(-4000);
    });
    const onUnexpectedEnd = () => {
      worker.dead = true;
      clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
      clearTimeout(worker.retireKillTimer);
      worker.retireKillTimer = null;
      this.workers.delete(worker);
      const idx = this.idle.indexOf(worker);
      if (idx >= 0) this.idle.splice(idx, 1);
    };
    child.once('close', onUnexpectedEnd);
    child.once('error', onUnexpectedEnd);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('close', onClose);
        child.off('error', onError);
        resolve(outcome);
      };
      const limit = Math.max(1, Math.min(BOOT_TIMEOUT_MS, Math.round(bootBudgetMs)));
      const timer = setTimeout(() => {
        this._discard(worker);
        finish({ ok: false, bootTimeout: true, stderr: worker.stderr });
      }, limit);
      const onMessage = (msg) => {
        if (msg?.type === 'ready') {
          this.everBooted = true;
          finish({ ok: true, worker });
        } else if (msg?.type === 'boot-error') {
          this._discard(worker);
          finish({ ok: false, bootError: msg.message || 'worker boot failed', stderr: worker.stderr });
        }
      };
      const onClose = (code, signal) => {
        this._discard(worker);
        finish({ ok: false, bootError: `worker exited during boot (${signal ?? code})`, stderr: worker.stderr });
      };
      const onError = (error) => {
        worker.stderr = (worker.stderr + String(error)).slice(-4000);
        this._discard(worker);
        finish({ ok: false, bootError: String(error), stderr: worker.stderr });
      };
      child.on('message', onMessage);
      child.once('close', onClose);
      child.once('error', onError);
    });
  }

  _takeIdle() {
    while (this.idle.length) {
      const worker = this.idle.pop();
      clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
      if (worker.dead || !worker.child.connected || worker.child.exitCode !== null || worker.child.signalCode !== null) {
        this._discard(worker);
        continue;
      }
      worker.busy = true;
      setWorkerRef(worker, true);
      return worker;
    }
    return null;
  }

  /**
   * Executes one task on a warm worker.
   * Returns `{ fallback: true }` if warm workers are disabled or failed to boot before any run succeeded,
   * so callers can transparently fall back to the cold spawn path.
   */
  async run(payload, { timeoutMs, stopAt = Infinity }) {
    if (this.disabled) return { fallback: true };
    const started = performance.now();
    const budget = stopAt - started;
    if (budget <= 0) {
      return {
        fallback: false, timedOut: false, cut: true, crashed: false,
        code: null, signal: 'SIGKILL', wallMs: 0, stderr: '', result: null, meta: {},
      };
    }

    let worker = this._takeIdle();
    if (!worker) {
      const booted = await this._spawn(Math.min(timeoutMs, budget));
      if (!booted.ok) {
        if (booted.bootTimeout) {
          const byBudget = budget < timeoutMs;
          return {
            fallback: false, timedOut: !byBudget, cut: byBudget, crashed: false,
            code: null, signal: 'SIGKILL', wallMs: Math.round(performance.now() - started),
            stderr: booted.stderr, result: null, meta: {},
          };
        }
        if (!this.everBooted) this.disabled = true;
        return { fallback: true, bootError: booted.bootError, stderr: booted.stderr };
      }
      worker = booted.worker;
    }

    const reqId = ++this.nextReqId;
    worker.stderr = '';
    const runStart = performance.now();
    const remainingBudget = stopAt - runStart;
    const byBudget = remainingBudget < timeoutMs;
    const waitMs = Math.max(1, Math.round(Math.min(timeoutMs, remainingBudget)));

    return new Promise((resolve) => {
      let settled = false;
      const finish = (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.child.off('message', onMessage);
        worker.child.off('close', onClose);
        worker.child.off('error', onError);
        resolve(response);
      };

      const timer = setTimeout(() => {
        const stderr = worker.stderr;
        const meta = worker.meta;
        this._discard(worker);
        finish({
          fallback: false,
          timedOut: !byBudget,
          cut: byBudget,
          crashed: false,
          code: null,
          signal: 'SIGKILL',
          wallMs: Math.round(performance.now() - runStart),
          stderr,
          result: null,
          meta,
        });
      }, waitMs);

      const onMessage = (msg) => {
        if (!msg || msg.id !== reqId) return;
        const stderr = worker.stderr;
        const meta = worker.meta;
        if (msg.type === 'result') {
          this._release(worker);
          finish({
            fallback: false,
            timedOut: false,
            cut: false,
            crashed: false,
            code: msg.result?.code ?? 0,
            signal: null,
            wallMs: Math.round(performance.now() - runStart),
            stderr: msg.result?.stderr ? `${stderr}${msg.result.stderr}`.slice(-4000) : stderr,
            result: msg.result,
            meta,
          });
        } else if (msg.type === 'error') {
          this._discard(worker);
          finish({
            fallback: false,
            timedOut: false,
            cut: false,
            crashed: true,
            code: 1,
            signal: null,
            wallMs: Math.round(performance.now() - runStart),
            stderr: (stderr + (msg.message ? `\n${msg.message}` : '')).slice(-4000),
            result: null,
            meta,
          });
        }
      };

      const onClose = (code, signal) => {
        const stderr = worker.stderr;
        const meta = worker.meta;
        this._discard(worker);
        finish({
          fallback: false,
          timedOut: false,
          cut: false,
          crashed: true,
          code,
          signal,
          wallMs: Math.round(performance.now() - runStart),
          stderr,
          result: null,
          meta,
        });
      };

      const onError = (error) => {
        worker.stderr = (worker.stderr + String(error)).slice(-4000);
        const stderr = worker.stderr;
        const meta = worker.meta;
        this._discard(worker);
        finish({
          fallback: false,
          timedOut: false,
          cut: false,
          crashed: true,
          code: -1,
          signal: null,
          wallMs: Math.round(performance.now() - runStart),
          stderr,
          result: null,
          meta,
        });
      };

      worker.child.on('message', onMessage);
      worker.child.once('close', onClose);
      worker.child.once('error', onError);

      try {
        worker.child.send({ type: 'run', id: reqId, payload });
      } catch (error) {
        onError(error);
      }
    });
  }

  close() {
    for (const worker of [...this.workers, ...this.idle]) this._discard(worker);
    this.workers.clear();
    this.idle.length = 0;
  }
}

/**
 * Worker-side IPC loop shared by Vitest and Jest warm workers.
 * Exits cleanly when disconnected, told to shut down, idle too long, or when `tmp` is removed.
 */
export async function runWarmWorkerLoop({ tmp, init, run, close, idleExitMs = WORKER_IDLE_EXIT_MS }) {
  let state;
  try {
    state = await init();
  } catch (error) {
    try { process.send?.({ type: 'boot-error', message: error?.stack || String(error) }); } catch { /* ignore */ }
    process.exit(1);
  }

  let busy = false;
  let closing = false;
  let lastActivity = performance.now();

  const shutdown = async () => {
    if (closing) return;
    closing = true;
    clearInterval(watchdog);
    const hardExit = setTimeout(() => process.exit(0), 400);
    hardExit.unref();
    try { await close?.(state); } catch { /* ignore */ }
    process.exit(0);
  };

  const watchdog = setInterval(() => {
    if (busy || closing) return;
    if ((tmp && !existsSync(tmp)) || performance.now() - lastActivity >= idleExitMs) {
      shutdown();
    }
  }, 200);
  watchdog.unref();

  process.once('disconnect', () => { shutdown(); });

  let queue = Promise.resolve();
  process.on('message', (msg) => {
    if (!msg) return;
    if (msg.type === 'shutdown') {
      shutdown();
      return;
    }
    if (msg.type !== 'run') return;
    queue = queue.then(async () => {
      if (closing) return;
      busy = true;
      lastActivity = performance.now();
      try {
        const result = await run(state, msg.payload);
        process.exitCode = 0;
        lastActivity = performance.now();
        busy = false;
        if (!closing && process.connected) {
          process.send({ type: 'result', id: msg.id, result });
        }
      } catch (error) {
        process.exitCode = 0;
        lastActivity = performance.now();
        busy = false;
        if (!closing && process.connected) {
          process.send({ type: 'error', id: msg.id, message: error?.stack || String(error) });
        }
      }
    });
  });

  if (process.connected) process.send({ type: 'ready' });
}
