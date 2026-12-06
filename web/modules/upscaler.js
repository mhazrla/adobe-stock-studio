/**
 * Upscaler view: 1-by-1 upload or direct local folder mode, live pixel & MP preview
 * with Adobe Stock compliance caps, skip-on-error, and 1-click Metadata handoff.
 */
import {
  api,
  apiForm,
  esc,
  formatBytes,
  modelOptionsHtml,
  openFolderInExplorer,
  probeLocalMediaFile,
  statusBadgeClass,
  toast,
} from "./api.js";
import { getJobs, refreshJobs, subscribeJobs } from "./jobs.js";

let appCtx = null;
let rootEl = null;

let inputMode = "upload"; // upload | folder
let stagedFiles = []; // [{file, meta}]
let folderInputPath = "";
let folderOutputPath = "";
let folderScanned = []; // [{name, path, kind, width, height, mp, size_bytes, selected}]
let previewRows = [];

let params = {
  scale: 2.0,
  target_res: "",
  adobe_stock: true,
  max_mp: "",
  format: "png",
  quality: 95,
  sharpen: 0,
  remove_background: false,
  bg_tolerance: 40,
  crf: 18,
  preset: "medium",
  no_audio: false,
  meta: false,
  meta_hint: "",
  gemini_model: "",
};

let activeJobId = null;
let uploadingText = "";
let busySubmit = false;
let busyScan = false;

export function mountUpscaler(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  subscribeJobs(() => {
    if (activeJobId && rootEl && rootEl.classList.contains("active")) {
      renderJobPanelOnly();
    }
  });
  renderView();
}

export function openUpscaleJob(jobId) {
  activeJobId = jobId;
  renderView();
}

async function recomputePreview() {
  const sourceItems =
    inputMode === "upload"
      ? stagedFiles.map((s) => s.meta)
      : folderScanned.filter((f) => f.selected);
  if (!sourceItems.length) {
    previewRows = [];
    renderPreviewOnly();
    return;
  }
  try {
    const res = await api("/api/upscale/preview", {
      method: "POST",
      body: {
        items: sourceItems,
        scale: params.target_res ? null : Number(params.scale || 2.0),
        target_res: params.target_res || null,
        adobe_stock: Boolean(params.adobe_stock),
        max_mp: params.max_mp !== "" ? Number(params.max_mp) : null,
      },
    });
    previewRows = res.items || [];
  } catch {
    previewRows = [];
  }
  renderPreviewOnly();
}

