(function () {
  "use strict";

  const state = {
    activeTab: null,
    currentProvider: null,
    assets: [],
    selected: new Set(),
    // state.assets always stays in scan order: state.selected holds indices into it.
    // viewOrder is the render/export permutation, so sorting never moves an asset.
    viewOrder: [],
    sortMode: "page",
    boardName: "",
    exportHistory: {},
    editingIndex: null,
    csvText: "",
    downloadUrl: ""
  };

  const elements = {};
  const views = ["empty", "review", "saved", "loading", "csv"];

  function byId(id) {
    return document.getElementById(id);
  }

  function wait(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  function showNotice(message) {
    elements.notice.textContent = message || "";
    elements.notice.hidden = !message;
  }

  function showStudioOpenBar(message, baseUrl) {
    if (!elements.studioOpenBar) return;
    if (!message) {
      elements.studioOpenBar.hidden = true;
      return;
    }
    const cleanUrl = (baseUrl || getStudioBaseUrl()).replace(/\/+$/, "");
    if (elements.studioOpenMsg) elements.studioOpenMsg.textContent = message;
    if (elements.studioOpenLink) elements.studioOpenLink.href = `${cleanUrl}/#pinterest`;
    elements.studioOpenBar.hidden = false;
  }

  function getStudioBaseUrl() {
    const raw = (elements.studioUrlInput && elements.studioUrlInput.value) || state.studioUrl || "http://127.0.0.1:8765";
    return String(raw).trim().replace(/\/+$/, "") || "http://127.0.0.1:8765";
  }

  function updateStudioLinks() {
    const target = `${getStudioBaseUrl()}/#pinterest`;
    if (elements.studioOpenLink) elements.studioOpenLink.href = target;
    if (elements.studioOpenDirect) elements.studioOpenDirect.href = target;
  }

  async function checkStudioHealth() {
    const pill = elements.studioStatusPill;
    const baseUrl = getStudioBaseUrl();
    updateStudioLinks();
    if (!pill) return false;
    try {
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctrl ? window.setTimeout(() => ctrl.abort(), 2000) : null;
      const res = await fetch(`${baseUrl}/api/health`, ctrl ? { signal: ctrl.signal } : undefined);
      if (timer) window.clearTimeout(timer);
      if (!res.ok) throw new Error("Unhealthy");
      pill.textContent = "Studio: Online";
      pill.classList.remove("is-offline");
      pill.classList.add("is-online");
      return true;
    } catch (_err) {
      pill.textContent = "Studio: Offline";
      pill.classList.remove("is-online");
      pill.classList.add("is-offline");
      return false;
    }
  }

  async function saveStudioUrlSetting() {
    if (!elements.studioUrlInput) return;
    const clean = elements.studioUrlInput.value.trim().replace(/\/+$/, "") || "http://127.0.0.1:8765";
    state.studioUrl = clean;
    elements.studioUrlInput.value = clean;
    await StockPinterestStorage.saveSettings({ studioUrl: clean });
    await checkStudioHealth();
  }

  function showEmptyStatus(message) {
    elements.emptyStatus.textContent = message || "";
    elements.emptyStatus.hidden = !message;
  }

  function showView(name) {
    document.body.classList.toggle("empty-mode", name === "empty");
    views.forEach((viewName) => {
      const view = elements[`${viewName}View`];
      if (!view) return;
      const shouldShow = viewName === name;
      view.hidden = !shouldShow;
      if (shouldShow) {
        view.classList.remove("is-entering");
        void view.offsetWidth;
        view.classList.add("is-entering");
      }
    });
  }

  function getProviderForTab(tab) {
    if (!tab || !tab.url) return null;
    const url = tab.url || "";
    if (globalThis.StockPinterestSources && typeof globalThis.StockPinterestSources.getProviderForUrl === "function") {
      return globalThis.StockPinterestSources.getProviderForUrl(url);
    }
    if (/^https:\/\/(?:stock\.adobe\.com|contributor\.stock\.adobe\.com)\//i.test(url)) {
      return { id: "adobe", label: "Adobe Stock", status: "stable" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?dreamstime\.com\//i.test(url)) {
      return { id: "dreamstime", label: "Dreamstime", status: "stable" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?shutterstock\.com\//i.test(url)) {
      return { id: "shutterstock", label: "Shutterstock", status: "beta" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?123rf\.com\//i.test(url)) {
      return { id: "123rf", label: "123RF", status: "beta" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?depositphotos\.com\//i.test(url)) {
      return { id: "depositphotos", label: "Depositphotos", status: "beta" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?freepik\.com\//i.test(url)) {
      return { id: "freepik", label: "Freepik", status: "experimental" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?vecteezy\.com\//i.test(url)) {
      return { id: "vecteezy", label: "Vecteezy", status: "experimental" };
    }
    if (/^https:\/\/(?:[a-z0-9-]+\.)?canva\.com\//i.test(url)) {
      return { id: "canva", label: "Canva", status: "beta" };
    }
    return null;
  }

  function getActiveTab() {
    return new Promise((resolve) => {
      chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
        resolve(tabs && tabs[0] ? tabs[0] : null);
      });
    });
  }

  function setLoading(button, loading, label) {
    if (!button) return;
    if (loading) {
      button.dataset.html = button.innerHTML;
      button.textContent = label;
      button.classList.add("is-loading");
      button.disabled = true;
    } else {
      if (button.dataset.html) {
        button.innerHTML = button.dataset.html;
      } else if (label) {
        button.textContent = label;
      }
      button.classList.remove("is-loading");
      button.disabled = false;
    }
  }

  function sortModes() {
    const contract = globalThis.StockPinterestAssets;
    if (contract && contract.SORT_MODES) return contract.SORT_MODES;
    return { PAGE: "page", ID_DESC: "id-desc", ID_ASC: "id-asc" };
  }

  function fallbackAssetKey(asset) {
    const item = asset || {};
    const identity = item.sourceAssetId || item.sourceUrl || item.previewUrl || item.imageUrl || "";
    return identity ? `${item.source || "unknown"}:${identity}` : "";
  }

  function assetKeyOf(asset) {
    const contract = globalThis.StockPinterestAssets;
    if (contract && typeof contract.assetKey === "function") {
      const key = contract.assetKey(asset);
      if (key) return key;
    }
    return fallbackAssetKey(asset);
  }

  function fallbackToNumericAssetId(asset) {
    const raw = String((asset && asset.sourceAssetId) || "").trim();
    if (!/^\d+$/.test(raw)) return NaN;
    return Number(raw);
  }

  function toNumericAssetId(asset) {
    const contract = globalThis.StockPinterestAssets;
    if (contract && typeof contract.toNumericAssetId === "function") {
      const value = contract.toNumericAssetId(asset);
      return Number.isFinite(value) ? Number(value) : NaN;
    }
    return fallbackToNumericAssetId(asset);
  }

  function isSortableByAssetId(assets) {
    const list = Array.isArray(assets) ? assets : [];
    const contract = globalThis.StockPinterestAssets;
    if (contract && typeof contract.isSortableByAssetId === "function") {
      return Boolean(contract.isSortableByAssetId(list));
    }
    return list.some((asset) => Number.isFinite(toNumericAssetId(asset)));
  }

  function fallbackSortAssetsByAssetId(assets, direction) {
    const descending = direction === sortModes().ID_DESC;
    return [...assets].sort((left, right) => {
      const leftId = toNumericAssetId(left);
      const rightId = toNumericAssetId(right);
      const leftRank = Number.isFinite(leftId) ? 0 : 1;
      const rightRank = Number.isFinite(rightId) ? 0 : 1;
      if (leftRank !== rightRank) return leftRank - rightRank;
      if (leftRank === 1) return 0;
      return descending ? rightId - leftId : leftId - rightId;
    });
  }

  function sortAssetsByAssetId(assets, direction) {
    const contract = globalThis.StockPinterestAssets;
    if (contract && typeof contract.sortAssetsByAssetId === "function") {
      const sorted = contract.sortAssetsByAssetId(assets, direction);
      if (Array.isArray(sorted)) return sorted;
    }
    return fallbackSortAssetsByAssetId(assets, direction);
  }

  function pageOrder() {
    const order = [];
    for (let index = 0; index < state.assets.length; index += 1) {
      order.push(index);
    }
    return order;
  }

  function computeViewOrder() {
    const assets = state.assets;
    const modes = sortModes();
    if (state.sortMode !== modes.PAGE && state.sortMode !== modes.ID_DESC && state.sortMode !== modes.ID_ASC) {
      state.sortMode = modes.PAGE;
    }

    if (state.sortMode === modes.PAGE || !isSortableByAssetId(assets)) {
      state.viewOrder = pageOrder();
      return state.viewOrder;
    }

    // The contract sorts on the SORT_MODES value itself, so pass the mode through.
    const sorted = sortAssetsByAssetId(assets, state.sortMode);
    if (!Array.isArray(sorted) || sorted.length !== assets.length) {
      state.viewOrder = pageOrder();
      return state.viewOrder;
    }

    const indexByKey = new Map();
    assets.forEach((asset, index) => {
      const key = assetKeyOf(asset);
      if (key && !indexByKey.has(key)) indexByKey.set(key, index);
    });

    const order = [];
    const taken = new Set();
    sorted.forEach((asset) => {
      const index = indexByKey.get(assetKeyOf(asset));
      if (!Number.isInteger(index) || taken.has(index)) return;
      taken.add(index);
      order.push(index);
    });

    state.viewOrder = order.length === assets.length ? order : pageOrder();
    return state.viewOrder;
  }

  function findSortOption(select, value) {
    if (!select || !select.options) return null;
    for (let position = 0; position < select.options.length; position += 1) {
      if (select.options[position].value === value) return select.options[position];
    }
    return null;
  }

  function updateSortAvailability() {
    const select = elements.sortMode;
    if (!select) return;

    const modes = sortModes();
    const hasAssets = state.assets.length > 0;
    const sortable = hasAssets && isSortableByAssetId(state.assets);

    [modes.ID_DESC, modes.ID_ASC].forEach((mode) => {
      const option = findSortOption(select, mode);
      if (option) option.disabled = !sortable;
    });

    select.disabled = !hasAssets;
    if (hasAssets && !sortable) {
      select.title = "Sumber ini tidak menyediakan File ID numerik, jadi pengurutan berdasarkan ID tidak tersedia.";
    } else {
      select.removeAttribute("title");
    }

    if (select.value !== state.sortMode && findSortOption(select, state.sortMode)) {
      select.value = state.sortMode;
    }
  }

  function selectedAssets() {
    if (state.viewOrder.length !== state.assets.length) computeViewOrder();
    return state.viewOrder
      .filter((index) => state.selected.has(index))
      .map((index) => state.assets[index])
      .filter(Boolean);
  }

  function updateReviewStats() {
    const total = state.assets.length;
    const valid = state.assets.filter((a) => a.mediaStatus !== "blocked" && a.mediaUrl).length;
    const blocked = total - valid;

    elements.statTotal.textContent = String(total);
    elements.statValid.textContent = String(valid);
    elements.statBlocked.textContent = String(blocked);
  }

  function updateReviewControls() {
    const total = state.assets.length;
    const selectedCount = state.selected.size;
    elements.reviewCount.textContent = `${selectedCount} / ${total}`;
    elements.selectAll.checked = total > 0 && selectedCount === total;
    elements.selectAll.indeterminate = selectedCount > 0 && selectedCount < total;
    elements.selectAll.disabled = total === 0;
    elements.clearAll.disabled = total === 0;

    const board = elements.scanBoard.value.trim();
    elements.saveButton.disabled = selectedCount === 0 || !board;
    if (elements.sendStudioButton) {
      elements.sendStudioButton.disabled = selectedCount === 0;
    }

    updateReviewStats();
  }

  function formatAssetMeta(asset) {
    const id = asset.sourceAssetId ? `#${asset.sourceAssetId}` : "No ID";
    const src = globalThis.StockPinterestAssets ? globalThis.StockPinterestAssets.sourceLabel(asset.source) : "Asset";
    const type = asset.assetType || "Asset";
    const author = asset.authorName ? ` · by ${asset.authorName}` : "";
    return `${id} · ${src} · ${type}${author}`.trim();
  }

  function isDuplicate(asset, boardName) {
    if (!boardName || !state.exportHistory) return false;
    let key = "";
    if (globalThis.StockPinterestAssets && typeof globalThis.StockPinterestAssets.duplicateKey === "function") {
      key = globalThis.StockPinterestAssets.duplicateKey(asset, boardName);
    } else {
      const id = asset.sourceAssetId || asset.sourceUrl;
      key = `${asset.source || "unknown"}:${id}:${boardName.toLowerCase()}`;
    }
    return Boolean(key && state.exportHistory[key]);
  }

  function renderReview() {
    computeViewOrder();
    elements.assetList.textContent = "";

    // Set Provider Label & Badge
    const provider = state.currentProvider || (state.assets[0] ? {
      label: globalThis.StockPinterestAssets.sourceLabel(state.assets[0].source),
      status: globalThis.StockPinterestAssets.sourceStatus(state.assets[0].source)
    } : null);

    if (provider) {
      elements.sourceTitle.textContent = (provider.label || "MICROSTOCK").toUpperCase();
      const status = String(provider.status || "stable").toLowerCase();
      elements.sourceBadge.textContent = status.toUpperCase();
      elements.sourceBadge.className = `status-badge status-${status}`;
    }

    const currentBoard = elements.scanBoard.value.trim();
    updateAdobeSettingsVisibility();

    state.viewOrder.forEach((index) => {
      const asset = state.assets[index];
      if (!asset) return;
      const isBlocked = asset.mediaStatus === "blocked";
      const hasDuplicate = isDuplicate(asset, currentBoard);

      const row = document.createElement("div");
      row.className = `asset-row${isBlocked ? " is-blocked" : ""}`;
      row.dataset.assetIndex = String(index);

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.selected.has(index);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          state.selected.add(index);
        } else {
          state.selected.delete(index);
        }
        updateReviewControls();
      });

      const image = document.createElement("img");
      image.className = "asset-thumb";
      image.src = asset.previewUrl || asset.imageUrl;
      image.alt = "";
      image.loading = "lazy";
      image.title = "View asset details";
      image.addEventListener("error", () => image.removeAttribute("src"));
      image.addEventListener("click", () => openDetailModal(index));

      const copy = document.createElement("div");
      copy.className = "asset-copy";

      const title = document.createElement("span");
      title.className = "asset-title";
      title.textContent = asset.title || "Microstock asset";
      title.title = "View asset details";
      title.addEventListener("click", () => openDetailModal(index));

      const meta = document.createElement("small");
      meta.className = "asset-meta";
      meta.textContent = formatAssetMeta(asset);

      const tagsRow = document.createElement("div");
      tagsRow.className = "asset-tags-row";

      if (hasDuplicate) {
        const dupBadge = document.createElement("span");
        dupBadge.className = "tag-badge badge-duplicate";
        dupBadge.textContent = "Previously exported";
        tagsRow.appendChild(dupBadge);
      }

      if (isBlocked) {
        const blkBadge = document.createElement("span");
        blkBadge.className = "tag-badge badge-blocked";
        blkBadge.textContent = "Media Blocked";
        tagsRow.appendChild(blkBadge);
      }

      if (Array.isArray(asset.keywords) && asset.keywords.length > 0) {
        const kwBadge = document.createElement("span");
        kwBadge.className = "tag-badge badge-keywords";
        kwBadge.textContent = `${asset.keywords.length} tags`;
        tagsRow.appendChild(kwBadge);
      }

      copy.append(title, meta, tagsRow);

      const actionsGroup = document.createElement("div");
      actionsGroup.className = "asset-actions-group";

      const detailBtn = document.createElement("button");
      detailBtn.type = "button";
      detailBtn.className = "asset-detail-btn";
      detailBtn.textContent = "Details";
      detailBtn.title = "View full asset details";
      detailBtn.addEventListener("click", () => openDetailModal(index));

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "asset-edit-btn";
      editBtn.textContent = "Edit";
      editBtn.title = "Edit asset metadata";
      editBtn.addEventListener("click", () => openEditModal(index));

      actionsGroup.append(detailBtn, editBtn);

      row.append(checkbox, image, copy, actionsGroup);
      elements.assetList.appendChild(row);
    });

    if (elements.scanBoard.value !== state.boardName) {
      elements.scanBoard.value = state.boardName;
    }
    updateReviewControls();
  }

  function updateDuplicateBadges() {
    const currentBoard = elements.scanBoard.value.trim();
    const rows = elements.assetList.querySelectorAll(".asset-row");
    rows.forEach((row) => {
      const index = Number(row.dataset.assetIndex);
      if (!Number.isInteger(index) || index < 0 || index >= state.assets.length) return;
      const asset = state.assets[index];
      if (!asset) return;
      const tagsRow = row.querySelector(".asset-tags-row");
      if (!tagsRow) return;
      const dupBadge = tagsRow.querySelector(".badge-duplicate");
      const hasDuplicate = isDuplicate(asset, currentBoard);

      if (hasDuplicate && !dupBadge) {
        const newBadge = document.createElement("span");
        newBadge.className = "tag-badge badge-duplicate";
        newBadge.textContent = "Previously exported";
        tagsRow.prepend(newBadge);
      } else if (!hasDuplicate && dupBadge) {
        dupBadge.remove();
      }
    });
  }

  function openDetailModal(index) {
    const asset = state.assets[index];
    if (!asset) return;

    state.detailIndex = index;

    // Image & Status
    const imgSrc = asset.previewUrl || asset.imageUrl || asset.mediaUrl || "";
    elements.detailImage.src = imgSrc;
    elements.detailImage.alt = asset.title || "";

    const isBlocked = asset.mediaStatus === "blocked";
    elements.detailMediaBadge.textContent = isBlocked ? "MEDIA BLOCKED" : "MEDIA READY";
    elements.detailMediaBadge.className = `detail-media-badge${isBlocked ? " is-blocked" : ""}`;

    // Title & Metadata
    elements.detailTitleVal.textContent = asset.title || "-";
    elements.detailMetaVal.textContent = formatAssetMeta(asset);

    // Link
    const targetUrl = asset.sourceUrl || "";
    if (targetUrl) {
      elements.detailLinkVal.textContent = targetUrl;
      elements.detailLinkVal.href = targetUrl;
      elements.detailOpenWeb.href = targetUrl;
      elements.detailOpenWeb.style.display = "inline-flex";
    } else {
      elements.detailLinkVal.textContent = "Not available";
      elements.detailLinkVal.removeAttribute("href");
      elements.detailOpenWeb.style.display = "none";
    }

    // Description
    if (asset.description) {
      elements.detailDescVal.textContent = asset.description;
      elements.detailDescRow.hidden = false;
    } else {
      elements.detailDescRow.hidden = true;
    }

    // Keywords
    elements.detailTagsWrap.textContent = "";
    if (Array.isArray(asset.keywords) && asset.keywords.length > 0) {
      asset.keywords.forEach((kw) => {
        const chip = document.createElement("span");
        chip.className = "tag-badge badge-keywords";
        chip.textContent = kw;
        elements.detailTagsWrap.appendChild(chip);
      });
      elements.detailKeywordsRow.hidden = false;
    } else {
      elements.detailKeywordsRow.hidden = true;
    }

    if (typeof elements.detailModal.showModal === "function") {
      elements.detailModal.showModal();
    } else {
      elements.detailModal.hidden = false;
    }
  }

  function closeDetailModal() {
    if (typeof elements.detailModal.close === "function") {
      elements.detailModal.close();
    } else {
      elements.detailModal.hidden = true;
    }
    state.detailIndex = null;
  }

  function openEditModal(index) {
    const asset = state.assets[index];
    if (!asset) return;

    state.editingIndex = index;
    elements.editTitle.value = asset.title || "";
    elements.editDesc.value = asset.description || "";
    elements.editKeywords.value = Array.isArray(asset.keywords) ? asset.keywords.join(", ") : "";

    updateCharCounts();
    if (typeof elements.editModal.showModal === "function") {
      elements.editModal.showModal();
    } else {
      elements.editModal.hidden = false;
    }
  }

  function closeEditModal() {
    if (typeof elements.editModal.close === "function") {
      elements.editModal.close();
    } else {
      elements.editModal.hidden = true;
    }
    state.editingIndex = null;
  }

  function updateCharCounts() {
    const titleLen = elements.editTitle.value.length;
    const descLen = elements.editDesc.value.length;
    elements.titleCount.textContent = `${titleLen} / 100`;
    elements.descCount.textContent = `${descLen} / 500`;
  }

  function saveEditedAsset() {
    if (state.editingIndex === null || !state.assets[state.editingIndex]) {
      closeEditModal();
      return;
    }

    const current = state.assets[state.editingIndex];
    const newTitle = elements.editTitle.value.trim() || current.title;
    const newDesc = elements.editDesc.value.trim();
    const rawKeywords = elements.editKeywords.value.split(/[,;]+/);

    const updated = globalThis.StockPinterestAssets.normalizeAsset({
      ...current,
      title: newTitle,
      description: newDesc,
      keywords: rawKeywords
    });

    state.assets[state.editingIndex] = updated;
    closeEditModal();
    renderReview();
  }

  function sendMessageToTab(message) {
    return new Promise((resolve, reject) => {
      if (!state.activeTab || !state.activeTab.id) {
        reject(new Error("No active tab is available."));
        return;
      }
      chrome.tabs.sendMessage(state.activeTab.id, message, (response) => {
        if (chrome.runtime.lastError) {
          const errMsg = chrome.runtime.lastError.message || "";
          if (errMsg.includes("Receiving end does not exist") || errMsg.includes("Could not establish connection")) {
            reject(new Error("Refresh this page (Cmd+R or F5), then click Scan again."));
            return;
          }
          reject(new Error(errMsg));
          return;
        }
        if (!response || response.ok === false) {
          reject(new Error(response && response.error ? response.error.message : "The microstock page did not respond."));
          return;
        }
        resolve(response);
      });
    });
  }

  async function scan() {
    showNotice("");
    showEmptyStatus("");
    state.activeTab = await getActiveTab();
    const provider = getProviderForTab(state.activeTab);
    if (!provider) {
      showEmptyStatus("Open a supported portfolio, creator, listing, or asset page first.");
      return;
    }

    state.currentProvider = provider;
    setLoading(elements.emptyScanButton, true, "Scanning");

    try {
      const settings = await StockPinterestStorage.getSettings();
      const response = await sendMessageToTab({ action: "SCAN_STOCK_ASSETS", settings });
      const rawAssets = Array.isArray(response.assets) ? response.assets : [];
      state.assets = rawAssets.map((a) => globalThis.StockPinterestAssets.normalizeAsset(a, { source: provider.id }));

      if (!state.assets.length) {
        showEmptyStatus(`No ${provider.label || "microstock"} assets were found on this page.`);
        return;
      }

      state.exportHistory = await StockPinterestStorage.getExportHistory();
      // Select all non-blocked assets by default
      state.selected = new Set(
        state.assets
          .map((asset, index) => (asset.mediaStatus !== "blocked" ? index : null))
          .filter((val) => val !== null)
      );

      state.boardName = settings.csvBoardName || "";
      computeViewOrder();
      updateSortAvailability();
      renderReview();
      showView("review");
    } catch (error) {
      showEmptyStatus(error && error.message ? error.message : "The scan failed. Refresh the source page and try again.");
    } finally {
      setLoading(elements.emptyScanButton, false, "Scan");
    }
  }

  async function sendToStudio(fromSavedView = false) {
    showNotice("");
    showStudioOpenBar("");

    let assetsToSend = [];
    if (fromSavedView) {
      computeViewOrder();
      assetsToSend = state.viewOrder.map((index) => state.assets[index]).filter(Boolean);
    } else {
      assetsToSend = selectedAssets();
    }

    if (!assetsToSend.length) {
      showNotice("Select at least one asset to send to Adobe Stock Studio.");
      return;
    }

    const baseUrl = getStudioBaseUrl();
    const targetBtn = fromSavedView ? elements.savedSendStudioButton : elements.sendStudioButton;
    const idleLabel = "Send to Studio";
    const boardName = (elements.scanBoard && elements.scanBoard.value.trim()) || state.boardName || "";
    const contribId = elements.adobeContributorId ? elements.adobeContributorId.value.trim() : "";
    const contribUser = elements.adobeContributorUsername ? elements.adobeContributorUsername.value.trim() : "";

    setLoading(targetBtn, true, "Sending...");
    try {
      const settings = await StockPinterestStorage.saveSettings({
        ...(boardName ? { csvBoardName: boardName } : {}),
        adobeContributorId: contribId,
        adobeContributorUsername: contribUser,
        studioUrl: baseUrl
      });
      const migratedAssets = assetsToSend.map((asset) => {
        return StockPinterestStorage.migrateAdobeAssetSourceUrl(asset, settings);
      });
      const sourceId = (state.currentProvider && state.currentProvider.id) || (migratedAssets[0] && migratedAssets[0].source) || "";
      const pageUrl = (state.activeTab && state.activeTab.url) || "";

      const res = await fetch(`${baseUrl}/api/pinterest/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: sourceId,
          page_url: pageUrl,
          board_name: boardName,
          adobe_contributor_id: contribId,
          adobe_contributor_username: contribUser,
          assets: migratedAssets
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error((data && data.error) || `HTTP ${res.status}`);
      }
      if (elements.studioStatusPill) {
        elements.studioStatusPill.textContent = "Studio: Online";
        elements.studioStatusPill.classList.remove("is-offline");
        elements.studioStatusPill.classList.add("is-online");
      }
      showStudioOpenBar(`Sent ${migratedAssets.length} ${migratedAssets.length === 1 ? "asset" : "assets"} to Adobe Stock Studio`, baseUrl);
    } catch (_error) {
      if (elements.studioStatusPill) {
        elements.studioStatusPill.textContent = "Studio: Offline";
        elements.studioStatusPill.classList.remove("is-online");
        elements.studioStatusPill.classList.add("is-offline");
      }
      showNotice(`Could not reach Studio at ${baseUrl}. Start run.bat or use Create CSV offline.`);
    } finally {
      setLoading(targetBtn, false, idleLabel);
      if (!fromSavedView) updateReviewControls();
    }
  }

  async function saveSelection() {
    const assets = selectedAssets();
    const boardName = elements.scanBoard.value.trim();
    if (!assets.length) {
      resetToEmpty();
      return;
    }
    if (!boardName) {
      showNotice("Enter a Pinterest board name.");
      elements.scanBoard.focus();
      return;
    }

    // Check for blocked assets in selection
    const blockedCount = assets.filter((a) => a.mediaStatus === "blocked").length;
    if (blockedCount > 0) {
      showNotice(`${blockedCount} blocked ${blockedCount === 1 ? "asset" : "assets"} will not be included in the CSV.`);
    }

    setLoading(elements.saveButton, true, "Saving");
    try {
      const settings = await StockPinterestStorage.saveSettings({
        csvBoardName: boardName,
        adobeContributorId: elements.adobeContributorId.value.trim(),
        adobeContributorUsername: elements.adobeContributorUsername.value.trim()
      });
      const migratedAssets = assets.map((asset) => {
        return StockPinterestStorage.migrateAdobeAssetSourceUrl(asset, settings);
      });
      state.assets = await StockPinterestStorage.saveScannedAssets(migratedAssets);
      state.selected = new Set(state.assets.map((_asset, index) => index));
      // The saved array comes back in selection order, so re-derive the view order
      // from the active sort mode instead of assuming page order.
      computeViewOrder();
      updateSortAvailability();
      state.boardName = boardName;
      elements.savedSummary.textContent = `${state.assets.length} ${state.assets.length === 1 ? "asset" : "assets"} ready for ${state.boardName}`;
      showNotice("");
      showView("saved");
    } catch (_error) {
      showNotice("The selected assets could not be saved.");
    } finally {
      setLoading(elements.saveButton, false, "Save selection");
      updateReviewControls();
    }
  }

  function setDownloadLink() {
    if (state.downloadUrl) {
      URL.revokeObjectURL(state.downloadUrl);
    }
    const blob = new Blob(["\uFEFF", state.csvText], { type: "text/csv;charset=utf-8" });
    state.downloadUrl = URL.createObjectURL(blob);
    elements.downloadLink.href = state.downloadUrl;
    elements.downloadLink.download = `pinterest-assets-${new Date().toISOString().slice(0, 10)}.csv`;
  }

  async function generateCsv() {
    if (!state.assets.length) {
      resetToEmpty();
      return;
    }

    const settings = await StockPinterestStorage.getSettings();
    const migratedAssets = state.assets.map((asset) => {
      return StockPinterestStorage.migrateAdobeAssetSourceUrl(asset, settings);
    });
    const exportableAssets = migratedAssets.filter((asset) => {
      return asset.mediaStatus !== "blocked" && Boolean(asset.mediaUrl);
    });

    if (!exportableAssets.length) {
      showNotice("No assets with a valid media URL are available for the Pinterest CSV.");
      showView("review");
      return;
    }

    showView("loading");
    await wait(800);

    state.assets = migratedAssets;
    await StockPinterestStorage.saveScannedAssets(state.assets);
    computeViewOrder();
    updateSortAvailability();
    state.csvText = StockPinterestCsv.buildCsv(exportableAssets, state.boardName);
    elements.csvSummary.textContent = `${exportableAssets.length} ${exportableAssets.length === 1 ? "asset" : "assets"} · ${state.boardName}`;

    // Record export history to prevent duplicates
    await StockPinterestStorage.recordExportHistory(exportableAssets, state.boardName);
    state.exportHistory = await StockPinterestStorage.getExportHistory();

    setDownloadLink();
    showView("csv");
  }

  function backToReview() {
    state.selected = new Set(state.assets.map((_asset, index) => index));
    computeViewOrder();
    updateSortAvailability();
    renderReview();
    showNotice("");
    showView("review");
  }

  async function resetToEmpty() {
    await StockPinterestStorage.clearScannedAssets();
    state.assets = [];
    state.selected.clear();
    state.viewOrder = [];
    updateSortAvailability();
    state.csvText = "";
    state.boardName = "";
    elements.scanBoard.value = "";
    elements.emptyStatus.hidden = true;
    showNotice("");
    showStudioOpenBar("");
    showView("empty");
  }

  async function loadStoredState() {
    state.exportHistory = await StockPinterestStorage.getExportHistory();
    state.assets = await StockPinterestStorage.getScannedAssets();
    const settings = await StockPinterestStorage.getSettings();
    state.boardName = settings.csvBoardName || "";
    state.adobeContributorId = settings.adobeContributorId || "";
    state.adobeContributorUsername = settings.adobeContributorUsername || "";
    state.selected = new Set(state.assets.map((_asset, index) => index));
    computeViewOrder();
    updateSortAvailability();

    if (!state.assets.length) {
      showView("empty");
      return;
    }

    if (!state.boardName) {
      renderReview();
      showView("review");
      return;
    }

    elements.savedSummary.textContent = `${state.assets.length} ${state.assets.length === 1 ? "asset" : "assets"} ready for ${state.boardName}`;
    showView("saved");
  }

  async function initContributorSettings() {
    const settings = await StockPinterestStorage.getSettings();
    elements.adobeContributorId.value = settings.adobeContributorId || "";
    elements.adobeContributorUsername.value = settings.adobeContributorUsername || "";
    state.studioUrl = settings.studioUrl || "http://127.0.0.1:8765";
    if (elements.studioUrlInput) {
      elements.studioUrlInput.value = state.studioUrl;
    }
    updateStudioLinks();
    updateAdobeSettingsVisibility();
  }

  function updateAdobeSettingsVisibility() {
    if (!elements.adobeSettingsSection) return;
    const isAdobe = state.currentProvider && state.currentProvider.id === "adobe" ||
      state.assets.some((a) => a.source === "adobe");
    elements.adobeSettingsSection.hidden = !isAdobe;
  }

  async function saveAdobeContributorSettings() {
    if (!elements.adobeContributorId || !elements.adobeContributorUsername) return;
    await StockPinterestStorage.saveSettings({
      adobeContributorId: elements.adobeContributorId.value.trim(),
      adobeContributorUsername: elements.adobeContributorUsername.value.trim()
    });
  }

  async function init() {
    elements.notice = byId("notice");
    elements.emptyView = byId("empty-view");
    elements.reviewView = byId("review-view");
    elements.savedView = byId("saved-view");
    elements.loadingView = byId("loading-view");
    elements.csvView = byId("csv-view");

    elements.sourceTitle = byId("source-title");
    elements.sourceBadge = byId("source-badge");
    elements.statTotal = byId("stat-total");
    elements.statValid = byId("stat-valid");
    elements.statBlocked = byId("stat-blocked");

    elements.emptyStatus = byId("empty-status");
    elements.emptyScanButton = byId("empty-scan-button");
    elements.reviewEyebrow = byId("review-eyebrow");
    elements.reviewCount = byId("review-count");
    elements.selectAll = byId("select-all");
    elements.clearAll = byId("clear-all");
    elements.assetList = byId("asset-list");
    elements.sortMode = byId("sort-mode");
    elements.scanBoard = byId("scan-board");
    elements.boardHint = byId("board-hint");
    elements.saveButton = byId("save-button");
    elements.sendStudioButton = byId("send-studio-button");
    elements.studioStatusPill = byId("studio-status-pill");
    elements.studioOpenBar = byId("studio-open-bar");
    elements.studioOpenMsg = byId("studio-open-msg");
    elements.studioOpenLink = byId("studio-open-link");
    elements.studioOpenDirect = byId("studio-open-direct");
    elements.studioUrlInput = byId("studio-url-input");
    elements.adobeSettingsSection = byId("adobe-settings-section");
    elements.adobeContributorId = byId("adobe-contributor-id");
    elements.adobeContributorUsername = byId("adobe-contributor-username");

    elements.detailModal = byId("detail-modal");
    elements.detailCloseBtn = byId("detail-close-btn");
    elements.detailImage = byId("detail-image");
    elements.detailMediaBadge = byId("detail-media-badge");
    elements.detailTitleVal = byId("detail-title-val");
    elements.detailMetaVal = byId("detail-meta-val");
    elements.detailLinkVal = byId("detail-link-val");
    elements.detailDescRow = byId("detail-desc-row");
    elements.detailDescVal = byId("detail-desc-val");
    elements.detailKeywordsRow = byId("detail-keywords-row");
    elements.detailTagsWrap = byId("detail-tags-wrap");
    elements.detailOpenWeb = byId("detail-open-web");
    elements.detailEditBtn = byId("detail-edit-btn");
    elements.detailDoneBtn = byId("detail-done-btn");

    elements.editModal = byId("edit-modal");
    elements.editForm = byId("edit-form");
    elements.editTitle = byId("edit-title");
    elements.editDesc = byId("edit-desc");
    elements.editKeywords = byId("edit-keywords");
    elements.titleCount = byId("title-count");
    elements.descCount = byId("desc-count");
    elements.editCancel = byId("edit-cancel");
    elements.editSave = byId("edit-save");

    elements.savedSummary = byId("saved-summary");
    elements.savedBackButton = byId("saved-back-button");
    elements.savedSendStudioButton = byId("saved-send-studio-button");
    elements.continueButton = byId("continue-button");

    elements.csvBackButton = byId("csv-back-button");
    elements.csvSummary = byId("csv-summary");
    elements.downloadLink = byId("download-link");

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      state.activeTab = tabs && tabs[0] ? tabs[0] : null;
    });

    elements.emptyScanButton.addEventListener("click", scan);
    elements.selectAll.addEventListener("change", () => {
      if (elements.selectAll.checked) {
        state.selected = new Set(state.assets.map((_asset, index) => index));
      } else {
        state.selected.clear();
      }
      renderReview();
    });
    elements.clearAll.addEventListener("click", resetToEmpty);
    if (elements.sortMode) {
      elements.sortMode.addEventListener("change", () => {
        const modes = sortModes();
        const requested = elements.sortMode.value;
        const isIdMode = requested === modes.ID_DESC || requested === modes.ID_ASC;
        // A stale or unusable choice falls back to page order instead of showing a
        // mode that is not in effect.
        state.sortMode = isIdMode && isSortableByAssetId(state.assets) ? requested : modes.PAGE;
        computeViewOrder();
        updateSortAvailability();
        renderReview();
      });
    }
    elements.scanBoard.addEventListener("input", () => {
      state.boardName = elements.scanBoard.value;
      updateReviewControls();
      updateDuplicateBadges();
    });
    if (elements.adobeContributorId) {
      elements.adobeContributorId.addEventListener("change", saveAdobeContributorSettings);
    }
    if (elements.adobeContributorUsername) {
      elements.adobeContributorUsername.addEventListener("change", saveAdobeContributorSettings);
    }
    elements.saveButton.addEventListener("click", saveSelection);
    if (elements.sendStudioButton) {
      elements.sendStudioButton.addEventListener("click", () => sendToStudio(false));
    }
    if (elements.savedSendStudioButton) {
      elements.savedSendStudioButton.addEventListener("click", () => sendToStudio(true));
    }
    if (elements.studioUrlInput) {
      elements.studioUrlInput.addEventListener("change", saveStudioUrlSetting);
    }
    elements.continueButton.addEventListener("click", generateCsv);
    elements.savedBackButton.addEventListener("click", backToReview);
    elements.csvBackButton.addEventListener("click", backToReview);

    elements.detailCloseBtn.addEventListener("click", closeDetailModal);
    elements.detailDoneBtn.addEventListener("click", closeDetailModal);
    elements.detailEditBtn.addEventListener("click", () => {
      const idx = state.detailIndex;
      closeDetailModal();
      if (idx !== null) openEditModal(idx);
    });

    elements.editTitle.addEventListener("input", updateCharCounts);
    elements.editDesc.addEventListener("input", updateCharCounts);
    elements.editCancel.addEventListener("click", closeEditModal);
    elements.editSave.addEventListener("click", saveEditedAsset);

    await initContributorSettings();
    await loadStoredState();
    updateAdobeSettingsVisibility();
    checkStudioHealth();
  }

  window.addEventListener("unload", () => {
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
  });

  document.addEventListener("DOMContentLoaded", () => {
    init().catch(() => showNotice("The extension could not be loaded."));
  });
})();
