/* global window, module */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function formatCsvNumber(val, locale, decimals) {
    if (!isNum(val)) return '';
    const loc = locale === 'intl' ? 'intl' : 'fr';
    const dec = decimals != null && Number.isInteger(decimals) ? decimals : 4;
    const fixed = Object.is(val, -0) || Math.abs(val) < 1e-15 ? (0).toFixed(dec) : val.toFixed(dec);
    return loc === 'fr' ? fixed.replace('.', ',') : fixed;
  }

  function formatCsvText(val, locale) {
    if (val === null || val === undefined) return '';
    const s = String(val);
    const sep = locale === 'intl' ? ',' : ';';
    if (s.includes(sep) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function joinRow(cells, locale) {
    const sep = locale === 'intl' ? ',' : ';';
    return cells.join(sep);
  }

  function finalizeCsv(lines, locale) {
    const body = lines.join('\r\n') + '\r\n';
    return locale === 'intl' ? body : '\ufeff' + body;
  }

  /**
   * 1. Audit quotidien complet d'un actif sur toute la période backtest (2022-2026).
   */
  function buildDailyAssetAuditCsv(v4Result, assetId, locale) {
    const loc = locale === 'intl' ? 'intl' : 'fr';
    const asset = v4Result.assets[assetId] || v4Result.assets.SPX || Object.values(v4Result.assets)[0];
    const dates = v4Result.dates;
    const startIdx = v4Result.backtestStartIdx;
    const endIdx = v4Result.lastValidIdx;
    const bt = asset.backtest;

    const headers = [
      'Date',
      'Actif',
      'Ticker',
      'Prix',
      'Obs_Embargo',
      'Raw_Taux20j',
      'Raw_CreditHY',
      'Raw_PenteVol',
      'Raw_ImpBreadth',
      'Raw_Breadth50',
      'Raw_Elong5j',
      'Z_Taux20j',
      'Z_CreditHY',
      'Z_PenteVol',
      'Z_ImpBreadth',
      'Z_Breadth50',
      'Z_Elong5j',
      'Beta0',
      'Beta1_Taux',
      'Beta2_HY',
      'Beta3_Vol',
      'Beta4_ImpBr',
      'Beta5_Br50',
      'Beta6_Elong',
      'IR_Hat',
      'Vol_Horizon_Pct',
      'Mu_Hat_Pct',
      'Prob_Pos_Pct',
      'Signal_Jour_wRaw_Pct',
      'Expo_Portefeuille_wTranche_Pct',
      'Statut_CT',
      'Fwd5_ExPost_Pct',
      'Fwd10_ExPost_Pct',
      'Base100_Strategie_0Pct',
      'Base100_Strategie_Rf',
      'Base100_BuyHold',
    ];

    const lines = [joinRow(headers.map((h) => formatCsvText(h, loc)), loc)];
    let rowCount = 0;

    for (let t = startIdx; t <= endIdx; t++) {
      const btPos = t - startIdx;
      const row = [
        formatCsvText(dates[t], loc),
        formatCsvText(asset.id, loc),
        formatCsvText(asset.ticker, loc),
        formatCsvNumber(asset.prices[t], loc, 4),
        formatCsvNumber(asset.trainCount[t], loc, 0),
        formatCsvNumber(asset.rawFeatures[0][t], loc, 6),
        formatCsvNumber(asset.rawFeatures[1][t], loc, 6),
        formatCsvNumber(asset.rawFeatures[2][t], loc, 6),
        formatCsvNumber(asset.rawFeatures[3][t], loc, 4),
        formatCsvNumber(asset.rawFeatures[4][t], loc, 4),
        formatCsvNumber(asset.rawFeatures[5][t], loc, 6),
        formatCsvNumber(asset.normalScores[0][t], loc, 6),
        formatCsvNumber(asset.normalScores[1][t], loc, 6),
        formatCsvNumber(asset.normalScores[2][t], loc, 6),
        formatCsvNumber(asset.normalScores[3][t], loc, 6),
        formatCsvNumber(asset.normalScores[4][t], loc, 6),
        formatCsvNumber(asset.normalScores[5][t], loc, 6),
        formatCsvNumber(asset.betas[0][t], loc, 6),
        formatCsvNumber(asset.betas[1][t], loc, 6),
        formatCsvNumber(asset.betas[2][t], loc, 6),
        formatCsvNumber(asset.betas[3][t], loc, 6),
        formatCsvNumber(asset.betas[4][t], loc, 6),
        formatCsvNumber(asset.betas[5][t], loc, 6),
        formatCsvNumber(asset.betas[6][t], loc, 6),
        formatCsvNumber(asset.irHat[t], loc, 6),
        formatCsvNumber(isNum(asset.sigH[t]) ? asset.sigH[t] * 100 : null, loc, 4),
        formatCsvNumber(isNum(asset.muHat[t]) ? asset.muHat[t] * 100 : null, loc, 4),
        formatCsvNumber(isNum(asset.probPos[t]) ? asset.probPos[t] * 100 : null, loc, 2),
        formatCsvNumber(asset.wRaw[t] * 100, loc, 2),
        formatCsvNumber(asset.wTranche[t] * 100, loc, 2),
        formatCsvText(asset.status[t], loc),
        formatCsvNumber(isNum(asset.fwd5[t]) ? asset.fwd5[t] * 100 : null, loc, 4),
        formatCsvNumber(isNum(asset.fwd10[t]) ? asset.fwd10[t] * 100 : null, loc, 4),
        formatCsvNumber(bt.strategyCurve[btPos], loc, 4),
        formatCsvNumber(bt.strategyCurveRf[btPos], loc, 4),
        formatCsvNumber(bt.buyHoldCurve[btPos], loc, 4),
      ];
      lines.push(joinRow(row, loc));
      rowCount++;
    }

    return {
      filename: `audit_quotidien_v4_${asset.id}_${loc}.csv`,
      content: finalizeCsv(lines, loc),
      rowCount,
    };
  }

  /**
   * 2. Allocation 22 Secteurs Anti-Cluster IA (mode 'snapshot' Jour J ou 'history' 2022-2026).
   */
  function buildSectorAllocationCsv(v4Result, dateIdx, mode, locale) {
    const loc = locale === 'intl' ? 'intl' : 'fr';
    const md = mode === 'history' ? 'history' : 'snapshot';
    const p = v4Result.portfolio;

    if (md === 'snapshot') {
      const snap = p.getAllocationAt(dateIdx);
      const headers = [
        'Secteur_ID',
        'Nom_Secteur_FR',
        'Region',
        'Ticker_BBG',
        'Prix',
        'Mu_Hat_Pct',
        'Prob_Pos_Pct',
        'Statut_CT',
        'Corr_IA_US_IT_60j',
        'Poids_Brut_Standalone_Pct',
        'Poids_Signal_Jour_wRaw_Pct',
        'Impact_AntiCluster_Pct',
        'Poids_Portefeuille_Lisse_wTranche_Pct',
        'Contrib_Risque_Pct',
      ];
      const lines = [joinRow(headers.map((h) => formatCsvText(h, loc)), loc)];
      let rowCount = 0;

      for (const s of snap.sectors) {
        const row = [
          formatCsvText(s.id, loc),
          formatCsvText(s.name, loc),
          formatCsvText(s.region, loc),
          formatCsvText(s.ticker, loc),
          formatCsvNumber(s.price, loc, 4),
          formatCsvNumber(isNum(s.muHat) ? s.muHat * 100 : null, loc, 4),
          formatCsvNumber(isNum(s.probPos) ? s.probPos * 100 : null, loc, 2),
          formatCsvText(s.statusLabelFr, loc),
          formatCsvNumber(s.corrToUsIt, loc, 4),
          formatCsvNumber(s.wStandalone * 100, loc, 2),
          formatCsvNumber(s.wRaw * 100, loc, 2),
          formatCsvNumber(s.antiClusterImpact * 100, loc, 2),
          formatCsvNumber(s.wTranche * 100, loc, 2),
          formatCsvNumber(s.riskContrib * 100, loc, 2),
        ];
        lines.push(joinRow(row, loc));
        rowCount++;
      }

      // Cash / Couverture Futures row
      const standSum = snap.sectors.reduce((acc, s) => acc + s.wStandalone, 0);
      const cashStand = Math.max(0, 1 - standSum);
      lines.push(
        joinRow(
          [
            formatCsvText('CASH_HEDGE', loc),
            formatCsvText('Cash / Couverture Futures', loc),
            formatCsvText('GLOBAL', loc),
            formatCsvText('CASH', loc),
            '',
            '',
            '',
            formatCsvText('Protection / Évitement', loc),
            '',
            formatCsvNumber(cashStand * 100, loc, 2),
            formatCsvNumber(snap.cashRaw * 100, loc, 2),
            formatCsvNumber((snap.cashRaw - cashStand) * 100, loc, 2),
            formatCsvNumber(snap.cashTranche * 100, loc, 2),
            formatCsvNumber(0, loc, 2),
          ],
          loc
        )
      );
      rowCount++;

      // Total verification row (100%)
      lines.push(
        joinRow(
          [
            formatCsvText('TOTAL', loc),
            formatCsvText('Total Portefeuille', loc),
            formatCsvText('US+EU', loc),
            '',
            '',
            '',
            '',
            formatCsvText(`${snap.activeCountRaw}/22 secteurs actifs`, loc),
            '',
            formatCsvNumber((standSum + cashStand) * 100, loc, 2),
            formatCsvNumber((snap.totalEquityRaw + snap.cashRaw) * 100, loc, 2),
            formatCsvNumber(0, loc, 2),
            formatCsvNumber((snap.totalEquityTranche + snap.cashTranche) * 100, loc, 2),
            formatCsvNumber(snap.activeCountRaw > 0 ? 100 : 0, loc, 2),
          ],
          loc
        )
      );
      rowCount++;

      return {
        filename: `allocation_22_secteurs_${snap.date}_${loc}.csv`,
        content: finalizeCsv(lines, loc),
        rowCount,
      };
    }

    // History mode: daily rows from backtestStartIdx to lastValidIdx
    const dates = v4Result.dates;
    const startIdx = v4Result.backtestStartIdx;
    const endIdx = v4Result.lastValidIdx;
    const headers = [
      'Date',
      'Nb_Secteurs_Actifs_Jour',
      'Expo_Actions_Jour_Pct',
      'Cash_Couverture_Jour_Pct',
      'Expo_Actions_Lisse_Pct',
      'Cash_Couverture_Lisse_Pct',
      'DR',
      'N_eff_Poids',
      'N_eff_Risque',
      'PC1_Absorption_Brut_Pct',
      'LW_Delta',
    ].concat(p.sectorIds.map((sid) => `W_Lisse_${sid}_Pct`));

    const lines = [joinRow(headers.map((h) => formatCsvText(h, loc)), loc)];
    let rowCount = 0;

    for (let t = startIdx; t <= endIdx; t++) {
      const baseCells = [
        formatCsvText(dates[t], loc),
        formatCsvNumber(p.activeCountRaw[t], loc, 0),
        formatCsvNumber(p.totalEquityRaw[t] * 100, loc, 2),
        formatCsvNumber(p.cashRaw[t] * 100, loc, 2),
        formatCsvNumber(p.totalEquityTranche[t] * 100, loc, 2),
        formatCsvNumber(p.cashTranche[t] * 100, loc, 2),
        formatCsvNumber(p.dr[t], loc, 4),
        formatCsvNumber(p.nEffWeights[t], loc, 3),
        formatCsvNumber(p.nEffRC[t], loc, 3),
        formatCsvNumber(isNum(p.pc1AbsorptionRaw[t]) ? p.pc1AbsorptionRaw[t] * 100 : null, loc, 2),
        formatCsvNumber(p.lwDelta[t], loc, 4),
      ];
      for (let i = 0; i < p.sectorIds.length; i++) {
        baseCells.push(formatCsvNumber(p.weightsTranche[t][i] * 100, loc, 2));
      }
      lines.push(joinRow(baseCells, loc));
      rowCount++;
    }

    return {
      filename: `allocation_22_secteurs_historique_2022_2026_${loc}.csv`,
      content: finalizeCsv(lines, loc),
      rowCount,
    };
  }

  /**
   * 3. Fiche Formules Mono-Séance avec VRAIES formules Excel recalculables (FR ou Intl)
   *    et lignes de réconciliation (écart = 0,000000).
   */
  function buildSingleDayFormulaSheetCsv(v4Result, assetId, dateIdx, locale) {
    const loc = locale === 'intl' ? 'intl' : 'fr';
    const isFr = loc === 'fr';
    const argSep = isFr ? ';' : ',';
    const fnSum = isFr ? 'SOMME' : 'SUM';
    const fnIf = isFr ? 'SI' : 'IF';

    const asset = v4Result.assets[assetId] || v4Result.assets.SPX || Object.values(v4Result.assets)[0];
    const audit = asset.getFormulaAuditAt(dateIdx);
    const activeFlag = audit.status === 'WARMUP' ? 0 : 1;

    // Exact 5-column layout (A..E): Section, Libelle, Valeur_1, Valeur_2, Resultat_ou_Formule
    const rows = [];
    rows.push(['Section', 'Libelle', 'Entree_A', 'Entree_B', 'Resultat_Formule']); // Row 1
    rows.push(['Contexte', 'Actif', audit.assetId, audit.assetName, audit.ticker]); // Row 2
    rows.push(['Contexte', 'Date_Seance', audit.date, 'Horizon_H', formatCsvNumber(audit.horizon, loc, 0)]); // Row 3
    rows.push(['Contexte', 'Prix_Cloture', formatCsvNumber(audit.price, loc, 4), 'Nb_Obs_Embargo', formatCsvNumber(audit.trainCount, loc, 0)]); // Row 4

    // Row 5: Intercept Beta0
    rows.push(['Etape1_Facteurs', 'Constante_Beta0', formatCsvNumber(1, loc, 0), formatCsvNumber(audit.beta0, loc, 10), '=C5*D5']);

    // Rows 6..11: 6 factors (z_k, beta_k, =C{r}*D{r})
    for (let k = 0; k < audit.features.length; k++) {
      const f = audit.features[k];
      const rNum = 6 + k;
      const zNum = isNum(f.z) ? f.z : 0;
      rows.push([
        'Etape1_Facteurs',
        f.labelFr,
        formatCsvNumber(zNum, loc, 10),
        formatCsvNumber(f.beta, loc, 10),
        `=C${rNum}*D${rNum}`,
      ]);
    }

    // Row 12: IR_Hat recomputed via SUM / SOMME(E5:E11)
    rows.push(['Etape2_IR', 'IR_Hat_Recalcule_Excel', '', '', `=${fnSum}(E5:E11)`]);
    // Row 13: IR_Hat engine value
    rows.push(['Etape2_IR', 'IR_Hat_Moteur_V4', '', '', formatCsvNumber(audit.irHat, loc, 10)]);
    // Row 14: Exact reconciliation diff (must evaluate to 0)
    rows.push(['Etape2_Reconciliation', 'Ecart_Reconciliation_IR', '', '', '=E12-E13']);

    // Row 15: Horizon Volatility sigH (0 if unavailable in warmup)
    const sigSafe = isNum(audit.sigH) ? audit.sigH : 0;
    rows.push(['Etape3_Volatilite', 'Volatilite_Horizon_SigH', formatCsvNumber(activeFlag, loc, 0), 'Actif_Hors_Chauffe', formatCsvNumber(sigSafe, loc, 10)]);
    // Row 16: Expected return Mu_Hat = IR_Hat * SigH
    rows.push(['Etape3_Rendement', 'Rendement_Attendu_MuHat', '', '', '=E12*E15']);
    // Row 17: Reconciliation diff on Mu_Hat
    rows.push(['Etape3_Reconciliation', 'Ecart_Reconciliation_MuHat', formatCsvNumber(audit.muHat, loc, 10), '', '=E16-C17']);

    // Row 18: Half-Kelly Long-Only Exposure formula (strictly 0 when muHat <= 0 or sigH <= 0 or warmup)
    const halfKellyFormula = `=${fnIf}(C15=0${argSep}0${argSep}${fnIf}(E15>0${argSep}MAX(0${argSep}MIN(1${argSep}E16/(2*E15*E15)))${argSep}0))`;
    rows.push(['Etape4_Sizing', 'Exposition_HalfKelly_wRaw', '', '', halfKellyFormula]);
    // Row 19: Engine wRaw
    rows.push(['Etape4_Sizing', 'Exposition_Moteur_V4_wRaw', '', '', formatCsvNumber(audit.wRaw, loc, 10)]);
    // Row 20: Exposure reconciliation diff
    rows.push(['Etape4_Reconciliation', 'Ecart_Reconciliation_Exposition', '', '', '=E18-E19']);

    // Rows 21-22: Ex-post realized returns (isolated, empty if tail date)
    rows.push(['Etape5_ExPost', 'Rendement_Realise_Fwd5_ExPost', '', '', formatCsvNumber(audit.exPost.fwd5, loc, 6)]);
    rows.push(['Etape5_ExPost', 'Rendement_Realise_Fwd10_ExPost', '', '', formatCsvNumber(audit.exPost.fwd10, loc, 6)]);

    const lines = rows.map((r) =>
      joinRow(
        r.map((cell) => {
          // Do not quote pre-formatted numeric strings; quote text/formulas containing delimiter
          if (cell === '' || /^[+-]?\d+(?:[.,]\d+)?$/.test(cell)) return cell;
          return formatCsvText(cell, loc);
        }),
        loc
      )
    );

    return {
      filename: `fiche_formules_v4_${audit.assetId}_${audit.date}_${loc}.csv`,
      content: finalizeCsv(lines, loc),
      rowCount: rows.length - 1,
    };
  }

  /**
   * 4. Matrice de Corrélation 22×22 synchrone (5j) sur fenêtre 60j ou 126j.
   */
  function buildCorrelationMatrixCsv(v4Result, dateIdx, window, locale) {
    const loc = locale === 'intl' ? 'intl' : 'fr';
    const win = window === 126 ? 126 : 60;
    const snap = v4Result.portfolio.getCorrelationMatrixAt(dateIdx, win);

    const header = ['Secteur'].concat(snap.sectorIds);
    const lines = [joinRow(header.map((h) => formatCsvText(h, loc)), loc)];

    for (let i = 0; i < snap.sectorIds.length; i++) {
      const cells = [formatCsvText(snap.sectorIds[i], loc)];
      for (let j = 0; j < snap.sectorIds.length; j++) {
        cells.push(formatCsvNumber(snap.matrix[i][j], loc, 4));
      }
      lines.push(joinRow(cells, loc));
    }

    return {
      filename: `matrice_correlation_22x22_${win}j_${snap.date}_${loc}.csv`,
      content: finalizeCsv(lines, loc),
      rowCount: snap.sectorIds.length,
    };
  }

  const MTSCsvAudit = {
    formatCsvNumber,
    buildDailyAssetAuditCsv,
    buildSectorAllocationCsv,
    buildSingleDayFormulaSheetCsv,
    buildCorrelationMatrixCsv,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSCsvAudit;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.CsvAudit = MTSCsvAudit;
  }
})(typeof window !== 'undefined' ? window : globalThis);
