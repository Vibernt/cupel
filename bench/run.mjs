#!/usr/bin/env node
// Benchmark orchestrator. It never runs candidate source on the host.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { dockerRun, cupelCommand, shellQuote, runProcess, dockerBuildArgs } from './docker.mjs';
import { median, peakKb, reportMetrics, guardMetrics, planMetrics } from './parse.mjs';
import { baselineRun, capturedError, reportCommandCompleted } from './baseline.mjs';
import { recentCommits, commitChangedLines, testFile } from './git.mjs';
import { inputAt, parseJson, reportOptions } from './stage-input.mjs';
import { reportInventory, goBaselineInventory, mutationEvidence, auditComparison } from './evidence.mjs';
import { measurementIdentity } from './identity.mjs';

const benchDir = import.meta.dirname;
const repos = JSON.parse(readFileSync(join(benchDir, 'repos.json'), 'utf8'));
const stages = ['install', 'baseline', 'report', 'guard-replay', 'plan-replay'];
const pendingRunners = new Set(['dotnet']);
const [name, requested] = process.argv.slice(2);
const repo = repos.find((item) => item.name === name);
if (!repo || ![...stages, 'all'].includes(requested)) {
  console.error(`usage: node bench/run.mjs <${repos.map((r) => r.name).join('|')}> <${[...stages, 'all'].join('|')}>`);
  process.exit(2);
}
if (repo) repo.dir = resolve(benchDir, '..', repo.dir);
if (repo.dir !== resolve(benchDir, '../.scratch/bench/repos', repo.name) || !existsSync(repo.dir)) {
  console.error(`repository path is missing or unexpected: ${repo.dir}`);
  process.exit(2);
}
const resultDir = join(benchDir, 'results', repo.name);
mkdirSync(resultDir, { recursive: true });

