(function (scope) {
  "use strict";

  const SOURCE_LABELS = Object.freeze({
    adobe: "Adobe Stock",
    dreamstime: "Dreamstime",
    shutterstock: "Shutterstock",
    "123rf": "123RF",
    depositphotos: "Depositphotos",
    freepik: "Freepik",
    vecteezy: "Vecteezy",
    canva: "Canva"
  });

  const SOURCE_STATUS = Object.freeze({
    adobe: "stable",
    dreamstime: "stable",
    shutterstock: "beta",
    "123rf": "beta",
    depositphotos: "beta",
    freepik: "experimental",
    vecteezy: "experimental",
    canva: "beta"
  });

  const MEDIA_STATUS = Object.freeze({
    READY: "ready",
    UNKNOWN: "unknown",
    BLOCKED: "blocked"
  });

  const SORT_MODES = Object.freeze({
    PAGE: "page",
    ID_DESC: "id-desc",
    ID_ASC: "id-asc"
  });

  const NUMERIC_ASSET_ID = /^\d+$/;

  function asString(value) {
    return value === null || value === undefined ? "" : String(value).trim();
  }

  function toHttpsUrl(value, baseUrl) {
    const raw = asString(value);
    if (!raw) return "";
    try {
      const url = new URL(raw, baseUrl || undefined);
      if (url.protocol === "http:") {
        url.protocol = "https:";
      }
      if (url.protocol !== "https:") return "";
      return url.href;
    } catch (_error) {
      return "";
    }
  }

  function sourceLabel(source) {
    const id = asString(source).toLowerCase();
    return SOURCE_LABELS[id] || (id ? id : "Microstock");
  }

  function sourceStatus(source) {
    const id = asString(source).toLowerCase();
    return SOURCE_STATUS[id] || "experimental";
  }

  function normalizeKeywords(input) {
    let list = [];
    if (Array.isArray(input)) {
      list = input;
    } else if (typeof input === "string") {
      list = input.split(/[,;\n\t|]+/);
    }
    const seen = new Set();
    const result = [];

    list.forEach((item) => {
      const cleaned = asString(item)
        .toLowerCase()
        .replace(/^#+/, "")
        .replace(/["'\r\n]/g, "")
        .replace(/[!?,;.:]+$/g, "")
        .replace(/^[!?,;.:]+/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!cleaned || cleaned.length < 2) return;
      if (cleaned.length > 50) return;
      if (seen.has(cleaned)) return;
      seen.add(cleaned);
      result.push(cleaned);
    });

    return result;
  }

  function normalizeMediaStatus(status, mediaUrl) {
    const s = asString(status).toLowerCase();
    if (s === MEDIA_STATUS.READY || s === MEDIA_STATUS.BLOCKED || s === MEDIA_STATUS.UNKNOWN) {
      return s;
    }
    if (!mediaUrl) return MEDIA_STATUS.UNKNOWN;
    if (/^(data:|blob:)/i.test(mediaUrl)) return MEDIA_STATUS.BLOCKED;
    return MEDIA_STATUS.READY;
  }

  function normalizeAsset(input, defaults) {
    const asset = input && typeof input === "object" ? input : {};
    const fallback = defaults && typeof defaults === "object" ? defaults : {};
    const source = asString(asset.source || fallback.source).toLowerCase();
    const sourceAssetId = asString(
      asset.sourceAssetId ||
      asset.contentId ||
      asset.content_id ||
      asset.assetId ||
      asset.asset_id ||
      asset.id ||
      fallback.sourceAssetId
    );

    const imageUrl = toHttpsUrl(
      asset.imageUrl || asset.image_url || asset.thumbnailUrl || asset.thumbnail_url || fallback.imageUrl,
      fallback.baseUrl
    );

    const previewUrl = toHttpsUrl(
      asset.previewUrl || asset.preview_url || asset.imageUrl || asset.image_url || fallback.previewUrl || imageUrl,
      fallback.baseUrl
    );

    const mediaUrlCandidate = toHttpsUrl(
      asset.mediaUrl || asset.media_url || asset.originalUrl || asset.contentUrl || asset.imageUrl || fallback.mediaUrl,
      fallback.baseUrl
    );

    const sourceUrl = toHttpsUrl(
      asset.sourceUrl || asset.detailUrl || asset.detail_url || asset.contentUrl || asset.content_url || fallback.sourceUrl,
      fallback.baseUrl
    );

    const mediaStatus = normalizeMediaStatus(
      asset.mediaStatus || asset.media_status || fallback.mediaStatus,
      mediaUrlCandidate
    );

    const authorName = asString(
      asset.authorName ||
      asset.author_name ||
      asset.author ||
      asset.contributor ||
      asset.creator ||
      fallback.authorName ||
      fallback.attribution
    );

    const attribution = asString(
      asset.attribution ||
      fallback.attribution ||
      (authorName ? `${authorName} on ${sourceLabel(source)}` : sourceLabel(source))
    );

    const rawKeywords = asset.keywords || fallback.keywords || [];
    const keywords = normalizeKeywords(rawKeywords);

    const scanWarnings = Array.isArray(asset.scanWarnings)
      ? [...asset.scanWarnings]
      : Array.isArray(fallback.scanWarnings)
        ? [...fallback.scanWarnings]
        : [];

    if (!mediaUrlCandidate || mediaStatus === MEDIA_STATUS.BLOCKED) {
      if (!scanWarnings.includes("The media URL is unavailable or protected.")) {
        scanWarnings.push("The media URL is unavailable or protected.");
      }
    }

    const title = asString(asset.title || asset.name || asset.headline || fallback.title) || `${sourceLabel(source)} asset`;
    const description = asString(asset.description || asset.caption || fallback.description);
    const assetType = asString(asset.assetType || asset.asset_type || asset.type || fallback.assetType) || "Asset";

    return {
      source,
      sourceAssetId,
      title,
      sourceUrl,
      imageUrl: imageUrl || previewUrl || mediaUrlCandidate,
      previewUrl: previewUrl || imageUrl || mediaUrlCandidate,
      mediaUrl: mediaUrlCandidate,
      mediaStatus,
      assetType,
      description,
      keywords,
      authorName,
      attribution,
      scanWarnings,
      orderKey: Number(asset.orderKey ?? asset.order_key ?? fallback.orderKey) || 0
    };
  }

  // Returns the numeric value of an asset's sourceAssetId, or NaN when the
  // asset is missing, blank, or non-numeric (e.g. Canva "EAHTdHfCiBo").
  function toNumericAssetId(asset) {
    if (!asset || typeof asset !== "object") return NaN;
    const raw = asString(asset.sourceAssetId);
    if (!NUMERIC_ASSET_ID.test(raw)) return NaN;
    return Number(raw);
  }

  // True when at least one asset in the array has a numeric sourceAssetId.
  // Non-array or empty input returns false.
  function isSortableByAssetId(assets) {
    if (!Array.isArray(assets) || assets.length === 0) return false;
    return assets.some((asset) => !Number.isNaN(toNumericAssetId(asset)));
  }

  function readOrderKey(asset) {
    if (!asset || typeof asset !== "object") return 0;
    const value = Number(asset.orderKey ?? asset.order_key);
    return Number.isFinite(value) ? value : 0;
  }

  function comparePageOrder(a, b) {
    if (a.orderKey !== b.orderKey) return a.orderKey - b.orderKey;
    return a.index - b.index;
  }

  function compareAssetsByAssetId(a, b) {
    const aMissing = Number.isNaN(a.numericId);
    const bMissing = Number.isNaN(b.numericId);

    if (aMissing || bMissing) {
      if (aMissing && bMissing) return comparePageOrder(a, b);
      // Non-numeric ids always sink, in both directions.
      return aMissing ? 1 : -1;
    }

    if (a.numericId !== b.numericId) {
      return a.descending ? b.numericId - a.numericId : a.numericId - b.numericId;
    }

    return comparePageOrder(a, b);
  }

  // Returns a NEW sorted array. Never mutates the input.
  // direction: SORT_MODES.ID_DESC | SORT_MODES.ID_ASC | anything else (incl. "page")
  //   -> falls back to ascending orderKey, then original index (page order).
  // Assets whose id is NOT numeric always sink to the bottom in BOTH directions,
  // keeping their relative page order among themselves.
  function sortAssetsByAssetId(assets, direction) {
    const list = Array.isArray(assets) ? assets : [];
    const descending = direction === SORT_MODES.ID_DESC;
    const byAssetId = descending || direction === SORT_MODES.ID_ASC;

    const decorated = list.map((asset, index) => ({
      asset,
      index,
      orderKey: readOrderKey(asset),
      numericId: toNumericAssetId(asset),
      descending
    }));

    decorated.sort(byAssetId ? compareAssetsByAssetId : comparePageOrder);

    return decorated.map((entry) => entry.asset);
  }

  function assetKey(input) {
    const asset = normalizeAsset(input);
    const identity = asset.sourceAssetId || asset.sourceUrl || asset.previewUrl || asset.imageUrl;
    return identity ? `${asset.source || "unknown"}:${identity}` : "";
  }

  function duplicateKey(input, boardName) {
    const asset = normalizeAsset(input);
    const id = asset.sourceAssetId || asset.sourceUrl;
    const board = asString(boardName).toLowerCase();
    return id ? `${asset.source || "unknown"}:${id}:${board}` : "";
  }

  function isPublishableAsset(input) {
    const asset = normalizeAsset(input);
    return Boolean(
      asset.source &&
      asset.title &&
      (asset.previewUrl || asset.imageUrl) &&
      asset.sourceUrl &&
      assetKey(asset)
    );
  }

  function isExportableToPinterest(input) {
    const asset = normalizeAsset(input);
    return Boolean(
      isPublishableAsset(asset) &&
      asset.mediaUrl &&
      asset.mediaStatus === MEDIA_STATUS.READY
    );
  }

  scope.StockPinterestAssets = Object.freeze({
    SOURCE_LABELS,
    SOURCE_STATUS,
    MEDIA_STATUS,
    SORT_MODES,
    asString,
    toHttpsUrl,
    sourceLabel,
    sourceStatus,
    normalizeKeywords,
    normalizeMediaStatus,
    normalizeAsset,
    toNumericAssetId,
    isSortableByAssetId,
    sortAssetsByAssetId,
    assetKey,
    duplicateKey,
    isPublishableAsset,
    isExportableToPinterest
  });
})(globalThis);
