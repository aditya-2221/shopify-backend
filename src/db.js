'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

/**
 * SQLite (built into Node >= 22.5). The UNIQUE(event_id) constraint is what makes webhook handling idempotent:
 * the insert itself is the duplicate check, so it is atomic even with concurrent deliveries.
 */
function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS webhook_events (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id      TEXT NOT NULL UNIQUE,        -- X-Shopify-Event-Id (stable across redeliveries)
      webhook_id    TEXT,                        -- X-Shopify-Webhook-Id
      topic         TEXT NOT NULL,
      shop_domain   TEXT NOT NULL,
      product_id    TEXT,
      product_updated_at TEXT,
      triggered_at  TEXT,
      received_at   TEXT NOT NULL,
      delivery_count INTEGER NOT NULL DEFAULT 1, -- how many times Shopify sent this same event
      payload       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_product ON webhook_events(product_id);
    -- Latest known state per product. Guarded by updated_at so late / out-of-order events cannot overwrite newer data.
    CREATE TABLE IF NOT EXISTS product_snapshots (
      product_id  TEXT PRIMARY KEY,
      shop_domain TEXT NOT NULL,
      title       TEXT,
      status      TEXT,
      updated_at  TEXT NOT NULL,
      last_event_id TEXT NOT NULL
    );
  `);
  return db;
}
module.exports = { openDb };
