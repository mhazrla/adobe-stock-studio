"""Thread-safe configuration, binary discovery, and multi-key Gemini storage."""
from __future__ import annotations

import json
import os
import shutil
import threading
import uuid
from pathlib import Path

from . import BASE_DIR, DATA_DIR, JOBS_DIR, KEYS_FILE, SETTINGS_FILE

MODEL_SUGGESTIONS: list[str] = [
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
    "gemini-3.6-flash",
    "gemini-3.7-flash",
    "gemini-3.8-flash",
]

_CONFIG_LOCK = threading.RLock()


def find_inkscape(user_path: str | None = None) -> str | None:
    """Locate Inkscape executable cleanly without launching interactive prompts."""
    candidates: list[str] = []
    for cand in (user_path, os.environ.get("INKSCAPE")):
        if cand:
            candidates.append(cand)
    for name in ("inkscape.com", "inkscape"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    for env_var in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
        base = os.environ.get(env_var)
        if not base:
            continue
        root = Path(base) / "Programs" if env_var == "LOCALAPPDATA" else Path(base)
        for exe in ("inkscape.com", "inkscape.exe"):
            candidates.append(str(root / "Inkscape" / "bin" / exe))
    candidates.extend([
        "/usr/bin/inkscape",
        "/usr/local/bin/inkscape",
        "/Applications/Inkscape.app/Contents/MacOS/inkscape",
    ])
    for path_str in candidates:
        if path_str and Path(path_str).is_file():
            return path_str
    return None


def resolve_ffmpeg(explicit: str | None = None) -> str | None:
    """Locate ffmpeg executable."""
    if explicit and Path(explicit).is_file():
        return explicit
    return shutil.which("ffmpeg")


def resolve_ffprobe(ffmpeg_path: str | None = None) -> str | None:
    """Locate ffprobe alongside ffmpeg or on PATH."""
    if ffmpeg_path:
        sibling = Path(ffmpeg_path).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
        if sibling.is_file():
            return str(sibling)
    return shutil.which("ffprobe")


def default_settings() -> dict:
    return {
        "default_model": "gemini-3.5-flash-lite",
        "fallback_model": "gemini-3.5-flash",
        "model_fallback": True,
        "key_strategy": "priority",
        "inkscape_path": find_inkscape() or "",
        "ffmpeg_path": resolve_ffmpeg() or "",
        "adobe_video_max_mp": 8.2944,
        "adobe_image_max_mp": 80.0,
        "vector_artboard_mp": 16.0,
        "suffix_image": "Single isolated subject, plain solid background, no text, no watermark.",
        "suffix_video": "Smooth natural motion, no text, no watermark, no logos.",
        "suffix_vector": "Flat clean vector shapes, limited palette, crisp edges, isolated on plain white background, no gradients, no text.",
        "pinterest_default_board": "",
        "adobe_contributor_id": "",
        "adobe_contributor_username": "",
        "pinterest_pins_per_day": 5,
    }


def _atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def load_settings(settings_file: Path | None = None) -> dict:
    target = settings_file or SETTINGS_FILE
    with _CONFIG_LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        JOBS_DIR.mkdir(parents=True, exist_ok=True)
        base = default_settings()
        if target.is_file():
            try:
                saved = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(saved, dict):
                    base.update(saved)
            except Exception:
                pass
        else:
            _atomic_write_json(target, base)
        if not base.get("inkscape_path"):
            base["inkscape_path"] = find_inkscape() or ""
        if not base.get("ffmpeg_path"):
            base["ffmpeg_path"] = resolve_ffmpeg() or ""
        return base


def save_settings(updates: dict, settings_file: Path | None = None) -> dict:
    target = settings_file or SETTINGS_FILE
    with _CONFIG_LOCK:
        cur = load_settings(target)
        for key, value in updates.items():
            if key in cur:
                if key == "key_strategy" and value not in ("priority", "round_robin"):
                    continue
                cur[key] = value
        _atomic_write_json(target, cur)
        return cur


def mask_key(raw_key: str) -> str:
    s = str(raw_key or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "*" * len(s)
    return f"{s[:4]}...{s[-4:]}"


def _discover_legacy_key() -> str:
    """Import existing local key cleanly once without ever printing/exposing it."""
    candidates = [
        BASE_DIR / "gemini_key.txt",
        BASE_DIR.parent / "enlarger" / "gemini_key.txt",
        BASE_DIR.parent / "trace2eps" / "gemini_key.txt",
    ]
    for cand in candidates:
        try:
            if cand.is_file():
                val = cand.read_text(encoding="utf-8").strip()
                if val:
                    return val
        except OSError:
            pass
    env_val = os.environ.get("GEMINI_API_KEY", "").strip()
    return env_val


def _load_keys_data(keys_file: Path | None = None) -> dict:
    target = keys_file or KEYS_FILE
    with _CONFIG_LOCK:
        if target.is_file():
            try:
                data = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("keys"), list):
                    return data
            except Exception:
                pass
            return {"keys": []}

        # First-time auto-import if a local key already exists in workspace/env.
        legacy = _discover_legacy_key()
        items: list[dict] = []
        if legacy:
            items.append({
                "id": f"k_{uuid.uuid4().hex[:8]}",
                "label": "Key 1 (Imported)",
                "key": legacy,
                "enabled": True,
                "priority": 1,
            })
        data = {"keys": items}
        _atomic_write_json(target, data)
        return data


def _save_keys_data(data: dict, keys_file: Path | None = None) -> None:
    target = keys_file or KEYS_FILE
    for idx, entry in enumerate(data["keys"], start=1):
        entry["priority"] = idx
    _atomic_write_json(target, data)


def list_keys(masked: bool = True, keys_file: Path | None = None) -> list[dict]:
    data = _load_keys_data(keys_file)
    out: list[dict] = []
    for entry in sorted(data["keys"], key=lambda x: int(x.get("priority", 999))):
        item = {
            "id": str(entry.get("id", "")),
            "label": str(entry.get("label", "Gemini Key")),
            "enabled": bool(entry.get("enabled", True)),
            "priority": int(entry.get("priority", 1)),
            "masked": mask_key(str(entry.get("key", ""))),
        }
        if not masked:
            item["key"] = str(entry.get("key", ""))
        out.append(item)
    return out


def _auto_label(existing: list[dict], preferred: str = "") -> str:
    clean = str(preferred or "").strip()
    if clean:
        return clean
    used = {str(k.get("label", "")).strip().lower() for k in existing}
    idx = len(existing) + 1
    while f"key {idx}" in used:
        idx += 1
    return f"Key {idx}"


def add_key(label: str = "", raw_key: str = "", enabled: bool = True, keys_file: Path | None = None) -> dict:
    clean_key = str(raw_key or "").strip()
    if not clean_key:
        raise ValueError("API key cannot be empty.")
    with _CONFIG_LOCK:
        data = _load_keys_data(keys_file)
        if any(str(k.get("key", "")).strip() == clean_key for k in data["keys"]):
            raise ValueError("This API key is already saved in the pool.")
        clean_label = _auto_label(data["keys"], label)
        entry = {
            "id": f"k_{uuid.uuid4().hex[:8]}",
            "label": clean_label,
            "key": clean_key,
            "enabled": bool(enabled),
            "priority": len(data["keys"]) + 1,
        }
        data["keys"].append(entry)
        _save_keys_data(data, keys_file)
        return {
            "id": entry["id"],
            "label": entry["label"],
            "enabled": entry["enabled"],
            "priority": entry["priority"],
            "masked": mask_key(clean_key),
        }


def parse_bulk_keys_text(text: str) -> list[tuple[str, str]]:
    """Parse multiline/comma-separated bulk Gemini keys with optional per-line labels."""
    import re

    parsed: list[tuple[str, str]] = []
    for raw_line in str(text or "").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        # Handle comma-separated multiple raw keys on one line (e.g. "AIza..., AIza...")
        if "," in line and all(part.strip().startswith("AIza") for part in line.split(",") if part.strip()):
            for part in line.split(","):
                tok = part.strip()
                if tok:
                    parsed.append(("", tok))
            continue
        # Handle "Optional Label: KEY", "Label = KEY", "Label | KEY", or "Label, KEY"
        m = re.match(r"^\s*([^:=|,]+?)\s*[:=|,]\s*(\S+)\s*$", line)
        if m:
            left, right = m.group(1).strip(), m.group(2).strip()
            parsed.append((left, right))
        else:
            parsed.append(("", line))
    return parsed


def add_keys_bulk(
    items_or_text: str | list,
    *,
    enabled: bool = True,
    keys_file: Path | None = None,
) -> dict:
    """Bulk-import Gemini API keys with optional labels, skipping empty or duplicate keys."""
    if isinstance(items_or_text, str):
        pairs = parse_bulk_keys_text(items_or_text)
    elif isinstance(items_or_text, list):
        pairs = []
        for item in items_or_text:
            if isinstance(item, str):
                pairs.extend(parse_bulk_keys_text(item))
            elif isinstance(item, dict):
                pairs.append((str(item.get("label") or "").strip(), str(item.get("key") or "").strip()))
    else:
        raise ValueError("Bulk keys payload must be text or a list.")

    if not pairs:
        raise ValueError("No API keys found to import.")

    added: list[dict] = []
    skipped: list[dict] = []
    with _CONFIG_LOCK:
        data = _load_keys_data(keys_file)
        existing_secrets = {str(k.get("key", "")).strip() for k in data["keys"] if str(k.get("key", "")).strip()}

        for raw_label, raw_key in pairs:
            clean_key = str(raw_key or "").strip()
            if not clean_key:
                skipped.append({"masked": "", "reason": "Empty key"})
                continue
            if clean_key in existing_secrets:
                skipped.append({"masked": mask_key(clean_key), "reason": "Duplicate key"})
                continue
            clean_label = _auto_label(data["keys"], raw_label)
            entry = {
                "id": f"k_{uuid.uuid4().hex[:8]}",
                "label": clean_label,
                "key": clean_key,
                "enabled": bool(enabled),
                "priority": len(data["keys"]) + 1,
            }
            data["keys"].append(entry)
            existing_secrets.add(clean_key)
            added.append({
                "id": entry["id"],
                "label": entry["label"],
                "enabled": entry["enabled"],
                "priority": entry["priority"],
                "masked": mask_key(clean_key),
            })

        if added:
            _save_keys_data(data, keys_file)

    return {
        "added": added,
        "added_count": len(added),
        "skipped": skipped,
        "skipped_count": len(skipped),
    }


def update_key(
    key_id: str,
    *,
    label: str | None = None,
    raw_key: str | None = None,
    enabled: bool | None = None,
    priority: int | None = None,
    keys_file: Path | None = None,
) -> dict:
    with _CONFIG_LOCK:
        data = _load_keys_data(keys_file)
        for entry in data["keys"]:
            if entry.get("id") == key_id:
                if label is not None:
                    clean_label = str(label).strip()
                    if clean_label:
                        entry["label"] = clean_label
                if raw_key is not None and str(raw_key).strip():
                    entry["key"] = str(raw_key).strip()
                if enabled is not None:
                    entry["enabled"] = bool(enabled)
                if priority is not None:
                    entry["priority"] = int(priority)
                data["keys"].sort(key=lambda x: int(x.get("priority", 999)))
                _save_keys_data(data, keys_file)
                return {
                    "id": entry["id"],
                    "label": entry["label"],
                    "enabled": bool(entry["enabled"]),
                    "priority": int(entry["priority"]),
                    "masked": mask_key(entry["key"]),
                }
        raise KeyError(f"Key not found: {key_id}")


def delete_key(key_id: str, keys_file: Path | None = None) -> bool:
    with _CONFIG_LOCK:
        data = _load_keys_data(keys_file)
        before = len(data["keys"])
        data["keys"] = [k for k in data["keys"] if k.get("id") != key_id]
        if len(data["keys"]) == before:
            return False
        _save_keys_data(data, keys_file)
        return True


def reorder_keys(ordered_ids: list[str], keys_file: Path | None = None) -> list[dict]:
    with _CONFIG_LOCK:
        data = _load_keys_data(keys_file)
        by_id = {k["id"]: k for k in data["keys"]}
        reordered: list[dict] = []
        seen: set[str] = set()
        for kid in ordered_ids:
            if kid in by_id and kid not in seen:
                reordered.append(by_id[kid])
                seen.add(kid)
        for k in data["keys"]:
            if k["id"] not in seen:
                reordered.append(k)
        data["keys"] = reordered
        _save_keys_data(data, keys_file)
    return list_keys(masked=True, keys_file=keys_file)
