const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const rootDir = path.join(__dirname, "..");

function loadGlobals(relativePaths) {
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
  relativePaths.forEach((relativePath) => {
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, relativePath), "utf8"), context, { filename: relativePath });
  });
  return context;
}

function parseSimpleHtml(htmlString) {
  // Extract LD+JSON scripts
  const jsonLdScripts = [];
  const scriptRegex = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(htmlString)) !== null) {
    jsonLdScripts.push({
      tagName: "SCRIPT",
      type: "application/ld+json",
      textContent: match[1],
      innerText: match[1],
      getAttribute(name) {
        return name === "type" ? "application/ld+json" : "";
      }
    });
  }

  // Extract meta tags
  const metaTags = [];
  const metaRegex = /<meta\b([^>]*)\/?>/gi;
  while ((match = metaRegex.exec(htmlString)) !== null) {
    const attrsStr = match[1];
    const propertyMatch = attrsStr.match(/property=["']([^"']+)["']/i);
    const nameMatch = attrsStr.match(/name=["']([^"']+)["']/i);
    const contentMatch = attrsStr.match(/content=["']([^"']+)["']/i);
    metaTags.push({
      tagName: "META",
      property: propertyMatch ? propertyMatch[1] : "",
      name: nameMatch ? nameMatch[1] : "",
      content: contentMatch ? contentMatch[1] : "",
      getAttribute(name) {
        if (name === "property") return propertyMatch ? propertyMatch[1] : "";
        if (name === "name") return nameMatch ? nameMatch[1] : "";
        if (name === "content") return contentMatch ? contentMatch[1] : "";
        return "";
      }
    });
  }

  // Extract h1 tags
  const h1Elements = [];
  const h1Regex = /<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi;
  while ((match = h1Regex.exec(htmlString)) !== null) {
    const attrsStr = match[1];
    const text = match[2].replace(/<[^>]+>/g, "").trim();
    h1Elements.push({
      tagName: "H1",
      textContent: text,
      innerText: text,
      getAttribute(name) {
        const attrMatch = attrsStr.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
        return attrMatch ? attrMatch[1] : "";
      }
    });
  }

  // Extract listitems
  const listitemElements = [];
  const anchorElements = [];
  const imgElements = [];
  const liRegex = /<div\b([^>]*role=["']listitem["'][^>]*)>([\s\S]*?)<\/div>/gi;
  while ((match = liRegex.exec(htmlString)) !== null) {
    const attrsStr = match[1];
    const innerHtml = match[2];
    const liEl = {
      tagName: "DIV",
      role: "listitem",
      children: [],
      parentElement: null,
      getAttribute(name) {
        if (name === "role") return "listitem";
        const attrMatch = attrsStr.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
        return attrMatch ? attrMatch[1] : "";
      },
      closest(sel) {
        if (sel.includes("listitem")) return this;
        return null;
      },
      querySelector(sel) {
        if (sel.includes("img")) return this.children.find((c) => c.tagName === "IMG") || null;
        if (sel.includes("a")) return this.children.find((c) => c.tagName === "A") || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("img")) return this.children.filter((c) => c.tagName === "IMG");
        if (sel.includes("a")) return this.children.filter((c) => c.tagName === "A");
        return [];
      }
    };
    listitemElements.push(liEl);

    // parse img inside listitem
    const imgRegex = /<img\b([^>]*)\/?>/gi;
    let imgMatch;
    while ((imgMatch = imgRegex.exec(innerHtml)) !== null) {
      const imgAttrsStr = imgMatch[1];
      const srcMatch = imgAttrsStr.match(/src=["']([^"']+)["']/i);
      const altMatch = imgAttrsStr.match(/alt=["']([^"']+)["']/i);
      const srcsetMatch = imgAttrsStr.match(/srcset=["']([^"']+)["']/i);
      const imgEl = {
        tagName: "IMG",
        parentElement: liEl,
        closest(sel) {
          if (sel.includes("listitem")) return liEl;
          return null;
        },
        getAttribute(name) {
          if (name === "src") return srcMatch ? srcMatch[1] : "";
          if (name === "alt") return altMatch ? altMatch[1] : "";
          if (name === "srcset") return srcsetMatch ? srcsetMatch[1] : "";
          const attrMatch = imgAttrsStr.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
          return attrMatch ? attrMatch[1] : "";
        }
      };
      liEl.children.push(imgEl);
      imgElements.push(imgEl);
    }

    // parse a inside listitem
    const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let aMatch;
    while ((aMatch = aRegex.exec(innerHtml)) !== null) {
      const aAttrsStr = aMatch[1];
      const aInner = aMatch[2];
      const text = aInner.replace(/<[^>]+>/g, "").trim();
      const hrefMatch = aAttrsStr.match(/href=["']([^"']+)["']/i);
      const aEl = {
        tagName: "A",
        textContent: text,
        innerText: text,
        parentElement: liEl,
        children: [],
        getAttribute(name) {
          if (name === "href") return hrefMatch ? hrefMatch[1] : "";
          if (name === "aria-label") {
            const ariaMatch = aAttrsStr.match(/aria-label=["']([^"']+)["']/i);
            return ariaMatch ? ariaMatch[1] : "";
          }
          const attrMatch = aAttrsStr.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
          return attrMatch ? attrMatch[1] : "";
        },
        closest(sel) {
          if (sel.includes("listitem")) return liEl;
          return null;
        },
        querySelector(sel) {
          if (sel.includes("img")) return this.children.find((c) => c.tagName === "IMG") || null;
          return null;
        }
      };
      liEl.children.push(aEl);
      anchorElements.push(aEl);
    }
  }

  // Extract standalone anchors outside listitems
  if (anchorElements.length === 0) {
    const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    while ((match = aRegex.exec(htmlString)) !== null) {
      const attrsStr = match[1];
      const innerHtml = match[2];
      const text = innerHtml.replace(/<[^>]+>/g, "").trim();
      const hrefMatch = attrsStr.match(/href=["']([^"']+)["']/i);
      const aEl = {
        tagName: "A",
        textContent: text,
        innerText: text,
        parentElement: null,
        children: [],
        getAttribute(name) {
          if (name === "href") return hrefMatch ? hrefMatch[1] : "";
          if (name === "aria-label") {
            const ariaMatch = attrsStr.match(/aria-label=["']([^"']+)["']/i);
            return ariaMatch ? ariaMatch[1] : "";
          }
          const attrMatch = attrsStr.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
          return attrMatch ? attrMatch[1] : "";
        },
        querySelector(sel) {
          if (sel.includes("img")) return this.children.find((c) => c.tagName === "IMG") || null;
          return null;
        }
      };
      anchorElements.push(aEl);

      const imgRegex = /<img\b([^>]*)\/?>/gi;
      let imgMatch;
      while ((imgMatch = imgRegex.exec(innerHtml)) !== null) {
        const imgAttrsStr = imgMatch[1];
        const srcMatch = imgAttrsStr.match(/src=["']([^"']+)["']/i);
        const altMatch = imgAttrsStr.match(/alt=["']([^"']+)["']/i);
        const srcsetMatch = imgAttrsStr.match(/srcset=["']([^"']+)["']/i);
        const imgEl = {
          tagName: "IMG",
          parentElement: aEl,
          closest(sel) {
            if (sel.includes("a")) return aEl;
            return null;
          },
          getAttribute(name) {
            if (name === "src") return srcMatch ? srcMatch[1] : "";
            if (name === "alt") return altMatch ? altMatch[1] : "";
            if (name === "srcset") return srcsetMatch ? srcsetMatch[1] : "";
            const attrMatch = imgAttrsStr.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
            return attrMatch ? attrMatch[1] : "";
          }
        };
        aEl.children.push(imgEl);
        imgElements.push(imgEl);
      }
    }
  }

  return {
    querySelector(selector) {
      if (selector.includes('meta[property="og:title"]')) {
        return metaTags.find((m) => m.property === "og:title") || null;
      }
      if (selector.includes('meta[property="og:image"]')) {
        return metaTags.find((m) => m.property === "og:image") || null;
      }
      if (selector.includes('meta[property="og:description"]')) {
        return metaTags.find((m) => m.property === "og:description") || null;
      }
      if (selector.includes('meta[property="og:url"]')) {
        return metaTags.find((m) => m.property === "og:url") || null;
      }
      if (selector.startsWith("h1")) {
        return h1Elements[0] || null;
      }
      if (selector.includes("application/ld+json")) {
        return jsonLdScripts[0] || null;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes("application/ld+json")) {
        return jsonLdScripts;
      }
      if (selector.includes("listitem") && listitemElements.length > 0) {
        return listitemElements;
      }
      if (selector.includes("img")) {
        return imgElements;
      }
      if (selector.includes("a")) {
        return anchorElements;
      }
      return [];
    }
  };
}

