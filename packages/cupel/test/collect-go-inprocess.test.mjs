import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectGo } from '../src/collect/go/index.mjs';
import {
  decodeCovCounters,
  decodeCovMeta,
  extractPackageTests,
  parseFramedBinary,
  parseInProcessStdout,
  supportsInProcess,
} from '../src/collect/go/inprocess.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const fixture = join(repo, 'spec/conformance/adapters/go');
const hasGo = spawnSync('go', ['version'], { encoding: 'utf8' }).status === 0;
mkdirSync(join(repo, '.scratch/go-test-cache'), { recursive: true });
process.env.GOCACHE = join(repo, '.scratch/go-test-cache');

function stripDurations(input) {
  return {
    ...input,
    tests: input.tests.map(({ durationsMs, ...rest }) => ({ ...rest, runCount: durationsMs.length })),
  };
}

async function withEnv(overrides, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name > b.name) - (a.name < b.name))) {
    if (entry.name === '.scratch') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(full.slice(base.length + 1));
  }
  return out;
}

test('inprocess helpers validate Go versions, TestMain/cgo eligibility, and binary guards', () => {
  assert.equal(supportsInProcess('1.27.1', {}), true);
  assert.equal(supportsInProcess('1.20.0', {}), true);
  assert.equal(supportsInProcess('2.0.0', {}), true);
  assert.equal(supportsInProcess('1.19.13', {}), false);
  assert.equal(supportsInProcess('1.27.1', { CUPEL_GO_INPROCESS: '0' }), false);

  assert.equal(extractPackageTests({ Name: 'p', Dir: '.', CgoFiles: ['a.go'] }).ok, false);
  assert.equal(decodeCovMeta(Buffer.from('bad'), [], '.', new Map()), null);
  const badVerMeta = Buffer.alloc(64);
  badVerMeta.set([0x00, 0x63, 0x76, 0x6d], 0);
  badVerMeta.writeUInt32LE(99, 4);
  assert.equal(decodeCovMeta(badVerMeta, [], '.', new Map()), null);

  const badVerCtr = Buffer.alloc(64);
  badVerCtr.set([0x00, 0x63, 0x77, 0x6d], 0);
  badVerCtr.writeUInt32LE(99, 4);
  assert.equal(decodeCovCounters(badVerCtr, []), null);

  assert.equal(parseFramedBinary(Buffer.alloc(2), 1), null);
  assert.equal(parseInProcessStdout('no done marker', ['TestA'], () => ({ status: 'passed', duration: 0 })), null);
});

