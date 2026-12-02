'use strict';

const assert = require('node:assert/strict');

function assertFinite(val, label = 'value') {
  assert.equal(
    typeof val === 'number' && Number.isFinite(val),
    true,
    `${label}: expected finite number, got ${String(val)} (${typeof val})`
  );
}

function assertApproxEq(actual, expected, tol = 1e-9, label = 'value') {
  assertFinite(actual, `${label} (actual)`);
  assertFinite(expected, `${label} (expected)`);
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tol,
    `${label}: expected ${expected} (+/- ${tol}), got ${actual} (diff=${diff})`
  );
}

function assertBitExact(actual, expected, label = 'value') {
  if (actual === null && expected === null) return;
  if (actual === undefined && expected === undefined) return;
  assert.equal(
    actual === expected,
    true,
    `${label}: expected bit-exact ${String(expected)}, got ${String(actual)} (diff=${
      typeof actual === 'number' && typeof expected === 'number' ? Math.abs(actual - expected) : 'N/A'
    })`
  );
}

function assertInRange(val, min, max, label = 'value') {
  assertFinite(val, label);
  assert.ok(
    val >= min && val <= max,
    `${label}: expected value in [${min}, ${max}], got ${val}`
  );
}

function assertNoNaNArray(arr, label = 'array', { allowNull = false, startIdx = 0, endIdx = null } = {}) {
  assert.ok(Array.isArray(arr), `${label}: expected Array, got ${typeof arr}`);
  const end = endIdx == null ? arr.length : Math.min(endIdx, arr.length);
  for (let i = startIdx; i < end; i++) {
    const v = arr[i];
    if (allowNull && v === null) continue;
    assert.equal(
      typeof v === 'number' && Number.isFinite(v),
      true,
      `${label}[${i}]: expected finite number${allowNull ? ' or null' : ''}, got ${String(v)}`
    );
  }
}

function assertSimplex(weights, cash, tol = 1e-9, label = 'simplex') {
  assert.ok(Array.isArray(weights), `${label}: weights must be an array`);
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    assertFinite(weights[i], `${label}.weights[${i}]`);
    assert.ok(weights[i] >= -tol, `${label}.weights[${i}] must be >= 0, got ${weights[i]}`);
    sum += weights[i];
  }
  assertFinite(cash, `${label}.cash`);
  assert.ok(cash >= -tol, `${label}.cash must be >= 0, got ${cash}`);
  assert.ok(sum <= 1 + tol, `${label}: sum(weights) must be <= 1, got ${sum}`);
  assertApproxEq(sum + cash, 1.0, tol, `${label}: sum(weights) + cash`);
}

function assertSymmetricCorrMatrix(M, n, label = 'corrMatrix', tol = 1e-10) {
  assert.ok(Array.isArray(M) && M.length === n, `${label}: expected ${n} rows, got ${M && M.length}`);
  for (let i = 0; i < n; i++) {
    assert.ok(Array.isArray(M[i]) && M[i].length === n, `${label}[${i}]: expected ${n} cols`);
    assertApproxEq(M[i][i], 1.0, 1e-9, `${label}[${i}][${i}] diagonal`);
    for (let j = i + 1; j < n; j++) {
      assertInRange(M[i][j], -1.000001, 1.000001, `${label}[${i}][${j}]`);
      assertApproxEq(M[i][j], M[j][i], tol, `${label} symmetry [${i},${j}]`);
    }
  }
}

/**
 * Independent Choueifaty-Coignard Diversification Ratio on a covariance matrix and Long-Only weights.
 * DR(w) = (sum_i u_i * sigma_i) / sqrt(u^T * Sigma * u), where u = w / sum(w).
 */
function computeIndependentDR(weights, cov) {
  const n = weights.length;
  let sumW = 0;
  for (let i = 0; i < n; i++) sumW += Math.max(0, weights[i]);
  if (sumW <= 1e-15) return null;
  const u = weights.map((w) => Math.max(0, w) / sumW);

  let weightedVol = 0;
  let portVar = 0;
  for (let i = 0; i < n; i++) {
    const varI = Math.max(0, cov[i][i]);
    weightedVol += u[i] * Math.sqrt(varI);
    for (let j = 0; j < n; j++) {
      portVar += u[i] * cov[i][j] * u[j];
    }
  }
  if (portVar <= 1e-18) return 1.0;
  return weightedVol / Math.sqrt(portVar);
}

