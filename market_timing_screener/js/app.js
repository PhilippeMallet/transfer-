/* global window, document, Blob, URL */
(function (root) {
  'use strict';

  const MTS = root.MTS || {};
  const Config = MTS.Config;
  const MathStats = MTS.MathStats;
  const QuantV4 = MTS.QuantV4;
  const CsvAudit = MTS.CsvAudit;
  const Demo = MTS.Demo;
  const Parser = MTS.Parser;
  const ChartsV4 = MTS.ChartsV4;
  const UiV4 = MTS.UiV4;

  const XLSX_CDN_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

  const state = {
    dataset: null,
    v4: null,
    activeTab: 'cockpit',
    horizon: 5,
    rebalanceMode: 'tranche',
    txCostBps: 5,
    selectedIdx: 0,
    sectorViewMode: 'table',
    btTargetId: 'PORTFOLIO',
    btChartMode: 'equity',
    corrSortMode: 'ai',
    corrWindow: 60,
    auditAssetId: 'SPX',
    csvLocale: 'fr',
  };

  function showStatus(msg, type) {
    const banner = document.getElementById('status-banner');
    const text = document.getElementById('status-text');
    if (!banner || !text) return;
    banner.className = 'status-banner visible ' + (type || '');
    text.textContent = msg;
  }

  function hideStatus() {
    const banner = document.getElementById('status-banner');
    if (banner) banner.className = 'status-banner';
  }

  function clampDateIdx(idx) {
    if (!state.v4) return 0;
    const minIdx = state.v4.backtestStartIdx;
    const maxIdx = state.v4.lastValidIdx;
    return Math.max(minIdx, Math.min(maxIdx, Math.round(idx)));
  }

  function snapIsoDateToIdx(isoDate) {
    if (!state.v4 || !state.v4.dates.length) return 0;
    const dates = state.v4.dates;
    const minIdx = state.v4.backtestStartIdx;
    const maxIdx = state.v4.lastValidIdx;
    if (!isoDate || isoDate === '__LATEST__') return maxIdx;
    if (isoDate <= dates[minIdx]) return minIdx;
    if (isoDate >= dates[maxIdx]) return maxIdx;
    // Exact or nearest preceding valid session within [minIdx, maxIdx]
    let lo = minIdx;
    let hi = maxIdx;
    let best = minIdx;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (dates[mid] === isoDate) return mid;
      if (dates[mid] < isoDate) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  function syncDateReplayControls() {
    if (!state.v4) return;
    const dates = state.v4.dates;
    const minIdx = state.v4.backtestStartIdx;
    const maxIdx = state.v4.lastValidIdx;
    const curIdx = state.selectedIdx;
    const curIso = dates[curIdx];

    const dateInput = document.getElementById('replay-date-input');
    if (dateInput) {
      dateInput.min = dates[minIdx];
      dateInput.max = dates[maxIdx];
      dateInput.value = curIso;
    }

    const slider = document.getElementById('replay-date-slider');
    if (slider) {
      slider.min = String(minIdx);
      slider.max = String(maxIdx);
      slider.value = String(curIdx);
    }

    const badge = document.getElementById('replay-date-display');
    if (badge) {
      badge.textContent = UiV4.fmtDateFr(curIso);
    }

    const prevBtn = document.getElementById('btn-date-prev');
    const nextBtn = document.getElementById('btn-date-next');
    if (prevBtn) prevBtn.disabled = curIdx <= minIdx;
    if (nextBtn) nextBtn.disabled = curIdx >= maxIdx;

    document.querySelectorAll('#shock-shortcuts .shock-chip').forEach((chip) => {
      const targetIso = chip.dataset.replayDate;
      const targetIdx = snapIsoDateToIdx(targetIso);
      chip.classList.toggle('active', targetIdx === curIdx);
    });
  }

  function renderHeader() {
    if (!state.dataset || !state.v4) return;
    const dot = document.getElementById('source-dot');
    const label = document.getElementById('source-label');
    if (dot) dot.className = 'source-dot' + (state.dataset.isDemo ? ' demo' : '');
    if (label) {
      const rawName = state.dataset.sourceName || 'Jeu de données';
      label.textContent = rawName.replace(/\s+V3\b/i, '');
    }

    const dates = state.v4.dates;
    const firstDate = dates.length ? UiV4.fmtDateFr(dates[0]) : '—';
    const lastDate = dates.length ? UiV4.fmtDateFr(dates[dates.length - 1]) : '—';
    const metaEl = document.getElementById('header-date-meta');
    if (metaEl) {
      metaEl.textContent = `${dates.length} séances · ${firstDate} → ${lastDate} · Backtest ${state.v4.dataHealth.backtestSessions}j`;
    }
  }

  function populateSelects() {
    if (!state.v4) return;
    const assets = state.v4.assets;
    const available = Config.UNIVERSE.filter((a) => assets[a.id]);

    // Tab 2 target select
    const btSel = document.getElementById('bt-target-select');
    if (btSel) {
      const validBt = state.btTargetId === 'PORTFOLIO' || state.btTargetId === 'ZONES' || Boolean(assets[state.btTargetId]);
      if (!validBt) state.btTargetId = 'PORTFOLIO';
      btSel.innerHTML = '';

      const optPort = document.createElement('option');
      optPort.value = 'PORTFOLIO';
      optPort.textContent = 'Portefeuille Dynamique 0–22 Secteurs (Anti-Cluster IA)';
      btSel.appendChild(optPort);

      const optZones = document.createElement('option');
      optZones.value = 'ZONES';
      optZones.textContent = 'Allocation 2 Zones (US / Europe / Cash)';
      btSel.appendChild(optZones);

      for (const a of available) {
        const opt = document.createElement('option');
        opt.value = a.id;
        opt.textContent = `[${a.region}] ${a.name} (${a.ticker})`;
        btSel.appendChild(opt);
      }
      btSel.value = state.btTargetId;
    }

    // Tab 4 audit asset select
    const audSel = document.getElementById('audit-asset-select');
    if (audSel) {
      if (!assets[state.auditAssetId]) {
        state.auditAssetId = available.length ? available[0].id : 'SPX';
      }
      audSel.innerHTML = '';
      for (const a of available) {
        const opt = document.createElement('option');
        opt.value = a.id;
        opt.textContent = `[${a.region}] ${a.name} (${a.ticker})`;
        audSel.appendChild(opt);
      }
      audSel.value = state.auditAssetId;
    }
  }

  function selectAssetForAudit(assetId) {
    if (!state.v4 || !state.v4.assets[assetId]) return;
    state.auditAssetId = assetId;
    const audSel = document.getElementById('audit-asset-select');
    if (audSel) audSel.value = assetId;
    switchTab('audit');
  }

  function setDateIdx(idx) {
    if (!state.v4) return;
    const clamped = clampDateIdx(idx);
    state.selectedIdx = clamped;
    syncDateReplayControls();
    renderActiveTab();
  }

  function setDateIso(isoDate) {
    setDateIdx(snapIsoDateToIdx(isoDate));
  }

  function renderActiveTab() {
    if (!state.v4) return;
    if (ChartsV4) ChartsV4.destroyAll();

    if (state.activeTab === 'cockpit') {
      UiV4.renderTabCockpit(state, state.v4, QuantV4, selectAssetForAudit);
    } else if (state.activeTab === 'backtest') {
      UiV4.renderTabBacktest(state, state.v4, QuantV4, ChartsV4, setDateIdx);
    } else if (state.activeTab === 'correlation') {
      UiV4.renderTabCorrelation(state, state.v4, ChartsV4, setDateIdx, selectAssetForAudit);
    } else if (state.activeTab === 'audit') {
      UiV4.renderTabAudit(state, state.v4, QuantV4);
    }
  }

  function switchTab(tabName) {
    const validTabs = ['cockpit', 'backtest', 'correlation', 'audit'];
    if (!validTabs.includes(tabName)) return;
    state.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const isAct = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === 'view-' + tabName);
    });
    renderActiveTab();
  }

  function recompute(preserveDateIso) {
    if (!state.dataset) return;
    const prevIso = preserveDateIso && state.v4 ? state.v4.dates[state.selectedIdx] : null;

    state.v4 = QuantV4.computeAllV4(state.dataset, Config, MathStats, {
      startDate: '2022-01-01',
      horizon: state.horizon,
      rebalanceMode: state.rebalanceMode,
      txCostBps: state.txCostBps,
    });

    if (prevIso) {
      state.selectedIdx = snapIsoDateToIdx(prevIso);
    } else {
      state.selectedIdx = state.v4.lastValidIdx;
    }

    renderHeader();
    populateSelects();
    syncDateReplayControls();
    renderActiveTab();
  }

  function triggerCsvDownload(exportObj) {
    if (!exportObj || !exportObj.content) return;
    const blob = new Blob([exportObj.content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exportObj.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function ensureXlsxLoaded() {
    if (typeof root.XLSX !== 'undefined') return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      const script = document.createElement('script');
      script.src = XLSX_CDN_URL;
      script.async = true;
      script.onload = () => done(typeof root.XLSX !== 'undefined');
      script.onerror = () => done(false);
      setTimeout(() => done(typeof root.XLSX !== 'undefined'), 3500);
      document.head.appendChild(script);
    });
  }

  async function handleFile(file) {
    if (!file) return;
    const isXlsx = /\.xlsx?$/i.test(file.name || '');
    try {
      if (isXlsx && typeof root.XLSX === 'undefined') {
        await ensureXlsxLoaded();
      }
      const parsed = await Parser.parseFile(file, Config);
      state.dataset = parsed;
      recompute(false);
      const dh = state.v4.dataHealth;
      showStatus(
        `Import réussi : ${parsed.sourceName} (${dh.priceAssetsCount} indices/secteurs, ${dh.macroCount} séries macro, ${dh.breadthCount * 2} séries breadth, ${dh.totalSessions} séances).`,
        'success'
      );
    } catch (err) {
      showStatus(
        'Erreur d\'import : ' + (err && err.message ? err.message : String(err)),
        'error'
      );
    }
  }

  function bindPillGroup(containerId, dataAttr, onChange) {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      el.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      onChange(btn.dataset[dataAttr]);
    });
  }

  function bindEvents() {
    // 4 Navigation Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    const statusClose = document.getElementById('status-close');
    if (statusClose) statusClose.addEventListener('click', hideStatus);

    // Import & Data Sources
    const fileInput = document.getElementById('file-input');
    const btnImport = document.getElementById('btn-import');
    if (btnImport && fileInput) {
      btnImport.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) handleFile(e.target.files[0]);
        fileInput.value = '';
      });
    }

    const btnSnapshot = document.getElementById('btn-snapshot');
    if (btnSnapshot && MTS.Snapshot) {
      btnSnapshot.addEventListener('click', () => {
        state.dataset = MTS.Snapshot.loadSnapshotDataset(Parser, Config);
        recompute(false);
        showStatus('Données réelles Bloomberg figées (2021–2026, 1 543 séances) chargées.', 'success');
      });
    }

    const btnDemo = document.getElementById('btn-demo');
    if (btnDemo) {
      btnDemo.addEventListener('click', () => {
        state.dataset = Demo.generateDemoDataset(Config);
        recompute(false);
        showStatus(
          `Jeu de données Démo rechargé (2021–2026, ${state.dataset.dates.length} séances simulées US & Europe).`,
          'success'
        );
      });
    }

    // Global Drag & Drop
    const overlay = document.getElementById('drag-overlay');
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      if (overlay) overlay.classList.add('active');
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        if (overlay) overlay.classList.remove('active');
      }
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      if (overlay) overlay.classList.remove('active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleFile(e.dataTransfer.files[0]);
      }
    });

    // Global Controls
    bindPillGroup('ctrl-horizon', 'horizon', (val) => {
      state.horizon = Number(val) === 10 ? 10 : 5;
      recompute(true);
    });

    bindPillGroup('ctrl-rebalance', 'mode', (val) => {
      state.rebalanceMode = val === 'weekly' ? 'weekly' : 'tranche';
      recompute(true);
    });

    const costSel = document.getElementById('ctrl-cost-bps');
    if (costSel) {
      costSel.addEventListener('change', (e) => {
        state.txCostBps = Math.max(0, Number(e.target.value) || 0);
        recompute(true);
      });
    }

    // Global Date Replay Controls
    const prevBtn = document.getElementById('btn-date-prev');
    const nextBtn = document.getElementById('btn-date-next');
    if (prevBtn) prevBtn.addEventListener('click', () => setDateIdx(state.selectedIdx - 1));
    if (nextBtn) nextBtn.addEventListener('click', () => setDateIdx(state.selectedIdx + 1));

    const dateInput = document.getElementById('replay-date-input');
    if (dateInput) {
      dateInput.addEventListener('change', (e) => {
        setDateIso(e.target.value);
      });
    }

    const dateSlider = document.getElementById('replay-date-slider');
    if (dateSlider) {
      dateSlider.addEventListener('input', (e) => {
        setDateIdx(Number(e.target.value));
      });
    }

    const shockBox = document.getElementById('shock-shortcuts');
    if (shockBox) {
      shockBox.addEventListener('click', (e) => {
        const chip = e.target.closest('.shock-chip');
        if (!chip) return;
        setDateIso(chip.dataset.replayDate);
      });
    }

    // Keyboard ArrowLeft / ArrowRight for Date Replay (guarded against form controls)
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const active = document.activeElement;
      if (active) {
        const tag = (active.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || active.isContentEditable) {
          return;
        }
      }
      e.preventDefault();
      setDateIdx(state.selectedIdx + (e.key === 'ArrowRight' ? 1 : -1));
    });

    // Tab 1: Sector Table / 11x2 Grid Toggle
    bindPillGroup('ctrl-sector-view', 'view', (val) => {
      state.sectorViewMode = val === 'grid' ? 'grid' : 'table';
      renderActiveTab();
    });

    // Tab 2: Backtest Target & Chart Mode
    const btSel = document.getElementById('bt-target-select');
    if (btSel) {
      btSel.addEventListener('change', (e) => {
        state.btTargetId = e.target.value;
        renderActiveTab();
      });
    }
    bindPillGroup('ctrl-bt-chart-mode', 'mode', (val) => {
      state.btChartMode = val === 'drawdown' ? 'drawdown' : 'equity';
      renderActiveTab();
    });

    // Tab 3: Correlation Sort, Window & Export
    bindPillGroup('ctrl-corr-sort', 'sort', (val) => {
      state.corrSortMode = val === 'region' ? 'region' : 'ai';
      renderActiveTab();
    });
    bindPillGroup('ctrl-corr-window', 'win', (val) => {
      state.corrWindow = Number(val) === 126 ? 126 : 60;
      renderActiveTab();
    });
    const btnExportCorrTab3 = document.getElementById('btn-export-corr-tab3');
    if (btnExportCorrTab3) {
      btnExportCorrTab3.addEventListener('click', () => {
        if (!state.v4) return;
        triggerCsvDownload(CsvAudit.buildCorrelationMatrixCsv(state.v4, state.selectedIdx, state.corrWindow, state.csvLocale));
      });
    }

    // Tab 4: Audit Asset, CSV Locale & 4 Audit Exports
    const audSel = document.getElementById('audit-asset-select');
    if (audSel) {
      audSel.addEventListener('change', (e) => {
        state.auditAssetId = e.target.value;
        renderActiveTab();
      });
    }

    bindPillGroup('ctrl-csv-locale', 'locale', (val) => {
      state.csvLocale = val === 'intl' ? 'intl' : 'fr';
    });

    const btnFormulaDay = document.getElementById('btn-export-formula-day');
    if (btnFormulaDay) {
      btnFormulaDay.addEventListener('click', () => {
        if (!state.v4) return;
        triggerCsvDownload(CsvAudit.buildSingleDayFormulaSheetCsv(state.v4, state.auditAssetId, state.selectedIdx, state.csvLocale));
      });
    }

    const btnAssetDaily = document.getElementById('btn-export-asset-daily');
    if (btnAssetDaily) {
      btnAssetDaily.addEventListener('click', () => {
        if (!state.v4) return;
        triggerCsvDownload(CsvAudit.buildDailyAssetAuditCsv(state.v4, state.auditAssetId, state.csvLocale));
      });
    }

    const btnSectorsSnap = document.getElementById('btn-export-sectors-snap');
    if (btnSectorsSnap) {
      btnSectorsSnap.addEventListener('click', () => {
        if (!state.v4) return;
        triggerCsvDownload(CsvAudit.buildSectorAllocationCsv(state.v4, state.selectedIdx, 'snapshot', state.csvLocale));
      });
    }

    const btnSectorsHist = document.getElementById('btn-export-sectors-hist');
    if (btnSectorsHist) {
      btnSectorsHist.addEventListener('click', () => {
        if (!state.v4) return;
        triggerCsvDownload(CsvAudit.buildSectorAllocationCsv(state.v4, state.selectedIdx, 'history', state.csvLocale));
      });
    }

    const btnExportCorrTab4 = document.getElementById('btn-export-corr-tab4');
    if (btnExportCorrTab4) {
      btnExportCorrTab4.addEventListener('click', () => {
        if (!state.v4) return;
        triggerCsvDownload(CsvAudit.buildCorrelationMatrixCsv(state.v4, state.selectedIdx, state.corrWindow, state.csvLocale));
      });
    }
  }

  function init() {
    if (MTS.Snapshot) {
      state.dataset = MTS.Snapshot.loadSnapshotDataset(Parser, Config);
    } else {
      state.dataset = Demo.generateDemoDataset(Config);
    }
    bindEvents();
    recompute(false);
  }

  root.MTS = root.MTS || {};
  root.MTS.App = {
    getState: () => Object.assign({}, state, { dataset: undefined, v4: undefined }),
    getV4Result: () => state.v4,
    setDateIdx,
    setDateIso,
    switchTab,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
