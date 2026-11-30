/* global window, module */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function sma(arr, period) {
    const out = new Array(arr.length).fill(null);
    let sum = 0;
    let count = 0;
    for (let i = 0; i < arr.length; i++) {
      if (isNum(arr[i])) {
        sum += arr[i];
        count++;
      }
      if (i >= period && isNum(arr[i - period])) {
        sum -= arr[i - period];
        count--;
      }
      if (i >= period - 1 && count === period) {
        out[i] = sum / period;
      }
    }
    return out;
  }

  function rollingStd(arr, period) {
    const out = new Array(arr.length).fill(null);
    for (let i = period - 1; i < arr.length; i++) {
      let sum = 0;
      let valid = true;
      for (let j = i - period + 1; j <= i; j++) {
        if (!isNum(arr[j])) {
          valid = false;
          break;
        }
        sum += arr[j];
      }
      if (!valid) continue;
      const mean = sum / period;
      let sq = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const d = arr[j] - mean;
        sq += d * d;
      }
      out[i] = Math.sqrt(sq / period);
    }
    return out;
  }

  function roc(arr, period) {
    const out = new Array(arr.length).fill(null);
    for (let i = period; i < arr.length; i++) {
      if (isNum(arr[i]) && isNum(arr[i - period]) && arr[i - period] !== 0) {
        out[i] = (arr[i] / arr[i - period]) - 1;
      }
    }
    return out;
  }

  function rsi(arr, period) {
    const out = new Array(arr.length).fill(null);
    if (arr.length <= period) return out;
    let avgGain = 0;
    let avgLoss = 0;
    let initCount = 0;
    let startIdx = -1;

    for (let i = 1; i < arr.length; i++) {
      if (!isNum(arr[i]) || !isNum(arr[i - 1])) continue;
      const diff = arr[i] - arr[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;

      if (initCount < period) {
        avgGain += gain;
        avgLoss += loss;
        initCount++;
        if (initCount === period) {
          avgGain /= period;
          avgLoss /= period;
          startIdx = i;
          out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
        }
      } else if (startIdx !== -1) {
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
        out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      }
    }
    return out;
  }

  function donchianPos(arr, period) {
    const out = new Array(arr.length).fill(null);
    for (let i = period - 1; i < arr.length; i++) {
      let hi = -Infinity;
      let lo = Infinity;
      let valid = true;
      for (let j = i - period + 1; j <= i; j++) {
        if (!isNum(arr[j])) {
          valid = false;
          break;
        }
        if (arr[j] > hi) hi = arr[j];
        if (arr[j] < lo) lo = arr[j];
      }
      if (!valid) continue;
      out[i] = hi === lo ? 0.5 : (arr[i] - lo) / (hi - lo);
    }
    return out;
  }

  function realizedVol(prices, period) {
    const rets = new Array(prices.length).fill(null);
    for (let i = 1; i < prices.length; i++) {
      if (isNum(prices[i]) && isNum(prices[i - 1]) && prices[i - 1] > 0 && prices[i] > 0) {
        rets[i] = Math.log(prices[i] / prices[i - 1]);
      }
    }
    const sd = rollingStd(rets, period);
    const ann = Math.sqrt(252);
    return sd.map((v) => (isNum(v) ? v * ann * 100 : null));
  }

  /**
   * Rolling percentile rank in [0, 100] over trailing `window` valid observations (min 20).
   * Uses strictly causal data [i - window + 1 .. i] (no look-ahead bias).
   */
  function rollingPercentileRank(arr, window, invert) {
    const out = new Array(arr.length).fill(null);
    const minObs = Math.min(20, Math.max(5, Math.floor(window / 3)));
    for (let i = 0; i < arr.length; i++) {
      const curr = arr[i];
      if (!isNum(curr)) continue;
      const start = Math.max(0, i - window + 1);
      let total = 0;
      let less = 0;
      let equal = 0;
      for (let j = start; j <= i; j++) {
        const v = arr[j];
        if (!isNum(v)) continue;
        total++;
        if (v < curr) less++;
        else if (v === curr) equal++;
      }
      if (total < minObs) continue;
      const pct = ((less + 0.5 * (equal - 1)) / Math.max(1, total - 1)) * 100;
      const clamped = clamp(pct, 0, 100);
      out[i] = invert ? 100 - clamped : clamped;
    }
    return out;
  }

  function avgNullable(values) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < values.length; i++) {
      if (isNum(values[i])) {
        sum += values[i];
        count++;
      }
    }
    return count > 0 ? sum / count : null;
  }

  /**
   * Compute the 5 pillars and composite 0-100 contrarian score for one asset.
   * @param {Object} asset - Asset metadata from Config.UNIVERSE
   * @param {Object} dataset - { dates, prices: {id: []}, macro: {key: []}, breadth: {id: {gt20: [], gt50: []}} }
   * @param {Object} params - { fearThreshold, greedThreshold, percentileWindow, weights }
   */
  function computeAssetSeries(asset, dataset, params) {
    const dates = dataset.dates || [];
    const n = dates.length;
    const prices = (dataset.prices && dataset.prices[asset.id]) || new Array(n).fill(null);
    const win = params.percentileWindow || 126;
    const fearTh = params.fearThreshold != null ? params.fearThreshold : 25;
    const greedTh = params.greedThreshold != null ? params.greedThreshold : 75;
    const weights = params.weights || { momentum: 25, excess: 25, volatility: 20, breadth: 15, credit: 15 };

    const ma20 = sma(prices, 20);
    const ma50 = sma(prices, 50);
    const std20 = rollingStd(prices, 20);
    const roc10 = roc(prices, 10);
    const rsi14 = rsi(prices, 14);
    const donch20 = donchianPos(prices, 20);
    const vol10 = realizedVol(prices, 10);
    const vol60 = realizedVol(prices, 60);

    // Raw intermediate series
    const distMa20 = new Array(n).fill(null);
    const ma20vs50 = new Array(n).fill(null);
    const zscore20 = new Array(n).fill(null);
    const volRatio = new Array(n).fill(null);

    for (let i = 0; i < n; i++) {
      if (isNum(prices[i]) && isNum(ma20[i]) && ma20[i] !== 0) {
        distMa20[i] = prices[i] / ma20[i] - 1;
      }
      if (isNum(ma20[i]) && isNum(ma50[i]) && ma50[i] !== 0) {
        ma20vs50[i] = ma20[i] / ma50[i] - 1;
      }
      if (isNum(prices[i]) && isNum(ma20[i]) && isNum(std20[i]) && std20[i] > 0) {
        zscore20[i] = (prices[i] - ma20[i]) / std20[i];
      }
      if (isNum(vol10[i]) && isNum(vol60[i]) && vol60[i] > 0) {
        volRatio[i] = vol10[i] / vol60[i];
      }
    }

    // Pillar 1: Momentum / Tendance CT
    const pDistMa20 = rollingPercentileRank(distMa20, win, false);
    const pMa20vs50 = rollingPercentileRank(ma20vs50, win, false);
    const pRoc10 = rollingPercentileRank(roc10, win, false);
    const pillarMomentum = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      pillarMomentum[i] = avgNullable([pDistMa20[i], pMa20vs50[i], pRoc10[i]]);
    }

    // Pillar 2: Distance / Excès
    const pZ20 = rollingPercentileRank(zscore20, win, false);
    const pillarExcess = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const donchScaled = isNum(donch20[i]) ? donch20[i] * 100 : null;
      pillarExcess[i] = avgNullable([rsi14[i], pZ20[i], donchScaled]);
    }

    // Pillar 3: Volatilité & Stress (inverted: high vol => low score = Fear)
    const pVolRatioInv = rollingPercentileRank(volRatio, win, true);
    const macroVolRaw = dataset.macro && asset.volKey ? dataset.macro[asset.volKey] : null;
    const pMacroVolInv = macroVolRaw ? rollingPercentileRank(macroVolRaw, win, true) : new Array(n).fill(null);
    const pillarVolatility = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      if (asset.kind === 'index') {
        pillarVolatility[i] = avgNullable([pMacroVolInv[i], pVolRatioInv[i]]);
      } else {
        // Sectors weight their own vol ratio 65% + regional implied vol 35% if available
        if (isNum(pVolRatioInv[i]) && isNum(pMacroVolInv[i])) {
          pillarVolatility[i] = 0.65 * pVolRatioInv[i] + 0.35 * pMacroVolInv[i];
        } else {
          pillarVolatility[i] = avgNullable([pVolRatioInv[i], pMacroVolInv[i]]);
        }
      }
    }

    // Pillar 4: Breadth (% members > MM20 & MM50)
    const breadthEntry = dataset.breadth && (dataset.breadth[asset.id] || (asset.kind === 'sector' ? dataset.breadth[asset.region === 'US' ? 'SPX' : 'SXXP'] : null));
    const hasOwnBreadth = Boolean(dataset.breadth && dataset.breadth[asset.id]);
    const pillarBreadth = new Array(n).fill(null);
    if (breadthEntry) {
      const b20 = breadthEntry.gt20 || [];
      const b50 = breadthEntry.gt50 || [];
      for (let i = 0; i < n; i++) {
        const v20 = isNum(b20[i]) ? clamp(b20[i], 0, 100) : null;
        const v50 = isNum(b50[i]) ? clamp(b50[i], 0, 100) : null;
        pillarBreadth[i] = avgNullable([v20, v50]);
      }
    }

    // Pillar 5: Crédit / Safe-Haven (20d change in HY OAS inverted: widening => Fear)
    const creditRaw = dataset.macro && asset.creditKey ? dataset.macro[asset.creditKey] : null;
    const pillarCredit = new Array(n).fill(null);
    if (creditRaw) {
      const creditChg20 = new Array(n).fill(null);
      for (let i = 20; i < n; i++) {
        if (isNum(creditRaw[i]) && isNum(creditRaw[i - 20])) {
          creditChg20[i] = creditRaw[i] - creditRaw[i - 20];
        }
      }
      const pCreditChgInv = rollingPercentileRank(creditChg20, win, true);
      const pCreditLvlInv = rollingPercentileRank(creditRaw, win, true);
      for (let i = 0; i < n; i++) {
        pillarCredit[i] = avgNullable([pCreditChgInv[i], pCreditLvlInv[i]]);
      }
    }

    // Composite score with automatic weight redistribution for missing pillars
    const score = new Array(n).fill(null);
    const activePillarsCount = new Array(n).fill(0);
    const pillarKeys = ['momentum', 'excess', 'volatility', 'breadth', 'credit'];
    const pillarMap = {
      momentum: pillarMomentum,
      excess: pillarExcess,
      volatility: pillarVolatility,
      breadth: pillarBreadth,
      credit: pillarCredit,
    };

    for (let i = 0; i < n; i++) {
      let wSum = 0;
      let valSum = 0;
      let count = 0;
      for (const k of pillarKeys) {
        const w = Number(weights[k]) || 0;
        const v = pillarMap[k][i];
        if (w > 0 && isNum(v)) {
          wSum += w;
          valSum += w * v;
          count++;
        }
      }
      if (wSum > 0 && count >= 2) {
        score[i] = clamp(valSum / wSum, 0, 100);
        activePillarsCount[i] = count;
      }
    }

    // Double-level alert state machine (strictly causal)
    // States:
    //   'BUY_CONFIRMED'  : score[t-1] < fearTh && score[t] >= fearTh
    //   'SELL_CONFIRMED' : score[t-1] > greedTh && score[t] <= greedTh
    //   'PRE_BUY'        : score[t] < fearTh
    //   'PRE_SELL'       : score[t] > greedTh
    //   'NEUTRAL'        : otherwise
    const alerts = new Array(n).fill('NEUTRAL');
    for (let i = 0; i < n; i++) {
      const s = score[i];
      if (!isNum(s)) continue;
      const prev = i > 0 ? score[i - 1] : null;

      if (isNum(prev) && prev < fearTh && s >= fearTh) {
        alerts[i] = 'BUY_CONFIRMED';
      } else if (isNum(prev) && prev > greedTh && s <= greedTh) {
        alerts[i] = 'SELL_CONFIRMED';
      } else if (s < fearTh) {
        alerts[i] = 'PRE_BUY';
      } else if (s > greedTh) {
        alerts[i] = 'PRE_SELL';
      } else {
        alerts[i] = 'NEUTRAL';
      }
    }

    // Latest snapshot metrics
    let lastIdx = -1;
    for (let i = n - 1; i >= 0; i--) {
      if (isNum(prices[i]) && isNum(score[i])) {
        lastIdx = i;
        break;
      }
    }

    const latest = lastIdx >= 0 ? {
      idx: lastIdx,
      date: dates[lastIdx],
      price: prices[lastIdx],
      perf5d: lastIdx >= 5 && isNum(prices[lastIdx - 5]) ? (prices[lastIdx] / prices[lastIdx - 5] - 1) * 100 : null,
      perf20d: lastIdx >= 20 && isNum(prices[lastIdx - 20]) ? (prices[lastIdx] / prices[lastIdx - 20] - 1) * 100 : null,
      score: score[lastIdx],
      scoreDelta5d: lastIdx >= 5 && isNum(score[lastIdx - 5]) ? score[lastIdx] - score[lastIdx - 5] : null,
      alert: alerts[lastIdx],
      pillars: {
        momentum: pillarMomentum[lastIdx],
        excess: pillarExcess[lastIdx],
        volatility: pillarVolatility[lastIdx],
        breadth: pillarBreadth[lastIdx],
        credit: pillarCredit[lastIdx],
      },
      activePillars: activePillarsCount[lastIdx],
      hasOwnBreadth,
    } : null;

    return {
      asset,
      dates,
      prices,
      ma20,
      ma50,
      rsi14,
      vol10,
      vol60,
      pillars: pillarMap,
      score,
      alerts,
      latest,
    };
  }

  function computeAll(universe, dataset, params) {
    const results = {};
    for (const asset of universe) {
      if (dataset.prices && dataset.prices[asset.id]) {
        results[asset.id] = computeAssetSeries(asset, dataset, params);
      }
    }
    return results;
  }

  function getRegimeInfo(score, fearTh, greedTh) {
    if (!isNum(score)) return { label: 'N/A', tone: 'neutral' };
    if (score < fearTh) return { label: 'Peur extrême', tone: 'buy' };
    if (score < 42) return { label: 'Peur', tone: 'buy-soft' };
    if (score <= 58) return { label: 'Neutre', tone: 'neutral' };
    if (score <= greedTh) return { label: 'Avidité', tone: 'sell-soft' };
    return { label: 'Avidité extrême', tone: 'sell' };
  }

  function getAlertMeta(alert) {
    switch (alert) {
      case 'BUY_CONFIRMED':
        return { label: 'ACHAT CONFIRMÉ', short: 'Achat Conf.', cls: 'badge-buy-confirmed' };
      case 'PRE_BUY':
        return { label: 'Pré-alerte Achat', short: 'Pré-Achat', cls: 'badge-pre-buy' };
      case 'SELL_CONFIRMED':
        return { label: 'VENTE CONFIRMÉE', short: 'Vente Conf.', cls: 'badge-sell-confirmed' };
      case 'PRE_SELL':
        return { label: 'Pré-alerte Vente', short: 'Pré-Vente', cls: 'badge-pre-sell' };
      default:
        return { label: 'Neutre', short: 'Neutre', cls: 'badge-neutral' };
    }
  }

  const MTSEngine = {
    sma,
    rollingStd,
    roc,
    rsi,
    donchianPos,
    realizedVol,
    rollingPercentileRank,
    computeAssetSeries,
    computeAll,
    getRegimeInfo,
    getAlertMeta,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSEngine;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.Engine = MTSEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
