import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The installed package collects and fault-tests the Dart adapter fixture: its helper (dart/cupel_dart_helper.dart)
// ships in the tarball and compiles from there. Plain Dart only; the Flutter fixture runs in the source tests.
export function dartPackageSmoke({ root, scratch, bin, checked }) {
  // The Dart runner is POSIX-only and refuses on Windows (docs/dart.md).
  if (process.platform === 'win32') return { skipped: 'the Dart runner is POSIX-only' };
  const dart = process.env.CUPEL_DART || 'dart';
  const skip = (reason) => {
    if (process.env.CUPEL_REQUIRE_DART === '1') assert.fail(reason);
    return { skipped: reason };
  };
  const probe = spawnSync(dart, ['--suppress-analytics', '--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return skip('installed Dart smoke needs dart on PATH (or CUPEL_DART)');

  const project = join(scratch, 'installed-dart-project');
  const fixture = join(root, 'spec/conformance/adapters/dart');
  for (const entry of ['pubspec.yaml', 'pubspec.lock', 'lib', 'test']) cpSync(join(fixture, entry), join(project, entry), { recursive: true });
  // Cupel never runs pub get: the package cache must already hold package:test (the hosted CI warms it).
  const pub = spawnSync(dart, ['--suppress-analytics', 'pub', 'get', '--offline'], { cwd: project, encoding: 'utf8' });
  if (pub.status !== 0) return skip(`dart pub get --offline failed in the Dart smoke: ${pub.stderr.trim().split('\n').at(-1)}`);
  // The helper is written against analyzer 14 (the fixture's lock pins 14.7.0); an SDK that cannot use that lock fails
  // pub get above, and any other resolution skips here rather than failing on a toolchain Cupel does not support.
  const config = JSON.parse(readFileSync(join(project, '.dart_tool/package_config.json'), 'utf8'));
  const analyzer = config.packages.find((p) => p.name === 'analyzer')?.rootUri.match(/analyzer-(\d+)\./)?.[1];
  if (analyzer !== '14') return skip(`installed Dart smoke needs package:analyzer 14.x, found ${analyzer ?? 'none'}`);
  writeFileSync(join(project, 'cupel.json'), JSON.stringify({ tiers: { critical: ['lib/calc.dart'] },
    mutation: { maxMutants: 20, maxSeconds: 240 } }));

  const out = join(project, 'input.json');
  checked(bin, ['report', '--runs', '1', '--out', out, '--json'], { cwd: project, timeout: 300_000 });
  const input = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(input.runtime.name, 'dart');
  assert.equal(input.sources['lib/calc.dart'] !== undefined, true, Object.keys(input.sources).join(', '));
  const rows = input.mutation?.mutants ?? [];
  const status = (line, operator) => rows.filter((m) => m.line === line && m.operator === operator).map((m) => m.status);
  // The same answers as the source test (packages/cupel/test/collect-dart.test.mjs).
  assert.deepEqual(status(2, 'arith'), ['killed'], JSON.stringify(rows));
  assert.deepEqual(status(6, 'return-value'), ['survived']);
  assert.deepEqual(status(15, 'cmp-flip'), ['no-coverage']);
  return { runtime: input.runtime.version, mutants: rows.length, killed: rows.filter((m) => m.status === 'killed').length };
}
