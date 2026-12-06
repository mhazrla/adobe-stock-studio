(function (scope) {
  "use strict";

  const STORAGE_KEYS = Object.freeze({
    SETTINGS: "settings",
    SCANNED_ASSETS: "scannedAssets",
    EXPORT_HISTORY: "exportHistory"
  });

  const DEFAULT_SETTINGS = Object.freeze({
    csvBoardName: "",
    adobeContributorId: "",
    adobeContributorUsername: "",
    studioUrl: "http://127.0.0.1:8765"
  });

  function getStorage(keys) {
    return chrome.storage.local.get(keys);
  }

  function setStorage(values) {
    return chrome.storage.local.set(values);
  }

  function normalizeSettings(value) {
    const settings = value && typeof value === "object" ? value : {};
    const rawStudioUrl = settings.studioUrl ? String(settings.studioUrl).trim().replace(/\/+$/, "") : "";
    return {
      ...DEFAULT_SETTINGS,
      ...settings,
      csvBoardName: settings.csvBoardName ? String(settings.csvBoardName).trim() : "",
      adobeContributorId: settings.adobeContributorId
        ? String(settings.adobeContributorId).trim()
        : DEFAULT_SETTINGS.adobeContributorId,
      adobeContributorUsername: settings.adobeContributorUsername
        ? String(settings.adobeContributorUsername).trim()
        : DEFAULT_SETTINGS.adobeContributorUsername,
      studioUrl: rawStudioUrl || DEFAULT_SETTINGS.studioUrl
    };
  }

  function normalizeScannedAsset(asset) {
    if (asset && typeof asset === "object" && scope.StockPinterestAssets) {
      return scope.StockPinterestAssets.normalizeAsset(asset);
    }
    const value = asset && typeof asset === "object" ? asset : {};
    return {
      source: String(value.source || "microstock"),
      sourceAssetId: String(value.sourceAssetId || value.contentId || ""),
      title: String(value.title || "Microstock asset"),
      imageUrl: String(value.imageUrl || ""),
      previewUrl: String(value.previewUrl || value.imageUrl || ""),
      mediaUrl: String(value.mediaUrl || value.imageUrl || ""),
      mediaStatus: String(value.mediaStatus || "ready"),
      sourceUrl: String(value.sourceUrl || value.detailUrl || ""),
      assetType: String(value.assetType || "Asset"),
      description: String(value.description || ""),
      keywords: Array.isArray(value.keywords) ? value.keywords : [],
      authorName: String(value.authorName || ""),
      attribution: String(value.attribution || ""),
      scanWarnings: Array.isArray(value.scanWarnings) ? value.scanWarnings : [],
      orderKey: Number(value.orderKey) || 0
    };
  }

  async function getSettings() {
    const result = await getStorage(STORAGE_KEYS.SETTINGS);
    return normalizeSettings(result[STORAGE_KEYS.SETTINGS]);
  }

  async function saveSettings(partialSettings) {
    const current = await getSettings();
    const next = normalizeSettings({ ...current, ...(partialSettings || {}) });
    await setStorage({ [STORAGE_KEYS.SETTINGS]: next });
    return next;
  }

  function extractLocaleFromAdobeUrl(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      const segments = url.pathname.split("/").filter(Boolean);
      if (!segments.length) return "";
      const first = segments[0].toLowerCase();
      if (first === "contributor" || first === "images") return "";
      if (/^[a-z]{2}(-[a-z]{2})?$/i.test(first)) return first.toLowerCase();
      return "";
    } catch (_error) {
      return "";
    }
  }

  function extractAdobeAssetId(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      const queryAssetId = String(url.searchParams.get("asset_id") || "").trim();
      if (/^\d+$/.test(queryAssetId)) return queryAssetId;
      const segments = url.pathname.split("/").filter(Boolean);
      const last = segments[segments.length - 1] || "";
      const cleaned = last.split("?")[0].split("#")[0];
      return /^\d+$/.test(cleaned) ? cleaned : "";
    } catch (_error) {
      return "";
    }
  }

  function buildAdobeContributorUrl(locale, contributorId, username, assetId) {
    const id = String(contributorId || "").trim();
    const name = String(username || "").trim();
    const aid = String(assetId || "").trim();
    if (!id || !name || !aid) return "";
    const prefix = locale ? `/${locale}` : "";
    return `https://stock.adobe.com${prefix}/contributor/${encodeURIComponent(id)}/${encodeURIComponent(name)}?asset_id=${encodeURIComponent(aid)}`;
  }

  function migrateAdobeAssetSourceUrl(asset, settings) {
    if (!asset || asset.source !== "adobe") return asset;
    const contributorId = settings && String(settings.adobeContributorId || "").trim();
    const contributorUsername = settings && String(settings.adobeContributorUsername || "").trim();
    if (!contributorId || !contributorUsername) return asset;
    const sourceUrl = String(asset.sourceUrl || "");
    if (!sourceUrl) return asset;
    try {
      const parsed = new URL(sourceUrl);
      if (!/(^|\.)stock\.adobe\.com$/i.test(parsed.hostname)) return asset;
      if (!/\/(?:images|contributor)\//i.test(parsed.pathname)) return asset;
    } catch (_error) {
      return asset;
    }
    const locale = extractLocaleFromAdobeUrl(sourceUrl);
    const assetId = asset.sourceAssetId || extractAdobeAssetId(sourceUrl);
    if (!assetId) return asset;
    const migrated = buildAdobeContributorUrl(locale, contributorId, contributorUsername, assetId);
    if (!migrated || migrated === sourceUrl) return asset;
    return { ...asset, sourceUrl: migrated };
  }

  async function getScannedAssets() {
    const result = await getStorage(STORAGE_KEYS.SCANNED_ASSETS);
    const raw = Array.isArray(result[STORAGE_KEYS.SCANNED_ASSETS])
      ? result[STORAGE_KEYS.SCANNED_ASSETS].map(normalizeScannedAsset).filter((asset) => asset.imageUrl || asset.previewUrl)
      : [];
    if (!raw.length) return raw;
    const settings = await getSettings();
    const hasContributor = Boolean(String(settings.adobeContributorId || "").trim() && String(settings.adobeContributorUsername || "").trim());
    if (!hasContributor) return raw;
    let changed = false;
    const migrated = raw.map((asset) => {
      const next = migrateAdobeAssetSourceUrl(asset, settings);
      if (next !== asset) changed = true;
      return next;
    });
    if (changed) {
      await setStorage({ [STORAGE_KEYS.SCANNED_ASSETS]: migrated });
    }
    return migrated;
  }

  async function saveScannedAssets(assets) {
    const normalized = Array.isArray(assets)
      ? assets.map(normalizeScannedAsset).filter((asset) => asset.imageUrl || asset.previewUrl)
      : [];
    await setStorage({ [STORAGE_KEYS.SCANNED_ASSETS]: normalized });
    return normalized;
  }

  async function clearScannedAssets() {
    await setStorage({ [STORAGE_KEYS.SCANNED_ASSETS]: [] });
  }

  async function getExportHistory() {
    const result = await getStorage(STORAGE_KEYS.EXPORT_HISTORY);
    return result[STORAGE_KEYS.EXPORT_HISTORY] && typeof result[STORAGE_KEYS.EXPORT_HISTORY] === "object"
      ? result[STORAGE_KEYS.EXPORT_HISTORY]
      : {};
  }

  async function recordExportHistory(assets, boardName) {
    if (!Array.isArray(assets) || !assets.length || !boardName) return;
    const history = await getExportHistory();
    const timestamp = Date.now();

    assets.forEach((asset) => {
      let key = "";
      if (scope.StockPinterestAssets && typeof scope.StockPinterestAssets.duplicateKey === "function") {
        key = scope.StockPinterestAssets.duplicateKey(asset, boardName);
      } else {
        const id = asset.sourceAssetId || asset.sourceUrl;
        key = `${asset.source || "unknown"}:${id}:${String(boardName).toLowerCase()}`;
      }
      if (key) {
        history[key] = timestamp;
      }
    });

    await setStorage({ [STORAGE_KEYS.EXPORT_HISTORY]: history });
    return history;
  }

  async function isPreviouslyExported(asset, boardName) {
    if (!asset || !boardName) return false;
    const history = await getExportHistory();
    let key = "";
    if (scope.StockPinterestAssets && typeof scope.StockPinterestAssets.duplicateKey === "function") {
      key = scope.StockPinterestAssets.duplicateKey(asset, boardName);
    } else {
      const id = asset.sourceAssetId || asset.sourceUrl;
      key = `${asset.source || "unknown"}:${id}:${String(boardName).toLowerCase()}`;
    }
    return Boolean(key && history[key]);
  }

  async function clearExportHistory() {
    await setStorage({ [STORAGE_KEYS.EXPORT_HISTORY]: {} });
  }

  scope.StockPinterestStorage = Object.freeze({
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    getSettings,
    saveSettings,
    getScannedAssets,
    saveScannedAssets,
    clearScannedAssets,
    getExportHistory,
    recordExportHistory,
    isPreviouslyExported,
    clearExportHistory,
    extractLocaleFromAdobeUrl,
    extractAdobeAssetId,
    buildAdobeContributorUrl,
    migrateAdobeAssetSourceUrl
  });
})(globalThis);
