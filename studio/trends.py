"""Hybrid Adobe Stock Trend Research engine (lightweight public signals + Gemini + manual insights)."""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import threading
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from . import DATA_DIR
from .gemini_pool import call_gemini_json
from .prompts import check_prompt_ip_risk

TRENDS_HISTORY_FILE = DATA_DIR / "trends_history.json"
_TREND_LOCK = threading.RLock()

TREND_SYSTEM_INSTRUCTION = """You are an Adobe Stock commercial demand and buyer-conversion strategist. Your goal is to surface stock niches that real paying buyers actually license (download), not decorative vanity art.

1. COMMERCIAL BUYER UTILITY FIRST:
- Optimize for paying Adobe Stock buyers: marketing agencies, graphic designers, SaaS/app product teams, corporate presentation creators, e-commerce brands, packaging designers, and editorial publishers.
- Ask before recommending any niche: "Who pays to license this asset and where do they place it (ad banner, pitch deck, UI icon, packaging, social ad, explainer video)?"

2. REJECT UNSELLABLE "AI EYE CANDY":
- Never suggest oversaturated, low-conversion AI cliches: fantasy dragons, cyberpunk neon portraits, glowing neon cyber brains, generic floating 3D globes, random cute animals with no commercial context, or generic abstract wallpapers.

3. MICRO-NICHE 3-LAYER FORMULA:
- Avoid broad million-result head terms ("coffee", "business", "cat", "nature").
- Narrow every niche to: [Specific Industry / Commercial Event] + [Concrete Object or Action] + [Usable Design Format] (e.g. ESG sustainability report icons, eco packaging mockups with copy space, healthcare/fintech explainer vectors, clean hero-banner video loops with negative space).

4. DESIGN-READY VISUAL ANGLE:
- Every visual_angle MUST specify practical layout usability: explicit copy space (left/right/top) for headlines, pure white isolated cutout, consistent grid/stroke weight for icon packs, seamless loop for web/slide backgrounds, or authentic unposed commercial framing.

5. HONEST OPPORTUNITY SCORING & ZERO IP:
- Penalize opportunity_score for AI-saturated topics; reward niches with recurring B2B/marketing budgets and lower contributor saturation. Never claim real sales or download figures.
- Zero brands, trademarks, logos, celebrities, real people, copyrighted characters, artist/studio names, or trademarked landmarks."""

SEASONAL_MILESTONES = [
    (1, "New Year wellness, fitness reset, winter productivity, Q1 corporate planning"),
    (2, "Valentine commerce, Lunar New Year, spring preparation, tax & finance"),
    (3, "Spring blossoms, Easter & Ramadan commerce, International Women's Day, outdoor lifestyle"),
    (4, "Earth Day sustainability, spring travel, garden & eco living, graduation prep"),
    (5, "Mother's Day, early summer travel, Pride Month prep, outdoor sports"),
    (6, "Summer vacations, Father's Day, music festivals, mid-year business reports"),
    (7, "Back-to-school planning, late summer leisure, autumn cozy decor prep"),
    (8, "Back-to-school, autumn transitions, Halloween early commercial designs, harvest"),
    (9, "Autumn foliage, cozy lifestyle, Halloween assets, Cyber Monday/Black Friday prep"),
    (10, "Black Friday / Cyber Monday e-commerce banners, Thanksgiving, early Christmas / winter holidays"),
    (11, "Christmas, festive gifting, winter holidays, Year-in-Review business visuals"),
    (12, "New Year Eve celebrations, Q1 planning, winter cozy indoor lifestyle, Valentine prep"),
]


def seasonal_context(today: dt.date | None = None) -> str:
    base = today or dt.date.today()
    months = []
    for offset in range(1, 4):
        m = ((base.month - 1 + offset) % 12) + 1
        desc = dict(SEASONAL_MILESTONES).get(m, "")
        months.append(f"Month+{offset} ({dt.date(base.year, m, 1).strftime('%B')}): {desc}")
    return f"Today is {base.isoformat()}. Upcoming 1-3 month commercial demand windows: " + " | ".join(months)


def collect_public_signals(seed: str = "", asset_type: str = "all", fetcher=None) -> dict:
    """Gather lightweight public autocomplete suggestions without bypassing any anti-bot gates."""
    q_seed = re.sub(r"\s+", " ", str(seed or "")).strip()
    if not q_seed:
        return {"live_ok": False, "suggestions": [], "source": "seasonal-ai"}

    suffix = {"video": "stock footage", "vector": "vector icon", "image": "stock illustration"}.get(asset_type, "adobe stock")
    query = f"{q_seed} {suffix}"
    url = f"https://suggestqueries.google.com/complete/search?client=firefox&q={urllib.parse.quote(query)}"

    suggestions: list[str] = []
    live_ok = False
    try:
        if fetcher is not None:
            raw_text = fetcher(url)
        else:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 AdobeStockStudio/1.0"})
            with urllib.request.urlopen(req, timeout=5) as resp:
                if resp.status == 200:
                    raw_text = resp.read().decode("utf-8", errors="replace")
                else:
                    raw_text = ""
        if raw_text:
            parsed = json.loads(raw_text)
            if isinstance(parsed, list) and len(parsed) >= 2 and isinstance(parsed[1], list):
                suggestions = [str(s).strip() for s in parsed[1][:10] if str(s).strip()]
                live_ok = bool(suggestions)
    except Exception:
        live_ok = False
        suggestions = []

    return {
        "live_ok": live_ok,
        "suggestions": suggestions,
        "source": "google-suggest+gemini" if live_ok else "gemini-seasonal-fallback",
    }


