(function (scope) {
  "use strict";

  const MAX_TITLE_LENGTH = 100;
  const MAX_DESCRIPTION_LENGTH = 500;

  function truncateAtWord(value, maxLength) {
    const text = String(value || "").trim();
    const limit = Number(maxLength);
    if (!text || !Number.isFinite(limit) || limit <= 0 || text.length <= limit) {
      return text;
    }

    let truncated = text.slice(0, limit).trim();
    const lastSpace = truncated.lastIndexOf(" ");
    if (lastSpace >= Math.floor(limit * 0.6)) {
      truncated = truncated.slice(0, lastSpace).trim();
    }
    return truncated.replace(/[.,;:!?-]+$/, "").trim();
  }

  function isValidHttpsUrl(value) {
    try {
      const url = new URL(String(value || ""));
      return url.protocol === "https:";
    } catch (_error) {
      return false;
    }
  }

  function validatePin(pin) {
    const errors = [];
    const value = pin || {};

    if (!String(value.boardId || "").trim()) {
      errors.push("Pinterest board belum dipilih.");
    }
    if (!String(value.title || "").trim()) {
      errors.push("The Pin title is empty.");
    } else if (String(value.title).length > MAX_TITLE_LENGTH) {
      errors.push(`The Pin title exceeds ${MAX_TITLE_LENGTH} characters.`);
    }
    if (String(value.description || "").length > MAX_DESCRIPTION_LENGTH) {
      errors.push(`The Pin description exceeds ${MAX_DESCRIPTION_LENGTH} characters.`);
    }
    if (!isValidHttpsUrl(value.imageUrl)) {
      errors.push("The image URL must be a valid HTTPS URL.");
    }
    if (!isValidHttpsUrl(value.link)) {
      errors.push("The asset source link must be a valid HTTPS URL.");
    }

    return { valid: errors.length === 0, errors };
  }

  function validateAssetForExport(asset, boardName) {
    const errors = [];
    const warnings = [];
    const a = asset || {};

    if (!String(boardName || "").trim()) {
      errors.push("Nama board Pinterest wajib diisi.");
    }

    const title = String(a.title || "").trim();
    if (!title) {
      errors.push("The asset title cannot be empty.");
    } else if (title.length > MAX_TITLE_LENGTH) {
      warnings.push(`The asset title was shortened from ${title.length} to ${MAX_TITLE_LENGTH} characters.`);
    }

    const desc = String(a.description || "").trim();
    if (desc.length > MAX_DESCRIPTION_LENGTH) {
      warnings.push(`The asset description was shortened from ${desc.length} to ${MAX_DESCRIPTION_LENGTH} characters.`);
    }

    const sourceUrl = String(a.sourceUrl || a.detailUrl || "").trim();
    if (!isValidHttpsUrl(sourceUrl)) {
      errors.push("The detail page source URL is invalid or does not use HTTPS.");
    }

    const mediaUrl = String(a.mediaUrl || a.imageUrl || "").trim();
    const mediaStatus = String(a.mediaStatus || "").toLowerCase();

    if (!isValidHttpsUrl(mediaUrl)) {
      errors.push("The media URL is invalid or does not use HTTPS.");
    } else if (mediaStatus === "blocked") {
      errors.push("The media URL is protected or unsupported for Pinterest export.");
    } else if (mediaStatus === "unknown") {
      warnings.push("The media URL status is unknown. Verify it before uploading to Pinterest.");
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }

  scope.StockPinterestValidation = Object.freeze({
    MAX_TITLE_LENGTH,
    MAX_DESCRIPTION_LENGTH,
    truncateAtWord,
    isValidHttpsUrl,
    validatePin,
    validateAssetForExport
  });
})(globalThis);
