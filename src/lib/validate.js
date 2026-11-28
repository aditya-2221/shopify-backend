'use strict';
const { badRequest } = require('./errors');

const STATUSES = ['ACTIVE', 'DRAFT', 'ARCHIVED'];
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const money = (v) => typeof v === 'string' ? /^\d+(\.\d{1,2})?$/.test(v) : typeof v === 'number' && v >= 0 && Number.isFinite(v);
const intQty = (v) => Number.isInteger(v) && v >= 0 && v <= 1_000_000_000;
const str = (v, max) => typeof v === 'string' && v.length <= max;

function collect() {
  const errors = [];
  return { errors, add: (field, message) => errors.push({ field, message }), done() { if (errors.length) throw badRequest('Invalid request', errors); } };
}

function validateListQuery(q) {
  const c = collect();
  let first = 20;
  if (q.limit !== undefined) {
    first = Number(q.limit);
    if (!Number.isInteger(first) || first < 1 || first > 50) c.add('limit', 'must be an integer between 1 and 50');
  }
  let status;
  if (q.status !== undefined) {
    status = String(q.status).toUpperCase();
    if (!STATUSES.includes(status)) c.add('status', `must be one of ${STATUSES.join(', ')}`);
  }
  if (q.after !== undefined && (typeof q.after !== 'string' || !q.after || q.after.length > 500)) c.add('after', 'must be a cursor string returned by a previous page');
  if (q.q !== undefined && (typeof q.q !== 'string' || q.q.length > 100)) c.add('q', 'must be a string up to 100 characters');
  c.done();
  return { first, after: q.after, status, search: q.q };
}

function tagsOk(c, tags) {
  if (!Array.isArray(tags) || tags.length > 250 || tags.some((t) => !str(t, 255) || !t.trim())) c.add('tags', 'must be an array of up to 250 non-empty strings (max 255 chars each)');
}

function validateVariantFields(c, v, path, { requireOptionValues }) {
  if (!isObj(v)) return c.add(path, 'must be an object');
  if (v.price !== undefined && !money(v.price)) c.add(`${path}.price`, 'must be a non-negative amount with up to 2 decimals');
  if (v.compareAtPrice !== undefined && v.compareAtPrice !== null && !money(v.compareAtPrice)) c.add(`${path}.compareAtPrice`, 'must be a non-negative amount or null');
  if (v.sku !== undefined && !str(v.sku, 255)) c.add(`${path}.sku`, 'must be a string up to 255 chars');
  if (v.inventoryQuantity !== undefined && !intQty(v.inventoryQuantity)) c.add(`${path}.inventoryQuantity`, 'must be a non-negative integer');
  if (requireOptionValues && (!Array.isArray(v.optionValues) || !v.optionValues.length || v.optionValues.some((x) => !str(x, 255) || !x))) {
    c.add(`${path}.optionValues`, 'is required for multi-variant products: one value per option, in option order');
  }
}

function validateCreate(body) {
  const c = collect();
  if (!isObj(body)) throw badRequest('Body must be a JSON object');
  if (!str(body.title, 255) || !body.title.trim()) c.add('title', 'is required (1-255 chars)');
  if (body.description !== undefined && !str(body.description, 100_000)) c.add('description', 'must be a string');
  if (body.vendor !== undefined && !str(body.vendor, 255)) c.add('vendor', 'must be a string up to 255 chars');
  if (body.productType !== undefined && !str(body.productType, 255)) c.add('productType', 'must be a string up to 255 chars');
  if (body.tags !== undefined) tagsOk(c, body.tags);
  if (body.status !== undefined && !STATUSES.includes(body.status)) c.add('status', `must be one of ${STATUSES.join(', ')}`);
  if (body.locationId !== undefined && !/^(\d+|gid:\/\/shopify\/Location\/\d+)$/.test(String(body.locationId))) c.add('locationId', 'must be a numeric id or Location GID');

  let options = [];
  if (body.options !== undefined) {
    if (!Array.isArray(body.options) || body.options.length > 3) c.add('options', 'must be an array of up to 3 options');
    else body.options.forEach((o, i) => {
      if (!isObj(o) || !str(o.name, 255) || !o.name || !Array.isArray(o.values) || !o.values.length || o.values.length > 100 || o.values.some((x) => !str(x, 255) || !x)) {
        c.add(`options[${i}]`, 'must be { name, values: [string, ...] }');
      }
    });
    options = body.options;
  }
  if (body.variants !== undefined) {
    if (!Array.isArray(body.variants) || !body.variants.length || body.variants.length > 100) c.add('variants', 'must be an array of 1-100 variants');
    else {
      const multi = body.variants.length > 1;
      if (multi && !options.length) c.add('options', 'are required when creating more than one variant');
      body.variants.forEach((v, i) => {
        validateVariantFields(c, v, `variants[${i}]`, { requireOptionValues: multi || options.length > 0 });
        if (isObj(v) && Array.isArray(v.optionValues) && v.optionValues.length !== options.length) c.add(`variants[${i}].optionValues`, `must have ${options.length} value(s), one per option`);
      });
    }
  }
  c.done();
  return body;
}

