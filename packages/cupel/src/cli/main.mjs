import { assertionsCommand } from './assertions.mjs';
// The cupel command line (plans/ARCHITECTURE.md). Parses arguments with node:util parseArgs, reads or
// collects inputs, runs the pure engine and prints its report. No network, no dependencies.

import { parseArgs } from 'node:util';
import { readFileSync, existsSync, statSync, readdirSync, realpathSync, rmdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, relative, sep, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, SPEC_VERSION } from '../engine/index.mjs';
import { effectiveConfig } from '../engine/config.mjs';
import { validate as schemaValidate } from '../engine/schema.mjs';
import { cmp } from '../engine/order.mjs';
import { match } from '../conformance/match.mjs';
import { CliError, EXIT_OK, EXIT_FAILED, EXIT_USAGE, EXIT_ENV, usage, environment } from './errors.mjs';
import { loadSchemas, readJson, writeJson, projectRoot, loadConfig } from './context.mjs';
import { excludeOwnFolders, removeStale } from './own-folders.mjs';
import { checkRef, changedLines, realPath } from './git.mjs';
import { loadModule, requireCollector, collectTree, collectRef, mutate, confirm, lostSurvivors, mergeMutation } from './collect.mjs';
import { formatReport } from './human.mjs';
import { formatSarif } from './sarif.mjs';
import { formatAgent } from './agent.mjs';
import { junitToInput } from './junit.mjs';
import { CargoMutantsError, importCargoMutants } from '../mutate-cargo/import.mjs';
import { XmlError } from './xml.mjs';
import { bodySitesPytest } from './collect.mjs';
import { sourceMutants } from '../mutate/sites.mjs';
import { previousInput } from '../mutate/reuse.mjs';
import { TYPECHECK_MODES } from '../mutate/typecheck-filter.mjs';
import { inheritRunnerParts, splitRunnerInput, runnerParts, mergeRunners } from './merge-runners.mjs';
import { analyzePseudo } from '../analysis/pseudo.mjs';
import { nodeFlags } from './node-flags.mjs';
import { collectionCommands } from './collection-commands.mjs';
import { initCommand } from './init.mjs';
import { doctorCommand } from './doctor.mjs';
import { diffCommand } from './diff-check.mjs';

export const FIXTURES_DIR = fileURLToPath(new URL('../../../../spec/conformance/adapters/', import.meta.url));

const COMMON = {
  config: { type: 'string' },
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  help: { type: 'boolean', short: 'h' },
};
const S = { type: 'string' };
const B = { type: 'boolean' };

