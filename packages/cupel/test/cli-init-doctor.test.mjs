import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/main.mjs';
import { loadSchemas } from '../src/cli/context.mjs';
import { validate } from '../src/engine/schema.mjs';
import { ValiditySession } from '../src/mutate/validity.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/cupel.mjs', import.meta.url));

function makeDir(files) {
  mkdirSync(join(REPO, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(REPO, '.scratch/init-doctor-'));
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function runCli(args, cwd) {
  let out = '';
  let err = '';
  const promise = main(args, {
    cwd, env: { ...process.env, NO_COLOR: '1' }, colour: false,
    out: (s) => { out += s; }, err: (s) => { err += s; },
  });
  return promise.then((exit) => ({ exit, out, err }));
}

test('cupel init proposes a valid multi-language config in dry-run and writes only with --write', async (t) => {
  const p = makeDir({
    'README.md': '# app\n',
    'docs/guide.md': 'guide\n',
    'dist/bundle.js': 'console.log(1);\n',
    'src/auth/token.mjs': 'export const ok = (x) => x > 0;\n',
    'tests/token.test.mjs': "import { test } from 'node:test';\ntest('ok', () => {});\n",
  });
  t.after(p.cleanup);

  const dry = await runCli(['init', '--root', p.root, '--json'], p.root);
  assert.equal(dry.exit, 0, dry.err);
  const proposed = JSON.parse(dry.out);
  assert.equal(proposed.wrote, false);
  assert.equal(existsSync(join(p.root, 'cupel.json')), false);
  assert.deepEqual(proposed.detectedRunners, ['node']);
  assert.deepEqual(proposed.config.tiers.critical, ['src/auth/**']);
  assert.deepEqual(proposed.config.scope.exclude, ['dist/**']);
  assert.deepEqual(proposed.config.mutation.reuse.ignore, ['docs/**', '**/*.md']);
  assert.deepEqual(validate(loadSchemas().config, proposed.config), []);

  const wrote = await runCli(['init', '--root', p.root, '--write'], p.root);
  assert.equal(wrote.exit, 0, wrote.err);
  assert.equal(existsSync(join(p.root, 'cupel.json')), true);
  assert.deepEqual(JSON.parse(readFileSync(join(p.root, 'cupel.json'), 'utf8')), proposed.config);

  const refuse = await runCli(['init', '--root', p.root, '--write'], p.root);
  assert.equal(refuse.exit, 2);
  assert.match(refuse.err, /already exists/);

  const forced = await runCli(['init', '--root', p.root, '--write', '--force'], p.root);
  assert.equal(forced.exit, 0, forced.err);
});

test('cupel doctor validates a healthy project and catches invalid configs', async (t) => {
  const p = makeDir({
    'src/calc.mjs': 'export const add = (a, b) => a + b;\n',
    'tests/calc.test.mjs': "import { test } from 'node:test';\ntest('add', () => {});\n",
    'cupel.json': JSON.stringify({ runners: { node: { tests: 'tests/**/*.test.mjs' } } }),
  });
  t.after(p.cleanup);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: p.root }).status, 0);

  const ok = await runCli(['doctor', '--root', p.root, '--json'], p.root);
  assert.equal(ok.exit, 0, ok.err);
  const report = JSON.parse(ok.out);
  assert.equal(report.ok, true);
  assert.ok(report.checks.some((c) => c.id === 'runner:node' && c.status === 'ok'));

  writeFileSync(join(p.root, 'cupel.json'), JSON.stringify({ runners: { node: { tests: 'missing/**/*.test.mjs' } } }));
  const bad = await runCli(['doctor', '--root', p.root, '--json'], p.root);
  assert.equal(bad.exit, 1);
  assert.equal(JSON.parse(bad.out).ok, false);

  // --check-updates is strictly human opt-in: refused with --json and skipped in CI (zero network).
  const refused = await runCli(['doctor', '--root', p.root, '--check-updates', '--json'], p.root);
  assert.equal(refused.exit, 2);
  assert.match(refused.err, /interactive human checks only/);

  writeFileSync(join(p.root, 'cupel.json'), JSON.stringify({ runners: { node: { tests: 'tests/**/*.test.mjs' } } }));
  let ciOut = '';
  let ciErr = '';
  const ciExit = await main(['doctor', '--root', p.root, '--check-updates'], {
    cwd: p.root, env: { ...process.env, NO_COLOR: '1', CI: 'true' }, colour: false,
    out: (s) => { ciOut += s; }, err: (s) => { ciErr += s; },
  });
  assert.equal(ciExit, 0, ciErr);
  assert.match(ciOut, /skipped in CI/);
});

test('ValiditySession reuses one persistent worker across ESM and CJS checks', async () => {
  const session = new ValiditySession();
  try {
    const a = await session.check([
      { mode: 'module', text: 'export const x = 1;\n' },
      { mode: 'module', text: 'export const = ;\n' },
    ]);
    assert.equal(a.errors[0], null);
    assert.ok(typeof a.errors[1] === 'string' && a.errors[1].length > 0);
    const b = await session.check([
      { mode: 'commonjs', text: 'module.exports = 42;\n' },
      { mode: 'module', text: 'export function f(x) { return x + 1; }\n' },
    ]);
    assert.deepEqual(b.errors, [null, null]);
  } finally {
    session.close();
  }
});

test('mcp accepts a monorepo package --root and emits notifications/progress when requested', async (t) => {
  const p = makeDir({
    'packages/pkg-a/cupel.json': JSON.stringify({ runners: { node: { tests: 'tests/**/*.test.mjs' } } }),
    'packages/pkg-a/src/a.mjs': 'export const ok = (x) => x > 0;\n',
    'packages/pkg-a/tests/a.test.mjs': "import { test } from 'node:test';\ntest('ok', () => {});\n",
  });
  t.after(p.cleanup);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: p.root }).status, 0);
  const pkgRoot = join(p.root, 'packages/pkg-a');
  const req = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
      name: 'cupel_label',
      arguments: { runs: 1 },
      _meta: { progressToken: 'tok-1' },
    } }),
  ].join('\n') + '\n';
  const r = spawnSync(process.execPath, [BIN, 'mcp', '--root', pkgRoot], {
    cwd: p.root, input: req, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(r.status, 0, r.stderr);
  const messages = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(messages.find((m) => m.id === 1)?.result, {});
  const progress = messages.filter((m) => m.method === 'notifications/progress');
  assert.ok(progress.length >= 1, 'expected at least one MCP progress notification');
  assert.equal(progress[0].params.progressToken, 'tok-1');
  const reply = messages.find((m) => m.id === 2);
  assert.equal(reply.result.isError, false);
  const label = JSON.parse(reply.result.content[1].text);
  assert.equal(label.suite.tests, 1);
});
