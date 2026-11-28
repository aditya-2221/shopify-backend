'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMockShopify, startApp } = require('./helpers');

const product = (n, extra = {}) => ({
  id: `gid://shopify/Product/${n}`, title: `P${n}`, handle: `p${n}`, description: 'd', descriptionHtml: '<p>d</p>', status: 'ACTIVE', vendor: 'V', productType: 'T', tags: ['a'],
  createdAt: 'x', updatedAt: 'y', totalInventory: 5, options: [{ id: 'o', name: 'Title', position: 1, optionValues: [{ id: 'v', name: 'Default Title' }] }],
  variants: { pageInfo: { hasNextPage: false }, nodes: [{ id: `gid://shopify/ProductVariant/${n}1`, title: 'Default', sku: 'S', price: '10.00', compareAtPrice: null, inventoryQuantity: 5, inventoryItem: { id: `gid://shopify/InventoryItem/${n}1`, tracked: true } }] },
  ...extra,
});

test('GET /api/products: pagination args, status filter, shaping', async () => {
  const mock = await startMockShopify((op, v) => {
    if (op === 'ListProducts') return { data: { products: { nodes: [product(1), product(2)], pageInfo: { hasNextPage: true, hasPreviousPage: false, startCursor: 'a', endCursor: 'CUR2' } } } };
  });
  const t = await startApp(mock);
  const r = await t.call('GET', '/api/products?limit=2&status=draft&after=CUR1');
  assert.equal(r.status, 200);
  assert.equal(r.json.products.length, 2);
  assert.equal(r.json.products[0].variants[0].price, '10.00');
  assert.deepEqual(r.json.pageInfo, { hasNextPage: true, endCursor: 'CUR2' });
  const sent = mock.calls.find((c) => c.op === 'ListProducts').variables;
  assert.deepEqual(sent, { first: 2, after: 'CUR1', query: 'status:DRAFT' });
  await t.close(); await mock.close();
});

test('GET /api/products: validation errors -> 400, no Shopify call', async () => {
  const mock = await startMockShopify(() => ({ data: {} }));
  const t = await startApp(mock);
  for (const qs of ['limit=0', 'limit=abc', 'limit=500', 'status=bogus']) {
    const r = await t.call('GET', '/api/products?' + qs);
    assert.equal(r.status, 400, qs);
    assert.equal(r.json.error.code, 'VALIDATION_ERROR');
  }
  assert.equal(mock.calls.length, 0);
  await t.close(); await mock.close();
});

test('auth: missing or wrong x-api-key -> 401', async () => {
  const mock = await startMockShopify(() => ({ data: {} }));
  const t = await startApp(mock);
  assert.equal((await t.call('GET', '/api/products', { headers: { 'x-api-key': '' } })).status, 401);
  assert.equal((await t.call('GET', '/api/products', { headers: { 'x-api-key': 'nope' } })).status, 401);
  assert.equal((await t.call('GET', '/health', { headers: { 'x-api-key': '' } })).status, 200);
  await t.close(); await mock.close();
});