function renderView() {
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const activeCount = inputMode === "upload" ? stagedFiles.length : folderScanned.filter((x) => x.selected).length;

  rootEl.innerHTML = `
    <div class="stack">
      <div class="split-aside">
        <aside class="card stack">
          <div class="row-between">
            <h3 class="card-title">Upscale Settings</h3>
            <div class="seg" role="tablist" aria-label="Upscaler input mode">
              <button type="button" role="tab" aria-selected="${inputMode === "upload"}" class="${inputMode === "upload" ? "active" : ""}" data-up-mode="upload">Upload (1-by-1)</button>
              <button type="button" role="tab" aria-selected="${inputMode === "folder"}" class="${inputMode === "folder" ? "active" : ""}" data-up-mode="folder">Local Folder</button>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="upScale">Scale Multiplier</label>
              <input id="upScale" type="number" step="0.25" min="0.5" max="8" value="${esc(params.scale)}" ${params.target_res ? "disabled" : ""}>
            </div>
            <div class="field">
              <label for="upTargetRes">Or Exact Target</label>
              <select id="upTargetRes">
                <option value=""${!params.target_res ? " selected" : ""}>Use Scale Multiplier</option>
                <option value="hd"${params.target_res === "hd" ? " selected" : ""}>Full HD (1920x1080)</option>
                <option value="2k"${params.target_res === "2k" ? " selected" : ""}>2K QHD (2560x1440)</option>
                <option value="4k"${params.target_res === "4k" ? " selected" : ""}>4K UHD (3840x2160)</option>
                <option value="8k"${params.target_res === "8k" ? " selected" : ""}>8K UHD (7680x4320)</option>
              </select>
            </div>
          </div>

          <label class="check-row">
            <input id="upAdobeCap" type="checkbox" ${params.adobe_stock ? "checked" : ""}>
            Adobe Stock Auto-Cap (Video max 4K / 8.29 MP, Images max 80 MP)
          </label>

          <div class="grid-2">
            <div class="field">
              <label for="upMaxMp">Custom Max MP (optional)</label>
              <input id="upMaxMp" type="number" step="0.5" min="1" max="80" value="${esc(params.max_mp)}" placeholder="Auto">
            </div>
            <div class="field">
              <label for="upFormat">Image Output Format</label>
              <select id="upFormat">
                <option value="png"${params.format === "png" ? " selected" : ""}>PNG (Lossless)</option>
                <option value="jpg"${params.format === "jpg" ? " selected" : ""}>JPEG (High Quality)</option>
                <option value="webp"${params.format === "webp" ? " selected" : ""}>WebP</option>
              </select>
            </div>
          </div>

          <details class="adv-box">
            <summary>Advanced Image &amp; Video Controls</summary>
            <div class="stack" style="margin-top:10px; gap:10px;">
              <div class="grid-2">
                <div class="field">
                  <label for="upSharpen">Sharpen (0-3)</label>
                  <input id="upSharpen" type="number" step="0.2" min="0" max="3" value="${esc(params.sharpen)}">
                </div>
                <div class="field">
                  <label for="upQuality">JPEG/WebP Quality</label>
                  <input id="upQuality" type="number" min="50" max="100" value="${esc(params.quality)}">
                </div>
              </div>
              <div class="grid-2">
                <div class="field">
                  <label for="upCrf">Video CRF (14-28)</label>
                  <input id="upCrf" type="number" min="14" max="28" value="${esc(params.crf)}">
                </div>
                <div class="field">
                  <label for="upPreset">FFmpeg Preset</label>
                  <select id="upPreset">
                    ${["ultrafast", "fast", "medium", "slow"]
                      .map((p) => `<option value="${p}"${params.preset === p ? " selected" : ""}>${p}</option>`)
                      .join("")}
                  </select>
                </div>
              </div>
              <label class="check-row"><input id="upNoAudio" type="checkbox" ${params.no_audio ? "checked" : ""}> Strip audio from upscaled videos</label>
              <div class="row-between">
                <label class="check-row"><input id="upRemoveBg" type="checkbox" ${params.remove_background ? "checked" : ""}> Remove flat background (images)</label>
                <input id="upBgTol" type="number" min="5" max="120" value="${esc(params.bg_tolerance)}" style="width:86px;" aria-label="Background tolerance">
              </div>
            </div>
          </details>

          <details class="adv-box" ${params.meta ? "open" : ""}>
            <summary>Auto-Generate Adobe Stock Metadata</summary>
            <div class="stack" style="margin-top:10px; gap:8px;">
              <label class="check-row"><input id="upAutoMeta" type="checkbox" ${params.meta ? "checked" : ""}> Run metadata &amp; upload-checklist after upscale</label>
              <div class="field">
                <label for="upMetaHint">Niche / Context Hint</label>
                <input id="upMetaHint" type="text" value="${esc(params.meta_hint)}" placeholder="Optional SEO niche hint">
              </div>
              <div class="field">
                <label for="upMetaModel">Gemini Model</label>
                <select id="upMetaModel">${modelOptionsHtml(models, params.gemini_model, true)}</select>
              </div>
            </div>
          </details>

          <button type="button" class="btn btn-primary" id="upRunBtn" ${busySubmit || !activeCount ? "disabled" : ""}>
            ${busySubmit ? `<span class="spinner"></span> ${esc(uploadingText || "Starting...")}` : `Start Upscale (${activeCount} file${activeCount === 1 ? "" : "s"})`}
          </button>
        </aside>

        <div class="stack">
          <section class="card stack">
            ${inputMode === "upload" ? renderUploadInput() : renderFolderInput()}
          </section>

          <section class="card stack" id="upPreviewCard">
            ${renderPreviewInner()}
          </section>

          <section class="card stack" id="upJobPanel">
            ${renderJobPanelInner()}
          </section>
        </div>
      </div>
    </div>
  `;

  wireEvents();
}

