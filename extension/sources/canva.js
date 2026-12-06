(function (scope) {
  "use strict";

  const SELECTORS = Object.freeze({
    jsonLd: 'script[type="application/ld+json"], script[type="application/json"], script#__NEXT_DATA__',
    templateCards: [
      'a[href*="/templates/"]',
      'a[href*="/graphics/"]',
      'a[href*="/elements/"]',
      'a[href*="/photos/"]',
      'a[href*="/illustrations/"]',
      'a[href*="/icons/"]',
      'a[href*="/stickers/"]',
      'a[href*="/design/"]',
      'a[class*="Lmvvew"]',
      'a[aria-label][href]',
      '[data-testid*="card"]',
      '[data-testid*="template"]',
      '[data-testid*="element"]',
      '[data-testid*="graphic"]',
      '[data-testid*="design"]',
      'div[role="listitem"]',
      'div[role="gridcell"]',
      'article',
      'div[class*="Card_"]',
      'div[class*="card_"]',
      'div[class*="templateCard"]',
      'div[class*="designCard"]'
    ].join(", ")
  });

  const MAX_SCAN_LIMIT = 100;

  function asString(value) {
    return scope.StockPinterestAssets.asString(value);
  }

  function matches(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      return url.protocol === "https:" && /(^|\.)canva\.com$/i.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  function toUrl(value, baseUrl) {
    return scope.StockPinterestAssets.toHttpsUrl(value, baseUrl || "https://www.canva.com/");
  }

  function extractAssetId(value) {
    const text = asString(value);
    if (!text) return "";
    const matchesList = [
      text.match(/\/(?:templates|graphics|elements|photos|illustrations|icons|videos|stickers|frames|design)\/([a-zA-Z0-9]{11})(?:[/?#._-]|$)/i),
      text.match(/\/(?:templates|graphics|elements|photos|illustrations|icons|videos|stickers|frames|design)\/([a-zA-Z0-9_-]+?)(?:-[a-z0-9]|$|[/?#._])/i),
      text.match(/marketplace\.canva\.com\/([a-zA-Z0-9]{11})\//i),
      text.match(/media-public\.canva\.com\/([a-zA-Z0-9]{11})\//i),
      text.match(/[-_]([a-zA-Z0-9]{11})(?:[/?#._-]|$)/),
      text.match(/\/([a-zA-Z0-9]{11})(?:[/?#]|$)/),
      text.match(/\/design\/([a-zA-Z0-9_-]+)/i)
    ];
    const match = matchesList.find(Boolean);
    if (match) {
      const rawId = match[1];
      const cleanId = rawId.split("-")[0];
      return cleanId || rawId;
    }
    return "";
  }

  function extractAuthorFromUrl(urlValue) {
    const text = asString(urlValue);
    const match = text.match(/\/p\/([a-zA-Z0-9._-]+)/i) || text.match(/\/@([a-zA-Z0-9._-]+)/i);
    return match ? match[1] : "";
  }

  function determineAssetType(url, title) {
    const u = asString(url).toLowerCase();
    const t = asString(title).toLowerCase();
    if (u.includes("/templates/")) return "Template";
    if (u.includes("/graphics/")) return "Graphic";
    if (u.includes("/elements/")) return "Element";
    if (u.includes("/photos/")) return "Photo";
    if (u.includes("/illustrations/")) return "Illustration";
    if (u.includes("/icons/")) return "Icon";
    if (u.includes("/videos/")) return "Video";
    if (u.includes("/stickers/")) return "Sticker";
    if (t.includes("template")) return "Template";
    if (t.includes("ilustrasi") || t.includes("graphic")) return "Graphic";
    if (t.includes("element") || t.includes("sticker")) return "Element";
    return "Template";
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
    return /\/(?:templates|graphics|elements|photos|illustrations|icons|videos|stickers|frames|design)\/[a-zA-Z0-9_-]+/i.test(url) && !/\/p\//i.test(url);
  }

  function isPortfolioPage(urlValue) {
    const url = toUrl(urlValue);
    return /\/p\/[a-zA-Z0-9._-]+/i.test(url) ||
      /\/@[a-zA-Z0-9._-]+/i.test(url) ||
      /\/(?:templates|graphics|elements|photos|illustrations|icons|stickers|search)\b/i.test(url);
  }

  function getAttribute(element, name) {
    if (!element) return "";
    if (typeof element.getAttribute === "function") return asString(element.getAttribute(name));
    return asString(element[name]);
  }

  function closestAnchor(element) {
    if (!element) return null;
    if (typeof element.closest === "function") {
      const match = element.closest('a[href*="/templates/"], a[href*="/graphics/"], a[href*="/elements/"], a[href*="/photos/"], a[href*="/illustrations/"], a[href*="/icons/"], a[href*="/stickers/"], a[href*="/design/"], a[href]');
      if (match) return match;
    }
    let current = element.parentElement;
    while (current) {
      if (String(current.tagName || "").toLowerCase() === "a" && getAttribute(current, "href")) return current;
      current = current.parentElement;
    }
    return null;
  }

  function parseSrcsetBestUrl(srcsetValue) {
    const raw = asString(srcsetValue);
    if (!raw) return "";
    const candidates = raw.split(",").map((entry) => {
      const parts = entry.trim().split(/\s+/);
      const url = parts[0] || "";
      const sizeStr = parts[1] || "";
      const width = parseInt(sizeStr.replace(/[^0-9]/g, ""), 10) || 0;
      return { url, width };
    }).filter((c) => Boolean(c.url));

    if (!candidates.length) return "";
    candidates.sort((a, b) => b.width - a.width);
    return candidates[0].url;
  }

  function upgradeCanvaImageUrl(url) {
    if (!url) return "";
    let result = String(url);
    result = result.replace(/\/(?:100w|200w|300w|400w|500w|600w)\//g, "/800w/");
    result = result.replace(/\/thumbnail\.(jpe?g|png|webp)/i, "/screen.$1");
    return result;
  }

  function isUsableCanvaImage(url) {
    const s = asString(url);
    if (!s || /^(data:|blob:)/i.test(s)) return false;
    if (/\b(?:avatar|profile_picture|profile-photo|logo|favicon|icon|badge|spinner|placeholder|pixel|blank)\b/i.test(s)) {
      return false;
    }
    return /(?:canva\.com|canva-preview|media-public|marketplace|static\.canva)/i.test(s) ||
      /^https?:\/\//i.test(s);
  }

  function extractBackgroundImageUrl(styleString) {
    const raw = asString(styleString);
    if (!raw) return "";
    const match = raw.match(/url\(["']?([^"')]+)["']?\)/i);
    return match ? match[1] : "";
  }

  function usableImageUrl(value, srcsetValue) {
    const bestFromSrcset = parseSrcsetBestUrl(srcsetValue);
    const candidate = bestFromSrcset || value;
    const url = toUrl(candidate);
    if (!url || !isUsableCanvaImage(url)) return "";
    return upgradeCanvaImageUrl(url);
  }

  function findImageForAnchorOrCard(element) {
    if (!element) return null;

    // 1. Direct child
    if (typeof element.querySelector === "function") {
      const directImg = element.querySelector("img, picture img");
      if (directImg) return directImg;
    }

    // 2. In parent element
    const parent = element.parentElement;
    if (parent && typeof parent.querySelector === "function") {
      const parentImg = parent.querySelector("img, picture img");
      if (parentImg) return parentImg;
    }

    // 3. In closest card container
    if (typeof element.closest === "function") {
      const card = element.closest([
        'div[role="listitem"]',
        'div[role="gridcell"]',
        '[data-testid*="card"]',
        '[data-testid*="template"]',
        '[data-testid*="element"]',
        '[data-testid*="graphic"]',
        'article',
        'div[class*="Card_"]',
        'div[class*="card_"]',
        'div[class*="item_"]',
        'div[class*="Item_"]',
        'div'
      ].join(", "));
      if (card && typeof card.querySelector === "function") {
        const cardImg = card.querySelector("img, picture img");
        if (cardImg) return cardImg;
      }
    }

    // 4. In siblings
    if (element.previousElementSibling) {
      const prev = element.previousElementSibling;
      if (String(prev.tagName || "").toUpperCase() === "IMG") return prev;
      if (typeof prev.querySelector === "function") {
        const prevImg = prev.querySelector("img");
        if (prevImg) return prevImg;
      }
    }
    if (element.nextElementSibling) {
      const next = element.nextElementSibling;
      if (String(next.tagName || "").toUpperCase() === "IMG") return next;
      if (typeof next.querySelector === "function") {
        const nextImg = next.querySelector("img");
        if (nextImg) return nextImg;
      }
    }

    return null;
  }

  function findBackgroundImageForAnchorOrCard(element) {
    if (!element) return "";
    const candidates = [
      element,
      element.parentElement,
      typeof element.closest === "function" ? element.closest('[role="listitem"], [role="gridcell"], [data-testid], article, div') : null,
      element.previousElementSibling,
      element.nextElementSibling
    ].filter(Boolean);

    for (const el of candidates) {
      if (typeof el.querySelector === "function") {
        const bgChild = el.querySelector('[style*="background-image"], [style*="url("]');
        if (bgChild) {
          const url = extractBackgroundImageUrl(getAttribute(bgChild, "style"));
          if (url && isUsableCanvaImage(url)) return url;
        }
      }
      const selfStyle = getAttribute(el, "style");
      const url = extractBackgroundImageUrl(selfStyle);
      if (url && isUsableCanvaImage(url)) return url;
    }
    return "";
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
    const isCreative = /ImageObject|VisualArtwork|CreativeWork|Photograph|Product|DigitalDocument|WebApplication|Template|Graphic/i.test(type);
    const sourceUrlCandidate = record.url || record.contentUrl || record.mainEntityOfPage || record.detailUrl;
    const sourceUrl = canonicalSourceUrl(sourceUrlCandidate);
    const imageCandidate = Array.isArray(record.image)
      ? record.image[0]
      : record.image && typeof record.image === "object"
        ? record.image.url || record.image.contentUrl
        : record.image || record.thumbnailUrl || record.thumbnail || record.previewUrl || record.imageUrl;
    const imageUrl = usableImageUrl(imageCandidate);

    if (!sourceUrl && !isCreative) return null;
    if (!imageUrl) return null;

    const sourceAssetId = asString(
      record.identifier ||
      record.id ||
      record.assetId ||
      record.templateId ||
      extractAssetId(sourceUrl) ||
      extractAssetId(imageUrl)
    );

    if (!sourceAssetId) return null;

    const finalSourceUrl = sourceUrl || `https://www.canva.com/templates/${sourceAssetId}`;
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

    const assetType = determineAssetType(finalSourceUrl, title);

    return scope.StockPinterestAssets.normalizeAsset({
      source: "canva",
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
        const text = asString(script.textContent || script.innerText);
        if (!text) return;
        const parsed = JSON.parse(text);
        collectObjects(parsed, records, new Set(), 0);
      } catch (_error) {}
    });

    return dedupe(records.map((record, index) => recordToAsset(record, index + 1)).filter(Boolean));
  }

  function scanDetailPageMeta(root, currentUrl) {
    try {
      const ogTitle = root.querySelector('meta[property="og:title"]');
      const ogImage = root.querySelector('meta[property="og:image"]');
      const ogDesc = root.querySelector('meta[property="og:description"]');
      const ogUrl = root.querySelector('meta[property="og:url"]');
      const titleEl = root.querySelector("h1");

      const sourceUrl = canonicalSourceUrl(getAttribute(ogUrl, "content") || currentUrl);
      const imageUrl = usableImageUrl(getAttribute(ogImage, "content"));
      const sourceAssetId = extractAssetId(sourceUrl) || extractAssetId(imageUrl);

      if (sourceUrl && imageUrl && sourceAssetId) {
        const title = getAttribute(ogTitle, "content") || asString(titleEl && titleEl.textContent) || "Canva Asset";
        const description = getAttribute(ogDesc, "content");
        const authorName = extractAuthorFromUrl(currentUrl);
        const assetType = determineAssetType(sourceUrl, title);

        return [scope.StockPinterestAssets.normalizeAsset({
          source: "canva",
          sourceAssetId,
          title,
          description,
          imageUrl,
          previewUrl: imageUrl,
          mediaUrl: imageUrl,
          mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
          sourceUrl,
          assetType,
          authorName,
          keywords: ["canva template", "canva", authorName].filter(Boolean),
          orderKey: 1
        })].filter(scope.StockPinterestAssets.isPublishableAsset);
      }
    } catch (_error) {}
    return [];
  }

  function scanDom(root, currentUrl) {
    const defaultAuthor = extractAuthorFromUrl(currentUrl);
    const candidateAssets = [];

    // TIER A: Find all anchor cards and container elements
    let elements = [];
    try {
      elements = Array.from(root.querySelectorAll(SELECTORS.templateCards));
    } catch (_error) {
      elements = [];
    }

    elements.forEach((element, index) => {
      let anchor = null;
      if (String(element.tagName || "").toUpperCase() === "A" && getAttribute(element, "href")) {
        anchor = element;
      } else if (typeof element.querySelector === "function") {
        anchor = element.querySelector('a[href*="/templates/"], a[href*="/graphics/"], a[href*="/elements/"], a[href*="/photos/"], a[href*="/illustrations/"], a[href*="/icons/"], a[href*="/stickers/"], a[href*="/design/"], a[href]');
      }

      const href = anchor ? getAttribute(anchor, "href") : (getAttribute(element, "data-href") || getAttribute(element, "data-url"));
      let sourceUrl = canonicalSourceUrl(href);

      // Find image element
      let img = findImageForAnchorOrCard(anchor || element);
      let rawSrc = "";
      let rawSrcset = "";
      if (img) {
        rawSrc = getAttribute(img, "src") || getAttribute(img, "data-src") || getAttribute(img, "data-lazy-src") || img.currentSrc || "";
        rawSrcset = getAttribute(img, "srcset") || getAttribute(img, "data-srcset") || "";
      }

      let imageUrl = usableImageUrl(rawSrc, rawSrcset);

      // Check background-image
      if (!imageUrl) {
        const bgUrl = findBackgroundImageForAnchorOrCard(anchor || element);
        if (bgUrl) {
          imageUrl = usableImageUrl(bgUrl);
        }
      }

      const sourceAssetId = extractAssetId(sourceUrl) || extractAssetId(imageUrl);
      if (!sourceAssetId) return;

      // If image still not found, try to find any matching image on page with this ID
      if (!imageUrl && root && typeof root.querySelector === "function") {
        const matchedImg = root.querySelector(`img[src*="${sourceAssetId}"], img[data-src*="${sourceAssetId}"], img[srcset*="${sourceAssetId}"]`);
        if (matchedImg) {
          imageUrl = usableImageUrl(
            getAttribute(matchedImg, "src") || getAttribute(matchedImg, "data-src") || "",
            getAttribute(matchedImg, "srcset") || ""
          );
        }
      }

      if (!imageUrl) return;

      if (!sourceUrl) {
        sourceUrl = `https://www.canva.com/templates/${sourceAssetId}`;
      }

      let titleEl = typeof element.querySelector === "function"
        ? element.querySelector('h1, h2, h3, h4, h5, [class*="title" i], [class*="name" i]')
        : null;

      // Extract title: prioritize aria-label on anchor
      const title = (anchor ? getAttribute(anchor, "aria-label") : "") ||
        getAttribute(element, "aria-label") ||
        (img ? getAttribute(img, "alt") : "") ||
        (anchor ? getAttribute(anchor, "title") : "") ||
        (titleEl ? asString(titleEl.textContent) : "") ||
        (anchor ? asString(anchor.textContent) : "") ||
        "Canva Asset";

      const assetType = determineAssetType(sourceUrl, title);

      candidateAssets.push(scope.StockPinterestAssets.normalizeAsset({
        source: "canva",
        sourceAssetId,
        title,
        imageUrl,
        previewUrl: imageUrl,
        mediaUrl: imageUrl,
        mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
        sourceUrl,
        assetType,
        authorName: defaultAuthor,
        keywords: ["canva template", "canva", defaultAuthor, title].filter(Boolean),
        orderKey: index + 1
      }));
    });

    if (candidateAssets.length > 0) {
      return dedupe(candidateAssets);
    }

    // TIER B: Direct images scan fallback
    let allImgs = [];
    try {
      allImgs = Array.from(root.querySelectorAll("img"));
    } catch (_error) {
      allImgs = [];
    }

    allImgs.forEach((img, index) => {
      const rawSrc = getAttribute(img, "src") || getAttribute(img, "data-src") || img.currentSrc || "";
      const rawSrcset = getAttribute(img, "srcset") || "";
      const imageUrl = usableImageUrl(rawSrc, rawSrcset);
      if (!imageUrl || !isUsableCanvaImage(imageUrl)) return;

      const anchor = closestAnchor(img);
      const card = typeof img.closest === "function" ? img.closest('[role="listitem"], [role="gridcell"], [data-testid], article, div') : null;
      const href = anchor ? getAttribute(anchor, "href") : (card ? getAttribute(card, "data-href") : "");
      let sourceUrl = canonicalSourceUrl(href);

      const sourceAssetId = extractAssetId(sourceUrl) || extractAssetId(imageUrl);
      if (!sourceAssetId) return;

      if (!sourceUrl) {
        sourceUrl = `https://www.canva.com/templates/${sourceAssetId}`;
      }

      const title = (anchor ? getAttribute(anchor, "aria-label") : "") ||
        getAttribute(img, "alt") ||
        (card ? getAttribute(card, "aria-label") : "") ||
        "Canva Asset";

      const assetType = determineAssetType(sourceUrl, title);

      candidateAssets.push(scope.StockPinterestAssets.normalizeAsset({
        source: "canva",
        sourceAssetId,
        title,
        imageUrl,
        previewUrl: imageUrl,
        mediaUrl: imageUrl,
        mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
        sourceUrl,
        assetType,
        authorName: defaultAuthor,
        keywords: ["canva template", "canva", defaultAuthor, title].filter(Boolean),
        orderKey: index + 1
      }));
    });

    return dedupe(candidateAssets);
  }

  function scan(root, currentUrl) {
    const pageUrl = currentUrl || (typeof window !== "undefined" && window.location ? window.location.href : "");
    const structured = scanStructuredData(root);
    if (structured.length) return structured;

    const detailMeta = scanDetailPageMeta(root, pageUrl);
    if (detailMeta.length) return detailMeta;

    const domAssets = scanDom(root, pageUrl);
    if (domAssets.length) return domAssets;

    if (pageUrl && !isDetailPage(pageUrl) && !isPortfolioPage(pageUrl)) {
      const error = new Error("This Canva page is not a supported creator portfolio, template listing, or public asset page.");
      error.code = "UNSUPPORTED_PAGE";
      throw error;
    }

    return [];
  }

  scope.CanvaSource = Object.freeze({
    id: "canva",
    label: "Canva",
    status: scope.StockPinterestAssets.SOURCE_STATUS.canva,
    SELECTORS,
    matches,
    scan,
    scanStructuredData,
    scanDom,
    extractAssetId,
    canonicalSourceUrl
  });

  // Backward compatibility alias
  scope.CanvaOwnedDesignsSource = scope.CanvaSource;
})(globalThis);
