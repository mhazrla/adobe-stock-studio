"""Unit tests for Adobe Stock metadata sanitizer, similarity check, flags, and CSV writers."""
from __future__ import annotations

import csv
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from studio import metadata


def _make_img(path: Path) -> Path:
    Image.new("RGB", (64, 64), (100, 150, 200)).save(path, "PNG")
    return path


class TestMetadataEngine(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.tmp = Path(self._td.name)

    def tearDown(self) -> None:
        self._td.cleanup()

    def test_clean_title_and_keywords(self) -> None:
        raw_title = "Nike AI generated 4K stock photo of solar rooftop house on Adobe Stock."
        cleaned = metadata.clean_title(raw_title)
        self.assertNotIn("Nike", cleaned)
        self.assertNotIn("4K", cleaned)
        self.assertNotIn("Adobe Stock", cleaned)
        self.assertFalse(cleaned.endswith("."))
        self.assertIn("solar rooftop house", cleaned.lower())

        kws = metadata.clean_keywords([
            "solar panel",
            "panel solar",  # duplicate signature
            "nike shoes",  # blocked brand
            "4k",  # blocked spam
            "ai generated",  # blocked AI term
            "green energy",
            "clean power",
            "too many words in one keyword phrase",  # > 3 words
        ])
        self.assertEqual(kws, ["solar panel", "green energy", "clean power"])

    def test_similarity_and_overused_terms(self) -> None:
        row_a = {
            "filename": "a.png",
            "title": "Minimalist solar house roof icon on clean white background",
            "keywords": ["solar", "house", "roof", "icon", "minimalist", "energy", "green", "eco", "clean", "power"],
        }
        row_b = {
            "filename": "b.png",
            "title": "Minimalist solar house roof illustration with bright blue sky",
            "keywords": ["solar", "house", "roof", "icon", "minimalist", "energy", "green", "eco", "clean", "power"],
        }
        sim = metadata.check_similarity(row_b, [row_a])
        self.assertFalse(sim["ok"])
        self.assertIn("opening", sim["flagged"][0]["reasons"])
        self.assertIn("top10", sim["flagged"][0]["reasons"])

        over = metadata.overused_terms([row_a, row_b])
        self.assertIn("minimalist", over["openings"])
        self.assertIn("solar", over["keywords"])

    def test_compute_adobe_flags_matrix(self) -> None:
        ai_people = metadata.compute_adobe_flags({
            "checkAiGenerated": True,
            "hasPeople": True,
            "hasProperty": False,
            "checkFictionalPeopleProperty": True,
            "ipRisk": "none",
        })
        self.assertTrue(ai_people["checkAiGenerated"])
        self.assertEqual(ai_people["checkFictional"], "yes")

        real_people = metadata.compute_adobe_flags({
            "checkAiGenerated": False,
            "hasPeople": True,
            "hasProperty": False,
            "checkFictionalPeopleProperty": False,
            "ipRisk": "none",
        })
        self.assertFalse(real_people["checkAiGenerated"])
        self.assertEqual(real_people["checkFictional"], "release")

        high_ip = metadata.compute_adobe_flags({
            "checkAiGenerated": True,
            "hasPeople": False,
            "hasProperty": True,
            "ipRisk": "high",
            "ipRiskNote": "Recognizable skyline landmark",
        })
        self.assertEqual(high_ip["checkFictional"], "warning")

        clean_icon = metadata.compute_adobe_flags({
            "checkAiGenerated": True,
            "hasPeople": False,
            "hasProperty": False,
            "checkFictionalPeopleProperty": False,
            "ipRisk": "none",
        })
        self.assertEqual(clean_icon["checkFictional"], "no")

    def test_batch_csv_edit_and_retry(self) -> None:
        img1 = _make_img(self.tmp / "a.png")
        img2 = _make_img(self.tmp / "b.png")
        out_dir = self.tmp / "meta_out"

        def fake_call(*, model, prompt, frame_parts, temperature):
            base_kw = [f"kw{i}" for i in range(1, 36)]
            if "a.png" in prompt or len(frame_parts) == 1:
                pass
            return {
                "title": "Warm ceramic coffee cup resting on sunlit wooden cafe table",
                "keywords": ["coffee cup", "wooden table", "morning cafe", "warm light", *base_kw],
                "category": 7,
                "checkAiGenerated": True,
                "aiReason": "Synthetic illustration texture visible.",
                "checkFictionalPeopleProperty": False,
                "fictionalReason": "No recognizable people or property.",
                "hasPeople": False,
                "hasProperty": False,
                "ipRisk": "none",
                "ipRiskNote": "",
            }

        idx_counter = {"n": 0}

        def fake_gen(filename, media_path, other_rows, *, model=None, hint=""):
            idx_counter["n"] += 1
            n = idx_counter["n"]
            return metadata.generate_one_meta(
                filename,
                media_path,
                other_rows,
                model=model,
                hint=hint,
                call_fn=lambda **kw: {
                    **fake_call(**kw),
                    "title": f"Unique commercial asset {n} showing handcrafted botanical design on clean studio backdrop",
                    "keywords": [f"unique{n}a", f"unique{n}b", f"unique{n}c", *[f"term{n}_{i}" for i in range(32)]],
                },
            )

        res = metadata.run_meta_batch([("a.png", img1), ("b.png", img2)], out_dir, gen_fn=fake_gen)
        self.assertEqual(len(res["failed"]), 0)
        self.assertEqual(len(res["rows"]), 2)

        with open(res["metadata_csv"], "r", encoding="utf-8-sig", newline="") as f:
            csv_rows = list(csv.reader(f))
        self.assertEqual(csv_rows[0], ["Filename", "Title", "Keywords", "Category", "Releases"])
        self.assertEqual(len(csv_rows), 3)

        with open(res["checklist_csv"], "r", encoding="utf-8-sig", newline="") as f:
            chk_rows = list(csv.reader(f))
        self.assertEqual(chk_rows[0][0], "Filename")
        self.assertEqual(chk_rows[0][1], "Check_AI_Generated")
        self.assertEqual(len(chk_rows), 3)

        # Inline edit updates CSV
        edited = metadata.update_meta_row(out_dir, "a.png", title="Updated clean editorial botanical motif", keywords="leaf, botanical, flat", category=14)
        self.assertEqual(edited["category"], 14)
        self.assertEqual(edited["keywords"], ["leaf", "botanical", "flat"])

        # Per-file retry updates row
        retried = metadata.retry_single_meta(
            out_dir,
            "b.png",
            img2,
            call_fn=lambda **kw: {
                **fake_call(**kw),
                "title": "Regenerated fresh sunrise mountain trail scene for travel campaign",
                "keywords": [f"trail{i}" for i in range(35)],
                "category": 21,
            },
        )
        self.assertEqual(retried["category"], 21)
        self.assertIn("mountain trail", retried["title"].lower())


if __name__ == "__main__":
    unittest.main()
