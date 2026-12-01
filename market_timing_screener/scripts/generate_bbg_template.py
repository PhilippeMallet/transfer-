#!/usr/bin/env python3
"""Générateur 100% stdlib (zéro dépendance) du template Excel Bloomberg (=BDH)
pour le Market Timing Screener US & Europe.

IMPORTANT : Tous les appels =BDH utilisent "Days=W" (tous les jours ouvrés Lun-Ven)
et "Fill=P" (report du dernier cours connu sur les jours fériés) afin que toutes les
colonnes qui utilisent "Dts=H" aient exactement le même axe calendaire que la colonne A,
sans aucun décalage entre les calendriers US, Europe, Eurex et Crédit HY.
"""

from __future__ import annotations

import argparse
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "templates" / "bloomberg_template.xlsx"

PRICE_TICKERS = [
    ("SPX Index", "S&P 500", "US", "Indice phare"),
    ("SX5P Index", "STOXX Europe 50", "EU", "Indice phare"),
    ("SXXP Index", "STOXX Europe 600", "EU", "Indice phare"),
    # 11 secteurs GICS US (S&P 500)
    ("S5INFT Index", "S&P 500 Information Technology", "US", "GICS US"),
    ("S5FINL Index", "S&P 500 Financials", "US", "GICS US"),
    ("S5HLTH Index", "S&P 500 Health Care", "US", "GICS US"),
    ("S5COND Index", "S&P 500 Consumer Discretionary", "US", "GICS US"),
    ("S5TELS Index", "S&P 500 Communication Services", "US", "GICS US"),
    ("S5INDU Index", "S&P 500 Industrials", "US", "GICS US"),
    ("S5CONS Index", "S&P 500 Consumer Staples", "US", "GICS US"),
    ("S5ENRS Index", "S&P 500 Energy", "US", "GICS US"),
    ("S5UTIL Index", "S&P 500 Utilities", "US", "GICS US"),
    ("S5RLST Index", "S&P 500 Real Estate", "US", "GICS US"),
    ("S5MATR Index", "S&P 500 Materials", "US", "GICS US"),
    # 11 secteurs Europe (MSCI Europe GICS + SX86P STOXX 600 Real Estate pour l'Immobilier)
    ("MXEU0IT Index", "Europe Information Technology (GICS)", "EU", "GICS Europe"),
    ("MXEU0FN Index", "Europe Financials (GICS)", "EU", "GICS Europe"),
    ("MXEU0HC Index", "Europe Health Care (GICS)", "EU", "GICS Europe"),
    ("MXEU0CD Index", "Europe Consumer Discretionary (GICS)", "EU", "GICS Europe"),
    ("MXEU0TC Index", "Europe Communication Services (GICS)", "EU", "GICS Europe"),
    ("MXEU0IN Index", "Europe Industrials (GICS)", "EU", "GICS Europe"),
    ("MXEU0CS Index", "Europe Consumer Staples (GICS)", "EU", "GICS Europe"),
    ("MXEU0EN Index", "Europe Energy (GICS)", "EU", "GICS Europe"),
    ("MXEU0UT Index", "Europe Utilities (GICS)", "EU", "GICS Europe"),
    ("SX86P Index", "STOXX Europe 600 Real Estate (remplace MXEU0RE)", "EU", "GICS Europe"),
    ("MXEU0MT Index", "Europe Materials (GICS)", "EU", "GICS Europe"),
]

MACRO_TICKERS = [
    ("VIX Index", "CBOE VIX (Vol. implicite 1M US)", "US"),
    ("VIX3M Index", "CBOE VIX 3M (Pente courbe de vol US : VIX/VIX3M)", "US"),
    ("V2X Index", "VSTOXX (Vol. implicite Europe)", "EU"),
    ("LF98OAS Index", "US High Yield OAS (Crédit US)", "US"),
    ("LP01OAS Index", "Europe High Yield OAS (Crédit EU)", "EU"),
    ("SPW Index", "S&P 500 Equal-Weight (Leadership SPW/SPX)", "US"),
    ("SKEW Index", "CBOE Skew Index (Tail-Risk options US)", "US"),
    ("USGG10YR Index", "US Treasury 10Y Yield (Choc taux US)", "US"),
    ("GTDEM10Y Govt", "Bund 10Y Yield (Choc taux Europe)", "EU"),
]

BREADTH_COLS = [
    ("SPX_GT20", "SPX Index", "PCT_MEMB_PX_GT_20D_MOV_AVG"),
    ("SPX_GT50", "SPX Index", "PCT_MEMB_PX_GT_50D_MOV_AVG"),
    ("SX5P_GT20", "SX5P Index", "PCT_MEMB_PX_GT_20D_MOV_AVG"),
    ("SX5P_GT50", "SX5P Index", "PCT_MEMB_PX_GT_50D_MOV_AVG"),
    ("SXXP_GT20", "SXXP Index", "PCT_MEMB_PX_GT_20D_MOV_AVG"),
    ("SXXP_GT50", "SXXP Index", "PCT_MEMB_PX_GT_50D_MOV_AVG"),
]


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
                formula = escape(val[1:])
                cells.append(f'<c r="{ref}"{s_attr}><f>{formula}</f></c>')
            else:
                text = escape(str(val))
                cells.append(f'<c r="{ref}" t="inlineStr"{s_attr}><is><t>{text}</t></is></c>')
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
        '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
        '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )


