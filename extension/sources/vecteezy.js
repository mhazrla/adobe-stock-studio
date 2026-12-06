(function (scope) {
  "use strict";

  const SELECTORS = Object.freeze({
    jsonLd: 'script[type="application/ld+json"]',
    nextData: 'script#__NEXT_DATA__',
    assetCards: [
      '[data-testid="resource-card"]',
      '.resources-list li',
      'div[class*="resource-card"]',
      'div[class*="ResourceCard_"]'
    ].join(", "),
    assetImages: [
      'a[href*="/vector-art/"] img',
      'a[href*="/photo/"] img',
      'a[href*="/png/"] img',
      'a[href*="/free-vector/"] img',
      'a[href*="/free-photos/"] img'
    ].join(", ")
  });

  const MAX_SCAN_LIMIT = 100;

  function asString(value) {
    return scope.StockPinterestAssets.asString(value);
  }

  function matches(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      return url.protocol === "https:" && /(^|\.)vecteezy\.com$/i.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  function toUrl(value, baseUrl) {
    return scope.StockPinterestAssets.toHttpsUrl(value, baseUrl || "https://www.vecteezy.com/");
  }

  function extractAssetId(value) {
    const text = asString(value);
    const matchesList = [
      text.match(/\/(?:vector-art|photo|png|free-vector|free-photos)\/(\d+)/i),
      text.match(/[-_](\d{6,})(?:[/?#._-]|$)/),
      text.match(/\/(\d{6,})(?:[/?#]|$)/)
    ];
    const match = matchesList.find(Boolean);
    return match ? match[1] : "";
  }

  function canonicalSourceUrl(value) {
    const urlValue = toUrl(value);
    if (!matches(urlValue)) return "";
    try {
      const url = new URL(urlValue);
      url.search = "";
      url.hash = "";
      return url.href;
    } catch (_error) {
      return "";
    }
  }

  function isDetailPage(urlValue) {
    const url = toUrl(urlValue);
    return /\/(?:vector-art|photo|png|free-vector)\/\d+/i.test(url) ||
      Boolean(extractAssetId(url));
  }

  function isPortfolioPage(urlValue) {
    const url = toUrl(urlValue);
    return /\/members\/[^/?#]+/i.test(url) ||
      /\/free-vector/i.test(url) ||
      /\/free-photos/i.test(url) ||
      /\/free-png/i.test(url) ||
      /\/search/i.test(url);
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
    return url && !/^(data:|blob:)/i.test(asString(value)) && !/\b(?:placeholder|loading|spinner|pixel|blank)\b/i.test(url) ? url : "";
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
      .slice(0, MAX_SCAN_LIMIT);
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

  function recordToAsset(record, orderKey) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const type = asString(record["@type"] || record.type || record.assetType);
    const isImageObject = /ImageObject|VisualArtwork|CreativeWork|Photograph|Product/i.test(type);
    const sourceUrlCandidate = record.url || record.contentUrl || record.mainEntityOfPage || record.detailUrl;
    const sourceUrl = canonicalSourceUrl(sourceUrlCandidate);
    const imageCandidate = Array.isArray(record.image)
      ? record.image[0]
      : record.image && typeof record.image === "object"
        ? record.image.url || record.image.contentUrl
        : record.image || record.thumbnailUrl || record.thumbnail || record.previewUrl || record.imageUrl;
    const imageUrl = usableImageUrl(imageCandidate);

    if (!sourceUrl && !isImageObject) return null;
    if (!imageUrl) return null;

    const sourceAssetId = asString(
      record.identifier ||
      record.id ||
      record.assetId ||
      extractAssetId(sourceUrl) ||
      extractAssetId(imageUrl)
    );

    if (!sourceAssetId) return null;

    const finalSourceUrl = sourceUrl || `https://www.vecteezy.com/vector-art/${sourceAssetId}`;
    const title = asString(record.name || record.headline || record.title || record.caption);
    const description = asString(record.description || record.caption);
    const authorName = asString(
      record.author && (record.author.name || record.author) ||
      record.creator && (record.creator.name || record.creator) ||
      record.contributor
    );

    let rawKeywords = record.keywords || record.tags;
    if (typeof rawKeywords === "string") {
      rawKeywords = rawKeywords.split(/[,;]+/);
    }

    const assetType = /vector/i.test(`${title} ${finalSourceUrl}`) ? "Vector" : /png/i.test(`${title} ${finalSourceUrl}`) ? "PNG" : "Photo";

    return scope.StockPinterestAssets.normalizeAsset({
      source: "vecteezy",
      sourceAssetId,
      title,
      description,
      imageUrl,
      previewUrl: imageUrl,
      mediaUrl: imageUrl,
      mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
      sourceUrl: finalSourceUrl,
      assetType,
      authorName,
      keywords: rawKeywords,
      orderKey
    });
  }

  function scanStructuredData(root) {
    const records = [];
    let scripts = [];
    try {
      scripts = Array.from(root.querySelectorAll(SELECTORS.jsonLd));
    } catch (_error) {
      scripts = [];
    }

    scripts.forEach((script) => {
      try {
        const parsed = JSON.parse(asString(script.textContent || script.innerText));
        collectObjects(parsed, records, new Set(), 0);
      } catch (_error) {}
    });

    try {
      const nextScript = root.querySelector(SELECTORS.nextData);
      if (nextScript) {
        const nextData = JSON.parse(asString(nextScript.textContent || nextScript.innerText));
        collectObjects(nextData, records, new Set(), 0);
      }
    } catch (_error) {}

    return dedupe(records.map((record, index) => recordToAsset(record, index + 1)).filter(Boolean));
  }

  function scanDetailPageMeta(root, currentUrl) {
    try {
      const ogTitle = root.querySelector('meta[property="og:title"]');
      const ogImage = root.querySelector('meta[property="og:image"]');
      const ogDesc = root.querySelector('meta[property="og:description"]');
      const ogUrl = root.querySelector('meta[property="og:url"]');
      const titleEl = root.querySelector('h1[data-testid="resource-title"], h1');

      const sourceUrl = canonicalSourceUrl(getAttribute(ogUrl, "content") || currentUrl);
      const imageUrl = usableImageUrl(getAttribute(ogImage, "content"));
      const sourceAssetId = extractAssetId(sourceUrl) || extractAssetId(imageUrl);

      if (sourceUrl && imageUrl && sourceAssetId) {
        const title = getAttribute(ogTitle, "content") || asString(titleEl && titleEl.textContent) || "Vecteezy asset";
        const description = getAttribute(ogDesc, "content");
        const keywordEls = Array.from(root.querySelectorAll('.tags-list a, .tag-item a, a[href*="/free-vector/"]'));
        const keywords = keywordEls.map((el) => asString(el.textContent)).filter(Boolean);

        return [scope.StockPinterestAssets.normalizeAsset({
          source: "vecteezy",
          sourceAssetId,
          title,
          description,
          imageUrl,
          previewUrl: imageUrl,
          mediaUrl: imageUrl,
          mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
          sourceUrl,
          assetType: /vector/i.test(sourceUrl) ? "Vector" : /png/i.test(sourceUrl) ? "PNG" : "Photo",
          keywords,
          orderKey: 1
        })].filter(scope.StockPinterestAssets.isPublishableAsset);
      }
    } catch (_error) {}
    return [];
  }

  function scanDom(root) {
    let images = [];
    try {
      images = Array.from(root.querySelectorAll(SELECTORS.assetImages));
    } catch (_error) {
      images = [];
    }

    const assets = images.map((image, index) => {
      const anchor = closestAnchor(image);
      const sourceUrl = canonicalSourceUrl(getAttribute(anchor, "href"));
      const imageUrl = usableImageUrl(
        getAttribute(image, "src") ||
        getAttribute(image, "data-src") ||
        getAttribute(image, "srcset")
      );
      if (!sourceUrl || !imageUrl) return null;
      const sourceAssetId = extractAssetId(sourceUrl) || extractAssetId(imageUrl);
      if (!sourceAssetId) return null;

      return scope.StockPinterestAssets.normalizeAsset({
        source: "vecteezy",
        sourceAssetId,
        title: getAttribute(image, "alt") || getAttribute(anchor, "aria-label") || "Vecteezy asset",
        imageUrl,
        previewUrl: imageUrl,
        mediaUrl: imageUrl,
        mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
        sourceUrl,
        assetType: /vector/i.test(sourceUrl) ? "Vector" : /png/i.test(sourceUrl) ? "PNG" : "Photo",
        orderKey: index + 1
      });
    });

    return dedupe(assets);
  }

  function scan(root, currentUrl) {
    const pageUrl = currentUrl || (typeof window !== "undefined" && window.location ? window.location.href : "");
    const structured = scanStructuredData(root);
    if (structured.length) return structured;

    const detailMeta = scanDetailPageMeta(root, pageUrl);
    if (detailMeta.length) return detailMeta;

    const domAssets = scanDom(root);
    if (domAssets.length) return domAssets;

    if (pageUrl && !isDetailPage(pageUrl) && !isPortfolioPage(pageUrl)) {
      const error = new Error("This Vecteezy page is not a supported portfolio, listing, or public asset page.");
      error.code = "UNSUPPORTED_PAGE";
      throw error;
    }

    return [];
  }

  scope.VecteezySource = Object.freeze({
    id: "vecteezy",
    label: "Vecteezy",
    status: scope.StockPinterestAssets.SOURCE_STATUS.vecteezy,
    SELECTORS,
    matches,
    scan,
    scanStructuredData,
    scanDom,
    extractAssetId,
    canonicalSourceUrl
  });
})(globalThis);
