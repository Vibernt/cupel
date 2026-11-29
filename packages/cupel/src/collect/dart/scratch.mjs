// A scratch copy of a Dart or Flutter package, where instrumentation and faults are written (never the project).
// Timestamps are kept so `dart test` sees the package config as current and does not run `pub get`.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// Build output, caches and version control. Platform folders are copied: tests may read them (wger reads its
// AndroidManifest.xml).
const SKIP_TOP = new Set(['build', '.git', '.scratch', '.cupel', 'node_modules', 'coverage']);
const SKIP_TOOL = new Set(['build', 'flutter_build', 'test', 'chrome-device', 'dartpad']);

export function makeScratch(root, { flutter = false } = {}) {
  const base = join(root, '.scratch');
  mkdirSync(base, { recursive: true });
  // The real path: test runners report real file URLs (macOS's /var is /private/var).
  const dir = realpathSync(mkdtempSync(join(base, 'cupel-dart-')));
  // Entry by entry: a recursive copy of root would contain its own .scratch destination.
  try {
  for (const name of readdirSync(root)) {
    if (SKIP_TOP.has(name)) continue;
    cpSync(join(root, name), join(dir, name), {
      recursive: true, preserveTimestamps: true, dereference: false,
      filter: (src) => {
        const parts = relative(root, src).split(sep);
        return !(parts[0] === '.dart_tool' && parts.length === 2 && SKIP_TOOL.has(parts[1]));
      },
    });
  }
  } catch (error) { rmSync(dir, { recursive: true, force: true }); throw error; }
  return dir;
}

export function removeScratch(dir) {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

/** Files under `dir` (project-relative, `/`), skipping hidden and build folders. */
export function walk(root, dir) {
  const out = [];
  const visit = (abs) => {
    for (const name of readdirSync(abs)) {
      if (name.startsWith('.') || name === 'build') continue;
      const p = join(abs, name);
      const st = statSync(p);
      if (st.isDirectory()) visit(p);
      else out.push(relative(root, p).split(sep).join('/'));
    }
  };
  if (existsSync(join(root, dir))) visit(join(root, dir));
  return out.sort();
}
