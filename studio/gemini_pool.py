"""Multi-key Gemini client with priority failover, cooldowns, round-robin, and model fallback."""
from __future__ import annotations

import json
import re
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .config import MODEL_SUGGESTIONS, list_keys, load_settings

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
COOLDOWN_SECONDS = 60.0

_STATE_LOCK = threading.Lock()
_HEALTH: dict[str, dict] = {}
_RR_CURSOR = 0


class GeminiPoolError(RuntimeError):
    """Raised when all available Gemini keys/fallback models fail."""


def reset_pool_health() -> None:
    """Clear in-memory key health metrics (primarily for testing and manual resets)."""
    global _RR_CURSOR
    with _STATE_LOCK:
        _HEALTH.clear()
        _RR_CURSOR = 0


def _ensure_health(key_id: str) -> dict:
    entry = _HEALTH.get(key_id)
    if entry is None:
        entry = {
            "status": "healthy",
            "cooldown_until": 0.0,
            "last_error": "",
            "success_count": 0,
            "error_count": 0,
            "last_used": None,
        }
        _HEALTH[key_id] = entry
    return entry


def _mark_success(key_id: str) -> None:
    with _STATE_LOCK:
        entry = _ensure_health(key_id)
        entry["status"] = "healthy"
        entry["cooldown_until"] = 0.0
        entry["last_error"] = ""
        entry["success_count"] += 1
        entry["last_used"] = time.time()


def _mark_cooldown(key_id: str, reason: str, seconds: float = COOLDOWN_SECONDS) -> None:
    with _STATE_LOCK:
        entry = _ensure_health(key_id)
        entry["status"] = "cooldown"
        entry["cooldown_until"] = time.time() + seconds
        entry["last_error"] = reason[:240]
        entry["error_count"] += 1
        entry["last_used"] = time.time()


def _mark_invalid(key_id: str, reason: str) -> None:
    with _STATE_LOCK:
        entry = _ensure_health(key_id)
        entry["status"] = "invalid"
        entry["cooldown_until"] = 0.0
        entry["last_error"] = reason[:240]
        entry["error_count"] += 1
        entry["last_used"] = time.time()


def extract_json(text: str) -> object:
    """Parse JSON from model output, tolerating markdown fences and trailing text."""
    clean = str(text or "").strip()
    try:
        return json.loads(clean)
    except Exception:
        pass
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", clean, flags=re.IGNORECASE)
    if fenced:
        try:
            return json.loads(fenced.group(1).strip())
        except Exception:
            pass
    starts = [idx for idx in (clean.find("{"), clean.find("[")) if idx >= 0]
    first = min(starts) if starts else -1
    last = max(clean.rfind("}"), clean.rfind("]"))
    if first >= 0 and last > first:
        try:
            return json.loads(clean[first : last + 1])
        except Exception:
            pass
    raise GeminiPoolError("Gemini returned unreadable JSON output.")


def _explain_http_error(status: int, body_text: str, model: str) -> tuple[str, str]:
    """Return (kind, readable_message). kind in {'invalid','cooldown','schema','fatal'}."""
    msg = ""
    try:
        msg = json.loads(body_text).get("error", {}).get("message", "")
    except Exception:
        msg = ""
    if status in (401, 403) or (status == 400 and re.search(r"api[_\s]?key", msg, re.IGNORECASE)):
        return "invalid", f"Invalid or unauthorized API key ({status}): {msg or 'check Gemini key'}".strip()
    if status == 400 and re.search(r"schema|response_schema|responseSchema", msg or body_text, re.IGNORECASE):
        return "schema", msg or "responseSchema not supported by model"
    if status == 404:
        return "fatal", f"Model '{model}' not found (404). {msg}".strip()
    if status == 429:
        return "cooldown", f"Rate limit / quota reached (429). {msg}".strip()
    if status >= 500:
        return "cooldown", f"Gemini server error ({status}). {msg}".strip()
    return "fatal", f"Gemini error {status}: {msg or body_text[:200]}"


