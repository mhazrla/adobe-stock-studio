/**
 * Metadata & Checklist view: interactive review/edit UI, AI-decided Adobe Stock checkboxes,
 * per-file retry, metadata.csv (5 columns) + upload-checklist.csv downloads,
 * and 1-click loading from Upscaler / Trace2EPS / Workflow jobs or direct folder/upload.
 */
import {
  api,
  apiForm,
  esc,
  formatBytes,
  modelOptionsHtml,
  openFolderInExplorer,
  statusBadgeClass,
  toast,
} from "./api.js";
import { getJobs, refreshJobs, subscribeJobs } from "./jobs.js";

let appCtx = null;
let rootEl = null;

let activeJobId = "";
let activeJobData = null;
let rows = [];
let metaDir = "";
let filterMode = "all"; // all | similar | ip
let searchQuery = "";
let loadingRows = false;
let retryingFile = "";

let newMode = "folder"; // folder | upload
let folderIn = "";
let folderOut = "";
let folderScanned = [];
let uploadFiles = [];
let hintText = "";
let modelVal = "";
let busyStart = false;
let busyScan = false;

export function mountMetadata(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  subscribeJobs((jobs) => {
    if (!rootEl || !rootEl.classList.contains("active")) return;
    if (activeJobId) {
      const updated = jobs.find((j) => j.id === activeJobId);
      if (updated) {
        const wasRunning =
          activeJobData &&
          (activeJobData.status === "running" ||
            activeJobData.status === "queued" ||
            activeJobData.meta_status === "running");
        const nowDone =
          updated.status !== "running" &&
          updated.status !== "queued" &&
          updated.meta_status !== "running";
        activeJobData = updated;
        if (wasRunning && nowDone) {
          loadRows(activeJobId);
        } else {
          updateJobBannerOnly();
        }
      }
    }
  });
  renderView();
}

export async function openMetadataJob(jobId) {
  activeJobId = jobId || "";
  if (activeJobId) {
    await loadRows(activeJobId);
  } else {
    renderView();
  }
}

async function loadRows(jobId) {
  if (!jobId) {
    rows = [];
    activeJobData = null;
    metaDir = "";
    renderView();
    return;
  }
  loadingRows = true;
  renderView();
  try {
    const res = await api(`/api/metadata/${encodeURIComponent(jobId)}/rows`);
    activeJobId = res.job_id || jobId;
    activeJobData = res.job || null;
    metaDir = res.meta_dir || "";
    rows = Array.isArray(res.rows) ? res.rows : [];
  } catch (err) {
    toast(err.message, "error");
    rows = [];
  } finally {
    loadingRows = false;
    renderView();
  }
}

function fictionalBadge(flags) {
  const cf = (flags && flags.checkFictional) || "no";
  if (cf === "yes") return { cls: "accent", label: "YES (Check Fictional)" };
  if (cf === "warning") return { cls: "bad", label: "REVIEW IP RISK" };
  if (cf === "release") return { cls: "warn", label: "RELEASE NEEDED" };
  return { cls: "ok", label: "NO (Leave unchecked)" };
}

