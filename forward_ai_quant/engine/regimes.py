"""Détection de régimes latents en temps réel (strictement causale, zéro look-ahead) :
1. Bayesian Online Changepoint Detection (BOCPD — Adams & MacKay, 2007) avec prédictive Student-t exacte.
2. Hidden Markov Model (HMM) Gaussien multivarié à 3 états avec ré-estimation périodique causale
   et filtrage forward strict P(S_t = k | y_{1:t}) (JAMAIS de lissage arrière / Viterbi futur).
"""

from __future__ import annotations

import math
from typing import Any, Sequence

from forward_ai_quant.engine.math_core import clamp, is_num, student_t_logpdf


def run_bocpd(
    series: Sequence[float | None],
    hazard_rate: float = 1.0 / 60.0,  # 1 trimestre boursier (définition calendaire, zéro seuil magique)
    max_run_length: int = 126,
) -> dict[str, list[float]]:
    """Bayesian Online Changepoint Detection (Adams & MacKay, 2007) — modèle conjugué Normal-Inverse-Gamma.
    Renvoie à chaque séance t :
      - cp_prob_1d : P(r_t = 0 | y_{1:t}) (probabilité de rupture le jour même)
      - cp_prob_3d : P(r_t <= 3 | y_{1:t}) (probabilité de rupture sur les 1 à 3 dernières séances)
      - expected_run_length : E[r_t | y_{1:t}]
    """
    n = len(series)
    cp1 = [0.0] * n
    cp3 = [0.0] * n
    erl = [0.0] * n

    # Hyperparamètres a priori faiblement informatifs sur série normalisée N(0, 1)
    mu0 = 0.0
    kappa0 = 1.0
    alpha0 = 1.5
    beta0 = 1.0

    # Pré-calcul des constantes Student-t par run-length r (élimine 200 000 appels lgamma)
    t_const = [0.0] * (max_run_length + 2)
    t_half_dfp1 = [0.0] * (max_run_length + 2)
    t_inv_df = [0.0] * (max_run_length + 2)
    for r in range(max_run_length + 2):
        df = 2.0 * (alpha0 + 0.5 * r)
        t_const[r] = math.lgamma(0.5 * (df + 1.0)) - math.lgamma(0.5 * df) - 0.5 * math.log(df * math.pi)
        t_half_dfp1[r] = 0.5 * (df + 1.0)
        t_inv_df[r] = 1.0 / df

    # Distribution courante sur les run-lengths r = 0..R
    run_probs = [1.0]
    mus = [mu0]
    kappas = [kappa0]
    alphas = [alpha0]
    betas = [beta0]

    for t in range(n):
        x = series[t]
        if not is_num(x):
            cp1[t] = cp1[t - 1] if t > 0 else 0.0
            cp3[t] = cp3[t - 1] if t > 0 else 0.0
            erl[t] = erl[t - 1] if t > 0 else 0.0
            continue
        fx = float(x)
        m = len(run_probs)

        log_pred = [0.0] * m
        max_lp = -1e18
        for r in range(m):
            kr = kappas[r]
            ar = alphas[r]
            sc = math.sqrt(max(1e-12, betas[r] * (kr + 1.0) / (ar * kr)))
            z = (fx - mus[r]) / sc
            lp = t_const[r] - math.log(sc) - t_half_dfp1[r] * math.log1p(z * z * t_inv_df[r])
            log_pred[r] = lp
            if lp > max_lp:
                max_lp = lp

        new_probs = [0.0] * (m + 1)
        cp_mass = 0.0
        one_minus_h = 1.0 - hazard_rate
        for r in range(m):
            w = run_probs[r] * math.exp(log_pred[r] - max_lp)
            cp_mass += w * hazard_rate
            new_probs[r + 1] = w * one_minus_h
        new_probs[0] = cp_mass

        tot = sum(new_probs)
        if tot <= 1e-30:
            new_probs = [1.0] + [0.0] * m
        else:
            inv_tot = 1.0 / tot
            new_probs = [p * inv_tot for p in new_probs]

        if len(new_probs) > max_run_length + 1:
            tail = sum(new_probs[max_run_length + 1 :])
            new_probs = new_probs[: max_run_length + 1]
            new_probs[-1] += tail

        lim = min(m, max_run_length)
        next_mus = [mu0] * (lim + 1)
        next_kappas = [kappa0] * (lim + 1)
        next_alphas = [alpha0] * (lim + 1)
        next_betas = [beta0] * (lim + 1)
        for r in range(lim):
            k_old = kappas[r]
            m_old = mus[r]
            k_new = k_old + 1.0
            diff = fx - m_old
            next_mus[r + 1] = (k_old * m_old + fx) / k_new
            next_kappas[r + 1] = k_new
            next_alphas[r + 1] = alphas[r] + 0.5
            next_betas[r + 1] = betas[r] + 0.5 * (k_old * diff * diff) / k_new

        run_probs = new_probs
        mus = next_mus
        kappas = next_kappas
        alphas = next_alphas
        betas = next_betas

        cp1[t] = clamp(run_probs[0], 0.0, 1.0)
        cp3[t] = clamp(sum(run_probs[: min(4, len(run_probs))]), 0.0, 1.0)
        erl[t] = sum(r * p for r, p in enumerate(run_probs))

    return {"cp_prob_1d": cp1, "cp_prob_3d": cp3, "expected_run_length": erl}


