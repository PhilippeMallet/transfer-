/* global window, module */
(function (root) {
  'use strict';

  // Deterministic PRNG (Mulberry32) so demo mode is 100% reproducible
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randNormal(rng) {
    const u1 = Math.max(1e-9, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  function generateTradingDates(count, endDateStr) {
    const dates = [];
    const end = new Date(endDateStr + 'T00:00:00Z');
    const cur = new Date(end);
    while (dates.length < count) {
      const dow = cur.getUTCDay();
      if (dow !== 0 && dow !== 6) {
        dates.push(cur.toISOString().slice(0, 10));
      }
      cur.setUTCDate(cur.getUTCDate() - 1);
    }
    return dates.reverse();
  }

  function generateDemoDataset(Config) {
    const rng = mulberry32(20261130);
    const n = 520; // ~2 ans de séances
    const dates = generateTradingDates(n, '2026-11-27');

    // Macro regime cycle (mix of smooth risk-on waves + 4 sharp short-term selloffs + recoveries)
    const usFactor = new Array(n).fill(0);
    const euFactor = new Array(n).fill(0);
    const stressUS = new Array(n).fill(0);
    const stressEU = new Array(n).fill(0);

    const shockCenters = [95, 215, 340, 465];
    for (let i = 0; i < n; i++) {
      let waveUS = 0.00045 + 0.0005 * Math.sin(i / 28);
      let waveEU = 0.00032 + 0.00055 * Math.sin(i / 31 + 0.6);
      let sUS = 0;
      let sEU = 0;

      for (const c of shockCenters) {
        const d = i - c;
        if (d >= -12 && d <= 2) {
          // Sharp selloff phase
          const intensity = Math.exp(-Math.pow((d + 4) / 6, 2));
          waveUS -= 0.0095 * intensity;
          waveEU -= 0.0085 * intensity;
          sUS += 14 * intensity;
          sEU += 13 * intensity;
        } else if (d > 2 && d <= 22) {
          // Contrarian rebound phase
          const rebound = Math.exp(-Math.pow((d - 9) / 7, 2));
          waveUS += 0.0068 * rebound;
          waveEU += 0.0062 * rebound;
          sUS -= 4 * rebound;
          sEU -= 3.5 * rebound;
        }
      }

      // Add a mild euphoric melt-up before end so both extremes show up in the screener
      if (i > n - 25 && i < n - 6) {
        waveUS += 0.0038;
        waveEU -= 0.0022;
      }

      const zCommon = randNormal(rng);
      const zUS = randNormal(rng);
      const zEU = randNormal(rng);
      usFactor[i] = waveUS + 0.0065 * zCommon + 0.0045 * zUS;
      euFactor[i] = waveEU + 0.0060 * zCommon + 0.0048 * zEU;
      stressUS[i] = sUS;
      stressEU[i] = sEU;
    }

    const prices = {};
    const startPrices = {
      SPX: 4850,
      SX5P: 4280,
      SXXP: 482,
    };

    const sectorBetas = {
      IT: 1.35, FIN: 1.15, HC: 0.72, CD: 1.25, COMM: 1.18,
      IND: 1.08, CS: 0.60, EN: 0.95, UTIL: 0.58, RE: 0.85, MAT: 1.05,
    };

    for (const asset of Config.UNIVERSE) {
      const arr = new Array(n);
      let p = startPrices[asset.id] || (asset.region === 'US' ? 800 + Math.floor(rng() * 1400) : 250 + Math.floor(rng() * 450));
      const beta = asset.gicsKey ? (sectorBetas[asset.gicsKey] || 1.0) : 1.0;
      const phaseShift = rng() * Math.PI * 2;
      const alphaDrift = (rng() - 0.48) * 0.0004;

      // Give a few sectors distinct current states (some oversold, some overbought) for rich heatmap demo
      const lateTilt = asset.gicsKey === 'EN' || asset.gicsKey === 'MAT' || asset.gicsKey === 'RE'
        ? -0.0045
        : (asset.gicsKey === 'IT' || asset.gicsKey === 'COMM' || asset.gicsKey === 'FIN' ? 0.0035 : 0);

      arr[0] = p;
      for (let i = 1; i < n; i++) {
        const fac = asset.region === 'US' ? usFactor[i] : euFactor[i];
        const sectorWave = asset.kind === 'sector' ? 0.0008 * Math.sin(i / 18 + phaseShift) : 0;
        const idio = (asset.kind === 'sector' ? 0.0062 : 0.0018) * randNormal(rng);
        const tilt = i > n - 18 ? lateTilt : 0;
        const r = beta * fac + sectorWave + alphaDrift + idio + tilt;
        p = Math.max(10, p * (1 + r));
        arr[i] = Number(p.toFixed(2));
      }
      prices[asset.id] = arr;
    }

    // Macro series: VIX, V2X, US_HY_OAS, EU_HY_OAS
    const vix = new Array(n);
    const v2x = new Array(n);
    const usHy = new Array(n);
    const euHy = new Array(n);
    vix[0] = 15.2;
    v2x[0] = 16.4;
    usHy[0] = 345;
    euHy[0] = 375;

    for (let i = 1; i < n; i++) {
      vix[i] = Number(Math.max(10.5, Math.min(48, vix[i - 1] * 0.88 + (15.5 + stressUS[i]) * 0.12 - usFactor[i] * 140 + randNormal(rng) * 0.65)).toFixed(2));
      v2x[i] = Number(Math.max(11.0, Math.min(50, v2x[i - 1] * 0.88 + (16.8 + stressEU[i]) * 0.12 - euFactor[i] * 135 + randNormal(rng) * 0.65)).toFixed(2));
      usHy[i] = Number(Math.max(260, Math.min(680, usHy[i - 1] * 0.94 + (340 + stressUS[i] * 9) * 0.06 - usFactor[i] * 420 + randNormal(rng) * 3.5)).toFixed(1));
      euHy[i] = Number(Math.max(280, Math.min(720, euHy[i - 1] * 0.94 + (370 + stressEU[i] * 9.5) * 0.06 - euFactor[i] * 400 + randNormal(rng) * 3.8)).toFixed(1));
    }

    // Breadth for flagship indices (derived realistically from sector price vs MA20/MA50)
    const breadth = {};
    function buildBreadth(region, targetIds) {
      const sectorIds = Config.UNIVERSE.filter((a) => a.region === region && a.kind === 'sector').map((a) => a.id);
      const gt20 = new Array(n).fill(null);
      const gt50 = new Array(n).fill(null);
      for (let i = 50; i < n; i++) {
        let c20 = 0;
        let c50 = 0;
        for (const sid of sectorIds) {
          const pArr = prices[sid];
          let s20 = 0;
          let s50 = 0;
          for (let j = i - 19; j <= i; j++) s20 += pArr[j];
          for (let j = i - 49; j <= i; j++) s50 += pArr[j];
          if (pArr[i] > s20 / 20) c20++;
          if (pArr[i] > s50 / 50) c50++;
        }
        const noise20 = (rng() - 0.5) * 6;
        const noise50 = (rng() - 0.5) * 5;
        gt20[i] = Number(Math.max(4, Math.min(96, (c20 / sectorIds.length) * 100 + noise20)).toFixed(1));
        gt50[i] = Number(Math.max(6, Math.min(95, (c50 / sectorIds.length) * 100 + noise50)).toFixed(1));
      }
      for (const tid of targetIds) {
        breadth[tid] = { gt20, gt50 };
      }
    }

    buildBreadth('US', ['SPX']);
    buildBreadth('EU', ['SX5P', 'SXXP']);

    return {
      sourceName: 'Données Démo (2 ans simulés US & Europe)',
      isDemo: true,
      dates,
      prices,
      macro: {
        VIX: vix,
        V2X: v2x,
        US_HY_OAS: usHy,
        EU_HY_OAS: euHy,
      },
      breadth,
    };
  }

  const MTSDemo = {
    generateDemoDataset,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSDemo;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.Demo = MTSDemo;
  }
})(typeof window !== 'undefined' ? window : globalThis);
