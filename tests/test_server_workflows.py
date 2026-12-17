"""Integration tests for Flask REST API endpoints and end-to-end Workflow Pipeline."""
from __future__ import annotations

import io
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

import server
from studio import config, gemini_pool, metadata, prompts, trends, workflows


def _wait_job_done(client, job_id: str, timeout: float = 15.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        resp = client.get(f"/api/jobs/{job_id}")
        data = resp.get_json()
        if data and data.get("status") in ("done", "error", "interrupted"):
            return data
        time.sleep(0.1)
    raise TimeoutError(f"Job {job_id} did not finish within {timeout}s")


class TestServerAndWorkflows(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.tmp = Path(self._td.name)
        self.keys_file = self.tmp / "keys.json"
        self.settings_file = self.tmp / "settings.json"
        self.keys_file.write_text(json.dumps({"keys": []}), encoding="utf-8")

        self._patches = [
            mock.patch.object(config, "KEYS_FILE", self.keys_file),
            mock.patch.object(config, "SETTINGS_FILE", self.settings_file),
            mock.patch.object(config, "DATA_DIR", self.tmp),
            mock.patch.object(trends, "TRENDS_HISTORY_FILE", self.tmp / "trends.json"),
            mock.patch.object(prompts, "STYLES_FILE", self.tmp / "styles.json"),
            mock.patch.object(prompts, "HISTORY_FILE", self.tmp / "prompt_history.json"),
            mock.patch.object(workflows, "WORKFLOWS_FILE", self.tmp / "workflows.json"),
        ]
        for p in self._patches:
            p.start()
        gemini_pool.reset_pool_health()

        self.app = server.create_app(jobs_dir=self.tmp / "jobs")
        self.client = self.app.test_client()

    def tearDown(self) -> None:
        jm = self.app.config.get("JOB_MANAGER")
        if jm is not None:
            jm._executor.shutdown(wait=True)
        gemini_pool.reset_pool_health()
        for p in reversed(self._patches):
            p.stop()
        self._td.cleanup()

    def test_static_and_health_and_key_masking(self) -> None:
        with self.client.get("/") as r_idx:
            self.assertEqual(r_idx.status_code, 200)
            self.assertIn(b"Adobe Stock Studio", r_idx.data)

        with self.client.get("/app.js") as r_js:
            self.assertEqual(r_js.status_code, 200)

        r_h = self.client.get("/api/health")
        self.assertEqual(r_h.status_code, 200)
        h = r_h.get_json()
        self.assertIn("python_version", h)
        self.assertIn("categories", h)
        self.assertEqual(h["keys_total"], 0)

        raw_secret = "AIzaSyTEST_SECRET_VALUE_987654"
        r_add = self.client.post("/api/keys", json={"label": "", "key": raw_secret})
        self.assertEqual(r_add.status_code, 201)
        self.assertEqual(r_add.get_json()["key"]["label"], "Key 1")
        self.assertNotIn(raw_secret, r_add.get_data(as_text=True))

        bulk_sec1 = "AIzaSyTEST_BULK_1111111111"
        bulk_sec2 = "AIzaSyTEST_BULK_2222222222"
        r_bulk = self.client.post(
            "/api/keys/bulk",
            json={"text": f"{raw_secret}\n{bulk_sec1}\nSecondary: {bulk_sec2}", "enabled": True},
        )
        self.assertEqual(r_bulk.status_code, 201)
        bulk_data = r_bulk.get_json()
        self.assertEqual(bulk_data["added_count"], 2)
        self.assertEqual(bulk_data["skipped_count"], 1)
        self.assertNotIn(bulk_sec1, r_bulk.get_data(as_text=True))
        self.assertNotIn(bulk_sec2, r_bulk.get_data(as_text=True))

        r_list = self.client.get("/api/keys")
        self.assertEqual(r_list.status_code, 200)
        self.assertNotIn(raw_secret, r_list.get_data(as_text=True))
        self.assertEqual(len(r_list.get_json()["keys"]), 3)
        kid = r_list.get_json()["keys"][0]["id"]

        r_del = self.client.delete(f"/api/keys/{kid}")
        self.assertEqual(r_del.status_code, 200)

    def test_upscale_upload_and_folder_jobs(self) -> None:
        # Preview API
        r_prev = self.client.post(
            "/api/upscale/preview",
            json={"items": [{"name": "v.mp4", "kind": "video", "width": 1920, "height": 1080}], "scale": 4, "adobe_stock": True},
        )
        self.assertEqual(r_prev.status_code, 200)
        self.assertEqual(r_prev.get_json()["items"][0]["after_w"], 3840)

        # 1-by-1 upload flow
        r_init = self.client.post("/api/upscale/init", json={"title": "Upload Test", "params": {"scale": 2, "adobe_stock": True}})
        self.assertEqual(r_init.status_code, 201)
        jid = r_init.get_json()["id"]

        buf = io.BytesIO()
        Image.new("RGB", (60, 40), (20, 120, 220)).save(buf, "PNG")
        buf.seek(0)
        r_add = self.client.post(f"/api/upscale/{jid}/add", data={"file": (buf, "sample.png")}, content_type="multipart/form-data")
        self.assertEqual(r_add.status_code, 200)

        r_skip = self.client.post(f"/api/upscale/{jid}/skip", json={"name": "bad.xyz", "reason": "Unsupported"})
        self.assertEqual(r_skip.status_code, 200)

        r_start = self.client.post(f"/api/upscale/{jid}/start", json={})
        self.assertEqual(r_start.status_code, 200)

        done_job = _wait_job_done(self.client, jid)
        self.assertEqual(done_job["status"], "done")
        self.assertEqual(done_job["succeeded_count"], 1)
        self.assertEqual(done_job["skipped_count"], 1)

        with self.client.get(f"/api/jobs/{jid}/zip") as r_zip:
            self.assertEqual(r_zip.status_code, 200)
            self.assertGreater(len(r_zip.data), 100)

        r_del = self.client.delete(f"/api/jobs/{jid}")
        self.assertEqual(r_del.status_code, 200)

    def test_workflow_start_any_stage_and_continue_pipeline(self) -> None:
        # Start workflow directly at intake stage (skipping trends & prompts)
        intake_dir = self.tmp / "flow_intake"
        intake_dir.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (80, 60), (240, 100, 60)).save(intake_dir / "shot_01.png", "PNG")

        r_wf = self.client.post(
            "/api/workflows",
            json={
                "name": "Direct Intake Campaign",
                "asset_type": "image",
                "start_stage": "intake",
                "initial_data": {"theme_hint": "sunset minimal", "intake_folder": str(intake_dir)},
            },
        )
        self.assertEqual(r_wf.status_code, 201)
        wf = r_wf.get_json()["workflow"]
        self.assertEqual(wf["stages"]["trends"], "skipped")
        self.assertEqual(wf["stages"]["prompts"], "skipped")
        self.assertEqual(wf["stages"]["intake"], "active")

        def fake_meta_batch(items, out_dir, **kwargs):
            out_dir.mkdir(parents=True, exist_ok=True)
            rows = []
            for fname, path in items:
                rows.append({
                    "filename": fname,
                    "source_path": str(path),
                    "media_type": "image",
                    "title": "Warm minimalist sunset color block graphic for branding",
                    "keywords": [f"sunset{i}" for i in range(25)],
                    "category": 8,
                    "category_name": "Graphic Resources",
                    "flags": metadata.compute_adobe_flags({"checkAiGenerated": True, "ipRisk": "none"}),
                })
            cache = {r["filename"]: r for r in rows}
            metadata._sync_rows_and_csvs(out_dir, rows, cache)
            return {
                "rows": rows,
                "metadata_csv": out_dir / "metadata.csv",
                "checklist_csv": out_dir / "upload-checklist.csv",
                "failed": [],
            }

        with mock.patch.object(workflows, "run_meta_batch", side_effect=fake_meta_batch):
            r_cont = self.client.post(
                f"/api/workflows/{wf['id']}/continue",
                json={
                    "intake_folder": str(intake_dir),
                    "skip_process": False,
                    "process_opts": {"scale": 2.0, "adobe_stock": True},
                    "meta_opts": {"enabled": True, "hint": "sunset minimal"},
                },
            )
            self.assertEqual(r_cont.status_code, 200)
            job_id = r_cont.get_json()["job"]["id"]
            done_job = _wait_job_done(self.client, job_id)

        self.assertEqual(done_job["status"], "done")
        self.assertTrue(done_job["metadata_csv"])
        self.assertTrue(done_job["checklist_csv"])

        # Verify metadata rows API + inline edit + CSV downloads
        r_rows = self.client.get(f"/api/metadata/{job_id}/rows")
        self.assertEqual(r_rows.status_code, 200)
        rows = r_rows.get_json()["rows"]
        self.assertEqual(len(rows), 1)
        fname = rows[0]["filename"]

        r_edit = self.client.put(
            f"/api/metadata/{job_id}/rows/{fname}",
            json={"title": "Edited sunset graphic backdrop for commercial layouts", "keywords": "sunset, minimal, backdrop", "category": 8},
        )
        self.assertEqual(r_edit.status_code, 200)
        self.assertEqual(r_edit.get_json()["row"]["keywords"], ["sunset", "minimal", "backdrop"])

        with self.client.get(f"/api/jobs/{job_id}/metadata.csv") as r_csv:
            self.assertEqual(r_csv.status_code, 200)
            self.assertIn(b"Filename,Title,Keywords,Category,Releases", r_csv.data)

        with self.client.get(f"/api/jobs/{job_id}/checklist.csv") as r_chk:
            self.assertEqual(r_chk.status_code, 200)
            self.assertIn(b"Check_AI_Generated", r_chk.data)

        # Workflow final state
        r_wf_final = self.client.get(f"/api/workflows/{wf['id']}")
        wf_final = r_wf_final.get_json()["workflow"]
        self.assertEqual(wf_final["stages"]["process"], "done")
        self.assertEqual(wf_final["stages"]["metadata"], "done")

    def test_expand_winner_endpoint(self) -> None:
        fake_resp = {
            "items": [
                {"subject": "weekly desk planner pad with geometric tabs"},
                {"subject": "project milestone board for modern office"},
            ]
        }
        with mock.patch.object(prompts, "call_gemini_json", return_value=(fake_resp, {"model": "gemini-test", "key_label": "K1"})):
            r = self.client.post(
                "/api/prompts/expand-winner",
                json={
                    "winning_title": "Hanging paper wall calendar with colorful shapes",
                    "winning_keywords": "wall calendar, office planner",
                    "expansion_strategy": "adjacent_series",
                    "count": 2,
                    "type": "vector",
                },
            )
        self.assertEqual(r.status_code, 200)
        data = r.get_json()
        self.assertEqual(data["mode"], "expand_winner")
        self.assertEqual(data["count"], 2)


if __name__ == "__main__":
    unittest.main()
