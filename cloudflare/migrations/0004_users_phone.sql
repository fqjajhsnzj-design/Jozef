-- JOZEF CARD Migration 0004: Add phone column to users table
-- Run on Cloudflare D1 with:
--   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0004_users_phone.sql

ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);
