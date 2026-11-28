# Shopify Product Management API (Part 2)

Node.js backend that manages products and inventory on a Shopify development store through the **Admin GraphQL API**, and receives/verifies `products/update` webhooks.

- API version: **2026-04** (pinned; see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md))
- Runtime: **Node >= 22.5** (uses built-in `node:sqlite`). **No npm dependencies.**
- Docs: [API reference](docs/API.md) - [Architecture](docs/ARCHITECTURE.md) - [Postman collection](postman/shopify-product-api.postman_collection.json)

## Required Shopify scopes
| Scope | Used for |
|---|---|
| `read_products` | list/get products, `products/update` webhook |
| `write_products` | `productCreate`, `productUpdate`, variant mutations, `productDelete` (rollback) |
| `read_inventory`, `write_inventory` | inventory levels, `inventorySetQuantities`, `inventoryActivate` |
| `read_locations` | resolve the default location |

## Setup
1. **Dev store + app.** In the Shopify Dev Dashboard create an app, grant the scopes above, install it on your development store.
2. **Configure.** `cp .env.example .env` and fill in `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` (or a static `SHOPIFY_ACCESS_TOKEN`), `INTERNAL_API_KEY` (any long random string), `SHOPIFY_WEBHOOK_SECRET` (the app's client secret). `.env` is git-ignored; only placeholders are in `.env.example`.
3. **Run.** `npm start` (health check: `GET /health`).
4. **Expose for webhooks.** Run a tunnel (e.g. `cloudflared tunnel --url http://localhost:3000` or ngrok), set `PUBLIC_BASE_URL` to the HTTPS URL, then `npm run register-webhook`. (Alternative: declare the subscription in `shopify.app.toml` with `topics = ["products/update"]` and `uri = "<url>/api/webhooks/products-update"`.)

## Testing
**Automated** (no credentials needed, uses a mock Shopify): `npm test` -> 22 tests covering pagination/filter, create/update flows, inventory mutation shape, validation, 401/403/404/422/502/503 mapping, THROTTLED/429/5xx retries, token refresh, HMAC (valid/invalid/tampered/raw-bytes), duplicates, out-of-order events, and log redaction.

**Manual against your store** (import the Postman collection and set `baseUrl` + `apiKey`, or use curl):
```bash
H='x-api-key: <INTERNAL_API_KEY>'
curl -H "$H" 'localhost:3000/api/products?limit=5&status=active'
curl -H "$H" -H 'content-type: application/json' -d '{"title":"Test Board","vendor":"Acme","tags":["test"],"status":"DRAFT","variants":[{"price":"49.00","sku":"TB-1","inventoryQuantity":10}]}' localhost:3000/api/products
curl -X PUT -H "$H" -H 'content-type: application/json' -d '{"status":"ACTIVE","variants":[{"id":"<variantId>","price":"59.00"}],"inventory":[{"variantId":"<variantId>","quantity":25}]}' localhost:3000/api/products/<productId>
```
Webhook: edit a product in Shopify Admin, then `GET /api/webhooks/events`. Locally: `node scripts/send-test-webhook.js` twice -> first `recorded`, second `duplicate`.

## Project layout
```
src/  app.js http.js config.js db.js webhooks.js server.js
      lib/ (validate, errors, logger+redaction, cache, ids)   shopify/ (client, auth, products)   graphql/operations.js
test/  scripts/  docs/  postman/  .env.example
```

## Security notes
- Credentials come from env only; never logged (logger redacts token/secret/key/email/phone/address fields and request bodies are not logged).
- Product routes require `x-api-key` (constant-time compare). Webhook route requires a valid HMAC computed over the raw body.
- Body limit 1 MB, strict validation, unknown update fields rejected.

## Assumptions & limitations
- Single store (one configured domain). Multi-store would add a stores table + per-store tokens (that is Part 3's design).
- `status` values are Shopify's `ACTIVE | DRAFT | ARCHIVED`.
- Express was not used because packages could not be installed in the build environment; see architecture notes for the trade-off. Bonus items done: search (`q`), read caching. Not done: bulk operations, import progress, retry queue.
- **Not yet run against a live store** - please do the manual checks above and screenshot them for the submission.
