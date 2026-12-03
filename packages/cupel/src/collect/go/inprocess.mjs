import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { execute } from './process.mjs';
import { lineSet, mapBlock } from './coverage.mjs';
import { scanGo } from './lex.mjs';

const META_MAGIC = [0x00, 0x63, 0x76, 0x6d];
const COUNTER_MAGIC = [0x00, 0x63, 0x77, 0x6d];
const CTR_RAW = 1;
const CTR_ULEB128 = 2;
const FRAME_SENTINEL = 0xffffffff;
const BEGIN_MARKER = '__CUPEL_INPROC_BEGIN__';
const END_MARKER = '__CUPEL_INPROC_END__';
const DONE_MARKER = '__CUPEL_INPROC_DONE__';

export function supportsInProcess(version, env = process.env) {
  if (env?.CUPEL_GO_INPROCESS === '0') return false;
  const m = /^(\d+)\.(\d+)/.exec(String(version ?? ''));
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 1 || (major === 1 && minor >= 20);
}

function isTestingTSignature(tokens, openParen) {
  let depth = 1;
  let close = openParen + 1;
  while (close < tokens.length && depth > 0) {
    if (tokens[close].value === '(') depth++;
    else if (tokens[close].value === ')') depth--;
    if (depth > 0) close++;
  }
  if (depth !== 0 || tokens[close + 1]?.value !== '{') return false;
  const params = tokens.slice(openParen + 1, close);
  if (params.some((t) => t.value === ',')) return false;
  if (params.length === 4) {
    return params[0].value === '*' && params[2].value === '.' && params[3].value === 'T';
  }
  if (params.length === 5) {
    return params[1].value === '*' && params[3].value === '.' && params[4].value === 'T';
  }
  return false;
}

function scanTestGroup(dir, files) {
  const tests = [];
  const seen = new Set();
  for (const file of files) {
    const source = readFileSync(join(dir, file), 'utf8');
    const tokens = scanGo(source).tokens;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      const value = tokens[i].value;
      if (value === '{') { depth++; continue; }
      if (value === '}') { depth--; continue; }
      if (depth !== 0 || value !== 'func') continue;
      const name = tokens[i + 1]?.value;
      if (!name || tokens[i + 2]?.value !== '(') continue;
      if (name === 'TestMain') return { hasTestMain: true, tests: [] };
      if (/^Test[A-Z0-9_]/.test(name) && isTestingTSignature(tokens, i + 2) && !seen.has(name)) {
        seen.add(name);
        tests.push(name);
      }
    }
  }
  return { hasTestMain: false, tests };
}

export function extractPackageTests(pkg) {
  if (pkg.CgoFiles?.length || pkg.CFiles?.length || pkg.CXXFiles?.length || pkg.MFiles?.length || pkg.SFiles?.length || pkg.SwigFiles?.length || pkg.SwigCXXFiles?.length) {
    return { ok: false, reason: 'cgo' };
  }
  if (!pkg.Name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(pkg.Name)) {
    return { ok: false, reason: 'invalid-package-name' };
  }
  const internal = scanTestGroup(pkg.Dir, pkg.TestGoFiles ?? []);
  if (internal.hasTestMain) return { ok: false, reason: 'TestMain' };
  const external = scanTestGroup(pkg.Dir, pkg.XTestGoFiles ?? []);
  if (external.hasTestMain) return { ok: false, reason: 'TestMain' };
  return { ok: true, internalTests: internal.tests, externalTests: external.tests };
}

function hasMagic(buf, offset, magic) {
  if (offset < 0 || offset + 4 > buf.length) return false;
  return buf[offset] === magic[0] && buf[offset + 1] === magic[1] && buf[offset + 2] === magic[2] && buf[offset + 3] === magic[3];
}

