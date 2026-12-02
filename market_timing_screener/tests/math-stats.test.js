'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const Config = require('../js/config.js');
const MathStats = require('../js/math-stats.js');
const Backtest = require('../js/backtest.js');
const Demo = require('../js/demo-data.js');
const Parser = require('../js/parser.js');
const Snapshot = require('../js/bbg-snapshot.js');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function assertClose(actual, expected, tol, msg) {
  assert.ok(
    typeof actual === 'number' && Number.isFinite(actual),
    `${msg || 'assertClose'}: valeur non finie (${actual})`
  );
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tol,
    `${msg || 'assertClose'}: attendu ${expected} ± ${tol}, obtenu ${actual} (écart ${diff})`
  );
}

// Helper: build 126-day trailing 5-day return matrix for the 22 GICS sectors from real Bloomberg snapshot
function buildBloomberg22SectorReturns5d(snapshot, endIdx, windowLen) {
  const sectorIds = Config.UNIVERSE.filter((a) => a.kind === 'sector').map((a) => a.id);
  const rows = [];
  for (let t = endIdx - windowLen + 1; t <= endIdx; t++) {
    const row = [];
    for (const sid of sectorIds) {
      const p = snapshot.prices[sid];
      row.push(p[t] / p[t - 5] - 1);
    }
    rows.push(row);
  }
  return { sectorIds, rows };
}

// ---------------------------------------------------------------------------
// 1. Dual UMD Browser & Node Export Contract
// ---------------------------------------------------------------------------
test('F02-01: Dual UMD export contract (Node module.exports & Browser window.MTS.MathStats)', () => {
  const expectedKeys = [
    'choleskySolve',
    'computeCausalVol',
    'computeExtendedCurveStats',
    'computePCADiagnostics',
    'expandingNormalScores',
    'ledoitWolfShrinkageCov',
    'normCdf',
    'normInv',
    'solveRiskBudgeting',
    'solveTwoZoneHalfKellyQP',
  ];
  assert.deepStrictEqual(Object.keys(MathStats).sort(), expectedKeys);
  for (const k of expectedKeys) {
    assert.strictEqual(typeof MathStats[k], 'function', `${k} doit être une fonction`);
  }

  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'math-stats.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox);
  assert.ok(sandbox.window.MTS && sandbox.window.MTS.MathStats, 'window.MTS.MathStats doit être attaché');
  assert.deepStrictEqual(Object.keys(sandbox.window.MTS.MathStats).sort(), expectedKeys);
  assertClose(sandbox.window.MTS.MathStats.normCdf(0), 0.5, 1e-15, 'Browser normCdf(0)');
  assertClose(sandbox.window.MTS.MathStats.normInv(0.975), 1.959963984540054, 1e-12, 'Browser normInv(0.975)');
});

// ---------------------------------------------------------------------------
// 2. normCdf
// ---------------------------------------------------------------------------
test('F02-02: normCdf exactness (<1e-12), symmetry, seam continuity & edge cases', () => {
  assert.strictEqual(MathStats.normCdf(0), 0.5);
  assert.strictEqual(MathStats.normCdf(Infinity), 1);
  assert.strictEqual(MathStats.normCdf(-Infinity), 0);
  assert.ok(Number.isNaN(MathStats.normCdf(NaN)));

  assertClose(MathStats.normCdf(1), 0.8413447460685429, 1e-13, 'Phi(1)');
  assertClose(MathStats.normCdf(1.959963984540054), 0.975, 1e-13, 'Phi(1.96)');
  assertClose(MathStats.normCdf(-2.3263478740408408), 0.01, 1e-13, 'Phi(-2.326)');
  assertClose(MathStats.normCdf(3), 0.9986501019683699, 1e-13, 'Phi(3)');

  // Exact symmetry including erfc seam at x = 2 * sqrt(2)
  for (const x of [0.1, 0.5, 1, 2, 2 * Math.SQRT2, 2 * Math.SQRT2 - 1e-7, 2 * Math.SQRT2 + 1e-7, 4, 6]) {
    assertClose(MathStats.normCdf(x) + MathStats.normCdf(-x), 1, 1e-14, `Symmetry at x=${x}`);
  }

  // Monotonicity and bounds [0, 1] across [-8, 8]
  let prev = -1;
  for (let x = -8; x <= 8; x += 0.25) {
    const val = MathStats.normCdf(x);
    assert.ok(val >= 0 && val <= 1, `Out of [0,1] at x=${x}: ${val}`);
    assert.ok(val >= prev, `Non-monotonic at x=${x}: ${val} < ${prev}`);
    prev = val;
  }
});

// ---------------------------------------------------------------------------
// 3. normInv
// ---------------------------------------------------------------------------
test('F02-03: normInv Acklam+Halley precision (<1e-12), antisymmetry, roundtrip & clamping', () => {
  assert.strictEqual(MathStats.normInv(0.5), 0);
  assert.ok(Number.isNaN(MathStats.normInv(NaN)));

  const checkpoints = [
    [0.8413447460685429, 1.0],
    [0.9, 1.2815515655446004],
    [0.95, 1.6448536269514722],
    [0.975, 1.959963984540054],
    [0.99, 2.3263478740408408],
    [0.999, 3.090232306167813],
    [0.02425, -1.972961051311886], // Acklam region boundary
  ];
  for (const [p, expected] of checkpoints) {
    assertClose(MathStats.normInv(p), expected, 1e-12, `normInv(${p})`);
  }

  // Antisymmetry
  for (const p of [0.001, 0.01, 0.05, 0.1, 0.25]) {
    assertClose(MathStats.normInv(p) + MathStats.normInv(1 - p), 0, 1e-12, `Antisymmetry p=${p}`);
  }

  // Roundtrip normCdf(normInv(p)) == p and normInv(normCdf(x)) == x
  for (const p of [1e-6, 1e-4, 0.01, 0.02425, 0.2, 0.5, 0.8, 0.97575, 0.99, 1 - 1e-6]) {
    assertClose(MathStats.normCdf(MathStats.normInv(p)), p, 1e-12, `Roundtrip p=${p}`);
  }
  for (let x = -5; x <= 5; x += 0.5) {
    // Near p -> 1 (x > 4), float64 quantization of normCdf(x) has ULP ~1.11e-16, amplified by 1/phi(5) ~ 6.7e5 => ~3.7e-11
    const tol = x > 4 ? 1e-10 : 1e-12;
    assertClose(MathStats.normInv(MathStats.normCdf(x)), x, tol, `Roundtrip x=${x}`);
  }

  // Safe clamping at extremes
  const lo = MathStats.normInv(1e-12);
  const hi = MathStats.normInv(1 - 1e-12);
  assert.ok(Number.isFinite(lo) && lo < -7.0 && lo > -7.1, `Lower clamp bound: ${lo}`);
  assert.ok(Number.isFinite(hi) && hi > 7.0 && hi < 7.1, `Upper clamp bound: ${hi}`);
  assert.strictEqual(MathStats.normInv(0), lo);
  assert.strictEqual(MathStats.normInv(-1), lo);
  assert.strictEqual(MathStats.normInv(-Infinity), lo);
  assert.strictEqual(MathStats.normInv(1), hi);
  assert.strictEqual(MathStats.normInv(2), hi);
  assert.strictEqual(MathStats.normInv(Infinity), hi);
});