function renderUploadInput() {
  return `
    <div class="card-head">
      <h3 class="card-title">Upload Images or Videos (1-by-1 Safe Staging)</h3>
      ${stagedFiles.length ? `<button type="button" class="btn btn-sm btn-danger" id="upClearFilesBtn">Clear Queue (${stagedFiles.length})</button>` : ""}
    </div>
    <div class="dropzone" id="upDropzone" tabindex="0" role="button" aria-label="Drop images or videos or click to browse">
      <p style="margin:0 0 8px 0; font-weight:600;">Drop PNG, JPG, WebP, MP4, MOV, MKV, or WebM files here</p>
      <p class="muted" style="margin:0 0 12px 0; font-size:0.82rem;">Files upload individually with skip-on-error so one bad file never aborts a batch.</p>
      <input type="file" id="upFileInput" accept="image/*,video/*" multiple hidden>
      <button type="button" class="btn btn-sm" id="upBrowseBtn">Choose Files</button>
    </div>
  `;
}

function renderFolderInput() {
  return `
    <div class="card-head">
      <h3 class="card-title">Direct Local Folder Mode</h3>
      <span class="badge teal">Zero browser upload overhead</span>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="upFolderIn">Local Input Folder Path</label>
        <input id="upFolderIn" type="text" class="mono" value="${esc(folderInputPath)}" placeholder="D:\\Media\\flow_downloads">
      </div>
      <div class="field">
        <label for="upFolderOut">Output Folder Path (optional, defaults to input\\upscaled)</label>
        <input id="upFolderOut" type="text" class="mono" value="${esc(folderOutputPath)}" placeholder="Leave empty for input\\upscaled">
      </div>
    </div>
    <div class="row">
      <button type="button" class="btn btn-teal btn-sm" id="upScanFolderBtn" ${busyScan ? "disabled" : ""}>
        ${busyScan ? '<span class="spinner"></span> Scanning...' : "Scan Folder"}
      </button>
      ${
        folderScanned.length
          ? `<button type="button" class="btn btn-sm" id="upSelectAllBtn">Select All (${folderScanned.length})</button>
             <button type="button" class="btn btn-sm" id="upSelectNoneBtn">Select None</button>`
          : ""
      }
    </div>
    ${
      folderScanned.length
        ? `<div class="table-wrap" style="max-height:220px; overflow-y:auto;">
             <table>
               <thead><tr><th style="width:36px;">Use</th><th>File</th><th>Kind</th><th>Dimensions</th><th>Size</th></tr></thead>
               <tbody>
                 ${folderScanned
                   .map(
                     (item, idx) => `
                   <tr>
                     <td><input type="checkbox" data-up-fcheck="${idx}" ${item.selected ? "checked" : ""}></td>
                     <td class="mono">${esc(item.name)}</td>
                     <td><span class="badge">${esc(item.kind)}</span></td>
                     <td class="mono">${item.width ? `${item.width}x${item.height}` : esc(item.error || "-")}</td>
                     <td class="mono muted">${formatBytes(item.size_bytes)}</td>
                   </tr>
                 `,
                   )
                   .join("")}
               </tbody>
             </table>
           </div>`
        : `<div class="state-box">Enter a local folder path and click Scan Folder to inspect images and videos directly from disk.</div>`
    }
  `;
}

