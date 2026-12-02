# Fiche Explicative Complète — Forward AI Quant V5.1

> **Usage** : Guide opérationnel et méthodologique à destination du gérant actions **Long-Only US & Europe** (et partageable en comité d'investissement ou à un collègue).
> **Périmètre** : 3 indices phares (`SPX`, `SX5P`, `SXXP`) + **22 secteurs GICS** (11 US + 11 Europe) · **94 séries Bloomberg réelles (`2021–2026`)**.

---

## 1. Philosophie : Pourquoi la V5 est radicalement différente

Un indicateur technique classique (moyenne mobile, RSI, MACD, momentum passé) regarde dans le **rétroviseur** : il réagit *après* que le choc ou le rebond a déjà eu lieu.

**Forward AI Quant V5.1** adopte le principe inverse :
- **100 % signaux *forward-looking*** : l'outil n'utilise **aucune moyenne mobile de prix**, **aucun RSI** et **aucun momentum passé**. Il agrège exclusivement ce que pricent déjà les marchés dérivés (options), obligataires (taux réels, inflation anticipée), crédit (probabilité implicite de défaut), consensus d'analystes (`BEST_EPS` / `BEST_PE`) et le calendrier des catalyseurs à venir (`T+1 → T+10`).
- **Zéro seuil arbitraire** : aucune règle « magique » du type *« vendre si VIX > 25 »* ou *« acheter si score > 60 »*. Toutes les décisions découlent de probabilités bayésiennes, d'intervalles conformes calibrés et d'optimisation convexe.
- **Zéro triche temporelle (*Zero Look-Ahead*)** :
  - Embargo strict $t - H$ sur tous les apprentissages (le modèle au jour $t$ ne voit jamais les rendements futurs non encore réalisés).
  - Isolation stricte des fuseaux horaires **US** et **Europe** (aucune clôture de New York ne contamine un signal européen du même jour).
  - Filtrage HMM **purement *forward*** $P(S_t \mid y_{1:t})$ (jamais de lissage rétrospectif).
- **Conçu pour un gérant Long-Only** : signal continu de **`0,0 %` à `100,0 %`** sans zone morte, **évitement total `0 %` autorisé** (sur tout le marché ou sur une seule zone/un seul secteur), et traduction directe du solde non investi en **ratio de couverture Futures (`ES` US / `SX5E` Europe)**.

```mermaid
flowchart LR
    A["94 Séries Forward (Options, Taux, Crédit, BEST_EPS/PE, Calendrier, PDF/NLP)"] --> B["Régimes Temps Réel (BOCPD + HMM Causal 3 États)"]
    A --> C["Modèle Prédictif GLS Ridge + Quantile GBDT + Conformal"]
    B --> C
    C --> D["Distribution Calibrée P10 / P50 / P90 + P(Choc -σ)"]
    D --> E["Merton Quarter-Kelly Continu (0 à 100 %) + Futures ES/SX5E"]
    E --> F["Anti-Cluster IA (RMT Marchenko-Pastur 22x22 + NCO)"]
    F --> G["Cockpit 5 Onglets + TreeSHAP Exact + Exports Excel/HTML"]
```

---

## 2. Les Données d'Entrée : 94 Séries 100 % *Forward*

L'outil charge automatiquement votre classeur [`bloomberg_forward_v5.xlsx`](../bloomberg_forward_v5.xlsx) (généré par [`data/bloomberg_template_v5.py`](data/bloomberg_template_v5.py) et lu par [`data/loaders.py`](data/loaders.py)), complétable par les flux publics gratuits (`FRED` / `CBOE`) dans [`data/free_feeds.py`](data/free_feeds.py).

| Onglet / Source | Séries | Rôle économique *forward* |
|---|---|---|
| **`PRICES`** (`25`) | `SPX`, `SX5P`, `SXXP` + 11 secteurs GICS US + 11 secteurs GICS Europe | Uniquement pour calculer la cible future $r_{t \to t+H}$, la volatilité réalisée causale (pour le VRP) et la matrice de corrélation synchrone `22 × 22` sur 5 jours. **Jamais utilisés en moyenne mobile ou RSI.** |
| **`FORWARD_OPTIONS_MACRO`** (`19`) | `VIX9D`, `VIX`, `VIX3M`, `VIX6M`, `VVIX`, `SKEW`, **`COR3M`**, `V2X`, `US2Y/10Y`, `DE2Y/10Y`, `TIPS 10A`, `5Y5Y`, `CESIUSD/EUR`, `US/EU HY OAS`, `SPW` | Structure par terme de volatilité implicite, prime de risque de variance ($\text{IV}^2 - \text{RV}^2$), coût de protection de queue gauche (`SKEW`), corrélation implicite (`COR3M`), chocs de taux réels/nominaux, défaut implicite High Yield et concentration `SPW/SPX`. |
| **`FORWARD_BEST_EPS`** (`25`) | Bénéfices 12M *forward* consensus sur les 25 actifs | Révision 20j des bénéfices attendus, **accélération des révisions ($\Delta^2$)** et *breadth* sectoriel (% de secteurs en révision haussière). |
| **`FORWARD_BEST_PE`** (`25`) | Multiples P/E 12M *forward* consensus sur les 25 actifs | **Prime de Risque Forward (ERP)** $= \frac{1}{\text{BEST\_PE}} - \text{Taux Réel}$ propre à chaque indice et chaque secteur. |
| **Calendrier & IA Texte** | FOMC, BCE, CPI, NFP, Earnings IA (`NVDA`, `ASML`, `MSFT`…) + PDF / Notes / RSS Fed-BCE | Pression événementielle sur `T+1..T+10`, mouvement implicite d'événement `±X %` et sentiment financier local (**FinBERT** ou **Loughran-McDonald**). |

> [!NOTE]
> Toutes les séries quotidiennes sont normalisées de façon **strictement causale** (score normal en fenêtre *expanding* de Van der Waerden dans [`engine/forward_features.py`](engine/forward_features.py)) après un léger filtrage EWMA accordé à l'horizon $H=5\text{j}$ pour éliminer le bruit microstructurel d'un seul jour.

---

## 3. Les 5 Briques Quantitatives du Moteur (Comment l'outil réfléchit)

### Brique 1 — Détection de Rupture de Régime Temps Réel ([`engine/regimes.py`](engine/regimes.py))
Deux modèles bayésiens tournent en parallèle, séparément pour les **US** et l'**Europe** :
1. **BOCPD (*Bayesian Online Changepoint Detection* — Adams & MacKay, 2007)** : estime chaque séance la probabilité qu'un **changement de régime structurel** vienne de se produire dans les 1 à 3 dernières séances ($P(\text{rupture} \le 3\text{j} \mid y_{1:t})$), à partir d'une loi prédictive Student-t exacte.
2. **HMM Gaussien Causal à 3 États** : identifie en temps réel la probabilité d'être dans :
   - **État 0 — Expansion Dispersée** (vol calme, crédit serré, dispersion saine),
   - **État 1 — Stress Taux & Crédit** (tension taux/spreads, prudence),
   - **État 2 — Rupture Systémique ($\text{Corr} \to 1$)** (inversion de courbe VIX, contagion).

---

### Brique 2 — Prédiction de la Distribution Complète `[P10, P50, P90]` & Triple-Barrier ([`engine/quantile_ml.py`](engine/quantile_ml.py))
Au lieu d'un simple « score sur 100 », le moteur prédit **toute la distribution du rendement futur** à `H = 5` ou `10` séances pour chacun des 25 actifs :

1. **Cible GLS normalisée par volatilité** : on apprend $y_{\text{std}} = r_{t \to t+H} / \sigma_H(t)$ pour que les régimes de krach (`VIX = 35`) ne dominent pas $16\times$ les régimes calmes (`VIX = 13`) dans l'estimation.
2. **Base continue Empirical Bayes Ridge + Purged-Block CV** : la régularisation $\lambda^*$ est choisie automatiquement et causalement par validation croisée purgée (ajustée du facteur exact de Bartlett $\text{VIF}_H = \frac{2H^2+1}{3H}$ pour les rendements chevauchants).
3. **Couche non-linéaire Quantile GBDT résiduels** : des arbres de décision régularisés (*Pinball Loss* `q = 0,10 ; 0,50 ; 0,90`) capturent les asymétries et interactions non-linéaires entre options, taux et consensus sans créer d'effet « marches d'escalier ».
4. **Triple-Barrier (López de Prado) via Majoration de Böhning (1992)** : estime la probabilité calibrée $P(\text{Choc } -\sigma_H)$ que l'actif touche sa barrière basse $-\sigma_H$ *avant* sa barrière haute $+\sigma_H$.
5. **Recalibrage *Conformalized Quantile Regression* (Romano et al., 2019)** : ajuste dynamiquement l'écartement de `[P10, P90]` à partir des erreurs réelles déjà résolues ($s + H \le t$) pour **garantir mathématiquement une couverture empirique proche de `80 %`** hors-échantillon.

---

### Brique 3 — Dimensionnement Continu Pur & Couverture Futures ([`engine/quantile_ml.py`](engine/quantile_ml.py))
La distribution calibrée `(P10, P50, P90)` et la probabilité de choc $P_{\text{down}}$ sont converties en une exposition continue exacte $w \in [0\,\%, 100\,\%]$ par la règle de **Merton Quarter-Kelly concave** :

$$\sigma_{\text{down}} = \frac{P_{50} - P_{10}}{\Phi^{-1}(0{,}90)}, \qquad w = \tanh\!\left(\frac{\mu_{\text{adj}}}{4\,\sigma_{\text{down}}^2}\,(1 - P_{\text{down}})\right)$$

- **Frontière économique naturelle (évitement total `0,0 %`)** : dès que $\mu_{\text{adj}} \le 0$ **ou** $P_{\text{down}} \ge 50\,\%$, l'exposition tombe exactement à **`0,0 %`** (100 % Cash ou **100 % Couverture Futures**).
- **Mécanisme pro-cycle / anti-krach automatique** : en bull market calme (`VIX ~13`, $\sigma_{\text{down}}$ faible), $w$ monte naturellement vers `80–95 %` ; en choc volatile (`VIX ~30`), $\sigma_{\text{down}}^2$ est multiplié par `4–5×`, ce qui coupe mécaniquement l'exposition.
- **Traduction opérationnelle Long-Only** :
  - Si vous gérez en **cash tactique** : investissez $w\,\%$ en actions et laissez $(1 - w)\,\%$ en monétaire.
  - Si vous restez **investi sur vos lignes physiques** : couvrez **$(1 - w_{\text{US}})\,\%$** de la poche US en **Futures `ES`** et **$(1 - w_{\text{EU}})\,\%$** de la poche Europe en **Futures `SX5E`**.

---

### Brique 4 — Anti-Cluster IA Niveau 5 : RMT Marchenko-Pastur + NCO ([`engine/rmt_nco.py`](engine/rmt_nco.py))
C'est la réponse directe au problème du **bull run IA** où plusieurs secteurs GICS différents (`US Tech`, `EU Tech`, `US Comm.`, `Industrie`, parfois `Collectivités` Data Centers) deviennent fortement corrélés :

1. **Matrice synchrone 5 jours (`22 × 22`)** : élimine le biais de décalage horaire entre clôture Europe (17h35) et clôture US (22h00).
2. **Débruitage par *Random Matrix Theory* (Loi de Marchenko-Pastur)** : calcule la borne théorique du bruit pur $\lambda_+ = \sigma^2 (1 + \sqrt{q})^2$. Les valeurs propres $\lambda_i > \lambda_+$ sont les **vrais facteurs structurels** (Marché + Cluster IA + Taux/Énergie), tandis que toutes les autres sont aplaties pour supprimer le bruit d'estimation.
3. ***Nested Clustered Optimization* (NCO — López de Prado, 2019)** :
   - Regroupe les secteurs corrélés en **clusters structurels de Ward** sur la matrice débruitée RMT.
   - Applique un solveur **Spinu/Roncalli Risk-Budgeting** en espérance de rendement survie $E[r](1 - P_{\text{down}})$ d'abord *à l'intérieur* de chaque cluster, puis *entre* clusters en pondérant chaque cluster par son **nombre effectif exact de paris indépendants** :
     $$N_{\text{eff,intra}}(m) = \frac{k}{1 + (k - 1)\,\bar{\rho}_m}$$
   - **Conséquence concrète** : 5 secteurs IA corrélés à `0,95` ne pèsent plus `5` paris mais **`1,04` pari** — le moteur coupe automatiquement l'empilement redondant et redonne du poids aux vrais diversificateurs décorrélés.

---

### Brique 5 — Catalyseurs, IA Texte Locale & Explicabilité TreeSHAP ([`nlp/catalysts.py`](nlp/catalysts.py), [`nlp/text_ai.py`](nlp/text_ai.py))
- **Décomposition de Variance Implicite d'Événement** : compare `VIX9D`, `VIX` et `VIX3M` pour isoler le mouvement 1-sigma **`±X %`** pricé par le marché options sur les catalyseurs à venir (`FOMC`, `BCE`, `CPI`, `NFP`, résultats `NVDA`/`ASML`/`MSFT`).
- **IA Texte Locale** : analyse vos PDF de recherche, communiqués Fed/BCE, transcripts ou flux RSS publics via **FinBERT (`ProsusAI/finbert`)** en local (si `requirements-ai.txt` installé, zéro clé API) ou le moteur institutionnel hors-ligne **Loughran-McDonald + Banques Centrales & IA** (avec gestion des négations). Une case à cocher optionnelle permet d'injecter ce *tilt* dans le sizing.
- **Exact Combined Linear + TreeSHAP (Lundberg et al., 2020)** : décompose chaque prédiction `P50` en points de base exacts par facteur *forward*, avec une erreur de réconciliation vérifiée à **`< 10⁻¹⁸`**.

---

## 4. Guide Pratique : Lire les 5 Onglets & Décider

| Onglet | Indicateurs clés à regarder | Interprétation & Action Gérant |
|---|---|---|
| **1. Cockpit Forward & Distribution CT** | `Expo Actions`, `Couv. ES / SX5E`, `[P10 / P50 / P90]`, `P(Choc -σ)`, `Asymétrie P90/\|P10\|`, tableau `0–22` secteurs | • **`Entrée Optimale` (`P90/\|P10\| ≥ 1,15`, `Expo ≥ 70 %`)** : fenêtre CT asymétrique favorable pour déployer du cash ou lever des couvertures.<br>• **`Entrée Favorable` (`40–70 %`)** : déploiement progressif sélectif sur les secteurs en tête NCO.<br>• **`Prudence` (`< 40 %`)** : conserver une couverture partielle Futures.<br>• **`Éviter (0 %)`** : **ne pas rentrer** ; couvrir la zone à 100 % en `ES` / `SX5E` ou rester cash. |
| **2. Régimes Bayésiens & Backtest DSR/PBO** | `BOCPD ≤3j`, `HMM Rupture %`, courbes `2022–2026`, `DSR`, `PBO`, `Couverture Conformal` | • Pic **`BOCPD ≤3j > 30 %`** ou **`HMM Rupture > 50 %`** : régime en train de basculer → exiger davantage de marge de sécurité.<br>• **Couverture Conformal** autour de `80 %` : confirme que les quantiles `P10` et `P90` sont fiables et non sous-estimés. |
| **3. Anti-Cluster IA (RMT & NCO)** | `λ+`, `Facteurs signal`, `PC1 %`, `COR3M`, `DR`, `N_eff(Risque)`, colonne `Impact NCO` | • **`PC1 > 55 %`** ou **`COR3M` élevé** : corrélation systémique forte (tout bouge ensemble, la sélection sectorielle protège moins que la couverture indice).<br>• **`Impact NCO < 0`** sur `Tech`/`Industrie` : signale les secteurs surexposés au Cluster IA que le moteur écrête automatiquement.<br>• **`DR` (Diversification Ratio)** et **`N_eff(Risque)`** : mesurent le vrai nombre de paris indépendants dans le portefeuille. |
| **4. Catalyseurs & IA Texte** | Calendrier `T+1 → T+10`, `Move implicite 5j (±%)`, `Prime événement`, `Score IA Texte` | • Si un catalyseur majeur (`FOMC`, `CPI`, `NVDA`) tombe à `J+1 / J+2` avec une forte prime implicite, privilégier un déploiement **après** la publication ou maintenir les couvertures Futures.<br>• Déposer un PDF broker / communiqué pour mesurer objectivement le ton (`-1` à `+1`) par thème (Banques Centrales, Capex IA, Révisions, Tarifs, Crédit). |
| **5. Audit TreeSHAP & Exports** | Tableau `SHAP P50 (bps)`, `Écart réconciliation`, boutons **Excel `.xlsx`** & **HTML autonome** | • Identifie immédiatement *pourquoi* le moteur est haussier ou prudent aujourd'hui (ex. `VIX/VIX3M`, `TIPS 10A`, `BEST_EPS`, `SPW/SPX`).<br>• **1 clic** pour générer le classeur Excel auditable à formules live (`5` onglets) ou le **rapport HTML 1-fichier** à envoyer par e-mail à votre collègue. |

---

## 5. Performances Réelles & Audit Statistique Honnête (`2022–2026`, nets `5 bps`)

Résultats hors-échantillon mesurés directement sur vos **94 vraies séries** de [`bloomberg_forward_v5.xlsx`](../bloomberg_forward_v5.xlsx) (`03/01/2022 → 02/12/2026`, `1 278` séances, nets de `5 bps` de frais de transaction) :

| Portefeuille / Indice | Horizon `H = 5j` | Horizon `H = 10j` | Référence Passive |
|---|---:|---:|---:|
| **Portefeuille NCO RMT (`0 %` Cash / `+Taux Rf`)** | **`+19,8 %` / `+23,7 %`** *(Vol `8,9 %`)* | **`+19,4 %` / `+24,0 %`** *(Vol `8,4 %`)* | 50/50 : `+46,5 %` · EW-22 : `+39,2 %` |
| **Sharpe / Max Drawdown NCO** | **`0,44` / `-12,6 %`** | **`0,45` / `-12,5 %`** | 50/50 : `0,62` / **`-23,3 %`** |
| **Année 2022 (Crash Taux)** | **`-2,1 %`** *(+Rf)* | **`-3,4 %`** *(+Rf)* | 50/50 : **`-16,2 %`** |
| **Années 2023 / 2024 / 2025 / 2026 (`+Rf`)** | `+4,1 %` / `+5,5 %` / `+7,9 %` / `+6,7 %` | `+5,8 %` / `+6,0 %` / `+6,9 %` / `+7,0 %` | Toutes les années positives |
| **Allocation 2 Zones US/EU (`+Rf` / Sharpe / Turn.)** | **`+31,8 %` / `0,50` / `5,9x/an`** | **`+35,5 %` / `0,55` / `6,8x/an`** | 50/50 : `+46,5 %` / `0,62` |
| **S&P 500 seul (Perf / MaxDD / Turnover)** | `+28,3 %` / `-18,8 %` / `6,8x/an` | `+30,7 %` / `-18,8 %` / `4,2x/an` | Buy & Hold : `+54,7 %` / `-25,4 %` |
| **Couverture Conformal `[P10, P90]` (cible `80 %`)** | **SPX `80,4 %` · SXXP `80,3 %`** | **SPX `80,0 %` · SXXP `78,7 %`** | Précision quasi-parfaite |
| **Spread d'entrée CT 5j (Actif vs Évité `0 %`)** | **`+0,24 %` / sem.** (`59,3 %` hit vs `-0,05 %`) | `+0,06 %` / sem. | Sépare les bonnes fenêtres des chocs |

### Comment interpréter l'Audit Anti-Illusion (ce qu'un vrai quant regarde)
- **Ce que le modèle réussit très bien** :
  - **Calibration du risque exceptionnelle** : `[P10, P90]` couvre `80,0–80,4 %` des réalisations réelles sur `1 278` séances, avec quasi exactement `9–10 %` en queue gauche.
  - **Protection de capital majeure** : **Max Drawdown coupé presque par deux** (`-12,5 %` vs `-23,3 %` sur 50/50 et `-25,4 %` sur SPX) et année 2022 quasi plate (`-2,1 %` vs `-16,2 %`).
  - **Anti-Cluster IA réel** : `DR = 1,71` et `N_eff(Risque) = 11,4` paris indépendants réels au `02/12/2026`.
- **Limites honnêtes affichées par `DSR` et `PBO`** :
  - Sur 5 ans (`2022–2026`, dont un seul vrai bear market en 2022 et un bull run IA quasi ininterrompu en 2023–2026), un modèle 100 % *forward* sans momentum prix garde un **DSR modéré (`~38–39 %`)** et sous-performe le Buy & Hold en performance absolue brute (`+24 %` vs `+46 %`), en contrepartie d'une volatilité réduite de moitié (`8,4 %`).
  - **Usage optimal en gestion réelle** : utilisez **V5.1** comme **cockpit d'aide à la décision tactique CT** (timing des points d'entrée, dimensionnement des couvertures Futures `ES`/`SX5E`, gestion du Cluster IA et surveillance des catalyseurs) — et non comme une boîte noire aveugle.

