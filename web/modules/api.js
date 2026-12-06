/**
 * Shared HTTP client, formatting, DOM escaping, and UI toast helpers.
 */

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export async function api(path, options = {}) {
  const opts = { ...options };
  const headers = { ...(opts.headers || {}) };
  if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  opts.headers = headers;

  const res = await fetch(path, opts);
  const ctype = res.headers.get("content-type") || "";
  let data = null;
  if (ctype.includes("application/json")) {
    data = await res.json().catch(() => null);
  } else {
    const text = await res.text().catch(() => "");
    data = text ? { text } : null;
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

export async function apiForm(path, formData) {
  const res = await fetch(path, { method: "POST", body: formData });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error((data && data.error) || `Upload failed (${res.status})`);
  }
  return data;
}

export function toast(message, kind = "info", durationMs = 4200) {
  const area = document.getElementById("toastArea");
  if (!area) return;
  const el = document.createElement("div");
  el.className = `toast${kind === "ok" ? " ok" : kind === "error" ? " error" : ""}`;
  el.setAttribute("role", kind === "error" ? "alert" : "status");
  el.textContent = String(message || "");
  area.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, durationMs);
}

export async function copyText(text, successMessage = "Copied to clipboard") {
  const str = String(text ?? "");
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(str);
    } else {
      throw new Error("Clipboard API unavailable");
    }
    toast(successMessage, "ok");
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = str;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast(successMessage, "ok");
      return true;
    } catch {
      toast("Could not copy to clipboard", "error");
      return false;
    }
  }
}

export function downloadBlob(content, filename, mime = "text/plain;charset=utf-8") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "-";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatMp(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!w || !h) return "-";
  return `${((w * h) / 1_000_000).toFixed(2)} MP`;
}

export function statusBadgeClass(status) {
  const s = String(status || "").toLowerCase();
  if (s === "done" || s === "ok" || s === "healthy" || s === "safe") return "ok";
  if (s === "running" || s === "queued") return "teal";
  if (s === "capped" || s === "cooldown" || s === "interrupted" || s.startsWith("partial") || s === "skipped" || s === "warning") return "warn";
  if (s === "error" || s === "invalid" || s === "exceeds" || s === "failed") return "bad";
  return "";
}

export function modelOptionsHtml(models, selected = "", includeDefault = true) {
  const list = Array.isArray(models) && models.length ? models : ["gemini-3.5-flash-lite", "gemini-3.5-flash"];
  const parts = [];
  if (includeDefault) {
    parts.push(`<option value=""${selected ? "" : " selected"}>Default from Settings</option>`);
  }
  const seen = new Set();
  for (const m of list) {
    seen.add(m);
    parts.push(`<option value="${esc(m)}"${selected === m ? " selected" : ""}>${esc(m)}</option>`);
  }
  if (selected && !seen.has(selected)) {
    parts.push(`<option value="${esc(selected)}" selected>${esc(selected)}</option>`);
  }
  return parts.join("");
}

export async function openFolderInExplorer(pathStr) {
  if (!pathStr) {
    toast("No folder path available", "error");
    return;
  }
  try {
    await api("/api/fs/open", { method: "POST", body: { path: pathStr } });
    toast("Opened folder in Explorer", "ok");
  } catch (err) {
    toast(err.message, "error");
  }
}

export function probeLocalMediaFile(file) {
  const name = file.name || "file";
  const lower = name.toLowerCase();
  const isVideo = /\.(mp4|mkv|mov|avi|webm)$/i.test(lower) || (file.type || "").startsWith("video/");
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const done = (width, height, error = "") => {
      URL.revokeObjectURL(url);
      resolve({
        name,
        kind: isVideo ? "video" : "image",
        width: width || null,
        height: height || null,
        size_bytes: file.size || 0,
        error,
      });
    };
    if (isVideo) {
      const video = document.createElement("video");
      video.preload = "metadata";
      const timer = window.setTimeout(() => done(null, null, "Video metadata timeout"), 4000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        done(video.videoWidth, video.videoHeight, video.videoWidth ? "" : "Could not read video size");
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        done(null, null, "Browser could not preview codec (server FFmpeg will probe)");
      };
      video.src = url;
    } else {
      const img = new Image();
      img.onload = () => done(img.naturalWidth, img.naturalHeight);
      img.onerror = () => done(null, null, "Could not read image dimensions");
      img.src = url;
    }
  });
}