TREND_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "trends": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "niche_title": {"type": "STRING"},
                    "theme_keyword": {"type": "STRING"},
                    "recommended_asset": {"type": "STRING"},
                    "demand_score": {"type": "INTEGER"},
                    "competition_level": {"type": "STRING"},
                    "opportunity_score": {"type": "INTEGER"},
                    "buyer_use_case": {"type": "STRING"},
                    "visual_angle": {"type": "STRING"},
                    "top_keywords": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "suggested_style_hint": {"type": "STRING"},
                },
                "required": [
                    "niche_title", "theme_keyword", "recommended_asset",
                    "demand_score", "competition_level", "opportunity_score",
                    "buyer_use_case", "visual_angle", "top_keywords", "suggested_style_hint",
                ],
            },
        },
    },
    "required": ["trends"],
}

NICHE_CHECK_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "query": {"type": "STRING"},
        "opportunity_score": {"type": "INTEGER"},
        "demand_level": {"type": "STRING"},
        "saturation_risk": {"type": "STRING"},
        "why_buyers_search": {"type": "STRING"},
        "underserved_angles": {"type": "ARRAY", "items": {"type": "STRING"}},
        "recommended_keywords": {"type": "ARRAY", "items": {"type": "STRING"}},
        "avoid_cliches": {"type": "ARRAY", "items": {"type": "STRING"}},
        "recommended_asset": {"type": "STRING"},
    },
    "required": [
        "query", "opportunity_score", "demand_level", "saturation_risk",
        "why_buyers_search", "underserved_angles", "recommended_keywords",
        "avoid_cliches", "recommended_asset",
    ],
}


