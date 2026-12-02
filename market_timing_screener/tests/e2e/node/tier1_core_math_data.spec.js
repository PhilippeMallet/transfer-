'use strict';

const assert = require('node:assert/strict');
const {
  loadCoreModules,
  loadMathStats,
  loadBrowserNamespace,
  loadRealDataset,
  loadDemoDataset,
} = require('../helpers/mts-loader');
const {
  assertFinite,
  assertApproxEq,
  assertInRange,
  assertSymmetricCorrMatrix,
  assertRiskBudgetKKT,
  median,
} = require('../helpers/assertions');
const { datasetToBloombergCsv } = require('../helpers/fixtures');

function register(add) {
  // =========================================================================
  // REQ-01 (F02): Causal Math & Statistical Primitives (window.MTS.MathStats)
  // =========================================================================

  add('T1-REQ01-01', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    assertApproxEq(MathStats.normCdf(0), 0.5, 1e-12, 'normCdf(0)');
    assertApproxEq(MathStats.normInv(0.5), 0.0, 1e-12, 'normInv(0.5)');

    // High-precision reference quantiles of standard normal distribution
    const refs = [
      [0.001, -3.090232306167813],
      [0.025, -1.959963984540054],
      [0.05, -1.6448536269514722],
      [0.16, -0.994457883209753],
      [0.84, 0.994457883209753],
      [0.95, 1.6448536269514722],
      [0.975, 1.959963984540054],
      [0.999, 3.090232306167813],
    ];
    for (const [p, zExpected] of refs) {
      const z = MathStats.normInv(p);
      assertApproxEq(z, zExpected, 1e-8, `normInv(${p})`);
      const pBack = MathStats.normCdf(z);
      assertApproxEq(pBack, p, 1e-7, `normCdf(normInv(${p})) round-trip`);
    }
    // Symmetry: Phi(-x) + Phi(x) = 1
    for (const x of [0.5, 1.25, 2.5, 3.5]) {
      assertApproxEq(MathStats.normCdf(-x) + MathStats.normCdf(x), 1.0, 1e-7, `normCdf symmetry(${x})`);
    }
  });

  add('T1-REQ01-02', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // 3x3 analytical SPD system: A = [[4,12,-16],[12,37,-43],[-16,-43,98]], x_true = [1, -2, 3]
    const A3 = [
      [4, 12, -16],
      [12, 37, -43],
      [-16, -43, 98],
    ];
    const xTrue3 = [1, -2, 3];
    const b3 = A3.map((row) => row.reduce((acc, a, j) => acc + a * xTrue3[j], 0));
    const x3 = MathStats.choleskySolve(A3, b3);
    assert.ok(Array.isArray(x3) && x3.length === 3, 'choleskySolve 3x3 must return length-3 array');
    for (let i = 0; i < 3; i++) {
      assertApproxEq(x3[i], xTrue3[i], 1e-10, `choleskySolve 3x3 x[${i}]`);
    }

    // 7x7 Ridge normal equations: A = X^T X + lambda * I
    const nRows = 40;
    const pCols = 7;
    const X = [];
    for (let r = 0; r < nRows; r++) {
      const row = [1.0];
      for (let c = 1; c < pCols; c++) {
        row.push(Math.sin((r + 1) * (c + 0.7)) + 0.3 * Math.cos((r + 2) * c));
      }
      X.push(row);
    }
    const A7 = Array.from({ length: pCols }, () => new Array(pCols).fill(0));
    for (let i = 0; i < pCols; i++) {
      for (let j = 0; j < pCols; j++) {
        let s = 0;
        for (let r = 0; r < nRows; r++) s += X[r][i] * X[r][j];
        A7[i][j] = s + (i === j ? 2.5 : 0);
      }
    }
    const xTrue7 = [0.2, -0.5, 0.8, -0.1, 0.4, -0.3, 0.6];
    const b7 = A7.map((row) => row.reduce((acc, a, j) => acc + a * xTrue7[j], 0));
    const x7 = MathStats.choleskySolve(A7, b7);
    assert.ok(Array.isArray(x7) && x7.length === 7, 'choleskySolve 7x7 must return length-7 array');
    let maxRes = 0;
    for (let i = 0; i < 7; i++) {
      const ax = A7[i].reduce((acc, a, j) => acc + a * x7[j], 0);
      maxRes = Math.max(maxRes, Math.abs(ax - b7[i]));
      assertApproxEq(x7[i], xTrue7[i], 1e-10, `choleskySolve 7x7 x[${i}]`);
    }
    assert.ok(maxRes < 1e-10, `choleskySolve residual ${maxRes} >= 1e-10`);
  });

  add('T1-REQ01-03', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // Strictly ascending series of length 60, minObs = 30
    const asc = Array.from({ length: 60 }, (_, i) => i + 1);
    const res = MathStats.expandingNormalScores(asc, 30);
    assert.ok(res && Array.isArray(res.z) && Array.isArray(res.rank) && Array.isArray(res.count));
    assert.equal(res.z.length, 60);

    for (let t = 0; t < 29; t++) {
      assert.equal(res.z[t], null, `expandingNormalScores warmup z[${t}] must be null`);
    }
    for (let t = 29; t < 60; t++) {
      assert.equal(res.count[t], t + 1, `expandingNormalScores count[${t}]`);
      assertFinite(res.z[t], `expandingNormalScores z[${t}]`);
      assert.ok(res.z[t] > 0, `Max element in ascending series must have positive normal score at t=${t}`);
      if (t > 29) {
        // As sample size grows, max quantile n/(n+1) increases -> z strictly increases
        assert.ok(
          res.z[t] > res.z[t - 1],
          `expandingNormalScores on ascending series must strictly increase: z[${t}]=${res.z[t]} <= z[${t - 1}]=${res.z[t - 1]}`
        );
      }
    }

    // Exact median symmetry: odd window of 31 elements with last value == exact median (0)
    const sym = [];
    for (let k = 1; k <= 15; k++) {
      sym.push(-k);
      sym.push(k);
    }
    sym.push(0); // 31st element (idx 30) is exact median
    const symRes = MathStats.expandingNormalScores(sym, 30);
    assertApproxEq(symRes.z[30], 0.0, 1e-9, 'Median of odd-length window must map to z=0');
  });

  add('T1-REQ01-04', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // 100-day alternating return series (~16% annualized vol) + 22% implied vol
    const prices = [100];
    const iv = [22];
    for (let t = 1; t < 100; t++) {
      const r = t % 2 === 0 ? 0.011 : -0.0095;
      prices.push(prices[t - 1] * (1 + r));
      iv.push(20 + 2 * Math.sin(t / 5));
    }
    const vol5 = MathStats.computeCausalVol(prices, iv, 5, 20);
    const vol10 = MathStats.computeCausalVol(prices, iv, 10, 20);

    for (const k of ['rvAnn', 'downAnn', 'ivAnn', 'sigH']) {
      assert.ok(Array.isArray(vol5[k]) && vol5[k].length === 100, `computeCausalVol.${k} length`);
    }

    for (let t = 30; t < 100; t++) {
      assertFinite(vol5.rvAnn[t], `rvAnn[${t}]`);
      assertFinite(vol5.downAnn[t], `downAnn[${t}]`);
      assertFinite(vol5.ivAnn[t], `ivAnn[${t}]`);
      assertFinite(vol5.sigH[t], `sigH5[${t}]`);
      assert.ok(vol5.rvAnn[t] > 0 && vol5.downAnn[t] > 0 && vol5.sigH[t] > 0, `Positive vol expected at t=${t}`);
      assertApproxEq(vol5.ivAnn[t], iv[t] / 100, 1e-12, `ivAnn[${t}] == iv/100`);
      // Exact horizon scaling: sqrt(10/252) / sqrt(5/252) === sqrt(2)
      assertApproxEq(
        vol10.sigH[t] / vol5.sigH[t],
        Math.SQRT2,
        1e-12,
        `sigH(H=10)/sigH(H=5) === sqrt(2) at t=${t}`
      );
    }
  });

  add('T1-REQ01-05', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);
    // 80 x 6 synthetic correlated return matrix
    const T = 80;
    const N = 6;
    const R = [];
    for (let t = 0; t < T; t++) {
      const f = 0.02 * Math.sin(t * 0.37) + 0.015 * Math.cos(t * 0.19);
      const row = [];
      for (let i = 0; i < N; i++) {
        row.push((0.6 + 0.05 * i) * f + 0.012 * Math.sin((t + 3) * (i + 1.3)));
      }
      R.push(row);
    }

    const lw = MathStats.ledoitWolfShrinkageCov(R, 5);
    assertInRange(lw.delta, 0, 1, 'ledoitWolf.delta');
    assertFinite(lw.avgVar, 'ledoitWolf.avgVar');
    assert.ok(lw.avgVar > 0, 'ledoitWolf.avgVar > 0');

    // Exact shrinkage target identity: cov = (1 - delta) * sampleCov + delta * avgVar * I
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const expected = (1 - lw.delta) * lw.sampleCov[i][j] + (i === j ? lw.delta * lw.avgVar : 0);
        assertApproxEq(lw.cov[i][j], expected, 1e-12, `LW shrinkage identity [${i},${j}]`);
        assertApproxEq(lw.cov[i][j], lw.cov[j][i], 1e-12, `LW symmetry [${i},${j}]`);
      }
    }
    // SPD verified via Cholesky
    const sol = MathStats.choleskySolve(lw.cov, Array(N).fill(1));
    assert.ok(Array.isArray(sol) && sol.length === N, 'LW shrunk covariance must be SPD');
    assertSymmetricCorrMatrix(lw.corr, N, 'LW.corr');
  });

  add('T1-REQ01-06', ({ mtsRoot }) => {
    const MathStats = loadMathStats(mtsRoot);

    // 1. Interior 2-Zone Half-Kelly QP: mu = [0.008, 0.006], Sigma = [[0.04, 0.012], [0.012, 0.05]]
    const mu1 = 0.008;
    const mu2 = 0.006;
    const s11 = 0.04;
    const s22 = 0.05;
    const s12 = 0.012;
    const det = s11 * s22 - s12 * s12;
    // Exact unconstrained Half-Kelly: 0.5 * Sigma^-1 * mu
    const w1Exact = (0.5 * (s22 * mu1 - s12 * mu2)) / det;
    const w2Exact = (0.5 * (-s12 * mu1 + s11 * mu2)) / det;
    const qp = MathStats.solveTwoZoneHalfKellyQP(mu1, mu2, s11, s22, s12);
    assertApproxEq(qp.w1, w1Exact, 1e-10, '2-Zone QP interior w1');
    assertApproxEq(qp.w2, w2Exact, 1e-10, '2-Zone QP interior w2');
    assertApproxEq(qp.w1 + qp.w2 + qp.cash, 1.0, 1e-12, '2-Zone QP sum');

    // Objective optimality over dense feasible simplex grid
    const obj = (a, b) => a * mu1 + b * mu2 - (a * a * s11 + 2 * a * b * s12 + b * b * s22);
    const fOpt = obj(qp.w1, qp.w2);
    for (let i = 0; i <= 40; i++) {
      for (let j = 0; j <= 40 - i; j++) {
        const fCand = obj(i / 40, j / 40);
        assert.ok(fOpt >= fCand - 1e-10, `QP suboptimal vs (${i / 40},${j / 40}): ${fOpt} < ${fCand}`);
      }
    }

    // 2. Spinu/Roncalli Risk Budgeting KKT verification
    const cov3 = [
      [0.04, 0.025, 0.005],
      [0.025, 0.04, 0.005],
      [0.005, 0.005, 0.03],
    ];
    const budgets = [0.5, 0.3, 0.2];
    const rb = MathStats.solveRiskBudgeting(cov3, budgets, 60, 1e-8);
    assert.equal(rb.converged, true, 'solveRiskBudgeting must converge');
    assertRiskBudgetKKT(cov3, rb.weights, budgets, 1e-5, 'solveRiskBudgeting 3x3');

    // 3. PCA Diagnostics on 3x3 correlation matrix
    const corr3 = [
      [1.0, 0.8, -0.2],
      [0.8, 1.0, -0.2],
      [-0.2, -0.2, 1.0],
    ];
    const pca = MathStats.computePCADiagnostics(corr3, rb.weights, rb.riskContributions);
    assert.equal(pca.eigenvalues.length, 3);
    const eigSum = pca.eigenvalues.reduce((a, b) => a + b, 0);
    assertApproxEq(eigSum, 3.0, 1e-7, 'PCA trace == N');
    assertApproxEq(pca.pc1Absorption, pca.eigenvalues[0] / eigSum, 1e-7, 'pc1Absorption == lambda1 / sum');
    assertInRange(pca.pc1Absorption, 1 / 3, 1.0, 'pc1Absorption');
    assert.ok(pca.diversificationRatio >= 1.0 - 1e-9, 'PCA DR >= 1');

    // 4. computeExtendedCurveStats on known deterministic synthetic curve
    // 253 dates (252 daily steps): first 126 steps +0.1%, next 63 steps -0.2%, last 63 steps +0.15%
    const curve = [100];
    const dates = [];
    const exposures = [];
    const d0 = new Date('2023-01-02T00:00:00Z');
    for (let i = 0; i < 253; i++) {
      const dd = new Date(d0.getTime() + i * 86400000);
      dates.push(dd.toISOString().slice(0, 10));
      exposures.push(i < 50 ? 0.0 : 0.8);
      if (i > 0) {
        const r = i <= 126 ? 0.001 : i <= 189 ? -0.002 : 0.0015;
        curve.push(curve[i - 1] * (1 + r));
      }
    }
    const st = MathStats.computeExtendedCurveStats(curve, dates, exposures);
    const expectedTotRet = (curve[252] / curve[0] - 1) * 100;
    assertApproxEq(st.totalReturnPct, expectedTotRet, 1e-6, 'CurveStats.totalReturnPct');
    // Peak at idx 126, trough at idx 189: exact MaxDD = (1 - 0.002)^63 - 1
    const expectedMaxDD = (Math.pow(0.998, 63) - 1) * 100;
    assertApproxEq(st.maxDrawdownPct, expectedMaxDD, 1e-4, 'CurveStats.maxDrawdownPct');
    assertFinite(st.cagrPct, 'CurveStats.cagrPct');
    assertFinite(st.annVolPct, 'CurveStats.annVolPct');
    assertFinite(st.sharpe, 'CurveStats.sharpe');
    assertFinite(st.sortino, 'CurveStats.sortino');
    assert.ok(st.zeroExposureDaysPct > 15 && st.zeroExposureDaysPct < 25, 'zeroExposureDaysPct ~ 50/253');
  });

  // =========================================================================
  // REQ-02 (F03): Demo Dataset Alignment & Bloomberg Unit Parity
  // =========================================================================

  add('T1-REQ02-01', ({ mtsRoot }) => {
    const ds = loadDemoDataset(mtsRoot);
    assert.ok(Array.isArray(ds.dates), 'Demo dates must be an array');
    assertInRange(ds.dates.length, 1500, 1560, 'Demo dates.length (2021-2026 ~1543)');
    assert.ok(ds.dates[0] <= '2021-01-05', `Demo start date expected early Jan 2021, got ${ds.dates[0]}`);
    assert.ok(ds.dates[ds.dates.length - 1] >= '2026-11-25', `Demo end date expected ~2026-12-01, got ${ds.dates[ds.dates.length - 1]}`);

    let warmupCount = 0;
    let backtestCount = 0;
    for (let i = 0; i < ds.dates.length; i++) {
      assert.match(ds.dates[i], /^\d{4}-\d{2}-\d{2}$/, `ISO date format at ${i}`);
      if (i > 0) assert.ok(ds.dates[i] > ds.dates[i - 1], `Strictly ascending dates at ${i}`);
      if (ds.dates[i] < '2022-01-01') warmupCount++;
      else backtestCount++;
    }
    assert.ok(warmupCount >= 240, `Expected full 2021 warmup (>=240 sessions), got ${warmupCount}`);
    assert.ok(backtestCount >= 1250, `Expected 2022-2026 backtest (>=1250 sessions), got ${backtestCount}`);
  });

  add('T1-REQ02-02', ({ mtsRoot }) => {
    const { Config } = loadCoreModules(mtsRoot);
    const ds = loadDemoDataset(mtsRoot);
    assert.equal(Config.UNIVERSE.length, 25);
    for (const asset of Config.UNIVERSE) {
      const arr = ds.prices[asset.id];
      assert.ok(Array.isArray(arr), `Demo missing price series for ${asset.id}`);
      assert.equal(arr.length, ds.dates.length, `Demo price length mismatch for ${asset.id}`);
      for (let i = 0; i < arr.length; i++) {
        assert.ok(
          typeof arr[i] === 'number' && Number.isFinite(arr[i]) && arr[i] > 0,
          `Demo ${asset.id}[${i}] must be positive finite, got ${arr[i]}`
        );
      }
    }
  });

  add('T1-REQ02-03', ({ mtsRoot }) => {
    const ds = loadDemoDataset(mtsRoot);
    const expectedMacro = ['VIX', 'VIX3M', 'V2X', 'US_HY_OAS', 'EU_HY_OAS', 'SPW', 'SKEW', 'US10Y', 'DE10Y'];
    for (const key of expectedMacro) {
      const arr = ds.macro && ds.macro[key];
      assert.ok(Array.isArray(arr), `Demo missing macro series "${key}"`);
      assert.equal(arr.length, ds.dates.length, `Demo macro "${key}" length mismatch`);
      for (let i = 0; i < arr.length; i++) {
        assertFinite(arr[i], `Demo.macro.${key}[${i}]`);
      }
    }
  });

  add('T1-REQ02-04', ({ mtsRoot }) => {
    const ds = loadDemoDataset(mtsRoot);
    const checkBounds = (key, minAllowed, maxAllowed, medMin, medMax) => {
      const arr = ds.macro && ds.macro[key];
      assert.ok(Array.isArray(arr) && arr.length > 0, `Demo missing macro ${key}`);
      const mn = Math.min(...arr);
      const mx = Math.max(...arr);
      const med = median(arr);
      assert.ok(mn >= minAllowed && mx <= maxAllowed, `Demo ${key} range [${mn}, ${mx}] outside [${minAllowed}, ${maxAllowed}]`);
      if (medMin != null && medMax != null) {
        assertInRange(med, medMin, medMax, `Demo ${key} median`);
      }
    };
    // Bloomberg unit parity: HY OAS strictly in percentage points (NOT 300+ bps!)
    checkBounds('US_HY_OAS', 1.0, 15.0, 2.0, 7.0);
    checkBounds('EU_HY_OAS', 1.0, 15.0, 2.0, 7.0);
    checkBounds('VIX', 8.0, 85.0, 12.0, 32.0);
    checkBounds('VIX3M', 8.0, 85.0, 13.0, 35.0);
    checkBounds('V2X', 8.0, 85.0, 12.0, 35.0);
    checkBounds('SKEW', 100.0, 200.0, 115.0, 175.0);
    checkBounds('US10Y', -1.5, 9.0, 0.5, 6.5);
    checkBounds('DE10Y', -1.5, 9.0, -0.5, 5.5);
  });

  add('T1-REQ02-05', ({ mtsRoot }) => {
    const { Config, Demo } = loadCoreModules(mtsRoot);
    const ds1 = Demo.generateDemoDataset(Config);
    const ds2 = Demo.generateDemoDataset(Config);

    assert.equal(ds1.isDemo, true, 'Demo dataset must set isDemo: true');
    for (const fk of ['SPX', 'SX5P', 'SXXP']) {
      assert.ok(ds1.breadth && ds1.breadth[fk], `Demo missing breadth for ${fk}`);
      for (const sub of ['gt20', 'gt50']) {
        const arr = ds1.breadth[fk][sub];
        assert.ok(Array.isArray(arr) && arr.length === ds1.dates.length, `Demo breadth.${fk}.${sub} length`);
        for (let i = 55; i < arr.length; i++) {
          assertInRange(arr[i], 0, 100, `Demo breadth.${fk}.${sub}[${i}]`);
        }
      }
    }
    // 100% deterministic across consecutive runs
    assert.deepEqual(ds1.dates, ds2.dates, 'Demo dates must be deterministic');
    assert.deepEqual(ds1.prices.SPX, ds2.prices.SPX, 'Demo SPX prices must be deterministic');
    assert.deepEqual(ds1.macro.US_HY_OAS, ds2.macro.US_HY_OAS, 'Demo US_HY_OAS must be deterministic');
  });

  add('T1-REQ02-06', ({ mtsRoot }) => {
    const ds = loadRealDataset(mtsRoot);
    assert.equal(ds.dates.length, 1543, 'Bloomberg snapshot exact session count');
    assert.equal(ds.dates[0], '2021-01-01');
    assert.equal(ds.dates[261], '2022-01-03');
    assert.equal(ds.dates[1542], '2026-12-01');
    assert.equal(Object.keys(ds.prices).length, 25);
    assert.equal(Object.keys(ds.macro).length, 9);
    assert.equal(Object.keys(ds.breadth).length, 3);
    assert.equal(ds.meta.emptyAssets.length, 0);
    assertApproxEq(ds.prices.SPX[1542], 7396.65, 1e-6, 'Snapshot SPX 2026-12-01');
    assertApproxEq(ds.prices.SXXP[1542], 647.59, 1e-6, 'Snapshot SXXP 2026-12-01');
  });

  // =========================================================================
  // REQ-03 (F04): Native Offline CSV Parser & French Asset Configuration
  // =========================================================================

  add('T1-REQ03-01', ({ mtsRoot }) => {
    const { Config } = loadCoreModules(mtsRoot);
    assert.equal(Config.GICS_SECTORS.length, 11);
    assert.equal(Config.UNIVERSE.length, 25);
    assert.equal(Config.MACRO_SERIES.length, 9);

    const utilSector = Config.GICS_SECTORS.find((s) => s.key === 'UTIL');
    assert.ok(utilSector, 'UTIL sector must exist');
    assert.equal(
      utilSector.shortName,
      'Collectivités',
      `UTIL.shortName must be French "Collectivités", got "${utilSector.shortName}"`
    );
    assert.ok(/Collectivit/i.test(utilSector.name), 'UTIL.name must be French');

    // ZERO English "Utilities" anywhere in GICS_SECTORS or UNIVERSE
    for (const s of Config.GICS_SECTORS) {
      assert.equal(/Utilities/i.test(`${s.name} ${s.shortName}`), false, `Found English "Utilities" in GICS ${s.key}`);
    }
    for (const a of Config.UNIVERSE) {
      assert.equal(/Utilities/i.test(`${a.name} ${a.shortName || ''}`), false, `Found English "Utilities" in UNIVERSE ${a.id}`);
    }
  });

  add('T1-REQ03-02', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must be exported (F04)');

    const csv = [
      'Date,SPX Index,SXXP Index,S5INFT Index,MXEU0IT Index,VIX Index,LF98OAS Index,SPX_GT20,SPX_GT50',
      '2024-01-02,4742.83,478.51,3397.12,185.44,13.20,3.25,74.5,81.2',
      '2024-01-03,4704.81,474.40,3361.90,182.10,14.04,3.31,68.0,78.5',
      '2024-01-04,4688.68,477.66,3345.05,183.75,14.13,3.34,64.2,76.1',
    ].join('\n');

    const ds = Parser.parseCsvText(csv, 'intl_sample.csv', Config);
    assert.deepEqual(ds.dates, ['2024-01-02', '2024-01-03', '2024-01-04']);
    assertApproxEq(ds.prices.SPX[0], 4742.83, 1e-9, 'SPX[0]');
    assertApproxEq(ds.prices.SXXP[2], 477.66, 1e-9, 'SXXP[2]');
    assertApproxEq(ds.prices.US_IT[1], 3361.90, 1e-9, 'US_IT[1]');
    assertApproxEq(ds.prices.EU_IT[2], 183.75, 1e-9, 'EU_IT[2]');
    assertApproxEq(ds.macro.VIX[1], 14.04, 1e-9, 'VIX[1]');
    assertApproxEq(ds.macro.US_HY_OAS[2], 3.34, 1e-9, 'US_HY_OAS[2]');
    assertApproxEq(ds.breadth.SPX.gt20[0], 74.5, 1e-9, 'SPX.gt20[0]');
    assertApproxEq(ds.breadth.SPX.gt50[2], 76.1, 1e-9, 'SPX.gt50[2]');
  });

  add('T1-REQ03-03', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must be exported (F04)');

    const csvFr =
      '\ufeff' +
      [
        'Date;SPX Index;SXXP Index;S5INFT Index;VIX Index;LF98OAS Index;GTDEM10Y Govt;SXXP_GT50',
        '02/01/2024;4742,83;478,51;3397,12;13,20;3,25;-0,124;62,5',
        '03/01/2024;4704,81;474,40;3361,90;14,04;3,31;2,015;58,0',
        '15/01/2024;4783,83;476,76;3499,25;12,70;3,18;2,235;60,4',
      ].join('\n');

    const ds = Parser.parseCsvText(csvFr, 'export_fr.csv', Config);
    assert.deepEqual(ds.dates, ['2024-01-02', '2024-01-03', '2024-01-15']);
    assertApproxEq(ds.prices.SPX[0], 4742.83, 1e-9, 'FR SPX[0]');
    assertApproxEq(ds.prices.SXXP[2], 476.76, 1e-9, 'FR SXXP[2]');
    assertApproxEq(ds.macro.DE10Y[0], -0.124, 1e-9, 'FR negative DE10Y[0]');
    assertApproxEq(ds.macro.US_HY_OAS[1], 3.31, 1e-9, 'FR US_HY_OAS[1]');
    assertApproxEq(ds.breadth.SXXP.gt50[2], 60.4, 1e-9, 'FR SXXP.gt50[2]');
  });

  add('T1-REQ03-04', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    assert.equal(typeof Parser.parseCsvText, 'function', 'Parser.parseCsvText must be exported (F04)');

    const csv = [
      'Date;SPX Index;STOXX 600;S5INFT Index;MXEU0IT Index;SX86P Index;LF98OAS Index;LP01OAS Index;USGG10YR Index;GTDEM10Y Govt;VSTOXX;SPX_GT20;SXXP_GT50',
      '10/01/2024;4783,45;476,10;3450,00;190,25;122,40;3,22;3,55;4,03;2,19;13,80;70,1;65,2',
      '11/01/2024;4780,24;472,80;3465,50;189,10;121,15;3,24;3,58;3,98;2,21;14,10;69,4;64,0',
    ].join('\n');

    const ds = Parser.parseCsvText(csv, 'bbg_tickers.csv', Config);
    assert.ok(ds.prices.SPX && ds.prices.SXXP && ds.prices.US_IT && ds.prices.EU_IT && ds.prices.EU_RE);
    assertApproxEq(ds.prices.EU_RE[0], 122.4, 1e-9, 'SX86P -> EU_RE');
    assertApproxEq(ds.macro.US_HY_OAS[0], 3.22, 1e-9, 'LF98OAS -> US_HY_OAS');
    assertApproxEq(ds.macro.EU_HY_OAS[0], 3.55, 1e-9, 'LP01OAS -> EU_HY_OAS');
    assertApproxEq(ds.macro.US10Y[0], 4.03, 1e-9, 'USGG10YR -> US10Y');
    assertApproxEq(ds.macro.DE10Y[0], 2.19, 1e-9, 'GTDEM10Y -> DE10Y');
    assertApproxEq(ds.macro.V2X[1], 14.1, 1e-9, 'VSTOXX -> V2X');
    assertApproxEq(ds.breadth.SPX.gt20[0], 70.1, 1e-9, 'SPX_GT20');
    assertApproxEq(ds.breadth.SXXP.gt50[1], 64.0, 1e-9, 'SXXP_GT50');
  });

  add('T1-REQ03-05', async ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    const prevXlsx = global.XLSX;
    try {
      delete global.XLSX;
      const csvText = '\ufeffDate;SPX Index;SXXP Index;VIX Index\n02/01/2024;4742,83;478,51;13,20\n03/01/2024;4704,81;474,40;14,04\n';
      const mockCsvFile = {
        name: 'offline_import.csv',
        type: 'text/csv',
        async text() {
          return csvText;
        },
        async arrayBuffer() {
          return Buffer.from(csvText, 'utf8').buffer;
        },
      };
      const ds = await Parser.parseFile(mockCsvFile, Config);
      assert.equal(ds.dates.length, 2, 'parseFile must import .csv natively with XLSX undefined');
      assertApproxEq(ds.prices.SPX[0], 4742.83, 1e-9, 'Offline CSV SPX[0]');
      assertApproxEq(ds.macro.VIX[1], 14.04, 1e-9, 'Offline CSV VIX[1]');
    } finally {
      if (prevXlsx !== undefined) global.XLSX = prevXlsx;
    }
  });

  add('T1-REQ03-06', ({ mtsRoot }) => {
    const { Config, Parser } = loadCoreModules(mtsRoot);
    for (const fn of [
      'parseDateCell',
      'parseNumericCell',
      'extractTableFromRows',
      'parseRawSheets',
      'parseWorkbook',
      'parseFile',
      'parseCsvText',
    ]) {
      assert.equal(typeof Parser[fn], 'function', `Parser.${fn} must be a function`);
    }
    assert.equal(Parser.parseDateCell('15/03/2024'), '2024-03-15');
    assert.equal(Parser.parseNumericCell('12,34'), 12.34);
    assert.equal(Parser.parseNumericCell('#N/A N/A'), null);

    // Same-realm browser UMD verification across core + V4 data/math modules
    const mts = loadBrowserNamespace(mtsRoot, [
      'js/config.js',
      'js/parser.js',
      'js/demo-data.js',
      'js/bbg-snapshot.js',
      'js/math-stats.js',
    ]);
    assert.ok(mts.Config && mts.Parser && mts.Demo && mts.Snapshot && mts.MathStats, 'window.MTS.* UMD namespaces registered');
    assert.equal(typeof mts.Parser.parseCsvText, 'function', 'window.MTS.Parser.parseCsvText registered');
    assert.equal(Array.isArray(mts.Config.UNIVERSE), true, 'Same-realm Array check passes');
    assert.equal(mts.Config.UNIVERSE.length, Config.UNIVERSE.length);
  });
}

module.exports = { register };
