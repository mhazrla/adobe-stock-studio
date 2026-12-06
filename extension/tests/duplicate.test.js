const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const rootDir = path.join(__dirname, "..");

function createStorageContext() {
  const store = {};
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === "string") return { [keys]: store[keys] };
          if (Array.isArray(keys)) {
            const res = {};
            keys.forEach((k) => (res[k] = store[k]));
            return res;
          }
          return { ...store };
        },
        async set(items) {
          Object.assign(store, items);
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          list.forEach((k) => delete store[k]);
        }
      }
    }
  };
  const context = { URL, console, setTimeout, clearTimeout, chrome };
  context.globalThis = context;
  ["sources/asset-contract.js", "utils/storage.js"].forEach((relativePath) => {
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  });
  return context;
}

test("Duplicate Protection: records export history and detects duplicates by source + sourceAssetId + boardName", async () => {
  const context = createStorageContext();
  const storage = context.StockPinterestStorage;

  const asset1 = {
    source: "shutterstock",
    sourceAssetId: "998811",
    title: "Puppy photo",
    imageUrl: "https://example.com/pup.jpg",
    sourceUrl: "https://www.shutterstock.com/image-photo/pup-998811"
  };

  // Initially not exported
  const before = await storage.isPreviouslyExported(asset1, "Dogs");
  assert.equal(before, false);

  // Record export to board "Dogs"
  await storage.recordExportHistory([asset1], "Dogs");

  // Now exported to "Dogs" (case-insensitive)
  const afterDogs = await storage.isPreviouslyExported(asset1, "Dogs");
  const afterDogsLower = await storage.isPreviouslyExported(asset1, "dogs");
  assert.equal(afterDogs, true);
  assert.equal(afterDogsLower, true);

  // Not exported to a different board "Cats"
  const afterCats = await storage.isPreviouslyExported(asset1, "Cats");
  assert.equal(afterCats, false);

  // Same ID but different source is not a duplicate
  const asset123rf = {
    source: "123rf",
    sourceAssetId: "998811",
    title: "Different provider puppy",
    imageUrl: "https://example.com/123rf-pup.jpg",
    sourceUrl: "https://www.123rf.com/photo_998811.html"
  };
  const is123rfDuplicate = await storage.isPreviouslyExported(asset123rf, "Dogs");
  assert.equal(is123rfDuplicate, false);
});
