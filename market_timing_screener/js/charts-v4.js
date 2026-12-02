/* global window, document, ResizeObserver */
(function (root) {
  'use strict';

  const cleanups = new Map();

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function registerCleanup(el, fn) {
    if (!el) return;
    const prev = cleanups.get(el);
    if (prev) prev();
    cleanups.set(el, fn);
  }

  function destroyAll() {
    for (const fn of cleanups.values()) {
      try { fn(); } catch (_) { /* ignore */ }
    }
    cleanups.clear();
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(260, Math.floor(rect.width || canvas.parentElement?.clientWidth || 640));
    const height = Math.max(180, Math.floor(rect.height || canvas.parentElement?.clientHeight || 300));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width, height };
  }

  function fmtFr(v, dec) {
    if (!isNum(v)) return '—';
    return v.toFixed(dec != null ? dec : 2).replace('.', ',');
  }

  function fmtDateFr(iso) {
    if (!iso || iso.length < 10) return String(iso || '—');
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  }

  function corrToColor(val) {
    if (!isNum(val)) return '#f1f5f9';
    const c = Math.max(-1, Math.min(1, val));
    if (c >= 0) {
      // 0 -> #ffffff, +1 -> #b91c1c (deep crimson)
      const r = Math.round(255 - c * (255 - 185));
      const g = Math.round(255 - c * (255 - 28));
      const b = Math.round(255 - c * (255 - 28));
      return `rgb(${r},${g},${b})`;
    }
    // 0 -> #ffffff, -1 -> #0f766e (deep teal)
    const a = -c;
    const r = Math.round(255 - a * (255 - 15));
    const g = Math.round(255 - a * (255 - 118));
    const b = Math.round(255 - a * (255 - 110));
    return `rgb(${r},${g},${b})`;
  }

  function ensureTooltip(canvas) {
    const parent = canvas.parentElement;
    if (!parent) return null;
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }
    let tip = parent.querySelector('.v4-chart-tooltip');
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'v4-chart-tooltip';
      parent.appendChild(tip);
    }
    return tip;
  }

  function hideTooltip(tip) {
    if (tip) tip.style.display = 'none';
  }

  function showTooltip(tip, x, y, parentW, html) {
    if (!tip) return;
    tip.innerHTML = html;
    tip.style.display = 'block';
    const tipW = tip.offsetWidth || 180;
    const left = x + 14 + tipW > parentW ? Math.max(8, x - tipW - 14) : x + 14;
    tip.style.left = left + 'px';
    tip.style.top = Math.max(8, y - 10) + 'px';
  }

  /**
   * 1. Price + CT Regime Bands + Bottom Exposure Panel (wTranche & wRaw)
   */
  function renderPriceTimingChart(canvas, assetResult, options) {
    if (!canvas || !assetResult) return;
    const opts = options || {};
    const dates = assetResult.dates || (opts.dates || []);
    const nTotal = assetResult.prices.length;
    const startIdx = Math.max(0, Math.min(nTotal - 2, opts.startIdx != null ? opts.startIdx : 0));
    const len = nTotal - startIdx;
    if (len < 2) return;

    const tip = ensureTooltip(canvas);
    let hoverRel = null;

    function draw() {
      const { ctx, width, height } = setupCanvas(canvas);
      ctx.clearRect(0, 0, width, height);

      const padL = 12;
      const padR = 58;
      const padT = 22;
      const padB = 24;
      const plotW = width - padL - padR;
      const plotH = height - padT - padB;
      const splitGap = 14;
      const priceH = Math.floor((plotH - splitGap) * 0.68);
      const expTop = padT + priceH + splitGap;
      const expH = plotH - priceH - splitGap;

      // Price bounds
      let pMin = Infinity;
      let pMax = -Infinity;
      for (let i = startIdx; i < nTotal; i++) {
        const p = assetResult.prices[i];
        if (isNum(p)) {
          if (p < pMin) pMin = p;
          if (p > pMax) pMax = p;
        }
      }
      if (!isNum(pMin) || pMin === pMax) { pMin = 0; pMax = 100; }
      const pMargin = (pMax - pMin) * 0.06;
      pMin -= pMargin;
      pMax += pMargin;

      const xOf = (rel) => padL + (rel / (len - 1)) * plotW;
      const yPrice = (p) => padT + priceH - ((p - pMin) / (pMax - pMin)) * priceH;
      const yExp = (w) => expTop + expH - Math.max(0, Math.min(1, w)) * expH;

      // Regime background bands on upper chart
      const stepW = Math.max(1, plotW / len + 0.6);
      for (let rel = 0; rel < len; rel++) {
        const st = assetResult.status[startIdx + rel];
        let fill = null;
        if (st === 'AVOID') fill = 'rgba(220, 38, 38, 0.09)';
        else if (st === 'PRIME_ENTRY') fill = 'rgba(5, 150, 105, 0.14)';
        else if (st === 'FAVORABLE') fill = 'rgba(16, 185, 129, 0.06)';
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fillRect(xOf(rel) - stepW * 0.5, padT, stepW, priceH);
        }
      }

      // Horizontal gridlines (Price)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'left';
      for (let k = 0; k <= 4; k++) {
        const val = pMin + (k / 4) * (pMax - pMin);
        const y = yPrice(val);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillText(fmtFr(val, val >= 1000 ? 0 : 1), padL + plotW + 6, y + 3);
      }

      // Horizontal gridlines (Exposure 0% / 50% / 100%)
      for (const wv of [0, 0.5, 1]) {
        const y = yExp(wv);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillText(Math.round(wv * 100) + '%', padL + plotW + 6, y + 3);
      }

      // Price line
      ctx.beginPath();
      let started = false;
      for (let rel = 0; rel < len; rel++) {
        const p = assetResult.prices[startIdx + rel];
        if (!isNum(p)) continue;
        const x = xOf(rel);
        const y = yPrice(p);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.7;
      ctx.stroke();

      // Exposure area (wTranche) + dashed daily signal (wRaw)
      ctx.beginPath();
      ctx.moveTo(xOf(0), yExp(0));
      for (let rel = 0; rel < len; rel++) {
        ctx.lineTo(xOf(rel), yExp(assetResult.wTranche[startIdx + rel] || 0));
      }
      ctx.lineTo(xOf(len - 1), yExp(0));
      ctx.closePath();
      ctx.fillStyle = 'rgba(5, 150, 105, 0.16)';
      ctx.fill();

      ctx.beginPath();
      for (let rel = 0; rel < len; rel++) {
        const x = xOf(rel);
        const y = yExp(assetResult.wTranche[startIdx + rel] || 0);
        if (rel === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#059669';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let rel = 0; rel < len; rel++) {
        const x = xOf(rel);
        const y = yExp(assetResult.wRaw[startIdx + rel] || 0);
        if (rel === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(29, 78, 216, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();

      // X-axis year/date labels
      ctx.fillStyle = '#64748b';
      const ticks = 6;
      for (let k = 0; k <= ticks; k++) {
        const rel = Math.round((k / ticks) * (len - 1));
        const d = dates[startIdx + rel];
        ctx.textAlign = k === 0 ? 'left' : (k === ticks ? 'right' : 'center');
        if (d) ctx.fillText(d.slice(0, 7), xOf(rel), height - 6);
      }

      // Legend bar top-left
      ctx.textAlign = 'left';
      ctx.font = '10.5px "Inter", sans-serif';
      const legend = [
        { label: 'Prix', color: '#0f172a' },
        { label: 'Expo. Lissée', color: '#059669' },
        { label: 'Signal Jour', color: '#1d4ed8' },
        { label: 'Éviter (0%)', color: 'rgba(220,38,38,0.45)' },
        { label: 'Entrée Optimale', color: 'rgba(5,150,105,0.45)' },
      ];
      let lx = padL;
      for (const item of legend) {
        ctx.fillStyle = item.color;
        ctx.fillRect(lx, 6, 10, 6);
        ctx.fillStyle = '#475569';
        ctx.fillText(item.label, lx + 14, 13);
        lx += ctx.measureText(item.label).width + 26;
      }

      // Selected date hairline
      const selRel = opts.selectedIdx != null ? opts.selectedIdx - startIdx : -1;
      if (selRel >= 0 && selRel < len) {
        const sx = xOf(selRel);
        ctx.save();
        ctx.strokeStyle = '#1d4ed8';
        ctx.lineWidth = 1.3;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, padT);
        ctx.lineTo(sx, expTop + expH);
        ctx.stroke();
        ctx.restore();
      }

      // Hover crosshair
      if (hoverRel != null && hoverRel >= 0 && hoverRel < len) {
        const hx = xOf(hoverRel);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, expTop + expH);
        ctx.stroke();
      }
    }

    function relFromEvent(e) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const plotW = Math.max(1, rect.width - 12 - 58);
      const frac = Math.max(0, Math.min(1, (x - 12) / plotW));
      return { rel: Math.round(frac * (len - 1)), x, y: e.clientY - rect.top, w: rect.width };
    }

    const onMove = (e) => {
      const { rel, x, y, w } = relFromEvent(e);
      hoverRel = rel;
      const idx = startIdx + rel;
      draw();
      const d = dates[idx] || '';
      const px = assetResult.prices[idx];
      const mu = assetResult.muHat[idx] * 100;
      const wR = assetResult.wRaw[idx] * 100;
      const wT = assetResult.wTranche[idx] * 100;
      showTooltip(
        tip,
        x,
        y,
        w,
        `<strong>${fmtDateFr(d)}</strong><br/>Prix : ${fmtFr(px, 2)}<br/>E[r] : ${mu >= 0 ? '+' : ''}${fmtFr(mu, 2)} %<br/>Signal Jour : ${fmtFr(wR, 1)} %<br/>Expo. Lissée : ${fmtFr(wT, 1)} %`
      );
    };
    const onLeave = () => {
      hoverRel = null;
      hideTooltip(tip);
      draw();
    };
    const onClick = (e) => {
      if (typeof opts.onSelectIdx === 'function') {
        const { rel } = relFromEvent(e);
        opts.onSelectIdx(startIdx + rel);
      }
    };

    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', onLeave);
    canvas.addEventListener('click', onClick);

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);

    registerCleanup(canvas, () => {
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('click', onClick);
      if (ro) ro.disconnect();
    });

    draw();
  }

  /**
   * 2. Multi-Series Equity (Base 100) or Drawdown (%) Chart
   */
  function renderEquityDrawdownChart(canvas, seriesList, dates, options) {
    if (!canvas || !Array.isArray(seriesList) || !seriesList.length || !dates || dates.length < 2) return;
    const opts = options || {};
    const mode = opts.mode === 'drawdown' ? 'drawdown' : 'equity';
    const len = dates.length;
    const tip = ensureTooltip(canvas);
    let hoverRel = null;

    function draw() {
      const { ctx, width, height } = setupCanvas(canvas);
      ctx.clearRect(0, 0, width, height);

      // Measure legend rows so long 5-series legends never clip on the right
      ctx.font = '10.5px "Inter", sans-serif';
      const legendItems = [];
      let lxCur = 12;
      let lyRow = 0;
      const maxLegX = width - 14;
      for (const s of seriesList) {
        const wItem = ctx.measureText(s.label).width + 24;
        if (lxCur > 12 && lxCur + wItem > maxLegX) {
          lxCur = 12;
          lyRow++;
        }
        legendItems.push({ s, x: lxCur, y: 12 + lyRow * 14 });
        lxCur += wItem;
      }

      const padL = 12;
      const padR = 58;
      const padT = 24 + lyRow * 14;
      const padB = 24;
      const plotW = width - padL - padR;
      const plotH = height - padT - padB;

      let yMin = Infinity;
      let yMax = -Infinity;
      for (const s of seriesList) {
        for (let i = 0; i < Math.min(len, s.values.length); i++) {
          const v = s.values[i];
          if (isNum(v)) {
            if (v < yMin) yMin = v;
            if (v > yMax) yMax = v;
          }
        }
      }
      if (!isNum(yMin)) { yMin = mode === 'drawdown' ? -25 : 90; yMax = mode === 'drawdown' ? 0 : 110; }
      if (mode === 'drawdown') {
        yMax = 0;
        yMin = Math.min(-2, yMin * 1.08);
      } else {
        const pad = Math.max(2, (yMax - yMin) * 0.08);
        yMin -= pad;
        yMax += pad;
      }

      const xOf = (i) => padL + (i / (len - 1)) * plotW;
      const yOf = (v) => padT + plotH - ((v - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

      // Grid
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'left';
      for (let k = 0; k <= 4; k++) {
        const val = yMin + (k / 4) * (yMax - yMin);
        const y = yOf(val);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillText(mode === 'drawdown' ? fmtFr(val, 1) + '%' : fmtFr(val, 0), padL + plotW + 6, y + 3);
      }

      // Draw each series
      for (const s of seriesList) {
        ctx.save();
        if (s.dash) ctx.setLineDash(s.dash);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < Math.min(len, s.values.length); i++) {
          const v = s.values[i];
          if (!isNum(v)) continue;
          const x = xOf(i);
          const y = yOf(v);
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = s.color || '#0f172a';
        ctx.lineWidth = s.width || 1.8;
        ctx.stroke();

        if (mode === 'drawdown' && s.fillArea && started) {
          ctx.lineTo(xOf(Math.min(len, s.values.length) - 1), yOf(0));
          ctx.lineTo(xOf(0), yOf(0));
          ctx.closePath();
          ctx.fillStyle = s.fillArea;
          ctx.fill();
        }
        ctx.restore();
      }

      // X-axis ticks
      ctx.fillStyle = '#64748b';
      ctx.font = '10px "JetBrains Mono", monospace';
      const ticks = 6;
      for (let k = 0; k <= ticks; k++) {
        const i = Math.round((k / ticks) * (len - 1));
        ctx.textAlign = k === 0 ? 'left' : (k === ticks ? 'right' : 'center');
        ctx.fillText(String(dates[i] || '').slice(0, 7), xOf(i), height - 6);
      }

      // Legend top (wrapped cleanly)
      ctx.textAlign = 'left';
      ctx.font = '10.5px "Inter", sans-serif';
      for (const item of legendItems) {
        ctx.fillStyle = item.s.color || '#0f172a';
        ctx.fillRect(item.x, item.y - 5, 11, 3);
        ctx.fillStyle = '#334155';
        ctx.fillText(item.s.label, item.x + 15, item.y);
      }

      // Selected hairline
      if (opts.selectedDate) {
        const sIdx = dates.indexOf(opts.selectedDate);
        if (sIdx >= 0) {
          const sx = xOf(sIdx);
          ctx.save();
          ctx.strokeStyle = '#1d4ed8';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(sx, padT);
          ctx.lineTo(sx, padT + plotH);
          ctx.stroke();
          ctx.restore();
        }
      }

      if (hoverRel != null) {
        const hx = xOf(hoverRel);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.32)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + plotH);
        ctx.stroke();
      }
    }

    function relFromEvent(e) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const plotW = Math.max(1, rect.width - 12 - 58);
      const frac = Math.max(0, Math.min(1, (x - 12) / plotW));
      return { rel: Math.round(frac * (len - 1)), x, y: e.clientY - rect.top, w: rect.width };
    }

    const onMove = (e) => {
      const { rel, x, y, w } = relFromEvent(e);
      hoverRel = rel;
      draw();
      const lines = [`<strong>${fmtDateFr(dates[rel])}</strong>`];
      for (const s of seriesList) {
        const v = s.values[rel];
        lines.push(`<span style="color:${s.color}">●</span> ${s.label} : <strong>${mode === 'drawdown' ? fmtFr(v, 1) + ' %' : fmtFr(v, 1)}</strong>`);
      }
      showTooltip(tip, x, y, w, lines.join('<br/>'));
    };
    const onLeave = () => {
      hoverRel = null;
      hideTooltip(tip);
      draw();
    };
    const onClick = (e) => {
      if (typeof opts.onSelectDate === 'function') {
        const { rel } = relFromEvent(e);
        opts.onSelectDate(dates[rel]);
      }
    };

    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', onLeave);
    canvas.addEventListener('click', onClick);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);
    registerCleanup(canvas, () => {
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('click', onClick);
      if (ro) ro.disconnect();
    });

    draw();
  }

  /**
   * 3. Weekly CT Timing Calendar Heatmap (2022–2026) clickable to jump Date Replay
   */
  function renderWeeklyCalendarHeatmap(container, v4Result, assetId, options) {
    if (!container || !v4Result) return;
    const opts = options || {};
    const dates = v4Result.dates;
    const startIdx = v4Result.backtestStartIdx;
    const endIdx = v4Result.lastValidIdx;
    const asset = assetId === 'PORTFOLIO' ? null : (v4Result.assets[assetId] || v4Result.assets.SPX);

    // Group backtest trading days into weekly cells (ISO year + week-of-year 0..52)
    const byYear = {};
    for (let t = startIdx; t <= endIdx; t++) {
      const d = dates[t];
      const yr = d.slice(0, 4);
      const dt = new Date(d + 'T00:00:00Z');
      const jan1 = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
      const dayOfYear = Math.floor((dt - jan1) / 86400000);
      const wk = Math.min(52, Math.floor(dayOfYear / 7));
      if (!byYear[yr]) byYear[yr] = new Array(53).fill(null);
      if (!byYear[yr][wk]) {
        byYear[yr][wk] = { idxs: [], wSum: 0, avoidCount: 0, primeCount: 0 };
      }
      const cell = byYear[yr][wk];
      cell.idxs.push(t);
      const w = asset ? asset.wRaw[t] : v4Result.portfolio.totalEquityRaw[t];
      cell.wSum += w;
      if (asset) {
        if (asset.status[t] === 'AVOID') cell.avoidCount++;
        if (asset.status[t] === 'PRIME_ENTRY') cell.primeCount++;
      } else if (w <= 1e-9) {
        cell.avoidCount++;
      }
    }

    const years = Object.keys(byYear).sort();
    const monthsFr = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Jun', 'Jul', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'];

    let html = '<div class="cal-heatmap">';
    html += '<div class="cal-months"><span></span>';
    for (const m of monthsFr) html += `<span>${m}</span>`;
    html += '</div>';

    for (const yr of years) {
      html += `<div class="cal-row"><div class="cal-year mono">${yr}</div><div class="cal-cells">`;
      for (let wk = 0; wk < 53; wk++) {
        const cell = byYear[yr][wk];
        if (!cell || !cell.idxs.length) {
          html += '<span class="cal-cell cal-empty"></span>';
          continue;
        }
        const avgW = cell.wSum / cell.idxs.length;
        const repIdx = cell.idxs[cell.idxs.length - 1];
        const isSel = opts.selectedIdx != null && cell.idxs.includes(opts.selectedIdx);

        let bg = '#e2e8f0';
        let label = 'Prudence';
        if (cell.avoidCount >= Math.ceil(cell.idxs.length / 2) || avgW <= 0.05) {
          bg = '#dc2626';
          label = 'Éviter / Cash 0 %';
        } else if (cell.primeCount >= 1 || avgW >= 0.85) {
          bg = '#059669';
          label = 'Entrée Optimale';
        } else if (avgW >= 0.45) {
          bg = '#34d399';
          label = 'Favorable';
        } else {
          bg = '#fbbf24';
          label = 'Prudence';
        }

        const firstD = fmtDateFr(dates[cell.idxs[0]]);
        const lastD = fmtDateFr(dates[repIdx]);
        const title = `Semaine ${firstD} – ${lastD} | ${label} | Signal moy. ${fmtFr(avgW * 100, 0)} %`;
        html += `<button type="button" class="cal-cell${isSel ? ' cal-selected' : ''}" data-idx="${repIdx}" style="background:${bg};" title="${title}" aria-label="${title}"></button>`;
      }
      html += '</div></div>';
    }
    html += '</div>';

    // Daily zoom bar for the 20 sessions surrounding selectedIdx
    const sel = opts.selectedIdx != null ? opts.selectedIdx : endIdx;
    const zStart = Math.max(startIdx, sel - 14);
    const zEnd = Math.min(endIdx, sel + 5);
    html += `<div class="cal-zoom"><span class="cal-zoom-title">Zoom quotidien autour du ${fmtDateFr(dates[sel])} :</span><div class="cal-zoom-strip">`;
    for (let t = zStart; t <= zEnd; t++) {
      const w = asset ? asset.wRaw[t] : v4Result.portfolio.totalEquityRaw[t];
      const st = asset ? asset.status[t] : (w <= 1e-9 ? 'AVOID' : (w >= 0.75 ? 'PRIME_ENTRY' : (w >= 0.35 ? 'FAVORABLE' : 'CAUTIOUS')));
      const cls = st === 'AVOID' ? 'z-avoid' : (st === 'PRIME_ENTRY' ? 'z-prime' : (st === 'FAVORABLE' ? 'z-fav' : 'z-caut'));
      html += `<button type="button" class="cal-day-chip ${cls}${t === sel ? ' active' : ''}" data-idx="${t}" title="${fmtDateFr(dates[t])} : ${fmtFr(w * 100, 0)} %">${dates[t].slice(8, 10)}/${dates[t].slice(5, 7)}<small>${Math.round(w * 100)}%</small></button>`;
    }
    html += '</div></div>';

    container.innerHTML = html;

    const onClick = (e) => {
      const btn = e.target.closest('[data-idx]');
      if (!btn || typeof opts.onSelectIdx !== 'function') return;
      opts.onSelectIdx(Number(btn.dataset.idx));
    };
    container.addEventListener('click', onClick);
    registerCleanup(container, () => container.removeEventListener('click', onClick));
  }

  /**
   * 4. Interactive 22x22 Diverging Correlation Matrix Heatmap (centered at 0,00)
   */
  function renderCorrelationMatrix22(canvas, matrixSnapshot, options) {
    if (!canvas || !matrixSnapshot || !Array.isArray(matrixSnapshot.matrix)) return;
    const opts = options || {};
    const sortMode = opts.sortMode === 'region' ? 'region' : 'ai';
    const n = matrixSnapshot.sectorIds.length;
    const order = Array.from({ length: n }, (_, i) => i);

    if (sortMode === 'ai' && Array.isArray(matrixSnapshot.corrToUsIt)) {
      order.sort((a, b) => (matrixSnapshot.corrToUsIt[b] || 0) - (matrixSnapshot.corrToUsIt[a] || 0));
    }

    const tip = ensureTooltip(canvas);

    function draw() {
      const { ctx, width, height } = setupCanvas(canvas);
      ctx.clearRect(0, 0, width, height);

      const labelW = 104;
      const topH = 82;
      const padR = 14;
      const padB = 14;
      const gridSize = Math.max(180, Math.min(width - labelW - padR, height - topH - padB));
      const cell = gridSize / n;

      ctx.font = '9.5px "JetBrains Mono", monospace';

      for (let r = 0; r < n; r++) {
        const oi = order[r];
        const y = topH + r * cell;
        // Row label
        ctx.fillStyle = '#334155';
        ctx.textAlign = 'right';
        ctx.fillText(matrixSnapshot.labelsFr[oi] || matrixSnapshot.sectorIds[oi], labelW - 6, y + cell * 0.72);

        // Col header rotated
        const xCol = labelW + r * cell;
        ctx.save();
        ctx.translate(xCol + cell * 0.65, topH - 6);
        ctx.rotate(-Math.PI / 3);
        ctx.textAlign = 'left';
        ctx.fillStyle = '#334155';
        ctx.fillText(matrixSnapshot.labelsFr[oi] || matrixSnapshot.sectorIds[oi], 0, 0);
        ctx.restore();

        for (let c = 0; c < n; c++) {
          const oj = order[c];
          const val = matrixSnapshot.matrix[oi][oj];
          const x = labelW + c * cell;
          ctx.fillStyle = corrToColor(val);
          ctx.fillRect(x, y, cell - 0.6, cell - 0.6);

          if (cell >= 30) {
            ctx.font = '9px "JetBrains Mono", monospace';
            ctx.fillStyle = Math.abs(val) > 0.58 ? '#ffffff' : '#0f172a';
            ctx.textAlign = 'center';
            ctx.fillText(fmtFr(val, 2), x + cell * 0.5, y + cell * 0.7);
          } else if (cell >= 18) {
            ctx.font = '8px "JetBrains Mono", monospace';
            ctx.fillStyle = Math.abs(val) > 0.58 ? '#ffffff' : '#0f172a';
            ctx.textAlign = 'center';
            const pctTxt = Math.abs(val) >= 0.995 ? '100' : String(Math.round(val * 100));
            ctx.fillText(pctTxt, x + cell * 0.5, y + cell * 0.7);
          }
          ctx.font = '9.5px "JetBrains Mono", monospace';
        }
      }
    }

    function cellFromEvent(e) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const labelW = 104;
      const topH = 82;
      const gridSize = Math.max(180, Math.min(rect.width - labelW - 14, rect.height - topH - 14));
      const cell = gridSize / n;
      const c = Math.floor((x - labelW) / cell);
      const r = Math.floor((y - topH) / cell);
      return { r, c, x, y, w: rect.width };
    }

    const onMove = (e) => {
      const { r, c, x, y, w } = cellFromEvent(e);
      if (r < 0 || r >= n || c < 0 || c >= n) {
        hideTooltip(tip);
        return;
      }
      const oi = order[r];
      const oj = order[c];
      const v = matrixSnapshot.matrix[oi][oj];
      showTooltip(
        tip,
        x,
        y,
        w,
        `<strong>${matrixSnapshot.labelsFr[oi]}</strong> × <strong>${matrixSnapshot.labelsFr[oj]}</strong><br/>Corr. 5j (${matrixSnapshot.window}j) : <strong>${fmtFr(v, 3)}</strong>`
      );
    };
    const onLeave = () => hideTooltip(tip);
    const onClick = (e) => {
      if (typeof opts.onSelectSector !== 'function') return;
      const { r, c } = cellFromEvent(e);
      if (r >= 0 && r < n && c >= 0 && c < n) {
        opts.onSelectSector(matrixSnapshot.sectorIds[order[r]]);
      }
    };

    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', onLeave);
    canvas.addEventListener('click', onClick);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);
    registerCleanup(canvas, () => {
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('click', onClick);
      if (ro) ro.disconnect();
    });

    draw();
  }

  /**
   * 5. Rolling 60d AI Correlations to US_IT + PC1 Absorption
   */
  function renderRollingAiCorrChart(canvas, portfolio, dates, options) {
    if (!canvas || !portfolio || !dates) return;
    const opts = options || {};
    const startIdx = Math.max(0, opts.startIdx != null ? opts.startIdx : 0);
    const subDates = dates.slice(startIdx);
    const rc = portfolio.rollingCorrToUsIt || {};

    const series = [
      { label: 'EU Tech vs US Tech', values: (rc.EU_IT || []).slice(startIdx).map((v) => (isNum(v) ? v * 100 : null)), color: '#dc2626', width: 2 },
      { label: 'US Industrie vs US Tech', values: (rc.US_IND || []).slice(startIdx).map((v) => (isNum(v) ? v * 100 : null)), color: '#d97706', width: 1.7 },
      { label: 'US Conso. Base vs US Tech', values: (rc.US_CS || []).slice(startIdx).map((v) => (isNum(v) ? v * 100 : null)), color: '#059669', width: 1.9 },
      { label: 'EU Conso. Base vs US Tech', values: (rc.EU_CS || []).slice(startIdx).map((v) => (isNum(v) ? v * 100 : null)), color: '#0f766e', width: 1.5, dash: [4, 3] },
      { label: 'PC1 Absorption (%)', values: (portfolio.pc1AbsorptionRaw || []).slice(startIdx).map((v) => (isNum(v) ? v * 100 : null)), color: '#1d4ed8', width: 1.6, dash: [2, 2] },
    ];

    renderEquityDrawdownChart(canvas, series, subDates, {
      mode: 'equity',
      selectedDate: opts.selectedIdx != null ? dates[opts.selectedIdx] : null,
      onSelectDate: (d) => {
        if (typeof opts.onSelectIdx === 'function') {
          const i = dates.indexOf(d);
          if (i >= 0) opts.onSelectIdx(i);
        }
      },
    });
  }

  /**
   * 6. Horizontal Before/After Anti-Cluster IA Comparison Bars (with explicit 0/22 Cash state)
   */
  function renderAntiClusterComparisonChart(canvas, allocationSnapshot) {
    if (!canvas || !allocationSnapshot) return;

    function draw() {
      const { ctx, width, height } = setupCanvas(canvas);
      ctx.clearRect(0, 0, width, height);

      const active = allocationSnapshot.sectors
        .filter((s) => s.wRaw > 1e-4 || s.wStandalone > 1e-4)
        .sort((a, b) => b.wRaw - a.wRaw);

      if (active.length === 0) {
        ctx.fillStyle = '#fef2f2';
        ctx.fillRect(16, 24, width - 32, height - 48);
        ctx.strokeStyle = '#fecaca';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(16, 24, width - 32, height - 48);
        ctx.fillStyle = '#991b1b';
        ctx.font = 'bold 14px "Inter", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('0 / 22 secteurs actifs — 100 % Cash / Couverture Futures', width / 2, height / 2 - 6);
        ctx.fillStyle = '#475569';
        ctx.font = '12px "Inter", sans-serif';
        ctx.fillText('Évitement total du marché : aucun secteur ne présente une espérance de rendement positive.', width / 2, height / 2 + 16);
        return;
      }

      const shown = active.slice(0, 12);
      const padL = 132;
      const padR = 50;
      const padT = 26;
      const padB = 14;
      const plotW = Math.max(80, width - padL - padR);
      const rowH = Math.max(18, (height - padT - padB) / shown.length);

      let maxW = 0.05;
      for (const s of shown) {
        if (s.wRaw > maxW) maxW = s.wRaw;
        if (s.wStandalone > maxW) maxW = s.wStandalone;
      }

      // Legend
      ctx.font = '10.5px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(padL, 7, 10, 7);
      ctx.fillStyle = '#475569';
      ctx.fillText('Avant Anti-Cluster (Brut)', padL + 14, 14);
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(padL + 170, 7, 10, 7);
      ctx.fillStyle = '#0f172a';
      ctx.fillText('Après Anti-Cluster IA (Final)', padL + 184, 14);

      for (let i = 0; i < shown.length; i++) {
        const s = shown[i];
        const y = padT + i * rowH;
        const barH = Math.max(5, Math.min(8, (rowH - 6) / 2));

        ctx.fillStyle = '#0f172a';
        ctx.font = '11px "Inter", sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(`${s.region} ${s.shortName}`, padL - 8, y + barH + 5);

        const wBrutPx = (s.wStandalone / maxW) * plotW;
        const wAdjPx = (s.wRaw / maxW) * plotW;

        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(padL, y + 2, wBrutPx, barH);
        ctx.fillStyle = s.antiClusterImpact < -1e-4 ? '#d97706' : '#1d4ed8';
        ctx.fillRect(padL, y + barH + 3, wAdjPx, barH);

        ctx.fillStyle = '#334155';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(fmtFr(s.wRaw * 100, 1) + '%', padL + Math.max(wBrutPx, wAdjPx) + 6, y + barH + 6);
      }
    }

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);
    registerCleanup(canvas, () => { if (ro) ro.disconnect(); });
    draw();
  }

  root.MTS = root.MTS || {};
  root.MTS.ChartsV4 = {
    renderPriceTimingChart,
    renderEquityDrawdownChart,
    renderWeeklyCalendarHeatmap,
    renderCorrelationMatrix22,
    renderRollingAiCorrChart,
    renderAntiClusterComparisonChart,
    destroyAll,
  };
})(typeof window !== 'undefined' ? window : globalThis);
