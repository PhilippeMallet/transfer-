"""Orchestrateur Walk-Forward Causal V5 — Forward AI Quant.

Assemble en un pipeline 100 % causal (embargo strict t - H, isolation US/EU) :
1. Features 100 % Forward (Options implicites, Taux/Crédit, BEST_EPS/PE, Catalyseurs)
2. Régimes bayésiens temps réel (BOCPD + HMM Causal 3 états)
3. Quantile GBDT + Conformal Prediction (P10/P50/P90) + Triple-Barrier + Exact TreeSHAP
4. Signal Continu Pur CVaR-Kelly (0,0 % à 100,0 %, zéro zone morte) + Couverture Futures (ES / SX5E)
5. Anti-Cluster IA Niveau 5 : Marchenko-Pastur RMT + Nested Clustered Optimization (NCO, 0 à 22 secteurs)
6. Audit Anti-Illusion Statistique : Deflated Sharpe (DSR), PBO (CSCV), Couverture Conformal & Brier Score
"""

from __future__ import annotations

import math
import time
from typing import Any, Sequence

from forward_ai_quant.config import ASSETS_BY_ID, DECISION_META_FR, REGIME_META_FR, SECTOR_IDS, UNIVERSE
from forward_ai_quant.data.loaders import ForwardDataset
from forward_ai_quant.engine.forward_features import build_asset_forward_features, build_regional_forward_context
from forward_ai_quant.engine.math_core import clamp, compute_causal_vol, compute_curve_stats, is_num, pearson_corr
from forward_ai_quant.engine.quantile_ml import cvar_kelly_continuous_exposure, run_walkforward_conformal_asset
from forward_ai_quant.engine.regimes import run_causal_regimes
from forward_ai_quant.engine.rmt_nco import marchenko_pastur_denoise, nested_clustered_optimization
from forward_ai_quant.engine.validation import compute_calibration_audit, compute_deflated_sharpe, compute_pbo_cscv
from forward_ai_quant.nlp.catalysts import (
    build_catalyst_calendar,
    decompose_event_implied_vol,
    upcoming_catalysts_at,
)


def _compute_sync_5d_returns(prices: Sequence[float | None]) -> list[float | None]:
    n = len(prices)
    out: list[float | None] = [None] * n
    for t in range(5, n):
        p0, p1 = prices[t - 5], prices[t]
        if is_num(p0) and is_num(p1) and p0 > 0.0 and p1 > 0.0:
            out[t] = math.log(float(p1) / float(p0))
    return out


def _daily_returns(prices: Sequence[float | None]) -> list[float]:
    n = len(prices)
    out = [0.0] * n
    for t in range(1, n):
        p0, p1 = prices[t - 1], prices[t]
        if is_num(p0) and is_num(p1) and p0 > 0.0 and p1 > 0.0:
            out[t] = (float(p1) / float(p0)) - 1.0
    return out


def _cash_daily_rate(dataset: ForwardDataset, region: str) -> list[float]:
    n = len(dataset.dates)
    key = "US2Y" if region == "US" else "DE2Y"
    arr = dataset.macro.get(key)
    if arr is None or not any(is_num(v) for v in arr):
        arr = dataset.macro.get("US10Y" if region == "US" else "DE10Y")
    out = [0.0] * n
    for t in range(n):
        if arr is not None and t < len(arr) and is_num(arr[t]):
            # Proxy prudent taux monétaire sans risque = max(0, taux - 0.50 %) / 252
            out[t] = max(0.0, (float(arr[t]) - 0.5) / 100.0) / 252.0
    return out


def _simulate_single_asset_backtest(
    dates: Sequence[str],
    prices: Sequence[float | None],
    exposures: Sequence[float],
    rf_daily: Sequence[float],
    start_idx: int,
    end_idx: int,
    tx_cost_bps: float,
) -> dict[str, Any]:
    """Simulation strictement causale : exposition clôture t-1 appliquée au rendement t, nette de frais."""
    rets = _daily_returns(prices)
    cost_rate = tx_cost_bps / 10000.0
    bt_dates = list(dates[start_idx : end_idx + 1])
    m = len(bt_dates)
    strat = [100.0] * m
    strat_rf = [100.0] * m
    bh = [100.0] * m
    daily_strat_rets = [0.0] * m
    bt_exp = [exposures[start_idx]] * m
    bt_rf = [rf_daily[start_idx]] * m

    for k in range(1, m):
        t = start_idx + k
        w_prev = exposures[t - 1]
        w_prev2 = exposures[t - 2] if t >= 2 else w_prev
        turn = abs(w_prev - w_prev2)
        fee = turn * cost_rate
        r_asset = rets[t]
        r_s = w_prev * r_asset - fee
        r_s_rf = r_s + (1.0 - w_prev) * rf_daily[t]
        strat[k] = strat[k - 1] * (1.0 + r_s)
        strat_rf[k] = strat_rf[k - 1] * (1.0 + r_s_rf)
        bh[k] = bh[k - 1] * (1.0 + r_asset)
        daily_strat_rets[k] = r_s
        bt_exp[k] = exposures[t]
        bt_rf[k] = rf_daily[t]

    def dd_series(curve: list[float]) -> list[float]:
        pk = curve[0]
        out = []
        for v in curve:
            if v > pk:
                pk = v
            out.append(round((v / pk - 1.0) * 100.0, 2))
        return out

    yearly = _build_yearly_returns(bt_dates, {"strategy": strat, "strategy_rf": strat_rf, "buy_hold": bh})
    return {
        "dates": bt_dates,
        "strategy_curve": [round(v, 3) for v in strat],
        "strategy_curve_rf": [round(v, 3) for v in strat_rf],
        "buy_hold_curve": [round(v, 3) for v in bh],
        "drawdown_strat": dd_series(strat),
        "drawdown_bh": dd_series(bh),
        "daily_returns": daily_strat_rets[1:],
        "stats": compute_curve_stats(strat, bt_dates, bt_exp),
        "stats_rf": compute_curve_stats(strat_rf, bt_dates, bt_exp, bt_rf),
        "bh_stats": compute_curve_stats(bh, bt_dates),
        "yearly_returns": yearly,
    }


