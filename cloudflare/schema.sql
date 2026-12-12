-- JOZEF CARD — Cloudflare D1 / SQLite Schema

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  dial_code TEXT NOT NULL DEFAULT '',
  google_id TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
  is_owner INTEGER NOT NULL DEFAULT 0,
  admin_permissions_json TEXT NOT NULL DEFAULT '[]',
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT NOT NULL DEFAULT '',
  pin_enabled INTEGER NOT NULL DEFAULT 0,
  pin_hash TEXT NOT NULL DEFAULT '',
  balance_usd REAL NOT NULL DEFAULT 0.0,
  sandbox_balance_usd REAL NOT NULL DEFAULT 0.0,
  debit_balance_usd REAL NOT NULL DEFAULT 0.0,
  debit_enabled INTEGER NOT NULL DEFAULT 0,
  debit_limit_usd REAL NOT NULL DEFAULT 0.0,
  vip_tier_id INTEGER,
  discount_percent REAL NOT NULL DEFAULT 0.0,
  referral_code TEXT NOT NULL DEFAULT '',
  referred_by_id INTEGER,
  preferred_currency TEXT NOT NULL DEFAULT 'USD',
  telegram_chat_id TEXT NOT NULL DEFAULT '',
  telegram_username TEXT NOT NULL DEFAULT '',
  telegram_link_token TEXT NOT NULL DEFAULT '',
  telegram_notify_enabled INTEGER NOT NULL DEFAULT 1,
  api_enabled INTEGER NOT NULL DEFAULT 0,
  api_token TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS two_factor_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  challenge_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sliders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title_ar TEXT NOT NULL,
  title_en TEXT NOT NULL,
  subtitle_ar TEXT NOT NULL DEFAULT '',
  subtitle_en TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL,
  link_url TEXT NOT NULL DEFAULT '#categories',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  parent_id INTEGER,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  description_ar TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  icon_key TEXT NOT NULL DEFAULT 'grid',
  image_url TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  external_provider_id INTEGER,
  external_category_id TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  description_ar TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  price_usd REAL NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0.0,
  product_type TEXT NOT NULL DEFAULT 'manual',
  provider_name TEXT NOT NULL DEFAULT 'تنفيذ يدوي',
  provider_id INTEGER,
  provider_product_code TEXT NOT NULL DEFAULT '',
  provider_product_type TEXT NOT NULL DEFAULT '',
  qty_values_json TEXT NOT NULL DEFAULT '',
  parent_external_id TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  min_qty INTEGER NOT NULL DEFAULT 1,
  max_qty INTEGER NOT NULL DEFAULT 100,
  unit_label_ar TEXT NOT NULL DEFAULT 'وحدة',
  unit_label_en TEXT NOT NULL DEFAULT 'Unit',
  required_fields_json TEXT NOT NULL DEFAULT '[]',
  delivery_time_ar TEXT NOT NULL DEFAULT 'فوري - خلال دقائق',
  delivery_time_en TEXT NOT NULL DEFAULT 'Instant - Within minutes',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_visible INTEGER NOT NULL DEFAULT 1,
  is_available INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE,
  order_uuid TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  product_name_ar TEXT NOT NULL,
  product_name_en TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price_usd REAL NOT NULL,
  cost_price_usd REAL NOT NULL DEFAULT 0.0,
  total_price_usd REAL NOT NULL,
  customer_inputs_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'completed', 'rejected')),
  order_source TEXT NOT NULL DEFAULT 'web',
  vip_tier_id INTEGER,
  provider_id INTEGER,
  admin_note TEXT NOT NULL DEFAULT '',
  response_time_sec INTEGER NOT NULL DEFAULT 0,
  redeemed_code TEXT NOT NULL DEFAULT '',
  bonus_text TEXT NOT NULL DEFAULT '',
  api_order_id TEXT NOT NULL DEFAULT '',
  provider_status TEXT NOT NULL DEFAULT '',
  provider_normalized_status TEXT NOT NULL DEFAULT '',
  provider_error_code TEXT NOT NULL DEFAULT '',
  provider_last_error TEXT NOT NULL DEFAULT '',
  replay_api TEXT NOT NULL DEFAULT '',
  provider_extracted_reply TEXT NOT NULL DEFAULT '',
  provider_raw_response TEXT NOT NULL DEFAULT '',
  provider_last_checked_at TEXT NOT NULL DEFAULT '',
  provider_resend_count INTEGER NOT NULL DEFAULT 0,
  last_resent_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_orders_user_product_created ON orders(user_id, product_id, created_at);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('deposit', 'purchase', 'refund', 'admin_adjust')),
  amount_usd REAL NOT NULL,
  payment_method TEXT NOT NULL DEFAULT '',
  reference_code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('pending', 'approved', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  deposit_id INTEGER,
  proof_url TEXT NOT NULL DEFAULT '',
  custom_fields_json TEXT NOT NULL DEFAULT '{}',
  discount_applied_usd REAL NOT NULL DEFAULT 0.0,
  fee_percent REAL NOT NULL DEFAULT 0.0,
  fee_amount_usd REAL NOT NULL DEFAULT 0.0,
  gross_amount_usd REAL NOT NULL DEFAULT 0.0,
  deposit_currency TEXT NOT NULL DEFAULT 'USD',
  local_amount REAL NOT NULL DEFAULT 0.0,
  exchange_rate_used REAL NOT NULL DEFAULT 1.0,
  sam_invoice_id TEXT NOT NULL DEFAULT '',
  sam_pay_url TEXT NOT NULL DEFAULT '',
  sam_tx_id TEXT NOT NULL DEFAULT '',
  sam_status TEXT NOT NULL DEFAULT '',
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS stock_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  code_value TEXT NOT NULL,
  is_used INTEGER NOT NULL DEFAULT 0,
  used_order_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  order_code TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'rejected')),
  admin_reply TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS payment_methods (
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
  fee_percent REAL NOT NULL DEFAULT 0.0,
  required_fields_json TEXT NOT NULL DEFAULT '[]',
  allowed_currencies_json TEXT NOT NULL DEFAULT '[]',
  allowed_vip_ids_json TEXT NOT NULL DEFAULT '[]',
  requires_proof INTEGER NOT NULL DEFAULT 0,
  deposit_type TEXT NOT NULL DEFAULT 'manual',
  currency_code TEXT NOT NULL DEFAULT 'USD',
  sam_api_token TEXT NOT NULL DEFAULT '',
  sam_wallet_id TEXT NOT NULL DEFAULT '',
  sam_provider TEXT NOT NULL DEFAULT '',
  sam_verify_mode TEXT NOT NULL DEFAULT 'both',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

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
  fee_percent REAL NOT NULL DEFAULT 0.0,
  required_fields_json TEXT NOT NULL DEFAULT '[]',
  allowed_currencies_json TEXT NOT NULL DEFAULT '[]',
  allowed_vip_ids_json TEXT NOT NULL DEFAULT '[]',
  requires_proof INTEGER NOT NULL DEFAULT 0,
  deposit_type TEXT NOT NULL DEFAULT 'manual',
  currency_code TEXT NOT NULL DEFAULT 'USD',
  sam_api_token TEXT NOT NULL DEFAULT '',
  sam_wallet_id TEXT NOT NULL DEFAULT '',
  sam_provider TEXT NOT NULL DEFAULT '',
  sam_verify_mode TEXT NOT NULL DEFAULT 'both',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  deposit_method_id INTEGER,
  payment_method TEXT NOT NULL DEFAULT '',
  amount_usd REAL NOT NULL,
  deposit_currency TEXT NOT NULL DEFAULT 'USD',
  local_amount REAL NOT NULL DEFAULT 0.0,
  exchange_rate_used REAL NOT NULL DEFAULT 1.0,
  sam_invoice_id TEXT NOT NULL DEFAULT '',
  sam_pay_url TEXT NOT NULL DEFAULT '',
  sam_tx_id TEXT NOT NULL DEFAULT '',
  sam_status TEXT NOT NULL DEFAULT '',
  reference_code TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  proof_url TEXT NOT NULL DEFAULT '',
  custom_fields_json TEXT NOT NULL DEFAULT '{}',
  discount_applied_usd REAL NOT NULL DEFAULT 0.0,
  fee_percent REAL NOT NULL DEFAULT 0.0,
  fee_amount_usd REAL NOT NULL DEFAULT 0.0,
  gross_amount_usd REAL NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
  is_test INTEGER NOT NULL DEFAULT 0,
  reviewed_by INTEGER,
  reviewed_at TEXT,
  wallet_tx_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (deposit_method_id) REFERENCES deposit_methods(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS store_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_code TEXT NOT NULL UNIQUE,
  amount_usd REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  is_used INTEGER NOT NULL DEFAULT 0,
  used_by_user_id INTEGER,
  used_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS vip_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  required_spend_usd REAL NOT NULL DEFAULT 0.0,
  profit_percent REAL NOT NULL DEFAULT 0.0,
  badge_url TEXT NOT NULL DEFAULT '',
  is_hidden INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_vip_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  vip_tier_id INTEGER NOT NULL,
  profit_percent REAL NOT NULL DEFAULT 0.0,
  UNIQUE(product_id, vip_tier_id),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (vip_tier_id) REFERENCES vip_tiers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS currencies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  rate_per_usd REAL NOT NULL DEFAULT 1.0,
  symbol TEXT NOT NULL DEFAULT '$',
  decimals INTEGER NOT NULL DEFAULT 2,
  is_hidden INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  call_sign TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_user_id INTEGER NOT NULL,
  referred_user_id INTEGER NOT NULL UNIQUE,
  commission_usd REAL NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (referrer_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (referred_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  api_url TEXT NOT NULL,
  api_token TEXT NOT NULL DEFAULT '',
  provider_type TEXT NOT NULL DEFAULT 'meqdad',
  auth_type TEXT NOT NULL DEFAULT 'api_token',
  auth_config_json TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  last_profile_json TEXT NOT NULL DEFAULT '',
  last_profile_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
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

CREATE TABLE IF NOT EXISTS media_assets (
  file_key TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS verified_deposit_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_ref TEXT NOT NULL,
  sam_tx_id TEXT NOT NULL DEFAULT '',
  deposit_method_id INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL,
  deposit_id INTEGER,
  original_amount REAL NOT NULL DEFAULT 0.0,
  currency TEXT NOT NULL DEFAULT 'USD',
  fee_percent REAL NOT NULL DEFAULT 0.0,
  fee_amount_usd REAL NOT NULL DEFAULT 0.0,
  net_amount_usd REAL NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'verified',
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(transaction_ref, deposit_method_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_2fa_challenge ON two_factor_challenges(challenge_hash);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_user ON wallet_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_stock_product ON stock_codes(product_id, is_used);
CREATE INDEX IF NOT EXISTS idx_disputes_status ON disputes(status);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_product_vip ON product_vip_rates(product_id, vip_tier_id);
CREATE INDEX IF NOT EXISTS idx_social_sort ON social_links(sort_order);
CREATE INDEX IF NOT EXISTS idx_ticker_sort ON news_ticker(sort_order);
CREATE INDEX IF NOT EXISTS idx_deposits_user ON deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_deposits_status ON deposits(status);
CREATE INDEX IF NOT EXISTS idx_deposits_sam_invoice ON deposits(sam_invoice_id);
CREATE INDEX IF NOT EXISTS idx_deposits_sam_tx ON deposits(sam_tx_id);
CREATE INDEX IF NOT EXISTS idx_deposit_methods_sort ON deposit_methods(sort_order, id);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);
CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
CREATE INDEX IF NOT EXISTS idx_orders_user_uuid ON orders(user_id, order_uuid);
CREATE UNIQUE INDEX IF NOT EXISTS idx_verified_tx_sam_tx_unique ON verified_deposit_transactions(sam_tx_id) WHERE sam_tx_id != '';
CREATE INDEX IF NOT EXISTS idx_verified_tx_ref_lookup ON verified_deposit_transactions(transaction_ref);

CREATE TABLE IF NOT EXISTS provider_pull_checkpoints (
  provider_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'running',
  mode TEXT NOT NULL DEFAULT 'tree',
  parent_category_id INTEGER,
  profit_percent REAL NOT NULL DEFAULT 0.0,
  queue_json TEXT NOT NULL DEFAULT '[]',
  visited_ids_json TEXT NOT NULL DEFAULT '[]',
  flat_offset INTEGER NOT NULL DEFAULT 0,
  flat_total INTEGER NOT NULL DEFAULT 0,
  stats_json TEXT NOT NULL DEFAULT '{}',
  last_error TEXT NOT NULL DEFAULT '',
  retry_after_sec INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wallet_tx_is_test ON wallet_transactions(is_test, id DESC);
CREATE INDEX IF NOT EXISTS idx_verified_tx_is_test ON verified_deposit_transactions(is_test);

CREATE TABLE IF NOT EXISTS auto_deposit_test_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  triggered_by_user_id INTEGER,
  method_id INTEGER,
  method_name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'shamcash',
  mode TEXT NOT NULL DEFAULT 'suite',
  overall_status TEXT NOT NULL DEFAULT 'passed',
  passed_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  report_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_auto_deposit_test_runs_created ON auto_deposit_test_runs(created_at DESC);

CREATE TABLE IF NOT EXISTS smart_alert_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  target_channel TEXT NOT NULL DEFAULT 'telegram_admin',
  provider_id INTEGER,
  order_id INTEGER,
  user_id INTEGER,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  error_text TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_smart_alerts_dedupe_time ON smart_alert_logs(dedupe_key, created_at);
CREATE INDEX IF NOT EXISTS idx_smart_alerts_created ON smart_alert_logs(created_at DESC);


