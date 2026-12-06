/**
 * Settings & Multi-Gemini API Key Pool view.
 */
import { api, esc, modelOptionsHtml, statusBadgeClass, toast } from "./api.js";

let appCtx = null;
let rootEl = null;
let keysList = [];
let settingsData = {};
let modelSuggestions = [];
let busyTest = false;
let keyAddMode = "single";

export function mountSettings(el, ctx) {
  rootEl = el;
  appCtx = ctx;
  renderSkeleton();
  loadSettingsAndKeys();
}

export async function refreshSettings() {
  await loadSettingsAndKeys();
}

async function loadSettingsAndKeys() {
  try {
    const [sRes, kRes] = await Promise.all([api("/api/settings"), api("/api/keys")]);
    settingsData = sRes.settings || {};
    modelSuggestions = sRes.model_suggestions || [];
    keysList = kRes.keys || [];
    renderView();
  } catch (err) {
    if (rootEl) {
      rootEl.innerHTML = `<div class="state-box error">Failed to load settings: ${esc(err.message)}</div>`;
    }
  }
}

function renderSkeleton() {
  rootEl.innerHTML = `<div class="state-box"><span class="spinner"></span> Loading Settings and API Key Pool...</div>`;
}

function renderView() {
  const strategy = settingsData.key_strategy || "priority";

  rootEl.innerHTML = `
    <div class="stack">
      <section class="card">
        <div class="card-head">
          <div>
            <h3 class="card-title">Multi-Gemini API Key Pool</h3>
            <p class="page-sub">Automatic failover across keys on 429 rate limits, timeouts, or server errors. Raw keys are stored locally and never shown in logs or UI.</p>
          </div>
          <div class="row">
            <div class="seg" role="group" aria-label="Key routing strategy">
              <button type="button" class="${strategy === "priority" ? "active" : ""}" data-key-strategy="priority">Priority Failover</button>
              <button type="button" class="${strategy === "round_robin" ? "active" : ""}" data-key-strategy="round_robin">Round-Robin</button>
            </div>
            <button type="button" class="btn btn-teal btn-sm" id="testAllKeysBtn" ${busyTest || !keysList.length ? "disabled" : ""}>
              ${busyTest ? '<span class="spinner"></span> Testing...' : "Test All Keys"}
            </button>
          </div>
        </div>

        <div class="row-between" style="margin-bottom: var(--sp-3);">
          <div class="seg" role="group" aria-label="Add key mode">
            <button type="button" class="${keyAddMode === "single" ? "active" : ""}" data-key-add-mode="single">Single Key</button>
            <button type="button" class="${keyAddMode === "bulk" ? "active" : ""}" data-key-add-mode="bulk">Bulk Add</button>
          </div>
          <span class="muted" style="font-size:0.8rem;">Label is optional (blank labels auto-name as Key N).</span>
        </div>

        ${
          keyAddMode === "bulk"
            ? `
              <form id="bulkKeyForm" class="stack" style="margin-bottom: var(--sp-4);" autocomplete="off">
                <div class="field">
                  <label for="bulkKeysInput">Paste Multiple Gemini API Keys (one per line, optional "Label: key")</label>
                  <textarea id="bulkKeysInput" class="mono" rows="5" placeholder="AIzaSy...\nBackup Key: AIzaSy...\nAccount 3, AIzaSy..." required></textarea>
                </div>
                <div class="row-between">
                  <label class="check-row"><input id="bulkKeysEnabled" type="checkbox" checked> Enable imported keys</label>
                  <button type="submit" class="btn btn-primary" id="bulkKeySubmitBtn">Add Keys in Bulk</button>
                </div>
              </form>
            `
            : `
              <form id="addKeyForm" class="grid-3" style="margin-bottom: var(--sp-4); align-items: end;" autocomplete="off">
                <div class="field">
                  <label for="newKeyLabel">Key Label (optional)</label>
                  <input id="newKeyLabel" type="text" placeholder="Optional (auto-named Key N)">
                </div>
                <div class="field">
                  <label for="newKeySecret">Gemini API Key</label>
                  <input id="newKeySecret" type="password" placeholder="AIza..." autocomplete="new-password" required>
                </div>
                <div class="row" style="justify-content: flex-start;">
                  <label class="check-row"><input id="newKeyEnabled" type="checkbox" checked> Enabled</label>
                  <button type="submit" class="btn btn-primary" id="addKeySubmitBtn">Add Key</button>
                </div>
              </form>
            `
        }

        ${renderKeysTable()}
      </section>

      <form id="studioSettingsForm" class="stack">
        <div class="grid-2">
          <section class="card stack">
            <div class="card-head">
              <h3 class="card-title">Gemini Models &amp; Fallback</h3>
            </div>
            <div class="field">
              <label for="setDefaultModel">Default Model</label>
              <select id="setDefaultModel">${modelOptionsHtml(modelSuggestions, settingsData.default_model || "", false)}</select>
            </div>
            <div class="field">
              <label for="setFallbackModel">Fallback Model</label>
              <select id="setFallbackModel">${modelOptionsHtml(modelSuggestions, settingsData.fallback_model || "", false)}</select>
            </div>
            <label class="check-row">
              <input id="setModelFallback" type="checkbox" ${settingsData.model_fallback !== false ? "checked" : ""}>
              Automatically try fallback model if all keys fail on primary model
            </label>
          </section>

          <section class="card stack">
            <div class="card-head">
              <h3 class="card-title">Local Tool Paths &amp; Adobe Stock Caps</h3>
            </div>
            <div class="field">
              <label for="setFfmpegPath">FFmpeg Executable Path (auto-detected if empty)</label>
              <input id="setFfmpegPath" type="text" class="mono" value="${esc(settingsData.ffmpeg_path || "")}" placeholder="ffmpeg">
            </div>
            <div class="field">
              <label for="setInkscapePath">Inkscape Executable Path (auto-detected if empty)</label>
              <input id="setInkscapePath" type="text" class="mono" value="${esc(settingsData.inkscape_path || "")}" placeholder="C:\\Program Files\\Inkscape\\bin\\inkscape.com">
            </div>
            <div class="grid-3">
              <div class="field">
                <label for="setVideoMaxMp">Video Max MP</label>
                <input id="setVideoMaxMp" type="number" step="0.01" min="1" max="40" value="${esc(settingsData.adobe_video_max_mp ?? 8.2944)}">
              </div>
              <div class="field">
                <label for="setImageMaxMp">Image Max MP</label>
                <input id="setImageMaxMp" type="number" step="1" min="4" max="100" value="${esc(settingsData.adobe_image_max_mp ?? 80)}">
              </div>
              <div class="field">
                <label for="setVectorMp">Vector Artboard MP</label>
                <input id="setVectorMp" type="number" step="1" min="4" max="45" value="${esc(settingsData.vector_artboard_mp ?? 16)}">
              </div>
            </div>
          </section>
        </div>

        <section class="card stack">
          <div class="card-head">
            <h3 class="card-title">Pinterest &amp; Contributor Defaults</h3>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="setPinBoard">Default Pinterest Board</label>
              <input id="setPinBoard" type="text" value="${esc(settingsData.pinterest_default_board || "")}" placeholder="e.g. Illustration / Botanical">
            </div>
            <div class="field">
              <label for="setPinPerDay">Default Pins Per Day</label>
              <input id="setPinPerDay" type="number" min="1" max="50" value="${esc(settingsData.pinterest_pins_per_day ?? 5)}">
            </div>
            <div class="field">
              <label for="setAdobeContribId">Adobe Contributor ID</label>
              <input id="setAdobeContribId" type="text" class="mono" value="${esc(settingsData.adobe_contributor_id || "")}" placeholder="e.g. 24681012">
            </div>
            <div class="field">
              <label for="setAdobeContribUser">Adobe Contributor Username</label>
              <input id="setAdobeContribUser" type="text" value="${esc(settingsData.adobe_contributor_username || "")}" placeholder="e.g. design-studio">
            </div>
          </div>
        </section>

        <section class="card stack">
          <div class="card-head">
            <h3 class="card-title">Default Prompt Studio Suffixes</h3>
            <button type="submit" class="btn btn-primary" id="saveSettingsBtn">Save Settings</button>
          </div>
          <div class="grid-3">
            <div class="field">
              <label for="setSuffixVideo">Video Suffix</label>
              <textarea id="setSuffixVideo">${esc(settingsData.suffix_video || "")}</textarea>
            </div>
            <div class="field">
              <label for="setSuffixImage">Image Suffix</label>
              <textarea id="setSuffixImage">${esc(settingsData.suffix_image || "")}</textarea>
            </div>
            <div class="field">
              <label for="setSuffixVector">Vector Suffix</label>
              <textarea id="setSuffixVector">${esc(settingsData.suffix_vector || "")}</textarea>
            </div>
          </div>
        </section>
      </form>
    </div>
  `;

  wireEvents();
}

