"""Anti-Cluster IA Niveau 5 :
1. Random Matrix Theory (Loi de Marchenko-Pastur) — séparation exacte des facteurs structurels
   (Marché + Cluster IA) du bruit pur d'estimation sur la matrice 22×22 synchrone 5 jours.
2. Nested Clustered Optimization (NCO — López de Prado, 2019) — clustering hiérarchique de Ward
   sur la matrice débruitée RMT, allocation intra-cluster puis inter-cluster pondérée par conviction.
"""

from __future__ import annotations

import math
from typing import Any, Sequence

from forward_ai_quant.engine.math_core import cholesky_solve, clamp, jacobi_eigen_symmetric


def sample_cov_and_corr(rows: Sequence[Sequence[float]]) -> tuple[list[list[float]], list[list[float]], list[float]]:
    """Matrice de covariance et de corrélation empirique sur T×N observations."""
    T = len(rows)
    N = len(rows[0]) if T > 0 else 0
    if T < 3 or N == 0:
        eye = [[1.0 if i == j else 0.0 for j in range(N)] for i in range(N)]
        return eye, eye, [0.01] * N

    means = [sum(rows[t][i] for t in range(T)) / T for i in range(N)]
    cov = [[0.0] * N for _ in range(N)]
    inv_df = 1.0 / max(1, T - 1)
    for i in range(N):
        mi = means[i]
        for j in range(i, N):
            mj = means[j]
            s = sum((rows[t][i] - mi) * (rows[t][j] - mj) for t in range(T)) * inv_df
            cov[i][j] = s
            cov[j][i] = s

    stds = [math.sqrt(max(1e-10, cov[i][i])) for i in range(N)]
    corr = [[0.0] * N for _ in range(N)]
    for i in range(N):
        corr[i][i] = 1.0
        for j in range(i + 1, N):
            c = clamp(cov[i][j] / (stds[i] * stds[j]), -0.9999, 0.9999)
            corr[i][j] = c
            corr[j][i] = c
    return cov, corr, stds


def marchenko_pastur_denoise(
    rows: Sequence[Sequence[float]],
    horizon: int = 5,
) -> dict[str, Any]:
    """Débruitage spectral exact par Random Matrix Theory (Marchenko-Pastur, López de Prado 2020).
    - Calcule T_eff = max(N + 2, T / horizon) ou ajustement d'autocorrélation 5j.
    - Estime la variance du bulk de bruit σ² et la borne supérieure λ_+ = σ² (1 + √q)².
    - Préserve exactement les valeurs propres signal (λ_i > λ_+) et remplace le bulk de bruit
      par sa moyenne constante (trace préservée = N), puis reconstruit C_RMT SPD à diagonale unitaire.
    """
    T = len(rows)
    N = len(rows[0]) if T > 0 else 0
    cov_raw, corr_raw, stds = sample_cov_and_corr(rows)
    if N <= 1:
        return {
            "corr_raw": corr_raw,
            "corr_rmt": corr_raw,
            "cov_rmt": cov_raw,
            "stds": stds,
            "eigenvalues_raw": [1.0] * N,
            "eigenvalues_rmt": [1.0] * N,
            "lambda_plus": 1.0,
            "sigma2_noise": 1.0,
            "n_signal_factors": N,
            "signal_variance_share": 1.0,
            "pc1_absorption": 1.0,
            "avg_corr": 0.0,
        }

    evals, evecs = jacobi_eigen_symmetric(corr_raw)
    evals = [max(1e-8, ev) for ev in evals]

    # Ratio q = N / T_eff (en tenant compte du recouvrement des rendements 5j : facteur √horizon)
    t_eff = max(float(N) + 2.0, float(T) / max(1.0, math.sqrt(float(horizon))))
    q = float(N) / t_eff

    # Ajustement auto-cohérent de la variance de bruit σ² (point fixe Marchenko-Pastur)
    sigma2 = 1.0
    n_sig = 1
    lambda_plus = (1.0 + math.sqrt(q)) ** 2
    for _ in range(6):
        lambda_plus = sigma2 * (1.0 + math.sqrt(q)) ** 2
        sig_eigs = [ev for ev in evals if ev > lambda_plus]
        n_sig = max(1, min(N - 1, len(sig_eigs)))
        bulk_sum = sum(evals[n_sig:])
        sigma2 = clamp(bulk_sum / max(1, N - n_sig), 0.05, 1.0)
    lambda_plus = sigma2 * (1.0 + math.sqrt(q)) ** 2
    n_sig = max(1, min(N - 1, sum(1 for ev in evals if ev > lambda_plus)))

    # Remplacement constant du bulk de bruit (préserve exactement la trace = N)
    bulk_mean = max(1e-4, sum(evals[n_sig:]) / max(1, N - n_sig))
    evals_clean = list(evals[:n_sig]) + [bulk_mean] * (N - n_sig)

    # Reconstruction C_clean = V diag(evals_clean) V^T puis re-normalisation corrélation unitaire
    c_tmp = [[0.0] * N for _ in range(N)]
    for k in range(N):
        ek = evals_clean[k]
        vk = evecs[k]
        for i in range(N):
            vki = ek * vk[i]
            ci = c_tmp[i]
            for j in range(i, N):
                ci[j] += vki * vk[j]
    for i in range(N):
        for j in range(i + 1, N):
            c_tmp[j][i] = c_tmp[i][j]

    diag_sqrt = [math.sqrt(max(1e-8, c_tmp[i][i])) for i in range(N)]
    corr_rmt = [[0.0] * N for _ in range(N)]
    cov_rmt = [[0.0] * N for _ in range(N)]
    pair_sum = 0.0
    pair_cnt = 0
    for i in range(N):
        corr_rmt[i][i] = 1.0
        cov_rmt[i][i] = stds[i] * stds[i]
        for j in range(i + 1, N):
            val = clamp(c_tmp[i][j] / (diag_sqrt[i] * diag_sqrt[j]), -0.999, 0.999)
            corr_rmt[i][j] = val
            corr_rmt[j][i] = val
            cv = val * stds[i] * stds[j]
            cov_rmt[i][j] = cv
            cov_rmt[j][i] = cv
            pair_sum += val
            pair_cnt += 1

    trace_raw = sum(evals)
    sig_share = sum(evals[:n_sig]) / max(1e-9, trace_raw)
    pc1 = evals[0] / max(1e-9, trace_raw)

    return {
        "corr_raw": corr_raw,
        "corr_rmt": corr_rmt,
        "cov_rmt": cov_rmt,
        "stds": stds,
        "eigenvalues_raw": [round(x, 4) for x in evals],
        "eigenvalues_rmt": [round(x, 4) for x in evals_clean],
        "lambda_plus": round(lambda_plus, 4),
        "sigma2_noise": round(sigma2, 4),
        "n_signal_factors": int(n_sig),
        "signal_variance_share": round(sig_share, 4),
        "pc1_absorption": round(pc1, 4),
        "avg_corr": round(pair_sum / max(1, pair_cnt), 4),
    }


