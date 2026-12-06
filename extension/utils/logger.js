(function (scope) {
  "use strict";

  const MAX_LOGS = 300;

  function sanitize(message) {
    return String(message || "")
      .replace(/(x-csrftoken|csrftoken|cookie)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
      .slice(0, 500);
  }

  async function log(message, level) {
    const entry = {
      timestamp: new Date().toISOString(),
      level: level || "info",
      message: sanitize(message)
    };

    try {
      const result = await chrome.storage.local.get("logs");
      const logs = Array.isArray(result.logs) ? result.logs : [];
      logs.push(entry);
      await chrome.storage.local.set({ logs: logs.slice(-MAX_LOGS) });
    } catch (_error) {
      // Logging must never break the publishing flow.
    }

    if (entry.level === "error") {
      console.error(`[${entry.timestamp}] ${entry.message}`);
    } else {
      console.info(`[${entry.timestamp}] ${entry.message}`);
    }
    return entry;
  }

  async function getLogs() {
    const result = await chrome.storage.local.get("logs");
    return Array.isArray(result.logs) ? result.logs : [];
  }

  async function clearLogs() {
    await chrome.storage.local.set({ logs: [] });
  }

  scope.StockPinterestLogger = Object.freeze({ log, getLogs, clearLogs, sanitize });
})(globalThis);
