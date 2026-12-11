-- JOZEF CARD Migration 0016: Isolated per-user direct discount_percent & VIP rate safeguards
-- Run on Cloudflare D1 with:
--   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0016_user_discount_safeguards.sql

ALTER TABLE users ADD COLUMN discount_percent REAL NOT NULL DEFAULT 0.0;

CREATE TABLE IF NOT EXISTS product_vip_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  vip_tier_id INTEGER NOT NULL,
  profit_percent REAL NOT NULL DEFAULT 0.0,
  UNIQUE(product_id, vip_tier_id),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (vip_tier_id) REFERENCES vip_tiers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_product_vip ON product_vip_rates(product_id, vip_tier_id);
CREATE INDEX IF NOT EXISTS idx_product_vip_rates_lookup ON product_vip_rates(vip_tier_id, product_id);
