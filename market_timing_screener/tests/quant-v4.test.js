'use strict';

const assert = require('node:assert/strict');
const Config = require('../js/config.js');
const MathStats = require('../js/math-stats.js');
const Parser = require('../js/parser.js');
const Snapshot = require('../js/bbg-snapshot.js');
const Demo = require('../js/demo-data.js');
const QuantV4 = require('../js/quant-v4.js');
const CsvAudit = require('../js/csv-audit.js');
const { inspectFormulaAuditCsv } = require('./e2e/helpers/excel-formula-eval.js');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  [OK] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failed++;
  }
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

console.log('Exécution des tests unitaires V4 — QuantV4, Anti-Cluster IA & Audit Excel');

const realDataset = Snapshot.loadSnapshotDataset(Parser, Config);
const tStart = Date.now();
const v4 = QuantV4.computeAllV4(realDataset, Config, MathStats, {
  startDate: '2022-01-01',
  horizon: 5,
  rebalanceMode: 'tranche',
  txCostBps: 5,
});
const elapsedMs = Date.now() - tStart;

test('V4-01: Exécution complète < 5s sur snapshot Bloomberg réel (1 543 séances, 25 actifs)', () => {
  assert.ok(elapsedMs < 5000, `Durée ${elapsedMs}ms > 5000ms`);
  assert.equal(v4.dates.length, 1543);
  assert.equal(v4.dates[v4.backtestStartIdx], '2022-01-03');
  assert.equal(v4.dates[v4.lastValidIdx], '2026-12-01');
  assert.equal(Object.keys(v4.assets).length, 25);
  assert.equal(v4.dataHealth.naCount, 0);
  assert.equal(v4.dataHealth.macroCount, 9);
});

test('V4-02: Causalité stricte bit-à-bit (perturbation future u > t => diff === 0 en t)', () => {
  const cutoff = 900;
  const perturbed = deepClone(realDataset);
  for (const k of Object.keys(perturbed.prices)) {
    for (let i = cutoff + 1; i < perturbed.prices[k].length; i++) {
      perturbed.prices[k][i] *= 0.42;
    }
  }
  for (const k of Object.keys(perturbed.macro)) {
    for (let i = cutoff + 1; i < perturbed.macro[k].length; i++) {
      perturbed.macro[k][i] = (perturbed.macro[k][i] || 0) * 2.5 + 7;
    }
  }
  const v4p = QuantV4.computeAllV4(perturbed, Config, MathStats, {
    startDate: '2022-01-01',
    horizon: 5,
    rebalanceMode: 'tranche',
    txCostBps: 5,
  });

  for (const id of ['SPX', 'SXXP', 'US_IT', 'EU_CS']) {
    assert.equal(v4p.assets[id].irHat[cutoff], v4.assets[id].irHat[cutoff], `${id} irHat`);
    assert.equal(v4p.assets[id].muHat[cutoff], v4.assets[id].muHat[cutoff], `${id} muHat`);
    assert.equal(v4p.assets[id].wRaw[cutoff], v4.assets[id].wRaw[cutoff], `${id} wRaw`);
  }
  assert.equal(v4p.zones.wUSRaw[cutoff], v4.zones.wUSRaw[cutoff]);
  assert.equal(v4p.zones.wEURaw[cutoff], v4.zones.wEURaw[cutoff]);
  assert.equal(v4p.portfolio.totalEquityRaw[cutoff], v4.portfolio.totalEquityRaw[cutoff]);
  assert.equal(v4p.portfolio.lwDelta[cutoff], v4.portfolio.lwDelta[cutoff]);
});

