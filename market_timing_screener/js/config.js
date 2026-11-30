/* global window, module */
(function (root) {
  'use strict';

  const GICS_SECTORS = [
    { key: 'IT', name: 'Technologies de l\'info', shortName: 'Tech', usTicker: 'S5INFT Index', euTicker: 'MXEU0IT Index' },
    { key: 'FIN', name: 'Financières', shortName: 'Financières', usTicker: 'S5FINL Index', euTicker: 'MXEU0FN Index' },
    { key: 'HC', name: 'Santé', shortName: 'Santé', usTicker: 'S5HLTH Index', euTicker: 'MXEU0HC Index' },
    { key: 'CD', name: 'Conso. Discrétionnaire', shortName: 'Conso. Discr.', usTicker: 'S5COND Index', euTicker: 'MXEU0CD Index' },
    { key: 'COMM', name: 'Services de Comm.', shortName: 'Comm.', usTicker: 'S5TELS Index', euTicker: 'MXEU0TC Index' },
    { key: 'IND', name: 'Industrie', shortName: 'Industrie', usTicker: 'S5INDU Index', euTicker: 'MXEU0IN Index' },
    { key: 'CS', name: 'Conso. de Base', shortName: 'Conso. Base', usTicker: 'S5CONS Index', euTicker: 'MXEU0CS Index' },
    { key: 'EN', name: 'Énergie', shortName: 'Énergie', usTicker: 'S5ENRS Index', euTicker: 'MXEU0EN Index' },
    { key: 'UTIL', name: 'Services aux Collectivités', shortName: 'Utilities', usTicker: 'S5UTIL Index', euTicker: 'MXEU0UT Index' },
    { key: 'RE', name: 'Immobilier', shortName: 'Immobilier', usTicker: 'S5RLST Index', euTicker: 'SX86P Index' },
    { key: 'MAT', name: 'Matériaux', shortName: 'Matériaux', usTicker: 'S5MATR Index', euTicker: 'MXEU0MT Index' },
  ];

  const FLAGSHIP_INDICES = [
    { id: 'SPX', name: 'S&P 500', ticker: 'SPX Index', region: 'US', kind: 'index', gicsKey: null, volKey: 'VIX', creditKey: 'US_HY_OAS' },
    { id: 'SX5P', name: 'STOXX Europe 50', ticker: 'SX5P Index', region: 'EU', kind: 'index', gicsKey: null, volKey: 'V2X', creditKey: 'EU_HY_OAS' },
    { id: 'SXXP', name: 'STOXX Europe 600', ticker: 'SXXP Index', region: 'EU', kind: 'index', gicsKey: null, volKey: 'V2X', creditKey: 'EU_HY_OAS' },
  ];

  function buildUniverse() {
    const assets = [...FLAGSHIP_INDICES];
    for (const s of GICS_SECTORS) {
      assets.push({
        id: 'US_' + s.key,
        name: 'S&P 500 ' + s.name,
        shortName: s.shortName,
        ticker: s.usTicker,
        region: 'US',
        kind: 'sector',
        gicsKey: s.key,
        volKey: 'VIX',
        creditKey: 'US_HY_OAS',
      });
    }
    for (const s of GICS_SECTORS) {
      assets.push({
        id: 'EU_' + s.key,
        name: 'Europe ' + s.name,
        shortName: s.shortName,
        ticker: s.euTicker,
        region: 'EU',
        kind: 'sector',
        gicsKey: s.key,
        volKey: 'V2X',
        creditKey: 'EU_HY_OAS',
      });
    }
    return assets;
  }

  const UNIVERSE = buildUniverse();

  const MACRO_SERIES = [
    { key: 'VIX', name: 'CBOE VIX (Vol. implicite US)', ticker: 'VIX Index', region: 'US', role: 'vol' },
    { key: 'V2X', name: 'VSTOXX (Vol. implicite Europe)', ticker: 'V2X Index', region: 'EU', role: 'vol' },
    { key: 'US_HY_OAS', name: 'US High Yield OAS', ticker: 'LF98OAS Index', region: 'US', role: 'credit' },
    { key: 'EU_HY_OAS', name: 'Europe High Yield OAS', ticker: 'LP01OAS Index', region: 'EU', role: 'credit' },
  ];

  const DEFAULT_PARAMS = {
    fearThreshold: 25,
    greedThreshold: 75,
    percentileWindow: 126, // ~6 mois de bourse
    weights: {
      momentum: 25,
      excess: 25,
      volatility: 20,
      breadth: 15,
      credit: 15,
    },
  };

  const PILLAR_META = [
    { key: 'momentum', label: 'Momentum / Tendance CT', shortLabel: 'Mom.', desc: 'Écart MM20/MM50 + ROC 10j' },
    { key: 'excess', label: 'Distance / Excès', shortLabel: 'Excès', desc: 'RSI(14) + Z-score 20j + Donchian 20j' },
    { key: 'volatility', label: 'Volatilité & Stress', shortLabel: 'Vol.', desc: 'VIX/V2X et ratio Vol 10j/60j (inversé)' },
    { key: 'breadth', label: 'Breadth (% > MM)', shortLabel: 'Breadth', desc: '% membres > MM20 & MM50 (Bloomberg)' },
    { key: 'credit', label: 'Crédit / Safe-Haven', shortLabel: 'Crédit', desc: 'Variation 20j spreads HY US/EU (inversé)' },
  ];

  function normalizeHeader(str) {
    return String(str || '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, ' ')
      .replace(/['’]/g, '');
  }

  function buildColumnLookup() {
    const map = {};
    for (const a of UNIVERSE) {
      map[normalizeHeader(a.id)] = a.id;
      map[normalizeHeader(a.ticker)] = a.id;
      map[normalizeHeader(a.ticker.replace(/\s+INDEX$/i, ''))] = a.id;
      map[normalizeHeader(a.name)] = a.id;
    }
    for (const m of MACRO_SERIES) {
      map[normalizeHeader(m.key)] = m.key;
      map[normalizeHeader(m.ticker)] = m.key;
      map[normalizeHeader(m.ticker.replace(/\s+INDEX$/i, ''))] = m.key;
    }
    // Common Bloomberg aliases
    map['SPX'] = 'SPX';
    map['S&P 500'] = 'SPX';
    map['SX5P'] = 'SX5P';
    map['STOXX EUROPE 50'] = 'SX5P';
    map['STOXX 50'] = 'SX5P';
    map['SXXP'] = 'SXXP';
    map['STOXX EUROPE 600'] = 'SXXP';
    map['STOXX 600'] = 'SXXP';
    map['VIX'] = 'VIX';
    map['V2X'] = 'V2X';
    map['VSTOXX'] = 'V2X';
    map['LF98OAS'] = 'US_HY_OAS';
    map['CDX HY'] = 'US_HY_OAS';
    map['LP01OAS'] = 'EU_HY_OAS';
    map['ITRAXX XOVER'] = 'EU_HY_OAS';
    map['MXEU0RE INDEX'] = 'EU_RE';
    map['MXEU0RE'] = 'EU_RE';
    return map;
  }

  const MTSConfig = {
    GICS_SECTORS,
    FLAGSHIP_INDICES,
    UNIVERSE,
    MACRO_SERIES,
    DEFAULT_PARAMS,
    PILLAR_META,
    normalizeHeader,
    COLUMN_LOOKUP: buildColumnLookup(),
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSConfig;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.Config = MTSConfig;
  }
})(typeof window !== 'undefined' ? window : globalThis);
