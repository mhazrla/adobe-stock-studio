/**
 * End-to-End Workflow Pipeline view:
 * Trend Research -> Prompt Batch -> Google Flow Media Intake Checkpoint -> Upscale / Trace2EPS -> Metadata & CSV
 * Supports starting from any stage and linking directly to standalone tabs.
 */
import {
  api,
  esc,
  formatBytes,
  modelOptionsHtml,
  openFolderInExplorer,
  statusBadgeClass,
  toast,
} from "./api.js";
import { getJobs, refreshJobs, subscribeJobs } from "./jobs.js";

const STAGE_META = [
  { id: "trends", num: "01", name: "Trend Research", desc: "Pick profitable Adobe Stock niches" },
  { id: "prompts", num: "02", name: "Prompt Batch", desc: "Generate TXT / JSON prompts for Google Flow" },
  { id: "intake", num: "03", name: "Google Flow Intake", desc: "Point to folder with generated media" },
  { id: "process", num: "04", name: "Media Processing", desc: "Upscale (4K/80MP) or Trace2EPS (16MP)" },
  { id: "metadata", num: "05", name: "Metadata & CSV", desc: "AI SEO, checkboxes & CSV export" },
  { id: "pinterest", num: "06", name: "Pinterest Promote", desc: "Scan live portfolio via Extension & export Pinterest CSV" },
];

let appCtx = null;
let rootEl = null;

let workflows = [];
let activeWfId = "";
let focusStage = "";
let scannedIntake = [];
let busyCreate = false;
let busyScan = false;
let busyContinue = false;

export function mountWorkflow(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  subscribeJobs(() => {
    if (rootEl && rootEl.classList.contains("active") && activeWfId) {
      refreshActiveWorkflowQuietly();
    }
  });
  loadWorkflows();
}

export async function activateWorkflow(opts = {}) {
  await loadWorkflows(opts.workflowId || activeWfId, opts.focusStage || "");
}

async function loadWorkflows(selectId = "", requestedFocus = "") {
  try {
    const res = await api("/api/workflows");
    workflows = Array.isArray(res.workflows) ? res.workflows : [];
    if (selectId && workflows.some((w) => w.id === selectId)) {
      activeWfId = selectId;
    } else if (!activeWfId || !workflows.some((w) => w.id === activeWfId)) {
      activeWfId = workflows[0] ? workflows[0].id : "";
    }
    const wf = currentWf();
    if (requestedFocus) {
      focusStage = requestedFocus;
    } else if (wf) {
      focusStage = wf.current_stage || "trends";
    }
    renderView();
  } catch (err) {
    if (rootEl) rootEl.innerHTML = `<div class="state-box error">Failed to load workflows: ${esc(err.message)}</div>`;
  }
}

let quietRefreshPending = false;
async function refreshActiveWorkflowQuietly() {
  if (quietRefreshPending || !activeWfId) return;
  const wf = currentWf();
  if (!wf) return;
  const stages = wf.stages || {};
  const isMoving = stages.process === "running" || stages.metadata === "running";
  const linkedJobId = (wf.context && (wf.context.meta_job_id || wf.context.process_job_id)) || "";
  if (!isMoving && !linkedJobId) return;

  quietRefreshPending = true;
  try {
    const res = await api(`/api/workflows/${encodeURIComponent(activeWfId)}`);
    if (res.workflow) {
      const idx = workflows.findIndex((w) => w.id === activeWfId);
      if (idx >= 0) workflows[idx] = res.workflow;
      renderWorkspaceOnly();
    }
  } catch {
    // Ignore transient poll errors
  } finally {
    quietRefreshPending = false;
  }
}

function currentWf() {
  return workflows.find((w) => w.id === activeWfId) || null;
}

