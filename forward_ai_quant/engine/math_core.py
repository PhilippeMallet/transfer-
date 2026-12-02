"""Primitives numériques & statistiques exactes (Python pur haute précision, zéro seuil arbitraire)."""

from __future__ import annotations

import bisect
import math
from typing import Sequence


def is_num(v: object) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else (hi if v > hi else v)


def norm_cdf(x: float) -> float:
    """Fonction de répartition normale standard Φ(x) (précision machine via math.erf)."""
    if not math.isfinite(x):
        return 0.5
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / math.sqrt(2.0 * math.pi)


def norm_inv(p: float) -> float:
    """Approximation rationnelle d'Acklam + 1 étape de Halley (< 1e-12)."""
    p = clamp(p, 1e-12, 1.0 - 1e-12)
    a = (
        -3.969683028665376e01,
        2.209460984245205e02,
        -2.759285104469687e02,
        1.383577518672690e02,
        -3.066479806614716e01,
        2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01,
        1.615858368580409e02,
        -1.556989798598866e02,
        6.680131188771972e01,
        -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e00,
        -2.549732539343734e00,
        4.374664141464968e00,
        2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e00,
        3.754408661907416e00,
    )
    p_low = 0.02425
    p_high = 1.0 - p_low
    if p < p_low:
        q = math.sqrt(-2.0 * math.log(p))
        x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    elif p <= p_high:
        q = p - 0.5
        r = q * q
        x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
            ((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0
        )
    else:
        q = math.sqrt(-2.0 * math.log(1.0 - p))
        x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    # 1 raffinement de Halley
    err = norm_cdf(x) - p
    pdf = norm_pdf(x)
    if pdf > 1e-15:
        u = err / pdf
        x -= u / (1.0 + 0.5 * x * u)
    return x


def student_t_logpdf(x: float, df: float, loc: float, scale: float) -> float:
    """Log-densité exacte de la loi Student-t (utilisée dans BOCPD Adams-MacKay)."""
    scale = max(1e-8, scale)
    df = max(0.5, df)
    z = (x - loc) / scale
    return (
        math.lgamma(0.5 * (df + 1.0))
        - math.lgamma(0.5 * df)
        - 0.5 * math.log(df * math.pi)
        - math.log(scale)
        - 0.5 * (df + 1.0) * math.log1p((z * z) / df)
    )


def cholesky_solve(A: Sequence[Sequence[float]], b: Sequence[float]) -> list[float] | None:
    """Résolution exacte A x = b par factorisation de Cholesky pour matrice SPD."""
    n = len(b)
    if n == 0 or len(A) != n:
        return None
    L = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1):
            s = sum(L[i][k] * L[j][k] for k in range(j))
            if i == j:
                diag = A[i][i] - s
                if diag <= 1e-12 or not math.isfinite(diag):
                    return None
                L[i][j] = math.sqrt(diag)
            else:
                L[i][j] = (A[i][j] - s) / L[j][j]
    # Forward substitution L y = b
    y = [0.0] * n
    for i in range(n):
        y[i] = (b[i] - sum(L[i][k] * y[k] for k in range(i))) / L[i][i]
    # Backward substitution L^T x = y
    x = [0.0] * n
    for i in range(n - 1, -1, -1):
        x[i] = (y[i] - sum(L[k][i] * x[k] for k in range(i + 1, n))) / L[i][i]
    return x


