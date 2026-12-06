/**
 * Hybrid Adobe Stock Trend Research + Niche Checker view.
 */
import { api, copyText, esc, modelOptionsHtml, toast } from "./api.js";

let appCtx = null;
let rootEl = null;
let activeTab = "discover"; // discover | check | history
let loading = false;
let errorMsg = "";
let lastSession = null;
let lastCheck = null;
let historyList = [];
let workflowBanner = null;

export function mountTrends(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  renderView();
  loadHistory();
}

export function activateTrends(opts = {}) {
  if (opts.workflow) {
    workflowBanner = opts.workflow;
  }
  renderView();
  loadHistory();
}

async function loadHistory() {
  try {
    const res = await api("/api/trends/history");
    historyList = Array.isArray(res.history) ? res.history : [];
    if (activeTab === "history") renderView();
  } catch {
    // Non-critical history read
  }
}

function scoreBadge(score) {
  const n = Number(score || 0);
  if (n >= 75) return "ok";
  if (n >= 55) return "warn";
  return "bad";
}

function compBadge(level) {
  const s = String(level || "").toLowerCase();
  if (s === "low") return "ok";
  if (s === "high") return "bad";
  return "warn";
}

function renderView() {
  const models = (appCtx && appCtx.health && appCtx.health.model_suggestions) || [];
  const defaultAsset = (workflowBanner && workflowBanner.asset_type) || "all";

  rootEl.innerHTML = `
    <div class="stack">
      ${
        workflowBanner
          ? `<div class="card" style="border-color: var(--teal); background: var(--teal-tint);">
               <div class="row-between">
                 <div>
                   <span class="badge teal">Active Campaign</span>
                   <strong style="margin-left:8px;">${esc(workflowBanner.name)}</strong>
                   <span class="muted" style="margin-left:8px; font-size:0.84rem;">Pick any trend below to send it to Prompt Studio and advance this campaign.</span>
                 </div>
                 <button type="button" class="btn btn-sm" id="trendsClearWfBtn">Detach</button>
               </div>
             </div>`
          : ""
      }

      <div class="row-between">
        <div class="seg" role="tablist" aria-label="Trend research modes">
          <button type="button" role="tab" aria-selected="${activeTab === "discover"}" class="${activeTab === "discover" ? "active" : ""}" data-tr-tab="discover">Discover Trends</button>
          <button type="button" role="tab" aria-selected="${activeTab === "check"}" class="${activeTab === "check" ? "active" : ""}" data-tr-tab="check">Niche Checker</button>
          <button type="button" role="tab" aria-selected="${activeTab === "history"}" class="${activeTab === "history" ? "active" : ""}" data-tr-tab="history">History (${historyList.length})</button>
        </div>
        <span class="muted" style="font-size:0.8rem;">Scores are strategic market estimates combining seasonal calendars, public search signals, and your own Contributor Insights keywords.</span>
      </div>

      ${activeTab === "discover" ? renderDiscover(models, defaultAsset) : ""}
      ${activeTab === "check" ? renderChecker(models, defaultAsset) : ""}
      ${activeTab === "history" ? renderHistory() : ""}
    </div>
  `;

  wireEvents();
}

