// The Dart or Flutter toolchain a project runs on, and Cupel's Dart helper (plans/DART.md).
//
// A package whose pubspec depends on `flutter: sdk: flutter` runs `flutter test`; any other runs `dart test`.
// `CUPEL_DART` / `CUPEL_FLUTTER` name the executables (default: `dart` / `flutter` on PATH). The helper parses with
// the real Dart parser, `package:analyzer`, from the project's own package config (plain Dart packages get it through
// `test_core`) or the Flutter SDK's own tools; Cupel never runs `pub get` and never downloads.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HELPER = fileURLToPath(new URL('../../../dart/cupel_dart_helper.dart', import.meta.url));
/** The analyzer major the helper is written against; others are refused rather than misread. */
export const ANALYZER_MAJOR = 14;

export class DartError extends Error {
  constructor(message) { super(message); this.name = 'DartError'; }
}
export const refuse = (message) => { throw new DartError(message); };

export function pubspec(root) {
  const file = join(root, 'pubspec.yaml');
  if (!existsSync(file)) refuse(`no pubspec.yaml in ${root}`);
  const text = readFileSync(file, 'utf8');
  const name = /^name:\s*['"]?([A-Za-z_][A-Za-z0-9_]*)/m.exec(text)?.[1] ?? refuse('pubspec.yaml has no package name');
  // `flutter:\n    sdk: flutter` under dependencies or dev_dependencies.
  const flutter = /^\s+flutter:\s*\n\s+sdk:\s*flutter\b/m.test(text);
  return { name, flutter, text };
}

function run(exe, args, options = {}) {
  const r = spawnSync(exe, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...options });
  if (r.error) refuse(`${exe} could not start: ${r.error.message}`);
  return r;
}

/** The toolchain for `root`: executables, exact versions, and the runtime identity inputs record (G1, K15). */
export function toolchain(root, env = process.env, platform = process.platform) {
  // POSIX-only in this release: on Windows `flutter` is a .bat that runs only through cmd.exe, whose quoting breaks
  // the test-name patterns fault runs pass, so faults would read as survived. Refused rather than misreported.
  if (platform === 'win32') refuse('the Dart and Flutter runner is POSIX-only in this release (Linux and macOS); it refuses on Windows');
  const { name, flutter } = pubspec(root);
  if (flutter) {
    const exe = env.CUPEL_FLUTTER || 'flutter';
    const r = run(exe, ['--suppress-analytics', '--no-version-check', '--version', '--machine'], { env });
    let info;
    try { info = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); }
    catch { refuse(`${exe} --version --machine gave no version: ${(r.stderr || r.stdout).trim().split('\n')[0]}`); }
    const dart = join(info.flutterRoot, 'bin', 'cache', 'dart-sdk', 'bin', process.platform === 'win32' ? 'dart.exe' : 'dart');
    if (!existsSync(dart)) refuse(`the Flutter SDK at ${info.flutterRoot} has no Dart SDK in bin/cache`);
    const dartVersion = String(info.dartSdkVersion).split(' ')[0];
    return { flutter: true, pkg: name, exe, dart, dartVersion, flutterVersion: info.frameworkVersion, flutterRoot: info.flutterRoot,
      runtime: { name: 'dart', version: `${dartVersion}+flutter.${info.frameworkVersion}` } };
  }
  const exe = env.CUPEL_DART || 'dart';
  const r = run(exe, ['--version'], { env });
  const dartVersion = /Dart SDK version: (\S+)/.exec(`${r.stdout}${r.stderr}`)?.[1] ?? refuse(`${exe} --version gave no version`);
  return { flutter: false, pkg: name, exe, dart: exe, dartVersion, runtime: { name: 'dart', version: dartVersion } };
}

