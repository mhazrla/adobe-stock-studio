"""Vector tracing engine (PNG/JPG -> VTracer SVG -> Cleaner/Smooth -> 16MP Artboard -> EPS + JPG preview)."""
from __future__ import annotations

import gc
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from . import BASE_DIR
from .config import find_inkscape

IMG_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
ADOBE_VECTOR_MIN_PIXELS = 15_000_000

VECTOR_PRESETS: dict[str, dict] = {
    "adobe_flat": {
        "name": "Adobe Stock Flat Vector (16 MP)",
        "description": "Clean cutout shapes, border smoothing, 16 MP lossless artboard, JPG preview.",
        "scale": "auto",
        "colors": 0,
        "flat": 5.0,
        "texture": 150,
        "speckle": 3,
        "hierarchical": "cutout",
        "color_precision": 5,
        "layer_diff": 24,
        "corner": 60,
        "length": 4.0,
        "splice": 45,
        "precision": 3,
        "clean": True,
        "smooth": True,
        "artboard_mp": 16.0,
        "bg": "#ffffff",
        "engine": "auto",
        "preview": True,
        "preview_quality": 95,
    },
    "detailed": {
        "name": "Detailed Illustration Vector",
        "description": "Preserves finer tonal gradients and tiny shapes before 16 MP EPS export.",
        "scale": "auto",
        "colors": 0,
        "flat": 2.0,
        "texture": 40,
        "speckle": 2,
        "hierarchical": "cutout",
        "color_precision": 6,
        "layer_diff": 16,
        "corner": 55,
        "length": 3.5,
        "splice": 40,
        "precision": 3,
        "clean": True,
        "smooth": True,
        "artboard_mp": 16.0,
        "bg": "#ffffff",
        "engine": "auto",
        "preview": True,
        "preview_quality": 95,
    },
    "line_art": {
        "name": "Minimal Line Art",
        "description": "Reduced palette and strong smoothing for icons, emblems, and line artwork.",
        "scale": "auto",
        "colors": 4,
        "flat": 8.0,
        "texture": 150,
        "speckle": 4,
        "hierarchical": "cutout",
        "color_precision": 4,
        "layer_diff": 28,
        "corner": 60,
        "length": 4.0,
        "splice": 45,
        "precision": 3,
        "clean": True,
        "smooth": True,
        "artboard_mp": 16.0,
        "bg": "#ffffff",
        "engine": "auto",
        "preview": True,
        "preview_quality": 95,
    },
}


def parse_color(value: str | tuple | list) -> tuple[int, int, int]:
    if isinstance(value, (tuple, list)) and len(value) == 3:
        return int(value[0]), int(value[1]), int(value[2])
    s = str(value or "#ffffff").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if not re.fullmatch(r"[0-9a-fA-F]{6}", s):
        raise ValueError(f"Invalid hex color: {value!r}")
    return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)


def resolve_vector_opts(opts: dict | None = None, preset_id: str = "adobe_flat") -> dict:
    base = dict(VECTOR_PRESETS.get(preset_id, VECTOR_PRESETS["adobe_flat"]))
    if opts:
        for k, v in opts.items():
            if v is not None and v != "":
                base[k] = v
    base["bg_rgb"] = list(parse_color(base.get("bg", "#ffffff")))
    base["colors"] = int(base.get("colors", 0))
    base["flat"] = float(base.get("flat", 5.0))
    base["texture"] = int(base.get("texture", 150))
    base["speckle"] = int(base.get("speckle", 3))
    base["color_precision"] = int(base.get("color_precision", 5))
    base["layer_diff"] = int(base.get("layer_diff", 24))
    base["corner"] = int(base.get("corner", 60))
    base["length"] = float(base.get("length", 4.0))
    base["splice"] = int(base.get("splice", 45))
    base["precision"] = int(base.get("precision", 3))
    base["artboard_mp"] = float(base.get("artboard_mp", 16.0))
    base["preview_quality"] = int(base.get("preview_quality", 95))
    base["clean"] = bool(base.get("clean", True))
    base["smooth"] = bool(base.get("smooth", True))
    base["preview"] = bool(base.get("preview", True))
    if not base.get("inkscape_path"):
        base["inkscape_path"] = find_inkscape() or ""
    return base


