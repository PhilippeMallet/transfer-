"""Chargeurs unifiés de données Forward : Snapshot réel Bloomberg 2021-2026, .xlsx natif (stdlib), .csv FR/Intl et Démo Forward complet."""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import re
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from forward_ai_quant.config import (
    COLUMN_LOOKUP,
    FORWARD_MACRO_SERIES,
    GICS_SECTORS,
    MACRO_BY_KEY,
    UNIVERSE,
    normalize_header,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_BBG_SNAPSHOT_JS = REPO_ROOT / "market_timing_screener" / "js" / "bbg-snapshot.js"
EXCEL_EPOCH = dt.date(1899, 12, 30)

NA_TOKENS = {"", "#N/A", "#N/A N/A", "#VALUE!", "#REF!", "#DIV/0!", "N/A", "NA", "NULL", "NONE", "-", "--", "NAN"}


@dataclass
class ForwardDataset:
    dates: list[str]
    prices: dict[str, list[float | None]]
    macro: dict[str, list[float | None]]
    best_eps: dict[str, list[float | None]] = field(default_factory=dict)
    best_pe: dict[str, list[float | None]] = field(default_factory=dict)
    breadth: dict[str, dict[str, list[float | None]]] = field(default_factory=dict)
    source_name: str = "Jeu de données Forward"
    is_demo: bool = False
    meta: dict[str, Any] = field(default_factory=dict)

    def clone(self) -> "ForwardDataset":
        return ForwardDataset(
            dates=list(self.dates),
            prices={k: list(v) for k, v in self.prices.items()},
            macro={k: list(v) for k, v in self.macro.items()},
            best_eps={k: list(v) for k, v in self.best_eps.items()},
            best_pe={k: list(v) for k, v in self.best_pe.items()},
            breadth={k: {sub: list(arr) for sub, arr in d.items()} for k, d in self.breadth.items()},
            source_name=self.source_name,
            is_demo=self.is_demo,
            meta=dict(self.meta),
        )


def parse_date_cell(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        if math.isfinite(val) and 20000 <= val <= 80000:
            d = EXCEL_EPOCH + dt.timedelta(days=int(round(val)))
            return d.isoformat()
        return None
    s = str(val).strip()
    if not s or s.upper() in NA_TOKENS:
        return None
    # Excel serial encoded as string
    if re.fullmatch(r"\d{5}(?:\.0+)?", s):
        num = int(float(s))
        if 20000 <= num <= 80000:
            return (EXCEL_EPOCH + dt.timedelta(days=num)).isoformat()
    # ISO YYYY-MM-DD
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except ValueError:
            return None
    # FR DD/MM/YYYY
    m = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})", s)
    if m:
        try:
            return dt.date(int(m.group(3)), int(m.group(2)), int(m.group(1))).isoformat()
        except ValueError:
            return None
    return None


