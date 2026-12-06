(function (scope) {
  "use strict";

  const HEADERS = Object.freeze([
    "Title",
    "Media URL",
    "Pinterest board",
    "Thumbnail",
    "Description",
    "Link",
    "Publish date",
    "Keywords"
  ]);

  const MAX_TITLE_LENGTH = 100;
  const MAX_DESCRIPTION_LENGTH = 500;

  function asString(value) {
    return value === null || value === undefined ? "" : String(value).trim();
  }

  function escapeCsvValue(value) {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function truncateAtWord(value, maxLength) {
    if (scope.StockPinterestValidation && typeof scope.StockPinterestValidation.truncateAtWord === "function") {
      return scope.StockPinterestValidation.truncateAtWord(value, maxLength);
    }
    const text = asString(value);
    if (!text || text.length <= maxLength) return text;
    let truncated = text.slice(0, maxLength).trim();
    const lastSpace = truncated.lastIndexOf(" ");
    if (lastSpace >= Math.floor(maxLength * 0.6)) {
      truncated = truncated.slice(0, lastSpace).trim();
    }
    return truncated.replace(/[.,;:!?-]+$/, "").trim();
  }

  function makeKeywords(asset) {
    const value = asset && typeof asset === "object" ? asset : {};
    let keywordsList = [];

    if (scope.StockPinterestAssets && typeof scope.StockPinterestAssets.normalizeKeywords === "function") {
      keywordsList = scope.StockPinterestAssets.normalizeKeywords(value.keywords);
    } else if (Array.isArray(value.keywords)) {
      keywordsList = value.keywords.map((k) => asString(k).toLowerCase()).filter(Boolean);
    }

    if (!keywordsList.length) {
      const sourceLabel = value.source && scope.StockPinterestAssets
        ? scope.StockPinterestAssets.sourceLabel(value.source)
        : asString(value.source || "microstock");
      const assetType = asString(value.assetType || "Asset");
      keywordsList = [sourceLabel.toLowerCase(), assetType.toLowerCase()].filter(Boolean);
    }

    return keywordsList.filter((k, idx, arr) => arr.indexOf(k) === idx).join(", ");
  }

  function makeDescription(asset) {
    const value = asset && typeof asset === "object" ? asset : {};
    const existingDesc = asString(value.description);
    if (existingDesc) {
      return truncateAtWord(existingDesc, MAX_DESCRIPTION_LENGTH);
    }

    const title = asString(value.title || "Microstock asset");
    const assetType = asString(value.assetType || "Asset");
    const sourceLabel = value.source && scope.StockPinterestAssets
      ? scope.StockPinterestAssets.sourceLabel(value.source)
      : asString(value.source || "Microstock");
    const author = asString(value.authorName || value.attribution || sourceLabel);

    const fallback = `${title}. ${assetType} by ${author}.`;
    return truncateAtWord(fallback, MAX_DESCRIPTION_LENGTH);
  }

  function makeTitle(asset) {
    const value = asset && typeof asset === "object" ? asset : {};
    const sourceLabel = value.source && scope.StockPinterestAssets
      ? scope.StockPinterestAssets.sourceLabel(value.source)
      : "Microstock";
    const rawTitle = asString(value.title) || `${sourceLabel} asset`;
    return truncateAtWord(rawTitle, MAX_TITLE_LENGTH);
  }

  function makeRow(asset, boardName) {
    const value = asset && typeof asset === "object" ? asset : {};
    const mediaStatus = asString(value.mediaStatus || "ready").toLowerCase();

    if (mediaStatus === "blocked") {
      return null;
    }

    const mediaUrl = asString(value.mediaUrl || value.imageUrl);
    if (!mediaUrl) {
      return null;
    }

    const sourceUrl = asString(value.sourceUrl || value.detailUrl);

    return [
      makeTitle(value),
      mediaUrl,
      asString(boardName),
      "",
      makeDescription(value),
      sourceUrl,
      "",
      makeKeywords(value)
    ];
  }

  function buildCsv(assets, boardName) {
    const rows = [HEADERS];
    const assetList = Array.isArray(assets) ? assets : [];

    assetList.forEach((asset) => {
      const row = makeRow(asset, boardName);
      if (row) {
        rows.push(row);
      }
    });

    return `${rows.map((row) => row.map(escapeCsvValue).join(",")).join("\r\n")}\r\n`;
  }

  scope.StockPinterestCsv = Object.freeze({
    HEADERS,
    MAX_TITLE_LENGTH,
    MAX_DESCRIPTION_LENGTH,
    escapeCsvValue,
    makeKeywords,
    makeDescription,
    makeTitle,
    makeRow,
    buildCsv
  });
})(globalThis);