function analyzerIn(configPath) {
  if (!existsSync(configPath)) return null;
  let config;
  try { config = JSON.parse(readFileSync(configPath, 'utf8')); } catch { return null; }
  const entry = config.packages?.find((p) => p.name === 'analyzer');
  if (!entry) return null;
  const base = new URL(entry.rootUri.endsWith('/') ? entry.rootUri : `${entry.rootUri}/`, new URL(`file://${configPath}`));
  const spec = join(fileURLToPath(base), 'pubspec.yaml');
  const version = existsSync(spec) ? /^version:\s*(\S+)/m.exec(readFileSync(spec, 'utf8'))?.[1] : null;
  return version ? { configPath, version } : null;
}

/** The package config the helper runs with: one that resolves analyzer ANALYZER_MAJOR.x. */
export function helperPackages(root, tc) {
  const candidates = [join(root, '.dart_tool', 'package_config.json')];
  if (tc.flutterRoot) candidates.push(join(tc.flutterRoot, 'packages', 'flutter_tools', '.dart_tool', 'package_config.json'));
  const seen = [];
  for (const path of candidates) {
    const found = analyzerIn(path);
    if (!found) continue;
    seen.push(found.version);
    if (Number(found.version.split('.')[0]) === ANALYZER_MAJOR) return found.configPath;
  }
  refuse(`Cupel's Dart helper needs package:analyzer ${ANALYZER_MAJOR}.x from the project's .dart_tool/package_config.json` +
    `${tc.flutterRoot ? ' or the Flutter SDK\'s flutter_tools' : ''}; ${seen.length ? `found ${seen.join(', ')}` : 'none resolves analyzer (run `dart pub get` first)'}`);
}

/**
 * Runs the helper on a request; returns its response. The helper is compiled once per helper text and analyzer
 * config into a kernel snapshot under the OS temp folder, so later calls skip the front end.
 */
export function runHelper(tc, packages, request, { timeoutMs = 600_000 } = {}) {
  if (request.root && request.languageVersion === undefined) request = { ...request, languageVersion: languageVersion(request.root, tc.pkg) };
  const dir = mkdtempSync(join(tmpdir(), 'cupel-dart-helper-'));
  try {
    const req = join(dir, 'request.json');
    const res = join(dir, 'response.json');
    writeFileSync(req, JSON.stringify(request));
    const snapshot = helperSnapshot(tc, packages);
    const args = snapshot ? [`--packages=${packages}`, snapshot, req, res] : [`--packages=${packages}`, HELPER, req, res];
    const r = spawnSync(tc.dart, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20 });
    if (r.error) refuse(`Cupel's Dart helper could not run: ${r.error.message}`);
    if (r.status !== 0 || !existsSync(res)) refuse(`Cupel's Dart helper failed (exit ${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(0, 3).join(' ')}`);
    return JSON.parse(readFileSync(res, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The package's language version from its package config ("3.10"), or null. */
export function languageVersion(root, pkg) {
  try {
    const config = JSON.parse(readFileSync(join(root, '.dart_tool', 'package_config.json'), 'utf8'));
    const own = config.packages?.find((p) => p.name === pkg);
    return /^\d+\.\d+$/.test(own?.languageVersion ?? '') ? own.languageVersion : null;
  } catch { return null; }
}

function helperSnapshot(tc, packages) {
  const key = createHash('sha256').update(readFileSync(HELPER)).update(readFileSync(packages)).update(tc.dartVersion).digest('hex').slice(0, 16);
  const dir = join(tmpdir(), 'cupel-dart-helper-snapshots');
  const path = join(dir, `helper-${key}.dill`);
  if (existsSync(path)) return path;
  mkdirSync(dir, { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  const r = spawnSync(tc.dart, ['compile', 'kernel', `--packages=${packages}`, '-o', partial, HELPER], { encoding: 'utf8', timeout: 300_000 });
  if (r.status !== 0 || !existsSync(partial)) { rmSync(partial, { force: true }); return null; }
  try { writeFileSync(path, readFileSync(partial)); } finally { rmSync(partial, { force: true }); }
  return path;
}
