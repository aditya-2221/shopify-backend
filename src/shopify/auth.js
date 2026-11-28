'use strict';
const { ShopifyError } = require('../lib/errors');

/**
 * Supplies the Admin API access token.
 *  - SHOPIFY_ACCESS_TOKEN set  -> used as-is (legacy custom app).
 *  - otherwise client-credentials grant (Dev Dashboard app): token is cached in memory and
 *    refreshed shortly before it expires. Tokens are never logged or persisted.
 */
function createTokenProvider(shop, { baseUrl, fetchImpl = fetch } = {}) {
  let cached = null; // { token, expiresAt }
  let inflight = null;

  async function fetchToken() {
    if (!shop.clientId || !shop.clientSecret) {
      throw new ShopifyError(500, 'SHOPIFY_NOT_CONFIGURED', 'Shopify credentials are not configured on the server');
    }
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ client_id: shop.clientId, client_secret: shop.clientSecret, grant_type: 'client_credentials' }),
        signal: AbortSignal.timeout(shop.timeoutMs),
      });
    } catch (e) {
      throw new ShopifyError(502, 'SHOPIFY_UNREACHABLE', 'Could not reach Shopify to obtain an access token', { retryable: true });
    }
    if (!res.ok) throw new ShopifyError(502, 'SHOPIFY_AUTH_FAILED', `Shopify rejected the app credentials (HTTP ${res.status})`);
    const body = await res.json();
    if (!body.access_token) throw new ShopifyError(502, 'SHOPIFY_AUTH_FAILED', 'Shopify returned no access token');
    const ttl = Number(body.expires_in) || 86399;
    cached = { token: body.access_token, expiresAt: Date.now() + ttl * 1000 - 60_000 };
    return cached.token;
  }

  return {
    async getToken() {
      if (shop.accessToken) return shop.accessToken;
      if (cached && cached.expiresAt > Date.now()) return cached.token;
      inflight ||= fetchToken().finally(() => { inflight = null; });
      return inflight;
    },
    invalidate() { cached = null; },
  };
}
module.exports = { createTokenProvider };
