(function (scope) {
  "use strict";

  function matches(urlValue) {
    try {
      const url = new URL(String(urlValue || ""));
      return url.protocol === "https:" && /(^|\.)stock\.adobe\.com$/i.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  function scan(root, currentUrl, settings) {
    if (!scope.AdobeStockScraper) {
      throw new Error("The Adobe Stock scanner is not available.");
    }
    const cfg = settings && typeof settings === "object" ? settings : {};
    const contributorConfig = {
      contributorId: cfg.adobeContributorId ? String(cfg.adobeContributorId).trim() : "",
      contributorUsername: cfg.adobeContributorUsername ? String(cfg.adobeContributorUsername).trim() : ""
    };
    const hasContributor = Boolean(contributorConfig.contributorId && contributorConfig.contributorUsername);
    const assets = scope.AdobeStockScraper.scanAdobeAssets(root, hasContributor ? contributorConfig : null);
    if (!assets || !assets.length) {
      const pageUrl = currentUrl || (typeof window !== "undefined" && window.location ? window.location.href : "");
      if (pageUrl && !/(^|\.)stock\.adobe\.com$/i.test(new URL(pageUrl).hostname)) {
        const error = new Error("This Adobe Stock page is not a supported portfolio, listing, or public asset page.");
        error.code = "UNSUPPORTED_PAGE";
        throw error;
      }
    }
    return assets
      .map((asset) => scope.StockPinterestAssets.normalizeAsset({
        source: "adobe",
        sourceAssetId: asset.contentId,
        title: asset.title,
        description: asset.description,
        imageUrl: asset.imageUrl,
        previewUrl: asset.imageUrl,
        mediaUrl: asset.imageUrl,
        mediaStatus: scope.StockPinterestAssets.MEDIA_STATUS.READY,
        sourceUrl: asset.detailUrl,
        assetType: asset.assetType,
        authorName: asset.authorName,
        keywords: asset.keywords,
        orderKey: asset.orderKey
      }))
      .filter(scope.StockPinterestAssets.isPublishableAsset);
  }

  scope.AdobeStockSource = Object.freeze({
    id: "adobe",
    label: "Adobe Stock",
    status: scope.StockPinterestAssets.SOURCE_STATUS.adobe,
    matches,
    scan
  });
})(globalThis);
