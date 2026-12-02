"""Module IA Texte Local :
1. Backend Transformer local FinBERT (ProsusAI/finbert via transformers/PyTorch/ONNX, zéro clé API)
   activé automatiquement dès que requirements-ai.txt est installé.
2. Fallback institutionnel 100 % hors-ligne : Lexique financier Loughran-McDonald + Banques Centrales
   (Hawkish/Dovish) + Capex IA / Guidance + Tarifs & Stress Crédit, avec gestion des négations
   et attribution exacte phrase par phrase.
3. Extracteur PDF natif (pypdf si installé, sinon décodeur FlateDecode/PDF stdlib) + lecteur flux RSS Fed/BCE/Macro.
"""

from __future__ import annotations

import math
import re
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zlib
from typing import Any

from forward_ai_quant.engine.math_core import clamp

# Tentative de chargement optionnel du vrai Transformer local ProsusAI/finbert
_FINBERT_PIPE = None
_FINBERT_STATUS = "fallback_loughran_mcdonald"


def get_nlp_backend_info() -> dict[str, Any]:
    global _FINBERT_PIPE, _FINBERT_STATUS
    try:
        import transformers  # type: ignore  # noqa: F401
        has_tf = True
    except Exception:
        has_tf = False
    return {
        "has_transformers": has_tf,
        "finbert_loaded": _FINBERT_PIPE is not None,
        "active_backend": (
            "FinBERT Transformer Local (ProsusAI/finbert)"
            if _FINBERT_PIPE is not None
            else (
                "FinBERT prêt (activable localement) / NLP Financier Loughran-McDonald"
                if has_tf
                else "NLP Financier Institutionnel (Loughran-McDonald + Banques Centrales & IA — 100 % hors-ligne)"
            )
        ),
    }


def _try_load_finbert() -> Any | None:
    global _FINBERT_PIPE, _FINBERT_STATUS
    if _FINBERT_PIPE is not None:
        return _FINBERT_PIPE
    try:
        from transformers import pipeline  # type: ignore

        _FINBERT_PIPE = pipeline("sentiment-analysis", model="ProsusAI/finbert", truncation=True, max_length=256)
        _FINBERT_STATUS = "finbert_local"
        return _FINBERT_PIPE
    except Exception:
        return None


# Dictionnaire financier institutionnel FR + EN (Loughran-McDonald + Banques Centrales + IA + Crédit)
POSITIVE_TERMS: dict[str, tuple[float, str]] = {
    # Révisions / Guidance / IA
    "beat": (1.0, "Révisions Bénéfices"),
    "beats": (1.0, "Révisions Bénéfices"),
    "upgrade": (1.1, "Révisions Bénéfices"),
    "upgrades": (1.1, "Révisions Bénéfices"),
    "raised guidance": (1.4, "Révisions Bénéfices"),
    "raises guidance": (1.4, "Révisions Bénéfices"),
    "relèvement": (1.2, "Révisions Bénéfices"),
    "révision haussière": (1.3, "Révisions Bénéfices"),
    "surperformance": (1.0, "Révisions Bénéfices"),
    "accélération": (0.9, "Capex IA & Guidance"),
    "strong demand": (1.1, "Capex IA & Guidance"),
    "ai demand": (1.1, "Capex IA & Guidance"),
    "capex increase": (1.0, "Capex IA & Guidance"),
    "order backlog": (1.0, "Capex IA & Guidance"),
    "carnet de commandes": (1.0, "Capex IA & Guidance"),
    "croissance solide": (1.0, "Révisions Bénéfices"),
    "résilient": (0.8, "Macro & Crédit"),
    "resilient": (0.8, "Macro & Crédit"),
    "expansion": (0.8, "Macro & Crédit"),
    # Banques Centrales Dovish
    "dovish": (1.2, "Banques Centrales"),
    "rate cut": (1.2, "Banques Centrales"),
    "baisse de taux": (1.2, "Banques Centrales"),
    "disinflation": (1.1, "Banques Centrales"),
    "désinflation": (1.1, "Banques Centrales"),
    "soft landing": (1.1, "Banques Centrales"),
    "atterrissage en douceur": (1.1, "Banques Centrales"),
    "accommodative": (1.0, "Banques Centrales"),
    "accommodant": (1.0, "Banques Centrales"),
    "easing": (0.9, "Banques Centrales"),
    "assouplissement": (1.0, "Banques Centrales"),
    "tightening spreads": (0.9, "Macro & Crédit"),
}

