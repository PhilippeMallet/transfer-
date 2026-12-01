/* global window, module */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function ewma(arr, span) {
    const out = new Array(arr.length).fill(null);
    const alpha = 2 / (span + 1);
    let prev = null;
    for (let i = 0; i < arr.length; i++) {
      if (!isNum(arr[i])) {
        out[i] = prev;
        continue;
      }
      prev = prev === null ? arr[i] : alpha * arr[i] + (1 - alpha) * prev;
      out[i] = prev;
    }
    return out;
  }

  /**
   * Gauss-Jordan inversion for a small symmetric positive-definite matrix (N x N, e.g. 11x11).
   */
  function invertMatrix(M) {
    const n = M.length;
    const A = M.map((row, i) => {
      const r = row.slice();
      for (let j = 0; j < n; j++) r.push(i === j ? 1 : 0);
      return r;
    });

    for (let col = 0; col < n; col++) {
      let pivotRow = col;
      let maxAbs = Math.abs(A[col][col]);
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(A[r][col]) > maxAbs) {
          maxAbs = Math.abs(A[r][col]);
          pivotRow = r;
        }
      }
      if (maxAbs < 1e-12) return null;
      if (pivotRow !== col) {
        const tmp = A[col];
        A[col] = A[pivotRow];
        A[pivotRow] = tmp;
      }
      const pivot = A[col][col];
      for (let j = col; j < 2 * n; j++) A[col][j] /= pivot;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = A[r][col];
        if (factor === 0) continue;
        for (let j = col; j < 2 * n; j++) {
          A[r][j] -= factor * A[col][j];
        }
      }
    }
    return A.map((row) => row.slice(n));
  }

  /**
   * Compute multi-scale continuous EWMAC trend (Man AHL / Carver style):
   * EWMAC(8,32), EWMAC(16,64), EWMAC(32,128) normalized by daily price volatility, mapped via tanh().
   */
  function computeEwmacTrend(prices, Engine) {
    const n = prices.length;
    const e8 = ewma(prices, 8);
    const e16 = ewma(prices, 16);
    const e32 = ewma(prices, 32);
    const e64 = ewma(prices, 64);
    const e128 = ewma(prices, 128);
    const vol20Ann = Engine.realizedVol(prices, 20);

    const trend = new Array(n).fill(null);
    const sqrt252 = Math.sqrt(252);

    for (let i = 64; i < n; i++) {
      if (!isNum(prices[i]) || !isNum(vol20Ann[i]) || vol20Ann[i] <= 0) continue;
      const dailySigma = prices[i] * (vol20Ann[i] / 100) / sqrt252;
      if (dailySigma <= 1e-9) continue;

      const f1 = (e8[i] - e32[i]) / (dailySigma * 3.2);
      const f2 = (e16[i] - e64[i]) / (dailySigma * 4.5);
      const f3 = i >= 128 ? (e32[i] - e128[i]) / (dailySigma * 6.4) : f2;

      trend[i] = clamp(0.25 * Math.tanh(f1) + 0.40 * Math.tanh(f2) + 0.35 * Math.tanh(f3), -1, 1);
    }
    return trend;
  }

  /**
   * Compute regional systemic cross-sector risk from the 11 GICS sectors:
   *   1. Average pairwise 20-day correlation across all N*(N-1)/2 sector pairs
   *   2. Kritzman & Li Mahalanobis Financial Turbulence: (1/N) * (r_t - mu)' Sigma^{-1} (r_t - mu)
   *      strictly causal using trailing 252-day shrinkage-regularized covariance matrix [t-252 .. t-1].
   */
  function computeRegionalSystemicRisk(region, dataset, Config) {
    const dates = dataset.dates || [];
    const n = dates.length;
    const sectorIds = Config.UNIVERSE
      .filter((a) => a.region === region && a.kind === 'sector' && dataset.prices && dataset.prices[a.id])
      .map((a) => a.id);

    const k = sectorIds.length;
    const avgCorr = new Array(n).fill(null);
    const mahalanobis = new Array(n).fill(null);
    const mahalanobis5d = new Array(n).fill(null);

    if (k < 4) {
      return { sectorCount: k, avgCorr, mahalanobis, mahalanobis5d };
    }

    const rets = sectorIds.map((id) => {
      const p = dataset.prices[id];
      const r = new Array(n).fill(0);
      for (let i = 1; i < n; i++) {
        if (isNum(p[i]) && isNum(p[i - 1]) && p[i] > 0 && p[i - 1] > 0) {
          r[i] = Math.log(p[i] / p[i - 1]);
        }
      }
      return r;
    });

    // 1. Trailing 20-day Average Pairwise Correlation
    const corrWin = 20;
    for (let i = corrWin; i < n; i++) {
      const means = new Array(k).fill(0);
      const stds = new Array(k).fill(0);
      for (let s = 0; s < k; s++) {
        let sum = 0;
        for (let t = i - corrWin + 1; t <= i; t++) sum += rets[s][t];
        means[s] = sum / corrWin;
        let sq = 0;
        for (let t = i - corrWin + 1; t <= i; t++) {
          const d = rets[s][t] - means[s];
          sq += d * d;
        }
        stds[s] = Math.sqrt(sq / corrWin);
      }

      let corrSum = 0;
      let pairs = 0;
      for (let a = 0; a < k; a++) {
        if (stds[a] < 1e-9) continue;
        for (let b = a + 1; b < k; b++) {
          if (stds[b] < 1e-9) continue;
          let cov = 0;
          for (let t = i - corrWin + 1; t <= i; t++) {
            cov += (rets[a][t] - means[a]) * (rets[b][t] - means[b]);
          }
          corrSum += (cov / corrWin) / (stds[a] * stds[b]);
          pairs++;
        }
      }
      if (pairs > 0) avgCorr[i] = corrSum / pairs;
    }

    // 2. Mahalanobis Financial Turbulence (trailing 252d cov, strictly causal [i-252..i-1], refreshed every 5 days)
    const covWin = 252;
    let cachedMean = null;
    let cachedInvCov = null;

    for (let i = covWin + 1; i < n; i++) {
      if (!cachedInvCov || (i - covWin) % 5 === 0) {
        const mu = new Array(k).fill(0);
        for (let s = 0; s < k; s++) {
          let sum = 0;
          for (let t = i - covWin; t < i; t++) sum += rets[s][t];
          mu[s] = sum / covWin;
        }
        const cov = Array.from({ length: k }, () => new Array(k).fill(0));
        let trace = 0;
        for (let a = 0; a < k; a++) {
          for (let b = a; b < k; b++) {
            let s = 0;
            for (let t = i - covWin; t < i; t++) {
              s += (rets[a][t] - mu[a]) * (rets[b][t] - mu[b]);
            }
            const c = s / (covWin - 1);
            cov[a][b] = c;
            cov[b][a] = c;
          }
          trace += cov[a][a];
        }
        const avgVar = trace / k;
        const shrink = 0.20;
        for (let a = 0; a < k; a++) {
          for (let b = 0; b < k; b++) {
            cov[a][b] = (1 - shrink) * cov[a][b] + (a === b ? shrink * avgVar + 1e-8 : 0);
          }
        }
        const inv = invertMatrix(cov);
        if (inv) {
          cachedMean = mu;
          cachedInvCov = inv;
        }
      }

      if (cachedInvCov && cachedMean) {
        const diff = new Array(k);
        for (let s = 0; s < k; s++) diff[s] = rets[s][i] - cachedMean[s];
        let quad = 0;
        for (let a = 0; a < k; a++) {
          let rowDot = 0;
          for (let b = 0; b < k; b++) rowDot += cachedInvCov[a][b] * diff[b];
          quad += diff[a] * rowDot;
        }
        mahalanobis[i] = Math.max(0, quad / k);
      }
    }

    for (let i = covWin + 5; i < n; i++) {
      let sum = 0;
      let cnt = 0;
      for (let j = i - 4; j <= i; j++) {
        if (isNum(mahalanobis[j])) {
          sum += mahalanobis[j];
          cnt++;
        }
      }
      if (cnt > 0) mahalanobis5d[i] = sum / cnt;
    }

    return { sectorCount: k, avgCorr, mahalanobis, mahalanobis5d };
  }

  /**
   * Compute the V3 Macro-Credit-Vol-Turbulence Institutional Engine.
   * Identical transparent rules across US & Europe (zero per-index tuning, strictly causal).
   *
   * Exposure decomposition (Long-Only [15% .. 100%]):
   *   Base = 100%
   *   - Rate Shock Penalty   : 20d 10Y Yield jump > +20 bps -> linear haircut up to -65% at +55 bps
   *   - Credit Stress Penalty: HY OAS > MM20 + 10 bps       -> linear haircut up to -45% at +50 bps
   *   - Turbulence Penalty   : Mahalanobis 5d (11 GICS) > 2.2 -> linear haircut up to -35% at 4.7
   *   + Capitulation Boost   : Vol curve inverted (>1.02) OR Breadth50 < 28% (if Rate Shock < +40 bps) -> +35%
   *   Rebalanced in clean 10% increments (deadband) to control turnover.
   */
  function computeV3(seriesResult, dataset, Config, Engine, Backtest, options) {
    const opts = options || {};
    const txCostBps = opts.txCostBps != null ? opts.txCostBps : 5;
    const costRate = txCostBps / 10000;
    const startDate = opts.startDate || '2022-01-01';

    const { asset, dates, prices } = seriesResult;
    const n = dates.length;
    const isUS = asset.region === 'US';

    const ewmac = computeEwmacTrend(prices, Engine);
    const vol20 = Engine.realizedVol(prices, 20);
    const systemic = opts.systemicCache && opts.systemicCache[asset.region]
      ? opts.systemicCache[asset.region]
      : computeRegionalSystemicRisk(asset.region, dataset, Config);

    const impVol = (dataset.macro && asset.volKey && dataset.macro[asset.volKey]) || null;
    const vix3m = isUS && dataset.macro ? dataset.macro.VIX3M : null;
    const impVolSlow = impVol ? ewma(impVol, 60) : null;

    const hy = (dataset.macro && asset.creditKey && dataset.macro[asset.creditKey]) || null;
    const hyMa20 = hy ? Engine.sma(hy, 20) : new Array(n).fill(null);
    const rates = dataset.macro ? (isUS ? dataset.macro.US10Y : dataset.macro.DE10Y) : null;

    const breadthObj = dataset.breadth && (dataset.breadth[asset.id] || dataset.breadth[isUS ? 'SPX' : 'SXXP']);
    const b50 = breadthObj && breadthObj.gt50 ? breadthObj.gt50 : null;

    const volSlope = new Array(n).fill(null);
    const vrp = new Array(n).fill(null);
    const rateChg20Arr = new Array(n).fill(null);
    const hySpreadArr = new Array(n).fill(null);
    const stressIndex = new Array(n).fill(null); // 0..100 transparent macro-systemic stress meter

    const expLO = new Array(n).fill(null);
    const expOV = new Array(n).fill(null);
    const breakdown = new Array(n).fill(null);

    let prevLO = 1.0;
    let prevOV = 1.0;

    for (let i = 20; i < n; i++) {
      if (isUS && impVol && vix3m && isNum(impVol[i]) && isNum(vix3m[i]) && vix3m[i] > 0) {
        volSlope[i] = impVol[i] / vix3m[i];
      } else if (impVol && impVolSlow && isNum(impVol[i]) && isNum(impVolSlow[i]) && impVolSlow[i] > 0) {
        volSlope[i] = impVol[i] / impVolSlow[i];
      }
      if (impVol && isNum(impVol[i]) && isNum(vol20[i])) {
        vrp[i] = impVol[i] - vol20[i];
      }

      const rChg = rates && isNum(rates[i]) && isNum(rates[i - 20]) ? rates[i] - rates[i - 20] : 0;
      const hSpr = hy && isNum(hy[i]) && isNum(hyMa20[i]) ? hy[i] - hyMa20[i] : 0;
      const turb = isNum(systemic.mahalanobis5d[i]) ? systemic.mahalanobis5d[i] : 1.0;
      const corr = isNum(systemic.avgCorr[i]) ? systemic.avgCorr[i] : 0.5;
      const slope = isNum(volSlope[i]) ? volSlope[i] : 0.92;
      const br50 = b50 && isNum(b50[i]) ? b50[i] : 50;

      rateChg20Arr[i] = rChg;
      hySpreadArr[i] = hSpr;

      const ratePen = rChg > 0.20 ? Math.min(0.65, ((rChg - 0.20) / 0.35) * 0.65) : 0;
      const creditPen = hSpr > 0.10 ? Math.min(0.45, ((hSpr - 0.10) / 0.40) * 0.45) : 0;
      const turbPen = turb > 2.2 ? Math.min(0.35, ((turb - 2.2) / 2.5) * 0.35) : 0;
      const capBoost = (rChg < 0.40) && (slope > 1.02 || br50 < 28) ? 0.35 : 0;

      stressIndex[i] = clamp((ratePen + creditPen + turbPen) * 100, 0, 100);

      const rawLO = clamp(1.0 - ratePen - creditPen - turbPen + capBoost, 0.15, 1.0);
      const targetLO = Math.abs(rawLO - prevLO) >= 0.10 || rawLO === 1.0
        ? Math.round(rawLO * 10) / 10
        : prevLO;

      let rawOV = targetLO;
      if (rChg > 0.35 && hSpr > 0.15 && capBoost === 0) {
        rawOV = -0.30;
      } else if (capBoost > 0 && hSpr <= 0.15) {
        rawOV = 1.20;
      } else if (ratePen === 0 && creditPen === 0 && turbPen === 0 && corr < 0.60) {
        rawOV = 1.10;
      }
      const targetOV = Math.abs(rawOV - prevOV) >= 0.10
        ? Math.round(rawOV * 10) / 10
        : prevOV;

      prevLO = targetLO;
      prevOV = targetOV;
      expLO[i] = targetLO * 100;
      expOV[i] = targetOV * 100;
      breakdown[i] = {
        ratePen: ratePen * 100,
        creditPen: creditPen * 100,
        turbPen: turbPen * 100,
        capBoost: capBoost * 100,
      };
    }

    // Strictly causal backtest from startDate (default 2022-01-01)
    let startIdx = -1;
    for (let i = 20; i < n; i++) {
      if (dates[i] >= startDate && isNum(expLO[i]) && isNum(prices[i])) {
        startIdx = i;
        break;
      }
    }
    if (startIdx < 0) startIdx = 20;

    const btDates = [];
    const curveBH = [];
    const curveLO = [];
    const curveOV = [];
    const auditRows = [];
    const yearly = {};
    let turnoverLO = 0;
    let turnoverOV = 0;

    if (startIdx >= 0 && startIdx < n - 1) {
      let bh = 100;
      let lo = 100;
      let ov = 100;
      let lastAppliedLO = expLO[startIdx] / 100;
      let lastAppliedOV = expOV[startIdx] / 100;

      btDates.push(dates[startIdx]);
      curveBH.push(bh);
      curveLO.push(lo);
      curveOV.push(ov);

      const y0 = dates[startIdx].slice(0, 4);
      yearly[y0] = { bhS: bh, bhE: bh, loS: lo, loE: lo, ovS: ov, ovE: ov };

      for (let i = startIdx + 1; i < n; i++) {
        // Strictly causal: exposure decided at close of i-1 applied to return (i-1 -> i)
        const wLO = expLO[i - 1] / 100;
        const wOV = expOV[i - 1] / 100;
        const dLO = Math.abs(wLO - lastAppliedLO);
        const dOV = Math.abs(wOV - lastAppliedOV);
        turnoverLO += dLO;
        turnoverOV += dOV;
        lastAppliedLO = wLO;
        lastAppliedOV = wOV;

        const r = isNum(prices[i]) && isNum(prices[i - 1]) && prices[i - 1] > 0
          ? prices[i] / prices[i - 1] - 1
          : 0;

        const prevBh = bh;
        const prevLoEq = lo;
        const prevOvEq = ov;
        bh *= 1 + r;
        lo *= 1 + wLO * r - dLO * costRate;
        ov *= 1 + wOV * r - dOV * costRate;

        btDates.push(dates[i]);
        curveBH.push(bh);
        curveLO.push(lo);
        curveOV.push(ov);

        const yr = dates[i].slice(0, 4);
        if (!yearly[yr]) {
          yearly[yr] = { bhS: prevBh, bhE: bh, loS: prevLoEq, loE: lo, ovS: prevOvEq, ovE: ov };
        } else {
          yearly[yr].bhE = bh;
          yearly[yr].loE = lo;
          yearly[yr].ovE = ov;
        }

        const bd = breakdown[i - 1] || { ratePen: 0, creditPen: 0, turbPen: 0, capBoost: 0 };
        auditRows.push({
          date: dates[i],
          price: prices[i],
          rateChg20Bps: rateChg20Arr[i - 1] != null ? rateChg20Arr[i - 1] * 100 : null,
          hySpreadBps: hySpreadArr[i - 1] != null ? hySpreadArr[i - 1] * 100 : null,
          volSlope: volSlope[i - 1],
          vrp: vrp[i - 1],
          avgCorr: systemic.avgCorr[i - 1],
          turbulence: systemic.mahalanobis5d[i - 1],
          ewmac: ewmac[i - 1],
          ratePen: bd.ratePen,
          creditPen: bd.creditPen,
          turbPen: bd.turbPen,
          capBoost: bd.capBoost,
          expLOApplied: wLO * 100,
          expOVApplied: wOV * 100,
          dailyRetPct: r * 100,
          base100BH: bh,
          base100LO: lo,
          base100OV: ov,
        });
      }
    }

    const yearlyReturns = Object.keys(yearly).sort().map((yr) => {
      const y = yearly[yr];
      return {
        year: yr,
        bh: (y.bhE / y.bhS - 1) * 100,
        lo: (y.loE / y.loS - 1) * 100,
        ov: (y.ovE / y.ovS - 1) * 100,
      };
    });

    const lastIdx = n - 1;
    const yearsSpan = Math.max(0.5, btDates.length / 252);
    const latest = {
      date: dates[lastIdx],
      price: prices[lastIdx],
      ewmac: ewmac[lastIdx],
      vol20: vol20[lastIdx],
      volSlope: volSlope[lastIdx],
      vrp: vrp[lastIdx],
      avgCorr: systemic.avgCorr[lastIdx],
      turbulence: systemic.mahalanobis5d[lastIdx],
      rateChg20Bps: rateChg20Arr[lastIdx] != null ? rateChg20Arr[lastIdx] * 100 : null,
      hySpreadBps: hySpreadArr[lastIdx] != null ? hySpreadArr[lastIdx] * 100 : null,
      stressIndex: stressIndex[lastIdx],
      breakdown: breakdown[lastIdx] || { ratePen: 0, creditPen: 0, turbPen: 0, capBoost: 0 },
      expLO: expLO[lastIdx],
      expOV: expOV[lastIdx],
    };

    return {
      asset,
      dates,
      ewmac,
      volSlope,
      vrp,
      avgCorr: systemic.avgCorr,
      turbulence: systemic.mahalanobis5d,
      stressIndex,
      expLO,
      expOV,
      latest,
      backtest: {
        startDate: btDates[0] || startDate,
        endDate: btDates[btDates.length - 1] || dates[lastIdx],
        txCostBps,
        dates: btDates,
        curves: { buyHold: curveBH, v3LO: curveLO, v3OV: curveOV },
        stats: {
          buyHold: Backtest.computeCurveStats(curveBH),
          v3LO: Object.assign(Backtest.computeCurveStats(curveLO), { annualTurnover: turnoverLO / yearsSpan }),
          v3OV: Object.assign(Backtest.computeCurveStats(curveOV), { annualTurnover: turnoverOV / yearsSpan }),
        },
        yearlyReturns,
        auditRows,
      },
    };
  }

  const MTSQuantV3 = {
    ewma,
    invertMatrix,
    computeEwmacTrend,
    computeRegionalSystemicRisk,
    computeV3,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSQuantV3;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.QuantV3 = MTSQuantV3;
  }
})(typeof window !== 'undefined' ? window : globalThis);
