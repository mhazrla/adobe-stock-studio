"""Persistent background job manager with isolated per-job storage."""
from __future__ import annotations

import gc
import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import JOBS_DIR


def _now_iso() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


class JobManager:
    """Thread-safe persistent job store and background executor."""

    def __init__(self, jobs_dir: Path | None = None, max_workers: int = 3) -> None:
        self.jobs_dir = Path(jobs_dir or JOBS_DIR).resolve()
        self.jobs_dir.mkdir(parents=True, exist_ok=True)
        self.index_file = self.jobs_dir / "jobs_index.json"
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="studio-job")
        self._jobs: dict[str, dict] = {}
        self._load_existing()

    def _job_json_path(self, job_id: str) -> Path:
        return self.jobs_dir / job_id / "job.json"

    def _load_existing(self) -> None:
        with self._lock:
            changed = False
            for child in sorted(self.jobs_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
                if not child.is_dir():
                    continue
                jf = child / "job.json"
                if not jf.is_file():
                    continue
                try:
                    data = json.loads(jf.read_text(encoding="utf-8"))
                    if not isinstance(data, dict) or not data.get("id"):
                        continue
                    if data.get("status") in ("running", "queued"):
                        data["status"] = "interrupted"
                        data["stage"] = "Server restarted before job completed"
                        data["updated_at"] = _now_iso()
                        _atomic_write_json(jf, data)
                        changed = True
                    self._jobs[data["id"]] = data
                except Exception:
                    pass
            if changed or not self.index_file.is_file():
                self._write_index()

    def _write_index(self) -> None:
        summary = [
            {
                "id": j["id"],
                "type": j["type"],
                "title": j["title"],
                "status": j["status"],
                "created_at": j["created_at"],
                "updated_at": j["updated_at"],
                "progress_done": j.get("progress_done", 0),
                "progress_total": j.get("progress_total", 0),
            }
            for j in sorted(self._jobs.values(), key=lambda x: x.get("created_ts", 0), reverse=True)
        ]
        _atomic_write_json(self.index_file, {"jobs": summary})

    def _save_job(self, job: dict) -> None:
        job["updated_at"] = _now_iso()
        _atomic_write_json(self._job_json_path(job["id"]), job)
        self._write_index()

    def job_dir(self, job_id: str) -> Path:
        candidate = (self.jobs_dir / job_id).resolve()
        if candidate.parent != self.jobs_dir:
            raise ValueError(f"Invalid job id: {job_id}")
        return candidate

    def create_job(
        self,
        job_type: str,
        title: str,
        params: dict | None = None,
        *,
        input_mode: str = "upload",
        input_dir: str | None = None,
        output_dir: str | None = None,
        workflow_id: str | None = None,
        status: str = "preparing",
    ) -> dict:
        job_id = uuid.uuid4().hex[:12]
        jdir = self.jobs_dir / job_id
        (jdir / "input").mkdir(parents=True, exist_ok=True)
        resolved_out = Path(output_dir).resolve() if output_dir else (jdir / "output")
        resolved_out.mkdir(parents=True, exist_ok=True)
        now = time.time()
        job = {
            "id": job_id,
            "type": job_type,
            "title": title,
            "status": status,
            "stage": "Waiting for files" if status == "preparing" else "Queued",
            "input_mode": input_mode,
            "input_dir": str(Path(input_dir).resolve()) if input_dir else "",
            "output_dir": str(resolved_out),
            "workflow_id": workflow_id or "",
            "params": params or {},
            "progress_done": 0,
            "progress_total": 0,
            "succeeded_count": 0,
            "failed_count": 0,
            "skipped_count": 0,
            "items": [],
            "staged_inputs": [],
            "logs": [],
            "error": "",
            "meta_status": "",
            "meta_error": "",
            "meta_dir": "",
            "metadata_csv": False,
            "checklist_csv": False,
            "created_at": _now_iso(),
            "updated_at": _now_iso(),
            "created_ts": now,
        }
        with self._lock:
            self._jobs[job_id] = job
            self._save_job(job)
            return json.loads(json.dumps(job))

    def get_job(self, job_id: str) -> dict | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return json.loads(json.dumps(job)) if job else None

    def list_jobs(self, limit: int = 50, job_type: str | None = None) -> list[dict]:
        with self._lock:
            items = list(self._jobs.values())
            if job_type:
                items = [j for j in items if j.get("type") == job_type]
            items.sort(key=lambda x: x.get("created_ts", 0), reverse=True)
            return [json.loads(json.dumps(j)) for j in items[:limit]]

    def update_job(self, job_id: str, **fields) -> dict:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise KeyError(f"Job not found: {job_id}")
            for k, v in fields.items():
                job[k] = v
            self._save_job(job)
            return json.loads(json.dumps(job))

    def append_log(self, job_id: str, message: str) -> None:
        line = str(message or "").rstrip()
        if not line:
            return
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            logs = job.setdefault("logs", [])
            logs.append(line)
            if len(logs) > 250:
                del logs[: len(logs) - 250]
            self._save_job(job)

    def add_staged_input(self, job_id: str, entry: dict) -> dict:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise KeyError(f"Job not found: {job_id}")
            staged = job.setdefault("staged_inputs", [])
            staged.append(entry)
            job["progress_total"] = len(staged)
            self._save_job(job)
            return json.loads(json.dumps(job))

    def upsert_item(self, job_id: str, item: dict) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            items = job.setdefault("items", [])
            name = item.get("name")
            for idx, existing in enumerate(items):
                if existing.get("name") == name:
                    items[idx] = item
                    break
            else:
                items.append(item)
            job["succeeded_count"] = sum(1 for x in items if x.get("status") == "ok")
            job["failed_count"] = sum(1 for x in items if x.get("status") == "error")
            job["skipped_count"] = sum(1 for x in items if x.get("status") == "skipped")
            self._save_job(job)

    def submit_job(self, job_id: str, target_fn) -> dict:
        job = self.update_job(job_id, status="queued", stage="Queued", error="")

        def _runner() -> None:
            try:
                self.update_job(job_id, status="running", stage="Starting")
                target_fn(job_id)
                cur = self.get_job(job_id)
                if cur and cur.get("status") == "running":
                    succeeded = cur.get("succeeded_count", 0)
                    failed = cur.get("failed_count", 0)
                    final_status = "error" if (succeeded == 0 and failed > 0 and cur.get("progress_total", 0) > 0) else "done"
                    stage = (
                        f"Done ({succeeded} succeeded, {failed} failed)"
                        if failed
                        else f"Done ({succeeded} items)"
                    )
                    self.update_job(job_id, status=final_status, stage=stage)
            except Exception as exc:  # noqa: BLE001
                self.append_log(job_id, f"ERROR: {exc}")
                self.update_job(job_id, status="error", stage="Failed", error=str(exc))
            finally:
                gc.collect()

        self._executor.submit(_runner)
        return job

    def delete_job(self, job_id: str) -> bool:
        with self._lock:
            if job_id not in self._jobs:
                return False
            job = self._jobs[job_id]
            if job.get("status") in ("running", "queued"):
                raise RuntimeError("Cannot delete a job that is currently running or queued.")
            jdir = self.job_dir(job_id)
            if jdir.is_dir():
                shutil.rmtree(jdir, ignore_errors=False)
            del self._jobs[job_id]
            self._write_index()
            return True


def open_in_explorer(path_str: str) -> str:
    """Validate an existing path on disk and open it in Windows Explorer / OS file manager."""
    target = Path(path_str).expanduser().resolve()
    if not target.exists():
        raise FileNotFoundError(f"Path does not exist: {target}")
    folder = target if target.is_dir() else target.parent
    if os.name == "nt":
        os.startfile(str(folder))  # noqa: S606
    else:
        subprocess.Popen(["xdg-open", str(folder)])
    return str(folder)
