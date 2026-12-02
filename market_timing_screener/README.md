# Market Timing Screener V4 — Timing CT Causal, Évitement Long-Only & Anti-Cluster IA

Application web **100 % navigateur et 100 % hors-ligne** (HTML / CSS / JS Vanilla, sans serveur et sans dépendance CDN pour les graphiques ou les exports CSV) conçue pour un gérant actions **Long-Only US & Europe** (indices phares + **22 secteurs GICS**).

- **Fonctionne sur GitHub Pages ET en local via `file://`** (double-clic direct sur `index.html`, graphiques natifs Canvas 2D / SVG, parseur `.csv` natif hors-ligne).
- **Confidentialité totale** : vos fichiers Bloomberg (`.csv` ou `.xlsx`) sont traités exclusivement dans votre navigateur.
- **Zéro seuil arbitraire** : aucune constante magique calibrée a posteriori. Chaque paramètre provient d'une définition calendaire (`5` ou `10` séances, `20/60/126/252`), d'un principe statistique standard (`g = 1` Zellner, `γ = 2` Half-Kelly, frontière économique `E[r] ≤ 0 ⟹ 0 %`) ou d'une estimation analytique sur données (Ledoit-Wolf Thm 2.1).

---

## Architecture Quantitative V4

### 1. Moteur Causal Universel à 6 Facteurs (GLS-Ridge de Zellner, embargo strict `t − H`)

Pour chacun des **25 actifs** (`SPX`, `SX5P`, `SXXP`, 11 secteurs GICS US, 11 secteurs GICS Europe), le moteur estime chaque séance l'espérance de rendement sur l'horizon court terme `H ∈ {5, 10}` séances à partir de **6 facteurs synchrones régionaux** (isolation stricte des fuseaux horaires US et Europe) :

1. **Choc Taux 10A (20j)** : variation sur 20 séances du taux souverain 10 ans (`US10Y` pour US, `DE10Y` pour Europe).
2. **Tension Crédit HY vs MM20** : écart du spread High Yield régional (`LF98OAS` / `LP01OAS`) à sa moyenne mobile 20 séances.
3. **Pente Volatilité Implicite** : `ln(VIX / VIX3M)` aux États-Unis, `ln(V2X / EWMA60(V2X))` en Europe.
4. **Impulsion Breadth** : différentiel `% membres > MM20 − % membres > MM50` de l'indice régional.
5. **Positionnement Breadth** : `% membres > MM50` de l'indice régional.
6. **Élongation Court Terme 5j** : rendement 5 séances de l'actif normalisé par sa volatilité causale 5 séances (`r5j / σ5j`).

Chaque facteur est transformé en **score normal causal de Van der Waerden** sur fenêtre expansive `[0..t]`. Les coefficients `β` sont estimés par régression **GLS-Ridge à prior symétrique de Zellner (`g = 1`)** avec **embargo strict `s ≤ t − H`** : aucune information postérieure à `t` n'est jamais utilisée.

### 2. Évitement Total Long-Only (`0 %` à `100 %` — Cash ou Couverture Futures)

- L'espérance causale `E[r] = IR_hat × σ_H` est traduite en exposition continue **Half-Kelly Long-Only** (`γ = 2`) : `w_raw = clip(μ / (2 σ²), 0, 1)`.
- **Frontière économique naturelle** : dès que `E[r] ≤ 0`, l'exposition passe exactement à **`0,0 %`** (aucun plancher forcé). Le gérant peut éviter totalement le marché (`0 % Actions / 100 % Cash ou Couverture Futures`), éviter une seule zone (`US` ou `Europe`), ou n'activer que **`0` à `22` secteurs** selon le contexte.
- **Allocation 2 Zones exacte (`US` / `Europe` / `Cash`)** : optimisation quadratique Half-Kelly exacte sous contraintes `w_US ≥ 0`, `w_EU ≥ 0`, `w_US + w_EU ≤ 1`, basée sur la corrélation synchrone 5 jours (`126` séances).

### 3. Anti-Cluster IA & Corrélation Croisée GICS (Ledoit-Wolf 22×22 + Spinu / Roncalli)

Pour neutraliser le risque caché de concentration dans le cluster IA à travers différents secteurs GICS (ex. `US Tech`, `EU Tech`, `Industrie`, `Conso. Discrétionnaire`), le moteur calcule chaque séance :

