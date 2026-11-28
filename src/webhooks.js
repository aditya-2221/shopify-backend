'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('./lib/errors');

/** https://shopify.dev/docs/apps/build/webhooks/subscribe/https#step-5-verify-the-webhook : base64(HMAC-SHA256(rawBody, secret)) */
function verifyHmac(rawBody, headerValue, secret) {
  if (!secret || !headerValue) return false;
  const digest = crypto.createHmac('sha256', secret).update(rawBody).digest();
  let provided;
  try { provided = Buffer.from(headerValue, 'base64'); } catch { return false; }
  return provided.length === digest.length && crypto.timingSafeEqual(provided, digest);
}

function validateProductPayload(p) {
  const errors = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new HttpError(400, 'VALIDATION_ERROR', 'Payload must be a JSON object');
  if (!(Number.isInteger(p.id) || /^\d+$/.test(String(p.id ?? '')))) errors.push({ field: 'id', message: 'must be a numeric product id' });
  if (typeof p.title !== 'string') errors.push({ field: 'title', message: 'must be a string' });
  if (p.updated_at !== undefined && Number.isNaN(Date.parse(p.updated_at))) errors.push({ field: 'updated_at', message: 'must be an ISO date' });
  if (errors.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid products/update payload', errors);
}

function createWebhookService({ db, config, logger }) {
  const insertEvent = db.prepare(`INSERT OR IGNORE INTO webhook_events
    (event_id, webhook_id, topic, shop_domain, product_id, product_updated_at, triggered_at, received_at, payload)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const bumpDup = db.prepare('UPDATE webhook_events SET delivery_count = delivery_count + 1 WHERE event_id = ?');
  const upsertSnapshot = db.prepare(`INSERT INTO product_snapshots (product_id, shop_domain, title, status, updated_at, last_event_id)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(product_id) DO UPDATE SET title=excluded.title, status=excluded.status, updated_at=excluded.updated_at, last_event_id=excluded.last_event_id
    WHERE excluded.updated_at > product_snapshots.updated_at`);

  /** @returns {{status:'recorded'|'duplicate', eventId:string}} or throws HttpError (401/400). */
  function handleProductsUpdate({ rawBody, headers }) {
    if (!verifyHmac(rawBody, headers['x-shopify-hmac-sha256'], config.shop.webhookSecret)) {
      logger.warn('webhook.hmac_invalid', { shop: headers['x-shopify-shop-domain'] });
      throw new HttpError(401, 'INVALID_SIGNATURE', 'Webhook signature verification failed');
    }
    const topic = headers['x-shopify-topic'];
    if (topic !== 'products/update') throw new HttpError(400, 'WRONG_TOPIC', `This endpoint only handles products/update (got ${topic || 'none'})`);
    const shop = headers['x-shopify-shop-domain'];
    if (!shop) throw new HttpError(400, 'VALIDATION_ERROR', 'Missing X-Shopify-Shop-Domain header');
    if (config.shop.domain && shop.toLowerCase() !== config.shop.domain.toLowerCase()) {
      throw new HttpError(400, 'UNKNOWN_SHOP', 'Webhook is for a shop this server is not configured for');
    }

    let payload;
    try { payload = JSON.parse(rawBody.toString('utf8')); } catch { throw new HttpError(400, 'VALIDATION_ERROR', 'Body is not valid JSON'); }
    validateProductPayload(payload);

    // X-Shopify-Event-Id is identical on every redelivery of the same event. Fall back to a body hash if it is absent.
    const eventId = headers['x-shopify-event-id'] || `body:${crypto.createHash('sha256').update(rawBody).digest('hex')}`;
    const productId = String(payload.id);
    const updatedAt = payload.updated_at ? new Date(payload.updated_at).toISOString() : null;

    const res = insertEvent.run(eventId, headers['x-shopify-webhook-id'] || null, topic, shop, productId, updatedAt, headers['x-shopify-triggered-at'] || null, new Date().toISOString(), rawBody.toString('utf8'));
    if (res.changes === 0) {
      bumpDup.run(eventId);
      logger.info('webhook.duplicate', { eventId, productId });
      return { status: 'duplicate', eventId };
    }
    if (updatedAt) upsertSnapshot.run(productId, shop, payload.title, payload.status || null, updatedAt, eventId);
    logger.info('webhook.recorded', { eventId, productId, topic });
    return { status: 'recorded', eventId };
  }

  const listEvents = (limit = 50) => db.prepare('SELECT id,event_id,topic,shop_domain,product_id,product_updated_at,received_at,delivery_count FROM webhook_events ORDER BY id DESC LIMIT ?').all(limit);
  const getSnapshot = (productId) => db.prepare('SELECT * FROM product_snapshots WHERE product_id = ?').get(String(productId));
  return { handleProductsUpdate, listEvents, getSnapshot };
}
module.exports = { createWebhookService, verifyHmac };
