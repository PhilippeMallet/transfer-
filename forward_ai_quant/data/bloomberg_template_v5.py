#!/usr/bin/env python3
"""Générateur 100 % stdlib (zéro dépendance externe) du classeur Bloomberg Forward V5 (.xlsx).

Tous les appels =BDH utilisent "Days=W" et "Fill=P" pour garantir un axe calendaire
strictement synchrone entre US, Europe, Options, Taux, Crédit et Consensus BEST_*.

Onglets générés :
1. GUIDE_FORWARD_V5      : Mode d'emploi institutionnel + cartographie complète des tickers
2. PRICES                : 25 actifs cotés (SPX, SX5P, SXXP + 22 secteurs GICS) — PX_LAST
3. FORWARD_OPTIONS_MACRO : 19 séries Forward (VIX9D/VIX/VIX3M/VIX6M/VVIX/SKEW/COR3M/V2X/2Y/10Y/TIPS/5Y5Y/HY/CESI/SPW)
4. FORWARD_BEST_EPS      : 25 actifs — BEST_EPS (BPA consensus 12M forward)
5. FORWARD_BEST_PE       : 25 actifs — BEST_PE_RATIO (P/E consensus 12M forward)
"""

from __future__ import annotations

import argparse
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

from forward_ai_quant.config import FORWARD_MACRO_SERIES, UNIVERSE

DEFAULT_START_DATE = "2021-01-01"
OUT_PATH = Path(__file__).resolve().parent.parent / "templates" / "bloomberg_forward_v5.xlsx"


def col_letter(idx: int) -> str:
    out = ""
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        out = chr(65 + rem) + out
    return out


def build_sheet_xml(rows: dict[int, list[tuple[int, str, int]]], col_widths: list[float]) -> str:
    cols_xml = "".join(
        f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>'
        for i, w in enumerate(col_widths, start=1)
    )
    rows_xml_parts = []
    for r_idx in sorted(rows.keys()):
        cells = []
        for c_idx, val, style_id in sorted(rows[r_idx], key=lambda x: x[0]):
            ref = f"{col_letter(c_idx)}{r_idx}"
            s_attr = f' s="{style_id}"' if style_id else ""
            if isinstance(val, str) and val.startswith("="):
                cells.append(f'<c r="{ref}"{s_attr}><f>{escape(val[1:])}</f></c>')
            else:
                cells.append(f'<c r="{ref}" t="inlineStr"{s_attr}><is><t>{escape(str(val))}</t></is></c>')
        rows_xml_parts.append(f'<row r="{r_idx}">{"".join(cells)}</row>')
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"<cols>{cols_xml}</cols>"
        f'<sheetData>{"".join(rows_xml_parts)}</sheetData>'
        "</worksheet>"
    )


def build_styles_xml() -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="3">'
        '<font><sz val="10"/><name val="Calibri"/></font>'
        '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
        '<font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>'
        "</fonts>"
        '<fills count="4">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="4">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )


def _bdh_series_sheet(
    tickers: list[tuple[str, str]],
    field: str,
    start_date: str,
    overrides: str | None = None,
) -> str:
    rows: dict[int, list[tuple[int, str, int]]] = {1: [(1, "Date", 1)]}
    widths = [14.0]
    opts_first = f'"Days=W","Fill=P"{"," + overrides if overrides else ""}'
    opts_next = f'"Days=W","Fill=P","Dts=H"{"," + overrides if overrides else ""}'

    for idx, (ticker, header_label) in enumerate(tickers):
        col = idx + 2
        rows[1].append((col, header_label, 1))
        widths.append(16.0)
        if idx == 0:
            rows.setdefault(2, []).append(
                (1, f'=BDH("{ticker}","{field}","{start_date}","","{opts_first[1:-1]}")', 0)
            )
        else:
            rows.setdefault(2, []).append(
                (col, f'=BDH("{ticker}","{field}","{start_date}","","{opts_next[1:-1]}")', 0)
            )
    return build_sheet_xml(rows, widths)