/**
 * Independent relative risk contributions: RC_i = w_i * (Sigma * w)_i / (w^T Sigma w).
 */
function computeIndependentRelRC(weights, cov) {
  const n = weights.length;
  const Sw = new Array(n).fill(0);
  let portVar = 0;
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = 0; j < n; j++) acc += cov[i][j] * weights[j];
    Sw[i] = acc;
    portVar += weights[i] * acc;
  }
  if (portVar <= 1e-18) return new Array(n).fill(0);
  return weights.map((w, i) => (w * Sw[i]) / portVar);
}

function assertRiskBudgetKKT(cov, weights, budgets, tol = 1e-5, label = 'RiskBudgeting') {
  const n = budgets.length;
  assert.equal(weights.length, n, `${label}: weights length mismatch`);
  let sumB = 0;
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    assertFinite(weights[i], `${label}.w[${i}]`);
    assert.ok(weights[i] > 0, `${label}.w[${i}] must be > 0 for positive budget, got ${weights[i]}`);
    sumB += budgets[i];
    sumW += weights[i];
  }
  assertApproxEq(sumW, 1.0, 1e-7, `${label}: sum(weights)`);
  const relRC = computeIndependentRelRC(weights, cov);
  for (let i = 0; i < n; i++) {
    const targetB = budgets[i] / sumB;
    assertApproxEq(relRC[i], targetB, tol, `${label}.relRC[${i}] vs target budget`);
  }
}

/**
 * Feature-major [k][t] accessor verifying contract shape for AssetV4Result arrays.
 */
function getFeatureAt(mat, k, t, expectedRows, expectedLen, label = 'matrix') {
  assert.ok(Array.isArray(mat), `${label}: must be an array`);
  if (mat.length === expectedRows && Array.isArray(mat[k]) && mat[k].length === expectedLen) {
    return mat[k][t];
  }
  if (mat.length === expectedLen && Array.isArray(mat[t]) && mat[t].length === expectedRows) {
    return mat[t][k];
  }
  assert.fail(
    `${label}: unexpected shape (${mat.length} x ${Array.isArray(mat[0]) ? mat[0].length : typeof mat[0]}), expected ${expectedRows} x ${expectedLen}`
  );
}

/**
 * Extracts a 22x22 numeric matrix from getCorrelationMatrixAt(idx, window) regardless of
 * whether the contract object names the matrix field `matrix`, `corr`, or `values`.
 */
function extractCorrelationMatrix(snapshot) {
  assert.ok(snapshot && typeof snapshot === 'object', 'getCorrelationMatrixAt must return an object');
  const M = Array.isArray(snapshot)
    ? snapshot
    : snapshot.matrix || snapshot.corr || snapshot.corrMatrix || snapshot.values;
  assert.ok(Array.isArray(M) && M.length > 0 && Array.isArray(M[0]), 'Correlation snapshot missing 2D matrix array');
  return M;
}

/**
 * Extracts { curve, stats } from a backtest block supporting both flat and nested contract shapes.
 */
function extractBacktestSeries(bt, keys, label = 'backtest') {
  assert.ok(bt && typeof bt === 'object', `${label}: backtest object missing`);
  for (const key of keys) {
    if (bt[key] != null) return bt[key];
  }
  assert.fail(`${label}: none of expected keys [${keys.join(', ')}] found in [${Object.keys(bt).join(', ')}]`);
}

function extractCurve(node, label = 'curve') {
  if (Array.isArray(node)) return node;
  assert.ok(node && typeof node === 'object', `${label}: expected curve array or object`);
  const arr = node.curve || node.equityCurve || node.strategyCurve || node.values;
  assert.ok(Array.isArray(arr), `${label}: curve array missing in keys [${Object.keys(node).join(', ')}]`);
  return arr;
}