function renderDiscover(models, defaultAsset) {
  return `
    <section class="card">
      <form id="trendDiscoverForm" class="stack">
        <div class="grid-3">
          <div class="field">
            <label for="trAssetType">Asset Type</label>
            <select id="trAssetType">
              <option value="all"${defaultAsset === "all" ? " selected" : ""}>All (Video, Image, Vector)</option>
              <option value="video"${defaultAsset === "video" ? " selected" : ""}>Video</option>
              <option value="image"${defaultAsset === "image" ? " selected" : ""}>Image / Illustration</option>
              <option value="vector"${defaultAsset === "vector" ? " selected" : ""}>Vector (EPS)</option>
            </select>
          </div>
          <div class="field">
            <label for="trHorizon">Horizon</label>
            <select id="trHorizon">
              <option value="seasonal">Upcoming Seasonal (1-3 Months)</option>
              <option value="evergreen">Evergreen Commercial Demand</option>
              <option value="micro_niche">Low-Competition Micro-Niches</option>
            </select>
          </div>
          <div class="field">
            <label for="trCount">Ideas Count (3-12)</label>
            <input id="trCount" type="number" min="3" max="12" value="8">
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="trSeed">Seed Topic or Industry (optional)</label>
            <input id="trSeed" type="text" placeholder="e.g. sustainable packaging, cozy workspace, minimal fintech icons" value="${esc(lastSession ? lastSession.seed || "" : "")}">
          </div>
          <div class="field">
            <label for="trModel">Gemini Model</label>
            <select id="trModel">${modelOptionsHtml(models, "", true)}</select>
          </div>
        </div>

        <div class="field">
          <label for="trManualKeywords">Manual Adobe Stock Contributor Insights / Keywords (optional, one per line)</label>
          <textarea id="trManualKeywords" placeholder="Paste top search terms or buyer themes from your Adobe Stock Contributor Insights dashboard..."></textarea>
        </div>

        <div class="row-between">
          <span class="muted" style="font-size:0.8rem;">Zero brand names, trademarks, or copyrighted themes are included in generated suggestions.</span>
          <button type="submit" class="btn btn-primary" id="trRunBtn" ${loading ? "disabled" : ""}>
            ${loading ? '<span class="spinner"></span> Researching...' : "Research Niches"}
          </button>
        </div>
      </form>
    </section>

    ${errorMsg ? `<div class="state-box error">${esc(errorMsg)}</div>` : ""}

    ${
      loading
        ? `<div class="state-box"><span class="spinner"></span> Analyzing seasonal calendar, public autocomplete signals, and market angles...</div>`
        : lastSession
          ? renderSessionResults(lastSession)
          : `<div class="state-box">Run a niche discovery search above or switch to History to inspect previous sessions.</div>`
    }
  `;
}

