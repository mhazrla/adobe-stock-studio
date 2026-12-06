const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const rootDir = path.join(__dirname, "..");

function loadGlobal(relativePath) {
  const context = {
    URL,
    console,
    setTimeout,
    clearTimeout,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Set,
    RegExp,
    JSON
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  return context;
}

test("Asset Contract: normalizes complete asset contract with backward compatibility", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const legacyInput = {
    source: "adobe",
    contentId: "998877",
    title: "Vintage poster",
    imageUrl: "https://example.com/poster.jpg",
    detailUrl: "https://stock.adobe.com/images/vintage-poster/998877",
    assetType: "Vector",
    attribution: "Artist1"
  };

  const normalized = assetsApi.normalizeAsset(legacyInput);
  assert.equal(normalized.source, "adobe");
  assert.equal(normalized.sourceAssetId, "998877");
  assert.equal(normalized.title, "Vintage poster");
  assert.equal(normalized.imageUrl, "https://example.com/poster.jpg");
  assert.equal(normalized.previewUrl, "https://example.com/poster.jpg");
  assert.equal(normalized.mediaUrl, "https://example.com/poster.jpg");
  assert.equal(normalized.mediaStatus, "ready");
  assert.equal(normalized.sourceUrl, "https://stock.adobe.com/images/vintage-poster/998877");
  assert.equal(normalized.assetType, "Vector");
  assert.equal(normalized.attribution, "Artist1");
  assert.deepEqual(Array.from(normalized.keywords), []);
  assert.deepEqual(Array.from(normalized.scanWarnings), []);
});

test("Asset Contract: normalizes mediaStatus and flags blocked/unknown media", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const blockedInput = {
    source: "freepik",
    sourceAssetId: "4001",
    title: "Watermarked mockup",
    previewUrl: "https://example.com/preview.jpg",
    mediaUrl: "data:image/png;base64,invalid",
    mediaStatus: "blocked"
  };
  const normalizedBlocked = assetsApi.normalizeAsset(blockedInput);
  assert.equal(normalizedBlocked.mediaStatus, "blocked");
  assert.equal(assetsApi.isExportableToPinterest(normalizedBlocked), false);
  assert.ok(normalizedBlocked.scanWarnings.length > 0);

  const readyInput = {
    source: "vecteezy",
    sourceAssetId: "5001",
    title: "Clean vector",
    previewUrl: "https://static.vecteezy.com/image.jpg",
    mediaUrl: "https://static.vecteezy.com/image.jpg",
    sourceUrl: "https://www.vecteezy.com/vector-art/5001",
    mediaStatus: "ready"
  };
  const normalizedReady = assetsApi.normalizeAsset(readyInput);
  assert.equal(normalizedReady.mediaStatus, "ready");
  assert.equal(assetsApi.isExportableToPinterest(normalizedReady), true);
});

test("Asset Contract: normalizes and deduplicates keywords correctly", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const rawKeywords = ["#Cat", "cute cat", "cat", "DOG", "a", "dog", "cute cat", "illustration!"];
  const cleaned = assetsApi.normalizeKeywords(rawKeywords);

  assert.deepEqual(Array.from(cleaned), ["cat", "cute cat", "dog", "illustration"]);

  const fromString = assetsApi.normalizeKeywords("nature, Forest, trees; nature | #green");
  assert.deepEqual(Array.from(fromString), ["nature", "forest", "trees", "green"]);
});

test("Asset Contract: duplicateKey incorporates source, sourceAssetId, and boardName", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const asset = {
    source: "shutterstock",
    sourceAssetId: "12345",
    title: "Test photo"
  };

  const key1 = assetsApi.duplicateKey(asset, "Animals / Dogs");
  const key2 = assetsApi.duplicateKey(asset, "animals / dogs");
  const key3 = assetsApi.duplicateKey(asset, "Nature / Forests");

  assert.equal(key1, "shutterstock:12345:animals / dogs");
  assert.equal(key1, key2);
  assert.notEqual(key1, key3);

  // Different source with same ID produces different key
  const asset123rf = { source: "123rf", sourceAssetId: "12345" };
  assert.notEqual(assetsApi.duplicateKey(asset, "Board"), assetsApi.duplicateKey(asset123rf, "Board"));
});

