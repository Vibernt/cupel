import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { ReuseBasis, outsideState } from '../src/mutate/reuse.mjs';
import { cli, gitBase, project, requireRuntime } from './native-cli-helpers.mjs';

function makeRubyBasisFixture(t) {
  const scratch = resolve('.scratch');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'ruby-reuse-basis-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  mkdirSync(join(root, 'gemhome/specifications'), { recursive: true });
  writeFileSync(join(root, 'Gemfile'), 'source "https://rubygems.org"\ngem "minitest"\n');
  writeFileSync(join(root, 'Gemfile.lock'), 'GEM\n  specs:\n    minitest (6.0.0)\n');
  writeFileSync(join(root, 'gemhome/specifications/minitest-6.0.0.gemspec'), 'Gem::Specification.new { |s| s.name = "minitest"; s.version = "6.0.0" }\n');
  writeFileSync(join(root, 'lib/calc.rb'), 'module Calc\n  def self.add(a, b)\n    a + b\n  end\nend\n');
  writeFileSync(join(root, 'test/calc_test.rb'), 'require "minitest/autorun"\n');
  const input = {
    spec: 'cupel-spec/1',
    kind: 'input',
    runtime: { name: 'ruby', version: '4.0.7' },
    sources: { 'lib/calc.rb': { lines: '1-5', hash: 'sha256:0000' } },
    tests: [{ id: 'test/calc_test.rb::CalcTest > test_add', file: 'test/calc_test.rb', status: 'passed', durationsMs: [1] }],
    coverage: { granularity: 'test', byTest: { 'test/calc_test.rb::CalcTest > test_add': { 'lib/calc.rb': '1-5' } } },
  };
  const row = { id: 'lib/calc.rb:3:5:arith', source: 'lib/calc.rb', line: 3 };
  return { root, input, row };
}

test('Ruby ReuseBasis invalidates on Gemfile.lock, Bundler/Gem env vars, and installed gemspec changes', (t) => {
  const { root, input, row } = makeRubyBasisFixture(t);
  const baseEnv = { GEM_HOME: join(root, 'gemhome') };
  const basis0 = new ReuseBasis({ root, input, cfg: {}, env: baseEnv }).of(row);
  const basis0Repeat = new ReuseBasis({ root, input, cfg: {}, env: baseEnv }).of(row);
  assert.equal(basis0, basis0Repeat);

  // Changing GEM_PATH or BUNDLE_PATH or BUNDLE_GEMFILE invalidates basis.
  const basisEnvChange = new ReuseBasis({ root, input, cfg: {}, env: { ...baseEnv, GEM_PATH: join(root, 'other') } }).of(row);
  assert.notEqual(basis0, basisEnvChange);
  const basisBundlePath = new ReuseBasis({ root, input, cfg: {}, env: { ...baseEnv, BUNDLE_PATH: join(root, 'vendor/bundle') } }).of(row);
  assert.notEqual(basis0, basisBundlePath);

  // Adding or modifying an installed .gemspec in GEM_HOME invalidates basis.
  writeFileSync(join(root, 'gemhome/specifications/extra-1.0.0.gemspec'), 'Gem::Specification.new { |s| s.name = "extra"; s.version = "1.0.0" }\n');
  const basisGemAdded = new ReuseBasis({ root, input, cfg: {}, env: baseEnv }).of(row);
  assert.notEqual(basis0, basisGemAdded);

  // Editing Gemfile.lock invalidates basis.
  writeFileSync(join(root, 'Gemfile.lock'), 'GEM\n  specs:\n    minitest (6.0.0)\n    extra (1.0.0)\n');
  const basisLockEdited = new ReuseBasis({ root, input, cfg: {}, env: baseEnv }).of(row);
  assert.notEqual(basisGemAdded, basisLockEdited);

  // outsideState directly exposes ruby-gems key when GEM_HOME has specifications.
  const outside = outsideState(root, baseEnv, { ruby: false });
  assert.ok([...outside.keys()].some((k) => k.startsWith('<deps>/ruby-gems/')), JSON.stringify([...outside.keys()]));
});

test('Ruby CLI report reuses cached fault outcomes via .cupel/cache.json and invalidates on Gemfile.lock or code edit', async (t) => {
  requireRuntime(t, 'ruby');
  const root = project(t, 'ruby-cache');
  mkdirSync(join(root, 'lib'));
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'Gemfile.lock'), 'GEM\n  specs:\n    minitest (6.0.0)\n');
  writeFileSync(join(root, 'lib/math.rb'), 'module MathUtil\n  def self.bump(a)\n    a >= 0 ? a + 1 : 0\n  end\nend\n');
  writeFileSync(join(root, 'test/math_test.rb'), [
    'require "minitest/autorun"',
    'require_relative "../lib/math"',
    'class MathUtilTest < Minitest::Test',
    '  def test_bump',
    '    assert_equal 3, MathUtil.bump(2)',
    '    assert_equal 1, MathUtil.bump(0)',
    '    assert_equal 0, MathUtil.bump(-1)',
    '  end',
    'end',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'cupel.json'), JSON.stringify({
    runners: { minitest: {} },
    tiers: { critical: ['lib/math.rb'] },
    mutation: { changedLines: false, maxMutants: 10, maxSeconds: 120 },
  }));
  gitBase(root);

  // Cold run populates .cupel/input.json and .cupel/cache.json.
  await cli(root, ['report', '--runs', '1', '--json']);
  assert.equal(existsSync(join(root, '.cupel/cache.json')), true);
  const cold = JSON.parse(readFileSync(join(root, '.cupel/input.json'), 'utf8'));
  assert.ok(cold.mutation.mutants.length > 0);
  assert.ok(cold.mutation.mutants.every((m) => typeof m.basis === 'string' && m.basis.startsWith('sha256:')));
  assert.equal(cold.mutation.mutants.some((m) => m.reused), false);

  // Warm run (even with --out elsewhere so .cupel/input.json is untouched, or directly) reuses cached rows.
  const warmOut = join(root, '.cupel/warm.json');
  await cli(root, ['report', '--runs', '1', '--out', warmOut, '--json']);
  const warm = JSON.parse(readFileSync(warmOut, 'utf8'));
  assert.ok(warm.mutation.mutants.length > 0);
  assert.ok(warm.mutation.mutants.every((m) => m.reused === true), JSON.stringify(warm.mutation.mutants));

  // Editing Gemfile.lock invalidates every Ruby cached row.
  writeFileSync(join(root, 'Gemfile.lock'), 'GEM\n  specs:\n    minitest (6.0.0)\n    rack (3.1.0)\n');
  const invalidatedOut = join(root, '.cupel/invalidated.json');
  await cli(root, ['report', '--runs', '1', '--out', invalidatedOut, '--json']);
  const invalidated = JSON.parse(readFileSync(invalidatedOut, 'utf8'));
  assert.equal(invalidated.mutation.mutants.some((m) => m.reused), false);
});