// ---------------------------------------------------------------------------
// 4. choleskySolve
// ---------------------------------------------------------------------------
test('F02-04: choleskySolve exact SPD, small-scale covariance, 7x7 Ridge, immutability & rejections', () => {
  // Known 3x3 SPD
  const A3 = [
    [4, 12, -16],
    [12, 37, -43],
    [-16, -43, 98],
  ];
  const b3 = [-20, -43, 192];
  const A3Snap = JSON.stringify(A3);
  const b3Snap = JSON.stringify(b3);
  const x3 = MathStats.choleskySolve(A3, b3);
  assert.ok(Array.isArray(x3) && x3.length === 3);
  assertClose(x3[0], 1, 1e-12, 'x3[0]');
  assertClose(x3[1], 2, 1e-12, 'x3[1]');
  assertClose(x3[2], 3, 1e-12, 'x3[2]');
  assert.strictEqual(JSON.stringify(A3), A3Snap, 'A ne doit pas être mutée');
  assert.strictEqual(JSON.stringify(b3), b3Snap, 'b ne doit pas être muté');

  // Small-variance covariance scale (1e-6)
  const Asmall = [[1e-6, 5e-7], [5e-7, 1e-6]];
  const bsmall = [1.5e-6, 1.5e-6];
  const xsmall = MathStats.choleskySolve(Asmall, bsmall);
  assert.ok(xsmall !== null);
  assertClose(xsmall[0], 1, 1e-10, 'small x[0]');
  assertClose(xsmall[1], 1, 1e-10, 'small x[1]');

  // 7x7 Zellner-Ridge-like SPD system: X^T X + I
  const p = 7;
  const A7 = Array.from({ length: p }, (_, i) =>
    Array.from({ length: p }, (__, j) => (i === j ? 10 : Math.pow(0.45, Math.abs(i - j))))
  );
  const b7 = [1.2, -0.5, 2.3, 0.7, -1.4, 0.9, -0.2];
  const x7 = MathStats.choleskySolve(A7, b7);
  assert.ok(x7 !== null && x7.length === p);
  for (let i = 0; i < p; i++) {
    let ax = 0;
    for (let j = 0; j < p; j++) ax += A7[i][j] * x7[j];
    assertClose(ax, b7[i], 1e-12, `Residual 7x7 row ${i}`);
  }

  // Non-SPD & invalid rejections
  assert.strictEqual(MathStats.choleskySolve([[1, 2], [2, 1]], [1, 1]), null, 'Indefinite');
  assert.strictEqual(MathStats.choleskySolve([[1, 1], [1, 1]], [1, 1]), null, 'Singular');
  assert.strictEqual(MathStats.choleskySolve([[0, 0], [0, 0]], [0, 0]), null, 'Zero matrix');
  assert.strictEqual(MathStats.choleskySolve([[2, 5], [0, 2]], [1, 1]), null, 'Non-symmetric');
  assert.strictEqual(MathStats.choleskySolve([[2, 0], [0, 2]], [1]), null, 'Dim mismatch');
  assert.strictEqual(MathStats.choleskySolve([], []), null, 'Empty');
  assert.strictEqual(MathStats.choleskySolve([[NaN, 0], [0, 1]], [1, 1]), null, 'NaN entry');
  assert.strictEqual(MathStats.choleskySolve([[1, 0], [0, 1]], [1, Infinity]), null, 'Infinity b');
});

// ---------------------------------------------------------------------------
// 5. expandingNormalScores
// ---------------------------------------------------------------------------
test('F02-05: expandingNormalScores exact tie handling, warmup gating, constant series & causality', () => {
  const sample = [null, 5, 2, 5, NaN, 8, 2, 5, 1, 9, 5, 5];
  const minObs = 3;
  const out = MathStats.expandingNormalScores(sample, minObs);

  // Brute-force O(n^2) reference
  for (let t = 0; t < sample.length; t++) {
    const v = sample[t];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      assert.strictEqual(out.count[t], null);
      assert.strictEqual(out.rank[t], null);
      assert.strictEqual(out.z[t], null);
      continue;
    }
    let less = 0;
    let eq = 0;
    let cnt = 0;
    for (let j = 0; j <= t; j++) {
      const x = sample[j];
      if (typeof x !== 'number' || !Number.isFinite(x)) continue;
      cnt++;
      if (x < v) less++;
      else if (x === v) eq++;
    }
    const expRank = (less + 0.5 * eq) / cnt;
    assert.strictEqual(out.count[t], cnt);
    assertClose(out.rank[t], expRank, 1e-15, `rank[${t}]`);
    if (cnt < minObs) {
      assert.strictEqual(out.z[t], null);
    } else {
      assertClose(out.z[t], MathStats.normInv(expRank), 1e-15, `z[${t}]`);
    }
  }

  // Constant series -> rank = 0.5, z = 0
  const constArr = new Array(35).fill(7);
  const constRes = MathStats.expandingNormalScores(constArr, 30);
  assert.strictEqual(constRes.z[28], null);
  assert.strictEqual(constRes.rank[34], 0.5);
  assert.strictEqual(constRes.z[34], 0);

  // Strict causality perturbation test
  const baseSeries = Array.from({ length: 100 }, (_, i) => Math.sin(i * 0.37) * 10 + (i % 7));
  const pertSeries = baseSeries.slice();
  for (let i = 50; i < 100; i++) pertSeries[i] = i % 2 === 0 ? 1e9 : -1e9;
  const baseScores = MathStats.expandingNormalScores(baseSeries, 30);
  const pertScores = MathStats.expandingNormalScores(pertSeries, 30);
  for (let i = 0; i < 50; i++) {
    assert.strictEqual(baseScores.z[i], pertScores.z[i], `Causality z[${i}]`);
    assert.strictEqual(baseScores.rank[i], pertScores.rank[i], `Causality rank[${i}]`);
    assert.strictEqual(baseScores.count[i], pertScores.count[i], `Causality count[${i}]`);
  }
});

