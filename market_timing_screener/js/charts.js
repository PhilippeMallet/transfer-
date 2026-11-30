/* global window, Chart */
(function (root) {
  'use strict';

  const instances = {};

  function destroyChart(key) {
    if (instances[key]) {
      instances[key].destroy();
      delete instances[key];
    }
  }

  function commonOptions() {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      animation: { duration: 240 },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          align: 'end',
          labels: {
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            pointStyle: 'circle',
            color: '#475569',
            font: { family: "'Inter', sans-serif", size: 11, weight: '500' },
          },
        },
        tooltip: {
          backgroundColor: 'rgba(15, 23, 42, 0.94)',
          titleColor: '#f8fafc',
          bodyColor: '#e2e8f0',
          borderColor: 'rgba(148, 163, 184, 0.25)',
          borderWidth: 1,
          padding: 10,
          titleFont: { family: "'JetBrains Mono', monospace", size: 11 },
          bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
        },
      },
    };
  }

  function renderPriceChart(canvasId, series, rangeCount) {
    destroyChart(canvasId);
    const el = document.getElementById(canvasId);
    if (!el || typeof Chart === 'undefined') return;

    const total = series.dates.length;
    const start = Math.max(0, total - (rangeCount || 252));
    const dates = series.dates.slice(start);
    const prices = series.prices.slice(start);
    const ma20 = series.ma20.slice(start);
    const ma50 = series.ma50.slice(start);
    const alerts = series.alerts.slice(start);

    const buyConfPts = prices.map((p, i) => (alerts[i] === 'BUY_CONFIRMED' ? p : null));
    const sellConfPts = prices.map((p, i) => (alerts[i] === 'SELL_CONFIRMED' ? p : null));
    const preBuyPts = prices.map((p, i) => (alerts[i] === 'PRE_BUY' && (i === 0 || alerts[i - 1] !== 'PRE_BUY') ? p : null));
    const preSellPts = prices.map((p, i) => (alerts[i] === 'PRE_SELL' && (i === 0 || alerts[i - 1] !== 'PRE_SELL') ? p : null));

    const opts = commonOptions();
    opts.scales = {
      x: {
        grid: { display: false },
        ticks: { color: '#64748b', maxTicksLimit: 8, font: { family: "'JetBrains Mono', monospace", size: 10 } },
      },
      y: {
        position: 'right',
        grid: { color: 'rgba(148, 163, 184, 0.16)' },
        ticks: { color: '#64748b', font: { family: "'JetBrains Mono', monospace", size: 10 } },
      },
    };

    instances[canvasId] = new Chart(el.getContext('2d'), {
      type: 'line',
      data: {
        labels: dates,
        datasets: [
          {
            label: series.asset.name,
            data: prices,
            borderColor: '#0f172a',
            backgroundColor: 'rgba(15, 23, 42, 0.04)',
            borderWidth: 1.8,
            pointRadius: 0,
            fill: true,
            tension: 0.1,
          },
          {
            label: 'MM20',
            data: ma20,
            borderColor: '#0284c7',
            borderWidth: 1.2,
            borderDash: [4, 3],
            pointRadius: 0,
          },
          {
            label: 'MM50',
            data: ma50,
            borderColor: '#d97706',
            borderWidth: 1.2,
            borderDash: [2, 3],
            pointRadius: 0,
          },
          {
            label: 'Achat Confirmé',
            data: buyConfPts,
            borderColor: '#059669',
            backgroundColor: '#10b981',
            pointRadius: 6,
            pointStyle: 'triangle',
            showLine: false,
          },
          {
            label: 'Vente Confirmée',
            data: sellConfPts,
            borderColor: '#dc2626',
            backgroundColor: '#ef4444',
            pointRadius: 6,
            pointStyle: 'triangle',
            pointRotation: 180,
            showLine: false,
          },
          {
            label: 'Pré-alerte Achat',
            data: preBuyPts,
            borderColor: '#059669',
            backgroundColor: '#ffffff',
            borderWidth: 2,
            pointRadius: 4,
            pointStyle: 'circle',
            showLine: false,
          },
          {
            label: 'Pré-alerte Vente',
            data: preSellPts,
            borderColor: '#dc2626',
            backgroundColor: '#ffffff',
            borderWidth: 2,
            pointRadius: 4,
            pointStyle: 'circle',
            showLine: false,
          },
        ],
      },
      options: opts,
    });
  }

  function renderScoreChart(canvasId, series, params, rangeCount) {
    destroyChart(canvasId);
    const el = document.getElementById(canvasId);
    if (!el || typeof Chart === 'undefined') return;

    const total = series.dates.length;
    const start = Math.max(0, total - (rangeCount || 252));
    const dates = series.dates.slice(start);
    const score = series.score.slice(start);
    const fearLine = dates.map(() => params.fearThreshold);
    const greedLine = dates.map(() => params.greedThreshold);

    const opts = commonOptions();
    opts.scales = {
      x: {
        grid: { display: false },
        ticks: { color: '#64748b', maxTicksLimit: 8, font: { family: "'JetBrains Mono', monospace", size: 10 } },
      },
      y: {
        min: 0,
        max: 100,
        position: 'right',
        grid: { color: 'rgba(148, 163, 184, 0.16)' },
        ticks: {
          stepSize: 25,
          color: '#64748b',
          font: { family: "'JetBrains Mono', monospace", size: 10 },
        },
      },
    };

    instances[canvasId] = new Chart(el.getContext('2d'), {
      type: 'line',
      data: {
        labels: dates,
        datasets: [
          {
            label: 'Score Fear & Greed (0-100)',
            data: score,
            borderColor: '#1d4ed8',
            backgroundColor: 'rgba(29, 78, 216, 0.08)',
            borderWidth: 2,
            pointRadius: 0,
            fill: true,
            tension: 0.15,
          },
          {
            label: `Seuil Peur (${params.fearThreshold})`,
            data: fearLine,
            borderColor: '#059669',
            borderWidth: 1.2,
            borderDash: [5, 4],
            pointRadius: 0,
            fill: 'start',
            backgroundColor: 'rgba(16, 185, 129, 0.08)',
          },
          {
            label: `Seuil Avidité (${params.greedThreshold})`,
            data: greedLine,
            borderColor: '#dc2626',
            borderWidth: 1.2,
            borderDash: [5, 4],
            pointRadius: 0,
            fill: 'end',
            backgroundColor: 'rgba(239, 68, 68, 0.07)',
          },
        ],
      },
      options: opts,
    });
  }

  function renderEquityChart(canvasId, btResult) {
    destroyChart(canvasId);
    const el = document.getElementById(canvasId);
    if (!el || typeof Chart === 'undefined') return;

    const opts = commonOptions();
    opts.scales = {
      x: {
        grid: { display: false },
        ticks: { color: '#64748b', maxTicksLimit: 8, font: { family: "'JetBrains Mono', monospace", size: 10 } },
      },
      y: {
        position: 'right',
        grid: { color: 'rgba(148, 163, 184, 0.16)' },
        ticks: {
          color: '#64748b',
          font: { family: "'JetBrains Mono', monospace", size: 10 },
          callback: (v) => v.toFixed(0),
        },
      },
    };

    instances[canvasId] = new Chart(el.getContext('2d'), {
      type: 'line',
      data: {
        labels: btResult.curves.dates,
        datasets: [
          {
            label: 'Stratégie Long / Cash (Base 100)',
            data: btResult.curves.longCash,
            borderColor: '#059669',
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.1,
          },
          {
            label: 'Stratégie Long / Short (Overlay)',
            data: btResult.curves.longShort,
            borderColor: '#1d4ed8',
            borderWidth: 1.8,
            borderDash: [4, 3],
            pointRadius: 0,
            tension: 0.1,
          },
          {
            label: 'Buy & Hold Indice',
            data: btResult.curves.buyHold,
            borderColor: '#64748b',
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.1,
          },
        ],
      },
      options: opts,
    });
  }

  root.MTS = root.MTS || {};
  root.MTS.Charts = {
    renderPriceChart,
    renderScoreChart,
    renderEquityChart,
    destroyChart,
  };
})(typeof window !== 'undefined' ? window : globalThis);
