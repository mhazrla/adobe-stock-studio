(function (scope) {
  "use strict";

  const SOURCE_DESCRIPTIONS = Object.freeze({
    adobe: "Discover this Adobe Stock asset and explore the full asset on Adobe Stock.",
    dreamstime: "Discover this Dreamstime asset and explore the full asset on Dreamstime.",
    canva: "Discover this Canva design and explore the original design on Canva."
  });

  class MicrostockMetadataProvider {
    async generate(asset) {
      const source = String(asset && asset.source || "").toLowerCase();
      return {
        title: scope.StockPinterestValidation.truncateAtWord(asset.title, scope.StockPinterestValidation.MAX_TITLE_LENGTH),
        description: SOURCE_DESCRIPTIONS[source] || "Discover this microstock asset and explore the original source.",
        keywords: []
      };
    }
  }

  scope.StockPinterestMetadata = Object.freeze({
    SOURCE_DESCRIPTIONS,
    MicrostockMetadataProvider,
    AdobeMetadataProvider: MicrostockMetadataProvider
  });
})(globalThis);
