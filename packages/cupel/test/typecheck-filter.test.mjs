import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TypecheckFilter,
  detectTypecheckers,
  isTypeScriptSource,
  resolveTypecheckMode,
  resolveTypechecker,
} from '../src/mutate/typecheck-filter.mjs';
import { mutateNode } from '../src/mutate/index.mjs';
import { collectNode } from '../src/collect/node/index.mjs';
import { main } from '../src/cli/main.mjs';
import { loadSchemas } from '../src/cli/context.mjs';
import { validate } from '../src/engine/schema.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const SKIP_POSIX = process.platform === 'win32' && 'POSIX mock executables';

function makeProject(files) {
  mkdirSync(join(REPO, '.scratch'), { recursive: true });
  const root = mkdtempSync(join(REPO, '.scratch/typecheck-filter-'));
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text, 'utf8');
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function makeMockBinDir(scripts) {
  mkdirSync(join(REPO, '.scratch'), { recursive: true });
  const dir = mkdtempSync(join(REPO, '.scratch/typecheck-bin-'));
  for (const [name, body] of Object.entries(scripts)) {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`, 'utf8');
    chmodSync(file, 0o755);
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function makeNodeMockBinDir(scripts) {
  mkdirSync(join(REPO, '.scratch'), { recursive: true });
  const dir = mkdtempSync(join(REPO, '.scratch/typecheck-bin-'));
  for (const [name, jsBody] of Object.entries(scripts)) {
    const file = join(dir, name);
    writeFileSync(file, `#!${process.execPath}\nimport fs from 'node:fs';\n${jsBody}\n`, 'utf8');
    chmodSync(file, 0o755);
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function runCli(args, cwd, env = process.env) {
  let out = '';
  let err = '';
  return main(args, {
    cwd,
    env: { ...env, NO_COLOR: '1' },
    colour: false,
    out: (s) => { out += s; },
    err: (s) => { err += s; },
  }).then((exit) => ({ exit, out, err }));
}

test('isTypeScriptSource and resolveTypecheckMode handle extensions and config precedence', () => {
  for (const p of ['src/a.ts', 'src/a.tsx', 'src/a.mts', 'src/a.cts', 'SRC/A.TS']) {
    assert.equal(isTypeScriptSource(p), true, p);
  }
  for (const p of ['src/a.js', 'src/a.mjs', 'src/a.cjs', 'src/a.jsx', 'src/a.py', 'README.md']) {
    assert.equal(isTypeScriptSource(p), false, p);
  }
  assert.equal(resolveTypecheckMode({}), 'off');
  assert.equal(resolveTypecheckMode({ typecheck: 'auto' }), 'auto');
  assert.equal(resolveTypecheckMode({ mutation: { typecheck: 'oj' } }), 'oj');
  assert.equal(resolveTypecheckMode({ typecheck: 'tsc', mutation: { typecheck: 'oj' } }), 'oj');
  assert.equal(resolveTypecheckMode({ typecheck: 'auto', mutation: { typecheck: 'off' } }), 'auto');
});

test('config.schema.json accepts top-level and mutation.typecheck modes and rejects unknown values', () => {
  const schema = loadSchemas().config;
  for (const mode of ['off', 'auto', 'oj', 'tsgo', 'tsc']) {
    assert.deepEqual(validate(schema, { typecheck: mode }), []);
    assert.deepEqual(validate(schema, { mutation: { typecheck: mode, typecheckTimeoutSeconds: 10 } }), []);
  }
  assert.ok(validate(schema, { typecheck: 'mypy' }).length > 0);
  assert.ok(validate(schema, { mutation: { typecheck: 'mypy' } }).length > 0);
  assert.ok(validate(schema, { mutation: { typecheckTimeoutSeconds: 0 } }).length > 0);
});

test('auto resolution prefers oj > tsgo > tsc and respects explicit modes and local node_modules/.bin', { skip: SKIP_POSIX }, (t) => {
  const p = makeProject({
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true, strict: true } }),
    'src/a.ts': 'export const add = (a: number, b: number): number => a + b;\n',
  });
  t.after(p.cleanup);

  const allBins = makeMockBinDir({
    oj: 'echo "oj 0.4.2"; exit 0',
    tsgo: 'echo "Version 7.0.0-dev"; exit 0',
    tsc: 'echo "Version 5.8.0"; exit 0',
  });
  t.after(allBins.cleanup);

  const envAll = { ...process.env, PATH: allBins.dir };
  const autoAll = resolveTypechecker({ root: p.root, mode: 'auto', env: envAll });
  assert.equal(autoAll.available, true);
  assert.equal(autoAll.checker.name, 'oj');
  assert.deepEqual(autoAll.checker.args, ['typecheck', '--noEmit']);

  const explicitTsgo = resolveTypechecker({ root: p.root, mode: 'tsgo', env: envAll });
  assert.equal(explicitTsgo.available, true);
  assert.equal(explicitTsgo.checker.name, 'tsgo');
  assert.deepEqual(explicitTsgo.checker.args, ['--noEmit']);

  const explicitTsc = resolveTypechecker({ root: p.root, mode: 'tsc', env: envAll });
  assert.equal(explicitTsc.available, true);
  assert.equal(explicitTsc.checker.name, 'tsc');
  assert.deepEqual(explicitTsc.checker.args, ['--noEmit', '--incremental', 'false']);

  // Without oj -> picks tsgo over tsc
  const tsgoAndTsc = makeMockBinDir({
    tsgo: 'echo "Version 7.0.0-dev"; exit 0',
    tsc: 'echo "Version 5.8.0"; exit 0',
  });
  t.after(tsgoAndTsc.cleanup);
  const autoTsgo = resolveTypechecker({ root: p.root, mode: 'auto', env: { ...process.env, PATH: tsgoAndTsc.dir } });
  assert.equal(autoTsgo.available, true);
  assert.equal(autoTsgo.checker.name, 'tsgo');

  // Local node_modules/.bin/tsc preferred over PATH tsc
  const localTsc = join(p.root, 'node_modules/.bin/tsc');
  mkdirSync(join(p.root, 'node_modules/.bin'), { recursive: true });
  writeFileSync(localTsc, '#!/bin/sh\necho "Version 5.9.1-local"\nexit 0\n', 'utf8');
  chmodSync(localTsc, 0o755);

  const onlyGlobalTsc = makeMockBinDir({ tsc: 'echo "Version 5.0.0-global"; exit 0' });
  t.after(onlyGlobalTsc.cleanup);
  const autoTsc = resolveTypechecker({ root: p.root, mode: 'auto', env: { ...process.env, PATH: onlyGlobalTsc.dir } });
  assert.equal(autoTsc.available, true);
  assert.equal(autoTsc.checker.name, 'tsc');
  assert.equal(autoTsc.checker.local, true);
  assert.match(autoTsc.checker.version, /5\.9\.1-local/);

  // Composite tsconfig omits --incremental false for tsc
  writeFileSync(join(p.root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { composite: true, noEmit: true } }));
  const compositeTsc = resolveTypechecker({ root: p.root, mode: 'tsc', env: { ...process.env, PATH: onlyGlobalTsc.dir } });
  assert.deepEqual(compositeTsc.checker.args, ['--noEmit']);
});