def _ward_cluster_partition(corr: Sequence[Sequence[float]], n_clusters: int) -> list[list[int]]:
    """Clustering hiérarchique agglomératif de Ward sur distance corrélationnelle d_ij = sqrt(0.5*(1 - rho_ij))."""
    n = len(corr)
    n_clusters = max(1, min(n, n_clusters))
    if n_clusters == 1:
        return [list(range(n))]
    if n_clusters == n:
        return [[i] for i in range(n)]

    # Coordonnées dans l'espace métrique de distance (matrice de distance exacte)
    dist = [[math.sqrt(max(0.0, 0.5 * (1.0 - corr[i][j]))) for j in range(n)] for i in range(n)]
    clusters: list[list[int]] = [[i] for i in range(n)]

    def ward_cost(c1: list[int], c2: list[int]) -> float:
        # Distance de Ward exacte entre deux clusters via distances par paires (théorème de Huygens)
        n1, n2 = len(c1), len(c2)
        s12 = sum(dist[i][j] ** 2 for i in c1 for j in c2) / (n1 * n2)
        s11 = (sum(dist[i][j] ** 2 for i in c1 for j in c1) / (n1 * n1)) if n1 > 1 else 0.0
        s22 = (sum(dist[i][j] ** 2 for i in c2 for j in c2) / (n2 * n2)) if n2 > 1 else 0.0
        return (n1 * n2 / (n1 + n2)) * max(0.0, s12 - 0.5 * s11 - 0.5 * s22)

    while len(clusters) > n_clusters:
        best_cost = 1e18
        best_pair = (0, 1)
        m = len(clusters)
        for a in range(m):
            for b in range(a + 1, m):
                c = ward_cost(clusters[a], clusters[b])
                if c < best_cost:
                    best_cost = c
                    best_pair = (a, b)
        a, b = best_pair
        merged = clusters[a] + clusters[b]
        clusters = [clusters[k] for k in range(m) if k not in (a, b)] + [merged]

    return clusters


