"""Validation Statistique Anti-Illusion (López de Prado & Bailey) :
1. Purged & Embargoed K-Fold CV (purge les chevauchements d'horizon H + embargo).
2. Deflated Sharpe Ratio (DSR — Bailey & López de Prado, 2014) ajusté de skewness, kurtosis et N essais.
3. Probability of Backtest Overfitting (PBO via CSCV — Bailey et al., 2017) sur S=8 blocs (70 combinaisons).
4. Audit de Calibration Conformal (couverture réelle [P10, P90] vs cible 80 % + Brier Score Triple-Barrier).
"""

from __future__ import annotations

import itertools
import math
from typing import Any, Sequence

from forward_ai_quant.engine.math_core import clamp, norm_cdf, norm_inv

EULER_GAMMA = 0.5772156649015329


def purged_embargoed_cv_splits(
    n_samples: int,
    n_splits: int = 5,
    horizon: int = 5,
    embargo_pct: float = 0.01,
) -> list[tuple[list[int], list[int]]]:
    """Génère les plis Purged & Embargoed K-Fold CV (López de Prado, Ch. 7)."""
    if n_samples < n_splits * 4:
        return []
    fold_size = n_samples // n_splits
    embargo = max(horizon, int(math.ceil(n_samples * embargo_pct)))
    splits: list[tuple[list[int], list[int]]] = []

    for k in range(n_splits):
        val_start = k * fold_size
        val_end = n_samples if k == n_splits - 1 else (k + 1) * fold_size
        val_idx = list(range(val_start, val_end))
        # Purge avant val_start (intervalle [s, s+H] chevauchant val_start) + embargo après val_end
        train_idx = [
            i
            for i in range(n_samples)
            if (i + horizon < val_start) or (i >= val_end + embargo)
        ]
        splits.append((train_idx, val_idx))
    return splits


def compute_deflated_sharpe(
    daily_returns: Sequence[float],
    n_trials: int = 6,
) -> dict[str, float]:
    """Deflated Sharpe Ratio (Bailey & López de Prado, 2014) :
    Probabilité exacte que le vrai Sharpe soit > 0 après correction :
      - asymétrie (skewness γ3) et queues épaisses (kurtosis γ4) des rendements quotidiens ;
      - biais de sélection multiple sur n_trials configurations testées.
    """
    n = len(daily_returns)
    if n < 20:
        return {"sr_ann": 0.0, "sr0_ann": 0.0, "dsr_prob": 0.5, "skewness": 0.0, "kurtosis": 3.0, "n_trials": n_trials}

    mean_r = sum(daily_returns) / n
    diffs = [r - mean_r for r in daily_returns]
    var_r = sum(d * d for d in diffs) / max(1, n - 1)
    std_r = math.sqrt(max(1e-12, var_r))
    sr_daily = mean_r / std_r
    sr_ann = sr_daily * math.sqrt(252.0)

    # Moments d'ordre 3 (skewness) et 4 (kurtosis non-centrée, normale = 3.0)
    m3 = sum(d ** 3 for d in diffs) / n
    m4 = sum(d ** 4 for d in diffs) / n
    skew = clamp(m3 / max(1e-18, std_r ** 3), -10.0, 10.0)
    kurt = clamp(m4 / max(1e-18, std_r ** 4), 1.0, 40.0)

    # Borne maximale attendue sous H0 (n_trials essais indépendants) — Bailey & López de Prado Eq. (8)
    nt = max(1, int(n_trials))
    if nt == 1:
        sr0_daily = 0.0
    else:
        z1 = norm_inv(1.0 - 1.0 / nt)
        z2 = norm_inv(1.0 - 1.0 / (nt * math.e))
        # Écart-type du Sharpe quotidien sous H0 ≈ 1 / sqrt(n - 1)
        sr_std_null = 1.0 / math.sqrt(max(2, n - 1))
        sr0_daily = sr_std_null * ((1.0 - EULER_GAMMA) * z1 + EULER_GAMMA * z2)

    # Erreur standard exacte du Sharpe non-gaussien (Lo / Mertens)
    denom_inner = max(1e-6, 1.0 - skew * sr_daily + 0.25 * (kurt - 1.0) * sr_daily * sr_daily)
    z_stat = ((sr_daily - sr0_daily) * math.sqrt(max(1, n - 1))) / math.sqrt(denom_inner)
    dsr = norm_cdf(z_stat)

    return {
        "sr_ann": round(sr_ann, 3),
        "sr0_ann": round(sr0_daily * math.sqrt(252.0), 3),
        "dsr_prob": round(dsr, 4),
        "skewness": round(skew, 3),
        "kurtosis": round(kurt, 3),
        "n_trials": nt,
    }


