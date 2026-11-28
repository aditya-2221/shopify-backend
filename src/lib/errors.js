'use strict';
class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const badRequest = (message, details) => new HttpError(400, 'VALIDATION_ERROR', message, details);

/** Failure talking to Shopify. `retryable` drives the backoff loop; `status` is what *we* return to our caller. */
class ShopifyError extends HttpError {
  constructor(status, code, message, { retryable = false, retryAfterMs = 0, details } = {}) {
    super(status, code, message, details);
    this.name = 'ShopifyError';
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}
module.exports = { HttpError, ShopifyError, badRequest };
