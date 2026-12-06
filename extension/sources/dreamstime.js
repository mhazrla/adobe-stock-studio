(function (scope) {
  "use strict";

  const SELECTORS = Object.freeze({
    jsonLd: 'script[type="application/ld+json"]',
    assetImages: [
      'a[href*="-image"] img',
      'a[href*="/stock-"] img',
      'a[href*="/illustration/"] img',
      'a[href*="/vector/"] img',
      'a[href*="/photo/"] img',
      '[data-testid*="asset"] img'
    ].join(", ")
  });

  const MAX_SCAN_LIMIT = 100;

  function asString(value) {
    return scope.StockPinterestAssets.asString(value);
  }

  function matches(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      return url.protocol === "https:" && /(^|\.)dreamstime\.com$/i.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  function toUrl(value, baseUrl) {
    return scope.StockPinterestAssets.toHttpsUrl(value, baseUrl || "https://www.dreamstime.com/");
  }

  function isDreamstimePageUrl(value) {
    try {
      const url = new URL(value);
      return /(^|\.)dreamstime\.com$/i.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  function canonicalSourceUrl(value) {
    const urlValue = toUrl(value);
    if (!isDreamstimePageUrl(urlValue)) return "";
    const url = new URL(urlValue);
    url.search = "";
    url.hash = "";
    return url.href;
  }

  function extractAssetId(value) {
    const text = asString(value);
    const matchesList = [
      text.match(/(?:image|photo|illustration|vector)[-_]?(\d{4,})/i),
      text.match(/[-_/](\d{5,})(?:[/?#._-]|$)/)
    ];
    const match = matchesList.find(Boolean);
    return match ? match[1] : "";
  }

  function getAttribute(element, name) {
    if (!element) return "";
    if (typeof element.getAttribute === "function") return asString(element.getAttribute(name));
    return asString(element[name]);
  }

  function closestAnchor(element) {
    if (!element) return null;
    if (typeof element.closest === "function") return element.closest("a[href]");
    let current = element.parentElement;
    while (current) {
      if (String(current.tagName || "").toLowerCase() === "a" && getAttribute(current, "href")) return current;
      current = current.parentElement;
    }
    return null;
  }

  function usableImageUrl(value) {
    const url = toUrl(value);
    return url && !/^(data:|blob:)/i.test(asString(value)) && !/\b(?:placeholder|loading|spinner|pixel)\b/i.test(url) ? url : "";
  }

  function largestSrcset(value) {
    const entries = asString(value)
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const parts = entry.split(/\s+/);
        const width = Number(String(parts[1] || "").replace(/w$/i, "")) || 0;
        return { url: parts[0], width };
      })
      .sort((left, right) => right.width - left.width);
    return entries.length ? entries[0].url : "";
  }

  function dedupe(assets) {
    const seen = new Set();
    return assets
      .filter(scope.StockPinterestAssets.isPublishableAsset)
      .filter((asset) => {
        const key = scope.StockPinterestAssets.assetKey(asset);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) => left.orderKey - right.orderKey)
      .slice(0, MAX_SCAN_LIMIT);
  }

  function recordToAsset(record, orderKey) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const sourceUrl = canonicalSourceUrl(record.url || record.contentUrl || record.content_url || record.mainEntityOfPage || record.detailUrl);
    const imageValue = Array.isArray(record.image)
      ? record.image[0]
      : record.image && typeof record.image === "object"
        ? record.image.url || record.image.contentUrl
        : record.image || record.thumbnailUrl || record.thumbnail_url || record.imageUrl || record.image_url;
    const imageUrl = usableImageUrl(imageValue);
    if (!imageUrl || !sourceUrl) return null;

    const authorName = asString(record.author && (record.author.name || record.author));
    let rawKeywords = record.keywords || record.tags;
    if (typeof rawKeywords === "string") {
      rawKeywords = rawKeywords.split(/[,;]+/);
    }

    return scope.StockPinterestAssets.normalizeAsset({
      source: "dreamstime",
      sourceAssetId: record.identifier || record.contentId || record.content_id || extractAssetId(sourceUrl) || extractAssetId(imageUrl),
      title: record.name || record.headline || record.title,
      description: record.description || record.caption,
      imageUrl,
      previewUrl: imageUrl,
      mediaUrl: imageUrl,
      mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
      sourceUrl,
      assetType: record.type || record.assetType,
      authorName,
      attribution: authorName ? `${authorName} on Dreamstime` : "Dreamstime",
      keywords: rawKeywords,
      orderKey
    });
  }

  function collectObjects(value, output, seen, depth) {
    if (!value || typeof value !== "object" || depth > 12 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item) => collectObjects(item, output, seen, depth + 1));
      return;
    }
    output.push(value);
    Object.values(value).forEach((child) => {
      if (child && typeof child === "object") collectObjects(child, output, seen, depth + 1);
    });
  }

  function scanStructuredData(root) {
    const records = [];
    let scripts = [];
    try {
      scripts = Array.from(root.querySelectorAll(SELECTORS.jsonLd));
    } catch (_error) {
      return [];
    }
    scripts.forEach((script) => {
      try {
        const parsed = JSON.parse(asString(script.textContent || script.innerText));
        collectObjects(parsed, records, new Set(), 0);
      } catch (_error) {
        // A malformed unrelated JSON-LD block should not stop the scan.
      }
    });
    return dedupe(records.map((record, index) => recordToAsset(record, index + 1)));
  }

  function scanDom(root) {
    let images = [];
    try {
      images = Array.from(root.querySelectorAll(SELECTORS.assetImages));
    } catch (_error) {
      return [];
    }

    const assets = images.map((image, index) => {
      const anchor = closestAnchor(image);
      const sourceUrl = canonicalSourceUrl(getAttribute(anchor, "href"));
      const imageUrl = usableImageUrl(
        largestSrcset(getAttribute(image, "srcset")) ||
        getAttribute(image, "currentSrc") ||
        getAttribute(image, "data-src") ||
        getAttribute(image, "data-lazy-src") ||
        getAttribute(image, "src")
      );
      if (!sourceUrl || !imageUrl) return null;
      return scope.StockPinterestAssets.normalizeAsset({
        source: "dreamstime",
        sourceAssetId: extractAssetId(sourceUrl) || extractAssetId(imageUrl),
        title: getAttribute(image, "alt") || getAttribute(image, "data-title") || getAttribute(anchor, "aria-label"),
        imageUrl,
        previewUrl: imageUrl,
        mediaUrl: imageUrl,
        mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
        sourceUrl,
        assetType: getAttribute(image, "data-media-type") || "Asset",
        orderKey: index + 1
      });
    });

    return dedupe(assets);
  }

  function scan(root, currentUrl) {
    const structured = scanStructuredData(root);
    if (structured.length) return structured;

    const dom = scanDom(root);
    if (dom.length) return dom;

    const pageUrl = currentUrl || (typeof window !== "undefined" && window.location ? window.location.href : "");
    if (pageUrl && !isDreamstimePageUrl(pageUrl)) {
      const error = new Error("This Dreamstime page is not a supported portfolio, listing, or public asset page.");
      error.code = "UNSUPPORTED_PAGE";
      throw error;
    }

    return [];
  }

  scope.DreamstimeSource = Object.freeze({
    id: "dreamstime",
    label: "Dreamstime",
    status: scope.StockPinterestAssets.SOURCE_STATUS.dreamstime,
    SELECTORS,
    matches,
    scan,
    scanStructuredData,
    scanDom,
    extractAssetId,
    canonicalSourceUrl
  });
})(globalThis);