function readUleb128(buf, state) {
  let value = 0;
  let shift = 0;
  while (true) {
    if (state.off >= buf.length) return null;
    const b = buf[state.off++];
    value += (b & 0x7f) * (2 ** shift);
    if ((b & 0x80) === 0) return value;
    shift += 7;
    if (shift > 49) return null;
  }
}

function readStringTable(buf, state) {
  const count = readUleb128(buf, state);
  if (count === null) return null;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const len = readUleb128(buf, state);
    if (len === null || state.off + len > buf.length) return null;
    out[i] = buf.subarray(state.off, state.off + len).toString('utf8');
    state.off += len;
  }
  return out;
}

export function decodeCovMeta(buf, packages, root, cache) {
  if (!Buffer.isBuffer(buf) || buf.length < 56) return null;
  if (!hasMagic(buf, 0, META_MAGIC)) return null;
  if (buf.readUInt32LE(4) !== 1) return null;
  const totalLen = Number(buf.readBigUInt64LE(8));
  const entries = Number(buf.readBigUInt64LE(16));
  if (totalLen > buf.length || 56 + entries * 16 > buf.length) return null;
  const pkgs = new Array(entries);
  const pkgPaths = new Set();
  const sources = new Map();
  for (let p = 0; p < entries; p++) {
    const off = Number(buf.readBigUInt64LE(56 + p * 8));
    const len = Number(buf.readBigUInt64LE(56 + entries * 8 + p * 8));
    if (off + len > buf.length || len < 44) return null;
    const blob = buf.subarray(off, off + len);
    const pkgPathIdx = blob.readUInt32LE(8);
    const numFuncs = blob.readUInt32LE(40);
    if (44 + 4 * numFuncs > blob.length) return null;
    const st = { off: 44 + 4 * numFuncs };
    const strs = readStringTable(blob, st);
    if (!strs || pkgPathIdx >= strs.length) return null;
    pkgPaths.add(strs[pkgPathIdx]);
    const funcs = new Array(numFuncs);
    for (let f = 0; f < numFuncs; f++) {
      const foff = blob.readUInt32LE(44 + 4 * f);
      if (foff >= blob.length) return null;
      const fst = { off: foff };
      const numUnits = readUleb128(blob, fst);
      const fnameIdx = readUleb128(blob, fst);
      const fileIdx = readUleb128(blob, fst);
      if (numUnits === null || fnameIdx === null || fileIdx === null || fileIdx >= strs.length) return null;
      const srcFile = strs[fileIdx];
      const units = new Array(numUnits);
      for (let u = 0; u < numUnits; u++) {
        const stLine = readUleb128(blob, fst);
        const stCol = readUleb128(blob, fst);
        const enLine = readUleb128(blob, fst);
        const enCol = readUleb128(blob, fst);
        const nxStmts = readUleb128(blob, fst);
        if (stLine === null || stCol === null || enLine === null || enCol === null || nxStmts === null) return null;
        const mapping = mapBlock(srcFile, stLine, stCol, enLine, enCol, packages, root, cache);
        units[u] = mapping;
        if (mapping) {
          let all = sources.get(mapping.rel);
          if (!all) { all = new Set(); sources.set(mapping.rel, all); }
          for (const n of mapping.touched) all.add(n);
        }
      }
      funcs[f] = units;
    }
    pkgs[p] = funcs;
  }
  return { pkgs, pkgPaths, sources };
}

