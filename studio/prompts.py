"""Prompt Studio engine: presets, reference style analyzer, custom styles, batch generator, TXT/JSON/merge-N export."""
from __future__ import annotations

import base64
import datetime as dt
import io
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path

from PIL import Image, ImageOps

from . import DATA_DIR
from .config import load_settings
from .gemini_pool import call_gemini_json

STYLES_FILE = DATA_DIR / "custom_styles.json"
HISTORY_FILE = DATA_DIR / "prompt_history.json"
_PROMPT_LOCK = threading.RLock()

PLACEHOLDER = "[SUBJECT]"

PRESETS: list[dict] = [
    {
        "id": "vpreset:cinematic-loop",
        "type": "video",
        "name": "Cinematic Loop (video)",
        "colors": ["#1b2a49", "#f2a65a"],
        "description": "Cinematic stock video of [SUBJECT]. Smooth slow camera movement, soft natural lighting, shallow depth of field, rich realistic colors, seamless looping motion, clean uncluttered background.",
    },
    {
        "id": "vpreset:3d-loop",
        "type": "video",
        "name": "3D Animated Loop (video)",
        "colors": ["#6a5acd", "#7ad7c1"],
        "description": "Cute 3D animated loop of [SUBJECT]. Soft rounded forms, smooth gentle looping motion, pastel studio lighting, static locked camera, plain solid pastel background.",
    },
    {
        "id": "vpreset:motion-graphic",
        "type": "video",
        "name": "Flat Motion Graphic (video)",
        "colors": ["#ef476f", "#ffd166"],
        "description": "Flat 2D motion graphic of [SUBJECT]. Bold clean shapes, limited bright palette, smooth looping animation, locked camera, plain solid background with empty space for text.",
    },
    {
        "id": "vpreset:nature-macro",
        "type": "video",
        "name": "Nature Macro (video)",
        "colors": ["#2f9e5b", "#f6c945"],
        "description": "Realistic macro stock footage of [SUBJECT]. Slow gentle camera drift, natural daylight, crisp detail, shallow depth of field, calm peaceful mood.",
    },
    {
        "id": "preset:cute-grainy-gouache",
        "type": "image",
        "name": "Cute Grainy Gouache",
        "colors": ["#2f9e5b", "#f6c945"],
        "description": "Cute gouache illustration of [SUBJECT]. Soft grainy paper texture, chunky rounded shapes, flat matte colors with subtle brush edges, simple friendly details, centered on a solid flat background.",
    },
    {
        "id": "preset:flat-vector-sticker",
        "type": "image",
        "name": "Flat Vector Sticker",
        "colors": ["#ef476f", "#ffd166"],
        "description": "Flat vector sticker illustration of [SUBJECT]. Bold clean shapes, thick dark outline, limited bright palette of 5 to 6 colors, no gradients, no shadows, isolated on a plain solid background.",
    },
    {
        "id": "preset:kawaii-outline",
        "type": "image",
        "name": "Kawaii Outline Cartoon",
        "colors": ["#ff9ecb", "#fff0a8"],
        "description": "Kawaii cartoon illustration of [SUBJECT]. Smooth thick brown outline, soft pastel fills, tiny sparkle details, rounded proportions, centered on a clean cream background.",
    },
    {
        "id": "preset:watercolor",
        "type": "image",
        "name": "Soft Watercolor",
        "colors": ["#9bd1e5", "#f4c7c3"],
        "description": "Delicate watercolor painting of [SUBJECT]. Soft wet-on-wet washes, light pigment bleeding, visible paper grain, gentle muted palette, isolated on a white background.",
    },
    {
        "id": "preset:abstract-gradient",
        "type": "image",
        "name": "Abstract Gradient Background",
        "colors": ["#e8b27a", "#fff3e0"],
        "description": "Abstract gradient background inspired by [SUBJECT]. Smooth flowing organic shapes, soft blended color transitions, subtle film grain, plenty of clean empty space for text, no objects, no text.",
    },
    {
        "id": "preset:retro-risograph",
        "type": "image",
        "name": "Retro Risograph",
        "colors": ["#ff5d73", "#2b59c3"],
        "description": "Retro risograph print of [SUBJECT]. Two or three overprinted spot colors, grainy halftone texture, slight misregistration, bold simple shapes, on an off-white paper background.",
    },
    {
        "id": "preset:clay-3d",
        "type": "image",
        "name": "3D Clay Render",
        "colors": ["#ffb36b", "#7ad7c1"],
        "description": "Cute 3D clay render of [SUBJECT]. Soft rounded forms, matte plasticine surface with fingerprint texture, gentle studio lighting, soft shadow, centered on a pastel solid background.",
    },
    {
        "id": "preset:isometric-icon",
        "type": "image",
        "name": "Isometric Icon",
        "colors": ["#5b8def", "#b8f2e6"],
        "description": "Isometric icon illustration of [SUBJECT]. Clean geometric forms, consistent 30 degree angle, flat colors with simple light and dark side shading, isolated on a plain white background.",
    },
    {
        "id": "preset:line-art",
        "type": "image",
        "name": "Minimal Line Art",
        "colors": ["#222222", "#f1f1f1"],
        "description": "Minimal continuous line art of [SUBJECT]. Single uniform stroke weight, no fill, elegant simple curves, lots of white space, centered on a plain white background.",
    },
    {
        "id": "vecpreset:flat-adobe-icon",
        "type": "vector",
        "name": "Flat Vector Trace-Ready (vector)",
        "colors": ["#0d9488", "#f06a38"],
        "description": "Flat 2D vector illustration of [SUBJECT]. Crisp solid color fills, thick uniform dark outlines, 4 to 6 flat distinct colors, zero gradients, zero drop shadows, zero paper texture, centered on a pure flat white background.",
    },
    {
        "id": "vecpreset:bold-editorial-vector",
        "type": "vector",
        "name": "Bold Editorial Flat (vector)",
        "colors": ["#1e293b", "#f59e0b"],
        "description": "Modern flat editorial illustration of [SUBJECT]. Clean geometric silhouettes, strictly flat unshaded color blocks, limited 5 color palette, sharp high-contrast edges, centered on plain white background.",
    },
    {
        "id": "vecpreset:geometric-mascot",
        "type": "vector",
        "name": "Geometric Mascot Badge (vector)",
        "colors": ["#e11d48", "#fde047"],
        "description": "Simple geometric mascot illustration of [SUBJECT]. Friendly rounded shapes, bold closed ink outlines, flat solid spot colors only, no halftones, no textures, isolated on a pure white background.",
    },
    {
        "id": "vecpreset:monoline-vector",
        "type": "vector",
        "name": "Monoline Icon Set (vector)",
        "colors": ["#111827", "#e5e7eb"],
        "description": "Clean monoline vector illustration of [SUBJECT]. Consistent bold black stroke weight, minimal solid color accents, open white space, isolated cleanly on a pure white background.",
    },
]

