// Issue 15: a package in a folder of a larger repository is the project, by --root or its own cupel.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/main.mjs';
import { projectRoot } from '../src/cli/context.mjs';
import { changedLines, extractRef } from '../src/cli/git.mjs';

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, env }).status, 0, args.join(' '));

function monorepo() {
  // The native real path: on Windows the temp folder's short name (RUNNER~1) becomes the long one, as Cupel spells it.
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'cupel-mono-')));
  const files = {
    'README.md': 'monorepo\n',
    'packages/web/index.mjs': 'export const web = 1;\n',
    'packages/api/package.json': '{"type":"module","private":true}\n',
    'packages/api/src/add.mjs': 'export function add(a, b) {\n  return a + b;\n}\n',
    'packages/api/tests/add.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.mjs';\ntest('adds', () => assert.equal(add(1, 2), 3));\n",
  };
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(top, name, '..'), { recursive: true }); writeFileSync(join(top, name), text); }
  git(top, 'init', '-q'); git(top, 'add', '-A'); git(top, 'commit', '-qm', 'init');
  return { top, api: join(top, 'packages/api'), cleanup: () => rmSync(top, { recursive: true, force: true }) };
}

test('the project root: the nearest cupel.json up to the git root, else the git root', (t) => {
  const m = monorepo();
  t.after(m.cleanup);
  assert.equal(projectRoot(join(m.api, 'src')), m.top);
  writeFileSync(join(m.api, 'cupel.json'), '{}\n');
  assert.equal(projectRoot(join(m.api, 'src')), m.api);
  assert.equal(projectRoot(m.api), m.api);
  assert.equal(projectRoot(join(m.top, 'packages/web')), m.top);
});

test('report --root collects the package in place, with paths relative to it', async (t) => {
  const m = monorepo();
  t.after(m.cleanup);
  let err = '';
  const io = { cwd: m.top, env, colour: false, out: () => {}, err: (s) => { err += s; } };
  assert.equal(await main(['report', '--root', 'packages/api', '--no-mutation', '--runs', '1', '--quiet'], io), 0, err);
  const input = JSON.parse(readFileSync(join(m.api, '.cupel/input.json'), 'utf8'));
  assert.deepEqual(Object.keys(input.sources), ['src/add.mjs']);
  assert.deepEqual(input.tests.map((x) => x.id), ['tests/add.test.mjs::adds']);
  assert.equal(existsSync(join(m.top, '.cupel')), false);
  // From inside the package, its own cupel.json makes it the project without --root.
  writeFileSync(join(m.api, 'cupel.json'), '{}\n');
  rmSync(join(m.api, '.cupel'), { recursive: true, force: true });
  err = '';
  assert.equal(await main(['report', '--no-mutation', '--runs', '1', '--quiet'], { ...io, cwd: join(m.api, 'src') }), 0, err);
  assert.ok(existsSync(join(m.api, '.cupel/input.json')));
});

test('changed lines and the guard base are read from the enclosing repository, relative to the package', (t) => {
  const m = monorepo();
  t.after(m.cleanup);
  writeFileSync(join(m.api, 'src/add.mjs'), 'export function add(a, b) {\n  return b + a;\n}\n');
  writeFileSync(join(m.top, 'packages/web/index.mjs'), 'export const web = 2;\n');
  writeFileSync(join(m.api, 'src/new.mjs'), 'export const n = 1;\n');
  assert.deepEqual(changedLines(m.api, 'HEAD'), { 'src/add.mjs': '2', 'src/new.mjs': '' });
  const base = extractRef(m.api, 'HEAD');
  try {
    assert.ok(base.dir.endsWith(join('tree', 'packages', 'api')));
    // git may check the base out with CRLF line endings (Windows).
    assert.equal(readFileSync(join(base.dir, 'src/add.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'export function add(a, b) {\n  return a + b;\n}\n');
    // The rest of the repository is there too, for paths that reach outside the package.
    assert.ok(existsSync(join(base.dir, '../web/index.mjs')));
  } finally { base.cleanup(); }
});
