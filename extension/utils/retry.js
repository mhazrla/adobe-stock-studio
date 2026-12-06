(function (scope) {
  "use strict";

  function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function getStatus(error) {
    return Number(error && (error.status || error.statusCode || error.httpStatus || 0));
  }

  function isRetryableError(error) {
    const status = getStatus(error);
    if (status === 429 || (status >= 500 && status <= 599)) {
      return true;
    }

    if (error && error.retryable === true) {
      return true;
    }

    return Boolean(
      error &&
        (error.code === "NETWORK_ERROR" ||
          error.code === "ETIMEDOUT" ||
          error.name === "TypeError" ||
          error.name === "NetworkError")
    );
  }

  async function withExponentialBackoff(operation, options) {
    const config = {
      maxAttempts: 3,
      delays: [5000, 15000],
      onRetry: null,
      sleepFn: sleep,
      ...(options || {})
    };
    let lastError;

    for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
      try {
        return await operation(attempt);
      } catch (error) {
        lastError = error;
        const canRetry = attempt < config.maxAttempts && isRetryableError(error);
        if (!canRetry) {
          throw error;
        }

        const delayMs = Number(config.delays[attempt - 1] || config.delays[config.delays.length - 1] || 0);
        if (typeof config.onRetry === "function") {
          await config.onRetry({ attempt: attempt + 1, delayMs, error });
        }
        await config.sleepFn(delayMs);
      }
    }

    throw lastError;
  }

  scope.StockPinterestRetry = Object.freeze({
    sleep,
    getStatus,
    isRetryableError,
    withExponentialBackoff
  });
})(globalThis);