function extractStats(node, fallbackParent, fallbackKeys, label = 'stats') {
  if (node && typeof node === 'object' && !Array.isArray(node)) {
    if (node.stats && typeof node.stats === 'object') return node.stats;
    if (typeof node.totalReturnPct === 'number') return node;
  }
  if (fallbackParent && fallbackKeys) {
    for (const k of fallbackKeys) {
      if (fallbackParent[k] && typeof fallbackParent[k] === 'object') return fallbackParent[k];
    }
  }
  assert.fail(`${label}: unable to locate curve stats object`);
}

/**
 * Extracts the reconciliation difference from asset.getFormulaAuditAt(idx).
 */
function extractAuditSumCheckDiff(audit) {
  assert.ok(audit && typeof audit === 'object', 'getFormulaAuditAt must return an object');
  const directKeys = ['sumCheckDiff', 'reconciliationDiff', 'checkDiff', 'irDiff'];
  for (const k of directKeys) {
    if (typeof audit[k] === 'number') return audit[k];
  }
  // Check nested steps if structured by step1..step5 or steps[]
  for (const val of Object.values(audit)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      for (const k of directKeys) {
        if (typeof val[k] === 'number') return val[k];
      }
    }
  }
  assert.fail(
    `getFormulaAuditAt object missing numeric sumCheckDiff (keys: ${Object.keys(audit).join(', ')})`
  );
}

/**
 * Extracts standardized allocation snapshot from portfolio.getAllocationAt(idx).
 */
function extractAllocationSnapshot(snap, expectedSectorCount = 22) {
  assert.ok(snap && typeof snap === 'object', 'getAllocationAt must return an object');
  const rows = snap.sectors || snap.rows || snap.items || snap.allocations;
  assert.ok(
    Array.isArray(rows) && rows.length === expectedSectorCount,
    `getAllocationAt: expected ${expectedSectorCount} sector rows, got ${rows && rows.length} (keys: ${Object.keys(snap).join(', ')})`
  );

  const getNum = (obj, candidates) => {
    for (const k of candidates) {
      if (typeof obj[k] === 'number' && Number.isFinite(obj[k])) return obj[k];
    }
    return null;
  };

  const parsedRows = rows.map((r, i) => {
    const id = r.id || r.sectorId || r.assetId;
    assert.ok(typeof id === 'string' && id.length > 0, `getAllocationAt row[${i}] missing sector id`);
    const wRaw = getNum(r, ['wRaw', 'w_raw', 'weightRaw', 'signalWeight', 'weight']);
    const wTranche = getNum(r, ['wTranche', 'w_tranche', 'weightTranche', 'activeWeight']);
    const wStandalone = getNum(r, ['wStandalone', 'w_standalone', 'standaloneWeight', 'weightStandalone', 'preAntiClusterWeight']);
    const corrUsIt = getNum(r, ['corrToUsIt', 'corrUsIt', 'corr_us_it', 'corrIA', 'corrAi', 'aiCorr']);
    assertFinite(wRaw, `getAllocationAt[${id}].wRaw`);
    return { raw: r, id, wRaw, wTranche, wStandalone, corrUsIt };
  });

  const cashRaw = getNum(snap, ['cashRaw', 'cash_raw', 'cash', 'cashWeight']);
  const activeCount = getNum(snap, ['activeCountRaw', 'activeCount', 'activeCountTranche', 'k', 'activeSectorsCount']);

  return { snap, rows: parsedRows, cashRaw, activeCount };
}

function median(arr) {
  const nums = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  assert.ok(nums.length > 0, 'median: empty numeric array');
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : 0.5 * (nums[mid - 1] + nums[mid]);
}

function pearsonCorr(a, b) {
  assert.equal(a.length, b.length, 'pearsonCorr: unequal lengths');
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  if (da <= 1e-18 || db <= 1e-18) return 0;
  return num / Math.sqrt(da * db);
}

module.exports = {
  assertFinite,
  assertApproxEq,
  assertBitExact,
  assertInRange,
  assertNoNaNArray,
  assertSimplex,
  assertSymmetricCorrMatrix,
  computeIndependentDR,
  computeIndependentRelRC,
  assertRiskBudgetKKT,
  getFeatureAt,
  extractCorrelationMatrix,
  extractBacktestSeries,
  extractCurve,
  extractStats,
  extractAuditSumCheckDiff,
  extractAllocationSnapshot,
  median,
  pearsonCorr,
};