test('TypecheckFilter handles clean baseline, type-invalid vs type-valid mutants, shell safety, and dirty baseline', { skip: SKIP_POSIX }, async (t) => {
  const p = makeProject({
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true, strict: true } }),
    'src/math.ts': 'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
  });
  t.after(p.cleanup);

  // Mock oj that passes baseline, fails when file contains `return ""`, passes otherwise.
  const bins = makeNodeMockBinDir({
    oj: `
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('oj 0.5.0'); process.exit(0); }
      if (args[0] !== 'typecheck') { console.error('unexpected command'); process.exit(1); }
      const text = fs.readFileSync('src/math.ts', 'utf8');
      if (text.includes('return ""') || text.includes('BROKEN_TYPE')) {
        console.log("src/math.ts(2,3): error TS2322: Type 'string' is not assignable to type 'number'.");
        process.exit(2);
      }
      process.exit(0);
    `,
  });
  t.after(bins.cleanup);
  const env = { ...process.env, PATH: `${bins.dir}${delimiter}${process.env.PATH ?? ''}` };

  // 1. Clean baseline + type-invalid mutant pruned + type-valid mutant passes
  const logs = [];
  const filter = new TypecheckFilter({ root: p.root, mode: 'auto', env, log: (m) => logs.push(m) });
  t.after(() => filter.close());
  const prep = await filter.prepare();
  assert.equal(prep.enabled, true);
  assert.equal(prep.checker, 'oj');
  assert.equal(prep.baselinePassed, true);

  const invalid = await filter.checkMutant('src/math.ts', 'export function add(a: number, b: number): number {\n  return "";\n}\n');
  assert.equal(invalid.valid, false);
  assert.equal(invalid.status, 'compile_error');
  assert.equal(invalid.unviable, true);
  assert.match(invalid.diagnostic, /TS2322/);

  const valid = await filter.checkMutant('src/math.ts', 'export function add(a: number, b: number): number {\n  return a - b;\n}\n');
  assert.equal(valid.valid, true);
  assert.equal(valid.checker, 'oj');

  // Original working tree file was never touched
  assert.equal(readFileSync(join(p.root, 'src/math.ts'), 'utf8'), 'export function add(a: number, b: number): number {\n  return a + b;\n}\n');

  // Path traversal is safely ignored (never writes outside mirror)
  const escaped = await filter.checkMutant('../outside.ts', 'BROKEN_TYPE');
  assert.equal(escaped.valid, true);
  assert.equal(escaped.skipped, true);

  // 2. Dirty baseline disables pre-filter instead of falsely pruning mutants
  const dirty = makeProject({
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true, strict: true } }),
    'src/math.ts': 'export const bad: number = "BROKEN_TYPE";\n',
  });
  t.after(dirty.cleanup);
  const dirtyLogs = [];
  const dirtyFilter = new TypecheckFilter({ root: dirty.root, mode: 'oj', env, log: (m) => dirtyLogs.push(m) });
  t.after(() => dirtyFilter.close());
  const dirtyPrep = await dirtyFilter.prepare();
  assert.equal(dirtyPrep.enabled, false);
  assert.equal(dirtyPrep.baselinePassed, false);
  assert.ok(dirtyLogs.some((l) => /typecheck pre-filter disabled.*baseline oj failed/i.test(l)), dirtyLogs.join('\n'));
  const checkAfterDirty = await dirtyFilter.checkMutant('src/math.ts', 'export const bad: number = "";\n');
  assert.equal(checkAfterDirty.valid, true);
  assert.equal(checkAfterDirty.skipped, true);
});

