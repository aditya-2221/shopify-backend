'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { createLogger } = require('./lib/logger');
const { createCache } = require('./lib/cache');
const { HttpError, badRequest } = require('./lib/errors');
const { toGid } = require('./lib/ids');
const { validateListQuery, validateCreate, validateUpdate } = require('./lib/validate');
const { readRaw, send, createRouter, safeEqual } = require('./http');
const { createShopifyClient } = require('./shopify/client');
const { createProductService } = require('./shopify/products');
const { openDb } = require('./db');
const { createWebhookService } = require('./webhooks');

function createApp(config, overrides = {}) {
  const logger = overrides.logger || createLogger(config.logLevel);
  const db = overrides.db || openDb(config.databasePath);
  const shopify = overrides.shopify || createShopifyClient(config.shop, { logger, sleepImpl: overrides.sleepImpl });
  const products = createProductService({ shopify, config, cache: createCache(config.cacheTtlMs), logger });
  const webhooks = createWebhookService({ db, config, logger });
  const router = createRouter();

  const json = async (req) => {
    const raw = await readRaw(req);
    if (!raw.length) throw badRequest('Request body is required');
    if (!/application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
    try { return JSON.parse(raw.toString('utf8')); } catch { throw badRequest('Body is not valid JSON'); }
  };
  const productGid = (id) => toGid('Product', id, 'id');

  // ---- routes ----
  router.add('GET', '/health', async () => ({ status: 200, body: { status: 'ok', apiVersion: config.shop.apiVersion } }), { public: true });

  router.add('GET', '/api/products', async ({ query }) => ({ status: 200, body: await products.list(validateListQuery(query)) }));
  router.add('GET', '/api/products/:id', async ({ params }) => ({ status: 200, body: await products.get(productGid(params.id)) }));
  router.add('POST', '/api/products', async ({ req }) => {
    const body = validateCreate(await json(req));
    return { status: 201, body: await products.create(body) };
  });
  router.add('PUT', '/api/products/:id', async ({ req, params }) => {
    const id = productGid(params.id);
    const body = validateUpdate(await json(req));
    return { status: 200, body: await products.update(id, body) };
  });

  // Webhook: must read the RAW body (HMAC is over the exact bytes), and is authenticated by signature, not by API key.
  router.add('POST', '/api/webhooks/products-update', async ({ req }) => {
    const rawBody = await readRaw(req);
    const result = webhooks.handleProductsUpdate({ rawBody, headers: req.headers });
    return { status: 200, body: result }; // 2xx quickly, including for duplicates, so Shopify stops retrying
  }, { public: true });
  router.add('GET', '/api/webhooks/events', async ({ query }) => ({ status: 200, body: { events: webhooks.listEvents(Math.min(Number(query.limit) || 50, 200)) } }));

  const server = http.createServer(async (req, res) => {
    const reqId = crypto.randomUUID();
    const started = Date.now();
    const url = new URL(req.url, 'http://x');
    let status = 500;
    try {
      const m = router.match(req.method, url.pathname);
      if (!m.route) {
        throw m.pathMatched ? new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed') : new HttpError(404, 'NOT_FOUND', 'Route not found');
      }
      if (!m.route.opts.public) {
        const supplied = req.headers['x-api-key'] || '';
        if (!config.internalApiKey || !supplied || !safeEqual(String(supplied), config.internalApiKey)) throw new HttpError(401, 'UNAUTHORIZED', 'Missing or invalid x-api-key');
      }
      const out = await m.route.handler({ req, params: m.params, query: Object.fromEntries(url.searchParams) });
      status = out.status;
      send(res, status, out.body, { 'x-request-id': reqId });
    } catch (err) {
      const known = err instanceof HttpError;
      status = known ? err.status : 500;
      if (!known) logger.error('request.unhandled', { reqId, message: err.message });
      const headers = { 'x-request-id': reqId };
      if (err.code === 'SHOPIFY_THROTTLED') headers['retry-after'] = '2';
      send(res, status, { error: { code: known ? err.code : 'INTERNAL_ERROR', message: known ? err.message : 'Internal server error', ...(err.details ? { details: err.details } : {}), requestId: reqId } }, headers);
    } finally {
      logger.info('request', { reqId, method: req.method, path: url.pathname, status, ms: Date.now() - started });
    }
  });

  return { server, db, logger, close: () => new Promise((r) => server.close(() => { db.close(); r(); })) };
}
module.exports = { createApp };
