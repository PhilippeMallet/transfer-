"""Tests unitaires : Triple-Barrier, Quantile GBDT + Empirical Bayes Ridge, TreeSHAP exact,
Conformal Prediction, Signal Continu Pur, Isolation US/EU et Audit Anti-Overfitting (DSR / PBO / Purged CV).
"""

from __future__ import annotations

import copy
import math
import random
import unittest

from forward_ai_quant.data.loaders import load_bbg_snapshot
from forward_ai_quant.engine.forward_features import build_asset_forward_features, build_regional_forward_context
from forward_ai_quant.engine.quantile_ml import (
    QuantileGBDT,
    compute_triple_barrier_labels,
    cvar_kelly_continuous_exposure,
    run_walkforward_conformal_asset,
)
from forward_ai_quant.engine.regimes import run_causal_regimes
from forward_ai_quant.engine.validation import (
    compute_calibration_audit,
    compute_deflated_sharpe,
    compute_pbo_cscv,
    purged_embargoed_cv_splits,
)
from forward_ai_quant.nlp.catalysts import build_catalyst_calendar


class TestConformalMlAudit(unittest.TestCase):
    def test_triple_barrier_labels_and_embargo(self) -> None:
        prices = [100.0, 102.5, 103.0, 99.0, 96.0, 95.0, 95.5, 95.2, 95.8, 96.0, 96.1]
        sig_h = [0.02] * len(prices)
        labels, fwd_ret = compute_triple_barrier_labels(prices, sig_h, horizon=5)

        # À t=0, p0=100, barrière ±2 % : p1=102.5 (+2.5 %) -> touche +1 en premier !
        self.assertEqual(labels[0], 1)
        self.assertAlmostEqual(fwd_ret[0], -0.05, places=6)
        # À t=2, p0=103, barrière ±2 % : p3=99 (-3.88 %) -> touche -1 en premier !
        self.assertEqual(labels[2], -1)
        # Les H=5 derniers jours doivent être strictement None (embargo)
        for t in range(len(prices) - 5, len(prices)):
            self.assertIsNone(labels[t])
            self.assertIsNone(fwd_ret[t])

    def test_standalone_treeshap_additivity(self) -> None:
        rng = random.Random(123)
        X = [[rng.gauss(0, 1) for _ in range(5)] for _ in range(120)]
        y = [0.01 * x[0] - 0.015 * x[1] + 0.008 * (x[2] * x[3]) + rng.gauss(0, 0.005) for x in X]
        model = QuantileGBDT(objective="quantile", alpha=0.50, n_estimators=8, learning_rate=0.08, max_depth=2, min_samples_leaf=15, l2_reg=8.0, n_bins=5)
        model.fit(X, y)
        for idx in (0, 25, 60, 119):
            base, phi, pred = model.explain_shap(X[idx])
            self.assertLess(abs((base + sum(phi)) - pred), 1e-11)

    def test_walkforward_bit_exact_causality_and_combined_shap(self) -> None:
        rng = random.Random(77)
        n = 280
        prices_a = [100.0]
        X_a: list[list[float | None]] = []
        for t in range(n):
            f0 = rng.gauss(0.0, 1.0)
            f1 = rng.gauss(0.0, 1.0)
            f2 = rng.gauss(0.0, 1.0)
            X_a.append([f0, f1, f2])
            if t > 0:
                ret = 0.0012 + 0.0015 * X_a[t - 1][0] - 0.001 * X_a[t - 1][1] + rng.gauss(0.0, 0.011)
                prices_a.append(prices_a[-1] * (1.0 + ret))
        sig_h = [0.025] * n

        # Copie B identique jusqu'à t = 200, puis massivement corrompue après t = 200
        prices_b = list(prices_a)
        X_b = copy.deepcopy(X_a)
        for t in range(201, n):
            prices_b[t] = prices_b[t - 1] * (1.25 if t % 2 == 0 else 0.72)
            X_b[t] = [15.0, -15.0, 10.0]

        wf_a = run_walkforward_conformal_asset(X_a, prices_a, sig_h, horizon=5, backtest_start_idx=120, refit_every=42)
        wf_b = run_walkforward_conformal_asset(X_b, prices_b, sig_h, horizon=5, backtest_start_idx=120, refit_every=42)

        # Causalité stricte bit-exacte jusqu'à t = 200 inclus !
        for t in range(201):
            self.assertEqual(wf_a["p10"][t], wf_b["p10"][t])
            self.assertEqual(wf_a["p50"][t], wf_b["p50"][t])
            self.assertEqual(wf_a["p90"][t], wf_b["p90"][t])
            self.assertEqual(wf_a["p_down_barrier"][t], wf_b["p_down_barrier"][t])
            self.assertEqual(wf_a["w_cont"][t], wf_b["w_cont"][t])
            self.assertEqual(wf_a["status"][t], wf_b["status"][t])
            if t >= 120:
                self.assertLessEqual(wf_a["p10"][t], wf_a["p50"][t] + 1e-9)
                self.assertLessEqual(wf_a["p50"][t], wf_a["p90"][t] + 1e-9)

        # Réconciliation exacte Combined SHAP (Linéaire Empirical Bayes + TreeSHAP résiduel) < 1e-11
        for idx in (125, 160, 200, 250):
            info = wf_a["explain_at"](idx)
            self.assertLess(abs(info["sum_check_diff"]), 1e-11)

    def test_cvar_kelly_zero_deadband_and_natural_boundaries(self) -> None:
        # Frontière économique naturelle : P50 <= 0 -> 0 % exact
        w0, _, st0 = cvar_kelly_continuous_exposure(-0.03, 0.0, 0.03, 0.20)
        self.assertEqual(w0, 0.0)
        self.assertEqual(st0, "AVOID_HEDGE")

        w_neg, _, st_neg = cvar_kelly_continuous_exposure(-0.04, -0.005, 0.02, 0.20)
        self.assertEqual(w_neg, 0.0)
        self.assertEqual(st_neg, "AVOID_HEDGE")

        # Choc baissier majoritaire P_down >= 0.50 -> 0 % exact même si P50 > 0
        w_crash, _, st_crash = cvar_kelly_continuous_exposure(-0.03, 0.005, 0.04, 0.50)
        self.assertEqual(w_crash, 0.0)
        self.assertEqual(st_crash, "AVOID_HEDGE")

        # Signal continu strictement croissant sans zone morte ni saut brutal
        ws = [cvar_kelly_continuous_exposure(-0.025, mu, 0.030, 0.18)[0] for mu in (0.0005, 0.0015, 0.0030, 0.0060, 0.0120)]
        for a, b in zip(ws[:-1], ws[1:]):
            self.assertGreater(b, a)
        self.assertGreater(ws[0], 0.0)
        self.assertLess(ws[1], 0.90)  # Pas un interrupteur binaire 0/100 % !

        # Le tilt NLP positif augmente l'exposition, négatif la diminue
        w_base, _, _ = cvar_kelly_continuous_exposure(-0.025, 0.002, 0.030, 0.18, nlp_tilt=0.0)
        w_bull, _, _ = cvar_kelly_continuous_exposure(-0.025, 0.002, 0.030, 0.18, nlp_tilt=0.8)
        w_bear, _, _ = cvar_kelly_continuous_exposure(-0.025, 0.002, 0.030, 0.18, nlp_tilt=-0.8)
        self.assertGreater(w_bull, w_base)
        self.assertLess(w_bear, w_base)

    def test_purged_embargoed_cv_zero_overlap(self) -> None:
        splits = purged_embargoed_cv_splits(n_samples=300, n_splits=5, horizon=5, embargo_pct=0.02)
        self.assertEqual(len(splits), 5)
        embargo = max(5, math.ceil(300 * 0.02))
        for tr, val in splits:
            v0, v1 = val[0], val[-1] + 1
            for i in tr:
                self.assertTrue((i + 5 < v0) or (i >= v1 + embargo))

    def test_dsr_pbo_and_calibration_audit(self) -> None:
        rng = random.Random(9)
        good_rets = [0.0009 + rng.gauss(0.0, 0.007) for _ in range(500)]
        noise_rets = [rng.gauss(0.0, 0.008) for _ in range(500)]
        dsr_good_1 = compute_deflated_sharpe(good_rets, n_trials=1)
        dsr_good_20 = compute_deflated_sharpe(good_rets, n_trials=20)
        dsr_noise = compute_deflated_sharpe(noise_rets, n_trials=6)

        self.assertGreater(dsr_good_1["dsr_prob"], dsr_good_20["dsr_prob"])
        self.assertGreater(dsr_good_1["dsr_prob"], 0.90)
        self.assertLess(dsr_noise["dsr_prob"], 0.60)

        # PBO bas quand une vraie stratégie domine nettement des stratégies aléatoires
        strats = [good_rets] + [[rng.gauss(-0.0002, 0.009) for _ in range(500)] for _ in range(5)]
        pbo = compute_pbo_cscv(strats, n_subperiods=8)
        self.assertEqual(pbo["n_combos"], 70)
        self.assertLess(pbo["pbo"], 0.25)

        # Audit de calibration
        cal = compute_calibration_audit(
            p10=[-0.02] * 10,
            p90=[0.02] * 10,
            p_down=[0.2] * 10,
            fwd_ret=[0.01, -0.01, 0.00, 0.015, -0.03, 0.03, 0.005, -0.005, 0.01, -0.01],
            tb_labels=[1, 0, 0, 1, -1, 1, 0, 0, 1, -1],
            start_idx=0,
            end_idx=9,
        )
        self.assertEqual(cal["conformal_coverage_pct"], 80.0)
        self.assertEqual(cal["left_tail_exceedance_pct"], 10.0)
        self.assertEqual(cal["right_tail_exceedance_pct"], 10.0)

    def test_forward_features_zero_price_ma_and_us_eu_isolation(self) -> None:
        ds_a = load_bbg_snapshot()
        ds_b = copy.deepcopy(ds_a)
        # Modifier radicalement SPX et VIX (US) : les features EU doivent rester STRICTEMENT inchangées !
        ds_b.prices["SPX"] = [p * 1.5 if p is not None else None for p in ds_b.prices["SPX"]]
        ds_b.macro["VIX"] = [v * 2.0 if v is not None else None for v in ds_b.macro["VIX"]]

        cal = build_catalyst_calendar()
        ctx_a = build_regional_forward_context(ds_a, cal)
        ctx_b = build_regional_forward_context(ds_b, cal)

        # Isolation US -> EU parfaite
        eu_keys_a = [f["key"] for f in ctx_a["EU"]["features"]]
        eu_keys_b = [f["key"] for f in ctx_b["EU"]["features"]]
        self.assertEqual(eu_keys_a, eu_keys_b)
        for fa, fb in zip(ctx_a["EU"]["features"], ctx_b["EU"]["features"]):
            self.assertEqual(fa["z"], fb["z"])

        # Zéro feature basée sur MM prix / RSI / momentum passé
        reg_us = run_causal_regimes(ctx_a["US"], len(ds_a.dates), refit_every=126)
        feats_spx = build_asset_forward_features("SPX", ds_a, ctx_a, reg_us)
        allowed_pillars = {
            "Options Implicite",
            "Taux & Crédit Forward",
            "Macro Forward",
            "Dispersion Structurelle",
            "Consensus Forward",
            "Catalyseurs",
            "Régimes Bayésiens",
        }
        for f in feats_spx:
            self.assertIn(f["pillar"], allowed_pillars)
            self.assertNotIn("rsi", f["key"].lower())
            self.assertNotIn("sma", f["key"].lower())
            self.assertNotIn("momentum", f["key"].lower())


if __name__ == "__main__":
    unittest.main()
