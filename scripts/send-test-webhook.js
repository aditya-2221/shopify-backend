'use strict';
// Sends a correctly signed products/update webhook to your running server (simulates Shopify). Run it twice to see duplicate protection.
// Usage: node scripts/send-test-webhook.js [productNumericId] [eventId]
const path = require('node:path');
const crypto = require('node:crypto');
const { loadConfig, loadDotEnv, rootDir } = require('../src/config');
loadDotEnv(path.join(rootDir, '.env'));
const c = loadConfig();
const [id = '1234567890', eventId = 'local-test-event-1'] = process.argv.slice(2);
const raw = JSON.stringify({ id: Number(id), title: 'Local test product', status: 'active', updated_at: new Date().toISOString() });
const hmac = crypto.createHmac('sha256', c.shop.webhookSecret).update(raw).digest('base64');
fetch(`http://localhost:${c.port}/api/webhooks/products-update`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-shopify-hmac-sha256': hmac, 'x-shopify-topic': 'products/update', 'x-shopify-shop-domain': c.shop.domain, 'x-shopify-event-id': eventId, 'x-shopify-webhook-id': 'local-webhook' },
  body: raw,
}).then(async (r) => console.log(r.status, await r.text()));