function validateUpdate(body) {
  const c = collect();
  if (!isObj(body)) throw badRequest('Body must be a JSON object');
  const allowed = ['title', 'description', 'vendor', 'productType', 'tags', 'status', 'variants', 'inventory'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) c.add(k, `is not an updatable field (allowed: ${allowed.join(', ')})`);
  if (body.title !== undefined && (!str(body.title, 255) || !body.title.trim())) c.add('title', 'must be 1-255 chars');
  if (body.description !== undefined && !str(body.description, 100_000)) c.add('description', 'must be a string');
  if (body.vendor !== undefined && !str(body.vendor, 255)) c.add('vendor', 'must be a string up to 255 chars');
  if (body.productType !== undefined && !str(body.productType, 255)) c.add('productType', 'must be a string up to 255 chars');
  if (body.tags !== undefined) tagsOk(c, body.tags);
  if (body.status !== undefined && !STATUSES.includes(body.status)) c.add('status', `must be one of ${STATUSES.join(', ')}`);
  if (body.variants !== undefined) {
    if (!Array.isArray(body.variants) || !body.variants.length || body.variants.length > 100) c.add('variants', 'must be an array of 1-100 variants');
    else body.variants.forEach((v, i) => {
      validateVariantFields(c, v, `variants[${i}]`, { requireOptionValues: false });
      if (isObj(v)) {
        if (!/^(\d+|gid:\/\/shopify\/ProductVariant\/\d+)$/.test(String(v.id ?? ''))) c.add(`variants[${i}].id`, 'is required (variant id or GID)');
        if (v.inventoryQuantity !== undefined) c.add(`variants[${i}].inventoryQuantity`, 'cannot be set here; use the top-level "inventory" array (needs a location)');
      }
    });
  }
  if (body.inventory !== undefined) {
    if (!Array.isArray(body.inventory) || !body.inventory.length || body.inventory.length > 100) c.add('inventory', 'must be an array of 1-100 entries');
    else body.inventory.forEach((e, i) => {
      if (!isObj(e)) return c.add(`inventory[${i}]`, 'must be an object');
      const hasV = e.variantId !== undefined, hasI = e.inventoryItemId !== undefined;
      if (hasV === hasI) c.add(`inventory[${i}]`, 'provide exactly one of variantId or inventoryItemId');
      if (hasV && !/^(\d+|gid:\/\/shopify\/ProductVariant\/\d+)$/.test(String(e.variantId))) c.add(`inventory[${i}].variantId`, 'must be a numeric id or ProductVariant GID');
      if (hasI && !/^(\d+|gid:\/\/shopify\/InventoryItem\/\d+)$/.test(String(e.inventoryItemId))) c.add(`inventory[${i}].inventoryItemId`, 'must be a numeric id or InventoryItem GID');
      if (e.locationId !== undefined && !/^(\d+|gid:\/\/shopify\/Location\/\d+)$/.test(String(e.locationId))) c.add(`inventory[${i}].locationId`, 'must be a numeric id or Location GID');
      if (!intQty(e.quantity)) c.add(`inventory[${i}].quantity`, 'is required: the absolute available quantity (non-negative integer)');
      if (e.expectedQuantity !== undefined && e.expectedQuantity !== null && !intQty(e.expectedQuantity)) c.add(`inventory[${i}].expectedQuantity`, 'must be a non-negative integer or null');
    });
  }
  if (!Object.keys(body).length) c.add('body', 'must contain at least one field to update');
  c.done();
  return body;
}

module.exports = { validateListQuery, validateCreate, validateUpdate, STATUSES };