function readFixture(source, filename) {
  const filePath = path.join(rootDir, "tests", "fixtures", source, filename);
  return fs.readFileSync(filePath, "utf8");
}

test("Sources: Shutterstock scans portfolio fixture structured data", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/shutterstock.js"]);
  const html = readFixture("shutterstock", "portfolio.html");
  const root = parseSimpleHtml(html);

  const assets = context.ShutterstockSource.scan(root, "https://www.shutterstock.com/g/PetPhotographer");
  assert.equal(assets.length, 2);
  assert.equal(assets[0].source, "shutterstock");
  assert.equal(assets[0].sourceAssetId, "100201");
  assert.equal(assets[0].title, "Cute golden retriever puppy in grass");
  assert.equal(assets[0].sourceUrl, "https://www.shutterstock.com/image-photo/cute-golden-retriever-puppy-in-grass-100201");
  assert.equal(assets[0].assetType, "Photo");
  assert.deepEqual(Array.from(assets[0].keywords), ["puppy", "dog", "golden retriever", "animal", "nature"]);
  assert.equal(assets[1].sourceAssetId, "100202");
  assert.equal(assets[1].assetType, "Vector");
});

test("Sources: Shutterstock scans detail page meta fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/shutterstock.js"]);
  const html = readFixture("shutterstock", "detail.html");
  const root = parseSimpleHtml(html);

  const assets = context.ShutterstockSource.scan(root, "https://www.shutterstock.com/image-vector/cute-cat-illustration-vector-100203");
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceAssetId, "100203");
  assert.equal(assets[0].title, "Cute cat illustration vector");
  assert.equal(assets[0].sourceUrl, "https://www.shutterstock.com/image-vector/cute-cat-illustration-vector-100203");
  assert.deepEqual(Array.from(assets[0].keywords), ["cat", "kitten", "vector"]);
});