_RULES = (
    "Write everything in English. Never mention brands, logos, trademarks, celebrities, real people, "
    "or copyrighted characters. No text, letters, numbers, or watermarks inside the artwork."
)

PROMPT_SYSTEM_INSTRUCTION = """You are an Adobe Stock commercial prompt architect. Every prompt you produce must pass Adobe Stock's strict moderation without triggering "Similar content in our collection" or "Intellectual Property Refusal".

1. ANTI-SIMILARITY ("Similar content in our collection" prevention):
- Every item must represent a genuinely distinct visual concept, never a color swap, minor prop swap, angle-only tweak, or rephrased duplicate of another item in the batch or recent history.
- Vary at least 3 visual dimensions across items: primary subject/object, action/pose/state, camera framing/composition (overhead flat lay, macro detail, wide establishing, side profile, diagonal composition, negative space left or right), setting/environment, and lighting/color mood.
- Avoid overused AI stock cliches (glowing neon cyber brain, generic floating 3D globe, repetitive symmetrical mandalas, cliché smiling corporate handshake) unless requested with a specific original angle.

2. INTELLECTUAL PROPERTY ("Intellectual Property Refusal" prevention):
- Zero brands, logos, trademarks, or signature industrial designs: use generic unbranded equivalents (e.g. "minimalist ceramic mug", "matte unbranded smartphone", "modern electric sedan").
- Zero copyrighted characters, franchises, or fictional universes (no Disney, Pixar, Marvel, DC, Star Wars, Harry Potter, Pokemon, Studio Ghibli, Barbie, Hello Kitty, Lego, Minecraft, Mario, etc.).
- Zero artist names, studio names, "in the style of [Artist/Studio]" tags, or platform tags (no Van Gogh, Banksy, Wes Anderson, Miyazaki, Greg Rutkowski, Artgerm, Alphonse Mucha, Pixar style, Ghibli style, trending on ArtStation, etc.). Describe the visual medium and technique instead.
- Zero real people, celebrities, politicians, athletes, or recognizable private individuals.
- Zero trademarked/copyrighted landmarks, buildings, or protected symbols/insignia (no Eiffel Tower, Hollywood Sign, Sydney Opera House, Burj Khalifa, Louvre Pyramid, Empire State Building, Disneyland, Olympic rings, Red Cross emblem, real currency/credit cards, NASA/FIFA/NFL/NBA).
- Zero readable text, letters, numbers, typography, UI logos, or watermarks inside the artwork.

3. OUTPUT QUALITY:
- Write strictly in clean, descriptive English suitable for stock image/video/vector generation."""

