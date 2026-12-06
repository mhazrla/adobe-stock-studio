"""Local image and video upscaling engine (Pillow Lanczos + FFmpeg)."""
from __future__ import annotations

import gc
import io
import json
import math
import os
import shutil
import subprocess
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageOps, UnidentifiedImageError

EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}
VIDEO_EXTENSIONS = {".mp4", ".mkv", ".mov", ".avi", ".webm"}
FORMATS = {
    ".png": "PNG",
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".webp": "WEBP",
    ".bmp": "BMP",
    ".tif": "TIFF",
    ".tiff": "TIFF",
}
MAX_PIXELS = 80_000_000
ADOBE_VIDEO_MAX_PIXELS = 3840 * 2160
ADOBE_IMAGE_MAX_PIXELS = MAX_PIXELS

RESOLUTION_PRESETS: dict[str, tuple[int, int]] = {
    "hd": (1920, 1080),
    "2k": (2560, 1440),
    "4k": (3840, 2160),
    "8k": (7680, 4320),
}


def output_size(width: int, height: int, scale: float) -> tuple[int, int]:
    scaled_w, scaled_h = width * scale, height * scale
    if not math.isfinite(scaled_w * scaled_h) or scaled_w * scaled_h > MAX_PIXELS:
        raise ValueError("Output exceeds the 80-megapixel limit; use a smaller scale.")
    return max(1, round(scaled_w)), max(1, round(scaled_h))


def compute_planned_size(
    width: int,
    height: int,
    *,
    is_video: bool,
    scale: float | None = None,
    target_res: str | None = None,
    max_mp: float | None = None,
    adobe_stock: bool = False,
) -> dict:
    """Compute requested and Adobe-Stock-capped output dimensions + megapixel stats."""
    cap = MAX_PIXELS
    if adobe_stock:
        cap = min(cap, ADOBE_VIDEO_MAX_PIXELS if is_video else ADOBE_IMAGE_MAX_PIXELS)
    if max_mp not in (None, ""):
        cap = min(cap, max(1, int(round(float(max_mp) * 1_000_000))))

    if target_res:
        if target_res not in RESOLUTION_PRESETS:
            raise ValueError(f"Unsupported target preset: {target_res}")
        req_w, req_h = RESOLUTION_PRESETS[target_res]
        exact = True
    elif scale is not None:
        scaled_w = width * float(scale)
        scaled_h = height * float(scale)
        if not math.isfinite(scaled_w * scaled_h):
            raise ValueError("Output dimensions are not finite.")
        req_w = max(1, round(scaled_w))
        req_h = max(1, round(scaled_h))
        if is_video:
            req_w += req_w % 2
            req_h += req_h % 2
        exact = False
    else:
        raise ValueError("Either scale or target_res must be provided.")

    req_pixels = req_w * req_h
    if req_pixels <= cap:
        out_w, out_h = req_w, req_h
        clamped = False
    elif adobe_stock or max_mp is not None:
        if (
            target_res
            and is_video
            and adobe_stock
            and cap >= ADOBE_VIDEO_MAX_PIXELS
            and req_w * 2160 == req_h * 3840
        ):
            out_w, out_h = 3840, 2160
        else:
            factor = math.sqrt(cap / req_pixels)
            min_dim = 2 if is_video else 1
            out_w = max(min_dim, int(math.floor(req_w * factor)))
            out_h = max(min_dim, int(math.floor(req_h * factor)))
            if is_video:
                out_w = max(2, out_w - (out_w % 2))
                out_h = max(2, out_h - (out_h % 2))
                step = 2
            else:
                step = 1
            while out_w * out_h > cap and (out_w > min_dim or out_h > min_dim):
                if out_w >= out_h and out_w - step >= min_dim:
                    out_w -= step
                elif out_h - step >= min_dim:
                    out_h -= step
                else:
                    break
        clamped = True
    else:
        raise ValueError("Output exceeds the 80-megapixel limit; use a smaller scale or target.")

    after_pixels = out_w * out_h
    return {
        "before": (width, height),
        "before_mp": (width * height) / 1_000_000,
        "requested": (req_w, req_h),
        "requested_mp": req_pixels / 1_000_000,
        "after": (out_w, out_h),
        "after_mp": after_pixels / 1_000_000,
        "cap_pixels": cap,
        "cap_mp": cap / 1_000_000,
        "clamped": clamped,
        "exceeds_adobe_video": is_video and after_pixels > ADOBE_VIDEO_MAX_PIXELS,
        "exceeds_adobe_image": (not is_video) and after_pixels > 100_000_000,
        "exact": exact,
    }