// ---------------------------------------------------------------------------
// 6. computeCausalVol
// ---------------------------------------------------------------------------
test('F02-06: computeCausalVol closed-form analytic, IV blend, trend zero-vol & causality', () => {
  // Alternating log returns +0.01, -0.01 over 41 prices (40 returns)
  const prices = [100];
  for (let t = 1; t <= 40; t++) {
    const r = t % 2 === 1 ? 0.01 : -0.01;
    prices.push(prices[t - 1] * Math.exp(r));
  }

  const noIv = MathStats.computeCausalVol(prices, null, 5, 20);
  for (let t = 0; t < 20; t++) {
    assert.strictEqual(noIv.rvAnn[t], null);
    assert.strictEqual(noIv.downAnn[t], null);
    assert.strictEqual(noIv.sigH[t], null);
  }
  const expRv = Math.sqrt(0.0252);
  assertClose(noIv.rvAnn[20], expRv, 1e-12, 'rvAnn[20]');
  assertClose(noIv.downAnn[20], expRv, 1e-12, 'downAnn[20] === rvAnn[20] on symmetric alternating returns');
  assert.strictEqual(noIv.ivAnn[20], null);
  assertClose(noIv.sigH[20], Math.sqrt(5e-4), 1e-12, 'sigH[20] without IV');

  const ivArr = new Array(prices.length).fill(20); // 20% IV -> V_IV = 0.04
  const withIv = MathStats.computeCausalVol(prices, ivArr, 5, 20);
  assertClose(withIv.ivAnn[20], 0.2, 1e-15, 'ivAnn[20]');
  const expSigIv = Math.sqrt((5 / 252) * ((0.0252 + 0.0252 + 0.04) / 3));
  assertClose(withIv.sigH[20], expSigIv, 1e-12, 'sigH[20] with IV');

  // Purely rising constant log-return series -> rvAnn = 0, downAnn = 0, sigH = 0
  const rising = Array.from({ length: 25 }, (_, t) => 100 * Math.exp(0.01 * t));
  const riseVol = MathStats.computeCausalVol(rising, null, 5, 20);
  assertClose(riseVol.rvAnn[20], 0, 1e-14, 'rising rvAnn');
  assert.strictEqual(riseVol.downAnn[20], 0);
  assertClose(riseVol.sigH[20], 0, 1e-14, 'rising sigH');

  // Strict causality perturbation test
  const pertPrices = prices.slice();
  const pertIv = ivArr.slice();
  for (let t = 25; t < pertPrices.length; t++) {
    pertPrices[t] = 1e6;
    pertIv[t] = 95;
  }
  const pertVol = MathStats.computeCausalVol(pertPrices, pertIv, 5, 20);
  for (let t = 0; t < 25; t++) {
    assert.strictEqual(withIv.rvAnn[t], pertVol.rvAnn[t], `Causality rvAnn[${t}]`);
    assert.strictEqual(withIv.downAnn[t], pertVol.downAnn[t], `Causality downAnn[${t}]`);
    assert.strictEqual(withIv.ivAnn[t], pertVol.ivAnn[t], `Causality ivAnn[${t}]`);
    assert.strictEqual(withIv.sigH[t], pertVol.sigH[t], `Causality sigH[${t}]`);
  }
});

// ---------------------------------------------------------------------------
// 7. ledoitWolfShrinkageCov
// ---------------------------------------------------------------------------
test('F02-07: ledoitWolfShrinkageCov identities, horizon scaling, edge cases & real 22-sector Bloomberg', () => {
  // Synthetic 3-asset test matrix
  const mat = [];
  for (let t = 0; t < 60; t++) {
    const f = Math.sin(t * 0.4) * 0.02;
    mat.push([f + Math.cos(t * 1.1) * 0.005, 0.8 * f + Math.sin(t * 1.7) * 0.006, -0.5 * f + Math.cos(t * 0.9) * 0.007]);
  }
  const matSnap = JSON.stringify(mat);
  const lw5 = MathStats.ledoitWolfShrinkageCov(mat, 5);
  const lw1 = MathStats.ledoitWolfShrinkageCov(mat, 1);
  assert.strictEqual(JSON.stringify(mat), matSnap, 'returnsMatrix ne doit pas être mutée');

  assert.ok(lw5.delta >= 0 && lw5.delta <= 1, `delta out of [0,1]: ${lw5.delta}`);
  assert.ok(lw5.delta >= lw1.delta, `Expected delta(H=5) >= delta(H=1): ${lw5.delta} vs ${lw1.delta}`);

  for (let i = 0; i < 3; i++) {
    assert.strictEqual(lw5.corr[i][i], 1);
    for (let j = 0; j < 3; j++) {
      assert.strictEqual(lw5.cov[i][j], lw5.cov[j][i], 'cov symmetry');
      assert.strictEqual(lw5.sampleCov[i][j], lw5.sampleCov[j][i], 'sampleCov symmetry');
      assert.strictEqual(lw5.corr[i][j], lw5.corr[j][i], 'corr symmetry');
      assert.ok(lw5.corr[i][j] >= -1 && lw5.corr[i][j] <= 1);
      const expectedCov = (1 - lw5.delta) * lw5.sampleCov[i][j] + (i === j ? lw5.delta * lw5.avgVar : 0);
      assertClose(lw5.cov[i][j], expectedCov, 1e-14, `Shrinkage identity (${i},${j})`);
    }
  }

  // Edge cases: T=0, T=1, N=1, zero-variance column, all-zero
  const emptyRes = MathStats.ledoitWolfShrinkageCov([], 5);
  assert.deepStrictEqual(emptyRes.cov, []);
  const t1Res = MathStats.ledoitWolfShrinkageCov([[0.01, 0.02]], 5);
  assert.strictEqual(t1Res.delta, 1);
  assert.deepStrictEqual(t1Res.corr, [[1, 0], [0, 1]]);
  const n1Res = MathStats.ledoitWolfShrinkageCov([[0.01], [-0.01], [0.02], [-0.02]], 5);
  assert.strictEqual(n1Res.delta, 0);
  assert.deepStrictEqual(n1Res.corr, [[1]]);
  const zeroColRes = MathStats.ledoitWolfShrinkageCov([[0.01, 0], [-0.01, 0], [0.02, 0], [-0.02, 0]], 5);
  assert.strictEqual(zeroColRes.corr[0][1], 0);
  assert.strictEqual(zeroColRes.corr[1][1], 1);
  assert.ok(Number.isFinite(zeroColRes.cov[1][1]) && zeroColRes.cov[1][1] >= 0);

  // Real Bloomberg 22-sector check at 2026-12-01 (126d window of 5d returns)
  const snap = Snapshot.loadSnapshotDataset(Parser, Config);
  const { sectorIds, rows } = buildBloomberg22SectorReturns5d(snap, snap.dates.length - 1, 126);
  const lwBbg = MathStats.ledoitWolfShrinkageCov(rows, 5);
  assert.ok(lwBbg.delta > 0.1 && lwBbg.delta < 0.8, `Real BBG delta unexpected: ${lwBbg.delta}`);
  const idxUsIt = sectorIds.indexOf('US_IT');
  const idxEuIt = sectorIds.indexOf('EU_IT');
  const idxUsCs = sectorIds.indexOf('US_CS');
  assertClose(lwBbg.corr[idxUsIt][idxEuIt], 0.8033, 0.01, 'BBG corr(US_IT, EU_IT)');
  assertClose(lwBbg.corr[idxUsIt][idxUsCs], -0.5217, 0.01, 'BBG corr(US_IT, US_CS)');
  assert.ok(MathStats.choleskySolve(lwBbg.cov, new Array(22).fill(1)) !== null, 'Shrunk 22x22 cov must be strictly SPD');
});

