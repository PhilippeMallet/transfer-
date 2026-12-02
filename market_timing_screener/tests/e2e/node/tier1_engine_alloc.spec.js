'use strict';

const assert = require('node:assert/strict');
const {
  loadAllV4Modules,
  loadRealDataset,
  getCachedDefaultV4,
} = require('../helpers/mts-loader');
const {
  assertFinite,
  assertApproxEq,
  assertInRange,
  assertSimplex,
  assertSymmetricCorrMatrix,
  computeIndependentDR,
  getFeatureAt,
  extractCorrelationMatrix,
  extractBacktestSeries,
  extractCurve,
  extractStats,
  extractAuditSumCheckDiff,
  extractAllocationSnapshot,
} = require('../helpers/assertions');

const VALID_STATUSES = new Set(['WARMUP', 'AVOID', 'CAUTIOUS', 'FAVORABLE', 'PRIME_ENTRY']);

function register(add) {
  // =========================================================================
  // REQ-04 (F05a): Universal 6-Factor Causal GLS-Ridge Engine (js/quant-v4.js)
  // =========================================================================

  add('T1-REQ04-01', ({ mtsRoot }) => {
    const { QuantV4 } = loadAllV4Modules(mtsRoot);
    assert.ok(Array.isArray(QuantV4.FEATURE_DEFS), 'QuantV4.FEATURE_DEFS must be an array');
    assert.equal(QuantV4.FEATURE_DEFS.length, 6, 'QuantV4.FEATURE_DEFS must contain exactly 6 features');
    const expectedKeys = ['rateChg20d', 'hyVsMa20', 'ivSlope', 'breadthThrust', 'breadth50', 'ret5dZ'];
    const actualKeys = QuantV4.FEATURE_DEFS.map((f) => f.key);
    assert.deepEqual(actualKeys, expectedKeys, 'FEATURE_DEFS keys must match contract order');
    for (const def of QuantV4.FEATURE_DEFS) {
      assert.ok(typeof def.labelFr === 'string' && def.labelFr.length >= 4, `${def.key}.labelFr`);
      assert.ok(typeof def.shortFr === 'string' && def.shortFr.length >= 2, `${def.key}.shortFr`);
      assert.ok(typeof def.formulaFr === 'string' && def.formulaFr.length >= 4, `${def.key}.formulaFr`);
      assert.ok(typeof def.sourceRegion === 'string' && def.sourceRegion.length >= 2, `${def.key}.sourceRegion`);
    }
  });

  add('T1-REQ04-02', ({ mtsRoot }) => {
    const { result, elapsedMs } = getCachedDefaultV4(mtsRoot);
    assert.ok(elapsedMs < 5000, `computeAllV4 took ${elapsedMs.toFixed(1)}ms (expected < 5000ms)`);
    assert.equal(result.dates.length, 1543);
    assert.equal(result.backtestStartIdx, 261);
    assert.equal(result.dates[result.backtestStartIdx], '2022-01-03');
    assert.equal(result.lastValidIdx, 1542);
    assert.equal(result.dates[result.lastValidIdx], '2026-12-01');
    assert.equal(Object.keys(result.assets).length, 25);

    const dh = result.dataHealth;
    assert.ok(dh && typeof dh === 'object', 'v4Result.dataHealth required');
    assert.equal(dh.totalSessions, 1543);
    assert.equal(dh.warmupSessions, 261);
    assert.equal(dh.backtestSessions, 1282);
    assert.equal(dh.priceAssetsCount, 25);
    assert.equal(dh.macroCount, 9);
    assert.ok(dh.breadthCount === 3 || dh.breadthCount === 6, `dataHealth.breadthCount=${dh.breadthCount}`);
    assert.equal(dh.naCount, 0);
    assert.equal(typeof dh.macroContextAt, 'function');
    const ctx = dh.macroContextAt(1542);
    assertFinite(ctx.vix, 'macroContextAt(1542).vix');
    assertFinite(ctx.skew, 'macroContextAt(1542).skew');
    assertFinite(ctx.spwSpxRatio, 'macroContextAt(1542).spwSpxRatio');
  });

  add('T1-REQ04-03', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const sampleIdxs = [261, 379, 600, 936, 1112, 1502, 1535, 1542];
    const nDates = result.dates.length;

    for (const [assetId, asset] of Object.entries(result.assets)) {
      for (const t of sampleIdxs) {
        const beta0 = getFeatureAt(asset.betas, 0, t, 7, nDates, `${assetId}.betas`);
        assertFinite(beta0, `${assetId}.beta0[${t}]`);
        let sumContrib = 0;
        for (let k = 0; k < 6; k++) {
          const bk = getFeatureAt(asset.betas, k + 1, t, 7, nDates, `${assetId}.betas`);
          const zk = getFeatureAt(asset.normalScores, k, t, 6, nDates, `${assetId}.normalScores`);
          const ck = getFeatureAt(asset.contributions, k, t, 6, nDates, `${assetId}.contributions`);
          const expectedC = bk != null && zk != null ? bk * zk : 0;
          assertApproxEq(ck, expectedC, 1e-12, `${assetId}.contrib[${k}][${t}]`);
          sumContrib += ck;
        }
        assertApproxEq(asset.irHat[t], beta0 + sumContrib, 1e-12, `${assetId}.irHat[${t}] SUMPRODUCT`);
        assertApproxEq(asset.muHat[t], asset.irHat[t] * asset.sigH[t], 1e-12, `${assetId}.muHat[${t}] == irHat*sigH`);
      }
    }
  });

  add('T1-REQ04-04', ({ mtsRoot }) => {
    const { MathStats } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    for (const [assetId, asset] of Object.entries(result.assets)) {
      for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
        const p = asset.probPos[t];
        const ir = asset.irHat[t];
        assertInRange(p, 1e-15, 1 - 1e-15, `${assetId}.probPos[${t}]`);
        assertApproxEq(p, MathStats.normCdf(ir), 1e-6, `${assetId}.probPos[${t}] vs normCdf(irHat)`);
        if (ir > 1e-12) assert.ok(p > 0.5, `${assetId}[${t}]: irHat>0 => probPos>0.5`);
        if (ir < -1e-12) assert.ok(p < 0.5, `${assetId}[${t}]: irHat<0 => probPos<0.5`);
      }
    }
  });

  add('T1-REQ04-05', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    for (const [assetId, asset] of Object.entries(result.assets)) {
      for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
        const mu = asset.muHat[t];
        const sig = asset.sigH[t];
        const w = asset.wRaw[t];
        assertInRange(w, 0, 1, `${assetId}.wRaw[${t}]`);
        if (mu <= 0) {
          assert.equal(w, 0, `${assetId}[${t}]: muHat=${mu} <= 0 MUST yield exact wRaw===0`);
        } else {
          const expected = Math.min(1, Math.max(0, mu / (2 * sig * sig)));
          assertApproxEq(w, expected, 1e-10, `${assetId}.wRaw[${t}] Half-Kelly`);
        }
      }
    }
  });

  add('T1-REQ04-06', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const targets = ['SPX', 'SXXP', 'US_IT', 'EU_CS'];
    const idxs = [379, 1112, 1542];
    for (const id of targets) {
      const asset = result.assets[id];
      assert.equal(typeof asset.getFormulaAuditAt, 'function', `${id}.getFormulaAuditAt must exist`);
      for (const idx of idxs) {
        const audit = asset.getFormulaAuditAt(idx);
        const diff = extractAuditSumCheckDiff(audit);
        assert.ok(Math.abs(diff) < 1e-12, `${id}.getFormulaAuditAt(${idx}) |sumCheckDiff|=${Math.abs(diff)} >= 1e-12`);
      }
    }
  });

  // =========================================================================
  // REQ-05 (F05b): CT Entry Timing & Threshold-Free Classification
  // =========================================================================

  add('T1-REQ05-01', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const seenAcrossUniverse = new Set();
    for (const [assetId, asset] of Object.entries(result.assets)) {
      for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
        const st = asset.status[t];
        assert.ok(VALID_STATUSES.has(st), `${assetId}.status[${t}] invalid: "${st}"`);
        assert.notEqual(st, 'WARMUP', `${assetId}.status[${t}] should not be WARMUP in backtest`);
        seenAcrossUniverse.add(st);
        if (asset.muHat[t] <= 0) {
          assert.equal(st, 'AVOID', `${assetId}[${t}]: muHat<=0 => AVOID`);
          assert.equal(asset.wRaw[t], 0, `${assetId}[${t}]: muHat<=0 => wRaw===0`);
        } else {
          assert.notEqual(st, 'AVOID', `${assetId}[${t}]: muHat>0 should not be AVOID`);
        }
      }
    }
    for (const expected of ['AVOID', 'CAUTIOUS', 'FAVORABLE', 'PRIME_ENTRY']) {
      assert.ok(seenAcrossUniverse.has(expected), `Regime "${expected}" never occurred organically across 2022-2026`);
    }
  });

  add('T1-REQ05-02', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const n = result.dates.length;
    for (const id of ['SPX', 'SXXP', 'US_IT', 'EU_CS']) {
      const asset = result.assets[id];
      for (let t = 0; t < n; t++) {
        if (t + 5 < n) {
          const exp5 = asset.prices[t + 5] / asset.prices[t] - 1;
          assertApproxEq(asset.fwd5[t], exp5, 1e-12, `${id}.fwd5[${t}]`);
        } else {
          assert.equal(asset.fwd5[t], null, `${id}.fwd5[${t}] tail must be null`);
        }
        if (t + 10 < n) {
          const exp10 = asset.prices[t + 10] / asset.prices[t] - 1;
          assertApproxEq(asset.fwd10[t], exp10, 1e-12, `${id}.fwd10[${t}]`);
        } else {
          assert.equal(asset.fwd10[t], null, `${id}.fwd10[${t}] tail must be null`);
        }
      }
    }
  });

  add('T1-REQ05-03', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    for (const id of ['SPX', 'SX5P', 'SXXP']) {
      const study = result.assets[id].backtest.ctRegimeStudy;
      assert.ok(Array.isArray(study) && study.length >= 2, `${id}.ctRegimeStudy must be a non-empty array`);
      let totalDays = 0;
      for (const row of study) {
        const cnt = row.count ?? row.days ?? row.n ?? row.sessions;
        assert.ok(typeof cnt === 'number' && Number.isInteger(cnt) && cnt >= 0, `${id} ctRegimeStudy invalid count`);
        totalDays += cnt;
        if (cnt > 0) {
          const hr = row.hitRate5d ?? row.hitRate ?? row.winRate5d ?? row.hitRatePct;
          if (hr != null) assertFinite(hr, `${id} ctRegimeStudy hitRate`);
        }
      }
      assert.equal(totalDays, 1282, `${id}.ctRegimeStudy counts must sum to 1282 backtest sessions`);
    }
  });

  add('T1-REQ05-04', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    for (const id of ['SPX', 'SX5P', 'SXXP', 'US_IT']) {
      const bt = result.assets[id].backtest;
      const len = bt.dates.length;
      assert.equal(len, 1282, `${id}.backtest.dates length`);
      assert.equal(bt.dates[0], '2022-01-03');
      for (const arrName of ['strategyCurve', 'strategyCurveRf', 'buyHoldCurve']) {
        assert.equal(bt[arrName].length, len, `${id}.backtest.${arrName} length`);
        assertApproxEq(bt[arrName][0], 100.0, 1e-9, `${id}.${arrName}[0] === 100`);
        for (let i = 0; i < len; i++) {
          assert.ok(Number.isFinite(bt[arrName][i]) && bt[arrName][i] > 0, `${id}.${arrName}[${i}] positive finite`);
        }
      }
      for (const ddName of ['drawdownStrat', 'drawdownBH']) {
        assert.equal(bt[ddName].length, len, `${id}.backtest.${ddName} length`);
        for (let i = 0; i < len; i++) {
          assert.ok(Number.isFinite(bt[ddName][i]) && bt[ddName][i] <= 1e-9, `${id}.${ddName}[${i}] <= 0`);
        }
      }
      for (const stName of ['stats', 'statsRf', 'bhStats']) {
        const st = bt[stName];
        assert.ok(st && typeof st === 'object', `${id}.backtest.${stName} required`);
        assertFinite(st.totalReturnPct, `${id}.${stName}.totalReturnPct`);
        assertFinite(st.sharpe, `${id}.${stName}.sharpe`);
        assertFinite(st.maxDrawdownPct, `${id}.${stName}.maxDrawdownPct`);
      }
    }
  });

  add('T1-REQ05-05', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    for (const id of ['SPX', 'SXXP']) {
      const bt = result.assets[id].backtest;
      assert.ok(Array.isArray(bt.yearlyReturns), `${id}.yearlyReturns array`);
      const years = bt.yearlyReturns.map((r) => String(r.year));
      for (const y of ['2022', '2023', '2024', '2025', '2026']) {
        assert.ok(years.includes(y), `${id}.yearlyReturns missing year ${y}`);
      }
      assert.ok(Array.isArray(bt.signalLog) && bt.signalLog.length > 0, `${id}.signalLog non-empty`);
      let prevDate = '';
      for (const ev of bt.signalLog) {
        const d = ev.date || ev.startDate;
        assert.match(String(d), /^202[2-6]-\d{2}-\d{2}$/, `${id}.signalLog valid backtest ISO date: ${d}`);
        if (prevDate) assert.ok(d >= prevDate, `${id}.signalLog chronological order: ${d} < ${prevDate}`);
        prevDate = d;
      }
    }
  });

  add('T1-REQ05-06', ({ mtsRoot }) => {
    const { Config, MathStats, QuantV4 } = loadAllV4Modules(mtsRoot);
    const ds = loadRealDataset(mtsRoot);
    const v4Tranche5 = getCachedDefaultV4(mtsRoot).result;
    const v4Tranche10 = QuantV4.computeAllV4(ds, Config, MathStats, {
      startDate: '2022-01-01',
      horizon: 10,
      rebalanceMode: 'tranche',
      txCostBps: 5,
    });
    const v4Weekly5 = QuantV4.computeAllV4(ds, Config, MathStats, {
      startDate: '2022-01-01',
      horizon: 5,
      rebalanceMode: 'weekly',
      txCostBps: 5,
    });

    // Verify exact H-day rolling average in tranche mode for H=5 and H=10
    for (const [res, H, tag] of [
      [v4Tranche5, 5, 'H=5'],
      [v4Tranche10, 10, 'H=10'],
    ]) {
      const spx = res.assets.SPX;
      for (const t of [300, 600, 1112, 1542]) {
        let sum = 0;
        for (let k = 0; k < H; k++) sum += spx.wRaw[t - k];
        assertApproxEq(spx.wTranche[t], sum / H, 1e-10, `SPX.wTranche[${t}] rolling ${tag} average`);
      }
    }
    // Weekly mode must produce valid [0,1] weights distinct from daily tranche smoothing
    let diffs = 0;
    for (let t = 261; t <= 1542; t++) {
      assertInRange(v4Weekly5.assets.SPX.wTranche[t], 0, 1, `weekly SPX.wTranche[${t}]`);
      if (Math.abs(v4Weekly5.assets.SPX.wTranche[t] - v4Tranche5.assets.SPX.wTranche[t]) > 1e-6) diffs++;
    }
    assert.ok(diffs > 50, `Weekly mode should differ from tranche mode across 2022-2026 (diffs=${diffs})`);
  });

  // =========================================================================
  // REQ-06 (F06): Exact 2-Zone Long-Only Allocation & Total Avoidance
  // =========================================================================

  add('T1-REQ06-01', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const z = result.zones;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      assertSimplex([z.wUSRaw[t], z.wEURaw[t]], z.cashRaw[t], 1e-12, `zones.raw[${t}]`);
      assertSimplex([z.wUSTranche[t], z.wEUTranche[t]], z.cashTranche[t], 1e-12, `zones.tranche[${t}]`);
    }
  });

  add('T1-REQ06-02', ({ mtsRoot }) => {
    const { MathStats } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const spx = result.assets.SPX;
    const sxxp = result.assets.SXXP;
    const z = result.zones;

    const sampleIdxs = [261, 320, 463, 600, 735, 936, 1112, 1300, 1502, 1542];
    for (const t of sampleIdxs) {
      const s11 = spx.sigH[t] * spx.sigH[t];
      const s22 = sxxp.sigH[t] * sxxp.sigH[t];
      const rho = z.corr5dUsEu[t];
      assertFinite(rho, `zones.corr5dUsEu[${t}]`);
      const s12 = rho * spx.sigH[t] * sxxp.sigH[t];
      const expected = MathStats.solveTwoZoneHalfKellyQP(spx.muHat[t], sxxp.muHat[t], s11, s22, s12);
      assertApproxEq(z.wUSRaw[t], expected.w1, 1e-8, `zones.wUSRaw[${t}] vs independent QP`);
      assertApproxEq(z.wEURaw[t], expected.w2, 1e-8, `zones.wEURaw[${t}] vs independent QP`);
      assertApproxEq(z.cashRaw[t], expected.cash, 1e-8, `zones.cashRaw[${t}] vs independent QP`);
    }
  });

  add('T1-REQ06-03', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const spx = result.assets.SPX;
    const sxxp = result.assets.SXXP;
    const z = result.zones;

    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      if (spx.muHat[t] <= 0) {
        assert.equal(z.wUSRaw[t], 0, `t=${t}: SPX.muHat<=0 must force wUSRaw===0`);
      }
      if (sxxp.muHat[t] <= 0) {
        assert.equal(z.wEURaw[t], 0, `t=${t}: SXXP.muHat<=0 must force wEURaw===0`);
      }
      if (spx.muHat[t] <= 0 && sxxp.muHat[t] <= 0) {
        assertApproxEq(z.cashRaw[t], 1.0, 1e-12, `t=${t}: both zones <=0 must force cashRaw===1`);
      }
    }
  });

  add('T1-REQ06-04', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const corr = result.zones.corr5dUsEu;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      assertInRange(corr[t], -1.0, 1.0, `zones.corr5dUsEu[${t}]`);
    }
    assert.ok(
      corr[1542] > 0.5,
      `Expected synchronous 5d US-EU correlation > 0.50 at 2026-12-01, got ${corr[1542]}`
    );
  });

  add('T1-REQ06-05', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const bt = result.zones.backtest;
    assert.ok(bt && typeof bt === 'object', 'zones.backtest required');

    const stratNode = extractBacktestSeries(bt, ['strategy', 'qp', 'strategyCurve', 'zoneCurve'], 'zones.backtest');
    const stratCurve = extractCurve(stratNode, 'zones.strategyCurve');
    const stratStats = extractStats(stratNode, bt, ['stats', 'strategyStats', 'qpStats'], 'zones.stats');
    assertApproxEq(stratCurve[0], 100.0, 1e-9, 'zones strategy starts at 100');
    assertFinite(stratStats.sharpe, 'zones.stats.sharpe');
    assertFinite(stratStats.sortino, 'zones.stats.sortino');
    assertFinite(stratStats.maxDrawdownPct, 'zones.stats.maxDrawdownPct');
    assertFinite(stratStats.avgExposurePct, 'zones.stats.avgExposurePct');
    assertFinite(stratStats.zeroExposureDaysPct, 'zones.stats.zeroExposureDaysPct');

    const rfNode = extractBacktestSeries(bt, ['strategyRf', 'qpRf', 'strategyCurveRf', 'zoneCurveRf'], 'zones.backtest Rf');
    const rfCurve = extractCurve(rfNode, 'zones.strategyCurveRf');
    assertApproxEq(rfCurve[0], 100.0, 1e-9, 'zones +Rf starts at 100');

    const benchNode = extractBacktestSeries(bt, ['bench5050', 'benchmark', 'buyHoldCurve', 'benchCurve'], 'zones.backtest 50/50');
    const benchCurve = extractCurve(benchNode, 'zones.bench5050');
    assertApproxEq(benchCurve[0], 100.0, 1e-9, 'zones 50/50 bench starts at 100');
  });

  add('T1-REQ06-06', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const z = result.zones;
    const H = result.options.horizon;
    for (const t of [300, 600, 1112, 1542]) {
      let sumUS = 0;
      let sumEU = 0;
      for (let k = 0; k < H; k++) {
        sumUS += z.wUSRaw[t - k];
        sumEU += z.wEURaw[t - k];
      }
      assertApproxEq(z.wUSTranche[t], sumUS / H, 1e-10, `zones.wUSTranche[${t}] rolling ${H}d avg`);
      assertApproxEq(z.wEUTranche[t], sumEU / H, 1e-10, `zones.wEUTranche[${t}] rolling ${H}d avg`);
      assertApproxEq(z.wUSTranche[t] + z.wEUTranche[t] + z.cashTranche[t], 1.0, 1e-12, `zones tranche unit sum [${t}]`);
    }
  });

  // =========================================================================
  // REQ-07 (F07a): Dynamic 0-22 GICS Sector Selection & Total Avoidance
  // =========================================================================

  add('T1-REQ07-01', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    assert.equal(p.sectorIds.length, 22);
    const usCount = p.sectorIds.filter((id) => id.startsWith('US_')).length;
    const euCount = p.sectorIds.filter((id) => id.startsWith('EU_')).length;
    assert.equal(usCount, 11);
    assert.equal(euCount, 11);

    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      for (const arrName of ['weightsRaw', 'weightsTranche', 'weightsStandalone']) {
        const row = p[arrName][t];
        assert.ok(Array.isArray(row) && row.length === 22, `portfolio.${arrName}[${t}] length 22`);
        for (let i = 0; i < 22; i++) {
          assert.ok(Number.isFinite(row[i]) && row[i] >= -1e-12, `portfolio.${arrName}[${t}][${i}] >= 0`);
        }
      }
    }
  });

  add('T1-REQ07-02', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      const sumRaw = p.weightsRaw[t].reduce((a, b) => a + b, 0);
      assertApproxEq(sumRaw, p.totalEquityRaw[t], 1e-12, `sum(weightsRaw[${t}]) === totalEquityRaw`);
      assertApproxEq(p.totalEquityRaw[t] + p.cashRaw[t], 1.0, 1e-12, `totalEquityRaw + cashRaw === 1 [${t}]`);

      const sumTr = p.weightsTranche[t].reduce((a, b) => a + b, 0);
      assertApproxEq(sumTr, p.totalEquityTranche[t], 1e-12, `sum(weightsTranche[${t}]) === totalEquityTranche`);
      assertApproxEq(p.totalEquityTranche[t] + p.cashTranche[t], 1.0, 1e-12, `totalEquityTranche + cashTranche === 1 [${t}]`);
    }
  });

  add('T1-REQ07-03', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    let sawBelow11 = false;
    let sawAbove11 = false;

    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      let exactActive = 0;
      for (let i = 0; i < 22; i++) {
        const sid = p.sectorIds[i];
        const w = p.weightsRaw[t][i];
        if (w > 1e-12) exactActive++;
        if (result.assets[sid].muHat[t] <= 0) {
          assert.equal(w, 0, `t=${t}, ${sid}: muHat<=0 must force weightsRaw===0`);
        }
      }
      assert.equal(p.activeCountRaw[t], exactActive, `activeCountRaw[${t}] mismatch`);
      if (exactActive < 11) sawBelow11 = true;
      if (exactActive > 11) sawAbove11 = true;
    }
    assert.ok(sawBelow11, 'Dynamic 0-22 portfolio must drop below 11 active sectors in bear/stress regimes');
    assert.ok(sawAbove11, 'Dynamic 0-22 portfolio must exceed 11 active sectors in broad bull regimes (no forced Top 11!)');
  });

  add('T1-REQ07-04', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    const z = result.zones;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      let usSum = 0;
      let euSum = 0;
      for (let i = 0; i < 22; i++) {
        if (p.sectorIds[i].startsWith('US_')) usSum += p.weightsRaw[t][i];
        else euSum += p.weightsRaw[t][i];
      }
      assert.ok(usSum <= z.wUSRaw[t] + 1e-9, `t=${t}: US sector sum ${usSum} > zones.wUSRaw ${z.wUSRaw[t]}`);
      assert.ok(euSum <= z.wEURaw[t] + 1e-9, `t=${t}: EU sector sum ${euSum} > zones.wEURaw ${z.wEURaw[t]}`);
      if (z.wUSRaw[t] === 0) assert.equal(usSum, 0, `t=${t}: wUSRaw===0 => all US sectors 0`);
      if (z.wEURaw[t] === 0) assert.equal(euSum, 0, `t=${t}: wEURaw===0 => all EU sectors 0`);
    }
  });

  add('T1-REQ07-05', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    assert.equal(typeof p.getAllocationAt, 'function');
    const parsed = extractAllocationSnapshot(p.getAllocationAt(1542), 22);
    let sumRaw = 0;
    for (let i = 0; i < 22; i++) {
      const row = parsed.rows[i];
      assertApproxEq(row.wRaw, p.weightsRaw[1542][p.sectorIds.indexOf(row.id)], 1e-10, `alloc[${row.id}].wRaw`);
      assert.ok(row.wTranche != null, `alloc[${row.id}] missing wTranche`);
      assert.ok(row.wStandalone != null, `alloc[${row.id}] missing wStandalone`);
      assert.ok(row.corrUsIt != null, `alloc[${row.id}] missing corrToUsIt`);
      sumRaw += row.wRaw;
    }
    assert.ok(parsed.cashRaw != null, 'getAllocationAt missing cash');
    assertApproxEq(sumRaw + parsed.cashRaw, 1.0, 1e-9, 'getAllocationAt weights + cash === 1');
  });

  add('T1-REQ07-06', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const bt = result.portfolio.backtest;
    assert.ok(bt && typeof bt === 'object', 'portfolio.backtest required');

    for (const key of ['withAntiCluster', 'withoutAntiCluster', 'bench5050', 'benchEW22']) {
      assert.ok(bt[key] != null, `portfolio.backtest.${key} required`);
      const curve = extractCurve(bt[key], `portfolio.backtest.${key}`);
      assertApproxEq(curve[0], 100.0, 1e-9, `portfolio.backtest.${key}[0] === 100`);
      assert.equal(curve.length, 1282, `portfolio.backtest.${key} length`);
    }
    assert.ok(Array.isArray(bt.yearlyReturns) && bt.yearlyReturns.length >= 5, 'portfolio.backtest.yearlyReturns 5 years');
    assert.ok(bt.ctQualityStats && typeof bt.ctQualityStats === 'object', 'portfolio.backtest.ctQualityStats required');
  });

  // =========================================================================
  // REQ-08 (F07b): AI Cross-Sector Correlation & Anti-Cluster Risk-Budgeting
  // =========================================================================

  add('T1-REQ08-01', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    for (const win of [60, 126]) {
      const snap = p.getCorrelationMatrixAt(1542, win);
      const M = extractCorrelationMatrix(snap);
      assertSymmetricCorrMatrix(M, 22, `corrMatrix(1542, ${win})`);
    }
  });

  add('T1-REQ08-02', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const delta = result.portfolio.lwDelta;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      assertInRange(delta[t], 0.0, 1.0, `portfolio.lwDelta[${t}]`);
    }
  });

  add('T1-REQ08-03', ({ mtsRoot }) => {
    const { MathStats } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    let checkedActive = 0;

    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      const K = p.activeCountRaw[t];
      if (K >= 1) {
        checkedActive++;
        assert.ok(p.dr[t] != null && p.dr[t] >= 1.0 - 1e-9, `t=${t} (K=${K}): DR=${p.dr[t]} < 1`);
        assertInRange(p.nEffWeights[t], 1.0 - 1e-6, K + 1e-6, `nEffWeights[${t}]`);
        assertInRange(p.nEffRC[t], 1.0 - 1e-6, K + 1e-6, `nEffRC[${t}]`);
      }
    }
    assert.ok(checkedActive > 200, `Expected >200 active days across 2022-2026, got ${checkedActive}`);

    // Independent mathematical DR check on an active date using Ledoit-Wolf 5d shrunk cov
    const probeIdx = [1502, 1542, 1000, 700].find((t) => p.activeCountRaw[t] >= 4);
    assert.ok(probeIdx != null, 'Could not find active day with K>=4 for independent DR check');
    const activeIndices = [];
    const activeWeights = [];
    for (let i = 0; i < 22; i++) {
      if (p.weightsRaw[probeIdx][i] > 1e-12) {
        activeIndices.push(i);
        activeWeights.push(p.weightsRaw[probeIdx][i]);
      }
    }
    // Build 5-day return matrix for active sectors over 60d or 126d window and check exact DR formula bounds
    const matSnap = p.getCorrelationMatrixAt(probeIdx, 126);
    if (matSnap && Array.isArray(matSnap.cov) && matSnap.cov.length === 22) {
      const subCov = activeIndices.map((i) => activeIndices.map((j) => matSnap.cov[i][j]));
      const drIndep = computeIndependentDR(activeWeights, subCov);
      assertApproxEq(p.dr[probeIdx], drIndep, 1e-2, `Independent DR parity at t=${probeIdx}`);
    } else {
      // Even without exposed .cov on matrix snapshot, compute independent 126d LW cov directly from prices
      const retRows = [];
      for (let s = probeIdx - 125; s <= probeIdx; s++) {
        retRows.push(
          activeIndices.map((idx22) => {
            const pr = result.assets[p.sectorIds[idx22]].prices;
            return pr[s] / pr[s - 5] - 1;
          })
        );
      }
      const lw = MathStats.ledoitWolfShrinkageCov(retRows, 5);
      const drIndep = computeIndependentDR(activeWeights, lw.cov);
      assert.ok(drIndep >= 1.0 - 1e-9 && Math.abs(p.dr[probeIdx] - drIndep) < 0.35, `DR sanity at t=${probeIdx}: engine=${p.dr[probeIdx]}, indep=${drIndep}`);
    }
  });

  add('T1-REQ08-04', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      assertInRange(p.pc1AbsorptionRaw[t], 1e-6, 1.0, `pc1AbsorptionRaw[${t}]`);
      assertInRange(p.pc1AbsorptionRel[t], 1e-6, 1.0, `pc1AbsorptionRel[${t}]`);
    }
  });

  add('T1-REQ08-05', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const rc = result.portfolio.rollingCorrToUsIt;
    assert.ok(rc && typeof rc === 'object', 'rollingCorrToUsIt required');
    for (const sid of result.portfolio.sectorIds) {
      assert.ok(Array.isArray(rc[sid]) && rc[sid].length === 1543, `rollingCorrToUsIt[${sid}] length`);
      assertInRange(rc[sid][1542], -1.0, 1.0, `rollingCorrToUsIt[${sid}][1542]`);
    }
    assertApproxEq(rc.US_IT[1542], 1.0, 1e-9, 'rollingCorrToUsIt.US_IT[1542] === 1');
    // Verified empirical Oct-Dec 2026 decoupling on real Bloomberg snapshot
    assert.ok(rc.EU_IT[1542] > 0.65, `Expected EU_IT corr to US_IT > 0.65 at 2026-12-01, got ${rc.EU_IT[1542]}`);
    assert.ok(rc.US_IND[1542] > 0.35, `Expected US_IND corr to US_IT > 0.35 at 2026-12-01, got ${rc.US_IND[1542]}`);
    assert.ok(rc.US_CS[1542] < -0.10, `Expected US_CS corr to US_IT < -0.10 at 2026-12-01, got ${rc.US_CS[1542]}`);
    assert.ok(rc.EU_CS[1542] < -0.10, `Expected EU_CS corr to US_IT < -0.10 at 2026-12-01, got ${rc.EU_CS[1542]}`);
  });

  add('T1-REQ08-06', ({ mtsRoot }) => {
    const { result } = getCachedDefaultV4(mtsRoot);
    const p = result.portfolio;
    let reweightedDays = 0;

    for (let t = result.backtestStartIdx; t <= result.lastValidIdx; t++) {
      assertInRange(p.aiClusterWeightRaw[t], 0, p.totalEquityRaw[t] + 1e-9, `aiClusterWeightRaw[${t}]`);
      assertInRange(p.aiClusterWeightAdjusted[t], 0, p.totalEquityRaw[t] + 1e-9, `aiClusterWeightAdjusted[${t}]`);
      if (p.activeCountRaw[t] >= 3) {
        let maxDiff = 0;
        for (let i = 0; i < 22; i++) {
          maxDiff = Math.max(maxDiff, Math.abs(p.weightsRaw[t][i] - p.weightsStandalone[t][i]));
        }
        if (maxDiff > 1e-4) reweightedDays++;
      }
    }
    assert.ok(
      reweightedDays > 100,
      `Anti-Cluster Risk Budgeting must visibly adjust sector weights vs standalone across active dates (reweightedDays=${reweightedDays})`
    );
  });
}

module.exports = { register };
