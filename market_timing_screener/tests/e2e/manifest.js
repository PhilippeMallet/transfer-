'use strict';

/**
 * Single source of truth for the Market Timing Screener V4 Opaque-Box E2E Test Suite.
 *
 * Exact counts:
 *  - Tier 1 (Feature Coverage, 14 features x 6):    84 tests (55 node + 29 browser)
 *  - Tier 2 (Boundary & Corner, 14 features >= 5):  80 tests (55 node + 25 browser)
 *  - Tier 3 (Cross-Feature Pairwise):               20 tests (11 node +  9 browser)
 *  - Tier 4 (Real-World PM Scenarios):               8 tests ( 7 composite + 1 browser)
 *  - TOTAL:                                        192 tests
 *
 * runtime values:
 *  - 'node'      : Executed exclusively in Node specs
 *  - 'browser'   : Executed exclusively in Python Playwright headless Chrome specs
 *  - 'composite' : Requires BOTH Node sub-check AND Browser sub-check to PASS
 */

const MANIFEST = [
  // =========================================================================
  // TIER 1 — Isolated Feature Coverage (84 tests: 6 x 14 features)
  // =========================================================================

  // REQ-01 (F02): Causal Math & Statistical Primitives (window.MTS.MathStats)
  { id: 'T1-REQ01-01', tier: 1, req: 'REQ-01', runtime: 'node', title: 'normCdf & Acklam normInv precision (<1e-9) and round-trip parity' },
  { id: 'T1-REQ01-02', tier: 1, req: 'REQ-01', runtime: 'node', title: 'choleskySolve exact SPD solution on 3x3 analytical and 7x7 Ridge systems' },
  { id: 'T1-REQ01-03', tier: 1, req: 'REQ-01', runtime: 'node', title: 'expandingNormalScores causal warmup, monotonicity, and median symmetry' },
  { id: 'T1-REQ01-04', tier: 1, req: 'REQ-01', runtime: 'node', title: 'computeCausalVol positive outputs, IV unit scaling, and exact sqrt(2) horizon scaling' },
  { id: 'T1-REQ01-05', tier: 1, req: 'REQ-01', runtime: 'node', title: 'ledoitWolfShrinkageCov shrinkage identity, symmetry, SPD, and correlation bounds' },
  { id: 'T1-REQ01-06', tier: 1, req: 'REQ-01', runtime: 'node', title: '2-Zone Half-Kelly QP optimality, Spinu/Roncalli Risk Budgeting KKT, PCA, and CurveStats' },

  // REQ-02 (F03): Demo Dataset Alignment & Bloomberg Unit Parity
  { id: 'T1-REQ02-01', tier: 1, req: 'REQ-02', runtime: 'node', title: 'Demo dataset spans 2021-01-01 to 2026-12-01 (~1543 sessions) with full 2021 warmup' },
  { id: 'T1-REQ02-02', tier: 1, req: 'REQ-02', runtime: 'node', title: 'Demo dataset includes all 25 Config.UNIVERSE assets with positive finite prices' },
  { id: 'T1-REQ02-03', tier: 1, req: 'REQ-02', runtime: 'node', title: 'Demo dataset includes all 9 Bloomberg macro series aligned to full date axis' },
  { id: 'T1-REQ02-04', tier: 1, req: 'REQ-02', runtime: 'node', title: 'Demo macro Bloomberg unit parity (HY OAS in % pts, VIX/V2X, SKEW, 10Y yields)' },
  { id: 'T1-REQ02-05', tier: 1, req: 'REQ-02', runtime: 'node', title: 'Demo breadth series (SPX/SX5P/SXXP gt20/gt50 in [0,100]), isDemo flag, and determinism' },
  { id: 'T1-REQ02-06', tier: 1, req: 'REQ-02', runtime: 'node', title: 'BloombergSnapshot loads exact 1543 sessions, 25 prices, 9 macro, 3 breadth, 0 empty' },

  // REQ-03 (F04): Native Offline CSV Parser & French Asset Configuration
  { id: 'T1-REQ03-01', tier: 1, req: 'REQ-03', runtime: 'node', title: 'Config French GICS labels (Collectivités, zero Utilities) and 25/9 universe contract' },
  { id: 'T1-REQ03-02', tier: 1, req: 'REQ-03', runtime: 'node', title: 'Parser.parseCsvText parses International CSV (comma sep, dot decimal, ISO dates)' },
  { id: 'T1-REQ03-03', tier: 1, req: 'REQ-03', runtime: 'node', title: 'Parser.parseCsvText parses Excel FR CSV (UTF-8 BOM, semicolon, comma decimal, DD/MM/YYYY)' },
  { id: 'T1-REQ03-04', tier: 1, req: 'REQ-03', runtime: 'node', title: 'Parser.parseCsvText resolves Bloomberg tickers, SX86P, HY/10Y macro, breadth, and aliases' },
  { id: 'T1-REQ03-05', tier: 1, req: 'REQ-03', runtime: 'node', title: 'Parser.parseFile imports .csv natively offline when global XLSX is undefined' },
  { id: 'T1-REQ03-06', tier: 1, req: 'REQ-03', runtime: 'node', title: 'Parser preserves backward-compatible exports and dual-UMD window.MTS.* registration' },

  // REQ-04 (F05a): Universal 6-Factor Causal GLS-Ridge Engine
  { id: 'T1-REQ04-01', tier: 1, req: 'REQ-04', runtime: 'node', title: 'QuantV4.FEATURE_DEFS exposes 6 synchronous regional features with French metadata' },
  { id: 'T1-REQ04-02', tier: 1, req: 'REQ-04', runtime: 'node', title: 'QuantV4.computeAllV4 completes <5s on 1543d snapshot with 25 assets and dataHealth' },
  { id: 'T1-REQ04-03', tier: 1, req: 'REQ-04', runtime: 'node', title: 'Exact SUMPRODUCT reconciliation (contributions, irHat, muHat = irHat * sigH < 1e-12)' },
  { id: 'T1-REQ04-04', tier: 1, req: 'REQ-04', runtime: 'node', title: 'probPos in (0,1) matches normCdf(irHat) with exact sign parity around 0.5' },
  { id: 'T1-REQ04-05', tier: 1, req: 'REQ-04', runtime: 'node', title: 'Continuous Half-Kelly sizing wRaw = clamp(muHat / (2*sigH^2), 0, 1) with exact 0 when mu<=0' },
  { id: 'T1-REQ04-06', tier: 1, req: 'REQ-04', runtime: 'node', title: 'asset.getFormulaAuditAt(idx) returns 5-step audit with |sumCheckDiff| < 1e-12' },

  // REQ-05 (F05b): CT Entry Timing & Threshold-Free Classification
  { id: 'T1-REQ05-01', tier: 1, req: 'REQ-05', runtime: 'node', title: 'Threshold-free status classes strictly in valid enum and AVOID <=> muHat<=0 && wRaw===0' },
  { id: 'T1-REQ05-02', tier: 1, req: 'REQ-05', runtime: 'node', title: 'Ex-post fwd5 and fwd10 match exact realized forward returns and are null on tail 5/10 days' },
  { id: 'T1-REQ05-03', tier: 1, req: 'REQ-05', runtime: 'node', title: 'ctRegimeStudy reports forward +5j/+10j returns and hit-rates summing to 1282 backtest days' },
  { id: 'T1-REQ05-04', tier: 1, req: 'REQ-05', runtime: 'node', title: 'Asset backtest returns 0%, +Rf, and Buy & Hold curves starting at 100 with drawdowns <= 0' },
  { id: 'T1-REQ05-05', tier: 1, req: 'REQ-05', runtime: 'node', title: 'yearlyReturns covers 2022-2026 and signalLog lists chronological entry/avoidance windows' },
  { id: 'T1-REQ05-06', tier: 1, req: 'REQ-05', runtime: 'node', title: 'Horizon 5j/10j and tranche/weekly execution modes with exact H-day rolling tranche average' },

  // REQ-06 (F06): Exact 2-Zone Long-Only Allocation & Total Avoidance
  { id: 'T1-REQ06-01', tier: 1, req: 'REQ-06', runtime: 'node', title: '2-Zone simplex invariants wUS, wEU, cash in [0,1] and wUS + wEU + cash === 1 across 2022-2026' },
  { id: 'T1-REQ06-02', tier: 1, req: 'REQ-06', runtime: 'node', title: 'Independent QP reconciliation of (wUSRaw, wEURaw) against MathStats.solveTwoZoneHalfKellyQP' },
  { id: 'T1-REQ06-03', tier: 1, req: 'REQ-06', runtime: 'node', title: 'Exact zone avoidance coupling: mu_SPX<=0 => wUS=0, mu_SXXP<=0 => wEU=0, both => cash=1' },
  { id: 'T1-REQ06-04', tier: 1, req: 'REQ-06', runtime: 'node', title: 'zones.corr5dUsEu finite in [-1,1] tracking synchronous 5-day US-EU correlation (>0.50 at end)' },
  { id: 'T1-REQ06-05', tier: 1, req: 'REQ-06', runtime: 'node', title: 'zones.backtest exposes 2-Zone QP (0% & +Rf) vs 50/50 SPX/SXXP B&H with complete stats' },
  { id: 'T1-REQ06-06', tier: 1, req: 'REQ-06', runtime: 'node', title: 'zones.wUSTranche & wEUTranche match H-day rolling tranche smoothing with unit sum' },

  // REQ-07 (F07a): Dynamic 0-22 GICS Sector Selection & Total Avoidance
  { id: 'T1-REQ07-01', tier: 1, req: 'REQ-07', runtime: 'node', title: 'portfolio.sectorIds has 22 GICS sectors and all weight arrays are non-negative length-22' },
  { id: 'T1-REQ07-02', tier: 1, req: 'REQ-07', runtime: 'node', title: 'Portfolio accounting identity sum(weights) === totalEquity and totalEquity + cash === 1' },
  { id: 'T1-REQ07-03', tier: 1, req: 'REQ-07', runtime: 'node', title: 'Dynamic 0-22 sector count (no forced Top 11, no floor) and strict muHat<=0 => weight===0' },
  { id: 'T1-REQ07-04', tier: 1, req: 'REQ-07', runtime: 'node', title: 'Regional budget enforcement: US sector sum <= wUSRaw and EU sector sum <= wEURaw everywhere' },
  { id: 'T1-REQ07-05', tier: 1, req: 'REQ-07', runtime: 'node', title: 'portfolio.getAllocationAt(idx) exposes 22 sectors (w_raw, w_tranche, standalone, corr IA) + Cash' },
  { id: 'T1-REQ07-06', tier: 1, req: 'REQ-07', runtime: 'node', title: 'portfolio.backtest exposes With/Without Anti-Cluster (0% & +Rf), 50/50, EW22, yearly, CT stats' },

  // REQ-08 (F07b): AI Cross-Sector Correlation & Anti-Cluster Risk-Budgeting
  { id: 'T1-REQ08-01', tier: 1, req: 'REQ-08', runtime: 'node', title: 'getCorrelationMatrixAt(idx, 60/126) returns symmetric 22x22 correlation matrix with unit diag' },
  { id: 'T1-REQ08-02', tier: 1, req: 'REQ-08', runtime: 'node', title: 'Ledoit-Wolf shrinkage intensity portfolio.lwDelta finite in [0,1] across 2022-2026' },
  { id: 'T1-REQ08-03', tier: 1, req: 'REQ-08', runtime: 'node', title: 'Active diversification metrics DR >= 1, 1 <= nEffWeights/nEffRC <= K, exact DR formula check' },
  { id: 'T1-REQ08-04', tier: 1, req: 'REQ-08', runtime: 'node', title: 'pc1AbsorptionRaw and pc1AbsorptionRel finite in (0,1] across all backtest sessions' },
  { id: 'T1-REQ08-05', tier: 1, req: 'REQ-08', runtime: 'node', title: 'rollingCorrToUsIt covers 22 sectors with 2026-12-01 AI cluster vs Staples decoupling' },
  { id: 'T1-REQ08-06', tier: 1, req: 'REQ-08', runtime: 'node', title: 'aiClusterWeightRaw/Adjusted bounded by totalEquity and Anti-Cluster visibly reweights active sectors' },

  // REQ-09 (F08): Excel FR & International Auditable CSV Center
  { id: 'T1-REQ09-01', tier: 1, req: 'REQ-09', runtime: 'node', title: 'CsvAudit.formatCsvNumber formats unquoted FR comma, Intl dot, and null safely' },
  { id: 'T1-REQ09-02', tier: 1, req: 'REQ-09', runtime: 'node', title: 'buildDailyAssetAuditCsv exports UTF-8 BOM Excel FR CSV (>=1280 rows, consistent columns)' },
  { id: 'T1-REQ09-03', tier: 1, req: 'REQ-09', runtime: 'node', title: 'buildSectorAllocationCsv exports 22-sector snapshot (+Cash=100%) and 2022-2026 history' },
  { id: 'T1-REQ09-04', tier: 1, req: 'REQ-09', runtime: 'node', title: 'buildSingleDayFormulaSheetCsv (FR) live formulas evaluate independently with |diff| < 1e-4' },
  { id: 'T1-REQ09-05', tier: 1, req: 'REQ-09', runtime: 'node', title: 'buildSingleDayFormulaSheetCsv (Intl) live formulas evaluate independently with |diff| < 1e-4' },
  { id: 'T1-REQ09-06', tier: 1, req: 'REQ-09', runtime: 'node', title: 'buildCorrelationMatrixCsv exports symmetric 22x22 matrix with unit diagonal and <1e-3 parity' },

  // REQ-10 (F09): Native Zero-CDN Canvas/SVG Visualization Engine
  { id: 'T1-REQ10-01', tier: 1, req: 'REQ-10', runtime: 'browser', title: 'window.MTS.ChartsV4 exports all 7 render/destroy APIs with window.Chart undefined' },
  { id: 'T1-REQ10-02', tier: 1, req: 'REQ-10', runtime: 'browser', title: 'renderPriceTimingChart draws non-blank multi-color HiDPI Canvas pixels' },
  { id: 'T1-REQ10-03', tier: 1, req: 'REQ-10', runtime: 'browser', title: 'renderEquityDrawdownChart draws distinct non-blank visuals in equity vs drawdown mode' },
  { id: 'T1-REQ10-04', tier: 1, req: 'REQ-10', runtime: 'browser', title: 'renderWeeklyCalendarHeatmap renders clickable 2022-2026 cells invoking onSelectIdx' },
  { id: 'T1-REQ10-05', tier: 1, req: 'REQ-10', runtime: 'browser', title: 'renderCorrelationMatrix22 renders 22x22 diverging heatmap changing on ai vs region sort' },
  { id: 'T1-REQ10-06', tier: 1, req: 'REQ-10', runtime: 'browser', title: 'renderRollingAiCorrChart & renderAntiClusterComparisonChart render non-blank + destroyAll clean' },

  // REQ-11 (F10): Institutional French 4-Tab Shell & Global Date Replay
  { id: 'T1-REQ11-01', tier: 1, req: 'REQ-11', runtime: 'browser', title: 'App boots cleanly on HTTP with 2021-2026 Bloomberg snapshot, 0 JS errors, exactly 4 French tabs' },
  { id: 'T1-REQ11-02', tier: 1, req: 'REQ-11', runtime: 'browser', title: 'All 4 French navigation tabs switch cleanly with single active panel and 0 errors' },
  { id: 'T1-REQ11-03', tier: 1, req: 'REQ-11', runtime: 'browser', title: 'Global Date Replay spans 03/01/2022-01/12/2026 with prev/next buttons and ArrowLeft/Right' },
  { id: 'T1-REQ11-04', tier: 1, req: 'REQ-11', runtime: 'browser', title: 'Historical shock shortcut buttons (2022/2025/2026) jump Date Replay and update metrics' },
  { id: 'T1-REQ11-05', tier: 1, req: 'REQ-11', runtime: 'browser', title: 'Global controls (Horizon 5j/10j, Tranche/Hebdo, Frais 0/5/10/15 bps) recompute cleanly' },
  { id: 'T1-REQ11-06', tier: 1, req: 'REQ-11', runtime: 'browser', title: 'Demo mode toggle loads 2021-2026 (~1543 sessions, no stale 2 ans text) and restores snapshot' },

  // REQ-12 (F11): Tab 1 — Cockpit Décision CT
  { id: 'T1-REQ12-01', tier: 1, req: 'REQ-12', runtime: 'browser', title: 'Tab 1 global CT verdict banner renders institutional French decision consistent with engine' },
  { id: 'T1-REQ12-02', tier: 1, req: 'REQ-12', runtime: 'browser', title: 'Tab 1 Exposure/Cash gauge displays reconciled Exposure % + Cash % === 100%' },
  { id: 'T1-REQ12-03', tier: 1, req: 'REQ-12', runtime: 'browser', title: 'Tab 1 dynamic sector counter K/22 matches engine and updates across dates with different K' },
  { id: 'T1-REQ12-04', tier: 1, req: 'REQ-12', runtime: 'browser', title: 'Tab 1 displays 3 flagship zone cards (SPX, SX5P, SXXP) with E[r], exposure, and hedge guidance' },
  { id: 'T1-REQ12-05', tier: 1, req: 'REQ-12', runtime: 'browser', title: 'Tab 1 22-sector table shows French labels (Collectivités), w_raw, w_tranche, Corr IA, Cash footer' },
  { id: 'T1-REQ12-06', tier: 1, req: 'REQ-12', runtime: 'browser', title: 'Tab 1 US vs EU 11x2 comparative grid toggles cleanly to 11 paired rows and back' },

  // REQ-13 (F12 & F13): Tabs 2 & 3 — Calendrier/Backtest CT & Corrélation IA
  { id: 'T1-REQ13-01', tier: 1, req: 'REQ-13', runtime: 'browser', title: 'Tab 2 renders 4 CT KPI cards (Qualité, Perf 0%/+Rf, Protection, Exécution) with zero NaN' },
  { id: 'T1-REQ13-02', tier: 1, req: 'REQ-13', runtime: 'browser', title: 'Tab 2 renders clickable 2022-2026 weekly calendar and synchronized Canvas charts' },
  { id: 'T1-REQ13-03', tier: 1, req: 'REQ-13', runtime: 'browser', title: 'Tab 2 renders forward +5j/+10j regime table, 2022-2026 yearly table, and clickable signal log' },
  { id: 'T1-REQ13-04', tier: 1, req: 'REQ-13', runtime: 'browser', title: 'Tab 3 renders 4 AI KPI cards (PC1, N_eff, Top Corrélés US_IT, Cluster IA) reconciled with engine' },
  { id: 'T1-REQ13-05', tier: 1, req: 'REQ-13', runtime: 'browser', title: 'Tab 3 22x22 correlation matrix toggles Cluster IA/Région and 60j/126j with visible re-render' },
  { id: 'T1-REQ13-06', tier: 1, req: 'REQ-13', runtime: 'browser', title: 'Tab 3 renders rolling AI corr chart, Before/After Anti-Cluster chart, and CSV export download' },

  // REQ-14 (F14 & Compliance): Tab 4, Zero-Threshold & Documentation
  { id: 'T1-REQ14-01', tier: 1, req: 'REQ-14', runtime: 'browser', title: 'Tab 4 5-step Formula Inspector "Auditer la séance du JJ/MM/AAAA" reconciles with engine' },
  { id: 'T1-REQ14-02', tier: 1, req: 'REQ-14', runtime: 'browser', title: 'Tab 4 asset selector switches cleanly across SPX, SXXP, US_IT, EU_CS updating all 5 steps' },
  { id: 'T1-REQ14-03', tier: 1, req: 'REQ-14', runtime: 'browser', title: 'Tab 4 Export Center exposes Excel FR/Intl toggle and all 4 CSV buttons trigger valid downloads' },
  { id: 'T1-REQ14-04', tier: 1, req: 'REQ-14', runtime: 'browser', title: 'Tab 4 Data Health Diagnostic displays 25 prices, 9 macro (SPW/SKEW), 6 breadth, 0 #N/A, offline' },
  { id: 'T1-REQ14-05', tier: 1, req: 'REQ-14', runtime: 'browser', title: 'Static V4 source + live 4-Tab DOM audit confirms zero forbidden V1/V2/V3 magic thresholds' },
  { id: 'T1-REQ14-06', tier: 1, req: 'REQ-14', runtime: 'node', title: 'README.md in institutional French documents V4 causal engine, 0% avoidance, Anti-Cluster, offline' },

  // =========================================================================
  // TIER 2 — Boundary, Corner & Negative Cases (80 tests: >=5 x 14 features)
  // =========================================================================

  // REQ-01 boundaries (6)
  { id: 'T2-REQ01-01', tier: 2, req: 'REQ-01', runtime: 'node', title: 'normInv extreme probabilities (0, 1, <0, >1, 1e-15) clamp safely to finite values' },
  { id: 'T2-REQ01-02', tier: 2, req: 'REQ-01', runtime: 'node', title: 'choleskySolve returns null safely on singular, zero, and indefinite matrices' },
  { id: 'T2-REQ01-03', tier: 2, req: 'REQ-01', runtime: 'node', title: 'expandingNormalScores constant ties, short series, null gaps, and zero look-ahead' },
  { id: 'T2-REQ01-04', tier: 2, req: 'REQ-01', runtime: 'node', title: 'computeCausalVol on constant zero-volatility price series produces 0 vol and 0 NaN' },
  { id: 'T2-REQ01-05', tier: 2, req: 'REQ-01', runtime: 'node', title: 'ledoitWolfShrinkageCov T<N rank-deficient SPD, zero returns, and horizon delta monotonicity' },
  { id: 'T2-REQ01-06', tier: 2, req: 'REQ-01', runtime: 'node', title: '2-Zone QP all-negative/single-zone/cap/collinear corners and 1x1 Risk Budgeting' },

  // REQ-02 boundaries (6)
  { id: 'T2-REQ02-01', tier: 2, req: 'REQ-02', runtime: 'node', title: 'Demo dataset contains zero null/NaN/Infinity/non-positive prices and zero negative vols/spreads' },
  { id: 'T2-REQ02-02', tier: 2, req: 'REQ-02', runtime: 'node', title: 'Demo dataset has zero weekend dates and strictly ascending chronological ordering' },
  { id: 'T2-REQ02-03', tier: 2, req: 'REQ-02', runtime: 'node', title: 'Demo dataset exercises genuine avoidance/reduced-exposure regimes under QuantV4' },
  { id: 'T2-REQ02-04', tier: 2, req: 'REQ-02', runtime: 'node', title: 'Holiday carry-forward flat prices on real Bloomberg snapshot produce zero NaN/Infinity' },
  { id: 'T2-REQ02-05', tier: 2, req: 'REQ-02', runtime: 'node', title: 'Bloomberg snapshot edge dates (2021-01-01, 2022-01-03, 2026-12-01) valid with 0 #N/A' },
  { id: 'T2-REQ02-06', tier: 2, req: 'REQ-02', runtime: 'node', title: 'Demo HY OAS unit parity regression guard (median strictly < 20 % pts, never 345 bps)' },

  // REQ-03 boundaries (6)
  { id: 'T2-REQ03-01', tier: 2, req: 'REQ-03', runtime: 'node', title: 'Bloomberg #N/A sentinel cleanup (#N/A N/A, #VALUE!, N/A, -, blank) and causal forward-fill' },
  { id: 'T2-REQ03-02', tier: 2, req: 'REQ-03', runtime: 'node', title: 'French CSV edge formatting (BOM, ;, comma decimal, space thousands, CRLF, quotes, DD/MM/YYYY)' },
  { id: 'T2-REQ03-03', tier: 2, req: 'REQ-03', runtime: 'node', title: 'Partial GICS sector CSV import (SPX + 3 US sectors only, 0 macro/breadth) runs cleanly in V4' },
  { id: 'T2-REQ03-04', tier: 2, req: 'REQ-03', runtime: 'node', title: 'Unsorted reverse-chronological CSV with comment rows sorts ascending cleanly' },
  { id: 'T2-REQ03-05', tier: 2, req: 'REQ-03', runtime: 'node', title: 'Malformed CSV inputs (empty, header-only, unknown tickers) throw clear French Errors' },
  { id: 'T2-REQ03-06', tier: 2, req: 'REQ-03', runtime: 'node', title: 'Offline .xlsx import with XLSX undefined throws graceful French error suggesting .csv' },

  // REQ-04 boundaries (6)
  { id: 'T2-REQ04-01', tier: 2, req: 'REQ-04', runtime: 'node', title: 'Future-data perturbation (u > t) yields bit-exact diff === 0 on all causal outputs at s <= t' },
  { id: 'T2-REQ04-02', tier: 2, req: 'REQ-04', runtime: 'node', title: 'Dataset truncation slice(0, t+1) yields bit-exact diff === 0 vs full dataset at t' },
  { id: 'T2-REQ04-03', tier: 2, req: 'REQ-04', runtime: 'node', title: 'US-EU timezone lead-lag isolation: mutating US macro leaves EU diff === 0 and vice versa' },
  { id: 'T2-REQ04-04', tier: 2, req: 'REQ-04', runtime: 'node', title: 'Missing VIX3M/SPW/SKEW (and all-missing macro+breadth) degrades cleanly with 0 NaN' },
  { id: 'T2-REQ04-05', tier: 2, req: 'REQ-04', runtime: 'node', title: 'Constant zero-volatility price asset yields safe wRaw===0, 0 NaN, healthy peers unaffected' },
  { id: 'T2-REQ04-06', tier: 2, req: 'REQ-04', runtime: 'node', title: 'Strict embargo trainCount(H=5) - trainCount(H=10) === 5, warmup WARMUP, final day null fwd' },

  // REQ-05 boundaries (6)
  { id: 'T2-REQ05-01', tier: 2, req: 'REQ-05', runtime: 'node', title: 'All-negative expected returns crash dataset forces exact status=AVOID and wRaw===0' },
  { id: 'T2-REQ05-02', tier: 2, req: 'REQ-05', runtime: 'node', title: 'Threshold-free continuity around muHat=0+ (tiny positive muHat yields tiny wRaw, no floor cliff)' },
  { id: 'T2-REQ05-03', tier: 2, req: 'REQ-05', runtime: 'node', title: 'Transaction fee bounds (0 vs 50 bps): return(0) >= return(50) while signals stay bit-exact' },
  { id: 'T2-REQ05-04', tier: 2, req: 'REQ-05', runtime: 'node', title: 'Short backtest window (2026-06-01) and short 120d dataset produce valid curves starting at 100' },
  { id: 'T2-REQ05-05', tier: 2, req: 'REQ-05', runtime: 'node', title: 'Zero/negative cash-rate edge stays finite while positive 2022-2026 rates satisfy +Rf > 0%' },
  { id: 'T2-REQ05-06', tier: 2, req: 'REQ-05', runtime: 'node', title: 'Injected 10-day flat holiday price block produces zero NaN/Infinity across vol, Z, curves' },

  // REQ-06 boundaries (6)
  { id: 'T2-REQ06-01', tier: 2, req: 'REQ-06', runtime: 'node', title: 'All-negative 2-Zone expected returns force exact wUSRaw===0, wEURaw===0, cashRaw===1' },
  { id: 'T2-REQ06-02', tier: 2, req: 'REQ-06', runtime: 'node', title: 'Single-zone avoidance (US=0%/EU>0% and EU=0%/US>0%) enforces exact 0 on avoided zone' },
  { id: 'T2-REQ06-03', tier: 2, req: 'REQ-06', runtime: 'node', title: 'Strong bull cap saturation preserves Long-Only simplex wUSRaw + wEURaw <= 1, cash >= 0' },
  { id: 'T2-REQ06-04', tier: 2, req: 'REQ-06', runtime: 'node', title: 'Perfectly collinear SPX===SXXP returns (corr=1) remain finite and feasible without singular crash' },
  { id: 'T2-REQ06-05', tier: 2, req: 'REQ-06', runtime: 'node', title: 'Partial dataset missing SXXP sets wEURaw===0 while US allocation and Cash stay valid' },
  { id: 'T2-REQ06-06', tier: 2, req: 'REQ-06', runtime: 'node', title: 'Tranche smoothing transition from positive to 0% decays monotonically in [0,1] without overshoot' },

  // REQ-07 boundaries (6)
  { id: 'T2-REQ07-01', tier: 2, req: 'REQ-07', runtime: 'node', title: 'All-negative 0/22 total avoidance: activeCountRaw===0, totalEquity===0, cash===1, safe DR' },
  { id: 'T2-REQ07-02', tier: 2, req: 'REQ-07', runtime: 'node', title: 'Single active sector (1/22): activeCountRaw===1, DR===1, nEffWeights===1, nEffRC===1' },
  { id: 'T2-REQ07-03', tier: 2, req: 'REQ-07', runtime: 'node', title: 'Single-zone avoidance sets all 11 sectors of avoided region strictly to 0.0' },
  { id: 'T2-REQ07-04', tier: 2, req: 'REQ-07', runtime: 'node', title: 'Partial 5-sector US-only import sets absent 17 sectors to 0 with sum + cash === 1' },
  { id: 'T2-REQ07-05', tier: 2, req: 'REQ-07', runtime: 'node', title: 'Broad bull dataset with >11 positive sectors achieves activeCountRaw > 11 (zero Top 11 cap)' },
  { id: 'T2-REQ07-06', tier: 2, req: 'REQ-07', runtime: 'node', title: 'Constant zero-vol sector inside 22-sector universe gets 0 weight while active peers stay finite' },

  // REQ-08 boundaries (6)
  { id: 'T2-REQ08-01', tier: 2, req: 'REQ-08', runtime: 'node', title: 'Extreme collinear AI clone stress (5 clones + 1 orthogonal defensive): RB cuts cluster & lifts DR' },
  { id: 'T2-REQ08-02', tier: 2, req: 'REQ-08', runtime: 'node', title: 'Strong negative hedge correlation (-0.7 vs AI cluster) increases DR > 1.3 with valid RB' },
  { id: 'T2-REQ08-03', tier: 2, req: 'REQ-08', runtime: 'node', title: 'Early warmup getCorrelationMatrixAt(10/80, 126) degrades safely without throw or NaN' },
  { id: 'T2-REQ08-04', tier: 2, req: 'REQ-08', runtime: 'node', title: 'Systemic uniform correlation stress (~0.95): pc1AbsorptionRaw > 0.85, DR >= 1, finite lwDelta' },
  { id: 'T2-REQ08-05', tier: 2, req: 'REQ-08', runtime: 'node', title: 'US-EU 5d synchronous correlation (>0.70 US_IT/EU_IT, >0.55 SPX/SXXP) avoids 1d close lag' },
  { id: 'T2-REQ08-06', tier: 2, req: 'REQ-08', runtime: 'node', title: 'Future perturbation leaves 22x22 correlation matrix, lwDelta, DR, nEff, PC1 bit-exact (diff===0)' },

  // REQ-09 boundaries (6)
  { id: 'T2-REQ09-01', tier: 2, req: 'REQ-09', runtime: 'node', title: 'Excel FR unquoted numeric cells invariant across all 4 CSVs (BOM, ;, zero quoted decimals)' },
  { id: 'T2-REQ09-02', tier: 2, req: 'REQ-09', runtime: 'node', title: 'Single-day formula CSV on AVOID 0% date evaluates exposure to exact 0 and diff to 0.0000' },
  { id: 'T2-REQ09-03', tier: 2, req: 'REQ-09', runtime: 'node', title: 'Single-day formula CSV on final date 2026-12-01 (null fwd) emits 0 NaN/null and 0.0000 diff' },
  { id: 'T2-REQ09-04', tier: 2, req: 'REQ-09', runtime: 'node', title: 'Single-day formula CSV on warmup date 2021-01-15 degrades cleanly with 0 NaN/Infinity' },
  { id: 'T2-REQ09-05', tier: 2, req: 'REQ-09', runtime: 'node', title: 'Sector allocation CSV on 0/22 total avoidance exports 0 for all 22 sectors and 100% Cash' },
  { id: 'T2-REQ09-06', tier: 2, req: 'REQ-09', runtime: 'node', title: 'French UTF-8 diacritics & apostrophes preserved cleanly in FR and Intl CSV exports' },

  // REQ-10 boundaries (5)
  { id: 'T2-REQ10-01', tier: 2, req: 'REQ-10', runtime: 'browser', title: 'Zero-CDN blocked network on file:// and http:// renders all 6 Canvas/SVG charts non-blank' },
  { id: 'T2-REQ10-02', tier: 2, req: 'REQ-10', runtime: 'browser', title: 'Anti-Cluster Before/After chart on 0/22 Cash date renders explicit avoidance state cleanly' },
  { id: 'T2-REQ10-03', tier: 2, req: 'REQ-10', runtime: 'browser', title: 'Responsive viewport resize (1440x900 -> 768x1024 -> 1280x800) preserves non-blank canvases' },
  { id: 'T2-REQ10-04', tier: 2, req: 'REQ-10', runtime: 'browser', title: 'Edge dates (2022-01-03 & 2026-12-01) cursor/marker rendering produces zero Canvas errors' },
  { id: 'T2-REQ10-05', tier: 2, req: 'REQ-10', runtime: 'browser', title: 'Rapid 10x mode/tab switching produces zero JS errors and zero leaked duplicate canvases' },

  // REQ-11 boundaries (5)
  { id: 'T2-REQ11-01', tier: 2, req: 'REQ-11', runtime: 'browser', title: 'Date Replay clamping at 2022-01-03 (prev) and 2026-12-01 (next) stays valid without errors' },
  { id: 'T2-REQ11-02', tier: 2, req: 'REQ-11', runtime: 'browser', title: 'Out-of-range, warmup, and weekend date inputs snap cleanly to valid backtest bounds' },
  { id: 'T2-REQ11-03', tier: 2, req: 'REQ-11', runtime: 'browser', title: 'Malformed CSV upload displays French error feedback and retains previously loaded dataset' },
  { id: 'T2-REQ11-04', tier: 2, req: 'REQ-11', runtime: 'browser', title: 'Offline .xlsx upload with CDNs aborted displays graceful French message suggesting .csv' },
  { id: 'T2-REQ11-05', tier: 2, req: 'REQ-11', runtime: 'browser', title: 'Keyboard ArrowLeft/ArrowRight steps Date Replay without corrupting active form inputs' },

  // REQ-12 boundaries (5)
  { id: 'T2-REQ12-01', tier: 2, req: 'REQ-12', runtime: 'browser', title: 'All-negative 0% avoidance banner renders ÉVITER, 0/22 sectors, 100% Cash, and hedge note' },
  { id: 'T2-REQ12-02', tier: 2, req: 'REQ-12', runtime: 'browser', title: 'Single-zone avoidance UI shows 0% on avoided zone card and 0,0 % on its 11 sectors' },
  { id: 'T2-REQ12-03', tier: 2, req: 'REQ-12', runtime: 'browser', title: 'Partial 5-sector CSV import renders Tab 1 cleanly with zero NaN/undefined and accurate Cash' },
  { id: 'T2-REQ12-04', tier: 2, req: 'REQ-12', runtime: 'browser', title: 'Edge dates (2022-01-03 & 2026-12-01) Tab 1 DOM contains zero NaN, undefined, or Infinity' },
  { id: 'T2-REQ12-05', tier: 2, req: 'REQ-12', runtime: 'browser', title: 'Signal Jour (w_raw) vs Portefeuille Lissé (w_tranche) divergence renders distinctly' },

  // REQ-13 boundaries (5)
  { id: 'T2-REQ13-01', tier: 2, req: 'REQ-13', runtime: 'browser', title: 'Tab 2 asset switch (Portfolio/SPX/SX5P/SXXP/US_IT) updates KPIs, calendar, tables with 0 NaN' },
  { id: 'T2-REQ13-02', tier: 2, req: 'REQ-13', runtime: 'browser', title: 'Tab 2 renders gracefully on short 180-day imported CSV without crashing on absent years' },
  { id: 'T2-REQ13-03', tier: 2, req: 'REQ-13', runtime: 'browser', title: 'Tab 3 Date Replay across 4 regimes deterministically updates PC1, N_eff, Top US_IT, heatmap' },
  { id: 'T2-REQ13-04', tier: 2, req: 'REQ-13', runtime: 'browser', title: 'Tab 3 renders 0/22 Cash avoidance state cleanly with zero NaN/Infinity in KPIs and charts' },
  { id: 'T2-REQ13-05', tier: 2, req: 'REQ-13', runtime: 'browser', title: 'Tab 3 renders cleanly on partial 6-sector CSV import with zero uncaught JS errors' },

  // REQ-14 boundaries (6)
  { id: 'T2-REQ14-01', tier: 2, req: 'REQ-14', runtime: 'browser', title: 'Final edge date 2026-12-01 in Tab 4 marks Step 5 ex-post pending (0 NaN) with Steps 1-4 reconciled' },
  { id: 'T2-REQ14-02', tier: 2, req: 'REQ-14', runtime: 'browser', title: 'AVOID 0% date in Tab 4 Formula Inspector shows E[r] <= 0 -> 0,0 % and 0,0000 diff' },
  { id: 'T2-REQ14-03', tier: 2, req: 'REQ-14', runtime: 'browser', title: 'Missing VIX3M/SPW/SKEW CSV updates Tab 4 Data Health dynamically to 6/9 macro' },
  { id: 'T2-REQ14-04', tier: 2, req: 'REQ-14', runtime: 'browser', title: 'Runtime French-only DOM audit across 4 tabs catches zero English UI leakage' },
  { id: 'T2-REQ14-05', tier: 2, req: 'REQ-14', runtime: 'browser', title: 'Zero-CDN offline file:// and http:// compliance (no chart.js tag, 0 local/fatal console errors)' },
  { id: 'T2-REQ14-06', tier: 2, req: 'REQ-14', runtime: 'node', title: 'Legacy backward-compatibility guard: tests/engine.test.js passes 10/10 untouched' },

  // =========================================================================
  // TIER 3 — Cross-Feature Pairwise Interactions (20 tests: T3-PW-01..20)
  // =========================================================================
  { id: 'T3-PW-01', tier: 3, req: 'REQ-04+05', runtime: 'node', title: 'Horizon (5j/10j) x Rebalance (tranche/weekly) 2x2 matrix invariants and embargo diff' },
  { id: 'T3-PW-02', tier: 3, req: 'REQ-05+06+07', runtime: 'node', title: 'Fees (0/5/10/15 bps) x Horizon (5j/10j): strict return monotonicity with bit-exact signals' },
  { id: 'T3-PW-03', tier: 3, req: 'REQ-09', runtime: 'node', title: 'Locale (fr/intl) x All 4 CSV Exports: exact separators, BOM, unquoted FR, <1e-6 parity' },
  { id: 'T3-PW-04', tier: 3, req: 'REQ-09+11+14', runtime: 'browser', title: 'Date Replay (2022/2025/2026) x 4 Tabs x Single-Day Live Formula CSV evaluation' },
  { id: 'T3-PW-05', tier: 3, req: 'REQ-06+07+08', runtime: 'node', title: 'AI Correlation Spike x 0% US Zone Avoidance x Active EU Anti-Cluster Risk-Budgeting' },
  { id: 'T3-PW-06', tier: 3, req: 'REQ-02+03+04', runtime: 'node', title: 'Demo Mode x Excel FR CSV Export x Native CSV Re-Import Round-Trip parity' },
  { id: 'T3-PW-07', tier: 3, req: 'REQ-03+11+14', runtime: 'browser', title: 'Bloomberg FR CSV (#N/A, ;) x Offline file:// Browser Upload x Node Engine Parity' },
  { id: 'T3-PW-08', tier: 3, req: 'REQ-10+11+14', runtime: 'browser', title: 'Offline file:// (CDN Blocked) x 4-Tab Switching x Non-Blank Multi-Color Canvas Pixels' },
  { id: 'T3-PW-09', tier: 3, req: 'REQ-02+04+09', runtime: 'node', title: 'Missing Macro (VIX3M/SPW/SKEW) x Demo & Snapshot x Formula Audit & Live CSV' },
  { id: 'T3-PW-10', tier: 3, req: 'REQ-04+06+07', runtime: 'node', title: 'US-EU Regional Isolation x 2-Zone QP x 22-Sector Portfolio simplex conservation' },
  { id: 'T3-PW-11', tier: 3, req: 'REQ-04+11+12+14', runtime: 'browser', title: 'Horizon (5j/10j) x Browser Controls x Tabs 1/2/4 Engine Parity' },
  { id: 'T3-PW-12', tier: 3, req: 'REQ-05+11+12+13', runtime: 'browser', title: 'Rebalance (Tranche/Hebdo) x Tab 1 Dual Weights (w_raw vs w_tranche) x Tab 2 Turnover' },
  { id: 'T3-PW-13', tier: 3, req: 'REQ-11+12+13+14', runtime: 'browser', title: 'Tab 2 Calendar / Signal Log Click x Global Date Replay x Tabs 1 & 4 Sync' },
  { id: 'T3-PW-14', tier: 3, req: 'REQ-08+09+13', runtime: 'browser', title: 'Tab 3 Window (60j/126j) x Sort (Cluster IA/Région) x Correlation Matrix CSV Export' },
  { id: 'T3-PW-15', tier: 3, req: 'REQ-03+07+08+12', runtime: 'browser', title: 'Partial 10-Sector FR CSV Import x Anti-Cluster PCA/DR x Tabs 1 & 3 UI' },
  { id: 'T3-PW-16', tier: 3, req: 'REQ-05+06+07', runtime: 'node', title: 'Cash Yield (0% vs +Rf) x Avoidance Days x 2-Zone & 22-Sector Backtests' },
  { id: 'T3-PW-17', tier: 3, req: 'REQ-05+07+08', runtime: 'node', title: 'Execution Mode (tranche/weekly) x Anti-Cluster (With vs Without) portfolio curves' },
  { id: 'T3-PW-18', tier: 3, req: 'REQ-09', runtime: 'node', title: 'Single-Day Formula CSV (FR & Intl) x 4 Asset Classes (SPX, SXXP, US_IT, EU_CS) live eval' },
  { id: 'T3-PW-19', tier: 3, req: 'REQ-11+12', runtime: 'browser', title: 'Date Replay x Shock Shortcuts x Tab 1 11x2 Comparative Grid persistence' },
  { id: 'T3-PW-20', tier: 3, req: 'REQ-02+04+09', runtime: 'node', title: 'Demo Mode x Future-Data Perturbation (diff===0) x Live FR Formula CSV eval' },

  // =========================================================================
  // TIER 4 — Real-World Portfolio-Manager Scenarios (8 tests: T4-SCEN-01..08)
  // =========================================================================
  { id: 'T4-SCEN-01', tier: 4, req: 'ALL', runtime: 'composite', title: '2022 Rate-Shock Bear Market: total & zone 0% avoidance, <11 dynamic sectors, MaxDD protection & UI' },
  { id: 'T4-SCEN-02', tier: 4, req: 'ALL', runtime: 'composite', title: '2026 Oct-Nov AI Cluster Selloff: cross-Atlantic AI corr, Anti-Cluster de-clustering, DR, Tab 3 UI' },
  { id: 'T4-SCEN-03', tier: 4, req: 'ALL', runtime: 'composite', title: 'CT Entry Timing Walk-Forward Proof (2022-2026): forward edge, Sharpe/MaxDD vs B&H, zero look-ahead, Tab 2 UI' },
  { id: 'T4-SCEN-04', tier: 4, req: 'ALL', runtime: 'composite', title: 'Complete Excel FR & Intl Audit Round-Trip with Independent Live Formula Evaluator & Tab 4 downloads' },
  { id: 'T4-SCEN-05', tier: 4, req: 'ALL', runtime: 'composite', title: 'Zero-Arbitrary-Threshold, Institutional French, Zero-CDN & Legacy engine.test.js Compliance Audit' },
  { id: 'T4-SCEN-06', tier: 4, req: 'ALL', runtime: 'browser', title: '100% Offline file:// Headless Chrome PM Session (all external URLs aborted, 4 tabs, Canvas, Replay, CSV)' },
  { id: 'T4-SCEN-07', tier: 4, req: 'ALL', runtime: 'composite', title: 'Custom Bloomberg FR CSV Import Workflow (Node + Offline file:// Chrome upload & full parity)' },
  { id: 'T4-SCEN-08', tier: 4, req: 'ALL', runtime: 'composite', title: 'Live 2026-12-01 Decision Day Verification (Engine + Tab 1 Cockpit + Tab 4 Audit pending ex-post)' },
];

