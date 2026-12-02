"""Configuration institutionnelle de l'univers US & Europe (25 actifs, 19 séries Forward, consensus BEST_*)."""

from __future__ import annotations

GICS_SECTORS = [
    {"key": "IT", "name": "Technologies de l'info", "short": "Tech", "us_ticker": "S5INFT Index", "eu_ticker": "MXEU0IT Index", "us_etf": "XLK", "eu_etf": "EXV3.DE"},
    {"key": "FIN", "name": "Financières", "short": "Financières", "us_ticker": "S5FINL Index", "eu_ticker": "MXEU0FN Index", "us_etf": "XLF", "eu_etf": "EXV1.DE"},
    {"key": "HC", "name": "Santé", "short": "Santé", "us_ticker": "S5HLTH Index", "eu_ticker": "MXEU0HC Index", "us_etf": "XLV", "eu_etf": "EXV4.DE"},
    {"key": "CD", "name": "Conso. Discrétionnaire", "short": "Conso. Discr.", "us_ticker": "S5COND Index", "eu_ticker": "MXEU0CD Index", "us_etf": "XLY", "eu_etf": "EXV5.DE"},
    {"key": "COMM", "name": "Services de Comm.", "short": "Comm.", "us_ticker": "S5TELS Index", "eu_ticker": "MXEU0TC Index", "us_etf": "XLC", "eu_etf": "EXV2.DE"},
    {"key": "IND", "name": "Industrie", "short": "Industrie", "us_ticker": "S5INDU Index", "eu_ticker": "MXEU0IN Index", "us_etf": "XLI", "eu_etf": "EXH4.DE"},
    {"key": "CS", "name": "Conso. de Base", "short": "Conso. Base", "us_ticker": "S5CONS Index", "eu_ticker": "MXEU0CS Index", "us_etf": "XLP", "eu_etf": "EXH3.DE"},
    {"key": "EN", "name": "Énergie", "short": "Énergie", "us_ticker": "S5ENRS Index", "eu_ticker": "MXEU0EN Index", "us_etf": "XLE", "eu_etf": "EXH1.DE"},
    {"key": "UTIL", "name": "Services aux Collectivités", "short": "Collectivités", "us_ticker": "S5UTIL Index", "eu_ticker": "MXEU0UT Index", "us_etf": "XLU", "eu_etf": "EXH9.DE"},
    {"key": "RE", "name": "Immobilier", "short": "Immobilier", "us_ticker": "S5RLST Index", "eu_ticker": "SX86P Index", "us_etf": "XLRE", "eu_etf": "EXI5.DE"},
    {"key": "MAT", "name": "Matériaux", "short": "Matériaux", "us_ticker": "S5MATR Index", "eu_ticker": "MXEU0MT Index", "us_etf": "XLB", "eu_etf": "EXV6.DE"},
]

FLAGSHIP_INDICES = [
    {"id": "SPX", "name": "S&P 500", "short": "S&P 500", "ticker": "SPX Index", "region": "US", "kind": "index", "futures": "ES (E-mini S&P 500)", "yahoo": "^GSPC"},
    {"id": "SX5P", "name": "STOXX Europe 50", "short": "STOXX 50", "ticker": "SX5P Index", "region": "EU", "kind": "index", "futures": "VG / FESX (Euro STOXX)", "yahoo": "^STOXX50E"},
    {"id": "SXXP", "name": "STOXX Europe 600", "short": "STOXX 600", "ticker": "SXXP Index", "region": "EU", "kind": "index", "futures": "FXXP / SX5E Proxy", "yahoo": "^STOXX"},
]


def build_universe() -> list[dict]:
    assets = list(FLAGSHIP_INDICES)
    for s in GICS_SECTORS:
        assets.append({
            "id": f"US_{s['key']}",
            "name": f"S&P 500 {s['name']}",
            "short": f"US {s['short']}",
            "ticker": s["us_ticker"],
            "region": "US",
            "kind": "sector",
            "gics_key": s["key"],
            "futures": "ES (E-mini S&P 500)",
            "yahoo": s["us_etf"],
        })
    for s in GICS_SECTORS:
        assets.append({
            "id": f"EU_{s['key']}",
            "name": f"Europe {s['name']}",
            "short": f"EU {s['short']}",
            "ticker": s["eu_ticker"],
            "region": "EU",
            "kind": "sector",
            "gics_key": s["key"],
            "futures": "VG / FESX",
            "yahoo": s["eu_etf"],
        })
    return assets


UNIVERSE = build_universe()
ASSETS_BY_ID = {a["id"]: a for a in UNIVERSE}
SECTOR_IDS = [a["id"] for a in UNIVERSE if a["kind"] == "sector"]

