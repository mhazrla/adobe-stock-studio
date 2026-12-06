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

test("Manifest: every registered source has matching domain in manifest.json", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  const context = loadGlobals([
    "sources/asset-contract.js",
    "content/adobe-scraper.js",
    "sources/adobe.js",
    "sources/dreamstime.js",
    "sources/shutterstock.js",
    "sources/123rf.js",
    "sources/depositphotos.js",
    "sources/freepik.js",
    "sources/vecteezy.js",
    "sources/canva.js",
    "sources/registry.js"
  ]);

  const providers = context.StockPinterestSources.providers();
  assert.ok(providers.length >= 8);

  const sampleUrls = {
    adobe: "https://stock.adobe.com/images/cat/123",
    dreamstime: "https://www.dreamstime.com/image-123",
    shutterstock: "https://www.shutterstock.com/image-photo/cat-123",
    "123rf": "https://www.123rf.com/photo_123_cat.html",
    depositphotos: "https://depositphotos.com/photo/cat-123.html",
    freepik: "https://www.freepik.com/free-photo/cat_123.htm",
    vecteezy: "https://www.vecteezy.com/vector-art/123-cat",
    canva: "https://www.canva.com/design/123"
  };

  const hostPermissions = manifest.host_permissions || [];
  const contentMatches = (manifest.content_scripts && manifest.content_scripts[0] && manifest.content_scripts[0].matches) || [];

  providers.forEach((provider) => {
    const url = sampleUrls[provider.id];
    assert.ok(url, `Sample URL defined for provider ${provider.id}`);
    assert.ok(provider.matches(url), `Provider ${provider.id} matches its sample URL`);

    const hostname = new URL(url).hostname;
    const hasHostPerm = hostPermissions.some((perm) => {
      const clean = perm.replace(/^https:\/\//, "").replace(/\/\*$/, "").replace(/^\*\./, "");
      return hostname.includes(clean);
    });
    assert.ok(hasHostPerm, `manifest.json host_permissions covers ${provider.id} (${hostname})`);

    const hasContentMatch = contentMatches.some((match) => {
      const clean = match.replace(/^https:\/\//, "").replace(/\/\*$/, "").replace(/^\*\./, "");
      return hostname.includes(clean);
    });
    assert.ok(hasContentMatch, `manifest.json content_scripts matches covers ${provider.id} (${hostname})`);
  });
});

test("Manifest: content script loading order is correct", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  const scripts = manifest.content_scripts[0].js;

  assert.equal(scripts[0], "sources/asset-contract.js");
  assert.equal(scripts[scripts.length - 2], "sources/registry.js");
  assert.equal(scripts[scripts.length - 1], "content/content.js");
  assert.ok(scripts.includes("sources/shutterstock.js"));
  assert.ok(scripts.includes("sources/123rf.js"));
  assert.ok(scripts.includes("sources/depositphotos.js"));
  assert.ok(scripts.includes("sources/freepik.js"));
  assert.ok(scripts.includes("sources/vecteezy.js"));
});

test("Manifest: icons are configured and exist on disk", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  assert.ok(manifest.icons, "manifest.icons is defined");
  ["16", "32", "48", "128"].forEach((size) => {
    const iconRel = manifest.icons[size];
    assert.ok(iconRel, `icon size ${size} is defined in manifest`);
    const iconAbs = path.join(rootDir, iconRel);
    assert.ok(fs.existsSync(iconAbs), `icon file ${iconRel} exists on disk`);
  });
});