test('V4-03: Embargo strict H=5 vs H=10 (différence exacte de 5 observations) & isolation US/EU', () => {
  const v4H10 = QuantV4.computeAllV4(realDataset, Config, MathStats, {
    startDate: '2022-01-01',
    horizon: 10,
    rebalanceMode: 'tranche',
    txCostBps: 5,
  });
  const t = 1100;
  assert.equal(v4.assets.SPX.trainCount[t] - v4H10.assets.SPX.trainCount[t], 5);

  const mutUS = deepClone(realDataset);
  for (let i = 0; i < mutUS.macro.VIX.length; i++) mutUS.macro.VIX[i] = (mutUS.macro.VIX[i] || 15) * 1.9;
  const v4MutUS = QuantV4.computeAllV4(mutUS, Config, MathStats, { startDate: '2022-01-01', horizon: 5 });
  assert.equal(v4MutUS.assets.SXXP.muHat[t], v4.assets.SXXP.muHat[t], 'Mutation macro US ne doit pas altérer SXXP');
  assert.equal(v4MutUS.assets.EU_IT.muHat[t], v4.assets.EU_IT.muHat[t], 'Mutation macro US ne doit pas altérer EU_IT');
});

test('V4-04: Réconciliation exacte SUMPRODUCT (< 1e-12) et règle Half-Kelly 0 % sur E[r] <= 0', () => {
  for (const id of ['SPX', 'SX5P', 'SXXP', 'US_IT', 'EU_CS']) {
    const a = v4.assets[id];
    for (let t = v4.backtestStartIdx; t <= v4.lastValidIdx; t++) {
      if (a.muHat[t] <= 0) {
        assert.equal(a.wRaw[t], 0, `${id} à t=${t}: mu<=0 doit imposer wRaw=0`);
        assert.equal(a.status[t], 'AVOID');
      }
      assert.ok(a.wRaw[t] >= 0 && a.wRaw[t] <= 1);
    }
    const audit = a.getFormulaAuditAt(v4.lastValidIdx);
    assert.ok(Math.abs(audit.sumCheckDiff) < 1e-12, `${id} sumCheckDiff=${audit.sumCheckDiff}`);
  }
});

test('V4-05: Allocation 2 Zones QP & Évitement total Long-Only (0 % actions / 100 % Cash)', () => {
  let zeroUS = 0;
  let zeroEU = 0;
  let zeroBoth = 0;
  for (let t = v4.backtestStartIdx; t <= v4.lastValidIdx; t++) {
    const s = v4.zones.wUSRaw[t] + v4.zones.wEURaw[t] + v4.zones.cashRaw[t];
    assert.ok(Math.abs(s - 1) < 1e-10, `Simplexe 2 zones brisé en t=${t}: ${s}`);
    if (v4.zones.wUSRaw[t] === 0) zeroUS++;
    if (v4.zones.wEURaw[t] === 0) zeroEU++;
    if (v4.zones.cashRaw[t] === 1) zeroBoth++;
  }
  assert.ok(zeroUS > 50, 'US doit présenter des séances évitées à 0 %');
  assert.ok(zeroEU > 50, 'EU doit présenter des séances évitées à 0 %');
  assert.ok(zeroBoth > 20, 'Évitement total 100 % Cash doit survenir sur 2022-2026');
});

test('V4-06: Portefeuille dynamique 0–22 secteurs, Anti-Cluster IA (Ledoit-Wolf + DR >= 1 + corr 5j)', () => {
  const counts = new Set();
  for (let t = v4.backtestStartIdx; t <= v4.lastValidIdx; t++) {
    const k = v4.portfolio.activeCountRaw[t];
    counts.add(k);
    assert.ok(k >= 0 && k <= 22);
    assert.ok(Math.abs(v4.portfolio.totalEquityRaw[t] + v4.portfolio.cashRaw[t] - 1) < 1e-10);
    if (k >= 1) {
      assert.ok(v4.portfolio.dr[t] >= 1 - 1e-6, `DR=${v4.portfolio.dr[t]} < 1 en t=${t}`);
    }
  }
  assert.ok(counts.has(0), 'Le portefeuille doit atteindre 0/22 secteurs en régime défavorable');
  assert.ok(Math.max(...counts) > 11, 'Le portefeuille doit dépasser 11 secteurs (zéro plafond Top 11)');

  const corrEnd = v4.portfolio.getCorrelationMatrixAt(v4.lastValidIdx, 60);
  const iUsIt = corrEnd.sectorIds.indexOf('US_IT');
  const iEuIt = corrEnd.sectorIds.indexOf('EU_IT');
  const iUsCs = corrEnd.sectorIds.indexOf('US_CS');
  assert.ok(corrEnd.matrix[iUsIt][iEuIt] > 0.70, `Corr 5j US_IT/EU_IT=${corrEnd.matrix[iUsIt][iEuIt]}`);
  assert.ok(corrEnd.matrix[iUsIt][iUsCs] < 0, `Corr 5j US_IT/US_CS=${corrEnd.matrix[iUsIt][iUsCs]}`);
});

