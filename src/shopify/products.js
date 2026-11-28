'use strict';
const Q = require('../graphql/operations');
const { ShopifyError, HttpError } = require('../lib/errors');
const { toGid } = require('../lib/ids');

const toNum = (gid) => String(gid).split('/').pop();

/** Mutations return 200 with userErrors for bad input; surface those as 422. */
function assertNoUserErrors(payload, op) {
  const errs = payload?.userErrors;
  if (errs?.length) throw new HttpError(422, 'SHOPIFY_USER_ERROR', `Shopify rejected ${op}`, errs.map((e) => ({ field: e.field?.join('.') ?? null, message: e.message, code: e.code })));
}

function shapeProduct(p) {
  if (!p) return null;
  return {
    id: p.id, legacyId: toNum(p.id), title: p.title, handle: p.handle, description: p.description, descriptionHtml: p.descriptionHtml,
    status: p.status, vendor: p.vendor, productType: p.productType, tags: p.tags, totalInventory: p.totalInventory,
    createdAt: p.createdAt, updatedAt: p.updatedAt,
    options: p.options?.map((o) => ({ name: o.name, values: o.optionValues.map((v) => v.name) })),
    variants: p.variants.nodes.map((v) => ({ id: v.id, title: v.title, sku: v.sku, price: v.price, compareAtPrice: v.compareAtPrice, inventoryQuantity: v.inventoryQuantity, inventoryItemId: v.inventoryItem?.id, tracked: v.inventoryItem?.tracked })),
    variantsTruncated: p.variants.pageInfo.hasNextPage,
  };
}

