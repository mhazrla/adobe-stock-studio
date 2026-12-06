(function (scope) {
  "use strict";

  class PinterestBoards {
    async getBoards() {
      return scope.StockPinterestApi.getBoards();
    }
  }

  scope.StockPinterestBoards = Object.freeze({ PinterestBoards });
})(globalThis);
