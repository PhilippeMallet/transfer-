"""Point d'entrée CLI 1-commande pour Forward AI Quant V5 :
  python3 -m forward_ai_quant --serve      (lance le cockpit web FastAPI/Uvicorn sur http://127.0.0.1:8505)
  python3 -m forward_ai_quant --backtest   (affiche l'audit complet walk-forward 2022–2026 + DSR/PBO)
  python3 -m forward_ai_quant --report     (génère rapport HTML autonome + classeur Excel .xlsx live)
  python3 -m forward_ai_quant --template   (régénère templates/bloomberg_forward_v5.xlsx)
"""

from __future__ import annotations

import argparse
from pathlib import Path

from forward_ai_quant.data.bloomberg_template_v5 import generate_bloomberg_forward_v5
from forward_ai_quant.data.free_feeds import enrich_dataset_with_free_feeds
from forward_ai_quant.data.loaders import generate_forward_demo_dataset, load_bbg_snapshot, load_file
from forward_ai_quant.engine.pipeline import run_forward_quant_pipeline
from forward_ai_quant.export.excel_report import build_audit_excel_bytes
from forward_ai_quant.export.html_report import build_standalone_html_report


def main() -> None:
    parser = argparse.ArgumentParser(description="Forward AI Quant V5 — Plateforme Quantitative Institutionnelle 100 % Forward")
    parser.add_argument("--serve", action="store_true", help="Lance le cockpit web local FastAPI/Uvicorn (zéro pip requis)")
    parser.add_argument("--port", type=int, default=8505, help="Port du serveur local (défaut : 8505)")
    parser.add_argument("--backtest", action="store_true", help="Exécute et affiche l'audit walk-forward 2022–2026 + DSR/PBO")
    parser.add_argument("--report", action="store_true", help="Génère le rapport HTML autonome + classeur Excel .xlsx à formules live")
    parser.add_argument("--template", action="store_true", help="Régénère templates/bloomberg_forward_v5.xlsx")
    parser.add_argument("--file", type=str, default=None, help="Chemin d'un fichier Bloomberg (.xlsx ou .csv) à importer")
    parser.add_argument("--demo", action="store_true", help="Utilise le jeu Démo Forward V5 complet (19 macro + BEST_EPS/PE + COR3M)")
    parser.add_argument("--live-feeds", action="store_true", help="Tente d'enrichir avec les flux gratuits FRED/CBOE")
    parser.add_argument("--horizon", type=int, default=5, choices=[5, 10], help="Horizon court terme (5 ou 10 séances)")
    parser.add_argument("--cost-bps", type=float, default=5.0, help="Frais de transaction en bps (défaut : 5)")
    parser.add_argument("--out-dir", type=str, default=".", help="Dossier de sortie pour --report")
    args = parser.parse_args()

    if args.template:
        p = generate_bloomberg_forward_v5()
        print(f"Template Bloomberg Forward V5 généré : {p}")
        return

    if args.serve or not (args.backtest or args.report):
        import uvicorn
        from forward_ai_quant.ui.server import create_app

        app = create_app()
        print(f"Lancement du cockpit Forward AI Quant V5 sur http://127.0.0.1:{args.port}")
        uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="info")
        return

    if args.file:
        ds = load_file(args.file)
    elif args.demo:
        ds = generate_forward_demo_dataset()
    else:
        ds = load_bbg_snapshot()

    if args.live_feeds:
        ds, feed_status = enrich_dataset_with_free_feeds(ds)
        print(feed_status["message_fr"])

    res = run_forward_quant_pipeline(ds, horizon=args.horizon, tx_cost_bps=args.cost_bps)
    idx = res["last_valid_idx"]
    alloc = res["portfolio"]["get_allocation_at"](idx)
    p_bt = res["portfolio"]["backtest"]
    val = res["validation"]

    print(f"\n=== Forward AI Quant V5 | {res['source_name']} ({res['runtime_ms']} ms) ===")
    print(f"Séance : {alloc['date']} | Expo Actions : {alloc['total_equity']*100:.1f} % | Cash/Futures : {alloc['cash_futures']*100:.1f} % | Secteurs : {alloc['active_count']}/22")
    print(f"Zones  : US {alloc['w_us']*100:.1f} % (Couv. ES {alloc['futures_hedge_us']*100:.1f} %) | EU {alloc['w_eu']*100:.1f} % (Couv. SX5E {alloc['futures_hedge_eu']*100:.1f} %)")
    print(f"NCO RMT (2022–2026) : {p_bt['stats_nco']['total_return_pct']:+.1f} % (+Rf {p_bt['stats_nco_rf']['total_return_pct']:+.1f} %) | Vol {p_bt['stats_nco']['ann_vol_pct']:.1f} % | Sharpe {p_bt['stats_nco']['sharpe']:.2f} | MaxDD {p_bt['stats_nco']['max_drawdown_pct']:.1f} %")
    print(f"Réf 50/50           : {p_bt['stats_bench5050']['total_return_pct']:+.1f} % | Sharpe {p_bt['stats_bench5050']['sharpe']:.2f} | MaxDD {p_bt['stats_bench5050']['max_drawdown_pct']:.1f} %")
    print(f"Audit Statistique   : DSR = {val['portfolio_dsr']['dsr_prob']*100:.1f} % | PBO = {val['pbo_cscv']['pbo']*100:.1f} % | Couv. Conformal SPX = {(val['spx_calibration'] or {}).get('conformal_coverage_pct', 0):.1f} %")

    if args.report:
        out_dir = Path(args.out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        h_name, h_str = build_standalone_html_report(res, date_idx=idx)
        x_name, x_bytes = build_audit_excel_bytes(res, date_idx=idx)
        (out_dir / h_name).write_text(h_str, encoding="utf-8")
        (out_dir / x_name).write_bytes(x_bytes)
        print(f"Exports générés :\n  - {out_dir / h_name}\n  - {out_dir / x_name}")


if __name__ == "__main__":
    main()
