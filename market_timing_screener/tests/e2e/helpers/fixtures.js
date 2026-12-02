'use strict';

const { cloneDataset } = require('./mts-loader');

/**
 * Deterministic Mulberry32 PRNG + Box-Muller Gaussian generator.
 */
function createRng(seed = 20261201) {
  let state = seed >>> 0;
  function rand() {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function randn() {
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = rand();
    while (v <= 1e-12) v = rand();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }
  return { rand, randn };
}

/**
 * Generate N ascending weekday-only ISO dates ('YYYY-MM-DD') starting from startISO.
 */
function generateTradingDates(startISO = '2021-01-01', count = 600) {
  const dates = [];
  const d = new Date(`${startISO}T00:00:00Z`);
  while (dates.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

/**
 * Build a clean, deterministic synthetic Dataset matching Config.UNIVERSE (25) + 9 macro + 3 breadth.
 * Scenarios:
 *   - 'neutral'        : realistic alternating regimes
 *   - 'bear'           : strong prolonged bear market (high stress, falling prices) -> AVOID / 0%
 *   - 'bull'           : broad sustained bull market (low stress, rising prices) -> >11 active sectors
 *   - 'us_bear_eu_bull': US crashes while EU rallies -> US=0%, EU>0%
 *   - 'eu_bear_us_bull': EU crashes while US rallies -> EU=0%, US>0%
 *   - 'collinear_ai'   : 5 near-identical AI clones (US_IT, EU_IT, US_IND, EU_IND, US_COMM) + orthogonal US_CS
 *   - 'negative_hedge' : AI cluster + strongly negatively correlated US_CS/EU_CS (corr ~ -0.75)
 *   - 'uniform_corr'   : all 22 sectors driven ~95% by a single common factor
 */
function buildSyntheticDataset(Config, { scenario = 'neutral', nDays = 600, startDate = '2021-01-01', seed = 424242 } = {}) {
  const rng = createRng(seed);
  const dates = generateTradingDates(startDate, nDays);

  const prices = {};
  const macro = {
    VIX: new Array(nDays),
    VIX3M: new Array(nDays),
    V2X: new Array(nDays),
    US_HY_OAS: new Array(nDays),
    EU_HY_OAS: new Array(nDays),
    SPW: new Array(nDays),
    SKEW: new Array(nDays),
    US10Y: new Array(nDays),
    DE10Y: new Array(nDays),
  };
  const breadth = {
    SPX: { gt20: new Array(nDays), gt50: new Array(nDays) },
    SX5P: { gt20: new Array(nDays), gt50: new Array(nDays) },
    SXXP: { gt20: new Array(nDays), gt50: new Array(nDays) },
  };

  // Generate underlying daily shocks
  const commonFactor = new Array(nDays);
  const usFactor = new Array(nDays);
  const euFactor = new Array(nDays);
  const aiFactor = new Array(nDays);
  const defFactor = new Array(nDays);
  for (let t = 0; t < nDays; t++) {
    commonFactor[t] = rng.randn();
    usFactor[t] = rng.randn();
    euFactor[t] = rng.randn();
    aiFactor[t] = rng.randn();
    defFactor[t] = rng.randn();
  }

  // Macro & breadth regime trajectories (first 260 days have realistic mixed variation so GLS-Ridge learns macro-return relationship,
  // followed by the targeted stress/bull/divergence regime in the second half!)
  for (let t = 0; t < nDays; t++) {
    const frac = t / Math.max(1, nDays - 1);
    const inTail = t >= Math.floor(nDays * 0.55);
    const wave = Math.sin((2 * Math.PI * t) / 90);

    let usStress = 0.5 * wave; // positive => bad for US
    let euStress = 0.5 * wave; // positive => bad for EU

    if (scenario === 'bear') {
      // Alternate in warmup so GLS-Ridge learns stress => negative returns, then trigger severe bear tail
      usStress = inTail ? 2.5 + 0.3 * Math.sin(t / 7) : 1.0 * wave;
      euStress = inTail ? 2.5 + 0.3 * Math.cos(t / 7) : 1.0 * wave;
    } else if (scenario === 'bull') {
      usStress = inTail ? -1.8 + 0.1 * Math.sin(t / 11) : 1.0 * wave;
      euStress = inTail ? -1.8 + 0.1 * Math.cos(t / 11) : 1.0 * wave;
    } else if (scenario === 'us_bear_eu_bull') {
      usStress = inTail ? 2.8 + 0.2 * Math.sin(t / 9) : 1.0 * wave;
      euStress = inTail ? -1.8 + 0.1 * Math.cos(t / 9) : 1.0 * wave;
    } else if (scenario === 'eu_bear_us_bull') {
      usStress = inTail ? -1.8 + 0.1 * Math.sin(t / 9) : 1.0 * wave;
      euStress = inTail ? 2.8 + 0.2 * Math.cos(t / 9) : 1.0 * wave;
    } else if (scenario === 'collinear_ai' || scenario === 'negative_hedge' || scenario === 'uniform_corr') {
      usStress = inTail ? -1.4 : 0.8 * wave;
      euStress = inTail ? -1.4 : 0.8 * wave;
    }

    macro.VIX[t] = Math.max(10, Math.min(60, 18 + 6 * usStress + 0.6 * rng.randn()));
    macro.VIX3M[t] = Math.max(12, Math.min(48, 20 + 2.5 * usStress + 0.4 * rng.randn()));
    macro.V2X[t] = Math.max(11, Math.min(58, 19 + 6 * euStress + 0.6 * rng.randn()));
    macro.US_HY_OAS[t] = Math.max(2.0, Math.min(9.5, 3.6 + 1.1 * usStress + 0.05 * rng.randn()));
    macro.EU_HY_OAS[t] = Math.max(2.2, Math.min(9.8, 3.9 + 1.1 * euStress + 0.05 * rng.randn()));
    macro.US10Y[t] = Math.max(0.5, 2.2 + 1.8 * frac + 0.35 * usStress + 0.03 * rng.randn());
    macro.DE10Y[t] = Math.max(-0.5, 0.4 + 2.2 * frac + 0.35 * euStress + 0.03 * rng.randn());
    macro.SKEW[t] = Math.max(115, Math.min(175, 138 - 6 * usStress + 1.2 * rng.randn()));
    macro.SPW[t] = 5500 * Math.exp(0.18 * frac - 0.04 * usStress);

    const clampPct = (v) => Math.max(2, Math.min(98, v));
    breadth.SPX.gt50[t] = clampPct(58 - 18 * usStress + 2 * rng.randn());
    breadth.SPX.gt20[t] = clampPct(breadth.SPX.gt50[t] - 10 * usStress + 2 * rng.randn());
    breadth.SXXP.gt50[t] = clampPct(58 - 18 * euStress + 2 * rng.randn());
    breadth.SXXP.gt20[t] = clampPct(breadth.SXXP.gt50[t] - 10 * euStress + 2 * rng.randn());
    breadth.SX5P.gt50[t] = clampPct(58 - 17 * euStress + 2 * rng.randn());
    breadth.SX5P.gt20[t] = clampPct(breadth.SX5P.gt50[t] - 9 * euStress + 2 * rng.randn());
  }

  const aiCloneIds = new Set(['US_IT', 'EU_IT', 'US_IND', 'EU_IND', 'US_COMM']);
  const defensiveIds = new Set(['US_CS', 'EU_CS']);

  for (let aIdx = 0; aIdx < Config.UNIVERSE.length; aIdx++) {
    const asset = Config.UNIVERSE[aIdx];
    const p = new Array(nDays);
    p[0] = asset.id === 'SPX' ? 4000 : asset.id === 'SX5P' ? 3500 : asset.id === 'SXXP' ? 420 : 100 + aIdx * 5;

    for (let t = 1; t < nDays; t++) {
      const inTail = t >= Math.floor(nDays * 0.55);
      const isUS = asset.region === 'US';
      const stressPrev = isUS
        ? (macro.US_HY_OAS[t - 1] - 3.6) / 1.1
        : (macro.EU_HY_OAS[t - 1] - 3.9) / 1.1;

      let drift = 0.0005 - 0.0014 * stressPrev;
      let shock;

      if (scenario === 'bear' && inTail) {
        drift = -0.0045;
      } else if (scenario === 'bull' && inTail) {
        drift = 0.0022;
      } else if (scenario === 'us_bear_eu_bull' && inTail) {
        drift = isUS ? -0.0048 : 0.0024;
      } else if (scenario === 'eu_bear_us_bull' && inTail) {
        drift = isUS ? 0.0024 : -0.0048;
      } else if (scenario === 'collinear_ai' && inTail) {
        drift = 0.0018;
      } else if (scenario === 'negative_hedge' && inTail) {
        drift = 0.0016;
      } else if (scenario === 'uniform_corr' && inTail) {
        drift = 0.0016;
      }

      if (scenario === 'collinear_ai') {
        if (aiCloneIds.has(asset.id)) {
          shock = 0.011 * (0.996 * aiFactor[t] + 0.089 * rng.randn());
        } else if (asset.id === 'US_CS') {
          shock = 0.011 * defFactor[t];
        } else {
          shock = 0.011 * (0.3 * commonFactor[t] + 0.95 * rng.randn());
        }
      } else if (scenario === 'negative_hedge') {
        if (aiCloneIds.has(asset.id)) {
          shock = 0.012 * (0.96 * aiFactor[t] + 0.28 * rng.randn());
        } else if (defensiveIds.has(asset.id)) {
          shock = 0.012 * (-0.82 * aiFactor[t] + 0.57 * rng.randn());
        } else {
          shock = 0.011 * (0.4 * commonFactor[t] + 0.91 * rng.randn());
        }
      } else if (scenario === 'uniform_corr') {
        shock = 0.012 * (0.975 * commonFactor[t] + 0.222 * rng.randn());
      } else {
        const regF = isUS ? usFactor[t] : euFactor[t];
        shock = 0.010 * (0.55 * commonFactor[t] + 0.45 * regF + 0.7 * rng.randn());
      }

      const ret = Math.max(-0.12, Math.min(0.12, drift + shock));
      p[t] = p[t - 1] * (1 + ret);
    }

    prices[asset.id] = p;
  }

  return {
    sourceName: `Synthetic_${scenario}_${nDays}d`,
    isDemo: false,
    dates,
    prices,
    macro,
    breadth,
    meta: {
      matchedAssetsCount: Config.UNIVERSE.length,
      emptyAssets: [],
      macroCount: Object.keys(macro).length,
      breadthCount: Object.keys(breadth).length,
      unmatchedColumns: [],
    },
  };
}

/**
 * Mutate EVERY price, macro, and breadth entry strictly AFTER cutIdx (u > cutIdx)
 * to prove bit-exact zero look-ahead (diff === 0 at every s <= cutIdx).
 */
function mutateAfterIndex(ds, cutIdx) {
  const copy = cloneDataset(ds);
  const n = copy.dates.length;
  for (let u = cutIdx + 1; u < n; u++) {
    const spike = u % 2 === 0 ? 9.75 : 0.12;
    for (const key of Object.keys(copy.prices)) {
      if (copy.prices[key][u] != null) {
        copy.prices[key][u] = copy.prices[key][u] * spike;
      }
    }
    if (copy.macro.VIX) copy.macro.VIX[u] = 95.0;
    if (copy.macro.VIX3M) copy.macro.VIX3M[u] = 42.0;
    if (copy.macro.V2X) copy.macro.V2X[u] = 92.0;
    if (copy.macro.US_HY_OAS) copy.macro.US_HY_OAS[u] = 24.5;
    if (copy.macro.EU_HY_OAS) copy.macro.EU_HY_OAS[u] = 25.5;
    if (copy.macro.SPW) copy.macro.SPW[u] = 99999.0;
    if (copy.macro.SKEW) copy.macro.SKEW[u] = 220.0;
    if (copy.macro.US10Y) copy.macro.US10Y[u] = 14.5;
    if (copy.macro.DE10Y) copy.macro.DE10Y[u] = 11.5;

    for (const fk of Object.keys(copy.breadth)) {
      if (copy.breadth[fk].gt20) copy.breadth[fk].gt20[u] = 0.0;
      if (copy.breadth[fk].gt50) copy.breadth[fk].gt50[u] = 0.0;
    }
  }
  return copy;
}

/**
 * Truncate Dataset strictly to [0..endIdxInclusive] for causal truncation verification.
 */
function sliceDataset(ds, endIdxInclusive) {
  const len = endIdxInclusive + 1;
  const prices = {};
  for (const [k, arr] of Object.entries(ds.prices || {})) {
    prices[k] = arr ? arr.slice(0, len) : arr;
  }
  const macro = {};
  for (const [k, arr] of Object.entries(ds.macro || {})) {
    macro[k] = arr ? arr.slice(0, len) : arr;
  }
  const breadth = {};
  for (const [k, obj] of Object.entries(ds.breadth || {})) {
    breadth[k] = obj
      ? {
          gt20: obj.gt20 ? obj.gt20.slice(0, len) : obj.gt20,
          gt50: obj.gt50 ? obj.gt50.slice(0, len) : obj.gt50,
        }
      : obj;
  }
  return {
    sourceName: `${ds.sourceName}_slice_${len}`,
    isDemo: ds.isDemo,
    dates: ds.dates.slice(0, len),
    prices,
    macro,
    breadth,
    meta: ds.meta ? JSON.parse(JSON.stringify(ds.meta)) : {},
  };
}

function formatDateForCsv(iso, dateFormat) {
  if (dateFormat === 'fr') {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }
  return iso;
}

function formatNumForCsv(val, { locale = 'fr', decimals = 4, thousandsSpaces = false } = {}) {
  if (val == null || !Number.isFinite(val)) return '';
  let s = val.toFixed(decimals);
  if (thousandsSpaces) {
    const [intPart, decPart] = s.split('.');
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    s = decPart != null ? `${grouped}.${decPart}` : grouped;
  }
  return locale === 'fr' ? s.replace('.', ',') : s;
}

/**
 * Serialize a Dataset into a Bloomberg-compatible CSV string (Excel FR or International).
 */
function datasetToBloombergCsv(
  ds,
  Config,
  {
    locale = 'fr',
    bom = true,
    dateFormat = null,
    useBloombergTickers = true,
    includeAssets = null,
    includeMacro = null,
    includeBreadth = true,
    injectNaSpec = null, // Map<rowIdx, Record<colHeader, naToken>>
    reverseDates = false,
    leadingCommentRows = [],
    thousandsSpaces = false,
    crlf = false,
    quoteHeaders = false,
    decimals = 4,
  } = {}
) {
  const sep = locale === 'fr' ? ';' : ',';
  const df = dateFormat || (locale === 'fr' ? 'fr' : 'iso');
  const eol = crlf ? '\r\n' : '\n';

  const assetMetaById = new Map(Config.UNIVERSE.map((a) => [a.id, a]));
  const macroMetaByKey = new Map(Config.MACRO_SERIES.map((m) => [m.key, m]));

  const assetIds = includeAssets || Object.keys(ds.prices || {});
  const macroKeys = includeMacro !== null ? includeMacro : Object.keys(ds.macro || {});
  const breadthCols = [];
  if (includeBreadth && ds.breadth) {
    for (const fk of Object.keys(ds.breadth)) {
      if (ds.breadth[fk] && ds.breadth[fk].gt20) breadthCols.push({ fk, kind: 'gt20', header: `${fk}_GT20` });
      if (ds.breadth[fk] && ds.breadth[fk].gt50) breadthCols.push({ fk, kind: 'gt50', header: `${fk}_GT50` });
    }
  }

  const columns = [];
  for (const id of assetIds) {
    if (!ds.prices[id]) continue;
    const meta = assetMetaById.get(id);
    const header = useBloombergTickers && meta ? meta.ticker : id;
    columns.push({ header, values: ds.prices[id] });
  }
  for (const key of macroKeys) {
    if (!ds.macro || !ds.macro[key]) continue;
    const meta = macroMetaByKey.get(key);
    const header = useBloombergTickers && meta ? meta.ticker : key;
    columns.push({ header, values: ds.macro[key] });
  }
  for (const b of breadthCols) {
    columns.push({ header: b.header, values: ds.breadth[b.fk][b.kind] });
  }

  const lines = [];
  for (const comment of leadingCommentRows) {
    lines.push(comment);
  }

  const rawHeaders = ['Date', ...columns.map((c) => c.header)];
  lines.push(rawHeaders.map((h) => (quoteHeaders ? `"${h}"` : h)).join(sep));

  const indices = [];
  for (let i = 0; i < ds.dates.length; i++) indices.push(i);
  if (reverseDates) indices.reverse();

  for (const idx of indices) {
    const naOverride = injectNaSpec && injectNaSpec.get(idx);
    const cells = [formatDateForCsv(ds.dates[idx], df)];
    for (const col of columns) {
      if (naOverride && Object.prototype.hasOwnProperty.call(naOverride, col.header)) {
        cells.push(naOverride[col.header]);
      } else {
        cells.push(formatNumForCsv(col.values[idx], { locale, decimals, thousandsSpaces }));
      }
    }
    lines.push(cells.join(sep));
  }

  const prefix = bom ? '\ufeff' : '';
  return prefix + lines.join(eol) + eol;
}

module.exports = {
  createRng,
  generateTradingDates,
  buildSyntheticDataset,
  mutateAfterIndex,
  sliceDataset,
  datasetToBloombergCsv,
};