def _long_only_minvar_or_conv_weights(
    cov_sub: list[list[float]],
    conv_sub: list[float],
    max_iter: int = 35,
    tol: float = 1e-6,
) -> list[float]:
    """Solveur exact Spinu/Roncalli Conviction Risk-Budgeting sur covariance RMT :
    Garantit u_i > 0, sum(u) = 1 et RC_i = b_i (aucune solution de coin instable!).
    """
    m = len(conv_sub)
    if m == 1:
        return [1.0]

    b_raw = [max(1e-6, c) for c in conv_sub]
    sb = sum(b_raw)
    budgets = [x / sb for x in b_raw]

    # Initialisation inverse-vol × budget
    x = [budgets[i] / math.sqrt(max(1e-10, cov_sub[i][i])) for i in range(m)]
    for _ in range(max_iter):
        max_diff = 0.0
        for i in range(m):
            a_ii = max(1e-10, cov_sub[i][i])
            c_i = sum(cov_sub[i][j] * x[j] for j in range(m) if j != i)
            disc = c_i * c_i + 4.0 * a_ii * budgets[i]
            x_new = (-c_i + math.sqrt(max(0.0, disc))) / (2.0 * a_ii)
            x_new = max(1e-9, x_new)
            diff = abs(x_new - x[i])
            if diff > max_diff:
                max_diff = diff
            x[i] = x_new
        if max_diff < tol:
            break
    sx = sum(x)
    return [v / sx for v in x] if sx > 1e-12 else [1.0 / m] * m


def ward_cluster_rmt(corr_rmt: Sequence[Sequence[float]], n_signal_factors: int) -> list[list[int]]:
    """Calcule la partition structurelle de Ward sur la matrice 22×22 débruitée RMT."""
    n = len(corr_rmt)
    n_clusters = max(2, min(n, max(2, n_signal_factors + 1)))
    return _ward_cluster_partition(corr_rmt, n_clusters)


