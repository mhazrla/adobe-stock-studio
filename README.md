# Adobe Stock Studio

A lightweight, local web workbench and unified CLI for Adobe Stock contributors. Combines hybrid market trend research, batch prompt authoring for Google Flow AI, image and video upscaling, raster-to-EPS vector conversion, and Gemini-powered Adobe Stock metadata & compliance generation in a single Python 3.12 application.

## Features

- **Workflow Pipeline (`Workflow Pipeline`)**: Run an end-to-end 6-stage campaign (**Trends -> Prompts -> Media Intake Checkpoint -> Process Media -> Metadata & CSV -> Pinterest Promote**) or start directly from any stage while keeping every module usable standalone.
- **Trend Research (`Trend Research`)**: Hybrid niche discovery combining lightweight public autocomplete signals, seasonal 1-3 month commercial calendars, optional Adobe Stock Contributor Insights paste, Gemini opportunity scoring, a **Niche Checker**, and one-click transfer into Prompt Studio or Workflow.
- **Prompt Studio (`Prompt Studio`)**: Author **Video**, **Image**, and **Vector** prompts with built-in style presets, custom style templates, reference image/video style extraction via Gemini, and persistent batch history. Export as plain text (`.txt`) or merged/chunked `N`-item JSON (`Clean Array`, `Minimal`, `String Array`, `Structured Scene`) for Google Flow AI batch workflows.
- **Image & Video Upscaler (`Upscaler`)**: Lanczos image upscaling (Pillow) and memory-safe frame-streaming video upscaling (FFmpeg) with live per-file megapixel preview, automatic Adobe Stock ceilings (4K UHD `3840x2160` / 8.29 MP for video, 80 MP for images), custom `--max-mp`, 1-by-1 chunked browser upload or direct local folder scanning, and per-file skip-on-error isolation.
- **Vector Conversion (`Vector / Trace2EPS`)**: Convert PNG/JPG/WebP artwork into clean Adobe Stock EPS vectors via **VTracer**, contour cleaning & Taubin/Bezier border smoothing, lossless `>= 16 MP` artboards, SVG/EPS bitmap inspection, **Inkscape** (or CairoSVG fallback) export, JPG previews, 1-click presets + Advanced settings, and side-by-side Original vs. Vector visual comparison inside an isolated subprocess worker.
- **Metadata & Upload Checklist (`Metadata & CSV`)**: Shared Gemini engine for images, videos, and `.eps`/`.svg` vectors featuring aggressive Adobe Stock SEO titles & 45-49 prioritized keywords, anti-spam similarity checking with auto-retry, visual AI decisions for *Created using generative AI tools* and *People and property are fictional* plus IP risk warnings, inline row editing, per-item retry, and export to strict 5-column `metadata.csv` + `upload-checklist.csv`.
- **Pinterest Distribution & Chrome Extension (`Pinterest` + `extension/`)**: Companion Manifest V3 Chrome extension scanning live portfolio pages across **8 microstock sources** (**Adobe Stock**, **Dreamstime**, **Shutterstock**, **123RF**, **Depositphotos**, **Canva**, **Freepik**, **Vecteezy**) directly in your browser without Playwright, with 1-click **Send to Studio**, Adobe contributor link builder, File ID sorting, centralized duplicate guard, **Gemini Pinterest SEO optimizer**, **UTC Auto Drip Scheduler**, and auto-split 200-row Pinterest Business CSV/ZIP exports.
- **Multi-Gemini API Key Pool & Background Job Bar**: Add multiple named Gemini API keys with **Priority Failover** or **Round-Robin** routing, automatic 60s cooldown on `429`/5xx/timeouts, invalid-key skipping on `401/403`, optional **Model Fallback**, live key health tests, and a persistent **Waitress** background job drawer that survives tab switches and page refreshes.

## Prerequisites