def _guide_sheet(start_date: str) -> str:
    rows: dict[int, list[tuple[int, str, int]]] = {
        1: [(1, "FORWARD AI QUANT V5 — TEMPLATE BLOOMBERG 100 % FORWARD (=BDH)", 2)],
        2: [(1, f"Période : {start_date} -> Aujourd'hui (Days=W, Fill=P) | Zéro indicateur rétrospectif requis", 0)],
        4: [(1, "MODE D'EMPLOI", 1), (2, "INSTRUCTIONS", 1), (3, "CONSEIL", 1)],
        5: [(1, "Étape 1", 0), (2, "Ouvrez ce classeur sur votre poste avec le complément Bloomberg Excel actif.", 0), (3, "Vérifiez que Bloomberg est connecté (vert).", 0)],
        6: [(1, "Étape 2", 0), (2, "Laissez les 4 onglets =BDH se rafraîchir (PRICES, FORWARD_OPTIONS_MACRO, FORWARD_BEST_EPS, FORWARD_BEST_PE).", 0), (3, "Toutes les colonnes partagent l'axe calendaire exact (Days=W, Fill=P).", 0)],
        7: [(1, "Étape 3", 0), (2, "Enregistrez en .xlsx (ou exportez en .csv) puis importez le fichier dans le cockpit Python Forward AI Quant V5.", 0), (3, "100 % local : aucune donnée ne quitte votre machine.", 0)],
        9: [(1, "ONGLET", 1), (2, "TICKER BLOOMBERG", 1), (3, "CHAMP", 1), (4, "PILIER FORWARD / DESCRIPTION", 1)],
    }
    r = 10
    for m in FORWARD_MACRO_SERIES:
        rows[r] = [
            (1, "FORWARD_OPTIONS_MACRO", 0),
            (2, m["ticker"], 0),
            (3, "PX_LAST", 0),
            (4, f"{m['pillar']} — {m['name']}", 0),
        ]
        r += 1
    for a in UNIVERSE:
        rows[r] = [
            (1, "PRICES / BEST_EPS / BEST_PE", 0),
            (2, a["ticker"], 0),
            (3, "PX_LAST / BEST_EPS / BEST_PE_RATIO", 0),
            (4, f"[{a['region']}] {a['name']}", 0),
        ]
        r += 1
    return build_sheet_xml(rows, [28.0, 22.0, 32.0, 56.0])


def generate_bloomberg_forward_v5(
    out_path: Path = OUT_PATH,
    start_date: str = DEFAULT_START_DATE,
) -> Path:
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    price_tickers = [(a["ticker"], a["ticker"]) for a in UNIVERSE]
    macro_tickers = [(m["ticker"], m["ticker"]) for m in FORWARD_MACRO_SERIES]

    sheets = [
        ("GUIDE_FORWARD_V5", _guide_sheet(start_date)),
        ("PRICES", _bdh_series_sheet(price_tickers, "PX_LAST", start_date)),
        ("FORWARD_OPTIONS_MACRO", _bdh_series_sheet(macro_tickers, "PX_LAST", start_date)),
        ("FORWARD_BEST_EPS", _bdh_series_sheet(price_tickers, "BEST_EPS", start_date, '"BEST_FPERIOD_OVERRIDE=BF"')),
        ("FORWARD_BEST_PE", _bdh_series_sheet(price_tickers, "BEST_PE_RATIO", start_date, '"BEST_FPERIOD_OVERRIDE=BF"')),
    ]

    content_types_sheets = "".join(
        f'<Override PartName="/xl/worksheets/sheet{i}.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        for i in range(1, len(sheets) + 1)
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        f"{content_types_sheets}"
        "</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    wb_sheets_xml = "".join(
        f'<sheet name="{escape(name)}" sheetId="{i}" r:id="rId{i}"/>'
        for i, (name, _) in enumerate(sheets, start=1)
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{wb_sheets_xml}</sheets>"
        "</workbook>"
    )
    wb_rels_items = "".join(
        f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
        for i in range(1, len(sheets) + 1)
    ) + (
        f'<Relationship Id="rId{len(sheets) + 1}" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f"{wb_rels_items}"
        "</Relationships>"
    )

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/styles.xml", build_styles_xml())
        for i, (_, xml_body) in enumerate(sheets, start=1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", xml_body)
    return out_path


def verify_template(path: Path = OUT_PATH) -> dict:
    with zipfile.ZipFile(path, "r") as zf:
        names = zf.namelist()
        wb = ET.fromstring(zf.read("xl/workbook.xml"))
        ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        sheet_names = [s.attrib["name"] for s in wb.findall(".//m:sheet", ns)]
        formula_counts = {}
        for idx, sname in enumerate(sheet_names, start=1):
            root = ET.fromstring(zf.read(f"xl/worksheets/sheet{idx}.xml"))
            formulas = [f.text for f in root.findall(".//m:f", ns) if f.text]
            formula_counts[sname] = len(formulas)
    return {"path": str(path), "files": len(names), "sheets": sheet_names, "formulas": formula_counts}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Génère le template Bloomberg Forward V5 (.xlsx)")
    parser.add_argument("--verify", action="store_true", help="Vérifie la structure XML et les formules =BDH")
    args = parser.parse_args()
    out = generate_bloomberg_forward_v5()
    info = verify_template(out)
    print(f"Template généré : {info['path']} | Onglets : {info['sheets']} | Formules =BDH : {info['formulas']}")
    if args.verify:
        assert info["sheets"] == ["GUIDE_FORWARD_V5", "PRICES", "FORWARD_OPTIONS_MACRO", "FORWARD_BEST_EPS", "FORWARD_BEST_PE"]
        assert info["formulas"]["PRICES"] == 25
        assert info["formulas"]["FORWARD_OPTIONS_MACRO"] == 19
        assert info["formulas"]["FORWARD_BEST_EPS"] == 25
        assert info["formulas"]["FORWARD_BEST_PE"] == 25
        print("Vérification XML & formules =BDH : OK")
