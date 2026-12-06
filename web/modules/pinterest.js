/**
 * Pinterest Distribution view:
 * Receives Chrome Extension scans across 8 microstock sources (or CSV imports),
 * applies Adobe contributor links, Gemini Pinterest SEO optimization, auto drip scheduling,
 * centralized duplicate detection, and 200-row Pinterest Business CSV/ZIP exports.
 */
import {
  api,
  downloadBlob,
  esc,
  modelOptionsHtml,
  openFolderInExplorer,
  statusBadgeClass,
  toast,
} from "./api.js";

const PLATFORM_CHIPS = [
  { id: "adobe", label: "Adobe Stock", tier: "ok", tag: "Stable" },
  { id: "dreamstime", label: "Dreamstime", tier: "ok", tag: "Stable" },
  { id: "shutterstock", label: "Shutterstock", tier: "teal", tag: "Beta" },
  { id: "123rf", label: "123RF", tier: "teal", tag: "Beta" },
  { id: "depositphotos", label: "Depositphotos", tier: "teal", tag: "Beta" },
  { id: "canva", label: "Canva", tier: "teal", tag: "Beta" },
  { id: "freepik", label: "Freepik", tier: "warn", tag: "Exp" },
  { id: "vecteezy", label: "Vecteezy", tier: "warn", tag: "Exp" },
];

let appCtx = null;
let rootEl = null;

let batches = [];
let activeBatchId = "";
let activeBatch = null;
let historyCount = 0;

let busyOptimize = false;
let busySchedule = false;
let busyExport = false;
let busyImportCsv = false;

let skipDuplicates = true;
let chunkSize = 200;

