"""Générateur 100 % stdlib d'un classeur Excel (.xlsx) multi-onglets auditable avec VRAIES FORMULES LIVE.

5 onglets générés :
1. SYNTHESE_DECISION       : Verdict séance J, P10/P50/P90, Futures ES/SX5E, DSR, PBO, Couverture Conformal
2. AUDIT_SHAP_FORMULES     : Cascade TreeSHAP exacte avec =SUM(...) et écart de réconciliation = 0,000000
3. ALLOCATION_NCO_22       : 22 secteurs GICS + Cluster NCO + Impact Anti-Cluster (=J-I) + Cash/Futures (=SUM=100 %)
4. SPECTRE_RMT_MATRICE     : Valeurs propres Marchenko-Pastur (λ+) + Matrice 22×22 débruitée RMT
5. HISTORIQUE_WALKFORWARD  : Historique quotidien 2022–2026 (courbes, expo, BOCPD/HMM, DR, PC1)
"""

from __future__ import annotations

import io
import math
import zipfile
from typing import Any
from xml.sax.saxutils import escape

from forward_ai_quant.data.bloomberg_template_v5 import build_styles_xml, col_letter


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _build_mixed_sheet_xml(rows: list[list[tuple[Any, int]]], col_widths: list[float]) -> str:
    cols_xml = "".join(
        f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>'
        for i, w in enumerate(col_widths, start=1)
    )
    out_rows = []
    for r_idx, row in enumerate(rows, start=1):
        cells = []
        for c_idx, (val, style_id) in enumerate(row, start=1):
            if val is None or val == "":
                continue
            ref = f"{col_letter(c_idx)}{r_idx}"
            s_attr = f' s="{style_id}"' if style_id else ""
            if isinstance(val, str) and val.startswith("="):
                cells.append(f'<c r="{ref}"{s_attr}><f>{escape(val[1:])}</f></c>')
            elif _is_num(val):
                cells.append(f'<c r="{ref}"{s_attr}><v>{val}</v></c>')
            else:
                cells.append(f'<c r="{ref}" t="inlineStr"{s_attr}><is><t>{escape(str(val))}</t></is></c>')
        out_rows.append(f'<row r="{r_idx}">{"".join(cells)}</row>')
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"<cols>{cols_xml}</cols>"
        f'<sheetData>{"".join(out_rows)}</sheetData>'
        "</worksheet>"
    )


