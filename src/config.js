'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Minimal .env loader (no dependency). Real environment variables win over the file. */
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

function loadConfig(env = process.env) {
  const int = (v, d) => (v !== undefined && v !== '' && Number.isFinite(+v) ? Math.trunc(+v) : d);
  return {
    port: int(env.PORT, 3000),
    nodeEnv: env.NODE_ENV || 'development',
    logLevel: env.LOG_LEVEL || 'info',
    internalApiKey: env.INTERNAL_API_KEY || '',
    shop: {
      domain: (env.SHOPIFY_SHOP_DOMAIN || '').trim(),
      // Pinned on purpose: mutation shapes differ between versions (see docs/ARCHITECTURE.md).
      apiVersion: env.SHOPIFY_API_VERSION || '2026-04',
      clientId: env.SHOPIFY_CLIENT_ID || '',
      clientSecret: env.SHOPIFY_CLIENT_SECRET || '',
      accessToken: env.SHOPIFY_ACCESS_TOKEN || '',
      webhookSecret: env.SHOPIFY_WEBHOOK_SECRET || env.SHOPIFY_CLIENT_SECRET || '',
      defaultLocationId: env.SHOPIFY_DEFAULT_LOCATION_ID || '',
      // Test hook only: lets the integration tests point at a local mock instead of https://<shop>.
      baseUrl: env.SHOPIFY_BASE_URL || '',
      maxRetries: int(env.SHOPIFY_MAX_RETRIES, 4),
      timeoutMs: int(env.SHOPIFY_REQUEST_TIMEOUT_MS, 15000),
    },
    databasePath: env.DATABASE_PATH || './data/app.db',
    cacheTtlMs: int(env.PRODUCT_CACHE_TTL_SECONDS, 30) * 1000,
    publicBaseUrl: env.PUBLIC_BASE_URL || '',
  };
}

module.exports = { loadConfig, loadDotEnv, rootDir: path.resolve(__dirname, '..') };