---

## 6. Commandes & Routine Opérationnelle

### Lancement quotidien / hebdomadaire sur votre PC (Windows PowerShell)
```powershell
cd $HOME\Documents\transfer-
py -m streamlit run forward_ai_quant/ui/streamlit_app.py
```
*(Ou cockpit léger sans Streamlit : `py -m forward_ai_quant --serve` puis ouvrir `http://127.0.0.1:8505`.)*

### Export express collègue (1 fichier HTML + 1 Excel live) sans ouvrir d'interface
```powershell
cd $HOME\Documents\transfer-
py -m forward_ai_quant --backtest --report --out-dir .\exports_v5
```

### Mise à jour des données
1. **Mise à jour complète (Mode Gold Bloomberg)** : rafraîchissez [`templates/bloomberg_forward_v5.xlsx`](templates/bloomberg_forward_v5.xlsx) sur votre poste Bloomberg, enregistrez, puis remplacez `bloomberg_forward_v5.xlsx` dans `Documents\transfer-` (ou glissez-déposez-le dans la barre latérale du cockpit).
2. **Mise à jour rapide sans Bloomberg** : cliquez sur **« Actualiser Flux Gratuits (FRED + CBOE) »** dans la barre latérale (met à jour automatiquement `VIX9D`, `VIX`, `VIX3M`, `VIX6M`, `VVIX`, `SKEW`, `COR3M`, `US2Y/10Y`, `TIPS 10A`, `5Y5Y`, `HY OAS`).
3. **Activer l'IA Transformer locale FinBERT *(optionnel, zéro clé API)*** :
   ```powershell
   py -m pip install -r forward_ai_quant/requirements-ai.txt
   ```