test('TypecheckFilter fails open on checker timeout rather than pruning valid mutants', { skip: SKIP_POSIX }, async (t) => {
  const p = makeProject({
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true } }),
    'src/slow.ts': 'export const x: number = 1;\n',
  });
  t.after(p.cleanup);

  const bins = makeNodeMockBinDir({
    oj: `
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('oj 0.5.0'); process.exit(0); }
      const text = fs.readFileSync('src/slow.ts', 'utf8');
      if (text.includes('HANG_ME')) {
        setTimeout(() => process.exit(0), 10000);
      } else {
        process.exit(0);
      }
    `,
  });
  t.after(bins.cleanup);
  const env = { ...process.env, PATH: `${bins.dir}${delimiter}${process.env.PATH ?? ''}` };

  const logs = [];
  const filter = new TypecheckFilter({ root: p.root, mode: 'oj', timeoutMs: 250, env, log: (m) => logs.push(m) });
  t.after(() => filter.close());
  const prep = await filter.prepare();
  assert.equal(prep.enabled, true);

  const res = await filter.checkMutant('src/slow.ts', 'export const x: number = 2; // HANG_ME\n');
  assert.equal(res.valid, true);
  assert.equal(res.reason, 'timeout');
  assert.ok(logs.some((l) => /inconclusive.*timed out/i.test(l)));
});