function tomorrowUtcIso() {
  const d = new Date(Date.now() + 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

export function mountPinterest(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  renderSkeleton();
  refreshPinterest();
}

export async function activatePinterest() {
  await refreshPinterest();
}

function renderSkeleton() {
  if (!rootEl) return;
  rootEl.innerHTML = `<div class="state-box"><span class="spinner"></span> Loading Pinterest Distribution workspace...</div>`;
}

async function refreshPinterest(preferBatchId = "") {
  try {
    const [bRes, hRes] = await Promise.all([api("/api/pinterest/batches"), api("/api/pinterest/history")]);
    batches = Array.isArray(bRes.batches) ? bRes.batches : [];
    historyCount = Number(hRes.count || 0);

    const targetId =
      (preferBatchId && batches.some((b) => b.id === preferBatchId) && preferBatchId) ||
      (activeBatchId && batches.some((b) => b.id === activeBatchId) && activeBatchId) ||
      (batches[0] ? batches[0].id : "");

    activeBatchId = targetId;
    if (activeBatchId) {
      const detail = await api(`/api/pinterest/batches/${encodeURIComponent(activeBatchId)}`);
      activeBatch = detail.batch || null;
    } else {
      activeBatch = null;
    }
    renderView();
  } catch (err) {
    if (rootEl) {
      rootEl.innerHTML = `<div class="state-box error">Failed to load Pinterest workspace: ${esc(err.message)}</div>`;
    }
  }
}

async function selectBatch(batchId) {
  activeBatchId = batchId;
  try {
    const detail = await api(`/api/pinterest/batches/${encodeURIComponent(batchId)}`);
    activeBatch = detail.batch || null;
    renderView();
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderView() {
  if (!rootEl) return;
  const extDir = (appCtx && appCtx.health && appCtx.health.extension_dir) || "extension";

  rootEl.innerHTML = `
    <div class="split-aside">
      <aside class="stack">
        <section class="card stack" style="gap: var(--sp-3);">
          <div class="card-head" style="margin-bottom:0;">
            <div>
              <h3 class="card-title">Chrome Extension Companion</h3>
              <p class="page-sub">Scan live portfolios safely in Chrome across all 8 sources</p>
            </div>
          </div>
          <div class="platform-chips">
            ${PLATFORM_CHIPS.map(
              (p) => `<span class="badge ${p.tier}" title="${esc(p.label)} (${esc(p.tag)})">${esc(p.label)}</span>`,
            ).join("")}
          </div>
          <div class="mono muted" style="font-size:0.75rem; word-break:break-all;">${esc(extDir)}</div>
          <div class="row">
            <button type="button" class="btn btn-sm btn-teal" id="pinOpenExtBtn">Open Extension Folder</button>
            <button type="button" class="btn btn-sm" id="pinRefreshBtn">Refresh Scans</button>
          </div>
          <details class="adv-box">
            <summary>Install Chrome Extension (Load unpacked)</summary>
            <ol class="muted" style="margin:8px 0 0 18px; padding:0; font-size:0.8rem; line-height:1.5;">
              <li>Open <span class="mono">chrome://extensions</span> in Chrome or Edge.</li>
              <li>Enable <strong>Developer mode</strong> in the top right.</li>
              <li>Click <strong>Load unpacked</strong> and select the <span class="mono">extension</span> folder above.</li>
              <li>Open any supported portfolio page and click <strong>Scan current page</strong> then <strong>Send to Studio</strong>.</li>
            </ol>
          </details>

          <details class="adv-box">
            <summary>Import Existing CSV</summary>
            <form id="pinImportCsvForm" class="stack" style="gap:8px; margin-top:10px;">
              <div class="field">
                <label for="pinCsvFileInput">Choose CSV File (optional)</label>
                <input id="pinCsvFileInput" type="file" accept=".csv,text/csv">
              </div>
              <div class="field">
                <label for="pinCsvTextInput">Or Paste CSV Content</label>
                <textarea id="pinCsvTextInput" class="mono" rows="3" placeholder="Title,Media URL,Pinterest board,Thumbnail,Description,Link,Publish date,Keywords"></textarea>
              </div>
              <div class="grid-2" style="gap:8px;">
                <div class="field">
                  <label for="pinCsvBatchName">Batch Name</label>
                  <input id="pinCsvBatchName" type="text" placeholder="Optional">
                </div>
                <div class="field">
                  <label for="pinCsvBoard">Board Override</label>
                  <input id="pinCsvBoard" type="text" placeholder="Optional">
                </div>
              </div>
              <button type="submit" class="btn btn-sm btn-primary" ${busyImportCsv ? "disabled" : ""}>
                ${busyImportCsv ? '<span class="spinner"></span> Importing...' : "Import CSV Batch"}
              </button>
            </form>
          </details>
        </section>

        <section class="card stack" style="gap: var(--sp-3);">
          <div class="card-head" style="margin-bottom:0;">
            <h3 class="card-title">Scan Batches (${batches.length})</h3>
          </div>
          ${renderBatchList()}
        </section>

        <section class="card stack" style="gap: var(--sp-2);">
          <div class="row-between">
            <div>
              <h3 class="card-title">Duplicate Guard</h3>
              <p class="page-sub">${historyCount} exported Pin+Board entries tracked</p>
            </div>
            <button type="button" class="btn btn-sm btn-danger" id="pinClearHistoryBtn" ${historyCount === 0 ? "disabled" : ""}>Clear</button>
          </div>
        </section>
      </aside>

      <div class="stack" id="pinWorkspace">
        ${renderWorkspace()}
      </div>
    </div>
  `;

  wireStaticEvents(extDir);
  wireWorkspaceEvents();
}

function renderBatchList() {
  if (!batches.length) {
    return `<div class="state-box">No scan batches yet. Click <strong>Send to Studio</strong> in the Chrome extension or import a CSV above.</div>`;
  }
  return `
    <div class="stack" style="gap: 8px; max-height: 360px; overflow-y: auto;">
      ${batches
        .map(
          (b) => `
        <div class="card" style="padding:10px 12px; border-color:${b.id === activeBatchId ? "var(--accent)" : "var(--border)"}; background:${b.id === activeBatchId ? "var(--accent-tint)" : "var(--surface-2)"};">
          <div class="row-between">
            <button type="button" data-pin-batch="${esc(b.id)}" style="background:none; border:0; color:var(--ink); font-weight:700; text-align:left; padding:0; flex:1;">
              ${esc(b.name)}
            </button>
            <button type="button" class="btn btn-sm btn-danger" data-pin-del="${esc(b.id)}" aria-label="Delete batch">Del</button>
          </div>
          <div class="row" style="margin-top:6px;">
            <span class="badge accent">${esc(b.source_label)}</span>
            <span class="badge teal">${b.selected_count}/${b.total_count} selected</span>
            ${b.board_name ? `<span class="badge">${esc(b.board_name)}</span>` : ""}
          </div>
          <div class="mono muted" style="font-size:0.72rem; margin-top:4px;">${esc(b.created_at || "")}</div>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

function computeExportStats(batch) {
  const items = batch.items || [];
  let selectedReady = 0;
  let selectedBlocked = 0;
  let selectedDup = 0;
  let exportable = 0;
  for (const it of items) {
    if (!it.selected) continue;
    if (it.media_status === "blocked" || !it.media_url) {
      selectedBlocked += 1;
      continue;
    }
    selectedReady += 1;
    if (it.is_duplicate) {
      selectedDup += 1;
      if (skipDuplicates) continue;
    }
    exportable += 1;
  }
  const limit = Math.max(1, Math.min(200, Number(chunkSize) || 200));
  const parts = exportable > 0 ? Math.ceil(exportable / limit) : 0;
  return { selectedReady, selectedBlocked, selectedDup, exportable, parts };
}

function renderWorkspace() {
  if (!activeBatch) {
    return `
      <section class="card stack">
        <h3 class="card-title">Pinterest Portfolio Distribution Workspace</h3>
        <div class="state-box">
          Select a scan batch from the left, send assets from the <strong>Microstock for Pinterest</strong> Chrome extension, or import an existing Pinterest CSV to start optimizing titles, keywords, and UTC drip schedules.
        </div>
      </section>
    `;
  }

  const b = activeBatch;
  const items = b.items || [];
  const stats = computeExportStats(b);
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const defaultPinsPerDay = Number((appCtx && appCtx.settings && appCtx.settings.pinterest_pins_per_day) || 5);
  const sortDisabled = !b.sortable_by_id;

  return `
    <section class="card stack" style="gap: var(--sp-3);">
      <div class="row-between">
        <div>
          <div class="row">
            <h3 class="card-title" style="font-size:1.05rem;">${esc(b.name)}</h3>
            <span class="badge accent">${esc(b.source_label)}</span>
            <span class="badge ${b.source_status === "stable" ? "ok" : b.source_status === "beta" ? "teal" : "warn"}">${esc(b.source_status)}</span>
          </div>
          ${b.page_url ? `<div class="muted mono" style="font-size:0.74rem; margin-top:4px; word-break:break-all;">${esc(b.page_url)}</div>` : ""}
        </div>
        <div class="row">
          <button type="button" class="btn btn-sm" data-pin-select="all">Select All</button>
          <button type="button" class="btn btn-sm" data-pin-select="ready">Ready Only</button>
          <button type="button" class="btn btn-sm" data-pin-select="non_duplicates">Skip Duplicates</button>
          <button type="button" class="btn btn-sm" data-pin-select="none">Clear</button>
        </div>
      </div>

      <div class="grid-3">
        <div class="field">
          <label for="pinBoardInput">Pinterest Board / Section (use "/" for section)</label>
          <div class="row" style="flex-wrap:nowrap;">
            <input id="pinBoardInput" type="text" value="${esc(b.board_name || "")}" placeholder="e.g. Illustration / Botanical">
            <button type="button" class="btn btn-sm" id="pinSaveBoardBtn">Apply</button>
          </div>
        </div>
        <div class="field">
          <label for="pinSortSelect">Sort Order (Preview &amp; CSV)</label>
          <select id="pinSortSelect" ${sortDisabled ? 'title="This source does not expose numeric File IDs"' : ""}>
            <option value="page" ${b.sort_mode === "page" ? "selected" : ""}>Page order</option>
            <option value="id-desc" ${b.sort_mode === "id-desc" ? "selected" : ""} ${sortDisabled ? "disabled" : ""}>File ID (newest first)</option>
            <option value="id-asc" ${b.sort_mode === "id-asc" ? "selected" : ""} ${sortDisabled ? "disabled" : ""}>File ID (oldest first)</option>
          </select>
        </div>
        <div class="field">
          <label>Batch Summary</label>
          <div class="row" style="min-height:40px;">
            <span class="badge ok">${b.ready_count} ready</span>
            <span class="badge ${b.blocked_count ? "bad" : ""}">${b.blocked_count} blocked</span>
            <span class="badge teal">${b.selected_count} selected</span>
          </div>
        </div>
      </div>

      <details class="adv-box" ${b.source === "adobe" && !(b.adobe_contributor_id && b.adobe_contributor_username) ? "open" : ""}>
        <summary>Adobe Stock Contributor Referral Links</summary>
        <div class="grid-3" style="margin-top:10px; align-items:end;">
          <div class="field">
            <label for="pinContribId">Contributor ID</label>
            <input id="pinContribId" type="text" class="mono" value="${esc(b.adobe_contributor_id || "")}" placeholder="e.g. 24681012">
          </div>
          <div class="field">
            <label for="pinContribUser">Contributor Username</label>
            <input id="pinContribUser" type="text" value="${esc(b.adobe_contributor_username || "")}" placeholder="e.g. design-studio">
          </div>
          <div>
            <button type="button" class="btn btn-sm btn-teal" id="pinApplyContribBtn">Apply to Adobe Links</button>
          </div>
        </div>
      </details>
    </section>

    <div class="grid-2">
      <section class="card stack" style="gap: var(--sp-3);">
        <div class="card-head" style="margin-bottom:0;">
          <div>
            <h3 class="card-title">Gemini Pinterest SEO Optimizer</h3>
            <p class="page-sub">Rewrite selected ready pins for high-intent Pinterest search</p>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="pinOptModel">Gemini Model</label>
            <select id="pinOptModel">${modelOptionsHtml(models, "", true)}</select>
          </div>
          <div class="field">
            <label for="pinOptAngle">Audience / SEO Angle (optional)</label>
            <input id="pinOptAngle" type="text" placeholder="e.g. branding designers, printable stationery">
          </div>
        </div>
        <div class="row-between">
          <label class="check-row"><input id="pinOptSuggestBoard" type="checkbox" ${!b.board_name ? "checked" : ""}> Suggest board if empty</label>
          <button type="button" class="btn btn-primary btn-sm" id="pinOptimizeBtn" ${busyOptimize || !stats.selectedReady ? "disabled" : ""}>
            ${busyOptimize ? '<span class="spinner"></span> Optimizing...' : `Optimize Selected (${stats.selectedReady})`}
          </button>
        </div>
      </section>

      <section class="card stack" style="gap: var(--sp-3);">
        <div class="card-head" style="margin-bottom:0;">
          <div>
            <h3 class="card-title">Auto Drip Scheduler (UTC)</h3>
            <p class="page-sub">Populate Publish date column evenly across days</p>
          </div>
        </div>
        <div class="grid-3">
          <div class="field">
            <label for="pinSchedDate">Start Date (UTC)</label>
            <input id="pinSchedDate" type="date" value="${esc(tomorrowUtcIso())}">
          </div>
          <div class="field">
            <label for="pinSchedPerDay">Pins / Day</label>
            <input id="pinSchedPerDay" type="number" min="1" max="50" value="${defaultPinsPerDay}">
          </div>
          <div class="field">
            <label for="pinSchedHour">Start Hour (UTC)</label>
            <input id="pinSchedHour" type="number" min="0" max="23" value="14">
          </div>
        </div>
        <div class="row-between">
          <button type="button" class="btn btn-sm" id="pinClearSchedBtn" ${busySchedule ? "disabled" : ""}>Clear Dates</button>
          <button type="button" class="btn btn-teal btn-sm" id="pinApplySchedBtn" ${busySchedule || !stats.selectedReady ? "disabled" : ""}>
            ${busySchedule ? '<span class="spinner"></span> Scheduling...' : "Apply Drip Schedule"}
          </button>
        </div>
      </section>
    </div>

    <section class="card stack" style="gap: var(--sp-3);">
      <div class="row-between">
        <div class="row">
          <label class="check-row"><input id="pinSkipDupChk" type="checkbox" ${skipDuplicates ? "checked" : ""}> Skip duplicates (${stats.selectedDup} flagged)</label>
          <div class="row" style="gap:6px;">
            <label for="pinChunkSize" class="muted" style="font-size:0.8rem;">Max rows / CSV:</label>
            <input id="pinChunkSize" type="number" min="1" max="200" value="${chunkSize}" style="width:84px; min-height:34px;">
          </div>
        </div>
        <div class="row">
          <span class="badge ${stats.exportable ? "ok" : "warn"}">${stats.exportable} rows -> ${stats.parts} CSV part(s)</span>
          <button type="button" class="btn btn-primary" id="pinExportBtn" ${busyExport || !stats.exportable ? "disabled" : ""}>
            ${busyExport ? '<span class="spinner"></span> Exporting...' : stats.parts > 1 ? "Download Pinterest ZIP" : "Download Pinterest CSV"}
          </button>
        </div>
      </div>

      <div class="stack" style="gap: var(--sp-2);">
        ${items.map((it) => renderItemCard(it)).join("")}
      </div>
    </section>
  `;
}

function renderItemCard(it) {
  const isBlocked = it.media_status === "blocked" || !it.media_url;
  const thumb = it.preview_url || it.image_url || "";
  const idTag = it.source_asset_id ? `#${it.source_asset_id}` : "No ID";
  const kwText = Array.isArray(it.keywords) ? it.keywords.join(", ") : "";

  return `
    <article class="pin-item-card${isBlocked ? " is-blocked" : ""}" data-pin-item="${esc(it.id)}">
      <div class="pin-item-top">
        <input type="checkbox" data-pin-item-chk="${esc(it.id)}" ${it.selected ? "checked" : ""} aria-label="Select asset ${esc(it.title)}" style="margin-top:4px;">
        ${
          thumb
            ? `<img class="pin-thumb" src="${esc(thumb)}" alt="" loading="lazy">`
            : `<div class="pin-thumb muted" style="display:grid; place-items:center; font-size:0.7rem;">No Image</div>`
        }
        <div class="stack" style="gap:6px; flex:1; min-width:0;">
          <div class="row-between">
            <div class="row">
              <span class="mono muted" style="font-size:0.78rem;">${esc(idTag)}</span>
              <span class="badge">${esc(it.asset_type || "Asset")}</span>
              <span class="badge ${isBlocked ? "bad" : "ok"}">${isBlocked ? "Blocked" : "Ready"}</span>
              ${it.is_duplicate ? `<span class="badge warn">Duplicate</span>` : ""}
              ${it.ai_optimized ? `<span class="badge teal">AI SEO</span>` : ""}
            </div>
            <div class="row">
              ${it.source_url ? `<a class="btn btn-sm" href="${esc(it.source_url)}" target="_blank" rel="noreferrer">Open Link</a>` : ""}
              <button type="button" class="btn btn-sm" data-pin-item-opt="${esc(it.id)}" ${isBlocked || busyOptimize ? "disabled" : ""}>AI Rewrite</button>
              <button type="button" class="btn btn-sm btn-primary" data-pin-item-save="${esc(it.id)}">Save</button>
            </div>
          </div>

          <div class="grid-2" style="gap:8px;">
            <div class="field">
              <label>Pin Title <span class="mono" data-pin-title-cnt="${esc(it.id)}">${(it.title || "").length}/100</span></label>
              <input type="text" maxlength="100" data-pin-title="${esc(it.id)}" value="${esc(it.title || "")}">
            </div>
            <div class="field">
              <label>Publish Date (UTC ISO)</label>
              <input type="text" class="mono" data-pin-pub="${esc(it.id)}" value="${esc(it.publish_date || "")}" placeholder="YYYY-MM-DDTHH:MM:SS">
            </div>
          </div>

          <div class="grid-2" style="gap:8px;">
            <div class="field">
              <label>Description <span class="mono" data-pin-desc-cnt="${esc(it.id)}">${(it.description || "").length}/500</span></label>
              <textarea rows="2" maxlength="500" data-pin-desc="${esc(it.id)}" style="min-height:54px;">${esc(it.description || "")}</textarea>
            </div>
            <div class="field">
              <label>Keywords (comma-separated)</label>
              <textarea rows="2" data-pin-kws="${esc(it.id)}" style="min-height:54px;">${esc(kwText)}</textarea>
            </div>
          </div>
        </div>
      </div>
    </article>
  `;
}

function wireStaticEvents(extDir) {
  rootEl.querySelector("#pinOpenExtBtn")?.addEventListener("click", () => openFolderInExplorer(extDir));
  rootEl.querySelector("#pinRefreshBtn")?.addEventListener("click", () => refreshPinterest());

  rootEl.querySelector("#pinClearHistoryBtn")?.addEventListener("click", async () => {
    try {
      await api("/api/pinterest/history", { method: "DELETE" });
      toast("Pinterest duplicate history cleared", "ok");
      await refreshPinterest();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  const csvFileInput = rootEl.querySelector("#pinCsvFileInput");
  if (csvFileInput) {
    csvFileInput.addEventListener("change", async () => {
      const file = csvFileInput.files && csvFileInput.files[0];
      if (!file) return;
      const text = await file.text();
      const ta = rootEl.querySelector("#pinCsvTextInput");
      if (ta) ta.value = text;
      const nameInput = rootEl.querySelector("#pinCsvBatchName");
      if (nameInput && !nameInput.value.trim()) nameInput.value = file.name.replace(/\.csv$/i, "");
    });
  }

  const csvForm = rootEl.querySelector("#pinImportCsvForm");
  if (csvForm) {
    csvForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const csvText = rootEl.querySelector("#pinCsvTextInput")?.value || "";
      if (!csvText.trim()) {
        toast("Choose or paste CSV content first", "error");
        return;
      }
      busyImportCsv = true;
      renderView();
      try {
        const res = await api("/api/pinterest/import-csv", {
          method: "POST",
          body: {
            csv_text: csvText,
            name: rootEl.querySelector("#pinCsvBatchName")?.value.trim() || "",
            board_name: rootEl.querySelector("#pinCsvBoard")?.value.trim() || "",
          },
        });
        toast(`Imported ${res.batch.total_count} row(s)`, "ok");
        await refreshPinterest(res.batch.id);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyImportCsv = false;
        renderView();
      }
    });
  }

  rootEl.querySelectorAll("[data-pin-batch]").forEach((btn) => {
    btn.addEventListener("click", () => selectBatch(btn.dataset.pinBatch));
  });

  rootEl.querySelectorAll("[data-pin-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.pinDel;
      try {
        await api(`/api/pinterest/batches/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (activeBatchId === id) {
          activeBatchId = "";
          activeBatch = null;
        }
        toast("Pinterest batch deleted", "ok");
        await refreshPinterest();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

function wireWorkspaceEvents() {
  if (!activeBatch) return;
  const bid = activeBatch.id;

  const saveBoard = async () => {
    const val = rootEl.querySelector("#pinBoardInput")?.value.trim() ?? "";
    try {
      const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}`, {
        method: "PUT",
        body: { board_name: val },
      });
      activeBatch = res.batch;
      const idx = batches.findIndex((x) => x.id === bid);
      if (idx >= 0) batches[idx] = res.batch;
      toast("Board updated", "ok");
      renderView();
    } catch (err) {
      toast(err.message, "error");
    }
  };
  rootEl.querySelector("#pinSaveBoardBtn")?.addEventListener("click", saveBoard);

  rootEl.querySelector("#pinSortSelect")?.addEventListener("change", async (e) => {
    try {
      const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}`, {
        method: "PUT",
        body: { sort_mode: e.target.value },
      });
      activeBatch = res.batch;
      renderView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  rootEl.querySelectorAll("[data-pin-select]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const boardVal = rootEl.querySelector("#pinBoardInput")?.value.trim() || activeBatch.board_name || "";
      try {
        const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/select`, {
          method: "POST",
          body: { action: btn.dataset.pinSelect, board_name: boardVal },
        });
        activeBatch = res.batch;
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  rootEl.querySelector("#pinApplyContribBtn")?.addEventListener("click", async () => {
    const cid = rootEl.querySelector("#pinContribId")?.value.trim() || "";
    const uname = rootEl.querySelector("#pinContribUser")?.value.trim() || "";
    try {
      const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/contributor-links`, {
        method: "POST",
        body: { adobe_contributor_id: cid, adobe_contributor_username: uname },
      });
      activeBatch = res.batch;
      toast("Adobe contributor links updated", "ok");
      renderView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  const runOptimize = async (itemIds = null) => {
    busyOptimize = true;
    const angle = rootEl.querySelector("#pinOptAngle")?.value.trim() || "";
    const model = rootEl.querySelector("#pinOptModel")?.value || null;
    const suggestBoard = Boolean(rootEl.querySelector("#pinOptSuggestBoard")?.checked);
    renderView();
    try {
      const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/optimize`, {
        method: "POST",
        body: { item_ids: itemIds, angle_hint: angle, suggest_board: suggestBoard, model },
      });
      activeBatch = res.batch;
      toast(`Optimized ${res.optimized_count} pin(s) with Gemini (${res.model || "AI"})`, "ok");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      busyOptimize = false;
      renderView();
    }
  };
  rootEl.querySelector("#pinOptimizeBtn")?.addEventListener("click", () => runOptimize(null));

  rootEl.querySelector("#pinApplySchedBtn")?.addEventListener("click", async () => {
    busySchedule = true;
    const startDate = rootEl.querySelector("#pinSchedDate")?.value || "";
    const ppd = Number(rootEl.querySelector("#pinSchedPerDay")?.value || 5);
    const startHour = Number(rootEl.querySelector("#pinSchedHour")?.value ?? 14);
    renderView();
    try {
      const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/schedule`, {
        method: "POST",
        body: {
          start_date: startDate,
          pins_per_day: ppd,
          start_hour_utc: startHour,
          skip_duplicates: skipDuplicates,
        },
      });
      activeBatch = res.batch;
      toast(`Assigned UTC publish dates to ${res.scheduled_count} item(s)`, "ok");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      busySchedule = false;
      renderView();
    }
  });

  rootEl.querySelector("#pinClearSchedBtn")?.addEventListener("click", async () => {
    busySchedule = true;
    renderView();
    try {
      const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/schedule`, {
        method: "POST",
        body: { clear: true },
      });
      activeBatch = res.batch;
      toast("Cleared scheduled publish dates", "ok");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      busySchedule = false;
      renderView();
    }
  });

  rootEl.querySelector("#pinSkipDupChk")?.addEventListener("change", (e) => {
    skipDuplicates = e.target.checked;
    renderView();
  });

  rootEl.querySelector("#pinChunkSize")?.addEventListener("change", (e) => {
    chunkSize = Math.max(1, Math.min(200, Number(e.target.value) || 200));
    renderView();
  });

  rootEl.querySelector("#pinExportBtn")?.addEventListener("click", async () => {
    const boardInput = rootEl.querySelector("#pinBoardInput")?.value.trim() ?? activeBatch.board_name ?? "";
    if (!boardInput) {
      toast("Enter a Pinterest Board / Section name before exporting", "error");
      rootEl.querySelector("#pinBoardInput")?.focus();
      return;
    }
    busyExport = true;
    renderView();
    try {
      if (boardInput !== activeBatch.board_name) {
        await api(`/api/pinterest/batches/${encodeURIComponent(bid)}`, {
          method: "PUT",
          body: { board_name: boardInput },
        });
      }
      const resp = await fetch(`/api/pinterest/batches/${encodeURIComponent(bid)}/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          board_name: boardInput,
          sort_mode: activeBatch.sort_mode,
          skip_duplicates: skipDuplicates,
          chunk_size: chunkSize,
          record_history: true,
        }),
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => null);
        throw new Error((errData && errData.error) || `Export failed (${resp.status})`);
      }
      const cd = resp.headers.get("content-disposition") || "";
      const match = cd.match(/filename="([^"]+)"/);
      const fname = match ? match[1] : "pinterest-export.csv";
      const blob = await resp.blob();
      downloadBlob(blob, fname, blob.type || "text/csv;charset=utf-8");
      toast(`Downloaded ${fname}`, "ok");
      await refreshPinterest(bid);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      busyExport = false;
      renderView();
    }
  });

  rootEl.querySelectorAll("[data-pin-item-chk]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      const itemId = chk.dataset.pinItemChk;
      try {
        const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/items/${encodeURIComponent(itemId)}`, {
          method: "PUT",
          body: { selected: chk.checked },
        });
        activeBatch = res.batch;
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  rootEl.querySelectorAll("[data-pin-title]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const cnt = rootEl.querySelector(`[data-pin-title-cnt="${CSS.escape(inp.dataset.pinTitle)}"]`);
      if (cnt) cnt.textContent = `${inp.value.length}/100`;
    });
  });

  rootEl.querySelectorAll("[data-pin-desc]").forEach((ta) => {
    ta.addEventListener("input", () => {
      const cnt = rootEl.querySelector(`[data-pin-desc-cnt="${CSS.escape(ta.dataset.pinDesc)}"]`);
      if (cnt) cnt.textContent = `${ta.value.length}/500`;
    });
  });

  rootEl.querySelectorAll("[data-pin-item-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const itemId = btn.dataset.pinItemSave;
      const escId = CSS.escape(itemId);
      const payload = {
        title: rootEl.querySelector(`[data-pin-title="${escId}"]`)?.value.trim() || "",
        publish_date: rootEl.querySelector(`[data-pin-pub="${escId}"]`)?.value.trim() || "",
        description: rootEl.querySelector(`[data-pin-desc="${escId}"]`)?.value.trim() || "",
        keywords: rootEl.querySelector(`[data-pin-kws="${escId}"]`)?.value || "",
      };
      try {
        const res = await api(`/api/pinterest/batches/${encodeURIComponent(bid)}/items/${encodeURIComponent(itemId)}`, {
          method: "PUT",
          body: payload,
        });
        activeBatch = res.batch;
        toast("Pin metadata saved", "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  rootEl.querySelectorAll("[data-pin-item-opt]").forEach((btn) => {
    btn.addEventListener("click", () => runOptimize([btn.dataset.pinItemOpt]));
  });
}