def jacobi_eigen_symmetric(
    mat: Sequence[Sequence[float]],
    max_sweeps: int = 80,
    tol: float = 1e-11,
) -> tuple[list[float], list[list[float]]]:
    """Décomposition spectrale exacte de Jacobi d'une matrice symétrique réelle.
    Renvoie (eigenvalues_desc, eigenvectors_cols_as_rows[k][i] = v_k[i]).
    """
    n = len(mat)
    A = [list(row) for row in mat]
    V = [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]

    for _ in range(max_sweeps):
        max_off = 0.0
        p, q = 0, 1
        for i in range(n):
            ai = A[i]
            for j in range(i + 1, n):
                v = abs(ai[j])
                if v > max_off:
                    max_off = v
                    p, q = i, j
        if max_off < tol:
            break
        app = A[p][p]
        aqq = A[q][q]
        apq = A[p][q]
        if abs(apq) < 1e-15:
            continue
        tau = (aqq - app) / (2.0 * apq)
        t = (1.0 / (tau + math.hypot(1.0, tau))) if tau >= 0.0 else (-1.0 / (-tau + math.hypot(1.0, tau)))
        c = 1.0 / math.hypot(1.0, t)
        s = t * c

        A[p][p] = app - t * apq
        A[q][q] = aqq + t * apq
        A[p][q] = 0.0
        A[q][p] = 0.0
        for r in range(n):
            if r == p or r == q:
                continue
            arp = A[r][p]
            arq = A[r][q]
            A[r][p] = c * arp - s * arq
            A[p][r] = A[r][p]
            A[r][q] = s * arp + c * arq
            A[q][r] = A[r][q]
        for r in range(n):
            vrp = V[r][p]
            vrq = V[r][q]
            V[r][p] = c * vrp - s * vrq
            V[r][q] = s * vrp + c * vrq

    order = sorted(range(n), key=lambda i: A[i][i], reverse=True)
    evals = [A[i][i] for i in order]
    evecs: list[list[float]] = []
    for col in order:
        vec = [V[r][col] for r in range(n)]
        # Signe canonique déterministe (plus grande composante positive)
        max_idx = max(range(n), key=lambda r: abs(vec[r]))
        if vec[max_idx] < 0.0:
            vec = [-x for x in vec]
        evecs.append(vec)
    return evals, evecs


def expanding_normal_scores(
    series: Sequence[float | None],
    min_obs: int = 30,
) -> tuple[list[float | None], list[float | None]]:
    """Scores normaux causaux de Van der Waerden sur fenêtre expansive [0..t] (zéro look-ahead)."""
    n = len(series)
    z_out: list[float | None] = [None] * n
    r_out: list[float | None] = [None] * n
    sorted_vals: list[float] = []

    for t, val in enumerate(series):
        if not is_num(val):
            continue
        fv = float(val)
        bisect.insort(sorted_vals, fv)
        m = len(sorted_vals)
        if m < min_obs:
            continue
        lo = bisect.bisect_left(sorted_vals, fv)
        hi = bisect.bisect_right(sorted_vals, fv)
        mid_rank = 0.5 * (lo + hi - 1) + 1.0  # 1-based mid-rank exact sur ex-æquo
        u = mid_rank / (m + 1.0)
        r_out[t] = u
        z_out[t] = norm_inv(u)
    return z_out, r_out