IP_FORBIDDEN_TERMS: tuple[str, ...] = (
    # Major commercial brands & products
    "apple", "iphone", "ipad", "macbook", "airpods", "nike", "adidas", "puma", "reebok",
    "coca-cola", "coca cola", "pepsi", "starbucks", "mcdonald's", "mcdonalds", "mcdonald",
    "lego", "tesla", "ferrari", "lamborghini", "porsche", "bmw", "mercedes", "toyota",
    "rolex", "gucci", "louis vuitton", "chanel", "prada", "hermes", "ikea",
    "google", "amazon", "microsoft", "windows", "xbox", "playstation", "sony", "nintendo",
    "canon", "nikon", "leica", "gopro", "dji", "netflix", "spotify", "meta",
    "facebook", "instagram", "tiktok", "youtube", "twitter", "whatsapp",
    # Franchises & copyrighted characters
    "disney", "pixar", "marvel", "dc comics", "batman", "superman", "spider-man", "spiderman",
    "iron man", "avengers", "star wars", "darth vader", "yoda", "grogu",
    "harry potter", "hogwarts", "pokemon", "pikachu", "mario", "zelda", "sonic",
    "studio ghibli", "totoro", "barbie", "hello kitty", "sanrio", "minecraft", "roblox",
    "minions", "spongebob", "simpsons", "snoopy", "mickey mouse", "donald duck",
    "transformers", "gundam",
    # Style-copying / artist & platform triggers
    "in the style of", "trending on artstation", "artstation", "deviantart", "behance",
    "midjourney", "dall-e", "dalle", "stable diffusion", "shutterstock", "getty images", "adobe stock",
    "van gogh", "picasso", "monet", "banksy", "andy warhol", "keith haring", "basquiat",
    "yayoi kusama", "kaws", "wes anderson", "tim burton", "miyazaki", "greg rutkowski",
    "artgerm", "alphonse mucha", "ghibli style", "pixar style", "disney style",
    # Protected landmarks, institutions & symbols
    "eiffel tower", "hollywood sign", "sydney opera house", "burj khalifa", "louvre pyramid",
    "empire state building", "disneyland", "olympic rings", "red cross", "nasa", "fifa", "nfl", "nba",
)

_IP_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (term, re.compile(r"(^|[^a-z0-9])" + re.escape(term) + r"(?=$|[^a-z0-9])", re.IGNORECASE))
    for term in IP_FORBIDDEN_TERMS
]

_STOPWORDS = {
    "a", "an", "the", "and", "or", "of", "for", "with", "in", "on", "to", "at", "by", "from",
    "is", "are", "this", "that", "it", "its", "as", "be", "into", "over", "under", "near",
    "style", "illustration", "image", "photo", "video", "clip", "vector", "background", "scene",
}

_COLOR_WORDS = {
    "red", "blue", "green", "yellow", "orange", "purple", "pink", "black", "white", "gray",
    "grey", "brown", "beige", "pastel", "bright", "dark", "light", "warm", "cool", "golden",
    "silver", "teal", "cyan", "coral", "mint", "cream", "navy", "violet", "indigo", "magenta",
    "turquoise", "amber", "emerald", "crimson", "ivory", "charcoal",
}


def check_prompt_ip_risk(text: object) -> list[str]:
    """Return deduplicated list of forbidden brand/franchise/artist/landmark terms found in text."""
    s = _normalize_ws(text)
    if not s:
        return []
    hits: list[str] = []
    seen: set[str] = set()
    for term, pattern in _IP_PATTERNS:
        if pattern.search(s) and term not in seen:
            seen.add(term)
            hits.append(term)
    return hits


def _content_tokens(text: object) -> list[str]:
    out: list[str] = []
    for tok in re.split(r"[^a-z0-9]+", str(text or "").lower()):
        if len(tok) >= 2 and tok not in _STOPWORDS and tok not in _COLOR_WORDS:
            out.append(tok)
    return out


def prompt_similarity_score(text_a: object, text_b: object) -> float:
    """Compute Jaccard similarity over non-color, non-stopword content tokens."""
    set_a = set(_content_tokens(text_a))
    set_b = set(_content_tokens(text_b))
    if not set_a or not set_b:
        return 0.0
    inter = len(set_a & set_b)
    union = len(set_a) + len(set_b) - inter
    return inter / union if union else 0.0


def find_similar_subject(candidate: str, existing: list[str], threshold: float = 0.55) -> str | None:
    """Return matching existing subject if candidate is too similar (exact, color-swap, or minor tweak)."""
    cand_norm = _normalize_ws(candidate).lower()
    if not cand_norm:
        return None
    cand_toks = _content_tokens(cand_norm)
    cand_set = set(cand_toks)
    cand_lead = cand_toks[:3] if len(cand_toks) >= 3 else []

    for other in existing:
        other_norm = _normalize_ws(other).lower()
        if not other_norm:
            continue
        if cand_norm == other_norm:
            return other
        other_toks = _content_tokens(other_norm)
        other_set = set(other_toks)
        if not cand_set or not other_set:
            continue
        if cand_lead and len(other_toks) >= 3 and cand_lead == other_toks[:3]:
            return other
        if prompt_similarity_score(cand_norm, other_norm) >= threshold:
            return other
        smaller, larger = (cand_set, other_set) if len(cand_set) <= len(other_set) else (other_set, cand_set)
        if len(smaller) >= 2 and smaller.issubset(larger) and (len(larger) - len(smaller)) <= 1:
            return other
    return None


def _recent_history_subjects(asset_type: str, theme: str, limit: int = 150) -> list[str]:
    """Collect recent subjects from prompt history, prioritizing matching asset_type and theme."""
    hist = list_prompt_history()
    if not hist:
        return []
    theme_toks = set(_content_tokens(theme))

    def _priority(batch: dict) -> tuple[int, int]:
        same_type = 1 if batch.get("type") == asset_type else 0
        b_toks = set(_content_tokens(batch.get("theme", "")))
        overlap = len(theme_toks & b_toks) if theme_toks and b_toks else 0
        return (same_type, overlap)

    ordered = sorted(hist, key=_priority, reverse=True)
    subjects: list[str] = []
    seen: set[str] = set()
    for batch in ordered:
        for item in batch.get("items") or []:
            subj = _normalize_ws(item.get("subject", ""))
            key = subj.lower()
            if subj and key not in seen:
                seen.add(key)
                subjects.append(subj)
                if len(subjects) >= limit:
                    return subjects
    return subjects