// ---------------------------------------------------------------------------
// 8. solveTwoZoneHalfKellyQP
// ---------------------------------------------------------------------------
test('F02-08: solveTwoZoneHalfKellyQP exact KKT across all 7 faces + 200x200 grid optimality', () => {
  // Full avoidance: mu1 <= 0 && mu2 <= 0
  assert.deepStrictEqual(MathStats.solveTwoZoneHalfKellyQP(-0.01, -0.02, 0.005, 0.005, 0.002), { w1: 0, w2: 0, cash: 1 });
  assert.deepStrictEqual(MathStats.solveTwoZoneHalfKellyQP(0, 0, 0.005, 0.005, 0.001), { w1: 0, w2: 0, cash: 1 });
  assert.deepStrictEqual(MathStats.solveTwoZoneHalfKellyQP(-0.01, 0, 0.005, 0.005, -0.001), { w1: 0, w2: 0, cash: 1 });

  // Symmetric interior: mu1=mu2=0.002, s11=s22=0.005, s12=0.001 -> w1=w2=1/6, cash=2/3
  const sym = MathStats.solveTwoZoneHalfKellyQP(0.002, 0.002, 0.005, 0.005, 0.001);
  assertClose(sym.w1, 1 / 6, 1e-12, 'sym w1');
  assertClose(sym.w2, 1 / 6, 1e-12, 'sym w2');
  assertClose(sym.cash, 2 / 3, 1e-12, 'sym cash');

  // Single-zone edge (w2 = 0)
  const edge1 = MathStats.solveTwoZoneHalfKellyQP(0.004, -0.005, 0.005, 0.005, 0.003);
  assertClose(edge1.w1, 0.4, 1e-12, 'edge1 w1');
  assert.strictEqual(edge1.w2, 0);
  assertClose(edge1.cash, 0.6, 1e-12, 'edge1 cash');

  // Vertex (1, 0)
  const vert1 = MathStats.solveTwoZoneHalfKellyQP(0.05, -0.005, 0.005, 0.005, 0.003);
  assertClose(vert1.w1, 1, 1e-12, 'vert1 w1');
  assert.strictEqual(vert1.w2, 0);
  assertClose(vert1.cash, 0, 1e-12, 'vert1 cash');

  // Simplex hypotenuse w1 + w2 = 1: mu1=0.0205, mu2=0.0200, s11=s22=0.001, s12=0.0005 -> w1=0.75, w2=0.25
  const simp = MathStats.solveTwoZoneHalfKellyQP(0.0205, 0.0200, 0.001, 0.001, 0.0005);
  assertClose(simp.w1, 0.75, 1e-12, 'simplex w1');
  assertClose(simp.w2, 0.25, 1e-12, 'simplex w2');
  assertClose(simp.cash, 0, 1e-12, 'simplex cash');

  // Negative-correlation hedge: mu1=0.005, mu2=-0.001, s12=-0.004 -> w2 > 0 improves utility
  const hedge = MathStats.solveTwoZoneHalfKellyQP(0.005, -0.001, 0.005, 0.005, -0.004);
  assert.ok(hedge.w1 > 0 && hedge.w2 > 0, `Expected hedging w2 > 0, got (${hedge.w1}, ${hedge.w2})`);

  // Degenerate & NaN safety
  const sing = MathStats.solveTwoZoneHalfKellyQP(0.003, 0.002, 0.0004, 0.0004, 0.0004);
  assert.ok(sing.w1 >= 0 && sing.w2 >= 0 && Math.abs(sing.w1 + sing.w2 + sing.cash - 1) < 1e-12);
  const zeroVar = MathStats.solveTwoZoneHalfKellyQP(0.003, 0.001, 0, 0.004, 0);
  assertClose(zeroVar.w1, 1, 1e-12, 'zero-variance positive mu -> full weight');
  assert.deepStrictEqual(MathStats.solveTwoZoneHalfKellyQP(NaN, 0.01, 0.005, 0.005, 0), { w1: 0, w2: 0, cash: 1 });

  // Global optimality check against 200x200 simplex grid across all regimes
  const cases = [
    [0.002, 0.002, 0.005, 0.005, 0.001],
    [0.004, -0.005, 0.005, 0.005, 0.003],
    [0.0205, 0.0200, 0.001, 0.001, 0.0005],
    [0.005, -0.001, 0.005, 0.005, -0.004],
    [-0.002, 0.003, 0.006, 0.004, 0.002],
    [0.015, 0.018, 0.003, 0.005, 0.002],
  ];
  const N = 200;
  for (const [m1, m2, s11, s22, s12] of cases) {
    const sol = MathStats.solveTwoZoneHalfKellyQP(m1, m2, s11, s22, s12);
    const obj = (w1, w2) => m1 * w1 + m2 * w2 - (s11 * w1 * w1 + 2 * s12 * w1 * w2 + s22 * w2 * w2);
    const solObj = obj(sol.w1, sol.w2);
    let gridBest = -Infinity;
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N - i; j++) {
        const val = obj(i / N, j / N);
        if (val > gridBest) gridBest = val;
      }
    }
    assert.ok(solObj >= gridBest - 1e-12, `Analytical ${solObj} < grid ${gridBest}`);
  }
});

// ---------------------------------------------------------------------------
// 9. solveRiskBudgeting
// ---------------------------------------------------------------------------
test('F02-09: solveRiskBudgeting 2x2 ERC, conviction budgets, Anti-Cluster proof & 22-sector BBG', () => {
  // Closed-form 2x2 ERC: sigma1=0.2, sigma2=0.1, rho=0.5 -> w=[1/3, 2/3], portVar=0.04/3
  const cov2 = [[0.04, 0.01], [0.01, 0.01]];
  const erc = MathStats.solveRiskBudgeting(cov2, [0.5, 0.5]);
  assert.strictEqual(erc.converged, true);
  assertClose(erc.weights[0], 1 / 3, 1e-7, 'ERC w0');
  assertClose(erc.weights[1], 2 / 3, 1e-7, 'ERC w1');
  assertClose(erc.riskContributions[0], 0.5, 1e-6, 'ERC RC0');
  assertClose(erc.riskContributions[1], 0.5, 1e-6, 'ERC RC1');
  assertClose(erc.portVar, 0.04 / 3, 1e-10, 'ERC portVar');
  const euler = erc.weights[0] * erc.marginalRisk[0] + erc.weights[1] * erc.marginalRisk[1];
  assertClose(euler, erc.portVol, 1e-12, 'Euler decomposition sum(w_i * MR_i) === portVol');

  // Non-uniform conviction budgets [0.6, 0.3, 0.1] on 3x3 correlated matrix
  const cov3 = [
    [0.04, 0.018, -0.005],
    [0.018, 0.03, 0.004],
    [-0.005, 0.004, 0.02],
  ];
  const rb3 = MathStats.solveRiskBudgeting(cov3, [0.6, 0.3, 0.1]);
  assert.strictEqual(rb3.converged, true);
  assertClose(rb3.weights.reduce((a, b) => a + b, 0), 1, 1e-12, 'sum(w)===1');
  assertClose(rb3.riskContributions[0], 0.6, 1e-6, 'RC0');
  assertClose(rb3.riskContributions[1], 0.3, 1e-6, 'RC1');
  assertClose(rb3.riskContributions[2], 0.1, 1e-6, 'RC2');

  // Anti-Cluster AI de-weighting proof: identical vol, assets 0 & 1 corr +0.85, asset 2 corr -0.30
  const covAi = [
    [0.04, 0.034, -0.012],
    [0.034, 0.04, -0.012],
    [-0.012, -0.012, 0.04],
  ];
  const rbAi = MathStats.solveRiskBudgeting(covAi, [1 / 3, 1 / 3, 1 / 3]);
  assert.strictEqual(rbAi.converged, true);
  assert.ok(rbAi.weights[2] > rbAi.weights[0], `Diversifier (${rbAi.weights[2]}) must outweigh AI pair (${rbAi.weights[0]})`);
  assertClose(rbAi.weights[0], rbAi.weights[1], 1e-7, 'Symmetric AI pair equal weight');

  // Edge cases: N=1, unnormalized budgets, zero-budget entry
  const rb1 = MathStats.solveRiskBudgeting([[0.04]], [5]);
  assert.strictEqual(rb1.converged, true);
  assert.deepStrictEqual(rb1.weights, [1]);
  assert.deepStrictEqual(rb1.riskContributions, [1]);

  const rbZero = MathStats.solveRiskBudgeting(cov3, [2, 2, 0]);
  assert.strictEqual(rbZero.converged, true);
  assert.strictEqual(rbZero.weights[2], 0);
  assertClose(rbZero.riskContributions[0], 0.5, 1e-6, 'zero-budget RC0');
  assertClose(rbZero.riskContributions[1], 0.5, 1e-6, 'zero-budget RC1');
  assert.strictEqual(rbZero.riskContributions[2], 0);

  // Real 22-sector Bloomberg Ledoit-Wolf matrix convergence
  const snap = Snapshot.loadSnapshotDataset(Parser, Config);
  const { rows } = buildBloomberg22SectorReturns5d(snap, snap.dates.length - 1, 126);
  const lwBbg = MathStats.ledoitWolfShrinkageCov(rows, 5);
  const skewedBudgets = Array.from({ length: 22 }, (_, i) => (i < 5 ? 10 : 1));
  const bSum = skewedBudgets.reduce((a, b) => a + b, 0);
  const rbBbg = MathStats.solveRiskBudgeting(lwBbg.cov, skewedBudgets, 40, 1e-7);
  assert.strictEqual(rbBbg.converged, true, '22-sector Bloomberg Risk-Budgeting must converge within 40 iters');
  for (let i = 0; i < 22; i++) {
    assertClose(rbBbg.riskContributions[i], skewedBudgets[i] / bSum, 1e-6, `BBG RC[${i}]`);
  }
});

