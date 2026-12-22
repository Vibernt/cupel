import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/main.mjs';
import { globMatches, expandBraces } from '../src/engine/match.mjs';
import { defaultNodeTestGlobs, extractNodeTestGlobsFromPackageJson } from '../src/collect/node/index.mjs';
import { detectRunners } from '../src/cli/runner-discovery.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

function makeDir(files) {
  mkdirSync(join(REPO, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(REPO, '.scratch/dogfood-'));
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function runCli(args, cwd, envExtra = {}) {
  let out = '';
  let err = '';
  return main(args, {
    cwd,
    env: { ...process.env, NO_COLOR: '1', ...envExtra },
    colour: false,
    out: (s) => { out += s; },
    err: (s) => { err += s; },
  }).then((exit) => ({ exit, out, err }));
}

test('brace globs match alternation patterns while keeping character classes literal', () => {
  assert.deepEqual(expandBraces('{a,b}.test.mjs'), ['a.test.mjs', 'b.test.mjs']);
  assert.equal(globMatches('test/{a,b}.test.mjs', 'test/a.test.mjs'), true);
  assert.equal(globMatches('test/{a,b}.test.mjs', 'test/b.test.mjs'), true);
  assert.equal(globMatches('test/{a,b}.test.mjs', 'test/c.test.mjs'), false);
  assert.equal(globMatches('{test,tests}/**/*.test.{mjs,js,cjs}', 'test/foo.test.mjs'), true);
  assert.equal(globMatches('{test,tests}/**/*.test.{mjs,js,cjs}', 'tests/sub/bar.test.cjs'), true);
  assert.equal(globMatches('{test,tests}/**/*.test.{mjs,js,cjs}', 'src/foo.test.mjs'), false);
  // Single-item braces without comma remain literal
  assert.equal(globMatches('src/{id}.mjs', 'src/{id}.mjs'), true);
  // Character classes remain literal per spec
  assert.equal(globMatches('src/[ab].ts', 'src/[ab].ts'), true);
  assert.equal(globMatches('src/[ab].ts', 'src/a.ts'), false);
});

test('collect-node inspects package.json scripts.test, supports test/ and tests/, variadic --tests, and brace globs', async (t) => {
  const p = makeDir({
    'package.json': JSON.stringify({
      type: 'module',
      scripts: { test: 'node --test "test/*.test.mjs"' },
    }),
    'src/math.mjs': 'export const inc = (x) => x + 1;\nexport const dec = (x) => x - 1;\n',
    'test/a.test.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { inc } from '../src/math.mjs'; test('inc', () => assert.equal(inc(1), 2));\n",
    'test/b.test.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { dec } from '../src/math.mjs'; test('dec', () => assert.equal(dec(2), 1));\n",
    'test/c.test.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict'; test('c', () => assert.equal(1, 1));\n",
  });
  t.after(p.cleanup);

  assert.deepEqual(extractNodeTestGlobsFromPackageJson(p.root), ['test/*.test.mjs']);
  assert.deepEqual(defaultNodeTestGlobs(p.root), ['test/*.test.mjs']);

  // 1. Omitted --tests auto-discovers test/*.test.mjs from package.json scripts.test
  const outAll = join(p.root, 'all.json');
  const rAll = await runCli(['collect-node', '--root', p.root, '--out', outAll, '--quiet'], p.root);
  assert.equal(rAll.exit, 0, rAll.err);
  const allDoc = JSON.parse(readFileSync(outAll, 'utf8'));
  assert.equal(allDoc.tests.length, 3);

  // 2. Variadic `--tests file1 file2` matching --help (`--tests FILE ...`)
  const outVar = join(p.root, 'variadic.json');
  const rVar = await runCli(
    ['collect-node', '--root', p.root, '--tests', 'test/a.test.mjs', 'test/b.test.mjs', '--out', outVar, '--quiet'],
    p.root,
  );
  assert.equal(rVar.exit, 0, rVar.err);
  const varDoc = JSON.parse(readFileSync(outVar, 'utf8'));
  assert.deepEqual(varDoc.tests.map((x) => x.file).sort(), ['test/a.test.mjs', 'test/b.test.mjs']);

  // 3. Brace glob `--tests test/{a,c}.test.mjs`
  const outBrace = join(p.root, 'brace.json');
  const rBrace = await runCli(
    ['collect-node', '--root', p.root, '--tests', 'test/{a,c}.test.mjs', '--out', outBrace, '--quiet'],
    p.root,
  );
  assert.equal(rBrace.exit, 0, rBrace.err);
  const braceDoc = JSON.parse(readFileSync(outBrace, 'utf8'));
  assert.deepEqual(braceDoc.tests.map((x) => x.file).sort(), ['test/a.test.mjs', 'test/c.test.mjs']);

  // 4. Without scripts.test, default glob matches both test/ and tests/
  const p2 = makeDir({
    'package.json': JSON.stringify({ type: 'module' }),
    'src/x.mjs': 'export const x = 1;\n',
    'test/one.test.mjs': "import { test } from 'node:test'; test('one', () => {});\n",
    'tests/two.test.js': "import { test } from 'node:test'; test('two', () => {});\n",
  });
  t.after(p2.cleanup);
  const outBoth = join(p2.root, 'both.json');
  const rBoth = await runCli(['collect-node', '--root', p2.root, '--out', outBoth, '--quiet'], p2.root);
  assert.equal(rBoth.exit, 0, rBoth.err);
  assert.equal(existsSync(outBoth), true);
  const bothDoc = JSON.parse(readFileSync(outBoth, 'utf8'));
  assert.deepEqual(bothDoc.tests.map((x) => x.file).sort(), ['test/one.test.mjs', 'tests/two.test.js']);
});

test('cupel doctor auto-discovers monorepo workspaces and treats unconfigured nested pytest as optional', async (t) => {
  // 1. Monorepo with workspaces using vitest in subpackages
  const mono = makeDir({
    'package.json': JSON.stringify({ private: true, workspaces: ['packages/*', 'apps/*'] }),
    'packages/lib/package.json': JSON.stringify({ name: 'lib', devDependencies: { vitest: '^4.0.0' } }),
    'packages/lib/test/lib.test.ts': "import { describe, it, expect } from 'vitest'; describe('lib', () => it('ok', () => expect(1).toBe(1)));\n",
    'apps/web/package.json': JSON.stringify({ name: 'web', scripts: { test: 'node --test test/*.test.mjs' } }),
    'apps/web/test/web.test.mjs': "import { test } from 'node:test'; test('web', () => {});\n",
  });
  t.after(mono.cleanup);
  assert.deepEqual(detectRunners(mono.root, {}), ['vitest', 'node']);

  // 2. Polyglot repo with Node tests at root and a nested Python test file, NO root pyproject.toml/pytest.ini/requirements*.txt
  const poly = makeDir({
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test test/*.test.mjs' } }),
    'test/app.test.mjs': "import { test } from 'node:test'; test('app', () => {});\n",
    'sdk/python/test_sdk.py': 'def test_ok(): assert True\n',
  });
  t.after(poly.cleanup);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: poly.root }).status, 0);

  // Force python3 lookup failure by pointing PATH to an empty dir (Node is already running in-process)
  const docPoly = await runCli(['doctor', '--root', poly.root, '--json'], poly.root, { PATH: '/nonexistent' });
  assert.equal(docPoly.exit, 0, docPoly.err || docPoly.out);
  const repPoly = JSON.parse(docPoly.out);
  assert.equal(repPoly.ok, true);
  assert.ok(repPoly.checks.some((c) => c.id === 'runner:node' && c.status === 'ok'));
  assert.ok(repPoly.checks.some((c) => c.id === 'runner:pytest' && c.status === 'warn' && /optional pytest skipped/.test(c.message)));

  // 3. When root HAS pyproject.toml, missing pytest MUST still fail doctor (ok: false)
  writeFileSync(join(poly.root, 'pyproject.toml'), '[project]\nname = "demo"\n');
  const docPyFail = await runCli(['doctor', '--root', poly.root, '--json'], poly.root, { PATH: '/nonexistent' });
  assert.equal(docPyFail.exit, 1);
  const repPyFail = JSON.parse(docPyFail.out);
  assert.equal(repPyFail.ok, false);
  assert.ok(repPyFail.checks.some((c) => c.id === 'runner:pytest' && c.status === 'fail'));
});