def _normalize_ws(text: object) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def compose_prompt(template: str, subject: str) -> str:
    subj = _normalize_ws(subject).rstrip(". ")
    tpl = _normalize_ws(template)
    if not tpl:
        return subj
    if re.search(r"\[\s*subject\s*\]", tpl, flags=re.IGNORECASE):
        return _normalize_ws(re.sub(r"\[\s*subject\s*\]", subj, tpl, flags=re.IGNORECASE))
    return _normalize_ws(f"{subj}. {tpl}")


def final_prompt(template: str, subject: str, suffix: str = "") -> str:
    base = compose_prompt(template, subject)
    suf = _normalize_ws(suffix)
    if not suf:
        return base
    sep = " " if re.search(r"[.!?]$", base) else ". "
    return f"{base}{sep}{suf}"


def _atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def list_custom_styles() -> list[dict]:
    with _PROMPT_LOCK:
        try:
            data = json.loads(STYLES_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []


def save_custom_style(name: str, description: str, asset_type: str = "image", colors: list[str] | None = None) -> dict:
    clean_name = _normalize_ws(name) or "Custom Style"
    clean_desc = _normalize_ws(description)
    if not clean_desc:
        raise ValueError("Style description cannot be empty.")
    if "[SUBJECT]" not in clean_desc.upper():
        clean_desc = f"{clean_desc.rstrip('. ')} featuring [SUBJECT]."
    entry = {
        "id": f"custom:{uuid.uuid4().hex[:8]}",
        "type": asset_type if asset_type in ("video", "image", "vector") else "image",
        "name": clean_name,
        "colors": colors or ["#1f2937", "#f06a38"],
        "description": clean_desc,
        "preset": False,
    }
    with _PROMPT_LOCK:
        styles = list_custom_styles()
        styles.insert(0, entry)
        _atomic_write_json(STYLES_FILE, styles)
    return entry


def delete_custom_style(style_id: str) -> bool:
    with _PROMPT_LOCK:
        styles = list_custom_styles()
        kept = [s for s in styles if s.get("id") != style_id]
        if len(kept) == len(styles):
            return False
        _atomic_write_json(STYLES_FILE, kept)
        return True


def list_all_styles() -> list[dict]:
    return [{**p, "preset": True} for p in PRESETS] + list_custom_styles()


def list_prompt_history() -> list[dict]:
    with _PROMPT_LOCK:
        try:
            data = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []


def save_prompt_batch_to_history(batch: dict) -> dict:
    with _PROMPT_LOCK:
        hist = list_prompt_history()
        hist.insert(0, batch)
        del hist[60:]
        _atomic_write_json(HISTORY_FILE, hist)
    return batch


def delete_prompt_history(batch_id: str) -> bool:
    with _PROMPT_LOCK:
        hist = list_prompt_history()
        kept = [h for h in hist if h.get("id") != batch_id]
        if len(kept) == len(hist):
            return False
        _atomic_write_json(HISTORY_FILE, kept)
        return True


def magic_idea(asset_type: str = "video", model: str | None = None) -> str:
    today = dt.date.today().isoformat()
    kind_desc = {"video": "video clips", "vector": "flat vector illustrations", "image": "illustrations/photos"}.get(asset_type, "stock assets")
    raw, _ = call_gemini_json(
        [{
            "text": (
                f"Today is {today}. Suggest ONE specific, commercially useful theme for a batch of Adobe Stock {kind_desc} "
                f"that buyers will need in the next 1 to 3 months. Return JSON {{\"theme\": \"...\"}} with 2 to 5 words. {_RULES}"
            )
        }],
        schema={"type": "OBJECT", "properties": {"theme": {"type": "STRING"}}, "required": ["theme"]},
        model=model,
        temperature=1.0,
        timeout=30,
        system_instruction=PROMPT_SYSTEM_INSTRUCTION,
    )
    return _normalize_ws(raw.get("theme", ""))


def _bytes_to_image_part(raw_bytes: bytes, suffix: str) -> list[dict]:
    ext = suffix.lower()
    if ext in {".mp4", ".mov", ".webm", ".mkv", ".avi"}:
        with tempfile.TemporaryDirectory(prefix="studio_refv_") as td:
            vpath = Path(td) / f"ref{ext}"
            vpath.write_bytes(raw_bytes)
            from .metadata import video_to_parts

            return video_to_parts(vpath, frames=3, max_side=512)
    with Image.open(io.BytesIO(raw_bytes)) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((768, 768), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=85)
        return [{"inline_data": {"mime_type": "image/jpeg", "data": base64.b64encode(buf.getvalue()).decode("ascii")}}]


def analyze_reference_style(
    files: list[tuple[str, bytes]],
    *,
    asset_type: str = "image",
    want_subjects: bool = True,
    model: str | None = None,
) -> dict:
    if not files:
        raise ValueError("Provide at least one reference image or video.")
    visual_parts: list[dict] = []
    for fname, data in files[:4]:
        visual_parts.extend(_bytes_to_image_part(data, Path(fname).suffix))

    motion = (
        " Because the target is video, also describe typical camera movement, pacing, and lighting."
        if asset_type == "video"
        else (" Because the target is trace-ready vector art, emphasize flat solid fills, clean outlines, no gradients, and plain white background." if asset_type == "vector" else "")
    )
    subjects_ask = (
        " Also return 'subjects': a list (max 20) of distinct generic subjects visible across the references."
        if want_subjects
        else " Return 'subjects' as an empty list."
    )
    prompt = (
        f"Analyze these {len(files)} reference visual(s). Describe the shared VISUAL STYLE so a generator can reproduce "
        f"a SIMILAR look without copying specific characters, brands, or text. Cover medium, outlines, color palette, shading, "
        f"texture, background, composition, mood.{motion} Return 'styleName' (2-4 words) and 'styleDescription' "
        f"(40-90 words, containing the exact placeholder [SUBJECT] once).{subjects_ask} {_RULES}"
    )
    raw, meta = call_gemini_json(
        [{"text": prompt}, *visual_parts],
        schema={
            "type": "OBJECT",
            "properties": {
                "styleName": {"type": "STRING"},
                "styleDescription": {"type": "STRING"},
                "subjects": {"type": "ARRAY", "items": {"type": "STRING"}},
            },
            "required": ["styleName", "styleDescription", "subjects"],
        },
        model=model,
        temperature=0.4,
        timeout=60,
        system_instruction=PROMPT_SYSTEM_INSTRUCTION,
    )
    deduped = []
    seen = set()
    for s in raw.get("subjects") or []:
        c = _normalize_ws(s)
        if c and c.lower() not in seen and not check_prompt_ip_risk(c):
            seen.add(c.lower())
            deduped.append(c)
    return {
        "styleName": _normalize_ws(raw.get("styleName")) or "Custom Reference Style",
        "styleDescription": _normalize_ws(raw.get("styleDescription")),
        "subjects": deduped[:20],
        "model": meta["model"],
    }


def generate_prompts(
    *,
    theme: str,
    count: int = 10,
    asset_type: str = "video",
    style_id: str = "",
    style_template: str = "",
    suffix: str | None = None,
    structured: bool = False,
    extra_context: str = "",
    model: str | None = None,
) -> dict:
    clean_theme = _normalize_ws(theme)
    if not clean_theme:
        raise ValueError("Theme cannot be empty.")
    count = max(1, min(100, int(count)))
    asset_type = asset_type if asset_type in ("video", "image", "vector") else "image"

    settings = load_settings()
    if suffix is None:
        suffix = settings.get(f"suffix_{asset_type}", "")

    style_name = "Custom Template"
    if not style_template and style_id:
        match = next((s for s in list_all_styles() if s["id"] == style_id), None)
        if match:
            style_template = match["description"]
            style_name = match["name"]
    elif style_id:
        match = next((s for s in list_all_styles() if s["id"] == style_id), None)
        if match:
            style_name = match["name"]

    warnings: list[str] = []
    theme_ip = check_prompt_ip_risk(clean_theme)
    if theme_ip:
        warnings.append("Theme contains potential IP/trademark term(s): " + ", ".join(theme_ip))
    tpl_ip = check_prompt_ip_risk(style_template)
    if tpl_ip:
        warnings.append("Style template contains potential IP/trademark term(s): " + ", ".join(tpl_ip))

    history_subjects = _recent_history_subjects(asset_type, clean_theme, limit=150)

    chunk_size = 25
    collected: list[dict] = []
    accepted_subjects: list[str] = []
    filtered_ip = 0
    filtered_similar = 0
    rejected_notes: list[str] = []
    guard = 0
    used_meta: dict = {}

    while len(collected) < count and guard < 8:
        guard += 1
        need = min(chunk_size, count - len(collected))
        avoid = [x["subject"] for x in collected[-40:]] + history_subjects[:30]
        if structured:
            item_spec = (
                "Return objects with 'subject' (concise core noun phrase), 'action' (looping motion/state), "
                "'camera' (framing/camera motion), 'lighting' (lighting & palette), and 'negative' (things to avoid)."
            )
            schema = {
                "type": "OBJECT",
                "properties": {
                    "items": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {
                                "subject": {"type": "STRING"},
                                "action": {"type": "STRING"},
                                "camera": {"type": "STRING"},
                                "lighting": {"type": "STRING"},
                                "negative": {"type": "STRING"},
                            },
                            "required": ["subject", "action", "camera", "lighting", "negative"],
                        },
                    }
                },
                "required": ["items"],
            }
        else:
            kind_desc = (
                "ONE short video scene: single subject, one simple looping action, and one camera movement (15-35 words)."
                if asset_type == "video"
                else (
                    "ONE distinct clean vector illustration subject with clear silhouette and flat solid color zones (8-20 words)."
                    if asset_type == "vector"
                    else "ONE single stock illustration/photo subject described concretely (8-22 words)."
                )
            )
            item_spec = f"Each entry in 'items' is an object {{\"subject\": \"...\"}} describing {kind_desc}"
            schema = {
                "type": "OBJECT",
                "properties": {
                    "items": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {"subject": {"type": "STRING"}},
                            "required": ["subject"],
                        },
                    }
                },
                "required": ["items"],
            }

        prompt_lines = [
            f"Theme: \"{clean_theme}\". Generate {need} DIFFERENT stock {asset_type} concepts buyers actually search for on Adobe Stock.",
            item_spec,
            f"Vary compositions, objects, settings, and props so no two items feel repetitive. {_RULES}",
        ]
        if extra_context:
            prompt_lines.append(f"Art direction / market context: {extra_context}")
        if style_template:
            prompt_lines.append(
                "Note: visual style will be applied separately ('"
                + style_template.replace("[SUBJECT]", "the subject")
                + "'), so do not repeat style boilerplate."
            )
        if avoid:
            prompt_lines.append("Avoid repeating these already generated or past concepts: " + "; ".join(avoid[:50]))
        if rejected_notes:
            prompt_lines.append("Previous draft items were rejected for: " + "; ".join(rejected_notes[-6:]) + ". Produce completely fresh, IP-safe alternatives.")

        raw, used_meta = call_gemini_json(
            [{"text": "\n".join(prompt_lines)}],
            schema=schema,
            model=model,
            temperature=0.95,
            timeout=60,
            system_instruction=PROMPT_SYSTEM_INSTRUCTION,
        )
        items = raw.get("items") or []
        if not items:
            break
        added_this_round = 0
        round_ip = 0
        round_sim = 0
        for raw_item in items:
            subj = _normalize_ws(raw_item.get("subject", ""))
            if not subj:
                continue
            action = _normalize_ws(raw_item.get("action", ""))
            camera = _normalize_ws(raw_item.get("camera", ""))
            lighting = _normalize_ws(raw_item.get("lighting", ""))
            ip_hits = check_prompt_ip_risk(" ".join(p for p in (subj, action, camera, lighting) if p))
            if ip_hits:
                filtered_ip += 1
                round_ip += 1
                rejected_notes.append(f"IP risk ({', '.join(ip_hits[:3])})")
                continue
            sim_match = find_similar_subject(subj, accepted_subjects + history_subjects)
            if sim_match:
                filtered_similar += 1
                round_sim += 1
                rejected_notes.append(f"too similar to '{sim_match}'")
                continue
            negative = _normalize_ws(
                raw_item.get(
                    "negative",
                    "brands, logos, trademarks, copyrighted characters, recognizable people, landmarks, text, numbers, watermarks",
                )
            )
            composed_subject = (
                _normalize_ws(", ".join(p for p in (subj, action, camera, lighting) if p))
                if structured
                else subj
            )
            prompt_text = final_prompt(style_template, composed_subject, suffix)
            accepted_subjects.append(subj)
            collected.append({
                "index": len(collected) + 1,
                "type": asset_type,
                "theme": clean_theme,
                "style": style_name,
                "subject": subj,
                "action": action,
                "camera": camera,
                "lighting": lighting,
                "negative": negative,
                "prompt": prompt_text,
            })
            added_this_round += 1
            if len(collected) >= count:
                break
        if added_this_round == 0:
            if (round_ip > 0 or round_sim > 0) and guard < 2:
                continue
            break

    batch = {
        "id": f"pb_{uuid.uuid4().hex[:8]}",
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "theme": clean_theme,
        "type": asset_type,
        "style": style_name,
        "count": len(collected),
        "model": used_meta.get("model", model or ""),
        "key_label": used_meta.get("key_label", ""),
        "warnings": warnings,
        "guard_stats": {
            "filtered_ip": filtered_ip,
            "filtered_similar": filtered_similar,
            "history_checked": len(history_subjects),
        },
        "items": collected,
    }
    save_prompt_batch_to_history(batch)
    return batch


