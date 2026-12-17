"""Adobe Stock Studio Flask + Waitress web server and REST API."""
from __future__ import annotations

import argparse
import gc
import io
import platform
import shutil
import threading
import uuid
import webbrowser
import zipfile
from pathlib import Path

from flask import Flask, Response, jsonify, request, send_file, send_from_directory
from werkzeug.utils import secure_filename

from studio import APP_NAME, APP_VERSION, BASE_DIR, JOBS_DIR
from studio.config import (
    MODEL_SUGGESTIONS,
    add_key,
    add_keys_bulk,
    delete_key,
    find_inkscape,
    list_keys,
    load_settings,
    reorder_keys,
    resolve_ffmpeg,
    save_settings,
    update_key,
)
from studio.gemini_pool import get_pool_status, test_all_keys, test_key
from studio.jobs import JobManager, open_in_explorer
from studio.metadata import (
    CATEGORIES,
    VIDEO_EXTENSIONS,
    load_meta_rows,
    retry_single_meta,
    run_meta_batch,
    update_meta_row,
)
from studio.pinterest import (
    SUPPORTED_SOURCES as PINTEREST_SOURCES,
    apply_batch_contributor_links,
    apply_drip_schedule,
    bulk_select_items,
    clear_drip_schedule,
    clear_export_history as pin_clear_history,
    delete_batch as pin_delete_batch,
    export_batch_csv,
    export_batch_zip_bytes,
    get_batch as pin_get_batch,
    get_export_history as pin_get_history,
    import_batch as pin_import_batch,
    import_from_csv_text as pin_import_csv,
    list_batches as pin_list_batches,
    optimize_batch_with_gemini,
    update_batch as pin_update_batch,
    update_batch_item as pin_update_item,
)
from studio.prompts import (
    analyze_reference_style,
    delete_custom_style,
    delete_prompt_history,
    expand_winning_asset,
    export_prompts,
    export_prompts_zip_bytes,
    generate_prompts,
    list_all_styles,
    list_prompt_history,
    magic_idea,
    save_custom_style,
)
from studio.trends import check_niche, get_trends_history, research_trends
from studio.upscaler import (
    ADOBE_IMAGE_MAX_PIXELS,
    ADOBE_VIDEO_MAX_PIXELS,
    EXTENSIONS,
    VIDEO_EXTENSIONS as UP_VIDEO_EXT,
    preview_plan,
    probe_media_size,
    run_upscale_batch,
    scan_media_folder,
)
from studio.vector import IMG_EXTENSIONS, VECTOR_PRESETS, resolve_vector_opts, run_vector_batch
from studio.workflows import (
    continue_workflow_pipeline,
    create_workflow,
    delete_workflow,
    get_workflow,
    list_workflows,
    update_workflow,
)

WEB_DIR = BASE_DIR / "web"


def _is_allowed_local_origin(origin: str) -> bool:
    orig = str(origin or "").strip().lower()
    if not orig:
        return False
    return (
        orig.startswith("chrome-extension://")
        or orig.startswith("http://127.0.0.1:")
        or orig == "http://127.0.0.1"
        or orig.startswith("http://localhost:")
        or orig == "http://localhost"
    )


