/**
 * Adobe Stock Studio SPA entry point: navigation, theme toggle, environment health,
 * keyboard shortcuts, and cross-tab handoffs.
 */
import { api, toast } from "./modules/api.js";
import { closeJobsDrawer, initJobs } from "./modules/jobs.js";
import { mountMetadata, openMetadataJob } from "./modules/metadata.js";
import { activatePrompts, mountPrompts } from "./modules/prompts.js";
import { mountSettings, refreshSettings } from "./modules/settings.js";
import { activateTrends, mountTrends } from "./modules/trends.js";
import { mountUpscaler, openUpscaleJob } from "./modules/upscaler.js";
import { mountVector, openVectorJob } from "./modules/vector.js";
import { activateWorkflow, mountWorkflow } from "./modules/workflow.js";
import { activatePinterest, mountPinterest } from "./modules/pinterest.js";

const VIEW_TITLES = {
  workflow: {
    title: "Workflow Pipeline",
    sub: "Start end-to-end from Trend Research or jump directly into any production stage",
  },
  trends: {
    title: "Trend Research",
    sub: "Hybrid Adobe Stock niche discovery, Contributor Insights input, and Niche Checker",
  },
  prompts: {
    title: "Prompt Studio",
    sub: "Generate Video, Image, and Vector batches as plain text or chunked JSON for Google Flow AI",
  },
  upscaler: {
    title: "Upscaler",
    sub: "Upscale images and videos locally with live megapixel preview and Adobe Stock auto-caps",
  },
  vector: {
    title: "Vector (Trace2EPS)",
    sub: "Trace raster artwork into clean 16 MP EPS vectors with Original vs Vector comparison",
  },
  metadata: {
    title: "Metadata & CSV",
    sub: "Review AI titles, keywords, Adobe Stock upload checkboxes, and export submission CSVs",
  },
  pinterest: {
    title: "Pinterest Distribution",
    sub: "Sync Chrome Extension scans across 8 microstock platforms, optimize with Gemini SEO, drip-schedule, and export 200-row CSVs",
  },
  settings: {
    title: "Settings & API Keys",
    sub: "Manage multi-Gemini API key pool failover, model fallback, and local tool paths",
  },
};

const appCtx = {
  health: null,
  settings: null,
  activeView: "workflow",

  async refreshHealth() {
    try {
      const [h, s] = await Promise.all([api("/api/health"), api("/api/settings")]);
      appCtx.health = h;
      appCtx.settings = s.settings || {};
      renderEnvStatus(h);
    } catch (err) {
      toast(`Backend health check failed: ${err.message}`, "error");
    }
  },

  navigate(viewId, opts = {}) {
    if (!VIEW_TITLES[viewId]) return;
    appCtx.activeView = viewId;

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      const active = btn.dataset.view === viewId;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-current", active ? "page" : "false");
    });

    document.querySelectorAll(".view-panel").forEach((sec) => {
      sec.classList.toggle("active", sec.id === `view-${viewId}`);
    });

    const meta = VIEW_TITLES[viewId];
    const titleEl = document.getElementById("topbarTitle");
    const subEl = document.getElementById("topbarSub");
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = meta.sub;

    const sidebar = document.getElementById("sidebar");
    if (sidebar) sidebar.classList.remove("open");

    if (viewId === "workflow") activateWorkflow(opts);
    if (viewId === "trends") activateTrends(opts);
    if (viewId === "prompts") activatePrompts(opts);
    if (viewId === "pinterest") activatePinterest(opts);
    if (viewId === "settings") refreshSettings();
    if (viewId === "metadata" && opts.jobId) openMetadataJob(opts.jobId);
  },

  sendTrendToPrompts(payload) {
    appCtx.navigate("prompts", payload);
  },

  openMetadataForJob(jobId) {
    appCtx.navigate("metadata", { jobId });
  },

  openJobInView(job) {
    if (!job) return;
    if (job.type === "upscale") {
      appCtx.navigate("upscaler");
      openUpscaleJob(job.id);
    } else if (job.type === "vector") {
      appCtx.navigate("vector");
      openVectorJob(job.id);
    } else {
      appCtx.openMetadataForJob(job.id);
    }
  },
};

function setEnvPill(elId, ok, label, warn = false) {
  const el = document.getElementById(elId);
  if (!el) return;
  const cls = ok ? "ok" : warn ? "warn" : "bad";
  el.innerHTML = `<span class="dot ${cls}"></span><span>${label}</span>`;
}

function renderEnvStatus(health) {
  if (!health) return;
  const healthy = Number(health.keys_healthy || 0);
  const enabled = Number(health.keys_enabled || 0);
  setEnvPill("envKeys", healthy > 0, `${healthy}/${enabled}`, enabled > 0 && healthy === 0);
  setEnvPill("envFfmpeg", Boolean(health.ffmpeg), health.ffmpeg ? "Ready" : "Missing", !health.ffmpeg);
  setEnvPill("envInkscape", Boolean(health.inkscape), health.inkscape ? "Ready" : "Cairo", !health.inkscape);
  const pyEl = document.getElementById("envPython");
  if (pyEl) pyEl.textContent = health.python_version || "-";
}

function initTheme() {
  const saved = window.localStorage.getItem("studio_theme");
  const initial = saved === "light" || saved === "dark" ? saved : "dark";
  applyTheme(initial);

  const toggleBtn = document.getElementById("themeToggleBtn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "dark";
      const next = current === "dark" ? "light" : "dark";
      applyTheme(next);
      window.localStorage.setItem("studio_theme", next);
    });
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const label = document.getElementById("themeToggleLabel");
  if (label) {
    label.textContent = theme === "dark" ? "Light Theme" : "Dark Theme";
  }
}

function initNavigation() {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const view = btn.dataset.view;
      if (view) appCtx.navigate(view);
    });
  });

  const menuBtn = document.getElementById("mobileMenuBtn");
  const sidebar = document.getElementById("sidebar");
  if (menuBtn && sidebar) {
    menuBtn.addEventListener("click", () => {
      sidebar.classList.toggle("open");
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeJobsDrawer();
      if (sidebar) sidebar.classList.remove("open");
    }
  });
}

async function bootstrap() {
  initTheme();
  initNavigation();
  await appCtx.refreshHealth();

  mountWorkflow(document.getElementById("view-workflow"), appCtx);
  mountTrends(document.getElementById("view-trends"), appCtx);
  mountPrompts(document.getElementById("view-prompts"), appCtx);
  mountUpscaler(document.getElementById("view-upscaler"), appCtx);
  mountVector(document.getElementById("view-vector"), appCtx);
  mountMetadata(document.getElementById("view-metadata"), appCtx);
  mountPinterest(document.getElementById("view-pinterest"), appCtx);
  mountSettings(document.getElementById("view-settings"), appCtx);

  initJobs(appCtx);

  const hashView = window.location.hash.replace(/^#/, "").trim();
  if (hashView && VIEW_TITLES[hashView]) {
    appCtx.navigate(hashView);
  }
}

bootstrap();
