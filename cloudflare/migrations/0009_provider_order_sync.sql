-- JOZEF CARD Migration 0009: Provider Order Status Sync Columns & Dummy Provider Cleanup
-- Run on Cloudflare D1 with:
--   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0009_provider_order_sync.sql

ALTER TABLE orders ADD COLUMN provider_status TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN replay_api TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN provider_last_checked_at TEXT NOT NULL DEFAULT '';

UPDATE products
SET provider_id = NULL
WHERE provider_id IN (
  SELECT id FROM providers
  WHERE api_url LIKE '%example-provider.invalid%'
     OR name = 'ExtraGlobal Fulfillment API'
);

DELETE FROM providers
WHERE api_url LIKE '%example-provider.invalid%'
   OR name = 'ExtraGlobal Fulfillment API';
