"use strict";

importScripts(
  "../sources/asset-contract.js",
  "../utils/storage.js",
  "../utils/retry.js",
  "../utils/logger.js",
  "../utils/validation.js",
  "pinterest-auth.js",
  "pinterest-api.js",
  "pinterest-boards.js",
  "metadata-provider.js",
  "pinterest-pin.js"
);

if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === "function") {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error("Side Panel setup failed:", error));
}

const publisher = new PinterestPublisher();
const boardsAdapter = new StockPinterestBoards.PinterestBoards();
let activeJob = null;
let restorePromise = null;

class PublishStoppedError extends Error {
  constructor() {
    super("Publishing dihentikan oleh user.");
    this.name = "PublishStoppedError";
    this.code = "PUBLISH_STOPPED";
  }
}

function serializeError(error) {
  return {
    code: error && error.code ? String(error.code) : "UNKNOWN_ERROR",
    status: error && error.status ? Number(error.status) : 0,
    message: error && error.message ? String(error.message) : "An unknown error occurred."
  };
}

function sendEvent(event, payload) {
  try {
    chrome.runtime.sendMessage({ type: "PUBLISH_EVENT", event, ...(payload || {}) }).catch(() => {});
  } catch (_error) {
    // The popup may be closed. Publishing must continue without it.
  }
}

async function log(message, level) {
  return StockPinterestLogger.log(message, level);
}

function makeCounts(total) {
  return {
    total,
    pending: total,
    publishing: 0,
    success: 0,
    failed: 0,
    skipped: 0,
    alreadyPublished: 0,
    retrying: 0
  };
}

function copyCounts(counts) {
  return { ...counts };
}

function countBucket(status) {
  if (status === "publishing") return "publishing";
  if (status === "success") return "success";
  if (status === "failed") return "failed";
  if (status === "skipped") return "skipped";
  if (status === "already-published") return "alreadyPublished";
  if (status === "retrying") return "retrying";
  return "pending";
}

function recount(items) {
  const counts = makeCounts(Array.isArray(items) ? items.length : 0);
  counts.pending = 0;
  (items || []).forEach((item) => {
    counts[countBucket(item.status)] += 1;
  });
  return counts;
}

function updateStatusCounts(counts, previousStatus, nextStatus) {
  const oldBucket = countBucket(previousStatus);
  const newBucket = countBucket(nextStatus);
  if (oldBucket !== newBucket && counts[oldBucket] > 0) counts[oldBucket] -= 1;
  if (oldBucket !== newBucket) counts[newBucket] += 1;
}

function isTerminal(status) {
  return ["success", "failed", "skipped", "already-published"].includes(status);
}

function assetIdentity(asset) {
  return StockPinterestAssets.assetKey(asset) || asset.imageUrl || "tanpa ID";
}