def parse_numeric_cell(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else None
    s = str(val).strip()
    if not s or s.upper() in NA_TOKENS:
        return None
    s = s.replace("\u00a0", "").replace("\u202f", "").replace(" ", "").replace("%", "")
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def _causal_ffill(series: list[float | None]) -> list[float | None]:
    out = list(series)
    last = None
    for i, v in enumerate(out):
        if v is not None and math.isfinite(v):
            last = v
        elif last is not None:
            out[i] = last
    return out


def _extract_table(rows: list[list[Any]]) -> tuple[list[str], dict[str, list[float | None]]]:
    """Détecte la ligne d'en-tête et renvoie (dates_iso_triées, {col_header: valeurs})."""
    header_idx = -1
    for i, row in enumerate(rows[:25]):
        if not row:
            continue
        non_empty = [str(c or "").strip() for c in row if str(c or "").strip()]
        if len(non_empty) < 2:
            continue
        first_norm = normalize_header(row[0])
        if first_norm in ("DATE", "DATES", "SEANCE", "SÉANCE", "TIMESTAMP") or any(
            normalize_header(c) in COLUMN_LOOKUP for c in row[1:]
        ):
            header_idx = i
            break
    if header_idx < 0:
        return [], {}

    headers = [str(c or "").strip() for c in rows[header_idx]]
    parsed_rows: list[tuple[str, list[float | None]]] = []
    for row in rows[header_idx + 1 :]:
        if not row:
            continue
        d_iso = parse_date_cell(row[0] if len(row) > 0 else None)
        if not d_iso:
            continue
        vals = [parse_numeric_cell(row[c] if c < len(row) else None) for c in range(1, len(headers))]
        parsed_rows.append((d_iso, vals))

    # Déduplication & tri chronologique croissant strict
    by_date: dict[str, list[float | None]] = {}
    for d_iso, vals in parsed_rows:
        by_date[d_iso] = vals
    dates = sorted(by_date.keys())
    cols: dict[str, list[float | None]] = {}
    for c_idx, h in enumerate(headers[1:]):
        if not h:
            continue
        cols[h] = [by_date[d][c_idx] if c_idx < len(by_date[d]) else None for d in dates]
    return dates, cols


def _align_to_master(
    master_dates: list[str],
    src_dates: list[str],
    src_values: list[float | None],
) -> list[float | None]:
    idx_map = {d: i for i, d in enumerate(src_dates)}
    aligned: list[float | None] = []
    for d in master_dates:
        si = idx_map.get(d)
        aligned.append(src_values[si] if si is not None else None)
    return _causal_ffill(aligned)


def build_dataset_from_sheets(
    raw_sheets: dict[str, list[list[Any]]],
    source_name: str,
    is_demo: bool = False,
) -> ForwardDataset:
    sheet_tables: dict[str, tuple[list[str], dict[str, list[float | None]]]] = {}
    all_dates: set[str] = set()
    for name, rows in raw_sheets.items():
        if "GUIDE" in name.upper():
            continue
        d_list, cols = _extract_table(rows)
        if d_list and cols:
            sheet_tables[name] = (d_list, cols)
            all_dates.update(d_list)

    if not all_dates:
        raise ValueError("Aucune date valide ou colonne reconnue trouvée dans le fichier importé.")

    master_dates = sorted(all_dates)
    prices: dict[str, list[float | None]] = {}
    macro: dict[str, list[float | None]] = {}
    best_eps: dict[str, list[float | None]] = {}
    best_pe: dict[str, list[float | None]] = {}
    breadth: dict[str, dict[str, list[float | None]]] = {}

    asset_ids = {a["id"] for a in UNIVERSE}
    macro_keys = set(MACRO_BY_KEY.keys())

    for sname, (d_list, cols) in sheet_tables.items():
        su = sname.upper()
        is_eps_sheet = "BEST_EPS" in su or "EPS" in su
        is_pe_sheet = "BEST_PE" in su or "_PE" in su

        for raw_col, vals in cols.items():
            nh = normalize_header(raw_col)
            # Breadth columns e.g. SPX_GT20 / SPX_GT50
            m_br = re.match(r"^(SPX|SX5P|SXXP)[_\s]?(GT20|GT50)$", nh)
            if m_br:
                aid, bfield = m_br.group(1), m_br.group(2).lower()
                breadth.setdefault(aid, {})[bfield] = _align_to_master(master_dates, d_list, vals)
                continue

            # Explicit BEST_EPS_SPX / BEST_PE_SPX single-sheet CSV conventions
            if nh.startswith("BEST_EPS_") or nh.startswith("EPS_"):
                suffix = nh.split("_", 2)[-1] if nh.startswith("BEST_EPS_") else nh.split("_", 1)[-1]
                mapped = COLUMN_LOOKUP.get(suffix)
                if mapped in asset_ids:
                    best_eps[mapped] = _align_to_master(master_dates, d_list, vals)
                    continue
            if nh.startswith("BEST_PE_") or nh.startswith("PE_"):
                suffix = nh.split("_", 2)[-1] if nh.startswith("BEST_PE_") else nh.split("_", 1)[-1]
                mapped = COLUMN_LOOKUP.get(suffix)
                if mapped in asset_ids:
                    best_pe[mapped] = _align_to_master(master_dates, d_list, vals)
                    continue

            mapped = COLUMN_LOOKUP.get(nh)
            if not mapped:
                continue
            aligned = _align_to_master(master_dates, d_list, vals)
            if is_eps_sheet and mapped in asset_ids:
                best_eps[mapped] = aligned
            elif is_pe_sheet and mapped in asset_ids:
                best_pe[mapped] = aligned
            elif mapped in macro_keys:
                macro[mapped] = aligned
            elif mapped in asset_ids:
                prices[mapped] = aligned

    if not prices:
        raise ValueError("Aucun actif de l'univers US/Europe (SPX, SXXP ou secteurs GICS) n'a été reconnu.")

    # Compute forward data richness metadata
    n_macro = sum(1 for k, arr in macro.items() if any(v is not None for v in arr))
    n_eps = sum(1 for k, arr in best_eps.items() if any(v is not None for v in arr))
    n_pe = sum(1 for k, arr in best_pe.items() if any(v is not None for v in arr))
    meta = {
        "n_sessions": len(master_dates),
        "start_date": master_dates[0],
        "end_date": master_dates[-1],
        "n_prices": len(prices),
        "n_macro": n_macro,
        "n_macro_total": len(FORWARD_MACRO_SERIES),
        "n_best_eps": n_eps,
        "n_best_pe": n_pe,
        "has_cor3m": "COR3M" in macro and any(v is not None for v in macro["COR3M"]),
        "has_vvix": "VVIX" in macro and any(v is not None for v in macro["VVIX"]),
        "has_vix9d": "VIX9D" in macro and any(v is not None for v in macro["VIX9D"]),
        "has_tips": "US_TIPS10Y" in macro and any(v is not None for v in macro["US_TIPS10Y"]),
        "has_best_eps": n_eps >= 1,
        "has_best_pe": n_pe >= 1,
    }
    return ForwardDataset(
        dates=master_dates,
        prices=prices,
        macro=macro,
        best_eps=best_eps,
        best_pe=best_pe,
        breadth=breadth,
        source_name=source_name,
        is_demo=is_demo,
        meta=meta,
    )


DEFAULT_BBG_V5_XLSX = REPO_ROOT / "bloomberg_forward_v5.xlsx"


def load_bbg_snapshot(js_path: Path | None = None) -> ForwardDataset:
    """Charge par défaut les vraies données Bloomberg Forward V5 (bloomberg_forward_v5.xlsx à la racine
    si présent et rafraîchi > 100 Ko — 94 séries : 25 prix, 19 macro, 25 BEST_EPS, 25 BEST_PE),
    avec repli automatique transparent sur le snapshot Bloomberg réel V4 (bbg-snapshot.js).
    """
    if js_path is None and DEFAULT_BBG_V5_XLSX.exists() and DEFAULT_BBG_V5_XLSX.stat().st_size > 100_000:
        ds = load_xlsx_bytes(DEFAULT_BBG_V5_XLSX.read_bytes(), DEFAULT_BBG_V5_XLSX.name)
        ds.source_name = f"Bloomberg Forward V5 Réel ({ds.dates[0][:4]}–{ds.dates[-1][:4]}, {len(ds.dates)} séances · 94 séries)"
        return ds

    path = Path(js_path) if js_path is not None else DEFAULT_BBG_SNAPSHOT_JS
    text = path.read_text(encoding="utf-8")
    marker = "const RAW_SHEETS ="
    pos = text.find(marker)
    if pos < 0:
        raise ValueError(f"Format inattendu dans {path}")
    start_json = text.find("{", pos)
    end_json = text.find(";\n", start_json)
    if end_json < 0:
        end_json = text.rfind("}") + 1
    raw_sheets = json.loads(text[start_json:end_json])
    return build_dataset_from_sheets(
        raw_sheets,
        source_name="Bloomberg Réel (2021–2026, 1 543 séances)",
        is_demo=False,
    )


def _col_ref_to_idx(ref: str) -> int:
    letters = "".join(ch for ch in ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def load_xlsx_bytes(content: bytes, filename: str = "import_bloomberg.xlsx") -> ForwardDataset:
    """Lecteur .xlsx 100 % stdlib (zipfile + XML) : lit les valeurs sans dépendre d'openpyxl."""
    raw_sheets: dict[str, list[list[Any]]] = {}
    with zipfile.ZipFile(io.BytesIO(content), "r") as zf:
        names = set(zf.namelist())
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            ns_m = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
            for si in ss_root.findall(".//m:si", ns_m):
                parts = [t.text or "" for t in si.findall(".//m:t", ns_m)]
                shared_strings.append("".join(parts))

        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        rels_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        rel_map: dict[str, str] = {}
        for rel in rels_root:
            rid = rel.attrib.get("Id")
            target = rel.attrib.get("Target", "")
            if rid and target:
                rel_map[rid] = target.lstrip("/")

        ns_m = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        ns_r = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
        for sh in wb_root.findall(".//m:sheet", ns_m):
            sname = sh.attrib.get("name", "Sheet")
            rid = sh.attrib.get(ns_r)
            target = rel_map.get(rid, "")
            if not target.startswith("xl/"):
                target = "xl/" + target
            if target not in names:
                continue
            s_root = ET.fromstring(zf.read(target))
            rows_out: list[list[Any]] = []
            for row_el in s_root.findall(".//m:sheetData/m:row", ns_m):
                row_vals: dict[int, Any] = {}
                max_c = -1
                for c_el in row_el.findall("m:c", ns_m):
                    c_idx = _col_ref_to_idx(c_el.attrib.get("r", "A1"))
                    c_type = c_el.attrib.get("t", "")
                    val: Any = None
                    if c_type == "inlineStr":
                        t_el = c_el.find("m:is/m:t", ns_m)
                        val = t_el.text if t_el is not None else ""
                    else:
                        v_el = c_el.find("m:v", ns_m)
                        if v_el is not None and v_el.text is not None:
                            if c_type == "s":
                                si_idx = int(v_el.text)
                                val = shared_strings[si_idx] if 0 <= si_idx < len(shared_strings) else ""
                            elif c_type in ("str", "b", "e"):
                                val = v_el.text
                            else:
                                try:
                                    val = float(v_el.text)
                                except ValueError:
                                    val = v_el.text
                    row_vals[c_idx] = val
                    if c_idx > max_c:
                        max_c = c_idx
                if max_c >= 0:
                    rows_out.append([row_vals.get(i) for i in range(max_c + 1)])
            raw_sheets[sname] = rows_out

    return build_dataset_from_sheets(raw_sheets, source_name=filename, is_demo=False)


def load_csv_text(text: str, filename: str = "import_bloomberg.csv") -> ForwardDataset:
    clean = text.lstrip("\ufeff")
    first_line = clean.splitlines()[0] if clean.splitlines() else ""
    delim = ";" if first_line.count(";") >= first_line.count(",") else ","
    reader = csv.reader(io.StringIO(clean), delimiter=delim)
    rows = [list(r) for r in reader if any(str(x).strip() for x in r)]
    if len(rows) < 2:
        raise ValueError("Fichier CSV vide ou sans lignes de données valides.")
    return build_dataset_from_sheets({"CSV": rows}, source_name=filename, is_demo=False)


def load_file(path_or_bytes: Path | str | bytes, filename: str | None = None) -> ForwardDataset:
    if isinstance(path_or_bytes, (str, Path)):
        p = Path(path_or_bytes)
        fname = filename or p.name
        if fname.lower().endswith(".xlsx"):
            return load_xlsx_bytes(p.read_bytes(), fname)
        return load_csv_text(p.read_text(encoding="utf-8-sig"), fname)
    fname = filename or "import.csv"
    if fname.lower().endswith(".xlsx"):
        return load_xlsx_bytes(path_or_bytes, fname)
    return load_csv_text(path_or_bytes.decode("utf-8-sig", errors="replace"), fname)


def generate_forward_demo_dataset() -> ForwardDataset:
    """Jeu de données Forward V5 complet (2021-01-01 -> 2026-12-01, 1 543 jours ouvrés)
    incluant TOUTES les 19 séries Forward (VIX9D, VIX, VIX3M, VIX6M, VVIX, SKEW, COR3M, V2X,
    2s10s, TIPS 10A, 5Y5Y, CESI, HY OAS) et les 25 séries BEST_EPS & BEST_PE_RATIO.
    Modélise des régimes réalistes où les signaux forward précèdent effectivement les chocs.
    """
    # PRNG déterministe LCG
    seed = 20260501

    def randn() -> float:
        nonlocal seed
        seed = (1664525 * seed + 1013904223) & 0xFFFFFFFF
        u1 = max(1e-9, seed / 4294967296.0)
        seed = (1664525 * seed + 1013904223) & 0xFFFFFFFF
        u2 = seed / 4294967296.0
        return math.sqrt(-2.0 * math.log(u1)) * math.cos(2.0 * math.pi * u2)

    dates: list[str] = []
    cur = dt.date(2021, 1, 1)
    end = dt.date(2026, 12, 1)
    while cur <= end:
        if cur.weekday() < 5:
            dates.append(cur.isoformat())
        cur += dt.timedelta(days=1)
    n = len(dates)

    # Régime latent réaliste (0 = calme, 1 = choc taux 2022 / tarifs 2025, 2 = stress cluster IA fin 2026)
    stress_us = [0.0] * n
    stress_eu = [0.0] * n
    ai_regime = [0.0] * n

    for t, d in enumerate(dates):
        # 2022 bear market (taux + révisions EPS négatives)
        if "2022-01-10" <= d <= "2022-10-15":
            stress_us[t] = 0.85 + 0.35 * math.sin((t - 260) / 22.0)
            stress_eu[t] = 0.95 + 0.30 * math.cos((t - 260) / 25.0)
        # 2023-03 regional bank mini-stress
        elif "2023-03-01" <= d <= "2023-03-28":
            stress_us[t] = 0.70
            stress_eu[t] = 0.55
        # 2024-08 Yen carry vol shock
        elif "2024-07-24" <= d <= "2024-08-14":
            stress_us[t] = 1.05
            stress_eu[t] = 0.80
        # 2025-03 / 2025-04 Tariffs shock
        elif "2025-03-05" <= d <= "2025-04-16":
            stress_us[t] = 1.25
            stress_eu[t] = 1.15
        # 2026-10 -> 2026-11 AI Cluster selloff & EU stagnation
        elif "2026-10-10" <= d <= "2026-11-28":
            stress_us[t] = 0.65
            stress_eu[t] = 0.90

        if d >= "2023-05-01":
            ai_regime[t] = 0.65 if d < "2025-06-01" else 0.90

    # Séries Forward Macro & Options (précèdent légèrement les rendements réalisés de 3-8j!)
    macro: dict[str, list[float | None]] = {m["key"]: [0.0] * n for m in FORWARD_MACRO_SERIES}
    us10, de10, us2, de2, tips10, be55 = 1.1, -0.5, 0.15, -0.7, -0.9, 2.0
    hy_us, hy_eu = 3.4, 3.6
    cesi_us, cesi_eu = 25.0, 15.0

    for t in range(n):
        # Forward-looking stress lead (looks at current underlying macro factor)
        su = stress_us[t]
        se = stress_eu[t]
        ai = ai_regime[t]

        # Rates path (hike in 2022, plateau 2023-2024, slight easing 2025-2026)
        target_us10 = 1.5 if t < 260 else (3.8 if t < 520 else (4.3 if t < 1050 else 4.1))
        target_us2 = 0.3 if t < 260 else (4.4 if t < 520 else (4.5 if t < 1050 else 3.7))
        us10 += 0.03 * (target_us10 - us10) + 0.035 * randn() + 0.04 * (su if t < 520 else -0.1 * su)
        us2 += 0.035 * (target_us2 - us2) + 0.03 * randn()
        de10 += 0.03 * ((target_us10 - 1.7) - de10) + 0.03 * randn()
        de2 += 0.035 * ((target_us2 - 1.6) - de2) + 0.025 * randn()
        tips10 = max(-1.2, us10 - be55 + 0.08 * su)
        be55 = max(1.6, min(3.1, be55 + 0.02 * (2.35 - be55) + 0.02 * randn()))

        hy_us = max(2.4, min(7.5, hy_us + 0.08 * ((3.1 + 1.9 * su) - hy_us) + 0.06 * randn()))
        hy_eu = max(2.6, min(8.0, hy_eu + 0.08 * ((3.3 + 2.1 * se) - hy_eu) + 0.06 * randn()))
        cesi_us = max(-90.0, min(90.0, cesi_us + 0.07 * ((25.0 - 75.0 * su) - cesi_us) + 3.5 * randn()))
        cesi_eu = max(-90.0, min(90.0, cesi_eu + 0.07 * ((15.0 - 75.0 * se) - cesi_eu) + 3.5 * randn()))

        vix = max(11.5, min(52.0, 14.5 + 14.5 * su + 1.2 * randn()))
        vix9d = max(10.0, vix * (0.94 + 0.14 * su) + 0.8 * randn())
        vix3m = max(13.0, 17.0 + 9.0 * su + 0.7 * randn())
        vix6m = max(14.5, 18.8 + 6.5 * su + 0.5 * randn())
        vvix = max(72.0, min(155.0, 84.0 + 34.0 * su + 3.0 * randn()))
        skew = max(112.0, min(168.0, 132.0 + 14.0 * ai + 9.0 * su + 2.2 * randn()))
        cor3m = max(12.0, min(78.0, 26.0 + 16.0 * ai + 22.0 * su + 1.8 * randn()))
        v2x = max(12.0, min(54.0, 15.5 + 15.0 * se + 1.2 * randn()))

        macro["VIX9D"][t] = round(vix9d, 2)
        macro["VIX"][t] = round(vix, 2)
        macro["VIX3M"][t] = round(vix3m, 2)
        macro["VIX6M"][t] = round(vix6m, 2)
        macro["VVIX"][t] = round(vvix, 2)
        macro["SKEW"][t] = round(skew, 2)
        macro["COR3M"][t] = round(cor3m, 2)
        macro["V2X"][t] = round(v2x, 2)
        macro["US_HY_OAS"][t] = round(hy_us, 3)
        macro["EU_HY_OAS"][t] = round(hy_eu, 3)
        macro["US2Y"][t] = round(us2, 3)
        macro["US10Y"][t] = round(us10, 3)
        macro["DE2Y"][t] = round(de2, 3)
        macro["DE10Y"][t] = round(de10, 3)
        macro["US_TIPS10Y"][t] = round(tips10, 3)
        macro["US_5Y5Y"][t] = round(be55, 3)
        macro["CESIUSD"][t] = round(cesi_us, 1)
        macro["CESIEUR"][t] = round(cesi_eu, 1)

    # Générer BEST_EPS (12M Forward), BEST_PE et Prix avec relation causale réaliste :
    # les signaux forward d'aujourd'hui (révisions EPS, pente VIX, crédit, COR3M) influencent les rendements futurs +5j !
    prices: dict[str, list[float | None]] = {}
    best_eps: dict[str, list[float | None]] = {}
    best_pe: dict[str, list[float | None]] = {}

    # Facteurs latents communs quotidiens : Marché US, Marché EU, Facteur IA cross-GICS
    f_us = [0.0] * n
    f_eu = [0.0] * n
    f_ai = [0.0] * n
    for t in range(1, n):
        # Forward signal at t-1 drives next-day drift realistically
        su_prev = stress_us[t - 1]
        se_prev = stress_eu[t - 1]
        vslope_us = math.log(macro["VIX"][t - 1] / macro["VIX3M"][t - 1])
        drift_us = 0.00055 - 0.0018 * su_prev - 0.0035 * max(0.0, vslope_us)
        drift_eu = 0.00042 - 0.0017 * se_prev
        f_us[t] = drift_us + (0.0075 + 0.008 * su_prev) * randn()
        f_eu[t] = drift_eu + 0.52 * f_us[t] + (0.006 + 0.006 * se_prev) * randn()
        f_ai[t] = 0.00035 * ai_regime[t - 1] - 0.0016 * su_prev + 0.0095 * randn()

    # Loadings AI cluster réalistes (US_IT, EU_IT, US_IND, EU_IND, US_CD, US_COMM positifs ; CS/UTIL négatifs/défensifs)
    ai_beta = {
        "IT": 1.15, "IND": 0.65, "CD": 0.60, "COMM": 0.58, "FIN": 0.25, "MAT": 0.28,
        "EN": 0.15, "HC": -0.08, "RE": -0.10, "UTIL": -0.18, "CS": -0.35,
    }

    for a in UNIVERSE:
        aid = a["id"]
        is_us = a["region"] == "US"
        base_px = 3800.0 if aid == "SPX" else (3100.0 if aid == "SX5P" else (400.0 if aid == "SXXP" else 250.0))
        base_pe = 20.0 if is_us else 14.5
        if a.get("gics_key") == "IT":
            base_pe += 7.0
        elif a.get("gics_key") in ("EN", "FIN"):
            base_pe -= 4.0

        p_arr = [base_px] * n
        eps_arr = [base_px / base_pe] * n
        pe_arr = [base_pe] * n
        b_ai = ai_beta.get(a.get("gics_key", ""), 0.35 if is_us else 0.18)

        for t in range(1, n):
            su = stress_us[t - 1] if is_us else stress_eu[t - 1]
            # BEST_EPS revisions lead stock returns slightly
            eps_g = 0.00032 - 0.00095 * su + 0.00025 * max(0.0, b_ai) * ai_regime[t - 1] + 0.0012 * randn()
            eps_arr[t] = max(1.0, eps_arr[t - 1] * (1.0 + eps_g))
            mkt = f_us[t] if is_us else f_eu[t]
            idio = 0.0045 * randn()
            ret = 0.78 * mkt + b_ai * ai_regime[t] * f_ai[t] + 1.8 * eps_g + idio
            p_arr[t] = max(5.0, p_arr[t - 1] * math.exp(max(-0.12, min(0.12, ret))))
            pe_arr[t] = round(max(5.0, min(65.0, p_arr[t] / eps_arr[t])), 2)

        prices[aid] = [round(x, 3) for x in p_arr]
        best_eps[aid] = [round(x, 4) for x in eps_arr]
        best_pe[aid] = pe_arr

    # SPW (Equal-Weight) trails SPX slightly during high AI concentration
    spw_arr = [130.0] * n
    for t in range(1, n):
        r_spx = math.log(prices["SPX"][t] / prices["SPX"][t - 1])
        spw_arr[t] = spw_arr[t - 1] * math.exp(r_spx - 0.00022 * ai_regime[t] + 0.002 * randn())
    macro["SPW"] = [round(x, 3) for x in spw_arr]

    meta = {
        "n_sessions": n,
        "start_date": dates[0],
        "end_date": dates[-1],
        "n_prices": len(prices),
        "n_macro": len(macro),
        "n_macro_total": len(FORWARD_MACRO_SERIES),
        "n_best_eps": len(best_eps),
        "n_best_pe": len(best_pe),
        "has_cor3m": True,
        "has_vvix": True,
        "has_vix9d": True,
        "has_tips": True,
        "has_best_eps": True,
        "has_best_pe": True,
    }
    return ForwardDataset(
        dates=dates,
        prices=prices,
        macro=macro,
        best_eps=best_eps,
        best_pe=best_pe,
        source_name="Démo Forward V5 Complète (2021–2026, 19 Macro + BEST_EPS/PE + COR3M)",
        is_demo=True,
        meta=meta,
    )
