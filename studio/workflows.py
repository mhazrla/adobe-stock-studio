"""Campaign / end-to-end workflow orchestrator with start-from-any-stage support."""
from __future__ import annotations

import json
import os
import threading
import time
import uuid
from pathlib import Path

from . import DATA_DIR
from .config import load_settings
from .metadata import VIDEO_EXTENSIONS, run_meta_batch
from .upscaler import EXTENSIONS, VIDEO_EXTENSIONS as UP_VIDEO_EXT, run_upscale_batch, scan_media_folder
from .vector import IMG_EXTENSIONS, VECTOR_PRESETS, resolve_vector_opts, run_vector_batch

WORKFLOWS_FILE = DATA_DIR / "workflows.json"
STAGES = ["trends", "prompts", "intake", "process", "metadata", "pinterest"]
_WF_LOCK = threading.RLock()


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _load_all() -> list[dict]:
    with _WF_LOCK:
        try:
            data = json.loads(WORKFLOWS_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []


def _save_all(items: list[dict]) -> None:
    with _WF_LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = WORKFLOWS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, WORKFLOWS_FILE)


def _normalize_workflow(wf: dict) -> dict:
    stages = wf.setdefault("stages", {})
    for st in STAGES:
        stages.setdefault(st, "pending")
    ctx = wf.setdefault("context", {})
    ctx.setdefault("pinterest_batch_ids", [])
    return wf


def list_workflows() -> list[dict]:
    return [_normalize_workflow(w) for w in _load_all()]


def get_workflow(wf_id: str) -> dict | None:
    for w in _load_all():
        if w.get("id") == wf_id:
            return _normalize_workflow(w)
    return None


def create_workflow(
    name: str,
    *,
    asset_type: str = "video",
    start_stage: str = "trends",
    initial_data: dict | None = None,
) -> dict:
    if start_stage not in STAGES:
        raise ValueError(f"Invalid start_stage '{start_stage}'. Must be one of {STAGES}.")
    if asset_type not in ("video", "image", "vector"):
        asset_type = "video"

    start_idx = STAGES.index(start_stage)
    stage_states = {}
    for idx, st in enumerate(STAGES):
        if idx < start_idx:
            stage_states[st] = "skipped"
        elif idx == start_idx:
            stage_states[st] = "active"
        else:
            stage_states[st] = "pending"

    wf = {
        "id": f"wf_{uuid.uuid4().hex[:8]}",
        "name": str(name or "").strip() or f"{asset_type.title()} Campaign {time.strftime('%m-%d %H:%M')}",
        "asset_type": asset_type,
        "start_stage": start_stage,
        "current_stage": start_stage,
        "stages": stage_states,
        "context": {
            "theme_hint": (initial_data or {}).get("theme_hint", ""),
            "selected_trends": (initial_data or {}).get("selected_trends", []),
            "prompt_batch_ids": (initial_data or {}).get("prompt_batch_ids", []),
            "intake_mode": "folder",
            "intake_folder": (initial_data or {}).get("intake_folder", ""),
            "output_folder": (initial_data or {}).get("output_folder", ""),
            "process_mode": "vector" if asset_type == "vector" else "upscale",
            "skip_process": False,
            "process_job_id": "",
            "meta_job_id": "",
            "pinterest_batch_ids": (initial_data or {}).get("pinterest_batch_ids", []),
        },
        "created_at": _now(),
        "updated_at": _now(),
    }
    items = _load_all()
    items.insert(0, wf)
    del items[50:]
    _save_all(items)
    return wf


def update_workflow(wf_id: str, patch: dict) -> dict:
    with _WF_LOCK:
        items = _load_all()
        for wf in items:
            if wf["id"] == wf_id:
                for key in ("name", "asset_type", "current_stage"):
                    if key in patch and patch[key] is not None:
                        wf[key] = patch[key]
                if isinstance(patch.get("stages"), dict):
                    wf["stages"].update(patch["stages"])
                if isinstance(patch.get("context"), dict):
                    wf["context"].update(patch["context"])
                wf["updated_at"] = _now()
                _save_all(items)
                return json.loads(json.dumps(wf))
        raise KeyError(f"Workflow not found: {wf_id}")


def delete_workflow(wf_id: str) -> bool:
    with _WF_LOCK:
        items = _load_all()
        kept = [w for w in items if w.get("id") != wf_id]
        if len(kept) == len(items):
            return False
        _save_all(kept)
        return True


