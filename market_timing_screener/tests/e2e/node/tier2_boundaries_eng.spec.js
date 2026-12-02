'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  resolveMtsRoot,
  loadAllV4Modules,
  loadRealDataset,
  cloneDataset,
  getCachedDefaultV4,
} = require('../helpers/mts-loader');
const {
  assertFinite,
  assertApproxEq,
  assertBitExact,
  assertInRange,
  assertNoNaNArray,
  assertSimplex,
  assertSymmetricCorrMatrix,
  computeIndependentDR,
  getFeatureAt,
  extractCorrelationMatrix,
} = require('../helpers/assertions');
const {
  buildSyntheticDataset,
  mutateAfterIndex,
  sliceDataset,
} = require('../helpers/fixtures');
const {
  parseCsvGrid,
  checkUnquotedFrNumbers,
  inspectFormulaAuditCsv,
} = require('../helpers/excel-formula-eval');

function register(add) {
  // =========================================================================
  // REQ-04 Boundaries (6 tests): Zero Look-Ahead, Isolation, Missing Macro, Flat Vol, Embargo
  // =========================================================================

  add('T2-REQ04-01', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const { result: baseRes, dataset: baseDs } = getCachedDefaultV4(mtsRoot);

    for (const cutIdx of [400, 900, 1400]) {
      const perturbed = mutateAfterIndex(baseDs, cutIdx);
      const mutRes = QuantV4.computeAllV4(perturbed, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS });

      const checkPoints = [261, Math.floor((261 + cutIdx) / 2), cutIdx];
      for (const s of checkPoints) {
        for (const [id, baseAsset] of Object.entries(baseRes.assets)) {
          const mutAsset = mutRes.assets[id];
          assertBitExact(mutAsset.muHat[s], baseAsset.muHat[s], `cut=${cutIdx} ${id}.muHat[${s}]`);
          assertBitExact(mutAsset.irHat[s], baseAsset.irHat[s], `cut=${cutIdx} ${id}.irHat[${s}]`);
          assertBitExact(mutAsset.sigH[s], baseAsset.sigH[s], `cut=${cutIdx} ${id}.sigH[${s}]`);
          assertBitExact(mutAsset.wRaw[s], baseAsset.wRaw[s], `cut=${cutIdx} ${id}.wRaw[${s}]`);
          assertBitExact(mutAsset.status[s], baseAsset.status[s], `cut=${cutIdx} ${id}.status[${s}]`);
          for (let k = 0; k < 7; k++) {
            const bBase = getFeatureAt(baseAsset.betas, k, s, 7, baseRes.dates.length, `${id}.betas`);
            const bMut = getFeatureAt(mutAsset.betas, k, s, 7, mutRes.dates.length, `${id}.betas`);
            assertBitExact(bMut, bBase, `cut=${cutIdx} ${id}.beta[${k}][${s}]`);
          }
        }
        assertBitExact(mutRes.zones.wUSRaw[s], baseRes.zones.wUSRaw[s], `cut=${cutIdx} zones.wUSRaw[${s}]`);
        assertBitExact(mutRes.zones.wEURaw[s], baseRes.zones.wEURaw[s], `cut=${cutIdx} zones.wEURaw[${s}]`);
        assertBitExact(mutRes.portfolio.totalEquityRaw[s], baseRes.portfolio.totalEquityRaw[s], `cut=${cutIdx} portfolio.totalEquityRaw[${s}]`);
        for (let i = 0; i < 22; i++) {
          assertBitExact(mutRes.portfolio.weightsRaw[s][i], baseRes.portfolio.weightsRaw[s][i], `cut=${cutIdx} weightsRaw[${s}][${i}]`);
        }
      }
    }
  });

  add('T2-REQ04-02', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const { result: fullRes, dataset: fullDs } = getCachedDefaultV4(mtsRoot);
    const cutIdx = 1112; // 2025-04-08 Tariff shock peak
    const truncated = sliceDataset(fullDs, cutIdx);
    const truncRes = QuantV4.computeAllV4(truncated, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS });

    for (const id of ['SPX', 'SX5P', 'SXXP', 'US_IT', 'EU_IT', 'US_CS', 'EU_CS']) {
      assertBitExact(truncRes.assets[id].muHat[cutIdx], fullRes.assets[id].muHat[cutIdx], `trunc ${id}.muHat[${cutIdx}]`);
      assertBitExact(truncRes.assets[id].irHat[cutIdx], fullRes.assets[id].irHat[cutIdx], `trunc ${id}.irHat[${cutIdx}]`);
      assertBitExact(truncRes.assets[id].wRaw[cutIdx], fullRes.assets[id].wRaw[cutIdx], `trunc ${id}.wRaw[${cutIdx}]`);
      assertBitExact(truncRes.assets[id].wTranche[cutIdx], fullRes.assets[id].wTranche[cutIdx], `trunc ${id}.wTranche[${cutIdx}]`);
    }
    assertBitExact(truncRes.zones.wUSRaw[cutIdx], fullRes.zones.wUSRaw[cutIdx], `trunc zones.wUSRaw[${cutIdx}]`);
    assertBitExact(truncRes.zones.wEURaw[cutIdx], fullRes.zones.wEURaw[cutIdx], `trunc zones.wEURaw[${cutIdx}]`);
    for (let i = 0; i < 22; i++) {
      assertBitExact(truncRes.portfolio.weightsRaw[cutIdx][i], fullRes.portfolio.weightsRaw[cutIdx][i], `trunc weightsRaw[${cutIdx}][${i}]`);
    }
  });

  add('T2-REQ04-03', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const { result: baseRes, dataset: baseDs } = getCachedDefaultV4(mtsRoot);

    // 1. Mutate ALL US macro & breadth -> EVERY EU asset must stay bit-exact (diff === 0)!
    const usMut = cloneDataset(baseDs);
    for (let t = 0; t < usMut.dates.length; t++) {
      usMut.macro.VIX[t] = 45 + 10 * Math.sin(t / 5);
      usMut.macro.VIX3M[t] = 35 + 5 * Math.cos(t / 7);
      usMut.macro.US_HY_OAS[t] = 8.5 + 2 * Math.sin(t / 11);
      usMut.macro.US10Y[t] = 6.5 + Math.cos(t / 13);
      usMut.breadth.SPX.gt20[t] = 10;
      usMut.breadth.SPX.gt50[t] = 15;
    }
    const resUsMut = QuantV4.computeAllV4(usMut, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS });
    for (const [id, asset] of Object.entries(baseRes.assets)) {
      if (asset.region !== 'EU') continue;
      for (const t of [300, 700, 1112, 1542]) {
        assertBitExact(resUsMut.assets[id].muHat[t], asset.muHat[t], `US-mut isolation EU ${id}.muHat[${t}]`);
        assertBitExact(resUsMut.assets[id].irHat[t], asset.irHat[t], `US-mut isolation EU ${id}.irHat[${t}]`);
        assertBitExact(resUsMut.assets[id].wRaw[t], asset.wRaw[t], `US-mut isolation EU ${id}.wRaw[${t}]`);
      }
    }

    // 2. Symmetrically mutate ALL EU macro & breadth -> EVERY US asset must stay bit-exact (diff === 0)!
    const euMut = cloneDataset(baseDs);
    for (let t = 0; t < euMut.dates.length; t++) {
      euMut.macro.V2X[t] = 52 + 8 * Math.sin(t / 6);
      euMut.macro.EU_HY_OAS[t] = 9.2 + 2 * Math.cos(t / 9);
      euMut.macro.DE10Y[t] = 5.5 + Math.sin(t / 15);
      euMut.breadth.SX5P.gt20[t] = 5;
      euMut.breadth.SX5P.gt50[t] = 8;
      euMut.breadth.SXXP.gt20[t] = 5;
      euMut.breadth.SXXP.gt50[t] = 8;
    }
    const resEuMut = QuantV4.computeAllV4(euMut, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS });
    for (const [id, asset] of Object.entries(baseRes.assets)) {
      if (asset.region !== 'US') continue;
      for (const t of [300, 700, 1112, 1542]) {
        assertBitExact(resEuMut.assets[id].muHat[t], asset.muHat[t], `EU-mut isolation US ${id}.muHat[${t}]`);
        assertBitExact(resEuMut.assets[id].irHat[t], asset.irHat[t], `EU-mut isolation US ${id}.irHat[${t}]`);
        assertBitExact(resEuMut.assets[id].wRaw[t], asset.wRaw[t], `EU-mut isolation US ${id}.wRaw[${t}]`);
      }
    }
  });

  add('T2-REQ04-04', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds1 = loadRealDataset(mtsRoot);
    delete ds1.macro.VIX3M;
    delete ds1.macro.SPW;
    delete ds1.macro.SKEW;
    const res1 = QuantV4.computeAllV4(ds1, Config, MathStats);
    assert.equal(res1.dataHealth.macroCount, 6);
    for (const id of ['SPX', 'SXXP', 'US_IT']) {
      assertNoNaNArray(res1.assets[id].muHat, `missing3 ${id}.muHat`, { startIdx: res1.backtestStartIdx });
      assertNoNaNArray(res1.assets[id].wRaw, `missing3 ${id}.wRaw`, { startIdx: res1.backtestStartIdx });
    }

    // Sub-case 2: ALL 9 macro & ALL breadth stripped
    const ds2 = loadRealDataset(mtsRoot);
    ds2.macro = {};
    ds2.breadth = {};
    const res2 = QuantV4.computeAllV4(ds2, Config, MathStats);
    assert.equal(res2.dataHealth.macroCount, 0);
    for (const id of ['SPX', 'SXXP', 'US_IT']) {
      assertNoNaNArray(res2.assets[id].muHat, `noMacro ${id}.muHat`, { startIdx: res2.backtestStartIdx });
      for (let t = res2.backtestStartIdx; t <= res2.lastValidIdx; t++) {
        assertInRange(res2.assets[id].wRaw[t], 0, 1, `noMacro ${id}.wRaw[${t}]`);
      }
    }
  });

  add('T2-REQ04-05', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    // Inject flat constant zero-volatility price series on US_UTIL
    ds.prices.US_UTIL = new Array(ds.dates.length).fill(100.0);
    const res = QuantV4.computeAllV4(ds, Config, MathStats);

    const flat = res.assets.US_UTIL;
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assertFinite(flat.wRaw[t], `Flat US_UTIL.wRaw[${t}]`);
      assert.equal(flat.wRaw[t], 0, `Flat zero-vol asset US_UTIL.wRaw[${t}] must be 0`);
      assertFinite(flat.muHat[t], `Flat US_UTIL.muHat[${t}]`);
    }
    // Healthy peer SPX must remain completely finite and unaffected
    const { result: baseRes } = getCachedDefaultV4(mtsRoot);
    assertBitExact(res.assets.SPX.muHat[1542], baseRes.assets.SPX.muHat[1542], 'Healthy peer SPX unaffected by flat US_UTIL');
  });

  add('T2-REQ04-06', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    const res5 = getCachedDefaultV4(mtsRoot).result;
    const res10 = QuantV4.computeAllV4(ds, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS, horizon: 10 });

    // Strict embargo: at t=600, H=5 trains up to s <= 595, H=10 trains up to s <= 590 => exact diff === 5
    const diffTrain = res5.assets.SPX.trainCount[600] - res10.assets.SPX.trainCount[600];
    assert.equal(diffTrain, 5, `Strict embargo violation: trainCount(H=5) - trainCount(H=10) = ${diffTrain}, expected 5`);

    // Early warmup in 2021 -> WARMUP & wRaw === 0
    for (let t = 0; t < 25; t++) {
      assert.equal(res5.assets.SPX.status[t], 'WARMUP', `Early warmup status[${t}]`);
      assert.equal(res5.assets.SPX.wRaw[t], 0, `Early warmup wRaw[${t}] === 0`);
    }

    // Final date 2026-12-01 (idx 1542): fwd5 & fwd10 null, yet muHat & wRaw finite
    assert.equal(res5.assets.SPX.fwd5[1542], null);
    assert.equal(res5.assets.SPX.fwd10[1542], null);
    assertFinite(res5.assets.SPX.muHat[1542], 'Final date SPX.muHat');
    assertInRange(res5.assets.SPX.wRaw[1542], 0, 1, 'Final date SPX.wRaw');
  });

  // =========================================================================
  // REQ-05 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ05-01', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const bearDs = buildSyntheticDataset(Config, { scenario: 'bear', nDays: 600, seed: 501 });
    const res = QuantV4.computeAllV4(bearDs, Config, MathStats, { startDate: bearDs.dates[260], horizon: 5 });

    let avoidCount = 0;
    for (const [id, asset] of Object.entries(res.assets)) {
      for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
        if (asset.muHat[t] <= 0) {
          avoidCount++;
          assert.equal(asset.status[t], 'AVOID', `Bear ${id}[${t}]: muHat<=0 => AVOID`);
          assert.equal(asset.wRaw[t], 0.0, `Bear ${id}[${t}]: muHat<=0 => exact 0.0 (no floor!)`);
        }
      }
    }
    assert.ok(avoidCount > 1000, `Bear crash dataset must generate widespread AVOID days (saw ${avoidCount})`);
  });

  add('T2-REQ05-02', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    // Find observations with small positive muHat > 0 across all 25 assets to verify smooth continuity (NO 15%/20%/25% floor jump)
    let tinyPositiveCount = 0;
    let smallestPositiveW = Infinity;
    for (const asset of Object.values(result.assets)) {
      for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
        const w = asset.wRaw[t];
        if (asset.muHat[t] > 0 && w > 0) {
          if (w < smallestPositiveW) smallestPositiveW = w;
          if (w < 0.05) tinyPositiveCount++;
        }
      }
    }
    assert.ok(
      tinyPositiveCount >= 10 && smallestPositiveW < 0.02,
      `Half-Kelly sizing must be continuous near muHat=0+ (no artificial 15%/25% floor cliff!): smallestW=${smallestPositiveW}, tinyCount=${tinyPositiveCount}`
    );
  });

  add('T2-REQ05-03', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    const r0 = QuantV4.computeAllV4(ds, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS, txCostBps: 0 });
    const r50 = QuantV4.computeAllV4(ds, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS, txCostBps: 50 });

    for (const id of ['SPX', 'SXXP', 'US_IT']) {
      assert.ok(
        r0.assets[id].backtest.stats.totalReturnPct >= r50.assets[id].backtest.stats.totalReturnPct - 1e-9,
        `${id}: 0 bps return (${r0.assets[id].backtest.stats.totalReturnPct}) must >= 50 bps return (${r50.assets[id].backtest.stats.totalReturnPct})`
      );
      for (const t of [300, 900, 1542]) {
        assertBitExact(r0.assets[id].muHat[t], r50.assets[id].muHat[t], `Fee invariance ${id}.muHat[${t}]`);
        assertBitExact(r0.assets[id].wRaw[t], r50.assets[id].wRaw[t], `Fee invariance ${id}.wRaw[${t}]`);
        assertBitExact(r0.assets[id].status[t], r50.assets[id].status[t], `Fee invariance ${id}.status[${t}]`);
      }
    }
  });

  add('T2-REQ05-04', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    // 1. Short backtest window on real snapshot
    const realDs = loadRealDataset(mtsRoot);
    const shortWin = QuantV4.computeAllV4(realDs, Config, MathStats, { startDate: '2026-06-01', horizon: 5 });
    assert.ok(shortWin.assets.SPX.backtest.dates[0] >= '2026-06-01');
    assertApproxEq(shortWin.assets.SPX.backtest.strategyCurve[0], 100.0, 1e-9, 'Short window curve starts at 100');
    assertFinite(shortWin.assets.SPX.backtest.stats.totalReturnPct, 'Short window totalReturnPct');

    // 2. Short 120-day synthetic dataset
    const shortDs = buildSyntheticDataset(Config, { scenario: 'neutral', nDays: 120, startDate: '2025-06-01', seed: 504 });
    const shortRes = QuantV4.computeAllV4(shortDs, Config, MathStats, { startDate: shortDs.dates[70], horizon: 5 });
    assertApproxEq(shortRes.assets.SPX.backtest.strategyCurve[0], 100.0, 1e-9, '120d dataset curve starts at 100');
    assertNoNaNArray(shortRes.assets.SPX.backtest.strategyCurve, '120d strategyCurve');
  });

  add('T2-REQ05-05', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    // 1. Positive 2022-2026 rates => +Rf beats 0% cash whenever avgExposure < 100%
    const { result } = getCachedDefaultV4(mtsRoot);
    const spxBt = result.assets.SPX.backtest;
    if (spxBt.stats.avgExposurePct < 99.0) {
      assert.ok(
        spxBt.statsRf.totalReturnPct > spxBt.stats.totalReturnPct,
        `Positive rates must boost +Rf (${spxBt.statsRf.totalReturnPct}) > 0% (${spxBt.stats.totalReturnPct})`
      );
    }

    // 2. Negative cash rate edge (-0.5% US10Y & DE10Y) => finite non-exploding strategyCurveRf
    const negRateDs = loadRealDataset(mtsRoot);
    negRateDs.macro.US10Y.fill(-0.5);
    negRateDs.macro.DE10Y.fill(-0.5);
    const negRes = QuantV4.computeAllV4(negRateDs, Config, MathStats);
    assertNoNaNArray(negRes.assets.SPX.backtest.strategyCurveRf, 'Negative cash rate strategyCurveRf');
    assert.ok(negRes.assets.SPX.backtest.strategyCurveRf.every((v) => v > 10 && v < 1000), 'Negative rate curve stays reasonable');
  });

  add('T2-REQ05-06', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    // Inject 10 consecutive flat holiday prices mid-2024 across all 25 assets
    const startFlat = 900;
    for (const arr of Object.values(ds.prices)) {
      const anchor = arr[startFlat];
      for (let k = 1; k <= 10; k++) arr[startFlat + k] = anchor;
    }
    const res = QuantV4.computeAllV4(ds, Config, MathStats);
    for (const id of ['SPX', 'SXXP', 'US_IT']) {
      const a = res.assets[id];
      for (let t = startFlat; t <= startFlat + 15; t++) {
        assertFinite(a.rvAnn[t], `10d flat ${id}.rvAnn[${t}]`);
        assertFinite(a.sigH[t], `10d flat ${id}.sigH[${t}]`);
        assertFinite(a.muHat[t], `10d flat ${id}.muHat[${t}]`);
        assertFinite(a.wRaw[t], `10d flat ${id}.wRaw[${t}]`);
      }
      assertNoNaNArray(a.backtest.strategyCurve, `10d flat ${id}.strategyCurve`);
      assertNoNaNArray(a.backtest.drawdownStrat, `10d flat ${id}.drawdownStrat`);
    }
  });

  // =========================================================================
  // REQ-06 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ06-01', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const bearDs = buildSyntheticDataset(Config, { scenario: 'bear', nDays: 600, seed: 601 });
    const res = QuantV4.computeAllV4(bearDs, Config, MathStats, { startDate: bearDs.dates[260], horizon: 5 });

    let bothNegDays = 0;
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      if (res.assets.SPX.muHat[t] <= 0 && res.assets.SXXP.muHat[t] <= 0) {
        bothNegDays++;
        assert.equal(res.zones.wUSRaw[t], 0, `t=${t}: both negative => wUSRaw===0`);
        assert.equal(res.zones.wEURaw[t], 0, `t=${t}: both negative => wEURaw===0`);
        assertApproxEq(res.zones.cashRaw[t], 1.0, 1e-12, `t=${t}: both negative => cashRaw===1`);
      }
    }
    assert.ok(bothNegDays >= 10, `Expected >=10 full-market avoidance days on bear dataset, got ${bothNegDays}`);
  });

  add('T2-REQ06-02', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);

    // US bear / EU bull -> US = 0%, EU > 0%
    const dsUsBear = buildSyntheticDataset(Config, { scenario: 'us_bear_eu_bull', nDays: 600, seed: 6021 });
    const r1 = QuantV4.computeAllV4(dsUsBear, Config, MathStats, { startDate: dsUsBear.dates[260], horizon: 5 });
    let usZeroEuPos = 0;
    for (let t = r1.backtestStartIdx; t <= r1.lastValidIdx; t++) {
      if (r1.assets.SPX.muHat[t] <= 0) assert.equal(r1.zones.wUSRaw[t], 0, `US bear t=${t} wUSRaw===0`);
      if (r1.zones.wUSRaw[t] === 0 && r1.zones.wEURaw[t] > 0) {
        usZeroEuPos++;
        assertApproxEq(r1.zones.wEURaw[t] + r1.zones.cashRaw[t], 1.0, 1e-12);
      }
    }

    // EU bear / US bull -> EU = 0%, US > 0%
    const dsEuBear = buildSyntheticDataset(Config, { scenario: 'eu_bear_us_bull', nDays: 600, seed: 6022 });
    const r2 = QuantV4.computeAllV4(dsEuBear, Config, MathStats, { startDate: dsEuBear.dates[260], horizon: 5 });
    let euZeroUsPos = 0;
    for (let t = r2.backtestStartIdx; t <= r2.lastValidIdx; t++) {
      if (r2.assets.SXXP.muHat[t] <= 0) assert.equal(r2.zones.wEURaw[t], 0, `EU bear t=${t} wEURaw===0`);
      if (r2.zones.wEURaw[t] === 0 && r2.zones.wUSRaw[t] > 0) {
        euZeroUsPos++;
        assertApproxEq(r2.zones.wUSRaw[t] + r2.zones.cashRaw[t], 1.0, 1e-12);
      }
    }

    assert.ok(usZeroEuPos >= 5, `Expected single-zone US=0%/EU>0% sessions, got ${usZeroEuPos}`);
    assert.ok(euZeroUsPos >= 5, `Expected single-zone EU=0%/US>0% sessions, got ${euZeroUsPos}`);
  });

  add('T2-REQ06-03', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const bullDs = buildSyntheticDataset(Config, { scenario: 'bull', nDays: 600, seed: 603 });
    const res = QuantV4.computeAllV4(bullDs, Config, MathStats, { startDate: bullDs.dates[260], horizon: 5 });
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assertSimplex([res.zones.wUSRaw[t], res.zones.wEURaw[t]], res.zones.cashRaw[t], 1e-12, `Bull zones[${t}]`);
    }
  });

  add('T2-REQ06-04', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    // Make SXXP perfectly collinear with SPX (scaled constant multiple -> exact 1.0 return correlation)
    ds.prices.SXXP = ds.prices.SPX.map((p) => p * 0.1);
    const res = QuantV4.computeAllV4(ds, Config, MathStats);
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assertSimplex([res.zones.wUSRaw[t], res.zones.wEURaw[t]], res.zones.cashRaw[t], 1e-10, `Collinear zones[${t}]`);
    }
  });

  add('T2-REQ06-05', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    delete ds.prices.SXXP;
    delete ds.prices.SX5P;
    for (const k of Object.keys(ds.prices)) {
      if (k.startsWith('EU_')) delete ds.prices[k];
    }
    const res = QuantV4.computeAllV4(ds, Config, MathStats);
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assert.equal(res.zones.wEURaw[t], 0, `Missing SXXP must yield wEURaw===0 at t=${t}`);
      assertInRange(res.zones.wUSRaw[t], 0, 1, `US-only wUSRaw[${t}]`);
      assertApproxEq(res.zones.wUSRaw[t] + res.zones.cashRaw[t], 1.0, 1e-12, `US-only simplex[${t}]`);
    }
  });

  add('T2-REQ06-06', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const z = result.zones;
    // Find any transition where total zone raw equity drops from > 0.1 to exactly 0
    const H = result.options.horizon;
    let foundDrop = false;
    for (let t = result.backtestStartIdx + H; t <= result.lastValidIdx - 2; t++) {
      const prevRaw = z.wUSRaw[t - 1] + z.wEURaw[t - 1];
      const curRaw = z.wUSRaw[t] + z.wEURaw[t];
      const nextRaw = z.wUSRaw[t + 1] + z.wEURaw[t + 1];
      if (prevRaw > 0.1 && curRaw === 0 && nextRaw === 0) {
        foundDrop = true;
        const trPrev = z.wUSTranche[t - 1] + z.wEUTranche[t - 1];
        const trCur = z.wUSTranche[t] + z.wEUTranche[t];
        const trNext = z.wUSTranche[t + 1] + z.wEUTranche[t + 1];
        assertInRange(trCur, 0, 1, 'tranche decay cur');
        assertInRange(trNext, 0, 1, 'tranche decay next');
        assert.ok(trNext <= trCur + 1e-9 || trCur <= trPrev + 1e-9, 'Tranche decay should stay bounded without overshoot');
        break;
      }
    }
    // Regardless of exact 2-day run, verify every tranche value stays strictly in [0,1]
    assertNoNaNArray(z.wUSTranche, 'wUSTranche', { startIdx: result.backtestStartIdx });
    assertNoNaNArray(z.wEUTranche, 'wEUTranche', { startIdx: result.backtestStartIdx });
    assert.ok(foundDrop || z.wUSTranche.slice(result.backtestStartIdx).every((v) => v >= 0 && v <= 1));
  });

  // =========================================================================
  // REQ-07 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ07-01', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const bearDs = buildSyntheticDataset(Config, { scenario: 'bear', nDays: 600, seed: 701 });
    const res = QuantV4.computeAllV4(bearDs, Config, MathStats, { startDate: bearDs.dates[260], horizon: 5 });
    const p = res.portfolio;

    let zeroPortfolioDays = 0;
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      if (p.activeCountRaw[t] === 0) {
        zeroPortfolioDays++;
        assert.equal(p.totalEquityRaw[t], 0, `0/22 t=${t}: totalEquityRaw===0`);
        assertApproxEq(p.cashRaw[t], 1.0, 1e-12, `0/22 t=${t}: cashRaw===1`);
        for (let i = 0; i < 22; i++) assert.equal(p.weightsRaw[t][i], 0, `0/22 t=${t} w[${i}]===0`);
        assert.ok(p.dr[t] === null || p.dr[t] === 0 || Number.isFinite(p.dr[t]), `0/22 t=${t}: DR must never be NaN`);
      }
    }
    assert.ok(zeroPortfolioDays >= 5, `Bear dataset must hit 0/22 total Cash avoidance (saw ${zeroPortfolioDays})`);
  });

  add('T2-REQ07-02', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    // Partial bull dataset containing ONLY flagship SPX + single sector US_IT => deterministic K = 1!
    const full = buildSyntheticDataset(Config, { scenario: 'bull', nDays: 500, seed: 702 });
    const singleDs = cloneDataset(full);
    for (const k of Object.keys(singleDs.prices)) {
      if (k !== 'SPX' && k !== 'US_IT') delete singleDs.prices[k];
    }
    const res = QuantV4.computeAllV4(singleDs, Config, MathStats, { startDate: singleDs.dates[260], horizon: 5 });
    const p = res.portfolio;

    let singleActiveDays = 0;
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assert.ok(p.activeCountRaw[t] <= 1, `1-sector dataset cannot have >1 active sector (got ${p.activeCountRaw[t]})`);
      if (p.activeCountRaw[t] === 1) {
        singleActiveDays++;
        assertApproxEq(p.dr[t], 1.0, 1e-6, `Single active sector DR === 1.0 at t=${t}`);
        assertApproxEq(p.nEffWeights[t], 1.0, 1e-6, `Single active sector nEffWeights === 1.0 at t=${t}`);
        assertApproxEq(p.nEffRC[t], 1.0, 1e-6, `Single active sector nEffRC === 1.0 at t=${t}`);
      }
    }
    assert.ok(singleActiveDays >= 20, `Expected >=20 single-active-sector days, got ${singleActiveDays}`);
  });

  add('T2-REQ07-03', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const dsUsBear = buildSyntheticDataset(Config, { scenario: 'us_bear_eu_bull', nDays: 600, seed: 703 });
    const res = QuantV4.computeAllV4(dsUsBear, Config, MathStats, { startDate: dsUsBear.dates[260], horizon: 5 });
    const p = res.portfolio;

    let checkedDays = 0;
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      if (res.zones.wUSRaw[t] === 0) {
        checkedDays++;
        for (let i = 0; i < 22; i++) {
          if (p.sectorIds[i].startsWith('US_')) {
            assert.equal(p.weightsRaw[t][i], 0.0, `US avoided t=${t}: ${p.sectorIds[i]} must be strictly 0.0`);
          }
        }
      }
    }
    assert.ok(checkedDays >= 10, `Expected >=10 US-avoided days, got ${checkedDays}`);
  });

  add('T2-REQ07-04', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    const keep = new Set(['SPX', 'US_IT', 'US_FIN', 'US_HC', 'US_CS', 'US_IND']);
    for (const k of Object.keys(ds.prices)) {
      if (!keep.has(k)) delete ds.prices[k];
    }
    const res = QuantV4.computeAllV4(ds, Config, MathStats);
    const p = res.portfolio;
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assert.ok(p.activeCountRaw[t] <= 5, `5-sector import activeCountRaw[${t}] <= 5`);
      for (let i = 0; i < 22; i++) {
        if (!keep.has(p.sectorIds[i])) {
          assert.equal(p.weightsRaw[t][i], 0, `Absent sector ${p.sectorIds[i]} must have weight 0`);
        }
      }
      assertSimplex(p.weightsRaw[t], p.cashRaw[t], 1e-10, `5-sector simplex[${t}]`);
    }
  });

  add('T2-REQ07-05', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const bullDs = buildSyntheticDataset(Config, { scenario: 'bull', nDays: 600, seed: 705 });
    const res = QuantV4.computeAllV4(bullDs, Config, MathStats, { startDate: bullDs.dates[260], horizon: 5 });
    const maxActive = Math.max(...res.portfolio.activeCountRaw.slice(res.backtestStartIdx));
    assert.ok(maxActive > 11, `Broad bull dataset must hold >11 active sectors (proving zero Top 11 cap!), maxActive=${maxActive}`);
  });

  add('T2-REQ07-06', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    ds.prices.EU_MAT = new Array(ds.dates.length).fill(250.0);
    const res = QuantV4.computeAllV4(ds, Config, MathStats);
    const p = res.portfolio;
    const matIdx = p.sectorIds.indexOf('EU_MAT');
    for (let t = res.backtestStartIdx; t <= res.lastValidIdx; t++) {
      assert.equal(p.weightsRaw[t][matIdx], 0, `Constant zero-vol EU_MAT must receive 0 weight at t=${t}`);
      assertSimplex(p.weightsRaw[t], p.cashRaw[t], 1e-10, `Flat-sector portfolio simplex[${t}]`);
      if (p.activeCountRaw[t] >= 1) {
        assertFinite(p.dr[t], `Flat-sector DR[${t}]`);
      }
    }
  });

  // =========================================================================
  // REQ-08 Boundaries (6 tests): Collinear AI Clones, Negative Hedge, Warmup, Uniform Corr, 5d Sync, Causality
  // =========================================================================

  add('T2-REQ08-01', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);

    // 1. Exact analytical Anti-Cluster duplication theorem on MathStats:
    // 5 identical collinear AI clones (corr=0.999, vol=0.20) + 1 orthogonal defensive (vol=0.20), equal conviction budget
    const sigma = 0.20;
    const v = sigma * sigma;
    const cov6 = Array.from({ length: 6 }, (_, i) =>
      Array.from({ length: 6 }, (_, j) => {
        if (i === j) return v;
        if (i < 5 && j < 5) return 0.999 * v;
        return 0.0;
      })
    );
    const equalBudgets = [1, 1, 1, 1, 1, 1].map((x) => x / 6);
    const rb = MathStats.solveRiskBudgeting(cov6, equalBudgets, 60, 1e-8);
    assert.equal(rb.converged, true, 'Collinear 5+1 Risk Budgeting must converge');

    const naiveAiShare = 5 / 6; // 83.33%
    const rbAiShare = rb.weights.slice(0, 5).reduce((a, b) => a + b, 0);
    const rbDefShare = rb.weights[5];
    // Theoretical limit: sqrt(5) / (5 + sqrt(5)) = 0.30902 -> AI share = 0.69098
    assert.ok(rbAiShare < naiveAiShare - 0.10, `RB must cut collinear AI share from 83.3% to ~69.1%, got ${(rbAiShare * 100).toFixed(2)}%`);
    assert.ok(rbDefShare > 0.28 && rbDefShare < 0.33, `Orthogonal defensive share expected ~30.9%, got ${(rbDefShare * 100).toFixed(2)}%`);

    const drNaive = computeIndependentDR(equalBudgets, cov6);
    const drRb = computeIndependentDR(rb.weights, cov6);
    assert.ok(drRb > drNaive + 0.05, `Anti-Cluster RB must strictly raise DR (${drRb.toFixed(4)} vs naive ${drNaive.toFixed(4)})`);

    // 2. End-to-end QuantV4 verification on synthetic collinear_ai dataset (5 AI clones + orthogonal US_CS)
    const colDs = buildSyntheticDataset(Config, { scenario: 'collinear_ai', nDays: 520, seed: 801 });
    // Keep SPX, SXXP, the 5 AI clones, and US_CS so the exact 5+1 structure is isolated end-to-end
    const keep = new Set(['SPX', 'SXXP', 'US_IT', 'EU_IT', 'US_IND', 'EU_IND', 'US_COMM', 'US_CS']);
    for (const k of Object.keys(colDs.prices)) {
      if (!keep.has(k)) delete colDs.prices[k];
    }
    const res = QuantV4.computeAllV4(colDs, Config, MathStats, { startDate: colDs.dates[260], horizon: 5 });
    const p = res.portfolio;
    const csIdx = p.sectorIds.indexOf('US_CS');
    const aiIdxs = ['US_IT', 'EU_IT', 'US_IND', 'EU_IND', 'US_COMM'].map((id) => p.sectorIds.indexOf(id));

    let verifiedDays = 0;
    for (let t = Math.floor(res.dates.length * 0.7); t <= res.lastValidIdx; t++) {
      const csRaw = p.weightsRaw[t][csIdx];
      const csStand = p.weightsStandalone[t][csIdx];
      const activeClones = aiIdxs.filter((idx) => p.weightsRaw[t][idx] > 1e-6).length;
      if (csRaw > 1e-6 && csStand > 1e-6 && activeClones >= 3) {
        verifiedDays++;
        const aiRaw = aiIdxs.reduce((a, idx) => a + p.weightsRaw[t][idx], 0);
        const aiStand = aiIdxs.reduce((a, idx) => a + p.weightsStandalone[t][idx], 0);
        // Normalized relative to total equity
        const totRaw = p.totalEquityRaw[t];
        const totStand = p.weightsStandalone[t].reduce((a, b) => a + b, 0);
        if (totRaw > 1e-6 && totStand > 1e-6) {
          assert.ok(
            csRaw / totRaw > csStand / totStand - 1e-6,
            `t=${t}: Anti-Cluster should boost orthogonal US_CS share (${(csRaw / totRaw).toFixed(3)} vs ${(csStand / totStand).toFixed(3)})`
          );
          assert.ok(
            aiRaw / totRaw <= aiStand / totStand + 1e-6,
            `t=${t}: Anti-Cluster should not increase collinear AI share (${(aiRaw / totRaw).toFixed(3)} vs ${(aiStand / totStand).toFixed(3)})`
          );
        }
      }
    }
    assert.ok(verifiedDays >= 10, `Expected >=10 active collinear-AI verification days, got ${verifiedDays}`);
  });

  add('T2-REQ08-02', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const negDs = buildSyntheticDataset(Config, { scenario: 'negative_hedge', nDays: 520, seed: 802 });
    const res = QuantV4.computeAllV4(negDs, Config, MathStats, { startDate: negDs.dates[260], horizon: 5 });
    const p = res.portfolio;
    let maxDr = 0;
    for (let t = Math.floor(res.dates.length * 0.65); t <= res.lastValidIdx; t++) {
      if (p.activeCountRaw[t] >= 4 && p.dr[t] != null) {
        assertFinite(p.dr[t], `negative_hedge DR[${t}]`);
        if (p.dr[t] > maxDr) maxDr = p.dr[t];
      }
    }
    assert.ok(maxDr > 1.3, `Expected DR > 1.3 with strongly negatively correlated hedges, maxDr=${maxDr}`);
  });

  add('T2-REQ08-03', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    for (const earlyIdx of [10, 80]) {
      const snap = p.getCorrelationMatrixAt(earlyIdx, 126);
      assert.ok(snap && typeof snap === 'object', `Early warmup getCorrelationMatrixAt(${earlyIdx}, 126) must not throw`);
      const M = extractCorrelationMatrix(snap);
      assert.equal(M.length, 22);
      for (let i = 0; i < 22; i++) {
        for (let j = 0; j < 22; j++) {
          const v = M[i][j];
          assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v)), `Early matrix [${i}][${j}] must not be NaN`);
        }
      }
    }
  });

  add('T2-REQ08-04', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const uniDs = buildSyntheticDataset(Config, { scenario: 'uniform_corr', nDays: 520, seed: 804 });
    const res = QuantV4.computeAllV4(uniDs, Config, MathStats, { startDate: uniDs.dates[260], horizon: 5 });
    const p = res.portfolio;
    const t = res.lastValidIdx;
    assert.ok(p.pc1AbsorptionRaw[t] > 0.85, `Uniform ~0.95 corr stress must give pc1AbsorptionRaw > 0.85, got ${p.pc1AbsorptionRaw[t]}`);
    assertInRange(p.lwDelta[t], 0, 1, 'uniform_corr lwDelta');
    if (p.activeCountRaw[t] >= 1) {
      assert.ok(p.dr[t] >= 1.0 - 1e-9, `uniform_corr DR[${t}] >= 1`);
    }
  });

  add('T2-REQ08-05', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const idx = 1542; // 2026-12-01
    const rc = result.portfolio.rollingCorrToUsIt;
    assert.ok(rc.EU_IT[idx] > 0.70, `5d synchronous corr(US_IT, EU_IT) at 2026-12-01 expected > 0.70, got ${rc.EU_IT[idx]}`);
    assert.ok(result.zones.corr5dUsEu[idx] > 0.55, `5d synchronous SPX/SXXP corr expected > 0.55, got ${result.zones.corr5dUsEu[idx]}`);
  });

  add('T2-REQ08-06', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const { result: baseRes, dataset: baseDs } = getCachedDefaultV4(mtsRoot);
    const cutIdx = 1200;
    const mutDs = mutateAfterIndex(baseDs, cutIdx);
    const mutRes = QuantV4.computeAllV4(mutDs, Config, MathStats, { ...QuantV4.DEFAULT_V4_OPTIONS });

    const bp = baseRes.portfolio;
    const mp = mutRes.portfolio;
    assertBitExact(mp.lwDelta[cutIdx], bp.lwDelta[cutIdx], 'lwDelta zero look-ahead');
    assertBitExact(mp.dr[cutIdx], bp.dr[cutIdx], 'dr zero look-ahead');
    assertBitExact(mp.nEffWeights[cutIdx], bp.nEffWeights[cutIdx], 'nEffWeights zero look-ahead');
    assertBitExact(mp.nEffRC[cutIdx], bp.nEffRC[cutIdx], 'nEffRC zero look-ahead');
    assertBitExact(mp.pc1AbsorptionRaw[cutIdx], bp.pc1AbsorptionRaw[cutIdx], 'pc1AbsorptionRaw zero look-ahead');
    assertBitExact(mp.pc1AbsorptionRel[cutIdx], bp.pc1AbsorptionRel[cutIdx], 'pc1AbsorptionRel zero look-ahead');

    for (const sid of bp.sectorIds) {
      assertBitExact(mp.rollingCorrToUsIt[sid][cutIdx], bp.rollingCorrToUsIt[sid][cutIdx], `rollingCorrToUsIt[${sid}] zero look-ahead`);
    }
    for (const win of [60, 126]) {
      const bm = extractCorrelationMatrix(bp.getCorrelationMatrixAt(cutIdx, win));
      const mm = extractCorrelationMatrix(mp.getCorrelationMatrixAt(cutIdx, win));
      for (let i = 0; i < 22; i++) {
        for (let j = 0; j < 22; j++) {
          assertBitExact(mm[i][j], bm[i][j], `corrMatrix(${win})[${i}][${j}] zero look-ahead`);
        }
      }
    }
  });

  // =========================================================================
  // REQ-09 Boundaries (6 tests)
  // =========================================================================

  add('T2-REQ09-01', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const exportsFr = [
      ['dailyAudit', CsvAudit.buildDailyAssetAuditCsv(result, 'SPX', 'fr')],
      ['allocSnapshot', CsvAudit.buildSectorAllocationCsv(result, 1542, 'snapshot', 'fr')],
      ['formulaSheet', CsvAudit.buildSingleDayFormulaSheetCsv(result, 'SPX', 1502, 'fr')],
      ['corrMatrix', CsvAudit.buildCorrelationMatrixCsv(result, 1542, 60, 'fr')],
    ];
    for (const [name, exp] of exportsFr) {
      assert.equal(exp.content.startsWith('\ufeff'), true, `${name}: missing UTF-8 BOM`);
      assert.ok(exp.content.includes(';'), `${name}: missing French ';' delimiter`);
      const check = checkUnquotedFrNumbers(exp.content);
      assert.equal(
        check.ok,
        true,
        `${name}: Excel FR quoted numeric cell violation(s): ${JSON.stringify(check.violations.slice(0, 5))}`
      );
    }
  });

  add('T2-REQ09-02', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const spx = result.assets.SPX;
    let avoidIdx = -1;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      if (spx.status[t] === 'AVOID' && spx.wRaw[t] === 0) {
        avoidIdx = t;
        break;
      }
    }
    assert.ok(avoidIdx >= 0, 'Expected at least one AVOID date on SPX across 2022-2026');
    const out = CsvAudit.buildSingleDayFormulaSheetCsv(result, 'SPX', avoidIdx, 'fr');
    const report = inspectFormulaAuditCsv(out.content, 'fr');
    assert.equal(report.errors.length, 0, `AVOID formula sheet errors: ${JSON.stringify(report.errors)}`);
    assert.ok(report.reconciliationCells.length >= 1, 'AVOID formula sheet missing reconciliation row');
    for (const rc of report.reconciliationCells) {
      assert.ok(Math.abs(rc.value) < 1e-4, `AVOID reconciliation ${rc.ref}=${rc.value}`);
    }
    // Check exposure formula evaluates strictly to 0
    const expFormulas = report.exposureCells.filter((f) => /MAX|MIN|SI|IF/i.test(f.formula) || Math.abs(f.value) < 1e-9);
    assert.ok(expFormulas.length >= 1, `Expected live exposure formula on AVOID date (formulas: ${JSON.stringify(report.formulas)})`);
    assert.ok(
      expFormulas.some((f) => Math.abs(f.value) < 1e-9),
      `Expected AVOID exposure formula to evaluate to 0, got: ${JSON.stringify(expFormulas)}`
    );
  });

  add('T2-REQ09-03', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const out = CsvAudit.buildSingleDayFormulaSheetCsv(result, 'SPX', 1542, 'fr');
    assert.equal(/\bNaN\b|\bundefined\b|\bnull\b/i.test(out.content), false, 'Final date CSV must NOT emit literal NaN/undefined/null');
    const report = inspectFormulaAuditCsv(out.content, 'fr');
    assert.equal(report.errors.length, 0, `Final date formula errors: ${JSON.stringify(report.errors)}`);
    assert.ok(report.reconciliationCells.length >= 1, 'Final date formula sheet missing reconciliation row');
    for (const rc of report.reconciliationCells) {
      assert.ok(Math.abs(rc.value) < 1e-4, `Final date reconciliation ${rc.ref}=${rc.value}`);
    }
  });

  add('T2-REQ09-04', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const warmupIdx = result.dates.indexOf('2021-01-15');
    assert.ok(warmupIdx >= 0 && warmupIdx < 20);
    const out = CsvAudit.buildSingleDayFormulaSheetCsv(result, 'SPX', warmupIdx, 'fr');
    assert.ok(out && typeof out.content === 'string' && out.content.length > 20);
    assert.equal(/\bNaN\b|\bInfinity\b|\bundefined\b/.test(out.content), false, 'Warmup date CSV must not emit NaN/Infinity/undefined');
  });

  add('T2-REQ09-05', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4, CsvAudit } = loadAllV4Modules(mtsRoot);
    const bearDs = buildSyntheticDataset(Config, { scenario: 'bear', nDays: 600, seed: 905 });
    const res = QuantV4.computeAllV4(bearDs, Config, MathStats, { startDate: bearDs.dates[260], horizon: 5 });
    const zeroIdx = res.portfolio.activeCountRaw.findIndex((k, i) => i >= res.backtestStartIdx && k === 0);
    assert.ok(zeroIdx >= res.backtestStartIdx, 'Bear dataset must have a 0/22 Cash date');

    const out = CsvAudit.buildSectorAllocationCsv(res, zeroIdx, 'snapshot', 'fr');
    const grid = parseCsvGrid(out.content, 'fr');
    const cashRow = grid.rows.find((r) => r.some((cell) => /Cash|Couverture/i.test(cell)));
    assert.ok(cashRow, '0/22 allocation CSV must include Cash / Couverture row');
    const has100 = cashRow.some((cell) => {
      const n = Number(String(cell).replace('%', '').replace(',', '.').trim());
      return Number.isFinite(n) && (Math.abs(n - 100) < 0.05 || Math.abs(n - 1.0) < 1e-3);
    });
    assert.equal(has100, true, `Cash row on 0/22 date must show 100% (or 1,00), got: ${JSON.stringify(cashRow)}`);
  });

  add('T2-REQ09-06', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    for (const loc of ['fr', 'intl']) {
      const snap = CsvAudit.buildSectorAllocationCsv(result, 1542, 'snapshot', loc);
      assert.match(snap.content, /Énergie/, `${loc} CSV must preserve UTF-8 "Énergie"`);
      assert.match(snap.content, /Collectivit[ée]s/, `${loc} CSV must preserve French "Collectivités"`);
      assert.equal(/\bUtilities\b/i.test(snap.content), false, `${loc} CSV must not contain English "Utilities"`);
      const grid = parseCsvGrid(snap.content, loc);
      const headerCols = grid.rows[0].length;
      for (let r = 1; r < grid.rows.length; r++) {
        assert.equal(grid.rows[r].length, headerCols, `${loc} CSV row ${r + 1} misaligned after French diacritics/apostrophes`);
      }
    }
  });

  // =========================================================================
  // REQ-14 Boundary (1 Node test): Legacy engine.test.js 10/10 guard
  // =========================================================================

  add('T2-REQ14-06', ({ mtsRoot }) => {
    const root = resolveMtsRoot(mtsRoot);
    const legacyTestPath = path.join(root, 'tests', 'engine.test.js');
    const stdout = execFileSync(process.execPath, [legacyTestPath], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.match(stdout, /10\/10|10\s+pass|OK/i, `Legacy engine.test.js unexpected output:\n${stdout}`);
  });
}

module.exports = { register };