export function decodeCovCounters(buf, meta) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) return null;
  if (!hasMagic(buf, 0, COUNTER_MAGIC)) return null;
  if (buf.readUInt32LE(4) !== 1) return null;
  const flavor = buf[24];
  if (flavor !== CTR_RAW && flavor !== CTR_ULEB128) return null;
  const bigEndian = buf[25] !== 0;
  const footerStart = buf.length - 16;
  if (!hasMagic(buf, footerStart, COUNTER_MAGIC)) return null;
  const numSegments = buf.readUInt32LE(footerStart + 8);
  if (numSegments < 1) return null;

  const pkgs = Array.isArray(meta) ? meta : meta?.pkgs;
  if (!pkgs) return null;
  const byFile = new Map();
  const st = { off: 32 };
  const readU32 = () => {
    if (flavor === CTR_ULEB128) return readUleb128(buf, st);
    if (st.off + 4 > buf.length) return null;
    const val = bigEndian ? buf.readUInt32BE(st.off) : buf.readUInt32LE(st.off);
    st.off += 4;
    return val;
  };

  for (let seg = 0; seg < numSegments; seg++) {
    if (st.off + 16 > footerStart) return null;
    const fcnEntries = Number(buf.readBigUInt64LE(st.off));
    const strTabLen = buf.readUInt32LE(st.off + 8);
    const argsLen = buf.readUInt32LE(st.off + 12);
    st.off += 16 + strTabLen + argsLen;
    if (st.off % 4 !== 0) st.off += 4 - (st.off % 4);
    if (st.off > footerStart) return null;

    for (let i = 0; i < fcnEntries; i++) {
      const nc = readU32();
      const pkid = readU32();
      const fnid = readU32();
      if (nc === null || pkid === null || fnid === null) return null;
      const units = pkgs[pkid]?.[fnid];
      for (let u = 0; u < nc; u++) {
        const count = readU32();
        if (count === null) return null;
        if (count > 0) {
          const unit = units?.[u];
          if (unit) {
            let lines = byFile.get(unit.rel);
            if (!lines) { lines = new Set(); byFile.set(unit.rel, lines); }
            for (const n of unit.touched) lines.add(n);
          }
        }
      }
    }
    if (seg + 1 < numSegments) st.off += 16;
  }

  return Object.fromEntries(
    [...byFile]
      .filter(([, set]) => set.size > 0)
      .sort(([a], [b]) => (a > b) - (a < b))
      .map(([p, set]) => [p, lineSet(set)]),
  );
}

export function parseFramedBinary(buf, expectedCount) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  const frames = [];
  let off = 0;
  for (let i = 0; i < expectedCount; i++) {
    if (off + 4 > buf.length) return null;
    const len = buf.readUInt32LE(off);
    off += 4;
    if (len === FRAME_SENTINEL || off + len > buf.length) return null;
    frames.push(buf.subarray(off, off + len));
    off += len;
  }
  if (off + 4 !== buf.length) return null;
  if (buf.readUInt32LE(off) !== FRAME_SENTINEL) return null;
  return frames;
}

