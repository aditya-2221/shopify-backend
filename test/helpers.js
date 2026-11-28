'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { createLogger } = require('../src/lib/logger');

/** A scriptable fake of Shopify's Admin GraphQL endpoint. `script(opName, variables, ctx)` returns a GraphQL body or {status,...}. */
async function startMockShopify(script) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (req.url === '/admin/oauth/access_token') {
        calls.push({ op: 'OAUTH', body });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ access_token: 'tok_' + calls.filter((c) => c.op === 'OAUTH').length, expires_in: 86399 }));
      }
      const op = (body.query.match(/(?:query|mutation)\s+(\w+)/) || [])[1];
      calls.push({ op, variables: body.variables, token: req.headers['x-shopify-access-token'], url: req.url, query: body.query });
      const out = script(op, body.variables, { calls, n: calls.filter((c) => c.op === op).length }) || { data: {} };
      res.writeHead(out.status || 200, { 'content-type': 'application/json', ...(out.headers || {}) });
      res.end(JSON.stringify(out.body ?? out));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function startApp(mock, env = {}) {
  const logs = [];
  const config = loadConfig({
    INTERNAL_API_KEY: 'test-api-key-0123456789', SHOPIFY_SHOP_DOMAIN: 'dev-store.myshopify.com',
    SHOPIFY_CLIENT_ID: 'cid', SHOPIFY_CLIENT_SECRET: 'whsec_test', SHOPIFY_BASE_URL: mock.url,
    SHOPIFY_MAX_RETRIES: '3', PRODUCT_CACHE_TTL_SECONDS: '0', DATABASE_PATH: ':memory:', ...env,
  });
  const app = createApp(config, { db: openDb(':memory:'), sleepImpl: async () => {}, logger: createLogger('debug', (l) => logs.push(l)) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, { body, headers = {}, raw } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'x-api-key': config.internalApiKey, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  };
  return { app, call, base, config, logs, close: () => app.close() };
}

const sign = (raw, secret) => crypto.createHmac('sha256', secret).update(raw).digest('base64');
module.exports = { startMockShopify, startApp, sign };
