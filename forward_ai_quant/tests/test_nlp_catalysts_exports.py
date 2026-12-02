"""Tests unitaires : Catalyseurs & Variance d'Événement, IA Texte NLP + PDF natif,
Template Bloomberg Forward V5, Parseurs CSV/XLSX, Rapport Excel Live & Rapport HTML 0-CDN.
"""

from __future__ import annotations

import io
import re
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path

from forward_ai_quant.data.bloomberg_template_v5 import generate_bloomberg_forward_v5
from forward_ai_quant.data.loaders import load_bbg_snapshot, load_file
from forward_ai_quant.engine.pipeline import run_forward_quant_pipeline
from forward_ai_quant.export.excel_report import build_audit_excel_bytes
from forward_ai_quant.export.html_report import build_standalone_html_report
from forward_ai_quant.nlp.catalysts import (
    build_catalyst_calendar,
    decompose_event_implied_vol,
    upcoming_catalysts_at,
)
from forward_ai_quant.nlp.text_ai import analyze_financial_text, extract_text_from_pdf_bytes


def _make_minimal_compressed_pdf(text: str) -> bytes:
    """Construit en mémoire un PDF minimal valide contenant un flux FlateDecode avec texte."""
    safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    content = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET".encode("latin-1")
    compressed = zlib.compress(content)
    return (
        b"%PDF-1.4\n1 0 obj\n<< /Length "
        + str(len(compressed)).encode("ascii")
        + b" /Filter /FlateDecode >>\nstream\n"
        + compressed
        + b"\nendstream\nendobj\n%%EOF\n"
    )


