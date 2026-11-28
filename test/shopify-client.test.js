'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMockShopify, startApp } = require('./helpers');

const okList = { data: { products: { nodes: [], pageInfo: { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null } } } };

test('retries GraphQL THROTTLED then succeeds', async () => {
  const mock = await startMockShopify((op, v, { n }) => (n < 3
    ? { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { requestedQueryCost: 500, throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 10, restoreRate: 50 } } } }
    : okList));
  const t = await startApp(mock);
  const r = await t.call('GET', '/api/products');
  assert.equal(r.status, 200);
  assert.equal(mock.calls.filter((c) => c.op === 'ListProducts').length, 3);
  await t.close(); await mock.close();
});

test('retries HTTP 429 (Retry-After) and 5xx; gives up with 503/502 after max retries', async () => {
  let mock = await startMockShopify((op, v, { n }) => (n === 1 ? { status: 429, headers: { 'retry-after': '1' }, body: {} } : n === 2 ? { status: 502, body: {} } : okList));
  let t = await startApp(mock);
  assert.equal((await t.call('GET', '/api/products')).status, 200);
  await t.close(); await mock.close();

  mock = await startMockShopify(() => ({ status: 429, body: {} }));
  t = await startApp(mock);
  const r = await t.call('GET', '/api/products');
  assert.equal(r.status, 503);
  assert.equal(r.json.error.code, 'SHOPIFY_THROTTLED');
  assert.equal(r.headers.get('retry-after'), '2');
  assert.equal(mock.calls.filter((c) => c.op === 'ListProducts').length, 4); // 1 + 3 retries
  await t.close(); await mock.close();
});

test('network failure is retried then reported as 502', async () => {
  const mock = await startMockShopify(() => okList);
  const t = await startApp(mock);
  await mock.close(); // Shopify "goes away"
  const r = await t.call('GET', '/api/products');
  assert.equal(r.status, 502);
  assert.equal(r.json.error.code, 'SHOPIFY_UNREACHABLE');
  await t.close();
});

test('ACCESS_DENIED -> 403 without retry; schema error -> 502', async () => {
  let mock = await startMockShopify(() => ({ errors: [{ message: 'Access denied for products field', extensions: { code: 'ACCESS_DENIED' } }] }));
  let t = await startApp(mock);
  let r = await t.call('GET', '/api/products');
  assert.equal(r.status, 403);
  assert.equal(mock.calls.filter((c) => c.op === 'ListProducts').length, 1);
  await t.close(); await mock.close();

  mock = await startMockShopify(() => ({ errors: [{ message: 'Field x doesn\'t exist' }] }));
  t = await startApp(mock);
  r = await t.call('GET', '/api/products');
  assert.equal(r.status, 502);
  await t.close(); await mock.close();
});

test('client-credentials token is fetched once, sent as header, refetched after a 401; static token skips OAuth', async () => {
  const mock = await startMockShopify((op, v, { n, calls }) => (op === 'ListProducts' && n === 2 ? { status: 401, body: {} } : okList));
  const t = await startApp(mock);
  await t.call('GET', '/api/products');
  assert.equal(mock.calls.filter((c) => c.op === 'OAUTH').length, 1);
  assert.equal(mock.calls.find((c) => c.op === 'ListProducts').token, 'tok_1');
  await t.call('GET', '/api/products'); // 401 once -> token invalidated -> refetch -> retry ok
  assert.equal(mock.calls.filter((c) => c.op === 'OAUTH').length, 2);
  assert.equal(mock.calls.filter((c) => c.op === 'ListProducts').at(-1).token, 'tok_2');
  await t.close();

  const t2 = await startApp(mock, { SHOPIFY_ACCESS_TOKEN: 'shpat_static' });
  const before = mock.calls.filter((c) => c.op === 'OAUTH').length;
  await t2.call('GET', '/api/products');
  assert.equal(mock.calls.filter((c) => c.op === 'OAUTH').length, before);
  assert.equal(mock.calls.at(-1).token, 'shpat_static');
  assert.match(mock.calls.at(-1).url, /\/admin\/api\/2026-04\/graphql\.json$/);
  await t2.close(); await mock.close();
});

test('logs never contain tokens or secrets', async () => {
  const mock = await startMockShopify(() => okList);
  const t = await startApp(mock, { SHOPIFY_ACCESS_TOKEN: 'shpat_SUPERSECRET' });
  await t.call('GET', '/api/products');
  await t.call('GET', '/api/products', { headers: { 'x-api-key': 'wrong-key-value' } });
  const all = t.logs.join('\n');
  for (const s of ['shpat_SUPERSECRET', 'whsec_test', 'test-api-key-0123456789', 'wrong-key-value']) assert.ok(!all.includes(s), `leaked ${s}`);
  await t.close(); await mock.close();
});
