'use strict';
const path = require('node:path');
const { loadConfig, loadDotEnv, rootDir } = require('./config');
loadDotEnv(path.join(rootDir, '.env'));
const config = loadConfig();
const { createApp } = require('./app');

const problems = [];
if (!config.internalApiKey || config.internalApiKey.length < 16) problems.push('INTERNAL_API_KEY (min 16 chars)');
if (!config.shop.domain) problems.push('SHOPIFY_SHOP_DOMAIN');
if (!config.shop.accessToken && !(config.shop.clientId && config.shop.clientSecret)) problems.push('SHOPIFY_ACCESS_TOKEN or SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET');
if (!config.shop.webhookSecret) problems.push('SHOPIFY_WEBHOOK_SECRET');
if (problems.length) {
  console.error('Missing/invalid configuration:\n  - ' + problems.join('\n  - ') + '\nCopy .env.example to .env and fill it in.');
  process.exit(1);
}

const app = createApp(config);
app.server.listen(config.port, () => app.logger.info('listening', { port: config.port, shop: config.shop.domain, apiVersion: config.shop.apiVersion }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().then(() => process.exit(0)));
