const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const rootDir = path.join(__dirname, "..");

function loadGlobals(relativePaths) {
  const context = { URL, console, setTimeout, clearTimeout };
  context.globalThis = context;
  relativePaths.forEach((relativePath) => {
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  });
  return context;
}

test("CSV: formats Pinterest headers and rich metadata correctly", () => {
  const context = loadGlobals([
    "sources/asset-contract.js",
    "utils/validation.js",
    "utils/csv.js"
  ]);

  const assets = [
    {
      source: "shutterstock",
      sourceAssetId: "101",
      title: "Set of cute woodland animals illustrations for baby nursery wall art",
      description: "Hand drawn vector illustration set featuring fox, bear, rabbit, and deer in cartoon style.",
      imageUrl: "https://image.shutterstock.com/preview-101.jpg",
      mediaUrl: "https://image.shutterstock.com/preview-101.jpg",
      sourceUrl: "https://www.shutterstock.com/image-vector/cute-woodland-animals-101",
      assetType: "Vector",
      authorName: "ForestArt",
      keywords: ["nursery", "woodland", "animals", "cute", "vector"],
      mediaStatus: "ready"
    },
    {
      source: "depositphotos",
      sourceAssetId: "202",
      title: "Majestic mountain peak sunset over alpine lake",
      imageUrl: "https://depositphotos.com/preview-202.jpg",
      mediaUrl: "https://depositphotos.com/preview-202.jpg",
      sourceUrl: "https://depositphotos.com/photo/mountain-sunset-202.html",
      assetType: "Photo",
      authorName: "MountainScapes",
      mediaStatus: "ready"
    }
  ];

  const csv = context.StockPinterestCsv.buildCsv(assets, "Wall Art / Nursery");
  assert.match(csv, /^Title,Media URL,Pinterest board,Thumbnail,Description,Link,Publish date,Keywords\r\n/);

  // Check Shutterstock row has its custom description and keywords
  assert.ok(csv.includes("Hand drawn vector illustration set featuring fox"));
  assert.ok(csv.includes("nursery, woodland, animals, cute, vector"));
  assert.ok(csv.includes("https://www.shutterstock.com/image-vector/cute-woodland-animals-101"));

  // Check Depositphotos row has fallback description with author
  assert.ok(csv.includes("Majestic mountain peak sunset over alpine lake. Photo by MountainScapes."));
  assert.ok(csv.includes("depositphotos, photo"));
});

test("CSV: excludes blocked media assets from generating rows", () => {
  const context = loadGlobals([
    "sources/asset-contract.js",
    "utils/validation.js",
    "utils/csv.js"
  ]);

  const assets = [
    {
      source: "freepik",
      sourceAssetId: "303",
      title: "Protected Asset",
      imageUrl: "https://example.com/blocked.jpg",
      mediaUrl: "https://example.com/blocked.jpg",
      sourceUrl: "https://www.freepik.com/free-photo/blocked_303.htm",
      mediaStatus: "blocked"
    },
    {
      source: "adobe",
      sourceAssetId: "404",
      title: "Valid Adobe Asset",
      imageUrl: "https://as1.ftcdn.net/404.jpg",
      mediaUrl: "https://as1.ftcdn.net/404.jpg",
      sourceUrl: "https://stock.adobe.com/images/valid/404",
      mediaStatus: "ready"
    }
  ];

  const csv = context.StockPinterestCsv.buildCsv(assets, "General");
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 2); // Header + 1 valid row
  assert.ok(!csv.includes("Protected Asset"));
  assert.ok(csv.includes("Valid Adobe Asset"));
});

test("CSV: respects maximum character limits for Title and Description", () => {
  const context = loadGlobals([
    "sources/asset-contract.js",
    "utils/validation.js",
    "utils/csv.js"
  ]);

  const longTitle = "A ".repeat(70) + "VeryLongWordEndingTheTitle";
  const longDesc = "Detail description text for pinterest pin. ".repeat(20);

  const asset = {
    source: "123rf",
    sourceAssetId: "505",
    title: longTitle,
    description: longDesc,
    imageUrl: "https://example.com/image.jpg",
    mediaUrl: "https://example.com/image.jpg",
    sourceUrl: "https://www.123rf.com/photo_505.html",
    mediaStatus: "ready"
  };

  const row = context.StockPinterestCsv.makeRow(asset, "Board");
  assert.ok(row[0].length <= 100, `Title length ${row[0].length} exceeds 100`);
  assert.ok(row[4].length <= 500, `Description length ${row[4].length} exceeds 500`);
});

test("CSV: handles RFC 4180 escaping for quotes and commas", () => {
  const context = loadGlobals([
    "sources/asset-contract.js",
    "utils/validation.js",
    "utils/csv.js"
  ]);

  const asset = {
    source: "vecteezy",
    sourceAssetId: "606",
    title: 'Cute "Vintage" Cat, playful & happy',
    description: 'Line 1\nLine 2 with "quotes" and, commas.',
    imageUrl: "https://example.com/cat.jpg",
    mediaUrl: "https://example.com/cat.jpg",
    sourceUrl: "https://www.vecteezy.com/vector-art/606",
    mediaStatus: "ready"
  };

  const csv = context.StockPinterestCsv.buildCsv([asset], "Cats / Domestic");
  assert.ok(csv.includes('"Cute ""Vintage"" Cat, playful & happy"'));
  assert.ok(csv.includes('"Line 1\nLine 2 with ""quotes"" and, commas."'));
});