NEGATIVE_TERMS: dict[str, tuple[float, str]] = {
    # Banques Centrales Hawkish
    "hawkish": (1.2, "Banques Centrales"),
    "rate hike": (1.3, "Banques Centrales"),
    "hausse de taux": (1.3, "Banques Centrales"),
    "higher for longer": (1.2, "Banques Centrales"),
    "inflation persistante": (1.2, "Banques Centrales"),
    "sticky inflation": (1.2, "Banques Centrales"),
    "restrictive": (0.9, "Banques Centrales"),
    "restrictif": (0.9, "Banques Centrales"),
    "resurgence of inflation": (1.3, "Banques Centrales"),
    # Tarifs & Géopolitique
    "tariff": (1.2, "Tarifs & Géopolitique"),
    "tariffs": (1.2, "Tarifs & Géopolitique"),
    "droits de douane": (1.3, "Tarifs & Géopolitique"),
    "tarifs douaniers": (1.3, "Tarifs & Géopolitique"),
    "trade war": (1.4, "Tarifs & Géopolitique"),
    "guerre commerciale": (1.4, "Tarifs & Géopolitique"),
    "sanctions": (1.0, "Tarifs & Géopolitique"),
    "export controls": (1.2, "Tarifs & Géopolitique"),
    "embargo": (1.2, "Tarifs & Géopolitique"),
    # Capex IA / Bulle / Guidance
    "guidance cut": (1.5, "Capex IA & Guidance"),
    "lowered guidance": (1.4, "Capex IA & Guidance"),
    "profit warning": (1.6, "Révisions Bénéfices"),
    "avertissement sur résultats": (1.6, "Révisions Bénéfices"),
    "slowdown": (1.0, "Révisions Bénéfices"),
    "ralentissement": (1.0, "Révisions Bénéfices"),
    "capex cut": (1.4, "Capex IA & Guidance"),
    "oversupply": (1.2, "Capex IA & Guidance"),
    "surcapacité": (1.2, "Capex IA & Guidance"),
    "margin compression": (1.2, "Révisions Bénéfices"),
    "compression des marges": (1.2, "Révisions Bénéfices"),
    "downgrade": (1.1, "Révisions Bénéfices"),
    "révision baissière": (1.3, "Révisions Bénéfices"),
    # Stress Crédit / Récession
    "recession": (1.4, "Macro & Crédit"),
    "récession": (1.4, "Macro & Crédit"),
    "default": (1.3, "Macro & Crédit"),
    "défaut": (1.2, "Macro & Crédit"),
    "credit stress": (1.4, "Macro & Crédit"),
    "widening spreads": (1.2, "Macro & Crédit"),
    "écartement des spreads": (1.2, "Macro & Crédit"),
    "liquidity crunch": (1.5, "Macro & Crédit"),
    "contagion": (1.4, "Macro & Crédit"),
    "selloff": (1.1, "Macro & Crédit"),
    "liquidation": (1.1, "Macro & Crédit"),
    "stagflation": (1.5, "Banques Centrales"),
}

NEGATIONS = ("no ", "not ", "never ", "without ", "pas de ", "sans ", "aucun ", "aucune ", "ne ", "n'")


