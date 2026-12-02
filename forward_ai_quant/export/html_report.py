"""Générateur de Rapport Exécutif HTML Autonome (1 seul fichier, zéro CDN, zéro Python requis pour le destinataire).
Permet au gérant d'envoyer l'analyse complète Forward AI Quant V5 à son collègue en 1 pièce jointe.
"""

from __future__ import annotations

import html
from typing import Any


def _esc(s: Any) -> str:
    return html.escape(str(s if s is not None else "—"))


def _fmt_pct(v: float | None, dec: int = 1, signed: bool = False) -> str:
    if v is None:
        return "—"
    sign = "+" if signed and v > 0 else ""
    return f"{sign}{v:.{dec}f}".replace(".", ",") + " %"


def _svg_line_chart(dates: list[str], series: list[tuple[str, list[float], str]], width: int = 640, height: int = 230) -> str:
    if not dates or not series:
        return ""
    all_v = [v for _, vals, _ in series for v in vals]
    vmin, vmax = min(all_v), max(all_v)
    if vmax <= vmin:
        vmax = vmin + 1.0
    pad_l, pad_r, pad_t, pad_b = 14, 52, 26, 22
    pw, ph = width - pad_l - pad_r, height - pad_t - pad_b
    n = len(dates)

    def x_of(i: int) -> float:
        return pad_l + (i / max(1, n - 1)) * pw

    def y_of(v: float) -> float:
        return pad_t + ph - ((v - vmin) / (vmax - vmin)) * ph

    parts = [f'<svg viewBox="0 0 {width} {height}" style="width:100%;height:auto;display:block;">']
    # Grid
    for k in range(5):
        val = vmin + (k / 4.0) * (vmax - vmin)
        y = y_of(val)
        parts.append(f'<line x1="{pad_l}" y1="{y:.1f}" x2="{pad_l + pw}" y2="{y:.1f}" stroke="#e2e8f0" stroke-width="1"/>')
        parts.append(f'<text x="{pad_l + pw + 6}" y="{y + 3:.1f}" font-size="10" fill="#64748b" font-family="monospace">{val:.0f}</text>')
    # Polylines
    lx = pad_l
    for label, vals, color in series:
        pts = " ".join(f"{x_of(i):.1f},{y_of(v):.1f}" for i, v in enumerate(vals))
        parts.append(f'<polyline fill="none" stroke="{color}" stroke-width="2" points="{pts}"/>')
        parts.append(f'<rect x="{lx}" y="6" width="12" height="4" fill="{color}"/>')
        parts.append(f'<text x="{lx + 16}" y="12" font-size="10.5" fill="#334155" font-family="sans-serif">{_esc(label)}</text>')
        lx += len(label) * 6.2 + 30
    # X labels
    for k in range(5):
        i = int(round((k / 4.0) * (n - 1)))
        anchor = "start" if k == 0 else ("end" if k == 4 else "middle")
        parts.append(f'<text x="{x_of(i):.1f}" y="{height - 4}" text-anchor="{anchor}" font-size="10" fill="#64748b" font-family="monospace">{dates[i][:7]}</text>')
    parts.append("</svg>")
    return "".join(parts)