def _load_history() -> list[dict]:
    with _TREND_LOCK:
        try:
            data = json.loads(TRENDS_HISTORY_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []


def _append_history(session: dict) -> None:
    with _TREND_LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        hist = _load_history()
        hist.insert(0, session)
        del hist[30:]
        tmp = TRENDS_HISTORY_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(hist, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, TRENDS_HISTORY_FILE)


def get_trends_history() -> list[dict]:
    return _load_history()


def research_trends(
    *,
    asset_type: str = "all",
    horizon: str = "seasonal",
    seed: str = "",
    manual_keywords: str = "",
    count: int = 8,
    model: str | None = None,
    fetcher=None,
) -> dict:
    """Research Adobe Stock niche opportunities combining public signals, Contributor Insights input, and Gemini."""
    count = max(3, min(12, int(count)))
    sig = collect_public_signals(seed=seed, asset_type=asset_type, fetcher=fetcher)
    season = seasonal_context()

    horizon_desc = {
        "seasonal": "Upcoming 1 to 3 month seasonal holidays, events, and commercial marketing campaigns.",
        "evergreen": "High-demand evergreen commercial niches bought year-round by brands, agencies, and educators.",
        "micro_niche": "Underserved micro-niches with clear commercial utility and lower contributor saturation.",
    }.get(horizon, "Upcoming commercial stock trends and evergreen opportunities.")

    manual_lines = [line.strip() for line in str(manual_keywords or "").splitlines() if line.strip()][:30]
    prompt_parts = [
        "You are an Adobe Stock market strategist helping a contributor choose profitable, copyright-safe niches.",
        season,
        f"Target asset type filter: {asset_type} (video | image | vector | all).",
        f"Research horizon focus: {horizon_desc}",
    ]
    if seed:
        prompt_parts.append(f"Contributor seed topic/interest: {seed}")
    if sig["suggestions"]:
        prompt_parts.append("Live search autocomplete signals: " + ", ".join(sig["suggestions"]))
    if manual_lines:
        prompt_parts.append("Contributor-supplied keyword/insights lines: " + " | ".join(manual_lines))

    prompt_parts.extend([
        "",
        f"Produce {count} distinct, commercially viable Adobe Stock niche opportunities in ENGLISH.",
        "Rules:",
        "- Zero brands, trademarks, celebrities, copyrighted characters, artist/studio names, trademarked landmarks, or real-person likenesses.",
        "- Avoid oversaturated AI stock cliches (glowing neon brains, generic floating 3D globes, repetitive symmetrical mandalas) unless paired with a fresh commercial angle.",
        "- demand_score and opportunity_score are integers 1-100 (treat these as strategic estimates, never claim sales data).",
        "- competition_level must be 'Low', 'Medium', or 'High'.",
        "- recommended_asset must be one of 'video', 'image', 'vector'.",
        "- theme_keyword is a crisp 2-4 word generator prompt theme.",
        "- visual_angle gives concrete art direction so the batch avoids oversaturated stock cliches.",
        "- top_keywords contains 5-8 commercial Adobe Stock search terms.",
    ])

    raw, meta = call_gemini_json(
        [{"text": "\n".join(prompt_parts)}],
        schema=TREND_SCHEMA,
        model=model,
        temperature=0.85,
        timeout=60,
        system_instruction=TREND_SYSTEM_INSTRUCTION,
    )
    trends_out: list[dict] = []
    for item in raw.get("trends") or []:
        niche_title = str(item.get("niche_title", "")).strip()
        theme_kw = str(item.get("theme_keyword", "")).strip()
        if check_prompt_ip_risk(f"{niche_title} {theme_kw}"):
            continue
        rec_asset = str(item.get("recommended_asset", "image")).strip().lower()
        if rec_asset not in ("video", "image", "vector"):
            rec_asset = "video" if asset_type == "video" else ("vector" if asset_type == "vector" else "image")
        trends_out.append({
            "id": f"tr_{uuid.uuid4().hex[:8]}",
            "niche_title": niche_title,
            "theme_keyword": theme_kw,
            "recommended_asset": rec_asset,
            "demand_score": max(1, min(100, int(item.get("demand_score", 70)))),
            "competition_level": str(item.get("competition_level", "Medium")).strip(),
            "opportunity_score": max(1, min(100, int(item.get("opportunity_score", 75)))),
            "buyer_use_case": str(item.get("buyer_use_case", "")).strip(),
            "visual_angle": str(item.get("visual_angle", "")).strip(),
            "top_keywords": [str(k).strip().lower() for k in (item.get("top_keywords") or []) if str(k).strip()][:8],
            "suggested_style_hint": str(item.get("suggested_style_hint", "")).strip(),
        })
        if len(trends_out) >= count:
            break
    trends_out.sort(key=lambda x: (-x["opportunity_score"], -x["demand_score"]))

    session = {
        "id": f"ts_{uuid.uuid4().hex[:8]}",
        "asset_type": asset_type,
        "horizon": horizon,
        "seed": seed,
        "signal_source": sig["source"],
        "live_signals": sig["suggestions"],
        "model": meta["model"],
        "key_label": meta["key_label"],
        "trends": trends_out,
    }
    _append_history(session)
    return session


def check_niche(
    query: str,
    *,
    asset_type: str = "all",
    model: str | None = None,
    fetcher=None,
) -> dict:
    """Evaluate one niche/keyword for demand, saturation risk, and underserved visual angles."""
    clean_q = re.sub(r"\s+", " ", str(query or "")).strip()
    if not clean_q:
        raise ValueError("Niche query or keywords cannot be empty.")
    sig = collect_public_signals(seed=clean_q, asset_type=asset_type, fetcher=fetcher)
    prompt = "\n".join([
        "You are an Adobe Stock niche competitiveness analyst.",
        seasonal_context(),
        f"Evaluate this contributor niche/keyword idea: \"{clean_q}\" (target asset preference: {asset_type}).",
        ("Live autocomplete phrases: " + ", ".join(sig["suggestions"])) if sig["suggestions"] else "No live autocomplete phrases returned; evaluate using market knowledge.",
        "Return strict English analysis: opportunity_score (1-100), demand_level (High/Medium/Low), "
        "saturation_risk (High/Medium/Low), why_buyers_search, 3-5 underserved_angles, 6-10 recommended_keywords, "
        "3-5 avoid_cliches, and recommended_asset ('video', 'image', or 'vector'). Avoid all brands/trademarks.",
    ])
    raw, meta = call_gemini_json(
        [{"text": prompt}],
        schema=NICHE_CHECK_SCHEMA,
        model=model,
        temperature=0.65,
        timeout=45,
        system_instruction=TREND_SYSTEM_INSTRUCTION,
    )
    return {
        "query": str(raw.get("query") or clean_q),
        "opportunity_score": max(1, min(100, int(raw.get("opportunity_score", 70)))),
        "demand_level": str(raw.get("demand_level", "Medium")),
        "saturation_risk": str(raw.get("saturation_risk", "Medium")),
        "why_buyers_search": str(raw.get("why_buyers_search", "")),
        "underserved_angles": [str(x).strip() for x in (raw.get("underserved_angles") or []) if str(x).strip()],
        "recommended_keywords": [str(x).strip().lower() for x in (raw.get("recommended_keywords") or []) if str(x).strip()],
        "avoid_cliches": [str(x).strip() for x in (raw.get("avoid_cliches") or []) if str(x).strip()],
        "recommended_asset": str(raw.get("recommended_asset", "image")).lower(),
        "live_signals": sig["suggestions"],
        "signal_source": sig["source"],
        "model": meta["model"],
        "key_label": meta["key_label"],
    }
