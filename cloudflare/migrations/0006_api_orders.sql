-- JOZEF CARD Migration 0006: Add order_uuid and dedupe/check indexes to orders table
-- Run on Cloudflare D1 with:
--   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0006_api_orders.sql

ALTER TABLE orders ADD COLUMN order_uuid TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_orders_user_uuid ON orders(user_id, order_uuid);
CREATE INDEX IF NOT EXISTS idx_orders_user_product_created ON orders(user_id, product_id, created_at);