function renderSessionResults(session) {
  const trends = session.trends || [];
  const liveSignals = session.live_signals || [];
  return `
    <section class="stack">
      <div class="row-between">
        <div class="row">
          <span class="badge teal">Source: ${esc(session.signal_source || "gemini")}</span>
          <span class="badge">Model: ${esc(session.model || "-")}</span>
          ${session.key_label ? `<span class="badge">Key: ${esc(session.key_label)}</span>` : ""}
        </div>
        <span class="muted mono" style="font-size:0.78rem;">${trends.length} niches returned</span>
      </div>

      ${
        liveSignals.length
          ? `<div class="card" style="padding: var(--sp-3);">
               <div class="muted" style="font-size:0.78rem; margin-bottom:6px;">Live Public Search Signals</div>
               <div class="row">${liveSignals.map((s) => `<span class="badge">${esc(s)}</span>`).join("")}</div>
             </div>`
          : ""
      }

      <div class="grid-2">
        ${trends
          .map(
            (t, idx) => `
          <article class="card card-lift stack" style="gap: var(--sp-2);">
            <div class="row-between">
              <strong style="font-size:0.98rem;">${esc(t.niche_title)}</strong>
              <span class="badge accent">${esc(t.recommended_asset)}</span>
            </div>
            <div class="row">
              <span class="badge ${scoreBadge(t.opportunity_score)}">Opportunity ${t.opportunity_score}/100</span>
              <span class="badge">Demand ${t.demand_score}/100</span>
              <span class="badge ${compBadge(t.competition_level)}">Competition: ${esc(t.competition_level)}</span>
            </div>
            <div class="mono" style="font-size:0.84rem; color: var(--accent-text);">Theme: ${esc(t.theme_keyword)}</div>
            <div style="font-size:0.85rem;"><strong>Buyer use case:</strong> ${esc(t.buyer_use_case)}</div>
            <div style="font-size:0.85rem;"><strong>Visual angle:</strong> ${esc(t.visual_angle)}</div>
            ${t.suggested_style_hint ? `<div class="muted" style="font-size:0.8rem;">Style hint: ${esc(t.suggested_style_hint)}</div>` : ""}
            <div class="row">${(t.top_keywords || []).map((k) => `<span class="badge">${esc(k)}</span>`).join("")}</div>
            <div class="row" style="margin-top:4px;">
              <button type="button" class="btn btn-primary btn-sm" data-tr-send="${idx}">Send to Prompt Studio</button>
              <button type="button" class="btn btn-sm" data-tr-copy-kw="${idx}">Copy Keywords</button>
            </div>
          </article>
        `,
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderChecker(models, defaultAsset) {
  return `
    <section class="card">
      <form id="nicheCheckForm" class="stack">
        <div class="grid-3">
          <div class="field" style="grid-column: span 2;">
            <label for="ncQuery">Niche or Keyword Idea to Evaluate</label>
            <input id="ncQuery" type="text" placeholder="e.g. minimalist solar energy flat vector icons" value="${esc(lastCheck ? lastCheck.query || "" : "")}" required>
          </div>
          <div class="field">
            <label for="ncAssetType">Asset Preference</label>
            <select id="ncAssetType">
              <option value="all"${defaultAsset === "all" ? " selected" : ""}>All</option>
              <option value="video"${defaultAsset === "video" ? " selected" : ""}>Video</option>
              <option value="image"${defaultAsset === "image" ? " selected" : ""}>Image</option>
              <option value="vector"${defaultAsset === "vector" ? " selected" : ""}>Vector</option>
            </select>
          </div>
        </div>
        <div class="row-between">
          <div class="field" style="min-width: 240px;">
            <label for="ncModel">Gemini Model</label>
            <select id="ncModel">${modelOptionsHtml(models, "", true)}</select>
          </div>
          <button type="submit" class="btn btn-primary" ${loading ? "disabled" : ""}>
            ${loading ? '<span class="spinner"></span> Checking...' : "Evaluate Niche"}
          </button>
        </div>
      </form>
    </section>

    ${errorMsg ? `<div class="state-box error">${esc(errorMsg)}</div>` : ""}

    ${
      loading
        ? `<div class="state-box"><span class="spinner"></span> Evaluating demand, saturation risk, and underserved visual angles...</div>`
        : lastCheck
          ? `
          <section class="card stack">
            <div class="row-between">
              <div>
                <h3 class="card-title">${esc(lastCheck.query)}</h3>
                <div class="row" style="margin-top:6px;">
                  <span class="badge ${scoreBadge(lastCheck.opportunity_score)}">Opportunity ${lastCheck.opportunity_score}/100</span>
                  <span class="badge">Demand: ${esc(lastCheck.demand_level)}</span>
                  <span class="badge ${compBadge(lastCheck.saturation_risk)}">Saturation: ${esc(lastCheck.saturation_risk)}</span>
                  <span class="badge accent">Recommended: ${esc(lastCheck.recommended_asset)}</span>
                </div>
              </div>
              <div class="row">
                <button type="button" class="btn btn-primary btn-sm" id="ncSendToPromptsBtn">Send to Prompt Studio</button>
                <button type="button" class="btn btn-sm" id="ncCopyKwBtn">Copy Keywords</button>
              </div>
            </div>
            <p style="margin:0; font-size:0.9rem;"><strong>Why buyers search:</strong> ${esc(lastCheck.why_buyers_search)}</p>
            <div class="grid-2">
              <div class="card" style="background: var(--surface-2); padding: var(--sp-3);">
                <strong style="font-size:0.86rem;">Underserved Visual Angles</strong>
                <ul style="margin:8px 0 0 18px; padding:0; font-size:0.86rem;">
                  ${(lastCheck.underserved_angles || []).map((a) => `<li>${esc(a)}</li>`).join("")}
                </ul>
              </div>
              <div class="card" style="background: var(--surface-2); padding: var(--sp-3);">
                <strong style="font-size:0.86rem;">Cliches to Avoid</strong>
                <ul style="margin:8px 0 0 18px; padding:0; font-size:0.86rem;">
                  ${(lastCheck.avoid_cliches || []).map((c) => `<li>${esc(c)}</li>`).join("")}
                </ul>
              </div>
            </div>
            <div>
              <div class="muted" style="font-size:0.78rem; margin-bottom:6px;">Recommended Keywords</div>
              <div class="row">${(lastCheck.recommended_keywords || []).map((k) => `<span class="badge">${esc(k)}</span>`).join("")}</div>
            </div>
          </section>`
          : `<div class="state-box">Enter a topic or keyword above to inspect demand, saturation risk, and underserved angles.</div>`
    }
  `;
}

function renderHistory() {
  if (!historyList.length) {
    return `<div class="state-box">No trend research history saved yet.</div>`;
  }
  return `
    <div class="stack">
      ${historyList
        .map(
          (sess, idx) => `
        <article class="card row-between">
          <div>
            <div class="row">
              <strong>${esc(sess.seed || "General Discovery")}</strong>
              <span class="badge accent">${esc(sess.asset_type)}</span>
              <span class="badge">${esc(sess.horizon)}</span>
              <span class="badge teal">${(sess.trends || []).length} niches</span>
            </div>
            <div class="muted" style="font-size:0.78rem; margin-top:4px;">
              Source: ${esc(sess.signal_source || "-")} | Model: ${esc(sess.model || "-")}
            </div>
          </div>
          <button type="button" class="btn btn-sm" data-tr-load-hist="${idx}">Open Session</button>
        </article>
      `,
        )
        .join("")}
    </div>
  `;
}

function wireEvents() {
  rootEl.querySelectorAll("[data-tr-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.trTab;
      errorMsg = "";
      renderView();
    });
  });

  const detachBtn = rootEl.querySelector("#trendsClearWfBtn");
  if (detachBtn) {
    detachBtn.addEventListener("click", () => {
      workflowBanner = null;
      renderView();
    });
  }

  const discoverForm = rootEl.querySelector("#trendDiscoverForm");
  if (discoverForm) {
    discoverForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      loading = true;
      errorMsg = "";
      const body = {
        asset_type: rootEl.querySelector("#trAssetType").value,
        horizon: rootEl.querySelector("#trHorizon").value,
        count: Number(rootEl.querySelector("#trCount").value || 8),
        seed: rootEl.querySelector("#trSeed").value.trim(),
        manual_keywords: rootEl.querySelector("#trManualKeywords").value,
        model: rootEl.querySelector("#trModel").value || null,
      };
      renderView();
      try {
        lastSession = await api("/api/trends/research", { method: "POST", body });
        await loadHistory();
        toast(`Generated ${(lastSession.trends || []).length} niche opportunities`, "ok");
      } catch (err) {
        errorMsg = err.message;
        toast(err.message, "error");
      } finally {
        loading = false;
        renderView();
      }
    });
  }

  const checkForm = rootEl.querySelector("#nicheCheckForm");
  if (checkForm) {
    checkForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      loading = true;
      errorMsg = "";
      const body = {
        query: rootEl.querySelector("#ncQuery").value.trim(),
        asset_type: rootEl.querySelector("#ncAssetType").value,
        model: rootEl.querySelector("#ncModel").value || null,
      };
      renderView();
      try {
        lastCheck = await api("/api/trends/check", { method: "POST", body });
        toast("Niche evaluation complete", "ok");
      } catch (err) {
        errorMsg = err.message;
        toast(err.message, "error");
      } finally {
        loading = false;
        renderView();
      }
    });
  }

  rootEl.querySelectorAll("[data-tr-send]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const t = lastSession && lastSession.trends && lastSession.trends[Number(btn.dataset.trSend)];
      if (!t || !appCtx) return;
      if (workflowBanner) {
        try {
          await api(`/api/workflows/${encodeURIComponent(workflowBanner.id)}`, {
            method: "PUT",
            body: {
              current_stage: "prompts",
              stages: { trends: "done", prompts: "active" },
              context: {
                theme_hint: t.theme_keyword || t.niche_title,
                selected_trends: [t],
              },
            },
          });
        } catch {
          // Proceed even if workflow patch fails
        }
      }
      appCtx.sendTrendToPrompts({
        theme: t.theme_keyword || t.niche_title,
        type: t.recommended_asset,
        extra_context: `${t.visual_angle} ${t.suggested_style_hint || ""}`.trim(),
        workflowId: workflowBanner ? workflowBanner.id : null,
      });
    });
  });

  rootEl.querySelectorAll("[data-tr-copy-kw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const t = lastSession && lastSession.trends && lastSession.trends[Number(btn.dataset.trCopyKw)];
      if (t) copyText((t.top_keywords || []).join(", "), "Keywords copied");
    });
  });

  const ncSendBtn = rootEl.querySelector("#ncSendToPromptsBtn");
  if (ncSendBtn && lastCheck && appCtx) {
    ncSendBtn.addEventListener("click", () => {
      appCtx.sendTrendToPrompts({
        theme: lastCheck.query,
        type: lastCheck.recommended_asset || "image",
        extra_context: (lastCheck.underserved_angles || []).join("; "),
        workflowId: workflowBanner ? workflowBanner.id : null,
      });
    });
  }

  const ncCopyBtn = rootEl.querySelector("#ncCopyKwBtn");
  if (ncCopyBtn && lastCheck) {
    ncCopyBtn.addEventListener("click", () => copyText((lastCheck.recommended_keywords || []).join(", "), "Keywords copied"));
  }

  rootEl.querySelectorAll("[data-tr-load-hist]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sess = historyList[Number(btn.dataset.trLoadHist)];
      if (sess) {
        lastSession = sess;
        activeTab = "discover";
        renderView();
      }
    });
  });
}