test("Sources: Shutterstock rejects unsupported page with clear error", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/shutterstock.js"]);
  const html = readFixture("shutterstock", "unsupported.html");
  const root = parseSimpleHtml(html);

  assert.throws(
    () => context.ShutterstockSource.scan(root, "https://www.shutterstock.com/pricing"),
    /This Shutterstock page is not a supported portfolio, listing, or public asset page/
  );
});

test("Sources: 123RF scans portfolio fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/123rf.js"]);
  const html = readFixture("123rf", "portfolio.html");
  const root = parseSimpleHtml(html);

  const assets = context.OneTwoThreeRfSource.scan(root, "https://www.123rf.com/profile_NaturePhoto");
  assert.equal(assets.length, 2);
  assert.equal(assets[0].source, "123rf");
  assert.equal(assets[0].sourceAssetId, "200301");
  assert.equal(assets[0].title, "Mountain sunrise landscape photo");
  assert.equal(assets[0].sourceUrl, "https://www.123rf.com/photo_200301_mountain-sunrise-landscape.html");
  assert.equal(assets[1].sourceAssetId, "200302");
  assert.equal(assets[1].assetType, "Vector");
});

test("Sources: 123RF scans detail fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/123rf.js"]);
  const html = readFixture("123rf", "detail.html");
  const root = parseSimpleHtml(html);

  const assets = context.OneTwoThreeRfSource.scan(root, "https://www.123rf.com/photo_200303_tropical-beach-sunset.html");
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceAssetId, "200303");
  assert.equal(assets[0].title, "Tropical beach sunset photo");
  assert.deepEqual(Array.from(assets[0].keywords), ["beach", "sunset", "tropical"]);
});