def _svg_rmt_spectrum(rmt: dict[str, Any], width: int = 560, height: int = 210) -> str:
    ev_raw = rmt["eigenvalues_raw"]
    lam_p = rmt["lambda_plus"]
    n = len(ev_raw)
    if n == 0:
        return ""
    vmax = max(max(ev_raw), lam_p * 1.15, 1.0)
    pad_l, pad_r, pad_t, pad_b = 34, 16, 20, 24
    pw, ph = width - pad_l - pad_r, height - pad_t - pad_b
    bw = pw / n

    def y_of(v: float) -> float:
        return pad_t + ph - (v / vmax) * ph

    parts = [f'<svg viewBox="0 0 {width} {height}" style="width:100%;height:auto;display:block;">']
    y_lp = y_of(lam_p)
    for k, v in enumerate(ev_raw):
        is_sig = v > lam_p
        color = "#dc2626" if k == 0 else ("#1d4ed8" if is_sig else "#94a3b8")
        x = pad_l + k * bw + 2
        y = y_of(v)
        h = max(1.0, pad_t + ph - y)
        parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{max(4.0, bw - 4):.1f}" height="{h:.1f}" rx="2" fill="{color}"/>')
        if k < 8 or k % 3 == 0:
            parts.append(f'<text x="{x + bw/2 - 2:.1f}" y="{height - 6}" text-anchor="middle" font-size="9" fill="#64748b" font-family="monospace">λ{k+1}</text>')
    parts.append(f'<line x1="{pad_l}" y1="{y_lp:.1f}" x2="{pad_l + pw}" y2="{y_lp:.1f}" stroke="#0f766e" stroke-width="1.6" stroke-dasharray="5,3"/>')
    parts.append(f'<text x="{pad_l + pw - 4}" y="{max(12.0, y_lp - 5):.1f}" text-anchor="end" font-size="10.5" font-weight="bold" fill="#0f766e" font-family="monospace">Borne Marchenko-Pastur λ+ = {lam_p:.2f} ({rmt["n_signal_factors"]} facteurs signal)</text>')
    parts.append("</svg>")
    return "".join(parts)


