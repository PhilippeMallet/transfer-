"""Cockpit Institutionnel Interactif — Forward AI Quant V5 (Streamlit + Plotly).

Lancement :
    pip install -r forward_ai_quant/requirements.txt
    streamlit run forward_ai_quant/ui/streamlit_app.py
"""

from __future__ import annotations

import sys
from pathlib import Path

# Assure l'import du package depuis n'importe quel répertoire de lancement
_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

import plotly.graph_objects as go  # type: ignore
import streamlit as st  # type: ignore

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

st.set_page_config(
    page_title="Forward AI Quant V5 — Cockpit Institutionnel US & Europe",
    layout="wide",
    initial_sidebar_state="expanded",
)


@st.cache_resource(show_spinner="Calcul du moteur Walk-Forward V5 (BOCPD/HMM + Conformal GBDT + RMT/NCO)...")
def _cached_pipeline(source_key: str, horizon: int, cost_bps: float, nlp_tilt: float, raw_bytes: bytes | None, raw_name: str | None):
    if source_key == "upload" and raw_bytes is not None:
        ds = load_file(raw_bytes, raw_name or "import.csv")
    elif source_key == "demo":
        ds = generate_forward_demo_dataset()
    else:
        ds = load_bbg_snapshot()
    return ds, run_forward_quant_pipeline(ds, horizon=horizon, tx_cost_bps=cost_bps, nlp_tilt=nlp_tilt)