EXPANSION_STRATEGIES: dict[str, str] = {
    "adjacent_series": (
        "Adjacent Series (Same Buyer, Different Subjects): keep the same paying buyer persona and commercial niche, "
        "but generate genuinely different companion subjects, objects, or scenes that belong in the same brand/project collection."
    ),
    "use_case_angles": (
        "New Commercial Layouts & Copy Space: expand the winning concept into distinct commercial layouts buyers license "
        "(hero banners with left/right copy space, overhead flat lays, vertical social ads, isolated icons, or clean presentation backgrounds)."
    ),
    "seasonal_spin": (
        "Seasonal & Campaign Spins (1-3 Months Ahead): adapt the winning buyer niche for upcoming seasonal marketing campaigns, "
        "quarterly business cycles, and commercial holidays."
    ),
}


def expand_winning_asset(
    *,
    winning_title: str,
    winning_keywords: str = "",
    winning_notes: str = "",
    expansion_strategy: str = "adjacent_series",
    count: int = 12,
    asset_type: str = "image",
    style_id: str = "",
    style_template: str = "",
    suffix: str | None = None,
    structured: bool = False,
    model: str | None = None,
    reference_file: tuple[str, bytes] | None = None,
) -> dict:
    """Turn a proven/downloaded Adobe Stock asset into a series of fresh, non-similar, IP-safe follow-up prompts."""
    clean_title = _normalize_ws(winning_title)
    if not clean_title:
        raise ValueError("Winning asset title or concept cannot be empty.")

    count = max(1, min(100, int(count)))
    asset_type = asset_type if asset_type in ("video", "image", "vector") else "image"
    strategy_key = expansion_strategy if expansion_strategy in EXPANSION_STRATEGIES else "adjacent_series"
    strategy_desc = EXPANSION_STRATEGIES[strategy_key]

    settings = load_settings()
    if suffix is None:
        suffix = settings.get(f"suffix_{asset_type}", "")

    style_name = "Custom Template"
    if not style_template and style_id:
        match = next((s for s in list_all_styles() if s["id"] == style_id), None)
        if match:
            style_template = match["description"]
            style_name = match["name"]
    elif style_id:
        match = next((s for s in list_all_styles() if s["id"] == style_id), None)
        if match:
            style_name = match["name"]

    warnings: list[str] = []
    for label, text in (("Winning title", clean_title), ("Winning keywords", winning_keywords), ("Style template", style_template)):
        hits = check_prompt_ip_risk(text)
        if hits:
            warnings.append(f"{label} contains potential IP/trademark term(s): " + ", ".join(hits))

    visual_parts: list[dict] = []
    if reference_file and reference_file[1]:
        fname, raw_bytes = reference_file
        try:
            visual_parts = _bytes_to_image_part(raw_bytes, Path(fname or "winner.jpg").suffix)
        except Exception as exc:
            raise ValueError(f"Could not read winning asset preview ({fname}): {exc}") from exc

    history_subjects = _recent_history_subjects(asset_type, clean_title, limit=150)
    baseline_subjects = [clean_title] + history_subjects

    chunk_size = 25
    collected: list[dict] = []
    accepted_subjects: list[str] = []
    filtered_ip = 0
    filtered_similar = 0
    rejected_notes: list[str] = []
    guard = 0
    used_meta: dict = {}

    while len(collected) < count and guard < 8:
        guard += 1
        need = min(chunk_size, count - len(collected))
        avoid = [clean_title] + [x["subject"] for x in collected[-40:]] + history_subjects[:30]
        if structured:
            item_spec = (
                "Return objects with 'subject' (concise core noun phrase), 'action' (looping motion/state), "
                "'camera' (framing/camera motion), 'lighting' (lighting & palette), and 'negative' (things to avoid)."
            )
            schema = {
                "type": "OBJECT",
                "properties": {
                    "items": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {
                                "subject": {"type": "STRING"},
                                "action": {"type": "STRING"},
                                "camera": {"type": "STRING"},
                                "lighting": {"type": "STRING"},
                                "negative": {"type": "STRING"},
                            },
                            "required": ["subject", "action", "camera", "lighting", "negative"],
                        },
                    }
                },
                "required": ["items"],
            }
        else:
            kind_desc = (
                "ONE short video scene: single subject, one simple looping action, and one camera movement (15-35 words)."
                if asset_type == "video"
                else (
                    "ONE distinct clean vector illustration subject with clear silhouette and flat solid color zones (8-20 words)."
                    if asset_type == "vector"
                    else "ONE single stock illustration/photo subject described concretely (8-22 words)."
                )
            )
            item_spec = f"Each entry in 'items' is an object {{\"subject\": \"...\"}} describing {kind_desc}"
            schema = {
                "type": "OBJECT",
                "properties": {
                    "items": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {"subject": {"type": "STRING"}},
                            "required": ["subject"],
                        },
                    }
                },
                "required": ["items"],
            }

        prompt_lines = [
            f"PROVEN WINNING ASSET (already licensed/downloaded on Adobe Stock): \"{clean_title}\".",
            f"Expansion Strategy: {strategy_desc}",
            f"DO NOT recreate, recolor, or paraphrase the original winning asset (that triggers Adobe Stock 'Similar content in our collection'). Generate {need} genuinely distinct follow-up {asset_type} concepts that appeal to the SAME paying buyer.",
            item_spec,
            f"Vary compositions, objects, settings, and props so every item stands on its own. {_RULES}",
        ]
        if _normalize_ws(winning_keywords):
            prompt_lines.append(f"Winning asset keywords / tags: {_normalize_ws(winning_keywords)}")
        if _normalize_ws(winning_notes):
            prompt_lines.append(f"Contributor buyer angle / notes: {_normalize_ws(winning_notes)}")
        if style_template:
            prompt_lines.append(
                "Note: visual style will be applied separately ('"
                + style_template.replace("[SUBJECT]", "the subject")
                + "'), so do not repeat style boilerplate."
            )
        if avoid:
            prompt_lines.append("Avoid repeating the original winner or these already generated/past concepts: " + "; ".join(avoid[:50]))
        if rejected_notes:
            prompt_lines.append("Previous draft items were rejected for: " + "; ".join(rejected_notes[-6:]) + ". Produce completely fresh, IP-safe alternatives.")

        raw, used_meta = call_gemini_json(
            [{"text": "\n".join(prompt_lines)}, *visual_parts],
            schema=schema,
            model=model,
            temperature=0.95,
            timeout=60,
            system_instruction=PROMPT_SYSTEM_INSTRUCTION,
        )
        items = raw.get("items") or []
        if not items:
            break
        added_this_round = 0
        round_ip = 0
        round_sim = 0
        for raw_item in items:
            subj = _normalize_ws(raw_item.get("subject", ""))
            if not subj:
                continue
            action = _normalize_ws(raw_item.get("action", ""))
            camera = _normalize_ws(raw_item.get("camera", ""))
            lighting = _normalize_ws(raw_item.get("lighting", ""))
            ip_hits = check_prompt_ip_risk(" ".join(p for p in (subj, action, camera, lighting) if p))
            if ip_hits:
                filtered_ip += 1
                round_ip += 1
                rejected_notes.append(f"IP risk ({', '.join(ip_hits[:3])})")
                continue
            sim_match = find_similar_subject(subj, accepted_subjects + baseline_subjects)
            if sim_match:
                filtered_similar += 1
                round_sim += 1
                rejected_notes.append(f"too similar to '{sim_match}'")
                continue
            negative = _normalize_ws(
                raw_item.get(
                    "negative",
                    "brands, logos, trademarks, copyrighted characters, recognizable people, landmarks, text, numbers, watermarks",
                )
            )
            composed_subject = (
                _normalize_ws(", ".join(p for p in (subj, action, camera, lighting) if p))
                if structured
                else subj
            )
            prompt_text = final_prompt(style_template, composed_subject, suffix)
            accepted_subjects.append(subj)
            collected.append({
                "index": len(collected) + 1,
                "type": asset_type,
                "theme": clean_title,
                "style": style_name,
                "subject": subj,
                "action": action,
                "camera": camera,
                "lighting": lighting,
                "negative": negative,
                "prompt": prompt_text,
            })
            added_this_round += 1
            if len(collected) >= count:
                break
        if added_this_round == 0:
            if (round_ip > 0 or round_sim > 0) and guard < 2:
                continue
            break

    batch = {
        "id": f"pb_{uuid.uuid4().hex[:8]}",
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "mode": "expand_winner",
        "expansion_strategy": strategy_key,
        "source_winner": clean_title,
        "theme": f"Expand: {clean_title[:60]}",
        "type": asset_type,
        "style": style_name,
        "count": len(collected),
        "model": used_meta.get("model", model or ""),
        "key_label": used_meta.get("key_label", ""),
        "warnings": warnings,
        "guard_stats": {
            "filtered_ip": filtered_ip,
            "filtered_similar": filtered_similar,
            "history_checked": len(history_subjects),
        },
        "items": collected,
    }
    save_prompt_batch_to_history(batch)
    return batch