function renderKeysTable() {
  if (!keysList.length) {
    return `<div class="state-box">No Gemini API keys configured yet. Add at least one key above to unlock Trend Research, Prompt Studio, and Metadata generation.</div>`;
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Priority</th>
            <th>Label</th>
            <th>Masked Key</th>
            <th>Health</th>
            <th>Stats</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${keysList
            .map((k, idx) => {
              const healthLabel =
                k.health === "cooldown" && k.cooldown_remaining > 0
                  ? `cooldown (${k.cooldown_remaining}s)`
                  : k.health || "healthy";
              return `
                <tr>
                  <td class="mono">#${k.priority}</td>
                  <td>
                    <strong>${esc(k.label)}</strong>
                    ${k.last_error ? `<div class="muted" style="font-size:0.75rem; max-width:260px;">${esc(k.last_error)}</div>` : ""}
                  </td>
                  <td class="mono">${esc(k.masked)}</td>
                  <td>
                    <span class="badge ${statusBadgeClass(k.health)}">${esc(healthLabel)}</span>
                    ${k.enabled ? "" : `<span class="badge">disabled</span>`}
                  </td>
                  <td class="mono" style="font-size:0.78rem;">${k.success_count || 0} ok / ${k.error_count || 0} err</td>
                  <td>
                    <div class="row">
                      <button type="button" class="btn btn-sm" data-key-up="${esc(k.id)}" ${idx === 0 ? "disabled" : ""} aria-label="Move key up">Up</button>
                      <button type="button" class="btn btn-sm" data-key-down="${esc(k.id)}" ${idx === keysList.length - 1 ? "disabled" : ""} aria-label="Move key down">Down</button>
                      <button type="button" class="btn btn-sm" data-key-toggle="${esc(k.id)}" data-enabled="${k.enabled ? "1" : "0"}">${k.enabled ? "Disable" : "Enable"}</button>
                      <button type="button" class="btn btn-sm" data-key-test="${esc(k.id)}">Test</button>
                      <button type="button" class="btn btn-sm btn-danger" data-key-del="${esc(k.id)}">Remove</button>
                    </div>
                  </td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function wireEvents() {
  rootEl.querySelectorAll("[data-key-strategy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const next = btn.dataset.keyStrategy;
      try {
        const res = await api("/api/settings", { method: "PUT", body: { key_strategy: next } });
        settingsData = res.settings || settingsData;
        toast(`Key routing set to ${next === "round_robin" ? "Round-Robin" : "Priority Failover"}`, "ok");
        renderView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  rootEl.querySelectorAll("[data-key-add-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      keyAddMode = btn.dataset.keyAddMode === "bulk" ? "bulk" : "single";
      renderView();
    });
  });

  const addForm = rootEl.querySelector("#addKeyForm");
  if (addForm) {
    addForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const labelEl = rootEl.querySelector("#newKeyLabel");
      const secretEl = rootEl.querySelector("#newKeySecret");
      const enabledEl = rootEl.querySelector("#newKeyEnabled");
      const submitBtn = rootEl.querySelector("#addKeySubmitBtn");
      submitBtn.disabled = true;
      try {
        const res = await api("/api/keys", {
          method: "POST",
          body: { label: labelEl.value.trim(), key: secretEl.value.trim(), enabled: enabledEl.checked },
        });
        secretEl.value = "";
        labelEl.value = "";
        keysList = res.keys || [];
        toast("API key added to pool", "ok");
        renderView();
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  const bulkForm = rootEl.querySelector("#bulkKeyForm");
  if (bulkForm) {
    bulkForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const textEl = rootEl.querySelector("#bulkKeysInput");
      const enabledEl = rootEl.querySelector("#bulkKeysEnabled");
      const submitBtn = rootEl.querySelector("#bulkKeySubmitBtn");
      const rawText = textEl.value.trim();
      if (!rawText) {
        toast("Paste at least one Gemini API key", "error");
        return;
      }
      submitBtn.disabled = true;
      try {
        const res = await api("/api/keys/bulk", {
          method: "POST",
          body: { text: rawText, enabled: enabledEl.checked },
        });
        textEl.value = "";
        keysList = res.keys || [];
        const msg =
          res.skipped_count > 0
            ? `Added ${res.added_count} key(s), skipped ${res.skipped_count} duplicate/empty`
            : `Added ${res.added_count} key(s) to pool`;
        toast(msg, res.added_count > 0 ? "ok" : "info");
        renderView();
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  const testAllBtn = rootEl.querySelector("#testAllKeysBtn");
  if (testAllBtn) {
    testAllBtn.addEventListener("click", async () => {
      busyTest = true;
      renderView();
      try {
        const res = await api("/api/keys/test", { method: "POST", body: {} });
        keysList = res.keys || keysList;
        const okCount = (res.results || []).filter((r) => r.ok).length;
        toast(`Tested ${(res.results || []).length} key(s): ${okCount} healthy`, okCount ? "ok" : "error");
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        busyTest = false;
        renderView();
      }
    });
  }

  rootEl.querySelectorAll("[data-key-test]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.keyTest;
      btn.disabled = true;
      btn.textContent = "Testing...";
      try {
        const res = await api("/api/keys/test", { method: "POST", body: { id } });
        keysList = res.keys || keysList;
        const first = (res.results || [])[0];
        if (first && first.ok) {
          toast(`Key healthy (${first.latency_ms} ms on ${first.model})`, "ok");
        } else {
          toast((first && first.error) || "Key test failed", "error");
        }
        renderView();
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
        renderView();
      }
    });
  });

  rootEl.querySelectorAll("[data-key-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.keyToggle;
      const nextEnabled = btn.dataset.enabled !== "1";
      try {
        const res = await api(`/api/keys/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: { enabled: nextEnabled },
        });
        keysList = res.keys || keysList;
        renderView();
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  rootEl.querySelectorAll("[data-key-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.keyDel;
      try {
        const res = await api(`/api/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
        keysList = res.keys || [];
        toast("Key removed from pool", "ok");
        renderView();
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const moveKey = async (id, delta) => {
    const ids = keysList.map((k) => k.id);
    const idx = ids.indexOf(id);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= ids.length) return;
    [ids[idx], ids[target]] = [ids[target], ids[idx]];
    try {
      const res = await api("/api/keys/reorder", { method: "POST", body: { ids } });
      keysList = res.keys || keysList;
      renderView();
    } catch (err) {
      toast(err.message, "error");
    }
  };
  rootEl.querySelectorAll("[data-key-up]").forEach((btn) => btn.addEventListener("click", () => moveKey(btn.dataset.keyUp, -1)));
  rootEl.querySelectorAll("[data-key-down]").forEach((btn) => btn.addEventListener("click", () => moveKey(btn.dataset.keyDown, 1)));

  const settingsForm = rootEl.querySelector("#studioSettingsForm");
  if (settingsForm) {
    settingsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = rootEl.querySelector("#saveSettingsBtn");
      btn.disabled = true;
      try {
        const payload = {
          default_model: rootEl.querySelector("#setDefaultModel").value,
          fallback_model: rootEl.querySelector("#setFallbackModel").value,
          model_fallback: rootEl.querySelector("#setModelFallback").checked,
          ffmpeg_path: rootEl.querySelector("#setFfmpegPath").value.trim(),
          inkscape_path: rootEl.querySelector("#setInkscapePath").value.trim(),
          adobe_video_max_mp: Number(rootEl.querySelector("#setVideoMaxMp").value || 8.2944),
          adobe_image_max_mp: Number(rootEl.querySelector("#setImageMaxMp").value || 80),
          vector_artboard_mp: Number(rootEl.querySelector("#setVectorMp").value || 16),
          suffix_video: rootEl.querySelector("#setSuffixVideo").value.trim(),
          suffix_image: rootEl.querySelector("#setSuffixImage").value.trim(),
          suffix_vector: rootEl.querySelector("#setSuffixVector").value.trim(),
          pinterest_default_board: rootEl.querySelector("#setPinBoard")?.value.trim() || "",
          pinterest_pins_per_day: Number(rootEl.querySelector("#setPinPerDay")?.value || 5),
          adobe_contributor_id: rootEl.querySelector("#setAdobeContribId")?.value.trim() || "",
          adobe_contributor_username: rootEl.querySelector("#setAdobeContribUser")?.value.trim() || "",
        };
        const res = await api("/api/settings", { method: "PUT", body: payload });
        settingsData = res.settings || payload;
        toast("Settings saved", "ok");
        if (appCtx) await appCtx.refreshHealth();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
      }
    });
  }
}