const COMMANDS = {
  pseudo: {
    usage: 'cupel pseudo [--input <file>] [--typecheck off|auto|oj|tsgo|tsc] [--json]',
    about: 'find functions run without an extreme-mutant kill',
    options: { input: S, typecheck: S },
  },
  assertions: {
    usage: 'cupel assertions [--input <file>] [--out <file>] [--json]',
    about: 'inspect assertion fingerprints (S10b spike)',
    options: { input: S, out: S },
  },
  report: {
    usage: 'cupel report [--root <dir>] [--input <file>] [--evidence] [--no-mutation] [--typecheck off|auto|oj|tsgo|tsc] [--reuse <file> | --no-reuse] [--no-cache] [--runs N] [--out <file>] [--format text|json|sarif|agent] [--agent] [--generated-at <text>]',
    about: 'score every test and give advice',
    options: { input: S, out: S, evidence: B, 'no-mutation': B, typecheck: S, runs: S, 'generated-at': S, reuse: S, 'no-reuse': B, 'no-cache': B, root: S, format: S, agent: B },
  },
  review: {
    usage: 'cupel review [--root <dir>] [--input FILE] [--config FILE] [--units ID_OR_FILE ...] [--limit N] [--assertions FILE] [--typecheck off|auto|oj|tsgo|tsc] [--no-cache] [--json]',
    about: 'pack test evidence for an agent to review before changing tests',
    options: { input: S, units: { type: 'string', multiple: true }, limit: S, assertions: S, out: S, runs: S, 'no-mutation': B, typecheck: S, 'generated-at': S, reuse: S, 'no-reuse': B, 'no-cache': B, root: S },
  },
  audit: {
    usage: 'cupel audit [--root <dir>] [--input FILE] [--config FILE] [--limit N] [--no-mutation] [--typecheck off|auto|oj|tsgo|tsc] [--no-cache] [--runs N] [--out FILE] [--format text|json|sarif|agent] [--agent] [--json]',
    about: 'answer six questions about the suite: wrong tests, tests that catch nothing, overlap, combining, coverage, speed (read-only)',
    options: { input: S, limit: S, out: S, runs: S, 'no-mutation': B, typecheck: S, 'generated-at': S, reuse: S, 'no-reuse': B, 'no-cache': B, root: S, format: S, agent: B },
  },
  diff: {
    usage: 'cupel diff [--root <dir>] [--base <ref> | --files <file>...] [--input <file>] [--runs N] [--no-mutation] [--typecheck off|auto|oj|tsgo|tsc] [--max-mutants N] [--reuse <file> | --no-reuse] [--no-cache] [--agent] [--json] [--quiet]',
    about: 'fast, explicitly scoped inner-loop check on changed lines (not a whole-suite guard)',
    options: { base: S, files: { type: 'string', multiple: true }, input: S, runs: S, 'no-mutation': B, typecheck: S, 'max-mutants': S, reuse: S, 'no-reuse': B, 'no-cache': B, root: S, agent: B },
  },
  check: {
    usage: 'cupel check [--root <dir>] <test ids or files...> [--base <ref> | --base-input <file>] [--input <file>] [--no-mutation] [--typecheck off|auto|oj|tsgo|tsc] [--reuse <file> | --no-reuse] [--no-cache] [--runs N] [--format text|json|sarif|agent] [--agent]',
    about: 'does a new or changed test add anything?',
    options: { input: S, 'head-input': S, 'base-input': S, base: S, out: S, 'no-mutation': B, typecheck: S, runs: S, 'generated-at': S, reuse: S, 'no-reuse': B, 'no-cache': B, root: S, format: S, agent: B },
    positionals: true,
  },
  guard: {
    usage: 'cupel guard [--root <dir>] (--base <ref> | --base-input <file> | --invariance <file>) [--head-input <file>] [--approvals <file>] [--allow-runtime-change] [--no-mutation] [--typecheck off|auto|oj|tsgo|tsc] [--changed <ref>] [--reuse <file> | --no-reuse] [--no-cache] [--out <file>] [--runs N] [--format text|json|sarif|agent] [--agent]',
    about: 'fail if coverage or critical mutation score falls, or evaluate dual-oracle test invariance',
    options: { base: S, 'base-input': S, 'head-input': S, invariance: S, approvals: S, 'allow-runtime-change': B, 'no-mutation': B, typecheck: S, runs: S, 'generated-at': S, reuse: S, 'no-reuse': B, 'no-cache': B, out: S, changed: S, root: S, format: S, agent: B },
  },
  plan: {
    usage: 'cupel plan [--root <dir>] [--changed <ref> | --changed-lines <file>] [--input <file>] [--runs N]',
    about: 'priority order for a run',
    options: { input: S, changed: S, 'changed-lines': S, out: S, runs: S, 'generated-at': S, root: S },
  },
  label: {
    usage: 'cupel label [--root <dir>] [--input <file>] [--runs N]',
    about: 'show and check tiers',
    options: { input: S, out: S, runs: S, 'generated-at': S, root: S },
  },
  import: {
    usage: 'cupel import <file...> [--format cupel|junit|cargo-mutants] [--out <file>] [--runtime-name <n>] [--runtime-version <v>]\n       cupel import <mutants.out> --format cargo-mutants --input <rust input> [--root DIR] [--listing <cargo mutants --list --json output>] [--out <file>]',
    about: 'convert JUnit XML or cargo-mutants results (or check a Cupel input) into an input',
    options: { format: S, out: S, 'runtime-name': S, 'runtime-version': S, input: S, root: S, listing: S },
    positionals: true,
  },
  clean: {
    usage: 'cupel clean --rust-sessions [--project] [--root DIR]',
    about: 'remove the persistent Rust build sessions in the per-user cache (--project: only this project\'s)',
    options: { 'rust-sessions': B, project: B, root: S },
  },
  init: {
    usage: 'cupel init [--root <dir>] [--write] [--force] [--json]',
    about: 'propose or write a minimal cupel.json for detected runners and critical paths',
    options: { root: S, write: B, force: B },
  },
  doctor: {
    usage: 'cupel doctor [--root <dir>] [--config <file>] [--check-updates] [--json]',
    about: 'check project config, runtimes and collectors without running tests',
    options: { root: S, 'check-updates': B },
  },
  validate: {
    usage: 'cupel validate <file>',
    about: 'check an input, report or config against the spec schemas',
    options: {},
    positionals: true,
  },
  conformance: {
    usage: 'cupel conformance --adapter "<command>" [--fixtures <dir>]',
    about: 'run an adapter on every fixture and match expected.json',
    options: { adapter: S, fixtures: S },
  },
  'collect-go': {
    usage: 'cupel collect-go --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE] [-- packages…]',
    about: 'collect Go test coverage as cupel-spec/1 input',
    options: { root: S, runs: S, tests: S, recheck: { type: 'string', multiple: true }, out: S },
    positionals: true,
  },
  'collect-dart': {
    usage: 'cupel collect-dart --root DIR [--runs N] [--tests GLOB] [--recheck UNIT…] [--out FILE]',
    about: 'collect Dart (dart test) or Flutter (flutter test) per-test coverage as cupel-spec/1 input',
    options: { root: S, runs: S, tests: S, recheck: { type: 'string', multiple: true }, out: S },
  },
  'collect-cargo': {
    usage: 'cupel collect-cargo --root DIR [--runs N] [--recheck UNIT…] [--out FILE] [-- cargo test args]',
    about: 'collect Rust cargo test coverage as cupel-spec/1 input',
    options: { root: S, runs: S, tests: S, recheck: { type: 'string', multiple: true }, out: S },
    positionals: true,
  },
  'collect-node': {
    usage: 'cupel collect-node [--root DIR] [--config FILE] [--out FILE] [--junit FILE] [--runs N] [--shard I/N | --tests FILE ...] [--quiet] [-- <node test flags>...]',
    about: 'run node:test once as the CI test step and collect complete input',
    options: { root: S, out: S, junit: S, runs: S, shard: S, tests: { type: 'string', multiple: true } },
  },
  'merge-inputs': {
    usage: 'cupel merge-inputs <shard.json...> --out FILE [--json]',
    about: 'merge disjoint complete collection shards',
    options: { out: S }, positionals: true,
  },
  mutate: {
    usage: 'cupel mutate --input FILE --out FILE [--base-input FILE] [--changed REF] [--root DIR] [--config FILE] [--typecheck off|auto|oj|tsgo|tsc] [--reuse FILE | --no-reuse] [--runner NAME] [--shard I/N] [--first-catch] [--cache-dir DIR]\n       cupel mutate --input FILE --runner NAME --prepare [--cache-dir DIR] [--json]\n       cupel mutate --input FILE --plan [--out FILE] [--changed REF] [--typecheck off|auto|oj|tsgo|tsc] [--reuse FILE] [--runner NAME] [--cores N] [--startup-seconds S] [--target-minutes M] [--max-shards N] [--json]',
    about: 'mutate a precollected input from the working tree; plan slices for CI and run one',
    options: { input: S, out: S, 'base-input': S, changed: S, root: S, typecheck: S, reuse: S, 'no-reuse': B, plan: B, shard: S, runner: S, 'first-catch': B, prepare: B, 'cache-dir': S,
      cores: S, 'startup-seconds': S, 'target-minutes': S, 'max-shards': S },
  },
  'merge-mutations': {
    usage: 'cupel merge-mutations --input FILE --out FILE <slice.json...>',
    about: 'join the results of mutate --shard slices (and whole runs of other runners) into one input',
    options: { input: S, out: S },
    positionals: true,
  },
  mcp: {
    usage: 'cupel mcp [--root <dir>]',
    about: 'start the local MCP server over stdio',
    options: { root: S },
  },
};

function help() {
  const width = Math.max(...Object.keys(COMMANDS).map((c) => c.length));
  return `cupel: know which tests protect you (${SPEC_VERSION})

Usage: cupel <command> [options]

Commands:
${Object.entries(COMMANDS).map(([c, d]) => `  ${c.padEnd(width)}  ${d.about}`).join('\n')}

Common options:
  --config <file>  config file (default: cupel.json at the git root)
  --json           print the engine report as JSON
  --out <file>     where to write the collected input (report: .cupel/input.json)
  --quiet, -q      no progress messages
  --help, -h       show help (also: cupel <command> --help)
  --version        show the version

Exit codes: 0 ok, 1 a guardrail or check failed, 2 usage or invalid input, 3 environment.
Core runtimes: JS/TS (node:test, Vitest, Jest), Python (pytest), Rust (Cargo), Go (go test), Ruby (Minitest), Dart & Flutter, Cloudflare workerd.
See docs/cli.md.
Cupel v${version()} · MIT · Vibernt (https://vibernt.ai/cupel)
`;
}

function version() {
  return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
}

function expandVariadicTests(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--tests') {
      out.push(tok);
      if (i + 1 < argv.length) out.push(argv[++i]);
      while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        out.push('--tests', argv[++i]);
      }
    } else if (tok.startsWith('--tests=')) {
      out.push(tok);
      while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        out.push('--tests', argv[++i]);
      }
    } else {
      out.push(tok);
    }
  }
  return out;
}

function parse(command, argv) {
  const spec = COMMANDS[command];
  const normalized = command === 'collect-node' ? expandVariadicTests(argv) : argv;
  try {
    return parseArgs({ args: normalized, options: { ...COMMON, ...spec.options }, allowPositionals: !!spec.positionals, strict: true });
  } catch (e) {
    throw usage(`${command}: ${e.message}\nusage: ${spec.usage}`);
  }
}

