(function (scope) {
  "use strict";

  const API_ORIGIN = "https://www.pinterest.com";
  const ENDPOINTS = Object.freeze({
    boards: "/resource/BoardPickerBoardsResource/get/",
    createPin: "/resource/PinResource/create/"
  });

  class PinterestHttpError extends Error {
    constructor(message, status, code) {
      super(message);
      this.name = "PinterestHttpError";
      this.status = Number(status || 0);
      this.code = code || (this.status === 429 ? "PINTEREST_RATE_LIMIT" : "PINTEREST_HTTP_ERROR");
      this.retryable = this.status === 429 || this.status >= 500;
    }
  }

  function parseResponseText(text) {
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch (_error) {
      return null;
    }
  }

  function getResponseMessage(payload, fallback) {
    if (!payload || typeof payload !== "object") {
      return fallback;
    }
    const resource = payload.resource_response || payload.resourceResponse || payload;
    return String(resource.message || payload.message || payload.error || fallback);
  }

  async function request(path, options) {
    const config = { method: "GET", query: {}, form: null, ...(options || {}) };
    const url = new URL(`${API_ORIGIN}${path}`);
    Object.entries(config.query || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    });

    const headers = {
      Accept: "application/json, text/plain, */*",
      "X-Requested-With": "XMLHttpRequest"
    };
    const fetchOptions = {
      method: config.method,
      credentials: "include",
      cache: "no-store",
      headers
    };

    if (config.method !== "GET") {
      const csrfToken = await scope.StockPinterestAuth.getCsrfToken();
      if (!csrfToken) {
        throw new PinterestHttpError("The Pinterest session is unavailable. Sign in again.", 403, "PINTEREST_CSRF_MISSING");
      }
      headers["X-CSRFToken"] = csrfToken;
      headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
      const form = new URLSearchParams();
      Object.entries(config.form || {}).forEach(([key, value]) => {
        form.set(key, typeof value === "string" ? value : JSON.stringify(value));
      });
      fetchOptions.body = form.toString();
    }

    let response;
    let text;
    try {
      response = await fetch(url.href, fetchOptions);
      text = await response.text();
    } catch (error) {
      const networkError = new Error("The Pinterest network request failed.");
      networkError.name = "NetworkError";
      networkError.code = "NETWORK_ERROR";
      networkError.retryable = true;
      networkError.cause = error;
      throw networkError;
    }

    const payload = parseResponseText(text);
    if (!response.ok) {
      throw new PinterestHttpError(
        getResponseMessage(payload, `Pinterest mengembalikan HTTP ${response.status}.`),
        response.status
      );
    }

    const resource = payload && (payload.resource_response || payload.resourceResponse);
    if (resource && (resource.status === "failure" || resource.status_code >= 400 || resource.error)) {
      const status = Number(resource.status_code || 400);
      throw new PinterestHttpError(getResponseMessage(payload, "Pinterest menolak request."), status);
    }

    return payload;
  }

  function collectObjects(value, output, seen, depth) {
    if (!value || typeof value !== "object" || depth > 10 || seen.has(value)) {
      return;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item) => collectObjects(item, output, seen, depth + 1));
      return;
    }
    output.push(value);
    Object.values(value).forEach((child) => {
      if (child && typeof child === "object") {
        collectObjects(child, output, seen, depth + 1);
      }
    });
  }

  function parseBoards(payload) {
    const objects = [];
    collectObjects(payload, objects, new Set(), 0);
    const seen = new Set();
    const boards = [];

    objects.forEach((object) => {
      const id = object.id || object.board_id || object.boardId;
      const name = object.name || object.board_name || object.boardName;
      if (!id || !name || typeof name === "object") {
        return;
      }
      const key = String(id);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      boards.push({
        id: key,
        name: String(name),
        url: object.url ? String(object.url) : object.board_url ? String(object.board_url) : ""
      });
    });

    return boards.sort((left, right) => left.name.localeCompare(right.name));
  }

  function extractResourceData(payload) {
    return payload && (payload.resource_response?.data || payload.resourceResponse?.data || payload.data || payload);
  }

  async function getBoards() {
    const data = {
      options: {
        page_size: 250
      },
      context: {}
    };
    const payload = await request(ENDPOINTS.boards, {
      query: {
        source_url: "/",
        data: JSON.stringify(data)
      }
    });
    return parseBoards(extractResourceData(payload));
  }

  async function createPin(pin) {
    const data = {
      options: {
        board_id: String(pin.boardId),
        image_url: String(pin.imageUrl),
        title: String(pin.title),
        description: String(pin.description || ""),
        link: String(pin.link)
      },
      context: {}
    };
    return request(ENDPOINTS.createPin, {
      method: "POST",
      form: {
        source_url: "/pin/create/",
        data: JSON.stringify(data)
      }
    });
  }

  scope.StockPinterestApi = Object.freeze({
    API_ORIGIN,
    ENDPOINTS,
    PinterestHttpError,
    request,
    parseBoards,
    getBoards,
    createPin
  });
})(globalThis);