def continue_workflow_pipeline(
    wf_id: str,
    job_manager,
    *,
    intake_folder: str | None = None,
    output_folder: str | None = None,
    skip_process: bool = False,
    process_opts: dict | None = None,
    meta_opts: dict | None = None,
) -> dict:
    """Execute Media Processing -> Metadata sequentially in a background job for this campaign."""
    wf = get_workflow(wf_id)
    if not wf:
        raise KeyError(f"Workflow not found: {wf_id}")

    ctx = wf["context"]
    src_folder_str = (intake_folder or ctx.get("intake_folder") or "").strip()
    if not src_folder_str:
        raise ValueError("Specify a Google Flow media intake folder path before continuing.")
    src_folder = Path(src_folder_str).expanduser().resolve()
    if not src_folder.is_dir():
        raise FileNotFoundError(f"Intake folder does not exist: {src_folder}")

    asset_type = wf["asset_type"]
    hint = (meta_opts or {}).get("hint") or ctx.get("theme_hint") or ""
    model = (meta_opts or {}).get("model") or load_settings().get("default_model")
    auto_meta = True if meta_opts is None else bool(meta_opts.get("enabled", True))
    p_opts = dict(process_opts or {})

    if skip_process:
        default_out = src_folder
        out_dir = Path(output_folder).expanduser().resolve() if output_folder else default_out
        scanned = scan_media_folder(src_folder, kinds=("image", "video", "vector"))
        if not scanned:
            raise ValueError("No supported images, videos, or vectors found in intake folder.")
        meta_job = job_manager.create_job(
            "metadata",
            f"[{wf['name']}] Metadata",
            {"hint": hint, "model": model},
            input_mode="folder",
            input_dir=str(src_folder),
            output_dir=str(out_dir),
            workflow_id=wf_id,
            status="queued",
        )
        items_for_meta = [(s["name"], Path(s["path"])) for s in scanned]

        def _meta_only_worker(jid: str) -> None:
            update_workflow(wf_id, {
                "current_stage": "metadata",
                "stages": {"intake": "done", "process": "skipped", "metadata": "running"},
                "context": {"meta_job_id": jid, "skip_process": True, "intake_folder": str(src_folder), "output_folder": str(out_dir)},
            })
            job_manager.update_job(jid, progress_total=len(items_for_meta), progress_done=0, stage=f"Generating metadata (0/{len(items_for_meta)})")
            res = run_meta_batch(
                items_for_meta,
                out_dir,
                model=model,
                hint=hint,
                log=lambda msg: job_manager.append_log(jid, msg),
                progress_callback=lambda done, total, *_args: job_manager.update_job(jid, progress_done=done, progress_total=total, stage=f"Metadata {done}/{total}"),
            )
            for row in res["rows"]:
                job_manager.upsert_item(jid, {"name": row["filename"], "status": "ok", "title": row["title"]})
            for fname, err in res["failed"]:
                job_manager.upsert_item(jid, {"name": fname, "status": "error", "error": err})
            job_manager.update_job(
                jid,
                meta_status="done" if not res["failed"] else f"partial ({len(res['failed'])} failed)",
                meta_error=res["failed"][0][1] if res["failed"] else "",
                meta_dir=str(out_dir),
                metadata_csv=(out_dir / "metadata.csv").is_file(),
                checklist_csv=(out_dir / "upload-checklist.csv").is_file(),
            )
            update_workflow(wf_id, {
                "current_stage": "metadata",
                "stages": {"metadata": "done" if not res["failed"] else "error"},
            })

        job_manager.submit_job(meta_job["id"], _meta_only_worker)
        return {"workflow": get_workflow(wf_id), "job": meta_job}

    # Process stage: Vector or Upscale -> Metadata
    if asset_type == "vector":
        sub_name = "eps_output"
        out_dir = Path(output_folder).expanduser().resolve() if output_folder else (src_folder / sub_name)
        files = sorted(p for p in src_folder.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTENSIONS)
        if not files:
            raise ValueError("No PNG/JPG/WebP/BMP files found to trace into EPS.")
        vopts = resolve_vector_opts(p_opts, preset_id=str(p_opts.get("preset_id") or "adobe_flat"))
        job = job_manager.create_job(
            "vector",
            f"[{wf['name']}] Trace2EPS + Metadata",
            vopts,
            input_mode="folder",
            input_dir=str(src_folder),
            output_dir=str(out_dir),
            workflow_id=wf_id,
            status="queued",
        )
        pairs = [(p.name, p) for p in files]

        def _vec_worker(jid: str) -> None:
            update_workflow(wf_id, {
                "current_stage": "process",
                "stages": {"intake": "done", "process": "running"},
                "context": {"process_job_id": jid, "intake_folder": str(src_folder), "output_folder": str(out_dir), "skip_process": False},
            })
            succeeded = run_vector_batch(pairs, out_dir, job_manager=job_manager, job_id=jid, opts=vopts)
            update_workflow(wf_id, {"stages": {"process": "done" if succeeded else "error"}})
            if auto_meta and succeeded:
                update_workflow(wf_id, {"current_stage": "metadata", "stages": {"metadata": "running"}, "context": {"meta_job_id": jid}})
                job_manager.update_job(jid, meta_status="running", stage=f"Generating metadata (0/{len(succeeded)})")
                res = run_meta_batch(
                    succeeded,
                    out_dir,
                    model=model,
                    hint=hint,
                    log=lambda msg: job_manager.append_log(jid, f"[meta] {msg}"),
                    progress_callback=lambda done, total, *_args: job_manager.update_job(jid, stage=f"Generating metadata ({done}/{total})"),
                )
                job_manager.update_job(
                    jid,
                    meta_status="done" if not res["failed"] else f"partial ({len(res['failed'])} failed)",
                    meta_error=res["failed"][0][1] if res["failed"] else "",
                    meta_dir=str(out_dir),
                    metadata_csv=(out_dir / "metadata.csv").is_file(),
                    checklist_csv=(out_dir / "upload-checklist.csv").is_file(),
                )
                update_workflow(wf_id, {"stages": {"metadata": "done" if res["rows"] else "error"}})

        job_manager.submit_job(job["id"], _vec_worker)
        return {"workflow": get_workflow(wf_id), "job": job}

    # Image / Video Upscaler
    out_dir = Path(output_folder).expanduser().resolve() if output_folder else (src_folder / "upscaled")
    supported = EXTENSIONS | UP_VIDEO_EXT
    files = sorted(p for p in src_folder.iterdir() if p.is_file() and p.suffix.lower() in supported)
    if not files:
        raise ValueError("No supported images or videos found in intake folder.")
    scale = float(p_opts.get("scale") or 2.0)
    target_res = p_opts.get("target_res") or None
    tag = target_res or f"{format(scale, '.12g')}x"
    img_fmt = str(p_opts.get("format") or "").strip().lower()
    sources: list[tuple[str, Path, Path]] = []
    for f in files:
        is_vid = f.suffix.lower() in UP_VIDEO_EXT
        ext = f.suffix.lower() if is_vid else (f".{img_fmt}" if img_fmt else ".png")
        sources.append((f.name, f, out_dir / f"{f.stem}_{tag}{ext}"))

    job = job_manager.create_job(
        "upscale",
        f"[{wf['name']}] Upscale + Metadata",
        p_opts,
        input_mode="folder",
        input_dir=str(src_folder),
        output_dir=str(out_dir),
        workflow_id=wf_id,
        status="queued",
    )

    def _up_worker(jid: str) -> None:
        update_workflow(wf_id, {
            "current_stage": "process",
            "stages": {"intake": "done", "process": "running"},
            "context": {"process_job_id": jid, "intake_folder": str(src_folder), "output_folder": str(out_dir), "skip_process": False},
        })
        succeeded = run_upscale_batch(sources, job_manager=job_manager, job_id=jid, params=p_opts)
        update_workflow(wf_id, {"stages": {"process": "done" if succeeded else "error"}})
        if auto_meta and succeeded:
            update_workflow(wf_id, {"current_stage": "metadata", "stages": {"metadata": "running"}, "context": {"meta_job_id": jid}})
            job_manager.update_job(jid, meta_status="running", stage=f"Generating metadata (0/{len(succeeded)})")
            res = run_meta_batch(
                succeeded,
                out_dir,
                model=model,
                hint=hint,
                log=lambda msg: job_manager.append_log(jid, f"[meta] {msg}"),
                progress_callback=lambda done, total, *_args: job_manager.update_job(jid, stage=f"Generating metadata ({done}/{total})"),
            )
            job_manager.update_job(
                jid,
                meta_status="done" if not res["failed"] else f"partial ({len(res['failed'])} failed)",
                meta_error=res["failed"][0][1] if res["failed"] else "",
                meta_dir=str(out_dir),
                metadata_csv=(out_dir / "metadata.csv").is_file(),
                checklist_csv=(out_dir / "upload-checklist.csv").is_file(),
            )
            update_workflow(wf_id, {"stages": {"metadata": "done" if res["rows"] else "error"}})

    job_manager.submit_job(job["id"], _up_worker)
    return {"workflow": get_workflow(wf_id), "job": job}
