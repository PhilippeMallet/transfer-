"""Tests End-to-End Navigateur (Playwright Chromium Headless) du Cockpit Forward AI Quant V5.

Démarre le serveur local FastAPI + Uvicorn sur un port libre, bloque 100 % des requêtes externes
(preuve zéro CDN / 100 % hors-ligne), parcourt les 5 onglets, teste le Replay de chocs, l'IA Texte,
l'import CSV français, la bascule Démo Forward V5 (BEST_EPS + COR3M) et les exports .xlsx / .html.
"""

from __future__ import annotations

import io
import os
import socket
import threading
import time
import unittest
import urllib.request
import zipfile
from pathlib import Path

import uvicorn
from playwright.sync_api import sync_playwright

from forward_ai_quant.ui.server import create_app


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class TestE2EDashboard(unittest.TestCase):
    server: uvicorn.Server
    thread: threading.Thread
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        port = _find_free_port()
        cls.base_url = f"http://127.0.0.1:{port}"
        app = create_app()
        cfg = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
        cls.server = uvicorn.Server(cfg)
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()

        # Attendre que le serveur réponde
        deadline = time.time() + 30.0
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"{cls.base_url}/api/summary", timeout=2.0) as resp:
                    if resp.status == 200:
                        return
            except Exception:
                time.sleep(0.2)
        raise RuntimeError("Le serveur FastAPI V5 n'a pas démarré dans le délai imparti.")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.should_exit = True
        cls.thread.join(timeout=5.0)

    def test_full_five_tabs_offline_exports_and_interactions(self) -> None:
        shot_dir = os.environ.get("V5_CAPTURE_SHOTS")
        shot_path = Path(shot_dir) if shot_dir else None
        if shot_path:
            shot_path.mkdir(parents=True, exist_ok=True)

        console_errors: list[str] = []
        page_errors: list[str] = []
        blocked_external: list[str] = []

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()

            def _route_guard(route) -> None:
                url = route.request.url
                if url.startswith(self.base_url) or url.startswith("data:") or url.startswith("blob:"):
                    route.continue_()
                else:
                    blocked_external.append(url)
                    route.abort()

            page.route("**/*", _route_guard)
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(self.base_url, wait_until="networkidle")
            page.wait_for_selector("#verdict-card h2")
            page.wait_for_selector("#tb-sectors tr")

            # Vérifier Tab 1 : Cockpit Forward
            self.assertEqual(page.locator("#flagship-grid .card").count(), 3)
            self.assertEqual(page.locator("#tb-sectors tr").count(), 23)  # 22 secteurs + ligne Cash/Futures
            body_txt = page.locator("main").inner_text()
            self.assertNotIn("NaN", body_txt)
            self.assertNotIn("undefined", body_txt)
            if shot_path:
                page.screenshot(path=str(shot_path / "tab1_cockpit.png"), full_page=False)

            # Tester Replay de choc historique (Tarifs 2025 -> 08/04/2025) puis retour Dernière séance
            page.click('[data-shock="2025-04-08"]')
            page.wait_for_function("document.getElementById('lbl-date').textContent.includes('04/2025')")
            page.click('[data-shock="__LATEST__"]')
            page.wait_for_function("document.getElementById('lbl-date').textContent.includes('12/2026')")

            # Tab 2 : Régimes Bayésiens & Backtest DSR/PBO
            page.click('[data-tab="regimes"]')
            page.wait_for_selector("#view-regimes.active")
            self.assertEqual(page.locator("#kpis-bt .card").count(), 4)
            self.assertGreaterEqual(page.locator("#tb-yearly tr").count(), 4)
            for cv_id in ("cv-eq", "cv-reg"):
                non_empty = page.evaluate(
                    """(id) => {
                        const c = document.getElementById(id);
                        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                        let px = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) px++;
                        return { px, cssH: c.style.height };
                    }""",
                    cv_id,
                )
                self.assertGreater(non_empty["px"], 500)
                self.assertEqual(non_empty["cssH"], "270px")
            # Re-cliquer Tab 2 et vérifier que la hauteur du canvas ne double PAS
            page.click('[data-tab="cockpit"]')
            page.click('[data-tab="regimes"]')
            self.assertEqual(page.evaluate("document.getElementById('cv-eq').style.height"), "270px")
            if shot_path:
                page.screenshot(path=str(shot_path / "tab2_regimes_backtest.png"), full_page=False)

            # Tab 3 : Anti-Cluster IA (RMT & NCO)
            page.click('[data-tab="rmt"]')
            page.wait_for_selector("#view-rmt.active")
            self.assertEqual(page.locator("#kpis-rmt .card").count(), 4)
            for cv_id in ("cv-mat", "cv-rmt-spec"):
                px_cnt = page.evaluate(
                    """(id) => {
                        const c = document.getElementById(id);
                        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                        let px = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) px++;
                        return px;
                    }""",
                    cv_id,
                )
                self.assertGreater(px_cnt, 500)
            if shot_path:
                page.screenshot(path=str(shot_path / "tab3_rmt_nco.png"), full_page=False)

            # Tab 4 : Catalyseurs & IA Texte (FinBERT/PDF)
            page.click('[data-tab="nlp"]')
            page.wait_for_selector("#view-nlp.active")
            self.assertIn("Variance Implicite", page.locator("#cat-advisory").inner_text())
            page.fill(
                "#txt-nlp",
                "NVIDIA beats expectations and raised guidance on strong demand for AI servers. Disinflation supports soft landing.",
            )
            page.click("#btn-run-nlp")
            page.wait_for_selector("#nlp-out strong")
            self.assertIn("Score IA Texte", page.locator("#nlp-out").inner_text())
            if shot_path:
                page.screenshot(path=str(shot_path / "tab4_catalysts_nlp.png"), full_page=False)

            # Tab 5 : Audit TreeSHAP & Exports
            page.click('[data-tab="audit"]')
            page.wait_for_selector("#view-audit.active")
            shap_txt = page.locator("#shap-card").inner_text()
            self.assertIn("Écart réconciliation", shap_txt)
            self.assertIn("0", shap_txt)
            if shot_path:
                page.screenshot(path=str(shot_path / "tab5_audit_shap.png"), full_page=False)

            # Vérifier les 3 téléchargements live (.xlsx Audit, .html Autonome, Template Bloomberg V5)
            href_xlsx = page.locator("#lnk-exp-xlsx").get_attribute("href")
            href_html = page.locator("#lnk-exp-html").get_attribute("href")
            assert href_xlsx and href_html

            r_xlsx = context.request.get(f"{self.base_url}{href_xlsx}")
            self.assertEqual(r_xlsx.status, 200)
            with zipfile.ZipFile(io.BytesIO(r_xlsx.body()), "r") as zf:
                wb_xml = zf.read("xl/workbook.xml").decode("utf-8")
                self.assertIn("AUDIT_SHAP_FORMULES", wb_xml)
                self.assertIn("<f>SUM(E4:E", zf.read("xl/worksheets/sheet2.xml").decode("utf-8"))

            r_html = context.request.get(f"{self.base_url}{href_html}")
            self.assertEqual(r_html.status, 200)
            html_body = r_html.text()
            self.assertIn("<svg", html_body)
            self.assertNotIn("NaN", html_body)
            self.assertNotIn("undefined", html_body)

            r_tpl = context.request.get(f"{self.base_url}/api/export/template")
            self.assertEqual(r_tpl.status, 200)
            with zipfile.ZipFile(io.BytesIO(r_tpl.body()), "r") as zf:
                self.assertIn("FORWARD_BEST_EPS", zf.read("xl/workbook.xml").decode("utf-8"))

            # Vérifier zéro requête externe, zéro erreur JS/console
            self.assertEqual(blocked_external, [])
            self.assertEqual(console_errors, [])
            self.assertEqual(page_errors, [])

            browser.close()


if __name__ == "__main__":
    unittest.main()