// ---------------------------------------------------------------------------
// 10. computePCADiagnostics
// ---------------------------------------------------------------------------
test('F02-10: computePCADiagnostics closed-form, sign determinism, 22x22 BBG & immutability', () => {
  // Known 2x2 correlation
  const corr2 = [[1, 0.6], [0.6, 1]];
  const corr2Snap = JSON.stringify(corr2);
  const pcaCorr = MathStats.computePCADiagnostics(corr2, [0.5, 0.5]);
  assert.strictEqual(JSON.stringify(corr2), corr2Snap, 'Input matrix must not be mutated');
  assertClose(pcaCorr.eigenvalues[0], 1.6, 1e-12, 'lambda0');
  assertClose(pcaCorr.eigenvalues[1], 0.4, 1e-12, 'lambda1');
  assertClose(pcaCorr.pc1Absorption, 0.8, 1e-12, 'pc1Absorption');
  assertClose(pcaCorr.pc1Loadings[0], Math.SQRT1_2, 1e-12, 'pc1Loadings[0] positive sign');
  assertClose(pcaCorr.pc1Loadings[1], Math.SQRT1_2, 1e-12, 'pc1Loadings[1] positive sign');
  assertClose(pcaCorr.avgPairwiseCorr, 0.6, 1e-12, 'avgPairwiseCorr');
  assertClose(pcaCorr.nEffWeights, 2.0, 1e-12, 'nEffWeights');
  assertClose(pcaCorr.nEffRC, 2.0, 1e-12, 'nEffRC');
  assertClose(pcaCorr.diversificationRatio, Math.sqrt(1.25), 1e-12, 'DR');

  // Known 2x2 covariance with ERC weights [1/3, 2/3], omitting riskContribs (auto-derived)
  const cov2 = [[0.04, 0.01], [0.01, 0.01]];
  const pcaCov = MathStats.computePCADiagnostics(cov2, [1 / 3, 2 / 3]);
  assertClose(pcaCov.avgPairwiseCorr, 0.5, 1e-12, 'cov avgPairwiseCorr');
  assertClose(pcaCov.nEffWeights, 1.8, 1e-12, 'cov nEffWeights');
  assertClose(pcaCov.nEffRC, 2.0, 1e-10, 'auto-derived nEffRC');
  assertClose(pcaCov.diversificationRatio, 2 / Math.sqrt(3), 1e-12, 'cov DR');

  // Real 22x22 Bloomberg correlation matrix
  const snap = Snapshot.loadSnapshotDataset(Parser, Config);
  const { rows } = buildBloomberg22SectorReturns5d(snap, snap.dates.length - 1, 126);
  const lwBbg = MathStats.ledoitWolfShrinkageCov(rows, 5);
  const pcaBbg = MathStats.computePCADiagnostics(lwBbg.corr, new Array(22).fill(1 / 22));
  const eigSum = pcaBbg.eigenvalues.reduce((a, b) => a + b, 0);
  assertClose(eigSum, 22, 1e-10, 'Trace of 22x22 corr === 22');
  for (let i = 1; i < 22; i++) {
    assert.ok(pcaBbg.eigenvalues[i - 1] >= pcaBbg.eigenvalues[i] - 1e-12, 'Eigenvalues descending');
  }
  const v0 = pcaBbg.pc1Loadings;
  const normV0 = Math.sqrt(v0.reduce((s, x) => s + x * x, 0));
  assertClose(normV0, 1, 1e-12, '||v0||_2 === 1');
  let maxEigErr = 0;
  for (let i = 0; i < 22; i++) {
    let rv = 0;
    for (let j = 0; j < 22; j++) rv += lwBbg.corr[i][j] * v0[j];
    maxEigErr = Math.max(maxEigErr, Math.abs(rv - pcaBbg.eigenvalues[0] * v0[i]));
  }
  assert.ok(maxEigErr < 1e-11, `Eigen residual |R*v0 - lam0*v0|_inf = ${maxEigErr}`);
  assert.ok(pcaBbg.pc1Absorption > 0 && pcaBbg.pc1Absorption < 1);

  // Edge cases: empty, N=1, zero-weight cash state
  const emptyPca = MathStats.computePCADiagnostics([]);
  assert.strictEqual(emptyPca.pc1Absorption, 0);
  assert.deepStrictEqual(emptyPca.eigenvalues, []);
  const onePca = MathStats.computePCADiagnostics([[1]], [1]);
  assert.strictEqual(onePca.pc1Absorption, 1);
  assert.strictEqual(onePca.nEffWeights, 1);
  const cashPca = MathStats.computePCADiagnostics(corr2, [0, 0]);
  assert.strictEqual(cashPca.nEffWeights, 0);
  assert.strictEqual(cashPca.nEffRC, 0);
  assert.strictEqual(cashPca.diversificationRatio, 0);
  assertClose(cashPca.pc1Absorption, 0.8, 1e-12, 'Cash state preserves matrix PCA');
});