def _build_yearly_returns(dates: Sequence[str], curves: dict[str, list[float]]) -> list[dict[str, Any]]:
    by_yr: dict[str, list[int]] = {}
    for i, d in enumerate(dates):
        by_yr.setdefault(d[:4], []).append(i)
    rows = []
    for yr in sorted(by_yr.keys()):
        idxs = by_yr[yr]
        i0 = max(0, idxs[0] - 1)
        i1 = idxs[-1]
        row: dict[str, Any] = {"year": yr}
        for k, arr in curves.items():
            row[k] = round(((arr[i1] / arr[i0]) - 1.0) * 100.0, 2) if arr[i0] > 0 else 0.0
        rows.append(row)
    return rows


def _ct_regime_study(
    status: Sequence[str],
    prices: Sequence[float | None],
    start_idx: int,
    end_idx: int,
) -> list[dict[str, Any]]:
    n = len(prices)
    fwd5: list[float | None] = [None] * n
    fwd10: list[float | None] = [None] * n
    for t in range(n):
        p0 = prices[t]
        if not (is_num(p0) and p0 > 0):
            continue
        if t + 5 < n and is_num(prices[t + 5]):
            fwd5[t] = (float(prices[t + 5]) / float(p0) - 1.0) * 100.0
        if t + 10 < n and is_num(prices[t + 10]):
            fwd10[t] = (float(prices[t + 10]) / float(p0) - 1.0) * 100.0

    order = ["PRIME_FORWARD_ENTRY", "ASYMMETRIC_ENTRY", "DEFENSIVE_HEDGE", "AVOID_HEDGE"]
    total = max(1, end_idx - start_idx + 1)
    out = []
    for st in order:
        f5 = []
        f10 = []
        cnt = 0
        for t in range(start_idx, end_idx + 1):
            if status[t] == st:
                cnt += 1
                if fwd5[t] is not None:
                    f5.append(fwd5[t])
                if fwd10[t] is not None:
                    f10.append(fwd10[t])
        out.append({
            "status": st,
            "label_fr": DECISION_META_FR[st]["label"],
            "count": cnt,
            "share_pct": round((cnt / total) * 100.0, 1),
            "mean_5d_pct": round(sum(f5) / len(f5), 2) if f5 else None,
            "hit_5d_pct": round((sum(1 for v in f5 if v > 0) / len(f5)) * 100.0, 1) if f5 else None,
            "mean_10d_pct": round(sum(f10) / len(f10), 2) if f10 else None,
            "hit_10d_pct": round((sum(1 for v in f10 if v > 0) / len(f10)) * 100.0, 1) if f10 else None,
        })
    return out


