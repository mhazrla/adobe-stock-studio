(function () {
  "use strict";

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || (message.action !== "SCAN_STOCK_ASSETS" && message.action !== "SCAN_ADOBE_ASSETS")) {
      return false;
    }

    try {
      const settings = message && typeof message.settings === "object" ? message.settings : undefined;
      const result = globalThis.StockPinterestSources.scanPage(document, window.location.href, settings);
      sendResponse({
        ok: true,
        source: { id: result.provider.id, label: result.provider.label },
        assets: result.assets
      });
    } catch (error) {
      sendResponse({
        ok: false,
        error: {
          code: error && error.code ? error.code : "STOCK_SCAN_FAILED",
          message: error && error.message ? error.message : "The microstock page could not be scanned."
        }
      });
    }
    return true;
  });
})();