// Self-verify manifest invariants at load time
(function validateManifest() {
  const seen = new Set();
  const byTier = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const entry of MANIFEST) {
    if (seen.has(entry.id)) {
      throw new Error(`Duplicate test ID in manifest: ${entry.id}`);
    }
    seen.add(entry.id);
    if (![1, 2, 3, 4].includes(entry.tier)) {
      throw new Error(`Invalid tier in manifest for ${entry.id}: ${entry.tier}`);
    }
    if (!['node', 'browser', 'composite'].includes(entry.runtime)) {
      throw new Error(`Invalid runtime in manifest for ${entry.id}: ${entry.runtime}`);
    }
    byTier[entry.tier]++;
  }
  if (MANIFEST.length !== 192 || byTier[1] !== 84 || byTier[2] !== 80 || byTier[3] !== 20 || byTier[4] !== 8) {
    throw new Error(`Manifest count invariant broken: total=${MANIFEST.length}, tiers=${JSON.stringify(byTier)}`);
  }
})();

function filterManifest({ tier = 'all', idPrefix = null, filterSubstr = null } = {}) {
  return MANIFEST.filter((t) => {
    if (tier !== 'all' && String(t.tier) !== String(tier)) return false;
    if (idPrefix && !t.id.toLowerCase().startsWith(String(idPrefix).toLowerCase())) return false;
    if (filterSubstr) {
      const q = String(filterSubstr).toLowerCase();
      const hay = `${t.id} ${t.req} ${t.runtime} ${t.title}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

module.exports = {
  MANIFEST,
  filterManifest,
};