def extract_text_from_pdf_bytes(pdf_bytes: bytes) -> str:
    """Extrait le texte d'un PDF (utilise pypdf si installé, sinon parseur FlateDecode PDF stdlib)."""
    try:
        import io
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(io.BytesIO(pdf_bytes))
        return "\n".join((p.extract_text() or "") for p in reader.pages).strip()
    except Exception:
        pass

    # Fallback natif stdlib : décompresse les flux FlateDecode et extrait les chaînes texte PDF (...)
    chunks: list[str] = []
    for match in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", pdf_bytes, flags=re.DOTALL):
        raw = match.group(1)
        data = raw
        try:
            data = zlib.decompress(raw)
        except Exception:
            pass
        # Extraire chaînes littérales PDF entre parenthèses dans les blocs texte BT..ET
        for lit in re.findall(rb"\(([^()\\]*(?:\\.[^()\\]*)*)\)", data):
            try:
                s = lit.decode("latin-1", errors="ignore")
                s = s.replace(r"\(", "(").replace(r"\)", ")").replace(r"\n", " ")
                if len(s.strip()) >= 2:
                    chunks.append(s)
            except Exception:
                continue
    text = " ".join(chunks)
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        # Dernier recours : texte ASCII/UTF-8 brut embarqué
        printable = re.findall(r"[A-Za-zÀ-ÿ0-9.,;:%€$+\-/'() ]{25,}", pdf_bytes.decode("latin-1", errors="ignore"))
        text = " ".join(printable[:120]).strip()
    return text


def analyze_financial_text(
    text: str,
    use_finbert_if_available: bool = True,
) -> dict[str, Any]:
    """Analyse une note de recherche, un communiqué Fed/BCE, un transcript ou un PDF.
    Renvoie :
      - sentiment_score ∈ [-1, +1] (+1 très porteur, -1 très risqué)
      - direction_fr, confidence, backend_used
      - theme_scores : ventilation sur les 4 thèmes forward (Banques Centrales, Capex IA, Révisions, Tarifs & Crédit)
      - highlighted_sentences : top phrases haussières / baissières avec attribution
    """
    clean = re.sub(r"\s+", " ", (text or "")).strip()
    if not clean:
        return {
            "sentiment_score": 0.0,
            "direction_fr": "Neutre (aucun texte fourni)",
            "confidence": 0.0,
            "backend_used": get_nlp_backend_info()["active_backend"],
            "n_sentences": 0,
            "theme_scores": {},
            "highlighted_sentences": [],
        }

    sentences = [s.strip() for s in re.split(r"(?<=[.!?;])\s+", clean) if len(s.strip()) >= 12][:80]
    if not sentences:
        sentences = [clean[:400]]

    finbert = _try_load_finbert() if use_finbert_if_available else None
    backend_used = (
        "FinBERT Transformer Local (ProsusAI/finbert)"
        if finbert is not None
        else "NLP Financier Institutionnel (Loughran-McDonald + Banques Centrales & IA)"
    )

    theme_acc: dict[str, float] = {
        "Banques Centrales": 0.0,
        "Capex IA & Guidance": 0.0,
        "Révisions Bénéfices": 0.0,
        "Tarifs & Géopolitique": 0.0,
        "Macro & Crédit": 0.0,
    }
    sent_records: list[dict[str, Any]] = []
    total_score = 0.0
    total_hits = 0

    for sent in sentences:
        low = sent.lower()
        lex_score = 0.0
        matched_tags: list[str] = []

        for term, (w, theme) in POSITIVE_TERMS.items():
            pos = low.find(term)
            if pos >= 0:
                prefix = low[max(0, pos - 20) : pos]
                negated = any(prefix.endswith(ng) or f" {ng}" in prefix for ng in NEGATIONS)
                delta = -0.8 * w if negated else w
                lex_score += delta
                theme_acc[theme] = theme_acc.get(theme, 0.0) + delta
                matched_tags.append(f"{'¬' if negated else '+'}{term}")
                total_hits += 1

        for term, (w, theme) in NEGATIVE_TERMS.items():
            pos = low.find(term)
            if pos >= 0:
                prefix = low[max(0, pos - 20) : pos]
                negated = any(prefix.endswith(ng) or f" {ng}" in prefix for ng in NEGATIONS)
                delta = 0.6 * w if negated else -w
                lex_score += delta
                theme_acc[theme] = theme_acc.get(theme, 0.0) + delta
                matched_tags.append(f"{'¬' if negated else '-'}{term}")
                total_hits += 1

        if finbert is not None:
            res = finbert(sent[:512])[0]
            lbl = str(res.get("label", "neutral")).lower()
            prob = float(res.get("score", 0.5))
            fb_val = prob if "pos" in lbl else (-prob if "neg" in lbl else 0.0)
            s_final = clamp(0.75 * fb_val + 0.25 * math.tanh(lex_score / 2.0), -1.0, 1.0)
        else:
            s_final = math.tanh(lex_score / 2.0)

        total_score += s_final
        if abs(s_final) >= 0.15 or matched_tags:
            sent_records.append({
                "text": sent[:240],
                "score": round(s_final, 3),
                "tags": matched_tags[:5],
            })

    # Score global calibré dans [-1, +1]
    denom = max(1.0, math.sqrt(float(len(sentences))))
    agg_score = clamp(math.tanh(total_score / denom), -1.0, 1.0)
    confidence = clamp(min(1.0, (total_hits / 6.0) if finbert is None else 0.85), 0.1, 1.0)

    if agg_score >= 0.25:
        direction = "Constructif / Porteur (Bias Entrée)"
    elif agg_score <= -0.25:
        direction = "Alerte Baissière / Risque Macro-IA (Bias Couverture Futures)"
    else:
        direction = "Mitigé / Neutre"

    sent_records.sort(key=lambda r: abs(r["score"]), reverse=True)
    norm_themes = {k: round(math.tanh(v / 2.5), 3) for k, v in theme_acc.items()}

    return {
        "sentiment_score": round(agg_score, 4),
        "direction_fr": direction,
        "confidence": round(confidence, 2),
        "backend_used": backend_used,
        "n_sentences": len(sentences),
        "n_signal_terms": total_hits,
        "theme_scores": norm_themes,
        "highlighted_sentences": sent_records[:8],
    }


