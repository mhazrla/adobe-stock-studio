/**
 * Vector (Trace2EPS) view: 1-click presets, Advanced settings, upload & direct folder mode,
 * isolated worker results, Original vs Vector preview, and 1-click Metadata handoff.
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

let presetsMap = {};
let presetId = "adobe_flat";
let opts = {};
let inputMode = "upload"; // upload | folder
let stagedFiles = [];
let folderInputPath = "";
let folderOutputPath = "";
let folderScanned = [];
let autoMeta = false;
let metaHint = "";
let geminiModel = "";

let activeJobId = null;
let compareStem = "";
let compareKind = "jpg"; // jpg | svg
let busyScan = false;
let busySubmit = false;
let uploadStatus = "";

export function mountVector(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  subscribeJobs(() => {
    if (activeJobId && rootEl && rootEl.classList.contains("active")) {
      renderResultsOnly();
    }
  });
  initPresets();
}

export function openVectorJob(jobId) {
  activeJobId = jobId;
  compareStem = "";
  renderView();
}

async function initPresets() {
  try {
    const res = await api("/api/vector/presets");
    presetsMap = res.presets || {};
    applyPreset("adobe_flat");
    renderView();
  } catch (err) {
    if (rootEl) rootEl.innerHTML = `<div class="state-box error">Failed to load vector presets: ${esc(err.message)}</div>`;
  }
}

function applyPreset(id) {
  presetId = id;
  const p = presetsMap[id] || presetsMap.adobe_flat || {};
  opts = { ...p };
}

function renderPreflightBadge(pf) {
  if (!pf) return "";
  if (pf.ready) {
    return `<div style="margin-top:4px;"><span class="badge ok" title="Pure vector (no raster), artboard >= 15 MP, JPG >= 15 MP">Adobe Ready</span></div>`;
  }
  const cls = pf.has_raster ? "bad" : "warn";
  const label = pf.has_raster ? "Raster Blocked" : "Needs Fix";
  const issues = Array.isArray(pf.issues) && pf.issues.length ? pf.issues.join("; ") : "";
  return `<div style="margin-top:4px;">
    <span class="badge ${cls}" title="${esc(issues)}">${label}</span>
    ${issues ? `<div class="muted" style="font-size:0.72rem; margin-top:3px;">${esc(issues)}</div>` : ""}
  </div>`;
}

function renderView() {
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const activeCount = inputMode === "upload" ? stagedFiles.length : folderScanned.filter((x) => x.selected).length;

  rootEl.innerHTML = `
    <div class="stack">
      <div class="split-aside">
        <aside class="card stack">
          <div class="row-between">
            <h3 class="card-title">Trace2EPS Settings</h3>
            <div class="seg" role="tablist" aria-label="Vector input mode">
              <button type="button" role="tab" aria-selected="${inputMode === "upload"}" class="${inputMode === "upload" ? "active" : ""}" data-vc-mode="upload">Upload</button>
              <button type="button" role="tab" aria-selected="${inputMode === "folder"}" class="${inputMode === "folder" ? "active" : ""}" data-vc-mode="folder">Local Folder</button>
            </div>
          </div>

          <div class="stack" style="gap:8px;">
            <label style="font-size:0.8rem; font-weight:600; color:var(--ink-muted);">1-Click Presets</label>
            ${Object.entries(presetsMap)
              .map(
                ([id, p]) => `
              <button type="button" class="card card-lift" data-vc-preset="${esc(id)}" style="text-align:left; padding:10px 12px; border-color:${id === presetId ? "var(--accent)" : "var(--border)"}; background:${id === presetId ? "var(--accent-tint)" : "var(--surface-2)"};">
                <div class="row-between">
                  <strong style="font-size:0.86rem; color:var(--ink);">${esc(p.name)}</strong>
                  ${id === presetId ? `<span class="badge accent">Active</span>` : ""}
                </div>
                <div class="muted" style="font-size:0.76rem; margin-top:3px;">${esc(p.description || "")}</div>
              </button>
            `,
              )
              .join("")}
          </div>

          <details class="adv-box">
            <summary>Advanced VTracer, Cleaner &amp; Artboard Settings</summary>
            <div class="stack" style="margin-top:10px; gap:10px;">
              <div class="grid-2">
                <div class="field">
                  <label for="vcArtboardMp">Artboard MP</label>
                  <input id="vcArtboardMp" type="number" step="1" min="4" max="45" value="${esc(opts.artboard_mp ?? 16)}">
                </div>
                <div class="field">
                  <label for="vcEngine">EPS Engine</label>
                  <select id="vcEngine">
                    ${["auto", "inkscape", "cairo"]
                      .map((e) => `<option value="${e}"${opts.engine === e ? " selected" : ""}>${e}</option>`)
                      .join("")}
                  </select>
                </div>
              </div>
              <div class="grid-2">
                <div class="field">
                  <label for="vcScale">Pre-Scale</label>
                  <select id="vcScale">
                    ${["auto", "1", "2"]
                      .map((s) => `<option value="${s}"${String(opts.scale) === s ? " selected" : ""}>${s}</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="field">
                  <label for="vcHierarchical">Hierarchy</label>
                  <select id="vcHierarchical">
                    <option value="cutout"${opts.hierarchical === "cutout" ? " selected" : ""}>cutout (Adobe Stock safe)</option>
                    <option value="stacked"${opts.hierarchical === "stacked" ? " selected" : ""}>stacked</option>
                  </select>
                </div>
              </div>
              <div class="grid-3">
                <div class="field">
                  <label for="vcColors">Colors (0=auto)</label>
                  <input id="vcColors" type="number" min="0" max="64" value="${esc(opts.colors ?? 0)}">
                </div>
                <div class="field">
                  <label for="vcFlat">Flatten Delta</label>
                  <input id="vcFlat" type="number" step="0.5" min="0" max="20" value="${esc(opts.flat ?? 5)}">
                </div>
                <div class="field">
                  <label for="vcTexture">Texture Area</label>
                  <input id="vcTexture" type="number" min="0" max="500" value="${esc(opts.texture ?? 150)}">
                </div>
              </div>
              <div class="grid-3">
                <div class="field">
                  <label for="vcSpeckle">Speckle</label>
                  <input id="vcSpeckle" type="number" min="1" max="32" value="${esc(opts.speckle ?? 3)}">
                </div>
                <div class="field">
                  <label for="vcColorPrec">Color Prec.</label>
                  <input id="vcColorPrec" type="number" min="1" max="8" value="${esc(opts.color_precision ?? 5)}">
                </div>
                <div class="field">
                  <label for="vcLayerDiff">Layer Diff</label>
                  <input id="vcLayerDiff" type="number" min="1" max="64" value="${esc(opts.layer_diff ?? 24)}">
                </div>
              </div>
              <div class="grid-3">
                <div class="field">
                  <label for="vcCorner">Corner Deg</label>
                  <input id="vcCorner" type="number" min="10" max="180" value="${esc(opts.corner ?? 60)}">
                </div>
                <div class="field">
                  <label for="vcLength">Path Length</label>
                  <input id="vcLength" type="number" step="0.5" min="1" max="10" value="${esc(opts.length ?? 4)}">
                </div>
                <div class="field">
                  <label for="vcSplice">Splice Deg</label>
                  <input id="vcSplice" type="number" min="10" max="180" value="${esc(opts.splice ?? 45)}">
                </div>
              </div>
              <div class="grid-2">
                <div class="field">
                  <label for="vcBg">Alpha Background Hex</label>
                  <input id="vcBg" type="text" class="mono" value="${esc(opts.bg || "#ffffff")}">
                </div>
                <div class="field">
                  <label for="vcPreviewQ">JPG Preview Quality</label>
                  <input id="vcPreviewQ" type="number" min="60" max="100" value="${esc(opts.preview_quality ?? 95)}">
                </div>
              </div>
              <label class="check-row"><input id="vcClean" type="checkbox" ${opts.clean !== false ? "checked" : ""}> Run SVG Cleaner (remove speckles/micro-paths)</label>
              <label class="check-row"><input id="vcSmooth" type="checkbox" ${opts.smooth !== false ? "checked" : ""}> Smooth borders and curve junctions</label>
              <label class="check-row"><input id="vcPreview" type="checkbox" ${opts.preview !== false ? "checked" : ""}> Render full-res Adobe Stock JPG preview alongside EPS</label>
            </div>
          </details>

          <details class="adv-box" ${autoMeta ? "open" : ""}>
            <summary>Auto-Generate Adobe Stock Metadata</summary>
            <div class="stack" style="margin-top:10px; gap:8px;">
              <label class="check-row"><input id="vcAutoMeta" type="checkbox" ${autoMeta ? "checked" : ""}> Run metadata &amp; upload-checklist after EPS export</label>
              <div class="field">
                <label for="vcMetaHint">Niche / SEO Hint</label>
                <input id="vcMetaHint" type="text" value="${esc(metaHint)}" placeholder="Optional vector niche context">
              </div>
              <div class="field">
                <label for="vcMetaModel">Gemini Model</label>
                <select id="vcMetaModel">${modelOptionsHtml(models, geminiModel, true)}</select>
              </div>
            </div>
          </details>

          <button type="button" class="btn btn-primary" id="vcRunBtn" ${busySubmit || !activeCount ? "disabled" : ""}>
            ${busySubmit ? `<span class="spinner"></span> ${esc(uploadStatus || "Starting...")}` : `Trace to 16 MP EPS (${activeCount} image${activeCount === 1 ? "" : "s"})`}
          </button>
        </aside>

        <div class="stack">
          <section class="card stack">
            ${inputMode === "upload" ? renderUploadSection() : renderFolderSection()}
          </section>

          <section class="card stack" id="vcResultsPanel">
            ${renderResultsInner()}
          </section>
        </div>
      </div>
    </div>
  `;

  wireEvents();
}

function renderUploadSection() {
  return `
    <div class="card-head">
      <h3 class="card-title">Upload Raster Images for Vector Tracing</h3>
      ${stagedFiles.length ? `<button type="button" class="btn btn-sm btn-danger" id="vcClearBtn">Clear (${stagedFiles.length})</button>` : ""}
    </div>
    <div class="dropzone" id="vcDropzone" tabindex="0" role="button" aria-label="Drop raster images to trace into EPS">
      <p style="margin:0 0 8px 0; font-weight:600;">Drop PNG, JPG, WebP, or BMP illustrations here</p>
      <p class="muted" style="margin:0 0 12px 0; font-size:0.82rem;">Each file traces inside an isolated Python worker subprocess for stability.</p>
      <input type="file" id="vcFileInput" accept=".png,.jpg,.jpeg,.webp,.bmp,image/*" multiple hidden>
      <button type="button" class="btn btn-sm" id="vcBrowseBtn">Choose Images</button>
    </div>
    ${
      stagedFiles.length
        ? `<div class="row">${stagedFiles
            .map((f, idx) => `<span class="badge">${esc(f.name)} (${formatBytes(f.size)}) <button type="button" data-vc-rm="${idx}" style="border:0;background:none;color:var(--danger);padding:0 2px;" aria-label="Remove file">x</button></span>`)
            .join("")}</div>`
        : ""
    }
  `;
}

function renderFolderSection() {
  return `
    <div class="card-head">
      <h3 class="card-title">Direct Local Folder Tracing</h3>
      <span class="badge teal">Writes svg/, eps/, jpg/ locally</span>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="vcFolderIn">Local Input Folder</label>
        <input id="vcFolderIn" type="text" class="mono" value="${esc(folderInputPath)}" placeholder="D:\\Art\\flat_icons">
      </div>
      <div class="field">
        <label for="vcFolderOut">Output Folder (optional, defaults to input\\eps_output)</label>
        <input id="vcFolderOut" type="text" class="mono" value="${esc(folderOutputPath)}" placeholder="Leave empty for input\\eps_output">
      </div>
    </div>
    <div class="row">
      <button type="button" class="btn btn-teal btn-sm" id="vcScanBtn" ${busyScan ? "disabled" : ""}>
        ${busyScan ? '<span class="spinner"></span> Scanning...' : "Scan Folder"}
      </button>
      ${
        folderScanned.length
          ? `<button type="button" class="btn btn-sm" id="vcSelAll">Select All</button>
             <button type="button" class="btn btn-sm" id="vcSelNone">Select None</button>`
          : ""
      }
    </div>
    ${
      folderScanned.length
        ? `<div class="table-wrap" style="max-height:220px; overflow-y:auto;">
             <table>
               <thead><tr><th style="width:36px;">Use</th><th>Image</th><th>Dimensions</th><th>Size</th></tr></thead>
               <tbody>
                 ${folderScanned
                   .map(
                     (item, idx) => `
                   <tr>
                     <td><input type="checkbox" data-vc-fcheck="${idx}" ${item.selected ? "checked" : ""}></td>
                     <td class="mono">${esc(item.name)}</td>
                     <td class="mono">${item.width ? `${item.width}x${item.height}` : "-"}</td>
                     <td class="mono muted">${formatBytes(item.size_bytes)}</td>
                   </tr>
                 `,
                   )
                   .join("")}
               </tbody>
             </table>
           </div>`
        : `<div class="state-box">Enter a local folder path and scan for PNG/JPG/WebP/BMP files.</div>`
    }
  `;
}

function renderResultsInner() {
  const jobs = getJobs();
  const job = activeJobId ? jobs.find((j) => j.id === activeJobId) : jobs.find((j) => j.type === "vector");
  if (!job) {
    return `
      <div class="card-head"><h3 class="card-title">Trace2EPS Results &amp; Original vs Vector Preview</h3></div>
      <div class="state-box">No vector tracing job yet. Completed EPS artboards and Original vs Vector comparisons appear here.</div>
    `;
  }
  activeJobId = job.id;
  const items = job.items || [];
  const okItems = items.filter((x) => x.status === "ok" && x.stem);
  if (!compareStem && okItems.length) {
    compareStem = okItems[0].stem;
  }
  const pct = job.status === "done" ? 100 : job.progress_total ? Math.round((job.progress_done / job.progress_total) * 100) : 0;
  const isBusy = job.status === "running" || job.status === "queued";

  return `
    <div class="card-head">
      <div>
        <h3 class="card-title">${esc(job.title)}</h3>
        <div class="row" style="margin-top:4px;">
          <span class="badge ${statusBadgeClass(job.status)}">${esc(job.status)}</span>
          <span class="muted" style="font-size:0.82rem;">${esc(job.stage || "")}</span>
        </div>
      </div>
      <div class="row">
        <button type="button" class="btn btn-sm" id="vcOpenFolderBtn">Open Output Folder</button>
        <a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/zip">Download ZIP</a>
        <button type="button" class="btn btn-teal btn-sm" id="vcRunMetaBtn" ${isBusy || !job.succeeded_count ? "disabled" : ""}>Generate Metadata</button>
        <button type="button" class="btn btn-primary btn-sm" id="vcOpenMetaTabBtn">Open in Metadata Tab</button>
      </div>
    </div>

    <div class="job-progress-track" style="width:100%;"><div class="job-progress-fill" style="width:${pct}%"></div></div>
    <div class="mono muted" style="font-size:0.78rem;">Output folder: ${esc(job.output_dir)}</div>

    ${
      compareStem
        ? `<div class="stack" style="gap:8px;">
             <div class="row-between">
               <strong style="font-size:0.9rem;">Original vs Vector Preview: <span class="mono">${esc(compareStem)}</span></strong>
               <div class="seg">
                 <button type="button" class="${compareKind === "jpg" ? "active" : ""}" data-vc-cmp-kind="jpg">Rendered JPG</button>
                 <button type="button" class="${compareKind === "svg" ? "active" : ""}" data-vc-cmp-kind="svg">Live SVG</button>
               </div>
             </div>
             <div class="compare-grid">
               <div class="compare-frame">
                 <div style="color:#16181d; font-size:0.76rem; font-weight:700; margin-bottom:6px;">Original Raster</div>
                 <img src="/api/vector/${encodeURIComponent(job.id)}/preview/${encodeURIComponent(compareStem)}?kind=orig" alt="Original raster source">
               </div>
               <div class="compare-frame">
                 <div style="color:#16181d; font-size:0.76rem; font-weight:700; margin-bottom:6px;">Traced Vector (${compareKind.toUpperCase()})</div>
                 <img src="/api/vector/${encodeURIComponent(job.id)}/preview/${encodeURIComponent(compareStem)}?kind=${encodeURIComponent(compareKind)}" alt="Traced vector output">
               </div>
             </div>
           </div>`
        : ""
    }

    ${
      items.length
        ? `<div class="table-wrap">
             <table>
               <thead><tr><th>Source</th><th>Status</th><th>Artboard / Paths / EPS</th><th>Engine</th><th>Actions</th></tr></thead>
               <tbody>
                 ${items
                   .map(
                     (it) => `
                   <tr>
                     <td class="mono">${esc(it.name)}</td>
                     <td>
                       <span class="badge ${statusBadgeClass(it.status)}">${esc(it.status)}</span>
                       ${renderPreflightBadge(it.preflight)}
                     </td>
                     <td class="mono" style="font-size:0.78rem;">
                       ${
                         it.status === "ok"
                           ? `${it.artboard ? `${it.artboard[0]}x${it.artboard[1]} (${it.artboard_mp} MP)` : "-"} | ${it.paths ?? "-"} paths | ${it.eps_kb ?? "-"} KB${it.jpg_mp ? ` | JPG ${it.jpg_mp} MP` : ""}`
                           : esc(it.error || "-")
                       }
                       ${it.warnings && it.warnings.length ? `<div class="badge warn" style="margin-top:4px;">${esc(it.warnings.join("; "))}</div>` : ""}
                     </td>
                     <td class="mono">${esc(it.engine || "-")}</td>
                     <td>
                       <div class="row">
                         ${it.status === "ok" && it.stem ? `<button type="button" class="btn btn-sm" data-vc-compare="${esc(it.stem)}">Compare</button>` : ""}
                         ${it.status === "ok" && it.stem ? `<a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/file/eps/${encodeURIComponent(it.stem + ".eps")}?download=1">EPS</a>` : ""}
                         ${it.status === "ok" && it.stem && it.jpg_path ? `<a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/file/jpg/${encodeURIComponent(it.stem + ".jpg")}?download=1">JPG</a>` : ""}
                         ${it.status === "ok" && it.stem ? `<a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/file/svg/${encodeURIComponent(it.stem + ".svg")}?download=1">SVG</a>` : ""}
                       </div>
                     </td>
                   </tr>
                 `,
                   )
                   .join("")}
               </tbody>
             </table>
           </div>`
        : ""
    }
  `;
}

function renderResultsOnly() {
  const panel = rootEl && rootEl.querySelector("#vcResultsPanel");
  if (!panel) return;
  panel.innerHTML = renderResultsInner();
  wireResultsEvents();
}

function readOptsFromDom() {
  opts.artboard_mp = Number(rootEl.querySelector("#vcArtboardMp")?.value || 16);
  opts.engine = rootEl.querySelector("#vcEngine")?.value || "auto";
  opts.scale = rootEl.querySelector("#vcScale")?.value || "auto";
  opts.hierarchical = rootEl.querySelector("#vcHierarchical")?.value || "cutout";
  opts.colors = Number(rootEl.querySelector("#vcColors")?.value || 0);
  opts.flat = Number(rootEl.querySelector("#vcFlat")?.value || 5);
  opts.texture = Number(rootEl.querySelector("#vcTexture")?.value || 150);
  opts.speckle = Number(rootEl.querySelector("#vcSpeckle")?.value || 3);
  opts.color_precision = Number(rootEl.querySelector("#vcColorPrec")?.value || 5);
  opts.layer_diff = Number(rootEl.querySelector("#vcLayerDiff")?.value || 24);
  opts.corner = Number(rootEl.querySelector("#vcCorner")?.value || 60);
  opts.length = Number(rootEl.querySelector("#vcLength")?.value || 4);
  opts.splice = Number(rootEl.querySelector("#vcSplice")?.value || 45);
  opts.bg = rootEl.querySelector("#vcBg")?.value.trim() || "#ffffff";
  opts.preview_quality = Number(rootEl.querySelector("#vcPreviewQ")?.value || 95);
  opts.clean = Boolean(rootEl.querySelector("#vcClean")?.checked);
  opts.smooth = Boolean(rootEl.querySelector("#vcSmooth")?.checked);
  opts.preview = Boolean(rootEl.querySelector("#vcPreview")?.checked);
  autoMeta = Boolean(rootEl.querySelector("#vcAutoMeta")?.checked);
  metaHint = rootEl.querySelector("#vcMetaHint")?.value.trim() || "";
  geminiModel = rootEl.querySelector("#vcMetaModel")?.value || "";
  const fi = rootEl.querySelector("#vcFolderIn");
  if (fi) folderInputPath = fi.value.trim();
  const fo = rootEl.querySelector("#vcFolderOut");
  if (fo) folderOutputPath = fo.value.trim();
}

function wireResultsEvents() {
  const jobs = getJobs();
  const job = activeJobId ? jobs.find((j) => j.id === activeJobId) : null;
  if (!job) return;

  rootEl.querySelectorAll("[data-vc-compare]").forEach((btn) => {
    btn.addEventListener("click", () => {
      compareStem = btn.dataset.vcCompare;
      renderResultsOnly();
    });
  });

  rootEl.querySelectorAll("[data-vc-cmp-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      compareKind = btn.dataset.vcCmpKind;
      renderResultsOnly();
    });
  });

  const openBtn = rootEl.querySelector("#vcOpenFolderBtn");
  if (openBtn) openBtn.addEventListener("click", () => openFolderInExplorer(job.output_dir));

  const metaBtn = rootEl.querySelector("#vcRunMetaBtn");
  if (metaBtn) {
    metaBtn.addEventListener("click", async () => {
      metaBtn.disabled = true;
      try {
        await api(`/api/metadata/from-job/${encodeURIComponent(job.id)}`, {
          method: "POST",
          body: { hint: metaHint, model: geminiModel || null },
        });
        toast("Started metadata generation for EPS outputs", "ok");
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
        metaBtn.disabled = false;
      }
    });
  }

  const openMetaBtn = rootEl.querySelector("#vcOpenMetaTabBtn");
  if (openMetaBtn && appCtx) openMetaBtn.addEventListener("click", () => appCtx.openMetadataForJob(job.id));
}

function wireEvents() {
  rootEl.querySelectorAll("[data-vc-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      readOptsFromDom();
      inputMode = btn.dataset.vcMode;
      renderView();
    });
  });

  rootEl.querySelectorAll("[data-vc-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      readOptsFromDom();
      applyPreset(btn.dataset.vcPreset);
      renderView();
    });
  });

  const dz = rootEl.querySelector("#vcDropzone");
  const fi = rootEl.querySelector("#vcFileInput");
  const browseBtn = rootEl.querySelector("#vcBrowseBtn");
  const addFiles = (list) => {
    const arr = Array.from(list || []);
    if (!arr.length) return;
    stagedFiles.push(...arr);
    renderView();
  };
  if (browseBtn && fi) browseBtn.addEventListener("click", (e) => { e.stopPropagation(); fi.click(); });
  if (dz && fi) {
    dz.addEventListener("click", () => fi.click());
    dz.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fi.click();
      }
    });
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("drag"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
    dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("drag"); addFiles(e.dataTransfer.files); });
    fi.addEventListener("change", () => addFiles(fi.files));
  }

  rootEl.querySelectorAll("[data-vc-rm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      stagedFiles.splice(Number(btn.dataset.vcRm), 1);
      renderView();
    });
  });
  const clearBtn = rootEl.querySelector("#vcClearBtn");
  if (clearBtn) clearBtn.addEventListener("click", () => { stagedFiles = []; renderView(); });

  const scanBtn = rootEl.querySelector("#vcScanBtn");
  if (scanBtn) {
    scanBtn.addEventListener("click", async () => {
      readOptsFromDom();
      if (!folderInputPath) {
        toast("Enter a local input folder path first", "error");
        return;
      }
      busyScan = true;
      renderView();
      try {
        const res = await api("/api/fs/scan", { method: "POST", body: { path: folderInputPath, kinds: ["image"] } });
        folderInputPath = res.path || folderInputPath;
        folderScanned = (res.items || []).map((x) => ({ ...x, selected: true }));
        toast(`Found ${folderScanned.length} raster image(s)`, "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyScan = false;
        renderView();
      }
    });
  }

  rootEl.querySelectorAll("[data-vc-fcheck]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const idx = Number(cb.dataset.vcFcheck);
      if (folderScanned[idx]) folderScanned[idx].selected = cb.checked;
      const runBtn = rootEl.querySelector("#vcRunBtn");
      const n = folderScanned.filter((x) => x.selected).length;
      if (runBtn) {
        runBtn.disabled = busySubmit || !n;
        runBtn.textContent = `Trace to 16 MP EPS (${n} image${n === 1 ? "" : "s"})`;
      }
    });
  });

  const selAll = rootEl.querySelector("#vcSelAll");
  if (selAll) selAll.addEventListener("click", () => { folderScanned.forEach((x) => { x.selected = true; }); renderView(); });
  const selNone = rootEl.querySelector("#vcSelNone");
  if (selNone) selNone.addEventListener("click", () => { folderScanned.forEach((x) => { x.selected = false; }); renderView(); });

  const runBtn = rootEl.querySelector("#vcRunBtn");
  if (runBtn) {
    runBtn.addEventListener("click", async () => {
      readOptsFromDom();
      busySubmit = true;
      uploadStatus = inputMode === "upload" ? "Initializing vector batch..." : "Queueing folder...";
      renderView();
      try {
        if (inputMode === "upload") {
          const job = await api("/api/vector/init", {
            method: "POST",
            body: {
              title: `Trace2EPS (${stagedFiles.length} files)`,
              preset_id: presetId,
              opts,
              meta: autoMeta,
              meta_hint: metaHint,
              gemini_model: geminiModel,
            },
          });
          activeJobId = job.id;
          compareStem = "";
          let added = 0;
          for (let i = 0; i < stagedFiles.length; i += 1) {
            uploadStatus = `Uploading ${i + 1}/${stagedFiles.length}: ${stagedFiles[i].name}`;
            const b = rootEl.querySelector("#vcRunBtn");
            if (b) b.innerHTML = `<span class="spinner"></span> ${esc(uploadStatus)}`;
            const fd = new FormData();
            fd.append("file", stagedFiles[i]);
            try {
              await apiForm(`/api/vector/${encodeURIComponent(job.id)}/add`, fd);
              added += 1;
            } catch (err) {
              toast(`Skipped ${stagedFiles[i].name}: ${err.message}`, "error");
            }
          }
          if (!added) throw new Error("No valid raster images uploaded.");
          await api(`/api/vector/${encodeURIComponent(job.id)}/start`, { method: "POST", body: {} });
          stagedFiles = [];
          toast(`Vector trace job queued (${added} files)`, "ok");
        } else {
          const selected = folderScanned.filter((x) => x.selected).map((x) => x.name);
          const job = await api("/api/vector/folder", {
            method: "POST",
            body: {
              input_dir: folderInputPath,
              output_dir: folderOutputPath,
              preset_id: presetId,
              opts,
              meta: autoMeta,
              meta_hint: metaHint,
              gemini_model: geminiModel,
              files: selected,
            },
          });
          activeJobId = job.id;
          compareStem = "";
          toast(`Vector folder job queued (${selected.length} files)`, "ok");
        }
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busySubmit = false;
        uploadStatus = "";
        renderView();
      }
    });
  }

  wireResultsEvents();
}