export function generateDriverSource(pkgName, testNames) {
  const entries = testNames.map((name) => `\t${JSON.stringify(name)}: ${name},`).join('\n');
  return `package ${pkgName}

import (
\t_cupel_bytes "bytes"
\t_cupel_binary "encoding/binary"
\t_cupel_flag "flag"
\t_cupel_fmt "fmt"
\t_cupel_os "os"
\t_cupel_regexp "regexp"
\t_cupel_cov "runtime/coverage"
\t_cupel_strings "strings"
\t_cupel_testing "testing"
)

var _cupelTests = map[string]func(*_cupel_testing.T){
${entries}
}

func _cupelWriteFrame(f *_cupel_os.File, b []byte) error {
\tvar hdr [4]byte
\t_cupel_binary.LittleEndian.PutUint32(hdr[:], uint32(len(b)))
\tif _, err := f.Write(hdr[:]); err != nil {
\t\treturn err
\t}
\tif len(b) > 0 {
\t\tif _, err := f.Write(b); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil
}

func TestMain(m *_cupel_testing.M) {
\toutPath := _cupel_os.Getenv("CUPEL_INPROC_OUT")
\tif outPath == "" {
\t\t_cupel_os.Exit(m.Run())
\t}
\twantedRaw := _cupel_os.Getenv("CUPEL_INPROC_TESTS")
\t_ = _cupel_os.Unsetenv("CUPEL_INPROC_OUT")
\t_ = _cupel_os.Unsetenv("CUPEL_INPROC_TESTS")

\torigStdout := _cupel_os.Stdout
\torigDir, _ := _cupel_os.Getwd()

\t_ = m.Run()
\t_ = _cupel_flag.Set("test.run", "")

\tf, err := _cupel_os.Create(outPath)
\tif err != nil {
\t\t_cupel_os.Exit(2)
\t}

\tvar buf _cupel_bytes.Buffer
\tif err := _cupel_cov.WriteMeta(&buf); err != nil {
\t\t_ = f.Close()
\t\t_cupel_os.Exit(2)
\t}
\tif err := _cupelWriteFrame(f, buf.Bytes()); err != nil {
\t\t_ = f.Close()
\t\t_cupel_os.Exit(2)
\t}

\tbuf.Reset()
\tif err := _cupel_cov.WriteCounters(&buf); err != nil {
\t\t_ = f.Close()
\t\t_cupel_os.Exit(2)
\t}
\tif err := _cupelWriteFrame(f, buf.Bytes()); err != nil {
\t\t_ = f.Close()
\t\t_cupel_os.Exit(2)
\t}

\tvar names []string
\tif wantedRaw != "" {
\t\tnames = _cupel_strings.Split(wantedRaw, ",")
\t}
\tfor idx, name := range names {
\t\tfn, ok := _cupelTests[name]
\t\tif !ok {
\t\t\t_ = f.Close()
\t\t\t_cupel_os.Exit(2)
\t\t}
\t\tif origDir != "" {
\t\t\t_ = _cupel_os.Chdir(origDir)
\t\t}
\t\t_cupel_os.Stdout = origStdout
\t\tif err := _cupel_cov.ClearCounters(); err != nil {
\t\t\t_ = f.Close()
\t\t\t_cupel_os.Exit(2)
\t\t}
\t\t_, _ = _cupel_fmt.Fprintf(origStdout, "\\n${BEGIN_MARKER} %d %s\\n", idx, name)
\t\t_ = _cupel_testing.RunTests(_cupel_regexp.MatchString, []_cupel_testing.InternalTest{{Name: name, F: fn}})
\t\t_cupel_os.Stdout = origStdout
\t\t_, _ = _cupel_fmt.Fprintf(origStdout, "\\n${END_MARKER} %d\\n", idx)

\t\tbuf.Reset()
\t\tif err := _cupel_cov.WriteCounters(&buf); err != nil {
\t\t\t_ = f.Close()
\t\t\t_cupel_os.Exit(2)
\t\t}
\t\tif err := _cupelWriteFrame(f, buf.Bytes()); err != nil {
\t\t\t_ = f.Close()
\t\t\t_cupel_os.Exit(2)
\t\t}
\t}

\tvar sentinel [4]byte
\t_cupel_binary.LittleEndian.PutUint32(sentinel[:], 0xffffffff)
\tif _, err := f.Write(sentinel[:]); err != nil {
\t\t_ = f.Close()
\t\t_cupel_os.Exit(2)
\t}
\tif err := f.Close(); err != nil {
\t\t_cupel_os.Exit(2)
\t}
\t_, _ = _cupel_fmt.Fprintf(origStdout, "\\n${DONE_MARKER}\\n")
\t_cupel_os.Exit(0)
}
`;
}

export function parseInProcessStdout(stdout, testNames, parseResult) {
  if (!stdout.includes(`\n${DONE_MARKER}\n`) && !stdout.endsWith(`\n${DONE_MARKER}`)) return null;
  const results = [];
  let cursor = 0;
  for (let i = 0; i < testNames.length; i++) {
    const name = testNames[i];
    const startTag = `\n${BEGIN_MARKER} ${i} ${name}\n`;
    const endTag = `\n${END_MARKER} ${i}\n`;
    const startIdx = stdout.indexOf(startTag, cursor);
    if (startIdx === -1) return null;
    const chunkStart = startIdx + startTag.length;
    const endIdx = stdout.indexOf(endTag, chunkStart);
    if (endIdx === -1) return null;
    const chunk = stdout.slice(chunkStart, endIdx);
    cursor = endIdx + endTag.length;
    let parsed;
    try {
      parsed = parseResult(chunk, name);
    } catch {
      return null;
    }
    const subtests = [...chunk.matchAll(/^=== RUN\s+([^\n]+)$/gm)]
      .map((match) => match[1])
      .filter((subtest) => subtest.startsWith(`${name}/`));
    results.push({ name, ...parsed, subtests });
  }
  return results;
}

