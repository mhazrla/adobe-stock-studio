"""Unit & integration tests for Pinterest distribution engine, Chrome extension bridge API, and CORS."""
from __future__ import annotations

import csv
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import server
from studio import config, gemini_pool, pinterest, trends, workflows, prompts


class TestPinterestEngineAndApi(unittest.TestCase):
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
            mock.patch.object(pinterest, "PINTEREST_DIR", self.tmp / "pinterest"),
            mock.patch.object(pinterest, "BATCHES_FILE", self.tmp / "pinterest" / "batches.json"),
            mock.patch.object(pinterest, "HISTORY_FILE", self.tmp / "pinterest" / "export_history.json"),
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

    def test_normalize_all_eight_sources_and_adobe_contributor_links(self) -> None:
        sources_payload = [
            {
                "source": "adobe",
                "sourceAssetId": "2147931158",
                "title": "Cute capybara vector",
                "imageUrl": "https://as2.ftcdn.net/v2/jpg/21/47/93/11/1000_F_2147931158.jpg",
                "mediaUrl": "https://as2.ftcdn.net/v2/jpg/21/47/93/11/1000_F_2147931158.jpg",
                "sourceUrl": "https://stock.adobe.com/uk/images/cute-capybara/2147931158",
                "keywords": ["Capybara", "#cute", "capybara", "vector art"],
                "orderKey": 1,
            },
            {
                "source": "dreamstime",
                "sourceAssetId": "901234",
                "title": "Minimalist mountain poster",
                "mediaUrl": "https://thumbs.dreamstime.com/z/mountain-901234.jpg",
                "sourceUrl": "https://www.dreamstime.com/stock-illustration-mountain-image901234",
                "orderKey": 2,
            },
            {
                "source": "shutterstock",
                "sourceAssetId": "550011",
                "title": "Botanical line pattern",
                "mediaUrl": "https://image.shutterstock.com/z/botanical-550011.jpg",
                "sourceUrl": "https://www.shutterstock.com/image-vector/botanical-550011",
                "orderKey": 3,
            },
            {
                "source": "123rf",
                "sourceAssetId": "778899",
                "title": "Abstract organic shapes",
                "mediaUrl": "https://previews.123rf.com/images/test/778899.jpg",
                "sourceUrl": "https://www.123rf.com/photo_778899.html",
                "orderKey": 4,
            },
            {
                "source": "depositphotos",
                "sourceAssetId": "334455",
                "title": "Vintage coffee badge",
                "mediaUrl": "https://st.depositphotos.com/1/334455.jpg",
                "sourceUrl": "https://depositphotos.com/vector/coffee-334455.html",
                "orderKey": 5,
            },
            {
                "source": "freepik",
                "sourceAssetId": "112233",
                "title": "3D clay avocado character",
                "mediaUrl": "https://img.freepik.com/free-psd/avocado_112233.jpg",
                "sourceUrl": "https://www.freepik.com/free-psd/avocado_112233.htm",
                "orderKey": 6,
            },
            {
                "source": "vecteezy",
                "sourceAssetId": "445566",
                "title": "Flat solar panel icon set",
                "mediaUrl": "https://static.vecteezy.com/system/resources/previews/445/566/solar.jpg",
                "sourceUrl": "https://www.vecteezy.com/vector-art/445566-solar",
                "orderKey": 7,
            },
            {
                "source": "canva",
                "sourceAssetId": "EAHTdHfCiBo",
                "title": "Modern wellness flyer template",
                "mediaUrl": "https://marketplace.canva.com/EAHTdHfCiBo/1/0/thumb.jpg",
                "sourceUrl": "https://www.canva.com/templates/EAHTdHfCiBo-wellness/",
                "orderKey": 8,
            },
        ]

        batch = pinterest.import_batch(
            sources_payload,
            source="adobe",
            board_name="Stock Inspiration",
            adobe_contributor_id="24681012",
            adobe_contributor_username="design-studio",
        )
        self.assertEqual(batch["total_count"], 8)
        self.assertTrue(batch["sortable_by_id"])

        adobe_item = next(it for it in batch["items"] if it["source"] == "adobe")
        self.assertEqual(
            adobe_item["source_url"],
            "https://stock.adobe.com/uk/contributor/24681012/design-studio?asset_id=2147931158",
        )
        self.assertEqual(adobe_item["keywords"], ["capybara", "cute", "vector art"])

        # Sorting id-desc puts highest numeric ID first and sinks Canva non-numeric ID to the bottom.
        sorted_desc = pinterest.sort_items(batch["items"], "id-desc")
        self.assertEqual(sorted_desc[0]["source_asset_id"], "2147931158")
        self.assertEqual(sorted_desc[-1]["source_asset_id"], "EAHTdHfCiBo")

        sorted_asc = pinterest.sort_items(batch["items"], "id-asc")
        self.assertEqual(sorted_asc[0]["source_asset_id"], "112233")
        self.assertEqual(sorted_asc[-1]["source_asset_id"], "EAHTdHfCiBo")

    def test_drip_schedule_duplicate_guard_and_200_row_zip_split(self) -> None:
        # 205 ready items + 1 blocked item
        assets = []
        for idx in range(205):
            assets.append({
                "source": "dreamstime",
                "sourceAssetId": str(1000 + idx),
                "title": f"Seamless botanical pattern #{idx} for printable stationery and branding design kits",
                "mediaUrl": f"https://thumbs.dreamstime.com/z/botanical-{1000 + idx}.jpg",
                "sourceUrl": f"https://www.dreamstime.com/illustration-{1000 + idx}",
                "keywords": ["botanical", "pattern"],
                "orderKey": idx,
            })
        assets.append({
            "source": "dreamstime",
            "sourceAssetId": "999999",
            "title": "Blocked blob preview",
            "mediaUrl": "blob:https://www.dreamstime.com/blocked",
            "mediaStatus": "blocked",
            "sourceUrl": "https://www.dreamstime.com/illustration-999999",
            "orderKey": 205,
        })

        batch = pinterest.import_batch(assets, source="dreamstime", board_name="Botanical / Patterns")
        self.assertEqual(batch["ready_count"], 205)
        self.assertEqual(batch["blocked_count"], 1)

        sched = pinterest.apply_drip_schedule(
            batch["id"],
            start_date="2026-12-10",
            pins_per_day=5,
            start_hour_utc=14,
            interval_minutes=60,
        )
        self.assertEqual(sched["scheduled_count"], 205)
        self.assertEqual(sched["batch"]["items"][0]["publish_date"], "2026-12-10T14:00:00")
        self.assertEqual(sched["batch"]["items"][5]["publish_date"], "2026-12-11T14:00:00")

        exported = pinterest.export_batch_csv(batch["id"], chunk_size=200, record_history=True)
        self.assertEqual(exported["total_rows"], 205)
        self.assertEqual(exported["part_count"], 2)
        self.assertEqual(exported["files"][0]["row_count"], 200)
        self.assertEqual(exported["files"][1]["row_count"], 5)

        reader = list(csv.reader(io.StringIO(exported["files"][0]["content"])))
        self.assertEqual(reader[0], pinterest.PINTEREST_CSV_HEADERS)
        self.assertLessEqual(len(reader[1][0]), 100)
        self.assertEqual(reader[1][6], "2026-12-10T14:00:00")

        zip_raw = pinterest.export_batch_zip_bytes(exported)
        with zipfile.ZipFile(io.BytesIO(zip_raw), "r") as zf:
            names = zf.namelist()
            self.assertEqual(len(names), 2)
            self.assertIn("Title,Media URL,Pinterest board", zf.read(names[0]).decode("utf-8-sig"))

        # Re-exporting with skip_duplicates=True now detects all 205 items as duplicates
        reloaded = pinterest.get_batch(batch["id"])
        self.assertTrue(reloaded["items"][0]["is_duplicate"])
        with self.assertRaises(ValueError):
            pinterest.export_batch_csv(batch["id"], skip_duplicates=True)

        pinterest.clear_export_history()
        self.assertEqual(len(pinterest.get_export_history()), 0)

    def test_gemini_optimizer_mocked_and_api_cors_bridge(self) -> None:
        # Preflight CORS allowed for chrome-extension:// origin, blocked for untrusted origin
        r_opt_ok = self.client.options(
            "/api/pinterest/import",
            headers={"Origin": "chrome-extension://abcdefghijklmnop"},
        )
        self.assertEqual(r_opt_ok.status_code, 204)
        self.assertEqual(r_opt_ok.headers.get("Access-Control-Allow-Origin"), "chrome-extension://abcdefghijklmnop")

        r_opt_bad = self.client.options(
            "/api/pinterest/import",
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(r_opt_bad.status_code, 403)
        self.assertNotIn("Access-Control-Allow-Origin", r_opt_bad.headers)

        # Import via HTTP bridge from extension
        r_imp = self.client.post(
            "/api/pinterest/import",
            headers={"Origin": "chrome-extension://abcdefghijklmnop"},
            json={
                "source": "adobe",
                "page_url": "https://stock.adobe.com/contributor/24681012/design-studio",
                "board_name": "Vector Icons",
                "assets": [
                    {
                        "source": "adobe",
                        "sourceAssetId": "500100",
                        "title": "Simple solar icon",
                        "mediaUrl": "https://as1.ftcdn.net/v2/jpg/05/00/10/00/1000_F_500100.jpg",
                        "sourceUrl": "https://stock.adobe.com/images/simple-solar-icon/500100",
                        "assetType": "Vector",
                        "keywords": ["solar", "icon"],
                    }
                ],
            },
        )
        self.assertEqual(r_imp.status_code, 201)
        self.assertEqual(r_imp.headers.get("Access-Control-Allow-Origin"), "chrome-extension://abcdefghijklmnop")
        batch_id = r_imp.get_json()["batch"]["id"]
        item_id = r_imp.get_json()["batch"]["items"][0]["id"]

        fake_ai_reply = (
            [
                {
                    "id": item_id,
                    "title": "Minimalist Solar Panel Vector Icon for Eco Branding Layouts",
                    "description": "Clean flat solar icon ready for sustainable web apps, infographics, and printable pitch decks.",
                    "keywords": ["solar energy", "eco icon", "minimalist vector", "clean energy"],
                    "suggested_board": "Vector Icons",
                }
            ],
            {"key_id": "k_1", "key_label": "Key 1", "model": "gemini-3.5-flash-lite"},
        )
        with mock.patch.object(pinterest, "call_gemini_json", return_value=fake_ai_reply):
            r_opt = self.client.post(
                f"/api/pinterest/batches/{batch_id}/optimize",
                json={"angle_hint": "sustainable design studios"},
            )
            self.assertEqual(r_opt.status_code, 200)
            data = r_opt.get_json()
            self.assertEqual(data["optimized_count"], 1)
            opt_item = data["batch"]["items"][0]
            self.assertTrue(opt_item["ai_optimized"])
            self.assertIn("Minimalist Solar Panel Vector Icon", opt_item["title"])
            self.assertIn("eco icon", opt_item["keywords"])

        # Download single CSV endpoint
        with self.client.post(
            f"/api/pinterest/batches/{batch_id}/download",
            json={"board_name": "Vector Icons", "record_history": True},
        ) as r_dl:
            self.assertEqual(r_dl.status_code, 200)
            self.assertIn("text/csv", r_dl.content_type)
            text = r_dl.data.decode("utf-8-sig")
            self.assertIn("Minimalist Solar Panel Vector Icon", text)

        # CSV import roundtrip endpoint
        r_csv_imp = self.client.post(
            "/api/pinterest/import-csv",
            json={"csv_text": r_dl.data.decode("utf-8-sig"), "name": "Reimported Batch"},
        )
        self.assertEqual(r_csv_imp.status_code, 201)
        self.assertEqual(r_csv_imp.get_json()["batch"]["total_count"], 1)


if __name__ == "__main__":
    unittest.main()
