// Jest loads this wrapper in its own process. The changed source lives in CUPEL_JEST_MUTANT_FILE (never in project files).
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { appendFileSync, readFileSync, realpathSync } = require('node:fs');
const { pathToFileURL } = require('node:url');

let cachedSpecFile = null;
let cachedSpecRaw = null;
let cachedSpec = null;
const realPaths = new Map();

function currentSpec() {
  const file = process.env.CUPEL_JEST_MUTANT_FILE;
  if (file) {
    if (file !== cachedSpecFile) {
      cachedSpec = JSON.parse(readFileSync(file, 'utf8'));
      cachedSpecFile = file;
      cachedSpecRaw = null;
    }
    return cachedSpec;
  }
  const raw = process.env.CUPEL_JEST_MUTANT;
  if (raw) {
    if (raw !== cachedSpecRaw) {
      cachedSpec = JSON.parse(raw);
      cachedSpecRaw = raw;
      cachedSpecFile = null;
    }
    return cachedSpec;
  }
  cachedSpecFile = null;
  cachedSpecRaw = null;
  cachedSpec = null;
  return null;
}

function realOf(filename) {
  if (realPaths.has(filename)) return realPaths.get(filename);
  let value = filename;
  try { value = realpathSync(filename); } catch { value = filename; }
  realPaths.set(filename, value);
  return value;
}

function sourceFor(source, filename) {
  const spec = currentSpec();
  if (!spec) return source;
  if (realOf(filename) !== spec.path) return source;
  if (typeof spec.text !== 'string') throw new Error('Jest mutant has no source text');
  appendFileSync(spec.seen, 'loaded\n');
  return spec.text;
}

function finalizeCacheKey(options, sourcePath, effectiveSource, jestOptions, delegateKey, spec, isMutated) {
  const hash = createHash('sha256');
  hash.update('cupel-jest-transform-v1\0');
  hash.update(String(options.cupelOriginal ?? ''));
  hash.update('\0');
  hash.update(JSON.stringify(options.cupelOptions ?? {}));
  hash.update('\0');
  if (delegateKey !== null) {
    hash.update('delegate\0');
    hash.update(String(delegateKey));
  } else {
    hash.update('fallback\0');
    hash.update(sourcePath);
    hash.update('\0');
    hash.update(effectiveSource);
    hash.update('\0');
    hash.update(String(jestOptions?.configString ?? ''));
    hash.update('\0');
    hash.update(String(jestOptions?.instrument ?? false));
  }
  if (isMutated) {
    // Unique per mutant and per run so Jest's cache never skips process() or writing spec.seen.
    hash.update('\0mutant\0');
    hash.update(String(spec.seen ?? ''));
    hash.update('\0');
    hash.update(String(process.env.CUPEL_JEST_RUN_ID ?? ''));
  } else {
    hash.update('\0unmutated');
  }
  return hash.digest('hex');
}

module.exports.createTransformer = async function createTransformer(options = {}) {
  let delegate;
  if (options.cupelOriginal) {
    const requireProject = createRequire(options.cupelOriginal);
    let original;
    try { original = requireProject(options.cupelOriginal); }
    catch (error) {
      if (error.code !== 'ERR_REQUIRE_ESM') throw error;
      original = await import(pathToFileURL(options.cupelOriginal).href);
    }
    original = original.default ?? original;
    delegate = original.createTransformer ? await original.createTransformer(options.cupelOptions ?? {}) : original;
  } else delegate = { process: source => ({ code: source }) };
  if (!delegate.process && !delegate.processAsync) throw new Error('project Jest transformer has no process method');

  const delegateOptions = (jestOptions) => (jestOptions
    ? { ...jestOptions, transformerConfig: options.cupelOptions ?? {} }
    : { transformerConfig: options.cupelOptions ?? {} });

  const transformer = {
    canInstrument: delegate.canInstrument ?? false,
    getCacheKey(sourceText, sourcePath, jestOptions) {
      const spec = currentSpec();
      const isMutated = !!spec && realOf(sourcePath) === spec.path;
      const effectiveSource = isMutated ? spec.text : sourceText;
      const delegateKey = typeof delegate.getCacheKey === 'function'
        ? delegate.getCacheKey(effectiveSource, sourcePath, delegateOptions(jestOptions))
        : null;
      return finalizeCacheKey(options, sourcePath, effectiveSource, jestOptions, delegateKey, spec, isMutated);
    },
    process(source, filename, jestOptions) {
      if (!delegate.process) throw new Error('project Jest transformer is async-only');
      return delegate.process(sourceFor(source, filename), filename, delegateOptions(jestOptions));
    },
    async processAsync(source, filename, jestOptions) {
      const text = sourceFor(source, filename);
      const opts = delegateOptions(jestOptions);
      return delegate.processAsync ? delegate.processAsync(text, filename, opts) : delegate.process(text, filename, opts);
    },
  };

  if (typeof delegate.getCacheKeyAsync === 'function') {
    transformer.getCacheKeyAsync = async function getCacheKeyAsync(sourceText, sourcePath, jestOptions) {
      const spec = currentSpec();
      const isMutated = !!spec && realOf(sourcePath) === spec.path;
      const effectiveSource = isMutated ? spec.text : sourceText;
      const delegateKey = await delegate.getCacheKeyAsync(effectiveSource, sourcePath, delegateOptions(jestOptions));
      return finalizeCacheKey(options, sourcePath, effectiveSource, jestOptions, delegateKey, spec, isMutated);
    };
  }

  return transformer;
};