def main() -> None:
    st.title("Forward AI Quant V5 — Timing CT 100 % Forward, Régimes Bayésiens & Anti-Cluster IA")
    st.caption(
        "BOCPD + HMM Causal · Conformal Quantile GBDT (P10/P50/P90) + Triple-Barrier · "
        "Random Matrix Theory (Marchenko-Pastur) + NCO · Audit DSR / PBO · FinBERT Local"
    )

    with st.sidebar:
        st.header("Source & Paramètres Globaux")
        src_mode = st.radio(
            "Jeu de données",
            ["Bloomberg Réel (2021–2026)", "Démo Forward V5 Complète (BEST_EPS + COR3M)", "Importer Bloomberg (.xlsx / .csv)"],
            index=0,
        )
        uploaded = None
        if src_mode.startswith("Importer"):
            uploaded = st.file_uploader("Glissez-déposez un export Bloomberg (.xlsx ou .csv)", type=["xlsx", "csv"])

        horizon = st.radio("Horizon CT (séances)", [5, 10], horizontal=True)
        cost_bps = st.select_slider("Frais de transaction (bps)", options=[0, 5, 10, 15], value=5)

        if st.button("Actualiser Flux Gratuits (FRED + CBOE)", use_container_width=True):
            base_ds = generate_forward_demo_dataset() if "Démo" in src_mode else load_bbg_snapshot()
            _, feed_st = enrich_dataset_with_free_feeds(base_ds)
            if feed_st["offline"]:
                st.warning(feed_st["message_fr"])
            else:
                st.success(feed_st["message_fr"])

        st.divider()
        st.subheader("Template Bloomberg Forward V5")
        if not TEMPLATE_PATH.exists():
            generate_bloomberg_forward_v5()
        st.download_button(
            "Télécharger bloomberg_forward_v5.xlsx",
            data=TEMPLATE_PATH.read_bytes(),
            file_name="bloomberg_forward_v5.xlsx",
            mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            use_container_width=True,
        )

    nlp_tilt = float(st.session_state.get("nlp_tilt", 0.0))
    nlp_res = st.session_state.get("nlp_result")

    source_key = "upload" if uploaded is not None else ("demo" if "Démo" in src_mode else "real")
    _, res = _cached_pipeline(
        source_key,
        int(horizon),
        float(cost_bps),
        nlp_tilt if st.session_state.get("apply_nlp_tilt", False) else 0.0,
        uploaded.getvalue() if uploaded is not None else None,
        uploaded.name if uploaded is not None else None,
    )

    # Global Date Replay
    st_idx = res["backtest_start_idx"]
    end_idx = res["last_valid_idx"]
    bt_dates = res["dates"][st_idx : end_idx + 1]
    sel_date = st.select_slider("Séance analysée (Date Replay global 2022–2026)", options=bt_dates, value=bt_dates[-1])
    idx = res["dates"].index(sel_date)

    alloc = res["portfolio"]["get_allocation_at"](idx)
    rmt = res["portfolio"]["get_rmt_snapshot"](idx, win=60)
    cat = res["get_catalysts_at"](idx)
    val = res["validation"]
    p_bt = res["portfolio"]["backtest"]
    reg_us = res["regimes"]["US"]
    reg_eu = res["regimes"]["EU"]

    tab1, tab2, tab3, tab4, tab5 = st.tabs([
        "1. Cockpit Forward & Distribution CT",
        "2. Régimes Bayésiens & Backtest DSR/PBO",
        "3. Anti-Cluster IA (RMT & NCO)",
        "4. Catalyseurs & IA Texte (FinBERT/PDF)",
        "5. Audit TreeSHAP & Exports",
    ])

    # ---- TAB 1 ----
    with tab1:
        c1, c2, c3, c4 = st.columns(4)
        c1.metric("Exposition Actions NCO (Jour)", f"{alloc['total_equity']*100:.1f} %", f"{alloc['active_count']} / 22 secteurs")
        c2.metric("Cash / Couverture Futures", f"{alloc['cash_futures']*100:.1f} %", f"ES {alloc['futures_hedge_us']*100:.0f}% · SX5E {alloc['futures_hedge_eu']*100:.0f}%")
        c3.metric("Zone US / Europe", f"US {alloc['w_us']*100:.1f} %", f"Europe {alloc['w_eu']*100:.1f} %")
        c4.metric("Diversification NCO", f"DR {alloc['dr'] or '—'}", f"N_eff(Risque) : {alloc['n_eff_rc'] or 0:.1f}")

        # Cône de distribution Conformal P10/P50/P90 sur les 3 indices phares
        fig_dist = go.Figure()
        flag_ids = [aid for aid in ("SPX", "SX5P", "SXXP") if aid in res["assets"]]
        for aid in flag_ids:
            a = res["assets"][aid]
            fig_dist.add_trace(go.Box(
                name=f"{a['name']} (Expo {a['exposure'][idx]*100:.0f}%)",
                q1=[a["p10"][idx] * 100],
                median=[a["p50"][idx] * 100],
                q3=[a["p90"][idx] * 100],
                lowerfence=[a["p10"][idx] * 100],
                upperfence=[a["p90"][idx] * 100],
                boxmean=False,
            ))
        fig_dist.add_hline(y=0, line_dash="dash", line_color="#64748b")
        fig_dist.update_layout(
            title=f"Distribution Calibrée Conformal [P10 / P50 / P90] à +{horizon} séances au {sel_date}",
            yaxis_title="Rendement attendu (%)",
            height=300,
            margin=dict(t=40, b=20, l=40, r=20),
        )
        st.plotly_chart(fig_dist, use_container_width=True)

        st.subheader("Allocation Dynamique 0–22 Secteurs GICS (Anti-Cluster IA par NCO)")
        rows_disp = []
        for s in sorted(alloc["sectors"], key=lambda x: (-x["w_nco"], -x["p50"])):
            rows_disp.append({
                "Secteur": f"[{s['region']}] {s['name']}",
                "Cluster NCO": f"C{s['cluster_id'] + 1}" if s["cluster_id"] >= 0 else "Évité",
                "Statut": DECISION_META_FR.get(s["status"], {}).get("short", s["status"]),
                "P10 (%)": round(s["p10"] * 100, 2),
                "P50 (%)": round(s["p50"] * 100, 2),
                "P90 (%)": round(s["p90"] * 100, 2),
                "P(Choc) %": round(s["p_down"] * 100, 1),
                "Corr. US Tech": round(s["corr_us_it"], 2),
                "Poids Brut %": round(s["w_raw_conv"] * 100, 1),
                "Poids NCO %": round(s["w_nco"] * 100, 1),
                "Impact NCO %": round(s["nco_impact"] * 100, 1),
            })
        st.dataframe(rows_disp, use_container_width=True, hide_index=True)

    # ---- TAB 2 ----
    with tab2:
        k1, k2, k3, k4 = st.columns(4)
        k1.metric("Deflated Sharpe (DSR)", f"{val['portfolio_dsr']['dsr_prob']*100:.1f} %", f"Sharpe NCO : {p_bt['stats_nco']['sharpe']:.2f}")
        k2.metric("Prob. Overfitting (PBO)", f"{val['pbo_cscv']['pbo']*100:.1f} %", f"CSCV {val['pbo_cscv']['n_combos']} combinaisons")
        spx_cal = val["spx_calibration"] or {}
        k3.metric("Couverture Conformal [P10,P90]", f"{spx_cal.get('conformal_coverage_pct', 0):.1f} %", "Cible théorique : 80,0 %")
        k4.metric("Perf. Nette NCO / MaxDD", f"{p_bt['stats_nco']['total_return_pct']:+.1f} %", f"MaxDD {p_bt['stats_nco']['max_drawdown_pct']:.1f} % (+Rf {p_bt['stats_nco_rf']['total_return_pct']:+.1f}%)")

        fig_eq = go.Figure()
        fig_eq.add_trace(go.Scatter(x=p_bt["dates"], y=p_bt["nco_curve_rf"], name="V5 NCO RMT (+Taux Rf)", line=dict(color="#0f766e", width=2.2)))
        fig_eq.add_trace(go.Scatter(x=p_bt["dates"], y=p_bt["nco_curve"], name="V5 NCO RMT (0 % Cash)", line=dict(color="#059669", width=2.0)))
        fig_eq.add_trace(go.Scatter(x=p_bt["dates"], y=p_bt["raw_curve"], name="V5 Sans NCO (0 %)", line=dict(color="#1d4ed8", width=1.4, dash="dot")))
        fig_eq.add_trace(go.Scatter(x=p_bt["dates"], y=p_bt["bench5050_curve"], name="Référence 50/50 US-EU", line=dict(color="#64748b", width=1.5)))
        fig_eq.update_layout(title="Courbes Walk-Forward Hors-Échantillon (Base 100, nettes de frais)", height=340, margin=dict(t=40, b=20))
        st.plotly_chart(fig_eq, use_container_width=True)

        fig_reg = go.Figure()
        fig_reg.add_trace(go.Scatter(x=bt_dates, y=[v * 100 for v in reg_us["cp_prob_3d"][st_idx : end_idx + 1]], name="BOCPD Rupture US (≤3j) %", line=dict(color="#dc2626")))
        fig_reg.add_trace(go.Scatter(x=bt_dates, y=[v * 100 for v in reg_us["hmm_p2"][st_idx : end_idx + 1]], name="HMM US Rupture Systémique %", line=dict(color="#d97706", dash="dot")))
        fig_reg.add_trace(go.Scatter(x=bt_dates, y=[v * 100 for v in reg_eu["hmm_p2"][st_idx : end_idx + 1]], name="HMM EU Rupture Systémique %", line=dict(color="#1d4ed8", dash="dash")))
        fig_reg.update_layout(title="Détection de Rupture Temps Réel (BOCPD + HMM Causal)", yaxis_title="Probabilité (%)", height=270, margin=dict(t=40, b=20))
        st.plotly_chart(fig_reg, use_container_width=True)

    # ---- TAB 3 ----
    with tab3:
        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Borne Marchenko-Pastur λ+", f"{rmt['lambda_plus']:.2f}", f"{rmt['n_signal_factors']} facteurs signal (> λ+)")
        m2.metric("Absorption Facteur 1 (PC1)", f"{rmt['pc1_absorption']*100:.1f} %", f"Variance Signal : {rmt['signal_variance_share']*100:.1f} %")
        m3.metric("Corrélation Moy. RMT", f"{rmt['avg_corr']:.2f}", f"COR3M Implicite : {rmt['cor3m_implied'] if rmt['cor3m_implied'] is not None else '—'}")
        m4.metric("Ratio Diversification NCO", f"{alloc['dr'] or '—'}", f"{len(alloc['clusters'])} clusters actifs")

        col_a, col_b = st.columns([1.2, 1.0])
        with col_a:
            order = sorted(range(len(rmt["sector_ids"])), key=lambda i: rmt["corr_to_us_it"][i], reverse=True)
            lbls = [rmt["labels_fr"][i] for i in order]
            z_mat = [[rmt["corr_rmt"][i][j] for j in order] for i in order]
            fig_hm = go.Figure(data=go.Heatmap(z=z_mat, x=lbls, y=lbls, zmin=-1, zmax=1, colorscale="RdBu_r"))
            fig_hm.update_layout(title="Matrice 22×22 Débruitée RMT (Tri Cluster IA)", height=520, margin=dict(t=40, b=40))
            st.plotly_chart(fig_hm, use_container_width=True)
        with col_b:
            fig_ev = go.Figure()
            x_modes = [f"λ{k+1}" for k in range(len(rmt["eigenvalues_raw"]))]
            fig_ev.add_trace(go.Bar(x=x_modes, y=rmt["eigenvalues_raw"], name="λ Brute", marker_color=["#dc2626" if v > rmt["lambda_plus"] else "#94a3b8" for v in rmt["eigenvalues_raw"]]))
            fig_ev.add_hline(y=rmt["lambda_plus"], line_dash="dash", line_color="#0f766e", annotation_text=f"λ+ = {rmt['lambda_plus']:.2f}")
            fig_ev.update_layout(title="Spectre Valeurs Propres vs Marchenko-Pastur", height=250, margin=dict(t=40, b=20))
            st.plotly_chart(fig_ev, use_container_width=True)

            act_s = sorted([s for s in alloc["sectors"] if s["w_nco"] > 0 or s["w_raw_conv"] > 0], key=lambda x: x["w_nco"])[-10:]
            fig_nco = go.Figure()
            fig_nco.add_trace(go.Bar(y=[s["short"] for s in act_s], x=[s["w_raw_conv"]*100 for s in act_s], name="Brut", orientation="h", marker_color="#cbd5e1"))
            fig_nco.add_trace(go.Bar(y=[s["short"] for s in act_s], x=[s["w_nco"]*100 for s in act_s], name="NCO RMT", orientation="h", marker_color="#1d4ed8"))
            fig_nco.update_layout(title="Avant / Après Anti-Cluster IA (NCO)", barmode="group", height=250, margin=dict(t=40, b=20))
            st.plotly_chart(fig_nco, use_container_width=True)

    # ---- TAB 4 ----
    with tab4:
        st.info(f"**US Options & Catalyseurs** : {cat['us_event_vol']['advisory_fr']}\n\n**Europe** : {cat['eu_event_vol']['advisory_fr']}")
        if cat["upcoming_all"]:
            st.dataframe(cat["upcoming_all"], use_container_width=True, hide_index=True)

        st.subheader("Analyse IA Texte (FinBERT Local / PDF / Notes Brokers / Flux RSS Fed-BCE)")
        st.caption(f"Moteur NLP actif : {get_nlp_backend_info()['active_backend']}")
        pdf_file = st.file_uploader("Déposez une note de recherche / communiqué FOMC-BCE (.pdf ou .txt)", type=["pdf", "txt"])
        pasted = st.text_area("Ou collez directement un texte financier / transcript NVDA-ASML / dépêche :", height=120)
        b_col1, b_col2 = st.columns(2)
        if b_col1.button("Analyser le texte / PDF", type="primary"):
            raw_txt = pasted
            if pdf_file is not None:
                raw_txt = extract_text_from_pdf_bytes(pdf_file.getvalue()) if pdf_file.name.lower().endswith(".pdf") else pdf_file.getvalue().decode("utf-8", errors="replace")
            nlp_out = analyze_financial_text(raw_txt)
            st.session_state["nlp_result"] = nlp_out
            st.session_state["nlp_tilt"] = nlp_out["sentiment_score"]
            nlp_res = nlp_out
        if b_col2.button("Récupérer & Analyser Flux RSS Fed / BCE / Marchés"):
            rss = fetch_public_macro_rss()
            if rss["offline"]:
                st.warning(rss["message_fr"])
            else:
                st.success(rss["message_fr"])
                st.session_state["nlp_result"] = rss["analysis"]
                st.session_state["nlp_tilt"] = rss["analysis"]["sentiment_score"]
                nlp_res = rss["analysis"]

        if nlp_res:
            st.checkbox("Injecter le tilt IA Texte dans le calcul d'exposition CVaR-Kelly", key="apply_nlp_tilt")
            st.write(f"**Verdict IA Texte** : `{nlp_res['sentiment_score']:+.2f}` — {nlp_res['direction_fr']} (confiance {nlp_res['confidence']*100:.0f} %)")
            st.json(nlp_res["theme_scores"])

    # ---- TAB 5 ----
    with tab5:
        aud_asset = st.selectbox("Actif audité (Cascade TreeSHAP exacte)", list(res["assets"].keys()), index=0)
        audit = res["assets"][aud_asset]["get_audit_at"](idx)
        st.write(
            f"**Réconciliation TreeSHAP exacte** : Base `{audit['base_p50']*10000:+.2f} bps` + Σ SHAP = "
            f"`{audit['pred_p50_raw']*10000:+.2f} bps` · **Écart = `{audit['sum_check_diff']:.2e}`** "
            f"(Ré-entraînement causal au {audit['fit_date']}, {audit['train_count']} obs. sous embargo `t − {horizon}`)"
        )
        feats_sorted = sorted(audit["features"], key=lambda x: abs(x["shap_p50_bps"]), reverse=True)
        fig_sh = go.Figure(go.Bar(
            y=[f["label_fr"] for f in feats_sorted][::-1],
            x=[f["shap_p50_bps"] for f in feats_sorted][::-1],
            orientation="h",
            marker_color=["#059669" if f["shap_p50_bps"] >= 0 else "#dc2626" for f in feats_sorted][::-1],
        ))
        fig_sh.update_layout(title=f"Cascade TreeSHAP (bps sur P50) — {audit['asset_name']} au {sel_date}", height=340, margin=dict(t=40, b=20))
        st.plotly_chart(fig_sh, use_container_width=True)

        ex1, ex2 = st.columns(2)
        x_name, x_bytes = build_audit_excel_bytes(res, date_idx=idx, asset_id=aud_asset, nlp_result=nlp_res)
        h_name, h_str = build_standalone_html_report(res, date_idx=idx, asset_id=aud_asset, nlp_result=nlp_res)
        ex1.download_button(
            "Exporter Classeur Excel Audit (.xlsx à formules live)",
            data=x_bytes,
            file_name=x_name,
            mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            type="primary",
            use_container_width=True,
        )
        ex2.download_button(
            "Exporter Rapport HTML Autonome (1 fichier partageable collègue)",
            data=h_str.encode("utf-8"),
            file_name=h_name,
            mime="text/html",
            use_container_width=True,
        )


if __name__ == "__main__":
    main()
