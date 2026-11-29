// One `dart test` or `flutter test` process with the JSON reporter, stopped with its children on timeout.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killLeftovers, killTree } from '../../process-tree.mjs';

const posix = (p) => p.split(sep).join('/');
export const globalFlags = (tc) => (tc.flutter ? ['--suppress-analytics', '--no-version-check'] : ['--suppress-analytics']);
export const escapeName = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** Arguments for a run of `files`, optionally only the tests whose full names are `names`. */
export function testArgs(tc, files, { names = null, concurrency, extra = [] } = {}) {
  const fromEnv = Number(process.env.CUPEL_DART_CONCURRENCY);
  const jobs = concurrency ?? (Number.isSafeInteger(fromEnv) && fromEnv > 0 ? fromEnv : Math.max(1, Math.floor(availableParallelism() / 2)));
  // Global flags first: no analytics and no update check, so a run makes no network call of its own.
  const args = [...globalFlags(tc), 'test', '--reporter', 'json', '--concurrency', String(jobs)];
  if (tc.flutter) args.push('--no-pub');
  else args.push('--platform', 'vm');
  // One anchored alternation: exact names only (a plain --name is a substring/regex match).
  if (names?.length) args.push('--name', `^(?:${names.map(escapeName).join('|')})$`);
  return [...args, ...extra, ...files];
}

/**
 * Runs the test command in `cwd`. Resolves { events, code, timedOut, stderr, ms }. A run that ends without the
 * reporter's `done` event (a crash, or a timeout) is returned as such; callers decide what it means.
 */
export function runTests(tc, cwd, args, { env = process.env, timeoutMs = 600_000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(tc.exe, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', shell: process.platform === 'win32' });
    let out = '';
    let err = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const finish = (code) => {
      clearTimeout(timer);
      killLeftovers(child);
      const events = [];
      for (const line of out.split('\n')) {
        if (!line.startsWith('{')) continue;
        try { events.push(JSON.parse(line)); } catch { /* a partial line from a killed run */ }
      }
      resolve({ events, code, timedOut, stderr: err, stdout: out.slice(-4000), ms: Date.now() - started });
    };
    child.on('close', finish);
    child.on('error', (e) => { err += String(e); finish(-1); });
  });
}

/**
 * Leaf tests from reporter events: { id (reporter id), suite (file, project-relative), fullName, path (group titles),
 * title, line, column, status, ms, errors }. Hidden pseudo-tests (loading, setUpAll) are kept apart in `hidden`.
 */
export function parseEvents(events, cwd) {
  const suites = new Map(), groups = new Map(), tests = new Map();
  for (const e of events) {
    if (e.type === 'suite') suites.set(e.suite.id, e.suite.path);
    else if (e.type === 'group') groups.set(e.group.id, e.group);
    else if (e.type === 'testStart') tests.set(e.test.id, { raw: e.test, start: e.time, errors: [] });
    else if (e.type === 'error' && tests.has(e.testID)) tests.get(e.testID).errors.push({ isFailure: !!e.isFailure, error: String(e.error ?? '').slice(0, 2000) });
    else if (e.type === 'testDone' && tests.has(e.testID)) Object.assign(tests.get(e.testID), { result: e.result, skipped: e.skipped, hidden: e.hidden, end: e.time });
  }
  const done = events.find((e) => e.type === 'done');
  const leaves = [], hidden = [];
  for (const t of tests.values()) {
    const raw = t.raw;
    const suitePath = suites.get(raw.suiteID);
    const suite = suitePath ? posix(relative(cwd, suitePath.startsWith('/') ? suitePath : `${cwd}/${suitePath}`)) : null;
    const status = t.result === undefined ? 'unfinished' : t.skipped ? 'skipped' : t.result === 'success' ? 'passed' : 'failed';
    const entry = { id: raw.id, suite, fullName: raw.name, status, ms: Math.max(0, (t.end ?? t.start) - t.start), errors: t.errors };
    // setUpAll and tearDownAll run outside any test; a failing one is reported visible, still not a test.
    if (t.hidden || /\((setUpAll|tearDownAll)\)$/.test(raw.name) || !raw.url && !raw.root_url && raw.line == null) { hidden.push(entry); continue; }
    const path = [];
    let parent = '';
    for (const gid of raw.groupIDs ?? []) {
      const g = groups.get(gid);
      if (!g?.name) continue;
      path.push({ title: g.name.slice(parent ? parent.length + 1 : 0), line: g.line, column: g.column, url: g.url });
      parent = g.name;
    }
    // A test declared through a helper (Flutter's testWidgets) names the helper as url; root_* is the caller.
    // The test belongs to the suite that runs it (Cupel reruns that file); its definition may be in another file.
    const where = raw.root_url ? { url: raw.root_url, line: raw.root_line, column: raw.root_column } : raw;
    const defFile = where.url?.startsWith('file:') ? posix(relative(cwd, fileURLToPath(where.url))) : suite;
    leaves.push({ ...entry, file: suite, defFile, path: path.map((g) => g.title), groups: path, title: parent ? raw.name.slice(parent.length + 1) : raw.name,
      line: where.line, column: where.column });
  }
  return { leaves, hidden, done: !!done, success: done?.success === true };
}
