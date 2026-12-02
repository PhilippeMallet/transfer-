"""Constructeur de signaux 100 % Forward-Looking (zéro moyenne mobile de prix, zéro RSI, zéro momentum passé).

Strictement causal et strictement isolé par fuseau horaire (US vs Europe).
Active automatiquement les piliers disponibles :
- Pilier Options Implicite (VIX9D/VIX/VIX3M/VIX6M, VVIX, SKEW, V2X, COR3M, VRP)
- Pilier Taux & Crédit Forward (2s10s, TIPS 10A, 5Y5Y, HY OAS défaut implicite, CESI)
- Pilier Consensus Forward (BEST_EPS révisions & accélération Δ², Prime de Risque Forward 1/BEST_PE - TIPS)
- Pilier Calendrier Catalyseurs (pression FOMC/BCE/CPI/Earnings IA sur T+1..T+5)
"""

from __future__ import annotations

import math
from typing import Any, Sequence

from forward_ai_quant.config import ASSETS_BY_ID
from forward_ai_quant.data.loaders import ForwardDataset
from forward_ai_quant.engine.math_core import compute_causal_vol, expanding_normal_scores, is_num
from forward_ai_quant.nlp.catalysts import compute_catalyst_pressure_series


def _sma(arr: Sequence[float | None], win: int) -> list[float | None]:
    n = len(arr)
    out: list[float | None] = [None] * n
    s = 0.0
    cnt = 0
    for i in range(n):
        if is_num(arr[i]):
            s += float(arr[i])
            cnt += 1
        if i >= win and is_num(arr[i - win]):
            s -= float(arr[i - win])
            cnt -= 1
        if i >= win - 1 and cnt == win:
            out[i] = s / win
    return out


def _ewma(arr: Sequence[float | None], span: int) -> list[float | None]:
    alpha = 2.0 / (span + 1.0)
    out: list[float | None] = [None] * len(arr)
    prev = None
    for i, v in enumerate(arr):
        if is_num(v):
            fv = float(v)
            prev = fv if prev is None else alpha * fv + (1.0 - alpha) * prev
        out[i] = prev
    return out


def _diff(arr: Sequence[float | None], lag: int) -> list[float | None]:
    n = len(arr)
    out: list[float | None] = [None] * n
    for i in range(lag, n):
        if is_num(arr[i]) and is_num(arr[i - lag]):
            out[i] = float(arr[i]) - float(arr[i - lag])
    return out


def _pct_chg(arr: Sequence[float | None], lag: int) -> list[float | None]:
    n = len(arr)
    out: list[float | None] = [None] * n
    for i in range(lag, n):
        a0, a1 = arr[i - lag], arr[i]
        if is_num(a0) and is_num(a1) and abs(float(a0)) > 1e-8:
            out[i] = (float(a1) - float(a0)) / abs(float(a0))
    return out


def _has_coverage(arr: Sequence[float | None], min_valid: int = 40) -> bool:
    return sum(1 for v in arr if is_num(v)) >= min_valid


