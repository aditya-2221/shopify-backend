'use strict';
const crypto = require('node:crypto');
const { ShopifyError } = require('../lib/errors');
const { createTokenProvider } = require('./auth');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Thin Admin GraphQL client with:
 *  - HTTP 429 / 5xx / network-error retry (exponential backoff + jitter, honours Retry-After)
 *  - GraphQL-level THROTTLED retry (cost-based leaky bucket) and proactive waiting when the bucket is low
 *  - top-level GraphQL errors mapped to typed errors (ACCESS_DENIED -> 403, etc.)
 * userErrors inside mutation payloads are NOT exceptions here; services call assertNoUserErrors().
 */
function createShopifyClient(shopConfig, { logger, fetchImpl = fetch, sleepImpl = sleep } = {}) {
  const baseUrl = shopConfig.baseUrl || `https://${shopConfig.domain}`;
  const endpoint = `${baseUrl}/admin/api/${shopConfig.apiVersion}/graphql.json`;
  const tokens = createTokenProvider(shopConfig, { baseUrl, fetchImpl });
  let bucket = null; // last throttleStatus we saw

  const backoff = (attempt, hintMs) => Math.min(hintMs || 0, 30_000) || Math.min(250 * 2 ** attempt, 8000) * (0.75 + Math.random() * 0.5);

  async function request(query, variables, { idempotent = false } = {}) {
    if (!shopConfig.domain && !shopConfig.baseUrl) {
      throw new ShopifyError(500, 'SHOPIFY_NOT_CONFIGURED', 'SHOPIFY_SHOP_DOMAIN is not configured');
    }
    let lastError;
    for (let attempt = 0; attempt <= shopConfig.maxRetries; attempt++) {
      if (attempt > 0) {
        const wait = backoff(attempt - 1, lastError?.retryAfterMs);
        logger?.warn('shopify.retry', { attempt, waitMs: Math.round(wait), code: lastError?.code });
        await sleep_(wait);
      }
      try {
        return await once(query, variables);
      } catch (err) {
        if (!(err instanceof ShopifyError) || !err.retryable) throw err;
        lastError = err;
      }
    }
    throw lastError;
  }
  const sleep_ = (ms) => sleepImpl(ms);

  async function once(query, variables) {
    // Be polite: if the bucket is nearly empty wait for it to refill instead of earning a THROTTLED error.
    if (bucket && bucket.currentlyAvailable < 100 && bucket.restoreRate > 0) {
      await sleep_(Math.min(((100 - bucket.currentlyAvailable) / bucket.restoreRate) * 1000, 5000));
    }
    const token = await tokens.getToken();
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-shopify-access-token': token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(shopConfig.timeoutMs),
      });
    } catch (e) {
      throw new ShopifyError(502, 'SHOPIFY_UNREACHABLE', 'Network failure or timeout talking to Shopify', { retryable: true });
    }

    if (res.status === 401) {
      tokens.invalidate(); // expired client-credentials token: next attempt refetches
      throw new ShopifyError(502, 'SHOPIFY_AUTH_FAILED', 'Shopify rejected the access token', { retryable: !shopConfig.accessToken });
    }
    if (res.status === 403) throw new ShopifyError(403, 'SHOPIFY_FORBIDDEN', 'The app lacks access to this Shopify resource (check scopes)');
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      throw new ShopifyError(503, 'SHOPIFY_THROTTLED', 'Shopify rate limit hit', { retryable: true, retryAfterMs: ra > 0 ? ra * 1000 : 0 });
    }
    if (res.status >= 500) throw new ShopifyError(502, 'SHOPIFY_UPSTREAM_ERROR', `Shopify returned HTTP ${res.status}`, { retryable: true });
    if (!res.ok) throw new ShopifyError(502, 'SHOPIFY_BAD_RESPONSE', `Unexpected Shopify response (HTTP ${res.status})`);

    let body;
    try { body = await res.json(); } catch { throw new ShopifyError(502, 'SHOPIFY_BAD_RESPONSE', 'Shopify returned invalid JSON', { retryable: true }); }

    const throttle = body.extensions?.cost?.throttleStatus;
    if (throttle) bucket = throttle;

    if (body.errors?.length) {
      const first = body.errors[0];
      const code = first.extensions?.code;
      if (code === 'THROTTLED') {
        const cost = body.extensions?.cost;
        const need = cost?.requestedQueryCost ?? 0;
        const wait = throttle?.restoreRate ? (Math.max(need - throttle.currentlyAvailable, 1) / throttle.restoreRate) * 1000 : 1000;
        throw new ShopifyError(503, 'SHOPIFY_THROTTLED', 'Shopify GraphQL cost limit exceeded', { retryable: true, retryAfterMs: wait });
      }
      if (code === 'ACCESS_DENIED') throw new ShopifyError(403, 'SHOPIFY_ACCESS_DENIED', first.message);
      if (code === 'INTERNAL_SERVER_ERROR') throw new ShopifyError(502, 'SHOPIFY_UPSTREAM_ERROR', first.message, { retryable: true });
      // Schema/validation errors are bugs on our side, not something the caller can fix.
      logger?.error('shopify.graphql_errors', { errors: body.errors.map((e) => ({ message: e.message, code: e.extensions?.code })) });
      throw new ShopifyError(502, 'SHOPIFY_GRAPHQL_ERROR', first.message);
    }
    return body.data;
  }

  return {
    query: (q, v) => request(q, v),
    /** Mutations that use @idempotent get a stable key generated once, so retries are safe. */
    mutate: (q, v) => request(q, v),
    newIdempotencyKey: () => crypto.randomUUID(),
    endpoint,
  };
}
module.exports = { createShopifyClient };