test('POST /api/products: single variant -> create, set price, set inventory (with idempotency key + changeFromQuantity null)', async () => {
  const mock = await startMockShopify((op, v, { calls }) => {
    switch (op) {
      case 'ProductCreate': return { data: { productCreate: { product: { id: 'gid://shopify/Product/9' }, userErrors: [] } } };
      case 'GetProduct': return { data: { product: product(9) } };
      case 'VariantsBulkUpdate': return { data: { productVariantsBulkUpdate: { productVariants: [{ id: 'x' }], userErrors: [] } } };
      case 'Locations': return { data: { locations: { nodes: [{ id: 'gid://shopify/Location/77', name: 'Main', isActive: true }] } } };
      case 'InventoryLevels': return { data: { nodes: [{ id: v.ids[0], inventoryLevel: { id: 'lvl', quantities: [] } }] } };
      case 'InventorySet': return { data: { inventorySetQuantities: { inventoryAdjustmentGroup: { id: 'g', reason: 'correction', changes: [] }, userErrors: [] } } };
    }
  });
  const t = await startApp(mock);
  const r = await t.call('POST', '/api/products', { body: { title: 'Board', description: '<p>x</p>', vendor: 'Acme', productType: 'Snow', tags: ['a', 'b'], status: 'DRAFT', variants: [{ price: '19.99', sku: 'SKU-1', inventoryQuantity: 12 }] } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const create = mock.calls.find((c) => c.op === 'ProductCreate').variables.product;
  assert.deepEqual(create, { title: 'Board', descriptionHtml: '<p>x</p>', vendor: 'Acme', productType: 'Snow', tags: ['a', 'b'], status: 'DRAFT' });
  const upd = mock.calls.find((c) => c.op === 'VariantsBulkUpdate').variables;
  assert.equal(upd.variants[0].price, '19.99');
  assert.deepEqual(upd.variants[0].inventoryItem, { tracked: true, sku: 'SKU-1' });
  const inv = mock.calls.find((c) => c.op === 'InventorySet');
  assert.equal(inv.variables.input.name, 'available');
  assert.deepEqual(inv.variables.input.quantities, [{ inventoryItemId: 'gid://shopify/InventoryItem/91', locationId: 'gid://shopify/Location/77', quantity: 12, changeFromQuantity: null }]);
  assert.match(inv.variables.key, /^[0-9a-f-]{36}$/);
  assert.match(inv.query, /@idempotent\(key: \$key\)/);
  await t.close(); await mock.close();
});

test('POST /api/products: validation (no title, multi-variant w/o options, bad price)', async () => {
  const mock = await startMockShopify(() => ({ data: {} }));
  const t = await startApp(mock);
  let r = await t.call('POST', '/api/products', { body: { vendor: 'x' } });
  assert.equal(r.status, 400); assert.equal(r.json.error.details[0].field, 'title');
  r = await t.call('POST', '/api/products', { body: { title: 'a', variants: [{ price: '1' }, { price: '2' }] } });
  assert.equal(r.status, 400);
  r = await t.call('POST', '/api/products', { body: { title: 'a', variants: [{ price: 'abc' }] } });
  assert.equal(r.status, 400);
  r = await t.call('POST', '/api/products', { raw: '{bad json', headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 400);
  r = await t.call('POST', '/api/products', { raw: 'x', headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 415);
  assert.equal(mock.calls.length, 0);
  await t.close(); await mock.close();
});

test('POST /api/products: multi-variant uses productOptions + bulk create with optionValues', async () => {
  const mock = await startMockShopify((op, v) => {
    switch (op) {
      case 'ProductCreate': return { data: { productCreate: { product: { id: 'gid://shopify/Product/9' }, userErrors: [] } } };
      case 'GetProduct': return { data: { product: product(9) } };
      case 'VariantsBulkUpdate': return { data: { productVariantsBulkUpdate: { productVariants: [], userErrors: [] } } };
      case 'VariantsBulkCreate': return { data: { productVariantsBulkCreate: { productVariants: [], userErrors: [] } } };
    }
  });
  const t = await startApp(mock);
  const r = await t.call('POST', '/api/products', { body: { title: 'Tee', options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ optionValues: ['S'], price: '5' }, { optionValues: ['M'], price: '6' }] } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(mock.calls.find((c) => c.op === 'ProductCreate').variables.product.productOptions, [{ name: 'Size', values: [{ name: 'S' }] }]);
  assert.deepEqual(mock.calls.find((c) => c.op === 'VariantsBulkCreate').variables.variants, [{ price: '6', optionValues: [{ optionName: 'Size', name: 'M' }] }]);
  await t.close(); await mock.close();
});

test('POST /api/products: userErrors -> 422 with details; failed follow-up step rolls the product back', async () => {
  let mock = await startMockShopify((op) => {
    if (op === 'ProductCreate') return { data: { productCreate: { product: null, userErrors: [{ field: ['product', 'title'], message: 'Title is invalid', code: 'INVALID' }] } } };
  });
  let t = await startApp(mock);
  let r = await t.call('POST', '/api/products', { body: { title: 'x' } });
  assert.equal(r.status, 422);
  assert.equal(r.json.error.details[0].message, 'Title is invalid');
  await t.close(); await mock.close();

  mock = await startMockShopify((op) => {
    switch (op) {
      case 'ProductCreate': return { data: { productCreate: { product: { id: 'gid://shopify/Product/9' }, userErrors: [] } } };
      case 'GetProduct': return { data: { product: product(9) } };
      case 'VariantsBulkUpdate': return { data: { productVariantsBulkUpdate: { productVariants: [], userErrors: [{ field: ['variants', '0', 'price'], message: 'Price must be >= 0', code: 'X' }] } } };
      case 'ProductDelete': return { data: { productDelete: { deletedProductId: 'gid://shopify/Product/9', userErrors: [] } } };
    }
  });
  t = await startApp(mock);
  r = await t.call('POST', '/api/products', { body: { title: 'x', variants: [{ price: '1' }] } });
  assert.equal(r.status, 422);
  assert.ok(mock.calls.some((c) => c.op === 'ProductDelete'), 'rollback delete issued');
  await t.close(); await mock.close();
});

test('PUT /api/products/:id: product fields, variant price, inventory via variantId + location', async () => {
  const mock = await startMockShopify((op, v) => {
    switch (op) {
      case 'GetProduct': return { data: { product: product(5) } };
      case 'ProductUpdate': return { data: { productUpdate: { product: { id: v.product.id }, userErrors: [] } } };
      case 'VariantsBulkUpdate': return { data: { productVariantsBulkUpdate: { productVariants: [], userErrors: [] } } };
      case 'VariantInventoryItems': return { data: { nodes: [{ id: 'gid://shopify/ProductVariant/51', inventoryItem: { id: 'gid://shopify/InventoryItem/51', tracked: true } }] } };
      case 'InventoryLevels': return { data: { nodes: [{ id: v.ids[0], inventoryLevel: null }] } }; // not stocked at location yet
      case 'InventoryActivate': return { data: { inventoryActivate: { inventoryLevel: { id: 'l' }, userErrors: [] } } };
      case 'InventorySet': return { data: { inventorySetQuantities: { inventoryAdjustmentGroup: { id: 'g', reason: 'correction', changes: [{ name: 'available', delta: 3 }] }, userErrors: [] } } };
    }
  });
  const t = await startApp(mock);
  const r = await t.call('PUT', '/api/products/5', { body: { title: 'New', status: 'ARCHIVED', variants: [{ id: '51', price: 12.5, compareAtPrice: null }], inventory: [{ variantId: '51', locationId: '77', quantity: 8, expectedQuantity: 5 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.updated, ['product', 'variants', 'inventory']);
  assert.deepEqual(mock.calls.find((c) => c.op === 'ProductUpdate').variables.product, { id: 'gid://shopify/Product/5', title: 'New', status: 'ARCHIVED' });
  assert.deepEqual(mock.calls.find((c) => c.op === 'VariantsBulkUpdate').variables.variants, [{ id: 'gid://shopify/ProductVariant/51', price: '12.5', compareAtPrice: null }]);
  assert.ok(mock.calls.some((c) => c.op === 'InventoryActivate'));
  assert.deepEqual(mock.calls.find((c) => c.op === 'InventorySet').variables.input.quantities[0], { inventoryItemId: 'gid://shopify/InventoryItem/51', locationId: 'gid://shopify/Location/77', quantity: 8, changeFromQuantity: 5 });
  await t.close(); await mock.close();
});

test('PUT /api/products/:id: 400 on bad id / unknown field / inventoryQuantity on variant; 404 when product missing', async () => {
  const mock = await startMockShopify((op) => (op === 'GetProduct' ? { data: { product: null } } : { data: {} }));
  const t = await startApp(mock);
  assert.equal((await t.call('PUT', '/api/products/abc', { body: { title: 'x' } })).status, 400);
  assert.equal((await t.call('PUT', '/api/products/5', { body: { foo: 1 } })).status, 400);
  assert.equal((await t.call('PUT', '/api/products/5', { body: { variants: [{ id: '1', inventoryQuantity: 3 }] } })).status, 400);
  assert.equal((await t.call('PUT', '/api/products/5', { body: { inventory: [{ variantId: '1', inventoryItemId: '2', quantity: 1 }] } })).status, 400);
  assert.equal((await t.call('PUT', '/api/products/5', { body: { title: 'x' } })).status, 404);
  await t.close(); await mock.close();
});