def compute_causal_vol(
    prices: Sequence[float | None],
    implied_vol_pct: Sequence[float | None] | None,
    horizon: int = 5,
    window: int = 20,
) -> dict[str, list[float | None]]:
    """Volatilité causale combinant RV 20j + semi-variance baissière (+ IV pour indices), mise à l'échelle √(H/252)."""
    n = len(prices)
    rv_ann: list[float | None] = [None] * n
    down_ann: list[float | None] = [None] * n
    iv_ann: list[float | None] = [None] * n
    sig_h: list[float | None] = [None] * n

    rets: list[float | None] = [None] * n
    for t in range(1, n):
        p0, p1 = prices[t - 1], prices[t]
        if is_num(p0) and is_num(p1) and p0 > 0.0 and p1 > 0.0:
            rets[t] = math.log(p1 / p0)

    scale_h = math.sqrt(horizon / 252.0)
    for t in range(window, n):
        win_r = [rets[s] for s in range(t - window + 1, t + 1) if rets[s] is not None]
        if len(win_r) < max(5, window // 2):
            continue
        mean_r = sum(win_r) / len(win_r)
        var_d = sum((r - mean_r) ** 2 for r in win_r) / max(1, len(win_r) - 1)
        rv = math.sqrt(max(0.0, var_d) * 252.0)
        down_sq = sum(r * r for r in win_r if r < 0.0) / len(win_r)
        dv = math.sqrt(max(0.0, 2.0 * down_sq) * 252.0)

        iv = None
        if implied_vol_pct is not None and t < len(implied_vol_pct) and is_num(implied_vol_pct[t]) and implied_vol_pct[t] > 0:
            iv = float(implied_vol_pct[t]) / 100.0

        rv_ann[t] = rv
        down_ann[t] = dv
        iv_ann[t] = iv
        if iv is not None:
            blend = math.sqrt((rv * rv + dv * dv + iv * iv) / 3.0)
        else:
            blend = math.sqrt(0.5 * (rv * rv + dv * dv))
        sig_h[t] = blend * scale_h

    return {"rv_ann": rv_ann, "down_ann": down_ann, "iv_ann": iv_ann, "sig_h": sig_h}


def pearson_corr(xs: Sequence[float], ys: Sequence[float]) -> float:
    n = min(len(xs), len(ys))
    if n < 3:
        return 0.0
    mx = sum(xs[:n]) / n
    my = sum(ys[:n]) / n
    sxx = sxy = syy = 0.0
    for i in range(n):
        dx = xs[i] - mx
        dy = ys[i] - my
        sxx += dx * dx
        syy += dy * dy
        sxy += dx * dy
    denom = math.sqrt(sxx * syy)
    return clamp(sxy / denom, -1.0, 1.0) if denom > 1e-12 else 0.0


def quantile_sorted(sorted_vals: Sequence[float], q: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    q = clamp(q, 0.0, 1.0)
    pos = q * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def compute_curve_stats(
    equity: Sequence[float],
    dates: Sequence[str],
    exposures: Sequence[float] | None = None,
    daily_rf: Sequence[float] | None = None,
) -> dict[str, float | int | str | None]:
    n = len(equity)
    if n < 2:
        return {
            "total_return_pct": 0.0,
            "cagr_pct": 0.0,
            "ann_vol_pct": 0.0,
            "sharpe": 0.0,
            "sortino": 0.0,
            "max_drawdown_pct": 0.0,
            "avg_exposure_pct": None,
            "zero_exposure_days_pct": None,
            "annual_turnover": None,
            "n_sessions": n,
        }
    rets = [equity[i] / equity[i - 1] - 1.0 for i in range(1, n) if equity[i - 1] > 0]
    m = len(rets)
    total_ret = (equity[-1] / equity[0] - 1.0) * 100.0
    years = max(1e-6, m / 252.0)
    cagr = ((equity[-1] / equity[0]) ** (1.0 / years) - 1.0) * 100.0 if equity[-1] > 0 else -100.0

    ex_rets = (
        [rets[i] - (daily_rf[i + 1] if i + 1 < len(daily_rf) else 0.0) for i in range(m)]
        if daily_rf is not None
        else rets
    )
    mean_r = sum(ex_rets) / m
    var_r = sum((r - mean_r) ** 2 for r in ex_rets) / max(1, m - 1)
    vol_d = math.sqrt(max(0.0, var_r))
    ann_vol = vol_d * math.sqrt(252.0) * 100.0
    sharpe = (mean_r / vol_d) * math.sqrt(252.0) if vol_d > 1e-12 else 0.0

    down_sq = sum(r * r for r in ex_rets if r < 0.0) / m
    down_d = math.sqrt(max(0.0, down_sq))
    sortino = (mean_r / down_d) * math.sqrt(252.0) if down_d > 1e-12 else 0.0

    peak = equity[0]
    max_dd = 0.0
    for v in equity:
        if v > peak:
            peak = v
        dd = (v / peak - 1.0) * 100.0
        if dd < max_dd:
            max_dd = dd

    avg_exp = None
    zero_pct = None
    ann_turn = None
    if exposures is not None and len(exposures) == n:
        avg_exp = (sum(exposures) / n) * 100.0
        zero_pct = (sum(1 for e in exposures if e <= 1e-9) / n) * 100.0
        turn_sum = sum(abs(exposures[i] - exposures[i - 1]) for i in range(1, n))
        ann_turn = turn_sum / years

    return {
        "total_return_pct": round(total_ret, 2),
        "cagr_pct": round(cagr, 2),
        "ann_vol_pct": round(ann_vol, 2),
        "sharpe": round(sharpe, 3),
        "sortino": round(sortino, 3),
        "max_drawdown_pct": round(max_dd, 2),
        "avg_exposure_pct": round(avg_exp, 1) if avg_exp is not None else None,
        "zero_exposure_days_pct": round(zero_pct, 1) if zero_pct is not None else None,
        "annual_turnover": round(ann_turn, 2) if ann_turn is not None else None,
        "n_sessions": n,
        "start_date": dates[0],
        "end_date": dates[-1],
    }
