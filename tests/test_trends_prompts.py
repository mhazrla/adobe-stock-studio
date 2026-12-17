"""Unit tests for Trend Research and Prompt Studio modules."""
from __future__ import annotations

import datetime as dt
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from studio import prompts, trends


class TestTrendsAndPrompts(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.tmp = Path(self._td.name)
        self._p1 = mock.patch.object(trends, "TRENDS_HISTORY_FILE", self.tmp / "trends_history.json")
        self._p2 = mock.patch.object(prompts, "STYLES_FILE", self.tmp / "custom_styles.json")
        self._p3 = mock.patch.object(prompts, "HISTORY_FILE", self.tmp / "prompt_history.json")
        self._p1.start()
        self._p2.start()
        self._p3.start()

    def tearDown(self) -> None:
        self._p3.stop()
        self._p2.stop()
        self._p1.stop()
        self._td.cleanup()

    def test_seasonal_and_public_signals(self) -> None:
        ctx = trends.seasonal_context(dt.date(2026, 8, 15))
        self.assertIn("September", ctx)
        self.assertIn("October", ctx)
        self.assertIn("November", ctx)

        ok_sig = trends.collect_public_signals(
            seed="eco packaging",
            asset_type="vector",
            fetcher=lambda _url: json.dumps(["q", ["eco packaging icon", "sustainable box vector"]]),
        )
        self.assertTrue(ok_sig["live_ok"])
        self.assertEqual(ok_sig["source"], "google-suggest+gemini")
        self.assertEqual(len(ok_sig["suggestions"]), 2)

        def boom(_url):
            raise OSError("offline")

        fb_sig = trends.collect_public_signals(seed="solar", asset_type="video", fetcher=boom)
        self.assertFalse(fb_sig["live_ok"])
        self.assertEqual(fb_sig["source"], "gemini-seasonal-fallback")

    def test_research_trends_and_check_niche(self) -> None:
        fake_trends = {
            "trends": [
                {
                    "niche_title": "Generic Coffee Banner",
                    "theme_keyword": "coffee cup flat",
                    "recommended_asset": "vector",
                    "demand_score": 80,
                    "competition_level": "High",
                    "opportunity_score": 61,
                    "buyer_use_case": "Cafe promo flyers",
                    "visual_angle": "Isolated flat cup with right copy space",
                    "top_keywords": ["coffee cup", "cafe promo"],
                    "suggested_style_hint": "Flat Vector Trace-Ready",
                },
                {
                    "niche_title": "Nike Sneaker Banner",
                    "theme_keyword": "nike shoe promo",
                    "recommended_asset": "image",
                    "demand_score": 95,
                    "competition_level": "Low",
                    "opportunity_score": 99,
                    "buyer_use_case": "Sneaker ad",
                    "visual_angle": "Side profile",
                    "top_keywords": ["nike", "sneaker"],
                    "suggested_style_hint": "Clean Studio",
                },
                {
                    "niche_title": "Minimal Solar Energy Icons",
                    "theme_keyword": "minimal solar icons",
                    "recommended_asset": "vector",
                    "demand_score": 120,
                    "competition_level": "Low",
                    "opportunity_score": 88,
                    "buyer_use_case": "Clean energy web apps",
                    "visual_angle": "Flat two-tone cutout silhouettes",
                    "top_keywords": ["Solar Panel", "Green Energy", "Eco Icon"],
                    "suggested_style_hint": "Flat Vector Trace-Ready",
                },
            ]
        }
        with mock.patch.object(trends, "call_gemini_json", return_value=(fake_trends, {"model": "gemini-test", "key_label": "K1"})) as m_gem:
            sess = trends.research_trends(
                asset_type="vector",
                horizon="micro_niche",
                seed="solar",
                manual_keywords="clean energy\nsmart grid",
                count=5,
                fetcher=lambda _u: json.dumps(["q", ["solar vector"]]),
            )
        self.assertEqual(m_gem.call_args.kwargs.get("system_instruction"), trends.TREND_SYSTEM_INSTRUCTION)
        self.assertEqual(len(sess["trends"]), 2)
        self.assertEqual(sess["trends"][0]["niche_title"], "Minimal Solar Energy Icons")
        self.assertEqual(sess["trends"][0]["demand_score"], 100)
        self.assertEqual(sess["trends"][0]["top_keywords"], ["solar panel", "green energy", "eco icon"])
        self.assertEqual(len(trends.get_trends_history()), 1)

        with self.assertRaises(ValueError):
            trends.check_niche("   ")

        fake_check = {
            "query": "solar icons",
            "opportunity_score": 82,
            "demand_level": "High",
            "saturation_risk": "Low",
            "why_buyers_search": "Sustainability reports and dashboards",
            "underserved_angles": ["Isometric home battery", "Monoline grid meter"],
            "recommended_keywords": ["solar", "renewable", "battery"],
            "avoid_cliches": ["Glowing blue earth"],
            "recommended_asset": "vector",
        }
        with mock.patch.object(trends, "call_gemini_json", return_value=(fake_check, {"model": "gemini-test", "key_label": "K1"})) as m_chk:
            res = trends.check_niche("solar icons", asset_type="vector", fetcher=lambda _u: "")
        self.assertEqual(m_chk.call_args.kwargs.get("system_instruction"), trends.TREND_SYSTEM_INSTRUCTION)
        self.assertEqual(res["opportunity_score"], 82)
        self.assertEqual(res["recommended_asset"], "vector")

    def test_prompt_composition_styles_generation_and_export(self) -> None:
        self.assertEqual(prompts.compose_prompt("Flat vector of [SUBJECT].", "solar panel."), "Flat vector of solar panel.")
        self.assertEqual(
            prompts.final_prompt("Flat vector of [SUBJECT]", "wind turbine", "plain white background"),
            "Flat vector of wind turbine. plain white background",
        )

        created = prompts.save_custom_style("My Flat", "Crisp geometric ink style", asset_type="vector")
        self.assertIn("[SUBJECT]", created["description"])
        self.assertTrue(any(s["id"] == created["id"] for s in prompts.list_all_styles()))
        self.assertTrue(prompts.delete_custom_style(created["id"]))
        self.assertFalse(prompts.delete_custom_style("missing"))

        fake_items = {
            "items": [
                {"subject": "rooftop solar panel", "action": "static", "camera": "front", "lighting": "flat", "negative": "text"},
                {"subject": "rooftop solar panel", "action": "dup", "camera": "front", "lighting": "flat", "negative": "text"},
                {"subject": "compact home battery", "action": "static", "camera": "front", "lighting": "flat", "negative": "text"},
                {"subject": "electric bike charger", "action": "static", "camera": "front", "lighting": "flat", "negative": "text"},
                {"subject": "smart energy meter", "action": "static", "camera": "front", "lighting": "flat", "negative": "text"},
            ]
        }
        with mock.patch.object(prompts, "call_gemini_json", return_value=(fake_items, {"model": "gemini-test", "key_label": "K1"})):
            batch = prompts.generate_prompts(
                theme="green home",
                count=4,
                asset_type="vector",
                style_id="vecpreset:flat-adobe-icon",
                structured=True,
            )
        self.assertEqual(batch["count"], 4)
        self.assertEqual(len(prompts.list_prompt_history()), 1)

        # Plain text export
        txt_exp = prompts.export_prompts(batch["items"], fmt="txt", merge_n=0)
        self.assertEqual(txt_exp["part_count"], 1)
        self.assertEqual(len(txt_exp["files"][0]["content"].splitlines()), 4)

        # Chunked JSON export (merge_n=2 -> 2 parts of 2)
        for fmt in ("json_clean", "json_minimal", "json_strings", "json_scene"):
            exp = prompts.export_prompts(batch["items"], fmt=fmt, merge_n=2)
            self.assertEqual(exp["part_count"], 2)
            self.assertEqual(exp["files"][0]["count"], 2)
            parsed = json.loads(exp["files"][0]["content"])
            self.assertEqual(len(parsed), 2)

        raw_zip = prompts.export_prompts_zip_bytes(batch["items"], fmt="json_clean", merge_n=2)
        with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
            names = sorted(zf.namelist())
            self.assertEqual(names, ["flow_prompts_part_01.json", "flow_prompts_part_02.json"])

        self.assertTrue(prompts.delete_prompt_history(batch["id"]))

    def test_prompt_ip_and_similarity_guardrails(self) -> None:
        # 1. IP risk detector
        self.assertIn("iphone", prompts.check_prompt_ip_risk("Modern workspace with iPhone on desk"))
        self.assertIn("nike", prompts.check_prompt_ip_risk("Runner wearing Nike sneakers"))
        self.assertIn("studio ghibli", prompts.check_prompt_ip_risk("Forest cottage in Studio Ghibli style"))
        self.assertIn("in the style of", prompts.check_prompt_ip_risk("Landscape in the style of Van Gogh"))
        self.assertIn("van gogh", prompts.check_prompt_ip_risk("Landscape in the style of Van Gogh"))
        self.assertIn("pixar style", prompts.check_prompt_ip_risk("Cute robot in Pixar style"))
        self.assertIn("trending on artstation", prompts.check_prompt_ip_risk("Sci-fi city trending on ArtStation"))
        self.assertIn("eiffel tower", prompts.check_prompt_ip_risk("Sunset behind Eiffel Tower"))
        self.assertEqual(prompts.check_prompt_ip_risk("minimalist ceramic coffee mug on oak desk"), [])

        # 2. Anti-similarity detector (catches color swaps / minor tweaks, allows distinct subjects)
        self.assertIsNotNone(
            prompts.find_similar_subject(
                "blue ceramic coffee mug on wooden desk",
                ["red ceramic coffee mug on wooden desk"],
            )
        )
        self.assertIsNone(
            prompts.find_similar_subject(
                "fresh croissant on linen napkin",
                ["ceramic coffee mug on oak desk"],
            )
        )

        # 3. generate_prompts passes system_instruction, filters IP & duplicates, and checks history
        seen_sys: list[str | None] = []
        round1 = {
            "items": [
                {"subject": "cute Pikachu holding Starbucks cup"},
                {"subject": "forest cabin in the style of Studio Ghibli"},
                {"subject": "red ceramic pour over kettle on stone counter"},
                {"subject": "blue ceramic pour over kettle on stone counter"},
                {"subject": "overhead flat lay of roasted coffee beans on linen cloth"},
            ]
        }

        def fake_gemini(parts, **kwargs):
            seen_sys.append(kwargs.get("system_instruction"))
            if len(seen_sys) == 1:
                return round1, {"model": "gemini-test", "key_label": "K1"}
            return {"items": []}, {"model": "gemini-test", "key_label": "K1"}

        with mock.patch.object(prompts, "call_gemini_json", side_effect=fake_gemini):
            batch1 = prompts.generate_prompts(
                theme="coffee ritual with iPhone",
                count=5,
                asset_type="image",
                style_id="preset:cute-grainy-gouache",
                structured=False,
            )

        self.assertEqual(seen_sys[0], prompts.PROMPT_SYSTEM_INSTRUCTION)
        self.assertEqual(batch1["count"], 2)
        self.assertEqual(batch1["guard_stats"]["filtered_ip"], 2)
        self.assertEqual(batch1["guard_stats"]["filtered_similar"], 1)
        self.assertTrue(batch1["warnings"])
        self.assertIn("iphone", batch1["warnings"][0].lower())

        # Second batch on same theme should reject subjects already in history
        round2 = {
            "items": [
                {"subject": "green ceramic pour over kettle on stone counter"},
                {"subject": "steam rising from glass french press in morning sunlight"},
            ]
        }
        with mock.patch.object(
            prompts,
            "call_gemini_json",
            side_effect=[
                (round2, {"model": "gemini-test", "key_label": "K1"}),
                ({"items": []}, {"model": "gemini-test", "key_label": "K1"}),
            ],
        ):
            batch2 = prompts.generate_prompts(
                theme="coffee ritual",
                count=3,
                asset_type="image",
                style_id="preset:cute-grainy-gouache",
                structured=False,
            )
        self.assertEqual(batch2["count"], 1)
        self.assertEqual(batch2["guard_stats"]["filtered_similar"], 1)
        self.assertGreaterEqual(batch2["guard_stats"]["history_checked"], 2)
        self.assertEqual(
            batch2["items"][0]["subject"],
            "steam rising from glass french press in morning sunlight",
        )

    def test_expand_winning_asset_avoids_original_and_ip(self) -> None:
        with self.assertRaises(ValueError):
            prompts.expand_winning_asset(winning_title="   ")

        round1 = {
            "items": [
                {"subject": "minimalist flat wall calendar with pastel shapes"},
                {"subject": "iPhone calendar widget on desk"},
                {"subject": "weekly desk planner pad with geometric tabs"},
                {"subject": "project milestone timeline board for office"},
            ]
        }
        captured: list[dict] = []

        def fake_gemini(parts, **kwargs):
            captured.append({"parts": parts, "sys": kwargs.get("system_instruction")})
            if len(captured) == 1:
                return round1, {"model": "gemini-test", "key_label": "K1"}
            return {"items": []}, {"model": "gemini-test", "key_label": "K1"}

        with mock.patch.object(prompts, "call_gemini_json", side_effect=fake_gemini):
            batch = prompts.expand_winning_asset(
                winning_title="minimalist flat wall calendar with colorful shapes",
                winning_keywords="wall calendar, office planner, flat vector",
                expansion_strategy="adjacent_series",
                count=5,
                asset_type="vector",
                style_id="vecpreset:flat-adobe-icon",
            )

        self.assertEqual(batch["mode"], "expand_winner")
        self.assertEqual(batch["expansion_strategy"], "adjacent_series")
        self.assertEqual(captured[0]["sys"], prompts.PROMPT_SYSTEM_INSTRUCTION)
        self.assertIn("minimalist flat wall calendar with colorful shapes", captured[0]["parts"][0]["text"])
        self.assertEqual(batch["count"], 2)
        self.assertEqual(batch["guard_stats"]["filtered_similar"], 1)
        self.assertEqual(batch["guard_stats"]["filtered_ip"], 1)
        self.assertEqual(len(prompts.list_prompt_history()), 1)


if __name__ == "__main__":
    unittest.main()