def nested_clustered_optimization(
    cov_rmt: Sequence[Sequence[float]],
    corr_rmt: Sequence[Sequence[float]],
    convictions: Sequence[float],
    active_indices: Sequence[int],
    n_signal_factors: int = 3,
    total_budget: float = 1.0,
    precomputed_clusters: Sequence[Sequence[int]] | None = None,
) -> dict[str, Any]:
    """Nested Clustered Optimization (NCO — López de Prado, 2019) sur les secteurs actifs (0 à 22).
    Brise structurellement les clusters corrélés (comme le Cluster IA cross-GICS) tout en respectant
    strictement l'évitement total (0 % si active_indices est vide).
    """
    N = len(cov_rmt)
    weights = [0.0] * N
    risk_contribs = [0.0] * N

    k_act = len(active_indices)
    if k_act == 0 or total_budget <= 1e-9:
        return {
            "weights": weights,
            "risk_contribs": risk_contribs,
            "clusters": [],
            "cluster_of_sector": [-1] * N,
            "dr": None,
            "n_eff_weights": 0.0,
            "n_eff_rc": 0.0,
        }

    if k_act == 1:
        idx0 = active_indices[0]
        weights[idx0] = total_budget
        risk_contribs[idx0] = 1.0
        cl_map = [-1] * N
        cl_map[idx0] = 0
        return {
            "weights": weights,
            "risk_contribs": risk_contribs,
            "clusters": [[idx0]],
            "cluster_of_sector": cl_map,
            "dr": 1.0,
            "n_eff_weights": 1.0,
            "n_eff_rc": 1.0,
        }

    # Sous-matrices actives
    sub_corr = [[corr_rmt[i][j] for j in active_indices] for i in active_indices]
    sub_cov = [[cov_rmt[i][j] for j in active_indices] for i in active_indices]
    sub_conv = [max(1e-6, convictions[i]) for i in active_indices]

    # Partition structurelle RMT (évite le churn de re-clustering quotidien quand 1 secteur passe à 0 %)
    if precomputed_clusters is not None:
        pos_of_glob = {g: pos for pos, g in enumerate(active_indices)}
        local_clusters = [
            [pos_of_glob[g] for g in cl if g in pos_of_glob]
            for cl in precomputed_clusters
        ]
        local_clusters = [cl for cl in local_clusters if cl]
        if not local_clusters:
            n_clusters = max(2, min(k_act, max(2, n_signal_factors + 1)))
            local_clusters = _ward_cluster_partition(sub_corr, n_clusters)
    else:
        n_clusters = max(2, min(k_act, max(2, n_signal_factors + 1)))
        local_clusters = _ward_cluster_partition(sub_corr, n_clusters)

    # Étape 1 : Allocation Intra-Cluster (chaque cluster = 1 facteur réduit)
    M = len(local_clusters)
    W_intra = [[0.0] * M for _ in range(k_act)]
    cluster_conv = [0.0] * M
    for m_idx, members in enumerate(local_clusters):
        c_cov = [[sub_cov[a][b] for b in members] for a in members]
        c_conv = [sub_conv[a] for a in members]
        w_in = _long_only_minvar_or_conv_weights(c_cov, c_conv)
        for pos, loc_i in enumerate(members):
            W_intra[loc_i][m_idx] = w_in[pos]
        # Nombre effectif exact de paris indépendants intra-cluster : N_eff = k / (1 + (k - 1) * ρ̄_m)
        # -> 5 clones IA (ρ̄ = 0,95) valent 1,04 pari (écrasés!), tandis que 6 secteurs diversifiés (ρ̄ = 0,40) valent 2,0 paris
        km = len(members)
        if km == 1:
            n_eff_intra = 1.0
        else:
            pair_corr = [sub_corr[members[a]][members[b]] for a in range(km) for b in range(a + 1, km)]
            rho_bar = clamp(sum(pair_corr) / max(1, len(pair_corr)), 0.0, 0.999)
            n_eff_intra = km / (1.0 + (km - 1.0) * rho_bar)
        # Conviction pondérée du cluster × paris indépendants effectifs (évite qu'un singleton défensif écrase 6 secteurs)
        cl_conv_val = sum(w_in[pos] * c_conv[pos] for pos in range(km))
        cluster_conv[m_idx] = cl_conv_val * n_eff_intra

    # Étape 2 : Matrice de covariance réduite des clusters Σ_cl = W_intra^T Σ_sub W_intra
    cov_cl = [[0.0] * M for _ in range(M)]
    for m1 in range(M):
        for m2 in range(m1, M):
            s = 0.0
            for a in local_clusters[m1]:
                wa = W_intra[a][m1]
                for b in local_clusters[m2]:
                    s += wa * sub_cov[a][b] * W_intra[b][m2]
            cov_cl[m1][m2] = s
            cov_cl[m2][m1] = s

    # Allocation Inter-Cluster (poids sur chaque cluster)
    w_inter = _long_only_minvar_or_conv_weights(cov_cl, cluster_conv)

    # Poids finaux NCO normalisés à total_budget
    u_active = [0.0] * k_act
    for loc_i in range(k_act):
        u_active[loc_i] = sum(W_intra[loc_i][m_idx] * w_inter[m_idx] for m_idx in range(M))
    su = sum(u_active)
    u_active = [x / su for x in u_active] if su > 1e-12 else [1.0 / k_act] * k_act

    for pos, glob_i in enumerate(active_indices):
        weights[glob_i] = u_active[pos] * total_budget

    # Diagnostics exacts : DR, N_eff(poids), N_eff(RC), Contributions au Risque
    # σ_p et marginal risk sur poids unitaires u_active
    sig_u = [sum(sub_cov[a][b] * u_active[b] for b in range(k_act)) for a in range(k_act)]
    port_var = max(1e-12, sum(u_active[a] * sig_u[a] for a in range(k_act)))
    port_vol = math.sqrt(port_var)
    weighted_vol = sum(u_active[a] * math.sqrt(max(1e-12, sub_cov[a][a])) for a in range(k_act))
    dr = max(1.0, weighted_vol / port_vol)

    rc_active = [(u_active[a] * sig_u[a]) / port_var for a in range(k_act)]
    for pos, glob_i in enumerate(active_indices):
        risk_contribs[glob_i] = rc_active[pos]

    n_eff_w = 1.0 / max(1e-12, sum(u * u for u in u_active))
    rc_pos = [max(0.0, r) for r in rc_active]
    s_rc = sum(rc_pos)
    rc_norm = [r / s_rc for r in rc_pos] if s_rc > 1e-12 else [1.0 / k_act] * k_act
    n_eff_rc = 1.0 / max(1e-12, sum(r * r for r in rc_norm))

    global_clusters = [[active_indices[loc_i] for loc_i in mem] for mem in local_clusters]
    cl_map = [-1] * N
    for c_idx, mem in enumerate(global_clusters):
        for g_i in mem:
            cl_map[g_i] = c_idx

    return {
        "weights": weights,
        "risk_contribs": risk_contribs,
        "clusters": global_clusters,
        "cluster_of_sector": cl_map,
        "dr": round(dr, 4),
        "n_eff_weights": round(n_eff_w, 3),
        "n_eff_rc": round(n_eff_rc, 3),
    }
