import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { covered, lineSet } from '../src/collect/cargo/coverage.mjs';
import { exportLinesFromFile, exportLinesFromLcovFile } from '../src/collect/cargo/export-stream.mjs';
import { cargoWorkers } from '../src/collect/cargo/index.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const fixture = join(repo, 'spec/conformance/adapters/cargo');
const sampleJsonPath = fileURLToPath(new URL('fixtures/cargo-llvm-export.json', import.meta.url));

function sortedArray(set) {
  return [...set].sort((a, b) => a - b);
}

test('LCOV stream parses multi-file records, filters scope, unions duplicate SF entries, and handles DA variants', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cupel-cargo-lcov-'));
  try {
    const lcovPath = join(root, 'coverage.lcov');
    const lcov = [
      // Orphan DA before any SF must be ignored
      'TN:orphan',
      'DA:1,1',
      // In-scope absolute POSIX path with non-DA records and checksum DA
      `SF:${join(root, 'src/lib.rs')}`,
      'FN:1,_RNvCs_choose',
      'FNDA:5,_RNvCs_choose',
      'FNF:1',
      'FNH:1',
      'BRDA:2,0,0,5',
      'BRDA:2,0,1,0',
      'BRF:2',
      'BRH:1',
      'DA:1,0',
      'DA:2,5',
      'DA:3,3,d41d8cd98f00b204e9800998ecf8427e',
      'DA:4,0,0cc175b9c0f1b6a831c399e269772661',
      'DA:99,18446744073709551615',
      // Defensive malformed/truncated DA lines must be ignored
      'DA:',
      'DA:10',
      'DA:10,',
      'DA:0,1',
      'DA:-5,1',
      'DA:1.5,1',
      'DA:abc,1',
      'DA:10,-1',
      'DA:10,notanumber',
      'LF:5',
      'LH:3',
      'end_of_record',
      // Orphan DA after end_of_record must be ignored
      'DA:50,1',
      // Out-of-scope: cargo registry outside root
      'SF:/Users/dev/.cargo/registry/src/index.crates.io-6f17d22bba15001f/serde-1.0.0/src/lib.rs',
      'DA:1,10',
      'end_of_record',
      // Out-of-scope: rustc stdlib outside root
      'SF:/rustc/abcdef/library/core/src/option.rs',
      'DA:1,10',
      'end_of_record',
      // Out-of-scope: sibling directory with shared root prefix
      `SF:${root}-other/src/lib.rs`,
      'DA:1,10',
      'end_of_record',
      // Out-of-scope: inside root but under .cargo/registry
      `SF:${join(root, '.cargo/registry/src/pkg/src/lib.rs')}`,
      'DA:1,10',
      'end_of_record',
      // Out-of-scope: tests, target, benches, examples, vendor, non-.rs
      `SF:${join(root, 'tests/integration.rs')}`,
      'DA:1,1',
      'end_of_record',
      `SF:${join(root, 'target/debug/build/x/src/gen.rs')}`,
      'DA:1,1',
      'end_of_record',
      `SF:${join(root, 'benches/bench.rs')}`,
      'DA:1,1',
      'end_of_record',
      `SF:${join(root, 'examples/demo.rs')}`,
      'DA:1,1',
      'end_of_record',
      `SF:${join(root, 'vendor/dep/src/lib.rs')}`,
      'DA:1,1',
      'end_of_record',
      `SF:${join(root, 'src/README.md')}`,
      'DA:1,1',
      'end_of_record',
      // Windows absolute path against a POSIX root is outside root and skipped
      'SF:C:\\other\\proj\\src\\lib.rs',
      'DA:1,1',
      'end_of_record',
      // Duplicate SF record for src/lib.rs (relative path): must union all & covered
      'SF:src/lib.rs',
      'DA:1,4',
      'DA:5,0',
      'end_of_record',
      // Nested workspace crate with relative Windows backslash separators
      'SF:crates\\core\\src\\util.rs',
      'DA:7,2',
      'DA:8,0',
      'end_of_record',
      // Empty SF resets current file
      'SF:',
      'DA:1,1',
      'end_of_record',
      '',
    ].join('\n');
    writeFileSync(lcovPath, lcov);

    const files = await exportLinesFromLcovFile(lcovPath, root);
    assert.deepEqual([...files.keys()].sort(), ['crates/core/src/util.rs', 'src/lib.rs']);
    assert.deepEqual(sortedArray(files.get('src/lib.rs').all), [1, 2, 3, 4, 5, 99]);
    assert.deepEqual(sortedArray(files.get('src/lib.rs').covered), [1, 2, 3, 99]);
    assert.deepEqual(sortedArray(files.get('crates/core/src/util.rs').all), [7, 8]);
    assert.deepEqual(sortedArray(files.get('crates/core/src/util.rs').covered), [7]);
    assert.deepEqual(covered(files), {
      'crates/core/src/util.rs': '7',
      'src/lib.rs': '1-3,99',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LCOV stream handles Windows paths and CRLF line endings cross-platform', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cupel-cargo-lcov-win-'));
  try {
    const lcovPath = join(dir, 'win.lcov');
    const winRoot = 'C:\\work\\proj';
    const lcov = [
      'SF:C:\\work\\proj\\core\\src\\lib.rs',
      'DA:1,1',
      'DA:2,0',
      'end_of_record',
      'SF:C:/work/proj/core/src/lib.rs',
      'DA:2,3',
      'DA:3,0',
      'end_of_record',
      'SF:\\\\?\\C:\\work\\proj\\cli\\src\\main.rs',
      'DA:10,1',
      'end_of_record',
      'SF:D:\\other\\proj\\src\\lib.rs',
      'DA:1,1',
      'end_of_record',
      'SF:C:\\work\\elsewhere\\src\\lib.rs',
      'DA:1,1',
      'end_of_record',
      'SF:C:\\work\\proj\\.cargo\\registry\\src\\foo\\src\\lib.rs',
      'DA:1,1',
      'end_of_record',
    ].join('\r\n');
    writeFileSync(lcovPath, lcov);

    const files = await exportLinesFromLcovFile(lcovPath, winRoot);
    assert.deepEqual([...files.keys()].sort(), ['cli/src/main.rs', 'core/src/lib.rs']);
    assert.deepEqual(sortedArray(files.get('core/src/lib.rs').all), [1, 2, 3]);
    assert.deepEqual(sortedArray(files.get('core/src/lib.rs').covered), [1, 2]);
    assert.deepEqual(sortedArray(files.get('cli/src/main.rs').all), [10]);
    assert.deepEqual(sortedArray(files.get('cli/src/main.rs').covered), [10]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LCOV stream requireExists option skips stale nonexistent files while keeping real files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cupel-cargo-lcov-exists-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/real.rs'), 'pub fn a() -> i32 { 1 }\n');
    const lcovPath = join(root, 'exists.lcov');
    writeFileSync(lcovPath, [
      `SF:${join(root, 'src/real.rs')}`,
      'DA:1,1',
      'end_of_record',
      `SF:${join(root, 'src/deleted.rs')}`,
      'DA:1,1',
      'end_of_record',
    ].join('\n'));

    const withCheck = await exportLinesFromLcovFile(lcovPath, root, { requireExists: true });
    assert.deepEqual([...withCheck.keys()], ['src/real.rs']);

    const withoutCheck = await exportLinesFromLcovFile(lcovPath, root);
    assert.deepEqual([...withoutCheck.keys()].sort(), ['src/deleted.rs', 'src/real.rs']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LCOV exportLinesFromLcovFile matches JSON exportLinesFromFile for equivalent coverage data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cupel-cargo-lcov-parity-'));
  try {
    // 1. Parity against the checked-in cargo-llvm-export.json fixture
    const lcovFixturePath = join(dir, 'fixture.lcov');
    writeFileSync(lcovFixturePath, [
      `SF:${join(fixture, 'src/lib.rs')}`,
      'FN:1,choose',
      'FN:11,never',
      'FNDA:1,choose',
      'FNDA:0,never',
      'DA:1,1',
      'DA:2,1',
      'DA:3,1',
      'DA:4,0',
      'DA:5,0',
      'DA:6,0',
      'DA:7,0',
      'DA:8,0',
      'DA:9,1',
      'DA:11,0',
      'DA:12,0',
      'DA:13,0',
      'LF:12',
      'LH:4',
      'end_of_record',
    ].join('\n'));

    const fromJson = await exportLinesFromFile(sampleJsonPath, fixture);
    const fromLcov = await exportLinesFromLcovFile(lcovFixturePath, fixture, { requireExists: true });
    assert.deepEqual([...fromLcov.keys()], [...fromJson.keys()]);
    for (const [file, expected] of fromJson) {
      assert.deepEqual(sortedArray(fromLcov.get(file).all), sortedArray(expected.all));
      assert.deepEqual(sortedArray(fromLcov.get(file).covered), sortedArray(expected.covered));
    }
    assert.deepEqual(covered(fromLcov), covered(fromJson));
    assert.equal(lineSet(fromLcov.get('src/lib.rs').all), lineSet(fromJson.get('src/lib.rs').all));

    // 2. Multi-file parity including an unreached file
    const proj = join(dir, 'proj');
    mkdirSync(join(proj, 'src'), { recursive: true });
    writeFileSync(join(proj, 'src/a.rs'), 'pub fn f(x: i32) -> i32 {\n    if x > 0 {\n        x\n    } else {\n        0\n    }\n}\n');
    writeFileSync(join(proj, 'src/b.rs'), 'pub fn dead() -> i32 {\n    42\n}\n');
    const jsonPath = join(dir, 'multi.json');
    const lcovPath = join(dir, 'multi.lcov');
    writeFileSync(jsonPath, JSON.stringify({
      data: [{
        files: [
          {
            filename: join(proj, 'src/a.rs'),
            segments: [
              [1, 1, 1, true, true, false],
              [2, 1, 1, true, true, false],
              [3, 1, 1, true, true, false],
              [4, 1, 0, true, true, false],
              [5, 1, 0, true, true, false],
              [6, 1, 1, true, true, false],
              [7, 1, 1, true, true, false],
              [8, 1, 0, false, false, false],
            ],
          },
          {
            filename: join(proj, 'src/b.rs'),
            segments: [
              [1, 1, 0, true, true, false],
              [2, 1, 0, true, true, false],
              [3, 1, 0, true, true, false],
              [4, 1, 0, false, false, false],
            ],
          },
        ],
      }],
    }));
    writeFileSync(lcovPath, [
      `SF:${join(proj, 'src/a.rs')}`,
      'DA:1,1', 'DA:2,1', 'DA:3,1', 'DA:4,0', 'DA:5,0', 'DA:6,1', 'DA:7,1',
      'end_of_record',
      `SF:${join(proj, 'src/b.rs')}`,
      'DA:1,0', 'DA:2,0', 'DA:3,0',
      'end_of_record',
    ].join('\n'));

    const multiJson = await exportLinesFromFile(jsonPath, proj);
    const multiLcov = await exportLinesFromLcovFile(lcovPath, proj, { requireExists: true });
    assert.deepEqual([...multiLcov.keys()].sort(), [...multiJson.keys()].sort());
    for (const [file, expected] of multiJson) {
      assert.deepEqual(sortedArray(multiLcov.get(file).all), sortedArray(expected.all));
      assert.deepEqual(sortedArray(multiLcov.get(file).covered), sortedArray(expected.covered));
    }
    assert.deepEqual(covered(multiLcov), covered(multiJson));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LCOV stream handles 50,000 DA lines across 50 files quickly and within a 64MB Node heap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cupel-cargo-lcov-scale-'));
  try {
    const lcovPath = join(root, 'large.lcov');
    const fileCount = 50;
    const linesPerFile = 1000;
    const chunks = [];
    for (let f = 0; f < fileCount; f++) {
      chunks.push(`SF:${join(root, `crates/mod_${f}/src/lib.rs`)}`);
      chunks.push(`FN:1,fn_${f}`);
      chunks.push(`FNDA:1,fn_${f}`);
      for (let ln = 1; ln <= linesPerFile; ln++) {
        chunks.push(`DA:${ln},${ln % 2 === 0 ? ln : 0}`);
      }
      chunks.push(`LF:${linesPerFile}`);
      chunks.push(`LH:${linesPerFile / 2}`);
      chunks.push('end_of_record');
    }
    writeFileSync(lcovPath, chunks.join('\n') + '\n');

    const t0 = performance.now();
    const files = await exportLinesFromLcovFile(lcovPath, root);
    const elapsedMs = performance.now() - t0;

    assert.equal(files.size, fileCount);
    let totalAll = 0;
    let totalCovered = 0;
    for (const entry of files.values()) {
      totalAll += entry.all.size;
      totalCovered += entry.covered.size;
    }
    assert.equal(totalAll, fileCount * linesPerFile);
    assert.equal(totalCovered, (fileCount * linesPerFile) / 2);
    assert.ok(elapsedMs < 5000, `expected < 5000ms for 50k DA lines, got ${elapsedMs.toFixed(1)}ms`);

    // Verify bounded memory under a tight 64MB Node heap
    const moduleUrl = new URL('../src/collect/cargo/export-stream.mjs', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', `
      import { exportLinesFromLcovFile } from ${JSON.stringify(moduleUrl)};
      const t0 = performance.now();
      const files = await exportLinesFromLcovFile(${JSON.stringify(lcovPath)}, ${JSON.stringify(root)});
      const ms = performance.now() - t0;
      let all = 0, cov = 0;
      for (const e of files.values()) { all += e.all.size; cov += e.covered.size; }
      if (files.size !== 50 || all !== 50000 || cov !== 25000) process.exitCode = 1;
      console.log(JSON.stringify({ ms: Number(ms.toFixed(2)), heapUsedMB: Number((process.memoryUsage().heapUsed / 1048576).toFixed(2)) }));
    `], { encoding: 'utf8', timeout: 30000 });
    assert.equal(child.status, 0, child.stderr || child.error?.message);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cargoWorkers scales per-test worker concurrency from availableParallelism with floor 2', () => {
  assert.equal(cargoWorkers(), Math.max(2, Math.floor(availableParallelism() / 2)));
  assert.equal(cargoWorkers(1), 2);
  assert.equal(cargoWorkers(2), 2);
  assert.equal(cargoWorkers(3), 2);
  assert.equal(cargoWorkers(4), 2);
  assert.equal(cargoWorkers(5), 2);
  assert.equal(cargoWorkers(6), 3);
  assert.equal(cargoWorkers(7), 3);
  assert.equal(cargoWorkers(8), 4);
  assert.equal(cargoWorkers(12), 6);
  assert.equal(cargoWorkers(16), 8);
});
