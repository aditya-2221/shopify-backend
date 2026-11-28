'use strict';
const { badRequest } = require('./errors');

/** Accepts `123` or `gid://shopify/<Type>/123` and returns the GID. */
function toGid(type, value, field = 'id') {
  const v = String(value ?? '').trim();
  if (/^\d+$/.test(v)) return `gid://shopify/${type}/${v}`;
  const m = v.match(/^gid:\/\/shopify\/([A-Za-z]+)\/\d+$/);
  if (m && m[1] === type) return v;
  throw badRequest(`${field} must be a numeric id or a gid://shopify/${type}/<id> string`);
}
module.exports = { toGid };
