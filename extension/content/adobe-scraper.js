(function (scope) {
  "use strict";

  const ADOBE_SELECTORS = Object.freeze({
    detailJson: "#image-detail-json",
    applicationJson: 'script[type="application/json"]',
    assetImages:
      '#search-results .thumb-frame a img, .thumb-frame a img, a[href*="/images/"] img, [data-testid="search-result"] img, [data-testid="asset-card"] img'
  });

  const IMAGE_FIELDS = Object.freeze([
    "content_thumb_extra_large_url",
    "content_thumb_large_url",
    "content_thumb_medium_url",
    "thumbnail_url",
    "thumbnailUrl",
    "image_url",
    "imageUrl",
    "preview_url",
    "previewUrl"
  ]);

  const ID_FIELDS = Object.freeze(["content_id", "contentId", "asset_id", "assetId"]);
  const TITLE_FIELDS = Object.freeze(["title", "content_title", "contentTitle", "name"]);
  const DETAIL_FIELDS = Object.freeze(["content_url", "contentUrl", "detail_url", "detailUrl"]);
  const DESCRIPTION_FIELDS = Object.freeze(["description", "content_description", "contentDescription", "caption"]);

  function asString(value) {
    return value === null || value === undefined ? "" : String(value).trim();
  }

  function firstString(record, fields) {
    for (const field of fields) {
      const value = asString(record && record[field]);
      if (value) {
        return value;
      }
    }
    return "";
  }

  function toHttpsUrl(value) {
    const raw = asString(value);
    if (!raw) {
      return "";
    }

    try {
      const url = new URL(raw, "https://stock.adobe.com/");
      if (url.protocol === "http:") {
        url.protocol = "https:";
      }
      return url.href;
    } catch (_error) {
      return "";
    }
  }

  function isAdobeStockUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && /(^|\.)stock\.adobe\.com$/i.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  function isCanonicalAssetUrl(value) {
    if (!isAdobeStockUrl(value)) {
      return false;
    }
    try {
      const url = new URL(value);
      return /\/images\//i.test(url.pathname) && !/\/contributor\//i.test(url.pathname);
    } catch (_error) {
      return false;
    }
  }

  function normalizeImageUrl(value, hasPreferredSource) {
    const imageUrl = toHttpsUrl(value);
    if (!imageUrl) {
      return "";
    }

    // Adobe's preferred field is already the source we want. Never rewrite it.
    if (hasPreferredSource) {
      return imageUrl;
    }

    return imageUrl.replace(/\d+_F_/, "1000_F_");
  }

  function extractIdFromImageUrl(imageUrl) {
    const match = asString(imageUrl).match(/_F_(\d+)_/);
    return match ? match[1] : "";
  }

  function slugifyTitle(title) {
    return asString(title)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120);
  }

  function extractLocaleFromUrl(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      const segments = url.pathname.split("/").filter(Boolean);
      if (!segments.length) return "";
      const first = segments[0];
      if (first === "contributor" || first === "images") return "";
      if (/^[a-z]{2}(-[a-z]{2})?$/i.test(first)) return first.toLowerCase();
      return "";
    } catch (_error) {
      return "";
    }
  }

  function extractAssetIdFromUrl(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      const segments = url.pathname.split("/").filter(Boolean);
      const last = segments[segments.length - 1] || "";
      const cleaned = last.split("?")[0].split("#")[0];
      return /^\d+$/.test(cleaned) ? cleaned : "";
    } catch (_error) {
      return "";
    }
  }

  function extractContributorInfoFromDom(root) {
    try {
      const links = root.querySelectorAll('a[href*="/contributor/"]');
      for (const link of links) {
        const href = link.getAttribute("href") || "";
        const match = href.match(/\/contributor\/(\d+)\/([^/?#]+)/);
        if (match) {
          return {
            contributorId: match[1],
            contributorUsername: match[2],
            locale: extractLocaleFromUrl(href) || ""
          };
        }
      }
      return null;
    } catch (_error) {
      return null;
    }
  }

  function buildContributorDetailUrl(locale, contributorId, username, assetId) {
    const id = String(contributorId || "").trim();
    const name = String(username || "").trim();
    const aid = String(assetId || "").trim();
    if (!id || !name || !aid) return "";
    const prefix = locale ? `/${locale}` : "";
    return `https://stock.adobe.com${prefix}/contributor/${encodeURIComponent(id)}/${encodeURIComponent(name)}?asset_id=${encodeURIComponent(aid)}`;
  }

  function buildFallbackDetailUrl(title, contentId) {
    if (!contentId) {
      return "";
    }
    const slug = slugifyTitle(title) || "adobe-stock-asset";
    return `https://stock.adobe.com/images/${slug}/${encodeURIComponent(contentId)}`;
  }

  function normalizeDetailUrl(value, title, contentId, context) {
    const contributorConfig = context && context.contributorConfig;
    const contributorId = contributorConfig && contributorConfig.contributorId;
    const contributorUsername = contributorConfig && contributorConfig.contributorUsername;
    const candidate = toHttpsUrl(value);

    // If URL already has /contributor/ format, keep it (normalize hash, preserve asset_id query)
    if (candidate && isAdobeStockUrl(candidate)) {
      try {
        const parsed = new URL(candidate);
        if (/\/contributor\//i.test(parsed.pathname)) {
          parsed.hash = "";
          return parsed.href;
        }
      } catch (_error) {
        // fall through to contributor build / fallback below
      }
    }

    // If contributor settings are available, build contributor URL
    if (contributorId && contributorUsername && contentId) {
      let locale = extractLocaleFromUrl(candidate);
      if (!locale) {
        locale = extractLocaleFromUrl(value) || "";
      }
      const contributorUrl = buildContributorDetailUrl(locale, contributorId, contributorUsername, contentId);
      if (contributorUrl) return contributorUrl;
    }

    // Fallback to old /images/ format or generic fallback
    if (candidate && isCanonicalAssetUrl(candidate)) {
      const url = new URL(candidate);
      url.search = "";
      url.hash = "";
      return url.href;
    }

    return buildFallbackDetailUrl(title, contentId);
  }

  function inferAssetType(record, title, imageUrl) {
    const explicit = firstString(record, ["asset_type", "assetType", "content_type", "contentType", "media_type"]);
    if (explicit) {
      return explicit;
    }

    const vectorFlag = record && (record.is_vector || record.isVector || record.vector);
    if (vectorFlag === true || /\bvector\b/i.test(`${title} ${imageUrl}`)) {
      return "Vector";
    }
    return "Asset";
  }

  function recordToAsset(record, context) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return null;
    }

    let imageValue = "";
    let hasPreferredSource = false;
    for (const field of IMAGE_FIELDS) {
      const value = asString(record[field]);
      if (value) {
        imageValue = value;
        hasPreferredSource = field === "content_thumb_extra_large_url";
        break;
      }
    }

    if (!imageValue && context && context.imageUrl) {
      imageValue = context.imageUrl;
    }
    if (!imageValue) {
      return null;
    }

    const imageUrl = normalizeImageUrl(imageValue, hasPreferredSource || Boolean(context && context.preferredImage));
    if (!imageUrl) {
      return null;
    }

    const title = firstString(record, TITLE_FIELDS) || asString(context && context.title) || "Adobe Stock asset";
    let contentId = firstString(record, ID_FIELDS) || extractIdFromImageUrl(imageUrl);
    if (!contentId && context && context.contentId) {
      contentId = asString(context.contentId);
    }

    const detailValue = firstString(record, DETAIL_FIELDS) || asString(context && context.detailUrl);
    const detailUrl = normalizeDetailUrl(detailValue, title, contentId, context);
    const orderValue = record.order_key ?? record.orderKey ?? (context && context.orderKey);

    const description = firstString(record, DESCRIPTION_FIELDS) || asString(context && context.description);
    const authorName = asString(
      record.author && (record.author.name || record.author) ||
      record.creator && (record.creator.name || record.creator) ||
      record.contributor_name ||
      record.contributor ||
      (context && context.authorName)
    );

    let keywords = record.keywords || record.tags || (context && context.keywords);
    if (typeof keywords === "string") {
      keywords = keywords.split(/[,;]+/);
    }

    return {
      contentId: contentId || "",
      title,
      description,
      imageUrl,
      detailUrl,
      authorName,
      keywords: Array.isArray(keywords) ? keywords : [],
      assetType: inferAssetType(record, title, imageUrl),
      orderKey: Number.isFinite(Number(orderValue)) ? Number(orderValue) : 0
    };
  }

  function isPotentialAssetRecord(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    return IMAGE_FIELDS.some((field) => asString(value[field])) ||
      (asString(value.content_id) && asString(value.content_url));
  }

  function collectAssetRecords(value, output, seen, depth) {
    if (!value || typeof value !== "object" || depth > 12 || seen.has(value)) {
      return;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      value.forEach((item) => collectAssetRecords(item, output, seen, depth + 1));
      return;
    }

    if (isPotentialAssetRecord(value)) {
      output.push(value);
    }

    Object.keys(value).forEach((key) => {
      const child = value[key];
      if (child && typeof child === "object") {
        collectAssetRecords(child, output, seen, depth + 1);
      }
    });
  }

  function parseJsonScript(script) {
    const text = asString(script && (script.textContent || script.innerText));
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch (_error) {
      return null;
    }
  }

  function getStructuredScripts(root) {
    const scripts = [];
    try {
      const detailScript = root.querySelector(ADOBE_SELECTORS.detailJson);
      if (detailScript) {
        scripts.push(detailScript);
      }
      const applicationScripts = root.querySelectorAll(ADOBE_SELECTORS.applicationJson);
      applicationScripts.forEach((script) => {
        if (!scripts.includes(script)) {
          scripts.push(script);
        }
      });
    } catch (_error) {
      return scripts;
    }
    return scripts;
  }

  function dedupeAssets(assets) {
    const seen = new Set();
    return assets
      .filter(Boolean)
      .filter((asset) => {
        const key = asset.contentId || asset.detailUrl || asset.imageUrl;
        if (!key || seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      })
      .sort((left, right) => {
        if (left.orderKey && right.orderKey) {
          return left.orderKey - right.orderKey;
        }
        return 0;
      })
      .map(({ contentId, title, description, imageUrl, detailUrl, assetType, authorName, keywords, orderKey }) => ({
        contentId: asString(contentId),
        title: asString(title),
        description: asString(description),
        imageUrl: asString(imageUrl),
        detailUrl: asString(detailUrl),
        assetType: asString(assetType) || "Asset",
        authorName: asString(authorName),
        keywords: Array.isArray(keywords) ? keywords : [],
        orderKey: Number(orderKey) || 0
      }));
  }

  function scanStructuredData(root, contributorConfig) {
    const records = [];
    getStructuredScripts(root).forEach((script) => {
      const parsed = parseJsonScript(script);
      if (parsed) {
        collectAssetRecords(parsed, records, new Set(), 0);
      }
    });
    return dedupeAssets(records.map((record) => recordToAsset(record, { contributorConfig })));
  }

  function getAttribute(element, name) {
    if (!element) {
      return "";
    }
    if (typeof element.getAttribute === "function") {
      return asString(element.getAttribute(name));
    }
    return asString(element[name]);
  }

  function closestAnchor(element) {
    if (!element) {
      return null;
    }
    if (typeof element.closest === "function") {
      return element.closest("a");
    }
    let current = element.parentElement;
    while (current) {
      if (String(current.tagName || "").toLowerCase() === "a") {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  function scanDom(root, contributorConfig) {
    const assets = [];
    let images = [];
    try {
      images = Array.from(root.querySelectorAll(ADOBE_SELECTORS.assetImages));
    } catch (_error) {
      return assets;
    }

    // Extract contributor info from DOM automatically
    const domContributorInfo = contributorConfig
      ? contributorConfig
      : extractContributorInfoFromDom(root);

    images.forEach((image, index) => {
      const anchor = closestAnchor(image);
      const imageValue =
        getAttribute(image, "src") ||
        getAttribute(image, "currentSrc") ||
        getAttribute(image, "data-src") ||
        getAttribute(image, "data-lazy-src");
      const title =
        getAttribute(image, "alt") ||
        getAttribute(image, "data-title") ||
        getAttribute(anchor, "aria-label") ||
        "Adobe Stock asset";
      const detailUrl = getAttribute(anchor, "href");
      const context = {
        imageUrl: imageValue,
        title,
        detailUrl,
        orderKey: index + 1,
        contributorConfig: domContributorInfo
      };
      const record = {
        image_url: imageValue,
        title,
        content_url: detailUrl,
        order_key: index + 1
      };
      const asset = recordToAsset(record, context);
      if (asset) {
        assets.push(asset);
      }
    });

    return dedupeAssets(assets);
  }

  // Adobe Stock is a SPA: pagination re-renders cards client-side but the SSR
  // JSON scripts keep holding page 1's serialized state. Structured data is
  // only trusted while it still matches at least one asset visible in the DOM;
  // zero overlap means the DOM has moved to another page.
  function isStructuredCurrent(structuredAssets, domAssets) {
    if (!domAssets.length) {
      return true;
    }
    const domIds = new Set(
      domAssets
        .map((asset) => asString(asset.contentId))
        .filter(Boolean)
    );
    if (!domIds.size) {
      return true;
    }
    return structuredAssets.some((asset) => {
      const id = asString(asset.contentId);
      return id && domIds.has(id);
    });
  }

  function scanAdobeAssets(root, contributorConfig) {
    const documentRoot = root || scope.document;
    if (!documentRoot) {
      return [];
    }
    const effectiveContributorConfig = contributorConfig || extractContributorInfoFromDom(documentRoot);
    const structured = scanStructuredData(documentRoot, effectiveContributorConfig);
    const dom = scanDom(documentRoot, effectiveContributorConfig);
    if (!structured.length) {
      return dom;
    }
    if (!isStructuredCurrent(structured, dom)) {
      return dom;
    }
    return structured;
  }

  scope.AdobeStockScraper = Object.freeze({
    ADOBE_SELECTORS,
    scanAdobeAssets,
    scanStructuredData,
    scanDom,
    normalizeImageUrl,
    extractIdFromImageUrl,
    normalizeDetailUrl,
    dedupeAssets,
    extractLocaleFromUrl,
    extractAssetIdFromUrl,
    buildContributorDetailUrl,
    buildFallbackDetailUrl
  });
})(globalThis);