def _format_chunk(chunk_items: list[dict], fmt: str, batch_number: int = 1) -> str:
    if fmt == "txt":
        return "\n".join(_normalize_ws(item.get("prompt", "")) for item in chunk_items if item.get("prompt"))

    if fmt == "json_strings":
        payload = [_normalize_ws(item.get("prompt", "")) for item in chunk_items]
    elif fmt == "json_minimal":
        payload = [{"prompt": _normalize_ws(item.get("prompt", ""))} for item in chunk_items]
    elif fmt == "json_scene":
        payload = [
            {
                "scene": idx,
                "batch": batch_number,
                "type": item.get("type", "video"),
                "theme": item.get("theme", ""),
                "subject": item.get("subject", ""),
                "action": item.get("action", ""),
                "camera": item.get("camera", ""),
                "lighting": item.get("lighting", ""),
                "style": item.get("style", ""),
                "negative": item.get("negative", "text, watermark, logos"),
                "prompt": _normalize_ws(item.get("prompt", "")),
            }
            for idx, item in enumerate(chunk_items, start=1)
        ]
    else:  # json_clean default
        payload = [
            {
                "id": idx,
                "type": item.get("type", "video"),
                "theme": item.get("theme", ""),
                "style": item.get("style", ""),
                "subject": item.get("subject", ""),
                "prompt": _normalize_ws(item.get("prompt", "")),
            }
            for idx, item in enumerate(chunk_items, start=1)
        ]
    return json.dumps(payload, indent=2, ensure_ascii=False)


