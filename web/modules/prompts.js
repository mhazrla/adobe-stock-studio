/**
 * Prompt Studio: Video / Image / Vector modes, presets, reference style analyzer,
 * custom styles, persistent history, TXT & merged/chunked JSON export for Google Flow AI.
 */
import { api, apiForm, copyText, downloadBlob, esc, modelOptionsHtml, toast } from "./api.js";

let appCtx = null;
let rootEl = null;

let stylesList = [];
let historyList = [];
let activeMode = "video"; // video | image | vector
let genTab = "new"; // new | expand
let winTitle = "";
let winKeywords = "";
let winStrategy = "adjacent_series";
let winNotes = "";
let selectedStyleId = "";
let styleTemplate = "";
let themeText = "";
let extraContext = "";
let suffixText = "";
let countVal = 10;
let structuredMode = false;
let modelVal = "";
let linkedWorkflowId = null;

let currentBatch = null;
let exportFmt = "json_clean";
let mergeN = 10;
let exportPreview = null;
let activePartIdx = 0;

let analyzedSubjects = [];
let analyzedName = "";
let busyGen = false;
let busyMagic = false;
let busyAnalyze = false;
let errorMsg = "";

export function mountPrompts(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  initData();
}

export async function activatePrompts(prefill = {}) {
  if (prefill.type && ["video", "image", "vector"].includes(prefill.type)) {
    activeMode = prefill.type;
    applyDefaultSuffixForMode(activeMode, true);
  }
  if (prefill.theme) themeText = prefill.theme;
  if (prefill.extra_context !== undefined) extraContext = prefill.extra_context;
  if (prefill.workflowId !== undefined) linkedWorkflowId = prefill.workflowId;

  if (!stylesList.length) {
    await initData();
  } else {
    pickDefaultStyleForMode(false);
    renderView();
  }
}

async function initData() {
  try {
    const [sRes, hRes] = await Promise.all([api("/api/prompts/styles"), api("/api/prompts/history")]);
    stylesList = Array.isArray(sRes.styles) ? sRes.styles : [];
    historyList = Array.isArray(hRes.history) ? hRes.history : [];
    applyDefaultSuffixForMode(activeMode, false);
    pickDefaultStyleForMode(true);
    renderView();
  } catch (err) {
    if (rootEl) rootEl.innerHTML = `<div class="state-box error">Failed to load Prompt Studio: ${esc(err.message)}</div>`;
  }
}

function applyDefaultSuffixForMode(mode, force) {
  if (!force && suffixText) return;
  const settings = (appCtx && appCtx.settings) || {};
  suffixText = settings[`suffix_${mode}`] || "";
}

function stylesForMode(mode) {
  return stylesList.filter((s) => s.type === mode);
}

function pickDefaultStyleForMode(force) {
  const matching = stylesForMode(activeMode);
  if (!matching.length) {
    if (force) {
      selectedStyleId = "";
      styleTemplate = "";
    }
    return;
  }
  const currentOk = matching.some((s) => s.id === selectedStyleId);
  if (force || !currentOk) {
    selectedStyleId = matching[0].id;
    styleTemplate = matching[0].description || "";
  }
}