// ---------------------------------------------------------------------------
// 11. computeExtendedCurveStats
// ---------------------------------------------------------------------------
test('F02-11: computeExtendedCurveStats parity with backtest.js, Sortino, exposure, turnover & cashRateDaily', () => {
  // Bit-for-bit parity with backtest.js on real Bloomberg SPX 2022-2026
  const snap = Snapshot.loadSnapshotDataset(Parser, Config);
  const startIdx = snap.dates.findIndex((d) => d >= '2022-01-01');
  const spxDates = snap.dates.slice(startIdx);
  const spxPrices = snap.prices.SPX.slice(startIdx);
  const base = spxPrices[0];
  const spxCurve = spxPrices.map((p) => (p / base) * 100);

  const legacy = Backtest.computeCurveStats(spxCurve);
  const ext = MathStats.computeExtendedCurveStats(spxCurve, spxDates);
  assertClose(ext.totalReturnPct, legacy.totalReturn, 1e-12, 'totalReturnPct parity');
  assertClose(ext.cagrPct, legacy.cagr, 1e-12, 'cagrPct parity');
  assertClose(ext.annVolPct, legacy.vol, 1e-12, 'annVolPct parity');
  assertClose(ext.sharpe, legacy.sharpe, 1e-12, 'sharpe parity');
  assertClose(ext.maxDrawdownPct, legacy.maxDD, 1e-12, 'maxDrawdownPct parity');
  assert.strictEqual(ext.startDate, '2022-01-03');
  assert.strictEqual(ext.endDate, '2026-12-01');
  assert.strictEqual(ext.nSessions, 1282);
  assert.strictEqual(ext.avgExposurePct, null);
  assert.strictEqual(ext.zeroExposureDaysPct, null);
  assert.strictEqual(ext.annualTurnover, null);

  // Sortino closed-form: alternating +2% and -1% over 21 points (10 up, 10 down)
  const altCurve = [100];
  const altDates = ['2026-01-01'];
  for (let i = 1; i <= 20; i++) {
    const r = i % 2 === 1 ? 0.02 : -0.01;
    altCurve.push(altCurve[i - 1] * (1 + r));
    altDates.push(`2026-01-${String(i + 1).padStart(2, '0')}`);
  }
  const altStats = MathStats.computeExtendedCurveStats(altCurve, altDates);
  const meanAlt = 0.005;
  const downDevAlt = Math.sqrt(((10 * 0.01 * 0.01) / 20) * 252);
  assertClose(altStats.sortino, (meanAlt * 252) / downDevAlt, 1e-12, 'Closed-form Sortino');

  // Monotonic rising curve -> maxDD = 0, sortino = null
  const mono = Array.from({ length: 10 }, (_, i) => 100 * Math.pow(1.01, i));
  const monoStats = MathStats.computeExtendedCurveStats(mono, altDates.slice(0, 10));
  assert.strictEqual(monoStats.maxDrawdownPct, 0);
  assert.strictEqual(monoStats.sortino, null);

  // Exposure & turnover (including float-noise 1e-12 treated as 0% exposure)
  const expCurve = [100, 100, 102, 101, 101];
  const expDates = ['2026-01-01', '2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07'];
  const expStats = MathStats.computeExtendedCurveStats(expCurve, expDates, [0, 1e-12, 1, 1, 0]);
  assertClose(expStats.avgExposurePct, 40, 1e-9, 'avgExposurePct');
  assertClose(expStats.zeroExposureDaysPct, 60, 1e-9, 'zeroExposureDaysPct');
  assertClose(expStats.annualTurnover, 126, 1e-9, 'annualTurnover');

  // cashRateDaily interaction: exact Rf compounding -> excess Sharpe & Sortino are null
  const rf = 0.04 / 252;
  const rfCurve = [100];
  for (let i = 1; i < 50; i++) rfCurve.push(rfCurve[i - 1] * (1 + rf));
  const rfArr = new Array(50).fill(rf);
  const rfStats = MathStats.computeExtendedCurveStats(rfCurve, null, null, rfArr);
  assert.strictEqual(rfStats.sharpe, null, 'Exact Rf compounding must have null excess Sharpe');
  assert.strictEqual(rfStats.sortino, null, 'Exact Rf compounding must have null excess Sortino');

  const spxExRf = MathStats.computeExtendedCurveStats(spxCurve, spxDates, null, new Array(spxCurve.length).fill(0.05 / 252));
  assert.ok(spxExRf.sharpe < ext.sharpe, 'Excess Sharpe over 5% Rf must be strictly lower than 0% Rf Sharpe');

  // Edge cases: empty & 1-element
  const emptyStats = MathStats.computeExtendedCurveStats([], []);
  assert.strictEqual(emptyStats.nSessions, 0);
  assert.strictEqual(emptyStats.totalReturnPct, null);
  const oneStats = MathStats.computeExtendedCurveStats([100], ['2026-01-01']);
  assert.strictEqual(oneStats.nSessions, 1);
  assert.strictEqual(oneStats.totalReturnPct, null);
  assert.strictEqual(oneStats.startDate, '2026-01-01');
});

// ---------------------------------------------------------------------------
// 12. F03: demo-data.js Alignment, Bloomberg Units & 2026 AI Correlations
// ---------------------------------------------------------------------------
test('F03-12: demo-data.js 2021-2026 weekdays, Bloomberg % pts HY OAS, 9 macro, zero-null breadth & AI cluster', () => {
  const demo1 = Demo.generateDemoDataset(Config);
  const demo2 = Demo.generateDemoDataset(Config);
  const snap = Snapshot.loadSnapshotDataset(Parser, Config);

  // Determinism
  assert.strictEqual(JSON.stringify(demo1), JSON.stringify(demo2), 'generateDemoDataset doit être 100% déterministe');

  // Exact 1543 weekday alignment with Bloomberg snapshot
  assert.strictEqual(demo1.dates.length, 1543);
  assert.strictEqual(demo1.dates[0], '2021-01-01');
  assert.strictEqual(demo1.dates[261], '2022-01-03');
  assert.strictEqual(demo1.dates[1542], '2026-12-01');
  assert.deepStrictEqual(demo1.dates, snap.dates);

  // All 25 prices finite & strictly positive
  assert.strictEqual(Object.keys(demo1.prices).length, 25);
  for (const asset of Config.UNIVERSE) {
    const arr = demo1.prices[asset.id];
    assert.ok(Array.isArray(arr) && arr.length === 1543, `Missing price series ${asset.id}`);
    for (let i = 0; i < arr.length; i++) {
      assert.ok(typeof arr[i] === 'number' && Number.isFinite(arr[i]) && arr[i] > 0, `Invalid price ${asset.id}[${i}]`);
    }
  }

  // All 9 macro keys present, finite, and in Bloomberg units (HY OAS strictly in % pts, NOT bps!)
  const expectedMacro = ['VIX', 'VIX3M', 'V2X', 'US_HY_OAS', 'EU_HY_OAS', 'SPW', 'SKEW', 'US10Y', 'DE10Y'];
  assert.deepStrictEqual(Object.keys(demo1.macro).sort(), expectedMacro.slice().sort());
  for (const key of expectedMacro) {
    const arr = demo1.macro[key];
    assert.strictEqual(arr.length, 1543);
    assert.strictEqual(arr.filter((v) => typeof v !== 'number' || !Number.isFinite(v)).length, 0, `Null/NaN in macro.${key}`);
  }
  const minUsHy = Math.min(...demo1.macro.US_HY_OAS);
  const maxUsHy = Math.max(...demo1.macro.US_HY_OAS);
  const minEuHy = Math.min(...demo1.macro.EU_HY_OAS);
  const maxEuHy = Math.max(...demo1.macro.EU_HY_OAS);
  assert.ok(minUsHy >= 2.0 && maxUsHy <= 7.5, `US_HY_OAS doit être en % pts ([2.0, 7.5]), obtenu [${minUsHy}, ${maxUsHy}]`);
  assert.ok(minEuHy >= 2.0 && maxEuHy <= 7.5, `EU_HY_OAS doit être en % pts ([2.0, 7.5]), obtenu [${minEuHy}, ${maxEuHy}]`);

  // VIX > VIX3M inversion frequency realistic (~2% to 15%)
  let inversions = 0;
  for (let i = 0; i < demo1.dates.length; i++) {
    if (demo1.macro.VIX[i] > demo1.macro.VIX3M[i]) inversions++;
  }
  const invRate = inversions / demo1.dates.length;
  assert.ok(invRate >= 0.02 && invRate <= 0.15, `Taux d'inversion VIX>VIX3M hors plage réaliste: ${(invRate * 100).toFixed(2)}%`);

  // Distinct zero-null breadth objects (no array aliasing)
  assert.notStrictEqual(demo1.breadth.SX5P, demo1.breadth.SXXP, 'breadth.SX5P et SXXP ne doivent pas partager la même référence');
  assert.notStrictEqual(demo1.breadth.SX5P.gt20, demo1.breadth.SXXP.gt20);
  for (const idxId of ['SPX', 'SX5P', 'SXXP']) {
    for (const f of ['gt20', 'gt50']) {
      const arr = demo1.breadth[idxId][f];
      assert.strictEqual(arr.length, 1543);
      for (let i = 0; i < arr.length; i++) {
        assert.ok(typeof arr[i] === 'number' && arr[i] >= 0 && arr[i] <= 100, `Breadth ${idxId}.${f}[${i}] invalide: ${arr[i]}`);
      }
    }
  }

  // Meta contract
  assert.deepStrictEqual(demo1.meta, {
    matchedAssetsCount: 25,
    emptyAssets: [],
    macroCount: 9,
    breadthCount: 3,
    unmatchedColumns: [],
  });

  // 2026 5-day AI cross-sector correlations with US_IT
  function corr5d(a, b, start) {
    const ra = [];
    const rb = [];
    for (let i = start; i < a.length; i++) {
      ra.push(a[i] / a[i - 5] - 1);
      rb.push(b[i] / b[i - 5] - 1);
    }
    const ma = ra.reduce((s, x) => s + x, 0) / ra.length;
    const mb = rb.reduce((s, x) => s + x, 0) / rb.length;
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < ra.length; i++) {
      const xa = ra[i] - ma;
      const xb = rb[i] - mb;
      num += xa * xb;
      da += xa * xa;
      db += xb * xb;
    }
    return num / Math.sqrt(da * db);
  }
  for (const posId of ['EU_IT', 'US_IND', 'EU_IND', 'US_CD', 'US_COMM']) {
    const c = corr5d(demo1.prices.US_IT, demo1.prices[posId], 1304);
    assert.ok(c > 0.40, `Expected strong positive 2026 AI corr(US_IT, ${posId}) > 0.40, got ${c.toFixed(3)}`);
  }
  for (const negId of ['US_CS', 'EU_CS']) {
    const c = corr5d(demo1.prices.US_IT, demo1.prices[negId], 1304);
    assert.ok(c < -0.20, `Expected negative 2026 defensive corr(US_IT, ${negId}) < -0.20, got ${c.toFixed(3)}`);
  }
});