test('mutateNode prunes type-invalid TS mutants with oj without inflating kills, and preserves default off behavior', { skip: SKIP_POSIX }, async (t) => {
  const p = makeProject({
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true, strict: true } }),
    'src/auth.ts': [
      'export function score(a: number, b: number): number {',
      '  return a + b;',
      '}',
      '',
    ].join('\n'),
    'tests/auth.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { score } from '../src/auth.ts';",
      "test('score adds positive numbers', () => {",
      '  assert.equal(score(2, 3), 5);',
      '});',
      '',
    ].join('\n'),
  });
  t.after(p.cleanup);

  // Mock oj: baseline passes; return-value mutant (return undefined) fails : number return type;
  // arith mutant (a - b) is type-valid and proceeds to node:test.
  const invocationsLog = join(p.root, '.scratch', 'oj-calls.txt');
  const bins = makeNodeMockBinDir({
    oj: `
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('oj 0.5.0'); process.exit(0); }
      const text = fs.readFileSync('src/auth.ts', 'utf8');
      fs.appendFileSync(${JSON.stringify(invocationsLog)}, args.join(' ') + '\\n');
      if (text.includes('return undefined')) {
        console.log("src/auth.ts(2,3): error TS2322: Type 'undefined' is not assignable to type 'number'.");
        process.exit(2);
      }
      process.exit(0);
    `,
  });
  t.after(bins.cleanup);
  const env = { ...process.env, PATH: `${bins.dir}${delimiter}${process.env.PATH ?? ''}` };

  const input = await collectNode({
    root: p.root,
    config: { runners: { node: { tests: 'tests/**/*.test.mjs' } } },
    runs: 1,
  });

  // 1. Default (`typecheck: off`): oj is NEVER called, all syntactically valid mutants run
  const metricsOff = {};
  const offResult = await mutateNode({
    root: p.root,
    config: { runners: { node: { tests: 'tests/**/*.test.mjs' } } },
    input,
    scope: { critical: true },
    metrics: metricsOff,
    env,
  });
  assert.equal(metricsOff.typecheckCalls, 0);
  assert.equal(metricsOff.typecheckInvalid, 0);
  assert.ok(offResult.mutants.some((m) => m.operator === 'return-value'), 'return-value runs when typecheck is off');

  // 2. Opt-in (`typecheck: auto` -> picks oj): type-invalid return-value mutant is pruned, NOT counted as killed
  const logs = [];
  const metricsOn = {};
  const onResult = await mutateNode({
    root: p.root,
    config: { typecheck: 'auto', runners: { node: { tests: 'tests/**/*.test.mjs' } } },
    input,
    scope: { critical: true },
    metrics: metricsOn,
    log: (m) => logs.push(m),
    env,
  });
  assert.equal(metricsOn.typecheckChecker, 'oj');
  assert.ok(metricsOn.typecheckCalls > 0);
  assert.ok(metricsOn.typecheckInvalid > 0, 'expected type-invalid return-value mutant to be pruned');
  assert.ok(onResult.mutants.length < offResult.mutants.length, 'pruned mutants are excluded from mutation.mutants');
  assert.equal(
    onResult.mutants.filter((m) => m.operator === 'return-value').length,
    0,
    'type-invalid return-value mutant must NOT appear as killed or error in mutation.mutants',
  );
  // Type-valid arith mutant (`a + b` -> `a - b`) still ran and was killed by the test
  assert.ok(
    onResult.mutants.some((m) => m.operator === 'arith' && m.status === 'killed'),
    'type-valid arith mutant should proceed to test runner and be killed',
  );
  assert.ok(logs.some((l) => /typecheck-invalid/.test(l)), logs.join('\n'));
});