def compute_pbo_cscv(
    strategy_return_matrix: Sequence[Sequence[float]],
    n_subperiods: int = 8,
) -> dict[str, Any]:
    """Probability of Backtest Overfitting (PBO) via Combinatorially Symmetric Cross-Validation
    (Bailey, Borwein, López de Prado & Zhu, 2017).
    Entrée : matrice M × T de rendements quotidiens de M variantes/configurations de la stratégie.
    Partitionne T en S=8 blocs égaux et teste les C(8, 4) = 70 combinaisons symétriques IS / OOS.
    PBO = P(la meilleure variante IS tombe sous la médiane OOS). Plus PBO est bas (< 30 %), plus l'alpha est robuste.
    """
    m_strats = len(strategy_return_matrix)
    if m_strats < 2:
        return {"pbo": 0.5, "n_combos": 0, "n_variants": m_strats, "median_oos_rank_pct": 50.0}

    T = min(len(row) for row in strategy_return_matrix)
    S = n_subperiods if (n_subperiods % 2 == 0 and T >= n_subperiods * 20) else 6
    if T < S * 10:
        return {"pbo": 0.5, "n_combos": 0, "n_variants": m_strats, "median_oos_rank_pct": 50.0}

    block_len = T // S
    # Pré-calcul somme & somme carrés par (stratégie, bloc) pour Sharpe O(1) par combinaison!
    blk_sum = [[0.0] * S for _ in range(m_strats)]
    blk_sq = [[0.0] * S for _ in range(m_strats)]
    for s_idx in range(m_strats):
        row = strategy_return_matrix[s_idx]
        for b in range(S):
            sub = row[b * block_len : (b + 1) * block_len]
            blk_sum[s_idx][b] = sum(sub)
            blk_sq[s_idx][b] = sum(r * r for r in sub)

    half = S // 2
    n_half = half * block_len
    all_blocks = set(range(S))

    def sharpe_of_blocks(s_idx: int, blocks: Sequence[int]) -> float:
        tot = sum(blk_sum[s_idx][b] for b in blocks)
        sq = sum(blk_sq[s_idx][b] for b in blocks)
        mu = tot / n_half
        var = max(1e-12, (sq / n_half) - mu * mu)
        return mu / math.sqrt(var)

    overfit_count = 0
    ranks_oos: list[float] = []
    n_combos = 0
    for is_blocks in itertools.combinations(range(S), half):
        oos_blocks = tuple(sorted(all_blocks.difference(is_blocks)))
        is_sharpes = [sharpe_of_blocks(i, is_blocks) for i in range(m_strats)]
        oos_sharpes = [sharpe_of_blocks(i, oos_blocks) for i in range(m_strats)]

        best_is = max(range(m_strats), key=lambda i: is_sharpes[i])
        # Rang relatif de best_is dans l'échantillon OOS (0 = pire, 1 = meilleur)
        better_or_eq = sum(1 for v in oos_sharpes if v <= oos_sharpes[best_is])
        rel_rank = better_or_eq / (m_strats + 1.0)
        ranks_oos.append(rel_rank)
        if rel_rank <= 0.5:
            overfit_count += 1
        n_combos += 1

    ranks_sorted = sorted(ranks_oos)
    med_rank = ranks_sorted[len(ranks_sorted) // 2] if ranks_sorted else 0.5
    return {
        "pbo": round(overfit_count / max(1, n_combos), 4),
        "n_combos": n_combos,
        "n_variants": m_strats,
        "median_oos_rank_pct": round(med_rank * 100.0, 1),
    }


def compute_calibration_audit(
    p10: Sequence[float],
    p90: Sequence[float],
    p_down: Sequence[float],
    fwd_ret: Sequence[float | None],
    tb_labels: Sequence[int | None],
    start_idx: int,
    end_idx: int,
) -> dict[str, Any]:
    """Vérifie honnêtement la calibration hors-échantillon :
    - Couverture empirique de [P10, P90] (cible théorique Conformal = 80 %)
    - Taux de dépassement queue gauche y < P10 (cible théorique = 10 %)
    - Brier Score de la probabilité Triple-Barrier vs référence naïve (climatologie)
    """
    n_cov = inside = below_p10 = above_p90 = 0
    n_brier = 0
    brier_sum = 0.0
    pos_rate_sum = 0.0

    for t in range(start_idx, end_idx + 1):
        y = fwd_ret[t]
        if y is not None:
            n_cov += 1
            if p10[t] <= y <= p90[t]:
                inside += 1
            if y < p10[t]:
                below_p10 += 1
            if y > p90[t]:
                above_p90 += 1
        lbl = tb_labels[t]
        if lbl is not None:
            actual_down = 1.0 if lbl == -1 else 0.0
            n_brier += 1
            brier_sum += (p_down[t] - actual_down) ** 2
            pos_rate_sum += actual_down

    brier = brier_sum / max(1, n_brier)
    base_p = pos_rate_sum / max(1, n_brier)
    brier_ref = base_p * (1.0 - base_p)
    brier_skill = 1.0 - (brier / max(1e-9, brier_ref)) if brier_ref > 1e-6 else 0.0

    return {
        "conformal_coverage_pct": round((inside / max(1, n_cov)) * 100.0, 1),
        "target_coverage_pct": 80.0,
        "left_tail_exceedance_pct": round((below_p10 / max(1, n_cov)) * 100.0, 1),
        "right_tail_exceedance_pct": round((above_p90 / max(1, n_cov)) * 100.0, 1),
        "brier_score": round(brier, 4),
        "brier_baseline": round(brier_ref, 4),
        "brier_skill_score": round(brier_skill, 4),
        "n_evaluated": n_cov,
    }