# 19 Séries Macro & Surface Options 100 % Forward
FORWARD_MACRO_SERIES = [
    {"key": "VIX9D", "name": "CBOE VIX 9 Jours (Event Vol CT)", "ticker": "VIX9D Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "VIX", "name": "CBOE VIX (Vol. implicite 1M US)", "ticker": "VIX Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "VIX3M", "name": "CBOE VIX 3M (Terme Vol US)", "ticker": "VIX3M Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "VIX6M", "name": "CBOE VIX 6M (Terme Long US)", "ticker": "VIX6M Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "VVIX", "name": "CBOE VVIX (Volatilité de la Vol US)", "ticker": "VVIX Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "SKEW", "name": "CBOE SKEW (Prime de queue gauche US)", "ticker": "SKEW Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "COR3M", "name": "CBOE COR3M (Corrélation Implicite 3M — Cluster IA)", "ticker": "COR3M Index", "region": "US", "pillar": "Options Implicite"},
    {"key": "V2X", "name": "VSTOXX (Vol. implicite Europe)", "ticker": "V2X Index", "region": "EU", "pillar": "Options Implicite"},
    {"key": "US_HY_OAS", "name": "US High Yield OAS (Défaut implicite US)", "ticker": "LF98OAS Index", "region": "US", "pillar": "Taux & Crédit Forward"},
    {"key": "EU_HY_OAS", "name": "Europe High Yield OAS (Défaut implicite EU)", "ticker": "LP01OAS Index", "region": "EU", "pillar": "Taux & Crédit Forward"},
    {"key": "US2Y", "name": "US Treasury 2Y Yield (Politique Fed anticipée)", "ticker": "USGG2YR Index", "region": "US", "pillar": "Taux & Crédit Forward"},
    {"key": "US10Y", "name": "US Treasury 10Y Yield (Taux d'actualisation US)", "ticker": "USGG10YR Index", "region": "US", "pillar": "Taux & Crédit Forward"},
    {"key": "DE2Y", "name": "Schatz 2Y Yield (Politique BCE anticipée)", "ticker": "GTDEM2Y Govt", "region": "EU", "pillar": "Taux & Crédit Forward"},
    {"key": "DE10Y", "name": "Bund 10Y Yield (Taux d'actualisation EU)", "ticker": "GTDEM10Y Govt", "region": "EU", "pillar": "Taux & Crédit Forward"},
    {"key": "US_TIPS10Y", "name": "US TIPS 10Y Real Yield (Taux réel US)", "ticker": "USGGT10Y Index", "region": "US", "pillar": "Taux & Crédit Forward"},
    {"key": "US_5Y5Y", "name": "US 5Y5Y Forward Inflation Breakeven", "ticker": "FWISUS55 Index", "region": "US", "pillar": "Taux & Crédit Forward"},
    {"key": "CESIUSD", "name": "Citi Economic Surprise Index US", "ticker": "CESIUSD Index", "region": "US", "pillar": "Macro Forward"},
    {"key": "CESIEUR", "name": "Citi Economic Surprise Index Europe", "ticker": "CESIEUR Index", "region": "EU", "pillar": "Macro Forward"},
    {"key": "SPW", "name": "S&P 500 Equal-Weight (Concentration Méga-Caps IA)", "ticker": "SPW Index", "region": "US", "pillar": "Dispersion Structurelle"},
]

MACRO_BY_KEY = {m["key"]: m for m in FORWARD_MACRO_SERIES}


def normalize_header(raw: str) -> str:
    return (
        str(raw or "")
        .lstrip("\ufeff")
        .strip()
        .upper()
        .replace("’", "")
        .replace("'", "")
    )


def build_column_lookup() -> dict[str, str]:
    lut: dict[str, str] = {}
    for a in UNIVERSE:
        for alias in (a["id"], a["ticker"], a["ticker"].replace(" Index", ""), a["name"], a["short"]):
            lut[normalize_header(alias)] = a["id"]
    for m in FORWARD_MACRO_SERIES:
        for alias in (
            m["key"],
            m["ticker"],
            m["ticker"].replace(" Index", "").replace(" Govt", ""),
        ):
            lut[normalize_header(alias)] = m["key"]
    extras = {
        "SPX": "SPX",
        "S&P 500": "SPX",
        "SX5P": "SX5P",
        "SXXP": "SXXP",
        "VSTOXX": "V2X",
        "LF98OAS": "US_HY_OAS",
        "LP01OAS": "EU_HY_OAS",
        "USGG10YR": "US10Y",
        "USGG2YR": "US2Y",
        "GTDEM10Y": "DE10Y",
        "GTDEM2Y": "DE2Y",
        "USGGT10Y": "US_TIPS10Y",
        "FWISUS55": "US_5Y5Y",
        "USGGBE10": "US_5Y5Y",
        "MXEU0RE INDEX": "EU_RE",
        "MXEU0RE": "EU_RE",
        "COR3M": "COR3M",
        "ICJ": "COR3M",
        "JCJ": "COR3M",
    }
    for k, v in extras.items():
        lut[normalize_header(k)] = v
    return lut


COLUMN_LOOKUP = build_column_lookup()

REGIME_META_FR = {
    0: {"code": "DISPERSED_EXPANSION", "label": "Expansion Dispersée", "color": "#059669"},
    1: {"code": "RATES_CREDIT_STRESS", "label": "Stress Taux & Crédit", "color": "#d97706"},
    2: {"code": "SYSTEMIC_BREAK", "label": "Rupture Systémique (Corr → 1)", "color": "#dc2626"},
}

DECISION_META_FR = {
    "WARMUP": {"label": "Chauffe causale", "short": "Chauffe", "tone": "neutral"},
    "AVOID_HEDGE": {"label": "Éviter / Couverture Futures 100 %", "short": "Éviter (0 %)", "tone": "avoid"},
    "DEFENSIVE_HEDGE": {"label": "Prudence / Couverture Partielle", "short": "Prudence", "tone": "cautious"},
    "ASYMMETRIC_ENTRY": {"label": "Fenêtre d'Entrée Asymétrique", "short": "Entrée Favorable", "tone": "favorable"},
    "PRIME_FORWARD_ENTRY": {"label": "Entrée Optimale Forward (P90/|P10|)", "short": "Entrée Optimale", "tone": "prime"},
}
