"""Unified CLI for Adobe Stock Studio."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from studio.metadata import run_meta_batch
from studio.pinterest import (
    apply_drip_schedule,
    export_batch_csv,
    export_batch_zip_bytes,
    list_batches as pin_list_batches,
    optimize_batch_with_gemini,
)
from studio.prompts import export_prompts, generate_prompts
from studio.trends import check_niche, research_trends
from studio.upscaler import EXTENSIONS, VIDEO_EXTENSIONS, compute_planned_size, probe_media_size, scan_media_folder, upscale_file
from studio.vector import IMG_EXTENSIONS, resolve_vector_opts, run_vector_item_isolated


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="stock-studio", description="Adobe Stock Studio unified CLI")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s_srv = sub.add_parser("serve", help="Start the local web UI server")
    s_srv.add_argument("--host", default="127.0.0.1")
    s_srv.add_argument("--port", type=int, default=8765)
    s_srv.add_argument("--open", action="store_true")

    s_tr = sub.add_parser("trend", help="Research Adobe Stock trends or check one niche")
    s_tr.add_argument("--type", default="all", choices=["all", "video", "image", "vector"])
    s_tr.add_argument("--horizon", default="seasonal", choices=["seasonal", "evergreen", "micro_niche"])
    s_tr.add_argument("--seed", default="")
    s_tr.add_argument("--count", type=int, default=6)
    s_tr.add_argument("--check", default="", help="Check a specific niche query instead of discovery")

    s_pr = sub.add_parser("prompt", help="Generate batch prompts and export TXT or merged JSON")
    s_pr.add_argument("--theme", required=True)
    s_pr.add_argument("--type", default="video", choices=["video", "image", "vector"])
    s_pr.add_argument("--count", type=int, default=10)
    s_pr.add_argument("--style-id", default="")
    s_pr.add_argument("--format", default="json_clean", choices=["txt", "json_clean", "json_minimal", "json_strings", "json_scene"])
    s_pr.add_argument("--merge-n", type=int, default=0)
    s_pr.add_argument("--out", type=Path, default=None)

    s_up = sub.add_parser("upscale", help="Upscale image/video file or folder")
    s_up.add_argument("input", type=Path)
    s_up.add_argument("-o", "--output", type=Path, default=None)
    s_up.add_argument("-s", "--scale", type=float, default=2.0)
    s_up.add_argument("--target", choices=["hd", "2k", "4k", "8k"], default=None)
    s_up.add_argument("--adobe-stock", action="store_true", default=True)
    s_up.add_argument("--no-adobe-stock", dest="adobe_stock", action="store_false")
    s_up.add_argument("--max-mp", type=float, default=None)
    s_up.add_argument("--preview", action="store_true")
    s_up.add_argument("--meta", action="store_true")
    s_up.add_argument("--meta-hint", default="")

    s_vc = sub.add_parser("trace", help="Trace PNG/JPG folder into 16 MP EPS vectors")
    s_vc.add_argument("input", type=Path)
    s_vc.add_argument("-o", "--output", type=Path, default=None)
    s_vc.add_argument("--preset", default="adobe_flat", choices=["adobe_flat", "detailed", "line_art"])
    s_vc.add_argument("--meta", action="store_true")
    s_vc.add_argument("--meta-hint", default="")

    s_mt = sub.add_parser("meta", help="Generate Adobe Stock metadata CSV + checklist for a folder")
    s_mt.add_argument("input", type=Path)
    s_mt.add_argument("-o", "--output", type=Path, default=None)
    s_mt.add_argument("--hint", default="")
    s_mt.add_argument("--model", default=None)

    s_pn = sub.add_parser("pinterest", help="List, Gemini-optimize, schedule, or export Pinterest batches")
    s_pn.add_argument("action", choices=["list", "optimize", "export"])
    s_pn.add_argument("--batch-id", default="")
    s_pn.add_argument("--board", default=None)
    s_pn.add_argument("--pins-per-day", type=int, default=0)
    s_pn.add_argument("--start-date", default="")
    s_pn.add_argument("--chunk-size", type=int, default=200)
    s_pn.add_argument("--angle", default="")
    s_pn.add_argument("-o", "--out", type=Path, default=None)

    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.cmd == "serve":
        import server

        srv_argv = ["--host", args.host, "--port", str(args.port)]
        if args.open:
            srv_argv.append("--open")
        return server.main(srv_argv)

    if args.cmd == "trend":
        if args.check:
            res = check_niche(args.check, asset_type=args.type)
            print(f"{res['query']} | Opportunity {res['opportunity_score']}/100 | Demand: {res['demand_level']} | Saturation: {res['saturation_risk']}")
            for a in res["underserved_angles"]:
                print(f"  - {a}")
            return 0
        res = research_trends(asset_type=args.type, horizon=args.horizon, seed=args.seed, count=args.count)
        for idx, t in enumerate(res["trends"], 1):
            print(f"{idx}. [{t['recommended_asset']}] {t['niche_title']} (Opp {t['opportunity_score']}) -> theme: {t['theme_keyword']}")
        return 0

    if args.cmd == "prompt":
        batch = generate_prompts(theme=args.theme, count=args.count, asset_type=args.type, style_id=args.style_id, structured=(args.format == "json_scene"))
        exported = export_prompts(batch["items"], fmt=args.format, merge_n=args.merge_n)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            if len(exported["files"]) == 1:
                args.out.write_text(exported["files"][0]["content"], encoding="utf-8")
                print(f"Saved {args.out}")
            else:
                for fe in exported["files"]:
                    target = args.out.parent / f"{args.out.stem}_part_{fe['part']:02d}.{exported['ext']}"
                    target.write_text(fe["content"], encoding="utf-8")
                    print(f"Saved {target}")
        else:
            print(exported["files"][0]["content"])
        return 0

    if args.cmd == "upscale":
        src = args.input.resolve()
        items = [src] if src.is_file() else sorted(p for p in src.iterdir() if p.is_file() and p.suffix.lower() in (EXTENSIONS | VIDEO_EXTENSIONS))
        out_dir = args.output or (src / "upscaled" if src.is_dir() else src.parent)
        out_dir.mkdir(parents=True, exist_ok=True)
        tag = args.target or f"{format(args.scale, '.12g')}x"
        succeeded = []
        for p in items:
            is_vid = p.suffix.lower() in VIDEO_EXTENSIONS
            if args.preview:
                w, h = probe_media_size(p, is_vid)
                plan = compute_planned_size(w, h, is_video=is_vid, scale=None if args.target else args.scale, target_res=args.target, max_mp=args.max_mp, adobe_stock=args.adobe_stock)
                print(f"{p.name}: {w}x{h} ({plan['before_mp']:.2f} MP) -> {plan['after'][0]}x{plan['after'][1]} ({plan['after_mp']:.2f} MP)")
                continue
            dst = out_dir / f"{p.stem}_{tag}{p.suffix.lower() if is_vid else '.png'}"
            res = upscale_file(p, dst, scale=args.scale, target_res=args.target, adobe_stock=args.adobe_stock, max_mp=args.max_mp)
            print(f"OK {p.name} -> {dst.name} ({res['after'][0]}x{res['after'][1]})")
            succeeded.append((dst.name, dst))
        if args.meta and succeeded:
            run_meta_batch(succeeded, out_dir, hint=args.meta_hint, log=print)
        return 0

    if args.cmd == "trace":
        src = args.input.resolve()
        items = [src] if src.is_file() else sorted(p for p in src.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTENSIONS)
        out_dir = args.output or ((src / "eps_output") if src.is_dir() else (src.parent / "eps_output"))
        opts = resolve_vector_opts({}, preset_id=args.preset)
        succeeded = []
        for p in items:
            spec = {
                "name": p.name,
                "src": str(p),
                "svg": str(out_dir / "svg" / f"{p.stem}.svg"),
                "eps": str(out_dir / "eps" / f"{p.stem}.eps"),
                "jpg": str(out_dir / "jpg" / f"{p.stem}.jpg"),
                "opts": opts,
            }
            res = run_vector_item_isolated(spec)
            print(f"{res['status'].upper()} {p.name} -> {spec['eps']}")
            if res["status"] == "ok":
                succeeded.append((f"{p.stem}.eps", Path(spec["eps"])))
        if args.meta and succeeded:
            run_meta_batch(succeeded, out_dir, hint=args.meta_hint, log=print)
        return 0

    if args.cmd == "meta":
        src = args.input.resolve()
        scanned = scan_media_folder(src)
        pairs = [(s["name"], Path(s["path"])) for s in scanned]
        out_dir = args.output or src
        run_meta_batch(pairs, out_dir, model=args.model, hint=args.hint, log=print)
        return 0

    if args.cmd == "pinterest":
        if args.action == "list":
            for b in pin_list_batches():
                print(f"{b['id']} | {b['source_label']} | {b['selected_count']}/{b['total_count']} selected | board={b['board_name'] or '-'}")
            return 0
        if not args.batch_id:
            print("--batch-id is required for optimize/export", file=sys.stderr)
            return 2
        if args.action == "optimize":
            res = optimize_batch_with_gemini(args.batch_id, angle_hint=args.angle)
            print(f"Optimized {res['optimized_count']} items (model={res.get('model')})")
            return 0
        if args.pins_per_day > 0:
            apply_drip_schedule(args.batch_id, start_date=args.start_date, pins_per_day=args.pins_per_day)
        exported = export_batch_csv(args.batch_id, board_name=args.board, chunk_size=args.chunk_size, record_history=True)
        out_dir = (args.out or Path.cwd()).resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        for fe in exported["files"]:
            target = out_dir / fe["filename"]
            target.write_bytes(("\ufeff" + fe["content"]).encode("utf-8"))
            print(f"Saved {target} ({fe['row_count']} rows)")
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
