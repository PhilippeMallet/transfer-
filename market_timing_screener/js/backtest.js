/* global window, module */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function median(arr) {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 !== 0 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function mean(arr) {
    if (!arr.length) return null;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
  }

  /**
   * Compute performance metrics for an equity curve array starting at 100.
   */
  function computeCurveStats(curve) {
    const valid = curve.filter(isNum);
    if (valid.length < 2) {
      return { totalReturn: null, cagr: null, vol: null, sharpe: null, maxDD: null };
    }
    const start = valid[0];
    const end = valid[valid.length - 1];
    const totalReturn = (end / start - 1) * 100;
    const years = (valid.length - 1) / 252;
    const cagr = years > 0 ? (Math.pow(end / start, 1 / years) - 1) * 100 : null;

    const rets = [];
    let peak = valid[0];
    let maxDD = 0;
    for (let i = 1; i < valid.length; i++) {
      if (valid[i - 1] > 0) {
        rets.push(valid[i] / valid[i - 1] - 1);
      }
      if (valid[i] > peak) peak = valid[i];
      const dd = (valid[i] / peak - 1) * 100;
      if (dd < maxDD) maxDD = dd;
    }

    const m = mean(rets) || 0;
    const variance = rets.length > 1
      ? rets.reduce((acc, r) => acc + (r - m) * (r - m), 0) / (rets.length - 1)
      : 0;
    const vol = Math.sqrt(variance * 252) * 100;
    const sharpe = vol > 0 ? ((m * 252) / Math.sqrt(variance * 252)) : null;

    return { totalReturn, cagr, vol, sharpe, maxDD };
  }

  /**
   * Run historical event study (+5d, +10d, +20d) and equity curve backtest
   * strictly causal: signals observed at close of day t act on returns starting t+1.
   *
   * @param {Object} seriesResult - Output of Engine.computeAssetSeries
   * @param {Object} options - { triggerMode: 'confirmed' | 'pre' }
   */
  function runBacktest(seriesResult, options) {
    const opts = options || {};
    const triggerMode = opts.triggerMode || 'confirmed';
    const { dates, prices, score, alerts } = seriesResult;
    const n = dates.length;
    const horizons = [5, 10, 20];

    // Collect distinct events (for PRE_BUY / PRE_SELL, only trigger on first day of entry into zone)
    const events = [];
    for (let i = 0; i < n; i++) {
      const a = alerts[i];
      const prevA = i > 0 ? alerts[i - 1] : 'NEUTRAL';
      let eventType = null;

      if (a === 'BUY_CONFIRMED' || a === 'SELL_CONFIRMED') {
        eventType = a;
      } else if (a === 'PRE_BUY' && prevA !== 'PRE_BUY') {
        eventType = 'PRE_BUY';
      } else if (a === 'PRE_SELL' && prevA !== 'PRE_SELL') {
        eventType = 'PRE_SELL';
      }

      if (!eventType || !isNum(prices[i]) || prices[i] <= 0) continue;

      const fwd = {};
      for (const h of horizons) {
        if (i + h < n && isNum(prices[i + h])) {
          fwd[h] = (prices[i + h] / prices[i] - 1) * 100;
        } else {
          fwd[h] = null;
        }
      }

      events.push({
        idx: i,
        date: dates[i],
        type: eventType,
        price: prices[i],
        score: score[i],
        fwd5: fwd[5],
        fwd10: fwd[10],
        fwd20: fwd[20],
      });
    }

    // Aggregate event study table per event type
    const eventTypes = ['BUY_CONFIRMED', 'PRE_BUY', 'SELL_CONFIRMED', 'PRE_SELL'];
    const eventStats = {};
    for (const et of eventTypes) {
      const subset = events.filter((e) => e.type === et);
      const isBuy = et === 'BUY_CONFIRMED' || et === 'PRE_BUY';
      const byHorizon = {};
      for (const h of horizons) {
        const key = 'fwd' + h;
        const vals = subset.map((e) => e[key]).filter(isNum);
        const hits = vals.filter((v) => (isBuy ? v > 0 : v < 0)).length;
        byHorizon[h] = {
          count: vals.length,
          mean: mean(vals),
          median: median(vals),
          hitRate: vals.length > 0 ? (hits / vals.length) * 100 : null,
          best: vals.length > 0 ? (isBuy ? Math.max(...vals) : Math.min(...vals)) : null,
          worst: vals.length > 0 ? (isBuy ? Math.min(...vals) : Math.max(...vals)) : null,
        };
      }
      eventStats[et] = {
        totalEvents: subset.length,
        horizons: byHorizon,
      };
    }

    // Equity curves starting at first valid score index
    let firstValid = -1;
    for (let i = 0; i < n; i++) {
      if (isNum(score[i]) && isNum(prices[i])) {
        firstValid = i;
        break;
      }
    }

    const curveDates = [];
    const buyHoldCurve = [];
    const longCashCurve = [];
    const longShortCurve = [];
    let tradesCount = 0;

    if (firstValid >= 0 && firstValid < n - 1) {
      let bh = 100;
      let lc = 100;
      let ls = 100;
      // Initial position: 1 (invested) for Long/Cash & Long/Short until first sell signal
      let posLC = 1; // 1 or 0
      let posLS = 1; // 1 or -1

      const buySig = triggerMode === 'pre' ? 'PRE_BUY' : 'BUY_CONFIRMED';
      const sellSig = triggerMode === 'pre' ? 'PRE_SELL' : 'SELL_CONFIRMED';

      curveDates.push(dates[firstValid]);
      buyHoldCurve.push(bh);
      longCashCurve.push(lc);
      longShortCurve.push(ls);

      for (let i = firstValid + 1; i < n; i++) {
        // Decision made at close of i-1 applied to return from i-1 to i (zero look-ahead)
        const sigPrev = alerts[i - 1];
        const prevPosLC = posLC;

        if (sigPrev === buySig) {
          posLC = 1;
          posLS = 1;
        } else if (sigPrev === sellSig) {
          posLC = 0;
          posLS = -1;
        }

        if (posLC !== prevPosLC) tradesCount++;

        const r = isNum(prices[i]) && isNum(prices[i - 1]) && prices[i - 1] > 0
          ? prices[i] / prices[i - 1] - 1
          : 0;

        bh *= 1 + r;
        lc *= 1 + posLC * r;
        ls *= 1 + posLS * r;

        curveDates.push(dates[i]);
        buyHoldCurve.push(bh);
        longCashCurve.push(lc);
        longShortCurve.push(ls);
      }
    }

    return {
      triggerMode,
      events,
      eventStats,
      curves: {
        dates: curveDates,
        buyHold: buyHoldCurve,
        longCash: longCashCurve,
        longShort: longShortCurve,
      },
      stats: {
        buyHold: computeCurveStats(buyHoldCurve),
        longCash: computeCurveStats(longCashCurve),
        longShort: computeCurveStats(longShortCurve),
        tradesCount,
      },
    };
  }

  const MTSBacktest = {
    runBacktest,
    computeCurveStats,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSBacktest;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.Backtest = MTSBacktest;
  }
})(typeof window !== 'undefined' ? window : globalThis);