class _InkLock:
    """Inter-process lock preventing Inkscape DBus collisions on Windows/Linux."""

    def __enter__(self):
        self.f = open(os.path.join(tempfile.gettempdir(), "studio_inkscape.lock"), "a+b")
        if os.name == "nt":
            import msvcrt

            while True:
                try:
                    self.f.seek(0)
                    msvcrt.locking(self.f.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    time.sleep(0.25)
        else:
            import fcntl

            fcntl.flock(self.f, fcntl.LOCK_EX)
        return self

    def __exit__(self, *args):
        try:
            if os.name == "nt":
                import msvcrt

                self.f.seek(0)
                msvcrt.locking(self.f.fileno(), msvcrt.LK_UNLCK, 1)
        finally:
            self.f.close()


def prepare_image(src: Path, dst: Path, scale: str | float, bg: tuple[int, int, int], colors: int, flat: float = 0.0, texture: int = 0) -> dict:
    from PIL import Image, ImageOps

    with Image.open(src) as orig:
        orig.load()
        im = ImageOps.exif_transpose(orig)
        has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        if has_alpha:
            im = im.convert("RGBA")
            canvas = Image.new("RGB", im.size, bg)
            canvas.paste(im, mask=im.split()[-1])
            im = canvas
        else:
            im = im.convert("RGB")
        w, h = im.size
        factor = (2.0 if max(w, h) < 1200 else 1.0) if str(scale).lower() == "auto" else float(scale)
        if factor != 1.0:
            im = im.resize((max(1, round(w * factor)), max(1, round(h * factor))), Image.Resampling.LANCZOS)
        if flat and flat > 0:
            from .vector_flatten import flatten_colors

            im = flatten_colors(im, delta=flat, tex_area=texture)
        if colors and colors >= 2:
            im = im.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
        im.save(dst, "PNG")
        return {"src_size": (w, h), "work_size": im.size, "scale": factor, "alpha": has_alpha}


def run_vtracer(png: Path, svg: Path, opts: dict, factor: float = 1.0) -> None:
    import vtracer

    speckle = max(1, round(int(opts.get("speckle", 3)) * factor))
    hierarchical = opts.get("hierarchical", "cutout")
    color_precision = int(opts.get("color_precision", 5))
    layer_diff = int(opts.get("layer_diff", 24))
    corner = int(opts.get("corner", 60))
    length = float(opts.get("length", 4.0))
    splice = int(opts.get("splice", 45))
    precision = int(opts.get("precision", 3))

    if hasattr(vtracer, "Config") and hasattr(vtracer, "convert_file"):
        cfg = vtracer.Config(
            clustering="color-cluster",
            hierarchical=hierarchical,
            mode="spline",
            filter_speckle=speckle,
            color_precision=color_precision,
            layer_difference=layer_diff,
            corner_threshold=corner,
            length_threshold=length,
            max_iterations=10,
            splice_threshold=splice,
            path_precision=precision,
            optimize=0,
        )
        vtracer.convert_file(str(png), str(svg), config=cfg)
    else:
        kw = dict(
            colormode="color",
            hierarchical=hierarchical,
            mode="spline",
            filter_speckle=speckle,
            color_precision=color_precision,
            layer_difference=layer_diff,
            corner_threshold=corner,
            length_threshold=length,
            max_iterations=10,
            splice_threshold=splice,
            path_precision=precision,
        )
        try:
            vtracer.convert_image_to_svg_py(str(png), str(svg), **kw)
        except TypeError:
            vtracer.convert_image_to_svg_py(str(png), str(svg), colormode="color", hierarchical=hierarchical)
    if not svg.is_file() or svg.stat().st_size < 50:
        raise RuntimeError("VTracer did not produce a valid SVG file.")


def set_artboard(svg: Path, target_mp: float) -> tuple[int, int]:
    txt = svg.read_text(encoding="utf-8")
    m = re.search(r"<svg\b[^>]*>", txt)
    if not m:
        raise RuntimeError("SVG root tag not found.")
    tag = m.group(0)
    num = lambda a: (lambda mm: float(mm.group(1)) if mm else None)(re.search(rf'\b{a}="([\d.]+)', tag))
    w, h = num("width"), num("height")
    vb = re.search(r'viewBox="([^"]+)"', tag)
    if vb:
        _, _, vw, vh = [float(x) for x in vb.group(1).replace(",", " ").split()]
        tag_vb = ""
    else:
        vw, vh = w, h
        tag_vb = f' viewBox="0 0 {vw:g} {vh:g}"'
    if not (vw and vh):
        raise RuntimeError("Could not read SVG dimensions.")
    f = max(1.0, (target_mp * 1e6 / (vw * vh)) ** 0.5)
    W, H = int(-(-vw * f // 1)), int(-(-vh * f // 1))
    new = re.sub(r'\bwidth="[^"]*"', f'width="{W}pt"', tag, 1)
    new = re.sub(r'\bheight="[^"]*"', f'height="{H}pt"', new, 1)
    if not vb:
        new = new[:-1] + tag_vb + ">"
    svg.write_text(txt.replace(tag, new, 1), encoding="utf-8")
    return W, H


def svg_to_eps_inkscape(exe: str, svg: Path, eps: Path, timeout: int = 300, tries: int = 3) -> None:
    cmd = [exe, str(svg), "--export-type=eps", f"--export-filename={eps}"]
    last = ""
    for attempt in range(tries):
        eps.unlink(missing_ok=True)
        with _InkLock():
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        if res.returncode == 0 and eps.is_file() and eps.stat().st_size >= 100:
            return
        tail = (res.stderr or res.stdout or "").strip().splitlines()[-3:]
        last = f"Inkscape failed (code {res.returncode}): {' | '.join(tail)[:300]}"
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(last)


def _fix_cairo_bbox(svg: Path, eps: Path) -> None:
    head = svg.read_text(encoding="utf-8", errors="ignore")[:600]
    m = re.search(r'width="([\d.]+)(pt|px)?"\s+height="([\d.]+)(pt|px)?"', head)
    if not m:
        return
    k = 1.0 if m.group(2) == "pt" else 0.75
    w, h = round(float(m.group(1)) * k), round(float(m.group(3)) * k)
    data = eps.read_bytes()
    data = re.sub(rb"%%BoundingBox:[^\r\n]*", b"%%%%BoundingBox: 0 0 %d %d" % (w, h), data, count=1)
    data = re.sub(rb"%%PageBoundingBox:[^\r\n]*", b"%%%%PageBoundingBox: 0 0 %d %d" % (w, h), data, count=1)
    data = re.sub(rb"q [\d.]+ [\d.]+ [\d.]+ [\d.]+ rectclip", b"q 0 0 %d %d rectclip" % (w, h), data, count=1)
    eps.write_bytes(data)


def svg_to_eps_cairo(svg: Path, eps: Path) -> None:
    try:
        import cairosvg
    except Exception as exc:
        raise RuntimeError(f"CairoSVG unavailable ({exc}). Install Inkscape or configure its path in Settings.") from exc
    cairosvg.svg2eps(url=str(svg), write_to=str(eps))
    _fix_cairo_bbox(svg, eps)


def make_preview_jpg(
    exe: str | None,
    svg: Path,
    jpg: Path,
    size: tuple[int, int],
    quality: int = 95,
    *,
    thumb_jpg: Path | None = None,
    thumb_max: int = 1600,
) -> str:
    from PIL import Image

    png = jpg.with_suffix(".tmp.png")
    jpg.parent.mkdir(parents=True, exist_ok=True)
    ok = False
    try:
        if exe:
            base_cmd = [
                exe, str(svg), "--export-type=png", f"--export-filename={png}",
                f"--export-width={size[0]}", f"--export-height={size[1]}",
                "--export-background=white", "--export-background-opacity=1",
            ]
            for attempt in range(3):
                cmd = base_cmd + (["--export-png-antialias=3"] if attempt == 0 else [])
                with _InkLock():
                    res = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                if res.returncode == 0 and png.is_file():
                    ok = True
                    break
                time.sleep(1.5 * (attempt + 1))
        if not ok:
            import cairosvg

            cairosvg.svg2png(url=str(svg), write_to=str(png), output_width=size[0], output_height=size[1], background_color="white")
        with Image.open(png) as im:
            rgb = im.convert("RGB")
            rgb.save(jpg, "JPEG", quality=quality, optimize=True, subsampling=0)
            if thumb_jpg is not None:
                thumb_jpg.parent.mkdir(parents=True, exist_ok=True)
                thumb = rgb.copy()
                thumb.thumbnail((thumb_max, thumb_max), Image.Resampling.LANCZOS)
                thumb.save(thumb_jpg, "JPEG", quality=88, optimize=True)
    finally:
        png.unlink(missing_ok=True)
    return f"{size[0]}x{size[1]}"


def check_svg(svg: Path) -> dict:
    txt = svg.read_text(encoding="utf-8", errors="ignore")
    return {"paths": len(re.findall(r"<path\b", txt)), "has_image": "<image" in txt}


def check_eps(eps: Path) -> dict:
    data = eps.read_bytes()
    head = data[:4096]
    ok_head = head.startswith(b"%!PS-Adobe") and b"%%BoundingBox" in head
    body = re.sub(rb"%%BeginProlog\b.*?%%EndProlog", b"", data, flags=re.S)
    raster_tokens = (
        b"ASCII85Decode",
        b"DCTDecode",
        b"%%BeginBinary",
        b"colorimage",
        b"imagemask",
        b"/ImageType",
        b"cairo_image",
        b"cairo_imagemask",
    )
    raster = any(t in body for t in raster_tokens)
    return {"valid": ok_head, "raster": raster, "kb": len(data) // 1024}


def check_adobe_preflight(
    *,
    svg_info: dict,
    eps_info: dict,
    artboard: tuple[int, int] | list[int] | None,
    jpg_path: Path | None = None,
    preview_expected: bool = True,
) -> dict:
    """Validate Adobe Stock vector submission requirements (pure vector + >= 15 MP artboard & JPG)."""
    no_svg_raster = not bool(svg_info.get("has_image"))
    no_eps_raster = bool(eps_info.get("valid")) and not bool(eps_info.get("raster"))

    art_px = 0
    if artboard and len(artboard) >= 2 and int(artboard[0]) > 0 and int(artboard[1]) > 0:
        art_px = int(artboard[0]) * int(artboard[1])
    artboard_min_15mp = art_px >= ADOBE_VECTOR_MIN_PIXELS

    jpg_px = 0
    if jpg_path and Path(jpg_path).is_file():
        try:
            from PIL import Image

            with Image.open(jpg_path) as im:
                jw, jh = im.size
            jpg_px = int(jw) * int(jh)
        except Exception:
            jpg_px = 0

    jpg_min_15mp: bool | None = None if not preview_expected else (jpg_px >= ADOBE_VECTOR_MIN_PIXELS)

    issues: list[str] = []
    if not no_svg_raster:
        issues.append("SVG contains embedded <image> bitmap")
    if not eps_info.get("valid"):
        issues.append("Invalid EPS header or BoundingBox")
    elif eps_info.get("raster"):
        issues.append("EPS contains embedded raster/bitmap data")
    if not artboard_min_15mp:
        issues.append(f"Artboard is {art_px / 1e6:.1f} MP (Adobe Stock requires >= 15.0 MP)")
    if preview_expected and not jpg_min_15mp:
        if jpg_px <= 0:
            issues.append("JPG preview missing (Adobe Stock requires >= 15.0 MP)")
        else:
            issues.append(f"JPG preview is {jpg_px / 1e6:.1f} MP (Adobe Stock requires >= 15.0 MP)")

    return {
        "ready": len(issues) == 0,
        "has_raster": (not no_svg_raster) or bool(eps_info.get("raster")),
        "checks": {
            "no_svg_raster": no_svg_raster,
            "no_eps_raster": no_eps_raster,
            "artboard_min_15mp": artboard_min_15mp,
            "jpg_min_15mp": jpg_min_15mp,
        },
        "issues": issues,
    }


def process_one(job: dict) -> dict:
    """Trace one raster image to cleaned SVG, high-res EPS artboard, and JPG preview."""
    src = Path(job["src"])
    raw_opts = job.get("opts") or {}
    opts = resolve_vector_opts(raw_opts, preset_id=str(raw_opts.get("preset_id") or "adobe_flat"))
    out_svg = Path(job["svg"])
    out_eps = Path(job["eps"])
    out_jpg = Path(job["jpg"]) if job.get("jpg") else (out_eps.parent.parent / "jpg" / (out_eps.stem + ".jpg"))
    t0 = time.time()
    res: dict = {
        "name": job.get("name") or src.name,
        "stem": out_eps.stem,
        "status": "ok",
        "notes": [],
        "warnings": [],
        "engine": None,
        "svg": str(out_svg),
        "eps": str(out_eps),
        "jpg": "",
    }
    try:
        out_svg.parent.mkdir(parents=True, exist_ok=True)
        out_eps.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="studio_vec_") as td_str:
            td = Path(td_str)
            work_png = td / "work.png"
            raw_svg = td / "raw.svg"
            info = prepare_image(
                src,
                work_png,
                opts["scale"],
                tuple(opts["bg_rgb"]),
                opts["colors"],
                opts["flat"],
                opts["texture"],
            )
            res["src_size"] = list(info["src_size"])
            res["notes"].append(f"{info['src_size'][0]}x{info['src_size'][1]} -> {info['work_size'][0]}x{info['work_size'][1]}")
            run_vtracer(work_png, raw_svg, opts, info["scale"])

            if opts["clean"]:
                from . import vector_cleaner

                vector_cleaner.SMOOTH = bool(opts.get("smooth", True))
                stats = vector_cleaner.clean_svg(raw_svg, out_svg, log=lambda *_: None) or {}
                if stats:
                    res["cleaner"] = stats
                    res["notes"].append("cleaner: " + ", ".join(f"{k}={v}" for k, v in stats.items()))
            else:
                shutil.copyfile(raw_svg, out_svg)

        art_size: tuple[int, int] | None = None
        if opts.get("artboard_mp", 0) > 0:
            W, H = set_artboard(out_svg, float(opts["artboard_mp"]))
            art_size = (W, H)
            res["artboard"] = [W, H]
            res["artboard_mp"] = round((W * H) / 1e6, 2)
            res["notes"].append(f"artboard {W}x{H} ({res['artboard_mp']:.1f} MP)")

        sv = check_svg(out_svg)
        res["paths"] = sv["paths"]

        engine = opts.get("engine", "auto")
        exe = opts.get("inkscape_path") or find_inkscape()
        if engine in ("auto", "inkscape") and exe:
            try:
                svg_to_eps_inkscape(exe, out_svg, out_eps)
                res["engine"] = "inkscape"
            except Exception as exc:
                if engine == "inkscape":
                    raise
                res["notes"].append(f"Inkscape fallback to CairoSVG: {exc}")
        elif engine == "inkscape":
            raise RuntimeError("Inkscape executable not found. Configure path in Settings.")

        if res["engine"] is None:
            svg_to_eps_cairo(out_svg, out_eps)
            res["engine"] = "cairo"

        if opts.get("preview", True) and art_size:
            try:
                pw, ph = art_size
                out_thumb = Path(job["web_thumb"]) if job.get("web_thumb") else None
                make_preview_jpg(
                    exe,
                    out_svg,
                    out_jpg,
                    (pw, ph),
                    int(opts.get("preview_quality", 95)),
                    thumb_jpg=out_thumb,
                    thumb_max=1600,
                )
                res["jpg"] = str(out_jpg)
                res["jpg_size"] = [pw, ph]
                res["jpg_mp"] = round((pw * ph) / 1e6, 2)
                if out_thumb and out_thumb.is_file():
                    res["web_thumb"] = str(out_thumb)
                res["notes"].append(f"JPG preview {pw}x{ph} ({res['jpg_mp']:.1f} MP)")
            except Exception as exc:  # noqa: BLE001
                res["warnings"].append(f"Preview JPG failed: {exc}")

        ev = check_eps(out_eps)
        res["eps_kb"] = ev["kb"]
        if not ev["valid"]:
            raise RuntimeError("Invalid EPS file (missing %!PS-Adobe header or BoundingBox).")

        preflight = check_adobe_preflight(
            svg_info=sv,
            eps_info=ev,
            artboard=art_size,
            jpg_path=(out_jpg if res.get("jpg") else None),
            preview_expected=bool(opts.get("preview", True)),
        )
        res["preflight"] = preflight
        if preflight["has_raster"]:
            msg = "Adobe Stock Pre-Flight failed: " + "; ".join(preflight["issues"])
            res["status"] = "error"
            res["error"] = msg
            res["notes"].append(msg)
        elif not preflight["ready"]:
            for iss in preflight["issues"]:
                if iss not in res["warnings"] and not (
                    iss.startswith("JPG preview missing")
                    and any(w.startswith("Preview JPG failed:") for w in res["warnings"])
                ):
                    res["warnings"].append(iss)
    except Exception as exc:  # noqa: BLE001
        res["status"] = "error"
        res["error"] = str(exc)
        res["notes"].append(str(exc))
    res["sec"] = round(time.time() - t0, 2)
    return res


def run_vector_item_isolated(job_spec: dict, *, python_exe: str | None = None, timeout: int = 600) -> dict:
    """Execute trace conversion in a fresh Python subprocess so native crashes never kill the server."""
    py = python_exe or sys.executable
    with tempfile.TemporaryDirectory(prefix="studio_vec_spec_") as td:
        spec_path = Path(td) / "spec.json"
        out_path = Path(td) / "result.json"
        spec_path.write_text(json.dumps(job_spec, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [py, "-m", "studio.vector_worker", str(spec_path), str(out_path)],
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        if out_path.is_file():
            try:
                data = json.loads(out_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
        err = (proc.stderr or proc.stdout or f"worker exited with code {proc.returncode}").strip()
        return {
            "name": job_spec.get("name") or Path(job_spec["src"]).name,
            "stem": Path(job_spec["eps"]).stem,
            "status": "error",
            "error": err[-400:],
            "warnings": [],
            "notes": [err[-400:]],
        }


def run_vector_batch(
    items: list[tuple[str, Path]],
    out_dir: Path,
    *,
    job_manager,
    job_id: str,
    opts: dict,
) -> list[tuple[str, Path]]:
    """Run vector tracing batch via isolated subprocess workers."""
    out_dir = Path(out_dir)
    svg_dir = out_dir / "svg"
    eps_dir = out_dir / "eps"
    jpg_dir = out_dir / "jpg"
    orig_dir = out_dir / "source_thumbs"
    web_thumb_dir = out_dir / "web_thumbs"
    for d in (svg_dir, eps_dir, jpg_dir, orig_dir, web_thumb_dir):
        d.mkdir(parents=True, exist_ok=True)

    resolved_opts = resolve_vector_opts(opts, preset_id=str(opts.get("preset_id") or "adobe_flat"))
    total = len(items)
    succeeded: list[tuple[str, Path]] = []
    job_manager.update_job(job_id, progress_total=total, progress_done=0, stage=f"Vectorizing 0/{total}")

    for idx, (display_name, src_path) in enumerate(items, start=1):
        stem = Path(display_name).stem
        out_svg = svg_dir / f"{stem}.svg"
        out_eps = eps_dir / f"{stem}.eps"
        out_jpg = jpg_dir / f"{stem}.jpg"
        # Save small source copy inside output_dir/source_thumbs for before/after web preview
        try:
            from PIL import Image, ImageOps

            with Image.open(src_path) as im:
                thumb = ImageOps.exif_transpose(im).convert("RGB")
                thumb.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
                thumb.save(orig_dir / f"{stem}.jpg", "JPEG", quality=88)
        except Exception:
            pass

        spec = {
            "name": display_name,
            "src": str(src_path),
            "svg": str(out_svg),
            "eps": str(out_eps),
            "jpg": str(out_jpg),
            "web_thumb": str(web_thumb_dir / f"{stem}.jpg"),
            "opts": resolved_opts,
        }
        res = run_vector_item_isolated(spec)
        if res.get("status") == "ok":
            pf = res.get("preflight") or {}
            pf_note = "Adobe Ready" if pf.get("ready") else (
                "Preflight issues: " + "; ".join(pf.get("issues") or []) if pf else "OK"
            )
            job_manager.upsert_item(job_id, {
                "name": display_name,
                "stem": stem,
                "output_name": out_eps.name,
                "output_path": str(out_eps),
                "svg_path": str(out_svg),
                "jpg_path": res.get("jpg") or "",
                "jpg_size": res.get("jpg_size"),
                "jpg_mp": res.get("jpg_mp"),
                "web_thumb": res.get("web_thumb") or "",
                "source_thumb": str(orig_dir / f"{stem}.jpg"),
                "status": "ok",
                "paths": res.get("paths"),
                "eps_kb": res.get("eps_kb"),
                "artboard": res.get("artboard"),
                "artboard_mp": res.get("artboard_mp"),
                "engine": res.get("engine"),
                "preflight": res.get("preflight"),
                "warnings": res.get("warnings", []),
                "sec": res.get("sec"),
            })
            job_manager.append_log(
                job_id,
                f"[{idx}/{total}] OK {display_name} -> {out_eps.name} ({res.get('eps_kb', '?')} KB, {res.get('engine')}, {pf_note}, {res.get('sec')}s)",
            )
            succeeded.append((out_eps.name, out_eps))
        else:
            job_manager.upsert_item(job_id, {
                "name": display_name,
                "stem": stem,
                "status": "error",
                "preflight": res.get("preflight"),
                "error": res.get("error") or "Vector conversion failed",
            })
            job_manager.append_log(job_id, f"[{idx}/{total}] FAILED {display_name}: {res.get('error')}")
        gc.collect()
        job_manager.update_job(job_id, progress_done=idx, stage=f"Vectorizing {idx}/{total}")

    return succeeded
