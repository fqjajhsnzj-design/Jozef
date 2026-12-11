-- Migration 0025: Provider hierarchy binding columns and sort indexes on categories & products

ALTER TABLE categories ADD COLUMN external_provider_id INTEGER;
ALTER TABLE categories ADD COLUMN external_category_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_categories_ext_lookup ON categories(external_provider_id, external_category_id);
CREATE INDEX IF NOT EXISTS idx_products_provider_code ON products(provider_id, provider_product_code);