test("Sources: 123RF rejects unsupported page", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/123rf.js"]);
  const html = readFixture("123rf", "unsupported.html");
  const root = parseSimpleHtml(html);

  assert.throws(
    () => context.OneTwoThreeRfSource.scan(root, "https://www.123rf.com/privacy-policy"),
    /This 123RF page is not a supported portfolio, listing, or public asset page/
  );
});

test("Sources: Depositphotos scans portfolio fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/depositphotos.js"]);
  const html = readFixture("depositphotos", "portfolio.html");
  const root = parseSimpleHtml(html);

  const assets = context.DepositphotosSource.scan(root, "https://depositphotos.com/author/AutumnVibes.html");
  assert.equal(assets.length, 2);
  assert.equal(assets[0].source, "depositphotos");
  assert.equal(assets[0].sourceAssetId, "300401");
  assert.equal(assets[0].sourceUrl, "https://depositphotos.com/photo/cozy-autumn-forest-pathway-300401.html");
});

test("Sources: Depositphotos scans detail fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/depositphotos.js"]);
  const html = readFixture("depositphotos", "detail.html");
  const root = parseSimpleHtml(html);

  const assets = context.DepositphotosSource.scan(root, "https://depositphotos.com/photo/cute-baby-panda-eating-bamboo-300403.html");
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceAssetId, "300403");
  assert.equal(assets[0].title, "Cute baby panda eating bamboo");
  assert.deepEqual(Array.from(assets[0].keywords), ["panda", "bamboo", "cute"]);
});

test("Sources: Depositphotos rejects unsupported page", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/depositphotos.js"]);
  const html = readFixture("depositphotos", "unsupported.html");
  const root = parseSimpleHtml(html);

  assert.throws(
    () => context.DepositphotosSource.scan(root, "https://depositphotos.com/enterprise"),
    /This Depositphotos page is not a supported portfolio, listing, or public asset page/
  );
});

test("Sources: Freepik scans portfolio fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/freepik.js"]);
  const html = readFixture("freepik", "portfolio.html");
  const root = parseSimpleHtml(html);

  const assets = context.FreepikSource.scan(root, "https://www.freepik.com/author/FreepikArtist");
  assert.equal(assets.length, 2);
  assert.equal(assets[0].source, "freepik");
  assert.equal(assets[0].sourceAssetId, "400501");
  assert.equal(assets[0].sourceUrl, "https://www.freepik.com/free-vector/flat-design-bakery-logo-collection_400501.htm");
  assert.equal(assets[1].assetType, "PSD");
});

test("Sources: Freepik scans detail fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/freepik.js"]);
  const html = readFixture("freepik", "detail.html");
  const root = parseSimpleHtml(html);

  const assets = context.FreepikSource.scan(root, "https://www.freepik.com/free-vector/cute-watercolor-plant-stickers_400503.htm");
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceAssetId, "400503");
  assert.equal(assets[0].title, "Cute watercolor plant stickers");
  assert.deepEqual(Array.from(assets[0].keywords), ["plants", "watercolor", "botanical"]);
});

test("Sources: Freepik rejects unsupported page", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/freepik.js"]);
  const html = readFixture("freepik", "unsupported.html");
  const root = parseSimpleHtml(html);

  assert.throws(
    () => context.FreepikSource.scan(root, "https://www.freepik.com/pricing"),
    /This Freepik page is not a supported portfolio, listing, or public asset page/
  );
});