const STUB_INPUT = Object.freeze({
  spec: SPEC_VERSION, kind: 'input', runtime: { name: 'stub', version: '0' }, sources: {}, tests: [], coverage: { granularity: 'test' },
});

const SARIF_COMMANDS = new Set(['report', 'audit', 'check', 'guard']);

class Context {
  constructor(command, parsed, io) {
    this.command = command;
    this.o = parsed.values;
    this.positionals = parsed.positionals;
    this.io = io;
    this.cwd = io.cwd;
    this.env = io.env;
    this.schemas = loadSchemas();
    this.log = this.o.quiet ? () => {} : (msg) => io.err(`cupel: ${msg}\n`);
    this.args = {};
    this.skipped = [];
    this.runs(); // validates --runs up front, whatever the command reads
    if (this.o['no-reuse'] && this.o.reuse !== undefined) throw usage('use either --reuse or --no-reuse, not both');
    if (this.o.typecheck !== undefined && !TYPECHECK_MODES.includes(this.o.typecheck)) {
      throw usage(`--typecheck must be one of ${TYPECHECK_MODES.join(', ')}, got ${JSON.stringify(this.o.typecheck)}`);
    }
    if (SARIF_COMMANDS.has(command) && this.o.format !== undefined) {
      if (!['text', 'json', 'sarif', 'agent'].includes(this.o.format)) {
        throw usage(`--format must be text, json, sarif or agent, got ${JSON.stringify(this.o.format)}`);
      }
      if (this.o.json && this.o.format !== 'json') {
        throw usage('use either --json or --format, not both');
      }
      if (this.o.agent && this.o.format !== 'agent') {
        throw usage('use either --agent or --format, not both');
      }
    }
    if (this.o.agent && this.o.json) {
      throw usage('use either --agent or --json, not both');
    }
    if (this.o['generated-at'] !== undefined) this.args.generatedAt = this.o['generated-at'];
  }

  get root() {
    this._root ??= this.o.root ? resolve(this.cwd, this.o.root) : projectRoot(this.cwd);
    return this._root;
  }

  /** The raw config, loaded on first use so validate, import and conformance never need one. */
  get config() {
    this._config ??= loadConfig(this.root, this.cwd, this.o.config);
    return this._config;
  }

  path(p) {
    return resolve(this.cwd, p);
  }

  readInput(p) {
    return readJson(this.path(p), 'input');
  }

  runs() {
    const r = this.o.runs;
    if (r === undefined) return 2;
    if (!/^[1-9][0-9]*$/.test(r) || !Number.isSafeInteger(Number(r))) throw usage(`--runs needs a positive safe integer, got ${JSON.stringify(r)}`);
    return Number(r);
  }

  effective() {
    const cfg = effectiveConfig(this.config, this.schemas.config);
    if (this.o.typecheck !== undefined) {
      return { ...cfg, typecheck: this.o.typecheck, mutation: { ...cfg.mutation, typecheck: this.o.typecheck } };
    }
    return cfg;
  }

  engine(command, inputs, args = this.args) {
    return run(command, inputs, this.config, args, this.schemas);
  }

  /**
   * Before collecting, stops on an invalid config or invalid arguments, with the engine's own report
   * (exit 2). Unknown tests are not judged here: the stub input has none.
   */
  preflight(command, args = this.args) {
    const stubs = command === 'guard' || (command === 'check' && this.needsBase())
      ? { base: STUB_INPUT, head: STUB_INPUT } : { input: STUB_INPUT };
    const r = this.engine(command, stubs, args);
    if (r.exit === EXIT_USAGE && !r.report.diagnostics.some((d) => d.code === 'unknown-test' || d.code === 'unknown-unit')) return r;
    return null;
  }

  needsBase() {
    return this.o.base !== undefined || this.o['base-input'] !== undefined;
  }

  /**
   * K15: the earlier input whose still-valid fault results may be copied: `--reuse FILE`, else
   * `.cupel/input.json` when it exists and holds mutation; none with `--no-reuse`.
   */
  previous() {
    if (this._previous === undefined) {
      // guard, check and mutate judge a change: the in-tree .cupel/input.json could come from that
      // very change, so they reuse only a file named with --reuse (a trusted CI cache, say).
      const gating = ['guard', 'check', 'mutate'].includes(this.command);
      const off = !!this.o['no-reuse'] || (gating && this.o.reuse === undefined);
      try { this._previous = previousInput({ file: this.o.reuse === undefined ? undefined : this.path(this.o.reuse), off, root: this.root, log: this.log }); }
      catch (e) { throw usage(`--reuse: ${e.message}`); }
    }
    return this._previous;
  }

  /** Project root for `.cupel/cache.json` content-hash cache; null when disabled (--no-cache / --no-reuse / mutate / redirected --out without .cupel/). */
  cacheRoot() {
    if (this.o['no-cache'] || this.o['no-reuse'] || this.command === 'mutate') return null;
    if (this.o.out !== undefined && ['report', 'audit', 'review'].includes(this.command)) {
      const cupelDir = join(this.root, '.cupel');
      const outPath = this.path(this.o.out);
      const insideCupel = outPath === cupelDir || outPath.startsWith(`${cupelDir}${sep}`);
      if (!insideCupel && !existsSync(cupelDir)) return null;
    }
    return this.root;
  }

  /** Cupel's own files for this run (--reuse, --out): never part of a reuse basis. */
  ownFiles() {
    return [this.o.reuse, this.o.out].filter((p) => p !== undefined).map((p) => this.path(p));
  }

  async mutator() {
    if (this.o['no-mutation']) return null;
    const m = await loadModule('mutator', this.env);
    if (!m) throw environment('mutation not available; use --no-mutation only when intentionally collecting without it');
    return m;
  }

  emit(result, { input = null } = {}) {
    this.io.result?.(result);
    const fmt = this.o.agent ? 'agent' : (SARIF_COMMANDS.has(this.command) && this.o.format ? this.o.format : (this.o.json ? 'json' : 'text'));
    if (fmt === 'agent') this.io.out(formatAgent(this.command, result.report, { input }));
    else if (fmt === 'sarif') this.io.out(`${JSON.stringify(formatSarif(this.command, result.report, { version: version() }), null, 2)}\n`);
    else if (fmt === 'json') this.io.out(`${JSON.stringify(result.report, null, 2)}\n`);
    else this.io.out(formatReport(this.command, result.report, this.io.colour));
    return result.exit;
  }

  writeCollected(input, fallback, { silent = false } = {}) {
    const target = this.o.out !== undefined ? this.path(this.o.out) : fallback;
    if (!target) return;
    writeJson(target, input);
    if (!silent) this.log(`wrote ${relative(this.cwd, target) || target}`);
    const sidecar = join(dirname(target), 'skipped.json');
    writeJson(sidecar, { skipped: this.skipped });
    if (this.skipped.length && !silent) this.log(`${this.skipped.length} files skipped: see ${relative(this.cwd, sidecar) || sidecar}`);
  }
}