def build_standalone_html_report(
    v5_result: dict[str, Any],
    date_idx: int | None = None,
    asset_id: str = "SPX",
    nlp_result: dict[str, Any] | None = None,
) -> tuple[str, str]:
    """Construit un rapport HTML autonome (1 fichier, 0 CDN) partageable en pièce jointe."""
    idx = v5_result["last_valid_idx"] if date_idx is None else max(
        v5_result["backtest_start_idx"], min(v5_result["last_valid_idx"], date_idx)
    )
    date_iso = v5_result["dates"][idx]
    date_fr = f"{date_iso[8:10]}/{date_iso[5:7]}/{date_iso[:4]}"
    alloc = v5_result["portfolio"]["get_allocation_at"](idx)
    rmt = v5_result["portfolio"]["get_rmt_snapshot"](idx, win=60)
    asset_key = asset_id if asset_id in v5_result["assets"] else next(iter(v5_result["assets"].keys()))
    audit = v5_result["assets"][asset_key]["get_audit_at"](idx)
    cat = v5_result["get_catalysts_at"](idx)
    val_aud = v5_result["validation"]
    p_bt = v5_result["portfolio"]["backtest"]
    reg_us = v5_result["regimes"]["US"]
    reg_eu = v5_result["regimes"]["EU"]
    rmeta = v5_result["regime_meta"]

    eq_svg = _svg_line_chart(
        p_bt["dates"],
        [
            ("NCO RMT (+Rf)", p_bt["nco_curve_rf"], "#0f766e"),
            ("NCO RMT (0 % Cash)", p_bt["nco_curve"], "#059669"),
            ("Référence 50/50", p_bt["bench5050_curve"], "#64748b"),
        ],
    )
    rmt_svg = _svg_rmt_spectrum(rmt)

    sec_rows = []
    for s in sorted(alloc["sectors"], key=lambda x: (-x["w_nco"], -x["p50"])):
        imp = s["nco_impact"] * 100.0
        sec_rows.append(
            f"<tr><td><strong>[{_esc(s['region'])}] {_esc(s['name'])}</strong></td>"
            f"<td class='mono'>{'C' + str(s['cluster_id'] + 1) if s['cluster_id'] >= 0 else 'Évité'}</td>"
            f"<td class='num mono'>{_fmt_pct(s['p10']*100, 2, True)}</td>"
            f"<td class='num mono'>{_fmt_pct(s['p50']*100, 2, True)}</td>"
            f"<td class='num mono'>{_fmt_pct(s['p90']*100, 2, True)}</td>"
            f"<td class='num mono'>{s['corr_us_it']:.2f}</td>"
            f"<td class='num mono'>{_fmt_pct(s['w_raw_conv']*100, 1)}</td>"
            f"<td class='num mono'><strong>{_fmt_pct(s['w_nco']*100, 1)}</strong></td>"
            f"<td class='num mono'>{_fmt_pct(imp, 1, True)}</td></tr>"
        )

    shap_rows = []
    for f in sorted(audit["features"], key=lambda x: abs(x["shap_p50_bps"]), reverse=True):
        cls = "pos" if f["shap_p50_bps"] >= 0 else "neg"
        shap_rows.append(
            f"<tr><td>{_esc(f['pillar'])}</td><td><strong>{_esc(f['label_fr'])}</strong></td>"
            f"<td class='num mono'>{f['z']:.2f}</td>"
            f"<td class='num mono {cls}'>{f['shap_p50_bps']:+.1f} bps</td>"
            f"<td class='num mono'>{f['shap_p10_bps']:+.1f} bps</td></tr>"
        )

    nlp_html = ""
    if nlp_result and nlp_result.get("n_sentences", 0) > 0:
        nlp_html = (
            f"<div class='card'><h3>Analyse IA Texte ({_esc(nlp_result['backend_used'])})</h3>"
            f"<p><strong>Score : {nlp_result['sentiment_score']:+.2f}</strong> — {_esc(nlp_result['direction_fr'])} "
            f"(confiance {nlp_result['confidence']*100:.0f} %, {nlp_result['n_sentences']} phrases).</p></div>"
        )

    html_doc = f"""<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8"/>
<title>Rapport Exécutif Forward AI Quant V5 — {date_fr}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#f4f6f9; color:#0f172a; margin:0; padding:24px; }}
  .wrap {{ max-width:1200px; margin:0 auto; }}
  .hdr {{ background:#0f172a; color:#f8fafc; padding:20px 24px; border-radius:10px; margin-bottom:18px; }}
  .hdr h1 {{ margin:0 0 4px; font-size:20px; }}
  .hdr p {{ margin:0; color:#94a3b8; font-size:12.5px; }}
  .grid4 {{ display:grid; grid-template-columns:repeat(4,1fr); gap:12px; margin-bottom:16px; }}
  .grid2 {{ display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-bottom:16px; }}
  .card {{ background:#fff; border:1px solid #e2e8f0; border-radius:10px; padding:16px 18px; margin-bottom:16px; }}
  .kpi-lbl {{ font-size:11px; text-transform:uppercase; color:#64748b; margin-bottom:4px; }}
  .kpi-val {{ font-size:22px; font-weight:700; }}
  .kpi-sub {{ font-size:11.5px; color:#475569; margin-top:4px; }}
  .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }}
  table {{ width:100%; border-collapse:collapse; font-size:12.5px; }}
  th, td {{ padding:7px 9px; border-bottom:1px solid #e2e8f0; text-align:left; }}
  th {{ background:#f8fafc; color:#64748b; font-size:11px; text-transform:uppercase; }}
  .num {{ text-align:right; }}
  .pos {{ color:#059669; font-weight:600; }}
  .neg {{ color:#dc2626; font-weight:600; }}
  h3 {{ margin:0 0 10px; font-size:14.5px; }}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <h1>Forward AI Quant V5 — Rapport Exécutif Institutionnel ({date_fr})</h1>
    <p>Source : {_esc(v5_result['source_name'])} · Horizon {v5_result['options']['horizon']} séances · Signal Continu Pur · RMT Marchenko-Pastur + NCO · Audit DSR / PBO</p>
  </div>

  <div class="grid4">
    <div class="card"><div class="kpi-lbl">Exposition Actions / Cash-Futures</div><div class="kpi-val mono">{_fmt_pct(alloc['total_equity']*100, 1)}</div><div class="kpi-sub mono">Cash/Futures : {_fmt_pct(alloc['cash_futures']*100, 1)} · {alloc['active_count']}/22 secteurs</div></div>
    <div class="card"><div class="kpi-lbl">Distribution Conformal {asset_key}</div><div class="kpi-val mono">{_fmt_pct(audit['p50']*100, 2, True)}</div><div class="kpi-sub mono">P10 {_fmt_pct(audit['p10']*100, 2, True)} · P90 {_fmt_pct(audit['p90']*100, 2, True)} · P(Choc) {_fmt_pct(audit['p_down_barrier']*100, 1)}</div></div>
    <div class="card"><div class="kpi-lbl">Régimes Bayésiens (BOCPD / HMM)</div><div class="kpi-val" style="font-size:16px;">US : {_esc(rmeta[reg_us['hmm_state'][idx]]['label'])}</div><div class="kpi-sub mono">Rupture 3j US : {_fmt_pct(reg_us['cp_prob_3d'][idx]*100, 1)} · EU : {_esc(rmeta[reg_eu['hmm_state'][idx]]['label'])}</div></div>
    <div class="card"><div class="kpi-lbl">Audit Anti-Overfitting</div><div class="kpi-val mono">DSR {_fmt_pct(val_aud['portfolio_dsr']['dsr_prob']*100, 1)}</div><div class="kpi-sub mono">PBO : {_fmt_pct(val_aud['pbo_cscv']['pbo']*100, 1)} · Couv. Conformal : {(val_aud['spx_calibration'] or {}).get('conformal_coverage_pct', 0):.1f} %</div></div>
  </div>

  <div class="card">
    <h3>Catalyseurs &amp; Variance Implicite Options (T+1 → T+10)</h3>
    <p style="margin:0;font-size:13px;"><strong>US :</strong> {_esc(cat['us_event_vol']['advisory_fr'])}<br/><strong>Europe :</strong> {_esc(cat['eu_event_vol']['advisory_fr'])}</p>
  </div>

  {nlp_html}

  <div class="grid2">
    <div class="card"><h3>Backtest Walk-Forward 2022–2026 (Net {v5_result['options']['tx_cost_bps']:.0f} bps)</h3>{eq_svg}<p class="kpi-sub mono">NCO : {_fmt_pct(p_bt['stats_nco']['total_return_pct'],1,True)} (Sharpe {p_bt['stats_nco']['sharpe']:.2f}, MaxDD {_fmt_pct(p_bt['stats_nco']['max_drawdown_pct'],1)}) · +Rf : {_fmt_pct(p_bt['stats_nco_rf']['total_return_pct'],1,True)} · 50/50 : {_fmt_pct(p_bt['stats_bench5050']['total_return_pct'],1,True)}</p></div>
    <div class="card"><h3>Spectre Random Matrix Theory (Marchenko-Pastur 22×22)</h3>{rmt_svg}<p class="kpi-sub mono">DR : {alloc['dr'] or '—'} · N_eff(Risque) : {alloc['n_eff_rc'] or '—'} · PC1 : {_fmt_pct((alloc['pc1_absorption'] or 0)*100, 1)} · Facteurs Signal : {rmt['n_signal_factors']}</p></div>
  </div>

  <div class="card">
    <h3>Audit TreeSHAP Exact — {_esc(audit['asset_name'])} (Base {audit['base_p50']*10000:+.1f} bps → P50 {audit['pred_p50_raw']*10000:+.1f} bps · Écart {audit['sum_check_diff']:.2e})</h3>
    <table><thead><tr><th>Pilier Forward</th><th>Facteur</th><th class="num">Score z</th><th class="num">SHAP P50</th><th class="num">SHAP P10</th></tr></thead><tbody>{''.join(shap_rows)}</tbody></table>
  </div>

  <div class="card">
    <h3>Allocation Dynamique 0–22 Secteurs GICS (NCO Anti-Cluster IA)</h3>
    <table><thead><tr><th>Secteur</th><th>Cluster</th><th class="num">P10</th><th class="num">P50</th><th class="num">P90</th><th class="num">Corr. US_IT</th><th class="num">Poids Brut</th><th class="num">Poids NCO</th><th class="num">Impact</th></tr></thead><tbody>{''.join(sec_rows)}
    <tr style="background:#f8fafc;font-weight:700;"><td colspan="6">Cash / Couverture Futures (ES : {_fmt_pct(alloc['futures_hedge_us']*100,1)} · SX5E : {_fmt_pct(alloc['futures_hedge_eu']*100,1)})</td><td class="num mono">{_fmt_pct(alloc['cash_futures']*100,1)}</td><td class="num mono">{_fmt_pct(alloc['cash_futures']*100,1)}</td><td class="num mono">0,0 %</td></tr></tbody></table>
  </div>
</div>
</body>
</html>"""

    fname = f"rapport_executif_forward_v5_{date_iso}.html"
    return fname, html_doc