def export_prompts(items: list[dict], *, fmt: str = "json_clean", merge_n: int = 0) -> dict:
    """Format prompt list as Plain Text or Merged/Chunked JSON batches of size `merge_n`."""
    valid_fmts = {"txt", "json_clean", "json_minimal", "json_strings", "json_scene"}
    if fmt not in valid_fmts:
        fmt = "json_clean"
    clean_items = [x for x in items if _normalize_ws(x.get("prompt", ""))]
    n = int(merge_n or 0)
    if n <= 0 or n >= len(clean_items):
        chunks = [clean_items] if clean_items else [[]]
    else:
        chunks = [clean_items[i : i + n] for i in range(0, len(clean_items), n)]

    ext = "txt" if fmt == "txt" else "json"
    files = [
        {
            "part": idx,
            "count": len(chunk),
            "filename": f"flow_prompts_part_{idx:02d}.{ext}" if len(chunks) > 1 else f"flow_prompts_{len(chunk)}.{ext}",
            "content": _format_chunk(chunk, fmt, batch_number=idx),
        }
        for idx, chunk in enumerate(chunks, start=1)
    ]
    return {
        "format": fmt,
        "ext": ext,
        "total_items": len(clean_items),
        "chunk_size": n,
        "part_count": len(files),
        "files": files,
    }


def export_prompts_zip_bytes(items: list[dict], *, fmt: str = "json_clean", merge_n: int = 10) -> bytes:
    exported = export_prompts(items, fmt=fmt, merge_n=merge_n)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_entry in exported["files"]:
            zf.writestr(file_entry["filename"], file_entry["content"].encode("utf-8"))
    return buf.getvalue()
