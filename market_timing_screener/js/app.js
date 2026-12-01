/* global window, document */
(function (root) {
  'use strict';

  const MTS = root.MTS;
  const Config = MTS.Config;
  const Engine = MTS.Engine;
  const Backtest = MTS.Backtest;
  const Models = MTS.Models;
  const QuantV3 = MTS.QuantV3;
  const Demo = MTS.Demo;
  const Parser = MTS.Parser;
  const Charts = MTS.Charts;

  const state = {
    dataset: null,
    results: {},
    modelResults: {},
    v3Results: {},
    params: JSON.parse(JSON.stringify(Config.DEFAULT_PARAMS)),
    activeTab: 'v3',
    regionFilter: 'ALL',
    sortKey: 'score',
    sortDir: 'asc',
    v3AssetId: 'SPX',
    ctaAssetId: 'SPX',
    txCostBps: 5,
    selectedAssetId: 'SPX',
    detailRange: 252,
    btAssetId: 'SPX',
    btMode: 'confirmed',
  };

  function fmtNum(v, dec) {
    if (v == null || !Number.isFinite(v)) return '—';
    return v.toLocaleString('fr-FR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtPct(v, dec) {
    if (v == null || !Number.isFinite(v)) return '—';
    const sign = v > 0 ? '+' : '';
    return sign + v.toFixed(dec != null ? dec : 2) + '%';
  }

  function scoreColor(score) {
    if (score == null || !Number.isFinite(score)) return '#64748b';
    if (score < state.params.fearThreshold) return '#059669';
    if (score > state.params.greedThreshold) return '#dc2626';
    if (score < 42) return '#0d9488';
    if (score > 58) return '#ea580c';
    return '#334155';
  }

  function heatmapBg(score) {
    if (score == null || !Number.isFinite(score)) return { bg: '#f1f5f9', fg: '#64748b' };
    if (score < state.params.fearThreshold) return { bg: '#d1fae5', fg: '#065f46' };
    if (score < 40) return { bg: '#ecfdf5', fg: '#047857' };
    if (score <= 60) return { bg: '#f8fafc', fg: '#334155' };
    if (score <= state.params.greedThreshold) return { bg: '#fff7ed', fg: '#c2410c' };
    return { bg: '#fee2e2', fg: '#991b1b' };
  }

  function showStatus(msg, type) {
    const banner = document.getElementById('status-banner');
    const text = document.getElementById('status-text');
    banner.className = 'status-banner visible ' + (type || '');
    text.textContent = msg;
  }

  function hideStatus() {
    document.getElementById('status-banner').className = 'status-banner';
  }

  function recompute() {
    state.results = Engine.computeAll(Config.UNIVERSE, state.dataset, state.params);
    state.modelResults = {};
    state.v3Results = {};

    const sysCache = QuantV3 ? {
      US: QuantV3.computeRegionalSystemicRisk('US', state.dataset, Config),
      EU: QuantV3.computeRegionalSystemicRisk('EU', state.dataset, Config),
    } : null;

    for (const id of Object.keys(state.results)) {
      if (Models) {
        state.modelResults[id] = Models.computeInstitutionalModels(
          state.results[id],
          state.dataset,
          Engine,
          Backtest,
          { txCostBps: state.txCostBps }
        );
      }
      if (QuantV3) {
        state.v3Results[id] = QuantV3.computeV3(
          state.results[id],
          state.dataset,
          Config,
          Engine,
          Backtest,
          { startDate: '2022-01-01', txCostBps: state.txCostBps, systemicCache: sysCache }
        );
      }
    }
    const availableIds = Object.keys(state.results);
    if (availableIds.length && !state.results[state.v3AssetId]) {
      state.v3AssetId = availableIds[0];
    }
    if (availableIds.length && !state.results[state.ctaAssetId]) {
      state.ctaAssetId = availableIds[0];
    }
    if (availableIds.length && !state.results[state.selectedAssetId]) {
      state.selectedAssetId = availableIds[0];
    }
    if (availableIds.length && !state.results[state.btAssetId]) {
      state.btAssetId = availableIds[0];
    }
    renderAll();
  }

  function renderHeader() {
    const dot = document.getElementById('source-dot');
    const label = document.getElementById('source-label');
    dot.className = 'source-dot' + (state.dataset.isDemo ? ' demo' : '');
    label.textContent = state.dataset.sourceName;

    const dates = state.dataset.dates || [];
    const lastDate = dates.length ? dates[dates.length - 1] : '—';
    const firstDate = dates.length ? dates[0] : '—';
    document.getElementById('header-date-meta').textContent =
      `${dates.length} séances · ${firstDate} → ${lastDate}`;

    document.getElementById('lbl-fear-th').textContent = state.params.fearThreshold;
    document.getElementById('lbl-greed-th').textContent = state.params.greedThreshold;
  }

  function renderFlagships() {
    const grid = document.getElementById('flagship-grid');
    grid.innerHTML = '';

    for (const f of Config.FLAGSHIP_INDICES) {
      const res = state.results[f.id];
      const lat = res && res.latest;
      const card = document.createElement('div');
      card.className = 'card flagship-card';

      if (!lat) {
        card.innerHTML = `
          <div class="flagship-top">
            <div>
              <div class="flagship-name">${f.name}</div>
              <div class="flagship-ticker mono">${f.ticker}</div>
            </div>
            <span class="badge badge-neutral">Absent du fichier</span>
          </div>
          <div class="card-subtitle">Importez cette série dans l'onglet PRICES pour activer le suivi.</div>
        `;
        grid.appendChild(card);
        continue;
      }

      const regime = Engine.getRegimeInfo(lat.score, state.params.fearThreshold, state.params.greedThreshold);
      const alertMeta = Engine.getAlertMeta(lat.alert);
      const col = scoreColor(lat.score);

      card.innerHTML = `
        <div class="flagship-top">
          <div>
            <div class="flagship-name"><span class="region-tag ${f.region.toLowerCase()}">${f.region}</span>${f.name}</div>
            <div class="flagship-ticker mono">${f.ticker} · ${fmtNum(lat.price, 2)}</div>
          </div>
          <span class="badge ${alertMeta.cls}">${alertMeta.label}</span>
        </div>
        <div class="flagship-body">
          <div>
            <div class="score-big mono" style="color:${col}">${lat.score.toFixed(1)}</div>
            <div style="font-size:12px;font-weight:600;color:${col};margin-top:4px;">${regime.label}</div>
          </div>
          <div style="text-align:right;" class="mono">
            <div class="${lat.perf5d >= 0 ? 'pos' : 'neg'}" style="font-size:13px;font-weight:600;">5j : ${fmtPct(lat.perf5d, 2)}</div>
            <div class="${lat.perf20d >= 0 ? 'pos' : 'neg'}" style="font-size:12px;">20j : ${fmtPct(lat.perf20d, 2)}</div>
          </div>
        </div>
        <div class="score-bar-track">
          <div class="score-bar-marker" style="left:${lat.score.toFixed(1)}%;"></div>
        </div>
        <div class="flagship-foot">
          <span>Δ Score 5j : <strong class="mono">${lat.scoreDelta5d != null ? (lat.scoreDelta5d >= 0 ? '+' : '') + lat.scoreDelta5d.toFixed(1) : '—'}</strong></span>
          <span>${lat.activePillars}/5 piliers actifs</span>
        </div>
      `;

      card.addEventListener('click', () => {
        state.selectedAssetId = f.id;
        switchTab('detail');
      });
      grid.appendChild(card);
    }
  }

  function getFilteredSortedRows() {
    const rows = [];
    for (const asset of Config.UNIVERSE) {
      const res = state.results[asset.id];
      if (!res || !res.latest) continue;
      const lat = res.latest;

      if (state.regionFilter === 'US' && asset.region !== 'US') continue;
      if (state.regionFilter === 'EU' && asset.region !== 'EU') continue;
      if (state.regionFilter === 'ALERTS' && lat.alert === 'NEUTRAL') continue;

      rows.push({ asset, lat });
    }

    const dir = state.sortDir === 'asc' ? 1 : -1;
    const alertRank = { BUY_CONFIRMED: 1, PRE_BUY: 2, SELL_CONFIRMED: 3, PRE_SELL: 4, NEUTRAL: 5 };

    rows.sort((a, b) => {
      const k = state.sortKey;
      let va, vb;
      if (k === 'name') { va = a.asset.name; vb = b.asset.name; return va.localeCompare(vb) * dir; }
      if (k === 'ticker') { va = a.asset.ticker; vb = b.asset.ticker; return va.localeCompare(vb) * dir; }
      if (k === 'alert') { va = alertRank[a.lat.alert] || 9; vb = alertRank[b.lat.alert] || 9; return (va - vb) * dir; }
      va = a.lat[k] != null ? a.lat[k] : 999999;
      vb = b.lat[k] != null ? b.lat[k] : 999999;
      return (va - vb) * dir;
    });

    return rows;
  }

  function renderScreenerTable() {
    const tbody = document.getElementById('screener-tbody');
    tbody.innerHTML = '';
    const rows = getFilteredSortedRows();

    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:24px;">Aucun actif ne correspond au filtre sélectionné.</td></tr>';
      return;
    }

    for (const { asset, lat } of rows) {
      const alertMeta = Engine.getAlertMeta(lat.alert);
      const col = scoreColor(lat.score);
      const pKeys = ['momentum', 'excess', 'volatility', 'breadth', 'credit'];

      const miniHtml = pKeys.map((pk) => {
        const v = lat.pillars[pk];
        const hb = heatmapBg(v);
        const txt = v != null ? Math.round(v) : '·';
        return `<span class="mini-pillar-dot" style="background:${hb.bg};color:${hb.fg};" title="${pk}: ${v != null ? v.toFixed(1) : 'N/A'}">${txt}</span>`;
      }).join('');

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>
          <span class="region-tag ${asset.region.toLowerCase()}">${asset.region}</span>
          <strong>${asset.name}</strong>
        </td>
        <td class="mono" style="color:var(--text-muted);font-size:12px;">${asset.ticker}</td>
        <td class="num mono">${fmtNum(lat.price, 2)}</td>
        <td class="num mono ${lat.perf5d >= 0 ? 'pos' : 'neg'}">${fmtPct(lat.perf5d, 2)}</td>
        <td class="num mono ${lat.perf20d >= 0 ? 'pos' : 'neg'}">${fmtPct(lat.perf20d, 2)}</td>
        <td class="num mono" style="font-weight:700;font-size:14px;color:${col}">${lat.score.toFixed(1)}</td>
        <td class="num mono ${lat.scoreDelta5d >= 0 ? 'pos' : 'neg'}">${lat.scoreDelta5d != null ? (lat.scoreDelta5d >= 0 ? '+' : '') + lat.scoreDelta5d.toFixed(1) : '—'}</td>
        <td><span class="badge ${alertMeta.cls}">${alertMeta.short}</span></td>
        <td class="num"><div class="mini-pillars">${miniHtml}</div></td>
      `;

      tr.addEventListener('click', () => {
        state.selectedAssetId = asset.id;
        switchTab('detail');
      });
      tbody.appendChild(tr);
    }
  }

  function renderHeatmap() {
    const body = document.getElementById('heatmap-body');
    body.innerHTML = '';

    for (const s of Config.GICS_SECTORS) {
      const usId = 'US_' + s.key;
      const euId = 'EU_' + s.key;
      const usRes = state.results[usId];
      const euRes = state.results[euId];

      const row = document.createElement('div');
      row.className = 'heatmap-row';

      const makeCell = (id, res, ticker) => {
        const div = document.createElement('div');
        div.className = 'heatmap-cell';
        if (!res || !res.latest) {
          div.style.background = '#f1f5f9';
          div.innerHTML = `<span class="mono" style="font-size:12px;color:#64748b;">${ticker}</span><span style="font-size:12px;color:#94a3b8;">Absent</span>`;
          return div;
        }
        const lat = res.latest;
        const style = heatmapBg(lat.score);
        const alertMeta = Engine.getAlertMeta(lat.alert);
        div.style.background = style.bg;
        div.style.color = style.fg;
        div.innerHTML = `
          <div>
            <div class="heatmap-cell-score mono">${lat.score.toFixed(1)}</div>
            <div style="font-size:11px;opacity:0.85;" class="mono">${ticker}</div>
          </div>
          <div class="heatmap-cell-meta">
            <div><span class="badge ${alertMeta.cls}">${alertMeta.short}</span></div>
            <div class="mono" style="margin-top:4px;font-weight:600;">5j ${fmtPct(lat.perf5d, 1)} · 20j ${fmtPct(lat.perf20d, 1)}</div>
          </div>
        `;
        div.addEventListener('click', () => {
          state.selectedAssetId = id;
          switchTab('detail');
        });
        return div;
      };

      const label = document.createElement('div');
      label.className = 'heatmap-sector-label';
      label.textContent = s.name;

      row.appendChild(label);
      row.appendChild(makeCell(usId, usRes, s.usTicker));
      row.appendChild(makeCell(euId, euRes, s.euTicker));
      body.appendChild(row);
    }
  }

  function populateSelects() {
    const selects = [
      { el: document.getElementById('v3-asset-select'), current: state.v3AssetId },
      { el: document.getElementById('cta-asset-select'), current: state.ctaAssetId },
      { el: document.getElementById('detail-asset-select'), current: state.selectedAssetId },
      { el: document.getElementById('bt-asset-select'), current: state.btAssetId },
    ];
    for (const { el, current } of selects) {
      if (!el) continue;
      el.innerHTML = '';
      for (const a of Config.UNIVERSE) {
        if (!state.results[a.id]) continue;
        const opt = document.createElement('option');
        opt.value = a.id;
        opt.textContent = `[${a.region}] ${a.name} (${a.ticker})`;
        if (a.id === current) opt.selected = true;
        el.appendChild(opt);
      }
    }
  }

  function renderDetail() {
    const res = state.results[state.selectedAssetId];
    if (!res || !res.latest) return;
    const lat = res.latest;
    const regime = Engine.getRegimeInfo(lat.score, state.params.fearThreshold, state.params.greedThreshold);
    const alertMeta = Engine.getAlertMeta(lat.alert);

    document.getElementById('detail-chart-title').textContent = `${res.asset.name} (${res.asset.ticker}) — Prix & Signaux`;
    document.getElementById('detail-alert-badge').innerHTML = `<span class="badge ${alertMeta.cls}">${alertMeta.label}</span>`;
    document.getElementById('detail-score-summary').textContent = `Score actuel : ${lat.score.toFixed(1)} / 100 (${regime.label})`;
    document.getElementById('detail-date-label').textContent = lat.date;

    const breakdown = document.getElementById('pillar-breakdown');
    breakdown.innerHTML = '';
    for (const pm of Config.PILLAR_META) {
      const val = lat.pillars[pm.key];
      const w = state.params.weights[pm.key];
      const col = scoreColor(val);
      const item = document.createElement('div');
      item.innerHTML = `
        <div class="pillar-row-top">
          <div>
            <strong>${pm.label}</strong>
            <span style="color:var(--text-muted);font-size:11px;"> (${w}%)</span>
          </div>
          <span class="mono" style="font-weight:700;color:${col}">${val != null ? val.toFixed(1) : 'N/A (redistribué)'}</span>
        </div>
        <div class="pillar-bar-bg">
          <div class="pillar-bar-fill" style="width:${val != null ? val.toFixed(1) : 0}%;background:${col};"></div>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">${pm.desc}</div>
      `;
      breakdown.appendChild(item);
    }

    if (state.activeTab === 'detail') {
      Charts.renderPriceChart('chart-price', res, state.detailRange);
      Charts.renderScoreChart('chart-score', res, state.params, state.detailRange);
    }
  }

  function renderBacktest() {
    const res = state.results[state.btAssetId];
    if (!res) return;
    const bt = Backtest.runBacktest(res, { triggerMode: state.btMode });

    const kpiGrid = document.getElementById('bt-kpi-grid');
    const stLC = bt.stats.longCash;
    const stLS = bt.stats.longShort;
    const stBH = bt.stats.buyHold;

    kpiGrid.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Long / Cash (Long-Only)</div>
        <div class="kpi-value mono ${stLC.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stLC.totalReturn, 1)}</div>
        <div class="kpi-sub mono">Sharpe ${fmtNum(stLC.sharpe, 2)} · MaxDD ${fmtPct(stLC.maxDD, 1)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Long / Short (Overlay)</div>
        <div class="kpi-value mono ${stLS.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stLS.totalReturn, 1)}</div>
        <div class="kpi-sub mono">Sharpe ${fmtNum(stLS.sharpe, 2)} · MaxDD ${fmtPct(stLS.maxDD, 1)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Buy &amp; Hold (${res.asset.id})</div>
        <div class="kpi-value mono ${stBH.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stBH.totalReturn, 1)}</div>
        <div class="kpi-sub mono">Sharpe ${fmtNum(stBH.sharpe, 2)} · MaxDD ${fmtPct(stBH.maxDD, 1)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Activité des Signaux</div>
        <div class="kpi-value mono">${bt.events.length}</div>
        <div class="kpi-sub mono">${bt.stats.tradesCount} bascules de position</div>
      </div>
    `;

    // Event study table
    const evBody = document.getElementById('bt-event-tbody');
    evBody.innerHTML = '';
    const order = ['BUY_CONFIRMED', 'PRE_BUY', 'SELL_CONFIRMED', 'PRE_SELL'];
    for (const et of order) {
      const es = bt.eventStats[et];
      const am = Engine.getAlertMeta(et);
      const h5 = es.horizons[5];
      const h10 = es.horizons[10];
      const h20 = es.horizons[20];
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><span class="badge ${am.cls}">${am.label}</span></td>
        <td class="num mono">${es.totalEvents}</td>
        <td class="num mono ${h5.mean >= 0 ? 'pos' : 'neg'}">${fmtPct(h5.mean, 2)}</td>
        <td class="num mono">${h5.hitRate != null ? h5.hitRate.toFixed(0) + '%' : '—'}</td>
        <td class="num mono ${h10.mean >= 0 ? 'pos' : 'neg'}">${fmtPct(h10.mean, 2)}</td>
        <td class="num mono">${h10.hitRate != null ? h10.hitRate.toFixed(0) + '%' : '—'}</td>
        <td class="num mono ${h20.mean >= 0 ? 'pos' : 'neg'}">${fmtPct(h20.mean, 2)}</td>
        <td class="num mono">${h20.hitRate != null ? h20.hitRate.toFixed(0) + '%' : '—'}</td>
      `;
      evBody.appendChild(tr);
    }

    // Signal journal (most recent first)
    const logBody = document.getElementById('bt-log-tbody');
    logBody.innerHTML = '';
    const revEvents = [...bt.events].reverse();
    document.getElementById('bt-log-count').textContent = `${revEvents.length} événements historiques`;
    for (const ev of revEvents) {
      const am = Engine.getAlertMeta(ev.type);
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="mono">${ev.date}</td>
        <td><span class="badge ${am.cls}">${am.label}</span></td>
        <td class="num mono">${fmtNum(ev.price, 2)}</td>
        <td class="num mono" style="font-weight:600;">${ev.score.toFixed(1)}</td>
        <td class="num mono ${ev.fwd5 >= 0 ? 'pos' : 'neg'}">${fmtPct(ev.fwd5, 2)}</td>
        <td class="num mono ${ev.fwd10 >= 0 ? 'pos' : 'neg'}">${fmtPct(ev.fwd10, 2)}</td>
        <td class="num mono ${ev.fwd20 >= 0 ? 'pos' : 'neg'}">${fmtPct(ev.fwd20, 2)}</td>
      `;
      logBody.appendChild(tr);
    }

    if (state.activeTab === 'backtest') {
      Charts.renderEquityChart('chart-equity', bt);
    }
  }

  function fmtTriggerCell(trig) {
    if (!trig || trig.level == null) return '<span class="mono" style="color:var(--text-muted)">—</span>';
    const d = trig.distPct;
    const cls = trig.status === 'LONG' ? 'pos' : 'neg';
    const arrow = trig.status === 'LONG' ? '▲' : '▼';
    return `<div class="mono" style="font-weight:600;">${fmtNum(trig.level, 2)}</div><div class="mono ${cls}" style="font-size:11px;">${arrow} ${fmtPct(d, 2)}</div>`;
  }

  function renderCtaLab() {
    if (!Models) return;
    const mRes = state.modelResults[state.ctaAssetId];
    if (!mRes) return;

    const hr = mRes.horseRace;
    const stBH = hr.stats.buyHold;
    const stM1 = hr.stats.ctaRegime;
    const stM2 = hr.stats.ctaFlows;
    const stV1 = hr.stats.fgV1;

    const kpiGrid = document.getElementById('cta-kpi-grid');
    if (kpiGrid) {
      kpiGrid.innerHTML = `
        <div class="kpi-card" style="border-top:3px solid #059669;">
          <div class="kpi-label">Modèle 1 · CTA + Régime Vol/Crédit</div>
          <div class="kpi-value mono ${stM1.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stM1.totalReturn, 1)}</div>
          <div class="kpi-sub mono">Sharpe <strong>${fmtNum(stM1.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stM1.maxDD, 1)}</strong> · ${stM1.trades} rot.</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #1d4ed8;">
          <div class="kpi-label">Modèle 2 · Flux CTA &amp; Squeeze</div>
          <div class="kpi-value mono ${stM2.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stM2.totalReturn, 1)}</div>
          <div class="kpi-sub mono">Sharpe <strong>${fmtNum(stM2.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stM2.maxDD, 1)}</strong> · ${stM2.trades} rot.</div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #475569;">
          <div class="kpi-label">Benchmark · Buy &amp; Hold (${mRes.asset.id})</div>
          <div class="kpi-value mono ${stBH.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stBH.totalReturn, 1)}</div>
          <div class="kpi-sub mono">Sharpe <strong>${fmtNum(stBH.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stBH.maxDD, 1)}</strong></div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #dc2626;">
          <div class="kpi-label">Référence V1 · Fear &amp; Greed Pur</div>
          <div class="kpi-value mono ${stV1.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stV1.totalReturn, 1)}</div>
          <div class="kpi-sub mono">Sharpe <strong>${fmtNum(stV1.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stV1.maxDD, 1)}</strong> · ${stV1.trades} rot.</div>
        </div>
      `;
    }

    // Trigger radar table across all universe assets
    const tbody = document.getElementById('cta-triggers-tbody');
    if (tbody) {
      tbody.innerHTML = '';
      for (const a of Config.UNIVERSE) {
        const mr = state.modelResults[a.id];
        if (!mr || !mr.ctaSnapshot) continue;
        const snap = mr.ctaSnapshot;
        const m1Meta = Models.getRegimeStateMeta(snap.stateRegime);
        const m2Meta = Models.getFlowStateMeta(snap.stateFlows);
        const posCls = snap.ctaNetPos >= 15 ? 'pos' : (snap.ctaNetPos <= -15 ? 'neg' : '');

        const tr = document.createElement('tr');
        if (a.id === state.ctaAssetId) {
          tr.style.background = '#eff6ff';
        }
        tr.innerHTML = `
          <td>
            <span class="region-tag ${a.region.toLowerCase()}">${a.region}</span>
            <strong>${a.name}</strong>
            <div class="mono" style="font-size:11px;color:var(--text-muted);">${a.ticker}</div>
          </td>
          <td class="num mono">${fmtNum(snap.price, 2)}</td>
          <td class="num mono ${posCls}" style="font-weight:700;font-size:14px;">${fmtPct(snap.ctaNetPos, 0)}</td>
          <td class="num mono ${(snap.ctaDelta5d || 0) >= 0 ? 'pos' : 'neg'}">${snap.ctaDelta5d != null ? fmtPct(snap.ctaDelta5d, 0) : '—'}</td>
          <td><span class="badge ${m1Meta.cls}">${m1Meta.short}</span></td>
          <td><span class="badge ${m2Meta.cls}">${m2Meta.short}</span></td>
          <td class="num">${fmtTriggerCell(snap.triggers.short20)}</td>
          <td class="num">${fmtTriggerCell(snap.triggers.med50)}</td>
          <td class="num">${fmtTriggerCell(snap.triggers.long100)}</td>
          <td class="num">${fmtTriggerCell(snap.triggers.secular200)}</td>
        `;
        tr.addEventListener('click', () => {
          state.ctaAssetId = a.id;
          const sel = document.getElementById('cta-asset-select');
          if (sel) sel.value = a.id;
          renderCtaLab();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        tbody.appendChild(tr);
      }
    }

    if (state.activeTab === 'cta') {
      Charts.renderHorseRaceChart('chart-horse-race', hr);
      Charts.renderCtaPosChart('chart-cta-pos', mRes, 520);
    }
  }

  function renderV3() {
    if (!QuantV3) return;
    const v3 = state.v3Results[state.v3AssetId];
    if (!v3) return;

    const bt = v3.backtest;
    const stBH = bt.stats.buyHold;
    const stLO = bt.stats.v3LO;
    const stOV = bt.stats.v3OV;
    const lat = v3.latest;

    const kpiGrid = document.getElementById('v3-kpi-grid');
    if (kpiGrid) {
      const alphaLO = (stLO.totalReturn || 0) - (stBH.totalReturn || 0);
      kpiGrid.innerHTML = `
        <div class="kpi-card" style="border-top:3px solid #059669;">
          <div class="kpi-label">Quant V3 Long-Only (${bt.startDate.slice(0, 4)}–${bt.endDate.slice(0, 4)})</div>
          <div class="kpi-value mono ${stLO.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stLO.totalReturn, 1)}</div>
          <div class="kpi-sub mono">Alpha <strong>${fmtPct(alphaLO, 1)}</strong> · Sharpe <strong>${fmtNum(stLO.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stLO.maxDD, 1)}</strong></div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #1d4ed8;">
          <div class="kpi-label">Quant V3 Overlay (-30%..120%)</div>
          <div class="kpi-value mono ${stOV.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stOV.totalReturn, 1)}</div>
          <div class="kpi-sub mono">CAGR <strong>${fmtPct(stOV.cagr, 1)}</strong> · Sharpe <strong>${fmtNum(stOV.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stOV.maxDD, 1)}</strong></div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #475569;">
          <div class="kpi-label">Benchmark Buy &amp; Hold (${v3.asset.id})</div>
          <div class="kpi-value mono ${stBH.totalReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(stBH.totalReturn, 1)}</div>
          <div class="kpi-sub mono">CAGR <strong>${fmtPct(stBH.cagr, 1)}</strong> · Sharpe <strong>${fmtNum(stBH.sharpe, 2)}</strong> · MaxDD <strong>${fmtPct(stBH.maxDD, 1)}</strong></div>
        </div>
        <div class="kpi-card" style="border-top:3px solid #0f172a;">
          <div class="kpi-label">Exposition Cible Aujourd'hui (${lat.date})</div>
          <div class="kpi-value mono" style="color:${lat.expLO >= 80 ? '#059669' : (lat.expLO <= 50 ? '#dc2626' : '#d97706')}">${lat.expLO != null ? lat.expLO.toFixed(0) + '%' : '—'}</div>
          <div class="kpi-sub mono">Overlay <strong>${lat.expOV != null ? lat.expOV.toFixed(0) + '%' : '—'}</strong> · Turn. <strong>${fmtNum(stLO.annualTurnover, 1)}x/an</strong></div>
        </div>
      `;
    }

    const yrBody = document.getElementById('v3-yearly-tbody');
    if (yrBody) {
      yrBody.innerHTML = '';
      for (const y of bt.yearlyReturns) {
        const alpha = y.lo - y.bh;
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="mono" style="font-weight:700;">${y.year}</td>
          <td class="num mono ${y.bh >= 0 ? 'pos' : 'neg'}">${fmtPct(y.bh, 1)}</td>
          <td class="num mono ${y.lo >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">${fmtPct(y.lo, 1)}</td>
          <td class="num mono ${alpha >= 0 ? 'pos' : 'neg'}">${fmtPct(alpha, 1)}</td>
          <td class="num mono ${y.ov >= 0 ? 'pos' : 'neg'}">${fmtPct(y.ov, 1)}</td>
        `;
        yrBody.appendChild(tr);
      }
    }

    const dateEl = document.getElementById('v3-latest-date');
    if (dateEl) dateEl.textContent = `${v3.asset.ticker} · ${lat.date} · Prix ${fmtNum(lat.price, 2)}`;

    const auditEl = document.getElementById('v3-latest-audit');
    if (auditEl) {
      const bd = lat.breakdown;
      auditEl.innerHTML = `
        <table class="data-table">
          <thead>
            <tr>
              <th>Facteur Quantitatif V3</th>
              <th class="num">Valeur brute</th>
              <th class="num">Impact Expo</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Base Long-Only</strong></td>
              <td class="num mono">Portefeuille Actions</td>
              <td class="num mono pos" style="font-weight:700;">+100%</td>
            </tr>
            <tr>
              <td><strong>Choc de Taux 10Y (Δ 20j)</strong><div style="font-size:11px;color:var(--text-muted);">Pénalité si &gt; +20 bps (max -65% à +55 bps)</div></td>
              <td class="num mono">${lat.rateChg20Bps != null ? (lat.rateChg20Bps >= 0 ? '+' : '') + lat.rateChg20Bps.toFixed(0) + ' bps' : '—'}</td>
              <td class="num mono ${bd.ratePen > 0 ? 'neg' : ''}">${bd.ratePen > 0 ? '-' + bd.ratePen.toFixed(0) + '%' : '0%'}</td>
            </tr>
            <tr>
              <td><strong>Stress Crédit HY (vs MM20)</strong><div style="font-size:11px;color:var(--text-muted);">Pénalité si &gt; +10 bps (max -45% à +50 bps)</div></td>
              <td class="num mono">${lat.hySpreadBps != null ? (lat.hySpreadBps >= 0 ? '+' : '') + lat.hySpreadBps.toFixed(0) + ' bps' : '—'}</td>
              <td class="num mono ${bd.creditPen > 0 ? 'neg' : ''}">${bd.creditPen > 0 ? '-' + bd.creditPen.toFixed(0) + '%' : '0%'}</td>
            </tr>
            <tr>
              <td><strong>Turbulence Mahalanobis (11 GICS)</strong><div style="font-size:11px;color:var(--text-muted);">Pénalité si d5j &gt; 2,2 · Corr. moy. = ${lat.avgCorr != null ? (lat.avgCorr * 100).toFixed(0) + '%' : '—'}</div></td>
              <td class="num mono">${lat.turbulence != null ? lat.turbulence.toFixed(2) : '—'}</td>
              <td class="num mono ${bd.turbPen > 0 ? 'neg' : ''}">${bd.turbPen > 0 ? '-' + bd.turbPen.toFixed(0) + '%' : '0%'}</td>
            </tr>
            <tr>
              <td><strong>Rebond Capitulation / Backwardation</strong><div style="font-size:11px;color:var(--text-muted);">Pente Vol = ${lat.volSlope != null ? lat.volSlope.toFixed(3) : '—'} · VRP = ${lat.vrp != null ? fmtNum(lat.vrp, 1) : '—'}</div></td>
              <td class="num mono">${lat.volSlope != null && lat.volSlope > 1.02 ? 'Inversée' : 'Contango'}</td>
              <td class="num mono ${bd.capBoost > 0 ? 'pos' : ''}">${bd.capBoost > 0 ? '+' + bd.capBoost.toFixed(0) + '%' : '0%'}</td>
            </tr>
            <tr style="background:#f8fafc;">
              <td><strong>EXPOSITION CIBLE V3 (paliers 10%)</strong></td>
              <td class="num mono">EWMAC ${lat.ewmac != null ? lat.ewmac.toFixed(2) : '—'}</td>
              <td class="num mono" style="font-weight:700;font-size:15px;">${lat.expLO != null ? lat.expLO.toFixed(0) + '%' : '—'}</td>
            </tr>
          </tbody>
        </table>
      `;
    }

    if (state.activeTab === 'v3') {
      Charts.renderV3EquityChart('chart-v3-equity', v3);
      Charts.renderV3DiagnosticsChart('chart-v3-diag', v3);
    }
  }

  function renderAll() {
    renderHeader();
    populateSelects();
    renderV3();
    renderCtaLab();
    renderFlagships();
    renderScreenerTable();
    renderHeatmap();
    renderDetail();
    renderBacktest();
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    document.querySelectorAll('.view-section').forEach((s) => {
      s.classList.toggle('active', s.id === 'view-' + tabName);
    });
    if (tabName === 'v3') renderV3();
    if (tabName === 'cta') renderCtaLab();
    if (tabName === 'detail') renderDetail();
    if (tabName === 'backtest') renderBacktest();
  }

  function downloadCsv(filename, headers, rows) {
    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [headers.map(esc).join(';')];
    for (const r of rows) lines.push(r.map(esc).join(';'));
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function handleFile(file) {
    if (!file) return;
    try {
      const parsed = await Parser.parseFile(file, Config);
      state.dataset = parsed;
      recompute();
      showStatus(
        `Import réussi : ${parsed.sourceName} (${parsed.meta.matchedAssetsCount} indices/secteurs, ${parsed.meta.macroCount} séries macro, ${parsed.meta.breadthCount} séries breadth, ${parsed.dates.length} séances).`,
        'success'
      );
    } catch (err) {
      showStatus('Erreur d\'import : ' + (err && err.message ? err.message : String(err)), 'error');
    }
  }

  function syncSlidersFromParams() {
    document.getElementById('param-fear').value = state.params.fearThreshold;
    document.getElementById('val-fear').textContent = state.params.fearThreshold;
    document.getElementById('param-greed').value = state.params.greedThreshold;
    document.getElementById('val-greed').textContent = state.params.greedThreshold;
    document.getElementById('param-win').value = state.params.percentileWindow;
    document.getElementById('val-win').textContent = state.params.percentileWindow;
    for (const k of Object.keys(state.params.weights)) {
      document.getElementById('w-' + k).value = state.params.weights[k];
      document.getElementById('val-w-' + k).textContent = state.params.weights[k] + '%';
    }
  }

  function bindEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('status-close').addEventListener('click', hideStatus);

    const fileInput = document.getElementById('file-input');
    document.getElementById('btn-import').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) handleFile(e.target.files[0]);
      fileInput.value = '';
    });

    const btnSnapshot = document.getElementById('btn-snapshot');
    if (btnSnapshot && MTS.Snapshot) {
      btnSnapshot.addEventListener('click', () => {
        state.dataset = MTS.Snapshot.loadSnapshotDataset(Parser, Config);
        recompute();
        showStatus('Données réelles Bloomberg figées (2024–2026) chargées.', 'success');
      });
    }

    document.getElementById('btn-demo').addEventListener('click', () => {
      state.dataset = Demo.generateDemoDataset(Config);
      recompute();
      showStatus('Jeu de données Démo rechargé (2 ans simulés US & Europe).', 'success');
    });

    // Global drag & drop
    const overlay = document.getElementById('drag-overlay');
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      overlay.classList.add('active');
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        overlay.classList.remove('active');
      }
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      overlay.classList.remove('active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleFile(e.dataTransfer.files[0]);
      }
    });

    // Region filters
    document.querySelectorAll('#region-filters .pill-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#region-filters .pill-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.regionFilter = b.dataset.filter;
        renderScreenerTable();
      });
    });

    // Table sorting
    document.querySelectorAll('#screener-table th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = key === 'score' || key === 'alert' ? 'asc' : 'desc';
        }
        renderScreenerTable();
      });
    });

    const v3Select = document.getElementById('v3-asset-select');
    if (v3Select) {
      v3Select.addEventListener('change', (e) => {
        state.v3AssetId = e.target.value;
        renderV3();
      });
    }
    const v3Cost = document.getElementById('v3-cost-bps');
    if (v3Cost) {
      v3Cost.addEventListener('change', (e) => {
        state.txCostBps = Number(e.target.value);
        const ctaCostEl = document.getElementById('cta-cost-bps');
        if (ctaCostEl) ctaCostEl.value = e.target.value;
        recompute();
      });
    }
    const btnExportV3 = document.getElementById('btn-export-v3-audit');
    if (btnExportV3) {
      btnExportV3.addEventListener('click', () => {
        const v3 = state.v3Results[state.v3AssetId];
        if (!v3) return;
        const rows = v3.backtest.auditRows.map((r) => [
          r.date,
          r.price != null ? r.price.toFixed(2) : '',
          r.rateChg20Bps != null ? r.rateChg20Bps.toFixed(1) : '',
          r.hySpreadBps != null ? r.hySpreadBps.toFixed(1) : '',
          r.volSlope != null ? r.volSlope.toFixed(3) : '',
          r.vrp != null ? r.vrp.toFixed(2) : '',
          r.avgCorr != null ? r.avgCorr.toFixed(3) : '',
          r.turbulence != null ? r.turbulence.toFixed(2) : '',
          r.ewmac != null ? r.ewmac.toFixed(3) : '',
          r.ratePen.toFixed(1),
          r.creditPen.toFixed(1),
          r.turbPen.toFixed(1),
          r.capBoost.toFixed(1),
          r.expLOApplied.toFixed(0),
          r.expOVApplied.toFixed(0),
          r.dailyRetPct.toFixed(3),
          r.base100BH.toFixed(2),
          r.base100LO.toFixed(2),
          r.base100OV.toFixed(2),
        ]);
        downloadCsv(
          `audit_quant_v3_${v3.asset.id}_2022_2026.csv`,
          [
            'Date', 'Prix', 'Choc_Taux_20j_bps(J-1)', 'HY_vs_MM20_bps(J-1)',
            'Pente_Vol(J-1)', 'VRP(J-1)', 'Corr_11_GICS(J-1)', 'Turbulence_Mahalanobis(J-1)',
            'EWMAC(J-1)', 'Penalite_Taux_%', 'Penalite_Credit_%', 'Penalite_Turb_%', 'Boost_Capitulation_%',
            'Expo_V3_LO_%', 'Expo_V3_OV_%', 'Perf_Jour_Indice_%', 'Base100_BH', 'Base100_V3_LO', 'Base100_V3_OV',
          ],
          rows
        );
      });
    }

    const ctaSelect = document.getElementById('cta-asset-select');
    if (ctaSelect) {
      ctaSelect.addEventListener('change', (e) => {
        state.ctaAssetId = e.target.value;
        renderCtaLab();
      });
    }
    const ctaCost = document.getElementById('cta-cost-bps');
    if (ctaCost) {
      ctaCost.addEventListener('change', (e) => {
        state.txCostBps = Number(e.target.value);
        recompute();
      });
    }

    // Detail controls
    document.getElementById('detail-asset-select').addEventListener('change', (e) => {
      state.selectedAssetId = e.target.value;
      renderDetail();
    });
    document.querySelectorAll('#detail-range-pills .pill-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#detail-range-pills .pill-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.detailRange = Number(b.dataset.range);
        renderDetail();
      });
    });

    // Live sliders
    const onParamChange = () => {
      state.params.fearThreshold = Number(document.getElementById('param-fear').value);
      state.params.greedThreshold = Number(document.getElementById('param-greed').value);
      state.params.percentileWindow = Number(document.getElementById('param-win').value);
      for (const k of Object.keys(state.params.weights)) {
        state.params.weights[k] = Number(document.getElementById('w-' + k).value);
      }
      syncSlidersFromParams();
      recompute();
    };
    ['param-fear', 'param-greed', 'param-win', 'w-momentum', 'w-excess', 'w-volatility', 'w-breadth', 'w-credit'].forEach((id) => {
      document.getElementById(id).addEventListener('input', onParamChange);
    });

    document.getElementById('btn-reset-params').addEventListener('click', () => {
      state.params = JSON.parse(JSON.stringify(Config.DEFAULT_PARAMS));
      syncSlidersFromParams();
      recompute();
    });

    // Backtest controls
    document.getElementById('bt-asset-select').addEventListener('change', (e) => {
      state.btAssetId = e.target.value;
      renderBacktest();
    });
    document.querySelectorAll('#bt-mode-pills .pill-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#bt-mode-pills .pill-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.btMode = b.dataset.mode;
        renderBacktest();
      });
    });

    // CSV exports
    document.getElementById('btn-export-screener').addEventListener('click', () => {
      const rows = getFilteredSortedRows().map(({ asset, lat }) => [
        asset.region,
        asset.name,
        asset.ticker,
        lat.date,
        lat.price.toFixed(2),
        lat.perf5d != null ? lat.perf5d.toFixed(2) : '',
        lat.perf20d != null ? lat.perf20d.toFixed(2) : '',
        lat.score.toFixed(1),
        Engine.getAlertMeta(lat.alert).label,
      ]);
      downloadCsv(
        'market_timing_screener.csv',
        ['Région', 'Actif', 'Ticker BBG', 'Date', 'Prix', 'Perf 5j (%)', 'Perf 20j (%)', 'Score 0-100', 'Signal'],
        rows
      );
    });

    document.getElementById('btn-export-bt').addEventListener('click', () => {
      const res = state.results[state.btAssetId];
      if (!res) return;
      const bt = Backtest.runBacktest(res, { triggerMode: state.btMode });
      const rows = bt.events.map((ev) => [
        ev.date,
        res.asset.ticker,
        Engine.getAlertMeta(ev.type).label,
        ev.price.toFixed(2),
        ev.score.toFixed(1),
        ev.fwd5 != null ? ev.fwd5.toFixed(2) : '',
        ev.fwd10 != null ? ev.fwd10.toFixed(2) : '',
        ev.fwd20 != null ? ev.fwd20.toFixed(2) : '',
      ]);
      downloadCsv(
        `backtest_signaux_${res.asset.id}.csv`,
        ['Date', 'Ticker', 'Signal', 'Prix', 'Score', 'Fwd +5j (%)', 'Fwd +10j (%)', 'Fwd +20j (%)'],
        rows
      );
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    syncSlidersFromParams();
    state.dataset = MTS.Snapshot
      ? MTS.Snapshot.loadSnapshotDataset(Parser, Config)
      : Demo.generateDemoDataset(Config);
    recompute();
  });
})(window);