def build_regional_forward_context(
    dataset: ForwardDataset,
    calendar: list[dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Construit les signaux Forward régionaux (US et EU isolés) sans aucune moyenne mobile de prix."""
    n = len(dataset.dates)
    m = dataset.macro

    def get_m(key: str) -> list[float | None]:
        arr = m.get(key)
        return list(arr) if arr is not None and len(arr) == n else [None] * n

    vix9d = get_m("VIX9D")
    vix = get_m("VIX")
    vix3m = get_m("VIX3M")
    vix6m = get_m("VIX6M")
    vvix = get_m("VVIX")
    skew = get_m("SKEW")
    cor3m = get_m("COR3M")
    v2x = get_m("V2X")
    us_hy = get_m("US_HY_OAS")
    eu_hy = get_m("EU_HY_OAS")
    us2y = get_m("US2Y")
    us10y = get_m("US10Y")
    de2y = get_m("DE2Y")
    de10y = get_m("DE10Y")
    tips10 = get_m("US_TIPS10Y")
    be55 = get_m("US_5Y5Y")
    cesi_us = get_m("CESIUSD")
    cesi_eu = get_m("CESIEUR")
    spw = get_m("SPW")
    spx = dataset.prices.get("SPX", [None] * n)
    sxxp = dataset.prices.get("SXXP", [None] * n)

    spx_vol = compute_causal_vol(spx, vix, horizon=5, window=20)
    sxxp_vol = compute_causal_vol(sxxp, v2x, horizon=5, window=20)

    # US Options Term Structure & Forward Surface (filtrage causal EWMA-5 accordé à l'horizon H pour réduire le bruit microstructurel)
    us_iv_slope = _ewma([
        math.log(vix[t] / vix3m[t]) if is_num(vix[t]) and is_num(vix3m[t]) and vix[t] > 0 and vix3m[t] > 0 else None
        for t in range(n)
    ], 5)
    us_iv_short_kink = (
        _ewma([
            math.log(vix9d[t] / vix[t]) if is_num(vix9d[t]) and is_num(vix[t]) and vix9d[t] > 0 and vix[t] > 0 else None
            for t in range(n)
        ], 3)
        if _has_coverage(vix9d)
        else [None] * n
    )
    us_vrp = _ewma([
        (vix[t] / 100.0) ** 2 - (spx_vol["rv_ann"][t] ** 2)
        if is_num(vix[t]) and is_num(spx_vol["rv_ann"][t])
        else None
        for t in range(n)
    ], 5)
    us_hy_ma20 = _sma(us_hy, 20)
    us_hy_press = _ewma([
        us_hy[t] - us_hy_ma20[t] if is_num(us_hy[t]) and is_num(us_hy_ma20[t]) else None
        for t in range(n)
    ], 5)
    us_rate_shock = _ewma(_diff(us10y, 20), 5)
    us_2s10s = (
        _ewma([us10y[t] - us2y[t] if is_num(us10y[t]) and is_num(us2y[t]) else None for t in range(n)], 5)
        if _has_coverage(us2y)
        else [None] * n
    )
    # SPW/SPX structural concentration proxy (when COR3M absent)
    spw_spx_log = [
        math.log(spw[t] / spx[t]) if is_num(spw[t]) and is_num(spx[t]) and spw[t] > 0 and spx[t] > 0 else None
        for t in range(n)
    ]
    spw_conc_chg = _ewma(_diff(spw_spx_log, 20), 5)
    us_iv_long_slope = (
        _ewma([
            math.log(vix3m[t] / vix6m[t])
            if is_num(vix3m[t]) and is_num(vix6m[t]) and vix3m[t] > 0 and vix6m[t] > 0
            else None
            for t in range(n)
        ], 5)
        if _has_coverage(vix6m)
        else [None] * n
    )
    skew_sm = _ewma(skew, 5)
    vvix_sm = _ewma(vvix, 5)
    cor3m_sm = _ewma(cor3m, 5)

    # EU Options & Macro Forward Surface (strictly isolated from US close!)
    v2x_ewma60 = _ewma(v2x, 60)
    eu_iv_slope = _ewma([
        math.log(v2x[t] / v2x_ewma60[t])
        if is_num(v2x[t]) and is_num(v2x_ewma60[t]) and v2x[t] > 0 and v2x_ewma60[t] > 0
        else None
        for t in range(n)
    ], 5)
    eu_vrp = _ewma([
        (v2x[t] / 100.0) ** 2 - (sxxp_vol["rv_ann"][t] ** 2)
        if is_num(v2x[t]) and is_num(sxxp_vol["rv_ann"][t])
        else None
        for t in range(n)
    ], 5)
    eu_hy_ma20 = _sma(eu_hy, 20)
    eu_hy_press = _ewma([
        eu_hy[t] - eu_hy_ma20[t] if is_num(eu_hy[t]) and is_num(eu_hy_ma20[t]) else None
        for t in range(n)
    ], 5)
    eu_rate_shock = _ewma(_diff(de10y, 20), 5)
    eu_2s10s = (
        _ewma([de10y[t] - de2y[t] if is_num(de10y[t]) and is_num(de2y[t]) else None for t in range(n)], 5)
        if _has_coverage(de2y)
        else [None] * n
    )

    # Breadth of BEST_EPS revisions across sectors (when BEST_EPS loaded)
    eps_rev_breadth: dict[str, list[float | None]] = {"US": [None] * n, "EU": [None] * n}
    for reg in ("US", "EU"):
        sec_revs = [
            _pct_chg(dataset.best_eps[aid], 20)
            for aid, arr in dataset.best_eps.items()
            if ASSETS_BY_ID.get(aid, {}).get("region") == reg and _has_coverage(arr)
        ]
        if sec_revs:
            for t in range(n):
                vals = [sr[t] for sr in sec_revs if sr[t] is not None]
                if vals:
                    eps_rev_breadth[reg][t] = sum(1.0 for v in vals if v > 0.0) / len(vals)

    cat_us = compute_catalyst_pressure_series(dataset.dates, calendar, region="US")
    cat_eu = compute_catalyst_pressure_series(dataset.dates, calendar, region="EU")

    us_feats = [
        {"key": "iv_term_slope", "label_fr": "Pente Vol Implicite (VIX / VIX3M)", "pillar": "Options Implicite", "raw": us_iv_slope},
        {"key": "iv_short_kink", "label_fr": "Prime Choc CT Options (VIX9D / VIX)", "pillar": "Options Implicite", "raw": us_iv_short_kink},
        {"key": "iv_vrp", "label_fr": "Variance Risk Premium (IV² − RV²)", "pillar": "Options Implicite", "raw": us_vrp},
        {"key": "skew_tail", "label_fr": "Prime Queue Gauche Options (SKEW)", "pillar": "Options Implicite", "raw": skew_sm},
        {"key": "vvix_volvol", "label_fr": "Volatilité de la Vol (VVIX)", "pillar": "Options Implicite", "raw": vvix_sm},
        {"key": "cor3m_implied", "label_fr": "Corrélation Implicite IA (COR3M)", "pillar": "Options Implicite", "raw": cor3m_sm},
        {"key": "iv_long_slope", "label_fr": "Pente Long Terme Options (VIX3M / VIX6M)", "pillar": "Options Implicite", "raw": us_iv_long_slope},
        {"key": "hy_default_pressure", "label_fr": "Pression Défaut Implicite HY (vs MM20)", "pillar": "Taux & Crédit Forward", "raw": us_hy_press},
        {"key": "rate_discount_shock", "label_fr": "Choc Taux Actualisation 10A (Δ20j)", "pillar": "Taux & Crédit Forward", "raw": us_rate_shock},
        {"key": "yield_curve_2s10s", "label_fr": "Pente Courbe Taux US (2s10s)", "pillar": "Taux & Crédit Forward", "raw": us_2s10s},
        {"key": "tips_real_yield", "label_fr": "Taux Réel Forward US (TIPS 10A)", "pillar": "Taux & Crédit Forward", "raw": _ewma(tips10, 5)},
        {"key": "inflation_5y5y", "label_fr": "Inflation Anticipée (5Y5Y Breakeven)", "pillar": "Taux & Crédit Forward", "raw": _ewma(be55, 5)},
        {"key": "macro_surprise", "label_fr": "Surprises Économiques (CESI US)", "pillar": "Macro Forward", "raw": _ewma(cesi_us, 5)},
        {"key": "spw_concentration", "label_fr": "Dispersion Structurelle (Δ20j SPW/SPX)", "pillar": "Dispersion Structurelle", "raw": spw_conc_chg},
        {"key": "eps_rev_breadth", "label_fr": "Breadth Révisions BPA Forward (% Secteurs +)", "pillar": "Consensus Forward", "raw": eps_rev_breadth["US"]},
        {"key": "catalyst_pressure", "label_fr": "Pression Catalyseurs Imminents (T+1..T+5)", "pillar": "Catalyseurs", "raw": cat_us},
    ]

    eu_feats = [
        {"key": "iv_term_slope", "label_fr": "Pente Vol Implicite Europe (V2X / EWMA60)", "pillar": "Options Implicite", "raw": eu_iv_slope},
        {"key": "iv_vrp", "label_fr": "Variance Risk Premium Europe (V2X² − RV²)", "pillar": "Options Implicite", "raw": eu_vrp},
        {"key": "v2x_level", "label_fr": "Niveau Vol Implicite Europe (V2X lissé 5j)", "pillar": "Options Implicite", "raw": _ewma(v2x, 5)},
        {"key": "hy_default_pressure", "label_fr": "Pression Défaut Implicite HY EU (vs MM20)", "pillar": "Taux & Crédit Forward", "raw": eu_hy_press},
        {"key": "hy_level", "label_fr": "Niveau Spread Crédit HY Europe (lissé 5j)", "pillar": "Taux & Crédit Forward", "raw": _ewma(eu_hy, 5)},
        {"key": "rate_discount_shock", "label_fr": "Choc Taux Bund 10A (Δ20j)", "pillar": "Taux & Crédit Forward", "raw": eu_rate_shock},
        {"key": "yield_curve_2s10s", "label_fr": "Pente Courbe Taux Europe (2s10s DE)", "pillar": "Taux & Crédit Forward", "raw": eu_2s10s},
        {"key": "macro_surprise", "label_fr": "Surprises Économiques (CESI Europe)", "pillar": "Macro Forward", "raw": _ewma(cesi_eu, 5)},
        {"key": "eps_rev_breadth", "label_fr": "Breadth Révisions BPA EU (% Secteurs +)", "pillar": "Consensus Forward", "raw": eps_rev_breadth["EU"]},
        {"key": "catalyst_pressure", "label_fr": "Pression Catalyseurs Europe (T+1..T+5)", "pillar": "Catalyseurs", "raw": cat_eu},
    ]

    result: dict[str, dict[str, Any]] = {}
    for reg, flist in (("US", us_feats), ("EU", eu_feats)):
        active: list[dict[str, Any]] = []
        for f in flist:
            if not _has_coverage(f["raw"]):
                continue
            z, r = expanding_normal_scores(f["raw"], min_obs=30)
            active.append({
                "key": f["key"],
                "label_fr": f["label_fr"],
                "pillar": f["pillar"],
                "raw": f["raw"],
                "z": z,
                "rank": r,
            })
        result[reg] = {
            "features": active,
            "by_key": {f["key"]: f for f in active},
        }
    return result


def build_asset_forward_features(
    asset_id: str,
    dataset: ForwardDataset,
    regional_ctx: dict[str, dict[str, Any]],
    regime_series: dict[str, list[float]],
) -> list[dict[str, Any]]:
    """Assemble la matrice finale de features 100 % Forward pour un actif donné :
    - Signaux Forward régionaux actifs (Options, Taux, Crédit, Catalyseurs)
    - Signaux Consensus propres à l'actif (BEST_EPS rev 20j, accélération Δ², ERP Forward 1/BEST_PE − TIPS)
    - Probabilités causales de régime en temps réel (BOCPD rupture 3j + HMM P(Stress) + HMM P(Rupture))
    """
    meta = ASSETS_BY_ID[asset_id]
    reg = meta["region"]
    n = len(dataset.dates)

    feats = list(regional_ctx[reg]["features"])

    # Consensus Forward spécifique à l'actif (BEST_EPS / BEST_PE)
    eps_arr = dataset.best_eps.get(asset_id)
    if eps_arr is not None and _has_coverage(eps_arr):
        rev20 = _pct_chg(eps_arr, 20)
        rev10 = _pct_chg(eps_arr, 10)
        accel = [
            rev10[t] - 0.5 * rev20[t] if is_num(rev10[t]) and is_num(rev20[t]) else None
            for t in range(n)
        ]
        for key, lbl, raw in (
            ("best_eps_rev20", "Révision BPA 12M Forward (Δ20j)", rev20),
            ("best_eps_accel", "Accélération Révisions BPA (Δ²)", accel),
        ):
            if _has_coverage(raw):
                z, r = expanding_normal_scores(raw, min_obs=30)
                feats.append({"key": key, "label_fr": lbl, "pillar": "Consensus Forward", "raw": raw, "z": z, "rank": r})

    pe_arr = dataset.best_pe.get(asset_id)
    if pe_arr is not None and _has_coverage(pe_arr):
        rf_arr = dataset.macro.get("US_TIPS10Y") if reg == "US" else dataset.macro.get("DE10Y")
        if rf_arr is None:
            rf_arr = dataset.macro.get("US10Y", [None] * n)
        erp = [
            (100.0 / pe_arr[t]) - (rf_arr[t] if is_num(rf_arr[t]) else 0.0)
            if is_num(pe_arr[t]) and pe_arr[t] > 1.0
            else None
            for t in range(n)
        ]
        if _has_coverage(erp):
            z, r = expanding_normal_scores(erp, min_obs=30)
            feats.append({
                "key": "forward_erp",
                "label_fr": "Prime de Risque Forward (1/PE_fwd − Taux)",
                "pillar": "Consensus Forward",
                "raw": erp,
                "z": z,
                "rank": r,
            })

    # Probabilités causales de régime latents (BOCPD + HMM) comme features d'état
    for key, lbl, arr in (
        ("bocpd_break_3d", "Prob. Rupture Bayésienne Temps Réel (BOCPD ≤3j)", regime_series["cp_prob_3d"]),
        ("hmm_p_stress", "Prob. Régime HMM Stress Taux/Crédit", regime_series["hmm_p1"]),
        ("hmm_p_break", "Prob. Régime HMM Rupture Systémique", regime_series["hmm_p2"]),
    ):
        feats.append({
            "key": key,
            "label_fr": lbl,
            "pillar": "Régimes Bayésiens",
            "raw": arr,
            "z": [float(v) for v in arr],
            "rank": arr,
        })

    return feats
