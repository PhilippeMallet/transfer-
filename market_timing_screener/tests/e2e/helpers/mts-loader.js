'use strict';

const fs = require('node:fs');
const path = require('node:path');

class MissingV4ModuleError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'MissingV4ModuleError';
    this.code = 'MISSING_V4_MODULE';
    this.details = details;
  }
}

const REQUIRED_EXPORTS = {
  config: ['GICS_SECTORS', 'FLAGSHIP_INDICES', 'UNIVERSE', 'MACRO_SERIES', 'normalizeHeader', 'COLUMN_LOOKUP'],
  parser: ['parseDateCell', 'parseNumericCell', 'extractTableFromRows', 'parseRawSheets', 'parseWorkbook', 'parseFile'],
  parserV4: ['parseCsvText'],
  demo: ['generateDemoDataset'],
  snapshot: ['RAW_SHEETS', 'loadSnapshotDataset'],
  mathStats: [
    'normCdf',
    'normInv',
    'choleskySolve',
    'expandingNormalScores',
    'computeCausalVol',
    'ledoitWolfShrinkageCov',
    'solveTwoZoneHalfKellyQP',
    'solveRiskBudgeting',
    'computePCADiagnostics',
    'computeExtendedCurveStats',
  ],
  quantV4: ['DEFAULT_V4_OPTIONS', 'FEATURE_DEFS', 'computeAllV4'],
  csvAudit: [
    'formatCsvNumber',
    'buildDailyAssetAuditCsv',
    'buildSectorAllocationCsv',
    'buildSingleDayFormulaSheetCsv',
    'buildCorrelationMatrixCsv',
  ],
};

const _cache = {
  realDatasetByRoot: new Map(),
  defaultV4ByRoot: new Map(),
  demoDatasetByRoot: new Map(),
};

function clearCaches() {
  _cache.realDatasetByRoot.clear();
  _cache.defaultV4ByRoot.clear();
  _cache.demoDatasetByRoot.clear();
}

/**
 * Resolve the market_timing_screener application root.
 * Supports overrideRoot, MTS_APP_DIR, or MTS_ROOT (either pointing directly at
 * market_timing_screener/ OR at a repo root containing market_timing_screener/).
 */
function resolveMtsRoot(overrideRoot) {
  const candidate = overrideRoot || process.env.MTS_APP_DIR || process.env.MTS_ROOT;
  if (candidate) {
    const abs = path.resolve(candidate);
    if (fs.existsSync(path.join(abs, 'js', 'config.js'))) {
      return abs;
    }
    const nested = path.join(abs, 'market_timing_screener');
    if (fs.existsSync(path.join(nested, 'js', 'config.js'))) {
      return nested;
    }
    throw new Error(
      `Invalid MTS_APP_DIR/MTS_ROOT "${candidate}": expected js/config.js inside "${abs}" or "${nested}".`
    );
  }
  const defaultRoot = path.resolve(__dirname, '..', '..');
  if (!fs.existsSync(path.join(defaultRoot, 'js', 'config.js'))) {
    throw new Error(`Cannot locate market_timing_screener/js/config.js from default root "${defaultRoot}".`);
  }
  return defaultRoot;
}

/**
 * Require a UMD module in the main V8 realm (NEVER vm.createContext!).
 * Throws MissingV4ModuleError if the file is absent or missing required contract exports.
 */
function requireUmdModule(mtsRoot, relPath, { requiredExports = [], fresh = false } = {}) {
  const absPath = path.join(mtsRoot, relPath);
  if (!fs.existsSync(absPath)) {
    throw new MissingV4ModuleError(`Missing required module file: ${relPath} (resolved: ${absPath})`, {
      relPath,
      absPath,
    });
  }
  if (fresh) {
    try {
      delete require.cache[require.resolve(absPath)];
    } catch (_) {
      // Ignore if not yet cached
    }
  }
  let mod;
  try {
    mod = require(absPath);
  } catch (err) {
    throw new MissingV4ModuleError(`Failed to require ${relPath}: ${err.message}`, {
      relPath,
      absPath,
      cause: err,
    });
  }
  if (!mod || (typeof mod !== 'object' && typeof mod !== 'function') || Object.keys(mod).length === 0) {
    throw new MissingV4ModuleError(
      `Module ${relPath} exported an empty or invalid object (check CommonJS UMD module.exports branch).`,
      { relPath, absPath }
    );
  }
  const missing = requiredExports.filter((key) => !(key in mod) || mod[key] === undefined);
  if (missing.length > 0) {
    throw new MissingV4ModuleError(
      `Module ${relPath} is missing required contract exports: [${missing.join(', ')}]`,
      { relPath, absPath, missing }
    );
  }
  return mod;
}

/**
 * Same-realm <script defer> simulator for verifying browser-side window.MTS.* UMD registration
 * without vm.createContext() cross-realm Array/deepStrictEqual hazards.
 */
function loadBrowserNamespace(mtsRoot, relPaths) {
  const fakeWindow = { MTS: {} };
  for (const relPath of relPaths) {
    const absPath = path.join(mtsRoot, relPath);
    if (!fs.existsSync(absPath)) {
      throw new MissingV4ModuleError(`Missing browser UMD module file: ${relPath} (${absPath})`, {
        relPath,
        absPath,
      });
    }
    const code = fs.readFileSync(absPath, 'utf8');
    // Execute inside the current V8 realm with module/exports undefined so the else branch registers root.MTS.*
    const runner = new Function(
      'window',
      'self',
      'globalThis',
      'module',
      'exports',
      `${code}\n//# sourceURL=${absPath}`
    );
    runner(fakeWindow, fakeWindow, fakeWindow, undefined, undefined);
  }
  return fakeWindow.MTS;
}