function save(stage, result) {
  const path = join(resultDir, `${stage}.json`);
  writeFileSync(path, JSON.stringify({ name, stage, runner: repo.runner, image: repo.image, ...result }, null, 2) + '\n');
  console.log(`${name} ${stage}: ${result.status}`);
  return result;
}
function load(stage) {
  const path = join(resultDir, `${stage}.json`);
  if (!existsSync(path)) throw new Error(`${stage} result is missing; run that stage first`);
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (value.status !== 'ok' && value.status !== 'pending: collector') throw new Error(`${stage} did not complete: ${value.reason ?? value.status}`);
  return value;
}
function tail(result) { return capturedError(result); }
function checked(result, label) {
  if (result.exitCode !== 0 || result.signal) throw new Error(`${label} exited ${result.signal ?? result.exitCode}: ${tail(result)}`);
  return result;
}
function config() {
  const path = join(repo.dir, '.cupel-bench.json');
  writeFileSync(path, JSON.stringify(repo.cupelConfig, null, 2) + '\n');
  return path;
}
async function install() {
  if (repo.imageBuild) {
    const built = await runProcess('docker', dockerBuildArgs(repo, benchDir));
    if (built.exitCode !== 0) return save('install', { status: 'failed', wallMs: built.wallMs, exitCode: built.exitCode, reason: tail(built) });
  }
  const hydrate = "git -c safe.directory=/work -C /work fetch --refetch --no-filter origin HEAD && GIT_NO_LAZY_FETCH=1 git -c safe.directory=/work -C /work rev-list --objects --missing=print HEAD > /tmp/cupel-objects && if grep -q '^?' /tmp/cupel-objects; then echo 'missing Git objects after hydration' >&2; exit 1; fi";
  const command = `set -eu; apt-get update && apt-get install -y --no-install-recommends git time; ${repo.install}; ${hydrate}`;
  const result = await dockerRun(repo, 'bridge', command);
  return save('install', { status: result.exitCode === 0 ? 'ok' : 'failed', wallMs: result.wallMs, exitCode: result.exitCode,
    reason: result.exitCode ? tail(result) : null });
}
async function baseline() {
  load('install');
  const identity = await measurementIdentity(repo);
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const result = await dockerRun(repo, 'none', repo.test);
    const run = baselineRun(repo.runner, result);
    if (repo.runner === 'go') run.inventory = goBaselineInventory(`${result.stdout}\n${result.stderr}`);
    runs.push(run);
    if (!runs.at(-1).complete) break;
  }
  const failed = [...new Set(runs.flatMap((r) => r.failingTests))].slice(0, 50);
  let flakyCheck = null;
  if (runs.length === 3 && runs.some((r) => r.counts.failed > 0)) {
    const repeat = await dockerRun(repo, 'none', repo.test);
    const rerun = baselineRun(repo.runner, repeat);
    flakyCheck = { run: rerun, repeatedFailures: failed.filter((name) => rerun.failingTests.includes(name)) };
  }
  const complete = runs.length === 3 && runs.every((r) => r.complete);
  return save('baseline', { status: complete ? 'ok' : 'failed', identity,
    runnerSet: repo.runner === 'go' && runs.every((run) => run.inventory?.runnerSet?.length) ? ['go'] : null,
    runs, flakyCheck,
    failedCounts: runs.map((r) => r.counts.failed), failingTests: failed,
    medianMs: median(runs.map((r) => r.wallMs)), reason: complete ? null : `test command did not report counts or timed out: ${runs.find((r) => !r.complete)?.reason ?? ''}` });
}
async function report() {
  load('baseline');
  if (pendingRunners.has(repo.runner)) return save('report', { status: 'pending: collector', reason: `${repo.runner} collector is not available` });
  const identity = await measurementIdentity(repo);
  config();
  rmSync(join(repo.dir, '.cupel', 'collection-input.json'), { force: true });
  const collectionCommand = cupelCommand(repo, 'report', reportOptions('/work/.cupel/collection-input.json', false));
  const collection = await dockerRun(repo, 'none', collectionCommand);
  if (!reportCommandCompleted(collection)) checked(collection, 'collection-only report');
  const collectedReport = parseJson(collection, 'collection-only report');
  const collectionInput = inputAt(repo, join(repo.dir, '.cupel', 'collection-input.json'));
  const collectionInventory = reportInventory(collectionInput);
  if (collectedReport.suite?.tests !== collectionInventory.count) throw new Error(`collection suite count ${collectedReport.suite?.tests} differs from input inventory ${collectionInventory.count}`);
  const collectionRunDurationSumsMs = [0, 1].map((index) => collectionInput.tests.reduce((total, test) => total + (test.durationsMs?.[index] ?? 0), 0));
  rmSync(join(repo.dir, '.cupel', 'input.json'), { force: true });
  const full = await dockerRun(repo, 'none', cupelCommand(repo, 'report', reportOptions(), true));
  if (!reportCommandCompleted(full)) checked(full, 'Cupel report');
  const parsed = parseJson(full, 'Cupel report');
  const input = inputAt(repo);
  const fullInventory = reportInventory(input);
  if (collectionInventory.idHash !== fullInventory.idHash) throw new Error('collection and full report test-ID inventories differ');
  if (parsed.suite.tests !== fullInventory.count) throw new Error(`report suite count ${parsed.suite.tests} differs from input inventory ${fullInventory.count}`);
  const metrics = reportMetrics(parsed, input);
  const value = { status: 'ok', identity, collectionInventory, fullInventory,
    collectionMs: collection.wallMs, collectionRunDurationSumsMs, wallMs: full.wallMs, peakKb: peakKb(full.stderr),
    collectedTests: input.tests.length, inputRuntime: input.runtime,
    mutationEvidence: mutationEvidence(input),
    pending: parsed.suite.criticalMutation == null || parsed.suite.criticalMutation.score == null ? ['mutation evidence'] : [], ...metrics };
  value.comparison = auditComparison(load('baseline'), value);
  return save('report', value);
}

