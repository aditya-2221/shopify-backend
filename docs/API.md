# API reference

Base URL: `http://localhost:3000`. All `/api/products*` and `/api/webhooks/events` routes need header `x-api-key: <INTERNAL_API_KEY>`.
The webhook route is authenticated by Shopify's HMAC signature instead. Errors always look like:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Invalid request", "details": [{ "field": "title", "message": "..." }], "requestId": "..." } }
```

| Status | Meaning |
|---|---|
| 400 | Validation failed (bad body, query, id) |
| 401 | Missing/invalid `x-api-key`, or invalid webhook signature |
| 403 | The Shopify app lacks a scope / access (`SHOPIFY_FORBIDDEN`, `SHOPIFY_ACCESS_DENIED`) |
| 404 | Product / variant / route not found |
| 409 | Store has no active location |
| 415 | Body is not `application/json` |
| 422 | Shopify accepted the call but returned `userErrors` (details are passed through) |
| 502 | Shopify unreachable / 5xx / auth failure after retries |
| 503 | Shopify throttled us and retries were exhausted (`Retry-After` header set) |

## GET /api/products
Query: `limit` (1-50, default 20), `after` (cursor from previous `pageInfo.endCursor`), `status` (`ACTIVE|DRAFT|ARCHIVED`, case-insensitive), `q` (free-text search, bonus).
```
GET /api/products?limit=2&status=active
-> 200 { "products": [ { "id": "gid://shopify/Product/1", "legacyId": "1", "title", "description", "descriptionHtml", "status", "vendor",
         "productType", "tags", "totalInventory", "options": [...], "variants": [ { "id", "title", "sku", "price", "compareAtPrice",
         "inventoryQuantity", "inventoryItemId", "tracked" } ], "variantsTruncated": false } ],
         "pageInfo": { "hasNextPage": true, "endCursor": "eyJ..." } }
```
Next page: repeat with `after=<endCursor>` until `hasNextPage` is false. Up to 10 variants per product are returned (`variantsTruncated` tells you if there are more); `GET /api/products/:id` returns the same shape for one product.
Results are cached for `PRODUCT_CACHE_TTL_SECONDS` (default 30s) and the cache is cleared on every successful write.

## POST /api/products  (201)
```json
{
  "title": "Powder Board", "description": "<p>HTML ok</p>", "vendor": "Acme", "productType": "Snowboard",
  "tags": ["winter", "sale"], "status": "DRAFT",
  "locationId": "gid://shopify/Location/123",          // optional; defaults to SHOPIFY_DEFAULT_LOCATION_ID or first active location
  "variants": [ { "price": "199.00", "sku": "PB-001", "inventoryQuantity": 10 } ]
}
```
Multiple variants need `options` and one `optionValues` entry per option per variant:
```json
{ "title": "Tee", "options": [ { "name": "Size", "values": ["S","M"] } ],
  "variants": [ { "optionValues": ["S"], "price": "20", "inventoryQuantity": 5 }, { "optionValues": ["M"], "price": "20", "inventoryQuantity": 7 } ] }
```
Sequence: `productCreate` -> `productVariantsBulkUpdate` (default variant) -> `productVariantsBulkCreate` (extra variants) -> `inventorySetQuantities`. If a later step fails the product is deleted again so nothing half-built is left behind. Returns the created product.

## PUT /api/products/:id  (200)
`:id` is a numeric id or a full GID. Every field is optional but at least one is required; unknown fields are rejected.
```json
{
  "title": "New title", "description": "<p>..</p>", "vendor": "...", "productType": "...", "tags": ["a"], "status": "ACTIVE",
  "variants":  [ { "id": "456", "price": "149.00", "compareAtPrice": null, "sku": "NEW-SKU" } ],
  "inventory": [ { "variantId": "456", "locationId": "123", "quantity": 25, "expectedQuantity": 20 } ]
}
```
- Variant **prices** go through `productVariantsBulkUpdate`.
- **Inventory is a separate resource**: each entry resolves to an `inventoryItemId` + `locationId` and is applied with `inventorySetQuantities` (name `available`, absolute quantity). Give `variantId` *or* `inventoryItemId`. If the item is not yet stocked at the location it is activated first.
- `expectedQuantity` (optional) turns on compare-and-swap (`changeFromQuantity`): Shopify rejects the write if the current quantity differs (422). Omit it to overwrite.
- `inventoryQuantity` is **not** accepted on a variant here, on purpose.
Response: `{ "updated": ["product","variants","inventory"], "inventoryAdjustment": {...}, "product": {...} }`.
Steps are separate Shopify calls, not one transaction: if step 2 fails, step 1 stays applied (the error tells you which step failed; the call is safe to retry).

## POST /api/webhooks/products-update
Called by Shopify. Required headers: `X-Shopify-Hmac-Sha256`, `X-Shopify-Topic: products/update`, `X-Shopify-Shop-Domain`, `X-Shopify-Event-Id`.
1. HMAC-SHA256 over the **raw** body with `SHOPIFY_WEBHOOK_SECRET`, base64, compared in constant time -> else `401`.
2. Topic and shop must match -> else `400`. Payload must be a JSON object with numeric `id`, string `title`, ISO `updated_at` -> else `400`.
3. Stored once per `X-Shopify-Event-Id` (DB `UNIQUE`). A repeat returns `200 {"status":"duplicate"}` and only increments `delivery_count`.
4. `product_snapshots` is only overwritten when the incoming `updated_at` is newer (protects against out-of-order delivery).
Responds `200 {"status":"recorded","eventId":"..."}`. `GET /api/webhooks/events?limit=50` lists what was recorded (for testing).

## GET /health  (no auth)
`{ "status": "ok", "apiVersion": "2026-04" }`