function renderView() {
  const jobs = getJobs();
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const categories = (appCtx && appCtx.health && appCtx.health.categories) || {};

  const safeCount = rows.filter((r) => !r.sim || r.sim.ok !== false).length;
  const aiCount = rows.filter((r) => r.flags && r.flags.checkAiGenerated).length;
  const ipWarnCount = rows.filter((r) => r.flags && r.flags.ipRisk && r.flags.ipRisk !== "none").length;

  const filtered = rows.filter((r) => {
    if (filterMode === "similar" && (!r.sim || r.sim.ok !== false)) return false;
    if (filterMode === "ip" && (!r.flags || r.flags.ipRisk === "none")) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const hay = `${r.filename} ${r.title} ${(r.keywords || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rootEl.innerHTML = `
    <div class="stack">
      <div class="grid-2">
        <section class="card stack">
          <div class="card-head">
            <h3 class="card-title">Load From Existing Studio Job</h3>
            <button type="button" class="btn btn-sm" id="mtRefreshJobsBtn">Refresh</button>
          </div>
          <div class="field">
            <label for="mtJobSelect">Select Upscaler, Vector, or Metadata Job</label>
            <select id="mtJobSelect">
              <option value="">Choose a job to review or generate metadata...</option>
              ${jobs
                .map(
                  (j) =>
                    `<option value="${esc(j.id)}"${j.id === activeJobId ? " selected" : ""}>[${esc(j.type)}] ${esc(j.title)} (${esc(j.status)}${j.metadata_csv ? ", CSV ready" : ""})</option>`,
                )
                .join("")}
            </select>
          </div>
          <div id="mtJobBanner">${renderJobBannerInner()}</div>
        </section>

        <section class="card stack">
          <div class="card-head">
            <h3 class="card-title">Start Standalone Metadata Batch</h3>
            <div class="seg" role="tablist">
              <button type="button" role="tab" aria-selected="${newMode === "folder"}" class="${newMode === "folder" ? "active" : ""}" data-mt-newmode="folder">Local Folder</button>
              <button type="button" role="tab" aria-selected="${newMode === "upload"}" class="${newMode === "upload" ? "active" : ""}" data-mt-newmode="upload">Upload Files</button>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="mtHint">Niche / SEO Hint (optional)</label>
              <input id="mtHint" type="text" value="${esc(hintText)}" placeholder="e.g. minimalist solar icons">
            </div>
            <div class="field">
              <label for="mtModel">Gemini Model</label>
              <select id="mtModel">${modelOptionsHtml(models, modelVal, true)}</select>
            </div>
          </div>

          ${
            newMode === "folder"
              ? `<div class="grid-2">
                   <div class="field">
                     <label for="mtFolderIn">Local Folder Path</label>
                     <input id="mtFolderIn" type="text" class="mono" value="${esc(folderIn)}" placeholder="D:\\Stock\\ready_assets">
                   </div>
                   <div class="field">
                     <label for="mtFolderOut">CSV Output Folder (optional)</label>
                     <input id="mtFolderOut" type="text" class="mono" value="${esc(folderOut)}" placeholder="Defaults to input folder">
                   </div>
                 </div>
                 <div class="row">
                   <button type="button" class="btn btn-sm" id="mtScanBtn" ${busyScan ? "disabled" : ""}>${busyScan ? '<span class="spinner"></span> Scanning...' : "Scan Folder"}</button>
                   <button type="button" class="btn btn-primary btn-sm" id="mtStartFolderBtn" ${busyStart || !folderIn ? "disabled" : ""}>${busyStart ? '<span class="spinner"></span> Starting...' : `Run Metadata${folderScanned.length ? ` (${folderScanned.length} files)` : ""}`}</button>
                 </div>`
              : `<div class="row">
                   <input id="mtUploadInput" type="file" accept="image/*,video/*,.svg,.eps" multiple style="flex:1;">
                   <button type="button" class="btn btn-primary btn-sm" id="mtStartUploadBtn" ${busyStart || !uploadFiles.length ? "disabled" : ""}>${busyStart ? '<span class="spinner"></span> Uploading...' : `Run Metadata (${uploadFiles.length})`}</button>
                 </div>`
          }
        </section>
      </div>

      <section class="card stack">
        <div class="row-between">
          <div class="row">
            <h3 class="card-title">Interactive Metadata &amp; Adobe Stock Checklist Review</h3>
            <span class="badge">${rows.length} rows</span>
            <span class="badge ok">${safeCount} safe similarity</span>
            <span class="badge accent">${aiCount} AI-generated checked</span>
            ${ipWarnCount ? `<span class="badge bad">${ipWarnCount} IP warnings</span>` : ""}
          </div>
          <div class="row">
            <input id="mtSearch" type="text" value="${esc(searchQuery)}" placeholder="Filter filename, title, keyword..." style="width:220px;">
            <div class="seg">
              <button type="button" class="${filterMode === "all" ? "active" : ""}" data-mt-filter="all">All</button>
              <button type="button" class="${filterMode === "similar" ? "active" : ""}" data-mt-filter="similar">Similar</button>
              <button type="button" class="${filterMode === "ip" ? "active" : ""}" data-mt-filter="ip">IP Risk</button>
            </div>
          </div>
        </div>

        ${
          loadingRows
            ? `<div class="state-box"><span class="spinner"></span> Loading metadata rows...</div>`
            : !rows.length
              ? `<div class="state-box">No metadata rows loaded yet. Select a job above, click Generate Metadata on an Upscale/Vector job, or start a new standalone batch.</div>`
              : !filtered.length
                ? `<div class="state-box">No rows match the current filter.</div>`
                : `<div class="stack">${filtered.map((row, idx) => renderMetaRowCard(row, idx, categories)).join("")}</div>`
        }
      </section>
    </div>
  `;

  wireEvents();
}

function renderJobBannerInner() {
  if (!activeJobData) {
    return `<div class="muted" style="font-size:0.82rem;">Pick a job to inspect or generate metadata.csv (5 columns) and upload-checklist.csv.</div>`;
  }
  const j = activeJobData;
  const isBusy = j.status === "running" || j.status === "queued" || j.meta_status === "running";
  const hasCsv = Boolean(j.metadata_csv || rows.length);
  const canGenerateFromJob = (j.type === "upscale" || j.type === "vector") && Number(j.succeeded_count || 0) > 0 && !rows.length;

  return `
    <div class="stack" style="gap:8px; padding:10px; background:var(--surface-2); border-radius:var(--r-md); border:1px solid var(--border);">
      <div class="row-between">
        <div class="row">
          <span class="badge ${statusBadgeClass(j.meta_status || j.status)}">${esc(j.meta_status || j.status)}</span>
          <span class="muted" style="font-size:0.8rem;">${esc(j.stage || "")}</span>
        </div>
        <span class="mono muted" style="font-size:0.75rem;">${esc(metaDir || j.meta_dir || j.output_dir || "")}</span>
      </div>
      ${j.meta_error ? `<div class="badge bad">${esc(j.meta_error)}</div>` : ""}
      <div class="row">
        ${
          canGenerateFromJob
            ? `<button type="button" class="btn btn-primary btn-sm" id="mtGenFromJobBtn" ${isBusy ? "disabled" : ""}>Generate Metadata for This Job</button>`
            : ""
        }
        ${hasCsv ? `<a class="btn btn-primary btn-sm" href="/api/jobs/${encodeURIComponent(j.id)}/metadata.csv">Download metadata.csv</a>` : ""}
        ${hasCsv ? `<a class="btn btn-teal btn-sm" href="/api/jobs/${encodeURIComponent(j.id)}/checklist.csv">Download upload-checklist.csv</a>` : ""}
        <a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(j.id)}/zip">Batch ZIP</a>
        <button type="button" class="btn btn-sm" id="mtOpenDirBtn">Open Folder</button>
        <button type="button" class="btn btn-sm" id="mtRetryFailedBtn" ${isBusy ? "disabled" : ""}>Retry Failed / Missing</button>
      </div>
    </div>
  `;
}

function updateJobBannerOnly() {
  const el = rootEl && rootEl.querySelector("#mtJobBanner");
  if (!el) return;
  el.innerHTML = renderJobBannerInner();
  wireBannerEvents();
}

function renderMetaRowCard(row, idx, categories) {
  const flags = row.flags || {};
  const sim = row.sim || { ok: true };
  const simPct = Math.round(Math.max(sim.max_title_sim || 0, sim.max_top10_sim || 0, sim.max_kw_sim || 0) * 100);
  const fic = fictionalBadge(flags);
  const kws = Array.isArray(row.keywords) ? row.keywords : [];
  const kwText = kws.join(", ");
  const isRetrying = retryingFile === row.filename;
  const catOptions = Object.entries(categories)
    .map(([id, name]) => `<option value="${esc(id)}"${Number(row.category) === Number(id) ? " selected" : ""}>${esc(id)} - ${esc(name)}</option>`)
    .join("");

  return `
    <article class="meta-card" data-meta-filename="${esc(row.filename)}">
      <div class="row-between">
        <div class="row">
          <strong class="mono" style="font-size:0.88rem;">${esc(row.filename)}</strong>
          <span class="badge">${esc(row.media_type || "asset")}</span>
          <span class="badge ${sim.ok !== false ? "ok" : "warn"}">${sim.ok !== false ? "Similarity Safe" : `Similar (${simPct}%)`}</span>
          ${row.model ? `<span class="badge">${esc(row.model)}</span>` : ""}
        </div>
        <div class="row">
          <button type="button" class="btn btn-sm" data-mt-retry-one="${esc(row.filename)}" ${isRetrying ? "disabled" : ""}>
            ${isRetrying ? '<span class="spinner"></span> Retrying...' : "Retry File"}
          </button>
          <button type="button" class="btn btn-primary btn-sm" data-mt-save-row="${esc(row.filename)}">Save Changes</button>
        </div>
      </div>

      <div class="grid-2" style="background: var(--surface); padding:10px; border-radius:var(--r-sm); border:1px solid var(--border);">
        <div class="stack" style="gap:4px;">
          <div class="row">
            <span style="font-size:0.78rem; font-weight:700;">Created using generative AI tools:</span>
            <span class="badge ${flags.checkAiGenerated ? "accent" : "ok"}">${flags.checkAiGenerated ? "YES (Check)" : "NO (Leave unchecked)"}</span>
          </div>
          <div class="muted" style="font-size:0.76rem;">${esc(flags.aiReason || "")}</div>
        </div>
        <div class="stack" style="gap:4px;">
          <div class="row">
            <span style="font-size:0.78rem; font-weight:700;">People &amp; property are fictional:</span>
            <span class="badge ${fic.cls}">${esc(fic.label)}</span>
          </div>
          <div class="muted" style="font-size:0.76rem;">${esc(flags.fictionalReason || "")}</div>
        </div>
        <div class="row" style="grid-column: 1 / -1; font-size:0.76rem;">
          <span class="badge">People: ${flags.hasPeople ? "Yes" : "No"}</span>
          <span class="badge">Property: ${flags.hasProperty ? "Yes" : "No"}</span>
          <span class="badge ${flags.ipRisk === "high" ? "bad" : flags.ipRisk === "low" ? "warn" : "ok"}">IP Risk: ${esc(flags.ipRisk || "none")}</span>
          ${flags.ipRiskNote ? `<span class="muted">${esc(flags.ipRiskNote)}</span>` : ""}
        </div>
      </div>

      <div class="grid-3">
        <div class="field" style="grid-column: span 2;">
          <div class="row-between">
            <label for="mtTitle_${idx}">Adobe Stock Title (max 200 chars)</label>
            <span class="mono muted" style="font-size:0.74rem;" data-mt-title-len>${(row.title || "").length}/200</span>
          </div>
          <input id="mtTitle_${idx}" type="text" maxlength="200" data-mt-title value="${esc(row.title || "")}">
        </div>
        <div class="field">
          <label for="mtCat_${idx}">Category (1-21)</label>
          <select id="mtCat_${idx}" data-mt-cat>${catOptions}</select>
        </div>
      </div>

      <div class="field">
        <div class="row-between">
          <label for="mtKw_${idx}">Keywords (priority ordered, comma separated, max 49)</label>
          <span class="mono muted" style="font-size:0.74rem;" data-mt-kw-len>${kws.length}/49 keywords</span>
        </div>
        <textarea id="mtKw_${idx}" class="kw-list" data-mt-kw>${esc(kwText)}</textarea>
      </div>
    </article>
  `;
}

function wireBannerEvents() {
  if (!activeJobData) return;
  const openDirBtn = rootEl.querySelector("#mtOpenDirBtn");
  if (openDirBtn) openDirBtn.addEventListener("click", () => openFolderInExplorer(metaDir || activeJobData.output_dir));

  const genFromBtn = rootEl.querySelector("#mtGenFromJobBtn");
  if (genFromBtn) {
    genFromBtn.addEventListener("click", async () => {
      genFromBtn.disabled = true;
      try {
        await api(`/api/metadata/from-job/${encodeURIComponent(activeJobData.id)}`, {
          method: "POST",
          body: { hint: hintText, model: modelVal || null },
        });
        toast("Started metadata generation for this job", "ok");
        await refreshJobs(false);
        await loadRows(activeJobData.id);
      } catch (err) {
        toast(err.message, "error");
        genFromBtn.disabled = false;
      }
    });
  }

  const retryFailedBtn = rootEl.querySelector("#mtRetryFailedBtn");
  if (retryFailedBtn) {
    retryFailedBtn.addEventListener("click", async () => {
      retryFailedBtn.disabled = true;
      try {
        await api(`/api/metadata/${encodeURIComponent(activeJobData.id)}/retry-failed`, {
          method: "POST",
          body: { hint: hintText, model: modelVal || null },
        });
        toast("Queued retry for failed/uncached assets", "ok");
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
        retryFailedBtn.disabled = false;
      }
    });
  }
}

function wireEvents() {
  wireBannerEvents();

  const refreshBtn = rootEl.querySelector("#mtRefreshJobsBtn");
  if (refreshBtn) refreshBtn.addEventListener("click", async () => { await refreshJobs(true); if (activeJobId) await loadRows(activeJobId); else renderView(); });

  const jobSelect = rootEl.querySelector("#mtJobSelect");
  if (jobSelect) {
    jobSelect.addEventListener("change", () => loadRows(jobSelect.value));
  }

  rootEl.querySelectorAll("[data-mt-newmode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      syncNewBatchInputs();
      newMode = btn.dataset.mtNewmode;
      renderView();
    });
  });

  const folderInEl = rootEl.querySelector("#mtFolderIn");
  if (folderInEl) {
    folderInEl.addEventListener("input", () => {
      folderIn = folderInEl.value.trim();
      const startBtn = rootEl.querySelector("#mtStartFolderBtn");
      if (startBtn) startBtn.disabled = busyStart || !folderIn;
    });
  }

  const scanBtn = rootEl.querySelector("#mtScanBtn");
  if (scanBtn) {
    scanBtn.addEventListener("click", async () => {
      syncNewBatchInputs();
      if (!folderIn) {
        toast("Enter a folder path first", "error");
        return;
      }
      busyScan = true;
      renderView();
      try {
        const res = await api("/api/fs/scan", { method: "POST", body: { path: folderIn, kinds: ["image", "video", "vector"] } });
        folderIn = res.path || folderIn;
        folderScanned = res.items || [];
        toast(`Found ${folderScanned.length} supported asset(s)`, "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyScan = false;
        renderView();
      }
    });
  }

  const startFolderBtn = rootEl.querySelector("#mtStartFolderBtn");
  if (startFolderBtn) {
    startFolderBtn.addEventListener("click", async () => {
      syncNewBatchInputs();
      busyStart = true;
      renderView();
      try {
        const job = await api("/api/metadata/folder", {
          method: "POST",
          body: { input_dir: folderIn, output_dir: folderOut, hint: hintText, model: modelVal },
        });
        activeJobId = job.id;
        toast("Folder metadata job queued", "ok");
        await refreshJobs(false);
        await loadRows(job.id);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyStart = false;
        renderView();
      }
    });
  }

  const uploadInput = rootEl.querySelector("#mtUploadInput");
  if (uploadInput) {
    uploadInput.addEventListener("change", () => {
      uploadFiles = Array.from(uploadInput.files || []);
      const btn = rootEl.querySelector("#mtStartUploadBtn");
      if (btn) {
        btn.disabled = busyStart || !uploadFiles.length;
        btn.textContent = `Run Metadata (${uploadFiles.length})`;
      }
    });
  }

  const startUploadBtn = rootEl.querySelector("#mtStartUploadBtn");
  if (startUploadBtn) {
    startUploadBtn.addEventListener("click", async () => {
      syncNewBatchInputs();
      if (!uploadFiles.length) return;
      busyStart = true;
      renderView();
      try {
        const job = await api("/api/metadata/init", {
          method: "POST",
          body: { title: `Metadata (${uploadFiles.length} files)`, hint: hintText, model: modelVal },
        });
        activeJobId = job.id;
        let added = 0;
        for (const f of uploadFiles) {
          const fd = new FormData();
          fd.append("file", f);
          try {
            await apiForm(`/api/metadata/${encodeURIComponent(job.id)}/add`, fd);
            added += 1;
          } catch (err) {
            toast(`Skipped ${f.name}: ${err.message}`, "error");
          }
        }
        if (!added) throw new Error("No files were staged.");
        await api(`/api/metadata/${encodeURIComponent(job.id)}/start`, { method: "POST", body: {} });
        uploadFiles = [];
        toast(`Metadata job queued (${added} files)`, "ok");
        await refreshJobs(false);
        await loadRows(job.id);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyStart = false;
        renderView();
      }
    });
  }

  const searchEl = rootEl.querySelector("#mtSearch");
  if (searchEl) {
    searchEl.addEventListener("input", () => {
      searchQuery = searchEl.value;
      renderView();
      const restored = rootEl.querySelector("#mtSearch");
      if (restored) {
        restored.focus();
        restored.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    });
  }

  rootEl.querySelectorAll("[data-mt-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterMode = btn.dataset.mtFilter;
      renderView();
    });
  });

  rootEl.querySelectorAll(".meta-card").forEach((card) => {
    const titleEl = card.querySelector("[data-mt-title]");
    const titleLen = card.querySelector("[data-mt-title-len]");
    if (titleEl && titleLen) {
      titleEl.addEventListener("input", () => {
        titleLen.textContent = `${titleEl.value.length}/200`;
      });
    }
    const kwEl = card.querySelector("[data-mt-kw]");
    const kwLen = card.querySelector("[data-mt-kw-len]");
    if (kwEl && kwLen) {
      kwEl.addEventListener("input", () => {
        const count = kwEl.value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean).length;
        kwLen.textContent = `${count}/49 keywords`;
      });
    }
  });

  rootEl.querySelectorAll("[data-mt-save-row]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const filename = btn.dataset.mtSaveRow;
      const card = btn.closest(".meta-card");
      if (!card || !activeJobId) return;
      btn.disabled = true;
      try {
        const title = card.querySelector("[data-mt-title]").value;
        const keywords = card.querySelector("[data-mt-kw]").value;
        const category = Number(card.querySelector("[data-mt-cat]").value);
        const res = await api(`/api/metadata/${encodeURIComponent(activeJobId)}/rows/${encodeURIComponent(filename)}`, {
          method: "PUT",
          body: { title, keywords, category },
        });
        rows = res.rows || rows;
        toast(`Saved ${filename} and updated CSV files`, "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    });
  });

  rootEl.querySelectorAll("[data-mt-retry-one]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const filename = btn.dataset.mtRetryOne;
      if (!activeJobId) return;
      retryingFile = filename;
      renderView();
      try {
        const res = await api(`/api/metadata/${encodeURIComponent(activeJobId)}/retry-one`, {
          method: "POST",
          body: { filename, hint: hintText, model: modelVal || null },
        });
        rows = res.rows || rows;
        toast(`Regenerated metadata for ${filename}`, "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        retryingFile = "";
        renderView();
      }
    });
  });
}

function syncNewBatchInputs() {
  const h = rootEl.querySelector("#mtHint");
  if (h) hintText = h.value.trim();
  const m = rootEl.querySelector("#mtModel");
  if (m) modelVal = m.value;
  const fi = rootEl.querySelector("#mtFolderIn");
  if (fi) folderIn = fi.value.trim();
  const fo = rootEl.querySelector("#mtFolderOut");
  if (fo) folderOut = fo.value.trim();
}
