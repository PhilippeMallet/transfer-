/* global window, document */
(function (root) {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function fmtFr(val, dec) {
    if (!isNum(val)) return '—';
    const d = dec != null ? dec : 2;
    const clean = Math.abs(val) < 1e-12 ? 0 : val;
    return clean.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtPctFr(val, dec, signed) {
    if (!isNum(val)) return '—';
    const d = dec != null ? dec : 1;
    const clean = Math.abs(val) < 1e-12 ? 0 : val;
    const sign = signed && clean > 0 ? '+' : '';
    return sign + clean.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' %';
  }

  function fmtDateFr(iso) {
    if (!iso || iso.length < 10) return String(iso || '—');
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function statusBadgeHtml(status, QuantV4) {
    const meta = (QuantV4 && QuantV4.STATUS_META_FR && QuantV4.STATUS_META_FR[status])
      || { shortFr: status, cls: 'badge-neutral' };
    return `<span class="badge ${meta.cls}">${escHtml(meta.shortFr)}</span>`;
  }

  function hedgeGuidanceText(asset, idx) {
    const wR = asset.wRaw[idx];
    const wT = asset.wTranche[idx];
    if (asset.status[idx] === 'AVOID' || wR <= 1e-9) {
      return 'Évitement total (0,0 %) — Couverture Futures complète recommandée';
    }
    if (wR < 0.5) {
      return `Prudence (${fmtPctFr(wR * 100, 0)}) — Couverture Futures partielle (${fmtPctFr((1 - wR) * 100, 0)})`;
    }
    if (wT < 0.85) {
      return `Fenêtre porteuse — Renforcement progressif (${fmtPctFr(wT * 100, 0)} investi)`;
    }
    return 'Tendance & timing alignés — Aucune couverture Futures requise';
  }

  /**
   * TAB 1: Cockpit Décision CT
   */
  function renderTabCockpit(state, v4, QuantV4, onSelectAsset) {
    const idx = state.selectedIdx;
    const dateStr = fmtDateFr(v4.dates[idx]);
    const alloc = v4.portfolio.getAllocationAt(idx);
    const spx = v4.assets.SPX;
    const sx5p = v4.assets.SX5P;
    const sxxp = v4.assets.SXXP;

    // 1. Global Verdict Banner
    const verdictEl = document.getElementById('v4-verdict-banner');
    if (verdictEl) {
      const totEqRaw = alloc.totalEquityRaw * 100;
      const totCashRaw = alloc.cashRaw * 100;
      const totEqTr = alloc.totalEquityTranche * 100;
      const totCashTr = alloc.cashTranche * 100;

      let tone = 'verdict-cautious';
      let headline = `SÉLECTIVITÉ COURT TERME — ${alloc.activeCountRaw} / 22 secteurs retenus`;
      let detail = `Signal du jour : ${fmtPctFr(totEqRaw, 1)} Actions / ${fmtPctFr(totCashRaw, 1)} Cash ou Couverture Futures · Portefeuille lissé : ${fmtPctFr(totEqTr, 1)} Actions.`;

      if (alloc.activeCountRaw === 0 || alloc.totalEquityRaw <= 1e-9) {
        tone = 'verdict-avoid';
        headline = 'ÉVITER LE MARCHÉ — 0,0 % Actions / 100,0 % Cash ou Couverture Futures';
        detail = `Aucun des 22 secteurs ni aucune zone ne présente une espérance de rendement positive sur l'horizon ${v4.options.horizon} séances au ${dateStr}. Couverture Futures recommandée sur le portefeuille Long-Only.`;
      } else if (alloc.totalEquityRaw >= 0.85) {
        tone = 'verdict-prime';
        headline = `FENÊTRE D'ENTRÉE OPTIMALE — ${alloc.activeCountRaw} / 22 secteurs retenus`;
        detail = `Signal du jour : ${fmtPctFr(totEqRaw, 1)} Actions / ${fmtPctFr(totCashRaw, 1)} Cash · Zones : US ${fmtPctFr(alloc.wUSRaw * 100, 1)} | Europe ${fmtPctFr(alloc.wEURaw * 100, 1)}.`;
      } else if (alloc.totalEquityRaw >= 0.45) {
        tone = 'verdict-favorable';
        headline = `FENÊTRE FAVORABLE — ${alloc.activeCountRaw} / 22 secteurs retenus`;
        detail = `Signal du jour : ${fmtPctFr(totEqRaw, 1)} Actions / ${fmtPctFr(totCashRaw, 1)} Cash · Zones : US ${fmtPctFr(alloc.wUSRaw * 100, 1)} | Europe ${fmtPctFr(alloc.wEURaw * 100, 1)}.`;
      }

      verdictEl.className = `card verdict-card ${tone}`;
      verdictEl.innerHTML = `
        <div class="verdict-top">
          <div>
            <div class="verdict-kicker mono">SÉANCE DU ${escHtml(dateStr)} · HORIZON ${v4.options.horizon} SÉANCES · ZÉRO SEUIL ARBITRAIRE</div>
            <h2 class="verdict-title">${escHtml(headline)}</h2>
            <p class="verdict-desc">${escHtml(detail)}</p>
          </div>
          <div class="verdict-counter">
            <div class="verdict-counter-val mono" id="v4-active-sector-count">${alloc.activeCountRaw} / 22</div>
            <div class="verdict-counter-lbl">secteurs retenus (Jour)</div>
          </div>
        </div>
        <div class="gauge-block">
          <div class="gauge-labels mono">
            <span>Exposition Actions (Jour) : <strong>${fmtPctFr(totEqRaw, 1)}</strong> (Lissé : ${fmtPctFr(totEqTr, 1)})</span>
            <span>Cash / Couverture Futures : <strong>${fmtPctFr(totCashRaw, 1)}</strong> (Lissé : ${fmtPctFr(totCashTr, 1)})</span>
          </div>
          <div class="gauge-track" role="img" aria-label="Exposition Actions ${fmtPctFr(totEqRaw, 1)} et Cash ${fmtPctFr(totCashRaw, 1)}">
            <div class="gauge-fill-us" style="width:${(alloc.wUSRaw * 100).toFixed(2)}%;" title="US : ${fmtPctFr(alloc.wUSRaw * 100, 1)}"></div>
            <div class="gauge-fill-eu" style="width:${(alloc.wEURaw * 100).toFixed(2)}%;" title="Europe : ${fmtPctFr(alloc.wEURaw * 100, 1)}"></div>
          </div>
          <div class="gauge-sub mono">
            <span><i class="dot-us"></i> US : ${fmtPctFr(alloc.wUSRaw * 100, 1)}</span>
            <span><i class="dot-eu"></i> Europe : ${fmtPctFr(alloc.wEURaw * 100, 1)}</span>
            <span><i class="dot-cash"></i> Cash / Futures : ${fmtPctFr(totCashRaw, 1)}</span>
            <span>Ratio Div. (DR) : <strong>${alloc.dr != null ? fmtFr(alloc.dr, 2) : '—'}</strong> · Paris effectifs N_eff : <strong>${fmtFr(alloc.nEffRC, 1)}</strong></span>
          </div>
        </div>
      `;
    }

    // 2. Three Flagship Zone Cards (SPX, SX5P, SXXP)
    const zonesEl = document.getElementById('v4-flagship-grid');
    if (zonesEl) {
      const cards = [
        { asset: spx, zoneAlloc: alloc.wUSRaw, zoneTr: alloc.wUSTranche, zoneLabel: 'Allocation Zone US (QP)' },
        { asset: sx5p, zoneAlloc: alloc.wEURaw, zoneTr: alloc.wEUTranche, zoneLabel: 'Référence Europe Large' },
        { asset: sxxp, zoneAlloc: alloc.wEURaw, zoneTr: alloc.wEUTranche, zoneLabel: 'Allocation Zone Europe (QP)' },
      ];
      zonesEl.innerHTML = '';
      for (const item of cards) {
        const a = item.asset;
        if (!a) continue;
        const muPct = a.muHat[idx] * 100;
        const probPct = a.probPos[idx] * 100;
        const wRawPct = a.wRaw[idx] * 100;
        const wTrPct = a.wTranche[idx] * 100;
        const card = document.createElement('div');
        card.className = 'card flagship-card';
        card.innerHTML = `
          <div class="flagship-top">
            <div>
              <div class="flagship-name"><span class="region-tag ${a.region.toLowerCase()}">${a.region}</span>${escHtml(a.name)}</div>
              <div class="flagship-ticker mono">${escHtml(a.ticker)} · ${fmtFr(a.prices[idx], 2)}</div>
            </div>
            ${statusBadgeHtml(a.status[idx], QuantV4)}
          </div>
          <div class="flagship-metrics">
            <div>
              <div class="metric-lbl">E[r] (${v4.options.horizon}j)</div>
              <div class="metric-val mono ${muPct > 0 ? 'pos' : 'neg'}">${fmtPctFr(muPct, 2, true)}</div>
            </div>
            <div>
              <div class="metric-lbl">Prob. &gt; 0</div>
              <div class="metric-val mono">${fmtPctFr(probPct, 1)}</div>
            </div>
            <div>
              <div class="metric-lbl">Signal Jour</div>
              <div class="metric-val mono">${fmtPctFr(wRawPct, 1)}</div>
            </div>
            <div>
              <div class="metric-lbl">Zone QP</div>
              <div class="metric-val mono">${fmtPctFr(item.zoneAlloc * 100, 1)}</div>
            </div>
          </div>
          <div class="flagship-foot">
            <span>${escHtml(hedgeGuidanceText(a, idx))}</span>
            <span class="mono">Lissé : ${fmtPctFr(wTrPct, 1)}</span>
          </div>
        `;
        card.addEventListener('click', () => onSelectAsset(a.id));
        zonesEl.appendChild(card);
      }
    }

    // 3. 22-Sector Table OR 11x2 US vs Europe Comparative Grid
    const tableWrap = document.getElementById('v4-sector-table-wrap');
    const gridWrap = document.getElementById('v4-sector-grid-wrap');
    const isGrid = state.sectorViewMode === 'grid';
    if (tableWrap) tableWrap.style.display = isGrid ? 'none' : 'block';
    if (gridWrap) gridWrap.style.display = isGrid ? 'block' : 'none';

    const tbody = document.getElementById('v4-sector-tbody');
    if (tbody) {
      const sorted = alloc.sectors.slice().sort((a, b) => {
        if (b.wRaw !== a.wRaw) return b.wRaw - a.wRaw;
        return b.muHat - a.muHat;
      });
      tbody.innerHTML = '';
      for (const s of sorted) {
        const tr = document.createElement('tr');
        const muPct = s.muHat * 100;
        const impPct = s.antiClusterImpact * 100;
        const corrClass = s.corrToUsIt >= 0.45 ? 'neg' : (s.corrToUsIt <= -0.10 ? 'pos' : '');
        tr.innerHTML = `
          <td>
            <span class="region-tag ${s.region.toLowerCase()}">${s.region}</span>
            <strong>${escHtml(s.name)}</strong>
            <div class="mono cell-sub">${escHtml(s.ticker)}</div>
          </td>
          <td>${statusBadgeHtml(s.status, QuantV4)}</td>
          <td class="num mono ${muPct > 0 ? 'pos' : 'neg'}">${fmtPctFr(muPct, 2, true)}</td>
          <td class="num mono">${fmtPctFr(s.probPos * 100, 1)}</td>
          <td class="num mono ${corrClass}">${fmtFr(s.corrToUsIt, 2)}</td>
          <td class="num mono">${fmtPctFr(s.wStandalone * 100, 1)}</td>
          <td class="num mono" style="font-weight:700;">${fmtPctFr(s.wRaw * 100, 1)}</td>
          <td class="num mono ${impPct > 0.05 ? 'pos' : (impPct < -0.05 ? 'neg' : '')}">${fmtPctFr(impPct, 1, true)}</td>
          <td class="num mono">${fmtPctFr(s.wTranche * 100, 1)}</td>
          <td class="num mono">${fmtPctFr(s.riskContrib * 100, 1)}</td>
        `;
        tr.addEventListener('click', () => onSelectAsset(s.id));
        tbody.appendChild(tr);
      }

      // Cash / Couverture Futures footer row + Total 100% row
      const standSum = alloc.sectors.reduce((acc, s) => acc + s.wStandalone, 0);
      const cashStand = Math.max(0, 1 - standSum);
      const trCash = document.createElement('tr');
      trCash.className = 'row-cash';
      trCash.innerHTML = `
        <td><strong>Cash / Couverture Futures</strong><div class="mono cell-sub">Poche défensive / Évitement</div></td>
        <td><span class="badge badge-neutral">Protection</span></td>
        <td class="num mono">—</td>
        <td class="num mono">—</td>
        <td class="num mono">0,00</td>
        <td class="num mono">${fmtPctFr(cashStand * 100, 1)}</td>
        <td class="num mono" style="font-weight:700;">${fmtPctFr(alloc.cashRaw * 100, 1)}</td>
        <td class="num mono">${fmtPctFr((alloc.cashRaw - cashStand) * 100, 1, true)}</td>
        <td class="num mono" style="font-weight:700;">${fmtPctFr(alloc.cashTranche * 100, 1)}</td>
        <td class="num mono">0,0 %</td>
      `;
      tbody.appendChild(trCash);

      const trTot = document.createElement('tr');
      trTot.className = 'row-total';
      trTot.innerHTML = `
        <td><strong>TOTAL PORTEFEUILLE (${alloc.activeCountRaw} / 22 actifs)</strong></td>
        <td></td>
        <td class="num mono"></td>
        <td class="num mono"></td>
        <td class="num mono"></td>
        <td class="num mono"><strong>100,0 %</strong></td>
        <td class="num mono"><strong>${fmtPctFr((alloc.totalEquityRaw + alloc.cashRaw) * 100, 1)}</strong></td>
        <td class="num mono">0,0 %</td>
        <td class="num mono"><strong>${fmtPctFr((alloc.totalEquityTranche + alloc.cashTranche) * 100, 1)}</strong></td>
        <td class="num mono"><strong>${alloc.activeCountRaw > 0 ? '100,0 %' : '0,0 %'}</strong></td>
      `;
      tbody.appendChild(trTot);
    }

    // 4. 11x2 Comparative Grid (US vs Europe)
    const gridBody = document.getElementById('v4-sector-grid-body');
    if (gridBody) {
      const byId = {};
      for (const s of alloc.sectors) byId[s.id] = s;
      const gicsList = root.MTS.Config.GICS_SECTORS;
      gridBody.innerHTML = '';
      for (const g of gicsList) {
        const us = byId['US_' + g.key];
        const eu = byId['EU_' + g.key];
        const row = document.createElement('div');
        row.className = 'heatmap-row';

        const makeCell = (s) => {
          const div = document.createElement('div');
          div.className = 'heatmap-cell';
          if (!s) {
            div.innerHTML = '<span>Absent</span>';
            return div;
          }
          const isAvoid = s.status === 'AVOID' || s.wRaw <= 1e-9;
          div.style.background = isAvoid ? '#fef2f2' : (s.status === 'PRIME_ENTRY' ? '#d1fae5' : '#ecfdf5');
          div.style.color = isAvoid ? '#991b1b' : '#065f46';
          div.innerHTML = `
            <div>
              <div class="heatmap-cell-score mono">${fmtPctFr(s.wRaw * 100, 1)}</div>
              <div class="mono" style="font-size:11px;opacity:0.85;">Lissé ${fmtPctFr(s.wTranche * 100, 1)} · Corr IA ${fmtFr(s.corrToUsIt, 2)}</div>
            </div>
            <div class="heatmap-cell-meta">
              <div>${statusBadgeHtml(s.status, QuantV4)}</div>
              <div class="mono" style="margin-top:4px;">E[r] ${fmtPctFr(s.muHat * 100, 2, true)}</div>
            </div>
          `;
          div.addEventListener('click', () => onSelectAsset(s.id));
          return div;
        };

        const lbl = document.createElement('div');
        lbl.className = 'heatmap-sector-label';
        lbl.textContent = g.name;
        row.appendChild(lbl);
        row.appendChild(makeCell(us));
        row.appendChild(makeCell(eu));
        gridBody.appendChild(row);
      }
    }
  }

  /**
   * TAB 2: Calendrier & Backtest CT
   */
  function renderTabBacktest(state, v4, QuantV4, ChartsV4, onSelectIdx) {
    const selKey = state.btTargetId;
    const isPort = selKey === 'PORTFOLIO';
    const isZones = selKey === 'ZONES';
    const asset = !isPort && !isZones ? (v4.assets[selKey] || v4.assets.SPX) : null;

    // 4 CT KPI Cards
    const kpiEl = document.getElementById('v4-bt-kpis');
    if (kpiEl) {
      let st0, stRf, stBench, qualityHtml, execHtml;
      if (isPort) {
        const pbt = v4.portfolio.backtest;
        st0 = pbt.withAntiCluster.stats;
        stRf = pbt.withAntiCluster.statsRf;
        stBench = pbt.bench5050.stats;
        const q = pbt.ctQualityStats;
        qualityHtml = `
          <div class="kpi-value mono pos">${q.activeHitRate5dPct != null ? fmtPctFr(q.activeHitRate5dPct, 1) : '—'}</div>
          <div class="kpi-sub mono">Écart +5j Actif vs Évité : <strong>${fmtPctFr(q.entrySpread5dPct, 2, true)}</strong> (${q.avoidDays} j évités)</div>
        `;
      } else if (isZones) {
        const zbt = v4.zones.backtest;
        st0 = zbt.stats;
        stRf = zbt.statsRf;
        stBench = zbt.benchStats;
        qualityHtml = `
          <div class="kpi-value mono">${fmtPctFr(st0.zeroExposureDaysPct, 1)}</div>
          <div class="kpi-sub mono">Séances en évitement total (0 % Actions / 100 % Cash)</div>
        `;
      } else {
        const abt = asset.backtest;
        st0 = abt.stats;
        stRf = abt.statsRf;
        stBench = abt.bhStats;
        const prime = abt.ctRegimeStudy.find((r) => r.status === 'PRIME_ENTRY') || {};
        const avoid = abt.ctRegimeStudy.find((r) => r.status === 'AVOID') || {};
        qualityHtml = `
          <div class="kpi-value mono pos">${prime.hitRate5d != null ? fmtPctFr(prime.hitRate5d, 1) : '—'}</div>
          <div class="kpi-sub mono">Entrée Opt. : <strong>${fmtPctFr(prime.mean5d, 2, true)}</strong> (+5j) vs Éviter : ${fmtPctFr(avoid.mean5d, 2, true)}</div>
        `;
      }

      execHtml = `
        <div class="kpi-value mono">${st0.annualTurnover != null ? fmtFr(st0.annualTurnover, 1) + 'x/an' : '—'}</div>
        <div class="kpi-sub mono">Expo moy. <strong>${fmtPctFr(st0.avgExposurePct, 0)}</strong> · Frais ${v4.options.txCostBps} bps · ${v4.options.rebalanceMode === 'weekly' ? 'Hebdo' : 'Tranches'}</div>
      `;

      kpiEl.innerHTML = `
        <div class="kpi-card" style="border-top:3px solid #059669;">
          <div class="kpi-label">Qualité d'Entrée CT (+5j)</div>
          ${qualityHtml}
        </div>
        <div class="kpi-card" style="border-top:3px solid #1d4ed8;">
          <div class="kpi-label">Perf. Nette (0 % Cash / +Taux Rf)</div>
          <div class="kpi-value mono ${st0.totalReturnPct >= 0 ? 'pos' : 'neg'}">${fmtPctFr(st0.totalReturnPct, 1, true)}</div>
          <div class="kpi-sub mono">+Taux Rf : <strong>${fmtPctFr(stRf.totalReturnPct, 1, true)}</strong> · Indice passif : ${fmtPctFr(stBench.totalReturnPct, 1, true)}</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #0f766e;">
          <div class="kpi-label">Protection Capital &amp; Risque</div>
          <div class="kpi-value mono">${fmtPctFr(st0.maxDrawdownPct, 1)}</div>
          <div class="kpi-sub mono">Vol. <strong>${fmtPctFr(st0.annVolPct, 1)}</strong> · Sharpe <strong>${fmtFr(st0.sharpe, 2)}</strong> (Passif : ${fmtPctFr(stBench.maxDrawdownPct, 1)} · ${fmtFr(stBench.sharpe, 2)})</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #334155;">
          <div class="kpi-label">Exécution &amp; Rotation</div>
          ${execHtml}
        </div>
      `;
    }

    // Weekly Calendar Heatmap
    const calEl = document.getElementById('v4-weekly-calendar');
    if (calEl && ChartsV4) {
      ChartsV4.renderWeeklyCalendarHeatmap(calEl, v4, isPort || isZones ? 'PORTFOLIO' : asset.id, {
        selectedIdx: state.selectedIdx,
        onSelectIdx,
      });
    }

    // Synchronized Price + Exposure chart (for single asset or SPX reference when Portfolio/Zones selected)
    const priceCanvas = document.getElementById('v4-chart-price');
    if (priceCanvas && ChartsV4) {
      const refAsset = asset || v4.assets.SPX;
      ChartsV4.renderPriceTimingChart(
        priceCanvas,
        Object.assign({}, refAsset, { dates: v4.dates }),
        {
          startIdx: v4.backtestStartIdx,
          selectedIdx: state.selectedIdx,
          onSelectIdx,
        }
      );
    }

    // Equity or Drawdown comparison chart
    const eqCanvas = document.getElementById('v4-chart-equity');
    if (eqCanvas && ChartsV4) {
      const mode = state.btChartMode === 'drawdown' ? 'drawdown' : 'equity';
      let btDates, seriesList;
      if (isPort) {
        const pbt = v4.portfolio.backtest;
        btDates = pbt.dates;
        seriesList = mode === 'drawdown'
          ? [
              { label: 'V4 Avec Anti-Cluster IA', values: pbt.withAntiCluster.drawdown, color: '#059669', width: 2.2, fillArea: 'rgba(5,150,105,0.12)' },
              { label: 'V4 Sans Anti-Cluster', values: pbt.withoutAntiCluster.drawdown, color: '#1d4ed8', width: 1.5, dash: [4, 3] },
              { label: 'Référence 50/50 US-EU', values: pbt.bench5050.drawdown, color: '#64748b', width: 1.5, fillArea: 'rgba(220,38,38,0.08)' },
            ]
          : [
              { label: 'V4 Anti-Cluster (+Taux Rf)', values: pbt.withAntiCluster.curveRf, color: '#0f766e', width: 2.2 },
              { label: 'V4 Anti-Cluster (0 % Cash)', values: pbt.withAntiCluster.curve, color: '#059669', width: 2.0 },
              { label: 'V4 Sans Anti-Cluster (0 %)', values: pbt.withoutAntiCluster.curve, color: '#1d4ed8', width: 1.4, dash: [4, 3] },
              { label: 'Référence 50/50 US-EU', values: pbt.bench5050.curve, color: '#64748b', width: 1.5 },
            ];
      } else if (isZones) {
        const zbt = v4.zones.backtest;
        btDates = zbt.dates;
        seriesList = mode === 'drawdown'
          ? [
              { label: 'Allocation 2 Zones QP', values: zbt.drawdownStrat, color: '#059669', width: 2.2, fillArea: 'rgba(5,150,105,0.12)' },
              { label: 'Référence 50/50 US-EU', values: zbt.drawdownBench, color: '#64748b', width: 1.5, fillArea: 'rgba(220,38,38,0.08)' },
            ]
          : [
              { label: '2 Zones QP (+Taux Rf)', values: zbt.strategyCurveRf, color: '#0f766e', width: 2.2 },
              { label: '2 Zones QP (0 % Cash)', values: zbt.strategyCurve, color: '#059669', width: 2.0 },
              { label: 'Référence 50/50 US-EU', values: zbt.bench5050, color: '#64748b', width: 1.5 },
            ];
      } else {
        const abt = asset.backtest;
        btDates = abt.dates;
        seriesList = mode === 'drawdown'
          ? [
              { label: `Stratégie V4 (${asset.id})`, values: abt.drawdownStrat, color: '#059669', width: 2.2, fillArea: 'rgba(5,150,105,0.12)' },
              { label: `Indice Passif (${asset.id})`, values: abt.drawdownBH, color: '#64748b', width: 1.5, fillArea: 'rgba(220,38,38,0.08)' },
            ]
          : [
              { label: 'Stratégie V4 (+Taux Rf)', values: abt.strategyCurveRf, color: '#0f766e', width: 2.2 },
              { label: 'Stratégie V4 (0 % Cash)', values: abt.strategyCurve, color: '#059669', width: 2.0 },
              { label: `Indice Passif (${asset.id})`, values: abt.buyHoldCurve, color: '#64748b', width: 1.5 },
            ];
      }

      ChartsV4.renderEquityDrawdownChart(eqCanvas, seriesList, btDates, {
        mode,
        selectedDate: v4.dates[state.selectedIdx],
        onSelectDate: (d) => {
          const found = v4.dates.indexOf(d);
          if (found >= 0) onSelectIdx(found);
        },
      });
    }

    // Forward Study Table (+5j / +10j by threshold-free CT regime)
    const regBody = document.getElementById('v4-regime-tbody');
    if (regBody) {
      const refAsset = asset || v4.assets.SPX;
      regBody.innerHTML = '';
      for (const r of refAsset.backtest.ctRegimeStudy) {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${statusBadgeHtml(r.status, QuantV4)}</td>
          <td class="num mono">${r.count} (${fmtPctFr(r.sharePct, 1)})</td>
          <td class="num mono ${(r.mean5d || 0) >= 0 ? 'pos' : 'neg'}">${fmtPctFr(r.mean5d, 2, true)}</td>
          <td class="num mono">${fmtPctFr(r.hitRate5d, 0)}</td>
          <td class="num mono ${(r.mean10d || 0) >= 0 ? 'pos' : 'neg'}">${fmtPctFr(r.mean10d, 2, true)}</td>
          <td class="num mono">${fmtPctFr(r.hitRate10d, 0)}</td>
        `;
        regBody.appendChild(tr);
      }
    }

    // Yearly Returns Table (2022–2026)
    const yrBody = document.getElementById('v4-yearly-tbody');
    if (yrBody) {
      yrBody.innerHTML = '';
      const rows = isPort
        ? v4.portfolio.backtest.yearlyReturns.map((r) => ({ year: r.year, strat: r.withAntiCluster, stratRf: r.withAntiClusterRf, bench: r.bench5050 }))
        : isZones
          ? v4.zones.backtest.yearlyReturns.map((r) => ({ year: r.year, strat: r.strategy, stratRf: r.strategyRf, bench: r.bench5050 }))
          : asset.backtest.yearlyReturns.map((r) => ({ year: r.year, strat: r.strategy, stratRf: r.strategyRf, bench: r.buyHold }));

      for (const y of rows) {
        const alpha = isNum(y.strat) && isNum(y.bench) ? y.strat - y.bench : null;
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="mono" style="font-weight:700;">${escHtml(y.year)}</td>
          <td class="num mono ${(y.bench || 0) >= 0 ? 'pos' : 'neg'}">${fmtPctFr(y.bench, 1, true)}</td>
          <td class="num mono ${(y.strat || 0) >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">${fmtPctFr(y.strat, 1, true)}</td>
          <td class="num mono ${(y.stratRf || 0) >= 0 ? 'pos' : 'neg'}">${fmtPctFr(y.stratRf, 1, true)}</td>
          <td class="num mono ${(alpha || 0) >= 0 ? 'pos' : 'neg'}">${fmtPctFr(alpha, 1, true)}</td>
        `;
        yrBody.appendChild(tr);
      }
    }

    // Clickable Signal Transition Log
    const logBody = document.getElementById('v4-signal-log-tbody');
    if (logBody) {
      const refAsset = asset || v4.assets.SPX;
      const rev = refAsset.backtest.signalLog.slice().reverse().slice(0, 60);
      logBody.innerHTML = '';
      for (const ev of rev) {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="mono">${fmtDateFr(ev.date)}</td>
          <td>${statusBadgeHtml(ev.status, QuantV4)}</td>
          <td class="num mono">${fmtFr(ev.price, 2)}</td>
          <td class="num mono ${ev.muHatPct > 0 ? 'pos' : 'neg'}">${fmtPctFr(ev.muHatPct, 2, true)}</td>
          <td class="num mono">${fmtPctFr(ev.wRawPct, 1)}</td>
          <td class="num mono ${(ev.fwd5Pct || 0) >= 0 ? 'pos' : 'neg'}">${ev.fwd5Pct != null ? fmtPctFr(ev.fwd5Pct, 2, true) : 'En attente'}</td>
          <td class="num mono ${(ev.fwd10Pct || 0) >= 0 ? 'pos' : 'neg'}">${ev.fwd10Pct != null ? fmtPctFr(ev.fwd10Pct, 2, true) : 'En attente'}</td>
        `;
        tr.addEventListener('click', () => onSelectIdx(ev.idx));
        logBody.appendChild(tr);
      }
    }
  }

  /**
   * TAB 3: Corrélation IA & Clusters GICS
   */
  function renderTabCorrelation(state, v4, ChartsV4, onSelectIdx, onSelectSector) {
    const idx = state.selectedIdx;
    const alloc = v4.portfolio.getAllocationAt(idx);
    const matSnap = v4.portfolio.getCorrelationMatrixAt(idx, state.corrWindow);

    // Top 3 non-US_IT sectors correlated to US_IT
    const peers = alloc.sectors
      .filter((s) => s.id !== 'US_IT')
      .slice()
      .sort((a, b) => b.corrToUsIt - a.corrToUsIt);
    const top3 = peers.slice(0, 3);
    const top3Text = top3.map((s) => `${s.region} ${s.shortName} (${fmtFr(s.corrToUsIt, 2)})`).join(' · ');

    // Effective bets pre-Anti-Cluster (standalone)
    let sumSqStand = 0;
    const standTot = alloc.sectors.reduce((acc, s) => acc + s.wStandalone, 0);
    if (standTot > 1e-9) {
      for (const s of alloc.sectors) {
        const u = s.wStandalone / standTot;
        sumSqStand += u * u;
      }
    }
    const nEffStand = sumSqStand > 1e-12 ? 1 / sumSqStand : 0;

    const kpiEl = document.getElementById('v4-corr-kpis');
    if (kpiEl) {
      kpiEl.innerHTML = `
        <div class="kpi-card" style="border-top:3px solid #1d4ed8;">
          <div class="kpi-label">Absorption Facteur 1 (PC1)</div>
          <div class="kpi-value mono">${fmtPctFr((alloc.pc1AbsorptionRaw || 0) * 100, 1)}</div>
          <div class="kpi-sub mono">Relatif marché : <strong>${fmtPctFr((alloc.pc1AbsorptionRel || 0) * 100, 1)}</strong> · Rétrécissement LW δ = ${fmtFr(alloc.lwDelta, 2)}</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #059669;">
          <div class="kpi-label">Paris Effectifs N_eff (Risque)</div>
          <div class="kpi-value mono">${alloc.activeCountRaw > 0 ? fmtFr(alloc.nEffRC, 1) : '0,0'}</div>
          <div class="kpi-sub mono">Avant Anti-Cluster : ${fmtFr(nEffStand, 1)} · DR : <strong>${alloc.dr != null ? fmtFr(alloc.dr, 2) : '—'}</strong> (${alloc.activeCountRaw}/22 actifs)</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #d97706;">
          <div class="kpi-label">Top Corrélés à US Tech (Cluster IA)</div>
          <div class="kpi-value mono" style="font-size:15px;line-height:1.35;">${escHtml(top3Text || '—')}</div>
          <div class="kpi-sub mono">Corr. synchrone 5j (60 séances) au ${fmtDateFr(alloc.date)}</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #dc2626;">
          <div class="kpi-label">Poids Cluster IA (Brut → Ajusté)</div>
          <div class="kpi-value mono">${fmtPctFr(alloc.aiClusterWeightRaw * 100, 1)} → ${fmtPctFr(alloc.aiClusterWeightAdjusted * 100, 1)}</div>
          <div class="kpi-sub mono">Secteurs corrélés &gt; 0 à US_IT · Cash : ${fmtPctFr(alloc.cashRaw * 100, 1)}</div>
        </div>
      `;
    }

    const matCanvas = document.getElementById('v4-chart-corr-matrix');
    if (matCanvas && ChartsV4) {
      ChartsV4.renderCorrelationMatrix22(matCanvas, matSnap, {
        sortMode: state.corrSortMode,
        onSelectSector,
      });
    }

    const rollCanvas = document.getElementById('v4-chart-rolling-ai');
    if (rollCanvas && ChartsV4) {
      ChartsV4.renderRollingAiCorrChart(rollCanvas, v4.portfolio, v4.dates, {
        startIdx: v4.backtestStartIdx,
        selectedIdx: idx,
        onSelectIdx,
      });
    }

    const barCanvas = document.getElementById('v4-chart-anticluster');
    if (barCanvas && ChartsV4) {
      ChartsV4.renderAntiClusterComparisonChart(barCanvas, alloc);
    }
  }

  /**
   * TAB 4: Audit Formules, Export Excel & Santé des Données
   */
  function renderTabAudit(state, v4, QuantV4) {
    const idx = state.selectedIdx;
    const asset = v4.assets[state.auditAssetId] || v4.assets.SPX;
    const audit = asset.getFormulaAuditAt(idx);
    const alloc = v4.portfolio.getAllocationAt(idx);
    const dh = v4.dataHealth;
    const macroCtx = dh.macroContextAt(idx);

    const titleEl = document.getElementById('v4-audit-heading');
    if (titleEl) {
      titleEl.textContent = `Auditer la séance du ${fmtDateFr(audit.date)} — ${audit.assetName} (${audit.ticker})`;
    }

    const bodyEl = document.getElementById('v4-audit-steps');
    if (bodyEl) {
      const fRows = audit.features.map((f) => `
        <tr>
          <td><strong>${escHtml(f.labelFr)}</strong><div class="mono cell-sub">${escHtml(f.formulaFr)}</div></td>
          <td class="num mono">${f.raw != null ? fmtFr(f.raw, 4) : '—'}</td>
          <td class="num mono">${f.rank != null ? fmtPctFr(f.rank * 100, 1) : '—'}</td>
          <td class="num mono">${f.z != null ? fmtFr(f.z, 4) : '0,0000'}</td>
          <td class="num mono">${fmtFr(f.beta, 5)}</td>
          <td class="num mono ${f.contrib >= 0 ? 'pos' : 'neg'}">${fmtFr(f.contrib, 5)}</td>
          <td class="num mono ${f.contribBps >= 0 ? 'pos' : 'neg'}">${fmtFr(f.contribBps, 1)} bps</td>
        </tr>
      `).join('');

      const secRow = alloc.sectors.find((s) => s.id === audit.assetId);
      const step4SectorNote = secRow
        ? `Poids Brut (avant Anti-Cluster) : <strong>${fmtPctFr(secRow.wStandalone * 100, 2)}</strong> → Après Anti-Cluster IA : <strong>${fmtPctFr(secRow.wRaw * 100, 2)}</strong> (Impact : ${fmtPctFr(secRow.antiClusterImpact * 100, 2, true)}, Contrib. Risque : ${fmtPctFr(secRow.riskContrib * 100, 1)})`
        : `Allocation Zone QP : US <strong>${fmtPctFr(alloc.wUSRaw * 100, 1)}</strong> · Europe <strong>${fmtPctFr(alloc.wEURaw * 100, 1)}</strong> · Cash / Couverture Futures <strong>${fmtPctFr(alloc.cashRaw * 100, 1)}</strong>`;

      const fwd5Html = audit.exPost.fwd5 != null
        ? `<strong class="${audit.exPost.fwd5 >= 0 ? 'pos' : 'neg'}">${fmtPctFr(audit.exPost.fwd5 * 100, 2, true)}</strong>`
        : '<span class="badge badge-neutral">En attente (donnée future non encore réalisée)</span>';
      const fwd10Html = audit.exPost.fwd10 != null
        ? `<strong class="${audit.exPost.fwd10 >= 0 ? 'pos' : 'neg'}">${fmtPctFr(audit.exPost.fwd10 * 100, 2, true)}</strong>`
        : '<span class="badge badge-neutral">En attente (donnée future non encore réalisée)</span>';

      bodyEl.innerHTML = `
        <div class="audit-step">
          <div class="audit-step-hdr">
            <span class="step-pill">Étapes 1 &amp; 2</span>
            <strong>Facteurs Bruts, Scores Normaux de Van der Waerden &amp; Régression GLS-Ridge de Zellner (g = 1)</strong>
            <span class="mono cell-sub">Embargo strict s ≤ ${audit.embargoEndDate ? fmtDateFr(audit.embargoEndDate) : '—'} (${audit.trainCount} obs.)</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Facteur Causal Synchrone</th>
                  <th class="num">Valeur Brute</th>
                  <th class="num">Rang Causal</th>
                  <th class="num">Score Normal z</th>
                  <th class="num">Bêta (g = 1)</th>
                  <th class="num">Contribution IR</th>
                  <th class="num">Impact (bps)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Constante β₀ (Dérive causale)</strong></td>
                  <td class="num mono">1</td>
                  <td class="num mono">—</td>
                  <td class="num mono">1,0000</td>
                  <td class="num mono">${fmtFr(audit.beta0, 5)}</td>
                  <td class="num mono ${audit.beta0 >= 0 ? 'pos' : 'neg'}">${fmtFr(audit.beta0, 5)}</td>
                  <td class="num mono ${audit.beta0Bps >= 0 ? 'pos' : 'neg'}">${fmtFr(audit.beta0Bps, 1)} bps</td>
                </tr>
                ${fRows}
                <tr class="row-total">
                  <td colspan="5"><strong>Somme exacte IR_hat = β₀ + Σ(β_k · z_k) · Contrôle d'écart = ${fmtFr(audit.sumCheckDiff, 6)}</strong></td>
                  <td class="num mono"><strong>${fmtFr(audit.irHat, 5)}</strong></td>
                  <td class="num mono"><strong>${fmtFr(audit.muHat * 10000, 1)} bps</strong></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="audit-grid-3">
          <div class="audit-step">
            <div class="audit-step-hdr"><span class="step-pill">Étape 3</span><strong>Volatilité Causale &amp; Espérance E[r]</strong></div>
            <div class="audit-kv mono">
              <div><span>Vol. Réalisée 20j (ann.)</span><strong>${fmtPctFr((audit.rvAnn || 0) * 100, 1)}</strong></div>
              <div><span>Semi-Vol. Baissière (ann.)</span><strong>${fmtPctFr((audit.downAnn || 0) * 100, 1)}</strong></div>
              <div><span>Vol. Implicite (si indice)</span><strong>${audit.ivAnn != null ? fmtPctFr(audit.ivAnn * 100, 1) : 'Non applicable (Secteur)'}</strong></div>
              <div><span>Vol. Horizon σ_${audit.horizon}j</span><strong>${fmtPctFr((audit.sigH || 0) * 100, 2)}</strong></div>
              <div><span>E[r] = IR_hat × σ_${audit.horizon}j</span><strong class="${audit.muHat > 0 ? 'pos' : 'neg'}">${fmtPctFr(audit.muHat * 100, 2, true)}</strong></div>
              <div><span>Probabilité Φ(IR_hat)</span><strong>${fmtPctFr(audit.probPos * 100, 1)}</strong></div>
            </div>
          </div>

          <div class="audit-step">
            <div class="audit-step-hdr"><span class="step-pill">Étape 4</span><strong>Dimensionnement Half-Kelly &amp; Anti-Cluster</strong></div>
            <div class="audit-kv mono">
              <div><span>Formule Half-Kelly (γ = 2)</span><strong>clip(μ / 2σ² ; 0 ; 1)</strong></div>
              <div><span>Ratio brut μ / 2σ²</span><strong>${fmtFr(audit.rawKelly, 4)}</strong></div>
              <div><span>Signal Jour (w_raw)</span><strong class="${audit.wRaw > 0 ? 'pos' : 'neg'}">${fmtPctFr(audit.wRaw * 100, 1)}</strong></div>
              <div><span>Portefeuille Lissé (w_tranche)</span><strong>${fmtPctFr(audit.wTranche * 100, 1)}</strong></div>
              <div><span>Statut CT sans seuil</span>${statusBadgeHtml(audit.status, QuantV4)}</div>
            </div>
            <p class="audit-note">${step4SectorNote}</p>
          </div>

          <div class="audit-step">
            <div class="audit-step-hdr"><span class="step-pill">Étape 5</span><strong>Contrôle Ex-Post (Isolé — Jamais utilisé en entrée)</strong></div>
            <div class="audit-kv mono">
              <div><span>Rendement réalisé +5 séances</span><span>${fwd5Html}</span></div>
              <div><span>Rendement réalisé +10 séances</span><span>${fwd10Html}</span></div>
              <div><span>Moyenne historique causale</span><strong>${fmtPctFr(audit.baselineMu * 100, 2, true)}</strong></div>
              <div><span>Réconciliation Excel</span><strong class="pos">Écart = ${fmtFr(audit.sumCheckDiff, 6)}</strong></div>
            </div>
            <p class="audit-note">Ces rendements ex-post servent uniquement à vérifier la qualité prédictive a posteriori ; ils ne sont jamais injectés avant t + H.</p>
          </div>
        </div>
      `;
    }

    // Data Health Diagnostic Panel
    const healthEl = document.getElementById('v4-data-health');
    if (healthEl) {
      const xlsxLoaded = typeof window !== 'undefined' && typeof window.XLSX !== 'undefined';
      healthEl.innerHTML = `
        <div class="health-grid mono">
          <div class="health-item"><span>Séances totales</span><strong>${dh.totalSessions}</strong><small>Chauffe : ${dh.warmupSessions} · Backtest : ${dh.backtestSessions}</small></div>
          <div class="health-item"><span>Actifs Prix chargés</span><strong>${dh.priceAssetsCount} / 25</strong><small>3 indices + 22 secteurs GICS</small></div>
          <div class="health-item"><span>Séries Macro chargées</span><strong>${dh.macroCount} / 9</strong><small>Taux, HY, VIX/VIX3M/V2X, SPW, SKEW</small></div>
          <div class="health-item"><span>Séries Breadth</span><strong>${dh.breadthCount * 2} séries (${dh.breadthCount} indices)</strong><small>% &gt; MM20 &amp; % &gt; MM50</small></div>
          <div class="health-item"><span>Valeurs #N/A restantes</span><strong class="${dh.naCount === 0 ? 'pos' : 'neg'}">${dh.naCount}</strong><small>Période ${fmtDateFr(dh.startDate)} → ${fmtDateFr(dh.endDate)}</small></div>
          <div class="health-item"><span>Mode Hors-ligne</span><strong class="pos">100 % Autonome</strong><small>Graphiques &amp; CSV natifs · XLSX : ${xlsxLoaded ? 'actif' : 'hors-ligne (CSV natif actif)'}</small></div>
        </div>
        <div class="macro-context-strip mono">
          <span>Contexte macro au ${fmtDateFr(macroCtx.date)} :</span>
          <span>VIX <strong>${fmtFr(macroCtx.vix, 2)}</strong> / VIX3M <strong>${fmtFr(macroCtx.vix3m, 2)}</strong></span>
          <span>V2X <strong>${fmtFr(macroCtx.v2x, 2)}</strong></span>
          <span>US HY <strong>${fmtFr(macroCtx.usHy, 2)}%</strong> · EU HY <strong>${fmtFr(macroCtx.euHy, 2)}%</strong></span>
          <span>US 10A <strong>${fmtFr(macroCtx.us10y, 2)}%</strong> · Bund 10A <strong>${fmtFr(macroCtx.de10y, 2)}%</strong></span>
          <span>Ratio SPW/SPX <strong>${fmtFr(macroCtx.spwSpxRatio, 3)}</strong> · SKEW <strong>${fmtFr(macroCtx.skew, 1)}</strong></span>
        </div>
      `;
    }
  }

  root.MTS = root.MTS || {};
  root.MTS.UiV4 = {
    fmtFr,
    fmtPctFr,
    fmtDateFr,
    renderTabCockpit,
    renderTabBacktest,
    renderTabCorrelation,
    renderTabAudit,
  };
})(typeof window !== 'undefined' ? window : globalThis);
