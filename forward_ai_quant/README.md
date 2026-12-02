# Forward AI Quant V5 — Plateforme Quantitative 100 % Forward (Python)

Plateforme quantitative institutionnelle **100 % Python**, conçue pour un gérant actions **Long-Only US & Europe** (3 indices phares + **22 secteurs GICS**), entièrement basée sur des **signaux *forward-looking*** (options implicites, courbe de taux, crédit, révisions consensus `BEST_EPS`/`BEST_PE`, calendrier catalyseurs et analyse IA locale de notes/PDF) — **zéro moyenne mobile de prix, zéro RSI, zéro seuil arbitraire**.

> **Documentation complète & guide de lecture des 5 onglets** : consulter **[GUIDE_UTILISATEUR_V5.md](GUIDE_UTILISATEUR_V5.md)**.

---

## Architecture Quantitative (Niveau Institutionnel)

1. **Double Alimentation 100 % *Forward*** (`data/bloomberg_template_v5.py`, `data/loaders.py`, `data/free_feeds.py`) :
   - **Mode Gold Bloomberg Forward V5** : classeur prêt à rafraîchir **[templates/bloomberg_forward_v5.xlsx](templates/bloomberg_forward_v5.xlsx)** (`=BDH`, `Days=W, Fill=P`) couvrant les 25 prix, **19 séries Forward** (`VIX9D`, `VIX`, `VIX3M`, `VIX6M`, `VVIX`, `SKEW`, **`COR3M`**, `V2X`, `2s10s`, `TIPS 10A`, `5Y5Y`, `CESI`, `HY OAS`, `SPW`) + **`BEST_EPS` & `BEST_PE_RATIO` sur les 25 actifs**.
   - **Connecteur gratuit automatique** : `FRED` (`DGS2/10`, `DFII10`, `T5YIFR`, `HY OAS`) + `CBOE` (`VIX9D/3M/6M`, `VVIX`, `SKEW`, `COR3M`) + `Yahoo Finance`.
   - **Chargement automatique prioritaire** de `bloomberg_forward_v5.xlsx` à la racine du dépôt dès qu'il est rafraîchi (`94` séries réelles `2021–2026`), avec repli automatique sur le snapshot Bloomberg `bbg-snapshot.js` + mode **Démo Forward V5 complet**.

2. **Détection de Rupture de Régime Temps Réel** (`engine/regimes.py`) :
   - **BOCPD (Adams & MacKay, 2007)** : modèle bayésien en ligne conjugué Student-t calculant chaque séance $P(\text{rupture} \le 3\text{j} \mid y_{1:t})$.
   - **HMM Causal Gaussien à 3 États** (*Expansion Dispersée*, *Stress Taux & Crédit*, *Rupture Systémique*) : ré-estimation causale périodique + **filtrage forward strict** $P(S_t = k \mid y_{1:t})$ (jamais de lissage futur).

3. **Distribution Calibrée Conformal + Triple-Barrier + Exact Combined SHAP** (`engine/quantile_ml.py`) :
   - **Cible GLS normalisée par volatilité** ($r_{t \to t+H} / \sigma_H(t)$) + **Empirical Bayes Ridge** ($\lambda^*$ sélectionné par **Purged-Block CV**, facteur de Bartlett $\text{VIF}_H$) + **Logistic-Ridge par Majoration Quadratique de Böhning (1992)** (accéléré automatiquement par BLAS si `numpy` est présent).
   - **Quantile GBDT régularisés sur résidus** (perte *Pinball* `q = 0,10 ; 0,50 ; 0,90`) + **Conformalized Quantile Regression (Romano et al., 2019)** recalibrant `[P10, P90]` hors-échantillon pour garantir une couverture réelle de `80 %`.
   - **Triple-Barrier Labeling (López de Prado)** : probabilité calibrée de choc baissier CT (`-σ_H` touché avant `+σ_H`).
   - **Exact Combined Linear + Path-Dependent TreeSHAP (Lundberg et al., 2020)** : $\phi_0 + \sum_k \phi_k = \hat{f}(x)$ à `< 1e-12` (précision machine `~1e-18`).
   - **Signal Continu Pur Merton Quarter-Kelly (`0,0 %` à `100,0 %`, sans zone morte)** : $w = \tanh\!\big(\frac{\mu_{\text{adj}}}{4\,\sigma_{\text{down}}^2}(1-P_{\text{down}})\big)$ — capture le marché haussier en régime calme (`VIX ~13`), coupe mécaniquement l'exposition en régime volatile (`VIX ~30`), et impose `0,0 %` dès que $\mu \le 0$ ou $P_{\text{down}} \ge 50\,\%$ (avec ratios explicites Futures `ES` / `SX5E`).

4. **Anti-Cluster IA Niveau 5 : RMT Marchenko-Pastur + NCO** (`engine/rmt_nco.py`) :
   - Débruitage spectral par **Random Matrix Theory (Marchenko-Pastur)** sur la matrice `22 × 22` synchrone 5 jours (isole les facteurs signal $\lambda_i > \lambda_+$ du bulk de bruit).
   - **Nested Clustered Optimization (NCO — López de Prado, 2019)** sur clusters structurels de Ward avec **Spinu/Roncalli Risk-Budgeting** en espérance de rendement survie ($E[r](1-P_{\text{down}})$) et pondération inter-cluster par nombre effectif exact de paris indépendants $N_{\text{eff,intra}} = k / (1 + (k-1)\bar{\rho}_m)$.

5. **Audit Statistique Anti-Overfitting** (`engine/validation.py`) :
   - **Purged & Embargoed K-Fold CV**, **Deflated Sharpe Ratio (DSR)**, **Probability of Backtest Overfitting (PBO via CSCV)**, couverture Conformal et **Brier Score**.

6. **Calendrier Catalyseurs (`T+1 → T+10`) & IA Texte Locale** (`nlp/catalysts.py`, `nlp/text_ai.py`) :
   - Décomposition analytique de la **Variance Implicite d'Événement** (`VIX9D / VIX / VIX3M`) sur FOMC, BCE, CPI, NFP, publications méga-caps IA (`NVDA`, `ASML`, `MSFT`…).
   - **FinBERT Transformer local (`ProsusAI/finbert`, zéro clé API)** activé automatiquement avec `requirements-ai.txt` + lecteur PDF/TXT + flux RSS Fed/BCE + fallback hors-ligne **Loughran-McDonald + Lexique Banques Centrales & IA**.

---

## Démarrage Rapide

```bash
# Option 1 : Cockpit web local natif (zéro pip lourd — utilise FastAPI/Uvicorn)
python3 -m forward_ai_quant --serve

# Option 2 : Cockpit complet Streamlit + Plotly + LightGBM
pip install -r forward_ai_quant/requirements.txt
streamlit run forward_ai_quant/ui/streamlit_app.py

# Option 3 (optionnel) : Activer FinBERT Transformer en local (zéro clé API)
pip install -r forward_ai_quant/requirements-ai.txt

# Audit console walk-forward 2022–2026 + génération Rapport HTML autonome & Excel .xlsx live
python3 -m forward_ai_quant --backtest --report --out-dir ./exports_v5
```

---

## Tests Automatisés

```bash
python3 -m unittest discover -s forward_ai_quant/tests -v
```
