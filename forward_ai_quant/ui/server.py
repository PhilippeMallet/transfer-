"""Cockpit Web Local Autonome — Forward AI Quant V5 (FastAPI + Uvicorn, zéro CDN externe).

Permet d'exécuter l'intégralité du terminal quantitatif Python sans installation lourde :
    python3 -m forward_ai_quant --serve
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, Response

from forward_ai_quant.config import DECISION_META_FR, REGIME_META_FR
from forward_ai_quant.data.bloomberg_template_v5 import OUT_PATH as TEMPLATE_PATH, generate_bloomberg_forward_v5
from forward_ai_quant.data.free_feeds import enrich_dataset_with_free_feeds
from forward_ai_quant.data.loaders import (
    ForwardDataset,
    generate_forward_demo_dataset,
    load_bbg_snapshot,
    load_file,
)
from forward_ai_quant.engine.pipeline import run_forward_quant_pipeline
from forward_ai_quant.export.excel_report import build_audit_excel_bytes
from forward_ai_quant.export.html_report import build_standalone_html_report
from forward_ai_quant.nlp.text_ai import (
    analyze_financial_text,
    extract_text_from_pdf_bytes,
    fetch_public_macro_rss,
    get_nlp_backend_info,
)


class _EngineState:
    def __init__(self) -> None:
        self.dataset: ForwardDataset = load_bbg_snapshot()
        self.horizon: int = 5
        self.tx_cost_bps: float = 5.0
        self.nlp_tilt: float = 0.0
        self.apply_nlp_tilt: bool = False
        self.nlp_result: dict[str, Any] | None = None
        self.v5: dict[str, Any] = run_forward_quant_pipeline(self.dataset, horizon=5, tx_cost_bps=5.0)

    def recompute(self) -> None:
        tilt = self.nlp_tilt if self.apply_nlp_tilt else 0.0
        self.v5 = run_forward_quant_pipeline(
            self.dataset,
            horizon=self.horizon,
            tx_cost_bps=self.tx_cost_bps,
            nlp_tilt=tilt,
        )


def create_app() -> FastAPI:
    app = FastAPI(title="Forward AI Quant V5", version="5.0.0")
    st = _EngineState()

    @app.get("/", response_class=HTMLResponse)
    def index_page() -> str:
        return _COCKPIT_HTML

    @app.get("/api/summary")
    def api_summary() -> JSONResponse:
        v5 = st.v5
        st_idx = v5["backtest_start_idx"]
        end_idx = v5["last_valid_idx"]
        p_bt = v5["portfolio"]["backtest"]
        z_bt = v5["zones"]["backtest"]
        reg_us = v5["regimes"]["US"]
        reg_eu = v5["regimes"]["EU"]

        assets_brief = [
            {"id": aid, "name": a["name"], "ticker": a["ticker"], "region": a["region"], "kind": a["kind"]}
            for aid, a in v5["assets"].items()
        ]
        return JSONResponse({
            "source_name": v5["source_name"],
            "is_demo": v5["is_demo"],
            "runtime_ms": v5["runtime_ms"],
            "options": v5["options"],
            "data_meta": v5["data_meta"],
            "dates": v5["dates"],
            "backtest_start_idx": st_idx,
            "last_valid_idx": end_idx,
            "assets_list": assets_brief,
            "validation": v5["validation"],
            "portfolio_backtest": p_bt,
            "zones_backtest": z_bt,
            "regimes_bt": {
                "dates": v5["dates"][st_idx : end_idx + 1],
                "us_cp3": reg_us["cp_prob_3d"][st_idx : end_idx + 1],
                "us_hmm2": reg_us["hmm_p2"][st_idx : end_idx + 1],
                "eu_cp3": reg_eu["cp_prob_3d"][st_idx : end_idx + 1],
                "eu_hmm2": reg_eu["hmm_p2"][st_idx : end_idx + 1],
            },
            "nlp_info": get_nlp_backend_info(),
            "nlp_result": st.nlp_result,
            "apply_nlp_tilt": st.apply_nlp_tilt,
            "decision_meta": DECISION_META_FR,
            "regime_meta": REGIME_META_FR,
        })

    @app.get("/api/day")
    def api_day(
        idx: int = Query(...),
        asset_id: str = Query("SPX"),
        corr_win: int = Query(60),
    ) -> JSONResponse:
        v5 = st.v5
        c_idx = max(v5["backtest_start_idx"], min(v5["last_valid_idx"], idx))
        aid = asset_id if asset_id in v5["assets"] else next(iter(v5["assets"].keys()))
        alloc = v5["portfolio"]["get_allocation_at"](c_idx)
        rmt = v5["portfolio"]["get_rmt_snapshot"](c_idx, win=126 if corr_win == 126 else 60)
        audit = v5["assets"][aid]["get_audit_at"](c_idx)
        cat = v5["get_catalysts_at"](c_idx)
        reg_us = v5["regimes"]["US"]
        reg_eu = v5["regimes"]["EU"]

        flagships = []
        for fid in ("SPX", "SX5P", "SXXP"):
            if fid in v5["assets"]:
                fa = v5["assets"][fid]
                flagships.append({
                    "id": fid,
                    "name": fa["name"],
                    "ticker": fa["ticker"],
                    "region": fa["region"],
                    "futures": fa["futures"],
                    "price": fa["prices"][c_idx],
                    "p10": fa["p10"][c_idx],
                    "p50": fa["p50"][c_idx],
                    "p90": fa["p90"][c_idx],
                    "p_down": fa["p_down_barrier"][c_idx],
                    "asymmetry": fa["asymmetry"][c_idx],
                    "exposure": fa["exposure"][c_idx],
                    "futures_hedge": fa["futures_hedge"][c_idx],
                    "status": fa["status"][c_idx],
                })

        return JSONResponse({
            "idx": c_idx,
            "date": v5["dates"][c_idx],
            "allocation": alloc,
            "flagships": flagships,
            "rmt": rmt,
            "audit": audit,
            "catalysts": cat,
            "regime_day": {
                "us_state": reg_us["hmm_state"][c_idx],
                "us_label": REGIME_META_FR[reg_us["hmm_state"][c_idx]]["label"],
                "us_cp1": reg_us["cp_prob_1d"][c_idx],
                "us_cp3": reg_us["cp_prob_3d"][c_idx],
                "us_erl": reg_us["expected_run_length"][c_idx],
                "eu_state": reg_eu["hmm_state"][c_idx],
                "eu_label": REGIME_META_FR[reg_eu["hmm_state"][c_idx]]["label"],
                "eu_cp1": reg_eu["cp_prob_1d"][c_idx],
                "eu_cp3": reg_eu["cp_prob_3d"][c_idx],
                "eu_erl": reg_eu["expected_run_length"][c_idx],
            },
        })

    @app.post("/api/config")
    def api_config(
        horizon: int = Form(5),
        tx_cost_bps: float = Form(5.0),
        apply_nlp_tilt: bool = Form(False),
    ) -> JSONResponse:
        st.horizon = 10 if int(horizon) == 10 else 5
        st.tx_cost_bps = max(0.0, float(tx_cost_bps))
        st.apply_nlp_tilt = bool(apply_nlp_tilt)
        st.recompute()
        return JSONResponse({"ok": True, "runtime_ms": st.v5["runtime_ms"]})

    @app.post("/api/source/{mode}")
    def api_switch_source(mode: str) -> JSONResponse:
        if mode == "demo":
            st.dataset = generate_forward_demo_dataset()
        elif mode == "snapshot":
            st.dataset = load_bbg_snapshot()
        elif mode == "free_feeds":
            ds2, feed_st = enrich_dataset_with_free_feeds(st.dataset, timeout=4.0)
            st.dataset = ds2
            if feed_st["n_updated"] > 0:
                st.recompute()
            return JSONResponse({"ok": True, "feed_status": feed_st})
        else:
            raise HTTPException(status_code=400, detail="Mode inconnu")
        st.recompute()
        return JSONResponse({"ok": True, "source_name": st.dataset.source_name, "runtime_ms": st.v5["runtime_ms"]})

    @app.post("/api/upload-market")
    async def api_upload_market(file: UploadFile = File(...)) -> JSONResponse:
        content = await file.read()
        try:
            ds = load_file(content, file.filename or "import.csv")
            st.dataset = ds
            st.recompute()
            return JSONResponse({"ok": True, "source_name": ds.source_name, "meta": ds.meta})
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Erreur d'import : {exc}") from exc

    @app.post("/api/nlp/analyze")
    async def api_nlp_analyze(
        text: str = Form(""),
        file: UploadFile | None = File(None),
    ) -> JSONResponse:
        raw_txt = text or ""
        if file is not None and file.filename:
            raw_bytes = await file.read()
            if file.filename.lower().endswith(".pdf"):
                raw_txt = extract_text_from_pdf_bytes(raw_bytes)
            else:
                raw_txt = raw_bytes.decode("utf-8", errors="replace")
        res = analyze_financial_text(raw_txt)
        st.nlp_result = res
        st.nlp_tilt = float(res["sentiment_score"])
        if st.apply_nlp_tilt:
            st.recompute()
        return JSONResponse({"ok": True, "nlp": res})

    @app.post("/api/nlp/rss")
    def api_nlp_rss() -> JSONResponse:
        rss = fetch_public_macro_rss(timeout=4.0)
        if rss["analysis"]:
            st.nlp_result = rss["analysis"]
            st.nlp_tilt = float(rss["analysis"]["sentiment_score"])
        return JSONResponse(rss)

    @app.get("/api/export/excel")
    def api_export_excel(idx: int = Query(...), asset_id: str = Query("SPX")) -> Response:
        fname, x_bytes = build_audit_excel_bytes(st.v5, date_idx=idx, asset_id=asset_id, nlp_result=st.nlp_result)
        return Response(
            content=x_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    @app.get("/api/export/html")
    def api_export_html(idx: int = Query(...), asset_id: str = Query("SPX")) -> Response:
        fname, h_str = build_standalone_html_report(st.v5, date_idx=idx, asset_id=asset_id, nlp_result=st.nlp_result)
        return Response(
            content=h_str.encode("utf-8"),
            media_type="text/html; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    @app.get("/api/export/template")
    def api_export_template() -> Response:
        if not TEMPLATE_PATH.exists():
            generate_bloomberg_forward_v5()
        return Response(
            content=TEMPLATE_PATH.read_bytes(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": 'attachment; filename="bloomberg_forward_v5.xlsx"'},
        )

    return app


_COCKPIT_HTML = r"""<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Forward AI Quant V5 — Terminal Institutionnel US &amp; Europe</title>
<style>
  :root { --bg:#f4f6f9; --surf:#fff; --sub:#f8fafc; --hdr:#0f172a; --bd:#e2e8f0; --txt:#0f172a; --muted:#64748b; --acc:#1d4ed8; --pos:#059669; --neg:#dc2626; --amb:#b45309; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; background:var(--bg); color:var(--txt); font-size:13.5px; }
  .mono { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-variant-numeric:tabular-nums; }
  .topbar { background:var(--hdr); color:#f8fafc; padding:12px 24px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
  .brand { display:flex; align-items:center; gap:12px; }
  .mark { width:34px; height:34px; border-radius:8px; background:linear-gradient(135deg,#1d4ed8,#0f766e); display:grid; place-items:center; font-weight:700; color:#fff; }
  .brand h1 { margin:0; font-size:15.5px; }
  .brand-sub { font-size:11.5px; color:#94a3b8; }
  .actions { display:flex; gap:8px; flex-wrap:wrap; }
  .btn { padding:6px 12px; border-radius:6px; border:1px solid #cbd5e1; background:#fff; color:var(--txt); font-size:12px; font-weight:500; cursor:pointer; text-decoration:none; }
  .btn-pri { background:var(--acc); border-color:var(--acc); color:#fff; }
  .btn-dk { background:rgba(255,255,255,0.09); border-color:rgba(255,255,255,0.18); color:#f8fafc; }
  .nav { background:#fff; border-bottom:1px solid var(--bd); padding:0 24px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; }
  .tabs { display:flex; gap:4px; flex-wrap:wrap; }
  .tab { border:none; background:none; padding:12px 14px; font-size:13px; color:#475569; cursor:pointer; border-bottom:2px solid transparent; font-weight:500; }
  .tab.active { color:var(--acc); border-bottom-color:var(--acc); font-weight:600; }
  .ctrl { background:#f8fafc; border-bottom:1px solid var(--bd); padding:9px 24px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
  .main { max-width:1440px; margin:0 auto; padding:18px 24px 48px; }
  .view { display:none; } .view.active { display:block; }
  .card { background:#fff; border:1px solid var(--bd); border-radius:10px; padding:16px 18px; margin-bottom:16px; }
  .grid4 { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin-bottom:16px; }
  .grid3 { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; margin-bottom:16px; }
  .grid2 { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin-bottom:16px; }
  .kpi-l { font-size:11px; text-transform:uppercase; color:var(--muted); margin-bottom:4px; }
  .kpi-v { font-size:21px; font-weight:700; }
  .kpi-s { font-size:11.5px; color:#475569; margin-top:4px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { padding:8px 9px; border-bottom:1px solid var(--bd); text-align:left; }
  th { background:var(--sub); color:var(--muted); font-size:11px; text-transform:uppercase; }
  .num { text-align:right; }
  .pos { color:var(--pos); font-weight:600; } .neg { color:var(--neg); font-weight:600; }
  .badge { padding:2px 8px; border-radius:5px; font-size:11px; font-weight:600; display:inline-block; }
  .b-prime { background:#059669; color:#fff; } .b-fav { background:#ecfdf5; color:#059669; border:1px solid #a7f3d0; }
  .b-caut { background:#fffbeb; color:#b45309; border:1px solid #fde68a; } .b-avoid { background:#fef2f2; color:#dc2626; border:1px solid #fecaca; }
  .banner { display:none; padding:9px 14px; border-radius:6px; margin-bottom:14px; font-size:12.5px; }
  .banner.show { display:block; } .banner.ok { background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; } .banner.err { background:#fef2f2; color:#991b1b; border:1px solid #fecaca; }
  .gauge { height:12px; border-radius:999px; background:#e2e8f0; overflow:hidden; display:flex; margin:8px 0; }
  .g-us { background:#1d4ed8; height:100%; } .g-eu { background:#0f766e; height:100%; }
  canvas { display:block; width:100%; }
  .chip { border:1px solid #cbd5e1; background:#fff; border-radius:999px; padding:3px 9px; font-size:11px; cursor:pointer; }
  .chip:hover { border-color:var(--acc); color:var(--acc); }
  textarea { width:100%; padding:10px; border:1px solid #cbd5e1; border-radius:6px; font-family:inherit; font-size:13px; }
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <div class="mark mono">V5</div>
    <div>
      <h1>Forward AI Quant V5 — Terminal Institutionnel 100 % Forward</h1>
      <div class="brand-sub"><span id="src-lbl">Chargement…</span> · BOCPD/HMM · Conformal GBDT (P10/P50/P90) · RMT Marchenko-Pastur + NCO · DSR/PBO</div>
    </div>
  </div>
  <div class="actions">
    <input type="file" id="inp-mkt" accept=".xlsx,.csv" hidden/>
    <button class="btn btn-pri" id="btn-upload-mkt">Importer Bloomberg (.xlsx / .csv)</button>
    <a class="btn btn-dk" href="/api/export/template">Template Bloomberg Forward V5</a>
    <button class="btn btn-dk" id="btn-src-real">Bloomberg Réel (2021–2026)</button>
    <button class="btn btn-dk" id="btn-src-demo">Démo Forward V5 (BEST_EPS + COR3M)</button>
    <button class="btn btn-dk" id="btn-src-feeds">Actualiser FRED / CBOE</button>
  </div>
</header>

<nav class="nav">
  <div class="tabs" role="tablist">
    <button class="tab active" data-tab="cockpit">1. Cockpit Forward &amp; Distribution CT</button>
    <button class="tab" data-tab="regimes">2. Régimes Bayésiens &amp; Backtest DSR/PBO</button>
    <button class="tab" data-tab="rmt">3. Anti-Cluster IA (RMT &amp; NCO)</button>
    <button class="tab" data-tab="nlp">4. Catalyseurs &amp; IA Texte (FinBERT/PDF)</button>
    <button class="tab" data-tab="audit">5. Audit TreeSHAP &amp; Exports</button>
  </div>
  <div class="mono" style="font-size:12px;color:#64748b;" id="hdr-meta">—</div>
</nav>

<section class="ctrl">
  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
    <strong style="font-size:12px;">Horizon :</strong>
    <select id="sel-h" class="btn"><option value="5" selected>5 séances</option><option value="10">10 séances</option></select>
    <strong style="font-size:12px;">Frais :</strong>
    <select id="sel-cost" class="btn mono"><option value="0">0 bps</option><option value="5" selected>5 bps</option><option value="10">10 bps</option><option value="15">15 bps</option></select>
    <button class="chip" data-shock="2022-06-16">Taux 2022</button>
    <button class="chip" data-shock="2022-10-12">Creux 2022</button>
    <button class="chip" data-shock="2024-08-05">Carry Yen</button>
    <button class="chip" data-shock="2025-04-08">Tarifs 2025</button>
    <button class="chip" data-shock="__LATEST__">Dernière séance</button>
  </div>
  <div style="display:flex;align-items:center;gap:8px;">
    <button class="btn" id="btn-prev">◀</button>
    <input type="range" id="sld-idx" style="width:200px;"/>
    <button class="btn" id="btn-next">▶</button>
    <span class="mono" style="background:#eff6ff;color:#1d4ed8;padding:3px 9px;border-radius:999px;font-weight:700;" id="lbl-date">—</span>
  </div>
</section>

<main class="main">
  <div id="msg-banner" class="banner"></div>

  <!-- TAB 1 -->
  <section id="view-cockpit" class="view active">
    <div id="verdict-card" class="card"></div>
    <div id="flagship-grid" class="grid3"></div>
    <div class="card">
      <h3 style="margin:0 0 10px;">Allocation Dynamique 0–22 Secteurs GICS (Anti-Cluster IA par NCO + RMT Marchenko-Pastur)</h3>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>Secteur GICS</th><th>Cluster NCO</th><th>Statut CT</th><th class="num">P10</th><th class="num">P50</th><th class="num">P90</th><th class="num">P(Choc)</th><th class="num">Corr. US Tech</th><th class="num">Brut</th><th class="num">Final NCO</th><th class="num">Impact</th></tr></thead>
          <tbody id="tb-sectors"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 2 -->
  <section id="view-regimes" class="view">
    <div id="kpis-bt" class="grid4"></div>
    <div class="grid2">
      <div class="card"><h3 style="margin:0 0 8px;">Courbes Walk-Forward 2022–2026 (Base 100, nettes de frais)</h3><canvas id="cv-eq" height="270"></canvas></div>
      <div class="card"><h3 style="margin:0 0 8px;">Ruptures Bayésiennes Temps Réel (BOCPD ≤3j &amp; HMM Rupture Systémique)</h3><canvas id="cv-reg" height="270"></canvas></div>
    </div>
    <div class="card">
      <h3 style="margin:0 0 8px;">Performance Année par Année (2022–2026) &amp; Audit Anti-Overfitting (DSR / PBO / Conformal)</h3>
      <table><thead><tr><th>Année</th><th class="num">Réf. 50/50</th><th class="num">EW-22</th><th class="num">V5 NCO (0 % Cash)</th><th class="num">V5 NCO (+Taux Rf)</th><th class="num">V5 Sans NCO</th></tr></thead><tbody id="tb-yearly"></tbody></table>
    </div>
  </section>

  <!-- TAB 3 -->
  <section id="view-rmt" class="view">
    <div id="kpis-rmt" class="grid4"></div>
    <div class="grid2">
      <div class="card"><h3 style="margin:0 0 8px;">Matrice 22×22 Débruitée par Random Matrix Theory (Tri Cluster IA)</h3><canvas id="cv-mat" height="490"></canvas></div>
      <div class="card"><h3 style="margin:0 0 8px;">Spectre des Valeurs Propres vs Borne Marchenko-Pastur λ+</h3><canvas id="cv-rmt-spec" height="230"></canvas><div id="rmt-clusters-box" style="margin-top:12px;font-size:12.5px;"></div></div>
    </div>
  </section>

  <!-- TAB 4 -->
  <section id="view-nlp" class="view">
    <div id="cat-advisory" class="card"></div>
    <div class="grid2">
      <div class="card">
        <h3 style="margin:0 0 8px;">Calendrier Catalyseurs Imminents (T+1 → T+10)</h3>
        <table><thead><tr><th>Date</th><th>J+</th><th>Catalyseur</th><th>Zone</th><th>Catégorie</th></tr></thead><tbody id="tb-cat"></tbody></table>
      </div>
      <div class="card">
        <h3 style="margin:0 0 6px;">Analyse IA Texte Locale (FinBERT / PDF / Notes / Flux RSS Fed-BCE)</h3>
        <div id="nlp-backend-lbl" style="font-size:11.5px;color:#64748b;margin-bottom:8px;">—</div>
        <textarea id="txt-nlp" rows="5" placeholder="Collez un communiqué FOMC/BCE, une note broker, un transcript NVDA/ASML ou déposez un PDF ci-dessous…"></textarea>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap;">
          <input type="file" id="inp-pdf" accept=".pdf,.txt"/>
          <button class="btn btn-pri" id="btn-run-nlp">Analyser Texte / PDF</button>
          <button class="btn" id="btn-run-rss">Flux RSS Fed / BCE</button>
          <label style="font-size:12px;"><input type="checkbox" id="chk-nlp-tilt"/> Appliquer tilt au sizing</label>
        </div>
        <div id="nlp-out" style="margin-top:12px;"></div>
      </div>
    </div>
  </section>

  <!-- TAB 5 -->
  <section id="view-audit" class="view">
    <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:10px;">
        <strong>Actif audité (TreeSHAP exact) :</strong>
        <select id="sel-audit-asset" class="btn"></select>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a id="lnk-exp-xlsx" class="btn btn-pri" href="#">1. Exporter Classeur Excel (.xlsx formules live)</a>
        <a id="lnk-exp-html" class="btn" href="#">2. Exporter Rapport HTML Autonome (collègue)</a>
        <a class="btn" href="/api/export/template">3. Template Bloomberg Forward V5 (.xlsx)</a>
      </div>
    </div>
    <div id="shap-card" class="card"></div>
    <div id="health-card" class="card"></div>
  </section>
</main>

<script>
const S = { summary: null, day: null, idx: 0, assetId: 'SPX', tab: 'cockpit' };
const fmtPct = (v, d=1, s=false) => (v==null||!isFinite(v)) ? '—' : ((s&&v>0?'+':'') + v.toFixed(d).replace('.',',') + ' %');
const fmtDate = (iso) => iso && iso.length>=10 ? `${iso.slice(8,10)}/${iso.slice(5,7)}/${iso.slice(0,4)}` : '—';
function showMsg(txt, ok=true){ const el=document.getElementById('msg-banner'); el.textContent=txt; el.className='banner show '+(ok?'ok':'err'); }

async function loadSummary(){
  const r = await fetch('/api/summary');
  S.summary = await r.json();
  S.idx = S.summary.last_valid_idx;
  document.getElementById('src-lbl').textContent = S.summary.source_name;
  document.getElementById('hdr-meta').textContent = `${S.summary.dates.length} séances · ${fmtDate(S.summary.dates[0])} → ${fmtDate(S.summary.dates[S.summary.last_valid_idx])} · ${S.summary.runtime_ms} ms`;
  const sld = document.getElementById('sld-idx');
  sld.min = S.summary.backtest_start_idx; sld.max = S.summary.last_valid_idx; sld.value = S.idx;
  const selA = document.getElementById('sel-audit-asset');
  selA.innerHTML = S.summary.assets_list.map(a => `<option value="${a.id}" ${a.id===S.assetId?'selected':''}>[${a.region}] ${a.name} (${a.ticker})</option>`).join('');
  document.getElementById('nlp-backend-lbl').textContent = 'Moteur NLP : ' + S.summary.nlp_info.active_backend;
  renderStaticBacktest();
  await loadDay(S.idx);
}

async function loadDay(idx){
  S.idx = Math.max(S.summary.backtest_start_idx, Math.min(S.summary.last_valid_idx, idx));
  document.getElementById('sld-idx').value = S.idx;
  const r = await fetch(`/api/day?idx=${S.idx}&asset_id=${encodeURIComponent(S.assetId)}&corr_win=60`);
  S.day = await r.json();
  document.getElementById('lbl-date').textContent = fmtDate(S.day.date);
  document.getElementById('lnk-exp-xlsx').href = `/api/export/excel?idx=${S.idx}&asset_id=${encodeURIComponent(S.assetId)}`;
  document.getElementById('lnk-exp-html').href = `/api/export/html?idx=${S.idx}&asset_id=${encodeURIComponent(S.assetId)}`;
  renderDayViews();
}

function badgeHtml(st){
  const map = { PRIME_FORWARD_ENTRY:['Entrée Optimale','b-prime'], ASYMMETRIC_ENTRY:['Entrée Favorable','b-fav'], DEFENSIVE_HEDGE:['Prudence','b-caut'], AVOID_HEDGE:['Éviter (0 %)','b-avoid'] };
  const m = map[st] || [st,'b-caut'];
  return `<span class="badge ${m[1]}">${m[0]}</span>`;
}

function renderDayViews(){
  const d = S.day, al = d.allocation, reg = d.regime_day;
  const avoidAll = al.active_count === 0 || al.total_equity <= 1e-6;
  document.getElementById('verdict-card').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px;">
      <div>
        <div class="mono" style="font-size:11px;color:#64748b;">SÉANCE DU ${fmtDate(d.date)} · SIGNAL CONTINU PUR · HORIZON ${S.summary.options.horizon} SÉANCES</div>
        <h2 style="margin:4px 0;font-size:19px;color:${avoidAll?'#991b1b':'#0f172a'};">${avoidAll ? 'ÉVITER LE MARCHÉ — 0,0 % Actions / 100,0 % Cash ou Couverture Futures' : `ALLOCATION FORWARD NCO — ${al.active_count} / 22 secteurs retenus`}</h2>
        <div style="font-size:12.5px;color:#475569;">US : ${fmtPct(al.w_us*100,1)} (Couv. ES : ${fmtPct(al.futures_hedge_us*100,1)}) · Europe : ${fmtPct(al.w_eu*100,1)} (Couv. SX5E : ${fmtPct(al.futures_hedge_eu*100,1)}) · Régime US : <strong>${reg.us_label}</strong> (BOCPD ≤3j : ${fmtPct(reg.us_cp3*100,1)})</div>
      </div>
      <div class="mono" style="text-align:right;background:#f8fafc;border:1px solid #e2e8f0;padding:8px 14px;border-radius:8px;">
        <div style="font-size:22px;font-weight:700;">${al.active_count} / 22</div><div style="font-size:11px;color:#64748b;">secteurs actifs NCO</div>
      </div>
    </div>
    <div class="gauge"><div class="g-us" style="width:${(al.w_us*100).toFixed(1)}%"></div><div class="g-eu" style="width:${(al.w_eu*100).toFixed(1)}%"></div></div>
    <div class="mono" style="display:flex;justify-content:space-between;font-size:11.5px;color:#475569;flex-wrap:wrap;gap:8px;">
      <span>Actions : <strong>${fmtPct(al.total_equity*100,1)}</strong> · Cash / Couverture Futures : <strong>${fmtPct(al.cash_futures*100,1)}</strong></span>
      <span>DR : <strong>${al.dr!=null?al.dr.toFixed(2):'—'}</strong> · N_eff(Risque) : <strong>${al.n_eff_rc!=null?al.n_eff_rc.toFixed(1):'0,0'}</strong> · PC1 : <strong>${fmtPct((al.pc1_absorption||0)*100,1)}</strong></span>
    </div>`;

  document.getElementById('flagship-grid').innerHTML = d.flagships.map(f => `
    <div class="card" style="margin-bottom:0;">
      <div style="display:flex;justify-content:space-between;align-items:center;"><strong>[${f.region}] ${f.name}</strong>${badgeHtml(f.status)}</div>
      <div class="mono" style="font-size:11.5px;color:#64748b;margin:2px 0 8px;">${f.ticker} · ${f.price!=null?f.price.toFixed(2):'—'} · ${f.futures}</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;font-size:12px;" class="mono">
        <div><div class="kpi-l">P10</div><div class="neg">${fmtPct(f.p10*100,2,true)}</div></div>
        <div><div class="kpi-l">P50</div><div class="${f.p50>0?'pos':'neg'}">${fmtPct(f.p50*100,2,true)}</div></div>
        <div><div class="kpi-l">P90</div><div class="pos">${fmtPct(f.p90*100,2,true)}</div></div>
        <div><div class="kpi-l">Expo / Couv</div><div><strong>${fmtPct(f.exposure*100,0)}</strong></div></div>
      </div>
      <div class="mono" style="font-size:11px;color:#475569;margin-top:8px;padding-top:6px;border-top:1px solid #e2e8f0;">P(Choc -σ) : ${fmtPct(f.p_down*100,1)} · Asym. P90/|P10| : ${f.asymmetry.toFixed(2)} · Couv. Futures : ${fmtPct(f.futures_hedge*100,0)}</div>
    </div>`).join('');

  const secs = al.sectors.slice().sort((a,b) => (b.w_nco - a.w_nco) || (b.p50 - a.p50));
  document.getElementById('tb-sectors').innerHTML = secs.map(s => `
    <tr>
      <td><strong>[${s.region}] ${s.name}</strong></td>
      <td class="mono">${s.cluster_id>=0 ? 'C'+(s.cluster_id+1) : 'Évité'}</td>
      <td>${badgeHtml(s.status)}</td>
      <td class="num mono neg">${fmtPct(s.p10*100,2,true)}</td>
      <td class="num mono ${s.p50>0?'pos':'neg'}">${fmtPct(s.p50*100,2,true)}</td>
      <td class="num mono pos">${fmtPct(s.p90*100,2,true)}</td>
      <td class="num mono">${fmtPct(s.p_down*100,1)}</td>
      <td class="num mono">${s.corr_us_it.toFixed(2)}</td>
      <td class="num mono">${fmtPct(s.w_raw_conv*100,1)}</td>
      <td class="num mono"><strong>${fmtPct(s.w_nco*100,1)}</strong></td>
      <td class="num mono ${s.nco_impact>=0?'pos':'neg'}">${fmtPct(s.nco_impact*100,1,true)}</td>
    </tr>`).join('') + `
    <tr style="background:#f8fafc;font-weight:700;"><td colspan="8">Cash / Couverture Futures (ES : ${fmtPct(al.futures_hedge_us*100,1)} · SX5E : ${fmtPct(al.futures_hedge_eu*100,1)})</td><td class="num mono">${fmtPct(al.cash_futures*100,1)}</td><td class="num mono">${fmtPct(al.cash_futures*100,1)}</td><td class="num mono">0,0 %</td></tr>`;

  // Tab 3 RMT
  const rmt = d.rmt;
  document.getElementById('kpis-rmt').innerHTML = `
    <div class="card" style="margin:0;border-top:3px solid #dc2626;"><div class="kpi-l">Borne Marchenko-Pastur λ+</div><div class="kpi-v mono">${rmt.lambda_plus.toFixed(2)}</div><div class="kpi-s mono">${rmt.n_signal_factors} facteurs signal (&gt; λ+)</div></div>
    <div class="card" style="margin:0;border-top:3px solid #1d4ed8;"><div class="kpi-l">Absorption PC1 / Signal</div><div class="kpi-v mono">${fmtPct(rmt.pc1_absorption*100,1)}</div><div class="kpi-s mono">Part signal : ${fmtPct(rmt.signal_variance_share*100,1)}</div></div>
    <div class="card" style="margin:0;border-top:3px solid #059669;"><div class="kpi-l">Diversification NCO</div><div class="kpi-v mono">DR ${al.dr!=null?al.dr.toFixed(2):'—'}</div><div class="kpi-s mono">N_eff(Risque) : ${al.n_eff_rc!=null?al.n_eff_rc.toFixed(1):'0,0'} (${al.clusters.length} clusters)</div></div>
    <div class="card" style="margin:0;border-top:3px solid #d97706;"><div class="kpi-l">Corr. Moy. RMT / COR3M</div><div class="kpi-v mono">${rmt.avg_corr.toFixed(2)}</div><div class="kpi-s mono">COR3M Implicite : ${rmt.cor3m_implied!=null?rmt.cor3m_implied.toFixed(2):'Non chargé (Template V5)'}</div></div>`;
  document.getElementById('rmt-clusters-box').innerHTML = '<strong>Clusters NCO actifs :</strong> ' + (al.clusters.length ? al.clusters.map((cl, i) => `C${i+1} [${cl.map(ix => rmt.labels_fr[ix]).join(', ')}]`).join(' · ') : 'Aucun (100 % Cash / Couverture Futures)');

  // Tab 4 Catalysts
  const cat = d.catalysts;
  document.getElementById('cat-advisory').innerHTML = `
    <h3 style="margin:0 0 8px;">Décomposition Analytique de Variance Implicite d'Événement au ${fmtDate(d.date)}</h3>
    <div style="font-size:13px;line-height:1.6;">
      <div><strong>US (Options VIX9D/VIX/VIX3M) :</strong> ${cat.us_event_vol.advisory_fr}</div>
      <div><strong>Europe (V2X) :</strong> ${cat.eu_event_vol.advisory_fr}</div>
    </div>`;
  document.getElementById('tb-cat').innerHTML = (cat.upcoming_all.length ? cat.upcoming_all : [{date:'—',days_ahead:'—',name:'Aucun catalyseur majeur sous 10j',region:'—',category:'—'}]).map(c =>
    `<tr><td class="mono">${fmtDate(c.date)}</td><td class="mono">J+${c.days_ahead}</td><td><strong>${c.name}</strong></td><td>${c.region}</td><td>${c.category}</td></tr>`
  ).join('');

  // Tab 5 Audit SHAP & Data Health
  const au = d.audit;
  const fSorted = au.features.slice().sort((a,b) => Math.abs(b.shap_p50_bps) - Math.abs(a.shap_p50_bps));
  document.getElementById('shap-card').innerHTML = `
    <h3 style="margin:0 0 6px;">Cascade TreeSHAP Exacte — ${au.asset_name} (${au.ticker}) au ${fmtDate(au.date)}</h3>
    <div class="mono" style="font-size:12px;color:#475569;margin-bottom:10px;">
      Base E[P50] = ${(au.base_p50*10000).toFixed(2)} bps · Prédiction P50 = ${(au.pred_p50_raw*10000).toFixed(2)} bps · <strong>Écart réconciliation = ${au.sum_check_diff.toExponential(2)}</strong> · Embargo ${au.train_count} obs. (fit ${au.fit_date||'—'})
    </div>
    <table><thead><tr><th>Pilier Forward</th><th>Facteur 100 % Forward</th><th class="num">Score z</th><th class="num">SHAP P50 (bps)</th><th class="num">SHAP P10 (bps)</th><th class="num">SHAP Choc (logit)</th></tr></thead><tbody>
      ${fSorted.map(f => `<tr><td>${f.pillar}</td><td><strong>${f.label_fr}</strong></td><td class="num mono">${f.z!=null?f.z.toFixed(2):'—'}</td><td class="num mono ${f.shap_p50_bps>=0?'pos':'neg'}">${f.shap_p50_bps>=0?'+':''}${f.shap_p50_bps.toFixed(2)} bps</td><td class="num mono">${f.shap_p10_bps>=0?'+':''}${f.shap_p10_bps.toFixed(2)} bps</td><td class="num mono">${f.shap_tb_logit>=0?'+':''}${f.shap_tb_logit.toFixed(4)}</td></tr>`).join('')}
    </tbody></table>`;

  const dm = S.summary.data_meta;
  document.getElementById('health-card').innerHTML = `
    <h3 style="margin:0 0 8px;">Couverture des Piliers Forward (Double Alimentation Bloomberg V5 / Flux Gratuits)</h3>
    <div class="mono" style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;font-size:12px;">
      <div style="background:#f8fafc;padding:10px;border-radius:6px;border:1px solid #e2e8f0;">Actifs Prix : <strong>${dm.n_prices} / 25</strong></div>
      <div style="background:#f8fafc;padding:10px;border-radius:6px;border:1px solid #e2e8f0;">Macro Forward : <strong>${dm.n_macro} / ${dm.n_macro_total}</strong></div>
      <div style="background:#f8fafc;padding:10px;border-radius:6px;border:1px solid #e2e8f0;">BEST_EPS / BEST_PE : <strong>${dm.n_best_eps} / ${dm.n_best_pe}</strong></div>
      <div style="background:#f8fafc;padding:10px;border-radius:6px;border:1px solid #e2e8f0;">COR3M / VVIX / TIPS : <strong>${dm.has_cor3m?'Oui':'Non'} / ${dm.has_vvix?'Oui':'Non'} / ${dm.has_tips?'Oui':'Non'}</strong></div>
    </div>`;

  drawActiveCanvases();
}

function renderStaticBacktest(){
  const pbt = S.summary.portfolio_backtest, val = S.summary.validation;
  const cal = val.spx_calibration || {};
  document.getElementById('kpis-bt').innerHTML = `
    <div class="card" style="margin:0;border-top:3px solid #059669;"><div class="kpi-l">V5 NCO RMT (0 % / +Rf)</div><div class="kpi-v mono">${fmtPct(pbt.stats_nco.total_return_pct,1,true)}</div><div class="kpi-s mono">+Rf : ${fmtPct(pbt.stats_nco_rf.total_return_pct,1,true)} · 50/50 : ${fmtPct(pbt.stats_bench5050.total_return_pct,1,true)}</div></div>
    <div class="card" style="margin:0;border-top:3px solid #1d4ed8;"><div class="kpi-l">Sharpe &amp; MaxDD</div><div class="kpi-v mono">${pbt.stats_nco.sharpe.toFixed(2)}</div><div class="kpi-s mono">MaxDD ${fmtPct(pbt.stats_nco.max_drawdown_pct,1)} · Vol ${fmtPct(pbt.stats_nco.ann_vol_pct,1)} · Turn ${pbt.stats_nco.annual_turnover}x/an</div></div>
    <div class="card" style="margin:0;border-top:3px solid #0f766e;"><div class="kpi-l">Deflated Sharpe (DSR) &amp; PBO</div><div class="kpi-v mono">DSR ${fmtPct(val.portfolio_dsr.dsr_prob*100,1)}</div><div class="kpi-s mono">PBO (CSCV 70 comb.) : <strong>${fmtPct(val.pbo_cscv.pbo*100,1)}</strong></div></div>
    <div class="card" style="margin:0;border-top:3px solid #d97706;"><div class="kpi-l">Calibration Conformal [P10, P90]</div><div class="kpi-v mono">${cal.conformal_coverage_pct!=null?cal.conformal_coverage_pct.toFixed(1)+' %':'—'}</div><div class="kpi-s mono">Cible : 80,0 % · Queue gauche : ${cal.left_tail_exceedance_pct||'—'} % · Brier : ${cal.brier_score||'—'}</div></div>`;

  document.getElementById('tb-yearly').innerHTML = pbt.yearly_returns.map(y => `
    <tr><td class="mono"><strong>${y.year}</strong></td><td class="num mono">${fmtPct(y.bench5050,1,true)}</td><td class="num mono">${fmtPct(y.ew22,1,true)}</td><td class="num mono"><strong>${fmtPct(y.nco,1,true)}</strong></td><td class="num mono">${fmtPct(y.nco_rf,1,true)}</td><td class="num mono">${fmtPct(y.raw,1,true)}</td></tr>`
  ).join('');
}

function drawLineCanvas(id, dates, series){
  const cv = document.getElementById(id); if(!cv || !dates.length) return;
  const baseH = Number(cv.dataset.baseH || cv.getAttribute('height') || 270);
  cv.dataset.baseH = String(baseH);
  const w = Math.max(320, cv.parentElement.clientWidth - 36), h = baseH;
  cv.width = w * 2; cv.height = h * 2; cv.style.width = w+'px'; cv.style.height = h+'px';
  const ctx = cv.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); ctx.clearRect(0,0,w,h);
  const all = series.flatMap(s => s.vals); const lo = Math.min(...all), hi = Math.max(...all, lo+1);
  const pL=10, pR=48, pT=24, pB=20, pw=w-pL-pR, ph=h-pT-pB, n=dates.length;
  const xOf = i => pL + (i/Math.max(1,n-1))*pw, yOf = v => pT + ph - ((v-lo)/(hi-lo))*ph;
  ctx.strokeStyle='#e2e8f0'; ctx.font='10px monospace'; ctx.fillStyle='#64748b';
  for(let k=0;k<=4;k++){ const v=lo+(k/4)*(hi-lo), y=yOf(v); ctx.beginPath(); ctx.moveTo(pL,y); ctx.lineTo(pL+pw,y); ctx.stroke(); ctx.fillText(v.toFixed(0), pL+pw+5, y+3); }
  let lx=pL;
  for(const s of series){
    ctx.strokeStyle=s.color; ctx.lineWidth=s.w||1.8; ctx.beginPath();
    s.vals.forEach((v,i)=> i===0?ctx.moveTo(xOf(i),yOf(v)):ctx.lineTo(xOf(i),yOf(v))); ctx.stroke();
    ctx.fillStyle=s.color; ctx.fillRect(lx,7,10,3); ctx.fillStyle='#334155'; ctx.font='10.5px sans-serif'; ctx.fillText(s.label, lx+14, 12); lx += ctx.measureText(s.label).width + 24;
  }
}

function drawRmtVisuals(){
  if(!S.day) return;
  const rmt = S.day.rmt;
  // Matrix
  const cv = document.getElementById('cv-mat');
  if(cv && cv.parentElement.clientWidth > 0){
    const baseH = Number(cv.dataset.baseH || cv.getAttribute('height') || 490);
    cv.dataset.baseH = String(baseH);
    const w = Math.max(360, cv.parentElement.clientWidth - 36), h = baseH;
    cv.width = w*2; cv.height = h*2; cv.style.width=w+'px'; cv.style.height=h+'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); ctx.clearRect(0,0,w,h);
    const n = rmt.sector_ids.length;
    const ord = Array.from({length:n},(_,i)=>i).sort((a,b)=>rmt.corr_to_us_it[b]-rmt.corr_to_us_it[a]);
    const lb=94, top=84, sz=Math.min(w-lb-10, h-top-10), cell=sz/n;
    ctx.font='8.5px monospace';
    for(let r=0;r<n;r++){
      const oi=ord[r], y=top+r*cell;
      ctx.fillStyle='#334155'; ctx.textAlign='right'; ctx.fillText(rmt.labels_fr[oi], lb-5, y+cell*0.72);
      ctx.save(); ctx.translate(lb+r*cell+cell*0.6, top-5); ctx.rotate(-Math.PI/3); ctx.textAlign='left'; ctx.fillText(rmt.labels_fr[oi],0,0); ctx.restore();
      for(let c=0;c<n;c++){
        const v = rmt.corr_rmt[oi][ord[c]], x=lb+c*cell;
        ctx.fillStyle = v>=0 ? `rgb(${Math.round(255-v*70)},${Math.round(255-v*227)},${Math.round(255-v*227)})` : `rgb(${Math.round(255+v*240)},${Math.round(255+v*137)},${Math.round(255+v*145)})`;
        ctx.fillRect(x,y,cell-0.5,cell-0.5);
      }
    }
  }
  // Spectrum
  const sp = document.getElementById('cv-rmt-spec');
  if(sp && sp.parentElement.clientWidth > 0){
    const baseH = Number(sp.dataset.baseH || sp.getAttribute('height') || 230);
    sp.dataset.baseH = String(baseH);
    const w = Math.max(320, sp.parentElement.clientWidth - 36), h = baseH;
    sp.width=w*2; sp.height=h*2; sp.style.width=w+'px'; sp.style.height=h+'px';
    const ctx = sp.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); ctx.clearRect(0,0,w,h);
    const ev = rmt.eigenvalues_raw, lp = rmt.lambda_plus, vmax = Math.max(...ev, lp*1.2, 1);
    const pL=24, pR=12, pT=18, pB=20, pw=w-pL-pR, ph=h-pT-pB, bw=pw/ev.length;
    ev.forEach((v,k)=>{
      const bh = (v/vmax)*ph;
      ctx.fillStyle = k===0 ? '#dc2626' : (v>lp ? '#1d4ed8' : '#94a3b8');
      ctx.fillRect(pL+k*bw+1.5, pT+ph-bh, Math.max(3,bw-3), bh);
    });
    const ylp = pT+ph-(lp/vmax)*ph;
    ctx.strokeStyle='#0f766e'; ctx.setLineDash([4,3]); ctx.beginPath(); ctx.moveTo(pL,ylp); ctx.lineTo(pL+pw,ylp); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle='#0f766e'; ctx.font='10.5px monospace'; ctx.textAlign='right'; ctx.fillText(`λ+ = ${lp.toFixed(2)} (${rmt.n_signal_factors} signal)`, pL+pw, Math.max(12, ylp-4));
  }
}

function drawActiveCanvases(){
  if(S.tab==='regimes' && S.summary){
    const pbt=S.summary.portfolio_backtest, rg=S.summary.regimes_bt;
    drawLineCanvas('cv-eq', pbt.dates, [{label:'NCO +Rf',vals:pbt.nco_curve_rf,color:'#0f766e'},{label:'NCO 0%',vals:pbt.nco_curve,color:'#059669'},{label:'50/50',vals:pbt.bench5050_curve,color:'#64748b'}]);
    drawLineCanvas('cv-reg', rg.dates, [{label:'BOCPD US ≤3j %',vals:rg.us_cp3.map(v=>v*100),color:'#dc2626'},{label:'HMM US Rupture %',vals:rg.us_hmm2.map(v=>v*100),color:'#d97706'},{label:'HMM EU Rupture %',vals:rg.eu_hmm2.map(v=>v*100),color:'#1d4ed8'}]);
  }
  if(S.tab==='rmt') drawRmtVisuals();
}

document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => {
  S.tab = b.dataset.tab;
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x===b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id==='view-'+S.tab));
  drawActiveCanvases();
}));
document.getElementById('btn-prev').addEventListener('click', () => loadDay(S.idx - 1));
document.getElementById('btn-next').addEventListener('click', () => loadDay(S.idx + 1));
document.getElementById('sld-idx').addEventListener('input', e => loadDay(Number(e.target.value)));
document.getElementById('sel-audit-asset').addEventListener('change', e => { S.assetId = e.target.value; loadDay(S.idx); });
document.querySelectorAll('[data-shock]').forEach(c => c.addEventListener('click', () => {
  const ds = c.dataset.shock;
  if(ds==='__LATEST__'){ loadDay(S.summary.last_valid_idx); return; }
  const i = S.summary.dates.findIndex(d => d >= ds);
  loadDay(i >= 0 ? i : S.summary.last_valid_idx);
}));
async function applyConfig(){
  const fd = new FormData();
  fd.append('horizon', document.getElementById('sel-h').value);
  fd.append('tx_cost_bps', document.getElementById('sel-cost').value);
  fd.append('apply_nlp_tilt', document.getElementById('chk-nlp-tilt').checked ? 'true' : 'false');
  await fetch('/api/config', {method:'POST', body:fd});
  await loadSummary();
}
document.getElementById('sel-h').addEventListener('change', applyConfig);
document.getElementById('sel-cost').addEventListener('change', applyConfig);
document.getElementById('chk-nlp-tilt').addEventListener('change', applyConfig);
document.getElementById('btn-src-real').addEventListener('click', async () => { await fetch('/api/source/snapshot',{method:'POST'}); await loadSummary(); showMsg('Snapshot Bloomberg réel (2021–2026) chargé.'); });
document.getElementById('btn-src-demo').addEventListener('click', async () => { await fetch('/api/source/demo',{method:'POST'}); await loadSummary(); showMsg('Jeu Démo Forward V5 complet (19 macro + BEST_EPS/PE + COR3M) chargé.'); });
document.getElementById('btn-src-feeds').addEventListener('click', async () => { const r = await (await fetch('/api/source/free_feeds',{method:'POST'})).json(); showMsg(r.feed_status.message_fr, !r.feed_status.offline); if(!r.feed_status.offline) await loadSummary(); });
document.getElementById('btn-upload-mkt').addEventListener('click', () => document.getElementById('inp-mkt').click());
document.getElementById('inp-mkt').addEventListener('change', async e => {
  if(!e.target.files[0]) return;
  const fd = new FormData(); fd.append('file', e.target.files[0]);
  const r = await fetch('/api/upload-market', {method:'POST', body:fd});
  const j = await r.json();
  if(!r.ok){ showMsg(j.detail || 'Erreur import', false); return; }
  await loadSummary(); showMsg(`Import réussi : ${j.source_name}`);
});
function renderNlpOut(n){
  if(!n) return;
  document.getElementById('nlp-out').innerHTML = `
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;">
      <div><strong>Score IA Texte :</strong> <span class="mono ${n.sentiment_score>=0?'pos':'neg'}">${n.sentiment_score>=0?'+':''}${n.sentiment_score.toFixed(2)}</span> — ${n.direction_fr} (confiance ${(n.confidence*100).toFixed(0)} %)</div>
      <div class="mono" style="font-size:11.5px;margin-top:6px;">Thèmes : ${Object.entries(n.theme_scores||{}).map(([k,v])=>`${k}: ${v>=0?'+':''}${v.toFixed(2)}`).join(' · ')}</div>
    </div>`;
}
document.getElementById('btn-run-nlp').addEventListener('click', async () => {
  const fd = new FormData();
  fd.append('text', document.getElementById('txt-nlp').value);
  const f = document.getElementById('inp-pdf').files[0]; if(f) fd.append('file', f);
  const j = await (await fetch('/api/nlp/analyze', {method:'POST', body:fd})).json();
  renderNlpOut(j.nlp); showMsg('Analyse IA Texte terminée.');
});
document.getElementById('btn-run-rss').addEventListener('click', async () => {
  const j = await (await fetch('/api/nlp/rss', {method:'POST'})).json();
  showMsg(j.message_fr, !j.offline);
  if(j.analysis) renderNlpOut(j.analysis);
});
loadSummary();
</script>
</body>
</html>
"""