PUBLIC_MACRO_RSS = [
    ("Réserve Fédérale (FOMC / Discours)", "https://www.federalreserve.gov/feeds/press_monetary.xml"),
    ("Banque Centrale Européenne (BCE)", "https://www.ecb.europa.eu/rss/press.html"),
    ("Yahoo Finance — Marchés & Tech IA", "https://finance.yahoo.com/news/rssindex"),
]


def fetch_public_macro_rss(timeout: float = 5.0, max_items_per_feed: int = 5) -> dict[str, Any]:
    """Récupère les derniers communiqués publics Fed / BCE / Marchés (stdlib urllib + XML)."""
    headlines: list[dict[str, str]] = []
    errors: list[str] = []
    for source_label, url in PUBLIC_MACRO_RSS:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ForwardAIQuantV5/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                xml_bytes = resp.read()
            root = ET.fromstring(xml_bytes)
            items = root.findall(".//item")[:max_items_per_feed]
            for it in items:
                title = (it.findtext("title") or "").strip()
                desc = (it.findtext("description") or "").strip()
                pub = (it.findtext("pubDate") or "").strip()
                if title:
                    headlines.append({"source": source_label, "title": title, "summary": re.sub(r"<[^>]+>", "", desc)[:220], "date": pub})
        except (urllib.error.URLError, TimeoutError, OSError, ET.ParseError) as exc:
            errors.append(f"{source_label}: {exc}")

    combined_text = ". ".join(f"{h['title']}. {h['summary']}" for h in headlines)
    analysis = analyze_financial_text(combined_text) if headlines else None
    return {
        "n_items": len(headlines),
        "headlines": headlines,
        "analysis": analysis,
        "offline": len(headlines) == 0 and len(errors) > 0,
        "errors": errors,
        "message_fr": (
            f"{len(headlines)} dépêches Fed/BCE/Marchés analysées automatiquement."
            if headlines
            else "Flux RSS publics inaccessibles hors-ligne — collez directement une note ou déposez un PDF ci-dessous."
        ),
    }