def create_app(*, jobs_dir: Path | None = None) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024 * 1024  # 2 GB max per individual upload request
    jm = JobManager(jobs_dir=jobs_dir or JOBS_DIR, max_workers=3)
    app.config["JOB_MANAGER"] = jm

    @app.before_request
    def _cors_preflight():
        if request.method == "OPTIONS" and request.path.startswith("/api/"):
            origin = request.headers.get("Origin", "")
            if not _is_allowed_local_origin(origin):
                return Response(status=403)
            return Response(status=204)
        return None

    @app.after_request
    def _cors_headers(response):
        origin = request.headers.get("Origin", "")
        if _is_allowed_local_origin(origin):
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Vary"] = "Origin"
        return response

    def _err(msg: str, status: int = 400):
        return jsonify({"error": str(msg)}), status

    def _meta_dir_for_job(job: dict) -> Path:
        return Path(job.get("meta_dir") or job.get("output_dir") or jm.job_dir(job["id"]) / "output").resolve()

    def _find_job_output_file(job: dict, filename: str) -> Path | None:
        for item in job.get("items") or []:
            if item.get("output_name") == filename or item.get("name") == filename:
                p = Path(item.get("output_path") or "")
                if p.is_file():
                    return p
        out_dir = Path(job.get("output_dir") or "")
        for cand in (
            out_dir / filename,
            out_dir / "eps" / filename,
            Path(job.get("input_dir") or "") / filename,
            jm.job_dir(job["id"]) / "input" / filename,
        ):
            if cand.is_file():
                return cand
        return None

    def _trigger_job_meta(job_id: str, media_items: list[tuple[str, Path]], out_dir: Path, *, hint: str = "", model: str | None = None) -> None:
        if not media_items:
            return
        jm.update_job(job_id, meta_status="running", meta_error="", meta_dir=str(out_dir), stage=f"Generating metadata (0/{len(media_items)})")
        res = run_meta_batch(
            media_items,
            out_dir,
            model=model,
            hint=hint,
            log=lambda msg: jm.append_log(job_id, f"[meta] {msg}"),
            progress_callback=lambda done, total, *_args: jm.update_job(job_id, stage=f"Generating metadata ({done}/{total})"),
        )
        failed = res.get("failed") or []
        jm.update_job(
            job_id,
            meta_status="done" if not failed else f"partial ({len(failed)} failed)",
            meta_error=failed[0][1] if failed else "",
            meta_dir=str(out_dir),
            metadata_csv=(out_dir / "metadata.csv").is_file(),
            checklist_csv=(out_dir / "upload-checklist.csv").is_file(),
        )
        (jm.job_dir(job_id) / "batch.zip").unlink(missing_ok=True)

    # ------------------------------------------------------------------ Static

    @app.get("/")
    def index():
        return send_from_directory(WEB_DIR, "index.html")

    @app.get("/<path:filename>")
    def static_files(filename: str):
        if filename.startswith("api/"):
            return _err("Not found", 404)
        return send_from_directory(WEB_DIR, filename)

    # --------------------------------------------------------- Health & System

    @app.get("/api/health")
    def health():
        settings = load_settings()
        pool = get_pool_status()
        enabled_keys = [k for k in pool if k["enabled"]]
        healthy_keys = [k for k in enabled_keys if k["health"] != "invalid"]
        return jsonify({
            "app": APP_NAME,
            "version": APP_VERSION,
            "python_version": platform.python_version(),
            "ffmpeg": bool(resolve_ffmpeg(settings.get("ffmpeg_path"))),
            "inkscape": bool(find_inkscape(settings.get("inkscape_path"))),
            "default_model": settings.get("default_model", MODEL_SUGGESTIONS[0]),
            "fallback_model": settings.get("fallback_model", "gemini-3.5-flash"),
            "model_suggestions": MODEL_SUGGESTIONS,
            "keys_total": len(pool),
            "keys_enabled": len(enabled_keys),
            "keys_healthy": len(healthy_keys),
            "gemini_key_configured": len(enabled_keys) > 0,
            "adobe_video_max_mp": round(ADOBE_VIDEO_MAX_PIXELS / 1_000_000, 2),
            "adobe_image_max_mp": round(ADOBE_IMAGE_MAX_PIXELS / 1_000_000, 1),
            "categories": CATEGORIES,
            "extension_dir": str(BASE_DIR / "extension"),
            "pinterest_batches": len(pin_list_batches()),
            "pinterest_sources": PINTEREST_SOURCES,
        })

    @app.post("/api/fs/scan")
    def fs_scan():
        data = request.get_json(silent=True) or {}
        path_str = str(data.get("path") or "").strip()
        if not path_str:
            return _err("Folder path is required.")
        kinds = tuple(data.get("kinds") or ("image", "video", "vector"))
        try:
            items = scan_media_folder(path_str, kinds=kinds)
            return jsonify({"path": str(Path(path_str).expanduser().resolve()), "items": items, "count": len(items)})
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/fs/open")
    def fs_open():
        data = request.get_json(silent=True) or {}
        path_str = str(data.get("path") or "").strip()
        if not path_str:
            return _err("Path is required.")
        try:
            opened = open_in_explorer(path_str)
            return jsonify({"ok": True, "opened": opened})
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    # ---------------------------------------------------- Settings & Key Pool

    @app.get("/api/settings")
    def get_settings():
        return jsonify({"settings": load_settings(), "model_suggestions": MODEL_SUGGESTIONS})

    @app.put("/api/settings")
    def put_settings():
        data = request.get_json(silent=True) or {}
        return jsonify({"settings": save_settings(data)})

    @app.get("/api/keys")
    def api_list_keys():
        return jsonify({"keys": get_pool_status(), "strategy": load_settings().get("key_strategy", "priority")})

    @app.post("/api/keys")
    def api_add_key():
        data = request.get_json(silent=True) or {}
        try:
            created = add_key(str(data.get("label") or ""), str(data.get("key") or ""), enabled=bool(data.get("enabled", True)))
            return jsonify({"key": created, "keys": get_pool_status()}), 201
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/keys/bulk")
    def api_add_keys_bulk():
        data = request.get_json(silent=True) or {}
        payload = data.get("keys") if "keys" in data else data.get("text", "")
        try:
            res = add_keys_bulk(payload, enabled=bool(data.get("enabled", True)))
            status_code = 201 if res["added_count"] > 0 else 200
            return jsonify({**res, "keys": get_pool_status()}), status_code
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.put("/api/keys/<key_id>")
    def api_update_key(key_id: str):
        data = request.get_json(silent=True) or {}
        try:
            updated = update_key(
                key_id,
                label=data.get("label"),
                raw_key=data.get("key"),
                enabled=data.get("enabled"),
                priority=data.get("priority"),
            )
            return jsonify({"key": updated, "keys": get_pool_status()})
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.delete("/api/keys/<key_id>")
    def api_delete_key(key_id: str):
        ok = delete_key(key_id)
        if not ok:
            return _err("Key not found.", 404)
        return jsonify({"ok": True, "keys": get_pool_status()})

    @app.post("/api/keys/reorder")
    def api_reorder_keys():
        data = request.get_json(silent=True) or {}
        ordered = data.get("ids") or []
        if not isinstance(ordered, list):
            return _err("'ids' list is required.")
        reorder_keys([str(x) for x in ordered])
        return jsonify({"keys": get_pool_status()})

    @app.post("/api/keys/test")
    def api_test_keys():
        data = request.get_json(silent=True) or {}
        kid = data.get("id")
        model = data.get("model") or None
        if kid:
            res = [test_key(str(kid), model=model)]
        else:
            res = test_all_keys(model=model)
        return jsonify({"results": res, "keys": get_pool_status()})

    # ------------------------------------------------------------ Global Jobs

    @app.get("/api/jobs")
    def api_jobs_list():
        jtype = request.args.get("type") or None
        limit = int(request.args.get("limit") or 50)
        return jsonify({"jobs": jm.list_jobs(limit=limit, job_type=jtype)})

    @app.get("/api/jobs/<job_id>")
    def api_job_detail(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        return jsonify(job)

    @app.delete("/api/jobs/<job_id>")
    def api_job_delete(job_id: str):
        try:
            ok = jm.delete_job(job_id)
            if not ok:
                return _err("Job not found.", 404)
            return jsonify({"ok": True})
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.get("/api/jobs/<job_id>/file/<path:rel>")
    def api_job_file(job_id: str, rel: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        out_dir = Path(job["output_dir"]).resolve()
        candidate = (out_dir / rel).resolve()
        if out_dir not in candidate.parents and candidate != out_dir:
            return _err("Forbidden path", 403)
        if not candidate.is_file():
            return _err("File not found.", 404)
        as_dl = request.args.get("download") == "1"
        return send_file(candidate, as_attachment=as_dl, download_name=candidate.name)

    @app.get("/api/jobs/<job_id>/metadata.csv")
    def api_job_meta_csv(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        csv_path = _meta_dir_for_job(job) / "metadata.csv"
        if not csv_path.is_file():
            return _err("metadata.csv is not ready yet.", 404)
        return send_file(csv_path, as_attachment=True, download_name="metadata.csv", mimetype="text/csv")

    @app.get("/api/jobs/<job_id>/checklist.csv")
    def api_job_checklist_csv(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        csv_path = _meta_dir_for_job(job) / "upload-checklist.csv"
        if not csv_path.is_file():
            return _err("upload-checklist.csv is not ready yet.", 404)
        return send_file(csv_path, as_attachment=True, download_name="upload-checklist.csv", mimetype="text/csv")

    @app.get("/api/jobs/<job_id>/zip")
    def api_job_zip(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        out_dir = Path(job["output_dir"]).resolve()
        jdir = jm.job_dir(job_id)
        zip_path = jdir / "batch.zip"
        if not zip_path.is_file():
            with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                if out_dir.is_dir():
                    for p in sorted(out_dir.rglob("*")):
                        if not p.is_file():
                            continue
                        if p.name in ("metadata_cache.json",) or p.parent.name in ("source_thumbs", "web_thumbs"):
                            continue
                        zf.write(p, p.relative_to(out_dir))
                meta_dir = _meta_dir_for_job(job)
                if meta_dir != out_dir:
                    for extra in ("metadata.csv", "upload-checklist.csv"):
                        ep = meta_dir / extra
                        if ep.is_file():
                            zf.write(ep, extra)
        return send_file(zip_path, as_attachment=True, download_name=f"studio_{job_id}.zip")

    # ------------------------------------------------------------------ Trends

    @app.post("/api/trends/research")
    def api_trends_research():
        data = request.get_json(silent=True) or {}
        try:
            res = research_trends(
                asset_type=str(data.get("asset_type") or "all"),
                horizon=str(data.get("horizon") or "seasonal"),
                seed=str(data.get("seed") or ""),
                manual_keywords=str(data.get("manual_keywords") or ""),
                count=int(data.get("count") or 8),
                model=data.get("model") or None,
            )
            return jsonify(res)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/trends/check")
    def api_trends_check():
        data = request.get_json(silent=True) or {}
        try:
            res = check_niche(
                str(data.get("query") or ""),
                asset_type=str(data.get("asset_type") or "all"),
                model=data.get("model") or None,
            )
            return jsonify(res)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.get("/api/trends/history")
    def api_trends_history():
        return jsonify({"history": get_trends_history()})

    # ----------------------------------------------------------------- Prompts

    @app.get("/api/prompts/presets")
    @app.get("/api/prompts/styles")
    def api_prompt_styles():
        return jsonify({"styles": list_all_styles()})

    @app.post("/api/prompts/styles")
    def api_add_prompt_style():
        data = request.get_json(silent=True) or {}
        try:
            entry = save_custom_style(
                name=str(data.get("name") or ""),
                description=str(data.get("description") or ""),
                asset_type=str(data.get("type") or "image"),
                colors=data.get("colors"),
            )
            return jsonify({"style": entry, "styles": list_all_styles()}), 201
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.delete("/api/prompts/styles/<style_id>")
    def api_del_prompt_style(style_id: str):
        if not delete_custom_style(style_id):
            return _err("Custom style not found.", 404)
        return jsonify({"ok": True, "styles": list_all_styles()})

    @app.post("/api/prompts/magic")
    def api_prompt_magic():
        data = request.get_json(silent=True) or {}
        try:
            theme = magic_idea(asset_type=str(data.get("type") or "video"), model=data.get("model") or None)
            return jsonify({"theme": theme})
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/prompts/analyze-style")
    def api_prompt_analyze_style():
        files = request.files.getlist("files")
        if not files:
            return _err("Upload 1 to 4 reference images or a short video clip.")
        payload = [(f.filename or "ref.jpg", f.read()) for f in files[:4]]
        asset_type = request.form.get("type") or "image"
        want_subjects = (request.form.get("want_subjects", "1") == "1")
        model = request.form.get("model") or None
        try:
            res = analyze_reference_style(payload, asset_type=asset_type, want_subjects=want_subjects, model=model)
            return jsonify(res)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/prompts/generate")
    def api_prompt_generate():
        data = request.get_json(silent=True) or {}
        try:
            batch = generate_prompts(
                theme=str(data.get("theme") or ""),
                count=int(data.get("count") or 10),
                asset_type=str(data.get("type") or "video"),
                style_id=str(data.get("style_id") or ""),
                style_template=str(data.get("style_template") or ""),
                suffix=data.get("suffix"),
                structured=bool(data.get("structured", False)),
                extra_context=str(data.get("extra_context") or ""),
                model=data.get("model") or None,
            )
            return jsonify(batch)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/prompts/expand-winner")
    def api_prompt_expand_winner():
        if request.content_type and "multipart/form-data" in request.content_type:
            f = request.files.get("file")
            ref = (f.filename or "winner.jpg", f.read()) if (f and f.filename) else None
            src = request.form
            suffix_val = src.get("suffix") if "suffix" in src else None
            structured_val = str(src.get("structured", "")).lower() in ("1", "true", "yes")
        else:
            src = request.get_json(silent=True) or {}
            ref = None
            suffix_val = src.get("suffix")
            structured_val = bool(src.get("structured", False))
        try:
            batch = expand_winning_asset(
                winning_title=str(src.get("winning_title") or ""),
                winning_keywords=str(src.get("winning_keywords") or ""),
                winning_notes=str(src.get("winning_notes") or ""),
                expansion_strategy=str(src.get("expansion_strategy") or "adjacent_series"),
                count=int(src.get("count") or 12),
                asset_type=str(src.get("type") or "image"),
                style_id=str(src.get("style_id") or ""),
                style_template=str(src.get("style_template") or ""),
                suffix=suffix_val,
                structured=structured_val,
                model=src.get("model") or None,
                reference_file=ref,
            )
            return jsonify(batch)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.get("/api/prompts/history")
    def api_prompt_history():
        return jsonify({"history": list_prompt_history()})

    @app.delete("/api/prompts/history/<batch_id>")
    def api_del_prompt_history(batch_id: str):
        if not delete_prompt_history(batch_id):
            return _err("Batch not found.", 404)
        return jsonify({"ok": True})

    @app.post("/api/prompts/export")
    def api_prompt_export():
        data = request.get_json(silent=True) or {}
        items = data.get("items") or []
        fmt = str(data.get("format") or "json_clean")
        merge_n = int(data.get("merge_n") or 0)
        return jsonify(export_prompts(items, fmt=fmt, merge_n=merge_n))

    @app.post("/api/prompts/export-zip")
    def api_prompt_export_zip():
        data = request.get_json(silent=True) or {}
        items = data.get("items") or []
        fmt = str(data.get("format") or "json_clean")
        merge_n = int(data.get("merge_n") or 10)
        raw = export_prompts_zip_bytes(items, fmt=fmt, merge_n=merge_n)
        return Response(
            raw,
            mimetype="application/zip",
            headers={"Content-Disposition": "attachment; filename=flow_prompts_chunks.zip"},
        )

    # ---------------------------------------------------------------- Upscaler

    @app.post("/api/upscale/preview")
    def api_upscale_preview():
        data = request.get_json(silent=True) or {}
        items = data.get("items") or []
        scale = data.get("scale")
        target_res = data.get("target_res") or None
        adobe_stock = bool(data.get("adobe_stock", True))
        max_mp = data.get("max_mp")
        if max_mp not in (None, ""):
            max_mp = float(max_mp)
        else:
            max_mp = None
        plan = preview_plan(
            items,
            scale=float(scale or 2.0) if not target_res else None,
            target_res=target_res,
            adobe_stock=adobe_stock,
            max_mp=max_mp,
        )
        return jsonify({"items": plan})

    def _upscale_target_name(filename: str, params: dict) -> tuple[str, bool]:
        p = Path(filename)
        ext = p.suffix.lower()
        is_vid = ext in UP_VIDEO_EXT
        scale = float(params.get("scale") or 2.0)
        target_res = params.get("target_res") or None
        tag = target_res or f"{format(scale, '.12g')}x"
        if params.get("remove_background") and not is_vid:
            tag = "nobg" if (target_res is None and scale == 1.0) else f"{tag}_nobg"
        img_fmt = str(params.get("format") or "").strip().lower()
        out_ext = ext if is_vid else (f".{img_fmt}" if img_fmt else ".png")
        return f"{p.stem}_{tag}{out_ext}", is_vid

    @app.post("/api/upscale/init")
    def api_upscale_init():
        data = request.get_json(silent=True) or {}
        params = data.get("params") or {}
        title = str(data.get("title") or "Upscale Batch").strip()
        job = jm.create_job("upscale", title, params, input_mode="upload", status="preparing")
        return jsonify(job), 201

    @app.post("/api/upscale/<job_id>/add")
    def api_upscale_add(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        f = request.files.get("file")
        if not f or not f.filename:
            return _err("Missing file upload.")
        orig_name = Path(f.filename).name
        safe = secure_filename(orig_name) or f"file_{uuid.uuid4().hex[:6]}.bin"
        in_dir = jm.job_dir(job_id) / "input"
        dst = in_dir / safe
        if dst.exists():
            dst = in_dir / f"{dst.stem}_{uuid.uuid4().hex[:4]}{dst.suffix}"
        f.save(dst)
        gc.collect()
        if dst.suffix.lower() not in (EXTENSIONS | UP_VIDEO_EXT):
            dst.unlink(missing_ok=True)
            return _err(f"Unsupported file type: {orig_name}")
        entry = {"name": orig_name, "path": str(dst)}
        jm.add_staged_input(job_id, entry)
        return jsonify({"ok": True, "name": orig_name})

    @app.post("/api/upscale/<job_id>/skip")
    def api_upscale_skip(job_id: str):
        data = request.get_json(silent=True) or {}
        name = str(data.get("name") or "unknown")
        reason = str(data.get("reason") or "Skipped during upload")
        jm.upsert_item(job_id, {"name": name, "status": "skipped", "error": reason})
        jm.append_log(job_id, f"SKIPPED {name}: {reason}")
        return jsonify({"ok": True})

    @app.post("/api/upscale/<job_id>/start")
    def api_upscale_start(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        params = dict(job.get("params") or {})
        out_dir = Path(job["output_dir"])
        staged = job.get("staged_inputs") or []
        if not staged:
            return _err("No uploaded files staged for processing.")
        sources: list[tuple[str, Path, Path]] = []
        for entry in staged:
            src = Path(entry["path"])
            out_name, _ = _upscale_target_name(entry["name"], params)
            sources.append((entry["name"], src, out_dir / out_name))

        def _worker(jid: str) -> None:
            succeeded = run_upscale_batch(sources, job_manager=jm, job_id=jid, params=params)
            if params.get("meta") and succeeded:
                _trigger_job_meta(
                    jid, succeeded, out_dir,
                    hint=str(params.get("meta_hint") or ""),
                    model=params.get("gemini_model") or None,
                )

        return jsonify(jm.submit_job(job_id, _worker))

    @app.post("/api/upscale/folder")
    def api_upscale_folder():
        data = request.get_json(silent=True) or {}
        in_dir_str = str(data.get("input_dir") or "").strip()
        if not in_dir_str:
            return _err("input_dir is required.")
        in_dir = Path(in_dir_str).expanduser().resolve()
        if not in_dir.is_dir():
            return _err(f"Input directory not found: {in_dir}")
        out_dir_str = str(data.get("output_dir") or "").strip()
        out_dir = Path(out_dir_str).expanduser().resolve() if out_dir_str else (in_dir / "upscaled")
        params = data.get("params") or {}
        selected_names = set(data.get("files") or [])

        supported = EXTENSIONS | UP_VIDEO_EXT
        files = sorted(p for p in in_dir.iterdir() if p.is_file() and p.suffix.lower() in supported)
        if selected_names:
            files = [p for p in files if p.name in selected_names]
        if not files:
            return _err("No matching images or videos found in directory.")

        job = jm.create_job(
            "upscale",
            f"Upscale Folder ({in_dir.name})",
            params,
            input_mode="folder",
            input_dir=str(in_dir),
            output_dir=str(out_dir),
            status="queued",
        )
        sources = []
        for f in files:
            out_name, _ = _upscale_target_name(f.name, params)
            sources.append((f.name, f, out_dir / out_name))

        def _worker(jid: str) -> None:
            succeeded = run_upscale_batch(sources, job_manager=jm, job_id=jid, params=params)
            if params.get("meta") and succeeded:
                _trigger_job_meta(
                    jid, succeeded, out_dir,
                    hint=str(params.get("meta_hint") or ""),
                    model=params.get("gemini_model") or None,
                )

        return jsonify(jm.submit_job(job["id"], _worker)), 201

    # ------------------------------------------------------- Vector (Trace2EPS)

    @app.get("/api/vector/presets")
    def api_vector_presets():
        return jsonify({"presets": VECTOR_PRESETS})

    @app.post("/api/vector/init")
    def api_vector_init():
        data = request.get_json(silent=True) or {}
        opts = resolve_vector_opts(data.get("opts"), preset_id=str(data.get("preset_id") or "adobe_flat"))
        opts["preset_id"] = str(data.get("preset_id") or "adobe_flat")
        opts["meta"] = bool(data.get("meta", False))
        opts["meta_hint"] = str(data.get("meta_hint") or "")
        opts["gemini_model"] = data.get("gemini_model") or ""
        job = jm.create_job("vector", str(data.get("title") or "Vector Trace Batch"), opts, input_mode="upload", status="preparing")
        return jsonify(job), 201

    @app.post("/api/vector/<job_id>/add")
    def api_vector_add(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        f = request.files.get("file")
        if not f or not f.filename:
            return _err("Missing file upload.")
        orig_name = Path(f.filename).name
        safe = secure_filename(orig_name) or f"img_{uuid.uuid4().hex[:6]}.png"
        in_dir = jm.job_dir(job_id) / "input"
        dst = in_dir / safe
        if dst.exists():
            dst = in_dir / f"{dst.stem}_{uuid.uuid4().hex[:4]}{dst.suffix}"
        f.save(dst)
        gc.collect()
        if dst.suffix.lower() not in IMG_EXTENSIONS:
            dst.unlink(missing_ok=True)
            return _err(f"Unsupported image for vector tracing: {orig_name}")
        jm.add_staged_input(job_id, {"name": orig_name, "path": str(dst)})
        return jsonify({"ok": True, "name": orig_name})

    @app.post("/api/vector/<job_id>/start")
    def api_vector_start(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        opts = dict(job.get("params") or {})
        out_dir = Path(job["output_dir"])
        staged = job.get("staged_inputs") or []
        if not staged:
            return _err("No uploaded images staged for tracing.")
        items = [(entry["name"], Path(entry["path"])) for entry in staged]

        def _worker(jid: str) -> None:
            succeeded = run_vector_batch(items, out_dir, job_manager=jm, job_id=jid, opts=opts)
            if opts.get("meta") and succeeded:
                _trigger_job_meta(
                    jid, succeeded, out_dir,
                    hint=str(opts.get("meta_hint") or ""),
                    model=opts.get("gemini_model") or None,
                )

        return jsonify(jm.submit_job(job_id, _worker))

    @app.post("/api/vector/folder")
    def api_vector_folder():
        data = request.get_json(silent=True) or {}
        in_dir_str = str(data.get("input_dir") or "").strip()
        if not in_dir_str:
            return _err("input_dir is required.")
        in_dir = Path(in_dir_str).expanduser().resolve()
        if not in_dir.is_dir():
            return _err(f"Input directory not found: {in_dir}")
        out_dir_str = str(data.get("output_dir") or "").strip()
        out_dir = Path(out_dir_str).expanduser().resolve() if out_dir_str else (in_dir / "eps_output")
        opts = resolve_vector_opts(data.get("opts"), preset_id=str(data.get("preset_id") or "adobe_flat"))
        opts["preset_id"] = str(data.get("preset_id") or "adobe_flat")
        opts["meta"] = bool(data.get("meta", False))
        opts["meta_hint"] = str(data.get("meta_hint") or "")
        opts["gemini_model"] = data.get("gemini_model") or ""

        selected = set(data.get("files") or [])
        files = sorted(p for p in in_dir.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTENSIONS)
        if selected:
            files = [p for p in files if p.name in selected]
        if not files:
            return _err("No PNG/JPG/WebP/BMP images found in directory.")

        job = jm.create_job(
            "vector",
            f"Vector Trace ({in_dir.name})",
            opts,
            input_mode="folder",
            input_dir=str(in_dir),
            output_dir=str(out_dir),
            status="queued",
        )
        pairs = [(p.name, p) for p in files]

        def _worker(jid: str) -> None:
            succeeded = run_vector_batch(pairs, out_dir, job_manager=jm, job_id=jid, opts=opts)
            if opts.get("meta") and succeeded:
                _trigger_job_meta(
                    jid, succeeded, out_dir,
                    hint=str(opts.get("meta_hint") or ""),
                    model=opts.get("gemini_model") or None,
                )

        return jsonify(jm.submit_job(job["id"], _worker)), 201

    @app.get("/api/vector/<job_id>/preview/<stem>")
    def api_vector_preview(job_id: str, stem: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        kind = request.args.get("kind") or "jpg"
        out_dir = Path(job["output_dir"]).resolve()
        safe_stem = Path(stem).name
        if kind == "orig":
            target = (out_dir / "source_thumbs" / f"{safe_stem}.jpg").resolve()
        elif kind == "svg":
            target = (out_dir / "svg" / f"{safe_stem}.svg").resolve()
        else:
            web_thumb = (out_dir / "web_thumbs" / f"{safe_stem}.jpg").resolve()
            if out_dir in web_thumb.parents and web_thumb.is_file():
                target = web_thumb
            else:
                target = (out_dir / "jpg" / f"{safe_stem}.jpg").resolve()
        if out_dir not in target.parents or not target.is_file():
            return _err("Preview file not found.", 404)
        return send_file(target)

    # ---------------------------------------------------------------- Metadata

    @app.post("/api/metadata/init")
    def api_meta_init():
        data = request.get_json(silent=True) or {}
        params = {"hint": str(data.get("hint") or ""), "model": str(data.get("model") or "")}
        job = jm.create_job("metadata", str(data.get("title") or "Metadata Batch"), params, input_mode="upload", status="preparing")
        return jsonify(job), 201

    @app.post("/api/metadata/<job_id>/add")
    def api_meta_add(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        f = request.files.get("file")
        if not f or not f.filename:
            return _err("Missing file upload.")
        orig_name = Path(f.filename).name
        safe = secure_filename(orig_name) or f"asset_{uuid.uuid4().hex[:6]}.bin"
        in_dir = jm.job_dir(job_id) / "input"
        dst = in_dir / safe
        if dst.exists():
            dst = in_dir / f"{dst.stem}_{uuid.uuid4().hex[:4]}{dst.suffix}"
        f.save(dst)
        gc.collect()
        jm.add_staged_input(job_id, {"name": orig_name, "path": str(dst)})
        return jsonify({"ok": True, "name": orig_name})

    @app.post("/api/metadata/<job_id>/start")
    def api_meta_start(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        staged = job.get("staged_inputs") or []
        if not staged:
            return _err("No uploaded media staged for metadata.")
        params = job.get("params") or {}
        out_dir = Path(job["output_dir"])
        pairs = [(e["name"], Path(e["path"])) for e in staged]

        def _worker(jid: str) -> None:
            jm.update_job(jid, progress_total=len(pairs), progress_done=0, meta_status="running", meta_dir=str(out_dir))
            res = run_meta_batch(
                pairs,
                out_dir,
                model=params.get("model") or None,
                hint=params.get("hint") or "",
                log=lambda msg: jm.append_log(jid, msg),
                progress_callback=lambda done, total, fname, ok, err: (
                    jm.upsert_item(jid, {"name": fname, "status": "ok" if ok else "error", "error": err}),
                    jm.update_job(jid, progress_done=done, progress_total=total, stage=f"Metadata {done}/{total}"),
                ),
            )
            failed = res.get("failed") or []
            jm.update_job(
                jid,
                meta_status="done" if not failed else f"partial ({len(failed)} failed)",
                meta_error=failed[0][1] if failed else "",
                metadata_csv=(out_dir / "metadata.csv").is_file(),
                checklist_csv=(out_dir / "upload-checklist.csv").is_file(),
            )

        return jsonify(jm.submit_job(job_id, _worker))

    @app.post("/api/metadata/folder")
    def api_meta_folder():
        data = request.get_json(silent=True) or {}
        in_dir_str = str(data.get("input_dir") or "").strip()
        if not in_dir_str:
            return _err("input_dir is required.")
        in_dir = Path(in_dir_str).expanduser().resolve()
        if not in_dir.is_dir():
            return _err(f"Input directory not found: {in_dir}")
        scanned = scan_media_folder(in_dir, kinds=("image", "video", "vector"))
        selected = set(data.get("files") or [])
        if selected:
            scanned = [s for s in scanned if s["name"] in selected]
        if not scanned:
            return _err("No supported assets found in folder.")
        out_dir_str = str(data.get("output_dir") or "").strip()
        out_dir = Path(out_dir_str).expanduser().resolve() if out_dir_str else in_dir
        hint = str(data.get("hint") or "")
        model = str(data.get("model") or "")
        job = jm.create_job(
            "metadata",
            f"Metadata ({in_dir.name})",
            {"hint": hint, "model": model},
            input_mode="folder",
            input_dir=str(in_dir),
            output_dir=str(out_dir),
            status="queued",
        )
        pairs = [(s["name"], Path(s["path"])) for s in scanned]

        def _worker(jid: str) -> None:
            jm.update_job(jid, progress_total=len(pairs), progress_done=0, meta_status="running", meta_dir=str(out_dir))
            res = run_meta_batch(
                pairs,
                out_dir,
                model=model or None,
                hint=hint,
                log=lambda msg: jm.append_log(jid, msg),
                progress_callback=lambda done, total, fname, ok, err: (
                    jm.upsert_item(jid, {"name": fname, "status": "ok" if ok else "error", "error": err}),
                    jm.update_job(jid, progress_done=done, progress_total=total, stage=f"Metadata {done}/{total}"),
                ),
            )
            failed = res.get("failed") or []
            jm.update_job(
                jid,
                meta_status="done" if not failed else f"partial ({len(failed)} failed)",
                meta_error=failed[0][1] if failed else "",
                metadata_csv=(out_dir / "metadata.csv").is_file(),
                checklist_csv=(out_dir / "upload-checklist.csv").is_file(),
            )

        return jsonify(jm.submit_job(job["id"], _worker)), 201

    @app.post("/api/metadata/from-job/<src_job_id>")
    def api_meta_from_job(src_job_id: str):
        src_job = jm.get_job(src_job_id)
        if not src_job:
            return _err("Source job not found.", 404)
        if src_job.get("status") in ("running", "queued"):
            return _err("Source job is still running. Wait for it to finish first.", 409)
        data = request.get_json(silent=True) or {}
        hint = str(data.get("hint") or src_job.get("params", {}).get("meta_hint") or "")
        model = data.get("model") or src_job.get("params", {}).get("gemini_model") or None
        out_dir = _meta_dir_for_job(src_job)
        pairs: list[tuple[str, Path]] = []
        for item in src_job.get("items") or []:
            if item.get("status") == "ok" and item.get("output_path"):
                op = Path(item["output_path"])
                if op.is_file():
                    pairs.append((op.name, op))
        if not pairs:
            return _err("No completed output files available in that job.")

        def _worker(jid: str) -> None:
            _trigger_job_meta(jid, pairs, out_dir, hint=hint, model=model)

        jm.submit_job(src_job_id, _worker)
        return jsonify({"ok": True, "job": jm.get_job(src_job_id)})

    @app.get("/api/metadata/<job_id>/rows")
    def api_meta_rows(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        meta_dir = _meta_dir_for_job(job)
        rows = load_meta_rows(meta_dir)
        return jsonify({"job_id": job_id, "meta_dir": str(meta_dir), "rows": rows, "job": job})

    @app.put("/api/metadata/<job_id>/rows/<path:filename>")
    def api_meta_update_row(job_id: str, filename: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        data = request.get_json(silent=True) or {}
        meta_dir = _meta_dir_for_job(job)
        try:
            updated = update_meta_row(
                meta_dir,
                filename,
                title=data.get("title"),
                keywords=data.get("keywords"),
                category=data.get("category"),
            )
            (jm.job_dir(job_id) / "batch.zip").unlink(missing_ok=True)
            return jsonify({"row": updated, "rows": load_meta_rows(meta_dir)})
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/metadata/<job_id>/retry-one")
    def api_meta_retry_one(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        data = request.get_json(silent=True) or {}
        filename = str(data.get("filename") or "").strip()
        if not filename:
            return _err("filename is required.")
        meta_dir = _meta_dir_for_job(job)
        media_path = _find_job_output_file(job, filename)
        if not media_path:
            # Check source_path in cache
            rows = load_meta_rows(meta_dir)
            match = next((r for r in rows if r.get("filename") == filename and r.get("source_path")), None)
            if match and Path(match["source_path"]).is_file():
                media_path = Path(match["source_path"])
        if not media_path:
            return _err(f"Original file for '{filename}' could not be located on disk.", 404)
        hint = str(data.get("hint") or job.get("params", {}).get("hint") or job.get("params", {}).get("meta_hint") or "")
        model = data.get("model") or job.get("params", {}).get("model") or job.get("params", {}).get("gemini_model") or None
        try:
            row = retry_single_meta(meta_dir, filename, media_path, hint=hint, model=model)
            (jm.job_dir(job_id) / "batch.zip").unlink(missing_ok=True)
            return jsonify({"row": row, "rows": load_meta_rows(meta_dir)})
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/metadata/<job_id>/retry-failed")
    def api_meta_retry_failed(job_id: str):
        job = jm.get_job(job_id)
        if not job:
            return _err("Job not found.", 404)
        if job.get("status") in ("running", "queued"):
            return _err("Job is currently running. Wait for it to finish before retrying.", 409)
        data = request.get_json(silent=True) or {}
        hint = str(data.get("hint") or job.get("params", {}).get("hint") or job.get("params", {}).get("meta_hint") or "")
        model = data.get("model") or job.get("params", {}).get("model") or job.get("params", {}).get("gemini_model") or None
        meta_dir = _meta_dir_for_job(job)
        pairs: list[tuple[str, Path]] = []
        if job.get("items"):
            for item in job["items"]:
                if job.get("type") == "metadata" or item.get("status") == "ok":
                    fn = item.get("output_name") or item.get("name")
                    p = _find_job_output_file(job, fn)
                    if p:
                        pairs.append((fn, p))
        if not pairs:
            for e in job.get("staged_inputs") or []:
                p = Path(e["path"])
                if p.is_file():
                    pairs.append((e["name"], p))
        if not pairs:
            return _err("No source files available to retry metadata.")

        def _worker(jid: str) -> None:
            _trigger_job_meta(jid, pairs, meta_dir, hint=hint, model=model)

        return jsonify(jm.submit_job(job_id, _worker))

    # --------------------------------------------------------------- Workflows

    @app.get("/api/workflows")
    def api_workflows_list():
        return jsonify({"workflows": list_workflows()})

    @app.post("/api/workflows")
    def api_workflows_create():
        data = request.get_json(silent=True) or {}
        try:
            wf = create_workflow(
                name=str(data.get("name") or ""),
                asset_type=str(data.get("asset_type") or "video"),
                start_stage=str(data.get("start_stage") or "trends"),
                initial_data=data.get("initial_data") or {},
            )
            return jsonify({"workflow": wf}), 201
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.get("/api/workflows/<wf_id>")
    def api_workflow_get(wf_id: str):
        wf = get_workflow(wf_id)
        if not wf:
            return _err("Workflow not found.", 404)
        return jsonify({"workflow": wf})

    @app.put("/api/workflows/<wf_id>")
    def api_workflow_put(wf_id: str):
        data = request.get_json(silent=True) or {}
        try:
            return jsonify({"workflow": update_workflow(wf_id, data)})
        except KeyError as exc:
            return _err(str(exc), 404)

    @app.delete("/api/workflows/<wf_id>")
    def api_workflow_del(wf_id: str):
        if not delete_workflow(wf_id):
            return _err("Workflow not found.", 404)
        return jsonify({"ok": True})

    @app.post("/api/workflows/<wf_id>/continue")
    def api_workflow_continue(wf_id: str):
        data = request.get_json(silent=True) or {}
        try:
            res = continue_workflow_pipeline(
                wf_id,
                jm,
                intake_folder=data.get("intake_folder"),
                output_folder=data.get("output_folder"),
                skip_process=bool(data.get("skip_process", False)),
                process_opts=data.get("process_opts"),
                meta_opts=data.get("meta_opts"),
            )
            return jsonify(res)
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    # --------------------------------------------------------------- Pinterest

    @app.get("/api/pinterest/batches")
    def api_pin_batches():
        return jsonify({"batches": pin_list_batches(), "sources": PINTEREST_SOURCES})

    @app.post("/api/pinterest/import")
    def api_pin_import():
        data = request.get_json(silent=True) or {}
        try:
            batch = pin_import_batch(
                data.get("assets") or [],
                source=str(data.get("source") or ""),
                page_url=str(data.get("page_url") or ""),
                board_name=str(data.get("board_name") or ""),
                name=str(data.get("name") or ""),
                adobe_contributor_id=str(data.get("adobe_contributor_id") or ""),
                adobe_contributor_username=str(data.get("adobe_contributor_username") or ""),
                workflow_id=str(data.get("workflow_id") or ""),
            )
            return jsonify({"batch": batch}), 201
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/import-csv")
    def api_pin_import_csv():
        data = request.get_json(silent=True) or {}
        try:
            batch = pin_import_csv(
                str(data.get("csv_text") or ""),
                name=str(data.get("name") or ""),
                board_name=str(data.get("board_name") or ""),
            )
            return jsonify({"batch": batch}), 201
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.get("/api/pinterest/batches/<batch_id>")
    def api_pin_get_batch(batch_id: str):
        batch = pin_get_batch(batch_id)
        if not batch:
            return _err("Pinterest batch not found.", 404)
        return jsonify({"batch": batch})

    @app.put("/api/pinterest/batches/<batch_id>")
    def api_pin_update_batch(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            return jsonify({"batch": pin_update_batch(batch_id, data)})
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.delete("/api/pinterest/batches/<batch_id>")
    def api_pin_delete_batch(batch_id: str):
        if not pin_delete_batch(batch_id):
            return _err("Pinterest batch not found.", 404)
        return jsonify({"ok": True})

    @app.put("/api/pinterest/batches/<batch_id>/items/<item_id>")
    def api_pin_update_item(batch_id: str, item_id: str):
        data = request.get_json(silent=True) or {}
        try:
            return jsonify({"batch": pin_update_item(batch_id, item_id, data)})
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/batches/<batch_id>/select")
    def api_pin_select(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            batch = bulk_select_items(
                batch_id,
                action=str(data.get("action") or "ready"),
                board_name=str(data.get("board_name") or ""),
            )
            return jsonify({"batch": batch})
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/batches/<batch_id>/contributor-links")
    def api_pin_contributor_links(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            batch = apply_batch_contributor_links(
                batch_id,
                str(data.get("adobe_contributor_id") or data.get("contributor_id") or ""),
                str(data.get("adobe_contributor_username") or data.get("username") or ""),
            )
            return jsonify({"batch": batch})
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/batches/<batch_id>/optimize")
    def api_pin_optimize(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            res = optimize_batch_with_gemini(
                batch_id,
                item_ids=data.get("item_ids"),
                angle_hint=str(data.get("angle_hint") or ""),
                suggest_board=bool(data.get("suggest_board", False)),
                model=data.get("model") or None,
            )
            return jsonify(res)
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/batches/<batch_id>/schedule")
    def api_pin_schedule(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            if data.get("clear"):
                return jsonify(clear_drip_schedule(batch_id))
            res = apply_drip_schedule(
                batch_id,
                start_date=str(data.get("start_date") or ""),
                pins_per_day=int(data.get("pins_per_day") or 5),
                start_hour_utc=int(data["start_hour_utc"]) if data.get("start_hour_utc") not in (None, "") else 14,
                interval_minutes=int(data["interval_minutes"]) if data.get("interval_minutes") not in (None, "") else None,
                sort_mode=data.get("sort_mode") or None,
                skip_duplicates=bool(data.get("skip_duplicates", False)),
            )
            return jsonify(res)
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/batches/<batch_id>/export")
    def api_pin_export(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            res = export_batch_csv(
                batch_id,
                board_name=data.get("board_name"),
                sort_mode=data.get("sort_mode"),
                skip_duplicates=bool(data.get("skip_duplicates", True)),
                chunk_size=int(data.get("chunk_size") or 200),
                record_history=bool(data.get("record_history", False)),
            )
            return jsonify(res)
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.post("/api/pinterest/batches/<batch_id>/download")
    def api_pin_download(batch_id: str):
        data = request.get_json(silent=True) or {}
        try:
            res = export_batch_csv(
                batch_id,
                board_name=data.get("board_name"),
                sort_mode=data.get("sort_mode"),
                skip_duplicates=bool(data.get("skip_duplicates", True)),
                chunk_size=int(data.get("chunk_size") or 200),
                record_history=bool(data.get("record_history", True)),
            )
            files = res["files"]
            if len(files) == 1:
                content_bytes = ("\ufeff" + files[0]["content"]).encode("utf-8")
                return Response(
                    content_bytes,
                    mimetype="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{files[0]["filename"]}"'},
                )
            zip_bytes = export_batch_zip_bytes(res)
            zip_name = files[0]["filename"].replace("_part01.csv", ".zip")
            return Response(
                zip_bytes,
                mimetype="application/zip",
                headers={"Content-Disposition": f'attachment; filename="{zip_name}"'},
            )
        except KeyError as exc:
            return _err(str(exc), 404)
        except Exception as exc:  # noqa: BLE001
            return _err(str(exc), 400)

    @app.get("/api/pinterest/history")
    def api_pin_history_get():
        records = pin_get_history()
        return jsonify({"count": len(records), "records": records})

    @app.delete("/api/pinterest/history")
    def api_pin_history_delete():
        pin_clear_history()
        return jsonify({"ok": True, "count": 0})

    return app


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=f"Run {APP_NAME} local web server")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--open", action="store_true", help="Open web UI in default browser")
    args = ap.parse_args(argv)

    app = create_app()
    url = f"http://{args.host}:{args.port}/"
    print(f"{APP_NAME} running at {url}", flush=True)
    if args.open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    from waitress import serve

    serve(app, host=args.host, port=args.port, threads=8, max_request_body_size=2 * 1024 * 1024 * 1024)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