function createProductService({ shopify, config, cache, logger }) {
  let locationCache = null;

  async function resolveLocation(explicit) {
    if (explicit) return toGid('Location', explicit, 'locationId');
    if (config.shop.defaultLocationId) return toGid('Location', config.shop.defaultLocationId, 'SHOPIFY_DEFAULT_LOCATION_ID');
    if (locationCache) return locationCache;
    const data = await shopify.query(Q.LOCATIONS);
    const loc = data.locations.nodes.find((l) => l.isActive);
    if (!loc) throw new HttpError(409, 'NO_LOCATION', 'The store has no active location; pass locationId explicitly');
    return (locationCache = loc.id);
  }

  async function list({ first, after, status, search }) {
    const parts = [];
    if (status) parts.push(`status:${status}`);
    if (search) parts.push(`"${search.replace(/["\\]/g, '')}"`);
    const query = parts.join(' AND ') || null;
    const key = `list:${first}:${after || ''}:${query || ''}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const data = await shopify.query(Q.LIST_PRODUCTS, { first, after: after || null, query });
    const result = {
      products: data.products.nodes.map(shapeProduct),
      pageInfo: { hasNextPage: data.products.pageInfo.hasNextPage, endCursor: data.products.pageInfo.endCursor },
    };
    cache.set(key, result);
    return result;
  }

  async function get(id) {
    const data = await shopify.query(Q.GET_PRODUCT, { id });
    if (!data.product) throw new HttpError(404, 'NOT_FOUND', 'Product not found');
    return shapeProduct(data.product);
  }

  /** Set absolute available quantities. Needs inventoryItemId + locationId (not a variant field!). */
  async function setInventory(entries, defaultLocationId) {
    // 1. map variantId -> inventoryItemId where needed
    const variantIds = entries.filter((e) => e.variantId).map((e) => toGid('ProductVariant', e.variantId, 'variantId'));
    const itemByVariant = new Map();
    if (variantIds.length) {
      const data = await shopify.query(Q.VARIANT_INVENTORY_ITEMS, { ids: variantIds });
      for (const n of data.nodes) if (n?.inventoryItem) itemByVariant.set(n.id, n.inventoryItem);
    }
    const resolved = [];
    for (const e of entries) {
      const itemId = e.inventoryItemId ? toGid('InventoryItem', e.inventoryItemId, 'inventoryItemId') : itemByVariant.get(toGid('ProductVariant', e.variantId, 'variantId'))?.id;
      if (!itemId) throw new HttpError(404, 'NOT_FOUND', `Variant ${e.variantId} not found`);
      resolved.push({ itemId, locationId: await resolveLocation(e.locationId || defaultLocationId), quantity: e.quantity, expected: e.expectedQuantity });
    }
    // 2. an item must be stocked ("activated") at the location before its quantity can be set
    for (const r of resolved) {
      const lvl = await shopify.query(Q.INVENTORY_LEVELS, { ids: [r.itemId], locationId: r.locationId });
      const level = lvl.nodes[0]?.inventoryLevel;
      if (!level) {
        const act = await shopify.mutate(Q.INVENTORY_ACTIVATE, { inventoryItemId: r.itemId, locationId: r.locationId });
        assertNoUserErrors(act.inventoryActivate, 'inventoryActivate');
      }
    }
    // 3. set. changeFromQuantity is mandatory in 2026-04: a number enables compare-and-swap, null skips it.
    const input = {
      name: 'available', reason: 'correction', referenceDocumentUri: 'app://shopify-product-api/inventory-update',
      quantities: resolved.map((r) => ({ inventoryItemId: r.itemId, locationId: r.locationId, quantity: r.quantity, changeFromQuantity: r.expected ?? null })),
    };
    const out = await shopify.mutate(Q.INVENTORY_SET, { input, key: shopify.newIdempotencyKey() });
    assertNoUserErrors(out.inventorySetQuantities, 'inventorySetQuantities');
    return out.inventorySetQuantities.inventoryAdjustmentGroup;
  }

  const variantInput = (v) => {
    const o = {};
    if (v.price !== undefined) o.price = String(v.price);
    if (v.compareAtPrice !== undefined) o.compareAtPrice = v.compareAtPrice === null ? null : String(v.compareAtPrice);
    // Quantities can only be set on tracked inventory items, so tracking is switched on whenever stock is supplied.
    if (v.sku !== undefined || v.inventoryQuantity !== undefined) {
      o.inventoryItem = { tracked: true };
      if (v.sku !== undefined) o.inventoryItem.sku = v.sku;
    }
    return o;
  };

  async function create(body) {
    const product = { title: body.title };
    if (body.description !== undefined) product.descriptionHtml = body.description;
    for (const k of ['vendor', 'productType', 'tags', 'status']) if (body[k] !== undefined) product[k] = body[k];
    if (body.options) product.productOptions = body.options.map((o) => ({ name: o.name, values: [{ name: o.values[0] }] }));

    const created = await shopify.mutate(Q.PRODUCT_CREATE, { product });
    assertNoUserErrors(created.productCreate, 'productCreate');
    const productId = created.productCreate.product.id;

    try {
      if (body.variants?.length) {
        const current = await get(productId); // default variant id + option names
        const defaultVariant = current.variants[0];
        const [first, ...rest] = body.variants;
        const firstInput = { id: defaultVariant.id, ...variantInput(first) };
        // Options were created with only the first value of each, so register the remaining values through the new variants.
        const upd = await shopify.mutate(Q.VARIANTS_BULK_UPDATE, { productId, variants: [firstInput] });
        assertNoUserErrors(upd.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
        if (rest.length) {
          const optNames = body.options.map((o) => o.name);
          const variants = rest.map((v) => ({ ...variantInput(v), optionValues: v.optionValues.map((name, i) => ({ optionName: optNames[i], name })) }));
          const cr = await shopify.mutate(Q.VARIANTS_BULK_CREATE, { productId, variants });
          assertNoUserErrors(cr.productVariantsBulkCreate, 'productVariantsBulkCreate');
        }
        // inventory is a separate resource: look up inventory item ids, then set quantities at a location
        const after = await get(productId);
        const wanted = [];
        body.variants.forEach((v, i) => {
          if (v.inventoryQuantity !== undefined && after.variants[i]) wanted.push({ inventoryItemId: after.variants[i].inventoryItemId, quantity: v.inventoryQuantity });
        });
        // Variants come back in creation order; the first (default) variant keeps position 0.
        if (wanted.length) await setInventory(wanted, body.locationId);
      }
    } catch (err) {
      // Don't leave a half-built product behind when a follow-up step fails.
      logger.warn('product.create.rollback', { productId, code: err.code });
      try { await shopify.mutate(Q.PRODUCT_DELETE_ON_FAILURE, { input: { id: productId } }); } catch (e) { logger.error('product.create.rollback_failed', { productId }); }
      throw err;
    }
    cache.clear();
    return get(productId);
  }

  async function update(id, body) {
    await get(id); // 404 early instead of a vague userError
    const done = [];
    const fields = {};
    if (body.description !== undefined) fields.descriptionHtml = body.description;
    for (const k of ['title', 'vendor', 'productType', 'tags', 'status']) if (body[k] !== undefined) fields[k] = body[k];
    if (Object.keys(fields).length) {
      const r = await shopify.mutate(Q.PRODUCT_UPDATE, { product: { id, ...fields } });
      assertNoUserErrors(r.productUpdate, 'productUpdate');
      done.push('product');
    }
    if (body.variants) {
      const variants = body.variants.map((v) => ({ id: toGid('ProductVariant', v.id, 'variants.id'), ...variantInput(v) }));
      const r = await shopify.mutate(Q.VARIANTS_BULK_UPDATE, { productId: id, variants });
      assertNoUserErrors(r.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
      done.push('variants');
    }
    let adjustment = null;
    if (body.inventory) {
      adjustment = await setInventory(body.inventory);
      done.push('inventory');
    }
    cache.clear();
    return { updated: done, inventoryAdjustment: adjustment, product: await get(id) };
  }

  return { list, get, create, update };
}
module.exports = { createProductService, shapeProduct };
