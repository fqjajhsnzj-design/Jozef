-- Antwan-card Migration 0011: Zein Store API Integration + Deposits & Balance Recharge System

-- 1. Providers: distinguish Zein Store Client API v1 / generic adapters
ALTER TABLE providers ADD COLUMN provider_type TEXT NOT NULL DEFAULT 'zein_store';

-- 2. Products: Zein Store fields (product_type, discrete/range qty_values, parent category/product ref)
ALTER TABLE products ADD COLUMN provider_product_type TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN qty_values_json TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN parent_external_id TEXT NOT NULL DEFAULT '';

-- 3. Orders: store Zein Store / provider error code (e.g. 100..500)
ALTER TABLE orders ADD COLUMN provider_error_code TEXT NOT NULL DEFAULT '';

-- 4. Payment Methods: image, instructions/descriptions, and max amount
ALTER TABLE payment_methods ADD COLUMN image_url TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_methods ADD COLUMN description_ar TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_methods ADD COLUMN description_en TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_methods ADD COLUMN max_amount_usd REAL NOT NULL DEFAULT 50000.0;

-- 5. Wallet Transactions: rejection reason & deposit link
ALTER TABLE wallet_transactions ADD COLUMN rejection_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE wallet_transactions ADD COLUMN deposit_id INTEGER;

-- 6. Dedicated Deposit Methods table (kept synchronized with payment_methods)
CREATE TABLE IF NOT EXISTS deposit_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  description_ar TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  min_amount_usd REAL NOT NULL DEFAULT 1.0,
  max_amount_usd REAL NOT NULL DEFAULT 50000.0,
  group_addresses INTEGER NOT NULL DEFAULT 0,
  group_title TEXT NOT NULL DEFAULT '',
  addresses_json TEXT NOT NULL DEFAULT '[]',
  discount_enabled INTEGER NOT NULL DEFAULT 0,
  discount_percent REAL NOT NULL DEFAULT 0.0,
  required_fields_json TEXT NOT NULL DEFAULT '[]',
  allowed_currencies_json TEXT NOT NULL DEFAULT '[]',
  allowed_vip_ids_json TEXT NOT NULL DEFAULT '[]',
  requires_proof INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7. Dedicated Deposits requests table (kept synchronized with wallet_transactions)
CREATE TABLE IF NOT EXISTS deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  deposit_method_id INTEGER,
  payment_method TEXT NOT NULL DEFAULT '',
  amount_usd REAL NOT NULL,
  reference_code TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  proof_url TEXT NOT NULL DEFAULT '',
  custom_fields_json TEXT NOT NULL DEFAULT '{}',
  discount_applied_usd REAL NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
  reviewed_by INTEGER,
  reviewed_at TEXT,
  wallet_tx_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (deposit_method_id) REFERENCES deposit_methods(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_deposits_user ON deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_deposits_status ON deposits(status);
CREATE INDEX IF NOT EXISTS idx_deposit_methods_sort ON deposit_methods(sort_order, id);

-- 8. Backfill deposit_methods from existing payment_methods
INSERT OR IGNORE INTO deposit_methods (
  id, name_ar, name_en, image_url, description_ar, description_en,
  min_amount_usd, max_amount_usd, group_addresses, group_title, addresses_json,
  discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
  allowed_vip_ids_json, requires_proof, sort_order, is_active, created_at
)
SELECT
  id, name_ar, name_en, COALESCE(image_url, ''), COALESCE(description_ar, ''), COALESCE(description_en, ''),
  min_amount_usd, COALESCE(max_amount_usd, 50000.0), group_addresses, group_title, addresses_json,
  discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
  allowed_vip_ids_json, requires_proof, sort_order, is_active, created_at
FROM payment_methods;

-- 9. Backfill deposits from existing deposit wallet transactions
INSERT OR IGNORE INTO deposits (
  id, user_id, payment_method, amount_usd, reference_code, note,
  rejection_reason, proof_url, custom_fields_json, discount_applied_usd,
  status, wallet_tx_id, created_at
)
SELECT
  id, user_id, payment_method, amount_usd, reference_code, note,
  COALESCE(rejection_reason, ''), COALESCE(proof_url, ''), COALESCE(custom_fields_json, '{}'),
  COALESCE(discount_applied_usd, 0.0), status, id, created_at
FROM wallet_transactions
WHERE type = 'deposit';