class TestNlpCatalystsExports(unittest.TestCase):
    def test_event_implied_vol_decomposition(self) -> None:
        # Backwardation forte VIX9D > VIX3M -> prime d'événement > 0
        ev_stress = decompose_event_implied_vol(
            vix9d=26.0,
            vix=21.0,
            vix3m=19.0,
            v2x=20.0,
            region="US",
            upcoming_events=[{"date": "2026-12-09", "name": "Décision FOMC", "days_ahead": 1, "weight": 1.0}],
        )
        self.assertGreater(ev_stress["event_premium_pct"], 0.5)
        self.assertGreater(ev_stress["event_move_1sigma_pct"], ev_stress["implied_move_1d_base_pct"])
        self.assertIn("FOMC", ev_stress["advisory_fr"])

        # Contango normal VIX9D < VIX3M -> prime d'événement nulle
        ev_calm = decompose_event_implied_vol(vix9d=13.0, vix=15.0, vix3m=17.5, v2x=16.0, region="US")
        self.assertEqual(ev_calm["event_premium_pct"], 0.0)
        self.assertGreater(ev_calm["implied_move_5d_pct"], 0.0)

    def test_upcoming_catalysts_strictly_future(self) -> None:
        cal = build_catalyst_calendar()
        up = upcoming_catalysts_at("2026-12-01", cal, horizon_days=10, region="US")
        self.assertGreater(len(up), 0)
        for ev in up:
            self.assertGreater(ev["date"], "2026-12-01")
            self.assertGreaterEqual(ev["days_ahead"], 1)
            self.assertLessEqual(ev["days_ahead"], 10)
            self.assertIn(ev["region"], ("US", "GLOBAL"))

    def test_nlp_financial_sentiment_negation_and_pdf_extraction(self) -> None:
        bull_text = (
            "NVIDIA beats expectations and raised guidance on strong demand for AI infrastructure. "
            "Disinflation supports a dovish Fed and soft landing."
        )
        bear_text = (
            "Hawkish Fed warns of sticky inflation and higher for longer rates. "
            "New tariffs and trade war raise recession risk and credit stress with widening spreads."
        )
        neg_text = "Management sees no recession and no profit warning without tariffs."

        res_bull = analyze_financial_text(bull_text, use_finbert_if_available=False)
        res_bear = analyze_financial_text(bear_text, use_finbert_if_available=False)
        res_neg = analyze_financial_text(neg_text, use_finbert_if_available=False)

        self.assertGreater(res_bull["sentiment_score"], 0.35)
        self.assertLess(res_bear["sentiment_score"], -0.35)
        self.assertGreater(res_neg["sentiment_score"], 0.15)
        self.assertIn("Banques Centrales", res_bear["theme_scores"])
        self.assertIn("Tarifs & Géopolitique", res_bear["theme_scores"])
        self.assertGreater(len(res_bull["highlighted_sentences"]), 0)

        # Test extracteur PDF natif stdlib (FlateDecode)
        pdf_bytes = _make_minimal_compressed_pdf(
            "Quarterly AI research note: strong demand and raised guidance while disinflation continues."
        )
        extracted = extract_text_from_pdf_bytes(pdf_bytes)
        self.assertIn("raised guidance", extracted)
        pdf_nlp = analyze_financial_text(extracted, use_finbert_if_available=False)
        self.assertGreater(pdf_nlp["sentiment_score"], 0.25)

    def test_bloomberg_template_v5_and_csv_loader(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tpl_path = Path(td) / "bloomberg_v5_test.xlsx"
            out_path = generate_bloomberg_forward_v5(tpl_path)
            self.assertTrue(out_path.exists())
            with zipfile.ZipFile(tpl_path, "r") as zf:
                wb_xml = zf.read("xl/workbook.xml").decode("utf-8")
                for sname in ("GUIDE_FORWARD_V5", "PRICES", "FORWARD_OPTIONS_MACRO", "FORWARD_BEST_EPS", "FORWARD_BEST_PE"):
                    self.assertIn(sname, wb_xml)
                bdh_count = sum(
                    zf.read(f"xl/worksheets/sheet{k}.xml").decode("utf-8").count("BDH(")
                    for k in (2, 3, 4, 5)
                )
                self.assertEqual(bdh_count, 94)

            # Test lecteur CSV français (point-virgule + virgule décimale + date DD/MM/YYYY)
            csv_lines = ["Date;SPX Index;SXXP Index;VIX Index;VIX3M Index;V2X Index;USGG10YR Index;GDBR10 Index"]
            for d in range(1, 29):
                csv_lines.append(f"{d:02d}/01/2025;{5800 + d * 4:.2f};{510 + d * 0.5:.2f};16,5;18,2;17,1;4,35;2,45".replace(".", ","))
            csv_bytes = "\n".join(csv_lines).encode("utf-8")
            ds = load_file(csv_bytes, "test_fr.csv")
            self.assertEqual(len(ds.dates), 28)
            self.assertEqual(ds.dates[0], "2025-01-01")
            self.assertAlmostEqual(ds.prices["SPX"][0], 5804.0, places=2)
            self.assertAlmostEqual(ds.macro["VIX"][0], 16.5, places=2)

    def test_audit_excel_live_formulas_and_standalone_html_zero_cdn(self) -> None:
        ds = load_bbg_snapshot()
        # Sous-échantillon 420 séances pour test export rapide (< 4 s)
        ds.dates = ds.dates[-420:]
        ds.prices = {k: v[-420:] for k, v in ds.prices.items()}
        ds.macro = {k: v[-420:] for k, v in ds.macro.items()}
        ds.best_eps = {k: v[-420:] for k, v in ds.best_eps.items()}
        ds.best_pe = {k: v[-420:] for k, v in ds.best_pe.items()}

        v5 = run_forward_quant_pipeline(ds, horizon=5, tx_cost_bps=5.0, start_date=ds.dates[140])
        nlp = analyze_financial_text("Strong demand and disinflation support soft landing.", use_finbert_if_available=False)

        # 1. Export Excel multi-onglets avec vraies formules live
        xlsx_name, xlsx_bytes = build_audit_excel_bytes(v5, asset_id="SPX", nlp_result=nlp)
        self.assertTrue(xlsx_name.endswith(".xlsx"))
        self.assertGreater(len(xlsx_bytes), 5000)
        with zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r") as zf:
            names = zf.namelist()
            wb = zf.read("xl/workbook.xml").decode("utf-8")
            for sheet in ("SYNTHESE_DECISION", "AUDIT_SHAP_FORMULES", "ALLOCATION_NCO_22", "SPECTRE_RMT_MATRICE", "HISTORIQUE_WALKFORWARD"):
                self.assertIn(sheet, wb)
            self.assertIn("xl/worksheets/sheet1.xml", names)
            s1_xml = zf.read("xl/worksheets/sheet1.xml").decode("utf-8")
            s2_xml = zf.read("xl/worksheets/sheet2.xml").decode("utf-8")
            s3_xml = zf.read("xl/worksheets/sheet3.xml").decode("utf-8")
            self.assertIn("<f>1-B5</f>", s1_xml)
            self.assertIn("<f>SUM(E4:E", s2_xml)
            self.assertIn("<f>MAX(0,100-SUM(J3:J", s3_xml)

        # 2. Export Rapport HTML autonome (0 CDN, 0 NaN/undefined, SVG embarqués)
        html_name, html_str = build_standalone_html_report(v5, asset_id="SPX", nlp_result=nlp)
        self.assertTrue(html_name.endswith(".html"))
        self.assertIn("<!DOCTYPE html>", html_str)
        self.assertIn("<svg", html_str)
        self.assertNotIn("NaN", html_str)
        self.assertNotIn("undefined", html_str)
        # Vérifier l'absence totale de dépendances CDN externes
        self.assertIsNone(re.search(r'<script[^>]+src=["\']https?://', html_str, flags=re.IGNORECASE))
        self.assertIsNone(re.search(r'<link[^>]+href=["\']https?://', html_str, flags=re.IGNORECASE))


if __name__ == "__main__":
    unittest.main()
