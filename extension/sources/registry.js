(function (scope) {
  "use strict";

  const SUPPORTED_SOURCE_IDS = Object.freeze([
    "adobe",
    "dreamstime",
    "shutterstock",
    "123rf",
    "depositphotos",
    "freepik",
    "vecteezy",
    "canva"
  ]);

  function providers() {
    return [
      scope.AdobeStockSource,
      scope.DreamstimeSource,
      scope.ShutterstockSource,
      scope.OneTwoThreeRfSource,
      scope.DepositphotosSource,
      scope.FreepikSource,
      scope.VecteezySource,
      scope.CanvaSource || scope.CanvaOwnedDesignsSource
    ].filter(Boolean);
  }

  function getProviderById(id) {
    const target = String(id || "").toLowerCase().trim();
    return providers().find((p) => p && p.id && String(p.id).toLowerCase() === target) || null;
  }

  function getProviderForUrl(url) {
    if (!url) return null;
    return providers().find((provider) => provider && typeof provider.matches === "function" && provider.matches(url)) || null;
  }

  function scanPage(root, url, settings) {
    const provider = getProviderForUrl(url);
    if (!provider) {
      const error = new Error(
        "This page is not supported. Open Adobe Stock, Dreamstime, Shutterstock, 123RF, Depositphotos, Freepik, Vecteezy, or Canva."
      );
      error.code = "UNSUPPORTED_SOURCE";
      throw error;
    }
    const assets = provider.scan(root, url, settings);
    return { provider, assets };
  }

  scope.StockPinterestSources = Object.freeze({
    SUPPORTED_SOURCE_IDS,
    providers,
    getProviderById,
    getProviderForUrl,
    scanPage
  });
})(globalThis);