- **Python 3.12** (recommended on Windows because `vtracer` native wheels are unstable on Python 3.14 Windows)
- **FFmpeg & ffprobe** on `PATH` (required for video upscaling and video frame extraction)
- **Inkscape** on `PATH` or in standard install directories (recommended on Windows for `.svg` to `.eps` export and vector previews; CairoSVG is used as fallback)
- One or more **Gemini API keys** from [Google AI Studio](https://aistudio.google.com/apikey)

## Quick Start

### Windows (`run.bat`)

Double-click `run.bat` (or run it from a terminal). On first launch it creates `.venv` with Python 3.12, installs dependencies from `requirements.txt`, and opens the web UI at `http://127.0.0.1:8765/`.

### Manual Setup

```bash
py -3.12 -m venv .venv
# Windows:
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python server.py --open
```

On macOS/Linux:

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python server.py --open
```

Add your Gemini API key(s) in the **Settings & API Keys** tab (or set `GEMINI_API_KEY` before first startup).

### Chrome Extension Companion (`extension/`)

1. Open `chrome://extensions` in Chrome, Edge, or Brave and enable **Developer mode**.
2. Click **Load unpacked** and select `D:\Project\adobestock\studio\extension` (or click **Open Extension Folder** inside the **Pinterest** tab).
3. Open any supported microstock portfolio or asset page, click **Scan current page**, and either export an offline CSV or click **Send to Studio** to optimize and schedule pins in Adobe Stock Studio.

## Unified CLI

All modules are also exposed via `cli.py`:

```bash
# Start the local Web UI server
python cli.py serve --port 8765 --open

# Research trends or check a specific niche
python cli.py trend --type vector --horizon micro_niche --seed "solar energy"
python cli.py trend --check "minimalist solar icons" --type vector

# Generate prompts and export plain text or merged/chunked JSON
python cli.py prompt --theme "minimal home energy" --type vector --count 20 --format json_clean --merge-n 10 --out out/prompts.json

# Preview pixel dimensions or upscale an image/video folder + generate metadata
python cli.py upscale ./input --scale 4 --adobe-stock --preview
python cli.py upscale ./input --scale 4 --adobe-stock --meta --meta-hint "business lifestyle"

# Trace raster artwork into 16 MP EPS vectors + generate metadata
python cli.py trace ./artwork --preset adobe_flat --meta

# Generate Adobe Stock metadata.csv + upload-checklist.csv for an existing folder
python cli.py meta ./final_assets --hint "isolated flat icons"

# List, Gemini-optimize, drip-schedule, and export Pinterest CSV batches
python cli.py pinterest list
python cli.py pinterest optimize --batch-id pinb_xxxxxxxx --angle "minimalist branding"
python cli.py pinterest export --batch-id pinb_xxxxxxxx --board "Vector / Flat Icons" --pins-per-day 5 --out ./out
```

## Security & Local Data Handling

- API keys are stored strictly locally in `gemini_keys.json` (which is gitignored and never returned unmasked over HTTP APIs).
- Runtime application state (`data/`), uploaded/processed job directories (`jobs/`), virtual environments (`.venv/`), and cached ZIP artifacts are excluded from version control in `.gitignore`.
- Never commit `gemini_keys.json`, `gemini_key.txt`, `data/`, or `jobs/`.

## Project Structure

```text
studio/
├── server.py              # Flask + Waitress HTTP server and REST API
├── cli.py                 # Unified CLI entrypoint
├── run.bat                # Windows Python 3.12 launcher
├── DESIGN.md              # Verified WCAG AA design system specification
├── pyproject.toml         # Package metadata and dependencies
├── requirements.txt       # Runtime dependencies
├── studio/                # Core Python backend package
│   ├── config.py          # Settings & multi-key CRUD storage
│   ├── gemini_pool.py     # Multi-key failover, cooldowns, round-robin, model fallback
│   ├── jobs.py            # Persistent background JobManager
│   ├── trends.py          # Hybrid trend research & niche checker
│   ├── prompts.py         # Presets, style analyzer, prompt batches, TXT/JSON/ZIP export
│   ├── upscaler.py        # Pillow Lanczos + FFmpeg upscaler & Adobe Stock caps
│   ├── vector.py          # VTracer + Inkscape/CairoSVG 16 MP EPS converter
│   ├── vector_cleaner.py  # SVG path cleanup, ellipse fitting, and trapping
│   ├── vector_flatten.py  # Flat-region anti-alias halo removal
│   ├── vector_smooth.py   # Taubin & Schneider Bezier contour smoothing
│   ├── vector_worker.py   # Isolated subprocess runner for VTracer/Inkscape
│   ├── metadata.py        # Adobe Stock SEO metadata & upload checklist engine
│   ├── pinterest.py       # 8-source Pinterest distribution, SEO optimizer & drip exporter
│   └── workflows.py       # 6-stage start-anywhere campaign pipeline
├── extension/             # Companion Chrome MV3 extension (8 microstock sources + Studio bridge)
├── web/                   # Vanilla JS / CSS / HTML SPA (Dark & Light themes)
│   ├── index.html
│   ├── tokens.css
│   ├── styles.css
│   ├── app.js
│   └── modules/
└── tests/                 # Unit & integration test suite
```

## Running Tests

```bash
.venv\Scripts\python.exe -m unittest discover -s tests -v
node --test extension\tests\*.test.js
```

## License

This project is licensed under the [MIT License](LICENSE).
