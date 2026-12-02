import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, cpSync } from 'node:fs';
import { delimiter, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_PYTHON } from './support/python-paths.mjs';

const bin = fileURLToPath(new URL('../bin/cupel.mjs', import.meta.url));
const sample = fileURLToPath(new URL('../../../spec/conformance/cases/001-report-minimal/input.json', import.meta.url));
const scratch = join(fileURLToPath(new URL('../../../', import.meta.url)), '.scratch');
const tempRoot = (name) => { mkdirSync(scratch, { recursive: true }); return realpathSync(mkdtempSync(join(scratch, name))); };

test('configured external collector runs at root and supplies its --out input', () => {
  const root = tempRoot('cupel-external-test-');
  try {
    const stub = join(root, 'collector.mjs');
    writeFileSync(stub, `import { writeFileSync } from 'node:fs';\nimport { argv, cwd } from 'node:process';\nif (cwd() !== ${JSON.stringify(root)}) process.exit(9);\nwriteFileSync(argv[argv.indexOf('--out') + 1], ${JSON.stringify(readFileSync(sample, 'utf8'))});\n`);
    writeFileSync(join(root, 'cupel.json'), JSON.stringify({ runners: { custom: { collector: `"${process.execPath}" "${stub}"` } } }));
    const out = join(root, 'collected.json');
    const run = spawnSync(process.execPath, [bin, 'report', '--no-mutation', '--out', out, '--json'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), JSON.parse(readFileSync(sample, 'utf8')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runners.pytest.tests narrows the test files the pytest collector runs (issue 21)', () => {
  const root = tempRoot('cupel-pytest-tests-');
  try {
    for (const f of ['tests/unit/test_a.py', 'tests/unit/deep/test_b.py', 'tests/slow/test_c.py', 'src/app.py']) {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), '\n');
    }
    // A stand-in collector: records the arguments it was given and writes a valid input.
    const stub = join(root, 'collector.mjs');
    writeFileSync(stub, `import { copyFileSync, writeFileSync } from 'node:fs';\nimport { argv } from 'node:process';\nwriteFileSync('args.json', JSON.stringify(argv.slice(2)));\ncopyFileSync(${JSON.stringify(sample)}, argv[argv.indexOf('--out') + 1]);\n`);
    const config = (tests) => writeFileSync(join(root, 'cupel.json'), JSON.stringify({ runners: { pytest: { collector: `"${process.execPath}" "${stub}" collect`, tests } } }));
    config('tests/unit/**/*.py');
    const run = spawnSync(process.execPath, [bin, 'report', '--no-mutation', '--out', join(root, 'collected.json')], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const args = JSON.parse(readFileSync(join(root, 'args.json'), 'utf8'));
    assert.deepEqual(args.slice(args.indexOf('--') + 1), ['tests/unit/deep/test_b.py', 'tests/unit/test_a.py']);
    config('tests/missing/**/*.py');
    const unmatched = spawnSync(process.execPath, [bin, 'report', '--no-mutation'], { cwd: root, encoding: 'utf8' });
    assert.equal(unmatched.status, 3, unmatched.stderr);
    assert.match(unmatched.stderr, /runners\.pytest\.tests matches no Python test file/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Python project without node tests selects the bundled pytest collector', (t) => {
  const python = TEST_PYTHON;
  const available = spawnSync(python, ['-c', 'import pytest'], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  if (available.status !== 0) { t.skip(`pytest unavailable in configured Python: ${python}`); return; }
  const root = tempRoot('cupel-auto-pytest-');
  try {
    const fixture = fileURLToPath(new URL('../../../spec/conformance/adapters/pytest/', import.meta.url));
    cpSync(join(fixture, 'src'), join(root, 'src'), { recursive: true });
    cpSync(join(fixture, 'tests'), join(root, 'tests'), { recursive: true });
    writeFileSync(join(root, 'pyproject.toml'), '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n');
    const out = join(root, 'input.json');
    const run = spawnSync(process.execPath, [bin, 'label', '--runs', '1', '--out', out], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${dirname(python)}${delimiter}${process.env.PATH}`, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(run.status, 0, run.stderr);
    const input = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(input.runtime.name, 'python');
    assert.equal(input.tests.length, 5);
    writeFileSync(join(root, 'frontend.test.mjs'), "import { test } from 'node:test'; test('frontend', () => {});\n");
    writeFileSync(join(root, 'cupel.json'), '{"runners":{"pytest":{}}}');
    const configured = spawnSync(process.execPath, [bin, 'label', '--runs', '1', '--out', out], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${dirname(python)}${delimiter}${process.env.PATH}`, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(configured.status, 0, configured.stderr);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).runtime.name, 'python');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gemfile with Minitest tests selects the external Ruby collector', (t) => {
  const ruby = spawnSync('ruby', ['-e', 'require "minitest"'], { encoding: 'utf8' });
  if (ruby.status !== 0) { t.skip('Ruby and Minitest unavailable'); return; }
  const root = tempRoot('cupel-auto-ruby-');
  try {
    const fixture = fileURLToPath(new URL('../../../spec/conformance/adapters/minitest/', import.meta.url));
    cpSync(join(fixture, 'lib'), join(root, 'lib'), { recursive: true });
    cpSync(join(fixture, 'test'), join(root, 'test'), { recursive: true });
    cpSync(join(fixture, 'Gemfile'), join(root, 'Gemfile'));
    const out = join(root, 'input.json');
    const run = spawnSync(process.execPath, [bin, 'report', '--no-mutation', '--runs', '1', '--out', out], {
      cwd: root, encoding: 'utf8', env: process.env,
    });
    assert.equal(run.status, 0, run.stderr);
    const input = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(input.runtime.name, 'ruby');
    assert.equal(input.tests.length, 3);
    assert.equal(input.coverage.granularity, 'test');
    writeFileSync(join(root, 'widget.test.ts'), "import { test } from 'node:test'; test('frontend', () => {});\n");
    const mixed = spawnSync(process.execPath, [bin, 'report', '--no-mutation', '--runs', '1'], {
      cwd: root, encoding: 'utf8', env: process.env,
    });
    assert.equal(mixed.status, 0, mixed.stderr);
    writeFileSync(join(root, 'cupel.json'), JSON.stringify({ runners: { minitest: { tests: 'test/{math,other}_test.rb' } } }));
    const configured = spawnSync(process.execPath, [bin, 'report', '--no-mutation', '--runs', '1', '--out', out], {
      cwd: root, encoding: 'utf8', env: process.env,
    });
    assert.equal(configured.status, 0, configured.stderr);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).runtime.name, 'ruby');
    writeFileSync(join(root, 'cupel.json'), JSON.stringify({ runners: { minitest: { tests: 'test/missing_test.rb' } } }));
    const unmatched = spawnSync(process.execPath, [bin, 'report', '--no-mutation', '--runs', '1'], { cwd: root, encoding: 'utf8', env: process.env });
    assert.equal(unmatched.status, 3);
    assert.match(unmatched.stderr, /no test files match test\/missing_test\.rb/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