def generate_template(out_path: Path = OUT_PATH) -> Path:
    out_path.parent.mkdir(parents=True, exist_ok=True)

    guide_rows: dict[int, list[tuple[int, str, int]]] = {
        1: [(1, "Market Timing Screener (US & Europe) — Template Export Bloomberg", 2)],
        2: [(
            1,
            "Mode d'emploi : 1) Ouvrez ce fichier sur votre PC avec le complément Bloomberg Excel actif. "
            "2) Laissez les formules =BDH(...,\"Days=W\",\"Fill=P\") se rafraîchir dans PRICES, MACRO et BREADTH. "
            "3) Enregistrez (ou figez en valeurs) puis glissez-déposez le fichier dans l'application web.",
            0,
        )],
        4: [
            (1, "Date de début historique :", 0),
            (2, "2021-01-01", 3),
            (3, "1 an de chauffe inclus -> Backtest complet dès le 01/01/2022 (Days=W)", 0),
        ],
        6: [
            (1, "Ticker Bloomberg", 1),
            (2, "Nom", 1),
            (3, "Région", 1),
            (4, "Catégorie", 1),
        ],
    }
    for idx, (ticker, name, region, cat) in enumerate(PRICE_TICKERS, start=7):
        guide_rows[idx] = [(1, ticker, 0), (2, name, 0), (3, region, 0), (4, cat, 0)]

    # Days=W (All Weekdays Mon-Fri) + Fill=P ensures every single column has the exact same row count & dates
    prices_rows: dict[int, list[tuple[int, str, int]]] = {
        1: [(1, "Date", 1)] + [(i, t[0], 1) for i, t in enumerate(PRICE_TICKERS, start=2)],
        2: [(1, '=BDH(B1,"PX_LAST",GUIDE_TICKERS!$B$4,"","Days=W","Fill=P")', 0)],
    }
    for idx in range(3, len(PRICE_TICKERS) + 2):
        cl = col_letter(idx)
        prices_rows[2].append(
            (idx, f'=BDH({cl}1,"PX_LAST",GUIDE_TICKERS!$B$4,"","Days=W","Fill=P","Dts=H")', 0)
        )

    macro_rows: dict[int, list[tuple[int, str, int]]] = {
        1: [(1, "Date", 1)] + [(i, t[0], 1) for i, t in enumerate(MACRO_TICKERS, start=2)],
        2: [(1, '=BDH(B1,"PX_LAST",GUIDE_TICKERS!$B$4,"","Days=W","Fill=P")', 0)],
    }
    for idx in range(3, len(MACRO_TICKERS) + 2):
        cl = col_letter(idx)
        macro_rows[2].append(
            (idx, f'=BDH({cl}1,"PX_LAST",GUIDE_TICKERS!$B$4,"","Days=W","Fill=P","Dts=H")', 0)
        )

    breadth_rows: dict[int, list[tuple[int, str, int]]] = {
        1: [(1, "Date", 1)] + [(i, b[0], 1) for i, b in enumerate(BREADTH_COLS, start=2)],
        2: [(
            1,
            f'=BDH("{BREADTH_COLS[0][1]}","{BREADTH_COLS[0][2]}",GUIDE_TICKERS!$B$4,"","Days=W","Fill=P")',
            0,
        )],
    }
    for idx, (_, bbg_ticker, bbg_field) in enumerate(BREADTH_COLS[1:], start=3):
        breadth_rows[2].append(
            (idx, f'=BDH("{bbg_ticker}","{bbg_field}",GUIDE_TICKERS!$B$4,"","Days=W","Fill=P","Dts=H")', 0)
        )

    sheets = [
        ("GUIDE_TICKERS", build_sheet_xml(guide_rows, [22, 46, 12, 18])),
        ("PRICES", build_sheet_xml(prices_rows, [14] + [16] * len(PRICE_TICKERS))),
        ("MACRO", build_sheet_xml(macro_rows, [14] + [18] * len(MACRO_TICKERS))),
        ("BREADTH", build_sheet_xml(breadth_rows, [14] + [16] * len(BREADTH_COLS))),
    ]

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + "".join(
            f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            for i in range(1, len(sheets) + 1)
        )
        + "</Types>"
    )

    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )

    wb_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<sheets>"
        + "".join(
            f'<sheet name="{escape(name)}" sheetId="{i}" r:id="rId{i}"/>'
            for i, (name, _) in enumerate(sheets, start=1)
        )
        + "</sheets></workbook>"
    )

    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
            for i in range(1, len(sheets) + 1)
        )
        + f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + "</Relationships>"
    )

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", wb_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/styles.xml", build_styles_xml())
        for i, (_, xml_body) in enumerate(sheets, start=1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", xml_body)

    return out_path


def verify_template(path: Path = OUT_PATH) -> None:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path, "r") as zf:
        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        sheet_names = [el.attrib["name"] for el in wb_root.findall(".//m:sheet", ns)]
        assert sheet_names == ["GUIDE_TICKERS", "PRICES", "MACRO", "BREADTH"], f"Onglets: {sheet_names}"

        prices_root = ET.fromstring(zf.read("xl/worksheets/sheet2.xml"))
        formulas = [el.text for el in prices_root.findall(".//m:f", ns)]
        assert len(formulas) == len(PRICE_TICKERS), f"Formules PRICES: {len(formulas)}"
        assert all('Days=W' in f for f in formulas), "Toutes les formules doivent utiliser Days=W"

    print(
        f"OK : Template Excel OOXML vérifié ({path.name}, Days=W actif, "
        f"{len(PRICE_TICKERS)} actifs, {len(MACRO_TICKERS)} macro, {len(BREADTH_COLS)} breadth)."
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify", action="store_true", help="Vérifie le template généré")
    args = parser.parse_args()
    out = generate_template()
    print(f"Template généré : {out}")
    if args.verify:
        verify_template(out)


if __name__ == "__main__":
    main()