- La matrice de covariance `22 × 22` sur **rendements synchrones 5 jours** (supprimant le biais de décalage horaire US→Europe), régularisée analytiquement par le **rétrécissement optimal de Ledoit-Wolf (2004, Thm 2.1)**.
- L'allocation sectorielle dynamique (`0` à `22` secteurs actifs) par **Conviction Risk-Budgeting (Spinu / Roncalli)** : les secteurs redondants d'un même cluster voient leur poids réduit automatiquement au profit de secteurs décorrélés à espérance positive, avec suivi en direct du **Ratio de Diversification (`DR`)**, du nombre de paris effectifs (**`N_eff`**) et de l'**Absorption du Facteur 1 (`PC1`)**.

---

## Interface Institutionnelle en 4 Onglets & Audit Excel

1. **Cockpit Décision CT** : verdict global (incluant l'alerte explicite `ÉVITER LE MARCHÉ — 0,0 %`), jauge Exposition / Cash, 3 cartes Zones avec conseil de couverture Futures, tableau dynamique `0–22` secteurs (`Signal Jour w_raw`, `Portefeuille Lissé w_tranche`, corrélation à `US Tech`, impact Anti-Cluster IA) et grille comparée `US vs Europe 11×2`.
2. **Calendrier & Backtest CT (2022–2026)** : calendrier hebdomadaire cliquable, courbes synchronisées Prix + Régimes CT + Équité/Drawdown (`0 % Cash` et `+Taux Rf`), étude forward `+5j / +10j`, tableau annuel `2022–2026` et journal chronologique.
3. **Corrélation IA & Clusters GICS** : matrice `22 × 22` divergente interactive (`Tri Cluster IA` / `Tri Région`, `60j` / `126j`), suivi temporel des corrélations à `US Tech` et `PC1`, comparatif visuel Avant / Après Anti-Cluster IA.
4. **Audit Formules & Export Excel** : inspecteur transparent en 5 étapes pour toute séance (`03/01/2022 → 01/12/2026`), diagnostic santé des données et **4 exports CSV natifs Excel FR (`;`, `,` décimal, BOM UTF-8, nombres non quotés)** ou **CSV International** :
   - **Fiche Formules Mono-Séance** avec **vraies formules Excel live** (`=SOMME(...)`, `=SI(...)`, `=MAX(0;MIN(1;...))`) et lignes de réconciliation à écart `0,000000`.
   - **Audit Quotidien Actif (2022–2026)**.
   - **Allocation 22 Secteurs** (Snapshot Jour J + Historique 2022–2026).
   - **Matrice de Corrélation 22×22**.

---

## Univers Bloomberg & Import Hors-Ligne

- **Jeu réel intégré** : snapshot Bloomberg figé du `01/01/2021` au `01/12/2026` (`1 543` séances, chauffe `2021`, backtest hors-échantillon dès le `03/01/2022`, `0` valeur `#N/A`).
- **25 actifs cotés** : `SPX Index`, `SX5P Index`, `SXXP Index`, 11 secteurs GICS US (`S5INFT`…`S5MATR`), 11 secteurs GICS Europe (`MXEU0IT`…`MXEU0MT`, `SX86P Index`).
- **9 séries macro** : `VIX`, `VIX3M`, `V2X`, `LF98OAS` (US HY OAS), `LP01OAS` (EU HY OAS), `SPW`, `SKEW`, `USGG10YR` (US 10A), `GTDEM10Y` (Bund 10A) + **6 séries Breadth** (`% > MM20` & `% > MM50` pour `SPX`, `SX5P`, `SXXP`).
- **Import** : glissez-déposez un export `.csv` (100 % hors-ligne, séparateur `;` ou `,`) ou le classeur **`templates/bloomberg_template.xlsx`** actualisé sous Bloomberg Excel.

---

## Vérification & Tests Automatisés

```bash
# 1. Tests unitaires primitives mathématiques & parseur CSV hors-ligne (M1)
node market_timing_screener/tests/math-stats.test.js

# 2. Tests unitaires moteur causal V4, Anti-Cluster IA & audit Excel live (M2)
node market_timing_screener/tests/quant-v4.test.js

# 3. Garde de rétrocompatibilité legacy (10/10)
node market_timing_screener/tests/engine.test.js
```