test('cupel doctor reports TypeScript pre-filter accelerator status without failing doctor.ok', { skip: SKIP_POSIX }, async (t) => {
  const p = makeProject({
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true } }),
    'src/app.ts': 'export const ok = (x: number): boolean => x > 0;\n',
    'tests/app.test.mjs': "import { test } from 'node:test';\ntest('ok', () => {});\n",
    'cupel.json': JSON.stringify({ runners: { node: { tests: 'tests/**/*.test.mjs' } } }),
  });
  t.after(p.cleanup);

  // Case 1: oj present
  const withOj = makeMockBinDir({ oj: 'echo "oj 0.5.0"; exit 0' });
  t.after(withOj.cleanup);
  const resOj = await runCli(['doctor', '--root', p.root, '--json'], p.root, { ...process.env, PATH: withOj.dir });
  assert.equal(resOj.exit, 0, resOj.err);
  const docOj = JSON.parse(resOj.out);
  assert.equal(docOj.ok, true);
  const tcOj = docOj.checks.find((c) => c.id === 'ts-typecheck');
  assert.ok(tcOj);
  assert.equal(tcOj.status, 'ok');
  assert.match(tcOj.message, /oj typecheck detected/);

  // Case 2: only tsc present -> ok + brew install lovable-oj hint
  const withTsc = makeMockBinDir({ tsc: 'echo "Version 5.8.2"; exit 0' });
  t.after(withTsc.cleanup);
  const resTsc = await runCli(['doctor', '--root', p.root, '--json'], p.root, { ...process.env, PATH: withTsc.dir });
  assert.equal(resTsc.exit, 0, resTsc.err);
  const docTsc = JSON.parse(resTsc.out);
  assert.equal(docTsc.ok, true);
  const tcTsc = docTsc.checks.find((c) => c.id === 'ts-typecheck');
  assert.equal(tcTsc.status, 'ok');
  assert.match(tcTsc.message, /tsc fallback detected/);
  assert.match(tcTsc.remedy, /brew install lovable-oj/);

  // Case 3: no TS checker on PATH -> warn (never fails doctor.ok) + brew install lovable-oj hint
  const emptyBin = makeMockBinDir({});
  t.after(emptyBin.cleanup);
  const resNone = await runCli(['doctor', '--root', p.root, '--json'], p.root, { ...process.env, PATH: emptyBin.dir });
  assert.equal(resNone.exit, 0, resNone.err);
  const docNone = JSON.parse(resNone.out);
  assert.equal(docNone.ok, true);
  const tcNone = docNone.checks.find((c) => c.id === 'ts-typecheck');
  assert.equal(tcNone.status, 'warn');
  assert.match(tcNone.remedy, /brew install lovable-oj/);

  // Case 4: invalid --typecheck CLI value exits 2
  const badFlag = await runCli(['report', '--root', p.root, '--typecheck', 'bogus'], p.root);
  assert.equal(badFlag.exit, 2);
  assert.match(badFlag.err, /--typecheck must be one of/);
});

test('detectTypecheckers reports hasTsConfig=false when tsconfig.json is absent', (t) => {
  const p = makeProject({ 'src/a.mjs': 'export const x = 1;\n' });
  t.after(p.cleanup);
  const info = detectTypecheckers({ root: p.root, env: { PATH: '' } });
  assert.equal(info.hasTsConfig, false);
  assert.equal(info.preferred, null);
});

