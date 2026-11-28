'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { createLogger } = require('./lib/logger');
const { createCache } = require('./lib/cache');
const { HttpError, badRequest } = require('./lib/errors');
const { toGid } = require('./lib/ids');
const { safeEqual } = require('./lib/security');
const { validateListQuery, validateCreate, validateUpdate } = require('./lib/validate');
const { createShopifyClient } = require('./shopify/client');
const { createProductService } = require('./shopify/products');
const { openDb } = require('./db');
const { createWebhookService } = require('./webhooks');

const BODY_LIMIT = '1mb';

function createApp(config, overrides = {}) {
  const logger = overrides.logger || createLogger(config.logLevel);
  const db = overrides.db || openDb(config.databasePath);
  const shopify = overrides.shopify || createShopifyClient(config.shop, { logger, sleepImpl: overrides.sleepImpl });
  const products = createProductService({ shopify, config, cache: createCache(config.cacheTtlMs), logger });
  const webhooks = createWebhookService({ db, config, logger });

  const app = express();
  app.disable('x-powered-by');

  // ---- request id, security headers, access log ----
  app.use((req, res, next) => {
    const started = Date.now();
    req.id = crypto.randomUUID();
    res.set({ 'x-request-id': req.id, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.on('finish', () => logger.info('request', { reqId: req.id, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started }));
    next();
  });

  app.get('/health', (req, res) => res.json({ status: 'ok', apiVersion: config.shop.apiVersion }));

  // ---- Webhook ----
  // HMAC is computed over the exact bytes Shopify sent, so this route gets express.raw() (a Buffer) and NEVER express.json().
  // It is authenticated by signature, not by API key, so it is registered before the API-key middleware.
  app.post('/api/webhooks/products-update', express.raw({ type: () => true, limit: BODY_LIMIT }), (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    res.json(webhooks.handleProductsUpdate({ rawBody, headers: req.headers })); // 200 even for duplicates, so Shopify stops retrying
  });

  // ---- Everything else under /api needs the internal API key ----
  const api = express.Router();
  api.use((req, res, next) => {
    const supplied = req.headers['x-api-key'];
    if (!config.internalApiKey || typeof supplied !== 'string' || !supplied || !safeEqual(supplied, config.internalApiKey)) {
      return next(new HttpError(401, 'UNAUTHORIZED', 'Missing or invalid x-api-key'));
    }
    next();
  });

  const requireJson = (req, res, next) => {
    if (!/application\/json/i.test(req.headers['content-type'] || '')) return next(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json'));
    next();
  };
  const requireBody = (req, res, next) => {
    if (!Number(req.headers['content-length']) && !req.headers['transfer-encoding']) return next(badRequest('Request body is required'));
    next();
  };
  const jsonBody = [requireJson, requireBody, express.json({ limit: BODY_LIMIT })];
  const productGid = (id) => toGid('Product', id, 'id');

  api.get('/products', async (req, res) => res.json(await products.list(validateListQuery(req.query))));
  api.get('/products/:id', async (req, res) => res.json(await products.get(productGid(req.params.id))));
  api.post('/products', jsonBody, async (req, res) => res.status(201).json(await products.create(validateCreate(req.body))));
  api.put('/products/:id', jsonBody, async (req, res) => {
    const id = productGid(req.params.id);
    res.json(await products.update(id, validateUpdate(req.body)));
  });
  api.get('/webhooks/events', (req, res) => res.json({ events: webhooks.listEvents(Math.min(Number(req.query.limit) || 50, 200)) }));
  app.use('/api', api);

  // ---- 404 + error handler ----
  app.use((req, res, next) => next(new HttpError(404, 'NOT_FOUND', 'Route not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let e = err;
    if (!(e instanceof HttpError)) {
      // body-parser / raw-body errors carry .type and .status
      if (e?.type === 'entity.parse.failed') e = badRequest('Body is not valid JSON');
      else if (e?.type === 'entity.too.large') e = new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
      else if (Number.isInteger(e?.status) && e.status >= 400 && e.status < 500) e = new HttpError(e.status, 'BAD_REQUEST', 'Bad request');
      else logger.error('request.unhandled', { reqId: req.id, message: err?.message });
    }
    const known = e instanceof HttpError;
    const status = known ? e.status : 500;
    if (e.code === 'SHOPIFY_THROTTLED') res.set('retry-after', '2');
    res.status(status).json({ error: { code: known ? e.code : 'INTERNAL_ERROR', message: known ? e.message : 'Internal server error', ...(known && e.details ? { details: e.details } : {}), requestId: req.id } });
  });

  const server = http.createServer(app);
  return { app, server, db, logger, close: () => new Promise((r) => server.close(() => { db.close(); r(); })) };
}
module.exports = { createApp };