// ---------------------------------------------------------------------------
// 13. F04: parser.js Numeric & Date Edge Cases
// ---------------------------------------------------------------------------
test('F04-13: parser.js French/International numeric parsing & validated date parsing', () => {
  // Numeric parsing (FR decimals including 3-decimal, NBSP/narrow NBSP, US/EU thousands, #N/A, dashes)
  assert.strictEqual(Parser.parseNumericCell('3,52'), 3.52);
  assert.strictEqual(Parser.parseNumericCell('4512,35'), 4512.35);
  assert.strictEqual(Parser.parseNumericCell('23,369'), 23.369);
  assert.strictEqual(Parser.parseNumericCell('-0,572'), -0.572);
  assert.strictEqual(Parser.parseNumericCell('\u22120,572'), -0.572);
  assert.strictEqual(Parser.parseNumericCell('7 396,65'), 7396.65);
  assert.strictEqual(Parser.parseNumericCell('7\u00A0396,65'), 7396.65);
  assert.strictEqual(Parser.parseNumericCell('7\u202F396,65'), 7396.65);
  assert.strictEqual(Parser.parseNumericCell('7,396.65'), 7396.65);
  assert.strictEqual(Parser.parseNumericCell('7.396,65'), 7396.65);
  assert.strictEqual(Parser.parseNumericCell('1,234,567'), 1234567);
  assert.strictEqual(Parser.parseNumericCell('1.234.567'), 1234567);
  assert.strictEqual(Parser.parseNumericCell('5120.5'), 5120.5);
  assert.strictEqual(Parser.parseNumericCell(5120.5), 5120.5);
  assert.strictEqual(Parser.parseNumericCell('#N/A'), null);
  assert.strictEqual(Parser.parseNumericCell('#N/A N/A'), null);
  assert.strictEqual(Parser.parseNumericCell('N/A'), null);
  assert.strictEqual(Parser.parseNumericCell('—'), null);
  assert.strictEqual(Parser.parseNumericCell('–'), null);
  assert.strictEqual(Parser.parseNumericCell('--'), null);

  // Date parsing (ISO, FR DD/MM/YYYY, dot DD.MM.YYYY, Excel serial, BOM, invalid date rejection, bare number rejection)
  assert.strictEqual(Parser.parseDateCell('2026-12-01'), '2026-12-01');
  assert.strictEqual(Parser.parseDateCell('\ufeff2026-12-01'), '2026-12-01');
  assert.strictEqual(Parser.parseDateCell('01/12/2026'), '2026-12-01');
  assert.strictEqual(Parser.parseDateCell('03/01/2022'), '2022-01-03');
  assert.strictEqual(Parser.parseDateCell('27/11/2026'), '2026-11-27');
  assert.strictEqual(Parser.parseDateCell('27.11.2026'), '2026-11-27');
  assert.strictEqual(Parser.parseDateCell('11/27/2026'), '2026-11-27');
  assert.strictEqual(Parser.parseDateCell(46000), '2025-12-09');
  assert.strictEqual(Parser.parseDateCell('46000'), '2025-12-09');
  assert.strictEqual(Parser.parseDateCell('2026-02-30'), null, 'Invalid calendar date must return null');
  assert.strictEqual(Parser.parseDateCell('30/02/2026'), null, 'Invalid FR calendar date must return null');
  assert.strictEqual(Parser.parseDateCell('2025'), null, 'Bare year number must not parse as date');
  assert.strictEqual(Parser.parseDateCell('3756.07'), null, 'Price number must not parse as date');
});