test('CLI --typecheck flag wires end-to-end and overrides cupel.json config with shell:false safety', { skip: SKIP_POSIX }, async (t) => {
  const p = makeProject({
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true, strict: true } }),
    'cupel.json': JSON.stringify({ typecheck: 'auto', runners: { node: { tests: 'tests/**/*.test.mjs' } } }),
    'src/calc.ts': 'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
    'tests/calc.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { add } from '../src/calc.ts';",
      "test('add sums two numbers', () => { assert.equal(add(1, 2), 3); });",
      '',
    ].join('\n'),
  });
  t.after(p.cleanup);

  const callMarker = join(p.root, '.scratch', 'cli-oj-called.txt');
  const bins = makeNodeMockBinDir({
    oj: `
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('oj 0.5.0'); process.exit(0); }
      fs.appendFileSync(${JSON.stringify(callMarker)}, 'called\\n');
      const text = fs.readFileSync('src/calc.ts', 'utf8');
      if (text.includes('return undefined')) {
        console.log("src/calc.ts(2,3): error TS2322: Type 'undefined' is not assignable to type 'number'.");
        process.exit(2);
      }
      process.exit(0);
    `,
  });
  t.after(bins.cleanup);
  const env = { ...process.env, PATH: `${bins.dir}${delimiter}${process.env.PATH ?? ''}` };

  // CLI `--typecheck off` overrides `"typecheck": "auto"` in cupel.json
  const offRun = await runCli(['diff', '--root', p.root, '--files', 'src/calc.ts', '--typecheck', 'off', '--no-cache', '--json'], p.root, env);
  assert.equal(offRun.exit, 0, offRun.err);
  const offJson = JSON.parse(offRun.out);
  assert.equal(offJson.mutation.killed, 2, 'without typecheck pre-filter both arith and return-value mutants run and are killed');

  // CLI `--typecheck auto` (via cupel.json) prunes return-value mutant without counting it as a kill
  const onRun = await runCli(['diff', '--root', p.root, '--files', 'src/calc.ts', '--typecheck', 'auto', '--no-cache', '--json'], p.root, env);
  assert.equal(onRun.exit, 0, onRun.err);
  const onJson = JSON.parse(onRun.out);
  assert.equal(onJson.mutation.killed, 1, 'only type-valid arith mutant runs and is killed; type-invalid return-value is pruned');
  assert.equal(onJson.mutation.total, 1);

  // Verify shell:false safety: shell metacharacters in a project directory name are never expanded
  const weirdParent = makeProject({});
  t.after(weirdParent.cleanup);
  const marker = join(weirdParent.root, 'pwned');
  const weirdDir = join(weirdParent.root, `proj-$(touch ${marker})`);
  mkdirSync(join(weirdDir, 'src'), { recursive: true });
  writeFileSync(join(weirdDir, 'tsconfig.json'), '{"compilerOptions":{"noEmit":true}}');
  writeFileSync(join(weirdDir, 'src/a.ts'), 'export const n: number = 1;\n');
  const filter = new TypecheckFilter({ root: weirdDir, mode: 'oj', env });
  t.after(() => filter.close());
  const prep = await filter.prepare();
  assert.equal(prep.enabled, false); // mock oj reads src/calc.ts which doesn't exist -> fails baseline cleanly
  assert.throws(() => readFileSync(marker), /ENOENT/, 'shell metacharacters must never be executed');
});

test('R2-11: lint-only TS6133/TS7027 diagnostics stay viable, relaxed flags fall back cleanly, and checker crashes fail open', { skip: SKIP_POSIX }, async (t) => {
  const p = makeProject({
    'tsconfig.json': JSON.stringify({
      compilerOptions: { noEmit: true, strict: true, noUnusedLocals: true, allowUnreachableCode: false },
    }),
    'src/strict.ts': 'export function f(x: number): number {\n  return x + 1;\n}\n',
  });
  t.after(p.cleanup);

  // Mock oj that rejects relaxed CLI flags (forcing baseline fallback to base args) and simulates:
  //  - LINT_ONLY -> emits TS6133 + TS7027 (must remain viable!)
  //  - MIXED_ERR -> emits TS6133 + TS2322 (must be pruned!)
  //  - CRASH_EXIT -> exits 101 (Rust panic, exit > 2 -> must fail open!)
  //  - CRASH_STDERR -> exits 1 with stderr crash and no TSxxxx diagnostic (must fail open!)
  const bins = makeNodeMockBinDir({
    oj: `
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('oj 0.5.0'); process.exit(0); }
      if (args.includes('--noUnusedLocals')) {
        console.error('error: unexpected argument --noUnusedLocals');
        process.exit(2);
      }
      const text = fs.readFileSync('src/strict.ts', 'utf8');
      if (text.includes('LINT_ONLY')) {
        console.log("src/strict.ts(1,19): error TS6133: 'x' is declared but its value is never read.");
        console.log("src/strict.ts(2,3): error TS7027: Unreachable code detected.");
        process.exit(2);
      }
      if (text.includes('MIXED_ERR')) {
        console.log("src/strict.ts(1,19): error TS6133: 'x' is declared but its value is never read.");
        console.log("src/strict.ts(2,3): error TS2322: Type 'string' is not assignable to type 'number'.");
        process.exit(2);
      }
      if (text.includes('CRASH_EXIT')) {
        console.error("thread 'main' panicked at tsrs/src/check.rs:42");
        process.exit(101);
      }
      if (text.includes('CRASH_STDERR')) {
        console.error('FATAL ERROR: heap out of memory');
        process.exit(1);
      }
      process.exit(0);
    `,
  });
  t.after(bins.cleanup);
  const env = { ...process.env, PATH: `${bins.dir}${delimiter}${process.env.PATH ?? ''}` };

  const logs = [];
  const filter = new TypecheckFilter({ root: p.root, mode: 'oj', env, log: (m) => logs.push(m) });
  t.after(() => filter.close());
  const prep = await filter.prepare();
  assert.equal(prep.enabled, true, 'fallback to base args succeeds when checker rejects relaxed flags');
  assert.deepEqual(filter.activeArgs, ['typecheck', '--noEmit']);

  // 1. Unused/unreachable lint-only errors remain viable (not pruned)
  const lintOnly = await filter.checkMutant('src/strict.ts', 'export function f(x: number): number { return 0; // LINT_ONLY\n}\n');
  assert.equal(lintOnly.valid, true);
  assert.equal(lintOnly.reason, 'lint-only-diagnostics');
  assert.equal(filter.pruned, 0);

  // 2. Mixed lint + real type error IS pruned
  const mixed = await filter.checkMutant('src/strict.ts', 'export function f(x: number): number { return ""; // MIXED_ERR\n}\n');
  assert.equal(mixed.valid, false);
  assert.equal(mixed.unviable, true);
  assert.match(mixed.diagnostic, /TS2322/);
  assert.equal(filter.pruned, 1);

  // 3. Checker crash with exit > 2 fails open
  const crashExit = await filter.checkMutant('src/strict.ts', 'export function f(x: number): number { return x; // CRASH_EXIT\n}\n');
  assert.equal(crashExit.valid, true);
  assert.equal(crashExit.skipped, true);
  assert.equal(crashExit.reason, 'checker-crash');
  assert.equal(filter.pruned, 1);

  // 4. Checker exit 1 with stderr crash & zero TS diagnostics fails open
  const crashStderr = await filter.checkMutant('src/strict.ts', 'export function f(x: number): number { return x; // CRASH_STDERR\n}\n');
  assert.equal(crashStderr.valid, true);
  assert.equal(crashStderr.skipped, true);
  assert.equal(crashStderr.reason, 'no-ts-diagnostic');
  assert.equal(filter.pruned, 1);
});