test("Sources: Vecteezy scans portfolio fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/vecteezy.js"]);
  const html = readFixture("vecteezy", "portfolio.html");
  const root = parseSimpleHtml(html);

  const assets = context.VecteezySource.scan(root, "https://www.vecteezy.com/members/VecteezyCreator");
  assert.equal(assets.length, 2);
  assert.equal(assets[0].source, "vecteezy");
  assert.equal(assets[0].sourceAssetId, "500601");
  assert.equal(assets[0].sourceUrl, "https://www.vecteezy.com/vector-art/500601-line-art-floral-botanical");
  assert.equal(assets[1].assetType, "PNG");
});

test("Sources: Vecteezy scans detail fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/vecteezy.js"]);
  const html = readFixture("vecteezy", "detail.html");
  const root = parseSimpleHtml(html);

  const assets = context.VecteezySource.scan(root, "https://www.vecteezy.com/vector-art/500603-vintage-retro-badge-collection");
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceAssetId, "500603");
  assert.equal(assets[0].title, "Vintage retro badge collection");
  assert.deepEqual(Array.from(assets[0].keywords), ["vintage", "retro", "badge"]);
});

test("Sources: Vecteezy rejects unsupported page", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/vecteezy.js"]);
  const html = readFixture("vecteezy", "unsupported.html");
  const root = parseSimpleHtml(html);

  assert.throws(
    () => context.VecteezySource.scan(root, "https://www.vecteezy.com/pro-pricing"),
    /This Vecteezy page is not a supported portfolio, listing, or public asset page/
  );
});

test("Sources: Canva scans portfolio fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/canva.js"]);
  const html = readFixture("canva", "portfolio.html");
  const root = parseSimpleHtml(html);

  const assets = context.CanvaSource.scan(root, "https://www.canva.com/p/funtemplates");
  assert.equal(assets.length, 4);
  assert.equal(assets[0].source, "canva");
  assert.equal(assets[0].sourceAssetId, "EAHTdHfCiBo");
  assert.equal(assets[0].title, "Biru Ilustrasi Buku Catatan Agenda Organizer Harian");
  assert.equal(assets[0].sourceUrl, "https://www.canva.com/templates/EAHTdHfCiBo-biru-ilustrasi-buku-catatan-agenda-organizer-harian/");
  assert.equal(assets[0].imageUrl, "https://media-public.canva.com/MADxxx/1/800w.jpg");
  assert.equal(assets[0].authorName, "funtemplates");
  assert.equal(assets[0].assetType, "Template");

  assert.equal(assets[1].sourceAssetId, "EAF12345678");
  assert.equal(assets[1].title, "Pink Minimalist Birthday Invitation");

  assert.equal(assets[2].sourceAssetId, "MAGU1PLX18U");
  assert.equal(assets[2].title, "Ilustrasi Bola Voli");
  assert.equal(assets[2].sourceUrl, "https://www.canva.com/graphics/MAGU1PLX18U-ilustrasi-bola-voli/");
  assert.equal(assets[2].imageUrl, "https://media-public.canva.com/MAGU1PLX18U/1/screen.png");
  assert.equal(assets[2].assetType, "Graphic");

  assert.equal(assets[3].sourceAssetId, "EAF98765432");
  assert.equal(assets[3].assetType, "Element");
});

test("Sources: Canva scans detail fixture", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/canva.js"]);
  const html = readFixture("canva", "detail.html");
  const root = parseSimpleHtml(html);

  const assets = context.CanvaSource.scan(root, "https://www.canva.com/templates/EAHTdHfCiBo-biru-ilustrasi-buku-catatan-agenda-organizer-harian/");
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceAssetId, "EAHTdHfCiBo");
  assert.equal(assets[0].title, "Biru Ilustrasi Buku Catatan Agenda Organizer Harian");
  assert.deepEqual(Array.from(assets[0].keywords), ["canva template", "organizer", "agenda", "notebook"]);
});

test("Sources: Canva rejects unsupported page", () => {
  const context = loadGlobals(["sources/asset-contract.js", "sources/canva.js"]);
  const html = readFixture("canva", "unsupported.html");
  const root = parseSimpleHtml(html);

  assert.throws(
    () => context.CanvaSource.scan(root, "https://www.canva.com/settings"),
    /This Canva page is not a supported creator portfolio, template listing, or public asset page/
  );
});