function createJob(assets, options) {
  const interval = StockPinterestStorage.ALLOWED_INTERVALS.includes(Number(options.pinInterval))
    ? Number(options.pinInterval)
    : 5000;
  const items = assets.map((asset) => ({
    asset,
    status: "pending",
    message: "Menunggu antrean."
  }));

  return {
    id: `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    boardId: String(options.boardId || ""),
    interval,
    autoSkipPublished: options.autoSkipPublished !== false,
    forceRepublish: options.forceRepublish === true,
    items,
    counts: makeCounts(items.length),
    nextIndex: 0,
    paused: false,
    stopRequested: false,
    startedAt: new Date().toISOString(),
    running: false
  };
}

function serializableJob(job) {
  const { running, ...saved } = job;
  return { ...saved, updatedAt: new Date().toISOString() };
}

async function persistJob(job) {
  if (activeJob === job) {
    await StockPinterestStorage.saveActiveJob(serializableJob(job));
  }
}

async function emitItem(job, index, status, message) {
  const item = job.items[index];
  const previousStatus = item.status;
  updateStatusCounts(job.counts, previousStatus, status);
  item.status = status;
  item.message = String(message || "");
  await persistJob(job);
  sendEvent("item", {
    jobId: job.id,
    index,
    asset: item.asset,
    status,
    message: item.message,
    counts: copyCounts(job.counts)
  });
}

async function waitWithController(job, milliseconds) {
  let remaining = Math.max(0, Number(milliseconds) || 0);
  while (remaining > 0) {
    if (job.stopRequested) throw new PublishStoppedError();
    while (job.paused && !job.stopRequested) {
      await StockPinterestRetry.sleep(250);
    }
    if (job.stopRequested) throw new PublishStoppedError();
    const slice = Math.min(250, remaining);
    await StockPinterestRetry.sleep(slice);
    remaining -= slice;
  }
}

async function runQueue(job) {
  if (job.running) return;
  job.running = true;
  await persistJob(job);
  await log(`Publishing queue started: ${job.items.length} asset(s).`);
  sendEvent("started", {
    jobId: job.id,
    total: job.items.length,
    counts: copyCounts(job.counts)
  });

  try {
    for (let index = Number(job.nextIndex) || 0; index < job.items.length; index += 1) {
      if (job.stopRequested) throw new PublishStoppedError();

      const item = job.items[index];
      if (isTerminal(item.status)) {
        job.nextIndex = index + 1;
        await persistJob(job);
        continue;
      }

      const asset = StockPinterestAssets.normalizeAsset(item.asset);
      item.asset = asset;
      const identity = assetIdentity(asset);
      job.nextIndex = index;
      await persistJob(job);

      if (job.autoSkipPublished && !job.forceRepublish && await StockPinterestStorage.isPublished(asset, job.boardId)) {
        await emitItem(job, index, "already-published", "This asset has already been published to this board.");
        job.nextIndex = index + 1;
        await persistJob(job);
        await log(`Skipped already published asset ${identity}.`);
        continue;
      }

      await emitItem(job, index, "publishing", `Publishing asset ${identity}.`);
      await log(`Publishing asset ${identity}.`);

      try {
        const prepared = await publisher.preparePin(asset, job.boardId);
        const response = await StockPinterestRetry.withExponentialBackoff(
          () => publisher.createPin(prepared.pin),
          {
            maxAttempts: 3,
            delays: [5000, 15000],
            sleepFn: (milliseconds) => waitWithController(job, milliseconds),
            onRetry: async ({ attempt, delayMs, error }) => {
              const reason = error && error.status === 429
                ? "Pinterest rate limit reached; retrying"
                : "Request failed; retrying";
              await emitItem(job, index, "retrying", `${reason} dalam ${Math.ceil(delayMs / 1000)} detik (attempt ${attempt}/3).`);
              await log(`Retry asset ${identity} (${attempt}/3).`);
            }
          }
        );

        const responseData = response && (response.resource_response?.data || response.resourceResponse?.data || response.data || {});
        const pinId = responseData && (responseData.id || responseData.pin_id || responseData.pinId);
        await StockPinterestStorage.savePublished({
          source: asset.source,
          sourceAssetId: asset.sourceAssetId,
          imageUrl: asset.imageUrl,
          boardId: job.boardId,
          publishedAt: new Date().toISOString(),
          pinId,
          title: asset.title,
          sourceUrl: asset.sourceUrl
        });
        await emitItem(job, index, "success", "The Pin was created on Pinterest.");
        await log(`Success publishing asset ${identity}.`);
      } catch (error) {
        const message = error && error.code === "PIN_VALIDATION_FAILED"
          ? `Validation failed: ${error.message}`
          : error && error.message
            ? error.message
            : "The Pin could not be created.";
        await emitItem(job, index, "failed", message);
        await log(`Failed asset ${identity}: ${message}`, "error");
      }

      job.nextIndex = index + 1;
      await persistJob(job);
      if (index < job.items.length - 1) await waitWithController(job, job.interval);
    }
  } catch (error) {
    if (error && error.code === "PUBLISH_STOPPED") {
      for (let index = 0; index < job.items.length; index += 1) {
        if (!isTerminal(job.items[index].status)) {
          await emitItem(job, index, "skipped", "Publishing dihentikan oleh user.");
        }
      }
      await log("Publishing dihentikan oleh user.");
    } else {
      await log(`Queue stopped unexpectedly: ${error && error.message ? error.message : "unknown error"}.`, "error");
    }
  } finally {
    const summary = copyCounts(job.counts);
    sendEvent("finished", {
      jobId: job.id,
      counts: summary,
      message: "Publishing complete"
    });
    await log(`Publishing complete. Success: ${summary.success}, Failed: ${summary.failed}, Skipped: ${summary.skipped + summary.alreadyPublished}.`);
    if (activeJob === job) {
      activeJob = null;
      await StockPinterestStorage.clearActiveJob();
    }
  }
}

function restoreJob(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.items) || !value.boardId) return null;
  const items = value.items
    .map((item) => {
      const wasInFlight = item && (item.status === "publishing" || item.status === "retrying");
      return {
        asset: StockPinterestAssets.normalizeAsset(item && item.asset),
        status: wasInFlight ? "pending" : item && item.status || "pending",
        message: wasInFlight
          ? "Resuming the queue after the service worker restarted."
          : String(item && item.message || "Menunggu antrean.")
      };
    })
    .filter((item) => StockPinterestAssets.isPublishableAsset(item.asset));
  if (!items.length) return null;

  const requestedIndex = Math.max(0, Number(value.nextIndex) || 0);
  return {
    id: String(value.id || `restored-${Date.now()}`),
    boardId: String(value.boardId),
    interval: StockPinterestStorage.ALLOWED_INTERVALS.includes(Number(value.interval)) ? Number(value.interval) : 5000,
    autoSkipPublished: value.autoSkipPublished !== false,
    forceRepublish: value.forceRepublish === true,
    items,
    counts: recount(items),
    nextIndex: Math.min(requestedIndex, items.length - 1),
    paused: value.paused === true,
    stopRequested: value.stopRequested === true,
    startedAt: value.startedAt || new Date().toISOString(),
    running: false
  };
}

async function restoreActiveJob() {
  if (activeJob) return activeJob;
  const stored = await StockPinterestStorage.getActiveJob();
  const job = restoreJob(stored);
  if (!job) return null;
  activeJob = job;
  await persistJob(job);
  await log(`Restored publishing queue ${job.id}.`);
  if (!job.paused) {
    runQueue(job).catch(async (error) => {
      await log(`Restored queue error: ${error && error.message ? error.message : "unknown error"}.`, "error");
    });
  }
  return job;
}

function ensureRestore() {
  if (!restorePromise) restorePromise = restoreActiveJob();
  return restorePromise;
}

async function startQueue(payload) {
  await ensureRestore();
  if (activeJob) {
    const error = new Error("A publishing queue is already running.");
    error.code = "PUBLISH_ALREADY_RUNNING";
    throw error;
  }

  const candidates = Array.isArray(payload && payload.assets) ? payload.assets : [];
  const assets = candidates
    .map((asset) => StockPinterestAssets.normalizeAsset(asset))
    .filter(StockPinterestAssets.isPublishableAsset);
  const boardId = String((payload && payload.boardId) || "");
  if (!assets.length) {
    const error = new Error("Select at least one valid asset from a supported source.");
    error.code = "NO_ASSETS_SELECTED";
    throw error;
  }
  if (!boardId) {
    const error = new Error("Select a Pinterest board first.");
    error.code = "BOARD_REQUIRED";
    throw error;
  }

  const job = createJob(assets, payload || {});
  activeJob = job;
  await persistJob(job);
  // Do not await here: the popup gets a job ID immediately and can show progress.
  runQueue(job).catch(async (error) => {
    await log(`Queue error: ${error && error.message ? error.message : "unknown error"}.`, "error");
    if (activeJob === job) {
      activeJob = null;
      await StockPinterestStorage.clearActiveJob();
    }
  });
  return { jobId: job.id, total: assets.length };
}

async function getBoards(forceRefresh) {
  const session = await publisher.checkSession();
  if (!session.loggedIn) {
    const error = new Error(session.reason || "Pinterest belum login.");
    error.code = "PINTEREST_NOT_LOGGED_IN";
    throw error;
  }

  if (!forceRefresh) {
    const cached = await StockPinterestStorage.getCachedBoards();
    const cacheIsFresh = cached.cachedAt && Date.now() - cached.cachedAt < 15 * 60 * 1000;
    if (cacheIsFresh && cached.boards.length) return { boards: cached.boards, cached: true, cachedAt: cached.cachedAt };
  }

  const boards = await boardsAdapter.getBoards();
  await StockPinterestStorage.saveBoards(boards);
  await log(`Loaded ${boards.length} Pinterest board(s).`);
  return { boards, cached: false, cachedAt: Date.now() };
}

function jobSnapshot(job) {
  return job
    ? {
        jobId: job.id,
        paused: job.paused,
        counts: copyCounts(job.counts),
        items: job.items.map((item) => ({ asset: item.asset, status: item.status, message: item.message }))
      }
    : null;
}

async function routeMessage(message) {
  switch (message && message.action) {
    case "GET_SETTINGS":
      return { settings: await StockPinterestStorage.getSettings() };
    case "SAVE_SETTINGS":
      return { settings: await StockPinterestStorage.saveSettings(message.settings || {}) };
    case "CHECK_PINTEREST_SESSION":
      return { session: await publisher.checkSession() };
    case "GET_BOARDS":
      return await getBoards(Boolean(message.forceRefresh));
    case "OPEN_PINTEREST_LOGIN":
      await chrome.tabs.create({ url: StockPinterestAuth.LOGIN_URL });
      return { opened: true };
    case "START_PUBLISH":
      return await startQueue(message);
    case "PAUSE_PUBLISH":
      await ensureRestore();
      if (activeJob) {
        activeJob.paused = true;
        await persistJob(activeJob);
        sendEvent("paused", { jobId: activeJob.id });
      }
      return { paused: Boolean(activeJob) };
    case "RESUME_PUBLISH":
      await ensureRestore();
      if (activeJob) {
        activeJob.paused = false;
        await persistJob(activeJob);
        sendEvent("resumed", { jobId: activeJob.id });
        if (!activeJob.running) runQueue(activeJob).catch(() => {});
      }
      return { resumed: Boolean(activeJob) };
    case "STOP_PUBLISH":
      await ensureRestore();
      if (activeJob) {
        activeJob.stopRequested = true;
        activeJob.paused = false;
        await persistJob(activeJob);
        sendEvent("stopping", { jobId: activeJob.id });
        if (!activeJob.running) runQueue(activeJob).catch(() => {});
      }
      return { stopping: Boolean(activeJob) };
    case "GET_JOB_STATE":
      await ensureRestore();
      return { job: jobSnapshot(activeJob) };
    case "GET_LOGS":
      return { logs: await StockPinterestLogger.getLogs() };
    case "CLEAR_LOGS":
      await StockPinterestLogger.clearLogs();
      return { cleared: true };
    default:
      return { ignored: true };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  routeMessage(message)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => sendResponse({ ok: false, error: serializeError(error) }));
  return true;
});

ensureRestore().catch((error) => log(`Could not restore queue: ${error && error.message ? error.message : "unknown error"}.`, "error"));