/** Collects the working tree with mutation per config. */
async function collectHead(ctx, { collector, mutator, cfg, changed }) {
  let input = await collectTree(collector, { root: ctx.root, cfg, runs: ctx.runs(), log: ctx.log, diagnostics: ctx.skipped });
  if (mutator) {
    const changedScope = cfg.mutation.changedLines ? changed ?? null : null;
    // Guard needs only whether each head fault was caught (G6), so its head stops at the first catch by default.
    const firstCatch = ctx.command === 'guard' && cfg.guard.firstCatch !== false;
    const m = await mutate(mutator, { previous: ctx.previous(), ownFiles: ctx.ownFiles(), cacheRoot: ctx.cacheRoot(), root: ctx.root, cfg, input, scope: { critical: cfg.mutation.critical, changed: changedScope, ...(firstCatch ? { firstCatch } : {}) }, log: ctx.log, collectorKind: collector.kind, diagnostics: ctx.skipped, environment: ctx.env });
    if (m) input = inheritRunnerParts(input, { ...input, mutation: m });
  }
  return input;
}

/** Collects a git ref in a temporary directory, with critical mutation per config. */
function collectBase(ctx, { mutator, cfg, ref }) {
  return collectRef({ root: ctx.root, ref, cfg, runs: ctx.runs(), log: ctx.log, env: ctx.env }, async (dir, input, refCollector) => {
    if (!mutator) return input;
    const m = await mutate(mutator, { previous: ctx.previous(), ownFiles: ctx.ownFiles(), cacheRoot: ctx.cacheRoot(), root: dir, cfg, input, scope: { critical: cfg.mutation.critical }, log: ctx.log, collectorKind: refCollector.kind, environment: ctx.env });
    return m ? inheritRunnerParts(input, { ...input, mutation: m }) : input;
  });
}

/** Base and head for check and guard, from files, a git ref and the working tree. */
async function baseAndHead(ctx, headOption) {
  const o = ctx.o;
  if (o.base !== undefined && o['base-input'] !== undefined) throw usage('use either --base or --base-input, not both');
  if (o.base !== undefined) checkRef(o.base, '--base');
  if (o.changed !== undefined) {
    if (o.base !== undefined) throw usage('--changed is for a saved base (--base-input); --base already gives the changed lines');
    if (o['head-input'] !== undefined || o[headOption] !== undefined) throw usage('--changed needs a head that Cupel collects; it has no effect with a saved head input');
    if (o['no-mutation']) throw usage('--changed chooses lines for mutation; it has no effect with --no-mutation');
    checkRef(o.changed, '--changed');
  }
  const headFile = o[headOption] ?? o['head-input'];
  const needCollector = headFile === undefined || o.base !== undefined;
  const cfg = ctx.effective();
  const collector = needCollector ? await requireCollector(ctx.env, ctx.root, cfg) : null;
  const mutator = needCollector ? await ctx.mutator() : null;
  let base = o['base-input'] !== undefined ? ctx.readInput(o['base-input']) : undefined;
  if (o.base !== undefined) base = await collectBase(ctx, { mutator, cfg, ref: o.base });
  let head;
  if (headFile !== undefined) head = ctx.readInput(headFile);
  else {
    // Changed lines come from --base, or from --changed when the base is a saved input (CI keeps main's input).
    const changedRef = o.base ?? o.changed;
    const changed = changedRef !== undefined && mutator && cfg.mutation.changedLines ? changedLines(ctx.root, changedRef) : null;
    head = await collectHead(ctx, { collector, mutator, cfg, changed });
    if (mutator && base && head.mutation) {
      const ids = lostSurvivors(base, head);
      const mutation = await confirm(mutator, { ownFiles: ctx.ownFiles(), root: ctx.root, cfg, input: head, mutation: head.mutation, ids, log: ctx.log, collectorKind: collector.kind });
      head = inheritRunnerParts(head, { ...head, mutation });
    }
    ctx.writeCollected(head, null);
  }
  return { base, head };
}

/** One input for report, plan and label: `--input`, or collected from the working tree. */
async function singleInput(ctx, { mutation }) {
  if (ctx.o.input !== undefined) return { input: ctx.readInput(ctx.o.input), collected: false };
  const cfg = ctx.effective();
  const collector = await requireCollector(ctx.env, ctx.root, cfg);
  const mutator = mutation ? await ctx.mutator() : null;
  const input = await collectHead(ctx, { collector, mutator, cfg, changed: null });
  return { input, collected: true, collector, mutator, cfg };
}

/** Replaces the shared-process coverage of re-checked units with their own-process coverage (K4). */
function mergeRecheck(first, second) {
  if (runnerParts(first) && runnerParts(second)) {
    const previous = runnerParts(first), refreshed = runnerParts(second);
    const parts = previous.map((part) => {
      const next = refreshed.find((item) => item.name === part.name);
      if (!next) throw environment(`recheck omitted runner ${part.name}`);
      return { name: part.name, input: mergeRecheck(part.input, next.input) };
    });
    const merged = mergeRunners(parts);
    return first.mutation ? inheritRunnerParts(merged, { ...merged, mutation: first.mutation }) : merged;
  }
  const ids = (x) => x.tests.map((t) => t.id).sort(cmp).join('\n');
  if (ids(first) !== ids(second)) throw environment('the suite changed between the two collection passes');
  const rechecked = [...(second.coverage.rechecked ?? [])].sort(cmp);
  const set = new Set(rechecked);
  const byTest = { ...(first.coverage.byTest ?? {}) };
  for (const t of second.tests) {
    if (!set.has(t.unit ?? t.id)) continue;
    if (second.coverage.byTest?.[t.id] !== undefined) byTest[t.id] = second.coverage.byTest[t.id];
    else delete byTest[t.id];
  }
  return inheritRunnerParts(first, { ...first, coverage: { ...first.coverage, byTest, rechecked } });
}

