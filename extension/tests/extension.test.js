const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const rootDir = path.join(__dirname, "..");

function loadGlobal(relativePath) {
  const context = { URL, console, setTimeout, clearTimeout };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  return context;
}

function loadGlobals(relativePaths) {
  const context = { URL, console, setTimeout, clearTimeout };
  context.globalThis = context;
  relativePaths.forEach((relativePath) => {
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  });
  return context;
}

function createStructuredRoot(value, contributorHref) {
  const script = { id: "image-detail-json", textContent: JSON.stringify(value) };
  const contributorLink = contributorHref ? {
    getAttribute(name) {
      return name === "href" ? contributorHref : "";
    }
  } : null;
  return {
    querySelector(selector) {
      return selector === "#image-detail-json" ? script : null;
    },
    querySelectorAll(selector) {
      if (selector === 'a[href*="/contributor/"]') return contributorLink ? [contributorLink] : [];
      return selector === 'script[type="application/json"]' ? [script] : [];
    }
  };
}

function createDomRoot(image) {
  return {
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [image];
    }
  };
}

test("structured Adobe JSON is preferred and produces contributor URL when settings available", () => {
   const context = loadGlobal("content/adobe-scraper.js");
   const data = {
     results: [
       {
         content_id: 2147931158,
         title: "Set of cute capybara silhouette icons in various poses",
         content_thumb_extra_large_url: "https://as2.ftcdn.net/v2/jpg/21/47/93/11/1000_F_2147931158_EUUYQhE.jpg",
         content_url: "https://stock.adobe.com/uk/images/set-of-cute-capybara-silhouette-icons-in-various-poses/2147931158",
         order_key: 1,
         asset_type: "Vector"
       }
     ]
   };

   const contributorConfig = { contributorId: "24681012", contributorUsername: "design-studio" };
   const [asset] = context.AdobeStockScraper.scanAdobeAssets(createStructuredRoot(data), contributorConfig);
   assert.equal(asset.contentId, "2147931158");
   assert.equal(asset.title, "Set of cute capybara silhouette icons in various poses");
   assert.equal(asset.imageUrl, data.results[0].content_thumb_extra_large_url);
   assert.equal(asset.detailUrl, "https://stock.adobe.com/uk/contributor/24681012/design-studio?asset_id=2147931158");
   assert.equal(asset.assetType, "Vector");
 });

test("thumbnail fallback upgrades the Adobe CDN size and extracts the content ID", () => {
  const context = loadGlobal("content/adobe-scraper.js");
  const data = {
    result: {
      title: "Vector seafood icon set",
      content_thumb_large_url: "https://as1.ftcdn.net/v2/jpg/19/34/14/57/500_F_1934145799_abc.jpg",
      content_url: "https://stock.adobe.com/images/vector-seafood-icon-set/1934145799"
    }
  };
  const [asset] = context.AdobeStockScraper.scanAdobeAssets(createStructuredRoot(data));
  assert.equal(asset.contentId, "1934145799");
  assert.match(asset.imageUrl, /1000_F_1934145799_abc\.jpg$/);
  assert.equal(asset.detailUrl, data.result.content_url);
});

test("DOM adapter is used when structured JSON is absent", () => {
  const context = loadGlobal("content/adobe-scraper.js");
  const anchor = {
    tagName: "A",
    parentElement: null,
    getAttribute(name) {
      return name === "href" ? "/uk/images/blue-bird-vector/2086423698" : "";
    }
  };
  const image = {
    parentElement: anchor,
    closest() {
      return anchor;
    },
    getAttribute(name) {
      if (name === "src") return "https://as1.ftcdn.net/v2/jpg/20/86/42/36/360_F_2086423698_abc.jpg";
      if (name === "alt") return "Blue bird vector illustration";
      return "";
    }
  };
  const root = {
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/json"]') return [];
      return [image];
    }
  };

  const [asset] = context.AdobeStockScraper.scanAdobeAssets(root);
  assert.equal(asset.contentId, "2086423698");
  assert.match(asset.imageUrl, /1000_F_2086423698_abc\.jpg$/);
  assert.equal(asset.detailUrl, "https://stock.adobe.com/uk/images/blue-bird-vector/2086423698");
 });