function uniqueDriverFile(pkg, base) {
  const existing = new Set([...(pkg.TestGoFiles ?? []), ...(pkg.XTestGoFiles ?? []), ...(pkg.GoFiles ?? [])]);
  let candidate = `${base}_test.go`;
  let n = 1;
  while (existing.has(candidate)) candidate = `${base}_${n++}_test.go`;
  return candidate;
}

async function buildGroupBinary({ pkg, pi, tag, pkgName, candidates, coverpkg, scratch, root, env }) {
  const driverPath = join(scratch, `driver-${pi}-${tag}.go`);
  const overlayPath = join(scratch, `overlay-${pi}-${tag}.json`);
  const binaryPath = join(scratch, `package-${pi}-${tag}.test`);
  const virtualFile = join(pkg.Dir, uniqueDriverFile(pkg, `zz_cupel_inproc_${tag}`));
  writeFileSync(driverPath, generateDriverSource(pkgName, candidates), 'utf8');
  writeFileSync(overlayPath, JSON.stringify({ Replace: { [virtualFile]: driverPath } }), 'utf8');
  const build = await execute(
    'go',
    ['test', '-c', '-covermode=atomic', `-coverpkg=${coverpkg}`, '-overlay', overlayPath, '-o', binaryPath, pkg.ImportPath],
    { root, env, allowFailure: true },
  );
  if (build.status !== 0) return null;
  return binaryPath;
}

async function runGroup({ binary, testNames, pi, tag, runs, modulePackages, root, scratch, env, cache, parseResult }) {
  const setupRecords = [];
  const outputs = [];
  let meta = null;
  for (let r = 0; r < runs; r++) {
    const outFile = join(scratch, `inproc-${pi}-${tag}-${r}.bin`);
    const dummyCover = join(scratch, `inproc-setup-${pi}-${tag}-${r}.cover`);
    const runEnv = { ...env, CUPEL_INPROC_OUT: outFile, CUPEL_INPROC_TESTS: testNames.join(',') };
    const exec = await execute(binary, ['-test.v', '-test.run', '^$', '-test.coverprofile', dummyCover], { root, env: runEnv, allowFailure: true });
    if (exec.status !== 0) return null;
    const parsedStdout = parseInProcessStdout(exec.stdout, testNames, parseResult);
    if (!parsedStdout) return null;
    let raw;
    try { raw = readFileSync(outFile); } catch { return null; }
    const frames = parseFramedBinary(raw, 2 + testNames.length);
    if (!frames) return null;
    if (!meta) {
      meta = decodeCovMeta(frames[0], modulePackages, root, cache);
      if (!meta) return null;
    }
    const setupCov = decodeCovCounters(frames[1], meta);
    if (!setupCov) return null;
    setupRecords.push(setupCov);
    for (let i = 0; i < testNames.length; i++) {
      const testCov = decodeCovCounters(frames[2 + i], meta);
      if (!testCov) return null;
      outputs.push({ ...parsedStdout[i], r, coverage: testCov });
    }
  }
  return { setupRecords, outputs, metaSources: meta?.sources ?? null, metaPkgPaths: meta?.pkgPaths ?? null };
}