def _color_distance(a: tuple[int, ...], b: tuple[int, ...]) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def _background_color(image: Image.Image) -> tuple[int, int, int]:
    width, height = image.size
    border_colors = []
    step = max(1, min(width, height) // 20)
    for x in range(0, width, step):
        border_colors.append(image.getpixel((x, 0)))
        border_colors.append(image.getpixel((x, height - 1)))
    for y in range(0, height, step):
        border_colors.append(image.getpixel((0, y)))
        border_colors.append(image.getpixel((width - 1, y)))
    opaque = [c for c in border_colors if len(c) >= 4 and c[3] > 128] or border_colors
    buckets: dict[tuple[int, int, int], int] = {}
    for px in opaque:
        r, g, b = px[0], px[1], px[2]
        key = (r // 32 * 32, g // 32 * 32, b // 32 * 32)
        buckets[key] = buckets.get(key, 0) + 1
    if not buckets:
        return (0, 0, 0)
    best = max(buckets.items(), key=lambda kv: kv[1])[0]
    return (min(255, best[0] + 16), min(255, best[1] + 16), min(255, best[2] + 16))


def remove_background_pil(image: Image.Image, tolerance: float = 40.0) -> Image.Image:
    oriented = ImageOps.exif_transpose(image)
    width, height = oriented.size
    work = oriented.convert("RGBA")
    bg_color = _background_color(work)
    seeds: list[tuple[int, int]] = []
    for x in range(width):
        seeds.append((x, 0))
        if height > 1:
            seeds.append((x, height - 1))
    for y in range(height):
        seeds.append((0, y))
        if width > 1:
            seeds.append((width - 1, y))
    for seed in seeds:
        try:
            pixel = work.getpixel(seed)
        except (IndexError, ValueError):
            continue
        if pixel[3] == 0:
            continue
        if _color_distance(pixel[:3], bg_color) <= tolerance:
            try:
                ImageDraw.floodfill(work, seed, (0, 0, 0, 0), thresh=int(tolerance))
            except (ValueError, TypeError):
                pass
    return work


def fit_to_target(image: Image.Image, target_w: int, target_h: int, sharpen: float, alpha: bool = False) -> Image.Image:
    scale = min(target_w / image.width, target_h / image.height)
    new_w = max(1, round(image.width * scale))
    new_h = max(1, round(image.height * scale))
    resized = image.resize((new_w, new_h), Image.Resampling.LANCZOS)
    if sharpen:
        if alpha:
            rgba = resized.convert("RGBA")
            rgb = rgba.convert("RGB").filter(ImageFilter.UnsharpMask(radius=1.5, percent=round(sharpen * 100), threshold=3))
            rgb.putalpha(rgba.getchannel("A"))
            resized = rgb
        else:
            resized = resized.filter(ImageFilter.UnsharpMask(radius=1.5, percent=round(sharpen * 100), threshold=3))
    if new_w == target_w and new_h == target_h:
        wanted = "RGBA" if alpha else "RGB"
        return resized if resized.mode == wanted else resized.convert(wanted)
    if alpha:
        if resized.mode != "RGBA":
            resized = resized.convert("RGBA")
        canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
        canvas.paste(resized, ((target_w - new_w) // 2, (target_h - new_h) // 2))
    else:
        if resized.mode != "RGB":
            resized = resized.convert("RGB")
        canvas = Image.new("RGB", (target_w, target_h), (0, 0, 0))
        canvas.paste(resized, ((target_w - new_w) // 2, (target_h - new_h) // 2))
    return canvas


def upscale_image(
    source: Path,
    target: Path,
    *,
    scale: float | None = 2.0,
    target_res: str | None = None,
    sharpen: float = 0.0,
    quality: int = 95,
    overwrite: bool = False,
    remove_background: bool = False,
    bg_tolerance: float = 40.0,
    adobe_stock: bool = True,
    max_mp: float | None = None,
) -> tuple[tuple[int, int], tuple[int, int]]:
    if source.resolve() == target.resolve():
        raise ValueError("Output cannot be the same as the input file.")
    if target.exists() and not overwrite:
        raise FileExistsError(f"Output already exists: {target}")
    fmt = FORMATS.get(target.suffix.lower())
    if fmt is None:
        raise ValueError("Output extension must be PNG, JPG, WebP, BMP, or TIFF.")

    with Image.open(source) as original:
        if getattr(original, "n_frames", 1) > 1:
            raise ValueError("Animated and multi-frame images are not supported.")
        oriented = ImageOps.exif_transpose(original)
        if remove_background:
            oriented = remove_background_pil(oriented, tolerance=bg_tolerance)
        before = oriented.size
        alpha = "A" in oriented.getbands() or "transparency" in oriented.info
        plan = compute_planned_size(
            *before,
            is_video=False,
            scale=scale,
            target_res=target_res,
            max_mp=max_mp,
            adobe_stock=adobe_stock,
        )
        out_w, out_h = plan["after"]
        if plan["exact"]:
            result = fit_to_target(oriented, out_w, out_h, sharpen, alpha=alpha)
        else:
            work = oriented.convert("RGBA" if alpha else "RGB")
            result = work.resize((out_w, out_h), Image.Resampling.LANCZOS)
            if sharpen:
                rgb = result.convert("RGB").filter(
                    ImageFilter.UnsharpMask(radius=1.5, percent=round(sharpen * 100), threshold=3)
                )
                if alpha:
                    rgb.putalpha(result.getchannel("A"))
                result = rgb
        after = result.size
        has_alpha = result.mode == "RGBA" or "transparency" in original.info
        if fmt in {"JPEG", "BMP"} and has_alpha:
            background = Image.new("RGB", result.size, "white")
            background.paste(result, mask=result.getchannel("A"))
            result = background
        save_options: dict = {}
        if fmt in {"JPEG", "WEBP"}:
            save_options["quality"] = quality
        if fmt == "JPEG":
            save_options["subsampling"] = 0
        if fmt in {"PNG", "JPEG", "WEBP", "TIFF"} and original.info.get("icc_profile"):
            save_options["icc_profile"] = original.info["icc_profile"]

        target.parent.mkdir(parents=True, exist_ok=True)
        temporary: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(dir=target.parent, suffix=".tmp", delete=False) as handle:
                temporary = Path(handle.name)
            result.save(temporary, format=fmt, **save_options)
            if target.exists() and not overwrite:
                raise FileExistsError(f"Output already exists: {target}")
            os.replace(temporary, target)
            temporary = None
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return before, after


def _require_ffmpeg() -> tuple[str, str]:
    from .config import load_settings, resolve_ffmpeg, resolve_ffprobe

    settings = load_settings()
    ffmpeg = resolve_ffmpeg(settings.get("ffmpeg_path"))
    ffprobe = resolve_ffprobe(ffmpeg)
    if not ffmpeg or not ffprobe:
        raise RuntimeError("FFmpeg and ffprobe are required for video processing and must be on PATH or configured in Settings.")
    return ffmpeg, ffprobe


def _parse_fraction(value: str | None) -> float | None:
    if not value:
        return None
    try:
        num, den = value.split("/")
        fps = float(num) / float(den)
    except (ValueError, ZeroDivisionError):
        return None
    return fps if math.isfinite(fps) and fps > 0 else None


def decoded_frame_size(source: Path) -> tuple[int, int] | None:
    try:
        ffmpeg, _ = _require_ffmpeg()
    except RuntimeError:
        ffmpeg = "ffmpeg"
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-i", str(source),
        "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1",
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0 or not result.stdout:
        return None
    try:
        with Image.open(io.BytesIO(result.stdout)) as frame:
            return frame.size
    except (OSError, UnidentifiedImageError):
        return None


def probe_video(source: Path) -> dict:
    _, ffprobe = _require_ffmpeg()
    cmd = [ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(source)]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"Could not run ffprobe: {exc}") from None
    if result.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {result.stderr.strip()[:300]}")
    data = json.loads(result.stdout)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video is None:
        raise ValueError("Input file does not contain a video stream.")
    size = decoded_frame_size(source)
    if size is None:
        width = int(video.get("width") or 0)
        height = int(video.get("height") or 0)
        if not width or not height:
            raise RuntimeError("Could not determine video dimensions.")
        auto_rotate = False
    else:
        width, height = size
        auto_rotate = True
    fps_str = video.get("r_frame_rate") or ""
    fps = _parse_fraction(fps_str)
    if fps is None:
        fps_str = video.get("avg_frame_rate") or ""
        fps = _parse_fraction(fps_str)
    if fps is None:
        fps = 25.0
        fps_str = "25"
    dur_raw = video.get("duration") or data.get("format", {}).get("duration")
    try:
        duration = float(dur_raw) if dur_raw is not None else None
    except (TypeError, ValueError):
        duration = None
    return {
        "width": width,
        "height": height,
        "fps": fps,
        "fps_str": fps_str,
        "has_audio": any(s.get("codec_type") == "audio" for s in streams),
        "duration": duration,
        "auto_rotate": auto_rotate,
    }


def probe_media_size(source: Path, is_video: bool) -> tuple[int, int]:
    if is_video:
        info = probe_video(source)
        return info["width"], info["height"]
    with Image.open(source) as original:
        if getattr(original, "n_frames", 1) > 1:
            raise ValueError("Animated and multi-frame images are not supported.")
        return ImageOps.exif_transpose(original).size


def _video_codec_args(suffix: str, crf: int, preset: str) -> tuple[list[str], list[str]]:
    if suffix == ".webm":
        return (["-c:v", "libvpx-vp9", "-crf", str(crf), "-b:v", "0"], ["-c:a", "libopus", "-b:a", "128k"])
    if suffix == ".avi":
        return (["-c:v", "mpeg4", "-q:v", "5"], ["-c:a", "libmp3lame", "-b:a", "192k"])
    return (["-c:v", "libx264", "-crf", str(crf), "-preset", preset], ["-c:a", "aac", "-b:a", "192k"])


def _drain(pipe, sink: list[str]) -> None:
    try:
        for line in iter(pipe.readline, b""):
            sink.append(line.decode(errors="replace"))
    except (OSError, ValueError):
        pass
    finally:
        try:
            pipe.close()
        except OSError:
            pass


def _read_exact(stream, size: int) -> bytearray:
    head = stream.read(min(size, 1024 * 1024))
    if not head:
        return bytearray()
    buf = bytearray(size)
    buf[: len(head)] = head
    mv = memoryview(buf)
    offset = len(head)
    while offset < size:
        n = stream.readinto(mv[offset:])
        if not n:
            break
        offset += n
    mv.release()
    if offset != size:
        del buf[offset:]
    return buf


def _write_frame(stream, image: Image.Image, chunk_bytes: int = 4 * 1024 * 1024) -> None:
    width, height = image.size
    row_bytes = max(1, width * len(image.getbands()))
    rows = max(1, chunk_bytes // row_bytes)
    for top in range(0, height, rows):
        bottom = min(height, top + rows)
        stream.write(image.crop((0, top, width, bottom)).tobytes())


class _EncoderOutOfMemory(RuntimeError):
    pass


def _looks_like_out_of_memory(text: str) -> bool:
    lowered = text.lower()
    return any(m in lowered for m in ("malloc of size", "cannot allocate memory", "out of memory", "not enough memory", "error allocating"))


def _encoder_thread_candidates(width: int, height: int) -> list[int]:
    frame_bytes = max(1, width * height * 3 // 2)
    cap = max(1, min(os.cpu_count() or 4, (128 * 1024 * 1024) // frame_bytes))
    candidates: list[int] = []
    threads = cap
    while threads > 1 and len(candidates) < 6:
        candidates.append(threads)
        threads //= 2
    if 1 not in candidates:
        candidates.append(1)
    return candidates


def _run_video_encode(
    decoder_cmd: list[str],
    encoder_cmd: list[str],
    temporary: Path,
    dec_w: int,
    dec_h: int,
    out_w: int,
    out_h: int,
    exact: bool,
    sharpen: float,
    total_frames: int | None,
    progress_callback: Callable[[int, int | None], None] | None,
) -> int:
    decoder = subprocess.Popen(decoder_cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        encoder = subprocess.Popen(encoder_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    except OSError as exc:
        decoder.kill()
        decoder.wait()
        raise RuntimeError(f"Could not start FFmpeg encoder: {exc}") from None

    decoder_errors: list[str] = []
    encoder_errors: list[str] = []
    threads = [
        threading.Thread(target=_drain, args=(decoder.stderr, decoder_errors), daemon=True),
        threading.Thread(target=_drain, args=(encoder.stderr, encoder_errors), daemon=True),
    ]
    for t in threads:
        t.start()

    frame_size = dec_w * dec_h * 3
    frames = 0
    processing_ok = False
    try:
        while True:
            raw = _read_exact(decoder.stdout, frame_size)
            if not raw:
                break
            if len(raw) != frame_size:
                raise RuntimeError("FFmpeg produced a truncated frame.")
            frame = Image.frombytes("RGB", (dec_w, dec_h), raw)
            del raw
            if exact:
                output_frame = fit_to_target(frame, out_w, out_h, sharpen)
            else:
                output_frame = frame.resize((out_w, out_h), Image.Resampling.LANCZOS)
                if sharpen:
                    output_frame = output_frame.filter(
                        ImageFilter.UnsharpMask(radius=1.5, percent=round(sharpen * 100), threshold=3)
                    )
            del frame
            try:
                _write_frame(encoder.stdin, output_frame)
            except (BrokenPipeError, OSError):
                break
            del output_frame
            frames += 1
            if progress_callback and frames % 10 == 0:
                progress_callback(frames, total_frames)
        processing_ok = True
    except MemoryError:
        raise RuntimeError("Not enough memory to process this video at the requested resolution.") from None
    finally:
        try:
            encoder.stdin.close()
        except (BrokenPipeError, OSError):
            pass
        if encoder.poll() is None:
            try:
                encoder.wait(timeout=600)
            except subprocess.TimeoutExpired:
                encoder.kill()
                encoder.wait()
        if decoder.poll() is None:
            try:
                decoder.wait(timeout=5)
            except subprocess.TimeoutExpired:
                decoder.terminate()
                try:
                    decoder.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    decoder.kill()
                    decoder.wait()
        try:
            decoder.stdout.close()
        except OSError:
            pass
        for t in threads:
            t.join(timeout=5)
        if not processing_ok:
            temporary.unlink(missing_ok=True)

    if encoder.returncode != 0:
        temporary.unlink(missing_ok=True)
        err = "".join(encoder_errors[-10:])
        if _looks_like_out_of_memory(err):
            raise _EncoderOutOfMemory(err.strip()[:500])
        raise RuntimeError(f"FFmpeg encoding failed: {err.strip()[:500]}")
    if decoder.returncode != 0:
        temporary.unlink(missing_ok=True)
        raise RuntimeError(f"FFmpeg decoding failed: {''.join(decoder_errors[-10:]).strip()[:500]}")
    if frames == 0:
        temporary.unlink(missing_ok=True)
        raise RuntimeError("No video frames were decoded.")
    return frames


def upscale_video(
    source: Path,
    target: Path,
    *,
    scale: float | None = 2.0,
    target_res: str | None = None,
    sharpen: float = 0.0,
    crf: int = 18,
    preset: str = "medium",
    overwrite: bool = False,
    keep_audio: bool = True,
    progress_callback: Callable[[int, int | None], None] | None = None,
    adobe_stock: bool = True,
    max_mp: float | None = None,
) -> tuple[tuple[int, int], tuple[int, int], int]:
    ffmpeg_bin, _ = _require_ffmpeg()
    if source.resolve() == target.resolve():
        raise ValueError("Output cannot be the same as the input file.")
    if target.suffix.lower() not in VIDEO_EXTENSIONS:
        raise ValueError("Output video extension must be MP4, MKV, MOV, AVI, or WebM.")
    if target.exists() and not overwrite:
        raise FileExistsError(f"Output already exists: {target}")

    info = probe_video(source)
    dec_w, dec_h = info["width"], info["height"]
    fps_str = info["fps_str"]
    total_frames = max(1, round(info["duration"] * info["fps"])) if (info.get("duration") and info.get("fps")) else None
    plan = compute_planned_size(
        dec_w,
        dec_h,
        is_video=True,
        scale=scale,
        target_res=target_res,
        max_mp=max_mp,
        adobe_stock=adobe_stock,
    )
    out_w, out_h = plan["after"]
    exact = plan["exact"]

    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f"{target.stem}.tmp{target.suffix}")
    temporary.unlink(missing_ok=True)

    decoder_cmd = [ffmpeg_bin, "-hide_banner", "-loglevel", "error"]
    if not info.get("auto_rotate", True):
        decoder_cmd += ["-autorotate", "0"]
    decoder_cmd += ["-i", str(source), "-map", "0:v:0", "-an", "-sn", "-dn", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]

    use_audio = keep_audio and info["has_audio"]
    frames = 0
    last_oom: _EncoderOutOfMemory | None = None
    for threads in _encoder_thread_candidates(out_w, out_h):
        temporary.unlink(missing_ok=True)
        vcodec, acodec = _video_codec_args(target.suffix.lower(), crf, preset)
        encoder_cmd = [
            ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{out_w}x{out_h}", "-r", fps_str, "-i", "pipe:0",
        ]
        if use_audio:
            encoder_cmd += ["-i", str(source), "-map", "0:v:0", "-map", "1:a:0?"]
        else:
            encoder_cmd += ["-map", "0:v:0"]
        encoder_cmd += [*vcodec, "-threads", str(threads), "-pix_fmt", "yuv420p"]
        if use_audio:
            encoder_cmd += acodec
        encoder_cmd.append(str(temporary))
        try:
            frames = _run_video_encode(
                decoder_cmd, encoder_cmd, temporary,
                dec_w, dec_h, out_w, out_h, exact, sharpen, total_frames, progress_callback,
            )
        except _EncoderOutOfMemory as exc:
            last_oom = exc
            continue
        break
    else:
        raise RuntimeError(f"Not enough memory to encode this video ({last_oom}).") from None

    if progress_callback:
        progress_callback(frames, total_frames)
    if target.exists() and not overwrite:
        temporary.unlink(missing_ok=True)
        raise FileExistsError(f"Output already exists: {target}")
    os.replace(temporary, target)
    return (dec_w, dec_h), (out_w, out_h), frames


def upscale_file(source: Path, target: Path, **kwargs) -> dict:
    """Upscale either image or video and return structured result stats."""
    is_video = source.suffix.lower() in VIDEO_EXTENSIONS
    if is_video:
        before, after, frames = upscale_video(
            source,
            target,
            scale=kwargs.get("scale", 2.0),
            target_res=kwargs.get("target_res"),
            sharpen=float(kwargs.get("sharpen", 0.0)),
            crf=int(kwargs.get("crf", 18)),
            preset=str(kwargs.get("preset", "medium")),
            overwrite=bool(kwargs.get("overwrite", True)),
            keep_audio=not bool(kwargs.get("no_audio", False)),
            progress_callback=kwargs.get("progress_callback"),
            adobe_stock=bool(kwargs.get("adobe_stock", True)),
            max_mp=kwargs.get("max_mp"),
        )
        return {
            "kind": "video",
            "before": list(before),
            "after": list(after),
            "before_mp": round((before[0] * before[1]) / 1_000_000, 2),
            "after_mp": round((after[0] * after[1]) / 1_000_000, 2),
            "frames": frames,
        }

    before, after = upscale_image(
        source,
        target,
        scale=kwargs.get("scale", 2.0),
        target_res=kwargs.get("target_res"),
        sharpen=float(kwargs.get("sharpen", 0.0)),
        quality=int(kwargs.get("quality", 95)),
        overwrite=bool(kwargs.get("overwrite", True)),
        remove_background=bool(kwargs.get("remove_background", False)),
        bg_tolerance=float(kwargs.get("bg_tolerance", 40.0)),
        adobe_stock=bool(kwargs.get("adobe_stock", True)),
        max_mp=kwargs.get("max_mp"),
    )
    return {
        "kind": "image",
        "before": list(before),
        "after": list(after),
        "before_mp": round((before[0] * before[1]) / 1_000_000, 2),
        "after_mp": round((after[0] * after[1]) / 1_000_000, 2),
    }


def scan_media_folder(folder_path: str | Path, kinds: tuple[str, ...] = ("image", "video", "vector")) -> list[dict]:
    """Scan a directory non-recursively and probe media dimensions safely."""
    folder = Path(folder_path).expanduser().resolve()
    if not folder.is_dir():
        raise FileNotFoundError(f"Directory not found: {folder}")

    allowed: set[str] = set()
    if "image" in kinds:
        allowed |= EXTENSIONS
    if "video" in kinds:
        allowed |= VIDEO_EXTENSIONS
    if "vector" in kinds:
        allowed |= {".eps", ".svg"}

    results: list[dict] = []
    for item in sorted(folder.iterdir()):
        if not item.is_file():
            continue
        ext = item.suffix.lower()
        if ext not in allowed:
            continue
        kind = "video" if ext in VIDEO_EXTENSIONS else ("vector" if ext in {".eps", ".svg"} else "image")
        entry: dict = {
            "name": item.name,
            "path": str(item),
            "size_bytes": item.stat().st_size,
            "kind": kind,
            "width": None,
            "height": None,
            "mp": None,
            "error": "",
        }
        try:
            if kind in ("image", "video"):
                w, h = probe_media_size(item, is_video=(kind == "video"))
                entry["width"] = w
                entry["height"] = h
                entry["mp"] = round((w * h) / 1_000_000, 2)
        except Exception as exc:  # noqa: BLE001
            entry["error"] = str(exc)
        results.append(entry)
    return results


def preview_plan(
    items: list[dict],
    *,
    scale: float | None = 2.0,
    target_res: str | None = None,
    adobe_stock: bool = True,
    max_mp: float | None = None,
) -> list[dict]:
    """Compute per-file output pixel & Adobe Stock compliance preview."""
    out: list[dict] = []
    for item in items:
        w = item.get("width")
        h = item.get("height")
        kind = item.get("kind") or "image"
        is_video = kind == "video"
        row = {
            "name": item.get("name", ""),
            "kind": kind,
            "before_w": w,
            "before_h": h,
            "before_mp": round((w * h) / 1_000_000, 2) if (w and h) else None,
            "after_w": None,
            "after_h": None,
            "after_mp": None,
            "clamped": False,
            "status": "OK",
            "status_code": "ok",
        }
        if not w or not h:
            row["status"] = item.get("error") or "Dimensions unavailable"
            row["status_code"] = "error"
            out.append(row)
            continue
        try:
            plan = compute_planned_size(
                int(w),
                int(h),
                is_video=is_video,
                scale=scale if not target_res else None,
                target_res=target_res or None,
                max_mp=max_mp,
                adobe_stock=adobe_stock,
            )
            aw, ah = plan["after"]
            rw, rh = plan["requested"]
            row["after_w"] = aw
            row["after_h"] = ah
            row["after_mp"] = round(plan["after_mp"], 2)
            row["clamped"] = plan["clamped"]
            if plan["clamped"]:
                row["status_code"] = "capped"
                row["status"] = f"Capped from {rw}x{rh} ({plan['requested_mp']:.2f} MP) to {plan['cap_mp']:.2f} MP"
            elif plan["exceeds_adobe_video"]:
                row["status_code"] = "exceeds"
                row["status"] = "Exceeds Adobe Stock 4K video limit (8.29 MP)"
            elif plan["exceeds_adobe_image"]:
                row["status_code"] = "exceeds"
                row["status"] = "Exceeds Adobe Stock 100 MP image limit"
            else:
                row["status_code"] = "ok"
                row["status"] = "Adobe Stock OK"
        except Exception as exc:  # noqa: BLE001
            row["status_code"] = "error"
            row["status"] = str(exc)
        out.append(row)
    return out


def run_upscale_batch(
    sources: list[tuple[str, Path, Path]],
    *,
    job_manager,
    job_id: str,
    params: dict,
) -> list[tuple[str, Path]]:
    """Run upscaling batch with per-file skip-on-error and gc.collect()."""
    total = len(sources)
    succeeded: list[tuple[str, Path]] = []
    job_manager.update_job(job_id, progress_total=total, progress_done=0, stage=f"Upscaling 0/{total}")

    raw_max_mp = params.get("max_mp")
    clean_max_mp = float(raw_max_mp) if raw_max_mp not in (None, "") else None
    clean_scale = float(params.get("scale") or 2.0)

    for idx, (display_name, src, dst) in enumerate(sources, start=1):
        try:
            res = upscale_file(
                src,
                dst,
                scale=clean_scale,
                target_res=params.get("target_res") or None,
                sharpen=float(params.get("sharpen") or 0.0),
                quality=int(params.get("quality") or 95),
                crf=int(params.get("crf") or 18),
                preset=str(params.get("preset") or "medium"),
                overwrite=True,
                remove_background=bool(params.get("remove_background", False)),
                bg_tolerance=float(params.get("bg_tolerance") or 40.0),
                adobe_stock=bool(params.get("adobe_stock", True)),
                max_mp=clean_max_mp,
            )
            job_manager.upsert_item(job_id, {
                "name": display_name,
                "output_name": dst.name,
                "output_path": str(dst),
                "status": "ok",
                **res,
            })
            job_manager.append_log(
                job_id,
                f"[{idx}/{total}] OK {display_name}: {res['before'][0]}x{res['before'][1]} -> {res['after'][0]}x{res['after'][1]} ({res['after_mp']} MP)",
            )
            succeeded.append((dst.name, dst))
        except Exception as exc:  # noqa: BLE001
            job_manager.upsert_item(job_id, {
                "name": display_name,
                "status": "error",
                "error": str(exc),
            })
            job_manager.append_log(job_id, f"[{idx}/{total}] FAILED {display_name}: {exc}")
        finally:
            gc.collect()
            job_manager.update_job(job_id, progress_done=idx, stage=f"Upscaling {idx}/{total}")

    return succeeded
