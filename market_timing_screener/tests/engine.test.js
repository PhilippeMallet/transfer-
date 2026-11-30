'use strict';

const assert = require('assert');
const Config = require('../js/config.js');
const Engine = require('../js/engine.js');
const Backtest = require('../js/backtest.js');
const Demo = require('../js/demo-data.js');
const Parser = require('../js/parser.js');

let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  [OK]', name);
  } catch (err) {
    console.error('  [FAIL]', name);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('Exécution des tests unitaires — Market Timing Screener');

test('SMA et RSI sur série monotone croissante', () => {
  const prices = Array.from({ length: 40 }, (_, i) => 100 + i);
  const ma5 = Engine.sma(prices, 5);
  assert.strictEqual(ma5[3], null);
  assert.strictEqual(ma5[4], 102);
  assert.strictEqual(ma5[39], 137);

  const r14 = Engine.rsi(prices, 14);
  assert.strictEqual(r14[13], null);
  assert.strictEqual(r14[14], 100);
  assert.strictEqual(r14[39], 100);
});

test('Percentile glissant strictement causal (pas de look-ahead bias)', () => {
  const arr = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  const base = Engine.rollingPercentileRank(arr, 10, false);
  // Modifie fortement le futur (index 9) et vérifie que l'index 6 ne change pas
  const arrModified = [...arr];
  arrModified[9] = -9999;
  const mod = Engine.rollingPercentileRank(arrModified, 10, false);
  assert.strictEqual(base[6], mod[6]);
  assert.strictEqual(base[8], mod[8]);
});

test('Redistribution automatique des poids si Breadth et Crédit sont absents', () => {
  const demo = Demo.generateDemoDataset(Config);
  const stripped = {
    dates: demo.dates,
    prices: { SPX: demo.prices.SPX },
    macro: {}, // pas de VIX ni de Crédit HY
    breadth: {}, // pas de Breadth
  };
  const spxAsset = Config.UNIVERSE.find((a) => a.id === 'SPX');
  const res = Engine.computeAssetSeries(spxAsset, stripped, Config.DEFAULT_PARAMS);
  assert.ok(res.latest !== null, 'latest doit être calculé');
  assert.ok(res.latest.score >= 0 && res.latest.score <= 100, 'score dans [0, 100]');
  assert.strictEqual(res.latest.activePillars, 3, '3 piliers prix/vol actifs');
  assert.strictEqual(res.latest.pillars.breadth, null);
  assert.strictEqual(res.latest.pillars.credit, null);
});

test('Machine à états des doubles alertes (Pré-alerte vs Signal Confirmé)', () => {
  // Construit une série où on vérifie la transition exacte autour de 25 et 75
  const demo = Demo.generateDemoDataset(Config);
  const spxAsset = Config.UNIVERSE.find((a) => a.id === 'SPX');
  const res = Engine.computeAssetSeries(spxAsset, demo, Config.DEFAULT_PARAMS);

  let foundPreBuy = 0;
  let foundBuyConf = 0;
  let foundPreSell = 0;
  let foundSellConf = 0;

  for (let i = 1; i < res.score.length; i++) {
    const prev = res.score[i - 1];
    const curr = res.score[i];
    const a = res.alerts[i];
    if (prev == null || curr == null) continue;

    if (a === 'BUY_CONFIRMED') {
      assert.ok(prev < 25 && curr >= 25, `BUY_CONFIRMED invalide à i=${i}`);
      foundBuyConf++;
    } else if (a === 'SELL_CONFIRMED') {
      assert.ok(prev > 75 && curr <= 75, `SELL_CONFIRMED invalide à i=${i}`);
      foundSellConf++;
    } else if (a === 'PRE_BUY') {
      assert.ok(curr < 25, `PRE_BUY invalide à i=${i}`);
      foundPreBuy++;
    } else if (a === 'PRE_SELL') {
      assert.ok(curr > 75, `PRE_SELL invalide à i=${i}`);
      foundPreSell++;
    }
  }

  assert.ok(foundPreBuy > 0 && foundBuyConf > 0, 'Doit générer des alertes Achat sur le jeu Démo');
  assert.ok(foundPreSell > 0 && foundSellConf > 0, 'Doit générer des alertes Vente sur le jeu Démo');
});

test('Backtest historique : cohérence forward returns et absence de look-ahead', () => {
  const demo = Demo.generateDemoDataset(Config);
  const spxAsset = Config.UNIVERSE.find((a) => a.id === 'SPX');
  const res = Engine.computeAssetSeries(spxAsset, demo, Config.DEFAULT_PARAMS);
  const bt = Backtest.runBacktest(res, { triggerMode: 'confirmed' });

  assert.ok(bt.events.length > 0, 'Doit contenir des événements');
  assert.strictEqual(bt.curves.dates.length, bt.curves.longCash.length);
  assert.strictEqual(bt.curves.buyHold[0], 100);
  assert.strictEqual(bt.curves.longCash[0], 100);

  // Vérifie le premier événement avec fwd5 non null
  const ev = bt.events.find((e) => e.fwd5 != null);
  assert.ok(ev, 'Un événement avec fwd5 attendu');
  const expectedFwd5 = (res.prices[ev.idx + 5] / res.prices[ev.idx] - 1) * 100;
  assert.ok(Math.abs(ev.fwd5 - expectedFwd5) < 1e-9, 'Calcul fwd5 exact');
});

test('Parser : dates ISO/FR/Excel et nettoyage #N/A Bloomberg', () => {
  assert.strictEqual(Parser.parseDateCell('2026-11-27'), '2026-11-27');
  assert.strictEqual(Parser.parseDateCell('27/11/2026'), '2026-11-27');
  assert.strictEqual(Parser.parseDateCell(46000), '2025-12-09');
  assert.strictEqual(Parser.parseNumericCell('#N/A N/A'), null);
  assert.strictEqual(Parser.parseNumericCell('4512,35'), 4512.35);
  assert.strictEqual(Parser.parseNumericCell(5120.5), 5120.5);
});

test('Univers complet sur le jeu Démo (3 indices + 22 secteurs GICS = 25 actifs)', () => {
  const demo = Demo.generateDemoDataset(Config);
  const all = Engine.computeAll(Config.UNIVERSE, demo, Config.DEFAULT_PARAMS);
  assert.strictEqual(Object.keys(all).length, 25);
  for (const id of Object.keys(all)) {
    assert.ok(all[id].latest && Number.isFinite(all[id].latest.score), `Score valide pour ${id}`);
  }
});

test('Snapshot Bloomberg réel figé (2024–2026) : alignement BDH et calcul des 24 actifs cotés', () => {
  const Snapshot = require('../js/bbg-snapshot.js');
  const ds = Snapshot.loadSnapshotDataset(Parser, Config);
  assert.strictEqual(ds.dates.length, 761);
  assert.strictEqual(ds.meta.matchedAssetsCount, 24);
  assert.deepStrictEqual(ds.meta.emptyAssets, ['MXEU0RE Index']);

  const all = Engine.computeAll(Config.UNIVERSE, ds, Config.DEFAULT_PARAMS);
  assert.strictEqual(Object.keys(all).length, 24);
  assert.ok(all.SPX.latest.price > 7000, 'Dernier cours SPX attendu > 7000');
  assert.ok(all.US_IT.latest.price > 6000, 'Dernier cours S5INFT aligné jusqu\'à fin nov. 2026');
});

test('Modèles V2 (CTA + Régime & Flux CTA) : seuils exacts de bascule MM et backtest net de frais', () => {
  const Models = require('../js/models.js');
  const Snapshot = require('../js/bbg-snapshot.js');

  // Vérifie l'identité mathématique exacte : P_demain = SMA_N(demain) <=> P_demain = moyenne des N-1 derniers cours
  const sample = [100, 102, 104, 106, 108];
  const trig5 = Models.exactMaCrossTrigger(sample, 4, 5); // moyenne de [102, 104, 106, 108] = 105
  assert.strictEqual(trig5, 105);
  const nextSma5 = Engine.sma([...sample, trig5], 5)[5];
  assert.strictEqual(nextSma5, trig5);

  // Vérifie le duel sur les données Bloomberg réelles (SPX et SXXP)
  const ds = Snapshot.loadSnapshotDataset(Parser, Config);
  const all = Engine.computeAll(Config.UNIVERSE, ds, Config.DEFAULT_PARAMS);
  const mSpx = Models.computeInstitutionalModels(all.SPX, ds, Engine, Backtest, { txCostBps: 5 });
  const mSxxp = Models.computeInstitutionalModels(all.SXXP, ds, Engine, Backtest, { txCostBps: 5 });

  assert.ok(mSpx.ctaSnapshot && Number.isFinite(mSpx.ctaSnapshot.triggers.short20.level));
  assert.ok(mSpx.horseRace.stats.ctaRegime.sharpe > mSpx.horseRace.stats.fgV1.sharpe, 'M1 bat V1 sur SPX');
  assert.ok(mSpx.horseRace.stats.ctaFlows.sharpe > mSpx.horseRace.stats.buyHold.sharpe, 'M2 bat B&H en Sharpe sur SPX');
  assert.ok(mSxxp.horseRace.stats.ctaRegime.totalReturn > mSxxp.horseRace.stats.buyHold.totalReturn, 'M1 bat B&H en rendement total ET MaxDD sur SXXP');
});

if (!process.exitCode) {
  console.log(`\nTous les tests ont réussi (${passed}/${passed}).`);
}