export async function collectPackageInProcess({
  pkg, pi, defs, modulePackages, root, coverpkg, runs, testGlob, scratch, env, cache, parseResult, topLevel, matchesGoTestFile,
}) {
  const extracted = extractPackageTests(pkg);
  if (!extracted.ok) return null;
  const { internalTests, externalTests } = extracted;
  if (!internalTests.length && !externalTests.length) return null;

  const internalFiles = new Set((pkg.TestGoFiles ?? []).map((f) => relative(root, join(pkg.Dir, f)).split(sep).join('/')));
  const externalFiles = new Set((pkg.XTestGoFiles ?? []).map((f) => relative(root, join(pkg.Dir, f)).split(sep).join('/')));
  const internalSet = new Set(internalTests);
  const externalSet = new Set(externalTests);

  // Build the first available group so we can run -test.list .* once on it.
  let internalBinary = null;
  let externalBinary = null;
  let listBinary = null;
  if (internalTests.length) {
    internalBinary = await buildGroupBinary({ pkg, pi, tag: 'int', pkgName: pkg.Name, candidates: internalTests, coverpkg, scratch, root, env });
    if (!internalBinary) return null;
    listBinary = internalBinary;
  } else {
    externalBinary = await buildGroupBinary({ pkg, pi, tag: 'ext', pkgName: `${pkg.Name}_test`, candidates: externalTests, coverpkg, scratch, root, env });
    if (!externalBinary) return null;
    listBinary = externalBinary;
  }

  const listRun = await execute(listBinary, ['-test.list', '.*'], { root, env, allowFailure: true });
  if (listRun.status !== 0) return null;
  const listed = listRun.stdout.split('\n').filter(topLevel)
    .filter((name) => !testGlob || (defs.has(name) && matchesGoTestFile(testGlob, defs.get(name).file)));
  for (const name of listed) {
    if (!defs.has(name)) throw new Error(`listed Go test ${name} has no source definition in ${pkg.ImportPath}`);
  }
  if (!listed.length) return { listed, setupRecords: [], outputs: [], metaSources: null, metaPkgPaths: null };

  const internalListed = [];
  const externalListed = [];
  for (const name of listed) {
    const file = defs.get(name).file;
    if (internalFiles.has(file)) {
      if (!internalSet.has(name)) return null;
      internalListed.push(name);
    } else if (externalFiles.has(file)) {
      if (!externalSet.has(name)) return null;
      externalListed.push(name);
    } else {
      return null;
    }
  }

  if (externalListed.length && !externalBinary) {
    externalBinary = await buildGroupBinary({ pkg, pi, tag: 'ext', pkgName: `${pkg.Name}_test`, candidates: externalTests, coverpkg, scratch, root, env });
    if (!externalBinary) return null;
  }

  let setupRecords = null;
  const outputs = [];
  const metaSources = new Map();
  const metaPkgPaths = new Set();
  const mergeMeta = (res) => {
    if (res.metaPkgPaths) for (const p of res.metaPkgPaths) metaPkgPaths.add(p);
    if (res.metaSources) {
      for (const [rel, lines] of res.metaSources) {
        let target = metaSources.get(rel);
        if (!target) { target = new Set(); metaSources.set(rel, target); }
        for (const n of lines) target.add(n);
      }
    }
  };
  if (internalListed.length) {
    const res = await runGroup({ binary: internalBinary, testNames: internalListed, pi, tag: 'int', runs, modulePackages, root, scratch, env, cache, parseResult });
    if (!res) return null;
    setupRecords = res.setupRecords;
    outputs.push(...res.outputs);
    mergeMeta(res);
  }
  if (externalListed.length) {
    const res = await runGroup({ binary: externalBinary, testNames: externalListed, pi, tag: 'ext', runs, modulePackages, root, scratch, env, cache, parseResult });
    if (!res) return null;
    if (!setupRecords) setupRecords = res.setupRecords;
    outputs.push(...res.outputs);
    mergeMeta(res);
  }

  return { listed, setupRecords: setupRecords ?? [], outputs, metaSources, metaPkgPaths };
}