// ---------------------------------------------------------------------------
// 14. F04: parser.js parseCsvText (French & International CSV)
// ---------------------------------------------------------------------------
test('F04-14: parser.js parseCsvText French (; + BOM + decimal commas + single-sheet breadth) & International (,)', () => {
  // French CSV with BOM, CRLF, sep=;, decimal commas, 3-decimal V2X/DE10Y, #N/A, and single-sheet prices+macro+breadth
  const frCsv = [
    '\ufeffsep=;',
    'Date;SPX Index;SXXP Index;VIX Index;V2X Index;LF98OAS Index;GTDEM10Y Govt;SPX_GT20;SPX_GT50;SXXP > MM20',
    '03/01/2022;4 796,56;489,99;16,60;19,369;3,09;-0,124;65,4;61,2;70,1',
    '04/01/2022;4 793,54;494,02;16,91;#N/A N/A;3,12;-0,118;67,8;63,5;72,4',
    '05/01/2022;4 700,58;494,35;19,73;20,105;3,20;-0,085;55,2;58,0;66,0',
  ].join('\r\n');

  const dsFr = Parser.parseCsvText(frCsv, 'bloomberg_fr.csv', Config);
  assert.strictEqual(dsFr.isDemo, false);
  assert.strictEqual(dsFr.sourceName, 'bloomberg_fr.csv');
  assert.deepStrictEqual(dsFr.dates, ['2022-01-03', '2022-01-04', '2022-01-05']);
  assert.deepStrictEqual(dsFr.prices.SPX, [4796.56, 4793.54, 4700.58]);
  assert.deepStrictEqual(dsFr.prices.SXXP, [489.99, 494.02, 494.35]);
  assert.deepStrictEqual(dsFr.macro.VIX, [16.6, 16.91, 19.73]);
  assert.deepStrictEqual(dsFr.macro.V2X, [19.369, 19.369, 20.105]); // forward-filled over #N/A N/A
  assert.deepStrictEqual(dsFr.macro.US_HY_OAS, [3.09, 3.12, 3.2]);
  assert.deepStrictEqual(dsFr.macro.DE10Y, [-0.124, -0.118, -0.085]);
  assert.deepStrictEqual(dsFr.breadth.SPX.gt20, [65.4, 67.8, 55.2]);
  assert.deepStrictEqual(dsFr.breadth.SPX.gt50, [61.2, 63.5, 58.0]);
  assert.deepStrictEqual(dsFr.breadth.SXXP.gt20, [70.1, 72.4, 66.0]);
  assert.strictEqual(dsFr.meta.matchedAssetsCount, 2);
  assert.strictEqual(dsFr.meta.breadthCount, 2);
  assert.deepStrictEqual(dsFr.meta.unmatchedColumns, []);

  // French CSV WITHOUT sep= directive (tests header-anchored ';' auto-detection despite decimal commas in rows)
  const frNoSep = frCsv.replace('\ufeffsep=;\r\n', '\ufeff');
  const dsFrAuto = Parser.parseCsvText(frNoSep, 'auto_fr.csv', Config);
  assert.deepStrictEqual(dsFrAuto.prices.SPX, [4796.56, 4793.54, 4700.58]);
  assert.deepStrictEqual(dsFrAuto.breadth.SPX.gt20, [65.4, 67.8, 55.2]);

  // International comma CSV with quoted thousands, escaped quotes, and blank line
  const intlCsv = [
    'Date,"SPX Index","VIX Index","SPX_GT20","Note ""Ignore"""',
    '2026-11-30,"7,350.25",18.45,52.1,"Hello, ""World"""',
    '',
    '2026-12-01,"7,396.65",19.77,55.3,"Second, row"',
  ].join('\n');

  const dsIntl = Parser.parseCsvText(intlCsv, 'intl.csv', Config);
  assert.deepStrictEqual(dsIntl.dates, ['2026-11-30', '2026-12-01']);
  assert.deepStrictEqual(dsIntl.prices.SPX, [7350.25, 7396.65]);
  assert.deepStrictEqual(dsIntl.macro.VIX, [18.45, 19.77]);
  assert.deepStrictEqual(dsIntl.breadth.SPX.gt20, [52.1, 55.3]);
  assert.deepStrictEqual(dsIntl.meta.unmatchedColumns, ['Note "Ignore"']);

  // Empty CSV throws French error
  assert.throws(() => Parser.parseCsvText('\ufeff   \n  ', 'empty.csv', Config), /vide/i);
});

// ---------------------------------------------------------------------------
// 15. F04: parser.js parseFile Offline CSV Routing & Graceful XLSX Error
// ---------------------------------------------------------------------------
test('F04-15: parser.js parseFile routes .csv offline without XLSX & gives clear French error for .xlsx', async () => {
  assert.strictEqual(typeof global.XLSX, 'undefined', 'XLSX must be undefined in offline test');

  const csvPayload = '\ufeffDate;SPX Index;VIX Index;SPX_GT20\n2026-11-30;7350,25;18,45;52,1\n2026-12-01;7396,65;19,77;55,3\n';

  // Simulate Windows Chrome CSV upload reporting application/vnd.ms-excel MIME type
  const mockCsvFile = {
    name: 'export_bloomberg.csv',
    type: 'application/vnd.ms-excel',
    async text() {
      return csvPayload;
    },
  };
  const ds = await Parser.parseFile(mockCsvFile, Config);
  assert.strictEqual(ds.sourceName, 'export_bloomberg.csv');
  assert.deepStrictEqual(ds.prices.SPX, [7350.25, 7396.65]);
  assert.deepStrictEqual(ds.breadth.SPX.gt20, [52.1, 55.3]);

  // Simulate offline .xlsx upload when XLSX is undefined -> clear French error recommending .csv
  const mockXlsxFile = {
    name: 'bloomberg_template.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    async arrayBuffer() {
      return new ArrayBuffer(8);
    },
  };
  await assert.rejects(
    () => Parser.parseFile(mockXlsxFile, Config),
    (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /hors-ligne/i);
      assert.match(err.message, /\.csv/i);
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// 16. F04: config.js Localization & Non-Arbitrary V4 Structural Metadata
// ---------------------------------------------------------------------------
test('F04-16: config.js Collectivités localization, BOM-safe normalizeHeader & V4 non-arbitrary metadata', () => {
  const utilSector = Config.GICS_SECTORS.find((s) => s.key === 'UTIL');
  assert.ok(utilSector);
  assert.strictEqual(utilSector.shortName, 'Collectivités');
  assert.strictEqual(Config.UNIVERSE.find((a) => a.id === 'US_UTIL').shortName, 'Collectivités');
  assert.strictEqual(Config.UNIVERSE.find((a) => a.id === 'EU_UTIL').shortName, 'Collectivités');

  // Legacy exports preserved
  assert.strictEqual(Config.UNIVERSE.length, 25);
  assert.strictEqual(Config.MACRO_SERIES.length, 9);
  assert.strictEqual(Config.DEFAULT_PARAMS.fearThreshold, 25);
  assert.strictEqual(Config.DEFAULT_PARAMS.greedThreshold, 75);
  assert.strictEqual(Config.normalizeHeader('\ufeff  SPX Index '), 'SPX INDEX');

  // V4 structural metadata (zero magic thresholds)
  assert.deepStrictEqual(Config.V4_HORIZONS, [5, 10]);
  assert.deepStrictEqual(Config.V4_FEE_OPTIONS_BPS, [0, 5, 10, 15]);
  assert.strictEqual(Config.V4_REBALANCE_MODES.length, 2);
  assert.deepStrictEqual(Config.V4_REBALANCE_MODES.map((m) => m.key), ['tranche', 'weekly']);
  assert.strictEqual(Config.V4_FEATURES_FR.length, 6);
  assert.deepStrictEqual(
    Config.V4_FEATURES_FR.map((f) => f.key),
    ['rateChg20d', 'hyVsMa20', 'ivSlope', 'breadthThrust', 'breadth50', 'ret5dZ']
  );
  const ret5dFeat = Config.V4_FEATURES_FR.find((f) => f.key === 'ret5dZ');
  assert.strictEqual(ret5dFeat.formulaFr, '(P(t) / P(t−5) − 1) / σ_5j(t)');
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
(async function runAll() {
  console.log('Exécution des tests unitaires M1 — MathStats, DemoData, Parser CSV & Config V4');
  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log('  [OK]', t.name);
    } catch (err) {
      console.error('  [FAIL]', t.name);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\nRésultat M1 : ${passed}/${tests.length} tests réussis.`);
  if (passed !== tests.length) {
    process.exitCode = 1;
  }
})();