function loadCoreModules(overrideRoot, { fresh = false } = {}) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  return {
    mtsRoot,
    Config: requireUmdModule(mtsRoot, 'js/config.js', { requiredExports: REQUIRED_EXPORTS.config, fresh }),
    Parser: requireUmdModule(mtsRoot, 'js/parser.js', { requiredExports: REQUIRED_EXPORTS.parser, fresh }),
    Demo: requireUmdModule(mtsRoot, 'js/demo-data.js', { requiredExports: REQUIRED_EXPORTS.demo, fresh }),
    Snapshot: requireUmdModule(mtsRoot, 'js/bbg-snapshot.js', { requiredExports: REQUIRED_EXPORTS.snapshot, fresh }),
  };
}

function loadMathStats(overrideRoot, { fresh = false } = {}) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  return requireUmdModule(mtsRoot, 'js/math-stats.js', {
    requiredExports: REQUIRED_EXPORTS.mathStats,
    fresh,
  });
}

function loadQuantV4(overrideRoot, { fresh = false } = {}) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  return requireUmdModule(mtsRoot, 'js/quant-v4.js', {
    requiredExports: REQUIRED_EXPORTS.quantV4,
    fresh,
  });
}

function loadCsvAudit(overrideRoot, { fresh = false } = {}) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  return requireUmdModule(mtsRoot, 'js/csv-audit.js', {
    requiredExports: REQUIRED_EXPORTS.csvAudit,
    fresh,
  });
}

function loadAllV4Modules(overrideRoot, { fresh = false } = {}) {
  const core = loadCoreModules(overrideRoot, { fresh });
  const MathStats = loadMathStats(core.mtsRoot, { fresh });
  const QuantV4 = loadQuantV4(core.mtsRoot, { fresh });
  const CsvAudit = loadCsvAudit(core.mtsRoot, { fresh });
  return { ...core, MathStats, QuantV4, CsvAudit };
}

function cloneDataset(ds) {
  const prices = {};
  for (const [k, arr] of Object.entries(ds.prices || {})) {
    prices[k] = arr ? arr.slice() : arr;
  }
  const macro = {};
  for (const [k, arr] of Object.entries(ds.macro || {})) {
    macro[k] = arr ? arr.slice() : arr;
  }
  const breadth = {};
  for (const [k, obj] of Object.entries(ds.breadth || {})) {
    if (!obj) {
      breadth[k] = obj;
    } else {
      breadth[k] = {
        gt20: obj.gt20 ? obj.gt20.slice() : obj.gt20,
        gt50: obj.gt50 ? obj.gt50.slice() : obj.gt50,
      };
    }
  }
  return {
    sourceName: ds.sourceName,
    isDemo: ds.isDemo,
    dates: (ds.dates || []).slice(),
    prices,
    macro,
    breadth,
    meta: ds.meta ? JSON.parse(JSON.stringify(ds.meta)) : {},
  };
}

/**
 * Returns a fresh cloned Dataset from bbg-snapshot.js so callers can mutate safely.
 */
function loadRealDataset(overrideRoot) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  if (!_cache.realDatasetByRoot.has(mtsRoot)) {
    const { Config, Parser, Snapshot } = loadCoreModules(mtsRoot);
    const ds = Snapshot.loadSnapshotDataset(Parser, Config);
    _cache.realDatasetByRoot.set(mtsRoot, ds);
  }
  return cloneDataset(_cache.realDatasetByRoot.get(mtsRoot));
}

function loadDemoDataset(overrideRoot) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  if (!_cache.demoDatasetByRoot.has(mtsRoot)) {
    const { Config, Demo } = loadCoreModules(mtsRoot);
    const ds = Demo.generateDemoDataset(Config);
    _cache.demoDatasetByRoot.set(mtsRoot, ds);
  }
  return cloneDataset(_cache.demoDatasetByRoot.get(mtsRoot));
}

/**
 * Cached default computeAllV4 result on the real 2021-2026 Bloomberg snapshot.
 * Use ONLY for read-only assertions; mutation/option-sweep tests must call computeAllV4 directly.
 */
function getCachedDefaultV4(overrideRoot) {
  const mtsRoot = resolveMtsRoot(overrideRoot);
  if (!_cache.defaultV4ByRoot.has(mtsRoot)) {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    const t0 = performance.now();
    const result = QuantV4.computeAllV4(ds, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS });
    const elapsedMs = performance.now() - t0;
    _cache.defaultV4ByRoot.set(mtsRoot, { result, dataset: ds, elapsedMs });
  }
  return _cache.defaultV4ByRoot.get(mtsRoot);
}

module.exports = {
  MissingV4ModuleError,
  REQUIRED_EXPORTS,
  resolveMtsRoot,
  requireUmdModule,
  loadBrowserNamespace,
  loadCoreModules,
  loadMathStats,
  loadQuantV4,
  loadCsvAudit,
  loadAllV4Modules,
  cloneDataset,
  loadRealDataset,
  loadDemoDataset,
  getCachedDefaultV4,
  clearCaches,
};
