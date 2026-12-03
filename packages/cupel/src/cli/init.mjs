// `cupel init`: scaffold a minimal, valid cupel.json for any single- or multi-language repository.
// Read-only unless `--write` is passed; never overwrites an existing cupel.json without `--force`.

import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { effectiveConfig } from '../engine/config.mjs';
import { anyWordMatches } from '../engine/match.mjs';
import { cmp } from '../engine/order.mjs';
import { validate as schemaValidate } from '../engine/schema.mjs';
import { EXIT_OK, usage } from './errors.mjs';
import { detectRunners, detectedConfig } from './runner-discovery.mjs';

const EXCLUDE_CANDIDATES = ['dist', 'build', 'coverage', 'out', '.next', '.nuxt'];
const SKIP_SCAN = new Set(['.git', '.cupel', '.scratch', 'node_modules', 'target', 'vendor', 'venv', '.venv', '__pycache__',
  'dist', 'build', 'coverage', 'out', 'test', 'tests', '__tests__', 'spec', 'fixtures', 'testdata', 'examples', 'docs', 'bench', 'plans']);

/** Scans shallow source paths (depth <= 3) for directories matching Cupel's critical-word vocabulary. */
function suggestCriticalDirs(root, pathWords) {
  const dirs = new Set();
  const visit = (dir, rel, depth) => {
    if (depth > 3) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP_SCAN.has(e.name) || !e.isDirectory()) continue;
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (anyWordMatches(pathWords, e.name)) {
        dirs.add(`${next}/**`);
      } else {
        visit(join(dir, e.name), next, depth + 1);
      }
    }
  };
  visit(root, '', 0);
  return [...dirs].sort(cmp).slice(0, 8);
}

/** Suggests safe `mutation.reuse.ignore` entries based on docs/markdown files present at root. */
function suggestReuseIgnore(root) {
  const ignore = [];
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return ignore; }
  if (entries.some((e) => e.isDirectory() && e.name === 'docs')) ignore.push('docs/**');
  if (entries.some((e) => e.isFile() && /\.md$/i.test(e.name))) ignore.push('**/*.md');
  return ignore;
}

/** Builds a valid, minimal config proposal for `root`. */
export function proposeConfig(root, configSchema) {
  const defaults = effectiveConfig({}, configSchema);
  const detectedRunners = detectRunners(root, {});
  const config = {};

  if (detectedRunners.length > 0) {
    const runners = {};
    for (const name of detectedRunners) {
      const cfg = detectedConfig(root, name);
      runners[name] = Object.keys(cfg).length ? cfg : {};
    }
    config.runners = runners;
  }

  const critical = suggestCriticalDirs(root, defaults.words.path);
  if (critical.length) config.tiers = { critical };

  const exclude = EXCLUDE_CANDIDATES.filter((dir) => existsSync(join(root, dir))).map((dir) => `${dir}/**`);
  if (exclude.length) config.scope = { exclude };

  const ignore = suggestReuseIgnore(root);
  if (ignore.length) config.mutation = { reuse: { ignore } };

  const errors = schemaValidate(configSchema, config);
  if (errors.length) throw new Error(`internal init config invalid: ${errors[0].path}: ${errors[0].message}`);
  return { detectedRunners, config };
}

export async function initCommand(ctx) {
  const root = ctx.root;
  const target = join(root, 'cupel.json');
  const exists = existsSync(target);
  const { detectedRunners, config } = proposeConfig(root, ctx.schemas.config);
  let wrote = false;
  if (ctx.o.write) {
    if (exists && !ctx.o.force) {
      throw usage(`${relative(ctx.cwd, target) || target} already exists; pass --force to overwrite`);
    }
    writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`);
    wrote = true;
  }
  if (ctx.o.json) {
    ctx.io.out(`${JSON.stringify({ root, path: target, exists, wrote, detectedRunners, config }, null, 2)}\n`);
    return EXIT_OK;
  }
  const relTarget = relative(ctx.cwd, target) || 'cupel.json';
  const runnerNote = detectedRunners.length ? detectedRunners.join(', ') : 'none detected (defaults to node:test)';
  if (wrote) {
    ctx.io.out(`wrote ${relTarget} (runners: ${runnerNote})\n`);
    ctx.io.out('Next: run `cupel doctor` to verify toolchains, then `cupel report`.\n');
    return EXIT_OK;
  }
  ctx.io.out(`# Proposed ${relTarget} (runners: ${runnerNote})\n`);
  ctx.io.out(`${JSON.stringify(config, null, 2)}\n`);
  ctx.io.out(`\nDry run (nothing written). Run \`cupel init --write\` to create ${relTarget}.\n`);
  return EXIT_OK;
}
