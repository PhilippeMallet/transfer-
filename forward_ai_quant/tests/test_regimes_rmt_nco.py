"""Tests unitaires : Régimes Bayésiens (BOCPD + HMM Causal), RMT Marchenko-Pastur et Anti-Cluster IA NCO."""

from __future__ import annotations

import copy
import math
import random
import unittest

from forward_ai_quant.engine.regimes import run_bocpd, run_causal_regimes
from forward_ai_quant.engine.rmt_nco import marchenko_pastur_denoise, nested_clustered_optimization


class TestRegimesRmtNco(unittest.TestCase):
    def test_bocpd_detects_step_change_and_is_strictly_causal(self) -> None:
        rng = random.Random(42)
        n = 160
        series_a = [rng.gauss(0.0, 0.25) for _ in range(80)] + [rng.gauss(3.5, 0.25) for _ in range(80)]
        series_b = list(series_a)
        # Perturbation violente dans le futur après t = 110
        for t in range(111, n):
            series_b[t] = -12.0 if t % 2 == 0 else 15.0

        out_a = run_bocpd(series_a, hazard_rate=1.0 / 40.0, max_run_length=60)
        out_b = run_bocpd(series_b, hazard_rate=1.0 / 40.0, max_run_length=60)

        # Le pic de rupture juste après t=80 doit nettement dépasser le régime calme [40..75]
        calm_max = max(out_a["cp_prob_3d"][40:76])
        shock_peak = max(out_a["cp_prob_3d"][80:86])
        self.assertGreater(shock_peak, calm_max + 0.15)
        self.assertGreater(shock_peak, 0.30)

        # Causalité bit-exacte avant t = 111
        for t in range(111):
            self.assertEqual(out_a["cp_prob_3d"][t], out_b["cp_prob_3d"][t])
            self.assertEqual(out_a["expected_run_length"][t], out_b["expected_run_length"][t])

    def test_hmm_causal_forward_filtering_zero_lookahead(self) -> None:
        rng = random.Random(101)
        n = 260
        z1 = [rng.gauss(-0.6, 0.4) if t < 120 else (rng.gauss(1.8, 0.6) if t < 180 else rng.gauss(0.1, 0.4)) for t in range(n)]
        z2 = [0.6 * z1[t] + rng.gauss(0.0, 0.3) for t in range(n)]
        z3 = [0.4 * z1[t] + rng.gauss(0.0, 0.4) for t in range(n)]

        ctx_a = {
            "by_key": {
                "iv_term_slope": {"z": list(z1)},
                "hy_default_pressure": {"z": list(z2)},
                "rate_discount_shock": {"z": list(z3)},
            }
        }
        ctx_b = copy.deepcopy(ctx_a)
        # Corrompre massivement le futur après t = 190
        for k in ctx_b["by_key"]:
            for t in range(191, n):
                ctx_b["by_key"][k]["z"][t] = 9.0 if t % 2 == 0 else -9.0

        reg_a = run_causal_regimes(ctx_a, n, refit_every=42)
        reg_b = run_causal_regimes(ctx_b, n, refit_every=42)

        for t in range(191):
            self.assertEqual(reg_a["hmm_p0"][t], reg_b["hmm_p0"][t])
            self.assertEqual(reg_a["hmm_p1"][t], reg_b["hmm_p1"][t])
            self.assertEqual(reg_a["hmm_p2"][t], reg_b["hmm_p2"][t])
            self.assertEqual(reg_a["hmm_state"][t], reg_b["hmm_state"][t])
            s = reg_a["hmm_p0"][t] + reg_a["hmm_p1"][t] + reg_a["hmm_p2"][t]
            self.assertAlmostEqual(s, 1.0, places=5)

    def test_marchenko_pastur_rmt_denoising_properties(self) -> None:
        rng = random.Random(7)
        T, N = 80, 22
        rows = []
        for _ in range(T):
            f_mkt = rng.gauss(0.0, 0.020)
            f_ai = rng.gauss(0.0, 0.018)
            row = []
            for j in range(N):
                b_ai = 0.85 if j < 6 else 0.05
                row.append(0.8 * f_mkt + b_ai * f_ai + rng.gauss(0.0, 0.008))
            rows.append(row)

        rmt = marchenko_pastur_denoise(rows, horizon=5)
        self.assertEqual(len(rmt["corr_rmt"]), N)
        self.assertGreaterEqual(rmt["n_signal_factors"], 2)
        self.assertLess(rmt["n_signal_factors"], N)
        # Trace préservée = N (diagonale unitaire) et symétrie exacte
        self.assertAlmostEqual(sum(rmt["eigenvalues_rmt"]), float(N), places=2)
        for i in range(N):
            self.assertAlmostEqual(rmt["corr_rmt"][i][i], 1.0, places=9)
            for j in range(N):
                self.assertAlmostEqual(rmt["corr_rmt"][i][j], rmt["corr_rmt"][j][i], places=9)
                self.assertGreaterEqual(rmt["corr_rmt"][i][j], -1.0)
                self.assertLessEqual(rmt["corr_rmt"][i][j], 1.0)
        # Bulk de bruit aplati à une valeur constante
        n_sig = rmt["n_signal_factors"]
        bulk = rmt["eigenvalues_rmt"][n_sig:]
        self.assertTrue(all(abs(x - bulk[0]) < 1e-4 for x in bulk))

    def test_nco_zero_and_single_sector_avoidance(self) -> None:
        cov = [[0.04 if i == j else 0.01 for j in range(4)] for i in range(4)]
        corr = [[1.0 if i == j else 0.25 for j in range(4)] for i in range(4)]

        res_zero = nested_clustered_optimization(cov, corr, [1.0, 1.0, 1.0, 1.0], active_indices=[], total_budget=0.8)
        self.assertEqual(sum(res_zero["weights"]), 0.0)
        self.assertIsNone(res_zero["dr"])
        self.assertEqual(res_zero["n_eff_rc"], 0.0)

        res_one = nested_clustered_optimization(cov, corr, [0.0, 0.0, 1.2, 0.0], active_indices=[2], total_budget=0.65)
        self.assertAlmostEqual(res_one["weights"][2], 0.65, places=9)
        self.assertEqual(sum(res_one["weights"]), 0.65)
        self.assertEqual(res_one["dr"], 1.0)
        self.assertEqual(res_one["n_eff_rc"], 1.0)

    def test_nco_anti_cluster_ia_breaks_collinear_clones(self) -> None:
        # 5 clones IA quasi-colinéaires (rho=0.95) + 1 secteur défensif indépendant (rho=0.05)
        # À conviction égale, une allocation brute donne 5/6 = 83.3 % au cluster IA et 16.7 % au défensif.
        # NCO doit détecter les 2 clusters, écraser le poids cumulé du cluster IA vers ~50 % et augmenter DR & N_eff(RC).
        N = 6
        vol = 0.02
        corr = [[1.0 if i == j else 0.05 for j in range(N)] for i in range(N)]
        for i in range(5):
            for j in range(5):
                if i != j:
                    corr[i][j] = 0.95
        cov = [[corr[i][j] * vol * vol for j in range(N)] for i in range(N)]
        conv = [1.0] * N

        res = nested_clustered_optimization(
            cov_rmt=cov,
            corr_rmt=corr,
            convictions=conv,
            active_indices=list(range(N)),
            n_signal_factors=1,
            total_budget=1.0,
        )
        w = res["weights"]
        ai_cluster_w = sum(w[:5])
        defensive_w = w[5]

        # Le poids total du cluster IA tombe bien en dessous des 83.3 % naïfs (autour de 50 %)
        self.assertAlmostEqual(sum(w), 1.0, places=6)
        self.assertLess(ai_cluster_w, 0.60)
        self.assertGreater(defensive_w, 0.40)

        # Comparer DR et N_eff(RC) de NCO vs poids bruts naïfs (1/6 chacun)
        w_raw = [1.0 / N] * N
        sig_raw = [sum(cov[i][j] * w_raw[j] for j in range(N)) for i in range(N)]
        var_raw = sum(w_raw[i] * sig_raw[i] for i in range(N))
        dr_raw = sum(w_raw[i] * vol for i in range(N)) / math.sqrt(var_raw)
        self.assertGreater(res["dr"], dr_raw + 0.15)

    def test_nco_precomputed_clusters_and_neff_intra_vs_singleton(self) -> None:
        # 1 singleton défensif (vol=1.5 %, P50=0.18 %) vs 4 secteurs diversifiés (corr=0.35, vol=3.0 %, P50=0.80 %)
        # Avec budget de risque E[r]*(1-P_down) et N_eff_intra, le cluster diversifié à fort alpha domine nettement le singleton.
        N = 5
        vols = [0.015, 0.030, 0.030, 0.030, 0.030]
        corr = [[1.0 if i == j else (0.05 if i == 0 or j == 0 else 0.35) for j in range(N)] for i in range(N)]
        cov = [[corr[i][j] * vols[i] * vols[j] for j in range(N)] for i in range(N)]
        conv = [0.0018 * 0.80, 0.0080 * 0.80, 0.0080 * 0.80, 0.0080 * 0.80, 0.0080 * 0.80]
        clusters = [[0], [1, 2, 3, 4]]

        res = nested_clustered_optimization(
            cov_rmt=cov,
            corr_rmt=corr,
            convictions=conv,
            active_indices=[0, 1, 2, 3, 4],
            n_signal_factors=2,
            total_budget=1.0,
            precomputed_clusters=clusters,
        )
        w = res["weights"]
        self.assertAlmostEqual(sum(w), 1.0, places=6)
        # Solution analytique exacte Roncalli (w ∝ √b / σ) : le singleton défensif reste ~31 % (< 35 %) vs ~69 % (> 65 %)
        self.assertLess(w[0], 0.35)
        self.assertGreater(sum(w[1:]), 0.65)


if __name__ == "__main__":
    unittest.main()