def _default_transport(
    *,
    api_key: str,
    model: str,
    parts: list[dict],
    schema: dict | None,
    temperature: float,
    timeout: int,
    max_output_tokens: int,
    system_instruction: str | None = None,
) -> tuple[int, str]:
    url = f"{GEMINI_BASE}/{urllib.parse.quote(model, safe='')}:generateContent"
    gen_cfg: dict = {
        "temperature": temperature,
        "maxOutputTokens": max_output_tokens,
        "responseMimeType": "application/json",
    }
    if schema is not None:
        gen_cfg["responseSchema"] = schema
    payload: dict = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": gen_cfg,
    }
    if system_instruction and str(system_instruction).strip():
        payload["systemInstruction"] = {"parts": [{"text": str(system_instruction).strip()}]}
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status), resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        return int(exc.code), body


def _parse_generate_response(body_text: str) -> object:
    data = json.loads(body_text)
    if data.get("promptFeedback", {}).get("blockReason"):
        reason = data["promptFeedback"]["blockReason"]
        raise GeminiPoolError(f"Blocked by Gemini safety filter ({reason}).")
    candidates = data.get("candidates") or []
    cand = candidates[0] if candidates else {}
    parts = (cand.get("content") or {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought"))
    if not text:
        finish = cand.get("finishReason")
        if finish and finish != "STOP":
            raise GeminiPoolError(f"Gemini returned empty output ({finish}).")
        raise GeminiPoolError("Gemini returned an empty answer.")
    return extract_json(text)


def _select_ordered_keys(keys_file: Path | None = None, strategy: str = "priority", key_id_override: str | None = None) -> list[dict]:
    global _RR_CURSOR
    raw_keys = list_keys(masked=False, keys_file=keys_file)
    if key_id_override:
        matched = [k for k in raw_keys if k["id"] == key_id_override]
        if not matched:
            raise GeminiPoolError(f"Requested Gemini key '{key_id_override}' not found.")
        return matched

    enabled = [k for k in raw_keys if k.get("enabled") and k.get("key")]
    if not enabled:
        raise GeminiPoolError("No enabled Gemini API keys found. Add or enable one in Settings.")

    now = time.time()
    with _STATE_LOCK:
        if strategy == "round_robin" and len(enabled) > 1:
            start = _RR_CURSOR % len(enabled)
            _RR_CURSOR += 1
            ordered = enabled[start:] + enabled[:start]
        else:
            ordered = enabled

        active: list[dict] = []
        cooling: list[tuple[float, dict]] = []
        invalid: list[dict] = []
        for k in ordered:
            h = _ensure_health(k["id"])
            if h["status"] == "invalid":
                invalid.append(k)
            elif h["cooldown_until"] > now:
                cooling.append((h["cooldown_until"], k))
            else:
                if h["status"] == "cooldown":
                    h["status"] = "healthy"
                    h["cooldown_until"] = 0.0
                active.append(k)

        if active:
            return active
        if cooling:
            cooling.sort(key=lambda pair: pair[0])
            return [pair[1] for pair in cooling]
        raise GeminiPoolError("All enabled Gemini keys are currently marked invalid. Check or re-test keys in Settings.")


def call_gemini_json(
    parts: list[dict],
    *,
    schema: dict | None = None,
    model: str | None = None,
    temperature: float = 0.8,
    timeout: int = 60,
    max_output_tokens: int = 8192,
    system_instruction: str | None = None,
    key_id_override: str | None = None,
    fallback_model: str | None = None,
    keys_file: Path | None = None,
    settings_file: Path | None = None,
    transport=None,
) -> tuple[object, dict]:
    """Call Gemini API across configured key pool with failover and optional model fallback."""
    settings = load_settings(settings_file)
    primary_model = (model or settings.get("default_model") or MODEL_SUGGESTIONS[0]).strip()
    fb_model = (fallback_model if fallback_model is not None else settings.get("fallback_model") or "").strip()
    use_model_fallback = bool(settings.get("model_fallback", True)) and not key_id_override
    strategy = settings.get("key_strategy", "priority")
    send_fn = transport or _default_transport

    models_to_try = [primary_model]
    if use_model_fallback and fb_model and fb_model != primary_model:
        models_to_try.append(fb_model)

    errors: list[str] = []

    for current_model in models_to_try:
        try:
            candidates = _select_ordered_keys(keys_file=keys_file, strategy=strategy, key_id_override=key_id_override)
        except GeminiPoolError as exc:
            errors.append(str(exc))
            break

        for key_entry in candidates:
            kid = key_entry["id"]
            klabel = key_entry["label"]
            raw_key = key_entry["key"]
            try:
                send_kwargs: dict = {
                    "api_key": raw_key,
                    "model": current_model,
                    "parts": parts,
                    "schema": schema,
                    "temperature": temperature,
                    "timeout": timeout,
                    "max_output_tokens": max_output_tokens,
                }
                if system_instruction and str(system_instruction).strip():
                    send_kwargs["system_instruction"] = str(system_instruction).strip()

                status, body = send_fn(**send_kwargs)
                if status == 400 and schema is not None:
                    kind, _ = _explain_http_error(status, body, current_model)
                    if kind == "schema":
                        send_kwargs["schema"] = None
                        status, body = send_fn(**send_kwargs)

                if 200 <= status < 300:
                    parsed = _parse_generate_response(body)
                    _mark_success(kid)
                    return parsed, {"key_id": kid, "key_label": klabel, "model": current_model}

                kind, msg = _explain_http_error(status, body, current_model)
                errors.append(f"{klabel} ({current_model}): {msg}")
                if kind == "invalid":
                    _mark_invalid(kid, msg)
                    continue
                if kind == "cooldown":
                    _mark_cooldown(kid, msg)
                    continue
                if kind == "fatal":
                    # e.g. 404 model not found: break out of keys for this model so model fallback runs
                    if status == 404:
                        break
                    continue

            except (TimeoutError, socket.timeout) as exc:
                msg = f"Request timeout ({exc})"
                errors.append(f"{klabel} ({current_model}): {msg}")
                _mark_cooldown(kid, msg)
                continue
            except urllib.error.URLError as exc:
                msg = f"Network error ({exc.reason})"
                errors.append(f"{klabel} ({current_model}): {msg}")
                _mark_cooldown(kid, msg)
                continue
            except GeminiPoolError:
                raise
            except Exception as exc:
                msg = f"Unexpected error ({exc})"
                errors.append(f"{klabel} ({current_model}): {msg}")
                _mark_cooldown(kid, msg)
                continue

    summary = " | ".join(errors[-4:]) if errors else "No healthy Gemini API key available."
    raise GeminiPoolError(summary)


def test_key(key_id: str, *, model: str | None = None, keys_file: Path | None = None, settings_file: Path | None = None, transport=None) -> dict:
    """Verify a single key with a minimal request and return updated status."""
    t0 = time.time()
    try:
        parsed, meta = call_gemini_json(
            parts=[{"text": 'Reply with JSON exactly: {"ok": true}'}],
            schema={"type": "OBJECT", "properties": {"ok": {"type": "BOOLEAN"}}, "required": ["ok"]},
            model=model,
            temperature=0,
            timeout=20,
            key_id_override=key_id,
            keys_file=keys_file,
            settings_file=settings_file,
            transport=transport,
        )
        ok = bool(isinstance(parsed, dict) and parsed.get("ok"))
        return {
            "id": key_id,
            "ok": ok,
            "model": meta["model"],
            "latency_ms": round((time.time() - t0) * 1000),
            "error": "" if ok else "Unexpected test response",
        }
    except Exception as exc:
        return {
            "id": key_id,
            "ok": False,
            "model": model or load_settings(settings_file).get("default_model"),
            "latency_ms": round((time.time() - t0) * 1000),
            "error": str(exc),
        }


def test_all_keys(*, model: str | None = None, keys_file: Path | None = None, settings_file: Path | None = None, transport=None) -> list[dict]:
    results: list[dict] = []
    for k in list_keys(masked=True, keys_file=keys_file):
        results.append(test_key(k["id"], model=model, keys_file=keys_file, settings_file=settings_file, transport=transport))
    return results


def get_pool_status(keys_file: Path | None = None) -> list[dict]:
    now = time.time()
    keys = list_keys(masked=True, keys_file=keys_file)
    out: list[dict] = []
    with _STATE_LOCK:
        for k in keys:
            h = dict(_ensure_health(k["id"]))
            if h["status"] == "cooldown" and h["cooldown_until"] <= now:
                h["status"] = "healthy"
                h["cooldown_until"] = 0.0
            cooldown_remaining = max(0, round(h["cooldown_until"] - now))
            out.append({
                **k,
                "health": h["status"],
                "cooldown_remaining": cooldown_remaining,
                "last_error": h["last_error"],
                "success_count": h["success_count"],
                "error_count": h["error_count"],
                "last_used": h["last_used"],
            })
    return out
