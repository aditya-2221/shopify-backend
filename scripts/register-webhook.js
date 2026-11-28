'use strict';
// Registers the products/update subscription for the configured store. Usage: npm run register-webhook
const path = require('node:path');
const { loadConfig, loadDotEnv, rootDir } = require('../src/config');
loadDotEnv(path.join(rootDir, '.env'));
const config = loadConfig();
const { createLogger } = require('../src/lib/logger');
const { createShopifyClient } = require('../src/shopify/client');
const Q = require('../src/graphql/operations');

(async () => {
  if (!config.publicBaseUrl) throw new Error('Set PUBLIC_BASE_URL to the public HTTPS URL of this server');
  const shopify = createShopifyClient(config.shop, { logger: createLogger('warn') });
  const uri = `${config.publicBaseUrl.replace(/\/$/, '')}/api/webhooks/products-update`;
  const data = await shopify.mutate(Q.WEBHOOK_CREATE, { topic: 'PRODUCTS_UPDATE', sub: { uri, format: 'JSON' } });
  const r = data.webhookSubscriptionCreate;
  if (r.userErrors.length) throw new Error(JSON.stringify(r.userErrors));
  console.log('Webhook registered:', r.webhookSubscription);
})().catch((e) => { console.error(e.message); process.exit(1); });
