"""Pinterest distribution engine: 8-source asset normalization, File ID sorting,
duplicate guard, Gemini SEO optimization, auto drip scheduling, and 200-row CSV/ZIP export.
"""
from __future__ import annotations

import copy
import csv
import datetime as dt
import io
import json
import os
import re
import threading
import time
import unicodedata
import urllib.parse
import uuid
import zipfile
from pathlib import Path

from . import DATA_DIR
from .config import load_settings
from .gemini_pool import call_gemini_json

PINTEREST_DIR = DATA_DIR / "pinterest"
BATCHES_FILE = PINTEREST_DIR / "batches.json"
HISTORY_FILE = PINTEREST_DIR / "export_history.json"
_PIN_LOCK = threading.RLock()

SUPPORTED_SOURCES: dict[str, dict[str, str]] = {
    "adobe": {"label": "Adobe Stock", "status": "stable"},
    "dreamstime": {"label": "Dreamstime", "status": "stable"},
    "shutterstock": {"label": "Shutterstock", "status": "beta"},
    "123rf": {"label": "123RF", "status": "beta"},
    "depositphotos": {"label": "Depositphotos", "status": "beta"},
    "freepik": {"label": "Freepik", "status": "experimental"},
    "vecteezy": {"label": "Vecteezy", "status": "experimental"},
    "canva": {"label": "Canva", "status": "beta"},
    "manual": {"label": "Manual / CSV", "status": "stable"},
}

PINTEREST_CSV_HEADERS: list[str] = [
    "Title",
    "Media URL",
    "Pinterest board",
    "Thumbnail",
    "Description",
    "Link",
    "Publish date",
    "Keywords",
]

MAX_TITLE_LEN = 100
MAX_DESC_LEN = 500
MAX_ROWS_PER_CSV = 200
_NUMERIC_ID_RE = re.compile(r"^\d+$")
_LOCALE_RE = re.compile(r"^[a-z]{2}(?:-[a-z]{2})?$", re.IGNORECASE)


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _as_str(value: object) -> str:
    return "" if value is None else str(value).strip()


def _to_https_url(value: object) -> str:
    raw = _as_str(value)
    if not raw:
        return ""
    if raw.startswith("//"):
        raw = "https:" + raw
    try:
        parsed = urllib.parse.urlsplit(raw)
        scheme = parsed.scheme.lower()
        if scheme == "http":
            parsed = parsed._replace(scheme="https")
        elif scheme != "https":
            return ""
        if not parsed.netloc:
            return ""
        return urllib.parse.urlunsplit(parsed)
    except Exception:
        return ""


def _load_json(path: Path, default: object) -> object:
    with _PIN_LOCK:
        try:
            if path.is_file():
                data = json.loads(path.read_text(encoding="utf-8"))
                return data
        except Exception:
            pass
        return copy.deepcopy(default)


def _save_json(path: Path, payload: object) -> None:
    with _PIN_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)


def source_label(source: str) -> str:
    sid = _as_str(source).lower()
    if sid in SUPPORTED_SOURCES:
        return SUPPORTED_SOURCES[sid]["label"]
    return sid or "Microstock"


def source_status(source: str) -> str:
    sid = _as_str(source).lower()
    if sid in SUPPORTED_SOURCES:
        return SUPPORTED_SOURCES[sid]["status"]
    return "experimental"


