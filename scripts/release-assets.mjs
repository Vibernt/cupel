#!/usr/bin/env node
// Builds a release's assets twice from `git archive <tag>` and checks that both builds are byte-identical:
// the npm archive (vibernt-cupel-<version>.tgz) and the Python collector's wheel
// (vibernt_cupel-<version>-py3-none-any.whl). Issue 25: CI images that install only pinned release files need the
// collector as a release asset with a published sha256.
//
//   node scripts/release-assets.mjs <tag> --python <python with setuptools 80.9.0> [--out <dir>]
//
// Needs git, tar, npm and a Python 3.12+ whose setuptools is exactly 80.9.0 (the version the hosted CI pins); it never
// downloads. Prints the files and their sha256 as JSON, and copies them to --out (default .scratch/release/<tag>).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const option = (name) => { const k = args.indexOf(name); return k >= 0 ? args.splice(k, 2)[1] : undefined; };
const pythonOption = option('--python');
// Absolute: the builds run in other folders.
const python = pythonOption && (pythonOption.includes('/') || pythonOption.includes('\\')) ? resolve(pythonOption) : pythonOption;
const outOption = option('--out');
const [tag] = args;
const fail = (message) => { process.stderr.write(`release-assets: ${message}\n`); process.exit(1); };
if (!tag || !python) fail('usage: node scripts/release-assets.mjs <tag> --python <python> [--out <dir>]');

const run = (command, list, options = {}) => {
  const r = spawnSync(command, list, { encoding: 'utf8', maxBuffer: 1 << 26, ...options });
  if (r.error || r.status !== 0) fail(`${command} ${list.join(' ')} failed: ${(r.stderr || r.error?.message || '').trim().split('\n').slice(-3).join(' | ')}`);
  return r.stdout;
};
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const setuptools = run(python, ['-c', 'from importlib.metadata import version; print(version("setuptools"))']).trim();
if (setuptools !== '80.9.0') fail(`${python} has setuptools ${setuptools}; the wheel is built with exactly 80.9.0`);
const commit = run('git', ['rev-parse', '--verify', `${tag}^{commit}`], { cwd: repo }).trim();
// Wheel entries carry timestamps: fix them to the tag's commit time, as git archive does for the files.
const epoch = run('git', ['show', '-s', '--format=%ct', commit], { cwd: repo }).trim();

function build(n) {
  const work = mkdtempSync(join(tmpdir(), `cupel-release-${n}-`));
  const tree = join(work, 'tree');
  const out = join(work, 'out');
  mkdirSync(tree); mkdirSync(out);
  const tar = join(work, 'source.tar');
  run('git', ['archive', '--format=tar', `--output=${tar}`, commit], { cwd: repo });
  run('tar', ['-x', '-f', tar, '-C', tree]);
  run('npm', ['pack', '--offline', '--ignore-scripts', '--pack-destination', out, './packages/cupel'], { cwd: tree });
  run(python, ['-m', 'pip', '--isolated', '--disable-pip-version-check', 'wheel', '--no-index', '--no-build-isolation', '--no-deps',
    '--wheel-dir', out, './packages/cupel-py'], { cwd: tree, env: { ...process.env, SOURCE_DATE_EPOCH: epoch, PYTHONDONTWRITEBYTECODE: '1' } });
  const files = readdirSync(out).sort();
  const npm = files.find((f) => /^vibernt-cupel-.*\.tgz$/.test(f));
  const wheel = files.find((f) => /^vibernt_cupel-.*-py3-none-any\.whl$/.test(f));
  if (!npm || !wheel) fail(`build ${n} made ${files.join(', ') || 'nothing'}`);
  return { work, out, npm, wheel };
}

const first = build(1);
const second = build(2);
try {
  const result = { tag, commit, setuptools, assets: [] };
  for (const kind of ['npm', 'wheel']) {
    if (first[kind] !== second[kind]) fail(`the two builds named the ${kind} asset differently: ${first[kind]}, ${second[kind]}`);
    const [a, b] = [sha(join(first.out, first[kind])), sha(join(second.out, second[kind]))];
    if (a !== b) fail(`${first[kind]} differs between the two builds (${a} and ${b})`);
    result.assets.push({ file: first[kind], sha256: a });
  }
  const out = resolve(outOption ?? join(repo, '.scratch', 'release', tag));
  mkdirSync(out, { recursive: true });
  for (const { file } of result.assets) copyFileSync(join(first.out, file), join(out, file));
  result.out = out;
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally {
  rmSync(first.work, { recursive: true, force: true });
  rmSync(second.work, { recursive: true, force: true });
}
