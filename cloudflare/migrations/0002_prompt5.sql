-- JOZEF CARD — Prompt 5 D1 Migration (RBAC, 2FA, Social Links, Ordering, Appearance, News Ticker)
-- Execute remotely: npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0002_prompt5.sql

ALTER TABLE users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN admin_permissions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN pin_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN pin_hash TEXT NOT NULL DEFAULT '';

ALTER TABLE products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payment_methods ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS two_factor_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  challenge_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS social_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_key TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  link_url TEXT NOT NULL DEFAULT '',
  icon_key TEXT NOT NULL DEFAULT 'message',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS news_ticker (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text_ar TEXT NOT NULL,
  text_en TEXT NOT NULL DEFAULT '',
  link_url TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_2fa_challenge ON two_factor_challenges(challenge_hash);
CREATE INDEX IF NOT EXISTS idx_social_sort ON social_links(sort_order);
CREATE INDEX IF NOT EXISTS idx_ticker_sort ON news_ticker(sort_order);

UPDATE users SET is_owner = 1 WHERE lower(email) = 'antwanmawad22@gmail.com';
