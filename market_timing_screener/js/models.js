/* global window, module */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * Compute exact price level tomorrow needed for price to cross simple moving average(period).
   * Since SMA_N(t+1) = (P(t+1) + sum_{k=t-N+2..t} P(k)) / N,
   * P(t+1) > SMA_N(t+1)  <=>  P(t+1) > P(t - N + 1) ? Wait:
   * Let S = sum_{k=t-N+2..t} P(k) (sum of last N-1 closes).
   * Then P_next = (P_next + S) / N  <=>  (N - 1) * P_next = S  <=>  P_next = S / (N - 1) = SMA_{N-1}(t)!
   * Exact mathematical trigger price for tomorrow's close to cross SMA(N) is the (N-1)-day average today!
   */
  function exactMaCrossTrigger(prices, idx, period) {
    const kCount = period - 1;
    if (idx < kCount - 1) return null;
    let sum = 0;
    for (let j = idx - kCount + 1; j <= idx; j++) {
      if (!isNum(prices[j])) return null;
      sum += prices[j];
    }
    return sum / kCount;
  }

  /**
   * Compute both institutional models + benchmark comparison on a single asset series:
   *   - Model A ("cta_regime"): Asymmetric Trend + Vol/Credit Stress + Capitulation Re-entry
   *   - Model B ("cta_flows") : Systematic CTA Positioning (-100%..+100%), Trigger Levels, Cascade & Short-Squeeze
   *   - Model V1 ("fg_v1")    : Contrarian Fear & Greed V1 (kept as baseline reference)
   */
  function computeInstitutionalModels(seriesResult, dataset, Engine, Backtest, options) {
    const opts = options || {};
    const txCostBps = opts.txCostBps != null ? opts.txCostBps : 5; // 5 bps per 100% turnover
    const costRate = txCostBps / 10000;

    const { asset, dates, prices, ma20, ma50, rsi14, score, alerts } = seriesResult;
    const n = dates.length;

    const ma100 = Engine.sma(prices, 100);
    const ma200 = Engine.sma(prices, 200);
    const vol20 = Engine.realizedVol(prices, 20);

    const macroVol = (dataset.macro && asset.volKey && dataset.macro[asset.volKey]) || vol20;
    const macroVolMa20 = macroVol ? Engine.sma(macroVol, 20) : new Array(n).fill(null);
    const credit = (dataset.macro && asset.creditKey && dataset.macro[asset.creditKey]) || null;
    const creditMa20 = credit ? Engine.sma(credit, 20) : new Array(n).fill(null);

    const breadthObj = dataset.breadth && (dataset.breadth[asset.id] || dataset.breadth[asset.region === 'US' ? 'SPX' : 'SXXP']);
    const b20 = breadthObj && breadthObj.gt20 ? breadthObj.gt20 : null;

    // Daily time series outputs
    const ctaNetPos = new Array(n).fill(null); // [-100 .. +100] % estimated CTA positioning
    const expRegime = new Array(n).fill(null); // [0 .. 100] % target exposure Model A
    const expFlows = new Array(n).fill(null);  // [0 .. 120] % target exposure Model B
    const stateRegime = new Array(n).fill('NEUTRAL');
    const stateFlows = new Array(n).fill('NEUTRAL');

    let curExpA = 1.0;
    let curExpB = 1.0;

    for (let i = 0; i < n; i++) {
      const px = prices[i];
      if (!isNum(px) || !isNum(ma20[i]) || !isNum(ma50[i])) continue;

      // --- 1. Systematic CTA Positioning Estimate (-100% to +100%) ---
      const s20 = px > ma20[i] ? 1 : -1;
      const s50 = px > ma50[i] ? 1 : -1;
      const s100 = isNum(ma100[i]) ? (px > ma100[i] ? 1 : -1) : s50;
      const s200 = isNum(ma200[i]) ? (px > ma200[i] ? 1 : -1) : s100;

      const rawTrend = 0.25 * s20 + 0.35 * s50 + 0.25 * s100 + 0.15 * s200; // [-1, +1]
      const vScalar = isNum(vol20[i]) && vol20[i] > 0 ? clamp(15 / vol20[i], 0.40, 1.20) : 1.0;
      const netCta = clamp(rawTrend * vScalar, -1, 1);
      ctaNetPos[i] = netCta * 100;

      // --- 2. Model A: Asymmetric CTA Trend + Vol/Credit Stress + Capitulation ---
      const trendBroken = px < ma50[i] && ma20[i] < ma50[i];
      const hasVolStress = isNum(macroVol[i]) && isNum(macroVolMa20[i])
        ? (macroVol[i] > 22 && macroVol[i] > macroVolMa20[i] * 1.15)
        : (isNum(vol20[i]) && vol20[i] > 22);
      const hasCreditStress = credit && isNum(credit[i]) && isNum(creditMa20[i])
        ? (credit[i] - creditMa20[i]) > 0.30
        : false;
      const macroStress = hasVolStress || hasCreditStress;

      const prevRsi = i > 0 ? rsi14[i - 1] : null;
      const prevB20 = b20 && i > 0 ? b20[i - 1] : null;
      const capRebound = (isNum(prevRsi) && isNum(rsi14[i]) && prevRsi < 33 && rsi14[i] > prevRsi)
        || (isNum(prevB20) && b20 && isNum(b20[i]) && prevB20 < 20 && b20[i] >= 20);

      if (trendBroken && macroStress && !capRebound) {
        curExpA = 0.25;
        stateRegime[i] = 'DEFENSIVE_25';
      } else if (capRebound) {
        curExpA = 1.0;
        stateRegime[i] = 'CAPITULATION_BUY';
      } else if (px > ma50[i] || (!macroStress && px > ma20[i])) {
        curExpA = 1.0;
        stateRegime[i] = px > ma50[i] ? 'BULL_100' : 'RECOVERY_100';
      } else {
        stateRegime[i] = curExpA < 0.5 ? 'DEFENSIVE_25' : 'HOLD_100';
      }
      expRegime[i] = curExpA * 100;

      // --- 3. Model B: CTA Forced-Flows & Short-Squeeze Overlay ---
      const volRising = i >= 5 && isNum(vol20[i]) && isNum(vol20[i - 5]) && vol20[i] > vol20[i - 5] * 1.05;
      let hi5 = -Infinity;
      for (let k = Math.max(0, i - 5); k <= i - 1; k++) {
        if (isNum(prices[k]) && prices[k] > hi5) hi5 = prices[k];
      }
      const shortSqueeze = netCta < -0.35 && hi5 > 0 && px > hi5;
      const cascadeSell = s20 < 0 && s50 < 0 && volRising && !shortSqueeze;

      if (shortSqueeze) {
        curExpB = 1.20;
        stateFlows[i] = 'CTA_SQUEEZE_120';
      } else if (cascadeSell) {
        curExpB = 0.30;
        stateFlows[i] = 'CTA_CASCADE_30';
      } else if (s20 > 0 || s50 > 0) {
        curExpB = 1.0;
        stateFlows[i] = 'CTA_LONG_100';
      } else {
        stateFlows[i] = curExpB < 0.5 ? 'CTA_CASCADE_30' : 'CTA_NEUTRAL';
      }
      expFlows[i] = curExpB * 100;
    }

    // --- Latest CTA Trigger Levels (exact prices where CTAs flip tomorrow) ---
    let lastIdx = -1;
    for (let i = n - 1; i >= 0; i--) {
      if (isNum(prices[i]) && isNum(ctaNetPos[i])) {
        lastIdx = i;
        break;
      }
    }

    let ctaSnapshot = null;
    if (lastIdx >= 0) {
      const px = prices[lastIdx];
      const trig20 = exactMaCrossTrigger(prices, lastIdx, 20);
      const trig50 = exactMaCrossTrigger(prices, lastIdx, 50);
      const trig100 = exactMaCrossTrigger(prices, lastIdx, 100);
      const trig200 = exactMaCrossTrigger(prices, lastIdx, 200);

      const distPct = (lvl) => (isNum(lvl) && px > 0 ? ((lvl / px) - 1) * 100 : null);
      const delta5d = lastIdx >= 5 && isNum(ctaNetPos[lastIdx - 5])
        ? ctaNetPos[lastIdx] - ctaNetPos[lastIdx - 5]
        : null;

      ctaSnapshot = {
        date: dates[lastIdx],
        price: px,
        ctaNetPos: ctaNetPos[lastIdx],
        ctaDelta5d: delta5d,
        expRegime: expRegime[lastIdx],
        stateRegime: stateRegime[lastIdx],
        expFlows: expFlows[lastIdx],
        stateFlows: stateFlows[lastIdx],
        realizedVol20: vol20[lastIdx],
        triggers: {
          short20: { level: trig20, distPct: distPct(trig20), status: isNum(trig20) && px > trig20 ? 'LONG' : 'SHORT' },
          med50: { level: trig50, distPct: distPct(trig50), status: isNum(trig50) && px > trig50 ? 'LONG' : 'SHORT' },
          long100: { level: trig100, distPct: distPct(trig100), status: isNum(trig100) && px > trig100 ? 'LONG' : 'SHORT' },
          secular200: { level: trig200, distPct: distPct(trig200), status: isNum(trig200) && px > trig200 ? 'LONG' : 'SHORT' },
        },
      };
    }

    // --- Causal Horse-Race Backtest (net of transaction costs) ---
    // Start at first index where score, ma100, and ctaNetPos are all valid (fair common start date!)
    let startIdx = -1;
    for (let i = 0; i < n; i++) {
      if (isNum(score[i]) && isNum(ctaNetPos[i]) && isNum(expRegime[i]) && isNum(ma100[i])) {
        startIdx = i;
        break;
      }
    }
    if (startIdx < 0) {
      for (let i = 0; i < n; i++) {
        if (isNum(ctaNetPos[i]) && isNum(expRegime[i])) {
          startIdx = i;
          break;
        }
      }
    }

    const curveDates = [];
    const curveBH = [];
    const curveFG = [];
    const curveRegime = [];
    const curveFlows = [];

    let tradesFG = 0;
    let tradesRegime = 0;
    let tradesFlows = 0;

    if (startIdx >= 0 && startIdx < n - 1) {
      let bh = 100;
      let fg = 100;
      let reg = 100;
      let flw = 100;

      let posFG = 1.0;
      let prevA = expRegime[startIdx] / 100;
      let prevB = expFlows[startIdx] / 100;

      curveDates.push(dates[startIdx]);
      curveBH.push(bh);
      curveFG.push(fg);
      curveRegime.push(reg);
      curveFlows.push(flw);

      for (let i = startIdx + 1; i < n; i++) {
        // Strictly causal: decisions at i-1 applied to return (i-1 -> i)
        const sigFG = alerts[i - 1];
        let nextPosFG = posFG;
        if (sigFG === 'BUY_CONFIRMED') nextPosFG = 1.0;
        else if (sigFG === 'SELL_CONFIRMED') nextPosFG = 0.0;

        const targetA = isNum(expRegime[i - 1]) ? expRegime[i - 1] / 100 : prevA;
        const targetB = isNum(expFlows[i - 1]) ? expFlows[i - 1] / 100 : prevB;

        const costFG = Math.abs(nextPosFG - posFG) * costRate;
        const costA = Math.abs(targetA - prevA) * costRate;
        const costB = Math.abs(targetB - prevB) * costRate;

        if (nextPosFG !== posFG) tradesFG++;
        if (Math.abs(targetA - prevA) > 0.01) tradesRegime++;
        if (Math.abs(targetB - prevB) > 0.01) tradesFlows++;

        posFG = nextPosFG;
        prevA = targetA;
        prevB = targetB;

        const r = isNum(prices[i]) && isNum(prices[i - 1]) && prices[i - 1] > 0
          ? prices[i] / prices[i - 1] - 1
          : 0;

        bh *= 1 + r;
        fg *= 1 + posFG * r - costFG;
        reg *= 1 + targetA * r - costA;
        flw *= 1 + targetB * r - costB;

        curveDates.push(dates[i]);
        curveBH.push(bh);
        curveFG.push(fg);
        curveRegime.push(reg);
        curveFlows.push(flw);
      }
    }

    return {
      asset,
      dates,
      ma100,
      ma200,
      ctaNetPos,
      expRegime,
      expFlows,
      stateRegime,
      stateFlows,
      ctaSnapshot,
      horseRace: {
        txCostBps,
        dates: curveDates,
        curves: {
          buyHold: curveBH,
          fgV1: curveFG,
          ctaRegime: curveRegime,
          ctaFlows: curveFlows,
        },
        stats: {
          buyHold: Backtest.computeCurveStats(curveBH),
          fgV1: Object.assign(Backtest.computeCurveStats(curveFG), { trades: tradesFG }),
          ctaRegime: Object.assign(Backtest.computeCurveStats(curveRegime), { trades: tradesRegime }),
          ctaFlows: Object.assign(Backtest.computeCurveStats(curveFlows), { trades: tradesFlows }),
        },
      },
    };
  }

  function getRegimeStateMeta(code) {
    switch (code) {
      case 'CAPITULATION_BUY':
        return { label: 'Rebond Capitulation (100%)', short: 'Capitulation 100%', cls: 'badge-buy-confirmed' };
      case 'BULL_100':
        return { label: 'Tendance Haussière (100%)', short: 'Investi 100%', cls: 'badge-pre-buy' };
      case 'RECOVERY_100':
        return { label: 'Reprise CT saine (100%)', short: 'Reprise 100%', cls: 'badge-pre-buy' };
      case 'DEFENSIVE_25':
        return { label: 'COUPE-CIRCUIT (25% Beta)', short: 'Défensif 25%', cls: 'badge-sell-confirmed' };
      default:
        return { label: 'Maintien (100%)', short: 'Maintien 100%', cls: 'badge-neutral' };
    }
  }

  function getFlowStateMeta(code) {
    switch (code) {
      case 'CTA_SQUEEZE_120':
        return { label: 'SHORT SQUEEZE CTA (120%)', short: 'Squeeze 120%', cls: 'badge-buy-confirmed' };
      case 'CTA_LONG_100':
        return { label: 'Flux CTA Porteurs (100%)', short: 'CTA Long 100%', cls: 'badge-pre-buy' };
      case 'CTA_CASCADE_30':
        return { label: 'LIQUIDATION CTA (30%)', short: 'Ventes CTA 30%', cls: 'badge-sell-confirmed' };
      default:
        return { label: 'Neutre CTA', short: 'Neutre', cls: 'badge-neutral' };
    }
  }

  const MTSModels = {
    exactMaCrossTrigger,
    computeInstitutionalModels,
    getRegimeStateMeta,
    getFlowStateMeta,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSModels;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.Models = MTSModels;
  }
})(typeof window !== 'undefined' ? window : globalThis);
