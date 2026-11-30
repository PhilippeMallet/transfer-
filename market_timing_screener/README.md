# Market Timing Screener — US & Europe (Fear & Greed Court Terme)

Application web **100 % navigateur** (HTML / CSS / JS Vanilla) conçue pour le timing d'exposition court terme (1 à 4 semaines) sur les indices **US** et **Europe** ainsi que leurs **22 secteurs GICS**, alimentée par un simple glisser-déposer d'un export Excel/CSV Bloomberg.

- **Zéro installation** sur le PC local (fonctionne sur GitHub Pages ou en ouvrant directement `index.html` dans Chrome/Edge).
- **Confidentialité totale** : vos fichiers Bloomberg sont lus localement dans le navigateur (SheetJS), aucune donnée n'est transmise sur un serveur externe.

---

## Univers couvert

- **Indices phares** : `SPX Index` (S&P 500), `SX5P Index` (STOXX Europe 50), `SXXP Index` (STOXX Europe 600).
- **11 secteurs GICS US** : `S5INFT`, `S5FINL`, `S5HLTH`, `S5COND`, `S5TELS`, `S5INDU`, `S5CONS`, `S5ENRS`, `S5UTIL`, `S5RLST`, `S5MATR` Index.
- **11 secteurs GICS Europe** : `MXEU0IT`, `MXEU0FN`, `MXEU0HC`, `MXEU0CD`, `MXEU0TC`, `MXEU0IN`, `MXEU0CS`, `MXEU0EN`, `MXEU0UT`, `MXEU0RE`, `MXEU0MT` Index *(tickers librement modifiables dans l'onglet `GUIDE_TICKERS` du template)*.
- **Macro & Breadth** : `VIX Index`, `V2X Index`, `LF98OAS Index` (US HY OAS), `LP01OAS Index` (EU HY OAS), `% membres > MM20 / MM50`.

---

## Méthodologie (Score contrarien 0–100)

Chaque actif reçoit un score quotidien entre **0 (Peur extrême)** et **100 (Avidité extrême)** combinant **5 piliers** normalisés par rang percentile glissant (126 séances par défaut, sans *look-ahead bias*) :

1. **Momentum / Tendance CT (25 %)** : écart MM20, écart MM20/MM50, ROC 10j.
2. **Distance / Excès (25 %)** : RSI(14), Z-score 20j, position dans le canal Donchian 20j.
3. **Volatilité & Stress (20 %)** : VIX / V2X (inversé) et ratio volatilité réalisée 10j / 60j (inversé).
4. **Breadth (15 %)** : moyenne `% membres > MM20` et `% membres > MM50` (redistribution automatique si absent).
5. **Crédit / Safe-Haven (15 %)** : variation 20j et niveau des spreads HY US / Europe inversés (redistribution automatique si absent).

### Double niveau d'alerte (seuils 25 / 75 ajustables)

- **Pré-alerte Achat** : `Score < 25` · **ACHAT CONFIRMÉ** : le score repasse `>= 25` après avoir été en zone de Peur extrême.
- **Pré-alerte Vente** : `Score > 75` · **VENTE CONFIRMÉE** : le score repasse `<= 75` après avoir été en zone d'Avidité extrême.

---

## Utilisation avec Bloomberg

1. Téléchargez **`templates/bloomberg_template.xlsx`** (ou cliquez sur **Template Bloomberg (.xlsx)** dans la barre supérieure de l'application).
2. Ouvrez le classeur sur votre poste avec le complément **Bloomberg Excel** actif et laissez les formules `=BDH(...)` se rafraîchir dans les onglets `PRICES`, `MACRO` et `BREADTH`.
3. Enregistrez le fichier puis **glissez-déposez-le** n'importe où sur la page de l'application.

---

## Vérification & Tests

```bash
# Tests unitaires du moteur quantitatif, des alertes et du backtest
node market_timing_screener/tests/engine.test.js

# Regénération et validation du template Excel Bloomberg
python3 market_timing_screener/scripts/generate_bbg_template.py --verify
```