const commands = {
  ...collectionCommands,
  async pseudo(ctx) {
    const cfg = ctx.effective();
    const collected = ctx.o.input === undefined;
    const collector = await requireCollector(ctx.env, ctx.root, cfg);
    let input = collected ? await collectTree(collector, { root: ctx.root, cfg, runs: ctx.runs(), log: ctx.log, diagnostics: ctx.skipped }) : ctx.readInput(ctx.o.input);
    const errors = inputErrors(ctx, input);
    if (errors.length) throw usage(`pseudo input is invalid: ${errors[0].path}: ${errors[0].message}`);
    const parts = splitRunnerInput(input).filter(({ input: part }) => ['node', 'python'].includes(part.runtime.name));
    if (!parts.length) throw environment(`pseudo does not support runtimes in this input`);
    const mutator = await loadModule('mutator', ctx.env);
    if (!mutator) throw environment('mutation module not available');
    const results = [];
    for (const { name, input: part } of parts) {
      if (part.runtime.name === 'node' && typeof mutator.confirmSurvivors !== 'function') throw environment('mutation confirmation not available');
      const partCfg = name ? { ...cfg, runners: { [name]: cfg.runners?.[name] ?? {} } } : cfg;
      let mutation;
      if (!part.mutation) {
        mutation = await mutate(mutator, { previous: ctx.previous(), ownFiles: ctx.ownFiles(), root: ctx.root, cfg: partCfg, input: part, scope: { functions: true }, log: ctx.log, collectorKind: ['vitest', 'jest'].includes(name) ? name : collector.kind, diagnostics: ctx.skipped, environment: ctx.env });
      } else if (part.mutation.mutants.some((m) => m.operator !== 'body-replace')) {
        throw usage('pseudo --input needs function-scope body-replace mutation data');
      } else mutation = part.mutation;
      const survivors = mutation.mutants.filter((m) => m.status === 'survived').map((m) => m.id);
      mutation = await confirm(mutator, { ownFiles: ctx.ownFiles(), root: ctx.root, cfg: partCfg, input: part, mutation, ids: survivors, log: ctx.log, collectorKind: ['vitest', 'jest'].includes(name) ? name : collector.kind });
      const measured = { ...part, mutation };
      const sites = part.runtime.name === 'python' ? bodySitesPytest({ root: ctx.root, cfg: partCfg, input: measured }) :
      Object.keys(part.sources).filter((source) => /\.[cm]?[jt]sx?$/.test(source) && part.sources[source].unmeasured === undefined).sort(cmp)
        .flatMap((source) => {
          const found = sourceMutants(ctx.root, source, readFileSync(join(ctx.root, source), 'utf8'), undefined, true);
          if (found === null) throw environment(`body sites cannot parse ${source}: TypeScript is not resolvable`);
          return found;
        });
      const siteIds = new Set(sites.map((site) => site.id));
      const missing = mutation.mutants.find((mutant) => !siteIds.has(mutant.id));
      if (missing) throw environment(`body-replace site ${missing.id} is missing from the current source`);
      results.push(analyzePseudo(measured, sites));
    }
    const result = results.length === 1 ? results[0] : {
      functions: results.flatMap((r) => r.functions), pseudoTestedFunctions: results.flatMap((r) => r.pseudoTestedFunctions),
      testedFunctions: results.flatMap((r) => r.testedFunctions), units: results.flatMap((r) => r.units), pseudoTests: results.flatMap((r) => r.pseudoTests),
    };
    if (input.runtimes) result.skippedRunners = input.runtimes.filter((r) => !['node', 'python'].includes(r.name)).map((r) => r.runner);
    if (result.skippedRunners?.length) ctx.log(`pseudo skipped unsupported runners: ${result.skippedRunners.join(', ')}`);
    if (ctx.o.json) ctx.io.out(`${JSON.stringify(result, null, 2)}\n`);
    else {
      ctx.io.out(`Pseudo-tested functions (${result.pseudoTestedFunctions.length}):\n`);
      for (const fn of result.pseudoTestedFunctions) ctx.io.out(`  ${fn.source}:${fn.startLine} ${fn.name}\n`);
      ctx.io.out(`Pseudo-tests (${result.pseudoTests.length}):\n`);
      for (const unit of result.pseudoTests) ctx.io.out(`  ${unit.id}\n`);
    }
    return EXIT_OK;
  },
  assertions: assertionsCommand,
  async report(ctx) {
    // --evidence re-runs tests in the working tree; a saved --input has nothing to re-run against (issue 20).
    if (ctx.o.input !== undefined && ctx.o.evidence) throw usage('--evidence re-runs tests in the working tree and cannot be used with --input; run report without --input to collect and check evidence');
    const pre = ctx.o.input === undefined && ctx.preflight('report');
    if (pre) return ctx.emit(pre);
    const got = await singleInput(ctx, { mutation: true });
    let { input } = got;
    let result = ctx.engine('report', { input });
    const { collector, mutator, cfg } = got;
    if (got.collected && ctx.o.evidence && mutator && result.exit === EXIT_OK) {
      // Optional evidence pass: re-check units whose unique coverage is unverified.
      const candidates = result.report.units
        .filter((u) => u.hints.includes('no-unique-coverage-unverified'))
        .map((u) => u.id)
        .slice(0, cfg.mutation.maxMutants);
      if (candidates.length) {
        ctx.log(`re-checking ${candidates.length} unit(s) without unique coverage`);
        const again = await collectTree(collector, { root: ctx.root, cfg, runs: 1, recheck: candidates, log: ctx.log, diagnostics: ctx.skipped });
        input = mergeRecheck(input, again);
        if (cfg.mutation.targeted) {
          let m = await mutate(mutator, { previous: ctx.previous(), ownFiles: ctx.ownFiles(), cacheRoot: ctx.cacheRoot(), root: ctx.root, cfg, input, scope: { critical: false, targeted: candidates }, log: ctx.log, collectorKind: collector.kind, environment: ctx.env });
          if (m) {
            const survivors = m.mutants.filter((x) => x.status === 'survived').map((x) => x.id);
            m = await confirm(mutator, { ownFiles: ctx.ownFiles(), root: ctx.root, cfg, input, mutation: m, ids: survivors, log: ctx.log, collectorKind: collector.kind });
            input = inheritRunnerParts(input, { ...input, mutation: mergeMutation(input.mutation, m) });
          }
        }
        result = ctx.engine('report', { input });
      }
    }
    if (got.collected) ctx.writeCollected(input, join(ctx.root, '.cupel', 'input.json'));
    return ctx.emit(result, { input });
  },

  async review(ctx) {
    const args = { ...ctx.args };
    if (ctx.o.units !== undefined) args.units = ctx.o.units;
    if (ctx.o.limit !== undefined) args.limit = /^[0-9]+$/.test(ctx.o.limit) ? Number(ctx.o.limit) : ctx.o.limit;
    const pre = ctx.o.input === undefined && ctx.preflight('review', args);
    if (pre) return ctx.emit(pre);
    const { input, collected } = await singleInput(ctx, { mutation: true });
    const sidecarPath = ctx.o.assertions !== undefined ? ctx.path(ctx.o.assertions) :
      ctx.o.input !== undefined ? `${ctx.path(ctx.o.input)}.assertions.json` : null;
    const assertions = sidecarPath && existsSync(sidecarPath) ? readJson(sidecarPath, 'assertion sidecar') : undefined;
    if (ctx.o.assertions !== undefined && assertions === undefined) throw usage(`cannot read assertion sidecar ${sidecarPath}`);
    if (collected) ctx.writeCollected(input, join(ctx.root, '.cupel', 'input.json'));
    return ctx.emit(ctx.engine('review', { input, ...(assertions ? { assertions } : {}) }, args));
  },

  async audit(ctx) {
    const args = { ...ctx.args };
    if (ctx.o.limit !== undefined) args.limit = /^[0-9]+$/.test(ctx.o.limit) ? Number(ctx.o.limit) : ctx.o.limit;
    const pre = ctx.o.input === undefined && ctx.preflight('audit', args);
    if (pre) return ctx.emit(pre);
    const { input, collected } = await singleInput(ctx, { mutation: true });
    if (collected) ctx.writeCollected(input, join(ctx.root, '.cupel', 'input.json'));
    return ctx.emit(ctx.engine('audit', { input }, args), { input });
  },

  async label(ctx) {
    const pre = ctx.o.input === undefined && ctx.preflight('label');
    if (pre) return ctx.emit(pre);
    const { input, collected } = await singleInput(ctx, { mutation: false });
    if (collected) ctx.writeCollected(input, null);
    return ctx.emit(ctx.engine('label', { input }));
  },

  async plan(ctx) {
    const o = ctx.o;
    if (o.changed !== undefined && o['changed-lines'] !== undefined) throw usage('use either --changed or --changed-lines, not both');
    const args = { ...ctx.args };
    if (o.changed !== undefined) {
      checkRef(o.changed, '--changed');
      args.changed = changedLines(ctx.root, o.changed);
    }
    if (o['changed-lines'] !== undefined) args.changed = readJson(ctx.path(o['changed-lines']), 'changed lines');
    const pre = o.input === undefined && ctx.preflight('plan', args);
    if (pre) return ctx.emit(pre);
    const { input, collected } = await singleInput(ctx, { mutation: false });
    if (collected) ctx.writeCollected(input, null);
    return ctx.emit(ctx.engine('plan', { input }, args));
  },

  async check(ctx) {
    if (ctx.o.input !== undefined && ctx.o['head-input'] !== undefined) throw usage('use either --input or --head-input, not both');
    const collecting = (ctx.o.input ?? ctx.o['head-input']) === undefined || ctx.o.base !== undefined;
    const pre = collecting && !ctx.io.allTests && ctx.preflight('check', { ...ctx.args, tests: ctx.positionals });
    if (pre) return ctx.emit(pre);
    const { base, head } = await baseAndHead(ctx, 'input');
    const requested = ctx.io.allTests && ctx.positionals.length === 0
      ? [...new Set((head.tests ?? []).map((t) => t.unit ?? t.id))].sort(cmp)
      : ctx.positionals;
    const tests = expandTests(ctx, requested, head);
    const args = { ...ctx.args, tests };
    return ctx.emit(ctx.engine('check', base !== undefined ? { base, head } : { input: head }, args), { input: head });
  },

  async guard(ctx) {
    if (ctx.o.invariance !== undefined) {
      const { evaluateCandidatePatch, selectBestCandidate, formatDualOracleAgent } = await import('../engine/dual-oracle.mjs');
      const raw = readJson(ctx.path(ctx.o.invariance), 'invariance');
      const items = Array.isArray(raw?.candidates) ? raw.candidates : [raw];
      const evaluations = items.map((item, idx) =>
        evaluateCandidatePatch({
          candidateId: item?.candidateId ?? `cand-${idx + 1}`,
          baseOutcomes: item?.baseOutcomes ?? {},
          fixOutcomesList: item?.fixOutcomesList ?? [],
          diffText: item?.diffText ?? '',
          mutation: item?.mutation ?? null,
          lintOpts: item?.lintOpts ?? {},
        }),
      );
      const { selected, ranked } = selectBestCandidate(evaluations);
      const payload = { kind: 'guard-invariance', selected, ranked };
      ctx.io.result?.({ report: payload });
      if (ctx.o.agent || ctx.o.format === 'agent') {
        ctx.io.out(formatDualOracleAgent(selected));
      } else if (ctx.o.json || ctx.o.format === 'json') {
        ctx.io.out(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        ctx.io.out(formatDualOracleAgent(selected));
      }
      return selected?.pass ? EXIT_OK : EXIT_FAILED;
    }
    if (ctx.o.base === undefined && ctx.o['base-input'] === undefined) throw usage(`guard needs --base <ref>, --base-input <file>, or --invariance <file>\nusage: ${COMMANDS.guard.usage}`);
    const args = { ...ctx.args };
    if (ctx.o['allow-runtime-change']) args.allowRuntimeChange = true;
    if (ctx.io.approvals !== undefined) args.approvals = ctx.io.approvals;
    else if (ctx.o.approvals !== undefined) {
      // A list of { action, id, by }, or an object with that list as `approvals`.
      const a = readJson(ctx.path(ctx.o.approvals), 'approvals');
      args.approvals = a !== null && typeof a === 'object' && !Array.isArray(a) && Object.hasOwn(a, 'approvals') ? a.approvals : a;
    }
    const collecting = ctx.o['head-input'] === undefined || ctx.o.base !== undefined;
    const pre = collecting && ctx.preflight('guard', args);
    if (pre) return ctx.emit(pre);
    const { base, head } = await baseAndHead(ctx, 'head-input');
    return ctx.emit(ctx.engine('guard', { base, head }, args), { input: head });
  },

  async clean(ctx) {
    if (ctx.positionals.length || !ctx.o['rust-sessions']) throw usage(`clean needs --rust-sessions\nusage: ${COMMANDS.clean.usage}`);
    const { cleanSessions } = await import('../mutate-cargo/session.mjs');
    const r = cleanSessions({ env: ctx.env, project: ctx.o.project ? ctx.root : null });
    const mb = (r.bytes / 1048576).toFixed(1);
    ctx.io.out(`removed ${r.removed.length} Rust build session(s), ${mb} MB${r.busy.length ? `; ${r.busy.length} in use, left alone` : ''}\n`);
    return EXIT_OK;
  },
  init: initCommand,
  doctor: doctorCommand,
  diff: diffCommand,
  async validate(ctx) {
    if (ctx.positionals.length !== 1) throw usage(`validate needs exactly one file\nusage: ${COMMANDS.validate.usage}`);
    const file = ctx.positionals[0];
    let text;
    try {
      text = readFileSync(ctx.path(file), 'utf8');
    } catch (e) {
      throw usage(`cannot read ${file}: ${e.code ?? e.message}`);
    }
    const result = validateDocument(ctx, text);
    if (ctx.o.json) ctx.io.out(`${JSON.stringify({ file, ...result }, null, 2)}\n`);
    else if (result.valid) ctx.io.out(`${file}: valid ${result.kind}\n`);
    else {
      ctx.io.out(`${file}: invalid ${result.kind ?? 'document'}, ${result.errors.length} error(s)\n`);
      for (const e of result.errors) ctx.io.out(`  ${e.path || '/'}: ${e.code ? `${e.code}: ` : ''}${e.message}\n`);
    }
    return result.valid ? EXIT_OK : EXIT_FAILED;
  },

  async import(ctx) {
    const files = ctx.positionals;
    if (!files.length) throw usage(`import needs a file\nusage: ${COMMANDS.import.usage}`);
    const format = ctx.o.format ?? 'cupel';
    let doc;
    if (format === 'cupel') {
      if (files.length !== 1) throw usage('import --format cupel reads exactly one file');
      doc = readJson(ctx.path(files[0]), 'input');
    } else if (format === 'junit') {
      const docs = files.map((f) => {
        try {
          return { path: f, text: readFileSync(ctx.path(f), 'utf8') };
        } catch (e) {
          throw usage(`cannot read ${f}: ${e.code ?? e.message}`);
        }
      });
      try {
        doc = junitToInput(docs, { name: ctx.o['runtime-name'], version: ctx.o['runtime-version'] });
      } catch (e) {
        throw usage(`${e instanceof XmlError ? 'not well-formed XML: ' : ''}${e.message}`);
      }
    } else if (format === 'cargo-mutants') {
      if (files.length !== 1) throw usage('import --format cargo-mutants reads exactly one mutants.out directory');
      if (ctx.o.input === undefined) throw usage('import --format cargo-mutants needs --input, the Rust coverage input of the same commit');
      const base = readJson(ctx.path(ctx.o.input), 'input');
      const listing = ctx.o.listing !== undefined ? readJson(ctx.path(ctx.o.listing), 'listing') : undefined;
      const root = realpathSync(ctx.path(ctx.o.root ?? '.'));
      try {
        doc = { ...base, mutation: importCargoMutants({ root, input: base, outDir: ctx.path(files[0]), listing }).mutation };
      } catch (e) {
        if (e instanceof CargoMutantsError) throw usage(e.message);
        throw e;
      }
    } else {
      throw usage(`import: unknown --format ${JSON.stringify(format)} (cupel, junit or cargo-mutants)`);
    }
    const errors = inputErrors(ctx, doc);
    if (errors.length) {
      ctx.io.err(`cupel import: the ${format === 'junit' ? 'converted ' : ''}input is invalid\n`);
      for (const e of errors) ctx.io.err(`  ${e.path || '/'}: ${e.code ? `${e.code}: ` : ''}${e.message}\n`);
      return EXIT_USAGE;
    }
    if (ctx.o.out !== undefined) writeJson(ctx.path(ctx.o.out), doc);
    else ctx.io.out(`${JSON.stringify(doc, null, 2)}\n`);
    return EXIT_OK;
  },

  async conformance(ctx) {
    const adapter = ctx.o.adapter;
    if (!adapter) throw usage(`conformance needs --adapter "<command>"\nusage: ${COMMANDS.conformance.usage}`);
    const root = ctx.o.fixtures !== undefined ? ctx.path(ctx.o.fixtures) : FIXTURES_DIR;
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw environment(`conformance fixtures not found at ${root}; pass --fixtures <dir>`);
    }
    const dirs = readdirSync(root).filter((d) => existsSync(join(root, d, 'expected.json'))).sort(cmp);
    if (!dirs.length) throw environment(`no fixtures with expected.json in ${root}`);
    const results = [];
    for (const name of dirs) {
      const dir = join(root, name);
      const expected = readJson(join(dir, 'expected.json'), 'expected');
      const r = spawnSync(adapter, { cwd: dir, shell: true, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
      const mismatches = [];
      if (r.error || r.status !== 0) {
        const tail = (r.stderr ?? '').trim().split('\n').slice(-1)[0];
        mismatches.push(`adapter ${r.error ? `could not run: ${r.error.message}` : `exited ${r.status}`}${tail ? `: ${tail}` : ''}`);
      } else {
        let actual;
        try {
          actual = JSON.parse(r.stdout);
        } catch (e) {
          mismatches.push(`standard output is not JSON: ${e.message}`);
        }
        if (actual !== undefined) {
          for (const e of schemaValidate(ctx.schemas.input, actual)) mismatches.push(`schema ${e.path || '/'}: ${e.message}`);
          mismatches.push(...match(expected, actual));
        }
      }
      results.push({ fixture: name, pass: mismatches.length === 0, mismatches });
    }
    const pass = results.every((r) => r.pass);
    if (ctx.o.json) ctx.io.out(`${JSON.stringify({ adapter, pass, fixtures: results }, null, 2)}\n`);
    else {
      for (const r of results) {
        ctx.io.out(`${r.pass ? 'pass' : 'FAIL'}  ${r.fixture}\n`);
        for (const m of r.mismatches) ctx.io.out(`  ${m}\n`);
      }
      ctx.io.out(`${results.filter((r) => r.pass).length}/${results.length} fixtures pass\n`);
    }
    return pass ? EXIT_OK : EXIT_FAILED;
  },
};

/** A file argument expands to the unit ids of the tests in that file; anything else is an id. */
function expandTests(ctx, names, head) {
  const tests = Array.isArray(head?.tests) ? head.tests : [];
  const unitsByFile = new Map();
  for (const t of tests) {
    if (!t || typeof t.file !== 'string') continue;
    if (!unitsByFile.has(t.file)) unitsByFile.set(t.file, new Set());
    unitsByFile.get(t.file).add(t.unit ?? t.id);
  }
  const ids = new Set(tests.map((t) => t?.id));
  const out = [];
  for (const name of names) {
    let file = null;
    if (!ids.has(name) && unitsByFile.has(name)) file = name;
    else if (!ids.has(name)) {
      const abs = ctx.path(name);
      if (existsSync(abs) && statSync(abs).isFile()) {
        // Real paths on both sides: Windows can name one folder by its long and short (RUNNER~1) names.
        const rel = relative(realPath(ctx.root), realPath(abs)).split(sep).join('/');
        if (unitsByFile.has(rel)) file = rel;
      }
    }
    if (file !== null) out.push(...[...unitsByFile.get(file)].sort(cmp));
    else out.push(name);
  }
  return [...new Set(out)];
}

/** Schema and integrity errors of an input, from the engine (I1-I3). */
function inputErrors(ctx, doc) {
  const r = run('validate', { input: doc }, {}, {}, ctx.schemas);
  return r.report.diagnostics.filter((d) => d.severity === 'error').map(({ code, path, message }) => ({ code, path: path ?? '', message }));
}

function validateDocument(ctx, text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { kind: null, valid: false, errors: [{ path: '', message: `not valid JSON: ${e.message}` }] };
  }
  const isObject = doc !== null && typeof doc === 'object' && !Array.isArray(doc);
  const kind = isObject && doc.kind !== undefined ? doc.kind : 'config';
  let errors;
  if (kind === 'input') errors = inputErrors(ctx, doc);
  else if (kind === 'report') errors = schemaValidate(ctx.schemas.report, doc).map((e) => ({ path: e.path, message: e.message }));
  else if (kind === 'config') {
    // The engine's own config checks (schema, and tier words without tokens).
    const r = run('validate', { input: STUB_INPUT }, doc, {}, ctx.schemas);
    errors = r.report.diagnostics.filter((d) => d.code === 'invalid-config').map(({ code, path, message }) => ({ code, path: path ?? '', message }));
  } else {
    return { kind: null, valid: false, errors: [{ path: '/kind', message: `unknown kind ${JSON.stringify(kind)}: expected "input" or "report", or no kind for a config` }] };
  }
  return { kind, valid: errors.length === 0, errors };
}

/**
 * Runs the CLI. `io`: { cwd, env, out(text), err(text), colour }. Returns the exit code.
 */
/**
 * Runs one CLI command. Cupel never changes the assessed project's tests or
 * code; its working files live in `.cupel/` and in scratch directories that the
 * collectors remove. A `.scratch/` directory this command created and left empty
 * is removed afterwards, so nothing new is left in the project.
 */
export async function main(argv, io) {
  const roots = scratchRoots(argv, io);
  // Commands that may run tests or write inputs: tidy what an unfinished run left, and keep git from listing
  // Cupel's folders (issue 20).
  if (WORKING.has(argv[0]) && !argv.includes('--help') && !argv.includes('-h')) {
    const quiet = argv.includes('--quiet') || argv.includes('-q');
    for (const root of roots) {
      const stale = removeStale(root);
      if (stale.length && !quiet) io.err(`cupel: removed ${stale.length} temporary folder(s) an earlier run left in ${join(root, '.scratch')}\n`);
    }
    const top = projectRoot(io.cwd ?? process.cwd());
    const added = excludeOwnFolders(top);
    if (added.length && !quiet) io.err(`cupel: added ${added.join(' and ')} to this clone's .git/info/exclude, so git does not list Cupel's working folders (never committed)\n`);
  }
  const existed = new Set(roots.filter((root) => existsSync(join(root, '.scratch'))));
  try {
    return await runCommand(argv, io);
  } finally {
    for (const root of roots) if (!existed.has(root)) removeEmptyDirs(join(root, '.scratch'));
  }
}

// Commands that collect, mutate or write Cupel's own files; read-only ones (validate, import, conformance) never tidy.
const WORKING = new Set(['report', 'guard', 'check', 'diff', 'mutate', 'plan', 'audit', 'review', 'label', 'pseudo', 'assertions', 'mcp',
  'collect-node', 'collect-go', 'collect-cargo', 'collect-dart', 'merge-inputs', 'merge-mutations']);

function scratchRoots(argv, io) {
  const cwd = resolve(io.cwd ?? process.cwd());
  // Collection works at the project root (the git root unless --root), which may sit above the working directory.
  const roots = new Set([cwd, projectRoot(cwd)]);
  const at = argv.indexOf('--root');
  if (at >= 0 && argv[at + 1]) roots.add(resolve(io.cwd ?? process.cwd(), argv[at + 1]));
  for (const arg of argv) if (arg.startsWith('--root=')) roots.add(resolve(io.cwd ?? process.cwd(), arg.slice('--root='.length)));
  return [...roots];
}

/** Removes `dir` and its subdirectories when they hold no files; never removes a file. */
function removeEmptyDirs(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return true; }
  let empty = true;
  for (const e of entries) {
    if (e.isDirectory() && !e.isSymbolicLink()) { if (!removeEmptyDirs(join(dir, e.name))) empty = false; } else empty = false;
  }
  if (!empty) return false;
  try { rmdirSync(dir); return true; } catch { return false; }
}