test('Go in-process matches subprocess mode identically on conformance fixture without touching target repo', { skip: !hasGo && 'go unavailable' }, async () => {
  const root = mkdtempSync(join(repo, '.scratch/go-inproc-fixture-'));
  try {
    cpSync(fixture, root, { recursive: true, filter: (p) => !p.startsWith(join(fixture, '.scratch')) });
    const before = listFiles(root);
    const fast = await withEnv({ CUPEL_GO_INPROCESS: undefined }, () => collectGo({ root, runs: 2 }));
    const after = listFiles(root);
    assert.deepEqual(after, before);
    const slow = await withEnv({ CUPEL_GO_INPROCESS: '0' }, () => collectGo({ root, runs: 2 }));
    assert.deepEqual(stripDurations(fast), stripDurations(slow));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Go in-process matches subprocess mode across parallel, subtests, failing, skipped, cleanup, internal+external, setup, re-exec, and unstable branches', { skip: !hasGo && 'go unavailable' }, async () => {
  const root = mkdtempSync(join(repo, '.scratch/go-inproc-rich-'));
  try {
    mkdirSync(join(root, 'alpha'), { recursive: true });
    mkdirSync(join(root, 'untested'), { recursive: true });
    mkdirSync(join(root, '.scratch'), { recursive: true });

    writeFileSync(join(root, 'go.mod'), 'module example.com/rich\n\ngo 1.21\n');
    writeFileSync(join(root, 'untested/u.go'), `package untested
func Dead(x int) int {
	if x > 0 {
		return 1
	}
	return 0
}
`);
    writeFileSync(join(root, 'alpha/alpha.go'), `package alpha

var booted = SetupFn()

func SetupFn() int {
	return 11
}

func Branch(n int) int {
	if n%2 == 0 {
		return 1
	}
	return 2
}

func ParA() int { return 101 }
func ParB() int { return 102 }
func CleanupTarget() int { return 103 }
func FailTarget() int { return 104 }
func SkipTarget() int { return 105 }
func ExtTarget() int { return 106 }
func ReexecTarget() int { return 107 }
func Unused() int { return 108 }
`);

    writeFileSync(join(root, 'alpha/alpha_test.go'), `package alpha

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Not a test function (lowercase after Test); must not break overlay compilation.
func TesthelperNotATest(x int) int { return x + 1 }

func TestParallelAndCleanup(t *testing.T) {
	t.Parallel()
	time.Sleep(5 * time.Millisecond)
	_ = ParA()
	t.Run("sub_par", func(t *testing.T) {
		t.Parallel()
		time.Sleep(5 * time.Millisecond)
		_ = ParB()
	})
	t.Cleanup(func() {
		_ = CleanupTarget()
	})
}

func TestCallsSetupAgain(t *testing.T) {
	if SetupFn() != 11 {
		t.Fatal("bad setup")
	}
}

func TestFailingCase(t *testing.T) {
	_ = FailTarget()
	t.Fatal("expected failure")
}

func TestSkippedCase(t *testing.T) {
	t.Skip("intentionally skipped")
	_ = SkipTarget()
}

func TestChdirAndRestore(t *testing.T) {
	if err := os.Chdir(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if TesthelperNotATest(1) != 2 {
		t.Fatal("bad helper")
	}
}

func TestReexecParent(t *testing.T) {
	if os.Getenv("RICH_CHILD") == "1" {
		_ = ReexecTarget()
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestReexecParent$")
	cmd.Env = append(os.Environ(), "RICH_CHILD=1")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("child failed: %v: %s", err, out)
	}
	_ = ReexecTarget()
}

func TestUnstableBranch(t *testing.T) {
	dir := os.Getenv("RICH_STATE_DIR")
	for n := 0; ; n++ {
		p := filepath.Join(dir, "seen-"+strconv.Itoa(n))
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		_ = f.Close()
		_ = Branch(n)
		break
	}
}
`);

    writeFileSync(join(root, 'alpha/external_test.go'), `package alpha_test

import (
	"testing"
	"example.com/rich/alpha"
)

func TestExternalPkg(t *testing.T) {
	if alpha.ExtTarget() != 106 {
		t.Fatal("unexpected")
	}
	t.Run("nested", func(t *testing.T) {
		_ = alpha.ParA()
	})
}
`);

    const fastState = join(root, '.scratch/state-fast');
    const slowState = join(root, '.scratch/state-slow');
    mkdirSync(fastState, { recursive: true });
    mkdirSync(slowState, { recursive: true });

    const fastNotes = [];
    const slowNotes = [];
    const fast = await withEnv(
      { CUPEL_GO_INPROCESS: undefined, RICH_STATE_DIR: fastState },
      () => collectGo({ root, runs: 3, note: (m) => fastNotes.push(m) }),
    );
    const slow = await withEnv(
      { CUPEL_GO_INPROCESS: '0', RICH_STATE_DIR: slowState },
      () => collectGo({ root, runs: 3, note: (m) => slowNotes.push(m) }),
    );

    assert.deepEqual(stripDurations(fast), stripDurations(slow));
    assert.deepEqual(fastNotes, slowNotes);
    assert.equal(fast.tests.find((t) => t.name === 'TestFailingCase').status, 'failed');
    assert.equal(fast.tests.find((t) => t.name === 'TestSkippedCase').status, 'skipped');
    assert.equal(fast.tests.find((t) => t.name === 'TestParallelAndCleanup').status, 'passed');
    assert.equal(fast.tests.find((t) => t.name === 'TestExternalPkg').status, 'passed');
    // Setup line covered in setup AND re-covered when TestCallsSetupAgain calls SetupFn() directly.
    assert.equal(fast.coverage.setup['alpha/alpha_test.go']['alpha/alpha.go'], '6');
    assert.equal(fast.coverage.byTest['alpha/alpha_test.go::TestCallsSetupAgain']['alpha/alpha.go'], '6');
    // Skipped test covers nothing.
    assert.deepEqual(fast.coverage.byTest['alpha/alpha_test.go::TestSkippedCase'], {});
    // Parallel + subtest + cleanup all attributed cleanly to TestParallelAndCleanup.
    assert.equal(fast.coverage.byTest['alpha/alpha_test.go::TestParallelAndCleanup']['alpha/alpha.go'], '16-18');
    // Unstable branch lines detected identically.
    assert.match(fast.coverage.unstable['alpha/alpha.go'], /11/);
    assert.match(fast.coverage.unstable['alpha/alpha.go'], /13/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Go in-process handles aliased testing import and safely falls back for TestMain and abnormal os.Exit', { skip: !hasGo && 'go unavailable' }, async () => {
  const root = mkdtempSync(join(repo, '.scratch/go-inproc-fallback-'));
  try {
    mkdirSync(join(root, 'withmain'), { recursive: true });
    mkdirSync(join(root, 'aliased'), { recursive: true });
    mkdirSync(join(root, 'exiter'), { recursive: true });
    writeFileSync(join(root, 'go.mod'), 'module example.com/fb\n\ngo 1.21\n');

    writeFileSync(join(root, 'withmain/m.go'), 'package withmain\nfunc Hit() int { return 1 }\n');
    writeFileSync(join(root, 'withmain/m_test.go'), `package withmain
import (
	"os"
	"testing"
)
func TestMain(m *testing.M) { os.Exit(m.Run()) }
func TestWithMain(t *testing.T) { _ = Hit() }
`);

    writeFileSync(join(root, 'aliased/a.go'), 'package aliased\nfunc Hit() int { return 2 }\n');
    writeFileSync(join(root, 'aliased/a_test.go'), `package aliased
import tpkg "testing"
func TestAliased(t *tpkg.T) { _ = Hit() }
`);

    writeFileSync(join(root, 'exiter/e.go'), 'package exiter\nfunc Hit() int { return 3 }\n');
    writeFileSync(join(root, 'exiter/e_test.go'), `package exiter
import (
	"os"
	"testing"
)
func TestNormal(t *testing.T) { _ = Hit() }
func TestExits(t *testing.T) { os.Exit(1) }
`);

    const fast = await withEnv(
      { CUPEL_GO_INPROCESS: undefined },
      () => collectGo({ root, runs: 2, packages: ['./withmain', './aliased'] }),
    );
    const slow = await withEnv(
      { CUPEL_GO_INPROCESS: '0' },
      () => collectGo({ root, runs: 2, packages: ['./withmain', './aliased'] }),
    );
    assert.deepEqual(stripDurations(fast), stripDurations(slow));
    assert.equal(fast.coverage.byTest['withmain/m_test.go::TestWithMain']['withmain/m.go'], '2');
    assert.equal(fast.coverage.byTest['aliased/a_test.go::TestAliased']['aliased/a.go'], '2');

    // A test calling os.Exit(1) aborts the in-process driver, falls back to subprocess mode,
    // and produces the exact same diagnostic error as subprocess mode.
    await assert.rejects(
      () => withEnv({ CUPEL_GO_INPROCESS: undefined }, () => collectGo({ root, runs: 1, packages: ['./exiter'] })),
      /Go test TestExits exited without a top-level result/,
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Go in-process achieves major speedup with 100% parity on a 100-test Go package', { skip: !hasGo && 'go unavailable' }, async () => {
  const root = mkdtempSync(join(repo, '.scratch/go-inproc-bench100-'));
  try {
    writeFileSync(join(root, 'go.mod'), 'module example.com/bench100\n\ngo 1.21\n');
    const N = 100;
    const srcLines = ['package bench100', '', 'var bootVal = initBoot()', 'func initBoot() int { return 1 }', ''];
    const testLines = ['package bench100', '', 'import "testing"', ''];
    for (let i = 0; i < N; i++) {
      srcLines.push(`func Fn${i}(x int) int {`);
      srcLines.push(`\tif x < 0 {`);
      srcLines.push(`\t\treturn -x + ${i}`);
      srcLines.push(`\t}`);
      srcLines.push(`\treturn x + ${i}`);
      srcLines.push('}');
      testLines.push(`func TestCase${String(i).padStart(2, '0')}(t *testing.T) {`);
      if (i % 10 === 0) testLines.push('\tt.Parallel()');
      testLines.push(`\tif got := Fn${i}(${i % 2 === 0 ? 5 : -5}); got == -999999 { t.Fatal(got) }`);
      testLines.push('}');
    }
    writeFileSync(join(root, 'bench.go'), srcLines.join('\n') + '\n');
    writeFileSync(join(root, 'bench_test.go'), testLines.join('\n') + '\n');

    // Warm GOCACHE once before timing both modes fairly.
    await withEnv({ CUPEL_GO_INPROCESS: '0' }, () => collectGo({ root, runs: 1 }));
    await withEnv({ CUPEL_GO_INPROCESS: undefined }, () => collectGo({ root, runs: 1 }));

    const RUNS = 5;
    const t0Fast = performance.now();
    const fast = await withEnv({ CUPEL_GO_INPROCESS: undefined }, () => collectGo({ root, runs: RUNS }));
    const fastMs = performance.now() - t0Fast;

    const t0Slow = performance.now();
    const slow = await withEnv({ CUPEL_GO_INPROCESS: '0' }, () => collectGo({ root, runs: RUNS }));
    const slowMs = performance.now() - t0Slow;

    assert.equal(fast.tests.length, N);
    assert.deepEqual(stripDurations(fast), stripDurations(slow));
    const speedup = slowMs / fastMs;
    console.log(`Go ${N}-test benchmark (runs=${RUNS}): inprocess=${fastMs.toFixed(1)}ms subprocess=${slowMs.toFixed(1)}ms speedup=${speedup.toFixed(2)}x`);
    assert.ok(fastMs < slowMs, `expected in-process (${fastMs.toFixed(1)}ms) to be faster than subprocess (${slowMs.toFixed(1)}ms)`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
