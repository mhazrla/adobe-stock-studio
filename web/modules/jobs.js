/**
 * Global Persistent Background Job Bar & Slide-Over Jobs Drawer.
 */
import { api, esc, openFolderInExplorer, statusBadgeClass, toast } from "./api.js";

let appCtx = null;
let jobsCache = [];
let drawerFilter = "all";
let pollTimer = null;
let pollInFlight = false;
const listeners = new Set();

export function getJobs() {
  return jobsCache;
}

export function subscribeJobs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn(jobsCache);
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function initJobs(ctx) {
  appCtx = ctx;
  const openBtn = document.getElementById("openJobsBtn");
  const barBtn = document.getElementById("jobBarDrawerBtn");
  const closeBtn = document.getElementById("jobsCloseBtn");
  const refreshBtn = document.getElementById("jobsRefreshBtn");
  const backdrop = document.getElementById("jobsDrawerBackdrop");

  if (openBtn) openBtn.addEventListener("click", openJobsDrawer);
  if (barBtn) barBtn.addEventListener("click", openJobsDrawer);
  if (closeBtn) closeBtn.addEventListener("click", closeJobsDrawer);
  if (refreshBtn) refreshBtn.addEventListener("click", () => refreshJobs(true));
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeJobsDrawer();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshJobs(false);
    }
  });

  refreshJobs(false);
  schedulePoll();
}

function schedulePoll() {
  if (pollTimer) window.clearTimeout(pollTimer);
  const hasActive = jobsCache.some((j) => j.status === "running" || j.status === "queued");
  const delay = document.hidden ? 9000 : hasActive ? 1800 : 5000;
  pollTimer = window.setTimeout(async () => {
    await refreshJobs(false);
    schedulePoll();
  }, delay);
}

export async function refreshJobs(showErrors = false) {
  if (pollInFlight) return jobsCache;
  pollInFlight = true;
  try {
    const data = await api("/api/jobs?limit=60");
    jobsCache = Array.isArray(data.jobs) ? data.jobs : [];
    renderJobBar();
    const backdrop = document.getElementById("jobsDrawerBackdrop");
    if (backdrop && !backdrop.hidden) {
      renderDrawer();
    }
    notifyListeners();
  } catch (err) {
    if (showErrors) toast(err.message, "error");
  } finally {
    pollInFlight = false;
  }
  return jobsCache;
}

export function openJobsDrawer() {
  const backdrop = document.getElementById("jobsDrawerBackdrop");
  if (!backdrop) return;
  backdrop.hidden = false;
  renderDrawer();
  refreshJobs(false);
  const closeBtn = document.getElementById("jobsCloseBtn");
  if (closeBtn) closeBtn.focus();
}

export function closeJobsDrawer() {
  const backdrop = document.getElementById("jobsDrawerBackdrop");
  if (!backdrop || backdrop.hidden) return;
  backdrop.hidden = true;
}

function computeJobPct(job) {
  const total = Number(job.progress_total || 0);
  const done = Number(job.progress_done || 0);
  if (job.status === "done") return 100;
  if (total > 0) return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
  return job.status === "running" ? 15 : 0;
}

function renderJobBar() {
  const badge = document.getElementById("jobBarBadge");
  const text = document.getElementById("jobBarText");
  const fill = document.getElementById("jobBarFill");
  const pctEl = document.getElementById("jobBarPct");
  const countEl = document.getElementById("topJobsCount");

  const active = jobsCache.filter((j) => j.status === "running" || j.status === "queued");
  if (countEl) countEl.textContent = String(active.length || jobsCache.length);

  const primary = active[0] || jobsCache[0] || null;
  if (!primary) {
    if (badge) {
      badge.className = "badge";
      badge.textContent = "Idle";
    }
    if (text) text.textContent = "No active background jobs";
    if (fill) fill.style.width = "0%";
    if (pctEl) pctEl.textContent = "0%";
    return;
  }

  const pct = computeJobPct(primary);
  if (badge) {
    badge.className = `badge ${statusBadgeClass(primary.status)}`;
    badge.textContent = active.length > 1 ? `${active.length} Running` : primary.status;
  }
  if (text) {
    const stage = primary.stage ? `: ${primary.stage}` : "";
    text.textContent = `${primary.title} (${primary.type})${stage}`;
  }
  if (fill) fill.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;
}