async function archivedInstall(commit, side, target) {
  const tree = `/work/${target}`;
  const ref = side === 'base' ? `${commit}^` : commit;
  const bootstrapGit = 'apt-get update && apt-get install -y --no-install-recommends git time && ';
  const command = `set -eu; ${bootstrapGit}mkdir -p ${shellQuote(tree)}; GIT_NO_LAZY_FETCH=1 git -c safe.directory=/work -C /work archive --format=tar --output=/tmp/cupel-archive.tar ${shellQuote(ref)}; tar -xf /tmp/cupel-archive.tar -C ${shellQuote(tree)}; git init -q ${shellQuote(tree)}; cp /work/.cupel-bench.json ${shellQuote(tree)}/.cupel-bench.json; cd ${shellQuote(tree)}; ${repo.install}`;
  return checked(await dockerRun(repo, 'bridge', command), `archive/install ${commit} ${side}`);
}
async function archivedReport(target) {
  const tree = `/work/${target}`;
  const result = checked(await dockerRun(repo, 'none', cupelCommand(repo, 'report', `--config ${tree}/.cupel-bench.json --json --runs 2 --out ${tree}/.cupel/input.json`), tree), `replay collection ${target}`);
  parseJson(result, `replay collection ${target}`);
  const input = inputAt(repo, join(repo.dir, target, '.cupel', 'input.json'));
  return { wallMs: result.wallMs, tests: input.tests.length };
}
async function guardReplay() {
  load('report');
  if (pendingRunners.has(repo.runner)) return save('guard-replay', { status: 'pending: collector', reason: `${repo.runner} collector is not available` });
  const commits = await recentCommits(repo, 'test', 5);
  if (commits.length < 5) throw new Error(`only ${commits.length} test-changing non-merge commits found; need 5`);
  config();
  const outcomes = [];
  for (const { commit, changedPaths } of commits) {
    const parent = mkdtempSync(join(repo.dir, '.cupel-bench-replay-'));
    const relative = basename(parent);
    try {
      const base = `${relative}/base`; const head = `${relative}/head`;
      const baseInstall = await archivedInstall(commit, 'base', base);
      const baseCollect = await archivedReport(base);
      const headInstall = await archivedInstall(commit, 'head', head);
      const headCollect = await archivedReport(head);
      const command = cupelCommand(repo, 'guard', `--config /work/.cupel-bench.json --base-input /work/${base}/.cupel/input.json --head-input /work/${head}/.cupel/input.json --json`);
      const result = await dockerRun(repo, 'none', command);
      if (![0, 1].includes(result.exitCode)) throw new Error(`guard exited ${result.exitCode}: ${tail(result)}`);
      const metrics = guardMetrics(parseJson(result, 'guard'));
      outcomes.push({ commit, changedTests: changedPaths.filter(testFile), baseInstallMs: baseInstall.wallMs, headInstallMs: headInstall.wallMs,
        baseCollect, headCollect, exitCode: result.exitCode, ...metrics });
    } finally { rmSync(parent, { recursive: true, force: true }); }
  }
  if (repo.runner === 'pytest') checked(await dockerRun(repo, 'bridge', repo.install), 'restore root Python environment after replay');
  return save('guard-replay', { status: 'ok', outcomes });
}
async function planReplay() {
  load('report');
  if (pendingRunners.has(repo.runner)) return save('plan-replay', { status: 'pending: collector', reason: `${repo.runner} collector is not available` });
  const input = inputAt(repo);
  const commits = await recentCommits(repo, 'source', 10);
  if (commits.length < 10) throw new Error(`only ${commits.length} source-changing non-merge commits found; need 10`);
  const outcomes = [];
  for (const { commit, changedPaths } of commits) {
    const changed = await commitChangedLines(repo, commit);
    // Pass the changed lines inside the command: a file created on the host just before the container starts
    // may not be visible through Colima's shared-folder cache yet (seen as ENOENT on two repositories).
    const b64 = Buffer.from(JSON.stringify(changed) + '\n').toString('base64');
    const command = `echo ${b64} | base64 -d > /tmp/cupel-changed-lines.json && ${cupelCommand(repo, 'plan', '--config /work/.cupel-bench.json --input /work/.cupel/input.json --changed-lines /tmp/cupel-changed-lines.json --json')}`;
    const result = checked(await dockerRun(repo, 'none', command), `plan ${commit}`);
    outcomes.push({ commit, touchedTests: changedPaths.filter(testFile), changedSourceFiles: Object.keys(changed).filter((path) => !testFile(path)), ...planMetrics(parseJson(result, 'plan'), input, changedPaths.filter(testFile)) });
  }
  return save('plan-replay', { status: 'ok', outcomes });
}

const handlers = { install, baseline, report, 'guard-replay': guardReplay, 'plan-replay': planReplay };
let failed = false;
let failure = null;
for (const stage of requested === 'all' ? stages : [requested]) {
  try {
    const value = await handlers[stage]();
    if (value.status === 'failed') { failed = true; failure = { stage, reason: value.reason }; break; }
  } catch (error) {
    save(stage, { status: 'failed', reason: error.message });
    failed = true;
    failure = { stage, reason: error.message };
    break;
  }
}
if (requested === 'all') save('all', { status: failed ? 'failed' : 'ok', reason: failure ? `stopped at ${failure.stage}: ${failure.reason}` : null });
if (failed) process.exitCode = 1;
