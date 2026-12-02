"""Connecteur Python automatique gratuit (FRED + CBOE + Yahoo Finance, zéro clé API)
pour maintenir les signaux Forward à jour même sans exporter Bloomberg.
"""

from __future__ import annotations

import csv
import io
import json
import urllib.error
import urllib.request
from typing import Any

from forward_ai_quant.config import UNIVERSE
from forward_ai_quant.data.loaders import ForwardDataset, parse_numeric_cell

FRED_SERIES = {
    "US2Y": "DGS2",
    "US10Y": "DGS10",
    "US_TIPS10Y": "DFII10",
    "US_5Y5Y": "T5YIFR",
    "US_HY_OAS": "BAMLH0A0HYM2",
    "EU_HY_OAS": "BAMLHE00EHYIOAS",
    "VIX": "VIXCLS",
}

CBOE_CSV_URLS = {
    "VIX9D": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX9D_History.csv",
    "VIX3M": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX3M_History.csv",
    "VIX6M": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX6M_History.csv",
    "VVIX": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VVIX_History.csv",
    "SKEW": "https://cdn.cboe.com/api/global/us_indices/daily_prices/SKEW_History.csv",
    "COR3M": "https://cdn.cboe.com/api/global/us_indices/daily_prices/COR3M_History.csv",
}

USER_AGENT = "ForwardAIQuantV5/1.0 (Institutional Research)"


def _http_get_text(url: str, timeout: float = 8.0) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def fetch_fred_series(series_id: str, timeout: float = 8.0) -> dict[str, float]:
    """Télécharge une série FRED publique en CSV (aucune clé API requise)."""
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}"
    text = _http_get_text(url, timeout=timeout)
    out: dict[str, float] = {}
    reader = csv.reader(io.StringIO(text))
    next(reader, None)
    for row in reader:
        if len(row) >= 2 and len(row[0]) == 10:
            v = parse_numeric_cell(row[1])
            if v is not None:
                out[row[0]] = v
    return out


def fetch_cboe_series(key: str, timeout: float = 8.0) -> dict[str, float]:
    """Télécharge l'historique officiel CBOE (VIX9D, VIX3M, VVIX, SKEW, COR3M)."""
    url = CBOE_CSV_URLS[key]
    text = _http_get_text(url, timeout=timeout)
    out: dict[str, float] = {}
    reader = csv.reader(io.StringIO(text))
    header = next(reader, None) or []
    val_col = len(header) - 1
    for i, h in enumerate(header):
        if "CLOSE" in h.upper() or key in h.upper():
            val_col = i
            break
    for row in reader:
        if len(row) <= val_col:
            continue
        raw_d = row[0].strip()
        if "/" in raw_d:
            parts = raw_d.split("/")
            if len(parts) == 3:
                d_iso = f"{parts[2].zfill(4)}-{parts[0].zfill(2)}-{parts[1].zfill(2)}"
            else:
                continue
        elif len(raw_d) == 10:
            d_iso = raw_d
        else:
            continue
        v = parse_numeric_cell(row[val_col])
        if v is not None:
            out[d_iso] = v
    return out


def fetch_yahoo_prices(symbol: str, range_str: str = "5y", timeout: float = 8.0) -> dict[str, float]:
    """Récupère les clôtures ajustées Yahoo Finance v8 (zéro dépendance externe)."""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range={range_str}&interval=1d"
    payload = json.loads(_http_get_text(url, timeout=timeout))
    result = payload.get("chart", {}).get("result", [])
    if not result:
        return {}
    ts_list = result[0].get("timestamp", [])
    quotes = result[0].get("indicators", {}).get("quote", [{}])[0].get("close", [])
    import datetime as dt

    out: dict[str, float] = {}
    for ts, close in zip(ts_list, quotes):
        if close is not None:
            d_iso = dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).date().isoformat()
            out[d_iso] = float(close)
    return out


def enrich_dataset_with_free_feeds(
    base_dataset: ForwardDataset,
    timeout: float = 6.0,
) -> tuple[ForwardDataset, dict[str, Any]]:
    """Enrichit un jeu existant avec les séries Forward gratuites (FRED + CBOE) si réseau disponible.
    Ne casse jamais hors-ligne : renvoie un rapport détaillé des séries mises à jour / ignorées.
    """
    ds = base_dataset.clone()
    updated: list[str] = []
    errors: dict[str, str] = {}
    date_set = ds.dates

    def merge_macro(key: str, data_map: dict[str, float]) -> None:
        existing = ds.macro.get(key) or [None] * len(date_set)
        merged = list(existing)
        last_val = None
        hits = 0
        for i, d in enumerate(date_set):
            if d in data_map:
                merged[i] = data_map[d]
                last_val = data_map[d]
                hits += 1
            elif merged[i] is not None:
                last_val = merged[i]
            elif last_val is not None:
                merged[i] = last_val
        if hits > 0:
            ds.macro[key] = merged
            updated.append(key)

    for key, fred_id in FRED_SERIES.items():
        try:
            merge_macro(key, fetch_fred_series(fred_id, timeout=timeout))
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            errors[f"FRED:{key}"] = str(exc)

    for key in CBOE_CSV_URLS:
        try:
            merge_macro(key, fetch_cboe_series(key, timeout=timeout))
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            errors[f"CBOE:{key}"] = str(exc)

    ds.meta["n_macro"] = sum(1 for arr in ds.macro.values() if any(v is not None for v in arr))
    ds.meta["has_cor3m"] = "COR3M" in ds.macro and any(v is not None for v in ds.macro["COR3M"])
    ds.meta["has_vvix"] = "VVIX" in ds.macro and any(v is not None for v in ds.macro["VVIX"])
    ds.meta["has_vix9d"] = "VIX9D" in ds.macro and any(v is not None for v in ds.macro["VIX9D"])
    ds.meta["has_tips"] = "US_TIPS10Y" in ds.macro and any(v is not None for v in ds.macro["US_TIPS10Y"])

    status = {
        "updated_series": updated,
        "n_updated": len(updated),
        "errors": errors,
        "offline": len(updated) == 0 and len(errors) > 0,
        "message_fr": (
            f"{len(updated)} séries Forward actualisées depuis FRED/CBOE ({', '.join(updated)})."
            if updated
            else "Accès FRED/CBOE indisponible (mode hors-ligne ou pare-feu) — jeu local conservé intact."
        ),
    }
    return ds, status
