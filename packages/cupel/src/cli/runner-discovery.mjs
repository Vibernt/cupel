// Find every configured-free test runner with tests in a repository.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { extractNodeTestGlobsFromPackageJson } from '../collect/node/index.mjs';

/**
 * Discovers workspace package directories in a monorepo (`package.json` `workspaces`,
 * plus conventional `apps/*` and `packages/*` subdirectories).
 */
export function workspaceDirs(root) {
  const dirs = [];
  const seen = new Set([root]);
  const addDir = (dir) => {
    if (seen.has(dir) || !existsSync(dir)) return;
    try {
      if (!statSync(dir).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(dir);
    dirs.push(dir);
  };

  const pkgFile = join(root, 'package.json');
  if (existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
      const raw = Array.isArray(pkg?.workspaces)
        ? pkg.workspaces
        : (Array.isArray(pkg?.workspaces?.packages) ? pkg.workspaces.packages : []);
      for (const pat of raw) {
        if (typeof pat !== 'string' || pat.startsWith('!')) continue;
        const clean = pat.replace(/^\.\//, '').replace(/\/+$/, '');
        if (clean.endsWith('/*')) {
          const base = join(root, clean.slice(0, -2));
          if (existsSync(base)) {
            for (const e of readdirSync(base, { withFileTypes: true })) {
              if (e.isDirectory() && !e.name.startsWith('.')) addDir(join(base, e.name));
            }
          }
        } else if (!clean.includes('*')) {
          addDir(join(root, clean));
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }

  for (const parent of ['apps', 'packages']) {
    const base = join(root, parent);
    if (!existsSync(base)) continue;
    try {
      for (const e of readdirSync(base, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        const sub = join(base, e.name);
        if (existsSync(join(sub, 'package.json')) || existsSync(join(sub, 'test')) || existsSync(join(sub, 'tests'))) {
          addDir(sub);
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  }

  return dirs;
}

function hasVitestInDir(dir) {
  const packageFile = join(dir, 'package.json');
  if (existsSync(packageFile)) {
    try {
      const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
      if (pkg.dependencies?.vitest || pkg.devDependencies?.vitest || pkg.optionalDependencies?.vitest) return true;
    } catch {
      // ignore
    }
  }
  try {
    return readdirSync(dir).some((name) => {
      if (/^vitest\.config\.[cm]?[jt]s$/.test(name)) return true;
      return /^vite\.config\.[cm]?[jt]s$/.test(name) && /\btest\s*:/.test(readFileSync(join(dir, name), 'utf8'));
    });
  } catch {
    return false;
  }
}

function hasJestInDir(dir) {
  const packageFile = join(dir, 'package.json');
  if (existsSync(packageFile)) {
    try {
      const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
      if (pkg.dependencies?.jest || pkg.devDependencies?.jest || pkg.optionalDependencies?.jest) return true;
    } catch {
      // ignore
    }
  }
  try {
    return readdirSync(dir).some((name) => /^jest\.config\.[cm]?[jt]s$/.test(name));
  } catch {
    return false;
  }
}

function jsTestFiles(root) {
  const found = [];
  const visit = (dir, rel = '') => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', 'vendor', 'target', 'venv', '.venv', 'env', 'site-packages'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path, name);
      if (entry.isFile() && /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) found.push({ path: name, text: readFileSync(path, 'utf8') });
    }
  };
  visit(root);
  return found;
}

export function detectedNodeFiles(root) {
  const vitest = isVitestProject(root, {});
  const jest = isJestProject(root, {});
  return jsTestFiles(root).filter(({ text }) => /\bnode:test\b/.test(text) ||
    (!vitest && !jest && !/\b(?:vitest|@playwright\/test|@jest\/globals|mocha)\b/.test(text))).map((file) => file.path);
}

function hasPytestTests(root) {
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', 'vendor', 'testdata', 'venv', 'env', 'site-packages'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && visit(path)) return true;
      if (entry.isFile() && /^(test_.*|.*_test)\.py$/.test(entry.name)) return true;
    }
    return false;
  };
  return visit(root);
}

function hasDartTests(dir) {
  return existsSync(dir) && hasFiles(dir, (name) => name.endsWith('_test.dart'));
}

function hasRubyTests(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() && hasRubyTests(path)) return true;
    if (entry.isFile() && /_test\.rb$/.test(entry.name)) return true;
  }
  return false;
}

export function isVitestProject(root, cfg) {
  if (cfg.runners?.vitest) return true;
  if (hasVitestInDir(root)) return true;
  return workspaceDirs(root).some((dir) => hasVitestInDir(dir));
}

export function isJestProject(root, cfg) {
  if (cfg.runners?.jest) return true;
  if (hasJestInDir(root)) return true;
  return workspaceDirs(root).some((dir) => hasJestInDir(dir));
}

export function detectRunners(root, cfg) {
  const names = [];
  const vitest = isVitestProject(root, cfg);
  const jest = isJestProject(root, cfg);
  const javascript = jsTestFiles(root);
  if (vitest && javascript.some(({ text }) => !/\bnode:test\b/.test(text) && !/@playwright\/test/.test(text))) names.push('vitest');
  if (jest && javascript.some(({ text }) => !/\bnode:test\b/.test(text) && !/@playwright\/test/.test(text))) names.push('jest');
  if (javascript.some(({ text }) => /\bnode:test\b/.test(text) || (!vitest && !jest && !/\b(?:vitest|@playwright\/test|@jest\/globals|mocha)\b/.test(text)))) names.push('node');
  if (hasPytestTests(root)) names.push('pytest');
  if (existsSync(join(root, 'go.mod')) && hasGoTests(root)) names.push('go');
  if (existsSync(join(root, 'pubspec.yaml')) && hasDartTests(join(root, 'test'))) names.push('dart');
  if (existsSync(join(root, 'Gemfile')) && existsSync(join(root, 'test')) && hasRubyTests(join(root, 'test'))) names.push('minitest');
  if (existsSync(join(root, 'Cargo.toml')) || existsSync(join(root, 'src-tauri', 'Cargo.toml'))) {
    if (hasRustTests(root)) names.push('cargo');
  }
  return names;
}

export function detectedConfig(root, name) {
  if (name === 'node') {
    const pkgGlobs = extractNodeTestGlobsFromPackageJson(root);
    if (pkgGlobs.length === 1) return { tests: pkgGlobs[0] };
    const file = detectedNodeFiles(root)[0];
    const extension = file?.match(/\.(test|spec)\.([cm]?[jt]sx?)$/);
    return extension ? { tests: `**/*.${extension[1]}.${extension[2]}` } : {};
  }
  if (name === 'cargo' && !existsSync(join(root, 'Cargo.toml'))) return { project: 'src-tauri' };
  return {};
}

function hasFiles(dir, test, skip = new Set(['node_modules', 'vendor', 'target', 'venv', '.venv', '.git', '.scratch'])) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() && hasFiles(path, test, skip)) return true;
    if (entry.isFile() && test(entry.name, path)) return true;
  }
  return false;
}

const hasGoTests = (root) => hasFiles(root, (name) => name.endsWith('_test.go'));
const hasRustTests = (root) => hasFiles(root, (name, path) => name.endsWith('.rs') && /#\[(?:[\w:]+::)?test\]/.test(readFileSync(path, 'utf8')));

