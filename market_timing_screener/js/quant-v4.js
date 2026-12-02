/* global window, module */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  const DEFAULT_V4_OPTIONS = {
    startDate: '2022-01-01',
    horizon: 5,
    rebalanceMode: 'tranche',
    txCostBps: 5,
  };

  const FEATURE_DEFS = [
    {
      key: 'rateChg20d',
      labelFr: 'Choc Taux 10A (20j)',
      shortFr: 'Taux 20j',
      formulaFr: 'Y10(t) − Y10(t−20)',
      sourceRegion: 'regional',
    },
    {
      key: 'hyVsMa20',
      labelFr: 'Tension Crédit HY vs MM20',
      shortFr: 'Crédit HY',
      formulaFr: 'HY_OAS(t) − MM20(HY_OAS)(t)',
      sourceRegion: 'regional',
    },
    {
      key: 'ivSlope',
      labelFr: 'Pente Volatilité Implicite',
      shortFr: 'Pente Vol',
      formulaFr: 'ln(VIX / VIX3M) [US] · ln(V2X / EWMA60(V2X)) [EU]',
      sourceRegion: 'regional',
    },
    {
      key: 'breadthThrust',
      labelFr: 'Impulsion Breadth (>MM20 − >MM50)',
      shortFr: 'Imp. Breadth',
      formulaFr: 'Breadth20(t) − Breadth50(t)',
      sourceRegion: 'regional',
    },
    {
      key: 'breadth50',
      labelFr: 'Positionnement Breadth (>MM50)',
      shortFr: 'Breadth 50',
      formulaFr: 'Breadth50(t)',
      sourceRegion: 'regional',
    },
    {
      key: 'ret5dZ',
      labelFr: 'Élongation CT 5j (r5j / σ5j)',
      shortFr: 'Élong. 5j',
      formulaFr: '(P(t) / P(t−5) − 1) / σ_5j(t)',
      sourceRegion: 'asset',
    },
  ];

  const STATUS_META_FR = {
    WARMUP: { labelFr: 'Chauffe', shortFr: 'Chauffe', cls: 'badge-neutral' },
    AVOID: { labelFr: 'Éviter / Cash 0 %', shortFr: 'Éviter (0 %)', cls: 'badge-avoid' },
    CAUTIOUS: { labelFr: 'Prudence (Entrée partielle)', shortFr: 'Prudence', cls: 'badge-cautious' },
    FAVORABLE: { labelFr: 'Fenêtre favorable', shortFr: 'Favorable', cls: 'badge-favorable' },
    PRIME_ENTRY: { labelFr: 'Fenêtre d\'entrée optimale', shortFr: 'Entrée Optimale', cls: 'badge-prime' },
  };

  function sma(arr, period) {
    const n = arr.length;
    const out = new Array(n).fill(null);
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      if (isNum(arr[i])) {
        sum += arr[i];
        cnt++;
      }
      if (i >= period && isNum(arr[i - period])) {
        sum -= arr[i - period];
        cnt--;
      }
      if (i >= period - 1 && cnt === period) {
        out[i] = sum / period;
      }
    }
    return out;
  }

  function ewma(arr, span) {
    const n = arr.length;
    const out = new Array(n).fill(null);
    const alpha = 2 / (span + 1);
    let prev = null;
    for (let i = 0; i < n; i++) {
      if (isNum(arr[i])) {
        prev = prev === null ? arr[i] : alpha * arr[i] + (1 - alpha) * prev;
      }
      out[i] = prev;
    }
    return out;
  }

  function computeRollingCorrPair(arrA, arrB, window) {
    const n = arrA.length;
    const out = new Array(n).fill(null);
    if (!arrA || !arrB) return out;
    const minObs = Math.min(20, Math.max(5, Math.floor(window / 3)));

    for (let t = 0; t < n; t++) {
      const start = Math.max(0, t - window + 1);
      let sA = 0;
      let sB = 0;
      let cnt = 0;
      for (let i = start; i <= t; i++) {
        const a = arrA[i];
        const b = arrB[i];
        if (isNum(a) && isNum(b)) {
          sA += a;
          sB += b;
          cnt++;
        }
      }
      if (cnt < minObs) continue;
      const mA = sA / cnt;
      const mB = sB / cnt;
      let cov = 0;
      let vA = 0;
      let vB = 0;
      for (let i = start; i <= t; i++) {
        const a = arrA[i];
        const b = arrB[i];
        if (isNum(a) && isNum(b)) {
          const dA = a - mA;
          const dB = b - mB;
          cov += dA * dB;
          vA += dA * dA;
          vB += dB * dB;
        }
      }
      const denom = Math.sqrt(vA * vB);
      out[t] = denom > 1e-15 ? clamp(cov / denom, -1, 1) : 0;
    }
    return out;
  }

  function buildDrawdownSeries(curve) {
    const n = curve.length;
    const dd = new Array(n).fill(0);
    let peak = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = isNum(curve[i]) ? curve[i] : peak;
      if (v > peak) peak = v;
      dd[i] = peak > 0 ? Math.min(0, (v / peak - 1) * 100) : 0;
    }
    return dd;
  }

  function buildYearlyReturns(dates, curvesMap) {
    const keys = Object.keys(curvesMap);
    const byYear = {};
    for (let i = 0; i < dates.length; i++) {
      const yr = String(dates[i]).slice(0, 4);
      if (!byYear[yr]) {
        byYear[yr] = { year: yr, start: {}, end: {} };
        const prevIdx = i > 0 ? i - 1 : 0;
        for (const k of keys) {
          byYear[yr].start[k] = curvesMap[k][prevIdx];
          byYear[yr].end[k] = curvesMap[k][i];
        }
      } else {
        for (const k of keys) {
          byYear[yr].end[k] = curvesMap[k][i];
        }
      }
    }
    return Object.keys(byYear)
      .sort()
      .map((yr) => {
        const row = { year: yr };
        for (const k of keys) {
          const s = byYear[yr].start[k];
          const e = byYear[yr].end[k];
          row[k] = isNum(s) && s > 0 && isNum(e) ? (e / s - 1) * 100 : null;
        }
        return row;
      });
  }

  /**
   * Build the 5 strictly regional features (isolated US vs EU) and their expanding Van der Waerden scores.
   */
  function buildRegionalFeatureCache(dataset, MathStats) {
    const dates = dataset.dates || [];
    const n = dates.length;
    const macro = dataset.macro || {};
    const breadth = dataset.breadth || {};

    function computeRegionMacro(region) {
      const isUS = region === 'US';
      const rates = isUS ? macro.US10Y : macro.DE10Y;
      const hy = isUS ? macro.US_HY_OAS : macro.EU_HY_OAS;
      const iv = isUS ? macro.VIX : macro.V2X;
      const iv3m = isUS ? macro.VIX3M : null;

      const rateChg20d = new Array(n).fill(null);
      if (Array.isArray(rates)) {
        for (let t = 20; t < n; t++) {
          if (isNum(rates[t]) && isNum(rates[t - 20])) {
            rateChg20d[t] = rates[t] - rates[t - 20];
          }
        }
      }

      const hyVsMa20 = new Array(n).fill(null);
      if (Array.isArray(hy)) {
        const hyMa = sma(hy, 20);
        for (let t = 0; t < n; t++) {
          if (isNum(hy[t]) && isNum(hyMa[t])) {
            hyVsMa20[t] = hy[t] - hyMa[t];
          }
        }
      }

      const ivSlope = new Array(n).fill(null);
      if (Array.isArray(iv)) {
        const ivSlow = ewma(iv, 60);
        for (let t = 0; t < n; t++) {
          if (isUS && Array.isArray(iv3m) && isNum(iv[t]) && isNum(iv3m[t]) && iv[t] > 0 && iv3m[t] > 0) {
            ivSlope[t] = Math.log(iv[t] / iv3m[t]);
          } else if (isNum(iv[t]) && isNum(ivSlow[t]) && iv[t] > 0 && ivSlow[t] > 0) {
            ivSlope[t] = Math.log(iv[t] / ivSlow[t]);
          }
        }
      }

      return {
        rateChg20d: { raw: rateChg20d, ns: MathStats.expandingNormalScores(rateChg20d, 30) },
        hyVsMa20: { raw: hyVsMa20, ns: MathStats.expandingNormalScores(hyVsMa20, 30) },
        ivSlope: { raw: ivSlope, ns: MathStats.expandingNormalScores(ivSlope, 30) },
      };
    }

    const macroByRegion = {
      US: computeRegionMacro('US'),
      EU: computeRegionMacro('EU'),
    };

    const breadthCache = {};
    function getBreadthFeatures(asset) {
      let bKey = null;
      if (breadth[asset.id]) bKey = asset.id;
      else if (asset.region === 'US' && breadth.SPX) bKey = 'SPX';
      else if (asset.region === 'EU' && breadth.SXXP) bKey = 'SXXP';
      else if (asset.region === 'EU' && breadth.SX5P) bKey = 'SX5P';

      if (!bKey) {
        const nulls = new Array(n).fill(null);
        const emptyNs = { z: nulls.slice(), rank: nulls.slice(), count: nulls.slice() };
        return {
          breadthThrust: { raw: nulls, ns: emptyNs },
          breadth50: { raw: nulls, ns: emptyNs },
        };
      }
      if (breadthCache[bKey]) return breadthCache[bKey];

      const entry = breadth[bKey];
      const gt20 = entry.gt20 || [];
      const gt50 = entry.gt50 || [];
      const breadthThrust = new Array(n).fill(null);
      const breadth50 = new Array(n).fill(null);
      for (let t = 0; t < n; t++) {
        if (isNum(gt50[t])) breadth50[t] = gt50[t];
        if (isNum(gt20[t]) && isNum(gt50[t])) breadthThrust[t] = gt20[t] - gt50[t];
      }
      breadthCache[bKey] = {
        breadthThrust: { raw: breadthThrust, ns: MathStats.expandingNormalScores(breadthThrust, 30) },
        breadth50: { raw: breadth50, ns: MathStats.expandingNormalScores(breadth50, 30) },
      };
      return breadthCache[bKey];
    }

    return { macroByRegion, getBreadthFeatures };
  }

  function applyExecutionSchedule(rawArr, horizon, mode, backtestStartIdx) {
    const n = rawArr.length;
    const out = new Array(n).fill(0);
    if (mode === 'weekly') {
      let held = 0;
      for (let t = 0; t < n; t++) {
        const w = isNum(rawArr[t]) ? rawArr[t] : 0;
        if (t < backtestStartIdx) {
          held = w;
        } else if ((t - backtestStartIdx) % horizon === 0) {
          held = w;
        }
        out[t] = held;
      }
      return out;
    }

    // Default: rolling H-day tranche average (exact 1/H per session)
    for (let t = 0; t < n; t++) {
      let sum = 0;
      const start = Math.max(0, t - horizon + 1);
      const denom = t >= horizon - 1 ? horizon : (t + 1);
      for (let j = start; j <= t; j++) {
        sum += isNum(rawArr[j]) ? rawArr[j] : 0;
      }
      out[t] = sum / denom;
    }
    return out;
  }

  /**
   * Compute full causal Zellner g=1 GLS-Ridge model for a single asset.
   */
  function computeAssetV4(asset, dataset, regionalCache, MathStats, opts, backtestStartIdx) {
    const dates = dataset.dates || [];
    const n = dates.length;
    const H = opts.horizon;
    const costRate = (opts.txCostBps || 0) / 10000;
    const prices = (dataset.prices && dataset.prices[asset.id]) || new Array(n).fill(null);
    const isFlagship = asset.kind === 'index';
    const isUS = asset.region === 'US';

    // Implied vol ONLY for flagship indices (isolated by region)
    const ivPctArr = isFlagship && dataset.macro && asset.volKey ? dataset.macro[asset.volKey] : null;
    const volH = MathStats.computeCausalVol(prices, ivPctArr, H, 20);
    const vol5 = H === 5 ? volH : MathStats.computeCausalVol(prices, null, 5, 20);

    // Feature 6: asset-specific 5-day return elongation r5d / sig5d
    const ret5dZRaw = new Array(n).fill(null);
    for (let t = 5; t < n; t++) {
      if (isNum(prices[t]) && isNum(prices[t - 5]) && prices[t - 5] > 0 && isNum(vol5.sigH[t]) && vol5.sigH[t] > 1e-9) {
        ret5dZRaw[t] = (prices[t] / prices[t - 5] - 1) / vol5.sigH[t];
      }
    }
    const ret5dZNs = MathStats.expandingNormalScores(ret5dZRaw, 30);

    const regMac = regionalCache.macroByRegion[asset.region];
    const regBr = regionalCache.getBreadthFeatures(asset);

    const rawFeatures = [
      regMac.rateChg20d.raw,
      regMac.hyVsMa20.raw,
      regMac.ivSlope.raw,
      regBr.breadthThrust.raw,
      regBr.breadth50.raw,
      ret5dZRaw,
    ];
    const normalScores = [
      regMac.rateChg20d.ns.z,
      regMac.hyVsMa20.ns.z,
      regMac.ivSlope.ns.z,
      regBr.breadthThrust.ns.z,
      regBr.breadth50.ns.z,
      ret5dZNs.z,
    ];
    const normalRanks = [
      regMac.rateChg20d.ns.rank,
      regMac.hyVsMa20.ns.rank,
      regMac.ivSlope.ns.rank,
      regBr.breadthThrust.ns.rank,
      regBr.breadth50.ns.rank,
      ret5dZNs.rank,
    ];
    const normalCounts = [
      regMac.rateChg20d.ns.count,
      regMac.hyVsMa20.ns.count,
      regMac.ivSlope.ns.count,
      regBr.breadthThrust.ns.count,
      regBr.breadth50.ns.count,
      ret5dZNs.count,
    ];

    // Ex-post forward returns (NEVER leaked into t; only used for embargoed training s <= t - H and ex-post reporting)
    const fwd5 = new Array(n).fill(null);
    const fwd10 = new Array(n).fill(null);
    for (let t = 0; t < n; t++) {
      if (t + 5 < n && isNum(prices[t]) && isNum(prices[t + 5]) && prices[t] > 0) {
        fwd5[t] = prices[t + 5] / prices[t] - 1;
      }
      if (t + 10 < n && isNum(prices[t]) && isNum(prices[t + 10]) && prices[t] > 0) {
        fwd10[t] = prices[t + 10] / prices[t] - 1;
      }
    }
    const fwdH = H === 5 ? fwd5 : fwd10;

    // Standardized H-day realized target y[s] = fwdH[s] / sigH[s]
    const yTarget = new Array(n).fill(null);
    for (let s = 0; s < n; s++) {
      if (isNum(fwdH[s]) && isNum(volH.sigH[s]) && volH.sigH[s] > 1e-9) {
        yTarget[s] = fwdH[s] / volH.sigH[s];
      }
    }

    // Feature-major arrays [7][n] for betas, [6][n] for contributions
    const betas = Array.from({ length: 7 }, () => new Array(n).fill(0));
    const contributions = Array.from({ length: 6 }, () => new Array(n).fill(0));
    const trainCount = new Array(n).fill(0);
    const irHat = new Array(n).fill(0);
    const muHat = new Array(n).fill(0);
    const baselineMu = new Array(n).fill(0);
    const probPos = new Array(n).fill(0.5);
    const baselineProb = new Array(n).fill(0.5);
    const status = new Array(n).fill('WARMUP');
    const wRaw = new Array(n).fill(0);

    // Incremental sufficient statistics for strict embargo s <= t - H
    const XTX = Array.from({ length: 7 }, () => new Float64Array(7));
    const XTy = new Float64Array(7);
    const A = Array.from({ length: 7 }, () => new Array(7).fill(0));
    const bVec = new Array(7).fill(0);
    const xRow = new Float64Array(7);
    let nTrain = 0;
    let sumFwdH = 0;
    let posFwdH = 0;

    for (let t = 0; t < n; t++) {
      // Strictly causal embargo: only add observation s = t - H once P(s + H) = P(t) is observed
      const s = t - H;
      if (s >= 0 && isNum(yTarget[s])) {
        xRow[0] = 1;
        for (let k = 0; k < 6; k++) {
          const zk = normalScores[k][s];
          xRow[k + 1] = isNum(zk) ? zk : 0;
        }
        const ys = yTarget[s];
        for (let i = 0; i < 7; i++) {
          const xi = xRow[i];
          XTy[i] += xi * ys;
          for (let j = i; j < 7; j++) {
            const v = xi * xRow[j];
            XTX[i][j] += v;
            if (j !== i) XTX[j][i] += v;
          }
        }
        nTrain++;
        sumFwdH += fwdH[s];
        if (fwdH[s] > 0) posFwdH++;
      }

      trainCount[t] = nTrain;
      const baseMu = nTrain > 0 ? sumFwdH / nTrain : 0;
      const basePr = nTrain > 0 ? posFwdH / nTrain : 0.5;
      baselineMu[t] = baseMu;
      baselineProb[t] = basePr;

      const sig = volH.sigH[t];
      const isWarmup = t < Math.min(25, backtestStartIdx) || (nTrain < 20 && t < backtestStartIdx);

      if (!isNum(sig) || sig <= 1e-9 || nTrain === 0) {
        // Flat zero-vol asset or no embargoed observations yet
        irHat[t] = 0;
        muHat[t] = 0;
        probPos[t] = 0.5;
        wRaw[t] = 0;
        status[t] = t < backtestStartIdx ? 'WARMUP' : 'AVOID';
        continue;
      }

      // Universal Zellner g-prior (g = 1 symmetric 50/50 prior/sample precision on slopes)
      // + minimal H-scaled diagonal prior precision guaranteeing strict SPD even with missing features
      A[0][0] = XTX[0][0] + H;
      bVec[0] = XTy[0];
      for (let k = 1; k < 7; k++) {
        A[0][k] = XTX[0][k];
        A[k][0] = XTX[k][0];
        bVec[k] = XTy[k];
        for (let j = 1; j < 7; j++) {
          A[k][j] = 2 * XTX[k][j] + (k === j ? H : 0);
        }
      }

      const sol = MathStats.choleskySolve(A, bVec) || [0, 0, 0, 0, 0, 0, 0];
      for (let k = 0; k < 7; k++) betas[k][t] = sol[k];

      let ir = sol[0];
      for (let k = 0; k < 6; k++) {
        const zk = normalScores[k][t];
        const ck = isNum(zk) ? sol[k + 1] * zk : 0;
        contributions[k][t] = ck;
        ir += ck;
      }

      const mu = ir * sig;
      const pPos = clamp(MathStats.normCdf(ir), 1e-12, 1 - 1e-12);

      irHat[t] = ir;
      muHat[t] = mu;
      probPos[t] = pPos;

      if (isWarmup) {
        wRaw[t] = 0;
        status[t] = 'WARMUP';
      } else if (mu <= 0) {
        wRaw[t] = 0;
        status[t] = 'AVOID';
      } else {
        // Exact Long-Only Half-Kelly (gamma = 2): w = clip(mu / (2 * sig^2), 0, 1)
        const w = clamp(mu / (2 * sig * sig), 0, 1);
        wRaw[t] = w;
        // Threshold-free status classification anchored ONLY to 0, causal baselineMu, and simplex saturation w=1
        const refMu = Math.max(0, baseMu);
        if (mu <= refMu) {
          status[t] = 'CAUTIOUS';
        } else if (w >= 1 - 1e-12) {
          status[t] = 'PRIME_ENTRY';
        } else {
          status[t] = 'FAVORABLE';
        }
      }
    }

    const wTranche = applyExecutionSchedule(wRaw, H, opts.rebalanceMode, backtestStartIdx);
    const deltaW5d = new Array(n).fill(0);
    for (let t = 5; t < n; t++) {
      deltaW5d[t] = wTranche[t] - wTranche[t - 5];
    }

    // Causal backtest starting at backtestStartIdx (wTranche[t - 1] applied to return t-1 -> t)
    const ratesArr = dataset.macro ? (isUS ? dataset.macro.US10Y : dataset.macro.DE10Y) : null;
    const btDates = [];
    const strategyCurve = [];
    const strategyCurveRf = [];
    const buyHoldCurve = [];
    const btExposures = [];
    const btCashRfDaily = [];

    let eqStrat = 100;
    let eqStratRf = 100;
    let eqBH = 100;
    let prevW = wTranche[backtestStartIdx] || 0;

    if (backtestStartIdx < n) {
      btDates.push(dates[backtestStartIdx]);
      strategyCurve.push(eqStrat);
      strategyCurveRf.push(eqStratRf);
      buyHoldCurve.push(eqBH);
      btExposures.push(prevW);
      btCashRfDaily.push(0);

      for (let t = backtestStartIdx + 1; t < n; t++) {
        const wApplied = wTranche[t - 1];
        const dw = Math.abs(wApplied - prevW);
        prevW = wApplied;

        const r = isNum(prices[t]) && isNum(prices[t - 1]) && prices[t - 1] > 0
          ? prices[t] / prices[t - 1] - 1
          : 0;
        const rfAnnPct = ratesArr && isNum(ratesArr[t - 1]) ? ratesArr[t - 1] : 0;
        const rfDaily = rfAnnPct / 100 / 252;

        eqBH *= 1 + r;
        eqStrat *= Math.max(1e-6, 1 + wApplied * r - dw * costRate);
        eqStratRf *= Math.max(1e-6, 1 + wApplied * r + (1 - wApplied) * rfDaily - dw * costRate);

        btDates.push(dates[t]);
        strategyCurve.push(eqStrat);
        strategyCurveRf.push(eqStratRf);
        buyHoldCurve.push(eqBH);
        btExposures.push(wApplied);
        btCashRfDaily.push(rfDaily);
      }
    }

    const drawdownStrat = buildDrawdownSeries(strategyCurve);
    const drawdownBH = buildDrawdownSeries(buyHoldCurve);
    const stats = MathStats.computeExtendedCurveStats(strategyCurve, btDates, btExposures);
    const statsRf = MathStats.computeExtendedCurveStats(strategyCurveRf, btDates, btExposures, btCashRfDaily);
    const bhStats = MathStats.computeExtendedCurveStats(buyHoldCurve, btDates);
    const yearlyReturns = buildYearlyReturns(btDates, {
      strategy: strategyCurve,
      strategyRf: strategyCurveRf,
      buyHold: buyHoldCurve,
    });

    // CT Regime Forward Return Study (+5d / +10d) over backtest dates [backtestStartIdx .. n-1]
    const regimesOrder = ['PRIME_ENTRY', 'FAVORABLE', 'CAUTIOUS', 'AVOID'];
    const buckets = {};
    for (const st of regimesOrder) {
      buckets[st] = { status: st, labelFr: STATUS_META_FR[st].labelFr, count: 0, f5: [], f10: [] };
    }
    for (let t = backtestStartIdx; t < n; t++) {
      const st = buckets[status[t]] ? status[t] : 'AVOID';
      buckets[st].count++;
      if (isNum(fwd5[t])) buckets[st].f5.push(fwd5[t] * 100);
      if (isNum(fwd10[t])) buckets[st].f10.push(fwd10[t] * 100);
    }
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const med = (a) => {
      if (!a.length) return null;
      const s = a.slice().sort((x, y) => x - y);
      const m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
    };
    const hitPos = (a) => (a.length ? (a.filter((v) => v > 0).length / a.length) * 100 : null);

    const ctRegimeStudy = regimesOrder.map((st) => {
      const b = buckets[st];
      return {
        status: st,
        labelFr: b.labelFr,
        count: b.count,
        sharePct: btDates.length > 0 ? (b.count / btDates.length) * 100 : 0,
        mean5d: avg(b.f5),
        median5d: med(b.f5),
        hitRate5d: hitPos(b.f5),
        mean10d: avg(b.f10),
        median10d: med(b.f10),
        hitRate10d: hitPos(b.f10),
      };
    });

    // Signal transition journal (contiguous windows of status across backtest)
    const signalLog = [];
    for (let t = backtestStartIdx; t < n; t++) {
      if (t === backtestStartIdx || status[t] !== status[t - 1]) {
        signalLog.push({
          idx: t,
          date: dates[t],
          status: status[t],
          labelFr: (STATUS_META_FR[status[t]] || STATUS_META_FR.AVOID).labelFr,
          price: prices[t],
          muHatPct: muHat[t] * 100,
          probPosPct: probPos[t] * 100,
          wRawPct: wRaw[t] * 100,
          wTranchePct: wTranche[t] * 100,
          fwd5Pct: isNum(fwd5[t]) ? fwd5[t] * 100 : null,
          fwd10Pct: isNum(fwd10[t]) ? fwd10[t] * 100 : null,
        });
      }
    }

    function getFormulaAuditAt(idx) {
      const i = clamp(Math.floor(idx), 0, n - 1);
      const b0 = betas[0][i];
      const features = FEATURE_DEFS.map((def, k) => {
        const raw = rawFeatures[k][i];
        const z = normalScores[k][i];
        const r = normalRanks[k][i];
        const cnt = normalCounts[k][i];
        const beta = betas[k + 1][i];
        const contrib = contributions[k][i];
        return {
          key: def.key,
          labelFr: def.labelFr,
          shortFr: def.shortFr,
          formulaFr: def.formulaFr,
          raw,
          rank: r,
          count: cnt,
          z,
          beta,
          contrib,
          contribBps: isNum(volH.sigH[i]) ? contrib * volH.sigH[i] * 10000 : 0,
        };
      });
      const sumContrib = features.reduce((acc, f) => acc + f.contrib, 0);
      const irRecomputed = b0 + sumContrib;
      const sumCheckDiff = irRecomputed - irHat[i];
      const sig = volH.sigH[i];
      const rawKelly = isNum(sig) && sig > 1e-9 ? muHat[i] / (2 * sig * sig) : 0;

      return {
        idx: i,
        date: dates[i],
        assetId: asset.id,
        assetName: asset.name,
        ticker: asset.ticker,
        region: asset.region,
        horizon: H,
        price: prices[i],
        trainCount: trainCount[i],
        embargoEndDate: i - H >= 0 ? dates[i - H] : null,
        beta0: b0,
        beta0Bps: isNum(sig) ? b0 * sig * 10000 : 0,
        features,
        irHat: irHat[i],
        irRecomputed,
        sumCheckDiff,
        rvAnn: volH.rvAnn[i],
        downAnn: volH.downAnn[i],
        ivAnn: volH.ivAnn[i],
        sigH: sig,
        muHat: muHat[i],
        baselineMu: baselineMu[i],
        probPos: probPos[i],
        baselineProb: baselineProb[i],
        rawKelly,
        wRaw: wRaw[i],
        wTranche: wTranche[i],
        status: status[i],
        statusLabelFr: (STATUS_META_FR[status[i]] || STATUS_META_FR.WARMUP).labelFr,
        exPost: {
          fwd5: fwd5[i],
          fwd10: fwd10[i],
        },
      };
    }

    return {
      id: asset.id,
      name: asset.name,
      shortName: asset.shortName || asset.name,
      ticker: asset.ticker,
      region: asset.region,
      isFlagship,
      sectorCode: asset.gicsKey || null,
      prices,
      rawFeatures,
      normalScores,
      betas,
      contributions,
      trainCount,
      rvAnn: volH.rvAnn,
      downAnn: volH.downAnn,
      ivAnn: volH.ivAnn,
      sigH: volH.sigH,
      irHat,
      muHat,
      baselineMu,
      probPos,
      baselineProb,
      status,
      wRaw,
      wTranche,
      deltaW5d,
      fwd5,
      fwd10,
      backtest: {
        dates: btDates,
        strategyCurve,
        strategyCurveRf,
        buyHoldCurve,
        drawdownStrat,
        drawdownBH,
        stats,
        statsRf,
        bhStats,
        yearlyReturns,
        ctRegimeStudy,
        signalLog,
      },
      getFormulaAuditAt,
    };
  }

  /**
   * Compute full V4 engine across all 25 assets, 2-Zone Half-Kelly QP, and 22-Sector Anti-Cluster IA portfolio.
   */
  function computeAllV4(dataset, Config, MathStats, userOptions) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const opts = {
      startDate: (userOptions && userOptions.startDate) || DEFAULT_V4_OPTIONS.startDate,
      horizon: userOptions && userOptions.horizon === 10 ? 10 : 5,
      rebalanceMode: userOptions && userOptions.rebalanceMode === 'weekly' ? 'weekly' : 'tranche',
      txCostBps: userOptions && isNum(userOptions.txCostBps) ? Math.max(0, userOptions.txCostBps) : DEFAULT_V4_OPTIONS.txCostBps,
    };

    const dates = dataset.dates || [];
    const n = dates.length;
    const H = opts.horizon;
    const costRate = opts.txCostBps / 10000;

    let backtestStartIdx = dates.findIndex((d) => d >= opts.startDate);
    if (backtestStartIdx < 0) backtestStartIdx = Math.min(Math.max(0, n - 1), 60);
    const lastValidIdx = Math.max(0, n - 1);

    // 1. Regional isolated feature caches & individual asset models (all 25 universe assets)
    const regionalCache = buildRegionalFeatureCache(dataset, MathStats);
    const assets = {};
    let presentPriceAssets = 0;

    for (const assetMeta of Config.UNIVERSE) {
      const hasPrices = Boolean(
        dataset.prices && Array.isArray(dataset.prices[assetMeta.id]) && dataset.prices[assetMeta.id].some(isNum)
      );
      if (hasPrices) presentPriceAssets++;
      assets[assetMeta.id] = computeAssetV4(assetMeta, dataset, regionalCache, MathStats, opts, backtestStartIdx);
    }

    // 2. Exact 2-Zone Half-Kelly Allocation (US = SPX, EU = SXXP) using synchronous 5-day returns over 126d
    const r5ById = {};
    for (const id of Object.keys(assets)) {
      const pr = assets[id].prices;
      const r5 = new Array(n).fill(null);
      for (let t = 5; t < n; t++) {
        if (isNum(pr[t]) && isNum(pr[t - 5]) && pr[t - 5] > 0) {
          r5[t] = pr[t] / pr[t - 5] - 1;
        }
      }
      r5ById[id] = r5;
    }

    const spxHasPrices = Boolean(dataset.prices && dataset.prices.SPX && dataset.prices.SPX.some(isNum));
    const sxxpHasPrices = Boolean(dataset.prices && dataset.prices.SXXP && dataset.prices.SXXP.some(isNum));

    const corr5dUsEuRaw = spxHasPrices && sxxpHasPrices
      ? computeRollingCorrPair(r5ById.SPX, r5ById.SXXP, 126)
      : new Array(n).fill(0);
    const corr5dUsEu = corr5dUsEuRaw.map((v) => (isNum(v) ? v : 0));

    const wUSRaw = new Array(n).fill(0);
    const wEURaw = new Array(n).fill(0);
    const cashRaw = new Array(n).fill(1);

    for (let t = 0; t < n; t++) {
      const spx = assets.SPX;
      const sxxp = assets.SXXP;
      const muUS = spxHasPrices && spx.status[t] !== 'WARMUP' ? spx.muHat[t] : 0;
      const muEU = sxxpHasPrices && sxxp.status[t] !== 'WARMUP' ? sxxp.muHat[t] : 0;
      const sigUS = spxHasPrices && isNum(spx.sigH[t]) ? spx.sigH[t] : 0;
      const sigEU = sxxpHasPrices && isNum(sxxp.sigH[t]) ? sxxp.sigH[t] : 0;
      const s11 = sigUS * sigUS;
      const s22 = sigEU * sigEU;
      const rho = corr5dUsEu[t];
      const s12 = rho * sigUS * sigEU;

      if (muUS <= 0 && muEU <= 0) {
        wUSRaw[t] = 0;
        wEURaw[t] = 0;
        cashRaw[t] = 1;
      } else if (muUS <= 0) {
        wUSRaw[t] = 0;
        wEURaw[t] = s22 > 1e-18 ? clamp(muEU / (2 * s22), 0, 1) : 0;
        cashRaw[t] = Math.max(0, 1 - wEURaw[t]);
      } else if (muEU <= 0) {
        wUSRaw[t] = s11 > 1e-18 ? clamp(muUS / (2 * s11), 0, 1) : 0;
        wEURaw[t] = 0;
        cashRaw[t] = Math.max(0, 1 - wUSRaw[t]);
      } else {
        const qp = MathStats.solveTwoZoneHalfKellyQP(muUS, muEU, s11, s22, s12);
        wUSRaw[t] = qp.w1;
        wEURaw[t] = qp.w2;
        cashRaw[t] = Math.max(0, 1 - qp.w1 - qp.w2);
      }
    }

    const wUSTranche = applyExecutionSchedule(wUSRaw, H, opts.rebalanceMode, backtestStartIdx);
    const wEUTranche = applyExecutionSchedule(wEURaw, H, opts.rebalanceMode, backtestStartIdx);
    const cashTranche = new Array(n).fill(1);
    for (let t = 0; t < n; t++) {
      const tot = wUSTranche[t] + wEUTranche[t];
      if (tot > 1) {
        wUSTranche[t] /= tot;
        wEUTranche[t] /= tot;
      }
      cashTranche[t] = Math.max(0, 1 - wUSTranche[t] - wEUTranche[t]);
    }

    // 2-Zone Backtest (0% & +Rf vs 50/50 SPX/SXXP)
    const zBtDates = [];
    const zCurve = [];
    const zCurveRf = [];
    const zBench = [];
    const zExp = [];
    const zRfDaily = [];

    let eqZ = 100;
    let eqZRf = 100;
    let eqZBench = 100;
    let prevZUS = wUSTranche[backtestStartIdx] || 0;
    let prevZEU = wEUTranche[backtestStartIdx] || 0;

    if (backtestStartIdx < n) {
      zBtDates.push(dates[backtestStartIdx]);
      zCurve.push(eqZ);
      zCurveRf.push(eqZRf);
      zBench.push(eqZBench);
      zExp.push(prevZUS + prevZEU);
      zRfDaily.push(0);

      for (let t = backtestStartIdx + 1; t < n; t++) {
        const wU = wUSTranche[t - 1];
        const wE = wEUTranche[t - 1];
        const turn = Math.abs(wU - prevZUS) + Math.abs(wE - prevZEU);
        prevZUS = wU;
        prevZEU = wE;

        const rUS = spxHasPrices && isNum(assets.SPX.prices[t]) && isNum(assets.SPX.prices[t - 1]) && assets.SPX.prices[t - 1] > 0
          ? assets.SPX.prices[t] / assets.SPX.prices[t - 1] - 1
          : 0;
        const rEU = sxxpHasPrices && isNum(assets.SXXP.prices[t]) && isNum(assets.SXXP.prices[t - 1]) && assets.SXXP.prices[t - 1] > 0
          ? assets.SXXP.prices[t] / assets.SXXP.prices[t - 1] - 1
          : 0;
        const rB = spxHasPrices && sxxpHasPrices ? 0.5 * rUS + 0.5 * rEU : (spxHasPrices ? rUS : rEU);

        const rUs10 = dataset.macro && Array.isArray(dataset.macro.US10Y) && isNum(dataset.macro.US10Y[t - 1]) ? dataset.macro.US10Y[t - 1] : 0;
        const rEu10 = dataset.macro && Array.isArray(dataset.macro.DE10Y) && isNum(dataset.macro.DE10Y[t - 1]) ? dataset.macro.DE10Y[t - 1] : 0;
        const rfD = (0.5 * rUs10 + 0.5 * rEu10) / 100 / 252;

        const cashW = Math.max(0, 1 - wU - wE);
        eqZBench *= 1 + rB;
        eqZ *= Math.max(1e-6, 1 + wU * rUS + wE * rEU - turn * costRate);
        eqZRf *= Math.max(1e-6, 1 + wU * rUS + wE * rEU + cashW * rfD - turn * costRate);

        zBtDates.push(dates[t]);
        zCurve.push(eqZ);
        zCurveRf.push(eqZRf);
        zBench.push(eqZBench);
        zExp.push(wU + wE);
        zRfDaily.push(rfD);
      }
    }

    const zonesBacktest = {
      dates: zBtDates,
      strategyCurve: zCurve,
      strategyCurveRf: zCurveRf,
      bench5050: zBench,
      drawdownStrat: buildDrawdownSeries(zCurve),
      drawdownBench: buildDrawdownSeries(zBench),
      stats: MathStats.computeExtendedCurveStats(zCurve, zBtDates, zExp),
      statsRf: MathStats.computeExtendedCurveStats(zCurveRf, zBtDates, zExp, zRfDaily),
      benchStats: MathStats.computeExtendedCurveStats(zBench, zBtDates),
      yearlyReturns: buildYearlyReturns(zBtDates, { strategy: zCurve, strategyRf: zCurveRf, bench5050: zBench }),
    };

    // 3. Dynamic 0–22 GICS Anti-Cluster IA Portfolio (Ledoit-Wolf 22x22 + Spinu/Roncalli Risk-Budgeting)
    const sectorMetas = Config.UNIVERSE.filter((a) => a.kind === 'sector');
    const sectorIds = sectorMetas.map((s) => s.id);
    const nSec = sectorIds.length; // 22
    const sectorPresent = sectorIds.map((sid) => Boolean(dataset.prices && dataset.prices[sid] && dataset.prices[sid].some(isNum)));
    const usItIdx = sectorIds.indexOf('US_IT');

    // Precompute synchronous 5-day returns and market-relative 5-day returns (sector - regional index) for all 22 sectors
    const secR5 = sectorIds.map((sid) => r5ById[sid]);
    const secR5Rel = sectorIds.map((sid, idx) => {
      const mktR5 = sectorMetas[idx].region === 'US' ? r5ById.SPX : r5ById.SXXP;
      const out = new Array(n).fill(null);
      for (let t = 5; t < n; t++) {
        if (isNum(secR5[idx][t]) && isNum(mktR5[t])) {
          out[t] = secR5[idx][t] - mktR5[t];
        } else if (isNum(secR5[idx][t])) {
          out[t] = secR5[idx][t];
        }
      }
      return out;
    });

    // Causal 60-day synchronous 5-day correlation of every sector to US_IT
    const rollingCorrToUsIt = {};
    for (let i = 0; i < nSec; i++) {
      const sid = sectorIds[i];
      if (i === usItIdx) {
        rollingCorrToUsIt[sid] = new Array(n).fill(1);
      } else if (sectorPresent[i] && usItIdx >= 0 && sectorPresent[usItIdx]) {
        rollingCorrToUsIt[sid] = computeRollingCorrPair(secR5[usItIdx], secR5[i], 60).map((v) => (isNum(v) ? v : 0));
      } else {
        rollingCorrToUsIt[sid] = new Array(n).fill(0);
      }
    }

    const weightsRaw = Array.from({ length: n }, () => new Array(nSec).fill(0));
    const weightsStandalone = Array.from({ length: n }, () => new Array(nSec).fill(0));
    const weightsTranche = Array.from({ length: n }, () => new Array(nSec).fill(0));
    const totalEquityRaw = new Array(n).fill(0);
    const totalEquityTranche = new Array(n).fill(0);
    const pCashRaw = new Array(n).fill(1);
    const pCashTranche = new Array(n).fill(1);
    const activeCountRaw = new Array(n).fill(0);
    const activeCountTranche = new Array(n).fill(0);
    const lwDelta = new Array(n).fill(null);
    const drArr = new Array(n).fill(null);
    const nEffWeightsArr = new Array(n).fill(null);
    const nEffRCArr = new Array(n).fill(null);
    const pc1AbsorptionRaw = new Array(n).fill(null);
    const pc1AbsorptionRel = new Array(n).fill(null);
    const aiClusterWeightRaw = new Array(n).fill(0);
    const aiClusterWeightAdjusted = new Array(n).fill(0);
    const riskContribsAt = Array.from({ length: n }, () => new Array(nSec).fill(0));

    function buildReturnRows22(endIdx, win, useRelative) {
      const src = useRelative ? secR5Rel : secR5;
      const start = Math.max(5, endIdx - win + 1);
      const rows = [];
      for (let s = start; s <= endIdx; s++) {
        const row = new Array(nSec);
        for (let i = 0; i < nSec; i++) {
          const v = src[i][s];
          row[i] = isNum(v) ? v : 0;
        }
        rows.push(row);
      }
      return rows;
    }

    // Compute daily Ledoit-Wolf 22x22 + Spinu/Roncalli Anti-Cluster Risk-Budgeting for every backtest date
    // (Also compute for the H-1 pre-backtest dates so tranche average at backtestStartIdx is exact and causal)
    const portComputeStart = Math.max(0, backtestStartIdx - H);
    for (let t = portComputeStart; t < n; t++) {
      // Determine active US and EU sectors: present, non-flat, muHat > 0, and zone allocation > 0
      const activeUS = [];
      const activeEU = [];
      for (let i = 0; i < nSec; i++) {
        if (!sectorPresent[i]) continue;
        const a = assets[sectorIds[i]];
        if (a.status[t] === 'WARMUP' || a.muHat[t] <= 0 || a.wRaw[t] <= 0) continue;
        if (a.region === 'US' && wUSRaw[t] > 0) activeUS.push(i);
        else if (a.region === 'EU' && wEURaw[t] > 0) activeEU.push(i);
      }

      const activeAll = activeUS.concat(activeEU);
      const K = activeAll.length;
      activeCountRaw[t] = K;

      // 22x22 Ledoit-Wolf shrinkage covariance on 126d synchronous 5d returns (strictly causal [t-125..t])
      const rawRows126 = buildReturnRows22(t, 126, false);
      const lwRaw = MathStats.ledoitWolfShrinkageCov(rawRows126, 5);
      lwDelta[t] = lwRaw.delta;

      // PCA diagnostics on present sectors (raw 5d and market-relative 5d)
      const presentIdxs = [];
      for (let i = 0; i < nSec; i++) {
        if (sectorPresent[i] && lwRaw.sampleCov[i][i] > 1e-14) presentIdxs.push(i);
      }
      if (presentIdxs.length >= 2) {
        const subCorrRaw = presentIdxs.map((i) => presentIdxs.map((j) => lwRaw.corr[i][j]));
        const pcaR = MathStats.computePCADiagnostics(subCorrRaw);
        pc1AbsorptionRaw[t] = pcaR.pc1Absorption;

        // Direct Pearson correlation on 126d market-relative 5d returns (exact same corr as lwRel.corr, 3x faster)
        const mP = presentIdxs.length;
        const winStart = Math.max(5, t - 125);
        const Trel = t - winStart + 1;
        const subCorrRel = Array.from({ length: mP }, () => new Array(mP).fill(0));
        if (Trel >= 2) {
          const means = new Float64Array(mP);
          for (let a = 0; a < mP; a++) {
            const arr = secR5Rel[presentIdxs[a]];
            let s = 0;
            for (let u = winStart; u <= t; u++) s += isNum(arr[u]) ? arr[u] : 0;
            means[a] = s / Trel;
          }
          const stds = new Float64Array(mP);
          for (let a = 0; a < mP; a++) {
            const arr = secR5Rel[presentIdxs[a]];
            const ma = means[a];
            let sq = 0;
            for (let u = winStart; u <= t; u++) {
              const d = (isNum(arr[u]) ? arr[u] : 0) - ma;
              sq += d * d;
            }
            stds[a] = Math.sqrt(sq);
            subCorrRel[a][a] = 1;
          }
          for (let a = 0; a < mP; a++) {
            const arrA = secR5Rel[presentIdxs[a]];
            const ma = means[a];
            const sa = stds[a];
            for (let b = a + 1; b < mP; b++) {
              const denom = sa * stds[b];
              let rVal = 0;
              if (denom > 1e-15) {
                const arrB = secR5Rel[presentIdxs[b]];
                const mb = means[b];
                let cov = 0;
                for (let u = winStart; u <= t; u++) {
                  cov += ((isNum(arrA[u]) ? arrA[u] : 0) - ma) * ((isNum(arrB[u]) ? arrB[u] : 0) - mb);
                }
                rVal = clamp(cov / denom, -1, 1);
              }
              subCorrRel[a][b] = rVal;
              subCorrRel[b][a] = rVal;
            }
          }
        } else {
          for (let a = 0; a < mP; a++) subCorrRel[a][a] = 1;
        }
        const pcaRel = MathStats.computePCADiagnostics(subCorrRel);
        pc1AbsorptionRel[t] = pcaRel.pc1Absorption;
      } else {
        pc1AbsorptionRaw[t] = 1;
        pc1AbsorptionRel[t] = 1;
      }

      if (K === 0) {
        totalEquityRaw[t] = 0;
        pCashRaw[t] = 1;
        drArr[t] = null;
        nEffWeightsArr[t] = 0;
        nEffRCArr[t] = 0;
        continue;
      }

      // Step 1: Standalone conviction weights inside each zone capped by zone Half-Kelly budget
      const standW = weightsStandalone[t];
      let targetUS = 0;
      let targetEU = 0;

      if (activeUS.length > 0) {
        let sumC = 0;
        for (const i of activeUS) sumC += assets[sectorIds[i]].wRaw[t];
        targetUS = wUSRaw[t];
        for (const i of activeUS) {
          standW[i] = sumC > 0 ? targetUS * (assets[sectorIds[i]].wRaw[t] / sumC) : 0;
        }
      }
      if (activeEU.length > 0) {
        let sumC = 0;
        for (const i of activeEU) sumC += assets[sectorIds[i]].wRaw[t];
        targetEU = wEURaw[t];
        for (const i of activeEU) {
          standW[i] = sumC > 0 ? targetEU * (assets[sectorIds[i]].wRaw[t] / sumC) : 0;
        }
      }

      const totalBudget = targetUS + targetEU;
      if (totalBudget <= 1e-12) {
        activeCountRaw[t] = 0;
        totalEquityRaw[t] = 0;
        pCashRaw[t] = 1;
        continue;
      }

      // Step 2: Cross-region Anti-Cluster Risk-Budgeting (Spinu/Roncalli) on active K x K Ledoit-Wolf covariance
      const outW = weightsRaw[t];
      if (K === 1) {
        const only = activeAll[0];
        outW[only] = standW[only];
        riskContribsAt[t][only] = 1;
        totalEquityRaw[t] = outW[only];
        pCashRaw[t] = Math.max(0, 1 - totalEquityRaw[t]);
        drArr[t] = 1;
        nEffWeightsArr[t] = 1;
        nEffRCArr[t] = 1;
      } else {
        const subCov = activeAll.map((i) => activeAll.map((j) => lwRaw.cov[i][j]));
        const budgets = activeAll.map((i) => standW[i] / totalBudget);
        const rb = MathStats.solveRiskBudgeting(subCov, budgets, 40, 1e-7);

        for (let m = 0; m < K; m++) {
          outW[activeAll[m]] = totalBudget * rb.weights[m];
        }

        // Enforce strict zone caps (usSum <= wUSRaw, euSum <= wEURaw) without violating anti-cluster relative ratios
        let usSum = 0;
        let euSum = 0;
        for (const i of activeUS) usSum += outW[i];
        for (const i of activeEU) euSum += outW[i];

        if (usSum > wUSRaw[t] + 1e-12 && usSum > 0) {
          const sc = wUSRaw[t] / usSum;
          for (const i of activeUS) outW[i] *= sc;
        }
        if (euSum > wEURaw[t] + 1e-12 && euSum > 0) {
          const sc = wEURaw[t] / euSum;
          for (const i of activeEU) outW[i] *= sc;
        }

        let tot = 0;
        for (let i = 0; i < nSec; i++) tot += outW[i];
        if (tot > 1) {
          for (let i = 0; i < nSec; i++) outW[i] /= tot;
          tot = 1;
        }
        totalEquityRaw[t] = tot;
        pCashRaw[t] = Math.max(0, 1 - tot);

        // Keep standalone pre-Anti-Cluster weights at exact same total equity envelope for apples-to-apples comparison
        if (totalBudget > 1e-12 && Math.abs(tot - totalBudget) > 1e-12) {
          const standScale = tot / totalBudget;
          for (let i = 0; i < nSec; i++) standW[i] *= standScale;
        }

        const activeWVec = activeAll.map((i) => outW[i]);
        // Recompute exact relative risk contributions on final weights
        const Sw = new Array(K).fill(0);
        let pVar = 0;
        for (let a = 0; a < K; a++) {
          let acc = 0;
          for (let b = 0; b < K; b++) acc += subCov[a][b] * activeWVec[b];
          Sw[a] = acc;
          pVar += activeWVec[a] * acc;
        }
        const relRC = new Array(K).fill(0);
        for (let a = 0; a < K; a++) {
          relRC[a] = pVar > 1e-18 ? (activeWVec[a] * Sw[a]) / pVar : 1 / K;
          riskContribsAt[t][activeAll[a]] = relRC[a];
        }

        const pcaActive = MathStats.computePCADiagnostics(subCov, activeWVec, relRC);
        drArr[t] = pcaActive.diversificationRatio;
        nEffWeightsArr[t] = pcaActive.nEffWeights;
        nEffRCArr[t] = pcaActive.nEffRC;
      }

      // AI cluster weight tracking: sum of weights on sectors positively correlated to US_IT (corr60d > 0)
      let aiRawSum = 0;
      let aiAdjSum = 0;
      for (let i = 0; i < nSec; i++) {
        const cAi = rollingCorrToUsIt[sectorIds[i]][t];
        if (isNum(cAi) && cAi > 0) {
          aiRawSum += standW[i];
          aiAdjSum += outW[i];
        }
      }
      aiClusterWeightRaw[t] = aiRawSum;
      aiClusterWeightAdjusted[t] = aiAdjSum;
    }

    // Apply tranche / weekly schedule to 22-sector portfolio (both Anti-Cluster and Standalone)
    const weightsStandaloneTranche = Array.from({ length: n }, () => new Array(nSec).fill(0));
    for (let i = 0; i < nSec; i++) {
      const colRaw = weightsRaw.map((r) => r[i]);
      const colStand = weightsStandalone.map((r) => r[i]);
      const trCol = applyExecutionSchedule(colRaw, H, opts.rebalanceMode, backtestStartIdx);
      const stCol = applyExecutionSchedule(colStand, H, opts.rebalanceMode, backtestStartIdx);
      for (let t = 0; t < n; t++) {
        weightsTranche[t][i] = trCol[t];
        weightsStandaloneTranche[t][i] = stCol[t];
      }
    }

    for (let t = 0; t < n; t++) {
      let tot = 0;
      let act = 0;
      for (let i = 0; i < nSec; i++) {
        tot += weightsTranche[t][i];
        if (weightsTranche[t][i] > 1e-9) act++;
      }
      if (tot > 1) {
        for (let i = 0; i < nSec; i++) weightsTranche[t][i] /= tot;
        tot = 1;
      }
      totalEquityTranche[t] = tot;
      pCashTranche[t] = Math.max(0, 1 - tot);
      activeCountTranche[t] = act;
    }

    // Portfolio Backtest: withAntiCluster (0% & +Rf) vs withoutAntiCluster (0% & +Rf) vs bench5050 vs benchEW22
    const pBtDates = [];
    const cWith = [];
    const cWithRf = [];
    const cWithout = [];
    const cWithoutRf = [];
    const cBench5050 = [];
    const cBenchEW22 = [];
    const pExpWith = [];
    const pExpWithout = [];
    const pRfDaily = [];

    let eqW = 100;
    let eqWRf = 100;
    let eqWo = 100;
    let eqWoRf = 100;
    let eqB50 = 100;
    let eqEW = 100;

    const prevWVec = weightsTranche[backtestStartIdx] ? weightsTranche[backtestStartIdx].slice() : new Array(nSec).fill(0);
    const prevWoVec = weightsStandaloneTranche[backtestStartIdx] ? weightsStandaloneTranche[backtestStartIdx].slice() : new Array(nSec).fill(0);
    const presentCount = Math.max(1, sectorPresent.filter(Boolean).length);

    if (backtestStartIdx < n) {
      pBtDates.push(dates[backtestStartIdx]);
      cWith.push(eqW);
      cWithRf.push(eqWRf);
      cWithout.push(eqWo);
      cWithoutRf.push(eqWoRf);
      cBench5050.push(eqB50);
      cBenchEW22.push(eqEW);
      pExpWith.push(totalEquityTranche[backtestStartIdx]);
      pExpWithout.push(prevWoVec.reduce((a, b) => a + b, 0));
      pRfDaily.push(0);

      for (let t = backtestStartIdx + 1; t < n; t++) {
        const wVec = weightsTranche[t - 1];
        const woVec = weightsStandaloneTranche[t - 1];

        let turnW = 0;
        let turnWo = 0;
        let retW = 0;
        let retWo = 0;
        let retEW = 0;
        let sumW = 0;
        let sumWo = 0;

        for (let i = 0; i < nSec; i++) {
          const pr = assets[sectorIds[i]].prices;
          const r = sectorPresent[i] && isNum(pr[t]) && isNum(pr[t - 1]) && pr[t - 1] > 0
            ? pr[t] / pr[t - 1] - 1
            : 0;
          turnW += Math.abs(wVec[i] - prevWVec[i]);
          turnWo += Math.abs(woVec[i] - prevWoVec[i]);
          prevWVec[i] = wVec[i];
          prevWoVec[i] = woVec[i];

          retW += wVec[i] * r;
          retWo += woVec[i] * r;
          sumW += wVec[i];
          sumWo += woVec[i];
          if (sectorPresent[i]) retEW += r / presentCount;
        }

        const rUS = spxHasPrices && isNum(assets.SPX.prices[t]) && isNum(assets.SPX.prices[t - 1]) && assets.SPX.prices[t - 1] > 0
          ? assets.SPX.prices[t] / assets.SPX.prices[t - 1] - 1
          : 0;
        const rEU = sxxpHasPrices && isNum(assets.SXXP.prices[t]) && isNum(assets.SXXP.prices[t - 1]) && assets.SXXP.prices[t - 1] > 0
          ? assets.SXXP.prices[t] / assets.SXXP.prices[t - 1] - 1
          : 0;
        const r5050 = spxHasPrices && sxxpHasPrices ? 0.5 * rUS + 0.5 * rEU : (spxHasPrices ? rUS : rEU);

        const rUs10 = dataset.macro && Array.isArray(dataset.macro.US10Y) && isNum(dataset.macro.US10Y[t - 1]) ? dataset.macro.US10Y[t - 1] : 0;
        const rEu10 = dataset.macro && Array.isArray(dataset.macro.DE10Y) && isNum(dataset.macro.DE10Y[t - 1]) ? dataset.macro.DE10Y[t - 1] : 0;
        const rfD = (0.5 * rUs10 + 0.5 * rEu10) / 100 / 252;

        eqB50 *= 1 + r5050;
        eqEW *= 1 + retEW;
        eqW *= Math.max(1e-6, 1 + retW - turnW * costRate);
        eqWRf *= Math.max(1e-6, 1 + retW + Math.max(0, 1 - sumW) * rfD - turnW * costRate);
        eqWo *= Math.max(1e-6, 1 + retWo - turnWo * costRate);
        eqWoRf *= Math.max(1e-6, 1 + retWo + Math.max(0, 1 - sumWo) * rfD - turnWo * costRate);

        pBtDates.push(dates[t]);
        cWith.push(eqW);
        cWithRf.push(eqWRf);
        cWithout.push(eqWo);
        cWithoutRf.push(eqWoRf);
        cBench5050.push(eqB50);
        cBenchEW22.push(eqEW);
        pExpWith.push(sumW);
        pExpWithout.push(sumWo);
        pRfDaily.push(rfD);
      }
    }

    // Portfolio CT quality stats (hit rate & forward return spread on active vs avoided days)
    let activeFwd5Sum = 0;
    let activeFwd5Cnt = 0;
    let activeFwd5Pos = 0;
    let avoidFwd5Sum = 0;
    let avoidFwd5Cnt = 0;
    for (let t = backtestStartIdx; t < n - 5; t++) {
      const f5US = assets.SPX.fwd5[t];
      const f5EU = assets.SXXP.fwd5[t];
      const f5Mkt = isNum(f5US) && isNum(f5EU) ? 0.5 * (f5US + f5EU) : (isNum(f5US) ? f5US : f5EU);
      if (!isNum(f5Mkt)) continue;
      if (totalEquityRaw[t] > 0) {
        activeFwd5Sum += f5Mkt * 100;
        activeFwd5Cnt++;
        if (f5Mkt > 0) activeFwd5Pos++;
      } else {
        avoidFwd5Sum += f5Mkt * 100;
        avoidFwd5Cnt++;
      }
    }

    const portfolioBacktest = {
      dates: pBtDates,
      withAntiCluster: {
        curve: cWith,
        curveRf: cWithRf,
        drawdown: buildDrawdownSeries(cWith),
        stats: MathStats.computeExtendedCurveStats(cWith, pBtDates, pExpWith),
        statsRf: MathStats.computeExtendedCurveStats(cWithRf, pBtDates, pExpWith, pRfDaily),
      },
      withoutAntiCluster: {
        curve: cWithout,
        curveRf: cWithoutRf,
        drawdown: buildDrawdownSeries(cWithout),
        stats: MathStats.computeExtendedCurveStats(cWithout, pBtDates, pExpWithout),
        statsRf: MathStats.computeExtendedCurveStats(cWithoutRf, pBtDates, pExpWithout, pRfDaily),
      },
      bench5050: {
        curve: cBench5050,
        drawdown: buildDrawdownSeries(cBench5050),
        stats: MathStats.computeExtendedCurveStats(cBench5050, pBtDates),
      },
      benchEW22: {
        curve: cBenchEW22,
        drawdown: buildDrawdownSeries(cBenchEW22),
        stats: MathStats.computeExtendedCurveStats(cBenchEW22, pBtDates),
      },
      yearlyReturns: buildYearlyReturns(pBtDates, {
        withAntiCluster: cWith,
        withAntiClusterRf: cWithRf,
        withoutAntiCluster: cWithout,
        bench5050: cBench5050,
        benchEW22: cBenchEW22,
      }),
      ctQualityStats: {
        activeDays: activeFwd5Cnt,
        avoidDays: avoidFwd5Cnt,
        activeMean5dPct: activeFwd5Cnt > 0 ? activeFwd5Sum / activeFwd5Cnt : null,
        activeHitRate5dPct: activeFwd5Cnt > 0 ? (activeFwd5Pos / activeFwd5Cnt) * 100 : null,
        avoidMean5dPct: avoidFwd5Cnt > 0 ? avoidFwd5Sum / avoidFwd5Cnt : null,
        entrySpread5dPct: activeFwd5Cnt > 0 && avoidFwd5Cnt > 0
          ? (activeFwd5Sum / activeFwd5Cnt) - (avoidFwd5Sum / avoidFwd5Cnt)
          : null,
      },
    };

    function getAllocationAt(idx) {
      const i = clamp(Math.floor(idx), 0, n - 1);
      const sectors = sectorIds.map((sid, k) => {
        const a = assets[sid];
        const wR = weightsRaw[i][k];
        const wT = weightsTranche[i][k];
        const wS = weightsStandalone[i][k];
        return {
          id: sid,
          name: a.name,
          shortName: a.shortName,
          ticker: a.ticker,
          region: a.region,
          sectorCode: a.sectorCode,
          price: a.prices[i],
          muHat: a.muHat[i],
          irHat: a.irHat[i],
          probPos: a.probPos[i],
          sigH: a.sigH[i],
          status: a.status[i],
          statusLabelFr: (STATUS_META_FR[a.status[i]] || STATUS_META_FR.AVOID).labelFr,
          wRaw: wR,
          wTranche: wT,
          wStandalone: wS,
          antiClusterImpact: wR - wS,
          riskContrib: riskContribsAt[i][k],
          corrToUsIt: rollingCorrToUsIt[sid][i],
        };
      });
      return {
        idx: i,
        date: dates[i],
        sectors,
        totalEquityRaw: totalEquityRaw[i],
        totalEquityTranche: totalEquityTranche[i],
        cashRaw: pCashRaw[i],
        cashTranche: pCashTranche[i],
        activeCountRaw: activeCountRaw[i],
        activeCountTranche: activeCountTranche[i],
        wUSRaw: wUSRaw[i],
        wEURaw: wEURaw[i],
        wUSTranche: wUSTranche[i],
        wEUTranche: wEUTranche[i],
        dr: drArr[i],
        nEffWeights: nEffWeightsArr[i],
        nEffRC: nEffRCArr[i],
        lwDelta: lwDelta[i],
        pc1AbsorptionRaw: pc1AbsorptionRaw[i],
        pc1AbsorptionRel: pc1AbsorptionRel[i],
        aiClusterWeightRaw: aiClusterWeightRaw[i],
        aiClusterWeightAdjusted: aiClusterWeightAdjusted[i],
      };
    }

    function getCorrelationMatrixAt(idx, window) {
      const i = clamp(Math.floor(idx), 0, n - 1);
      const win = window === 126 ? 126 : 60;
      const rows = buildReturnRows22(i, win, false);
      const lw = MathStats.ledoitWolfShrinkageCov(rows, 5);
      const pca = MathStats.computePCADiagnostics(lw.corr);
      const corrToUsIt = sectorIds.map((_, k) => (usItIdx >= 0 ? lw.corr[usItIdx][k] : 0));
      return {
        idx: i,
        date: dates[i],
        window: win,
        sectorIds: sectorIds.slice(),
        labelsFr: sectorMetas.map((s) => `${s.region} ${s.shortName}`),
        matrix: lw.corr,
        corr: lw.corr,
        cov: lw.cov,
        lwDelta: lw.delta,
        pc1Absorption: pca.pc1Absorption,
        pc1Loadings: pca.pc1Loadings,
        avgPairwiseCorr: pca.avgPairwiseCorr,
        corrToUsIt,
      };
    }

    // Data health summary
    const macroObj = dataset.macro || {};
    const macroKeys = Object.keys(macroObj).filter((k) => Array.isArray(macroObj[k]) && macroObj[k].some(isNum));
    const breadthObj = dataset.breadth || {};
    const breadthCount = Object.keys(breadthObj).length;
    let naCount = 0;
    for (const sid of Object.keys(dataset.prices || {})) {
      const arr = dataset.prices[sid];
      if (!Array.isArray(arr)) continue;
      for (let t = 0; t < arr.length; t++) {
        if (!isNum(arr[t])) naCount++;
      }
    }

    function macroContextAt(idx) {
      const i = clamp(Math.floor(idx), 0, n - 1);
      const getM = (k) => (macroObj[k] && isNum(macroObj[k][i]) ? macroObj[k][i] : null);
      const spxP = dataset.prices && dataset.prices.SPX && isNum(dataset.prices.SPX[i]) ? dataset.prices.SPX[i] : null;
      const spwP = getM('SPW');
      return {
        date: dates[i],
        vix: getM('VIX'),
        vix3m: getM('VIX3M'),
        v2x: getM('V2X'),
        usHy: getM('US_HY_OAS'),
        euHy: getM('EU_HY_OAS'),
        us10y: getM('US10Y'),
        de10y: getM('DE10Y'),
        spw: spwP,
        spx: spxP,
        spwSpxRatio: spwP !== null && spxP !== null && spxP > 0 ? spwP / spxP : null,
        skew: getM('SKEW'),
      };
    }

    const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

    return {
      options: opts,
      dates,
      backtestStartIdx,
      lastValidIdx,
      runtimeMs: t1 - t0,
      dataHealth: {
        totalSessions: n,
        warmupSessions: backtestStartIdx,
        backtestSessions: Math.max(0, n - backtestStartIdx),
        startDate: dates[0] || null,
        endDate: dates[lastValidIdx] || null,
        priceAssetsCount: presentPriceAssets,
        macroCount: macroKeys.length,
        breadthCount,
        naCount,
        macroContextAt,
      },
      assets,
      zones: {
        wUSRaw,
        wEURaw,
        cashRaw,
        wUSTranche,
        wEUTranche,
        cashTranche,
        corr5dUsEu,
        backtest: zonesBacktest,
      },
      portfolio: {
        sectorIds,
        weightsRaw,
        weightsTranche,
        weightsStandalone,
        totalEquityRaw,
        totalEquityTranche,
        cashRaw: pCashRaw,
        cashTranche: pCashTranche,
        activeCountRaw,
        activeCountTranche,
        lwDelta,
        dr: drArr,
        nEffWeights: nEffWeightsArr,
        nEffRC: nEffRCArr,
        pc1AbsorptionRaw,
        pc1AbsorptionRel,
        aiClusterWeightRaw,
        aiClusterWeightAdjusted,
        rollingCorrToUsIt,
        getAllocationAt,
        getCorrelationMatrixAt,
        backtest: portfolioBacktest,
      },
    };
  }

  const MTSQuantV4 = {
    DEFAULT_V4_OPTIONS,
    FEATURE_DEFS,
    STATUS_META_FR,
    computeAllV4,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSQuantV4;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.QuantV4 = MTSQuantV4;
  }
})(typeof window !== 'undefined' ? window : globalThis);