test("DOM assets are preferred when SSR JSON is stale after SPA pagination", () => {
  const context = loadGlobal("content/adobe-scraper.js");
  // The embedded JSON still holds page 1 state while the rendered cards show page 2.
  const script = {
    textContent: JSON.stringify({
      results: [{
        content_id: 2147931158,
        title: "Page one capybara",
        content_thumb_extra_large_url: "https://as2.ftcdn.net/v2/jpg/21/47/93/11/1000_F_2147931158_EUUYQhE.jpg",
        content_url: "https://stock.adobe.com/uk/images/page-one-capybara/2147931158"
      }]
    })
  };
  const anchor = {
    tagName: "A",
    parentElement: null,
    getAttribute(name) {
      return name === "href" ? "/uk/images/page-two-bird/2222222222" : "";
    }
  };
  const image = {
    parentElement: anchor,
    closest() {
      return anchor;
    },
    getAttribute(name) {
      if (name === "src") return "https://as1.ftcdn.net/v2/jpg/22/22/22/22/360_F_2222222222_abc.jpg";
      if (name === "alt") return "Page two bird";
      return "";
    }
  };
  const root = {
    querySelector(selector) {
      return selector === "#image-detail-json" ? script : null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/json"]') return [script];
      if (selector === 'a[href*="/contributor/"]') return [];
      return [image];
    }
  };

  const [asset] = context.AdobeStockScraper.scanAdobeAssets(root);
  assert.equal(asset.contentId, "2222222222");
  assert.equal(asset.title, "Page two bird");
});

 test("Adobe contributor URL helpers build correct links with locale", () => {
   const context = loadGlobal("content/adobe-scraper.js");
   assert.equal(context.AdobeStockScraper.extractLocaleFromUrl("https://stock.adobe.com/ca/images/thing/2183815680"), "ca");
   assert.equal(context.AdobeStockScraper.extractLocaleFromUrl("https://stock.adobe.com/images/thing/2183815680"), "");
   assert.equal(context.AdobeStockScraper.extractAssetIdFromUrl("https://stock.adobe.com/ca/images/indoor-plant-care/2183815680"), "2183815680");
   assert.equal(context.AdobeStockScraper.buildContributorDetailUrl("ca", "24681012", "design-studio", "2183815680"), "https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2183815680");
   assert.equal(context.AdobeStockScraper.buildContributorDetailUrl("", "24681012", "design-studio", "2183815680"), "https://stock.adobe.com/contributor/24681012/design-studio?asset_id=2183815680");
 });

 test("Adobe detail URL uses contributor format when settings are set", () => {
   const context = loadGlobal("content/adobe-scraper.js");
   const cfg = { contributorId: "24681012", contributorUsername: "design-studio" };
   assert.equal(context.AdobeStockScraper.normalizeDetailUrl("https://stock.adobe.com/ca/images/indoor-plant/2183815680", "Title", "2184303199", { contributorConfig: cfg }), "https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2184303199");
 });

 test("Adobe detail URL falls back to original format when settings empty", () => {
   const context = loadGlobal("content/adobe-scraper.js");
   assert.equal(context.AdobeStockScraper.normalizeDetailUrl("https://stock.adobe.com/ca/images/indoor-plant/2183815680", "Title", "2183815680", null), "https://stock.adobe.com/ca/images/indoor-plant/2183815680");
   assert.equal(context.AdobeStockScraper.normalizeDetailUrl("https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2183815680", "Title", "2183815680", null), "https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2183815680");
 });

test("Pin validation truncates at a word boundary and rejects invalid URLs", () => {
  const context = loadGlobal("utils/validation.js");
  const title = context.StockPinterestValidation.truncateAtWord("A very long Adobe Stock title that should stop at a clean word boundary", 35);
  assert.ok(title.length <= 35);
  assert.equal(title.endsWith("boundary"), false);

  const validation = context.StockPinterestValidation.validatePin({
    boardId: "board-1",
    title: "Valid title",
    description: "Description",
    imageUrl: "http://example.com/image.jpg",
    link: "https://stock.adobe.com/images/asset/1"
  });
  assert.equal(validation.valid, false);
  assert.match(validation.errors.join(" "), /image URL/i);
});

