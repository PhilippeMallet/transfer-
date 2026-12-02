'use strict';

const assert = require('node:assert/strict');
const {
  loadCoreModules,
  loadMathStats,
  loadAllV4Modules,
  loadRealDataset,
  loadDemoDataset,
  getCachedDefaultV4,
} = require('../helpers/mts-loader');
const {
  assertFinite,
  assertApproxEq,
  assertBitExact,
  assertInRange,
  assertNoNaNArray,
  assertRiskBudgetKKT,
  median,
} = require('../helpers/assertions');
const { buildSyntheticDataset, datasetToBloombergCsv } = require('../helpers/fixtures');

function register(add) {
  // =========================================================================
  // REQ-01 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ01-01', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    for (const p of [0, 1, -0.5, 2.0, 1e-15, 1 - 1e-15, 1e-300, 1 - 1e-12]) {
      const z = MathStats.normInv(p);
      assertFinite(z, `normInv(${p}) must clamp safely to finite number`);
      assert.ok(Math.abs(z) < 20, `normInv(${p}) clamped value unreasonable: ${z}`);
    }
    assert.ok(MathStats.normInv(0) < -5, 'normInv(0) must be strongly negative');
    assert.ok(MathStats.normInv(1) > 5, 'normInv(1) must be strongly positive');
    assertFinite(MathStats.normCdf(-50), 'normCdf(-50)');
    assertFinite(MathStats.normCdf(50), 'normCdf(50)');
    assertInRange(MathStats.normCdf(-50), 0, 1e-6, 'normCdf(-50)');
    assertInRange(MathStats.normCdf(50), 1 - 1e-6, 1, 'normCdf(50)');
  });

  add('T2-REQ01-02', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // Singular (rank 1)
    const singular = [
      [1, 1],
      [1, 1],
    ];
    assert.equal(MathStats.choleskySolve(singular, [1, 2]), null, 'Singular matrix must return null');

    // All-zero matrix
    const zero = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    assert.equal(MathStats.choleskySolve(zero, [1, 1, 1]), null, 'Zero matrix must return null');

    // Indefinite (negative eigenvalue)
    const indefinite = [
      [1, 2],
      [2, 1],
    ];
    assert.equal(MathStats.choleskySolve(indefinite, [1, 1]), null, 'Indefinite matrix must return null');

    // Negative diagonal
    const negDiag = [
      [-2, 0],
      [0, 2],
    ];
    assert.equal(MathStats.choleskySolve(negDiag, [1, 1]), null, 'Negative-diagonal matrix must return null');
  });

  add('T2-REQ01-03', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);

    // 1. Constant all-tied series -> finite 0 normal scores (zero NaN)
    const constant = new Array(50).fill(42.0);
    const constRes = MathStats.expandingNormalScores(constant, 30);
    for (let t = 29; t < 50; t++) {
      assertFinite(constRes.z[t], `Constant series z[${t}]`);
      assertApproxEq(constRes.z[t], 0.0, 1e-9, `All-tied constant series z[${t}] === 0`);
    }

    // 2. Short series (< minObs) -> all null without throwing
    const shortRes = MathStats.expandingNormalScores([1, 2, 3, 4, 5], 30);
    assert.equal(shortRes.z.length, 5);
    assert.ok(shortRes.z.every((v) => v === null), 'Short series < minObs must yield all null');

    // 3. Interspersed null/NaN gaps
    const gapped = [];
    for (let i = 0; i < 60; i++) {
      gapped.push(i % 7 === 0 ? null : i % 11 === 0 ? NaN : Math.sin(i * 0.4) * 10);
    }
    const gapRes = MathStats.expandingNormalScores(gapped, 20);
    for (let i = 0; i < 60; i++) {
      if (gapped[i] == null || Number.isNaN(gapped[i])) {
        assert.equal(gapRes.z[i], null, `Null/NaN input at ${i} should output null`);
      } else if (gapRes.z[i] !== null) {
        assertFinite(gapRes.z[i], `Gapped valid z[${i}]`);
      }
    }

    // 4. Bit-exact zero look-ahead under future perturbation
    const base = Array.from({ length: 100 }, (_, i) => Math.sin(i * 0.25) + 0.01 * i);
    const mutated = base.slice();
    for (let u = 61; u < 100; u++) mutated[u] = 1e6 * (u % 2 === 0 ? 1 : -1);
    const rBase = MathStats.expandingNormalScores(base, 30);
    const rMut = MathStats.expandingNormalScores(mutated, 30);
    for (let s = 0; s <= 60; s++) {
      assertBitExact(rMut.z[s], rBase.z[s], `expandingNormalScores causality z[${s}]`);
      assertBitExact(rMut.count[s], rBase.count[s], `expandingNormalScores causality count[${s}]`);
    }
  });

  add('T2-REQ01-04', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // Constant / zero-volatility price series: P[t] = 100, impliedVolPct = null
    const flatPrices = new Array(80).fill(100.0);
    const vol = MathStats.computeCausalVol(flatPrices, null, 5, 20);
    for (let t = 25; t < 80; t++) {
      assertApproxEq(vol.rvAnn[t], 0.0, 1e-12, `Flat price rvAnn[${t}] === 0`);
      assertApproxEq(vol.downAnn[t], 0.0, 1e-12, `Flat price downAnn[${t}] === 0`);
      assertFinite(vol.sigH[t], `Flat price sigH[${t}] finite`);
      assert.ok(vol.sigH[t] >= 0, `Flat price sigH[${t}] >= 0`);
    }
  });

  add('T2-REQ01-05', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // 1. T < N rank-deficient matrix (10 rows x 22 cols) -> shrunk cov MUST be strictly SPD
    const T = 10;
    const N = 22;
    const R = [];
    for (let t = 0; t < T; t++) {
      const row = [];
      for (let i = 0; i < N; i++) {
        row.push(0.015 * Math.sin((t + 1) * (i + 0.5)) + 0.005 * Math.cos(t * 2 + i));
      }
      R.push(row);
    }
    const lw5 = MathStats.ledoitWolfShrinkageCov(R, 5);
    assertInRange(lw5.delta, 0, 1, 'T<N lw5.delta');
    const sol = MathStats.choleskySolve(lw5.cov, Array(N).fill(1));
    assert.ok(Array.isArray(sol) && sol.length === N, 'T<N shrunk cov must be strictly SPD (Cholesky succeeds)');

    // 2. All-zero return matrix -> avgVar === 0, zero NaN
    const Z = Array.from({ length: 20 }, () => new Array(5).fill(0));
    const lwZero = MathStats.ledoitWolfShrinkageCov(Z, 5);
    assertApproxEq(lwZero.avgVar, 0.0, 1e-15, 'Zero returns avgVar === 0');
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        assertFinite(lwZero.cov[i][j], `Zero returns cov[${i}][${j}]`);
      }
    }

    // 3. Horizon shrinkage monotonicity: larger H reduces T_eff = T/H -> delta(H=10) >= delta(H=5) >= delta(H=1)
    const Rlong = [];
    for (let t = 0; t < 126; t++) {
      const row = [];
      for (let i = 0; i < 10; i++) {
        row.push(0.01 * Math.sin(t * 0.7 + i * 1.1) + 0.008 * Math.cos(t * 0.31 - i));
      }
      Rlong.push(row);
    }
    const d1 = MathStats.ledoitWolfShrinkageCov(Rlong, 1).delta;
    const d5 = MathStats.ledoitWolfShrinkageCov(Rlong, 5).delta;
    const d10 = MathStats.ledoitWolfShrinkageCov(Rlong, 10).delta;
    assert.ok(d10 >= d5 - 1e-12 && d5 >= d1 - 1e-12, `Expected delta(H=10) >= delta(H=5) >= delta(H=1), got ${d10}, ${d5}, ${d1}`);
  });

  add('T2-REQ01-06', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);

    // 1. All-negative expected returns -> { w1: 0, w2: 0, cash: 1 }
    const allNeg = MathStats.solveTwoZoneHalfKellyQP(-0.02, -0.03, 0.04, 0.05, 0.01);
    assertApproxEq(allNeg.w1, 0, 1e-12, 'allNeg.w1');
    assertApproxEq(allNeg.w2, 0, 1e-12, 'allNeg.w2');
    assertApproxEq(allNeg.cash, 1, 1e-12, 'allNeg.cash');

    // 2. Single-zone negative -> avoided zone exact 0
    const usOnly = MathStats.solveTwoZoneHalfKellyQP(0.02, -0.01, 0.04, 0.05, 0.015);
    assert.ok(usOnly.w1 > 0, 'usOnly.w1 > 0');
    assertApproxEq(usOnly.w2, 0, 1e-12, 'usOnly.w2 === 0');
    assertApproxEq(usOnly.w1 + usOnly.w2 + usOnly.cash, 1, 1e-12, 'usOnly sum');

    const euOnly = MathStats.solveTwoZoneHalfKellyQP(-0.015, 0.025, 0.04, 0.05, 0.015);
    assertApproxEq(euOnly.w1, 0, 1e-12, 'euOnly.w1 === 0');
    assert.ok(euOnly.w2 > 0, 'euOnly.w2 > 0');

    // 3. Cap saturation -> w1 + w2 === 1, cash === 0
    const cap = MathStats.solveTwoZoneHalfKellyQP(0.5, 0.4, 0.04, 0.04, 0.01);
    assertApproxEq(cap.w1 + cap.w2, 1.0, 1e-9, 'cap saturation w1+w2===1');
    assertApproxEq(cap.cash, 0.0, 1e-9, 'cap saturation cash===0');

    // 4. Near-collinear corr = 0.9999 -> finite, valid simplex
    const col = MathStats.solveTwoZoneHalfKellyQP(0.02, 0.019, 0.04, 0.04, 0.04 * 0.9999);
    assertInRange(col.w1, 0, 1, 'collinear.w1');
    assertInRange(col.w2, 0, 1, 'collinear.w2');
    assertApproxEq(col.w1 + col.w2 + col.cash, 1.0, 1e-9, 'collinear sum');

    // 5. 1x1 Risk Budgeting -> w = [1], RC = [1]
    const rb1 = MathStats.solveRiskBudgeting([[0.04]], [1.0]);
    assert.equal(rb1.converged, true);
    assertRiskBudgetKKT([[0.04]], rb1.weights, [1.0], 1e-6, '1x1 RB');
  });

  // =========================================================================
  // REQ-02 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ02-01', ({ mtsRoot }) => {
    const ds = loadDemoDataset(mtsRoot);
    for (const [id, arr] of Object.entries(ds.prices)) {
      for (let i = 0; i < arr.length; i++) {
        assert.ok(typeof arr[i] === 'number' && Number.isFinite(arr[i]) && arr[i] > 0, `Demo price ${id}[${i}] invalid: ${arr[i]}`);
      }
    }
    for (const posKey of ['VIX', 'VIX3M', 'V2X', 'US_HY_OAS', 'EU_HY_OAS', 'SPW', 'SKEW']) {
      const arr = ds.macro[posKey];
      assert.ok(Array.isArray(arr), `Demo missing ${posKey}`);
      for (let i = 0; i < arr.length; i++) {
        assert.ok(typeof arr[i] === 'number' && Number.isFinite(arr[i]) && arr[i] > 0, `Demo ${posKey}[${i}] must be > 0, got ${arr[i]}`);
      }
    }
  });

  add('T2-REQ02-02', ({ mtsRoot }) => {
    const ds = loadDemoDataset(mtsRoot);
    for (let i = 0; i < ds.dates.length; i++) {
      const d = new Date(`${ds.dates[i]}T00:00:00Z`);
      const dow = d.getUTCDay();
      assert.ok(dow !== 0 && dow !== 6, `Demo date ${ds.dates[i]} falls on weekend (dow=${dow})`);
      if (i > 0) {
        assert.ok(ds.dates[i] > ds.dates[i - 1], `Demo dates not strictly ascending at ${i}: ${ds.dates[i - 1]} -> ${ds.dates[i]}`);
      }
    }
  });

  add('T2-REQ02-03', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadDemoDataset(mtsRoot);
    const v4 = QuantV4.computeAllV4(ds, Config, MathStats);
    const minActive = Math.min(...v4.portfolio.activeCountRaw.slice(v4.backtestStartIdx));
    const spxZeroPct = v4.assets.SPX.backtest.stats.zeroExposureDaysPct;
    assert.ok(
      spxZeroPct > 0 || minActive < 22,
      `Demo dataset should exercise genuine avoidance/reduced-exposure regimes (spxZeroPct=${spxZeroPct}, minActive=${minActive})`
    );
  });

  add('T2-REQ02-04', ({ mtsRoot }) => {
    const { result, dataset } = getCachedDefaultV4(mtsRoot);
    // Real asymmetric holidays verified on bbg-snapshot.js:
    // 2022-01-17 (MLK Day: US flat, EU moves) and 2022-04-18 (Easter Monday: EU flat, US moves)
    const mlkIdx = dataset.dates.indexOf('2022-01-17');
    const easterIdx = dataset.dates.indexOf('2022-04-18');
    assert.ok(mlkIdx > 261 && easterIdx > 261, 'Holiday anchor dates must exist in snapshot');
    for (const idx of [mlkIdx, easterIdx]) {
      for (const [id, asset] of Object.entries(result.assets)) {
        assertFinite(asset.muHat[idx], `${id}.muHat on holiday ${dataset.dates[idx]}`);
        assertFinite(asset.sigH[idx], `${id}.sigH on holiday ${dataset.dates[idx]}`);
        assertFinite(asset.wRaw[idx], `${id}.wRaw on holiday ${dataset.dates[idx]}`);
      }
      assertFinite(result.zones.wUSRaw[idx], `zones.wUSRaw on holiday ${dataset.dates[idx]}`);
      assertFinite(result.zones.wEURaw[idx], `zones.wEURaw on holiday ${dataset.dates[idx]}`);
      assertFinite(result.portfolio.totalEquityRaw[idx], `portfolio.totalEquityRaw on holiday ${dataset.dates[idx]}`);
    }
  });

  add('T2-REQ02-05', ({ mtsRoot }) => {
    const ds = loadRealDataset(mtsRoot);
    for (const idx of [0, 261, 1542]) {
      for (const [id, arr] of Object.entries(ds.prices)) {
        assert.ok(Number.isFinite(arr[idx]) && arr[idx] > 0, `Snapshot ${id}[${idx}] valid`);
      }
      for (const [mk, arr] of Object.entries(ds.macro)) {
        assertFinite(arr[idx], `Snapshot macro ${mk}[${idx}]`);
      }
    }
    // Also verify V4 dataHealth.naCount === 0
    const { result } = getCachedDefaultV4(mtsRoot);
    assert.equal(result.dataHealth.naCount, 0);
  });

  add('T2-REQ02-06', ({ mtsRoot }) => {
    const demo = loadDemoDataset(mtsRoot);
    const real = loadRealDataset(mtsRoot);
    const demoUsMed = median(demo.macro.US_HY_OAS);
    const demoEuMed = median(demo.macro.EU_HY_OAS);
    const realUsMed = median(real.macro.US_HY_OAS);
    const realEuMed = median(real.macro.EU_HY_OAS);
    assertInRange(demoUsMed, 1.5, 8.0, `Demo US_HY_OAS median (Bloomberg real=${realUsMed})`);
    assertInRange(demoEuMed, 1.5, 8.0, `Demo EU_HY_OAS median (Bloomberg real=${realEuMed})`);
    assert.ok(demoUsMed < 20 && demoEuMed < 20, 'Demo HY OAS must NEVER be in bps (300+)');
  });

  // =========================================================================
  // REQ-03 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ03-01', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must exist');
    const csv = [
      'Date;SPX Index;SXXP Index;VIX Index;LF98OAS Index',
      '02/01/2024;4742,83;478,51;13,20;3,25',
      '03/01/2024;#N/A N/A;474,40;#N/A Requesting Data...;3,31',
      '04/01/2024;#VALUE!;N/A;-;--',
      '05/01/2024;4697,24;;13,35;3,29',
    ].join('\n');
    const ds = Parser.parseCsvText(csv, 'na_sentinels.csv', Config);
    assert.equal(ds.dates.length, 4);
    // Causal forward-fill after #N/A / #VALUE! / blank tokens
    assertApproxEq(ds.prices.SPX[1], 4742.83, 1e-9, 'SPX forward-fill on #N/A N/A');
    assertApproxEq(ds.prices.SPX[2], 4742.83, 1e-9, 'SPX forward-fill on #VALUE!');
    assertApproxEq(ds.prices.SPX[3], 4697.24, 1e-9, 'SPX restored on valid row');
    assertApproxEq(ds.prices.SXXP[2], 474.4, 1e-9, 'SXXP forward-fill on N/A');
    assertApproxEq(ds.prices.SXXP[3], 474.4, 1e-9, 'SXXP forward-fill on blank');
    assertApproxEq(ds.macro.VIX[1], 13.2, 1e-9, 'VIX forward-fill on #N/A Requesting Data...');
    assertApproxEq(ds.macro.US_HY_OAS[2], 3.31, 1e-9, 'US_HY_OAS forward-fill on --');
  });

  add('T2-REQ03-02', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must exist');
    const csv =
      '\ufeff' +
      [
        '"Date";"SPX Index";"SXXP Index";"LF98OAS Index"',
        '02/01/2024;4 742,83;478,51;3,25',
        '15/01/2024;4 783,83;476,76;3,18',
      ].join('\r\n') +
      '\r\n';
    const ds = Parser.parseCsvText(csv, 'fr_edge.csv', Config);
    assert.deepEqual(ds.dates, ['2024-01-02', '2024-01-15']);
    assertApproxEq(ds.prices.SPX[0], 4742.83, 1e-9, 'Space thousands separator FR');
    assertApproxEq(ds.prices.SPX[1], 4783.83, 1e-9, 'CRLF + DD/MM/YYYY');
    assertApproxEq(ds.macro.US_HY_OAS[1], 3.18, 1e-9, 'Comma decimal');
  });

  add('T2-REQ03-03', ({ mtsRoot }) => {
    const { Config, Parser, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const full = buildSyntheticDataset(Config, { scenario: 'neutral', nDays: 360, seed: 303 });
    const csv = datasetToBloombergCsv(full, Config, {
      locale: 'fr',
      includeAssets: ['SPX', 'US_IT', 'US_FIN', 'US_CS'],
      includeMacro: [],
      includeBreadth: false,
    });
    const ds = Parser.parseCsvText(csv, 'partial_4assets.csv', Config);
    assert.equal(ds.meta.matchedAssetsCount, 4);
    assert.equal(Object.keys(ds.prices).length, 4);

    const v4 = QuantV4.computeAllV4(ds, Config, MathStats, { startDate: '2022-01-01', horizon: 5 });
    assertFinite(v4.assets.SPX.muHat[v4.lastValidIdx], 'Partial CSV SPX muHat');
    assertNoNaNArray(v4.portfolio.totalEquityRaw, 'Partial CSV totalEquityRaw', { startIdx: v4.backtestStartIdx });
  });

  add('T2-REQ03-04', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must exist');
    const csv = [
      'Export Bloomberg Terminal - Market Timing Screener',
      'Généré le 01/12/2026',
      'Date;SPX Index;SXXP Index',
      '15/01/2024;4783,83;476,76',
      'Note interne;foo;bar',
      '03/01/2024;4704,81;474,40',
      '02/01/2024;4742,83;478,51',
    ].join('\n');
    const ds = Parser.parseCsvText(csv, 'unsorted_noisy.csv', Config);
    assert.deepEqual(ds.dates, ['2024-01-02', '2024-01-03', '2024-01-15']);
    assertApproxEq(ds.prices.SPX[0], 4742.83, 1e-9, 'Sorted first SPX');
    assertApproxEq(ds.prices.SPX[2], 4783.83, 1e-9, 'Sorted last SPX');
  });

  add('T2-REQ03-05', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must exist');

    // Empty string
    assert.throws(() => Parser.parseCsvText('', 'empty.csv', Config), Error, 'Empty CSV must throw');
    // Header-only (zero valid dates)
    assert.throws(
      () => Parser.parseCsvText('Date;SPX Index;SXXP Index\n', 'header_only.csv', Config),
      (err) => err instanceof Error && /date/i.test(err.message),
      'Header-only CSV must throw French date error'
    );
    // Unrecognized tickers only
    assert.throws(
      () => Parser.parseCsvText('Date;FOO_UNKNOWN;BAR_UNKNOWN\n02/01/2024;100;200\n', 'unknown.csv', Config),
      (err) => err instanceof Error && /colonne|ticker|indice|secteur|valide/i.test(err.message),
      'Unknown-ticker CSV must throw clear French error'
    );
  });

  add('T2-REQ03-06', async ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    const prevXlsx = global.XLSX;
    try {
      delete global.XLSX;
      const mockXlsxFile = {
        name: 'bloomberg_offline.xlsx',
        async arrayBuffer() {
          return new ArrayBuffer(16);
        },
        async text() {
          return '';
        },
      };
      await assert.rejects(
        () => Parser.parseFile(mockXlsxFile, Config),
        (err) => {
          assert.ok(err instanceof Error);
          assert.notEqual(err.name, 'ReferenceError', 'Must NOT throw raw ReferenceError');
          assert.match(err.message, /csv|hors.?ligne|SheetJS|XLSX/i, `Error message should guide offline CSV usage: ${err.message}`);
          return true;
        }
      );
    } finally {
      if (prevXlsx !== undefined) global.XLSX = prevXlsx;
    }
  });
}

module.exports = { register };