function renderView() {
  rootEl.innerHTML = `
    <div class="split-aside">
      <aside class="stack">
        <section class="card stack">
          <div class="card-head">
            <h3 class="card-title">New Campaign Pipeline</h3>
          </div>
          <form id="wfCreateForm" class="stack" style="gap: var(--sp-3);">
            <div class="field">
              <label for="wfName">Campaign Name (optional)</label>
              <input id="wfName" type="text" placeholder="e.g. Autumn Sustainable Packaging">
            </div>
            <div class="grid-2">
              <div class="field">
                <label for="wfAssetType">Asset Type</label>
                <select id="wfAssetType">
                  <option value="video">Video (Flow -> Upscale)</option>
                  <option value="image">Image (Flow -> Upscale)</option>
                  <option value="vector">Vector (Flow -> Trace2EPS)</option>
                </select>
              </div>
              <div class="field">
                <label for="wfStartStage">Start From Stage</label>
                <select id="wfStartStage">
                  <option value="trends">01. Trend Research</option>
                  <option value="prompts">02. Prompt Studio</option>
                  <option value="intake">03. Google Flow Media Intake</option>
                  <option value="process">04. Media Processing</option>
                  <option value="metadata">05. Metadata &amp; CSV</option>
                  <option value="pinterest">06. Pinterest Promote</option>
                </select>
              </div>
            </div>
            <div class="field">
              <label for="wfInitTheme">Initial Theme Hint (optional)</label>
              <input id="wfInitTheme" type="text" placeholder="Optional starting theme or SEO hint">
            </div>
            <div class="field">
              <label for="wfInitFolder">Existing Media Folder (optional)</label>
              <input id="wfInitFolder" type="text" class="mono" placeholder="D:\\Media\\flow_batch_01">
            </div>
            <button type="submit" class="btn btn-primary" ${busyCreate ? "disabled" : ""}>
              ${busyCreate ? '<span class="spinner"></span> Creating...' : "Create Campaign"}
            </button>
          </form>
        </section>

        <section class="card stack">
          <div class="card-head">
            <h3 class="card-title">Saved Campaigns (${workflows.length})</h3>
          </div>
          ${renderCampaignList()}
        </section>
      </aside>

      <div class="stack" id="wfWorkspace">
        ${renderWorkspaceInner()}
      </div>
    </div>
  `;

  wireEvents();
}