def normalize_keywords(raw: object) -> list[str]:
    """Normalize tags to match extension asset-contract.js rules."""
    if isinstance(raw, list):
        tokens = raw
    elif isinstance(raw, str):
        tokens = re.split(r"[,;\n\t|]+", raw)
    else:
        tokens = []

    seen: set[str] = set()
    out: list[str] = []
    for tok in tokens:
        cleaned = _as_str(tok).lower()
        cleaned = re.sub(r"^#+", "", cleaned)
        cleaned = re.sub(r'["\'\r\n]', "", cleaned)
        cleaned = re.sub(r"[!?,;.:]+$", "", cleaned)
        cleaned = re.sub(r"^[!?,;.:]+", "", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if len(cleaned) < 2 or len(cleaned) > 50 or cleaned in seen:
            continue
        seen.add(cleaned)
        out.append(cleaned)
    return out


def truncate_at_word(value: object, max_length: int) -> str:
    """Truncate text cleanly at word boundary without leaving dangling punctuation."""
    text = re.sub(r"\s+", " ", _as_str(value)).strip()
    if not text or len(text) <= max_length:
        return text
    truncated = text[:max_length].rstrip()
    last_space = truncated.rfind(" ")
    if last_space >= int(max_length * 0.6):
        truncated = truncated[:last_space].rstrip()
    return re.sub(r"[.,;:!?-]+$", "", truncated).strip()


def normalize_media_status(status: object, media_url: str) -> str:
    s = _as_str(status).lower()
    if s in ("ready", "blocked", "unknown"):
        if not media_url and s == "ready":
            return "unknown"
        return s
    if not media_url:
        return "unknown"
    if re.match(r"^(data:|blob:)", media_url, re.IGNORECASE):
        return "blocked"
    return "ready"


def extract_locale_from_adobe_url(url_value: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(_as_str(url_value))
        segments = [seg for seg in parsed.path.split("/") if seg]
        if not segments:
            return ""
        first = segments[0].lower()
        if first in ("contributor", "images", "video", "vectors", "illustrations", "3d-assets", "templates"):
            return ""
        if _LOCALE_RE.match(first):
            return first
        return ""
    except Exception:
        return ""


def extract_adobe_asset_id(url_value: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(_as_str(url_value))
        qs = urllib.parse.parse_qs(parsed.query)
        q_aid = _as_str((qs.get("asset_id") or [""])[0])
        if _NUMERIC_ID_RE.match(q_aid):
            return q_aid
        segments = [seg for seg in parsed.path.split("/") if seg]
        if not segments:
            return ""
        tail = segments[-1].split("?")[0].split("#")[0]
        return tail if _NUMERIC_ID_RE.match(tail) else ""
    except Exception:
        return ""


def build_adobe_contributor_url(locale: str, contributor_id: str, username: str, asset_id: str) -> str:
    cid = _as_str(contributor_id)
    uname = _as_str(username)
    aid = _as_str(asset_id)
    if not cid or not uname or not aid:
        return ""
    loc = _as_str(locale).lower()
    prefix = f"/{loc}" if loc and _LOCALE_RE.match(loc) else ""
    return (
        f"https://stock.adobe.com{prefix}/contributor/"
        f"{urllib.parse.quote(cid, safe='')}/{urllib.parse.quote(uname, safe='')}"
        f"?asset_id={urllib.parse.quote(aid, safe='')}"
    )


def apply_adobe_contributor_url(item: dict, contributor_id: str, username: str) -> dict:
    """Rewrite Adobe Stock source_url into contributor referral link when ID & username exist."""
    cid = _as_str(contributor_id)
    uname = _as_str(username)
    out = dict(item)
    if out.get("source") != "adobe" or not cid or not uname:
        return out
    src_url = _as_str(out.get("source_url"))
    if src_url:
        try:
            host = urllib.parse.urlsplit(src_url).hostname or ""
            if not re.search(r"(^|\.)stock\.adobe\.com$", host, re.IGNORECASE):
                return out
        except Exception:
            return out
    locale = extract_locale_from_adobe_url(src_url)
    asset_id = _as_str(out.get("source_asset_id")) or extract_adobe_asset_id(src_url)
    if not asset_id:
        return out
    rebuilt = build_adobe_contributor_url(locale, cid, uname, asset_id)
    if rebuilt:
        out["source_url"] = rebuilt
        out["source_asset_id"] = asset_id
    return out


def normalize_asset(
    raw: dict,
    *,
    default_source: str = "",
    order_index: int = 0,
    adobe_contributor_id: str = "",
    adobe_contributor_username: str = "",
) -> dict:
    """Normalize an incoming asset dict (extension camelCase or backend snake_case)."""
    asset = raw if isinstance(raw, dict) else {}
    src = (_as_str(asset.get("source")) or _as_str(default_source) or "manual").lower()

    source_asset_id = _as_str(
        asset.get("sourceAssetId")
        or asset.get("source_asset_id")
        or asset.get("contentId")
        or asset.get("content_id")
        or asset.get("assetId")
        or asset.get("asset_id")
        or asset.get("id")
    )

    image_url = _to_https_url(
        asset.get("imageUrl")
        or asset.get("image_url")
        or asset.get("thumbnailUrl")
        or asset.get("thumbnail_url")
    )
    preview_url = _to_https_url(
        asset.get("previewUrl")
        or asset.get("preview_url")
        or image_url
    )
    media_url = _to_https_url(
        asset.get("mediaUrl")
        or asset.get("media_url")
        or asset.get("originalUrl")
        or asset.get("contentUrl")
        or image_url
        or preview_url
    )
    source_url = _to_https_url(
        asset.get("sourceUrl")
        or asset.get("source_url")
        or asset.get("detailUrl")
        or asset.get("detail_url")
        or asset.get("contentUrl")
        or asset.get("content_url")
        or asset.get("link")
    )

    media_status = normalize_media_status(
        asset.get("mediaStatus") or asset.get("media_status"),
        media_url,
    )

    author_name = _as_str(
        asset.get("authorName")
        or asset.get("author_name")
        or asset.get("author")
        or asset.get("contributor")
        or asset.get("creator")
    )
    attribution = _as_str(asset.get("attribution")) or (
        f"{author_name} on {source_label(src)}" if author_name else source_label(src)
    )
    title = _as_str(asset.get("title") or asset.get("name") or asset.get("headline")) or f"{source_label(src)} asset"
    description = _as_str(asset.get("description") or asset.get("caption"))
    asset_type = _as_str(asset.get("assetType") or asset.get("asset_type") or asset.get("type")) or "Asset"
    keywords = normalize_keywords(asset.get("keywords") or [])

    warnings_raw = asset.get("scanWarnings") or asset.get("scan_warnings") or []
    scan_warnings = [str(w) for w in warnings_raw] if isinstance(warnings_raw, list) else []
    if (not media_url or media_status == "blocked") and "The media URL is unavailable or protected." not in scan_warnings:
        scan_warnings.append("The media URL is unavailable or protected.")

    raw_order = asset.get("orderKey") if "orderKey" in asset else asset.get("order_key", order_index)
    try:
        order_key = int(float(raw_order))
    except Exception:
        order_key = int(order_index)

    item_id = _as_str(asset.get("id"))
    if not item_id or not item_id.startswith("pin_"):
        item_id = f"pin_{uuid.uuid4().hex[:8]}"

    default_selected = media_status != "blocked" and bool(media_url)
    selected = bool(asset["selected"]) if "selected" in asset else default_selected

    normalized = {
        "id": item_id,
        "source": src,
        "source_asset_id": source_asset_id,
        "title": title,
        "original_title": _as_str(asset.get("original_title")) or title,
        "description": description,
        "original_description": _as_str(asset.get("original_description")) or description,
        "keywords": keywords,
        "image_url": image_url or preview_url or media_url,
        "preview_url": preview_url or image_url or media_url,
        "media_url": media_url,
        "thumbnail_url": _to_https_url(asset.get("thumbnail_url") or asset.get("thumbnail")),
        "media_status": media_status,
        "source_url": source_url,
        "asset_type": asset_type,
        "author_name": author_name,
        "attribution": attribution,
        "board_name": _as_str(asset.get("board_name") or asset.get("pinterest_board")),
        "publish_date": _as_str(asset.get("publish_date")),
        "ai_optimized": bool(asset.get("ai_optimized", False)),
        "selected": selected,
        "order_key": order_key,
        "scan_warnings": scan_warnings,
    }
    if adobe_contributor_id and adobe_contributor_username:
        normalized = apply_adobe_contributor_url(normalized, adobe_contributor_id, adobe_contributor_username)
    return normalized


def to_numeric_asset_id(item: dict) -> int | None:
    raw = _as_str((item or {}).get("source_asset_id"))
    if not _NUMERIC_ID_RE.match(raw):
        return None
    return int(raw)


def is_sortable_by_asset_id(items: list[dict]) -> bool:
    return any(to_numeric_asset_id(it) is not None for it in (items or []))


def sort_items(items: list[dict], sort_mode: str = "page") -> list[dict]:
    """Return a new list sorted by page order or numeric File ID (non-numeric IDs always sink)."""
    mode = _as_str(sort_mode).lower() or "page"
    indexed = list(enumerate(items or []))

    if mode not in ("id-desc", "id-asc") or not is_sortable_by_asset_id(items or []):
        indexed.sort(key=lambda pair: (int(pair[1].get("order_key") or 0), pair[0]))
        return [pair[1] for pair in indexed]

    desc = mode == "id-desc"

    def _key(pair: tuple[int, dict]) -> tuple[int, int, int, int]:
        idx, item = pair
        num_id = to_numeric_asset_id(item)
        order_key = int(item.get("order_key") or 0)
        if num_id is None:
            return (1, 0, order_key, idx)
        return (0, -num_id if desc else num_id, order_key, idx)

    indexed.sort(key=_key)
    return [pair[1] for pair in indexed]


# ----------------------------------------------------------------- Duplicate Guard


def duplicate_key(item: dict, board_name: str = "") -> str:
    src = _as_str(item.get("source") or "unknown").lower()
    ident = _as_str(item.get("source_asset_id")) or _as_str(item.get("source_url")) or _as_str(item.get("media_url"))
    board = _as_str(board_name).lower()
    if not ident:
        return ""
    return f"{src}:{ident}:{board}"


def get_export_history() -> dict:
    raw = _load_json(HISTORY_FILE, {"records": {}})
    if isinstance(raw, dict) and isinstance(raw.get("records"), dict):
        return raw["records"]
    return {}


def clear_export_history() -> None:
    _save_json(HISTORY_FILE, {"records": {}})


def record_export_history(items: list[dict], default_board: str) -> int:
    """Persist exported (source, asset_id, board) entries to centralized history."""
    now = _now()
    with _PIN_LOCK:
        records = get_export_history()
        added = 0
        for item in items:
            eff_board = _as_str(item.get("board_name")) or _as_str(default_board)
            dkey = duplicate_key(item, eff_board)
            if not dkey:
                continue
            if dkey not in records:
                added += 1
            records[dkey] = {
                "source": item.get("source", ""),
                "source_asset_id": item.get("source_asset_id", ""),
                "board": eff_board,
                "title": item.get("title", ""),
                "exported_at": now,
            }
        _save_json(HISTORY_FILE, {"records": records, "updated_at": now})
        return added


def annotate_duplicates(items: list[dict], batch_board: str = "", history: dict | None = None) -> list[dict]:
    hist = history if history is not None else get_export_history()
    out: list[dict] = []
    for item in items:
        copy_item = dict(item)
        eff_board = _as_str(copy_item.get("board_name")) or _as_str(batch_board)
        dkey = duplicate_key(copy_item, eff_board) if eff_board else ""
        rec = hist.get(dkey) if dkey else None
        copy_item["is_duplicate"] = bool(rec)
        copy_item["last_exported_at"] = rec.get("exported_at", "") if isinstance(rec, dict) else ""
        out.append(copy_item)
    return out


# ----------------------------------------------------------------- Batch Storage


def _load_batches() -> list[dict]:
    data = _load_json(BATCHES_FILE, [])
    return data if isinstance(data, list) else []


def _save_batches(batches: list[dict]) -> None:
    _save_json(BATCHES_FILE, batches)


def _batch_summary(batch: dict, *, include_items: bool = False) -> dict:
    items = batch.get("items") or []
    ready_count = sum(1 for it in items if it.get("media_status") != "blocked" and it.get("media_url"))
    selected_count = sum(1 for it in items if it.get("selected"))
    out = {
        "id": batch["id"],
        "name": batch.get("name", ""),
        "source": batch.get("source", "manual"),
        "source_label": source_label(batch.get("source", "manual")),
        "source_status": source_status(batch.get("source", "manual")),
        "page_url": batch.get("page_url", ""),
        "board_name": batch.get("board_name", ""),
        "sort_mode": batch.get("sort_mode", "page"),
        "sortable_by_id": is_sortable_by_asset_id(items),
        "adobe_contributor_id": batch.get("adobe_contributor_id", ""),
        "adobe_contributor_username": batch.get("adobe_contributor_username", ""),
        "workflow_id": batch.get("workflow_id", ""),
        "total_count": len(items),
        "ready_count": ready_count,
        "blocked_count": len(items) - ready_count,
        "selected_count": selected_count,
        "created_at": batch.get("created_at", ""),
        "updated_at": batch.get("updated_at", ""),
    }
    if include_items:
        sorted_list = sort_items(items, out["sort_mode"])
        out["items"] = annotate_duplicates(sorted_list, out["board_name"])
    return out


def list_batches() -> list[dict]:
    return [_batch_summary(b, include_items=False) for b in _load_batches()]


def get_batch(batch_id: str, *, include_duplicates: bool = True) -> dict | None:
    for b in _load_batches():
        if b.get("id") == batch_id:
            if include_duplicates:
                return _batch_summary(b, include_items=True)
            res = _batch_summary(b, include_items=False)
            res["items"] = sort_items(b.get("items") or [], res["sort_mode"])
            return res
    return None


def import_batch(
    assets: list[dict],
    *,
    source: str = "",
    page_url: str = "",
    board_name: str = "",
    name: str = "",
    adobe_contributor_id: str = "",
    adobe_contributor_username: str = "",
    workflow_id: str = "",
) -> dict:
    if not isinstance(assets, list) or not assets:
        raise ValueError("Provide a non-empty list of assets to import.")

    settings = load_settings()
    eff_contrib_id = _as_str(adobe_contributor_id) or _as_str(settings.get("adobe_contributor_id"))
    eff_contrib_user = _as_str(adobe_contributor_username) or _as_str(settings.get("adobe_contributor_username"))
    eff_board = _as_str(board_name) or _as_str(settings.get("pinterest_default_board"))
    eff_source = _as_str(source).lower() or _as_str((assets[0] or {}).get("source")).lower() or "manual"

    normalized: list[dict] = []
    for idx, raw in enumerate(assets):
        normalized.append(
            normalize_asset(
                raw,
                default_source=eff_source,
                order_index=idx,
                adobe_contributor_id=eff_contrib_id,
                adobe_contributor_username=eff_contrib_user,
            )
        )

    batch_name = _as_str(name) or f"{source_label(eff_source)} Scan ({time.strftime('%m-%d %H:%M')})"
    batch = {
        "id": f"pinb_{uuid.uuid4().hex[:8]}",
        "name": batch_name,
        "source": eff_source,
        "page_url": _as_str(page_url),
        "board_name": eff_board,
        "sort_mode": "page",
        "adobe_contributor_id": eff_contrib_id,
        "adobe_contributor_username": eff_contrib_user,
        "workflow_id": _as_str(workflow_id),
        "items": normalized,
        "created_at": _now(),
        "updated_at": _now(),
    }

    with _PIN_LOCK:
        batches = _load_batches()
        batches.insert(0, batch)
        del batches[60:]
        _save_batches(batches)
    return _batch_summary(batch, include_items=True)


def import_from_csv_text(csv_text: str, *, name: str = "", board_name: str = "") -> dict:
    """Parse an existing Pinterest 8-column CSV or compatible stock CSV into a batch."""
    text = str(csv_text or "").lstrip("\ufeff").strip()
    if not text:
        raise ValueError("CSV content cannot be empty.")

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError("CSV header row could not be detected.")

    assets: list[dict] = []
    detected_board = _as_str(board_name)
    for idx, raw_row in enumerate(reader):
        lowered = {str(k or "").strip().lower(): _as_str(v) for k, v in raw_row.items()}
        title = lowered.get("title") or ""
        media_url = lowered.get("media url") or lowered.get("media_url") or lowered.get("image url") or lowered.get("image_url") or ""
        link = lowered.get("link") or lowered.get("source url") or lowered.get("source_url") or lowered.get("url") or ""
        desc = lowered.get("description") or ""
        kws = lowered.get("keywords") or ""
        row_board = lowered.get("pinterest board") or lowered.get("board") or ""
        pub = lowered.get("publish date") or lowered.get("publish_date") or ""
        thumb = lowered.get("thumbnail") or ""
        if row_board and not detected_board:
            detected_board = row_board
        if not title and not media_url:
            continue

        guessed_source = "manual"
        for src_id, domain_hint in (
            ("adobe", "stock.adobe.com"),
            ("dreamstime", "dreamstime.com"),
            ("shutterstock", "shutterstock.com"),
            ("123rf", "123rf.com"),
            ("depositphotos", "depositphotos.com"),
            ("freepik", "freepik.com"),
            ("vecteezy", "vecteezy.com"),
            ("canva", "canva.com"),
        ):
            if domain_hint in link.lower() or domain_hint in media_url.lower():
                guessed_source = src_id
                break

        asset_id = extract_adobe_asset_id(link) if guessed_source == "adobe" else ""
        assets.append({
            "source": guessed_source,
            "source_asset_id": asset_id or f"csv-{idx + 1}",
            "title": title or f"CSV Asset {idx + 1}",
            "media_url": media_url,
            "image_url": thumb or media_url,
            "preview_url": thumb or media_url,
            "thumbnail_url": thumb,
            "source_url": link,
            "description": desc,
            "keywords": kws,
            "board_name": row_board if row_board and row_board != detected_board else "",
            "publish_date": pub,
            "order_key": idx,
        })

    if not assets:
        raise ValueError("No usable asset rows were found in that CSV.")
    return import_batch(
        assets,
        source=assets[0]["source"] if len({a["source"] for a in assets}) == 1 else "manual",
        board_name=detected_board,
        name=_as_str(name) or f"CSV Import ({len(assets)} rows)",
    )


def update_batch(batch_id: str, patch: dict) -> dict:
    with _PIN_LOCK:
        batches = _load_batches()
        for batch in batches:
            if batch.get("id") == batch_id:
                for key in ("name", "board_name", "sort_mode", "adobe_contributor_id", "adobe_contributor_username", "workflow_id"):
                    if key in patch and patch[key] is not None:
                        val = _as_str(patch[key])
                        if key == "sort_mode" and val not in ("page", "id-desc", "id-asc"):
                            continue
                        batch[key] = val
                batch["updated_at"] = _now()
                _save_batches(batches)
                return _batch_summary(batch, include_items=True)
        raise KeyError(f"Pinterest batch not found: {batch_id}")


def delete_batch(batch_id: str) -> bool:
    with _PIN_LOCK:
        batches = _load_batches()
        kept = [b for b in batches if b.get("id") != batch_id]
        if len(kept) == len(batches):
            return False
        _save_batches(kept)
        return True


def update_batch_item(batch_id: str, item_id: str, patch: dict) -> dict:
    with _PIN_LOCK:
        batches = _load_batches()
        for batch in batches:
            if batch.get("id") != batch_id:
                continue
            for idx, item in enumerate(batch.get("items") or []):
                if item.get("id") != item_id:
                    continue
                if "selected" in patch:
                    item["selected"] = bool(patch["selected"])
                if "title" in patch and patch["title"] is not None:
                    item["title"] = truncate_at_word(patch["title"], MAX_TITLE_LEN) or item["title"]
                if "description" in patch and patch["description"] is not None:
                    item["description"] = truncate_at_word(patch["description"], MAX_DESC_LEN)
                if "keywords" in patch and patch["keywords"] is not None:
                    item["keywords"] = normalize_keywords(patch["keywords"])
                if "source_url" in patch and patch["source_url"] is not None:
                    url = _to_https_url(patch["source_url"])
                    if url or patch["source_url"] == "":
                        item["source_url"] = url
                if "board_name" in patch and patch["board_name"] is not None:
                    item["board_name"] = _as_str(patch["board_name"])
                if "publish_date" in patch and patch["publish_date"] is not None:
                    item["publish_date"] = _as_str(patch["publish_date"])
                if "thumbnail_url" in patch and patch["thumbnail_url"] is not None:
                    item["thumbnail_url"] = _to_https_url(patch["thumbnail_url"])
                batch["items"][idx] = item
                batch["updated_at"] = _now()
                _save_batches(batches)
                return _batch_summary(batch, include_items=True)
            raise KeyError(f"Item '{item_id}' not found in batch '{batch_id}'.")
        raise KeyError(f"Pinterest batch not found: {batch_id}")


def bulk_select_items(batch_id: str, *, action: str = "ready", board_name: str = "") -> dict:
    act = _as_str(action).lower() or "ready"
    history = get_export_history() if act == "non_duplicates" else {}
    with _PIN_LOCK:
        batches = _load_batches()
        for batch in batches:
            if batch.get("id") != batch_id:
                continue
            eff_batch_board = _as_str(board_name) or _as_str(batch.get("board_name"))
            for item in batch.get("items") or []:
                is_ready = item.get("media_status") != "blocked" and bool(item.get("media_url"))
                if act == "all":
                    item["selected"] = True
                elif act == "none":
                    item["selected"] = False
                elif act == "ready":
                    item["selected"] = is_ready
                elif act == "non_duplicates":
                    eff_board = _as_str(item.get("board_name")) or eff_batch_board
                    dkey = duplicate_key(item, eff_board) if eff_board else ""
                    item["selected"] = is_ready and not (dkey and dkey in history)
            batch["updated_at"] = _now()
            _save_batches(batches)
            return _batch_summary(batch, include_items=True)
        raise KeyError(f"Pinterest batch not found: {batch_id}")


def apply_batch_contributor_links(batch_id: str, contributor_id: str, username: str) -> dict:
    cid = _as_str(contributor_id)
    uname = _as_str(username)
    if not cid or not uname:
        raise ValueError("Both contributor_id and username are required.")
    with _PIN_LOCK:
        batches = _load_batches()
        for batch in batches:
            if batch.get("id") != batch_id:
                continue
            batch["adobe_contributor_id"] = cid
            batch["adobe_contributor_username"] = uname
            batch["items"] = [apply_adobe_contributor_url(it, cid, uname) for it in (batch.get("items") or [])]
            batch["updated_at"] = _now()
            _save_batches(batches)
            return _batch_summary(batch, include_items=True)
        raise KeyError(f"Pinterest batch not found: {batch_id}")


# ------------------------------------------------------- Gemini SEO Optimizer


def optimize_batch_with_gemini(
    batch_id: str,
    *,
    item_ids: list[str] | None = None,
    angle_hint: str = "",
    suggest_board: bool = False,
    model: str | None = None,
) -> dict:
    """Rewrite titles, descriptions, and Pinterest keywords for selected items using Gemini."""
    batch = get_batch(batch_id, include_duplicates=False)
    if not batch:
        raise KeyError(f"Pinterest batch not found: {batch_id}")

    wanted = set(item_ids) if item_ids else None
    targets = [
        it for it in batch["items"]
        if (wanted is None and it.get("selected")) or (wanted is not None and it.get("id") in wanted)
    ]
    targets = [it for it in targets if it.get("media_status") != "blocked"]
    if not targets:
        raise ValueError("No selected ready items to optimize.")

    schema = {
        "type": "ARRAY",
        "items": {
            "type": "OBJECT",
            "properties": {
                "id": {"type": "STRING"},
                "title": {"type": "STRING"},
                "description": {"type": "STRING"},
                "keywords": {"type": "ARRAY", "items": {"type": "STRING"}},
                "suggested_board": {"type": "STRING"},
            },
            "required": ["id", "title", "description", "keywords"],
        },
    }

    updates: dict[str, dict] = {}
    errors: list[str] = []
    chunk_size = 12
    used_meta: dict = {}

    for start in range(0, len(targets), chunk_size):
        chunk = targets[start : start + chunk_size]
        compact_items = [
            {
                "id": it["id"],
                "source": source_label(it["source"]),
                "asset_type": it.get("asset_type", "Asset"),
                "current_title": it.get("title", ""),
                "current_description": it.get("description", ""),
                "keywords": it.get("keywords", [])[:20],
            }
            for it in chunk
        ]
        hint_line = f"Extra audience/SEO angle: {angle_hint.strip()}\n" if _as_str(angle_hint) else ""
        board_line = (
            "Also populate 'suggested_board' with a concise English Pinterest board/section name (e.g. 'Design Assets / Vector Icons').\n"
            if suggest_board
            else "Set 'suggested_board' to empty string unless clearly needed.\n"
        )
        prompt = (
            "You are a Pinterest SEO specialist optimizing microstock portfolio pins for clicks and saves.\n"
            "Write natural, inspiring, search-friendly English copy grounded accurately in each asset's subject.\n"
            f"{hint_line}{board_line}"
            "Strict constraints per item:\n"
            "- Keep the exact 'id'.\n"
            "- 'title': max 95 characters, high-intent Pinterest search phrase, no clickbait spam.\n"
            "- 'description': max 460 characters, include practical designer/creator use-cases and a clear call-to-action.\n"
            "- 'keywords': 8 to 15 lowercase English search tags.\n"
            f"Input items JSON:\n{json.dumps(compact_items, ensure_ascii=False)}"
        )
        try:
            parsed, meta = call_gemini_json(
                parts=[{"text": prompt}],
                schema=schema,
                model=model or load_settings().get("default_model"),
                temperature=0.7,
                timeout=60,
            )
            used_meta = meta
            if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
                rows = parsed["items"]
            elif isinstance(parsed, list):
                rows = parsed
            else:
                rows = []
            for entry in rows:
                if isinstance(entry, dict) and entry.get("id"):
                    updates[str(entry["id"])] = entry
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc))

    if not updates and errors:
        raise RuntimeError(errors[0])

    optimized_count = 0
    with _PIN_LOCK:
        batches = _load_batches()
        for raw_batch in batches:
            if raw_batch.get("id") != batch_id:
                continue
            suggested_boards: list[str] = []
            for idx, item in enumerate(raw_batch.get("items") or []):
                upd = updates.get(item.get("id", ""))
                if not upd:
                    continue
                if not item.get("original_title"):
                    item["original_title"] = item.get("title", "")
                if not item.get("original_description"):
                    item["original_description"] = item.get("description", "")
                new_title = truncate_at_word(upd.get("title"), MAX_TITLE_LEN)
                new_desc = truncate_at_word(upd.get("description"), MAX_DESC_LEN)
                new_kws = normalize_keywords(upd.get("keywords") or [])
                if new_title:
                    item["title"] = new_title
                if new_desc:
                    item["description"] = new_desc
                if new_kws:
                    item["keywords"] = new_kws
                item["ai_optimized"] = True
                if _as_str(upd.get("suggested_board")):
                    suggested_boards.append(_as_str(upd.get("suggested_board")))
                raw_batch["items"][idx] = item
                optimized_count += 1
            if suggest_board and not _as_str(raw_batch.get("board_name")) and suggested_boards:
                raw_batch["board_name"] = suggested_boards[0]
            raw_batch["updated_at"] = _now()
            _save_batches(batches)
            refreshed = _batch_summary(raw_batch, include_items=True)
            return {
                "batch": refreshed,
                "optimized_count": optimized_count,
                "failed_count": max(0, len(targets) - optimized_count),
                "errors": errors,
                "model": used_meta.get("model", ""),
                "key_label": used_meta.get("key_label", ""),
            }
    raise KeyError(f"Pinterest batch not found: {batch_id}")


# --------------------------------------------------------- Auto Drip Scheduler


def apply_drip_schedule(
    batch_id: str,
    *,
    start_date: str = "",
    pins_per_day: int = 5,
    start_hour_utc: int = 14,
    interval_minutes: int | None = None,
    sort_mode: str | None = None,
    skip_duplicates: bool = False,
) -> dict:
    """Assign staggered UTC Publish dates (YYYY-MM-DDTHH:MM:SS) to selected exportable items."""
    date_str = _as_str(start_date)
    if date_str:
        try:
            base_date = dt.date.fromisoformat(date_str[:10])
        except ValueError as exc:
            raise ValueError(f"Invalid start_date '{date_str}'. Use YYYY-MM-DD.") from exc
    else:
        base_date = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).date()

    ppd = max(1, min(50, int(pins_per_day or 5)))
    start_hr = max(0, min(23, int(start_hour_utc if start_hour_utc is not None else 14)))
    if interval_minutes is None:
        step_min = max(10, min(180, int(600 // ppd))) if ppd > 1 else 0
    else:
        step_min = max(5, min(360, int(interval_minutes)))

    history = get_export_history() if skip_duplicates else {}
    with _PIN_LOCK:
        batches = _load_batches()
        for batch in batches:
            if batch.get("id") != batch_id:
                continue
            eff_sort = _as_str(sort_mode) or batch.get("sort_mode", "page")
            eff_board = _as_str(batch.get("board_name"))
            ordered = sort_items(batch.get("items") or [], eff_sort)
            scheduled_by_id: dict[str, str] = {}
            slot_idx = 0
            for item in ordered:
                if not item.get("selected"):
                    continue
                if item.get("media_status") == "blocked" or not item.get("media_url"):
                    continue
                if skip_duplicates:
                    bname = _as_str(item.get("board_name")) or eff_board
                    dkey = duplicate_key(item, bname) if bname else ""
                    if dkey and dkey in history:
                        continue
                day_offset = slot_idx // ppd
                within_day = slot_idx % ppd
                cur_day = base_date + dt.timedelta(days=day_offset)
                day_start = dt.datetime(cur_day.year, cur_day.month, cur_day.day, start_hr, 0, 0, tzinfo=dt.timezone.utc)
                slot_dt = day_start + dt.timedelta(minutes=within_day * step_min)
                if slot_dt.date() != cur_day:
                    slot_dt = dt.datetime(cur_day.year, cur_day.month, cur_day.day, 23, 55, 0, tzinfo=dt.timezone.utc)
                scheduled_by_id[item["id"]] = slot_dt.strftime("%Y-%m-%dT%H:%M:%S")
                slot_idx += 1

            for item in batch.get("items") or []:
                if item["id"] in scheduled_by_id:
                    item["publish_date"] = scheduled_by_id[item["id"]]
            batch["updated_at"] = _now()
            _save_batches(batches)
            return {
                "batch": _batch_summary(batch, include_items=True),
                "scheduled_count": len(scheduled_by_id),
            }
        raise KeyError(f"Pinterest batch not found: {batch_id}")


def clear_drip_schedule(batch_id: str) -> dict:
    with _PIN_LOCK:
        batches = _load_batches()
        for batch in batches:
            if batch.get("id") != batch_id:
                continue
            for item in batch.get("items") or []:
                item["publish_date"] = ""
            batch["updated_at"] = _now()
            _save_batches(batches)
            return {"batch": _batch_summary(batch, include_items=True), "scheduled_count": 0}
        raise KeyError(f"Pinterest batch not found: {batch_id}")


# ------------------------------------------------------------ CSV / ZIP Export


def _make_fallback_description(item: dict) -> str:
    existing = _as_str(item.get("description"))
    if existing:
        return truncate_at_word(existing, MAX_DESC_LEN)
    title = _as_str(item.get("title")) or "Microstock asset"
    asset_type = _as_str(item.get("asset_type")) or "Asset"
    slabel = source_label(item.get("source", ""))
    author = _as_str(item.get("author_name") or item.get("attribution") or slabel)
    return truncate_at_word(f"{title}. {asset_type} by {author}.", MAX_DESC_LEN)


def _make_csv_keywords(item: dict) -> str:
    kws = normalize_keywords(item.get("keywords") or [])
    if not kws:
        slabel = source_label(item.get("source", "")).lower()
        atype = (_as_str(item.get("asset_type")) or "asset").lower()
        kws = [k for k in (slabel, atype) if k]
    return ", ".join(kws)


def _slug_filename(value: str) -> str:
    norm = unicodedata.normalize("NFKD", _as_str(value)).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", norm).strip("-").lower()
    return slug[:40] or "pinterest-assets"


def export_batch_csv(
    batch_id: str,
    *,
    board_name: str | None = None,
    sort_mode: str | None = None,
    skip_duplicates: bool = True,
    chunk_size: int = MAX_ROWS_PER_CSV,
    record_history: bool = False,
) -> dict:
    """Build 8-column Pinterest bulk-import CSV text split cleanly at <=200 rows per file."""
    batch = get_batch(batch_id, include_duplicates=False)
    if not batch:
        raise KeyError(f"Pinterest batch not found: {batch_id}")

    eff_board = _as_str(board_name) if board_name is not None else _as_str(batch.get("board_name"))
    eff_sort = _as_str(sort_mode) or batch.get("sort_mode", "page")
    limit = max(1, min(MAX_ROWS_PER_CSV, int(chunk_size or MAX_ROWS_PER_CSV)))

    history = get_export_history()
    ordered = sort_items(batch["items"], eff_sort)

    rows_data: list[list[str]] = []
    exported_items: list[dict] = []
    skipped_unselected = 0
    skipped_blocked = 0
    skipped_duplicates = 0

    for item in ordered:
        if not item.get("selected"):
            skipped_unselected += 1
            continue
        if item.get("media_status") == "blocked" or not _as_str(item.get("media_url")):
            skipped_blocked += 1
            continue
        row_board = _as_str(item.get("board_name")) or eff_board
        if skip_duplicates and row_board:
            dkey = duplicate_key(item, row_board)
            if dkey and dkey in history:
                skipped_duplicates += 1
                continue
        if not row_board:
            raise ValueError("Enter a Pinterest board name before exporting CSV.")

        rows_data.append([
            truncate_at_word(item.get("title") or f"{source_label(item.get('source', ''))} asset", MAX_TITLE_LEN),
            _as_str(item.get("media_url")),
            row_board,
            _as_str(item.get("thumbnail_url")),
            _make_fallback_description(item),
            _as_str(item.get("source_url")),
            _as_str(item.get("publish_date")),
            _make_csv_keywords(item),
        ])
        exported_items.append(item)

    if not rows_data:
        raise ValueError("No exportable ready items matched your current selection and duplicate filters.")

    base_slug = _slug_filename(eff_board or batch.get("name") or "pinterest")
    date_tag = time.strftime("%Y-%m-%d")
    total_parts = (len(rows_data) + limit - 1) // limit
    files: list[dict] = []

    for part_idx in range(total_parts):
        chunk_rows = rows_data[part_idx * limit : (part_idx + 1) * limit]
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\r\n", quoting=csv.QUOTE_MINIMAL)
        writer.writerow(PINTEREST_CSV_HEADERS)
        writer.writerows(chunk_rows)
        suffix = f"_part{part_idx + 1:02d}" if total_parts > 1 else ""
        fname = f"pinterest-{base_slug}-{date_tag}{suffix}.csv"
        files.append({
            "part": part_idx + 1,
            "filename": fname,
            "row_count": len(chunk_rows),
            "content": buf.getvalue(),
        })

    if record_history:
        record_export_history(exported_items, eff_board)

    return {
        "batch_id": batch_id,
        "board_name": eff_board,
        "sort_mode": eff_sort,
        "chunk_size": limit,
        "total_rows": len(rows_data),
        "part_count": len(files),
        "skipped_unselected": skipped_unselected,
        "skipped_blocked": skipped_blocked,
        "skipped_duplicates": skipped_duplicates,
        "files": files,
    }


def export_batch_zip_bytes(exported: dict) -> bytes:
    """Package multi-part Pinterest CSV exports into an in-memory UTF-8 BOM ZIP."""
    mem = io.BytesIO()
    with zipfile.ZipFile(mem, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_entry in exported.get("files") or []:
            content_bytes = ("\ufeff" + str(file_entry.get("content") or "")).encode("utf-8")
            zf.writestr(file_entry["filename"], content_bytes)
    mem.seek(0)
    return mem.read()