test('V4-07: Surperformance hors-échantillon 2022–2026 nette 5 bps (Sharpe & MaxDD vs Passif)', () => {
  const spxBt = v4.assets.SPX.backtest;
  const sxxpBt = v4.assets.SXXP.backtest;
  const pBt = v4.portfolio.backtest;

  assert.ok(spxBt.stats.sharpe > spxBt.bhStats.sharpe, 'SPX Sharpe V4 > Passif');
  assert.ok(spxBt.stats.maxDrawdownPct > spxBt.bhStats.maxDrawdownPct, 'SPX MaxDD V4 meilleur que Passif');
  assert.ok(sxxpBt.stats.sharpe > sxxpBt.bhStats.sharpe, 'SXXP Sharpe V4 > Passif');
  assert.ok(pBt.withAntiCluster.stats.sharpe > pBt.bench5050.stats.sharpe, 'Portefeuille Anti-Cluster Sharpe > 50/50');
  assert.ok(pBt.withAntiCluster.stats.maxDrawdownPct > pBt.bench5050.stats.maxDrawdownPct, 'Portefeuille Anti-Cluster MaxDD > 50/50');
});

test('V4-08: 4 Exports CSV Excel FR & International + évaluation indépendante des formules Excel live', () => {
  for (const locale of ['fr', 'intl']) {
    const fSheet = CsvAudit.buildSingleDayFormulaSheetCsv(v4, 'SPX', v4.lastValidIdx, locale);
    const evalRes = inspectFormulaAuditCsv(fSheet.content, locale);
    assert.ok(evalRes.formulas.length >= 10, `Formules live attendues (${locale})`);
    assert.equal(evalRes.errors.length, 0, `Erreurs Excel (${locale}): ${JSON.stringify(evalRes.errors)}`);
    assert.ok(evalRes.reconciliationCells.length >= 3, `Lignes réconciliation attendues (${locale})`);
    for (const c of evalRes.reconciliationCells) {
      assert.ok(Math.abs(c.value) < 1e-6, `Ecart Excel ${c.ref} (${locale}) = ${c.value}`);
    }
    if (locale === 'fr') {
      assert.equal(evalRes.unquotedFrCheck.ok, true, 'Nombres FR non quotés requis');
    }

    const daily = CsvAudit.buildDailyAssetAuditCsv(v4, 'SXXP', locale);
    assert.equal(daily.rowCount, 1282);
    const snap = CsvAudit.buildSectorAllocationCsv(v4, v4.lastValidIdx, 'snapshot', locale);
    assert.ok(snap.rowCount >= 23);
    const hist = CsvAudit.buildSectorAllocationCsv(v4, v4.lastValidIdx, 'history', locale);
    assert.equal(hist.rowCount, 1282);
    const corr = CsvAudit.buildCorrelationMatrixCsv(v4, v4.lastValidIdx, 60, locale);
    assert.equal(corr.rowCount, 22);
  }
});

test('V4-09: Exécution complète propre sur jeu Démo 2021–2026 (0 NaN)', () => {
  const demoDs = Demo.generateDemoDataset(Config);
  const v4Demo = QuantV4.computeAllV4(demoDs, Config, MathStats, { startDate: '2022-01-01', horizon: 5 });
  assert.equal(v4Demo.dates.length, demoDs.dates.length);
  assert.ok(Number.isFinite(v4Demo.portfolio.backtest.withAntiCluster.stats.sharpe));
  assert.ok(Number.isFinite(v4Demo.zones.backtest.stats.totalReturnPct));
});

console.log(`\nRésultat QuantV4 : ${passed}/${passed + failed} tests réussis.`);
if (failed > 0) process.exit(1);