def _gauss_diag_logpdf(x: Sequence[float], mu: Sequence[float], var: Sequence[float]) -> float:
    s = 0.0
    for xi, mi, vi in zip(x, mu, var):
        v = 0.08 if vi < 0.08 else vi
        diff = xi - mi
        s += -0.5 * (math.log(6.283185307179586 * v) + (diff * diff) / v)
    return s


def _fit_hmm3_em(obs: list[list[float]], n_iter: int = 6) -> tuple[list[float], list[list[float]], list[list[float]], list[list[float]]]:
    """Baum-Welch EM causal déroulé pour K=3 sur fenêtre passée (<= 504 séances les plus récentes)."""
    if len(obs) > 504:
        obs = obs[-504:]
    T = len(obs)
    D = len(obs[0])
    scores = [sum(row) / D for row in obs]
    s_sorted = sorted(scores)
    q1 = s_sorted[T // 3]
    q2 = s_sorted[(2 * T) // 3]

    b0, b1, b2 = [], [], []
    for row, sc in zip(obs, scores):
        if sc <= q1:
            b0.append(row)
        elif sc <= q2:
            b1.append(row)
        else:
            b2.append(row)

    means: list[list[float]] = []
    variances: list[list[float]] = []
    for b in (b0 or obs, b1 or obs, b2 or obs):
        lb = len(b)
        mk = [sum(r[d] for r in b) / lb for d in range(D)]
        vk = [max(0.20, sum((r[d] - mk[d]) ** 2 for r in b) / max(1, lb - 1)) for d in range(D)]
        means.append(mk)
        variances.append(vk)

    A = [[0.92, 0.06, 0.02], [0.05, 0.90, 0.05], [0.02, 0.08, 0.90]]
    pi = [1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0]

    for _ in range(n_iter):
        # Pré-calcul des constantes de log-densité par état
        log_c = [sum(-0.5 * math.log(6.283185307179586 * max(0.08, variances[k][d])) for d in range(D)) for k in range(3)]
        inv_2v = [[0.5 / max(0.08, variances[k][d]) for d in range(D)] for k in range(3)]
        m0, m1, m2 = means[0], means[1], means[2]
        iv0, iv1, iv2 = inv_2v[0], inv_2v[1], inv_2v[2]
        lc0, lc1, lc2 = log_c[0], log_c[1], log_c[2]

        B0 = [0.0] * T
        B1 = [0.0] * T
        B2 = [0.0] * T
        for t in range(T):
            r = obs[t]
            lp0 = lc0
            lp1 = lc1
            lp2 = lc2
            for d in range(D):
                rd = r[d]
                d0 = rd - m0[d]
                d1 = rd - m1[d]
                d2 = rd - m2[d]
                lp0 -= d0 * d0 * iv0[d]
                lp1 -= d1 * d1 * iv1[d]
                lp2 -= d2 * d2 * iv2[d]
            ml = lp0 if lp0 >= lp1 and lp0 >= lp2 else (lp1 if lp1 >= lp2 else lp2)
            B0[t] = math.exp(lp0 - ml)
            B1[t] = math.exp(lp1 - ml)
            B2[t] = math.exp(lp2 - ml)

        a00, a01, a02 = A[0]
        a10, a11, a12 = A[1]
        a20, a21, a22 = A[2]

        al0 = [0.0] * T
        al1 = [0.0] * T
        al2 = [0.0] * T
        inv_sc = [1.0] * T

        x0, x1, x2 = pi[0] * B0[0], pi[1] * B1[0], pi[2] * B2[0]
        s0 = max(1e-30, x0 + x1 + x2)
        inv_sc[0] = 1.0 / s0
        al0[0], al1[0], al2[0] = x0 * inv_sc[0], x1 * inv_sc[0], x2 * inv_sc[0]

        for t in range(1, T):
            p0, p1, p2 = al0[t - 1], al1[t - 1], al2[t - 1]
            x0 = (p0 * a00 + p1 * a10 + p2 * a20) * B0[t]
            x1 = (p0 * a01 + p1 * a11 + p2 * a21) * B1[t]
            x2 = (p0 * a02 + p1 * a12 + p2 * a22) * B2[t]
            st = max(1e-30, x0 + x1 + x2)
            isc = 1.0 / st
            inv_sc[t] = isc
            al0[t], al1[t], al2[t] = x0 * isc, x1 * isc, x2 * isc

        be0 = [1.0] * T
        be1 = [1.0] * T
        be2 = [1.0] * T
        for t in range(T - 2, -1, -1):
            isc = inv_sc[t + 1]
            c0 = B0[t + 1] * be0[t + 1] * isc
            c1 = B1[t + 1] * be1[t + 1] * isc
            c2 = B2[t + 1] * be2[t + 1] * isc
            be0[t] = a00 * c0 + a01 * c1 + a02 * c2
            be1[t] = a10 * c0 + a11 * c1 + a12 * c2
            be2[t] = a20 * c0 + a21 * c1 + a22 * c2

        g0 = [0.0] * T
        g1 = [0.0] * T
        g2 = [0.0] * T
        xi = [[1e-3, 1e-3, 1e-3], [1e-3, 1e-3, 1e-3], [1e-3, 1e-3, 1e-3]]
        w0 = w1 = w2 = 1e-6

        for t in range(T):
            u0, u1, u2 = al0[t] * be0[t], al1[t] * be1[t], al2[t] * be2[t]
            gs = u0 + u1 + u2
            if gs > 1e-30:
                ig = 1.0 / gs
                g0[t], g1[t], g2[t] = u0 * ig, u1 * ig, u2 * ig
            else:
                g0[t] = g1[t] = g2[t] = 1.0 / 3.0
            w0 += g0[t]
            w1 += g1[t]
            w2 += g2[t]
            if t < T - 1:
                c0, c1, c2 = B0[t + 1] * be0[t + 1], B1[t + 1] * be1[t + 1], B2[t + 1] * be2[t + 1]
                t00, t01, t02 = al0[t] * a00 * c0, al0[t] * a01 * c1, al0[t] * a02 * c2
                t10, t11, t12 = al1[t] * a10 * c0, al1[t] * a11 * c1, al1[t] * a12 * c2
                t20, t21, t22 = al2[t] * a20 * c0, al2[t] * a21 * c1, al2[t] * a22 * c2
                dn = t00 + t01 + t02 + t10 + t11 + t12 + t20 + t21 + t22
                if dn > 1e-30:
                    idn = 1.0 / dn
                    xi[0][0] += t00 * idn; xi[0][1] += t01 * idn; xi[0][2] += t02 * idn
                    xi[1][0] += t10 * idn; xi[1][1] += t11 * idn; xi[1][2] += t12 * idn
                    xi[2][0] += t20 * idn; xi[2][1] += t21 * idn; xi[2][2] += t22 * idn

        pi = [max(0.02, g0[0]), max(0.02, g1[0]), max(0.02, g2[0])]
        ps = sum(pi)
        pi = [x / ps for x in pi]
        for i in range(3):
            rs = sum(xi[i])
            A[i] = [xi[i][j] / rs for j in range(3)]
        for k, gk, wk in ((0, g0, w0), (1, g1, w1), (2, g2, w2)):
            mk = [sum(gk[t] * obs[t][d] for t in range(T)) / wk for d in range(D)]
            means[k] = mk
            variances[k] = [max(0.20, sum(gk[t] * (obs[t][d] - mk[d]) ** 2 for t in range(T)) / wk) for d in range(D)]

    order = sorted(range(3), key=lambda k: sum(means[k]) / D)
    pi = [pi[k] for k in order]
    means = [means[k] for k in order]
    variances = [variances[k] for k in order]
    A = [[A[order[i]][order[j]] for j in range(3)] for i in range(3)]
    return pi, A, means, variances


def run_causal_regimes(
    regional_features: dict[str, Any],
    n_sessions: int,
    refit_every: int = 20,  # Mensuel (définition calendaire)
) -> dict[str, list[Any]]:
    """Exécute conjointement BOCPD (rupture temps réel) + HMM Causal 3 états sur les signaux Forward."""
    by_key = regional_features["by_key"]
    # Facteurs de stress forward (positifs = stress accru)
    stress_keys = [
        k for k in ("iv_term_slope", "hy_default_pressure", "rate_discount_shock", "vvix_volvol", "cor3m_implied", "v2x_level")
        if k in by_key
    ]
    if not stress_keys:
        stress_keys = list(by_key.keys())[:3]

    # Matrice d'observations multivariée (n x D) et composite scalaire pour BOCPD
    D = max(1, len(stress_keys))
    obs: list[list[float] | None] = [None] * n_sessions
    composite: list[float | None] = [None] * n_sessions

    for t in range(n_sessions):
        vec: list[float] = []
        for k in stress_keys:
            zv = by_key[k]["z"][t]
            if is_num(zv):
                vec.append(clamp(float(zv), -4.0, 4.0))
        if len(vec) == D:
            obs[t] = vec
            composite[t] = sum(vec) / D

    bocpd = run_bocpd(composite, hazard_rate=1.0 / 60.0)

    # HMM filtrage strictement causal : paramètres ré-estimés uniquement sur passé <= t
    p0 = [1.0 / 3.0] * n_sessions
    p1 = [1.0 / 3.0] * n_sessions
    p2 = [1.0 / 3.0] * n_sessions
    state_id = [0] * n_sessions

    pi = [0.6, 0.3, 0.1]
    A = [[0.92, 0.06, 0.02], [0.05, 0.90, 0.05], [0.02, 0.08, 0.90]]
    means = [[-0.6] * D, [0.1] * D, [1.1] * D]
    variances = [[0.5] * D, [0.6] * D, [0.9] * D]
    alpha_cur = list(pi)
    valid_history: list[list[float]] = []

    for t in range(n_sessions):
        row = obs[t]
        if row is None:
            p0[t], p1[t], p2[t] = alpha_cur[0], alpha_cur[1], alpha_cur[2]
            state_id[t] = max(range(3), key=lambda k: alpha_cur[k])
            continue

        # Ré-estimation strictement causale sur l'historique AVANT t (sans t!)
        if len(valid_history) >= 90 and (len(valid_history) == 90 or len(valid_history) % refit_every == 0):
            pi, A, means, variances = _fit_hmm3_em(valid_history, n_iter=10)

        # Étape de filtrage forward exacte au jour t
        pred_state = [sum(alpha_cur[i] * A[i][j] for i in range(3)) for j in range(3)]
        lps = [_gauss_diag_logpdf(row, means[k], variances[k]) for k in range(3)]
        ml = max(lps)
        likes = [math.exp(lp - ml) for lp in lps]
        unnorm = [pred_state[k] * likes[k] for k in range(3)]
        s = sum(unnorm)
        alpha_cur = [x / s for x in unnorm] if s > 1e-30 else [1.0 / 3.0] * 3

        p0[t], p1[t], p2[t] = alpha_cur[0], alpha_cur[1], alpha_cur[2]
        state_id[t] = max(range(3), key=lambda k: alpha_cur[k])
        valid_history.append(row)

    return {
        "stress_composite": [round(v, 4) if v is not None else None for v in composite],
        "cp_prob_1d": bocpd["cp_prob_1d"],
        "cp_prob_3d": bocpd["cp_prob_3d"],
        "expected_run_length": bocpd["expected_run_length"],
        "hmm_p0": p0,
        "hmm_p1": p1,
        "hmm_p2": p2,
        "hmm_state": state_id,
    }
