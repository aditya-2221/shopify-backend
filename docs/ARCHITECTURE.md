# Architecture & API-version notes

```
client --x-api-key--> http.js router --> validate.js --> shopify/products.js (service) --> shopify/client.js --> Shopify Admin GraphQL
Shopify --HMAC webhook--> /api/webhooks/products-update --> webhooks.js --> SQLite (webhook_events, product_snapshots)
```
| Path | Responsibility |
|---|---|
| `src/app.js`, `src/http.js` | HTTP server, routing, API-key check, error envelope, request logging |
| `src/lib/validate.js` | Request validation (hand-written, returns field-level errors) |
| `src/shopify/client.js` | GraphQL transport: retry, backoff, throttle handling, error mapping |
| `src/shopify/auth.js` | Access token (client-credentials grant with refresh, or static token) |
| `src/shopify/products.js` | Business logic for the product + inventory flows |
| `src/graphql/operations.js` | Every query/mutation sent to Shopify |
| `src/webhooks.js`, `src/db.js` | Webhook verification, dedupe, storage |

## Decisions
- **No framework / no npm dependencies.** Plain Node `http`, `fetch`, `crypto`, `node:sqlite` (Node >= 22.5). Reasons: the build environment could not install packages, so this is the only way the code could be run and tested end to end; it also gives full control of the raw body for HMAC. Trade-off: a 40-line router instead of Express. Porting to Express is mechanical (handlers are `({req, params, query}) -> {status, body}`); use `express.raw({type:'application/json'})` on the webhook route.
- **SQLite** for the webhook log: zero setup, and `UNIQUE(event_id)` gives atomic idempotency. For multiple server instances use Postgres with the same constraint.
- **Webhooks ack fast.** Verification + one insert is cheap, so it is done inline. Heavier follow-up work should be put on a queue after the insert (the stored row is the job).
- **Throttling.** Reads `extensions.cost.throttleStatus`; waits when the bucket is low, retries `THROTTLED` errors and HTTP 429 with `Retry-After`, exponential backoff + jitter for 5xx/network. Product list queries are sized to stay far below the 1000-point single-query cap (50 products x 10 variants).
- **Rate-limit-safe writes.** `inventorySetQuantities` carries a per-call idempotency key that is reused across retries.

## API version: 2026-04 (pinned, `SHOPIFY_API_VERSION`)
Version-specific points, verified against Shopify's changelog:
- `inventorySetQuantities`: from **2026-04** every quantity entry **must** include `changeFromQuantity` (a number = compare-and-swap, `null` = skip), `compareQuantity`/`ignoreCompareQuantity` are removed, and the mutation needs the `@idempotent(key: ...)` directive. Using this code with an older version will fail on the directive; bump the version and the operations together.
- Product creation uses `productCreate(product: ProductCreateInput)`, variants are managed with `productVariantsBulkCreate/Update`, SKU/tracking live under `inventoryItem`.
- Webhook payloads are the REST-shaped JSON (`id` is numeric, not a GID).
- Admin API versions are supported for ~12 months; after upgrading (e.g. to 2026-10), re-run `npm test` and a manual create/update against the dev store.

## Known limitations
- Not tested against a live store in the build environment (no network): GraphQL shapes follow Shopify docs, and the tests run against a mock. Run the manual checks in the README on your dev store before submitting.
- Only the first 10 variants per product are returned in lists (flag `variantsTruncated`).
- Multi-step writes are not transactional (create rolls back; update does not).
- Webhook events are stored, not acted on further. Deleting a product in Shopify is not tracked by this endpoint (that is `products/delete`).