def build_audit_excel_bytes(
    v5_result: dict[str, Any],
    date_idx: int | None = None,
    asset_id: str = "SPX",
    nlp_result: dict[str, Any] | None = None,
) -> tuple[str, bytes]:
    """Construit le classeur .xlsx multi-onglets auditable et renvoie (filename, xlsx_bytes)."""
    idx = v5_result["last_valid_idx"] if date_idx is None else max(
        v5_result["backtest_start_idx"], min(v5_result["last_valid_idx"], date_idx)
    )
    date_iso = v5_result["dates"][idx]
    alloc = v5_result["portfolio"]["get_allocation_at"](idx)
    rmt = v5_result["portfolio"]["get_rmt_snapshot"](idx, win=60)
    asset_key = asset_id if asset_id in v5_result["assets"] else next(iter(v5_result["assets"].keys()))
    audit = v5_result["assets"][asset_key]["get_audit_at"](idx)
    cat = v5_result["get_catalysts_at"](idx)
    val_aud = v5_result["validation"]
    p_bt = v5_result["portfolio"]["backtest"]

    def _r(*vals: Any, style: int = 0) -> list[tuple[Any, int]]:
        return [(v, style) for v in vals]

    # ------------------------------------------------------------------
    # Sheet 1 : SYNTHESE_DECISION
    # ------------------------------------------------------------------
    s1: list[list[tuple[Any, int]]] = [
        [(f"FORWARD AI QUANT V5 — SYNTHÈSE DÉCISIONNELLE ({date_iso})", 2)],
        _r("Source données", v5_result["source_name"], "Horizon CT (séances)", v5_result["options"]["horizon"]),
        [],
        _r("PILIER / MÉTRIQUE", "VALEUR MOTEUR", "UNITÉ / INTERPRÉTATION", "AUDIT / RÉFÉRENCE", style=1),
        _r("Exposition Actions Portefeuille NCO", round(alloc["total_equity"], 6), "Signal Continu Pur (0 à 1)", f"{alloc['active_count']} / 22 secteurs retenus"),
        _r("Cash / Couverture Futures Globale", "=1-B5", "Complément à 100 % (formule live)", "Évitement total 0 % autorisé"),
        _r("Zone US — Exposition / Couverture ES", round(alloc["w_us"], 6), "Couverture ES = 1 - Expo US", "=1-B7"),
        _r("Zone Europe — Exposition / Couverture SX5E", round(alloc["w_eu"], 6), "Couverture SX5E = 1 - Expo EU", "=1-B8"),
        [],
        _r(f"Actif Audité ({audit['asset_name']})", audit["ticker"], f"Prix clôture : {audit['price']}", audit["status"]),
        _r("Quantile Conformal P10 (Queue Baissière)", round(audit["p10"], 6), "Décimal horizon H", "Pilote CVaR & Couverture Futures"),
        _r("Quantile Médian P50", round(audit["p50"], 6), "Décimal horizon H", "Direction centrale"),
        _r("Quantile Conformal P90 (Potentiel Haussier)", round(audit["p90"], 6), "Décimal horizon H", "Potentiel d'entrée"),
        _r("Ratio d'Asymétrie Entrée P90 / |P10|", "=IF(B11<0,B13/ABS(B11),0)", "Formule Excel live", "Plus élevé = meilleure fenêtre d'entrée"),
        _r("Probabilité Choc Baissier (Triple-Barrier)", round(audit["p_down_barrier"], 6), "P(toucher -σ_H avant +σ_H)", "Si >= 0,50 -> Évitement 0 %"),
        [],
        _r("AUDIT ANTI-OVERFITTING (2022–2026)", "VALEUR", "CIBLE / NORME", "COMMENTAIRE", style=1),
        _r("Perf. Nette NCO (0 % Cash / +Taux Rf)", p_bt["stats_nco"]["total_return_pct"], f"+Rf : {p_bt['stats_nco_rf']['total_return_pct']} %", f"Réf 50/50 : {p_bt['stats_bench5050']['total_return_pct']} %"),
        _r("Sharpe / MaxDD NCO", p_bt["stats_nco"]["sharpe"], f"MaxDD : {p_bt['stats_nco']['max_drawdown_pct']} %", f"Vol : {p_bt['stats_nco']['ann_vol_pct']} %"),
        _r("Deflated Sharpe Ratio (DSR)", val_aud["portfolio_dsr"]["dsr_prob"], "Probabilité vrai Sharpe > 0", f"Corrigé skew/kurt + {val_aud['portfolio_dsr']['n_trials']} essais"),
        _r("Probability of Backtest Overfitting (PBO)", val_aud["pbo_cscv"]["pbo"], "< 0,30 robuste (CSCV)", f"{val_aud['pbo_cscv']['n_combos']} combinaisons IS/OOS"),
        _r("Couverture Empirique Conformal [P10, P90]", (val_aud["spx_calibration"] or {}).get("conformal_coverage_pct", 0.0), "Cible théorique : 80,0 %", "Test sur SPX hors-échantillon"),
        _r("Brier Score Triple-Barrier (SPX)", (val_aud["spx_calibration"] or {}).get("brier_score", 0.0), f"Skill : {(val_aud['spx_calibration'] or {}).get('brier_skill_score', 0.0)}", "Plus bas = mieux calibré"),
        _r("Mouvement Implicite 5j Options US (%)", cat["us_event_vol"]["implied_move_5d_pct"], f"Prime Événement : {cat['us_event_vol']['event_premium_pct']} %", cat["us_event_vol"]["advisory_fr"]),
    ]
    if nlp_result and nlp_result.get("n_sentences", 0) > 0:
        s1.append(_r("Score IA Texte (FinBERT / NLP)", nlp_result["sentiment_score"], nlp_result["direction_fr"], nlp_result["backend_used"]))

    # ------------------------------------------------------------------
    # Sheet 2 : AUDIT_SHAP_FORMULES (Vraies formules Excel live!)
    # ------------------------------------------------------------------
    s2: list[list[tuple[Any, int]]] = [
        [(f"AUDIT TREESHAP EXACT — {audit['asset_name']} ({audit['ticker']}) AU {date_iso}", 2)],
        _r("Ré-entraînement causal :", audit["fit_date"] or "—", "Nb obs. sous embargo t-H :", audit["train_count"]),
        _r("Pilier Forward", "Facteur 100 % Forward", "Valeur Brute", "Score Causal z", "SHAP P50 (décimal)", "SHAP P50 (bps)", "SHAP P10 (bps)", style=1),
        _r("Base Modèle", "Valeur de base E[P50] (φ₀)", None, 1.0, audit["base_p50"], "=E4*10000", 0.0),
    ]
    for f_row in audit["features"]:
        r_num = len(s2) + 1
        s2.append(_r(
            f_row["pillar"],
            f_row["label_fr"],
            f_row["raw"],
            f_row["z"],
            f_row["shap_p50"],
            f"=E{r_num}*10000",
            f_row["shap_p10_bps"],
        ))
    last_feat_row = len(s2)
    sum_row = last_feat_row + 1
    eng_row = sum_row + 1
    diff_row = eng_row + 1
    s2.append(_r("Réconciliation Excel", "Somme exacte φ₀ + Σ φ_k (Formule Excel)", None, None, f"=SUM(E4:E{last_feat_row})", f"=SUM(F4:F{last_feat_row})", None))
    s2.append(_r("Moteur V5", "Prédiction P50 brute du modèle GBDT", None, None, audit["pred_p50_raw"], f"=E{eng_row}*10000", None))
    s2.append(_r("Contrôle Zéro-Écart", "Écart = Formule Excel − Moteur V5 (doit = 0)", None, None, f"=E{sum_row}-E{eng_row}", f"=F{sum_row}-F{eng_row}", None))
    s2.append(_r("Conformal", "Ajustement Conformal Q (demi-marge)", None, None, audit["conformal_q"], f"=E{diff_row + 1}*10000", None))

    # ------------------------------------------------------------------
    # Sheet 3 : ALLOCATION_NCO_22
    # ------------------------------------------------------------------
    s3: list[list[tuple[Any, int]]] = [
        [(f"ALLOCATION DYNAMIQUE 0–22 SECTEURS GICS (RMT + NCO) AU {date_iso}", 2)],
        [("Secteur ID", 1), ("Secteur GICS", 1), ("Région", 1), ("Cluster NCO", 1), ("Statut CT", 1), ("P10 (%)", 1), ("P50 (%)", 1), ("P90 (%)", 1), ("Corr. US Tech (RMT)", 1), ("Poids Brut (%)", 1), ("Poids Final NCO (%)", 1), ("Impact NCO (%)", 1), ("Contrib. Risque (%)", 1)],
    ]
    for s in alloc["sectors"]:
        r = len(s3) + 1
        s3.append([
            (s["id"], 0),
            (s["name"], 0),
            (s["region"], 0),
            (f"C{s['cluster_id'] + 1}" if s["cluster_id"] >= 0 else "Évité", 0),
            (s["status"], 0),
            (round(s["p10"] * 100.0, 2), 0),
            (round(s["p50"] * 100.0, 2), 0),
            (round(s["p90"] * 100.0, 2), 0),
            (round(s["corr_us_it"], 4), 0),
            (round(s["w_raw_conv"] * 100.0, 2), 0),
            (round(s["w_nco"] * 100.0, 2), 0),
            (f"=K{r}-J{r}", 0),
            (round(s["risk_contrib"] * 100.0, 2), 0),
        ])
    last_sec = len(s3)
    cash_r = last_sec + 1
    s3.append([
        ("CASH_FUT", 0), ("Cash / Couverture Futures", 0), ("GLOBAL", 0), ("Protection", 0), ("HEDGE", 0),
        (0.0, 0), (0.0, 0), (0.0, 0), (0.0, 0),
        (f"=MAX(0,100-SUM(J3:J{last_sec}))", 0),
        (f"=MAX(0,100-SUM(K3:K{last_sec}))", 0),
        (f"=K{cash_r}-J{cash_r}", 0),
        (0.0, 0),
    ])
    s3.append([
        ("TOTAL", 1), (f"TOTAL PORTEFEUILLE ({alloc['active_count']} / 22 actifs)", 1), ("", 1), ("", 1), ("", 1),
        (None, 1), (None, 1), (None, 1), (None, 1),
        (f"=SUM(J3:J{cash_r})", 1),
        (f"=SUM(K3:K{cash_r})", 1),
        (f"=SUM(L3:L{cash_r})", 1),
        (f"=SUM(M3:M{last_sec})", 1),
    ])

    # ------------------------------------------------------------------
    # Sheet 4 : SPECTRE_RMT_MATRICE
    # ------------------------------------------------------------------
    s4: list[list[tuple[Any, int]]] = [
        [(f"MARCHENKO-PASTUR RMT (λ+ = {rmt['lambda_plus']}, {rmt['n_signal_factors']} facteurs signal) AU {date_iso}", 2)],
        [("Mode k", 1), ("λ Brute", 1), ("λ Débruitée RMT", 1), ("Statut RMT", 1)],
    ]
    for k, (er, ec) in enumerate(zip(rmt["eigenvalues_raw"], rmt["eigenvalues_rmt"]), start=1):
        s4.append([(k, 0), (er, 0), (ec, 0), ("SIGNAL (> λ+)" if er > rmt["lambda_plus"] else "BRUIT CLIPPÉ", 0)])
    s4.append([])
    s4.append([("Matrice 22×22 RMT", 1)] + [(sid, 1) for sid in rmt["sector_ids"]])
    for i, sid in enumerate(rmt["sector_ids"]):
        s4.append([(sid, 0)] + [(round(rmt["corr_rmt"][i][j], 4), 0) for j in range(len(rmt["sector_ids"]))])

    # ------------------------------------------------------------------
    # Sheet 5 : HISTORIQUE_WALKFORWARD
    # ------------------------------------------------------------------
    s5: list[list[tuple[Any, int]]] = [
        [("Date", 1), ("Nb_Secteurs", 1), ("Expo_Actions_Pct", 1), ("Cash_Futures_Pct", 1), ("Courbe_NCO", 1), ("Courbe_NCO_Rf", 1), ("Bench_5050", 1), ("BOCPD_US_3j_Pct", 1), ("HMM_US", 1), ("BOCPD_EU_3j_Pct", 1), ("HMM_EU", 1), ("DR", 1), ("PC1_Pct", 1)],
    ]
    st_idx = v5_result["backtest_start_idx"]
    reg_us = v5_result["regimes"]["US"]
    reg_eu = v5_result["regimes"]["EU"]
    port = v5_result["portfolio"]
    for k, d in enumerate(p_bt["dates"]):
        t = st_idx + k
        s5.append([
            (d, 0),
            (port["active_count"][t], 0),
            (round(port["total_equity"][t] * 100.0, 2), 0),
            (round(port["cash_futures"][t] * 100.0, 2), 0),
            (p_bt["nco_curve"][k], 0),
            (p_bt["nco_curve_rf"][k], 0),
            (p_bt["bench5050_curve"][k], 0),
            (round(reg_us["cp_prob_3d"][t] * 100.0, 2), 0),
            (reg_us["hmm_state"][t], 0),
            (round(reg_eu["cp_prob_3d"][t] * 100.0, 2), 0),
            (reg_eu["hmm_state"][t], 0),
            (port["dr"][t], 0),
            (round((port["pc1_absorption"][t] or 0.0) * 100.0, 2), 0),
        ])

    sheets = [
        ("SYNTHESE_DECISION", _build_mixed_sheet_xml(s1, [38, 18, 32, 42])),
        ("AUDIT_SHAP_FORMULES", _build_mixed_sheet_xml(s2, [24, 38, 16, 16, 18, 16, 16])),
        ("ALLOCATION_NCO_22", _build_mixed_sheet_xml(s3, [12, 28, 8, 12, 18, 11, 11, 11, 16, 14, 15, 14, 15])),
        ("SPECTRE_RMT_MATRICE", _build_mixed_sheet_xml(s4, [18] + [10] * 22)),
        ("HISTORIQUE_WALKFORWARD", _build_mixed_sheet_xml(s5, [13, 12, 16, 16, 13, 14, 13, 15, 9, 15, 9, 9, 11])),
    ]

    ct_sheets = "".join(
        f'<Override PartName="/xl/worksheets/sheet{i}.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        for i in range(1, len(sheets) + 1)
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        f"{ct_sheets}</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    wb_sheets = "".join(f'<sheet name="{escape(n)}" sheetId="{i}" r:id="rId{i}"/>' for i, (n, _) in enumerate(sheets, start=1))
    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{wb_sheets}</sheets></workbook>"
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
            for i in range(1, len(sheets) + 1)
        )
        + f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + "</Relationships>"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/styles.xml", build_styles_xml())
        for i, (_, xml_body) in enumerate(sheets, start=1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", xml_body)

    fname = f"forward_ai_quant_v5_audit_{asset_key}_{date_iso}.xlsx"
    return fname, buf.getvalue()
