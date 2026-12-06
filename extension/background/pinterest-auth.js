(function (scope) {
  "use strict";

  const PINTEREST_ORIGIN = "https://www.pinterest.com";
  const AUTH_ENDPOINT = `${PINTEREST_ORIGIN}/resource/UserSessionResource/get/`;
  const LOGIN_URL = `${PINTEREST_ORIGIN}/login/`;

  function getNestedValue(value, keys, depth) {
    if (!value || typeof value !== "object" || depth > 8) {
      return undefined;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        const found = getNestedValue(item, keys, depth + 1);
        if (found !== undefined) {
          return found;
        }
      }
      return undefined;
    }

    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        return value[key];
      }
    }

    for (const child of Object.values(value)) {
      if (child && typeof child === "object") {
        const found = getNestedValue(child, keys, depth + 1);
        if (found !== undefined) {
          return found;
        }
      }
    }
    return undefined;
  }

  function getUser(response) {
    const user = getNestedValue(response, ["user", "viewer", "me"], 0);
    if (user && typeof user === "object") {
      return {
        id: user.id ? String(user.id) : "",
        username: user.username ? String(user.username) : "",
        fullName: user.full_name ? String(user.full_name) : user.fullName ? String(user.fullName) : ""
      };
    }
    return null;
  }

  function parseSessionPayload(payload) {
    const authenticated = getNestedValue(payload, ["authenticated", "is_authenticated", "isAuthenticated", "logged_in", "loggedIn"], 0);
    const user = getUser(payload);
    if (authenticated === false || authenticated === 0 || authenticated === "false") {
      return { loggedIn: false, user: null };
    }
    if (authenticated === true || authenticated === 1 || authenticated === "true" || user) {
      return { loggedIn: true, user };
    }
    return null;
  }

  async function fetchJson(url, options) {
    const response = await fetch(url, {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json, text/plain, */*" },
      ...(options || {})
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch (_error) {
      payload = null;
    }
    return { response, payload, text };
  }

  async function checkSession() {
    try {
      const query = new URLSearchParams({ source_url: "/" });
      const result = await fetchJson(`${AUTH_ENDPOINT}?${query.toString()}`);
      if (result.response.status === 401 || result.response.status === 403) {
        return { loggedIn: false, user: null, reason: "The Pinterest session is inactive." };
      }

      const parsed = parseSessionPayload(result.payload);
      if (parsed) {
        return { ...parsed, reason: parsed.loggedIn ? "The Pinterest session is active." : "The Pinterest session is inactive." };
      }

      // Some Pinterest deployments return a shell page or a response without the
      // session flag. A lightweight homepage fallback keeps detection resilient.
      const homepage = await fetchJson(`${PINTEREST_ORIGIN}/`);
      const homeParsed = parseSessionPayload(homepage.payload);
      if (homeParsed) {
        return { ...homeParsed, reason: homeParsed.loggedIn ? "The Pinterest session is active." : "The Pinterest session is inactive." };
      }

      const html = homepage.text || result.text || "";
      const looksAuthenticated = /"is_authenticated"\s*:\s*true|"authenticated"\s*:\s*true|pinterest_user_id/i.test(html);
      return {
        loggedIn: looksAuthenticated,
        user: null,
        reason: looksAuthenticated ? "The Pinterest session is active." : "The Pinterest session is inactive."
      };
    } catch (error) {
      return {
        loggedIn: false,
        user: null,
        reason: "Pinterest could not be reached. Check your internet connection."
      };
    }
  }

  async function getCsrfToken() {
    if (!chrome.cookies || typeof chrome.cookies.get !== "function") {
      return "";
    }

    const urls = ["https://www.pinterest.com/", "https://id.pinterest.com/"];
    for (const url of urls) {
      try {
        const cookie = await chrome.cookies.get({ url, name: "csrftoken" });
        if (cookie && cookie.value) {
          return String(cookie.value);
        }
      } catch (_error) {
        // Try the next Pinterest host without exposing cookie details.
      }
    }
    return "";
  }

  scope.StockPinterestAuth = Object.freeze({
    PINTEREST_ORIGIN,
    LOGIN_URL,
    checkSession,
    getCsrfToken
  });
})(globalThis);