async function runCommand(argv, io) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    io.out(help());
    return cmd ? EXIT_OK : EXIT_USAGE;
  }
  if (cmd === '--version' || cmd === '-v') {
    io.out(`${version()}\n`);
    return EXIT_OK;
  }
  if (!Object.hasOwn(COMMANDS, cmd)) {
    io.err(`cupel: unknown command "${cmd}" (see cupel --help)\n`);
    return EXIT_USAGE;
  }
  try {
    const divider = cmd === 'collect-node' ? rest.indexOf('--') : -1;
    const parsed = parse(cmd, divider < 0 ? rest : rest.slice(0, divider));
    if (cmd === 'collect-node') parsed.nodeArgs = divider < 0 ? [] : nodeFlags(rest.slice(divider + 1));
    if (parsed.values.help) {
      io.out(`usage: ${COMMANDS[cmd].usage}\n\n${COMMANDS[cmd].about}. See docs/${cmd === 'mcp' ? 'mcp' : 'cli'}.md.\n`);
      return EXIT_OK;
    }
    if (cmd === 'mcp') {
      if (parsed.positionals.length) throw usage('mcp takes no positional arguments');
      const { startServer } = await import('../mcp/server.mjs');
      return await startServer({ cwd: io.cwd, env: io.env, rootOption: parsed.values.root, err: io.err });
    }
    if (cmd === 'collect-go') {
      const o = parsed.values;
      if (!o.root) throw usage('collect-go needs --root DIR');
      if (o.runs !== undefined && (!/^[1-9][0-9]*$/.test(o.runs) || !Number.isSafeInteger(Number(o.runs)))) throw usage('--runs needs a positive safe integer');
      const { collectGo } = await import('../collect/go/index.mjs');
      const input = await collectGo({ root: resolve(io.cwd, o.root), runs: o.runs === undefined ? 2 : Number(o.runs), tests: o.tests, recheck: o.recheck ?? [], packages: parsed.positionals.length ? parsed.positionals : ['./...'], note: (message) => io.err(`cupel collect-go: ${message}\n`) });
      if (o.out) writeJson(resolve(io.cwd, o.out), input);
      else io.out(`${JSON.stringify(input, null, 2)}\n`);
      return EXIT_OK;
    }
    if (cmd === 'collect-dart') {
      const o = parsed.values;
      if (!o.root) throw usage('collect-dart needs --root DIR');
      if (parsed.positionals.length) throw usage('collect-dart takes no positional arguments');
      if (o.runs !== undefined && (!/^[1-9][0-9]*$/.test(o.runs) || !Number.isSafeInteger(Number(o.runs)))) throw usage('--runs needs a positive safe integer');
      const { collectDart, DartError } = await import('../collect/dart/index.mjs');
      let input;
      try {
        input = await collectDart({ root: resolve(io.cwd, o.root), runs: o.runs === undefined ? 2 : Number(o.runs), tests: o.tests, recheck: o.recheck ?? [], log: (message) => io.err(`cupel collect-dart: ${message}\n`) });
      } catch (error) {
        if (error instanceof DartError) throw environment(`collect-dart: ${error.message}`);
        throw error;
      }
      if (o.out) writeJson(resolve(io.cwd, o.out), input);
      else io.out(`${JSON.stringify(input, null, 2)}\n`);
      return EXIT_OK;
    }
    if (cmd === 'collect-cargo') {
      const o = parsed.values;
      if (!o.root) throw usage('collect-cargo needs --root DIR');
      if (o.runs !== undefined && (!/^[1-9][0-9]*$/.test(o.runs) || !Number.isSafeInteger(Number(o.runs)))) throw usage('--runs needs a positive safe integer');
      const { collectCargo } = await import('../collect/cargo/index.mjs');
      const input = await collectCargo({ root: resolve(io.cwd, o.root), runs: o.runs === undefined ? 2 : Number(o.runs), recheck: o.recheck ?? [], tests: o.tests, args: parsed.positionals });
      if (o.out) writeJson(resolve(io.cwd, o.out), input);
      else io.out(`${JSON.stringify(input, null, 2)}\n`);
      return EXIT_OK;
    }
    const ctx = new Context(cmd, parsed, io);
    ctx.nodeArgs = parsed.nodeArgs;
    return await commands[cmd](ctx);
  } catch (e) {
    if (e instanceof CliError) {
      io.err(`cupel ${cmd}: ${e.message}\n`);
      return e.exit;
    }
    io.err(`cupel ${cmd}: internal error: ${e?.stack ?? e}\n`);
    return EXIT_ENV;
  }
}
