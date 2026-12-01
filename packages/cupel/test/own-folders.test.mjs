import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { excludeOwnFolders, removeStale, STALE_MS } from '../src/cli/own-folders.mjs';
import { main } from '../src/cli/main.mjs';

const repo = () => {
  const root = mkdtempSync(join(tmpdir(), 'cupel-own-'));
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  return root;
};
const status = (root) => spawnSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).stdout;

test('stale Cupel temporary folders are removed; fresh ones and anything else are kept (issue 20)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cupel-stale-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = (Date.now() - STALE_MS - 60_000) / 1000;
  for (const name of ['cupel-vitest-aB3dE9', 'cupel-mutate-Qw12Zx', 'cupel-node-fresh1', 'notes', 'cupel-assertions']) {
    mkdirSync(join(root, '.scratch', name), { recursive: true });
    writeFileSync(join(root, '.scratch', name, 'f.txt'), 'x');
  }
  for (const name of ['cupel-vitest-aB3dE9', 'notes', 'cupel-assertions']) utimesSync(join(root, '.scratch', name), old, old);
  utimesSync(join(root, '.scratch', 'cupel-mutate-Qw12Zx'), old, old);
  assert.deepEqual(removeStale(root).sort(), ['cupel-mutate-Qw12Zx', 'cupel-vitest-aB3dE9']);
  // A fresh run's folder, someone's own folder and Cupel's fixed-name folder stay.
  for (const name of ['cupel-node-fresh1', 'notes', 'cupel-assertions']) assert.ok(existsSync(join(root, '.scratch', name)), name);
});

test('.scratch/ and .cupel/ go into the clone-local exclude once, and only when git does not ignore them (issue 20)', (t) => {
  const root = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.scratch/cupel-x-123456'), { recursive: true });
  writeFileSync(join(root, '.scratch/cupel-x-123456/a'), 'x');
  mkdirSync(join(root, '.cupel'));
  writeFileSync(join(root, '.cupel/input.json'), '{}');
  assert.match(status(root), /\.scratch|\.cupel/);
  assert.deepEqual(excludeOwnFolders(root), ['.scratch/', '.cupel/']);
  assert.equal(status(root), '');
  assert.deepEqual(excludeOwnFolders(root), []);
  assert.equal(readFileSync(join(root, '.git/info/exclude'), 'utf8').match(/^\.scratch\/$/gm).length, 1);
  // Nothing tracked changed: the exclude file is inside .git.
  assert.equal(spawnSync('git', ['-C', root, 'diff', '--stat'], { encoding: 'utf8' }).stdout, '');
});

test('a folder .gitignore already covers is not added again; outside git nothing happens', (t) => {
  const root = repo();
  const plain = mkdtempSync(join(tmpdir(), 'cupel-plain-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(plain, { recursive: true, force: true }); });
  writeFileSync(join(root, '.gitignore'), '.scratch/\n.cupel/\n');
  assert.deepEqual(excludeOwnFolders(root), []);
  assert.deepEqual(excludeOwnFolders(plain), []);
});

test('a report run from a subfolder leaves no empty .scratch at the git root (issue 20)', async (t) => {
  const root = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"type":"module","private":true}\n');
  mkdirSync(join(root, 'src')); mkdirSync(join(root, 'tests')); mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'src/add.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(root, 'tests/add.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.mjs';\ntest('adds', () => assert.equal(add(1, 2), 3));\n");
  let err = '';
  const io = { cwd: join(root, 'sub'), env: process.env, colour: false, out: () => {}, err: (s) => { err += s; } };
  const exit = await main(['report', '--no-mutation', '--runs', '1', '--quiet'], io);
  assert.equal(exit, 0, err);
  assert.ok(existsSync(join(root, '.cupel/input.json')));
  assert.equal(existsSync(join(root, '.scratch')), false);
  assert.equal(existsSync(join(root, 'sub', '.scratch')), false);
  assert.equal(status(root).split('\n').filter((l) => /\.cupel|\.scratch/.test(l)).length, 0);
});