function renderDrawer() {
  const container = document.getElementById("jobsDrawerList");
  if (!container) return;

  const filters = [
    ["all", "All"],
    ["upscale", "Upscale"],
    ["vector", "Vector"],
    ["metadata", "Metadata"],
  ];
  const finishedDeletable = jobsCache.filter((j) => j.status !== "running" && j.status !== "queued");
  const visible = drawerFilter === "all" ? jobsCache : jobsCache.filter((j) => j.type === drawerFilter);

  const filterBar = `
    <div class="row-between">
      <div class="seg" role="tablist" aria-label="Filter jobs by type">
        ${filters
          .map(
            ([id, label]) =>
              `<button type="button" role="tab" aria-selected="${drawerFilter === id}" class="${drawerFilter === id ? "active" : ""}" data-job-filter="${id}">${label}</button>`,
          )
          .join("")}
      </div>
      <button type="button" class="btn btn-sm btn-danger" id="jobsDeleteFinishedBtn" ${finishedDeletable.length ? "" : "disabled"}>
        Delete Old Jobs (${finishedDeletable.length})
      </button>
    </div>
  `;

  if (!visible.length) {
    container.innerHTML = `${filterBar}<div class="state-box">No jobs recorded for this filter yet.</div>`;
    wireDrawerEvents(container);
    return;
  }

  const cards = visible
    .map((job) => {
      const pct = computeJobPct(job);
      const isActive = job.status === "running" || job.status === "queued";
      const hasMeta = Boolean(job.metadata_csv || job.meta_dir || job.type === "metadata");
      const canOpenMeta = hasMeta || ((job.type === "upscale" || job.type === "vector") && Number(job.succeeded_count || 0) > 0);
      const logs = Array.isArray(job.logs) ? job.logs.slice(-25).join("\n") : "";
      return `
        <article class="card" style="padding: var(--sp-3);">
          <div class="row-between" style="margin-bottom: 6px;">
            <div class="row">
              <span class="badge accent">${esc(job.type)}</span>
              <strong style="font-size:0.9rem;">${esc(job.title)}</strong>
            </div>
            <span class="badge ${statusBadgeClass(job.status)}">${esc(job.status)}</span>
          </div>
          <div class="row-between muted" style="font-size:0.78rem; margin-bottom: 6px;">
            <span>${esc(job.stage || "")}</span>
            <span class="mono">${job.succeeded_count || 0} ok / ${job.failed_count || 0} fail / ${job.skipped_count || 0} skip</span>
          </div>
          <div class="job-progress-track" style="width:100%; margin-bottom: 8px;">
            <div class="job-progress-fill" style="width:${pct}%"></div>
          </div>
          <div class="mono muted" style="font-size:0.74rem; word-break:break-all; margin-bottom: 8px;">
            Output: ${esc(job.output_dir || "-")}
          </div>
          ${job.error ? `<div class="badge bad" style="margin-bottom:8px;">${esc(job.error)}</div>` : ""}
          <div class="row">
            <button type="button" class="btn btn-sm" data-job-open-tab="${esc(job.id)}">Open in Tab</button>
            ${canOpenMeta ? `<button type="button" class="btn btn-sm btn-teal" data-job-open-meta="${esc(job.id)}">Metadata</button>` : ""}
            <button type="button" class="btn btn-sm" data-job-open-folder="${esc(job.output_dir || "")}">Open Folder</button>
            <a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/zip">ZIP</a>
            <button type="button" class="btn btn-sm btn-danger" data-job-delete="${esc(job.id)}" ${isActive ? "disabled" : ""}>Delete</button>
          </div>
          ${
            logs
              ? `<details class="adv-box" style="margin-top:8px; padding:8px;">
                   <summary>Logs (${job.logs.length})</summary>
                   <pre class="code-box" style="margin-top:8px; max-height:180px;">${esc(logs)}</pre>
                 </details>`
              : ""
          }
        </article>
      `;
    })
    .join("");

  container.innerHTML = filterBar + cards;
  wireDrawerEvents(container);
}

function wireDrawerEvents(container) {
  container.querySelectorAll("[data-job-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      drawerFilter = btn.dataset.jobFilter || "all";
      renderDrawer();
    });
  });

  const delFinishedBtn = container.querySelector("#jobsDeleteFinishedBtn");
  if (delFinishedBtn) {
    delFinishedBtn.addEventListener("click", async () => {
      const targets = jobsCache.filter((j) => j.status !== "running" && j.status !== "queued");
      if (!targets.length) return;
      delFinishedBtn.disabled = true;
      let deleted = 0;
      for (const j of targets) {
        try {
          await api(`/api/jobs/${encodeURIComponent(j.id)}`, { method: "DELETE" });
          deleted += 1;
        } catch {
          // Skip locked or already removed job
        }
      }
      toast(`Deleted ${deleted} finished job(s)`, "ok");
      await refreshJobs(false);
    });
  }

  container.querySelectorAll("[data-job-open-folder]").forEach((btn) => {
    btn.addEventListener("click", () => openFolderInExplorer(btn.dataset.jobOpenFolder));
  });

  container.querySelectorAll("[data-job-open-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const job = jobsCache.find((j) => j.id === btn.dataset.jobOpenTab);
      if (job && appCtx) {
        closeJobsDrawer();
        appCtx.openJobInView(job);
      }
    });
  });

  container.querySelectorAll("[data-job-open-meta]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (appCtx) {
        closeJobsDrawer();
        appCtx.openMetadataForJob(btn.dataset.jobOpenMeta);
      }
    });
  });

  container.querySelectorAll("[data-job-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const jid = btn.dataset.jobDelete;
      btn.disabled = true;
      try {
        await api(`/api/jobs/${encodeURIComponent(jid)}`, { method: "DELETE" });
        toast("Job deleted", "ok");
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    });
  });
}
