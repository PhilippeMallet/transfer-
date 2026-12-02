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

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // Exact inclusive Mon-Fri weekday generator (matches Bloomberg 2021-01-01 -> 2026-12-01 = 1543 sessions)
  function generateWeekdaysBetween(startDateStr, endDateStr) {
    const dates = [];
    const cur = new Date(startDateStr + 'T00:00:00Z');
    const end = new Date(endDateStr + 'T00:00:00Z');
    while (cur <= end) {
      const dow = cur.getUTCDay();
      if (dow !== 0 && dow !== 6) {
        dates.push(cur.toISOString().slice(0, 10));
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return dates;
  }

  // Piecewise-linear interpolation along anchor knots [(idx, value), ...]
  function interpAnchors(idx, anchors) {
    if (idx <= anchors[0][0]) return anchors[0][1];
    const last = anchors[anchors.length - 1];
    if (idx >= last[0]) return last[1];
    for (let k = 0; k < anchors.length - 1; k++) {
      const [x0, y0] = anchors[k];
      const [x1, y1] = anchors[k + 1];
      if (idx >= x0 && idx <= x1) {
        const t = x1 > x0 ? (idx - x0) / (x1 - x0) : 0;
        return y0 + t * (y1 - y0);
      }
    }
    return last[1];
  }

  function generateDemoDataset(Config) {
    const rng = mulberry32(20261201);
    const dates = generateWeekdaysBetween('2021-01-01', '2026-12-01');
    const n = dates.length; // 1543 sessions; index 261 = '2022-01-03'

    const usFactor = new Array(n).fill(0);
    const euFactor = new Array(n).fill(0);
    const aiFactor = new Array(n).fill(0);
    const stressUS = new Array(n).fill(0);
    const stressEU = new Array(n).fill(0);
    const ratePulseUS = new Array(n).fill(0);
    const ratePulseEU = new Array(n).fill(0);

    // 8 macroeconomic shock episodes across 2021-2026 (Gaussian selloff + contrarian rebound)
    const shocks = [
      { c: 190, depthUS: 0.0068, depthEU: 0.0062, rebUS: 0.0052, rebEU: 0.0048, sUS: 9,  sEU: 8,  rUS: 0.010,  rEU: 0.008 },  // Sep 2021 mild dip
      { c: 300, depthUS: 0.0110, depthEU: 0.0140, rebUS: 0.0072, rebEU: 0.0082, sUS: 17, sEU: 24, rUS: 0.025,  rEU: 0.022 },  // Feb-Mar 2022 war / rates
      { c: 380, depthUS: 0.0125, depthEU: 0.0110, rebUS: 0.0078, rebEU: 0.0068, sUS: 18, sEU: 17, rUS: 0.032,  rEU: 0.028 },  // Jun 2022 CPI / rates
      { c: 455, depthUS: 0.0120, depthEU: 0.0115, rebUS: 0.0088, rebEU: 0.0082, sUS: 19, sEU: 20, rUS: 0.028,  rEU: 0.026 },  // Sep-Oct 2022 bear trough
      { c: 725, depthUS: 0.0088, depthEU: 0.0082, rebUS: 0.0075, rebEU: 0.0065, sUS: 12, sEU: 12, rUS: 0.024,  rEU: 0.018 },  // Oct 2023 yield spike
      { c: 935, depthUS: 0.0115, depthEU: 0.0100, rebUS: 0.0085, rebEU: 0.0075, sUS: 21, sEU: 16, rUS: -0.022, rEU: -0.016 }, // Aug 2024 acute vol spike
      { c: 1110, depthUS: 0.0160, depthEU: 0.0145, rebUS: 0.0115, rebEU: 0.0100, sUS: 30, sEU: 26, rUS: -0.015, rEU: -0.012 }, // Apr 2025 tariff / vol shock
      { c: 1365, depthUS: 0.0105, depthEU: 0.0095, rebUS: 0.0082, rebEU: 0.0076, sUS: 16, sEU: 15, rUS: 0.018,  rEU: 0.014 }, // Spring 2026 shock
    ];

    for (let i = 0; i < n; i++) {
      let driftUS;
      let driftEU;
      let volScale;
      let baseStressUS = 0;
      let baseStressEU = 0;
      let aiAmp;
      let aiDrift = 0;

      if (i < 261) {
        // 2021: calm bull (warmup year)
        driftUS = 0.00072;
        driftEU = 0.00058;
        volScale = 0.82;
        aiAmp = 0.0020;
      } else if (i <= 520) {
        // 2022: rate/credit bear market
        driftUS = -0.00070;
        driftEU = -0.00045;
        volScale = 1.28;
        baseStressUS = 4.5;
        baseStressEU = 5.5;
        aiAmp = 0.0030;
        aiDrift = -0.00025;
      } else if (i <= 780) {
        // 2023: disinflation recovery + AI ignition
        driftUS = 0.00055;
        driftEU = 0.00025;
        volScale = 0.88;
        aiAmp = 0.0045;
        aiDrift = 0.00070;
      } else if (i <= 1042) {
        // 2024: bull market + Aug vol spike
        driftUS = 0.00055;
        driftEU = 0.00018;
        volScale = 0.85;
        aiAmp = 0.0062;
        aiDrift = 0.00045;
      } else if (i <= 1303) {
        // 2025: Apr tariff shock + H2 recovery
        driftUS = 0.00038;
        driftEU = 0.00032;
        volScale = 1.02;
        aiAmp = 0.0075;
        aiDrift = 0.00035;
      } else {
        // 2026: AI cross-sector bull run & defensive rotation
        driftUS = 0.00022;
        driftEU = 0.00024;
        volScale = 0.90;
        aiAmp = 0.0115;
        aiDrift = 0.00030;
      }

      let waveUS = driftUS + 0.00055 * Math.sin(i / 28);
      let waveEU = driftEU + 0.00058 * Math.sin(i / 31 + 0.55);
      let sUS = baseStressUS;
      let sEU = baseStressEU;
      let rpUS = 0;
      let rpEU = 0;

      for (const sh of shocks) {
        const d = i - sh.c;
        if (d >= -16 && d <= 2) {
          const intensity = Math.exp(-Math.pow((d + 5) / 6.5, 2));
          waveUS -= sh.depthUS * intensity;
          waveEU -= sh.depthEU * intensity;
          sUS += sh.sUS * intensity;
          sEU += sh.sEU * intensity;
          rpUS += sh.rUS * intensity;
          rpEU += sh.rEU * intensity;
        } else if (d > 2 && d <= 24) {
          const rebound = Math.exp(-Math.pow((d - 10) / 7.5, 2));
          waveUS += sh.rebUS * rebound;
          waveEU += sh.rebEU * rebound;
          sUS -= Math.min(sUS, 3.5 * rebound);
          sEU -= Math.min(sEU, 3.2 * rebound);
        }
      }

      const zCommon = randNormal(rng);
      const zUS = randNormal(rng);
      const zEU = randNormal(rng);
      const zAI = randNormal(rng);

      usFactor[i] = waveUS + volScale * (0.0068 * zCommon + 0.0044 * zUS);
      euFactor[i] = waveEU + volScale * (0.0064 * zCommon + 0.0046 * zEU);
      aiFactor[i] = aiDrift + aiAmp * zAI;
      stressUS[i] = Math.max(0, sUS);
      stressEU[i] = Math.max(0, sEU);
      ratePulseUS[i] = rpUS;
      ratePulseEU[i] = rpEU;
    }

    // 10Y Sovereign Yields (US10Y, DE10Y) in percentage points
    const us10yAnchors = [
      [0, 0.92], [260, 1.52], [460, 4.20], [580, 3.85], [730, 4.90],
      [950, 3.88], [1080, 4.55], [1304, 4.18], [1542, 5.02],
    ];
    const de10yAnchors = [
      [0, -0.57], [260, -0.18], [460, 2.35], [580, 2.50], [730, 2.92],
      [950, 2.04], [1080, 2.36], [1304, 2.85], [1542, 3.32],
    ];

    const us10y = new Array(n);
    const de10y = new Array(n);
    const dUs10y = new Array(n).fill(0);
    const dDe10y = new Array(n).fill(0);
    us10y[0] = 0.92;
    de10y[0] = -0.57;

    for (let i = 1; i < n; i++) {
      const zRC = randNormal(rng);
      const zRUS = randNormal(rng);
      const zRDE = randNormal(rng);
      const tgtUS = interpAnchors(i, us10yAnchors);
      const tgtDE = interpAnchors(i, de10yAnchors);

      const nextUS = clamp(
        us10y[i - 1] + 0.045 * (tgtUS - us10y[i - 1]) + ratePulseUS[i] + 0.036 * zRC + 0.024 * zRUS,
        0.85,
        5.35
      );
      const nextDE = clamp(
        de10y[i - 1] + 0.045 * (tgtDE - de10y[i - 1]) + ratePulseEU[i] + 0.030 * zRC + 0.020 * zRDE,
        -0.65,
        3.70
      );
      us10y[i] = Number(nextUS.toFixed(4));
      de10y[i] = Number(nextDE.toFixed(4));
      dUs10y[i] = us10y[i] - us10y[i - 1];
      dDe10y[i] = de10y[i] - de10y[i - 1];
    }

    // 25 Equity Price Series initialized at realistic Jan 2021 Bloomberg levels
    const prices = {};
    const startPrices = {
      SPX: 3756.07,
      SX5P: 3108.30,
      SXXP: 399.03,
      US_IT: 2291.28,
      US_FIN: 490.43,
      US_HC: 1323.97,
      US_CD: 1302.56,
      US_COMM: 221.92,
      US_IND: 749.55,
      US_CS: 696.32,
      US_EN: 286.14,
      US_UTIL: 319.07,
      US_RE: 227.89,
      US_MAT: 455.71,
      EU_IT: 147.82,
      EU_FIN: 109.45,
      EU_HC: 281.63,
      EU_CD: 171.24,
      EU_COMM: 103.56,
      EU_IND: 288.40,
      EU_CS: 277.15,
      EU_EN: 112.88,
      EU_UTIL: 162.40,
      EU_RE: 185.12,
      EU_MAT: 298.35,
    };

    const sectorBetas = {
      IT: 1.28, FIN: 1.12, HC: 0.72, CD: 1.22, COMM: 1.14,
      IND: 1.08, CS: 0.62, EN: 0.92, UTIL: 0.60, RE: 0.86, MAT: 1.04,
    };

    // Authentic 2026 AI cross-sector factor loadings (positive AI cluster vs defensive rotation)
    const aiLoadings = {
      SPX: 0.20,
      SX5P: 0.12,
      SXXP: 0.14,
      US_IT: 1.00,
      EU_IT: 0.85,
      US_IND: 0.64,
      US_CD: 0.60,
      US_COMM: 0.58,
      EU_IND: 0.58,
      EU_MAT: 0.28,
      US_MAT: 0.24,
      EU_FIN: 0.22,
      US_FIN: 0.12,
      EU_CD: 0.12,
      US_CS: -0.68,
      EU_CS: -0.64,
      EU_HC: -0.36,
      US_HC: -0.32,
      US_UTIL: -0.26,
      EU_EN: -0.26,
      EU_COMM: -0.24,
      US_EN: -0.22,
      US_RE: -0.18,
      EU_UTIL: -0.18,
      EU_RE: -0.14,
    };

    const rateSensitivity = {
      IT: -0.045, RE: -0.065, UTIL: -0.055, CD: -0.030, COMM: -0.025,
      CS: -0.020, HC: -0.015, IND: -0.010, MAT: 0.005, EN: 0.030, FIN: 0.045,
    };

    for (const asset of Config.UNIVERSE) {
      const arr = new Array(n);
      let p = startPrices[asset.id] || (asset.region === 'US' ? 800 + Math.floor(rng() * 1400) : 250 + Math.floor(rng() * 450));
      const baseBeta = asset.gicsKey ? (sectorBetas[asset.gicsKey] || 1.0) : 1.0;
      const aiBeta = aiLoadings[asset.id] != null ? aiLoadings[asset.id] : 0;
      const rSens = asset.gicsKey ? (rateSensitivity[asset.gicsKey] || 0) : -0.015;
      const phaseShift = rng() * Math.PI * 2;
      const alphaDrift = asset.kind === 'sector' ? (rng() - 0.48) * 0.00025 : 0;

      arr[0] = Number(p.toFixed(2));
      for (let i = 1; i < n; i++) {
        const fac = asset.region === 'US' ? usFactor[i] : euFactor[i];
        const dRate = asset.region === 'US' ? dUs10y[i] : dDe10y[i];

        // In 2026, defensive market beta moderates so AI rotation creates genuine negative corr with US_IT
        let effBeta = baseBeta;
        if (i >= 1304 && asset.gicsKey) {
          if (asset.gicsKey === 'CS' || asset.gicsKey === 'HC') {
            effBeta = 0.35 * baseBeta;
          } else if (asset.gicsKey === 'UTIL' || asset.gicsKey === 'RE' || asset.gicsKey === 'EN') {
            effBeta = 0.55 * baseBeta;
          }
        }

        const sectorWave = asset.kind === 'sector' ? 0.00065 * Math.sin(i / 21 + phaseShift) : 0;
        const idioVol = asset.kind === 'sector' ? (i >= 1304 ? 0.0046 : 0.0054) : 0.0014;
        const idio = idioVol * randNormal(rng);
        const rawRet = effBeta * fac + aiBeta * aiFactor[i] + rSens * dRate + sectorWave + alphaDrift + idio;
        const r = clamp(rawRet, -0.14, 0.14);

        p = Math.max(10, p * (1 + r));
        arr[i] = Number(p.toFixed(2));
      }
      prices[asset.id] = arr;
    }

    // All 9 Macro Series in exact Bloomberg units (US_HY_OAS & EU_HY_OAS strictly in % points!)
    const vix = new Array(n);
    const vix3m = new Array(n);
    const v2x = new Array(n);
    const usHy = new Array(n);
    const euHy = new Array(n);
    const spw = new Array(n);
    const skew = new Array(n);

    vix[0] = 22.50;
    let termSpread = 2.60;
    vix3m[0] = 25.10;
    v2x[0] = 23.20;
    usHy[0] = 3.58;
    euHy[0] = 3.60;
    spw[0] = 5182.00;
    skew[0] = 147.50;

    for (let i = 1; i < n; i++) {
      const baseVix = i >= 261 && i <= 520 ? 22.8 : (i >= 1043 && i <= 1160 ? 18.8 : 16.4);
      const baseV2x = i >= 261 && i <= 520 ? 24.0 : (i >= 1043 && i <= 1160 ? 19.2 : 17.2);
      const baseUsHy = i >= 261 && i <= 520 ? 4.25 : (i < 261 ? 3.15 : 3.22);
      const baseEuHy = i >= 261 && i <= 520 ? 4.85 : (i < 261 ? 3.30 : 3.52);

      const nextVix = clamp(
        vix[i - 1] * 0.87 + (baseVix + 0.90 * stressUS[i]) * 0.13 - 140 * usFactor[i] + 0.62 * randNormal(rng),
        11.5,
        52.0
      );
      vix[i] = Number(nextVix.toFixed(2));

      // Coupled VIX term structure: contango normally, inverts (VIX > VIX3M) during acute shocks
      const targetSpread = 2.60 - Math.max(0, stressUS[i] - 8) * 0.35 - Math.max(0, nextVix - 27) * 0.25;
      termSpread = termSpread * 0.84 + targetSpread * 0.16 + 0.38 * randNormal(rng);
      const nextVix3m = clamp(nextVix + termSpread, 13.8, 42.0);
      vix3m[i] = Number(nextVix3m.toFixed(2));

      const nextV2x = clamp(
        v2x[i - 1] * 0.87 + (baseV2x + 0.92 * stressEU[i]) * 0.13 - 135 * euFactor[i] + 0.65 * randNormal(rng),
        12.0,
        50.0
      );
      v2x[i] = Number(nextV2x.toFixed(2));

      // US_HY_OAS & EU_HY_OAS in Bloomberg percentage points (~2.5 to ~6.7)
      const nextUsHy = clamp(
        usHy[i - 1] * 0.93 + (baseUsHy + 0.070 * stressUS[i]) * 0.07 - 4.2 * usFactor[i] + 0.045 * randNormal(rng),
        2.45,
        5.95
      );
      usHy[i] = Number(nextUsHy.toFixed(2));

      const nextEuHy = clamp(
        euHy[i - 1] * 0.93 + (baseEuHy + 0.080 * stressEU[i]) * 0.07 - 4.0 * euFactor[i] + 0.050 * randNormal(rng),
        2.60,
        6.75
      );
      euHy[i] = Number(nextEuHy.toFixed(2));

      // SPW (S&P 500 Equal-Weight): tracks SPX with mega-cap AI concentration tilt
      const spxRet = prices.SPX[i - 1] > 0 ? prices.SPX[i] / prices.SPX[i - 1] - 1 : 0;
      const aiTilt = i >= 521 && i <= 1303 ? -0.18 : (i > 1303 ? 0.05 : 0.0);
      const spwRet = clamp(0.92 * spxRet + aiTilt * aiFactor[i] + 0.0022 * randNormal(rng), -0.14, 0.14);
      spw[i] = Number(Math.max(1000, spw[i - 1] * (1 + spwRet)).toFixed(2));

      // SKEW: higher in calm bulls (~145-170), lower in elevated-vol bear markets (~115-135)
      const targetSkew = clamp(156 - (nextVix - 15) * 1.15, 114, 174);
      const nextSkew = clamp(skew[i - 1] * 0.88 + targetSkew * 0.12 + 1.85 * randNormal(rng), 110.0, 182.0);
      skew[i] = Number(nextSkew.toFixed(2));
    }

    // Distinct, zero-null breadth series for SPX, SX5P, SXXP (derived from regional sectors)
    const breadth = {};
    function buildBreadth(region, init20, init50, extraDisp) {
      const sectorIds = Config.UNIVERSE.filter((a) => a.region === region && a.kind === 'sector').map((a) => a.id);
      const gt20 = new Array(n);
      const gt50 = new Array(n);
      gt20[0] = Number(clamp(init20, 2.0, 96.0).toFixed(1));
      gt50[0] = Number(clamp(init50, 3.0, 95.0).toFixed(1));

      for (let i = 1; i < n; i++) {
        const w20 = Math.min(20, i + 1);
        const w50 = Math.min(50, i + 1);
        let c20 = 0;
        let c50 = 0;
        let dist20Sum = 0;
        let dist50Sum = 0;

        for (const sid of sectorIds) {
          const pArr = prices[sid];
          let s20 = 0;
          let s50 = 0;
          for (let j = i - w20 + 1; j <= i; j++) s20 += pArr[j];
          for (let j = i - w50 + 1; j <= i; j++) s50 += pArr[j];
          const ma20 = s20 / w20;
          const ma50 = s50 / w50;
          if (pArr[i] > ma20) c20++;
          if (pArr[i] > ma50) c50++;
          dist20Sum += (pArr[i] / ma20 - 1);
          dist50Sum += (pArr[i] / ma50 - 1);
        }

        const pct20 = (c20 / sectorIds.length) * 100;
        const pct50 = (c50 / sectorIds.length) * 100;
        const meanDist20 = dist20Sum / sectorIds.length;
        const meanDist50 = dist50Sum / sectorIds.length;
        const sig20 = 100 / (1 + Math.exp(-meanDist20 * 55));
        const sig50 = 100 / (1 + Math.exp(-meanDist50 * 40));

        let raw20 = 0.55 * pct20 + 0.45 * sig20 + (rng() - 0.5) * (6.0 + extraDisp);
        let raw50 = 0.55 * pct50 + 0.45 * sig50 + (rng() - 0.5) * (5.0 + extraDisp);

        // Smooth blend from initial breadth during the first 20 / 50 sessions (zero nulls)
        if (i < 20) {
          const alpha20 = i / 20;
          raw20 = (1 - alpha20) * init20 + alpha20 * raw20;
        }
        if (i < 50) {
          const alpha50 = i / 50;
          raw50 = (1 - alpha50) * init50 + alpha50 * raw50;
        }

        gt20[i] = Number(clamp(raw20, 2.0, 96.0).toFixed(1));
        gt50[i] = Number(clamp(raw50, 3.0, 95.0).toFixed(1));
      }

      return { gt20, gt50 };
    }

    breadth.SPX = buildBreadth('US', 68.5, 82.0, 0.0);
    breadth.SX5P = buildBreadth('EU', 54.0, 76.0, 2.0);
    breadth.SXXP = buildBreadth('EU', 65.0, 79.0, 0.5);

    return {
      sourceName: 'Données Démo (2021–2026 simulées US & Europe)',
      isDemo: true,
      dates,
      prices,
      macro: {
        VIX: vix,
        VIX3M: vix3m,
        V2X: v2x,
        US_HY_OAS: usHy,
        EU_HY_OAS: euHy,
        SPW: spw,
        SKEW: skew,
        US10Y: us10y,
        DE10Y: de10y,
      },
      breadth,
      meta: {
        matchedAssetsCount: Config.UNIVERSE.length,
        emptyAssets: [],
        macroCount: 9,
        breadthCount: 3,
        unmatchedColumns: [],
      },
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
