"""Calendrier des catalyseurs à venir (FOMC, BCE, CPI, NFP, Mégacaps IA)
et décomposition analytique de la Variance Implicite d'Événement (VIX9D / VIX / VIX3M).

Strictement causal : les dates de réunions Banques Centrales, publications CPI/NFP et
saisons de résultats sont connues à l'avance (calendriers publics).
"""

from __future__ import annotations

import datetime as dt
import math
from typing import Any, Sequence

from forward_ai_quant.engine.math_core import is_num

# Dates clés FOMC / BCE / NVDA Earnings (historique 2022-2026 + calendrier 2026-2027)
# Complétées automatiquement par la règle calendaire des publications mensuelles CPI / NFP.
KEY_SCHEDULED_EVENTS: list[dict[str, Any]] = [
    # FOMC majeurs 2022–2027
    {"date": "2022-01-26", "name": "Décision FOMC (Fed)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-03-16", "name": "Décision FOMC — 1re Hausse Taux", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-05-04", "name": "Décision FOMC (+50 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-06-15", "name": "Décision FOMC (+75 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-07-27", "name": "Décision FOMC (+75 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-09-21", "name": "Décision FOMC (+75 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-11-02", "name": "Décision FOMC (+75 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2022-12-14", "name": "Décision FOMC (+50 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-02-01", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-03-22", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-05-03", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-06-14", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-07-26", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-09-20", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-11-01", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2023-12-13", "name": "Décision FOMC (Pivot)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-01-31", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-03-20", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-05-01", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-06-12", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-07-31", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-09-18", "name": "Décision FOMC (-50 bps)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-11-07", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2024-12-18", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-01-29", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-03-19", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-05-07", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-06-18", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-07-30", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-09-17", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-10-29", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2025-12-10", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-01-28", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-03-18", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-04-29", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-06-17", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-07-29", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-09-16", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-10-28", "name": "Décision FOMC", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-12-09", "name": "Décision FOMC (Fed)", "region": "US", "category": "Banque Centrale", "weight": 1.0},
    {"date": "2026-12-17", "name": "Décision BCE (Lagarde)", "region": "EU", "category": "Banque Centrale", "weight": 0.9},
    # Résultats Méga-Caps IA (NVDA / MSFT / ASML)
    {"date": "2024-02-21", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2024-05-22", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2024-08-28", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2024-11-20", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2025-02-26", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2025-05-28", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2025-08-27", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2025-11-19", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2026-02-25", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2026-05-27", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2026-08-26", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2026-11-18", "name": "Résultats NVIDIA (Cluster IA)", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.95},
    {"date": "2026-12-04", "name": "Emploi US (NFP)", "region": "US", "category": "Macro Forward", "weight": 0.85},
    {"date": "2026-12-10", "name": "Inflation US (CPI)", "region": "US", "category": "Macro Forward", "weight": 0.95},
    {"date": "2026-12-11", "name": "Broadcom (AVGO) — Earnings IA", "region": "GLOBAL", "category": "Earnings IA", "weight": 0.80},
]


def _generate_recurring_macro_events(start_year: int = 2021, end_year: int = 2027) -> list[dict[str, Any]]:
    """Génère les dates calendaires connues à l'avance : NFP (1er vendredi), CPI (~12 du mois),
    Triple Witching (3e vendredi Mar/Jun/Sep/Dec) et saisons Earnings IA (fin Jan/Avr/Jul/Oct)."""
    out: list[dict[str, Any]] = []
    for yr in range(start_year, end_year + 1):
        for mo in range(1, 13):
            # 1er vendredi -> NFP
            d1 = dt.date(yr, mo, 1)
            nfp = d1 + dt.timedelta(days=(4 - d1.weekday()) % 7)
            out.append({"date": nfp.isoformat(), "name": "Emploi US (NFP)", "region": "US", "category": "Macro Forward", "weight": 0.80})
            # ~12e jour -> CPI US (jour ouvré)
            cpi = dt.date(yr, mo, 12)
            while cpi.weekday() >= 5:
                cpi += dt.timedelta(days=1)
            out.append({"date": cpi.isoformat(), "name": "Inflation US (CPI)", "region": "US", "category": "Macro Forward", "weight": 0.90})
            # BCE (réunions ~6 fois par an, 2e jeudi pair / impair)
            if mo in (1, 3, 4, 6, 7, 9, 10, 12):
                d_thu = d1 + dt.timedelta(days=(3 - d1.weekday()) % 7 + 7)
                out.append({"date": d_thu.isoformat(), "name": "Réunion BCE (Taux & Guidance)", "region": "EU", "category": "Banque Centrale", "weight": 0.85})
            # Triple Witching Options
            if mo in (3, 6, 9, 12):
                tw = d1 + dt.timedelta(days=(4 - d1.weekday()) % 7 + 14)
                out.append({"date": tw.isoformat(), "name": "Expiration Options (Triple Witching)", "region": "GLOBAL", "category": "Flux Options", "weight": 0.65})
            # Earnings Méga-Caps IA (ASML / MSFT / META / GOOGL / AMZN)
            if mo in (1, 4, 7, 10):
                asml = dt.date(yr, mo, 17)
                while asml.weekday() >= 5:
                    asml += dt.timedelta(days=1)
                out.append({"date": asml.isoformat(), "name": "Résultats ASML (Semi-conducteurs EU/IA)", "region": "EU", "category": "Earnings IA", "weight": 0.80})
                msft = dt.date(yr, mo, 26)
                while msft.weekday() >= 5:
                    msft += dt.timedelta(days=1)
                out.append({"date": msft.isoformat(), "name": "Semaine Mégacaps IA (MSFT / META / GOOGL / AMZN)", "region": "US", "category": "Earnings IA", "weight": 0.90})
    return out


def build_catalyst_calendar(custom_events: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    explicit = KEY_SCHEDULED_EVENTS + (custom_events or [])
    explicit_monthly_keys: set[tuple[str, str, str]] = set()
    for ev in explicit:
        d = str(ev.get("date", ""))[:10]
        nm = str(ev.get("name", ""))
        reg = str(ev.get("region", "GLOBAL")).upper()
        for tag in ("CPI", "NFP", "BCE", "FOMC"):
            if tag in nm.upper():
                explicit_monthly_keys.add((d[:7], reg, tag))

    seen: dict[tuple[str, str], dict[str, Any]] = {}
    for ev in _generate_recurring_macro_events():
        d = str(ev.get("date", ""))[:10]
        nm = str(ev.get("name", "")).upper()
        reg = str(ev.get("region", "GLOBAL")).upper()
        if any((d[:7], reg, tag) in explicit_monthly_keys for tag in ("CPI", "NFP", "BCE") if tag in nm):
            continue
        seen[(d, str(ev.get("category", "")))] = {
            "date": d,
            "name": str(ev.get("name", "Catalyseur")),
            "region": reg,
            "category": str(ev.get("category", "Macro Forward")),
            "weight": float(ev.get("weight", 0.8)),
        }
    for ev in explicit:
        d = str(ev.get("date", ""))[:10]
        if len(d) != 10:
            continue
        seen[(d, str(ev.get("category", "")))] = {
            "date": d,
            "name": str(ev.get("name", "Catalyseur")),
            "region": str(ev.get("region", "GLOBAL")).upper(),
            "category": str(ev.get("category", "Macro Forward")),
            "weight": float(ev.get("weight", 0.8)),
        }
    return sorted(seen.values(), key=lambda x: (x["date"], -x["weight"]))


def decompose_event_implied_vol(
    vix9d: float | None,
    vix: float | None,
    vix3m: float | None,
    v2x: float | None,
    region: str = "US",
    upcoming_events: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Décomposition analytique de la variance implicite d'événement :
    σ²_event = max(0, T_short * IV_short² - T_short * IV_base²) sur base annualisée 252j.
    Exprime le mouvement implicite 1-sigma (±%) pricé par les options sur la fenêtre H=5j et sur le catalyseur.
    """
    if region == "EU":
        iv_short = float(v2x) / 100.0 if is_num(v2x) and v2x > 0 else (float(vix) / 100.0 if is_num(vix) else 0.18)
        iv_base = float(vix3m) / 100.0 if is_num(vix3m) and vix3m > 0 else iv_short * 1.03
        t_short_days = 21.0
    else:
        has_9d = is_num(vix9d) and vix9d > 0
        iv_short = float(vix9d) / 100.0 if has_9d else (float(vix) / 100.0 if is_num(vix) and vix > 0 else 0.18)
        iv_base = float(vix3m) / 100.0 if is_num(vix3m) and vix3m > 0 else (float(vix) / 100.0 if is_num(vix) else 0.18)
        t_short_days = 6.5 if has_9d else 21.0

    # Mouvement implicite hebdomadaire (5 séances) pricé par le marché options
    implied_move_5d_pct = iv_short * math.sqrt(5.0 / 252.0) * 100.0
    implied_move_1d_base_pct = iv_base * math.sqrt(1.0 / 252.0) * 100.0

    # Excès de variance concentrée sur la fenêtre court terme (backwardation = prime d'événement)
    excess_var_total = max(0.0, (t_short_days / 252.0) * (iv_short * iv_short - iv_base * iv_base))
    event_move_1sigma_pct = math.sqrt(excess_var_total + (iv_base * iv_base) / 252.0) * 100.0
    event_premium_pct = math.sqrt(excess_var_total) * 100.0

    events = upcoming_events or []
    n_high = sum(1 for e in events if e.get("days_ahead", 99) <= 5 and e.get("weight", 0) >= 0.8)
    nearest = events[0] if events else None

    if nearest and nearest["days_ahead"] <= 2 and (event_premium_pct >= 0.5 or nearest["weight"] >= 0.9):
        advisory = (
            f"Catalyseur majeur imminent (J+{nearest['days_ahead']} : {nearest['name']}) — "
            f"le marché options price ±{event_move_1sigma_pct:.2f} % sur l'événement (prime pure {event_premium_pct:.2f} %). "
            "Privilégier une entrée post-catalyseur ou maintenir la couverture Futures."
        )
    elif n_high >= 2:
        advisory = (
            f"Semaine chargée ({n_high} catalyseurs majeurs sous 5 séances, move implicite 5j = ±{implied_move_5d_pct:.2f} %). "
            "Risque binaire élevé : exiger une forte asymétrie P90/|P10| avant d'augmenter le risque."
        )
    elif nearest and nearest["days_ahead"] <= 5:
        advisory = (
            f"Prochain catalyseur dans J+{nearest['days_ahead']} ({nearest['name']}) · "
            f"Move implicite 5j pricé par les options : ±{implied_move_5d_pct:.2f} % (base 1j : ±{implied_move_1d_base_pct:.2f} %)."
        )
    else:
        advisory = (
            f"Fenêtre dégagée sur les 5 prochaines séances · "
            f"Move implicite 5j pricé par les options : ±{implied_move_5d_pct:.2f} %."
        )

    return {
        "region": region,
        "iv_short_pct": round(iv_short * 100.0, 2),
        "iv_base_pct": round(iv_base * 100.0, 2),
        "implied_move_5d_pct": round(implied_move_5d_pct, 2),
        "implied_move_1d_base_pct": round(implied_move_1d_base_pct, 2),
        "event_move_1sigma_pct": round(event_move_1sigma_pct, 2),
        "event_premium_pct": round(event_premium_pct, 2),
        "n_major_5d": n_high,
        "nearest_event": nearest,
        "advisory_fr": advisory,
    }


def upcoming_catalysts_at(
    date_iso: str,
    calendar: list[dict[str, Any]],
    horizon_days: int = 10,
    region: str | None = None,
) -> list[dict[str, Any]]:
    """Renvoie les catalyseurs strictement futurs (T+1 -> T+horizon_days calendaires/ouvrés)."""
    d0 = dt.date.fromisoformat(date_iso)
    out: list[dict[str, Any]] = []
    for ev in calendar:
        if ev["date"] <= date_iso:
            continue
        d_ev = dt.date.fromisoformat(ev["date"])
        cal_diff = (d_ev - d0).days
        if cal_diff > int(horizon_days * 1.5) + 2:
            break
        if region and ev["region"] not in (region, "GLOBAL"):
            continue
        # Compter les jours ouvrés jusqu'à l'événement
        b_days = 0
        cur = d0 + dt.timedelta(days=1)
        while cur <= d_ev:
            if cur.weekday() < 5:
                b_days += 1
            cur += dt.timedelta(days=1)
        if 1 <= b_days <= horizon_days:
            item = dict(ev)
            item["days_ahead"] = b_days
            out.append(item)
    return out


def compute_catalyst_pressure_series(
    dates: Sequence[str],
    calendar: list[dict[str, Any]],
    region: str = "US",
) -> list[float]:
    """Série causale de pression catalyseurs sur T+1..T+5 (somme pondérée décroissante en 1/d)."""
    ev_dates = [(dt.date.fromisoformat(e["date"]), e["weight"], e["region"]) for e in calendar]
    out = [0.0] * len(dates)
    j_start = 0
    n_ev = len(ev_dates)
    for t, d_iso in enumerate(dates):
        d0 = dt.date.fromisoformat(d_iso)
        while j_start < n_ev and ev_dates[j_start][0] <= d0:
            j_start += 1
        score = 0.0
        for j in range(j_start, n_ev):
            d_ev, w, reg = ev_dates[j]
            diff = (d_ev - d0).days
            if diff > 8:
                break
            if reg in (region, "GLOBAL"):
                score += w / max(1.0, float(diff))
        out[t] = round(score, 4)
    return out
