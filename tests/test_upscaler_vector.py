"""Unit and integration tests for Upscaler and Vector (Trace2EPS) engines."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

from studio import upscaler, vector
from studio.jobs import JobManager


def _make_sample_png(path: Path, size: tuple[int, int] = (240, 180), rgba: bool = False) -> Path:
    mode = "RGBA" if rgba else "RGB"
    bg = (255, 255, 255, 0) if rgba else (255, 255, 255)
    im = Image.new(mode, size, bg)
    draw = ImageDraw.Draw(im)
    w, h = size
    mx, my = max(2, w // 6), max(2, h // 6)
    ex, ey = max(4, w // 3), max(4, h // 3)
    draw.rectangle([mx, my, w - mx, h - my], fill=(240, 106, 56, 255) if rgba else (240, 106, 56))
    draw.ellipse([ex, ey, w - ex, h - ey], fill=(20, 184, 166, 255) if rgba else (20, 184, 166))
    im.save(path, "PNG")
    return path


class TestUpscalerAndVector(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.tmp = Path(self._td.name)

    def tearDown(self) -> None:
        self._td.cleanup()

    def test_adobe_stock_caps_and_preview_plan(self) -> None:
        # 1080p video at 4x would be 7680x4320 (33.18 MP) -> capped to 4K (3840x2160) under Adobe Stock
        vplan = upscaler.compute_planned_size(1920, 1080, is_video=True, scale=4.0, adobe_stock=True)
        self.assertTrue(vplan["clamped"])
        self.assertEqual(vplan["after"], (3840, 2160))
        self.assertFalse(vplan["exceeds_adobe_video"])

        # Large image at 4x capped to 80 MP under Adobe Stock
        iplan = upscaler.compute_planned_size(4000, 3000, is_video=False, scale=4.0, adobe_stock=True)
        self.assertTrue(iplan["clamped"])
        self.assertLessEqual(iplan["after"][0] * iplan["after"][1], upscaler.ADOBE_IMAGE_MAX_PIXELS)

        # Empty string max_mp should not crash
        ok_plan = upscaler.compute_planned_size(1000, 1000, is_video=False, scale=2.0, max_mp="", adobe_stock=True)
        self.assertEqual(ok_plan["after"], (2000, 2000))

        preview = upscaler.preview_plan(
            [
                {"name": "clip.mp4", "kind": "video", "width": 1920, "height": 1080},
                {"name": "bad.png", "kind": "image", "width": None, "height": None, "error": "Unreadable"},
            ],
            scale=4.0,
            adobe_stock=True,
        )
        self.assertEqual(preview[0]["status_code"], "capped")
        self.assertEqual(preview[0]["after_w"], 3840)
        self.assertEqual(preview[1]["status_code"], "error")

    def test_upscale_image_and_skip_on_error_batch(self) -> None:
        src = _make_sample_png(self.tmp / "icon.png", (120, 90), rgba=True)
        dst_png = self.tmp / "out" / "icon_2x.png"
        before, after = upscaler.upscale_image(src, dst_png, scale=2.0, sharpen=0.5, adobe_stock=True)
        self.assertEqual(before, (120, 90))
        self.assertEqual(after, (240, 180))
        self.assertTrue(dst_png.is_file())

        dst_jpg = self.tmp / "out" / "icon_hd.jpg"
        _, after_hd = upscaler.upscale_image(src, dst_jpg, scale=None, target_res="hd", adobe_stock=True)
        self.assertEqual(after_hd, (1920, 1080))
        self.assertTrue(dst_jpg.is_file())

        # Corrupt file alongside valid file should skip-on-error cleanly
        corrupt = self.tmp / "broken.png"
        corrupt.write_bytes(b"not a real png")
        jm = JobManager(jobs_dir=self.tmp / "jobs", max_workers=1)
        job = jm.create_job("upscale", "Test Batch", {"scale": 2.0, "adobe_stock": True})
        out_dir = self.tmp / "batch_out"
        succeeded = upscaler.run_upscale_batch(
            [
                ("icon.png", src, out_dir / "icon_2x.png"),
                ("broken.png", corrupt, out_dir / "broken_2x.png"),
            ],
            job_manager=jm,
            job_id=job["id"],
            params={"scale": 2.0, "max_mp": "", "adobe_stock": True},
        )
        self.assertEqual(len(succeeded), 1)
        updated = jm.get_job(job["id"])
        self.assertEqual(updated["succeeded_count"], 1)
        self.assertEqual(updated["failed_count"], 1)

    def test_vector_options_artboard_and_isolated_trace(self) -> None:
        self.assertEqual(vector.parse_color("#0f0"), (0, 255, 0))
        with self.assertRaises(ValueError):
            vector.parse_color("not-a-color")

        opts = vector.resolve_vector_opts({"artboard_mp": 16.0}, preset_id="line_art")
        self.assertEqual(opts["colors"], 4)
        self.assertEqual(opts["artboard_mp"], 16.0)

        svg_path = self.tmp / "art.svg"
        svg_path.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><path d="M0 0h400v400H0z"/></svg>', encoding="utf-8")
        w, h = vector.set_artboard(svg_path, 16.0)
        self.assertGreaterEqual(w * h, 16_000_000)

        # End-to-end isolated worker trace test on a small flat PNG
        src = _make_sample_png(self.tmp / "flat_logo.png", (180, 180), rgba=False)
        out_dir = self.tmp / "vec_out"
        spec = {
            "name": "flat_logo.png",
            "src": str(src),
            "svg": str(out_dir / "svg" / "flat_logo.svg"),
            "eps": str(out_dir / "eps" / "flat_logo.eps"),
            "jpg": str(out_dir / "jpg" / "flat_logo.jpg"),
            "opts": vector.resolve_vector_opts({"preview": True}, preset_id="adobe_flat"),
        }
        res = vector.run_vector_item_isolated(spec, timeout=180)
        if res["status"] == "error" and "CairoSVG unavailable" in (res.get("error") or ""):
            self.skipTest("Neither Inkscape nor native Cairo runtime available for EPS export in this environment")
        self.assertEqual(res["status"], "ok", f"Isolated vector worker failed: {res}")
        self.assertTrue(Path(spec["svg"]).is_file())
        self.assertTrue(Path(spec["eps"]).is_file())
        self.assertGreaterEqual(res["artboard_mp"], 15.9)
        self.assertTrue(vector.check_eps(Path(spec["eps"]))["valid"])


if __name__ == "__main__":
    unittest.main()
