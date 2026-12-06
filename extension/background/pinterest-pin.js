(function (scope) {
  "use strict";

  class PinterestPublisher {
    constructor(options) {
      const config = options || {};
      this.metadataProvider = config.metadataProvider || new scope.StockPinterestMetadata.MicrostockMetadataProvider();
    }

    checkSession() {
      return scope.StockPinterestAuth.checkSession();
    }

    getBoards() {
      return scope.StockPinterestApi.getBoards();
    }

    async preparePin(asset, boardId) {
      const metadata = await this.metadataProvider.generate(asset);
      const pin = {
        boardId: String(boardId || ""),
        imageUrl: asset.imageUrl,
        title: metadata.title,
        description: metadata.description,
        link: asset.sourceUrl
      };
      const validation = scope.StockPinterestValidation.validatePin(pin);
      if (!validation.valid) {
        const error = new Error(validation.errors.join(" "));
        error.code = "PIN_VALIDATION_FAILED";
        error.validationErrors = validation.errors;
        throw error;
      }
      return { pin, metadata };
    }

    async createPin(pin) {
      return scope.StockPinterestApi.createPin(pin);
    }
  }

  scope.PinterestPublisher = PinterestPublisher;
})(globalThis);