test("Asset Contract: toNumericAssetId returns NaN for blank and non-numeric ids", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const numeric = assetsApi.toNumericAssetId({ source: "adobe", sourceAssetId: "2147931158" });
  assert.equal(numeric, 2147931158);
  assert.ok(Number.isFinite(numeric));

  const alphanumeric = assetsApi.toNumericAssetId({ source: "canva", sourceAssetId: "EAHTdHfCiBo" });
  assert.ok(Number.isNaN(alphanumeric));

  assert.ok(Number.isNaN(assetsApi.toNumericAssetId({ source: "adobe", sourceAssetId: "" })));
  assert.ok(Number.isNaN(assetsApi.toNumericAssetId({ source: "adobe", sourceAssetId: "   " })));
  assert.ok(Number.isNaN(assetsApi.toNumericAssetId({ source: "adobe" })));
  assert.ok(Number.isNaN(assetsApi.toNumericAssetId(null)));
  assert.ok(Number.isNaN(assetsApi.toNumericAssetId(undefined)));

  // normalizeAsset resolves the id from legacy fields into a string first.
  const normalized = assetsApi.normalizeAsset({ source: "shutterstock", content_id: "2315020963" });
  assert.equal(normalized.sourceAssetId, "2315020963");
  assert.equal(assetsApi.toNumericAssetId(normalized), 2315020963);
});

test("Asset Contract: isSortableByAssetId detects numeric ids across a list", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const numericList = [
    { source: "adobe", sourceAssetId: "2147931158" },
    { source: "shutterstock", sourceAssetId: "2315020963" }
  ];
  assert.equal(assetsApi.isSortableByAssetId(numericList), true);

  const mixedList = numericList.concat({ source: "canva", sourceAssetId: "EAHTdHfCiBo" });
  assert.equal(assetsApi.isSortableByAssetId(mixedList), true);

  const alphanumericList = [
    { source: "canva", sourceAssetId: "EAHTdHfCiBo" },
    { source: "canva", sourceAssetId: "BXYZ12ab" }
  ];
  assert.equal(assetsApi.isSortableByAssetId(alphanumericList), false);

  assert.equal(assetsApi.isSortableByAssetId([]), false);
  assert.equal(assetsApi.isSortableByAssetId(undefined), false);
  assert.equal(assetsApi.isSortableByAssetId(null), false);
  assert.equal(assetsApi.isSortableByAssetId({ source: "adobe", sourceAssetId: "10" }), false);
});

test("Asset Contract: sortAssetsByAssetId orders by File ID descending and ascending", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;
  const { ID_DESC, ID_ASC } = assetsApi.SORT_MODES;

  const assets = [
    assetsApi.normalizeAsset({ source: "adobe", contentId: "2147931158", orderKey: 1 }),
    assetsApi.normalizeAsset({ source: "shutterstock", content_id: "2315020963", orderKey: 2 }),
    assetsApi.normalizeAsset({ source: "123rf", assetId: "998877", orderKey: 3 })
  ];

  const desc = assetsApi.sortAssetsByAssetId(assets, ID_DESC);
  assert.deepEqual(desc.map((asset) => asset.sourceAssetId), ["2315020963", "2147931158", "998877"]);

  const asc = assetsApi.sortAssetsByAssetId(assets, ID_ASC);
  assert.deepEqual(asc.map((asset) => asset.sourceAssetId), ["998877", "2147931158", "2315020963"]);
});

