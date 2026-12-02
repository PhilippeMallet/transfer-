/* global window, module */
(function (root) {
  'use strict';

  const SQRT2 = Math.SQRT2;
  const SQRT_PI = Math.sqrt(Math.PI);
  const SQRT_2PI = Math.sqrt(2 * Math.PI);

  // Acklam rational approximation coefficients for inverse standard normal CDF
  const ACKLAM_A = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.383577518672690e2,
    -3.066479806614716e1,
    2.506628277459239e0,
  ];
  const ACKLAM_B = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const ACKLAM_C = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838e0,
    -2.549732539343734e0,
    4.374664141464968e0,
    2.938163982698783e0,
  ];
  const ACKLAM_D = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996e0,
    3.754408661907416e0,
  ];
  const ACKLAM_PLOW = 0.02425;
  const ACKLAM_PHIGH = 1 - ACKLAM_PLOW;

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * Machine-precision complementary error function erfc(x) without magic tables:
   * - |x| < 2.0: convergent power series for erf(|x|)
   * - 2.0 <= |x| <= 27: Laplace continued fraction (60 steps)
   * - |x| > 27: underflow guard (0 for x > 0, 2 for x < 0)
   */
  function erfcExact(x) {
    const ax = Math.abs(x);
    if (ax === 0) return 1;

    let res;
    if (ax < 2.0) {
      const x2 = 2 * ax * ax;
      let term = ax;
      let sum = ax;
      for (let n = 1; n < 60; n++) {
        term *= x2 / (2 * n + 1);
        sum += term;
        if (term <= sum * 1e-16) break;
      }
      res = 1 - (2 / SQRT_PI) * Math.exp(-ax * ax) * sum;
    } else if (ax > 27) {
      res = 0;
    } else {
      let cf = 0;
      for (let k = 60; k >= 1; k--) {
        cf = (0.5 * k) / (ax + cf);
      }
      res = Math.exp(-ax * ax) / (SQRT_PI * (ax + cf));
    }
    return x < 0 ? 2 - res : res;
  }

  /**
   * 1. Standard normal CDF Phi(x) = 0.5 * erfc(-x / sqrt(2)).
   */
  function normCdf(x) {
    if (typeof x !== 'number' || Number.isNaN(x)) return NaN;
    if (x === Infinity) return 1;
    if (x === -Infinity) return 0;
    if (x === 0) return 0.5;
    return clamp(0.5 * erfcExact(-x / SQRT2), 0, 1);
  }

  /**
   * 2. Inverse standard normal CDF Phi^{-1}(p) via Acklam rational approximation
   *    plus one tail-safe Halley refinement step (accuracy < 1e-13 on [1e-12, 1-1e-12]).
   */
  function normInv(p) {
    if (typeof p !== 'number' || Number.isNaN(p)) return NaN;
    const pc = clamp(p, 1e-12, 1 - 1e-12);
    if (pc === 0.5) return 0;

    let x;
    if (pc < ACKLAM_PLOW) {
      const q = Math.sqrt(-2 * Math.log(pc));
      x = (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
        ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
    } else if (pc <= ACKLAM_PHIGH) {
      const q = pc - 0.5;
      const r = q * q;
      x = (((((ACKLAM_A[0] * r + ACKLAM_A[1]) * r + ACKLAM_A[2]) * r + ACKLAM_A[3]) * r + ACKLAM_A[4]) * r + ACKLAM_A[5]) * q /
        (((((ACKLAM_B[0] * r + ACKLAM_B[1]) * r + ACKLAM_B[2]) * r + ACKLAM_B[3]) * r + ACKLAM_B[4]) * r + 1);
    } else {
      const q = Math.sqrt(-2 * Math.log(1 - pc));
      x = -(((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
        ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1);
    }

    // One tail-safe Halley refinement step (avoids upper-tail cancellation)
    const e = pc <= 0.5
      ? (0.5 * erfcExact(-x / SQRT2) - pc)
      : ((1 - pc) - 0.5 * erfcExact(x / SQRT2));
    const u = e * SQRT_2PI * Math.exp(0.5 * x * x);
    return x - u / (1 + 0.5 * x * u);
  }

  /**
   * 3. Exact Symmetric Positive Definite (SPD) Cholesky solver for A x = b.
   *    Returns null if A is non-SPD, non-symmetric, invalid, or dimension-mismatched.
   */
  function choleskySolve(A, b) {
    if (!Array.isArray(A) || !Array.isArray(b)) return null;
    const n = A.length;
    if (n === 0 || b.length !== n) return null;

    let maxDiag = -Infinity;
    for (let i = 0; i < n; i++) {
      const row = A[i];
      if (!Array.isArray(row) || row.length !== n || !isNum(b[i])) return null;
      for (let j = 0; j < n; j++) {
        if (!isNum(row[j])) return null;
      }
      if (row[i] > maxDiag) maxDiag = row[i];
    }
    if (!(maxDiag > 0)) return null;

    // Symmetry guard allowing float64 assembly noise
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const aij = A[i][j];
        const aji = A[j][i];
        const scale = Math.max(1, Math.abs(aij), Math.abs(aji));
        if (Math.abs(aij - aji) > 1e-8 * scale) return null;
      }
    }

    const diagTol = 1e-13 * maxDiag;
    const L = new Float64Array(n * n);

    for (let i = 0; i < n; i++) {
      const iOff = i * n;
      for (let j = 0; j <= i; j++) {
        const jOff = j * n;
        let sum = i === j ? A[i][i] : 0.5 * (A[i][j] + A[j][i]);
        for (let k = 0; k < j; k++) {
          sum -= L[iOff + k] * L[jOff + k];
        }
        if (i === j) {
          if (!(sum > diagTol)) return null;
          L[iOff + j] = Math.sqrt(sum);
        } else {
          L[iOff + j] = sum / L[jOff + j];
        }
      }
    }

    // Forward substitution: L y = b
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const iOff = i * n;
      let sum = b[i];
      for (let k = 0; k < i; k++) {
        sum -= L[iOff + k] * y[k];
      }
      y[i] = sum / L[iOff + i];
    }

    // Backward substitution: L^T x = y
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let sum = y[i];
      for (let k = i + 1; k < n; k++) {
        sum -= L[k * n + i] * x[k];
      }
      const xi = sum / L[i * n + i];
      if (!isNum(xi)) return null;
      x[i] = xi;
    }

    return x;
  }

  /**
   * 4. Strictly causal expanding Van der Waerden normal scores over [0..t].
   *    rank[t] = (#{j<=t: x_j < x_t} + 0.5 * #{j<=t: x_j == x_t}) / n_t
   *    z[t] = normInv(rank[t]) when count[t] >= minObs, else null.
   */
  function expandingNormalScores(series, minObs) {
    if (!Array.isArray(series)) {
      return { z: [], rank: [], count: [] };
    }
    const n = series.length;
    const minN = minObs != null && isNum(minObs) ? Math.max(1, Math.floor(minObs)) : 30;
    const z = new Array(n).fill(null);
    const rank = new Array(n).fill(null);
    const count = new Array(n).fill(null);
    const sorted = [];

    for (let t = 0; t < n; t++) {
      const v = series[t];
      if (!isNum(v)) continue;

      // lowerBound: first index with sorted[idx] >= v
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid] < v) lo = mid + 1;
        else hi = mid;
      }
      const less = lo;

      // upperBound starting from less: first index with sorted[idx] > v
      lo = less;
      hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid] <= v) lo = mid + 1;
        else hi = mid;
      }
      const uIdx = lo;

      const equal = (uIdx - less) + 1;
      sorted.splice(uIdx, 0, v);

      const cnt = sorted.length;
      const u = (less + 0.5 * equal) / cnt;
      count[t] = cnt;
      rank[t] = u;
      if (cnt >= minN) {
        z[t] = normInv(u);
      }
    }

    return { z, rank, count };
  }

  /**
   * 5. Strictly causal blended volatility (annualized realized vol + Barndorff-Nielsen
   *    factor-2 downside semi-vol + optional implied vol in %), scaled to sqrt(H / 252).
   */
  function computeCausalVol(prices, impliedVolPct, horizon, window) {
    const n = Array.isArray(prices) ? prices.length : 0;
    const rvAnn = new Array(n).fill(null);
    const downAnn = new Array(n).fill(null);
    const ivAnn = new Array(n).fill(null);
    const sigH = new Array(n).fill(null);

    const w = window != null && isNum(window) ? Math.max(2, Math.floor(window)) : 20;
    const H = horizon != null && isNum(horizon) && horizon > 0 ? horizon : null;
    if (n === 0 || H === null) {
      return { rvAnn, downAnn, ivAnn, sigH };
    }

    const hasIvArr = Array.isArray(impliedVolPct);
    const logRets = new Array(n).fill(null);
    for (let t = 0; t < n; t++) {
      if (hasIvArr && isNum(impliedVolPct[t]) && impliedVolPct[t] > 0) {
        ivAnn[t] = impliedVolPct[t] / 100;
      }
      if (t > 0 && isNum(prices[t]) && isNum(prices[t - 1]) && prices[t] > 0 && prices[t - 1] > 0) {
        logRets[t] = Math.log(prices[t] / prices[t - 1]);
      }
    }

    const hScale = H / 252;
    const annFactor = 252 / w;

    for (let t = w; t < n; t++) {
      let sum = 0;
      let valid = true;
      const start = t - w + 1;
      for (let tau = start; tau <= t; tau++) {
        const r = logRets[tau];
        if (r === null) {
          valid = false;
          break;
        }
        sum += r;
      }
      if (!valid) continue;

      const rBar = sum / w;
      let sumSq = 0;
      let sumDownSq = 0;
      for (let tau = start; tau <= t; tau++) {
        const r = logRets[tau];
        const diff = r - rBar;
        sumSq += diff * diff;
        if (r < 0) sumDownSq += r * r;
      }

      const vRv = annFactor * sumSq;
      const vDown = 2 * annFactor * sumDownSq;
      rvAnn[t] = Math.sqrt(vRv);
      downAnn[t] = Math.sqrt(vDown);

      const iv = ivAnn[t];
      const vBlend = iv !== null
        ? (vRv + vDown + iv * iv) / 3
        : (vRv + vDown) / 2;
      sigH[t] = Math.sqrt(hScale * vBlend);
    }

    return { rvAnn, downAnn, ivAnn, sigH };
  }

  /**
   * 6. Analytical Ledoit & Wolf (2004, Thm 2.1) shrinkage covariance towards
   *    constant-variance diagonal target m * I, adjusted for H-day overlapping returns
   *    (T_eff = T / H). Also returns unshrunk sampleCov and exact Pearson corr.
   */
  function ledoitWolfShrinkageCov(returnsMatrix, horizon) {
    if (!Array.isArray(returnsMatrix) || returnsMatrix.length === 0 || !Array.isArray(returnsMatrix[0]) || returnsMatrix[0].length === 0) {
      return { cov: [], sampleCov: [], corr: [], delta: 0, avgVar: 0 };
    }

    const N = returnsMatrix[0].length;
    const validRows = [];
    for (let u = 0; u < returnsMatrix.length; u++) {
      const row = returnsMatrix[u];
      if (!Array.isArray(row) || row.length !== N) continue;
      let ok = true;
      for (let j = 0; j < N; j++) {
        if (!isNum(row[j])) {
          ok = false;
          break;
        }
      }
      if (ok) validRows.push(row);
    }

    const T = validRows.length;
    const hEff = horizon != null && isNum(horizon) && horizon > 0 ? horizon : 5;

    if (T < 2) {
      const zeroCov = Array.from({ length: N }, () => new Array(N).fill(0));
      const zeroSample = Array.from({ length: N }, () => new Array(N).fill(0));
      const eyeCorr = Array.from({ length: N }, (_, i) =>
        Array.from({ length: N }, (__, j) => (i === j ? 1 : 0))
      );
      return { cov: zeroCov, sampleCov: zeroSample, corr: eyeCorr, delta: 1, avgVar: 0 };
    }

    // Column means and demeaned returns
    const mu = new Float64Array(N);
    for (let u = 0; u < T; u++) {
      const row = validRows[u];
      for (let j = 0; j < N; j++) mu[j] += row[j];
    }
    for (let j = 0; j < N; j++) mu[j] /= T;

    const X = new Array(T);
    for (let u = 0; u < T; u++) {
      const row = validRows[u];
      const xu = new Float64Array(N);
      for (let j = 0; j < N; j++) xu[j] = row[j] - mu[j];
      X[u] = xu;
    }

    // MLE sample covariance S = (1/T) X^T X (bit-for-bit symmetric)
    const sampleCov = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let i = 0; i < N; i++) {
      for (let j = i; j < N; j++) {
        let acc = 0;
        for (let u = 0; u < T; u++) {
          acc += X[u][i] * X[u][j];
        }
        const s = acc / T;
        sampleCov[i][j] = s;
        sampleCov[j][i] = s;
      }
    }

    let trace = 0;
    for (let i = 0; i < N; i++) trace += sampleCov[i][i];
    const avgVar = trace / N;

    // Distance squared to scaled identity target F = avgVar * I
    let d2Sum = 0;
    for (let i = 0; i < N; i++) {
      const diagDiff = sampleCov[i][i] - avgVar;
      d2Sum += diagDiff * diagDiff;
      for (let j = i + 1; j < N; j++) {
        const sij = sampleCov[i][j];
        d2Sum += 2 * sij * sij;
      }
    }
    const d2 = d2Sum / N;

    // Sample covariance estimation error b^2 with T_eff = T / hEff
    let b2Sum = 0;
    for (let u = 0; u < T; u++) {
      const xu = X[u];
      for (let i = 0; i < N; i++) {
        const xi = xu[i];
        const diagErr = xi * xi - sampleCov[i][i];
        b2Sum += diagErr * diagErr;
        for (let j = i + 1; j < N; j++) {
          const err = xi * xu[j] - sampleCov[i][j];
          b2Sum += 2 * err * err;
        }
      }
    }
    const b2 = (hEff / (T * T * N)) * b2Sum;
    const delta = d2 > 1e-30 ? clamp(b2 / d2, 0, 1) : 0;

    // Shrunk covariance and unshrunk sample Pearson correlation
    const cov = Array.from({ length: N }, () => new Array(N).fill(0));
    const corr = Array.from({ length: N }, () => new Array(N).fill(0));
    const oneMinusDelta = 1 - delta;
    const targetDiag = delta * avgVar;

    for (let i = 0; i < N; i++) {
      cov[i][i] = oneMinusDelta * sampleCov[i][i] + targetDiag;
      corr[i][i] = 1;
      const vi = Math.max(0, sampleCov[i][i]);
      for (let j = i + 1; j < N; j++) {
        const cVal = oneMinusDelta * sampleCov[i][j];
        cov[i][j] = cVal;
        cov[j][i] = cVal;
        const denom = Math.sqrt(vi * Math.max(0, sampleCov[j][j]));
        const rVal = denom > 1e-15 ? clamp(sampleCov[i][j] / denom, -1, 1) : 0;
        corr[i][j] = rVal;
        corr[j][i] = rVal;
      }
    }

    return { cov, sampleCov, corr, delta, avgVar };
  }

  /**
   * 7. Exact analytical KKT solver for the 2-Zone Long-Only Half-Kelly QP:
   *    max w'mu - w'Sigma w   s.t. w1 >= 0, w2 >= 0, w1 + w2 <= 1.
   */
  function solveTwoZoneHalfKellyQP(mu1, mu2, s11, s22, s12) {
    if (!isNum(mu1) || !isNum(mu2) || !isNum(s11) || !isNum(s22) || !isNum(s12) || s11 < 0 || s22 < 0) {
      return { w1: 0, w2: 0, cash: 1 };
    }
    if (mu1 <= 0 && mu2 <= 0) {
      return { w1: 0, w2: 0, cash: 1 };
    }

    // Enforce PSD Cauchy-Schwarz bound |s12| <= sqrt(s11 * s22)
    const maxCov = Math.sqrt(s11 * s22);
    const c12 = clamp(s12, -maxCov, maxCov);

    // Face 1: Origin (0, 0)
    let bestW1 = 0;
    let bestW2 = 0;
    let bestVal = 0;

    function tryCandidate(w1, w2) {
      if (!isNum(w1) || !isNum(w2)) return;
      if (w1 < -1e-12 || w2 < -1e-12 || w1 + w2 > 1 + 1e-12) return;
      let cw1 = Math.max(0, w1);
      let cw2 = Math.max(0, w2);
      const total = cw1 + cw2;
      if (total > 1) {
        cw1 /= total;
        cw2 /= total;
      }
      const val = mu1 * cw1 + mu2 * cw2 - (s11 * cw1 * cw1 + 2 * c12 * cw1 * cw2 + s22 * cw2 * cw2);
      if (val > bestVal) {
        bestVal = val;
        bestW1 = cw1;
        bestW2 = cw2;
      }
    }

    // Faces 2 & 3: Simplex vertices (1, 0) and (0, 1)
    tryCandidate(1, 0);
    tryCandidate(0, 1);

    // Face 4: Edge w2 = 0
    if (s11 > 1e-18) {
      tryCandidate(clamp(mu1 / (2 * s11), 0, 1), 0);
    }

    // Face 5: Edge w1 = 0
    if (s22 > 1e-18) {
      tryCandidate(0, clamp(mu2 / (2 * s22), 0, 1));
    }

    // Face 6: Simplex hypotenuse w1 + w2 = 1
    const diffVar = s11 + s22 - 2 * c12;
    if (diffVar > 1e-18) {
      const w1s = clamp((mu1 - mu2 + 2 * (s22 - c12)) / (2 * diffVar), 0, 1);
      tryCandidate(w1s, 1 - w1s);
    }

    // Face 7: Interior unconstrained optimum w = 0.5 * Sigma^{-1} mu
    const det = s11 * s22 - c12 * c12;
    if (det > 1e-18 * Math.max(1e-30, s11 * s22)) {
      const w1Int = (s22 * mu1 - c12 * mu2) / (2 * det);
      const w2Int = (s11 * mu2 - c12 * mu1) / (2 * det);
      tryCandidate(w1Int, w2Int);
    }

    return {
      w1: bestW1,
      w2: bestW2,
      cash: Math.max(0, 1 - bestW1 - bestW2),
    };
  }

  /**
   * 8. Spinu (2013) / Roncalli (2013) Cyclical Coordinate Descent Risk Budgeting solver.
   *    Guarantees sum(weights) = 1, weights_i > 0 on active budgets, RC_i = b_i within tol.
   */
  function solveRiskBudgeting(cov, budgets, maxIter, tol) {
    const n = Array.isArray(cov) ? cov.length : 0;
    if (n === 0 || !Array.isArray(budgets) || budgets.length !== n) {
      return {
        weights: [],
        riskContributions: [],
        marginalRisk: [],
        portVar: 0,
        portVol: 0,
        converged: n === 0,
      };
    }

    // Validate finite square covariance matrix
    for (let i = 0; i < n; i++) {
      if (!Array.isArray(cov[i]) || cov[i].length !== n) {
        return {
          weights: new Array(n).fill(0),
          riskContributions: new Array(n).fill(0),
          marginalRisk: new Array(n).fill(0),
          portVar: 0,
          portVol: 0,
          converged: false,
        };
      }
      for (let j = 0; j < n; j++) {
        if (!isNum(cov[i][j])) {
          return {
            weights: new Array(n).fill(0),
            riskContributions: new Array(n).fill(0),
            marginalRisk: new Array(n).fill(0),
            portVar: 0,
            portVol: 0,
            converged: false,
          };
        }
      }
    }

    const active = [];
    let bSum = 0;
    for (let i = 0; i < n; i++) {
      if (isNum(budgets[i]) && budgets[i] > 0) {
        active.push(i);
        bSum += budgets[i];
      }
    }

    const weights = new Array(n).fill(0);
    const riskContributions = new Array(n).fill(0);
    const marginalRisk = new Array(n).fill(0);

    if (active.length === 0 || !(bSum > 0)) {
      return { weights, riskContributions, marginalRisk, portVar: 0, portVol: 0, converged: false };
    }

    const m = active.length;
    const bSub = new Float64Array(m);
    for (let k = 0; k < m; k++) bSub[k] = budgets[active[k]] / bSum;

    function finalizeEuler(wVec, isConverged) {
      const Su = new Array(n).fill(0);
      let portVar = 0;
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let j = 0; j < n; j++) {
          if (wVec[j] !== 0) {
            acc += 0.5 * (cov[i][j] + cov[j][i]) * wVec[j];
          }
        }
        Su[i] = acc;
        portVar += wVec[i] * acc;
      }
      portVar = Math.max(0, portVar);
      const portVol = Math.sqrt(portVar);
      for (let i = 0; i < n; i++) {
        marginalRisk[i] = portVol > 1e-15 ? (Su[i] / portVol) + 0 : 0;
        riskContributions[i] = (wVec[i] === 0 || portVar <= 1e-30) ? 0 : ((wVec[i] * Su[i]) / portVar) + 0;
      }
      return {
        weights: wVec,
        riskContributions,
        marginalRisk,
        portVar,
        portVol,
        converged: isConverged,
      };
    }

    // Single active asset fast path
    if (m === 1) {
      const idx = active[0];
      weights[idx] = 1;
      const v = cov[idx][idx];
      return finalizeEuler(weights, v > 1e-30);
    }

    // Build symmetrized active submatrix S and check positive diagonals
    const S = Array.from({ length: m }, () => new Float64Array(m));
    let diagOk = true;
    for (let i = 0; i < m; i++) {
      const ai = active[i];
      if (!(cov[ai][ai] > 1e-30)) {
        diagOk = false;
        break;
      }
      S[i][i] = cov[ai][ai];
      for (let j = i + 1; j < m; j++) {
        const aj = active[j];
        const s = 0.5 * (cov[ai][aj] + cov[aj][ai]);
        S[i][j] = s;
        S[j][i] = s;
      }
    }

    if (!diagOk) {
      for (let k = 0; k < m; k++) weights[active[k]] = bSub[k];
      return finalizeEuler(weights, false);
    }

    const itersMax = maxIter != null && isNum(maxIter) ? Math.max(1, Math.floor(maxIter)) : 40;
    const epsTol = tol != null && isNum(tol) && tol > 0 ? tol : 1e-7;

    // Warm start: x_k = sqrt(b_k / S_kk), normalized so x^T S x = 1
    const x = new Float64Array(m);
    const Sx = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      x[k] = Math.sqrt(bSub[k] / S[k][k]);
    }
    let xSx = 0;
    for (let i = 0; i < m; i++) {
      let acc = 0;
      const Si = S[i];
      for (let j = 0; j < m; j++) acc += Si[j] * x[j];
      Sx[i] = acc;
      xSx += x[i] * acc;
    }
    if (!(xSx > 1e-30)) {
      for (let k = 0; k < m; k++) weights[active[k]] = bSub[k];
      return finalizeEuler(weights, false);
    }
    const invNorm = 1 / Math.sqrt(xSx);
    for (let k = 0; k < m; k++) {
      x[k] *= invNorm;
      Sx[k] *= invNorm;
    }

    let converged = false;
    for (let iter = 0; iter < itersMax; iter++) {
      for (let k = 0; k < m; k++) {
        const a = S[k][k];
        const xOld = x[k];
        const c = Sx[k] - a * xOld;
        const disc = Math.sqrt(Math.max(0, c * c + 4 * a * bSub[k]));
        const xNew = c >= 0
          ? (2 * bSub[k]) / (c + disc)
          : (-c + disc) / (2 * a);
        const dx = xNew - xOld;
        x[k] = xNew;
        for (let r = 0; r < m; r++) {
          Sx[r] += S[r][k] * dx;
        }
      }

      let tot = 0;
      for (let k = 0; k < m; k++) tot += x[k] * Sx[k];
      if (!(tot > 1e-30)) break;

      let maxErr = 0;
      for (let k = 0; k < m; k++) {
        const err = Math.abs((x[k] * Sx[k]) / tot - bSub[k]);
        if (err > maxErr) maxErr = err;
      }
      if (maxErr <= epsTol) {
        converged = true;
        break;
      }
    }

    let sumX = 0;
    for (let k = 0; k < m; k++) sumX += x[k];
    if (!(sumX > 1e-30)) {
      for (let k = 0; k < m; k++) weights[active[k]] = bSub[k];
      return finalizeEuler(weights, false);
    }
    for (let k = 0; k < m; k++) {
      weights[active[k]] = x[k] / sumX;
    }

    return finalizeEuler(weights, converged);
  }

  /**
   * 9. Exact cyclic threshold Jacobi PCA & portfolio diversification diagnostics.
   *    Computes PC1 absorption, deterministic PC1 loadings, sorted eigenvalues,
   *    Inverse-Herfindahl N_eff (weights & risk contributions), Diversification Ratio,
   *    and average pairwise correlation.
   */
  function computePCADiagnostics(corrOrCov, weights, riskContribs) {
    const n = Array.isArray(corrOrCov) ? corrOrCov.length : 0;
    if (n === 0) {
      return {
        pc1Absorption: 0,
        pc1Loadings: [],
        eigenvalues: [],
        nEffWeights: 0,
        nEffRC: 0,
        diversificationRatio: 0,
        avgPairwiseCorr: 0,
      };
    }

    // Symmetrized clean flat copies (never mutate caller input)
    const M = new Float64Array(n * n);
    const A = new Float64Array(n * n);
    const V = new Float64Array(n * n);
    let maxAbs = 0;

    for (let i = 0; i < n; i++) {
      V[i * n + i] = 1;
      const rowI = Array.isArray(corrOrCov[i]) ? corrOrCov[i] : [];
      const diag = isNum(rowI[i]) ? rowI[i] : 0;
      M[i * n + i] = diag;
      A[i * n + i] = diag;
      if (Math.abs(diag) > maxAbs) maxAbs = Math.abs(diag);

      for (let j = i + 1; j < n; j++) {
        const rowJ = Array.isArray(corrOrCov[j]) ? corrOrCov[j] : [];
        const aij = isNum(rowI[j]) ? rowI[j] : 0;
        const aji = isNum(rowJ[i]) ? rowJ[i] : 0;
        const sym = 0.5 * (aij + aji);
        M[i * n + j] = sym;
        M[j * n + i] = sym;
        A[i * n + j] = sym;
        A[j * n + i] = sym;
        if (Math.abs(sym) > maxAbs) maxAbs = Math.abs(sym);
      }
    }

    const scale = Math.max(1, maxAbs);
    const eps = 1e-13 * scale;

    if (n > 1) {
      for (let sweep = 0; sweep < 50; sweep++) {
        let maxOff = 0;
        for (let p = 0; p < n - 1; p++) {
          const pOff = p * n;
          for (let q = p + 1; q < n; q++) {
            const v = Math.abs(A[pOff + q]);
            if (v > maxOff) maxOff = v;
          }
        }
        if (maxOff <= eps) break;

        const thresh = sweep < 3 ? 0.2 * maxOff : 0;
        const cutoff = Math.max(eps, thresh);

        for (let p = 0; p < n - 1; p++) {
          const pOff = p * n;
          for (let q = p + 1; q < n; q++) {
            const apq = A[pOff + q];
            if (Math.abs(apq) <= cutoff) continue;

            const qOff = q * n;
            const app = A[pOff + p];
            const aqq = A[qOff + q];
            const tau = (aqq - app) / (2 * apq);
            const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
            const c = 1 / Math.sqrt(1 + t * t);
            const s = t * c;

            A[pOff + p] = app - t * apq;
            A[qOff + q] = aqq + t * apq;
            A[pOff + q] = 0;
            A[qOff + p] = 0;

            for (let r = 0; r < n; r++) {
              if (r === p || r === q) continue;
              const rOff = r * n;
              const arp = A[rOff + p];
              const arq = A[rOff + q];
              const newRp = c * arp - s * arq;
              const newRq = s * arp + c * arq;
              A[rOff + p] = newRp;
              A[pOff + r] = newRp;
              A[rOff + q] = newRq;
              A[qOff + r] = newRq;
            }

            for (let r = 0; r < n; r++) {
              const rOff = r * n;
              const vrp = V[rOff + p];
              const vrq = V[rOff + q];
              V[rOff + p] = c * vrp - s * vrq;
              V[rOff + q] = s * vrp + c * vrq;
            }
          }
        }
      }
    }

    const pairs = new Array(n);
    for (let i = 0; i < n; i++) {
      let val = A[i * n + i];
      if (val < 0 && Math.abs(val) < 1e-12 * scale) val = 0;
      const vec = new Array(n);
      for (let r = 0; r < n; r++) vec[r] = V[r * n + i];
      pairs[i] = { val, vec };
    }
    pairs.sort((a, b) => b.val - a.val);

    const eigenvalues = pairs.map((p) => p.val);
    const pc1Loadings = pairs[0].vec.slice();

    // Deterministic sign convention: positive sum of loadings (tie-break: max abs entry positive)
    let sumLoad = 0;
    for (let i = 0; i < n; i++) sumLoad += pc1Loadings[i];
    if (sumLoad < -1e-12) {
      for (let i = 0; i < n; i++) pc1Loadings[i] = -pc1Loadings[i] + 0;
    } else if (Math.abs(sumLoad) <= 1e-12) {
      let idxMax = 0;
      let bestAbs = -1;
      for (let i = 0; i < n; i++) {
        const av = Math.abs(pc1Loadings[i]);
        if (av > bestAbs) {
          bestAbs = av;
          idxMax = i;
        }
      }
      if (pc1Loadings[idxMax] < 0) {
        for (let i = 0; i < n; i++) pc1Loadings[i] = -pc1Loadings[i] + 0;
      }
    }

    let totalPos = 0;
    for (let i = 0; i < n; i++) {
      if (eigenvalues[i] > 0) totalPos += eigenvalues[i];
    }
    const pc1Absorption = totalPos > 1e-15 ? Math.max(0, eigenvalues[0]) / totalPos : 0;

    // Average pairwise correlation (invariant to whether input is corr or cov)
    let corrSum = 0;
    let pairCount = 0;
    for (let i = 0; i < n; i++) {
      const mii = M[i * n + i];
      if (!(mii > 1e-15)) continue;
      for (let j = i + 1; j < n; j++) {
        const mjj = M[j * n + j];
        if (!(mjj > 1e-15)) continue;
        corrSum += clamp(M[i * n + j] / Math.sqrt(mii * mjj), -1, 1);
        pairCount++;
      }
    }
    const avgPairwiseCorr = pairCount > 0 ? corrSum / pairCount : 0;

    function invHerfindahl(vec) {
      let absSum = 0;
      for (let i = 0; i < vec.length; i++) {
        if (isNum(vec[i])) absSum += Math.abs(vec[i]);
      }
      if (absSum <= 1e-15) return 0;
      let hhi = 0;
      for (let i = 0; i < vec.length; i++) {
        if (isNum(vec[i])) {
          const p = Math.abs(vec[i]) / absSum;
          hhi += p * p;
        }
      }
      return hhi > 0 ? 1 / hhi : 0;
    }

    const hasWeights = Array.isArray(weights) && weights.length === n;
    const nEffWeights = hasWeights ? invHerfindahl(weights) : 0;

    let diversificationRatio = 0;
    let portVar = 0;
    let Mw = null;
    let wClean = null;

    if (hasWeights) {
      wClean = new Float64Array(n);
      let weightedVol = 0;
      for (let i = 0; i < n; i++) {
        const wi = isNum(weights[i]) ? weights[i] : 0;
        wClean[i] = wi;
        weightedVol += Math.abs(wi) * Math.sqrt(Math.max(0, M[i * n + i]));
      }
      Mw = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const iOff = i * n;
        let acc = 0;
        for (let j = 0; j < n; j++) acc += M[iOff + j] * wClean[j];
        Mw[i] = acc;
        portVar += wClean[i] * acc;
      }
      if (portVar > 1e-30 && weightedVol > 0) {
        diversificationRatio = weightedVol / Math.sqrt(portVar);
      }
    }

    let nEffRC = 0;
    if (Array.isArray(riskContribs) && riskContribs.length === n) {
      nEffRC = invHerfindahl(riskContribs);
    } else if (hasWeights && portVar > 1e-30) {
      const derivedRC = new Array(n);
      for (let i = 0; i < n; i++) {
        derivedRC[i] = (wClean[i] * Mw[i]) / portVar;
      }
      nEffRC = invHerfindahl(derivedRC);
    }

    return {
      pc1Absorption,
      pc1Loadings,
      eigenvalues,
      nEffWeights,
      nEffRC,
      diversificationRatio,
      avgPairwiseCorr,
    };
  }

  /**
   * 10. Extended equity curve statistics (252 trading-day annualization, bit-for-bit
   *     parity with backtest.js:computeCurveStats, plus Sortino, exposure, turnover,
   *     and optional daily risk-free rate for excess-return Sharpe/Sortino).
   */
  function computeExtendedCurveStats(equityCurve, dates, exposures, cashRateDaily) {
    const validIdx = [];
    if (Array.isArray(equityCurve)) {
      for (let i = 0; i < equityCurve.length; i++) {
        if (isNum(equityCurve[i])) validIdx.push(i);
      }
    }

    const nSessions = validIdx.length;
    const hasDates = Array.isArray(dates);
    const startDate = hasDates && nSessions > 0 && dates[validIdx[0]] != null ? dates[validIdx[0]] : null;
    const endDate = hasDates && nSessions > 0 && dates[validIdx[nSessions - 1]] != null ? dates[validIdx[nSessions - 1]] : null;

    if (nSessions < 2) {
      return {
        totalReturnPct: null,
        cagrPct: null,
        annVolPct: null,
        sharpe: null,
        sortino: null,
        maxDrawdownPct: null,
        avgExposurePct: null,
        zeroExposureDaysPct: null,
        annualTurnover: null,
        startDate,
        endDate,
        nSessions,
      };
    }

    const start = equityCurve[validIdx[0]];
    const end = equityCurve[validIdx[nSessions - 1]];
    const totalReturnPct = start > 0 ? (end / start - 1) * 100 : null;
    const years = (nSessions - 1) / 252;
    const cagrPct = years > 0 && start > 0
      ? (end > 0 ? (Math.pow(end / start, 1 / years) - 1) * 100 : -100)
      : null;

    const hasRf = Array.isArray(cashRateDaily);
    const rets = [];
    const excessRets = [];
    let peak = start;
    let maxDrawdownPct = 0;

    for (let k = 1; k < nSessions; k++) {
      const idx = validIdx[k];
      const prev = equityCurve[validIdx[k - 1]];
      const curr = equityCurve[idx];
      if (prev > 0) {
        const r = curr / prev - 1;
        rets.push(r);
        const rf = hasRf && isNum(cashRateDaily[idx]) ? cashRateDaily[idx] : 0;
        excessRets.push(r - rf);
      }
      if (curr > peak) peak = curr;
      const dd = peak > 0 ? (curr / peak - 1) * 100 : 0;
      if (dd < maxDrawdownPct) maxDrawdownPct = dd;
    }

    let sumR = 0;
    for (let i = 0; i < rets.length; i++) sumR += rets[i];
    const m = rets.length > 0 ? sumR / rets.length : 0;

    let sumVar = 0;
    if (rets.length > 1) {
      for (let i = 0; i < rets.length; i++) {
        const d = rets[i] - m;
        sumVar += d * d;
      }
    }
    const variance = rets.length > 1 ? sumVar / (rets.length - 1) : 0;
    const annVolPct = Math.sqrt(variance * 252) * 100;

    let sumEx = 0;
    for (let i = 0; i < excessRets.length; i++) sumEx += excessRets[i];
    const mEx = excessRets.length > 0 ? sumEx / excessRets.length : 0;

    let sumVarEx = 0;
    if (excessRets.length > 1) {
      for (let i = 0; i < excessRets.length; i++) {
        const d = excessRets[i] - mEx;
        sumVarEx += d * d;
      }
    }
    const varEx = excessRets.length > 1 ? sumVarEx / (excessRets.length - 1) : 0;
    const annExVol = Math.sqrt(varEx * 252);
    const sharpe = annExVol > 1e-12 ? (mEx * 252) / annExVol : null;

    let downSumSq = 0;
    for (let i = 0; i < excessRets.length; i++) {
      if (excessRets[i] < 0) downSumSq += excessRets[i] * excessRets[i];
    }
    const downDevAnn = excessRets.length > 0 ? Math.sqrt((downSumSq / excessRets.length) * 252) : 0;
    const sortino = downDevAnn > 1e-12 ? (mEx * 252) / downDevAnn : null;

    let avgExposurePct = null;
    let zeroExposureDaysPct = null;
    let annualTurnover = null;

    if (Array.isArray(exposures) && exposures.length > 0) {
      const aligned = exposures.length > validIdx[nSessions - 1]
        ? validIdx.map((i) => exposures[i]).filter(isNum)
        : exposures.filter(isNum);

      if (aligned.length > 0) {
        let expSum = 0;
        let zeroDays = 0;
        for (let i = 0; i < aligned.length; i++) {
          expSum += aligned[i];
          if (Math.abs(aligned[i]) <= 1e-9) zeroDays++;
        }
        avgExposurePct = (expSum / aligned.length) * 100;
        zeroExposureDaysPct = (zeroDays / aligned.length) * 100;

        if (aligned.length < 2) {
          annualTurnover = 0;
        } else {
          let turnSum = 0;
          for (let i = 1; i < aligned.length; i++) {
            turnSum += Math.abs(aligned[i] - aligned[i - 1]);
          }
          annualTurnover = turnSum / ((aligned.length - 1) / 252);
        }
      }
    }

    return {
      totalReturnPct,
      cagrPct,
      annVolPct,
      sharpe,
      sortino,
      maxDrawdownPct,
      avgExposurePct,
      zeroExposureDaysPct,
      annualTurnover,
      startDate,
      endDate,
      nSessions,
    };
  }

  const MTSMathStats = {
    normCdf,
    normInv,
    choleskySolve,
    expandingNormalScores,
    computeCausalVol,
    ledoitWolfShrinkageCov,
    solveTwoZoneHalfKellyQP,
    solveRiskBudgeting,
    computePCADiagnostics,
    computeExtendedCurveStats,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSMathStats;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.MathStats = MTSMathStats;
  }
})(typeof window !== 'undefined' ? window : globalThis);
