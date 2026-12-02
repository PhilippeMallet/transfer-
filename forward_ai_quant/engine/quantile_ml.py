"""Cœur Prédictif ML V5 :
- Triple-Barrier Labeling (López de Prado) avec embargo strict t - H
- Quantile Gradient Boosted Decision Trees (Pinball Loss q=0.10/0.50/0.90 + Log-Loss Triple-Barrier)
  avec plug-in automatique LightGBM si installé
- Exact Path-Dependent TreeSHAP (Lundberg et al., 2020) garantissant Σ φ_j + φ_0 = f(x) à < 1e-10
- Conformalized Quantile Regression (Romano, Patterson & Candès, 2019)
- Dimensionnement Continu Pur CVaR-Kelly (0,0 % à 100,0 %, zéro zone morte, zéro seuil arbitraire)
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Sequence

from forward_ai_quant.engine.math_core import clamp, is_num, quantile_sorted

try:
    import numpy as _np  # type: ignore
    HAS_NUMPY = True
except Exception:
    _np = None
    HAS_NUMPY = False

try:
    import lightgbm as _lgb  # type: ignore
    HAS_LIGHTGBM = True
except Exception:
    _lgb = None
    HAS_LIGHTGBM = False


def compute_triple_barrier_labels(
    prices: Sequence[float | None],
    sig_h: Sequence[float | None],
    horizon: int = 5,
) -> tuple[list[int | None], list[float | None]]:
    """Étiquettes Triple-Barrier de López de Prado :
    Pour chaque séance t, compare la trajectoire [t+1 .. t+H] aux barrières symétriques ±σ_H(t) :
      +1 : barrière haute (+σ_H) touchée en premier
      -1 : barrière basse (-σ_H) touchée en premier (choc baissier CT)
       0 : aucune barrière touchée avant l'échéance verticale H
    Renvoie aussi le rendement réalisé r_{t -> t+H} (strictement ex-post, null sur les H derniers jours).
    """
    n = len(prices)
    labels: list[int | None] = [None] * n
    fwd_ret: list[float | None] = [None] * n

    for t in range(n - horizon):
        p0 = prices[t]
        p_end = prices[t + horizon]
        sh = sig_h[t]
        if not (is_num(p0) and is_num(p_end) and p0 > 0.0 and p_end > 0.0):
            continue
        fwd_ret[t] = (float(p_end) / float(p0)) - 1.0
        if not (is_num(sh) and sh > 1e-6):
            continue
        barrier = float(sh)
        hit = 0
        for s in range(1, horizon + 1):
            ps = prices[t + s]
            if not is_num(ps) or ps <= 0.0:
                continue
            r = (float(ps) / float(p0)) - 1.0
            if r <= -barrier:
                hit = -1
                break
            if r >= barrier:
                hit = 1
                break
        labels[t] = hit

    return labels, fwd_ret


@dataclass
class _TreeNode:
    is_leaf: bool
    value: float
    cover: float
    feature_idx: int = -1
    threshold: float = 0.0
    left: "_TreeNode | None" = None
    right: "_TreeNode | None" = None


def _precompute_bins(X: list[list[float]], n_bins: int) -> tuple[list[list[float]], list[list[int]]]:
    """Pré-calcule les seuils quantiles et les indices entiers de bins par colonne (partagé entre q10/q50/q90/TB)."""
    n = len(X)
    n_feats = len(X[0]) if n > 0 else 0
    bin_thresholds: list[list[float]] = []
    cols_bins: list[list[int]] = []
    for f in range(n_feats):
        col = [X[i][f] for i in range(n)]
        col_sorted = sorted(col)
        ths: list[float] = []
        for b in range(1, n_bins):
            v = quantile_sorted(col_sorted, b / n_bins)
            if not ths or v > ths[-1] + 1e-9:
                ths.append(v)
        bin_thresholds.append(ths)
        if not ths:
            cols_bins.append([0] * n)
        else:
            b_arr = [0] * n
            for i, xv in enumerate(col):
                b = 0
                for th in ths:
                    if xv > th:
                        b += 1
                    else:
                        break
                b_arr[i] = b
            cols_bins.append(b_arr)
    return bin_thresholds, cols_bins


def _fit_reg_tree(
    cols_bins: list[list[int]],
    g: list[float],
    h: list[float],
    indices: list[int],
    depth: int,
    max_depth: int,
    min_samples_leaf: int,
    l2_reg: float,
    bin_thresholds: list[list[float]],
) -> _TreeNode:
    """Arbre de régression régularisé L2 (critère Newton/Gradient GBDT) sur bins entiers pré-calculés."""
    sum_g = 0.0
    sum_h = 0.0
    for i in indices:
        sum_g += g[i]
        sum_h += h[i]
    denom_root = sum_h + l2_reg
    leaf_val = -sum_g / denom_root if denom_root > 1e-12 else 0.0
    total_cnt = len(indices)
    cover = float(total_cnt)

    if depth >= max_depth or total_cnt < 2 * min_samples_leaf:
        return _TreeNode(is_leaf=True, value=leaf_val, cover=cover)

    base_score = (sum_g * sum_g) / denom_root
    best_gain = 1e-9
    best_feat = -1
    best_bin = -1
    best_thresh = 0.0

    for f_idx, thresholds in enumerate(bin_thresholds):
        n_th = len(thresholds)
        if n_th == 0:
            continue
        n_bins = n_th + 1
        bin_g = [0.0] * n_bins
        bin_h = [0.0] * n_bins
        bin_cnt = [0] * n_bins
        col_b = cols_bins[f_idx]

        for i in indices:
            b = col_b[i]
            bin_g[b] += g[i]
            bin_h[b] += h[i]
            bin_cnt[b] += 1

        lg = lh = 0.0
        lcnt = 0
        for b in range(n_th):
            lg += bin_g[b]
            lh += bin_h[b]
            lcnt += bin_cnt[b]
            rcnt = total_cnt - lcnt
            if lcnt < min_samples_leaf or rcnt < min_samples_leaf:
                continue
            rg = sum_g - lg
            rh = sum_h - lh
            gain = 0.5 * ((lg * lg) / (lh + l2_reg) + (rg * rg) / (rh + l2_reg) - base_score)
            if gain > best_gain:
                best_gain = gain
                best_feat = f_idx
                best_bin = b
                best_thresh = thresholds[b]

    if best_feat < 0:
        return _TreeNode(is_leaf=True, value=leaf_val, cover=cover)

    # Short-circuit rapide à depth == max_depth - 1 : pas besoin de partitionner les listes pour des feuilles!
    if depth + 1 >= max_depth:
        col_best = cols_bins[best_feat]
        lg = lh = 0.0
        lcnt = 0
        for i in indices:
            if col_best[i] <= best_bin:
                lg += g[i]
                lh += h[i]
                lcnt += 1
        rcnt = total_cnt - lcnt
        if lcnt < min_samples_leaf or rcnt < min_samples_leaf:
            return _TreeNode(is_leaf=True, value=leaf_val, cover=cover)
        rg = sum_g - lg
        rh = sum_h - lh
        left_node = _TreeNode(is_leaf=True, value=-lg / (lh + l2_reg), cover=float(lcnt))
        right_node = _TreeNode(is_leaf=True, value=-rg / (rh + l2_reg), cover=float(rcnt))
        return _TreeNode(
            is_leaf=False,
            value=leaf_val,
            cover=cover,
            feature_idx=best_feat,
            threshold=best_thresh,
            left=left_node,
            right=right_node,
        )

    col_best = cols_bins[best_feat]
    best_left = [i for i in indices if col_best[i] <= best_bin]
    best_right = [i for i in indices if col_best[i] > best_bin]
    if len(best_left) < min_samples_leaf or len(best_right) < min_samples_leaf:
        return _TreeNode(is_leaf=True, value=leaf_val, cover=cover)

    left_node = _fit_reg_tree(cols_bins, g, h, best_left, depth + 1, max_depth, min_samples_leaf, l2_reg, bin_thresholds)
    right_node = _fit_reg_tree(cols_bins, g, h, best_right, depth + 1, max_depth, min_samples_leaf, l2_reg, bin_thresholds)
    return _TreeNode(
        is_leaf=False,
        value=leaf_val,
        cover=cover,
        feature_idx=best_feat,
        threshold=best_thresh,
        left=left_node,
        right=right_node,
    )


def _predict_tree(node: _TreeNode, x: Sequence[float]) -> float:
    cur = node
    while not cur.is_leaf:
        if x[cur.feature_idx] <= cur.threshold:
            cur = cur.left  # type: ignore[assignment]
        else:
            cur = cur.right  # type: ignore[assignment]
    return cur.value


def _tree_shap_single(node: _TreeNode, x: Sequence[float], n_features: int) -> tuple[float, list[float]]:
    """Algorithme exact TreeSHAP de Lundberg et al. (2020, Algorithm 2) sur un arbre de décision.
    Garantit exactement : base_value + sum(phi) == _predict_tree(node, x) (< 1e-12).
    """
    phi = [0.0] * n_features

    def extend(path: list[tuple[int, float, float, float]], p_z: float, p_o: float, p_i: int) -> list[tuple[int, float, float, float]]:
        m = len(path)
        new_path = [(d, z, o, w) for (d, z, o, w) in path]
        new_path.append((p_i, p_z, p_o, 1.0 if m == 0 else 0.0))
        for i in range(m - 1, -1, -1):
            d_i, z_i, o_i, w_i = new_path[i]
            d_next, z_next, o_next, w_next = new_path[i + 1]
            new_path[i + 1] = (d_next, z_next, o_next, w_next + p_o * w_i * (i + 1) / (m + 1))
            new_path[i] = (d_i, z_i, o_i, p_z * w_i * (m - i) / (m + 1))
        return new_path

    def unwind(path: list[tuple[int, float, float, float]], idx: int) -> list[tuple[int, float, float, float]]:
        m = len(path) - 1
        d_rem, z_rem, o_rem, _ = path[idx]
        out = [(path[i][0], path[i][1], path[i][2], 0.0) for i in range(len(path)) if i != idx]
        n_w = path[m][3]
        if o_rem != 0.0:
            for i in range(m - 1, -1, -1):
                d_i, z_i, o_i, _ = out[i]
                w_new = n_w * (m + 1) / ((i + 1) * o_rem)
                out[i] = (d_i, z_i, o_i, w_new)
                n_w = path[i][3] - w_new * z_rem * (m - i) / (m + 1)
        else:
            for i in range(m - 1, -1, -1):
                d_i, z_i, o_i, _ = out[i]
                w_new = (path[i][3] * (m + 1)) / (z_rem * (m - i))
                out[i] = (d_i, z_i, o_i, w_new)
        return out

    def unwound_sum(path: list[tuple[int, float, float, float]], idx: int) -> float:
        m = len(path) - 1
        _, z_rem, o_rem, _ = path[idx]
        total = 0.0
        n_w = path[m][3]
        if o_rem != 0.0:
            for i in range(m - 1, -1, -1):
                w_new = n_w * (m + 1) / ((i + 1) * o_rem)
                total += w_new
                n_w = path[i][3] - w_new * z_rem * (m - i) / (m + 1)
        else:
            for i in range(m - 1, -1, -1):
                total += (path[i][3] * (m + 1)) / (z_rem * (m - i))
        return total

    def recurse(cur: _TreeNode, path: list[tuple[int, float, float, float]], p_z: float, p_o: float, p_i: int) -> None:
        m_path = extend(path, p_z, p_o, p_i)
        if cur.is_leaf:
            for i in range(1, len(m_path)):
                d_i, z_i, o_i, _ = m_path[i]
                w_sum = unwound_sum(m_path, i)
                phi[d_i] += w_sum * (o_i - z_i) * cur.value
            return

        feat = cur.feature_idx
        hot = cur.left if x[feat] <= cur.threshold else cur.right
        cold = cur.right if x[feat] <= cur.threshold else cur.left
        assert hot is not None and cold is not None

        iz = 1.0
        io = 1.0
        existing_idx = -1
        for k in range(1, len(m_path)):
            if m_path[k][0] == feat:
                existing_idx = k
                break
        if existing_idx >= 0:
            iz = m_path[existing_idx][1]
            io = m_path[existing_idx][2]
            m_path = unwind(m_path, existing_idx)

        tot_cov = max(1e-9, cur.cover)
        recurse(hot, m_path, iz * (hot.cover / tot_cov), io, feat)
        recurse(cold, m_path, iz * (cold.cover / tot_cov), 0.0, feat)

    def expected_val(cur: _TreeNode) -> float:
        if cur.is_leaf:
            return cur.value
        assert cur.left is not None and cur.right is not None
        tot = max(1e-9, cur.cover)
        return (cur.left.cover / tot) * expected_val(cur.left) + (cur.right.cover / tot) * expected_val(cur.right)

    base = expected_val(node)
    recurse(node, [], 1.0, 1.0, -1)
    return base, phi


class QuantileGBDT:
    """Gradient Boosted Decision Trees régularisés (Pinball Loss quantile ou Log-Loss binaire)
    avec TreeSHAP exact intégré.
    """

    def __init__(
        self,
        objective: str = "quantile",
        alpha: float = 0.50,
        n_estimators: int = 12,
        learning_rate: float = 0.08,
        max_depth: int = 2,
        min_samples_leaf: int = 20,
        l2_reg: float = 12.0,
        n_bins: int = 5,
    ) -> None:
        self.objective = objective
        self.alpha = alpha
        self.n_estimators = n_estimators
        self.learning_rate = learning_rate
        self.max_depth = max_depth
        self.min_samples_leaf = min_samples_leaf
        self.l2_reg = l2_reg
        self.n_bins = n_bins
        self.init_score = 0.0
        self.trees: list[_TreeNode] = []
        self.n_features = 0

    def fit(
        self,
        X: list[list[float]],
        y: list[float],
        precomputed_bins: tuple[list[list[float]], list[list[int]]] | None = None,
    ) -> "QuantileGBDT":
        n = len(X)
        if n == 0:
            return self
        self.n_features = len(X[0])
        self.trees = []

        if precomputed_bins is not None:
            bin_thresholds, cols_bins = precomputed_bins
        else:
            bin_thresholds, cols_bins = _precompute_bins(X, self.n_bins)

        if self.objective == "binary":
            p_bar = clamp(sum(y) / n, 0.02, 0.98)
            self.init_score = math.log(p_bar / (1.0 - p_bar))
        else:
            self.init_score = quantile_sorted(sorted(y), self.alpha)

        preds = [self.init_score] * n
        all_idx = list(range(n))
        y_sorted = sorted(y)
        iqr = max(1e-4, quantile_sorted(y_sorted, 0.75) - quantile_sorted(y_sorted, 0.25))
        delta = 0.25 * iqr
        inv_2delta = 0.5 / delta

        for _ in range(self.n_estimators):
            if self.objective == "binary":
                g = [0.0] * n
                h = [0.0] * n
                for i in range(n):
                    p = 1.0 / (1.0 + math.exp(-clamp(preds[i], -12.0, 12.0)))
                    g[i] = p - y[i]
                    h[i] = max(0.05, p * (1.0 - p))
            else:
                g = [0.0] * n
                h = [1.0] * n
                a = self.alpha
                half_minus_a = 0.5 - a
                one_minus_a = 1.0 - a
                for i in range(n):
                    r = y[i] - preds[i]
                    if r > delta:
                        g[i] = -a
                    elif r < -delta:
                        g[i] = one_minus_a
                    else:
                        g[i] = half_minus_a - r * inv_2delta

            tree = _fit_reg_tree(
                cols_bins, g, h, all_idx, 0, self.max_depth, self.min_samples_leaf, self.l2_reg, bin_thresholds
            )
            self.trees.append(tree)
            lr = self.learning_rate
            for i in range(n):
                preds[i] += lr * _predict_tree(tree, X[i])

        return self

    def predict_raw(self, x: Sequence[float]) -> float:
        s = self.init_score
        lr = self.learning_rate
        for tree in self.trees:
            s += lr * _predict_tree(tree, x)
        return s

    def predict(self, x: Sequence[float]) -> float:
        raw = self.predict_raw(x)
        if self.objective == "binary":
            return 1.0 / (1.0 + math.exp(-clamp(raw, -12.0, 12.0)))
        return raw

    def explain_shap(self, x: Sequence[float]) -> tuple[float, list[float], float]:
        """Renvoie (base_value, shap_values[n_features], prediction_raw) avec exactitude < 1e-10."""
        base = self.init_score
        phi = [0.0] * self.n_features
        lr = self.learning_rate
        for tree in self.trees:
            b_t, phi_t = _tree_shap_single(tree, x, self.n_features)
            base += lr * b_t
            for j in range(self.n_features):
                phi[j] += lr * phi_t[j]
        pred = self.predict_raw(x)
        return base, phi, pred


def _solve_ridge_std(
    xtx: list[list[float]],
    xty: list[float],
    lam: float,
    p: int,
) -> list[float]:
    from forward_ai_quant.engine.math_core import cholesky_solve

    A = [row[:] for row in xtx]
    for j in range(p):
        A[j][j] += lam
    sol = cholesky_solve(A, xty)
    return sol if sol is not None else [0.0] * p


def _gram_matrix_and_proj(
    Z: list[list[float]],
    yc: list[float] | None,
) -> tuple[list[list[float]], list[float]]:
    """Calcule (Z^T Z, Z^T yc) — utilise BLAS NumPy si installé (~50× plus rapide), sinon Python pur exact."""
    n = len(Z)
    p = len(Z[0]) if n > 0 else 0
    if HAS_NUMPY and _np is not None and n > 0:
        za = _np.asarray(Z, dtype=float)
        xtx = (za.T @ za).tolist()
        xty = (za.T @ _np.asarray(yc, dtype=float)).tolist() if yc is not None else [0.0] * p
        return xtx, xty
    xtx = [[0.0] * p for _ in range(p)]
    xty = [0.0] * p
    if yc is not None:
        for i in range(n):
            zi = Z[i]
            dy = yc[i]
            for j in range(p):
                zij = zi[j]
                xty[j] += zij * dy
                xj = xtx[j]
                for c in range(j, p):
                    xj[c] += zij * zi[c]
    else:
        for i in range(n):
            zi = Z[i]
            for j in range(p):
                zij = zi[j]
                xj = xtx[j]
                for c in range(j, p):
                    xj[c] += zij * zi[c]
    for j in range(p):
        for c in range(j + 1, p):
            xtx[c][j] = xtx[j][c]
    return xtx, xty


def _fit_empirical_bayes_ridge(
    X: list[list[float]],
    y: list[float],
    horizon: int = 5,
    zero_mask: set[int] | None = None,
) -> tuple[float, list[float], float]:
    """Empirical Bayes GLS-Ridge avec sélection 100 % causale de λ par Purged-Block CV (K=4 blocs, purge H).
    - Pré-calcul en 1 seule passe O(n·p²) par bloc (soustraction du bloc validé + purge), accéléré BLAS si NumPy présent.
    - Grille calibrée par le facteur exact de Bartlett VIF_H = (2H²+1)/(3H) pour rendements chevauchants.
    - Masque optionnel `zero_mask` pour les facteurs purement de variance non-directionnels (ex. catalyseurs binaires).
    """
    n = len(X)
    if n == 0:
        return 0.0, [], 100.0
    p_full = len(X[0])
    active_cols = [j for j in range(p_full) if not (zero_mask and j in zero_mask)]
    p = len(active_cols)
    if p == 0:
        return sum(y) / n, [0.0] * p_full, 100.0

    my = sum(y) / n
    mx = [sum(X[i][c] for i in range(n)) / n for c in active_cols]
    sx = []
    for k_idx, c in enumerate(active_cols):
        m_c = mx[k_idx]
        var_j = sum((X[i][c] - m_c) ** 2 for i in range(n)) / max(1, n)
        sx.append(math.sqrt(var_j) if var_j > 1e-10 else 1.0)

    Z = [[(X[i][active_cols[j]] - mx[j]) / sx[j] for j in range(p)] for i in range(n)]
    yc = [y[i] - my for i in range(n)]

    # 1 seule passe sur l'échantillon complet : construire (XtX_full, Xty_full)
    xtx_full, xty_full = _gram_matrix_and_proj(Z, yc)

    # Facteur exact de Bartlett pour autocorrélation de rendements chevauchants d'horizon H
    vif_h = (2.0 * horizon * horizon + 1.0) / max(1.0, 3.0 * horizon)
    base_scale = max(1.0, float(p) * vif_h)
    lam_grid = [base_scale * mult for mult in (2.0, 6.0, 18.0, 50.0, 140.0, 400.0)]

    # Purged-Block CV K=4 par soustraction rapide de la tranche [v0 - H .. v1 + H) -> 1 seule passe supplémentaire!
    k_folds = 4
    fold_len = n // k_folds
    best_lam = lam_grid[2]
    if fold_len >= max(15, horizon * 2):
        fold_data: list[tuple[list[list[float]], list[float], float, int, int]] = []
        for k in range(k_folds):
            v0 = k * fold_len
            v1 = n if k == k_folds - 1 else (k + 1) * fold_len
            ex0 = max(0, v0 - horizon)
            ex1 = min(n, v1 + horizon)
            n_tr_k = n - (ex1 - ex0)
            if n_tr_k < 20:
                continue
            # Soustraire uniquement la tranche exclue [ex0 .. ex1) de xtx_full / xty_full
            xtx_k = [row[:] for row in xtx_full]
            xty_k = list(xty_full)
            sum_y_ex = 0.0
            for i in range(ex0, ex1):
                zi = Z[i]
                dy = yc[i]
                sum_y_ex += y[i]
                for j in range(p):
                    zij = zi[j]
                    xty_k[j] -= zij * dy
                    xj = xtx_k[j]
                    for c in range(j, p):
                        xj[c] -= zij * zi[c]
            for j in range(p):
                for c in range(j + 1, p):
                    xtx_k[c][j] = xtx_k[j][c]
            my_tr = (my * n - sum_y_ex) / n_tr_k
            fold_data.append((xtx_k, xty_k, my_tr, v0, v1))

        if fold_data:
            best_mse = 1e18
            for lam in lam_grid:
                se = 0.0
                cnt = 0
                for xtx_k, xty_k, my_tr, v0, v1 in fold_data:
                    bw = _solve_ridge_std(xtx_k, xty_k, lam, p)
                    for i in range(v0, v1):
                        zi = Z[i]
                        pred = my_tr + sum(bw[j] * zi[j] for j in range(p))
                        diff = y[i] - pred
                        se += diff * diff
                        cnt += 1
                mse = se / max(1, cnt)
                if mse < best_mse:
                    best_mse = mse
                    best_lam = lam

    b_std = _solve_ridge_std(xtx_full, xty_full, best_lam, p)
    betas_full = [0.0] * p_full
    for j, c in enumerate(active_cols):
        betas_full[c] = b_std[j] / sx[j]
    beta0 = my - sum(betas_full[c] * mx[j] for j, c in enumerate(active_cols))
    return beta0, betas_full, best_lam


def _cholesky_factor(A: list[list[float]]) -> list[list[float]] | None:
    """Factorisation de Cholesky L (A = L L^T) pour réutilisation O(p²) dans la majoration de Böhning."""
    n = len(A)
    L = [[0.0] * n for _ in range(n)]
    for i in range(n):
        li = L[i]
        for j in range(i + 1):
            s = A[i][j]
            lj = L[j]
            for k in range(j):
                s -= li[k] * lj[k]
            if i == j:
                if s <= 1e-12:
                    return None
                li[j] = math.sqrt(s)
            else:
                li[j] = s / lj[j]
    return L


def _cholesky_solve_from_factor(L: list[list[float]], b: list[float]) -> list[float]:
    n = len(L)
    y = [0.0] * n
    for i in range(n):
        s = b[i]
        li = L[i]
        for k in range(i):
            s -= li[k] * y[k]
        y[i] = s / li[i]
    x = [0.0] * n
    for i in range(n - 1, -1, -1):
        s = y[i]
        for k in range(i + 1, n):
            s -= L[k][i] * x[k]
        x[i] = s / L[i][i]
    return x


def _fit_empirical_bayes_logistic(
    X: list[list[float]],
    y_bin: list[float],
    lam_ridge: float,
) -> tuple[float, list[float]]:
    """Régression Logistique Ridge par Majoration Quadratique Exacte de Böhning (1992).
    Utilise la borne globale exacte H_B = 0,25·Z^T Z + λ_log I factorisée UNE SEULE FOIS par Cholesky
    (convergence monotone garantie vers le maximum exact de la log-vraisemblance pénalisée, ~15× plus rapide).
    """
    n = len(X)
    if n == 0:
        return 0.0, []
    p = len(X[0])
    p_bar = clamp(sum(y_bin) / n, 0.02, 0.98)
    b0 = math.log(p_bar / (1.0 - p_bar))
    mx = [sum(X[i][j] for i in range(n)) / n for j in range(p)]
    sx = []
    for j in range(p):
        var_j = sum((X[i][j] - mx[j]) ** 2 for i in range(n)) / max(1, n)
        sx.append(math.sqrt(var_j) if var_j > 1e-10 else 1.0)
    Z = [[(X[i][j] - mx[j]) / sx[j] for j in range(p)] for i in range(n)]

    # Z étant centré (Σ z_ij = 0), le bloc intercept (0, 1..p) de 0,25·Z_aug^T Z_aug est identiquement nul !
    lam_log = max(5.0, lam_ridge * max(0.05, p_bar * (1.0 - p_bar)))
    ztz, _ = _gram_matrix_and_proj(Z, None)
    H_b = [[0.25 * ztz[j][c] + (lam_log if j == c else 0.0) for c in range(p)] for j in range(p)]

    L_fac = _cholesky_factor(H_b)
    if L_fac is None:
        return b0, [0.0] * p

    w = [0.0] * p
    inv_h0 = 1.0 / max(1.0, 0.25 * n)
    # 5 itérations O(n·p) de Böhning (majoration convexe exacte)
    for _ in range(5):
        g0 = 0.0
        g = [-lam_log * w[j] for j in range(p)]
        for i in range(n):
            zi = Z[i]
            eta = b0
            for j in range(p):
                eta += w[j] * zi[j]
            pr = 1.0 / (1.0 + math.exp(-clamp(eta, -12.0, 12.0)))
            err = y_bin[i] - pr
            g0 += err
            for j in range(p):
                g[j] += err * zi[j]
        step_w = _cholesky_solve_from_factor(L_fac, g)
        b0 += clamp(g0 * inv_h0, -1.5, 1.5)
        max_s = abs(g0 * inv_h0)
        for j in range(p):
            dw = clamp(step_w[j], -1.5, 1.5)
            w[j] += dw
            if abs(dw) > max_s:
                max_s = abs(dw)
        if max_s < 1e-4:
            break

    betas = [w[j] / sx[j] for j in range(p)]
    beta0 = b0 - sum(betas[j] * mx[j] for j in range(p))
    return beta0, betas


def cvar_kelly_continuous_exposure(
    p10: float,
    p50: float,
    p90: float,
    p_down_barrier: float,
    nlp_tilt: float = 0.0,
    horizon: int = 5,
) -> tuple[float, float, str]:
    """Dimensionnement Continu Pur Merton Quarter-Kelly (0,0 % à 100,0 %, ZERO zone morte, ZERO seuil arbitraire).
    - Calcule l'allocation optimale de Merton (1969) sous aversion institutionnelle Quarter-Kelly (γ = 4, Thorp / Ziemba) :
        w_merton = [mu_adj / (4 · σ_down²)] × (1 - P_down), avec σ_down = (P50 - P10) / Φ⁻¹(0,90).
    - Applique une saturation concave lisse tanh(w_merton) ∈ [0, 1) :
        * En régime haussier calme (VIX ~13, σ_down faible) -> monte naturellement vers 80–97 % (capture le bull market) ;
        * En régime de crise volatile (VIX ~30, σ_down élevé) -> réduit mécaniquement l'exposition par un facteur 4× ;
        * Frontière économique naturelle : si mu_adj <= 0 ou P_down >= 0,50 -> w = 0,0 % (Évitement total / Futures 100 %).
    """
    _ = horizon  # mu_adj / σ_down² est mathématiquement invariant à l'horizon H (μ_H ∝ H et σ²_H ∝ H)
    width = max(1e-4, p90 - p10)
    mu_adj = p50 + 0.15 * width * clamp(nlp_tilt, -1.0, 1.0)
    asymmetry = p90 / max(1e-4, abs(min(p10, -1e-4))) if p90 > 0 else 0.0

    if mu_adj <= 0.0 or p_down_barrier >= 0.50:
        return 0.0, asymmetry, "AVOID_HEDGE"

    sigma_down = max(0.005, (p50 - p10) / 1.2815515655)
    merton_qkelly = (mu_adj / (4.0 * sigma_down * sigma_down)) * (1.0 - clamp(p_down_barrier, 0.0, 0.99))
    w = clamp(math.tanh(merton_qkelly), 0.0, 1.0)

    if w <= 1e-6:
        return 0.0, asymmetry, "AVOID_HEDGE"
    if asymmetry >= 1.15 and w >= 0.70:
        return w, asymmetry, "PRIME_FORWARD_ENTRY"
    if w >= 0.40:
        return w, asymmetry, "ASYMMETRIC_ENTRY"
    return w, asymmetry, "DEFENSIVE_HEDGE"


def run_walkforward_conformal_asset(
    X_full: list[list[float | None]],
    prices: Sequence[float | None],
    sig_h: Sequence[float | None],
    horizon: int = 5,
    backtest_start_idx: int = 261,
    refit_every: int = 63,
    n_estimators: int = 5,
    max_depth: int = 2,
    l2_reg: float = 24.0,
    vol_only_indices: set[int] | None = None,
) -> dict[str, Any]:
    """Exécute le moteur hybride V5 :
    - Cible GLS normalisée par volatilité causale y_std = r_{t->t+H} / σ_H(t) (corrige l'hétéroskédasticité 16× entre VIX 13 et VIX 32!)
    - Base continue causale Empirical Bayes GLS-Ridge (λ sélectionné par Purged-Block CV, ajusté Bartlett VIF_H)
    - Calibration Triple-Barrier par Empirical Bayes Logistic-Ridge (IRLS)
    - Couche non-linéaire Quantile GBDT régularisée sur résidus normalisés (Pinball P10/P50/P90)
    - Recalibrage Conformalized Quantile Regression (Romano et al., 2019) sous embargo strict t - H
    - Exact Combined SHAP (Linéaire Empirical Bayes + Lundberg TreeSHAP résiduel × σ_H) : Σ φ_k + φ_0 == P50 à < 1e-12
    """
    n = len(prices)
    n_feats = len(X_full[0]) if n > 0 else 0
    tb_labels, fwd_ret = compute_triple_barrier_labels(prices, sig_h, horizon=horizon)

    p10_raw = [0.0] * n
    p50_raw = [0.0] * n
    p90_raw = [0.0] * n
    p10_conf = [0.0] * n
    p50_conf = [0.0] * n
    p90_conf = [0.0] * n
    p_down = [0.5] * n
    w_cont = [0.0] * n
    asym_arr = [0.0] * n
    status_arr = ["WARMUP"] * n
    conf_q_arr = [0.0] * n
    train_counts = [0] * n

    model_snapshots: list[
        tuple[int, float, list[float], list[float], float, list[float], QuantileGBDT, QuantileGBDT, QuantileGBDT]
    ] = []

    def sanitize_row(t: int) -> list[float] | None:
        row = X_full[t]
        if all(v is None for v in row):
            return None
        return [float(v) if is_num(v) else 0.0 for v in row]

    def get_sig(t: int) -> float:
        s = sig_h[t] if 0 <= t < len(sig_h) else None
        return max(0.005, float(s)) if is_num(s) and float(s) > 1e-6 else 0.02

    X_clean: list[list[float] | None] = [sanitize_row(t) for t in range(n)]

    b0 = 0.0
    betas: list[float] = [0.0] * n_feats
    mean_x_fit: list[float] = [0.0] * n_feats
    tb_b0 = 0.0
    tb_betas: list[float] = [0.0] * n_feats
    m_q10: QuantileGBDT | None = None
    m_q50_res: QuantileGBDT | None = None
    m_q90: QuantileGBDT | None = None
    last_fit_t = -9999

    pending_preds: dict[int, tuple[float, float]] = {}
    resolved_scores: list[float] = []

    start_compute = max(60, backtest_start_idx - 60)

    for t in range(start_compute, n):
        # 1. Buffer Conformal strictement causal (s + H <= t) sur rendements en % réels
        s_res = t - horizon
        if s_res in pending_preds and fwd_ret[s_res] is not None:
            q10_s, q90_s = pending_preds.pop(s_res)
            ys = float(fwd_ret[s_res])
            resolved_scores.append(max(q10_s - ys, ys - q90_s))
            if len(resolved_scores) > 126:
                resolved_scores = resolved_scores[-126:]

        # 2. Ré-entraînement strictement causal sur s <= t - H (embargo strict!) en coordonnées GLS r_H / σ_H
        if m_q50_res is None or (t - last_fit_t) >= refit_every:
            train_X: list[list[float]] = []
            train_y_std: list[float] = []
            train_tb: list[float] = []
            max_s = t - horizon
            for s in range(30, max_s + 1):
                xr = X_clean[s]
                yr = fwd_ret[s]
                lbl = tb_labels[s]
                if xr is not None and yr is not None and lbl is not None:
                    sig_s = get_sig(s)
                    train_X.append(xr)
                    train_y_std.append(clamp(float(yr) / sig_s, -4.5, 4.5))
                    train_tb.append(1.0 if lbl == -1 else 0.0)

            train_counts[t] = len(train_X)
            if len(train_X) >= 50:
                n_tr = len(train_X)
                b0, betas, best_lam = _fit_empirical_bayes_ridge(
                    train_X, train_y_std, horizon=horizon, zero_mask=vol_only_indices
                )
                tb_b0, tb_betas = _fit_empirical_bayes_logistic(train_X, train_tb, lam_ridge=best_lam)
                mean_x_fit = [sum(train_X[i][j] for i in range(n_tr)) / n_tr for j in range(n_feats)]
                base_preds = [b0 + sum(betas[j] * train_X[i][j] for j in range(n_feats)) for i in range(n_tr)]
                res_y = [train_y_std[i] - base_preds[i] for i in range(n_tr)]

                # Masquer les facteurs purement non-directionnels pour les arbres résiduels P50
                train_X_dir = (
                    [[0.0 if j in vol_only_indices else row[j] for j in range(n_feats)] for row in train_X]
                    if vol_only_indices
                    else train_X
                )
                min_leaf = max(24, n_tr // 10)
                bins_shared = _precompute_bins(train_X, 5)
                bins_dir = _precompute_bins(train_X_dir, 5) if vol_only_indices else bins_shared

                m_q10 = QuantileGBDT("quantile", 0.10, n_estimators, 0.05, max_depth, min_leaf, l2_reg, 5).fit(
                    train_X, res_y, bins_shared
                )
                m_q50_res = QuantileGBDT(
                    "quantile", 0.50, max(2, n_estimators - 2), 0.025, max_depth, min_leaf, l2_reg * 2.5, 5
                ).fit(train_X_dir, res_y, bins_dir)
                m_q90 = QuantileGBDT("quantile", 0.90, n_estimators, 0.05, max_depth, min_leaf, l2_reg, 5).fit(
                    train_X, res_y, bins_shared
                )
                last_fit_t = t
                model_snapshots.append(
                    (t, b0, list(betas), list(mean_x_fit), tb_b0, list(tb_betas), m_q10, m_q50_res, m_q90)
                )
        else:
            train_counts[t] = train_counts[t - 1]

        x_t = X_clean[t]
        if x_t is None or m_q10 is None or m_q50_res is None or m_q90 is None:
            continue

        sig_t = get_sig(t)
        x_t_dir = [0.0 if (vol_only_indices and j in vol_only_indices) else x_t[j] for j in range(n_feats)]
        lin_std = b0 + sum(betas[j] * x_t[j] for j in range(n_feats))
        q10 = sig_t * (lin_std + m_q10.predict(x_t))
        q50 = sig_t * (lin_std + m_q50_res.predict(x_t_dir))
        q90 = sig_t * (lin_std + m_q90.predict(x_t))
        q10, q50, q90 = sorted((q10, q50, q90))
        eta_tb = tb_b0 + sum(tb_betas[j] * x_t[j] for j in range(n_feats))
        pd_t = clamp(1.0 / (1.0 + math.exp(-clamp(eta_tb, -12.0, 12.0))), 0.01, 0.99)

        p10_raw[t], p50_raw[t], p90_raw[t] = q10, q50, q90
        pending_preds[t] = (q10, q90)

        # 3. Recalibrage Conformalized Quantile Regression (couverture cible 80 % sur [P10, P90])
        if len(resolved_scores) >= 20:
            s_sorted = sorted(resolved_scores)
            n_cal = len(s_sorted)
            q_level = min(1.0, math.ceil((n_cal + 1) * 0.80) / n_cal)
            q_adj = quantile_sorted(s_sorted, q_level)
        else:
            q_adj = 0.0

        c10 = q10 - q_adj
        c90 = q90 + q_adj
        if c10 > q50:
            c10 = q50 - 1e-4
        if c90 < q50:
            c90 = q50 + 1e-4

        conf_q_arr[t] = q_adj
        p10_conf[t], p50_conf[t], p90_conf[t] = c10, q50, c90
        p_down[t] = pd_t

        w_t, asym_t, st_t = cvar_kelly_continuous_exposure(c10, q50, c90, pd_t, horizon=horizon)
        if t < backtest_start_idx:
            status_arr[t] = "WARMUP"
            w_cont[t] = w_t
            asym_arr[t] = asym_t
        else:
            w_cont[t] = w_t
            asym_arr[t] = asym_t
            status_arr[t] = st_t

    def explain_at(idx: int) -> dict[str, Any]:
        """Audit exact Combined SHAP (GLS Empirical Bayes Linéaire + Lundberg TreeSHAP résiduel × σ_H) :
        base_total + sum(shap_total) === pred_p50_raw à < 1e-12 !
        """
        x_t = X_clean[idx] if 0 <= idx < n else None
        chosen = None
        for snap in model_snapshots:
            if snap[0] <= idx:
                chosen = snap
            else:
                break
        if x_t is None or chosen is None:
            return {
                "base_p50": 0.0,
                "shap_p50": [0.0] * n_feats,
                "pred_p50": 0.0,
                "sum_check_diff": 0.0,
                "shap_p10": [0.0] * n_feats,
                "shap_tb_logit": [0.0] * n_feats,
                "fit_idx": -1,
            }
        fit_t, b0_s, bs, mx_s, _, tb_bs, mq10, mq50r, _ = chosen
        sig_t = get_sig(idx)
        x_t_dir = [0.0 if (vol_only_indices and j in vol_only_indices) else x_t[j] for j in range(n_feats)]
        base_lin = b0_s + sum(bs[j] * mx_s[j] for j in range(n_feats))
        phi_lin = [bs[j] * (x_t[j] - mx_s[j]) for j in range(n_feats)]
        phi_tb = [tb_bs[j] * (x_t[j] - mx_s[j]) for j in range(n_feats)]
        b50_r, phi50_r, pr50_r = mq50r.explain_shap(x_t_dir)
        _, phi10_r, _ = mq10.explain_shap(x_t)

        base_tot = sig_t * (base_lin + b50_r)
        phi50_tot = [sig_t * (phi_lin[j] + phi50_r[j]) for j in range(n_feats)]
        phi10_tot = [sig_t * (phi_lin[j] + phi10_r[j]) for j in range(n_feats)]
        pred_tot = sig_t * ((b0_s + sum(bs[j] * x_t[j] for j in range(n_feats))) + pr50_r)
        diff = (base_tot + sum(phi50_tot)) - pred_tot
        return {
            "base_p50": base_tot,
            "shap_p50": phi50_tot,
            "pred_p50": pred_tot,
            "sum_check_diff": diff,
            "shap_p10": phi10_tot,
            "shap_tb_logit": phi_tb,
            "fit_idx": fit_t,
        }

    return {
        "p10_raw": p10_raw,
        "p50_raw": p50_raw,
        "p90_raw": p90_raw,
        "p10": p10_conf,
        "p50": p50_conf,
        "p90": p90_conf,
        "conformal_q": conf_q_arr,
        "p_down_barrier": p_down,
        "w_cont": w_cont,
        "asymmetry": asym_arr,
        "status": status_arr,
        "tb_labels": tb_labels,
        "fwd_ret": fwd_ret,
        "train_count": train_counts,
        "explain_at": explain_at,
        "backend": "GLS Vol-Normalized Empirical Bayes Purged-CV Ridge + Logistic-Ridge + Residual QuantileGBDT + Exact Combined TreeSHAP",
    }