test('R2-12: symlink file and symlinked directory targets never allow writes outside scratch mirror', { skip: SKIP_POSIX }, async (t) => {
  const outside = makeProject({ 'secret.ts': 'export const secret: number = 42;\n' });
  t.after(outside.cleanup);

  const p = makeProject({
    'tsconfig.json': JSON.stringify({ compilerOptions: { noEmit: true } }),
    'src/ok.ts': 'export const ok: number = 1;\n',
  });
  t.after(p.cleanup);

  // Create both a direct file symlink and a directory symlink pointing outside the repo/scratch
  symlinkSync(join(outside.root, 'secret.ts'), join(p.root, 'src/link.ts'));
  symlinkSync(outside.root, join(p.root, 'src/linked-dir'));

  const bins = makeNodeMockBinDir({
    oj: `
      const args = process.argv.slice(2);
      if (args.includes('--version')) { console.log('oj 0.5.0'); process.exit(0); }
      process.exit(0);
    `,
  });
  t.after(bins.cleanup);
  const env = { ...process.env, PATH: `${bins.dir}${delimiter}${process.env.PATH ?? ''}` };

  const filter = new TypecheckFilter({ root: p.root, mode: 'oj', env });
  t.after(() => filter.close());
  const prep = await filter.prepare();
  assert.equal(prep.enabled, true);

  const directLink = await filter.checkMutant('src/link.ts', 'export const secret: number = 999;\n');
  assert.equal(directLink.valid, true);
  assert.equal(directLink.skipped, true);
  assert.equal(directLink.reason, 'symlink-target-refused');

  const dirLink = await filter.checkMutant('src/linked-dir/secret.ts', 'export const secret: number = 999;\n');
  assert.equal(dirLink.valid, true);
  assert.equal(dirLink.skipped, true);
  assert.equal(dirLink.reason, 'symlink-escape-refused');

  // External file outside .scratch must remain 100% untouched
  assert.equal(readFileSync(join(outside.root, 'secret.ts'), 'utf8'), 'export const secret: number = 42;\n');
});

