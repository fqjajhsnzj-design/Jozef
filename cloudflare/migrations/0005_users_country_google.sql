-- JOZEF CARD Migration 0005: Add country, dial_code, and google_id columns to users table
-- Note: phone column was added in 0004_users_phone.sql. Run 0004 first if upgrading from an older DB.
-- Run on Cloudflare D1 with:
--   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0005_users_country_google.sql

ALTER TABLE users ADD COLUMN country TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN dial_code TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN google_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