function renderPreviewInner() {
  if (!previewRows.length) {
    return `
      <div class="card-head"><h3 class="card-title">Pixel &amp; Megapixel Compliance Preview</h3></div>
      <div class="state-box">Add files or scan a local folder to preview exact before/after pixels, megapixels, and Adobe Stock caps.</div>
    `;
  }
  return `
    <div class="card-head">
      <h3 class="card-title">Pixel &amp; Megapixel Compliance Preview (${previewRows.length})</h3>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>File</th>
            <th>Kind</th>
            <th>Original</th>
            <th>Planned Output</th>
            <th>Adobe Stock Status</th>
          </tr>
        </thead>
        <tbody>
          ${previewRows
            .map(
              (r) => `
            <tr>
              <td class="mono">${esc(r.name)}</td>
              <td><span class="badge">${esc(r.kind)}</span></td>
              <td class="mono">${r.before_w ? `${r.before_w}x${r.before_h} (${r.before_mp} MP)` : "-"}</td>
              <td class="mono">${r.after_w ? `${r.after_w}x${r.after_h} (${r.after_mp} MP)` : "-"}</td>
              <td><span class="badge ${statusBadgeClass(r.status_code)}">${esc(r.status)}</span></td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderPreviewOnly() {
  const card = rootEl && rootEl.querySelector("#upPreviewCard");
  if (card) card.innerHTML = renderPreviewInner();
}

function renderJobPanelInner() {
  const jobs = getJobs();
  const job = activeJobId ? jobs.find((j) => j.id === activeJobId) : jobs.find((j) => j.type === "upscale");
  if (!job) {
    return `
      <div class="card-head"><h3 class="card-title">Active Upscale Job</h3></div>
      <div class="state-box">No upscale job started yet. Outputs, per-file downloads, and 1-click Metadata launch appear here.</div>
    `;
  }
  activeJobId = job.id;
  const pct = job.status === "done" ? 100 : job.progress_total ? Math.round((job.progress_done / job.progress_total) * 100) : 0;
  const items = job.items || [];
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
        <button type="button" class="btn btn-sm" id="upOpenFolderBtn">Open Output Folder</button>
        <a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/zip">Download ZIP</a>
        <button type="button" class="btn btn-teal btn-sm" id="upRunMetaBtn" ${isBusy || !job.succeeded_count ? "disabled" : ""}>Generate Metadata</button>
        <button type="button" class="btn btn-primary btn-sm" id="upOpenMetaTabBtn">Open in Metadata Tab</button>
      </div>
    </div>

    <div class="job-progress-track" style="width:100%;"><div class="job-progress-fill" style="width:${pct}%"></div></div>
    <div class="mono muted" style="font-size:0.78rem;">Output folder: ${esc(job.output_dir)}</div>

    ${
      items.length
        ? `<div class="table-wrap">
             <table>
               <thead><tr><th>Source</th><th>Status</th><th>Result</th><th>Download</th></tr></thead>
               <tbody>
                 ${items
                   .map(
                     (it) => `
                   <tr>
                     <td class="mono">${esc(it.name)}</td>
                     <td><span class="badge ${statusBadgeClass(it.status)}">${esc(it.status)}</span></td>
                     <td class="mono" style="font-size:0.8rem;">
                       ${
                         it.status === "ok" && it.after
                           ? `${it.before[0]}x${it.before[1]} -> ${it.after[0]}x${it.after[1]} (${it.after_mp} MP)`
                           : esc(it.error || "-")
                       }
                     </td>
                     <td>
                       ${
                         it.status === "ok" && it.output_name
                           ? `<a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/file/${encodeURIComponent(it.output_name)}?download=1">Download</a>`
                           : "-"
                       }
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

function renderJobPanelOnly() {
  const panel = rootEl && rootEl.querySelector("#upJobPanel");
  if (!panel) return;
  panel.innerHTML = renderJobPanelInner();
  wireJobPanelEvents();
}

function wireJobPanelEvents() {
  const jobs = getJobs();
  const job = activeJobId ? jobs.find((j) => j.id === activeJobId) : null;
  if (!job) return;

  const openBtn = rootEl.querySelector("#upOpenFolderBtn");
  if (openBtn) openBtn.addEventListener("click", () => openFolderInExplorer(job.output_dir));

  const metaNowBtn = rootEl.querySelector("#upRunMetaBtn");
  if (metaNowBtn) {
    metaNowBtn.addEventListener("click", async () => {
      metaNowBtn.disabled = true;
      try {
        await api(`/api/metadata/from-job/${encodeURIComponent(job.id)}`, {
          method: "POST",
          body: { hint: params.meta_hint, model: params.gemini_model || null },
        });
        toast("Started metadata generation for upscaled outputs", "ok");
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
        metaNowBtn.disabled = false;
      }
    });
  }

  const openMetaBtn = rootEl.querySelector("#upOpenMetaTabBtn");
  if (openMetaBtn && appCtx) {
    openMetaBtn.addEventListener("click", () => appCtx.openMetadataForJob(job.id));
  }
}

function readParamsFromDom() {
  params.scale = Number(rootEl.querySelector("#upScale")?.value || 2.0);
  params.target_res = rootEl.querySelector("#upTargetRes")?.value || "";
  params.adobe_stock = Boolean(rootEl.querySelector("#upAdobeCap")?.checked);
  params.max_mp = rootEl.querySelector("#upMaxMp")?.value.trim() || "";
  params.format = rootEl.querySelector("#upFormat")?.value || "png";
  params.sharpen = Number(rootEl.querySelector("#upSharpen")?.value || 0);
  params.quality = Number(rootEl.querySelector("#upQuality")?.value || 95);
  params.crf = Number(rootEl.querySelector("#upCrf")?.value || 18);
  params.preset = rootEl.querySelector("#upPreset")?.value || "medium";
  params.no_audio = Boolean(rootEl.querySelector("#upNoAudio")?.checked);
  params.remove_background = Boolean(rootEl.querySelector("#upRemoveBg")?.checked);
  params.bg_tolerance = Number(rootEl.querySelector("#upBgTol")?.value || 40);
  params.meta = Boolean(rootEl.querySelector("#upAutoMeta")?.checked);
  params.meta_hint = rootEl.querySelector("#upMetaHint")?.value.trim() || "";
  params.gemini_model = rootEl.querySelector("#upMetaModel")?.value || "";
  const fi = rootEl.querySelector("#upFolderIn");
  if (fi) folderInputPath = fi.value.trim();
  const fo = rootEl.querySelector("#upFolderOut");
  if (fo) folderOutputPath = fo.value.trim();
}

async function addLocalFiles(fileList) {
  const arr = Array.from(fileList || []);
  if (!arr.length) return;
  for (const file of arr) {
    const meta = await probeLocalMediaFile(file);
    stagedFiles.push({ file, meta });
  }
  renderView();
  await recomputePreview();
}

function wireEvents() {
  rootEl.querySelectorAll("[data-up-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      readParamsFromDom();
      inputMode = btn.dataset.upMode;
      renderView();
      recomputePreview();
    });
  });

  ["#upScale", "#upTargetRes", "#upAdobeCap", "#upMaxMp"].forEach((sel) => {
    const el = rootEl.querySelector(sel);
    if (el) {
      el.addEventListener("change", () => {
        readParamsFromDom();
        if (sel === "#upTargetRes") renderView();
        recomputePreview();
      });
    }
  });

  const dropzone = rootEl.querySelector("#upDropzone");
  const fileInput = rootEl.querySelector("#upFileInput");
  const browseBtn = rootEl.querySelector("#upBrowseBtn");
  if (browseBtn && fileInput) browseBtn.addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });
  if (dropzone && fileInput) {
    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag");
      addLocalFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener("change", () => addLocalFiles(fileInput.files));
  }

  const clearBtn = rootEl.querySelector("#upClearFilesBtn");
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      stagedFiles = [];
      previewRows = [];
      renderView();
    });
  }

  const scanBtn = rootEl.querySelector("#upScanFolderBtn");
  if (scanBtn) {
    scanBtn.addEventListener("click", async () => {
      readParamsFromDom();
      if (!folderInputPath) {
        toast("Enter a local input folder path first", "error");
        return;
      }
      busyScan = true;
      renderView();
      try {
        const res = await api("/api/fs/scan", { method: "POST", body: { path: folderInputPath, kinds: ["image", "video"] } });
        folderInputPath = res.path || folderInputPath;
        folderScanned = (res.items || []).map((x) => ({ ...x, selected: true }));
        toast(`Found ${folderScanned.length} media file(s)`, "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyScan = false;
        renderView();
        await recomputePreview();
      }
    });
  }

  rootEl.querySelectorAll("[data-up-fcheck]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const idx = Number(cb.dataset.upFcheck);
      if (folderScanned[idx]) folderScanned[idx].selected = cb.checked;
      recomputePreview();
      const runBtn = rootEl.querySelector("#upRunBtn");
      const selCount = folderScanned.filter((x) => x.selected).length;
      if (runBtn) {
        runBtn.disabled = busySubmit || !selCount;
        runBtn.textContent = `Start Upscale (${selCount} file${selCount === 1 ? "" : "s"})`;
      }
    });
  });

  const selAllBtn = rootEl.querySelector("#upSelectAllBtn");
  if (selAllBtn) selAllBtn.addEventListener("click", () => { folderScanned.forEach((x) => { x.selected = true; }); renderView(); recomputePreview(); });
  const selNoneBtn = rootEl.querySelector("#upSelectNoneBtn");
  if (selNoneBtn) selNoneBtn.addEventListener("click", () => { folderScanned.forEach((x) => { x.selected = false; }); renderView(); recomputePreview(); });

  const runBtn = rootEl.querySelector("#upRunBtn");
  if (runBtn) {
    runBtn.addEventListener("click", async () => {
      readParamsFromDom();
      const cleanParams = {
        ...params,
        scale: params.target_res ? null : Number(params.scale || 2.0),
        target_res: params.target_res || null,
        max_mp: params.max_mp !== "" ? Number(params.max_mp) : null,
      };
      busySubmit = true;
      uploadingText = inputMode === "upload" ? "Initializing job..." : "Queueing folder...";
      renderView();
      try {
        if (inputMode === "upload") {
          const job = await api("/api/upscale/init", { method: "POST", body: { title: `Upscale (${stagedFiles.length} files)`, params: cleanParams } });
          activeJobId = job.id;
          let added = 0;
          for (let i = 0; i < stagedFiles.length; i += 1) {
            const entry = stagedFiles[i];
            uploadingText = `Uploading ${i + 1}/${stagedFiles.length}: ${entry.file.name}`;
            const b = rootEl.querySelector("#upRunBtn");
            if (b) b.innerHTML = `<span class="spinner"></span> ${esc(uploadingText)}`;
            const fd = new FormData();
            fd.append("file", entry.file);
            try {
              await apiForm(`/api/upscale/${encodeURIComponent(job.id)}/add`, fd);
              added += 1;
            } catch (uploadErr) {
              await api(`/api/upscale/${encodeURIComponent(job.id)}/skip`, {
                method: "POST",
                body: { name: entry.file.name, reason: uploadErr.message },
              }).catch(() => {});
              toast(`Skipped ${entry.file.name}: ${uploadErr.message}`, "error");
            }
          }
          if (!added) throw new Error("All files failed validation during upload.");
          await api(`/api/upscale/${encodeURIComponent(job.id)}/start`, { method: "POST", body: {} });
          stagedFiles = [];
          previewRows = [];
          toast(`Upscale job queued (${added} files)`, "ok");
        } else {
          const selectedNames = folderScanned.filter((x) => x.selected).map((x) => x.name);
          const job = await api("/api/upscale/folder", {
            method: "POST",
            body: {
              input_dir: folderInputPath,
              output_dir: folderOutputPath,
              params: cleanParams,
              files: selectedNames,
            },
          });
          activeJobId = job.id;
          toast(`Folder upscale job queued (${selectedNames.length} files)`, "ok");
        }
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busySubmit = false;
        uploadingText = "";
        renderView();
      }
    });
  }

  wireJobPanelEvents();
}