async function runExportPreview() {
  if (!currentBatch || !(currentBatch.items || []).length) {
    exportPreview = null;
    return;
  }
  try {
    exportPreview = await api("/api/prompts/export", {
      method: "POST",
      body: { items: currentBatch.items, format: exportFmt, merge_n: Number(mergeN || 0) },
    });
    activePartIdx = 0;
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderView() {
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const modeStyles = stylesForMode(activeMode);
  const selectedStyleObj = stylesList.find((s) => s.id === selectedStyleId);

  rootEl.innerHTML = `
    <div class="stack">
      ${
        linkedWorkflowId
          ? `<div class="card" style="border-color: var(--teal); background: var(--teal-tint);">
               <div class="row-between">
                 <div>
                   <span class="badge teal">Workflow Connected</span>
                   <span style="margin-left:8px; font-size:0.86rem;">Generated prompt batches will link to your active campaign so you can jump straight to Google Flow Media Intake.</span>
                 </div>
                 <div class="row">
                   <button type="button" class="btn btn-teal btn-sm" id="prReturnWfBtn">Go to Media Intake</button>
                   <button type="button" class="btn btn-sm" id="prDetachWfBtn">Detach</button>
                 </div>
               </div>
             </div>`
          : ""
      }

      <div class="split-aside">
        <aside class="card stack">
          <div class="row-between">
            <h3 class="card-title">Generator Controls</h3>
            <div class="seg" role="tablist" aria-label="Prompt asset mode">
              ${["video", "image", "vector"]
                .map(
                  (m) =>
                    `<button type="button" role="tab" aria-selected="${activeMode === m}" class="${activeMode === m ? "active" : ""}" data-pr-mode="${m}">${m[0].toUpperCase() + m.slice(1)}</button>`,
                )
                .join("")}
            </div>
          </div>

          <div class="seg" role="tablist" aria-label="Prompt generator mode" style="width:100%;">
            <button type="button" role="tab" aria-selected="${genTab === "new"}" class="${genTab === "new" ? "active" : ""}" data-pr-gentab="new" style="flex:1;">New Batch</button>
            <button type="button" role="tab" aria-selected="${genTab === "expand"}" class="${genTab === "expand" ? "active" : ""}" data-pr-gentab="expand" style="flex:1;">Expand Winner</button>
          </div>

          <form id="promptGenForm" class="stack" style="gap: var(--sp-3);">
            ${
              genTab === "new"
                ? `<div class="field">
                     <div class="row-between">
                       <label for="prTheme">Theme / Batch Subject</label>
                       <button type="button" class="btn btn-sm" id="prMagicBtn" ${busyMagic ? "disabled" : ""}>
                         ${busyMagic ? '<span class="spinner"></span> Thinking...' : "Magic Idea"}
                       </button>
                     </div>
                     <input id="prTheme" type="text" value="${esc(themeText)}" placeholder="e.g. cozy autumn coffee rituals, minimal fintech icons" required>
                   </div>`
                : `<div class="field">
                     <label for="prWinTitle">Winning Asset Title / Concept</label>
                     <input id="prWinTitle" type="text" value="${esc(winTitle)}" placeholder="e.g. Hanging paper wall calendar with colorful shapes" required>
                   </div>
                   <div class="field">
                     <label for="prWinKeywords">Winning Keywords (optional)</label>
                     <input id="prWinKeywords" type="text" value="${esc(winKeywords)}" placeholder="e.g. wall calendar, office planner, flat vector">
                   </div>
                   <div class="field">
                     <label for="prWinStrategy">Expansion Strategy</label>
                     <select id="prWinStrategy">
                       <option value="adjacent_series"${winStrategy === "adjacent_series" ? " selected" : ""}>Adjacent Series (Same Buyer, Different Subjects)</option>
                       <option value="use_case_angles"${winStrategy === "use_case_angles" ? " selected" : ""}>New Commercial Layouts &amp; Copy Space</option>
                       <option value="seasonal_spin"${winStrategy === "seasonal_spin" ? " selected" : ""}>Seasonal &amp; Campaign Spins (1-3 Months Ahead)</option>
                     </select>
                   </div>
                   <div class="field">
                     <label for="prWinFile">Winning Asset Preview (optional image/video)</label>
                     <input id="prWinFile" type="file" accept="image/*,video/*">
                   </div>`
            }

            <div class="grid-2">
              <div class="field">
                <label for="prCount">Prompt Count (1-100)</label>
                <input id="prCount" type="number" min="1" max="100" value="${esc(countVal)}">
              </div>
              <div class="field">
                <label for="prModel">Gemini Model</label>
                <select id="prModel">${modelOptionsHtml(models, modelVal, true)}</select>
              </div>
            </div>

            <div class="field">
              <div class="row-between">
                <label for="prStyleSelect">Style Preset (${modeStyles.length})</label>
                ${
                  selectedStyleObj && !selectedStyleObj.preset
                    ? `<button type="button" class="btn btn-sm btn-danger" id="prDelStyleBtn">Delete Custom</button>`
                    : ""
                }
              </div>
              <select id="prStyleSelect">
                <option value="">No preset (use template below)</option>
                ${modeStyles
                  .map(
                    (s) =>
                      `<option value="${esc(s.id)}"${s.id === selectedStyleId ? " selected" : ""}>${esc(s.name)}${s.preset ? "" : " [Custom]"}</option>`,
                  )
                  .join("")}
              </select>
            </div>

            <div class="field">
              <label for="prStyleTemplate">Style Template (use [SUBJECT] placeholder)</label>
              <textarea id="prStyleTemplate" style="min-height: 92px;">${esc(styleTemplate)}</textarea>
            </div>

            <details class="adv-box">
              <summary>Save Current Template as Custom Style</summary>
              <div class="row" style="margin-top:8px;">
                <input id="prCustomStyleName" type="text" placeholder="Custom style name" value="${esc(analyzedName)}" style="flex:1;">
                <button type="button" class="btn btn-sm" id="prSaveStyleBtn">Save Style</button>
              </div>
            </details>

            <details class="adv-box">
              <summary>Reference Image / Video Style Analyzer</summary>
              <div class="stack" style="margin-top:10px; gap:8px;">
                <input id="prRefFiles" type="file" accept="image/*,video/*" multiple>
                <label class="check-row"><input id="prRefWantSubjects" type="checkbox" checked> Extract reusable subjects from references</label>
                <button type="button" class="btn btn-sm btn-teal" id="prAnalyzeStyleBtn" ${busyAnalyze ? "disabled" : ""}>
                  ${busyAnalyze ? '<span class="spinner"></span> Analyzing...' : "Analyze Reference Style"}
                </button>
                ${
                  analyzedSubjects.length
                    ? `<div class="stack" style="gap:4px;">
                         <span class="muted" style="font-size:0.76rem;">Detected subjects (click to use as theme):</span>
                         <div class="row">${analyzedSubjects
                           .map((s) => `<button type="button" class="btn btn-sm" data-pr-pick-subj="${esc(s)}">${esc(s)}</button>`)
                           .join("")}</div>
                       </div>`
                    : ""
                }
              </div>
            </details>

            ${
              genTab === "new"
                ? `<div class="field">
                     <label for="prExtraContext">Extra Art Direction / Market Context (optional)</label>
                     <input id="prExtraContext" type="text" value="${esc(extraContext)}" placeholder="e.g. copy space on right, warm editorial palette">
                   </div>`
                : `<div class="field">
                     <label for="prWinNotes">Buyer Angle / Notes (optional)</label>
                     <input id="prWinNotes" type="text" value="${esc(winNotes)}" placeholder="e.g. focus on corporate office planners with clean copy space">
                   </div>`
            }

            <div class="field">
              <label for="prSuffix">Prompt Suffix</label>
              <input id="prSuffix" type="text" value="${esc(suffixText)}" placeholder="Appended to every prompt">
            </div>

            <label class="check-row">
              <input id="prStructured" type="checkbox" ${structuredMode ? "checked" : ""}>
              Structured Scene Breakdown (subject, action, camera, lighting, negative)
            </label>

            <button type="submit" class="btn btn-primary" id="prGenerateBtn" ${busyGen ? "disabled" : ""}>
              ${
                busyGen
                  ? '<span class="spinner"></span> Generating Prompts...'
                  : genTab === "expand"
                    ? `Expand Winner (${countVal} ${activeMode.toUpperCase()} Prompts)`
                    : `Generate ${countVal} ${activeMode.toUpperCase()} Prompts`
              }
            </button>
          </form>
        </aside>

        <div class="stack">
          ${errorMsg ? `<div class="state-box error">${esc(errorMsg)}</div>` : ""}

          <section class="card stack">
            <div class="card-head">
              <div>
                <h3 class="card-title">Generated Batch &amp; Google Flow Export</h3>
                <p class="page-sub">Export clean Plain Text or merged/chunked JSON batches of N prompts for batch generation in Google Flow AI.</p>
              </div>
              ${
                currentBatch
                  ? `<div class="row">
                       <span class="badge teal">${(currentBatch.items || []).length} prompts | ${esc(currentBatch.type)}</span>
                       ${
                         currentBatch.guard_stats
                           ? `<span class="badge ok" title="Filtered IP: ${Number(currentBatch.guard_stats.filtered_ip || 0)} | Filtered similar: ${Number(currentBatch.guard_stats.filtered_similar || 0)} | History checked: ${Number(currentBatch.guard_stats.history_checked || 0)}">IP &amp; Uniqueness Guard</span>`
                           : ""
                       }
                     </div>`
                  : ""
              }
            </div>
            ${
              currentBatch && Array.isArray(currentBatch.warnings) && currentBatch.warnings.length
                ? `<div class="state-box" style="margin-bottom:8px;">
                     <span class="badge warn">IP Check Warning</span>
                     <span style="margin-left:8px; font-size:0.82rem;">${esc(currentBatch.warnings.join(" | "))}</span>
                   </div>`
                : ""
            }

            ${
              busyGen
                ? `<div class="state-box"><span class="spinner"></span> Generating distinct stock concepts with Gemini...</div>`
                : currentBatch && (currentBatch.items || []).length
                  ? renderBatchWorkspace()
                  : `<div class="state-box">Configure a theme on the left and click Generate, or load a previous batch from History below.</div>`
            }
          </section>

          <section class="card stack">
            <div class="card-head">
              <h3 class="card-title">Prompt History (${historyList.length})</h3>
            </div>
            ${renderHistoryList()}
          </section>
        </div>
      </div>
    </div>
  `;

  wireEvents();
}

function renderBatchWorkspace() {
  const items = currentBatch.items || [];
  const files = (exportPreview && exportPreview.files) || [];
  const activeFile = files[activePartIdx] || files[0] || null;

  return `
    <div class="card" style="background: var(--surface-2); padding: var(--sp-3);">
      <div class="row-between" style="gap: var(--sp-3);">
        <div class="row">
          <div class="field" style="min-width:190px;">
            <label for="prExportFmt">Export Format</label>
            <select id="prExportFmt">
              <option value="txt"${exportFmt === "txt" ? " selected" : ""}>Plain Text (.txt, 1 per line)</option>
              <option value="json_clean"${exportFmt === "json_clean" ? " selected" : ""}>JSON Clean (id, type, theme, prompt)</option>
              <option value="json_minimal"${exportFmt === "json_minimal" ? " selected" : ""}>JSON Minimal ({"prompt"} objects)</option>
              <option value="json_strings"${exportFmt === "json_strings" ? " selected" : ""}>JSON Strings (array of strings)</option>
              <option value="json_scene"${exportFmt === "json_scene" ? " selected" : ""}>JSON Scene (structured fields)</option>
            </select>
          </div>
          <div class="field" style="width:150px;">
            <label for="prMergeN">Chunk Size N (0 = All)</label>
            <input id="prMergeN" type="number" min="0" max="100" value="${esc(mergeN)}">
          </div>
        </div>
        <div class="row">
          <button type="button" class="btn btn-sm" id="prRefreshExportBtn">Update Export</button>
          <button type="button" class="btn btn-primary btn-sm" id="prCopyExportBtn" ${activeFile ? "" : "disabled"}>Copy Active Part</button>
          <button type="button" class="btn btn-sm" id="prDownloadPartBtn" ${activeFile ? "" : "disabled"}>Download File</button>
          <button type="button" class="btn btn-teal btn-sm" id="prDownloadZipBtn">Download All Parts ZIP</button>
        </div>
      </div>

      ${
        files.length
          ? `<div class="stack" style="margin-top: var(--sp-3); gap: var(--sp-2);">
               <div class="row">
                 ${files
                   .map(
                     (f, idx) =>
                       `<button type="button" class="btn btn-sm ${idx === activePartIdx ? "btn-primary" : ""}" data-pr-part="${idx}">${esc(f.filename)} (${f.count})</button>`,
                   )
                   .join("")}
               </div>
               <pre class="code-box" id="prExportCode">${esc(activeFile ? activeFile.content : "")}</pre>
             </div>`
          : ""
      }
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th style="width:48px;">#</th>
            <th>Prompt (editable before export)</th>
            <th style="width:140px;">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${items
            .map(
              (item, idx) => `
            <tr>
              <td class="mono">${idx + 1}</td>
              <td>
                <textarea data-pr-edit="${idx}" style="min-height:60px; font-size:0.84rem;">${esc(item.prompt)}</textarea>
                ${
                  item.camera || item.lighting
                    ? `<div class="muted" style="font-size:0.74rem; margin-top:4px;">Camera: ${esc(item.camera || "-")} | Lighting: ${esc(item.lighting || "-")}</div>`
                    : ""
                }
              </td>
              <td>
                <div class="row">
                  <button type="button" class="btn btn-sm" data-pr-copy-one="${idx}">Copy</button>
                  <button type="button" class="btn btn-sm btn-danger" data-pr-remove-one="${idx}">Remove</button>
                </div>
              </td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderHistoryList() {
  if (!historyList.length) {
    return `<div class="state-box">No saved prompt batches yet.</div>`;
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Theme</th>
            <th>Type</th>
            <th>Style</th>
            <th>Count</th>
            <th>Created</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${historyList
            .map(
              (b, idx) => `
            <tr>
              <td>
                <strong>${esc(b.theme)}</strong>
                ${b.mode === "expand_winner" ? ` <span class="badge teal" style="margin-left:4px;">Expand</span>` : ""}
              </td>
              <td><span class="badge accent">${esc(b.type)}</span></td>
              <td>${esc(b.style || "-")}</td>
              <td class="mono">${b.count || (b.items || []).length}</td>
              <td class="mono muted" style="font-size:0.78rem;">${esc(b.created_at || "")}</td>
              <td>
                <div class="row">
                  <button type="button" class="btn btn-sm" data-pr-hist-load="${idx}">Load</button>
                  <button type="button" class="btn btn-sm btn-danger" data-pr-hist-del="${esc(b.id)}">Delete</button>
                </div>
              </td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function syncFormInputs() {
  const t = rootEl.querySelector("#prTheme");
  if (t) themeText = t.value;
  const wt = rootEl.querySelector("#prWinTitle");
  if (wt) winTitle = wt.value;
  const wk = rootEl.querySelector("#prWinKeywords");
  if (wk) winKeywords = wk.value;
  const ws = rootEl.querySelector("#prWinStrategy");
  if (ws) winStrategy = ws.value;
  const wn = rootEl.querySelector("#prWinNotes");
  if (wn) winNotes = wn.value;
  const c = rootEl.querySelector("#prCount");
  if (c) countVal = Number(c.value || 10);
  const m = rootEl.querySelector("#prModel");
  if (m) modelVal = m.value;
  const st = rootEl.querySelector("#prStyleTemplate");
  if (st) styleTemplate = st.value;
  const ec = rootEl.querySelector("#prExtraContext");
  if (ec) extraContext = ec.value;
  const sf = rootEl.querySelector("#prSuffix");
  if (sf) suffixText = sf.value;
  const str = rootEl.querySelector("#prStructured");
  if (str) structuredMode = str.checked;
}

function wireEvents() {
  rootEl.querySelectorAll("[data-pr-gentab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      syncFormInputs();
      genTab = btn.dataset.prGentab === "expand" ? "expand" : "new";
      renderView();
    });
  });

  rootEl.querySelectorAll("[data-pr-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      syncFormInputs();
      activeMode = btn.dataset.prMode;
      applyDefaultSuffixForMode(activeMode, true);
      pickDefaultStyleForMode(true);
      renderView();
    });
  });

  const styleSelect = rootEl.querySelector("#prStyleSelect");
  if (styleSelect) {
    styleSelect.addEventListener("change", () => {
      syncFormInputs();
      selectedStyleId = styleSelect.value;
      const found = stylesList.find((s) => s.id === selectedStyleId);
      if (found) styleTemplate = found.description || "";
      renderView();
    });
  }

  const magicBtn = rootEl.querySelector("#prMagicBtn");
  if (magicBtn) {
    magicBtn.addEventListener("click", async () => {
      syncFormInputs();
      busyMagic = true;
      renderView();
      try {
        const res = await api("/api/prompts/magic", { method: "POST", body: { type: activeMode, model: modelVal || null } });
        themeText = res.theme || themeText;
        toast("Generated fresh stock theme idea", "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyMagic = false;
        renderView();
      }
    });
  }

  const saveStyleBtn = rootEl.querySelector("#prSaveStyleBtn");
  if (saveStyleBtn) {
    saveStyleBtn.addEventListener("click", async () => {
      syncFormInputs();
      const nameInput = rootEl.querySelector("#prCustomStyleName");
      const name = (nameInput && nameInput.value.trim()) || "Custom Style";
      try {
        const res = await api("/api/prompts/styles", {
          method: "POST",
          body: { name, description: styleTemplate, type: activeMode },
        });
        stylesList = res.styles || stylesList;
        selectedStyleId = res.style ? res.style.id : selectedStyleId;
        analyzedName = "";
        toast(`Saved custom style "${name}"`, "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const delStyleBtn = rootEl.querySelector("#prDelStyleBtn");
  if (delStyleBtn && selectedStyleId) {
    delStyleBtn.addEventListener("click", async () => {
      try {
        const res = await api(`/api/prompts/styles/${encodeURIComponent(selectedStyleId)}`, { method: "DELETE" });
        stylesList = res.styles || stylesList;
        pickDefaultStyleForMode(true);
        toast("Custom style deleted", "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const analyzeBtn = rootEl.querySelector("#prAnalyzeStyleBtn");
  if (analyzeBtn) {
    analyzeBtn.addEventListener("click", async () => {
      syncFormInputs();
      const filesInput = rootEl.querySelector("#prRefFiles");
      const files = filesInput && filesInput.files ? Array.from(filesInput.files) : [];
      if (!files.length) {
        toast("Select 1 to 4 reference images or a short video clip first", "error");
        return;
      }
      const wantSubj = rootEl.querySelector("#prRefWantSubjects")?.checked ? "1" : "0";
      const fd = new FormData();
      files.slice(0, 4).forEach((f) => fd.append("files", f));
      fd.append("type", activeMode);
      fd.append("want_subjects", wantSubj);
      if (modelVal) fd.append("model", modelVal);

      busyAnalyze = true;
      renderView();
      try {
        const res = await apiForm("/api/prompts/analyze-style", fd);
        analyzedName = res.styleName || "Reference Style";
        styleTemplate = res.styleDescription || styleTemplate;
        analyzedSubjects = Array.isArray(res.subjects) ? res.subjects : [];
        selectedStyleId = "";
        toast(`Extracted style "${analyzedName}"`, "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyAnalyze = false;
        renderView();
      }
    });
  }

  rootEl.querySelectorAll("[data-pr-pick-subj]").forEach((btn) => {
    btn.addEventListener("click", () => {
      syncFormInputs();
      themeText = btn.dataset.prPickSubj;
      renderView();
    });
  });

  const form = rootEl.querySelector("#promptGenForm");
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      syncFormInputs();
      if (genTab === "expand") {
        if (!winTitle.trim()) {
          toast("Winning asset title or concept is required", "error");
          return;
        }
      } else if (!themeText.trim()) {
        toast("Theme is required", "error");
        return;
      }
      const winFileEl = rootEl.querySelector("#prWinFile");
      const winFile = winFileEl && winFileEl.files && winFileEl.files[0] ? winFileEl.files[0] : null;
      busyGen = true;
      errorMsg = "";
      renderView();
      try {
        let batch;
        if (genTab === "expand") {
          if (winFile) {
            const fd = new FormData();
            fd.append("file", winFile);
            fd.append("winning_title", winTitle.trim());
            fd.append("winning_keywords", winKeywords.trim());
            fd.append("winning_notes", winNotes.trim());
            fd.append("expansion_strategy", winStrategy);
            fd.append("count", String(countVal));
            fd.append("type", activeMode);
            fd.append("style_id", selectedStyleId);
            fd.append("style_template", styleTemplate);
            fd.append("suffix", suffixText);
            fd.append("structured", structuredMode ? "1" : "0");
            if (modelVal) fd.append("model", modelVal);
            batch = await apiForm("/api/prompts/expand-winner", fd);
          } else {
            batch = await api("/api/prompts/expand-winner", {
              method: "POST",
              body: {
                winning_title: winTitle.trim(),
                winning_keywords: winKeywords.trim(),
                winning_notes: winNotes.trim(),
                expansion_strategy: winStrategy,
                count: countVal,
                type: activeMode,
                style_id: selectedStyleId,
                style_template: styleTemplate,
                suffix: suffixText,
                structured: structuredMode,
                model: modelVal || null,
              },
            });
          }
        } else {
          batch = await api("/api/prompts/generate", {
            method: "POST",
            body: {
              theme: themeText.trim(),
              count: countVal,
              type: activeMode,
              style_id: selectedStyleId,
              style_template: styleTemplate,
              suffix: suffixText,
              structured: structuredMode,
              extra_context: extraContext,
              model: modelVal || null,
            },
          });
        }
        currentBatch = batch;
        if (structuredMode) exportFmt = "json_scene";
        await runExportPreview();
        const hRes = await api("/api/prompts/history");
        historyList = hRes.history || historyList;

        if (linkedWorkflowId) {
          try {
            const wfRes = await api(`/api/workflows/${encodeURIComponent(linkedWorkflowId)}`);
            const prevIds = (wfRes.workflow && wfRes.workflow.context && wfRes.workflow.context.prompt_batch_ids) || [];
            await api(`/api/workflows/${encodeURIComponent(linkedWorkflowId)}`, {
              method: "PUT",
              body: {
                current_stage: "intake",
                stages: { prompts: "done", intake: "active" },
                context: {
                  theme_hint: batch.theme,
                  prompt_batch_ids: [batch.id, ...prevIds.filter((x) => x !== batch.id)].slice(0, 10),
                },
              },
            });
          } catch {
            // Non-blocking workflow link update
          }
        }
        toast(
          genTab === "expand"
            ? `Expanded winning asset into ${batch.count} follow-up prompts`
            : `Generated ${batch.count} prompts`,
          "ok",
        );
      } catch (err) {
        errorMsg = err.message;
        toast(err.message, "error");
      } finally {
        busyGen = false;
        renderView();
      }
    });
  }

  const fmtEl = rootEl.querySelector("#prExportFmt");
  if (fmtEl) {
    fmtEl.addEventListener("change", async () => {
      exportFmt = fmtEl.value;
      await runExportPreview();
      renderView();
    });
  }
  const mergeEl = rootEl.querySelector("#prMergeN");
  if (mergeEl) {
    mergeEl.addEventListener("change", async () => {
      mergeN = Math.max(0, Number(mergeEl.value || 0));
      await runExportPreview();
      renderView();
    });
  }
  const refreshExpBtn = rootEl.querySelector("#prRefreshExportBtn");
  if (refreshExpBtn) {
    refreshExpBtn.addEventListener("click", async () => {
      if (mergeEl) mergeN = Math.max(0, Number(mergeEl.value || 0));
      await runExportPreview();
      renderView();
    });
  }

  rootEl.querySelectorAll("[data-pr-part]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activePartIdx = Number(btn.dataset.prPart || 0);
      renderView();
    });
  });

  const copyExpBtn = rootEl.querySelector("#prCopyExportBtn");
  if (copyExpBtn && exportPreview && exportPreview.files) {
    copyExpBtn.addEventListener("click", () => {
      const f = exportPreview.files[activePartIdx] || exportPreview.files[0];
      if (f) copyText(f.content, `Copied ${f.filename}`);
    });
  }

  const dlPartBtn = rootEl.querySelector("#prDownloadPartBtn");
  if (dlPartBtn && exportPreview && exportPreview.files) {
    dlPartBtn.addEventListener("click", () => {
      const f = exportPreview.files[activePartIdx] || exportPreview.files[0];
      if (f) {
        const mime = exportPreview.ext === "json" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8";
        downloadBlob(f.content, f.filename, mime);
      }
    });
  }

  const dlZipBtn = rootEl.querySelector("#prDownloadZipBtn");
  if (dlZipBtn && currentBatch) {
    dlZipBtn.addEventListener("click", async () => {
      try {
        const res = await fetch("/api/prompts/export-zip", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: currentBatch.items || [], format: exportFmt, merge_n: Number(mergeN || 10) }),
        });
        if (!res.ok) throw new Error("ZIP export failed");
        const blob = await res.blob();
        downloadBlob(blob, "flow_prompts_chunks.zip", "application/zip");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  rootEl.querySelectorAll("[data-pr-edit]").forEach((ta) => {
    ta.addEventListener("change", async () => {
      const idx = Number(ta.dataset.prEdit);
      if (currentBatch && currentBatch.items && currentBatch.items[idx]) {
        currentBatch.items[idx].prompt = ta.value.trim();
        await runExportPreview();
        const codeEl = rootEl.querySelector("#prExportCode");
        if (codeEl && exportPreview && exportPreview.files) {
          const f = exportPreview.files[activePartIdx] || exportPreview.files[0];
          if (f) codeEl.textContent = f.content;
        }
      }
    });
  });

  rootEl.querySelectorAll("[data-pr-copy-one]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.prCopyOne);
      const item = currentBatch && currentBatch.items && currentBatch.items[idx];
      if (item) copyText(item.prompt, `Copied prompt #${idx + 1}`);
    });
  });

  rootEl.querySelectorAll("[data-pr-remove-one]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.prRemoveOne);
      if (currentBatch && currentBatch.items) {
        currentBatch.items.splice(idx, 1);
        await runExportPreview();
        renderView();
      }
    });
  });

  rootEl.querySelectorAll("[data-pr-hist-load]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const b = historyList[Number(btn.dataset.prHistLoad)];
      if (b) {
        currentBatch = JSON.parse(JSON.stringify(b));
        await runExportPreview();
        renderView();
      }
    });
  });

  rootEl.querySelectorAll("[data-pr-hist-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prHistDel;
      try {
        await api(`/api/prompts/history/${encodeURIComponent(id)}`, { method: "DELETE" });
        historyList = historyList.filter((x) => x.id !== id);
        if (currentBatch && currentBatch.id === id) {
          currentBatch = null;
          exportPreview = null;
        }
        toast("Prompt batch deleted", "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const retWfBtn = rootEl.querySelector("#prReturnWfBtn");
  if (retWfBtn && appCtx) {
    retWfBtn.addEventListener("click", () => appCtx.navigate("workflow", { workflowId: linkedWorkflowId, focusStage: "intake" }));
  }
  const detWfBtn = rootEl.querySelector("#prDetachWfBtn");
  if (detWfBtn) {
    detWfBtn.addEventListener("click", () => {
      linkedWorkflowId = null;
      renderView();
    });
  }
}