test("Asset Contract: sortAssetsByAssetId sinks non-numeric ids in both directions", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;
  const { ID_DESC, ID_ASC } = assetsApi.SORT_MODES;

  const canvaA = assetsApi.normalizeAsset({ source: "canva", id: "EAHTdHfCiBo", orderKey: 1 });
  const adobe = assetsApi.normalizeAsset({ source: "adobe", contentId: "2147931158", orderKey: 2 });
  const canvaB = assetsApi.normalizeAsset({ source: "canva", id: "BQzx99ZZ", orderKey: 3 });
  const shutterstock = assetsApi.normalizeAsset({ source: "shutterstock", content_id: "2315020963", orderKey: 4 });
  const assets = [canvaA, adobe, canvaB, shutterstock];

  const desc = assetsApi.sortAssetsByAssetId(assets, ID_DESC);
  assert.deepEqual(desc.map((asset) => asset.sourceAssetId), [
    "2315020963",
    "2147931158",
    "EAHTdHfCiBo",
    "BQzx99ZZ"
  ]);

  const asc = assetsApi.sortAssetsByAssetId(assets, ID_ASC);
  assert.deepEqual(asc.map((asset) => asset.sourceAssetId), [
    "2147931158",
    "2315020963",
    "EAHTdHfCiBo",
    "BQzx99ZZ"
  ]);
});

test("Asset Contract: sortAssetsByAssetId is stable and never mutates its input", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;
  const { ID_DESC } = assetsApi.SORT_MODES;

  // Same orderKey AND same id: relative input order must survive the sort.
  const assets = [
    assetsApi.normalizeAsset({ source: "adobe", id: "2147931158", orderKey: 5, title: "first" }),
    assetsApi.normalizeAsset({ source: "adobe", id: "2147931158", orderKey: 5, title: "second" }),
    assetsApi.normalizeAsset({ source: "adobe", id: "2147931158", orderKey: 5, title: "third" }),
    assetsApi.normalizeAsset({ source: "shutterstock", content_id: "2315020963", orderKey: 5, title: "fourth" }),
    assetsApi.normalizeAsset({ source: "canva", id: "EAHTdHfCiBo", orderKey: 5, title: "fifth" })
  ];

  // Clone inside the vm realm: assets are vm-realm objects, so a host-realm
  // deep clone would fail deepEqual on prototype identity alone.
  const cloneAssets = vm.runInContext(
    "(list) => list.map((item) => ({ ...item, keywords: [...item.keywords], scanWarnings: [...item.scanWarnings] }))",
    context
  );

  const before = cloneAssets(assets);
  const sorted = assetsApi.sortAssetsByAssetId(assets, ID_DESC);

  assert.deepEqual(sorted.map((asset) => asset.title), ["fourth", "first", "second", "third", "fifth"]);
  assert.notEqual(sorted, assets);
  assert.deepEqual(assets, before);
});

test("Asset Contract: sortAssetsByAssetId falls back to page order for unknown directions", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const assetsApi = context.StockPinterestAssets;

  const assets = [
    assetsApi.normalizeAsset({ source: "shutterstock", content_id: "2315020963", orderKey: 3 }),
    assetsApi.normalizeAsset({ source: "canva", id: "EAHTdHfCiBo", orderKey: 1 }),
    assetsApi.normalizeAsset({ source: "123rf", assetId: "998877", orderKey: 2 })
  ];

  const expected = ["EAHTdHfCiBo", "998877", "2315020963"];

  assert.deepEqual(
    assetsApi.sortAssetsByAssetId(assets, assetsApi.SORT_MODES.PAGE).map((asset) => asset.sourceAssetId),
    expected
  );
  assert.deepEqual(
    assetsApi.sortAssetsByAssetId(assets, undefined).map((asset) => asset.sourceAssetId),
    expected
  );
  assert.deepEqual(
    assetsApi.sortAssetsByAssetId(assets, "sort-by-vibes").map((asset) => asset.sourceAssetId),
    expected
  );
  assert.deepEqual(
    assetsApi.sortAssetsByAssetId(assets, "id-sideways").map((asset) => asset.sourceAssetId),
    expected
  );
});