test("structured Adobe scan detects contributor details from the page", () => {
  const context = loadGlobal("content/adobe-scraper.js");
  const data = {
    results: [{
      content_id: 2183815693,
      title: "Decorative Green Watering Can",
      content_thumb_extra_large_url: "https://as2.ftcdn.net/example.jpg",
      content_url: "https://stock.adobe.com/ca/images/decorative-green-watering-can/2183815693"
    }]
  };
  const root = createStructuredRoot(data, "/ca/contributor/24681012/design-studio");
  const [asset] = context.AdobeStockScraper.scanAdobeAssets(root);
  assert.equal(asset.detailUrl, "https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2183815693");
});

test("retry helper retries only retryable errors", async () => {
  const context = loadGlobal("utils/retry.js");
  let attempts = 0;
  const result = await context.StockPinterestRetry.withExponentialBackoff(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const error = new Error("rate limited");
        error.status = 429;
        throw error;
      }
      return "ok";
    },
    { delays: [0, 0], sleepFn: async () => {} }
  );
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
});

test("asset contract keeps source identities separate for duplicate protection", () => {
  const context = loadGlobal("sources/asset-contract.js");
  const adobe = context.StockPinterestAssets.normalizeAsset({
    source: "adobe",
    sourceAssetId: "12345",
    title: "Same numeric ID",
    imageUrl: "https://example.test/adobe.jpg",
    sourceUrl: "https://stock.adobe.com/images/example/12345"
  });
  const dreamstime = context.StockPinterestAssets.normalizeAsset({
    source: "dreamstime",
    sourceAssetId: "12345",
    title: "Same numeric ID",
    imageUrl: "https://example.test/dreamstime.jpg",
    sourceUrl: "https://www.dreamstime.com/example-image12345"
  });

  assert.equal(context.StockPinterestAssets.assetKey(adobe), "adobe:12345");
  assert.equal(context.StockPinterestAssets.assetKey(dreamstime), "dreamstime:12345");
  assert.notEqual(context.StockPinterestAssets.assetKey(adobe), context.StockPinterestAssets.assetKey(dreamstime));
});

test("Dreamstime DOM adapter emits a generic publishable asset", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/dreamstime.js"]);
  const anchor = {
    tagName: "A",
    parentElement: null,
    getAttribute(name) {
      return name === "href" ? "/cute-cat-on-chair-image123456789" : "";
    }
  };
  const image = {
    parentElement: anchor,
    closest() {
      return anchor;
    },
    getAttribute(name) {
      if (name === "src") return "https://thumbs.dreamstime.com/z/cute-cat-chair-123456789.jpg";
      if (name === "alt") return "Cute cat on chair";
      return "";
    }
  };
  const root = {
    querySelectorAll(selector) {
      return selector === 'script[type="application/ld+json"]' ? [] : [image];
    }
  };

  const [asset] = context.DreamstimeSource.scan(root);
  assert.equal(asset.source, "dreamstime");
  assert.equal(asset.sourceAssetId, "123456789");
  assert.equal(asset.title, "Cute cat on chair");
  assert.equal(asset.imageUrl, "https://thumbs.dreamstime.com/z/cute-cat-chair-123456789.jpg");
  assert.equal(asset.sourceUrl, "https://www.dreamstime.com/cute-cat-on-chair-image123456789");
  assert.equal(context.StockPinterestAssets.isPublishableAsset(asset), true);
});

test("storage saves and retrieves scanned assets with normalization", async () => {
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

  const assets = [
    {
      source: "adobe",
      sourceAssetId: "1001",
      title: "Test Image",
      imageUrl: "https://example.com/test.jpg",
      sourceUrl: "https://stock.adobe.com/1001"
    }
  ];

  await context.StockPinterestStorage.saveScannedAssets(assets);
  const loaded = await context.StockPinterestStorage.getScannedAssets();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].source, "adobe");
  assert.equal(loaded[0].sourceAssetId, "1001");
  assert.equal(loaded[0].title, "Test Image");

  await context.StockPinterestStorage.clearScannedAssets();
  const empty = await context.StockPinterestStorage.getScannedAssets();
  assert.equal(empty.length, 0);
});