function renderCampaignList() {
  if (!workflows.length) {
    return `<div class="state-box">No campaigns yet. Create one above to coordinate an end-to-end batch, or use any standalone tab in the left navigation.</div>`;
  }
  return `
    <div class="stack" style="gap: 8px;">
      ${workflows
        .map(
          (w) => `
        <div class="card" style="padding:10px 12px; border-color:${w.id === activeWfId ? "var(--accent)" : "var(--border)"}; background:${w.id === activeWfId ? "var(--accent-tint)" : "var(--surface-2)"};">
          <div class="row-between">
            <button type="button" data-wf-select="${esc(w.id)}" style="background:none; border:0; color:var(--ink); font-weight:700; text-align:left; padding:0; flex:1;">
              ${esc(w.name)}
            </button>
            <button type="button" class="btn btn-sm btn-danger" data-wf-del="${esc(w.id)}" aria-label="Delete campaign">Del</button>
          </div>
          <div class="row" style="margin-top:6px;">
            <span class="badge accent">${esc(w.asset_type)}</span>
            <span class="badge teal">Stage: ${esc(w.current_stage)}</span>
            <span class="mono muted" style="font-size:0.72rem;">${esc(w.created_at || "")}</span>
          </div>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

function renderWorkspaceInner() {
  const wf = currentWf();
  if (!wf) {
    return `
      <section class="card stack">
        <h3 class="card-title">Unified Adobe Stock Production Pipeline</h3>
        <p class="muted" style="margin:0;">Create a campaign on the left to move smoothly from Trend Research to Prompt Batch export, through the Google Flow AI manual generation checkpoint, into automated Upscale / Trace2EPS and Metadata CSV generation. You can start at any stage or jump directly to any standalone tab.</p>
        <div class="stepper">
          ${STAGE_META.map(
            (st) => `
            <div class="step-node" data-state="pending">
              <div class="step-num">${st.num}</div>
              <div class="step-name">${st.name}</div>
              <div class="muted" style="font-size:0.75rem;">${st.desc}</div>
            </div>
          `,
          ).join("")}
        </div>
      </section>
    `;
  }

  const stages = wf.stages || {};
  const ctx = wf.context || {};
  const stageToShow = focusStage || wf.current_stage || "trends";

  return `
    <section class="card stack">
      <div class="row-between">
        <div>
          <div class="row">
            <h3 class="card-title" style="font-size:1.08rem;">${esc(wf.name)}</h3>
            <span class="badge accent">${esc(wf.asset_type.toUpperCase())}</span>
            <span class="badge">Started at: ${esc(wf.start_stage)}</span>
          </div>
          <div class="muted" style="font-size:0.8rem; margin-top:4px;">
            Theme hint: <strong style="color:var(--ink);">${esc(ctx.theme_hint || "Not set yet")}</strong>
          </div>
        </div>
        <div class="row">
          ${ctx.output_folder ? `<button type="button" class="btn btn-sm" id="wfOpenOutFolderBtn">Open Output Folder</button>` : ""}
          ${(ctx.meta_job_id || ctx.process_job_id) ? `<button type="button" class="btn btn-teal btn-sm" id="wfOpenMetaQuickBtn">Open Metadata Reviewer</button>` : ""}
        </div>
      </div>

      <div class="stepper" role="tablist" aria-label="Campaign stages">
        ${STAGE_META.map((st) => {
          const state = stages[st.id] || "pending";
          const isFocused = st.id === stageToShow;
          return `
            <button type="button" role="tab" aria-selected="${isFocused}" class="step-node" data-state="${esc(state)}" data-wf-stage-btn="${st.id}" style="text-align:left; font-family:inherit; color:var(--ink); ${isFocused ? "box-shadow: 0 0 0 2px var(--ring);" : ""}">
              <div class="row-between">
                <span class="step-num">${st.num}</span>
                <span class="badge ${statusBadgeClass(state)}" style="font-size:0.68rem;">${esc(state)}</span>
              </div>
              <div class="step-name">${st.name}</div>
              <div class="muted" style="font-size:0.74rem;">${st.desc}</div>
            </button>
          `;
        }).join("")}
      </div>
    </section>

    <section class="card stack">
      ${renderStageBody(wf, stageToShow)}
    </section>
  `;
}

function renderStageBody(wf, stageId) {
  const ctx = wf.context || {};
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const allJobs = getJobs();
  const linkedJobId = ctx.meta_job_id || ctx.process_job_id || "";
  const linkedJob = linkedJobId ? allJobs.find((j) => j.id === linkedJobId) : null;

  if (stageId === "trends") {
    const picked = ctx.selected_trends || [];
    return `
      <div class="row-between">
        <div>
          <h3 class="card-title">Stage 01: Adobe Stock Trend Research</h3>
          <p class="page-sub">Discover seasonal or evergreen niches, or enter your chosen theme directly to advance.</p>
        </div>
        <button type="button" class="btn btn-primary" id="wfGoTrendsBtn">Open Trend Research</button>
      </div>
      ${
        picked.length
          ? `<div class="card" style="background:var(--surface-2); padding:var(--sp-3);">
               <div class="muted" style="font-size:0.76rem; margin-bottom:4px;">Selected Trend</div>
               <strong>${esc(picked[0].niche_title || picked[0].theme_keyword)}</strong>
               <div class="muted" style="font-size:0.82rem; margin-top:4px;">${esc(picked[0].visual_angle || "")}</div>
             </div>`
          : ""
      }
      <div class="row" style="align-items:flex-end;">
        <div class="field" style="flex:1;">
          <label for="wfQuickTheme">Or Set Theme Manually &amp; Advance to Prompt Studio</label>
          <input id="wfQuickTheme" type="text" value="${esc(ctx.theme_hint || "")}" placeholder="e.g. minimalist solar home vector icons">
        </div>
        <button type="button" class="btn btn-teal" id="wfSaveThemeAdvanceBtn">Save &amp; Go to Prompts</button>
      </div>
    `;
  }

  if (stageId === "prompts") {
    const batchIds = ctx.prompt_batch_ids || [];
    return `
      <div class="row-between">
        <div>
          <h3 class="card-title">Stage 02: Prompt Studio Batch for Google Flow AI</h3>
          <p class="page-sub">Generate plain text or chunked JSON prompts (N per file) and paste/import them into Google Flow AI.</p>
        </div>
        <div class="row">
          <button type="button" class="btn btn-primary" id="wfGoPromptsBtn">Open Prompt Studio</button>
          <button type="button" class="btn btn-teal" id="wfAdvanceToIntakeBtn">Prompts Ready -> Go to Media Intake</button>
        </div>
      </div>
      <div class="row">
        <span class="badge">Theme: ${esc(ctx.theme_hint || "Not set")}</span>
        <span class="badge teal">Linked Prompt Batches: ${batchIds.length}</span>
      </div>
    `;
  }

  if (stageId === "intake" || stageId === "process") {
    const isVector = wf.asset_type === "vector";
    return `
      <div class="row-between">
        <div>
          <h3 class="card-title">${stageId === "intake" ? "Stage 03: Google Flow AI Media Intake Checkpoint" : "Stage 04: Media Processing & Metadata Automation"}</h3>
          <p class="page-sub">After generating and downloading your ${esc(wf.asset_type)} assets from Google Flow AI into a local folder, point this checkpoint at that folder to run ${isVector ? "Trace2EPS (16 MP)" : "Upscaler (Adobe Stock caps)"} + Metadata automatically.</p>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="wfIntakeFolder">Google Flow Download / Intake Folder Path</label>
          <input id="wfIntakeFolder" type="text" class="mono" value="${esc(ctx.intake_folder || "")}" placeholder="D:\\Media\\google_flow_downloads">
        </div>
        <div class="field">
          <label for="wfOutputFolder">Output Folder Path (optional)</label>
          <input id="wfOutputFolder" type="text" class="mono" value="${esc(ctx.output_folder || "")}" placeholder="${isVector ? "Defaults to intake\\eps_output" : "Defaults to intake\\upscaled"}">
        </div>
      </div>

      <div class="row">
        <button type="button" class="btn btn-sm" id="wfScanIntakeBtn" ${busyScan ? "disabled" : ""}>
          ${busyScan ? '<span class="spinner"></span> Scanning...' : "Scan Intake Folder"}
        </button>
        ${scannedIntake.length ? `<span class="badge ok">${scannedIntake.length} supported file(s) ready</span>` : ""}
      </div>

      ${
        scannedIntake.length
          ? `<div class="table-wrap" style="max-height:180px; overflow-y:auto;">
               <table>
                 <thead><tr><th>Filename</th><th>Kind</th><th>Dimensions</th><th>Size</th></tr></thead>
                 <tbody>
                   ${scannedIntake
                     .slice(0, 25)
                     .map(
                       (s) => `
                     <tr>
                       <td class="mono">${esc(s.name)}</td>
                       <td><span class="badge">${esc(s.kind)}</span></td>
                       <td class="mono">${s.width ? `${s.width}x${s.height}` : "-"}</td>
                       <td class="mono muted">${formatBytes(s.size_bytes)}</td>
                     </tr>
                   `,
                     )
                     .join("")}
                 </tbody>
               </table>
             </div>`
          : ""
      }

      <label class="check-row">
        <input id="wfSkipProcess" type="checkbox" ${ctx.skip_process ? "checked" : ""}>
        Skip ${isVector ? "Trace2EPS" : "Upscaling"} and go straight to Metadata &amp; Checklist CSV
      </label>

      <div class="grid-2" id="wfProcessOptsBox">
        ${
          isVector
            ? `<div class="field">
                 <label for="wfVecPreset">Trace2EPS Preset</label>
                 <select id="wfVecPreset">
                   <option value="adobe_flat">Adobe Stock Flat Vector (16 MP)</option>
                   <option value="detailed">Detailed Illustration Vector</option>
                   <option value="line_art">Minimal Line Art</option>
                 </select>
               </div>
               <div class="field">
                 <label for="wfVecMp">Artboard Megapixels</label>
                 <input id="wfVecMp" type="number" min="4" max="45" value="16">
               </div>`
            : `<div class="field">
                 <label for="wfUpScale">Upscale Factor</label>
                 <select id="wfUpScale">
                   <option value="2">2x (Recommended)</option>
                   <option value="1.5">1.5x</option>
                   <option value="3">3x</option>
                   <option value="4">4x</option>
                 </select>
               </div>
               <div class="field">
                 <label for="wfUpTarget">Or Exact Resolution</label>
                 <select id="wfUpTarget">
                   <option value="">Use Scale Factor</option>
                   <option value="hd">Full HD (1920x1080)</option>
                   <option value="2k">2K QHD (2560x1440)</option>
                   <option value="4k">4K UHD (3840x2160)</option>
                 </select>
               </div>`
        }
      </div>

      <div class="grid-3">
        <div class="field">
          <label for="wfMetaHint">Metadata SEO Hint</label>
          <input id="wfMetaHint" type="text" value="${esc(ctx.theme_hint || "")}" placeholder="Theme or niche context">
        </div>
        <div class="field">
          <label for="wfMetaModel">Metadata Gemini Model</label>
          <select id="wfMetaModel">${modelOptionsHtml(models, "", true)}</select>
        </div>
        <div class="row" style="align-items:flex-end;">
          <label class="check-row"><input id="wfAutoMeta" type="checkbox" checked> Auto-run Metadata</label>
        </div>
      </div>

      <div class="row-between">
        <span class="muted" style="font-size:0.8rem;">Runs safely in the background. You can monitor progress in the bottom Job Bar.</span>
        <button type="button" class="btn btn-primary" id="wfContinueBtn" ${busyContinue ? "disabled" : ""}>
          ${busyContinue ? '<span class="spinner"></span> Launching Pipeline...' : "Run Processing + Metadata Pipeline"}
        </button>
      </div>
    `;
  }

  if (stageId === "pinterest") {
    const done = (wf.stages && wf.stages.pinterest) === "done";
    return `
      <div class="row-between">
        <div>
          <h3 class="card-title">Stage 06: Promote Published Assets to Pinterest</h3>
          <p class="page-sub">Once your approved assets are live on Adobe Stock (or any of the 8 supported microstock platforms), open your portfolio in Chrome, click Scan &amp; Send to Studio in the extension, then run Gemini SEO + Auto Drip Schedule in the Pinterest tab.</p>
        </div>
        <div class="row">
          <button type="button" class="btn btn-primary" id="wfOpenPinterestBtn">Open Pinterest Workspace</button>
          <button type="button" class="btn ${done ? "btn-sm" : "btn-teal"}" id="wfTogglePinDoneBtn">
            ${done ? "Reopen Stage 06" : "Mark Stage 06 Done"}
          </button>
        </div>
      </div>
      <div class="stack" style="gap:8px; padding:12px; background:var(--surface-2); border-radius:var(--r-md); border:1px solid var(--border);">
        <div class="muted" style="font-size:0.84rem;">
          1. Load the companion Chrome extension from the <span class="mono">extension/</span> folder inside Studio.<br>
          2. Open your live portfolio page (Adobe Stock, Dreamstime, Shutterstock, 123RF, Depositphotos, Canva, Freepik, or Vecteezy).<br>
          3. Click <strong>Scan current page</strong> and then <strong>Send to Studio</strong> to optimize pins and schedule 200-row Pinterest Business CSV uploads.
        </div>
      </div>
    `;
  }

  // Stage 05: Metadata & Deliverables
  return `
    <div class="row-between">
      <div>
        <h3 class="card-title">Stage 05: Deliverables &amp; Metadata Review</h3>
        <p class="page-sub">Inspect AI-generated SEO titles, keywords, Adobe Stock checkbox decisions, and download submission CSVs.</p>
      </div>
      <div class="row">
        ${
          linkedJobId
            ? `<button type="button" class="btn btn-primary" id="wfOpenMetaFullBtn">Open Interactive Metadata Editor</button>`
            : `<button type="button" class="btn btn-teal" id="wfJumpIntakeBtn">Go Back to Intake Checkpoint</button>`
        }
      </div>
    </div>

    ${
      linkedJob
        ? `<div class="stack" style="gap:10px; padding:12px; background:var(--surface-2); border-radius:var(--r-md); border:1px solid var(--border);">
             <div class="row-between">
               <div class="row">
                 <strong>${esc(linkedJob.title)}</strong>
                 <span class="badge ${statusBadgeClass(linkedJob.status)}">${esc(linkedJob.status)}</span>
                 ${linkedJob.meta_status ? `<span class="badge ${statusBadgeClass(linkedJob.meta_status)}">Meta: ${esc(linkedJob.meta_status)}</span>` : ""}
               </div>
               <span class="mono muted" style="font-size:0.78rem;">${linkedJob.succeeded_count || 0} ok / ${linkedJob.failed_count || 0} fail</span>
             </div>
             <div class="muted" style="font-size:0.82rem;">${esc(linkedJob.stage || "")}</div>
             <div class="mono muted" style="font-size:0.76rem;">Output: ${esc(linkedJob.output_dir || "")}</div>
             <div class="row">
               <button type="button" class="btn btn-sm" id="wfJobOpenFolderBtn">Open Output Folder</button>
               ${linkedJob.metadata_csv ? `<a class="btn btn-primary btn-sm" href="/api/jobs/${encodeURIComponent(linkedJob.id)}/metadata.csv">Download metadata.csv</a>` : ""}
               ${linkedJob.checklist_csv ? `<a class="btn btn-teal btn-sm" href="/api/jobs/${encodeURIComponent(linkedJob.id)}/checklist.csv">Download upload-checklist.csv</a>` : ""}
               <a class="btn btn-sm" href="/api/jobs/${encodeURIComponent(linkedJob.id)}/zip">Download Batch ZIP</a>
             </div>
           </div>`
        : `<div class="state-box">No processing or metadata job has been launched for this campaign yet. Complete Stage 03 (Media Intake) or open the standalone Metadata tab.</div>`
    }
  `;
}

function renderWorkspaceOnly() {
  const el = rootEl && rootEl.querySelector("#wfWorkspace");
  if (!el) return;
  el.innerHTML = renderWorkspaceInner();
  wireWorkspaceEvents();
}

function wireEvents() {
  const createForm = rootEl.querySelector("#wfCreateForm");
  if (createForm) {
    createForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      busyCreate = true;
      const body = {
        name: rootEl.querySelector("#wfName").value.trim(),
        asset_type: rootEl.querySelector("#wfAssetType").value,
        start_stage: rootEl.querySelector("#wfStartStage").value,
        initial_data: {
          theme_hint: rootEl.querySelector("#wfInitTheme").value.trim(),
          intake_folder: rootEl.querySelector("#wfInitFolder").value.trim(),
        },
      };
      renderView();
      try {
        const res = await api("/api/workflows", { method: "POST", body });
        scannedIntake = [];
        toast(`Created campaign "${res.workflow.name}"`, "ok");
        await loadWorkflows(res.workflow.id, res.workflow.start_stage);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyCreate = false;
        renderView();
      }
    });
  }

  rootEl.querySelectorAll("[data-wf-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeWfId = btn.dataset.wfSelect;
      scannedIntake = [];
      const wf = currentWf();
      focusStage = wf ? wf.current_stage : "trends";
      renderView();
    });
  });

  rootEl.querySelectorAll("[data-wf-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.wfDel;
      try {
        await api(`/api/workflows/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (activeWfId === id) activeWfId = "";
        toast("Campaign deleted", "ok");
        await loadWorkflows();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  wireWorkspaceEvents();
}

function wireWorkspaceEvents() {
  const wf = currentWf();
  if (!wf) return;

  rootEl.querySelectorAll("[data-wf-stage-btn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      focusStage = btn.dataset.wfStageBtn;
      renderWorkspaceOnly();
    });
  });

  const openOutBtn = rootEl.querySelector("#wfOpenOutFolderBtn");
  if (openOutBtn && wf.context && wf.context.output_folder) {
    openOutBtn.addEventListener("click", () => openFolderInExplorer(wf.context.output_folder));
  }

  const quickMetaBtn = rootEl.querySelector("#wfOpenMetaQuickBtn");
  if (quickMetaBtn && appCtx) {
    quickMetaBtn.addEventListener("click", () => {
      const jid = (wf.context && (wf.context.meta_job_id || wf.context.process_job_id)) || "";
      appCtx.openMetadataForJob(jid);
    });
  }

  const goTrendsBtn = rootEl.querySelector("#wfGoTrendsBtn");
  if (goTrendsBtn && appCtx) {
    goTrendsBtn.addEventListener("click", () => appCtx.navigate("trends", { workflow: wf }));
  }

  const saveThemeBtn = rootEl.querySelector("#wfSaveThemeAdvanceBtn");
  if (saveThemeBtn) {
    saveThemeBtn.addEventListener("click", async () => {
      const theme = rootEl.querySelector("#wfQuickTheme")?.value.trim() || "";
      try {
        const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}`, {
          method: "PUT",
          body: {
            current_stage: "prompts",
            stages: { trends: "done", prompts: "active" },
            context: { theme_hint: theme },
          },
        });
        const idx = workflows.findIndex((w) => w.id === wf.id);
        if (idx >= 0) workflows[idx] = res.workflow;
        focusStage = "prompts";
        toast("Theme saved, advancing to Prompt Studio", "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const goPromptsBtn = rootEl.querySelector("#wfGoPromptsBtn");
  if (goPromptsBtn && appCtx) {
    goPromptsBtn.addEventListener("click", () =>
      appCtx.sendTrendToPrompts({
        theme: (wf.context && wf.context.theme_hint) || "",
        type: wf.asset_type,
        workflowId: wf.id,
      }),
    );
  }

  const advIntakeBtn = rootEl.querySelector("#wfAdvanceToIntakeBtn");
  if (advIntakeBtn) {
    advIntakeBtn.addEventListener("click", async () => {
      try {
        const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}`, {
          method: "PUT",
          body: {
            current_stage: "intake",
            stages: { prompts: "done", intake: "active" },
          },
        });
        const idx = workflows.findIndex((w) => w.id === wf.id);
        if (idx >= 0) workflows[idx] = res.workflow;
        focusStage = "intake";
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const scanBtn = rootEl.querySelector("#wfScanIntakeBtn");
  if (scanBtn) {
    scanBtn.addEventListener("click", async () => {
      const folder = rootEl.querySelector("#wfIntakeFolder")?.value.trim() || "";
      if (!folder) {
        toast("Enter your Google Flow download folder path first", "error");
        return;
      }
      busyScan = true;
      renderWorkspaceOnly();
      try {
        const kinds = wf.asset_type === "vector" ? ["image", "vector"] : ["image", "video", "vector"];
        const res = await api("/api/fs/scan", { method: "POST", body: { path: folder, kinds } });
        scannedIntake = res.items || [];
        await api(`/api/workflows/${encodeURIComponent(wf.id)}`, {
          method: "PUT",
          body: { context: { intake_folder: res.path || folder } },
        });
        const idx = workflows.findIndex((w) => w.id === wf.id);
        if (idx >= 0) workflows[idx].context.intake_folder = res.path || folder;
        toast(`Scanned ${scannedIntake.length} supported file(s)`, "ok");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyScan = false;
        renderWorkspaceOnly();
      }
    });
  }

  const contBtn = rootEl.querySelector("#wfContinueBtn");
  if (contBtn) {
    contBtn.addEventListener("click", async () => {
      const intakeFolder = rootEl.querySelector("#wfIntakeFolder")?.value.trim() || "";
      const outputFolder = rootEl.querySelector("#wfOutputFolder")?.value.trim() || "";
      const skipProcess = Boolean(rootEl.querySelector("#wfSkipProcess")?.checked);
      const hint = rootEl.querySelector("#wfMetaHint")?.value.trim() || "";
      const model = rootEl.querySelector("#wfMetaModel")?.value || null;
      const autoMeta = Boolean(rootEl.querySelector("#wfAutoMeta")?.checked);

      let processOpts = {};
      if (wf.asset_type === "vector") {
        processOpts = {
          preset_id: rootEl.querySelector("#wfVecPreset")?.value || "adobe_flat",
          artboard_mp: Number(rootEl.querySelector("#wfVecMp")?.value || 16),
        };
      } else {
        const targetRes = rootEl.querySelector("#wfUpTarget")?.value || "";
        processOpts = {
          scale: targetRes ? null : Number(rootEl.querySelector("#wfUpScale")?.value || 2),
          target_res: targetRes || null,
          adobe_stock: true,
        };
      }

      busyContinue = true;
      renderWorkspaceOnly();
      try {
        const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}/continue`, {
          method: "POST",
          body: {
            intake_folder: intakeFolder,
            output_folder: outputFolder || null,
            skip_process: skipProcess,
            process_opts: processOpts,
            meta_opts: { enabled: autoMeta, hint, model },
          },
        });
        const idx = workflows.findIndex((w) => w.id === wf.id);
        if (idx >= 0 && res.workflow) workflows[idx] = res.workflow;
        focusStage = "metadata";
        toast("Pipeline job started in background", "ok");
        await refreshJobs(false);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyContinue = false;
        renderView();
      }
    });
  }

  const openFullMetaBtn = rootEl.querySelector("#wfOpenMetaFullBtn");
  if (openFullMetaBtn && appCtx) {
    openFullMetaBtn.addEventListener("click", () => {
      const jid = (wf.context && (wf.context.meta_job_id || wf.context.process_job_id)) || "";
      appCtx.openMetadataForJob(jid);
    });
  }

  const jumpIntakeBtn = rootEl.querySelector("#wfJumpIntakeBtn");
  if (jumpIntakeBtn) {
    jumpIntakeBtn.addEventListener("click", () => {
      focusStage = "intake";
      renderWorkspaceOnly();
    });
  }

  const jobFolderBtn = rootEl.querySelector("#wfJobOpenFolderBtn");
  if (jobFolderBtn) {
    const jid = (wf.context && (wf.context.meta_job_id || wf.context.process_job_id)) || "";
    const job = getJobs().find((j) => j.id === jid);
    if (job) jobFolderBtn.addEventListener("click", () => openFolderInExplorer(job.output_dir));
  }

  const openPinBtn = rootEl.querySelector("#wfOpenPinterestBtn");
  if (openPinBtn && appCtx) {
    openPinBtn.addEventListener("click", () => appCtx.navigate("pinterest"));
  }

  const togglePinDoneBtn = rootEl.querySelector("#wfTogglePinDoneBtn");
  if (togglePinDoneBtn) {
    togglePinDoneBtn.addEventListener("click", async () => {
      const currentlyDone = (wf.stages && wf.stages.pinterest) === "done";
      const nextState = currentlyDone ? "active" : "done";
      try {
        const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}`, {
          method: "PUT",
          body: { current_stage: "pinterest", stages: { pinterest: nextState } },
        });
        const idx = workflows.findIndex((w) => w.id === wf.id);
        if (idx >= 0) workflows[idx] = res.workflow;
        toast(nextState === "done" ? "Stage 06 marked done" : "Stage 06 reopened", "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }
}
