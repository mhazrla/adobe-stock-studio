"""Adobe Stock Studio: unified local production suite."""
from __future__ import annotations

from pathlib import Path

APP_NAME = "Adobe Stock Studio"
APP_VERSION = "1.0.0"

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
JOBS_DIR = BASE_DIR / "jobs"
KEYS_FILE = BASE_DIR / "gemini_keys.json"
SETTINGS_FILE = DATA_DIR / "settings.json"