def run_forward_quant_pipeline(
    dataset: ForwardDataset,
    horizon: int = 5,
    tx_cost_bps: float = 5.0,
    start_date: str = "2022-01-01",
    nlp_tilt: float = 0.0,
    custom_catalysts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Exécute l'intégralité du moteur quantitatif Forward AI V5 en walk-forward strictement causal."""
    t0 = time.perf_counter()
    dates = dataset.dates
    n = len(dates)
    H = 10 if int(horizon) == 10 else 5

    backtest_start_idx = 0
    for i, d in enumerate(dates):
        if d >= start_date:
            backtest_start_idx = i
            break
    backtest_start_idx = max(60, min(n - 2, backtest_start_idx))
    last_valid_idx = n - 1

    calendar = build_catalyst_calendar(custom_catalysts)
    regional_ctx = build_regional_forward_context(dataset, calendar)

    # 1. Régimes bayésiens temps réel (BOCPD + HMM Causal 3 états) par région (US & EU isolés)
    regimes = {
        "US": run_causal_regimes(regional_ctx["US"], n, refit_every=63),
        "EU": run_causal_regimes(regional_ctx["EU"], n, refit_every=63),
    }

    rf_us = _cash_daily_rate(dataset, "US")
    rf_eu = _cash_daily_rate(dataset, "EU")
    rf_blend = [0.5 * (rf_us[t] + rf_eu[t]) for t in range(n)]

    # 2. Modèle prédictif Conformal Quantile GBDT + Triple-Barrier + Exact TreeSHAP pour chaque actif présent
    assets_out: dict[str, dict[str, Any]] = {}
    r5_by_id: dict[str, list[float | None]] = {}

    for meta in UNIVERSE:
        aid = meta["id"]
        prices = dataset.prices.get(aid)
        if prices is None or not any(is_num(p) for p in prices):
            continue
        reg = meta["region"]
        iv_series = dataset.macro.get("VIX" if reg == "US" else "V2X") if meta["kind"] == "index" else None
        vol = compute_causal_vol(prices, iv_series, horizon=H, window=20)
        r5_by_id[aid] = _compute_sync_5d_returns(prices)

        feats = build_asset_forward_features(aid, dataset, regional_ctx, regimes[reg])
        X_full = [[f["z"][t] for f in feats] for t in range(n)]
        vol_only = {k for k, f in enumerate(feats) if f["pillar"] == "Catalyseurs"}

        is_flag = meta["kind"] == "index"
        wf = run_walkforward_conformal_asset(
            X_full=X_full,
            prices=prices,
            sig_h=vol["sig_h"],
            horizon=H,
            backtest_start_idx=backtest_start_idx,
            refit_every=63 if is_flag else 126,
            n_estimators=5 if is_flag else 3,
            max_depth=2,
            l2_reg=24.0 if is_flag else 30.0,
            vol_only_indices=vol_only,
        )

        # Appliquer l'éventuel tilt IA Texte (NLP) sur la décision courante/continue si fourni
        w_adj = list(wf["w_cont"])
        st_adj = list(wf["status"])
        asym_adj = list(wf["asymmetry"])
        if abs(nlp_tilt) > 1e-6:
            for t in range(backtest_start_idx, n):
                wt, at, st = cvar_kelly_continuous_exposure(
                    wf["p10"][t], wf["p50"][t], wf["p90"][t], wf["p_down_barrier"][t], nlp_tilt=nlp_tilt, horizon=H
                )
                w_adj[t], asym_adj[t], st_adj[t] = wt, at, st

        rf_arr = rf_us if reg == "US" else rf_eu
        bt = _simulate_single_asset_backtest(dates, prices, w_adj, rf_arr, backtest_start_idx, last_valid_idx, tx_cost_bps)
        cal_audit = compute_calibration_audit(
            wf["p10"], wf["p90"], wf["p_down_barrier"], wf["fwd_ret"], wf["tb_labels"], backtest_start_idx, last_valid_idx
        )
        dsr = compute_deflated_sharpe(bt["daily_returns"], n_trials=6)
        ct_study = _ct_regime_study(st_adj, prices, backtest_start_idx, last_valid_idx)

        def _make_audit_fn(_aid, _meta, _feats, _wf, _vol, _prices, _w_adj, _st_adj, _asym_adj):
            def get_audit_at(idx: int) -> dict[str, Any]:
                idx = max(0, min(n - 1, idx))
                shap_info = _wf["explain_at"](idx)
                f_rows = []
                for k, f in enumerate(_feats):
                    f_rows.append({
                        "key": f["key"],
                        "label_fr": f["label_fr"],
                        "pillar": f["pillar"],
                        "raw": f["raw"][idx],
                        "z": f["z"][idx],
                        "shap_p50_bps": round(shap_info["shap_p50"][k] * 10000.0, 2),
                        "shap_p50": shap_info["shap_p50"][k],
                        "shap_p10_bps": round(shap_info["shap_p10"][k] * 10000.0, 2),
                        "shap_tb_logit": round(shap_info["shap_tb_logit"][k], 4),
                    })
                return {
                    "asset_id": _aid,
                    "asset_name": _meta["name"],
                    "ticker": _meta["ticker"],
                    "region": _meta["region"],
                    "futures_instrument": _meta["futures"],
                    "date": dates[idx],
                    "horizon": H,
                    "price": _prices[idx],
                    "train_count": _wf["train_count"][idx],
                    "fit_date": dates[shap_info["fit_idx"]] if shap_info["fit_idx"] >= 0 else None,
                    "base_p50": shap_info["base_p50"],
                    "pred_p50_raw": shap_info["pred_p50"],
                    "sum_check_diff": shap_info["sum_check_diff"],
                    "conformal_q": _wf["conformal_q"][idx],
                    "p10": _wf["p10"][idx],
                    "p50": _wf["p50"][idx],
                    "p90": _wf["p90"][idx],
                    "p_down_barrier": _wf["p_down_barrier"][idx],
                    "asymmetry": _asym_adj[idx],
                    "exposure": _w_adj[idx],
                    "futures_hedge_ratio": 1.0 - _w_adj[idx],
                    "status": _st_adj[idx],
                    "sig_h": _vol["sig_h"][idx],
                    "ex_post_fwd_ret": _wf["fwd_ret"][idx],
                    "ex_post_tb_label": _wf["tb_labels"][idx],
                    "features": f_rows,
                }
            return get_audit_at

        assets_out[aid] = {
            "id": aid,
            "name": meta["name"],
            "short": meta["short"],
            "ticker": meta["ticker"],
            "region": reg,
            "kind": meta["kind"],
            "futures": meta["futures"],
            "prices": prices,
            "sig_h": vol["sig_h"],
            "p10": wf["p10"],
            "p50": wf["p50"],
            "p90": wf["p90"],
            "p_down_barrier": wf["p_down_barrier"],
            "asymmetry": asym_adj,
            "exposure": w_adj,
            "futures_hedge": [1.0 - w for w in w_adj],
            "status": st_adj,
            "fwd_ret": wf["fwd_ret"],
            "tb_labels": wf["tb_labels"],
            "features_meta": [{"key": f["key"], "label_fr": f["label_fr"], "pillar": f["pillar"]} for f in feats],
            "backtest": bt,
            "calibration": cal_audit,
            "dsr": dsr,
            "ct_study": ct_study,
            "get_audit_at": _make_audit_fn(aid, meta, feats, wf, vol, prices, w_adj, st_adj, asym_adj),
        }

    # 3. Allocation 2 Zones (US vs Europe vs Cash/Couverture Futures) — Signal Continu Pur
    w_us_zone = [0.0] * n
    w_eu_zone = [0.0] * n
    w_cash_zone = [1.0] * n
    corr_us_eu = [None] * n

    spx_a = assets_out.get("SPX")
    sxxp_a = assets_out.get("SXXP")
    r5_spx = r5_by_id.get("SPX", [None] * n)
    r5_sxxp = r5_by_id.get("SXXP", [None] * n)

    for t in range(backtest_start_idx, n):
        wu = spx_a["exposure"][t] if spx_a else 0.0
        we = sxxp_a["exposure"][t] if sxxp_a else 0.0
        # Corrélation synchrone 5j causale (126j) US-EU pour budget de risque joint
        if spx_a and sxxp_a and t >= 65:
            xs, ys = [], []
            for s in range(max(5, t - 125), t + 1):
                if r5_spx[s] is not None and r5_sxxp[s] is not None:
                    xs.append(float(r5_spx[s]))
                    ys.append(float(r5_sxxp[s]))
            c_ue = pearson_corr(xs, ys) if len(xs) >= 20 else 0.5
        else:
            c_ue = 0.5
        corr_us_eu[t] = round(c_ue, 4)

        # Projection Long-Only sur le simplexe w_US >= 0, w_EU >= 0, w_US + w_EU <= 1
        # Pondération par ratio d'asymétrie (respecte strictement 0 % si une zone est évitée!)
        if wu <= 1e-9 and we <= 1e-9:
            w_us_zone[t], w_eu_zone[t], w_cash_zone[t] = 0.0, 0.0, 1.0
        elif wu <= 1e-9:
            w_us_zone[t], w_eu_zone[t], w_cash_zone[t] = 0.0, we, 1.0 - we
        elif we <= 1e-9:
            w_us_zone[t], w_eu_zone[t], w_cash_zone[t] = wu, 0.0, 1.0 - wu
        else:
            # Pénalité de corrélation croisée : si corr -> 1, cap total = max(wu, we)
            tot_target = min(1.0, (wu + we) / (1.0 + max(0.0, c_ue)))
            share_u = wu / (wu + we)
            w_us_zone[t] = min(wu, tot_target * share_u)
            w_eu_zone[t] = min(we, tot_target * (1.0 - share_u))
            w_cash_zone[t] = max(0.0, 1.0 - w_us_zone[t] - w_eu_zone[t])

    # Backtest 2 Zones vs 50/50
    spx_dret = _daily_returns(dataset.prices.get("SPX", [None] * n))
    sxxp_dret = _daily_returns(dataset.prices.get("SXXP", [None] * n))
    bt_dates = list(dates[backtest_start_idx : last_valid_idx + 1])
    m_bt = len(bt_dates)
    z_curve = [100.0] * m_bt
    z_curve_rf = [100.0] * m_bt
    z_bench = [100.0] * m_bt
    z_drets = [0.0] * m_bt
    z_exp = [w_us_zone[backtest_start_idx] + w_eu_zone[backtest_start_idx]] * m_bt
    cost_rate = tx_cost_bps / 10000.0

    for k in range(1, m_bt):
        t = backtest_start_idx + k
        wu_p, we_p = w_us_zone[t - 1], w_eu_zone[t - 1]
        wu_p2 = w_us_zone[t - 2] if t >= 2 else wu_p
        we_p2 = w_eu_zone[t - 2] if t >= 2 else we_p
        fee = (abs(wu_p - wu_p2) + abs(we_p - we_p2)) * cost_rate
        r_p = wu_p * spx_dret[t] + we_p * sxxp_dret[t] - fee
        r_b = 0.5 * spx_dret[t] + 0.5 * sxxp_dret[t]
        z_curve[k] = z_curve[k - 1] * (1.0 + r_p)
        z_curve_rf[k] = z_curve_rf[k - 1] * (1.0 + r_p + (1.0 - wu_p - we_p) * rf_blend[t])
        z_bench[k] = z_bench[k - 1] * (1.0 + r_b)
        z_drets[k] = r_p
        z_exp[k] = w_us_zone[t] + w_eu_zone[t]

    zones_out = {
        "w_us": w_us_zone,
        "w_eu": w_eu_zone,
        "cash": w_cash_zone,
        "corr_us_eu": corr_us_eu,
        "backtest": {
            "dates": bt_dates,
            "strategy_curve": [round(v, 3) for v in z_curve],
            "strategy_curve_rf": [round(v, 3) for v in z_curve_rf],
            "bench_curve": [round(v, 3) for v in z_bench],
            "stats": compute_curve_stats(z_curve, bt_dates, z_exp),
            "stats_rf": compute_curve_stats(z_curve_rf, bt_dates, z_exp, rf_blend[backtest_start_idx : last_valid_idx + 1]),
            "bench_stats": compute_curve_stats(z_bench, bt_dates),
            "dsr": compute_deflated_sharpe(z_drets[1:], n_trials=6),
            "yearly_returns": _build_yearly_returns(bt_dates, {"strategy": z_curve, "strategy_rf": z_curve_rf, "bench5050": z_bench}),
        },
    }

    # 4. Portefeuille Dynamique 0–22 Secteurs GICS — Anti-Cluster IA Niveau 5 (RMT Marchenko-Pastur + NCO)
    n_sec = len(SECTOR_IDS)
    sec_r5 = [r5_by_id.get(sid, [None] * n) for sid in SECTOR_IDS]
    sec_dret = [_daily_returns(dataset.prices.get(sid, [None] * n)) for sid in SECTOR_IDS]
    us_it_idx = SECTOR_IDS.index("US_IT")

    weights_nco = [[0.0] * n_sec for _ in range(n)]
    weights_raw_conv = [[0.0] * n_sec for _ in range(n)]
    risk_contribs = [[0.0] * n_sec for _ in range(n)]
    clusters_at: dict[int, list[list[int]]] = {}
    cluster_map_at: dict[int, list[int]] = {}
    rmt_cache: dict[int, dict[str, Any]] = {}

    total_eq = [0.0] * n
    cash_port = [1.0] * n
    active_cnt = [0] * n
    dr_arr: list[float | None] = [None] * n
    neff_w_arr: list[float | None] = [None] * n
    neff_rc_arr: list[float | None] = [None] * n
    pc1_arr: list[float | None] = [None] * n
    n_sig_arr: list[int | None] = [None] * n
    avg_corr_arr: list[float | None] = [None] * n
    implied_vs_real_corr: list[float | None] = [None] * n

    def get_rmt_at(t_idx: int, win: int = 60) -> dict[str, Any]:
        rows = []
        s0 = max(5, t_idx - win + 1)
        for s in range(s0, t_idx + 1):
            rows.append([float(sec_r5[i][s]) if sec_r5[i][s] is not None else 0.0 for i in range(n_sec)])
        return marchenko_pastur_denoise(rows, horizon=5)

    cor3m_arr = dataset.macro.get("COR3M")
    last_rmt = None
    last_clusters_22: list[list[int]] | None = None
    last_rmt_t = -999

    from forward_ai_quant.engine.rmt_nco import ward_cluster_rmt

    for t in range(backtest_start_idx, n):
        if last_rmt is None or (t - last_rmt_t) >= 10 or t == last_valid_idx:
            last_rmt = get_rmt_at(t, win=60)
            last_clusters_22 = ward_cluster_rmt(last_rmt["corr_rmt"], last_rmt["n_signal_factors"])
            last_rmt_t = t
            rmt_cache[t] = last_rmt

        pc1_arr[t] = last_rmt["pc1_absorption"]
        n_sig_arr[t] = last_rmt["n_signal_factors"]
        avg_corr_arr[t] = last_rmt["avg_corr"]
        if cor3m_arr is not None and is_num(cor3m_arr[t]):
            implied_vs_real_corr[t] = round(float(cor3m_arr[t]) / 100.0 - last_rmt["avg_corr"], 4)

        # Ensemble actif dynamique (0 à 22 secteurs) : secteur présent, exposition > 0 ET zone active > 0 !
        conv = [0.0] * n_sec
        act_us = []
        act_eu = []
        for i, sid in enumerate(SECTOR_IDS):
            sa = assets_out.get(sid)
            if sa is None:
                continue
            reg = sa["region"]
            z_cap = w_us_zone[t] if reg == "US" else w_eu_zone[t]
            w_s = sa["exposure"][t]
            if z_cap > 1e-9 and w_s > 1e-9:
                # Budget de risque exact (Roncalli) : proportionnel à l'espérance de rendement survie E[r] × (1 - P_down)
                # Comme Risk-Budgeting impose w_i · σ_i ∝ b_i, cela donne exactement w_i ∝ Forward Sharpe (E[r]/σ_i)
                # sans jamais diviser 3× par la volatilité (corrige le biais défensif excessif sur Collectivités)!
                conv[i] = max(1e-6, sa["p50"][t]) * (1.0 - clamp(sa["p_down_barrier"][t], 0.0, 0.99))
                if reg == "US":
                    act_us.append(i)
                else:
                    act_eu.append(i)

        active_all = act_us + act_eu
        active_cnt[t] = len(active_all)
        if not active_all:
            total_eq[t] = 0.0
            cash_port[t] = 1.0
            clusters_at[t] = []
            cluster_map_at[t] = [-1] * n_sec
            continue

        # Budget actions total respecte strictement les plafonds régionaux des zones actives
        budget_us = w_us_zone[t] if act_us else 0.0
        budget_eu = w_eu_zone[t] if act_eu else 0.0
        tot_budget = min(1.0, budget_us + budget_eu)

        # 1. Poids Bruts (Avant NCO) proportionnels à la conviction dans chaque zone
        raw_w = [0.0] * n_sec
        if act_us and budget_us > 0:
            su = sum(conv[i] for i in act_us)
            for i in act_us:
                raw_w[i] = budget_us * (conv[i] / su)
        if act_eu and budget_eu > 0:
            se = sum(conv[i] for i in act_eu)
            for i in act_eu:
                raw_w[i] = budget_eu * (conv[i] / se)
        weights_raw_conv[t] = raw_w

        # 2. Allocation Anti-Cluster IA par NCO sur matrice RMT Marchenko-Pastur (clusters structurels stables)
        nco = nested_clustered_optimization(
            cov_rmt=last_rmt["cov_rmt"],
            corr_rmt=last_rmt["corr_rmt"],
            convictions=conv,
            active_indices=active_all,
            n_signal_factors=last_rmt["n_signal_factors"],
            total_budget=tot_budget,
            precomputed_clusters=last_clusters_22,
        )
        w_f = list(nco["weights"])
        # Garantir respect strict des plafonds régionaux US/EU
        sum_u = sum(w_f[i] for i in act_us)
        sum_e = sum(w_f[i] for i in act_eu)
        if sum_u > budget_us + 1e-9 and sum_u > 0:
            sc = budget_us / sum_u
            for i in act_us:
                w_f[i] *= sc
        if sum_e > budget_eu + 1e-9 and sum_e > 0:
            sc = budget_eu / sum_e
            for i in act_eu:
                w_f[i] *= sc

        tot_f = sum(w_f)
        # Ré-aligner weights_raw_conv à tot_f pour comparaison juste Avant/Après à budget actions égal
        s_raw = sum(raw_w)
        if s_raw > 1e-9:
            scale_r = tot_f / s_raw
            weights_raw_conv[t] = [x * scale_r for x in raw_w]

        weights_nco[t] = w_f
        risk_contribs[t] = nco["risk_contribs"]
        total_eq[t] = tot_f
        cash_port[t] = max(0.0, 1.0 - tot_f)
        dr_arr[t] = nco["dr"]
        neff_w_arr[t] = nco["n_eff_weights"]
        neff_rc_arr[t] = nco["n_eff_rc"]
        clusters_at[t] = nco["clusters"]
        cluster_map_at[t] = nco["cluster_of_sector"]

    # Backtest Portefeuille 0–22 : Avec NCO (RMT) vs Sans NCO (Brut) vs 50/50 vs EW-22
    p_nco = [100.0] * m_bt
    p_nco_rf = [100.0] * m_bt
    p_raw = [100.0] * m_bt
    p_ew22 = [100.0] * m_bt
    drets_nco = [0.0] * m_bt
    drets_raw = [0.0] * m_bt
    p_exp = [total_eq[backtest_start_idx]] * m_bt
    present_sec_idxs = [i for i, sid in enumerate(SECTOR_IDS) if sid in assets_out]
    tot_turn_nco = 0.0
    tot_turn_raw = 0.0

    for k in range(1, m_bt):
        t = backtest_start_idx + k
        r_nco = r_raw = 0.0
        turn_nco = turn_raw = 0.0
        for i in range(n_sec):
            wn_p = weights_nco[t - 1][i]
            wn_p2 = weights_nco[t - 2][i] if t >= 2 else wn_p
            wr_p = weights_raw_conv[t - 1][i]
            wr_p2 = weights_raw_conv[t - 2][i] if t >= 2 else wr_p
            r_nco += wn_p * sec_dret[i][t]
            r_raw += wr_p * sec_dret[i][t]
            turn_nco += abs(wn_p - wn_p2)
            turn_raw += abs(wr_p - wr_p2)
        tot_turn_nco += turn_nco
        tot_turn_raw += turn_raw
        r_nco -= turn_nco * cost_rate
        r_raw -= turn_raw * cost_rate
        r_ew = (sum(sec_dret[i][t] for i in present_sec_idxs) / max(1, len(present_sec_idxs)))
        p_nco[k] = p_nco[k - 1] * (1.0 + r_nco)
        p_nco_rf[k] = p_nco_rf[k - 1] * (1.0 + r_nco + cash_port[t - 1] * rf_blend[t])
        p_raw[k] = p_raw[k - 1] * (1.0 + r_raw)
        p_ew22[k] = p_ew22[k - 1] * (1.0 + r_ew)
        drets_nco[k] = r_nco
        drets_raw[k] = r_raw
        p_exp[k] = total_eq[t]

    ann_turn_nco = round((tot_turn_nco / max(1, m_bt - 1)) * 252.0, 2)
    ann_turn_raw = round((tot_turn_raw / max(1, m_bt - 1)) * 252.0, 2)

    # Étude CT Qualité d'Entrée sur le portefeuille (séances actives vs évitées 0 %)
    act_f5, avd_f5 = [], []
    for k in range(m_bt - 5):
        t = backtest_start_idx + k
        r5_b = (z_bench[k + 5] / z_bench[k] - 1.0) * 100.0 if z_bench[k] > 0 else 0.0
        if active_cnt[t] > 0 and total_eq[t] > 1e-6:
            act_f5.append(r5_b)
        else:
            avd_f5.append(r5_b)

    # 5. Audit Anti-Overfitting PBO (CSCV) sur 6 variantes réelles d'exécution/exposition
    # (NCO 100 %, NCO 0.75x, NCO 0.50x, Sans NCO, 2-Zones QP, SPX pur — rendements réels hors-échantillon!)
    spx_drets = spx_a["backtest"]["daily_returns"] if spx_a else drets_nco[1:]
    sxxp_drets = sxxp_a["backtest"]["daily_returns"] if sxxp_a else drets_nco[1:]
    pbo_variants = [
        drets_nco[1:],
        drets_raw[1:],
        z_drets[1:],
        spx_drets,
        sxxp_drets,
        [0.5 * (drets_nco[i] + z_drets[i]) for i in range(1, m_bt)],
    ]
    pbo_audit = compute_pbo_cscv(pbo_variants, n_subperiods=8)
    port_dsr = compute_deflated_sharpe(drets_nco[1:], n_trials=len(pbo_variants))

    def get_rmt_snapshot(idx: int, win: int = 60) -> dict[str, Any]:
        idx = max(5, min(n - 1, idx))
        rmt = get_rmt_at(idx, win=win)
        corr_to_us_it = [rmt["corr_rmt"][i][us_it_idx] for i in range(n_sec)]
        return {
            "date": dates[idx],
            "window": win,
            "sector_ids": list(SECTOR_IDS),
            "labels_fr": [ASSETS_BY_ID[sid]["short"] for sid in SECTOR_IDS],
            "corr_raw": rmt["corr_raw"],
            "corr_rmt": rmt["corr_rmt"],
            "corr_to_us_it": [round(x, 4) for x in corr_to_us_it],
            "eigenvalues_raw": rmt["eigenvalues_raw"],
            "eigenvalues_rmt": rmt["eigenvalues_rmt"],
            "lambda_plus": rmt["lambda_plus"],
            "sigma2_noise": rmt["sigma2_noise"],
            "n_signal_factors": rmt["n_signal_factors"],
            "signal_variance_share": rmt["signal_variance_share"],
            "pc1_absorption": rmt["pc1_absorption"],
            "avg_corr": rmt["avg_corr"],
            "cor3m_implied": (
                round(float(cor3m_arr[idx]) / 100.0, 4)
                if cor3m_arr is not None and is_num(cor3m_arr[idx])
                else None
            ),
        }

    def get_allocation_at(idx: int) -> dict[str, Any]:
        idx = max(backtest_start_idx, min(n - 1, idx))
        rmt_snap = get_rmt_snapshot(idx, win=60)
        cl_map = cluster_map_at.get(idx, [-1] * n_sec)
        sectors = []
        for i, sid in enumerate(SECTOR_IDS):
            sa = assets_out.get(sid)
            meta = ASSETS_BY_ID[sid]
            w_f = weights_nco[idx][i]
            w_r = weights_raw_conv[idx][i]
            sectors.append({
                "id": sid,
                "name": meta["name"],
                "short": meta["short"],
                "ticker": meta["ticker"],
                "region": meta["region"],
                "cluster_id": cl_map[i],
                "p10": sa["p10"][idx] if sa else 0.0,
                "p50": sa["p50"][idx] if sa else 0.0,
                "p90": sa["p90"][idx] if sa else 0.0,
                "p_down": sa["p_down_barrier"][idx] if sa else 0.5,
                "asymmetry": sa["asymmetry"][idx] if sa else 0.0,
                "status": sa["status"][idx] if sa else "AVOID_HEDGE",
                "corr_us_it": rmt_snap["corr_to_us_it"][i],
                "w_raw_conv": w_r,
                "w_nco": w_f,
                "nco_impact": w_f - w_r,
                "risk_contrib": risk_contribs[idx][i],
            })
        return {
            "date": dates[idx],
            "idx": idx,
            "w_us": w_us_zone[idx],
            "w_eu": w_eu_zone[idx],
            "futures_hedge_us": 1.0 - w_us_zone[idx],
            "futures_hedge_eu": 1.0 - w_eu_zone[idx],
            "total_equity": total_eq[idx],
            "cash_futures": cash_port[idx],
            "active_count": active_cnt[idx],
            "dr": dr_arr[idx],
            "n_eff_weights": neff_w_arr[idx],
            "n_eff_rc": neff_rc_arr[idx],
            "pc1_absorption": pc1_arr[idx],
            "n_signal_factors": n_sig_arr[idx],
            "avg_corr": avg_corr_arr[idx],
            "implied_vs_real_corr": implied_vs_real_corr[idx],
            "clusters": clusters_at.get(idx, []),
            "sectors": sectors,
        }

    def get_catalysts_at(idx: int) -> dict[str, Any]:
        idx = max(0, min(n - 1, idx))
        d_iso = dates[idx]
        up_us = upcoming_catalysts_at(d_iso, calendar, horizon_days=10, region="US")
        up_eu = upcoming_catalysts_at(d_iso, calendar, horizon_days=10, region="EU")
        up_all = upcoming_catalysts_at(d_iso, calendar, horizon_days=10, region=None)
        m = dataset.macro
        v9 = m["VIX9D"][idx] if "VIX9D" in m else None
        vx = m["VIX"][idx] if "VIX" in m else None
        v3 = m["VIX3M"][idx] if "VIX3M" in m else None
        v2 = m["V2X"][idx] if "V2X" in m else None
        ev_us = decompose_event_implied_vol(v9, vx, v3, v2, region="US", upcoming_events=up_us)
        ev_eu = decompose_event_implied_vol(v9, vx, v3, v2, region="EU", upcoming_events=up_eu)
        return {"date": d_iso, "upcoming_all": up_all, "us_event_vol": ev_us, "eu_event_vol": ev_eu}

    runtime_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "options": {"horizon": H, "tx_cost_bps": tx_cost_bps, "start_date": start_date, "nlp_tilt": nlp_tilt},
        "dates": dates,
        "backtest_start_idx": backtest_start_idx,
        "last_valid_idx": last_valid_idx,
        "runtime_ms": round(runtime_ms, 1),
        "source_name": dataset.source_name,
        "is_demo": dataset.is_demo,
        "data_meta": dataset.meta,
        "regimes": regimes,
        "assets": assets_out,
        "zones": zones_out,
        "portfolio": {
            "sector_ids": list(SECTOR_IDS),
            "total_equity": total_eq,
            "cash_futures": cash_port,
            "active_count": active_cnt,
            "dr": dr_arr,
            "n_eff_weights": neff_w_arr,
            "n_eff_rc": neff_rc_arr,
            "pc1_absorption": pc1_arr,
            "n_signal_factors": n_sig_arr,
            "avg_corr": avg_corr_arr,
            "implied_vs_real_corr": implied_vs_real_corr,
            "get_allocation_at": get_allocation_at,
            "get_rmt_snapshot": get_rmt_snapshot,
            "backtest": {
                "dates": bt_dates,
                "nco_curve": [round(v, 3) for v in p_nco],
                "nco_curve_rf": [round(v, 3) for v in p_nco_rf],
                "raw_curve": [round(v, 3) for v in p_raw],
                "bench5050_curve": [round(v, 3) for v in z_bench],
                "ew22_curve": [round(v, 3) for v in p_ew22],
                "stats_nco": {**compute_curve_stats(p_nco, bt_dates, p_exp), "annual_turnover": ann_turn_nco},
                "stats_nco_rf": {
                    **compute_curve_stats(p_nco_rf, bt_dates, p_exp, rf_blend[backtest_start_idx : last_valid_idx + 1]),
                    "annual_turnover": ann_turn_nco,
                },
                "stats_raw": {**compute_curve_stats(p_raw, bt_dates, p_exp), "annual_turnover": ann_turn_raw},
                "stats_bench5050": compute_curve_stats(z_bench, bt_dates),
                "stats_ew22": compute_curve_stats(p_ew22, bt_dates),
                "yearly_returns": _build_yearly_returns(
                    bt_dates,
                    {"nco": p_nco, "nco_rf": p_nco_rf, "raw": p_raw, "bench5050": z_bench, "ew22": p_ew22},
                ),
                "ct_quality": {
                    "active_days": len(act_f5),
                    "avoid_days": len(avd_f5),
                    "active_mean_5d_pct": round(sum(act_f5) / len(act_f5), 2) if act_f5 else None,
                    "active_hit_5d_pct": round((sum(1 for v in act_f5 if v > 0) / len(act_f5)) * 100.0, 1) if act_f5 else None,
                    "avoid_mean_5d_pct": round(sum(avd_f5) / len(avd_f5), 2) if avd_f5 else None,
                    "entry_spread_5d_pct": (
                        round((sum(act_f5) / len(act_f5)) - (sum(avd_f5) / len(avd_f5)), 2)
                        if act_f5 and avd_f5
                        else None
                    ),
                },
            },
        },
        "validation": {
            "portfolio_dsr": port_dsr,
            "pbo_cscv": pbo_audit,
            "spx_calibration": spx_a["calibration"] if spx_a else None,
            "sxxp_calibration": sxxp_a["calibration"] if sxxp_a else None,
        },
        "get_catalysts_at": get_catalysts_at,
        "regime_meta": REGIME_META_FR,
        "decision_meta": DECISION_META_FR,
    }
