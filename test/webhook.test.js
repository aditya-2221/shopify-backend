'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMockShopify, startApp, sign } = require('./helpers');

const body = (o = {}) => JSON.stringify({ id: 42, title: 'Board', status: 'active', updated_at: '2026-11-01T10:00:00Z', ...o });
const hdr = (raw, o = {}) => ({ 'x-api-key': '', 'content-type': 'application/json', 'x-shopify-hmac-sha256': sign(raw, 'whsec_test'), 'x-shopify-topic': 'products/update', 'x-shopify-shop-domain': 'dev-store.myshopify.com', 'x-shopify-event-id': 'evt-1', 'x-shopify-webhook-id': 'wh-1', ...o });

async function setup() { const mock = await startMockShopify(() => ({ data: {} })); const t = await startApp(mock); return { mock, t }; }
const done = async ({ mock, t }) => { await t.close(); await mock.close(); };

test('valid signed webhook is recorded; no API key needed', async () => {
  const s = await setup(); const raw = body();
  const r = await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: hdr(raw) });
  assert.equal(r.status, 200); assert.equal(r.json.status, 'recorded');
  const ev = await s.t.call('GET', '/api/webhooks/events');
  assert.equal(ev.json.events.length, 1); assert.equal(ev.json.events[0].product_id, '42');
  await done(s);
});

test('invalid / missing / tampered signature -> 401 and nothing stored', async () => {
  const s = await setup(); const raw = body();
  for (const h of [hdr(raw, { 'x-shopify-hmac-sha256': sign(raw, 'wrong-secret') }), hdr(raw, { 'x-shopify-hmac-sha256': '' }), hdr(raw, { 'x-shopify-hmac-sha256': 'not-base64!!' })]) {
    assert.equal((await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: h })).status, 401);
  }
  const tampered = body({ title: 'Evil' }); // signed for the original body
  assert.equal((await s.t.call('POST', '/api/webhooks/products-update', { raw: tampered, headers: hdr(raw) })).status, 401);
  assert.equal((await s.t.call('GET', '/api/webhooks/events')).json.events.length, 0);
  await done(s);
});

test('HMAC is computed over raw bytes (whitespace / key order preserved)', async () => {
  const s = await setup(); const raw = '{ "title":"Board",\n  "id": 42,  "updated_at":"2026-11-01T10:00:00Z" }';
  assert.equal((await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: hdr(raw) })).status, 200);
  await done(s);
});

test('duplicate delivery (same X-Shopify-Event-Id) creates no second record', async () => {
  const s = await setup(); const raw = body();
  const a = await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: hdr(raw) });
  const b = await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: hdr(raw) });
  const [c, d] = await Promise.all([1, 2].map(() => s.t.call('POST', '/api/webhooks/products-update', { raw, headers: hdr(raw) })));
  assert.equal(a.json.status, 'recorded'); assert.equal(b.json.status, 'duplicate'); assert.equal(c.status, 200); assert.equal(d.status, 200);
  const ev = (await s.t.call('GET', '/api/webhooks/events')).json.events;
  assert.equal(ev.length, 1); assert.equal(ev[0].delivery_count, 4);
  await done(s);
});

test('out-of-order: an older event never overwrites a newer product snapshot', async () => {
  const s = await setup();
  const newer = body({ title: 'Newer', updated_at: '2026-11-02T10:00:00Z' }), older = body({ title: 'Older', updated_at: '2026-11-01T10:00:00Z' });
  await s.t.call('POST', '/api/webhooks/products-update', { raw: newer, headers: hdr(newer, { 'x-shopify-event-id': 'e2' }) });
  await s.t.call('POST', '/api/webhooks/products-update', { raw: older, headers: hdr(older, { 'x-shopify-event-id': 'e1' }) });
  assert.equal((await s.t.call('GET', '/api/webhooks/events')).json.events.length, 2); // both audited
  const row = s.t.app.db.prepare('SELECT title FROM product_snapshots WHERE product_id = ?').get('42');
  assert.equal(row.title, 'Newer');
  await done(s);
});

test('payload / header validation: bad JSON, missing id, wrong topic, foreign shop -> 400', async () => {
  const s = await setup();
  const post = (raw, o) => s.t.call('POST', '/api/webhooks/products-update', { raw, headers: hdr(raw, o) });
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post(JSON.stringify({ title: 'x' }))).status, 400);
  assert.equal((await post(JSON.stringify([1]))).status, 400);
  assert.equal((await post(body(), { 'x-shopify-topic': 'orders/create' })).status, 400);
  assert.equal((await post(body(), { 'x-shopify-shop-domain': 'other.myshopify.com' })).status, 400);
  assert.equal((await post(body({ updated_at: 'garbage' }))).status, 400);
  await done(s);
});

test('missing event-id header falls back to body hash for dedupe', async () => {
  const s = await setup(); const raw = body();
  const h = hdr(raw); delete h['x-shopify-event-id'];
  assert.equal((await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: h })).json.status, 'recorded');
  assert.equal((await s.t.call('POST', '/api/webhooks/products-update', { raw, headers: h })).json.status, 'duplicate');
  await done(s);
});