test("storage migrates Adobe image and contributor URLs using current settings", async () => {
  const store = {};
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === "string") return { [keys]: store[keys] };
          return { ...store };
        },
        async set(items) {
          Object.assign(store, items);
        }
      }
    }
  };
  const context = { URL, console, setTimeout, clearTimeout, chrome };
  context.globalThis = context;
  ["sources/asset-contract.js", "utils/storage.js"].forEach((relativePath) => {
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  });

  const settings = { adobeContributorId: "24681012", adobeContributorUsername: "design-studio" };
  const fromImageUrl = context.StockPinterestStorage.migrateAdobeAssetSourceUrl({
    source: "adobe",
    sourceAssetId: "2184303199",
    sourceUrl: "https://stock.adobe.com/ca/images/indoor-plant-care/2183815680"
  }, settings);
  assert.equal(fromImageUrl.sourceUrl, "https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2184303199");

  const fromPreviousContributor = context.StockPinterestStorage.migrateAdobeAssetSourceUrl({
    source: "adobe",
    sourceAssetId: "2184303199",
    sourceUrl: "https://stock.adobe.com/ca/contributor/111/old-name?asset_id=2184303199"
  }, settings);
  assert.equal(fromPreviousContributor.sourceUrl, "https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2184303199");
  assert.equal(
    context.StockPinterestStorage.extractAdobeAssetId("https://stock.adobe.com/ca/contributor/24681012/design-studio?asset_id=2184303199"),
    "2184303199"
  );
});

test("storage keeps Adobe destinations unchanged when contributor settings are empty", async () => {
  const store = {
    settings: {
      csvBoardName: "Plants",
      adobeContributorId: "",
      adobeContributorUsername: ""
    },
    scannedAssets: [{
      source: "adobe",
      sourceAssetId: "2183815693",
      title: "Decorative Green Watering Can",
      imageUrl: "https://example.com/watering-can.jpg",
      sourceUrl: "https://stock.adobe.com/ca/images/decorative-green-watering-can/2183815693"
    }]
  };
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === "string") return { [keys]: store[keys] };
          return { ...store };
        },
        async set(items) {
          Object.assign(store, items);
        }
      }
    }
  };
  const context = { URL, console, setTimeout, clearTimeout, chrome };
  context.globalThis = context;
  ["sources/asset-contract.js", "utils/storage.js"].forEach((relativePath) => {
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  });

  const settings = await context.StockPinterestStorage.getSettings();
  assert.equal(settings.adobeContributorId, "");
  assert.equal(settings.adobeContributorUsername, "");

  const [asset] = await context.StockPinterestStorage.getScannedAssets();
  assert.equal(
    asset.sourceUrl,
    "https://stock.adobe.com/ca/images/decorative-green-watering-can/2183815693"
  );
});

test("CSV output has valid Pinterest headers and escaped rows for multiple sources", () => {
  const context = loadGlobals(["sources/asset-contract.js", "utils/csv.js"]);
  const assets = [
    {
      source: "adobe",
      title: 'Vector "Cat" Illustration, cute',
      imageUrl: "https://example.com/cat.jpg",
      sourceUrl: "https://stock.adobe.com/123",
      assetType: "Vector"
    },
    {
      source: "dreamstime",
      title: "Dog photo",
      imageUrl: "https://example.com/dog.jpg",
      sourceUrl: "https://www.dreamstime.com/dog-image456",
      assetType: "Photo"
    }
  ];

  const csv = context.StockPinterestCsv.buildCsv(assets, "Animals / Pets");
  assert.match(csv, /^Title,Media URL,Pinterest board,Thumbnail,Description,Link,Publish date,Keywords\r\n/);
  assert.match(csv, /"Vector ""Cat"" Illustration, cute",https:\/\/example\.com\/cat\.jpg,Animals \/ Pets,,"Vector ""Cat"" Illustration, cute\. Vector by Adobe Stock\.",https:\/\/stock\.adobe\.com\/123,,"adobe stock, vector"/);
  assert.match(csv, /Dog photo,https:\/\/example\.com\/dog\.jpg,Animals \/ Pets,,Dog photo\. Photo by Dreamstime\.,https:\/\/www\.dreamstime\.com\/dog-image456,,"dreamstime, photo"/);
});
