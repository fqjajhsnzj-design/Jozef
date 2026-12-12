import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generateApiToken, hashPassword } from './crypto.ts';

export const dbFilePath = process.env.DB_PATH
  ? path.resolve(process.cwd(), process.env.DB_PATH)
  : path.resolve(process.cwd(), 'data', 'josef-card.db');

fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });

if (!process.env.DB_PATH && !fs.existsSync(dbFilePath)) {
  for (const legacyFile of ['antwan-card.db', 'extra-store.db']) {
    const legacyDbPath = path.resolve(process.cwd(), 'data', legacyFile);
    if (fs.existsSync(legacyDbPath)) {
      fs.copyFileSync(legacyDbPath, dbFilePath);
      break;
    }
  }
}

export const db = new DatabaseSync(dbFilePath);

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

export const OWNER_EMAIL = 'j96211535@gmail.com';
export const OWNER_USERNAME = 'jozefcard';
export const OWNER_FULL_NAME = 'JOZEF CARD';
const LEGACY_OWNER_EMAILS = ['fakherghanem83@gmail.com', 'antwanmawad22@gmail.com'];
const LEGACY_OWNER_USERNAMES = ['fakherghanem', 'antwanmawad'];
const DEFAULT_OWNER_PASSWORD_HASH =
  'pbkdf2:100000:1b7414a9c8d95fdc5315102b040ea9c0:465e34fe76966ca0a95655306bc0ec8272ae12494b6b9b58080ea46422e75180';

const DEFAULT_SITE_LOGO_URL = '/assets/aistudio/InShot_20261208_174514243_32c53b9d.png';

const JOZEF_LIGHT_THEME_COLORS = {
  primary: '#0284C7',
  accent: '#0EA5E9',
  balance: '#10B981',
  background: '#F8FAFC',
  surface: '#FFFFFF',
  card: '#FFFFFF',
  border: '#BAE6FD',
  outline: '#0EA5E9',
  text: '#0F172A',
  muted_text: '#475569',
  button_bg: '#0EA5E9',
  button_text: '#FFFFFF',
  category_title: '#0F172A',
  product_title: '#0F172A',
  product_price: '#0284C7',
  spinner_arc: '#0EA5E9',
  spinner_gem: '#0284C7',
};

export function initializeDatabase(): void {
  const localSchemaPath = path.resolve(process.cwd(), 'server', 'schema.sql');
  const legacySchemaPath = path.resolve(process.cwd(), 'cloudflare', 'schema.sql');
  const schemaPath = fs.existsSync(localSchemaPath) ? localSchemaPath : legacySchemaPath;
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schemaSql);

  migrateDatabase();
  seedSettings();
  seedVipTiers();
  seedCurrencies();
  seedPaymentMethods();
  seedAdminUser();
  seedSliders();
  seedCategoriesAndProducts();
  seedSampleActivity();
  seedPrompt4Extras();
  seedPrompt5Extras();
  migrateJozefCardRebrand();
  migrateTermsSupportHandle();
  migrateWhiteLightBlackDarkTheme();
  syncGamesHierarchyCatalog();
  syncDepositsMirrorTables();
}

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrateDatabase(): void {
  ensureColumn('users', 'phone', "TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);');
  ensureColumn('users', 'country', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'dial_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'google_id', "TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);');
  ensureColumn('users', 'debit_balance_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('users', 'sandbox_balance_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('users', 'debit_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'debit_limit_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('users', 'vip_tier_id', 'INTEGER');
  ensureColumn('users', 'discount_percent', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('users', 'referral_code', "TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_product_vip_rates_lookup ON product_vip_rates(vip_tier_id, product_id);');
  ensureColumn('users', 'referred_by_id', 'INTEGER');
  ensureColumn('users', 'is_owner', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'admin_permissions_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'totp_secret', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'pin_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'pin_hash', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'telegram_chat_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'telegram_username', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'telegram_link_token', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('users', 'telegram_notify_enabled', 'INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_telegram_chat ON users(telegram_chat_id);');

  ensureColumn('categories', 'external_provider_id', 'INTEGER');
  ensureColumn('categories', 'external_category_id', "TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_categories_ext_lookup ON categories(external_provider_id, external_category_id);');

  ensureColumn('products', 'cost_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('products', 'product_type', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn('products', 'provider_name', "TEXT NOT NULL DEFAULT 'تنفيذ يدوي'");
  ensureColumn('products', 'provider_id', 'INTEGER');
  ensureColumn('products', 'provider_product_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'provider_product_type', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'qty_values_json', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'parent_external_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'image_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('products', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('products', 'is_visible', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('products', 'is_available', 'INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_provider_code ON products(provider_id, provider_product_code);');

  ensureColumn('payment_methods', 'image_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('payment_methods', 'description_ar', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('payment_methods', 'description_en', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('payment_methods', 'max_amount_usd', 'REAL NOT NULL DEFAULT 50000.0');
  ensureColumn('payment_methods', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('payment_methods', 'deposit_type', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn('payment_methods', 'currency_code', "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn('payment_methods', 'sam_api_token', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('payment_methods', 'sam_wallet_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('payment_methods', 'sam_provider', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('payment_methods', 'sam_verify_mode', "TEXT NOT NULL DEFAULT 'both'");
  ensureColumn('payment_methods', 'fee_percent', 'REAL NOT NULL DEFAULT 0.0');

  ensureColumn('deposit_methods', 'deposit_type', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn('deposit_methods', 'currency_code', "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn('deposit_methods', 'sam_api_token', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposit_methods', 'sam_wallet_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposit_methods', 'sam_provider', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposit_methods', 'sam_verify_mode', "TEXT NOT NULL DEFAULT 'both'");
  ensureColumn('deposit_methods', 'fee_percent', 'REAL NOT NULL DEFAULT 0.0');

  ensureColumn('deposits', 'deposit_currency', "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn('deposits', 'local_amount', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('deposits', 'exchange_rate_used', 'REAL NOT NULL DEFAULT 1.0');
  ensureColumn('deposits', 'fee_percent', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('deposits', 'fee_amount_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('deposits', 'gross_amount_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('deposits', 'sam_invoice_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposits', 'sam_pay_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposits', 'sam_tx_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposits', 'sam_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('deposits', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_deposits_sam_invoice ON deposits(sam_invoice_id);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_deposits_sam_tx ON deposits(sam_tx_id);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_deposits_is_test ON deposits(is_test, id DESC);');
  db.exec(`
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
    CREATE UNIQUE INDEX IF NOT EXISTS idx_verified_tx_sam_tx_unique
      ON verified_deposit_transactions(sam_tx_id) WHERE sam_tx_id != '';
    CREATE INDEX IF NOT EXISTS idx_verified_tx_ref_lookup
      ON verified_deposit_transactions(transaction_ref);
  `);
  ensureColumn('verified_deposit_transactions', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_verified_tx_is_test ON verified_deposit_transactions(is_test);');
  db.exec(`
    INSERT OR IGNORE INTO verified_deposit_transactions (
      transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
      original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status, is_test, created_at
    )
    SELECT
      COALESCE(NULLIF(TRIM(reference_code), ''), NULLIF(TRIM(sam_tx_id), ''), 'dep-' || id),
      COALESCE(TRIM(sam_tx_id), ''),
      COALESCE(deposit_method_id, 0),
      user_id,
      id,
      CASE WHEN local_amount > 0 THEN local_amount ELSE COALESCE(gross_amount_usd, amount_usd, 0) END,
      COALESCE(NULLIF(TRIM(deposit_currency), ''), 'USD'),
      COALESCE(fee_percent, 0),
      COALESCE(fee_amount_usd, 0),
      COALESCE(amount_usd, 0),
      'verified',
      COALESCE(is_test, 0),
      created_at
    FROM deposits
    WHERE status = 'approved'
      AND (COALESCE(TRIM(sam_tx_id), '') != '' OR COALESCE(TRIM(reference_code), '') != '');
  `);

  ensureColumn('sliders', 'image_position', "TEXT NOT NULL DEFAULT 'center'");
  ensureColumn('orders', 'cost_price_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('orders', 'order_source', "TEXT NOT NULL DEFAULT 'web'");
  ensureColumn('orders', 'vip_tier_id', 'INTEGER');
  ensureColumn('orders', 'provider_id', 'INTEGER');
  ensureColumn('orders', 'response_time_sec', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'redeemed_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'bonus_text', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'api_order_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_normalized_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_error_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_last_error', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'replay_api', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_extracted_reply', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_raw_response', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_last_checked_at', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'provider_resend_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'last_resent_at', 'TEXT');
  ensureColumn('orders', 'completed_at', 'TEXT');
  ensureColumn('orders', 'order_uuid', "TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_orders_user_uuid ON orders(user_id, order_uuid);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_orders_user_product_created ON orders(user_id, product_id, created_at);');

  ensureColumn('wallet_transactions', 'rejection_reason', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('wallet_transactions', 'deposit_id', 'INTEGER');
  ensureColumn('wallet_transactions', 'proof_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('wallet_transactions', 'custom_fields_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn('wallet_transactions', 'discount_applied_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('wallet_transactions', 'fee_percent', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('wallet_transactions', 'fee_amount_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('wallet_transactions', 'gross_amount_usd', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('wallet_transactions', 'deposit_currency', "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn('wallet_transactions', 'local_amount', 'REAL NOT NULL DEFAULT 0.0');
  ensureColumn('wallet_transactions', 'exchange_rate_used', 'REAL NOT NULL DEFAULT 1.0');
  ensureColumn('wallet_transactions', 'sam_invoice_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('wallet_transactions', 'sam_pay_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('wallet_transactions', 'sam_tx_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('wallet_transactions', 'sam_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('wallet_transactions', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('notifications', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_wallet_tx_is_test ON wallet_transactions(is_test, id DESC);');
  db.exec(`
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
  `);

  ensureColumn('providers', 'provider_type', "TEXT NOT NULL DEFAULT 'zein_store'");
  ensureColumn('providers', 'auth_type', "TEXT NOT NULL DEFAULT 'api_token'");
  ensureColumn('providers', 'auth_config_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn('providers', 'last_profile_json', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('providers', 'last_profile_at', "TEXT NOT NULL DEFAULT ''");

  db.exec(`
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
  `);

  db.exec(`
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
  `);

  // Clamp any oversized external provider integers so node:sqlite never throws RangeError (> Number.MAX_SAFE_INTEGER)
  db.exec(`
    UPDATE products SET min_qty = 1000000000000 WHERE typeof(min_qty) IN ('integer','real') AND min_qty > 1000000000000;
    UPDATE products SET min_qty = 1 WHERE typeof(min_qty) IN ('integer','real') AND min_qty < 1;
    UPDATE products SET max_qty = 1000000000000 WHERE typeof(max_qty) IN ('integer','real') AND max_qty > 1000000000000;
    UPDATE products SET max_qty = min_qty WHERE typeof(max_qty) IN ('integer','real') AND max_qty < min_qty;
    UPDATE products SET sort_order = 0 WHERE typeof(sort_order) IN ('integer','real') AND (sort_order > 1000000000 OR sort_order < -1000000000);
    UPDATE categories SET sort_order = 0 WHERE typeof(sort_order) IN ('integer','real') AND (sort_order > 1000000000 OR sort_order < -1000000000);
    UPDATE payment_methods SET sort_order = 0 WHERE typeof(sort_order) IN ('integer','real') AND (sort_order > 1000000000 OR sort_order < -1000000000);
    UPDATE deposit_methods SET sort_order = 0 WHERE typeof(sort_order) IN ('integer','real') AND (sort_order > 1000000000 OR sort_order < -1000000000);
  `);

  // Clean up any legacy dummy/demo provider rows so only real added providers appear
  db.exec(
    `UPDATE products
     SET provider_id = NULL
     WHERE provider_id IN (
       SELECT id FROM providers
       WHERE api_url LIKE '%example-provider.invalid%'
          OR name = 'ExtraGlobal Fulfillment API'
     )`
  );
  db.exec(
    `DELETE FROM providers
     WHERE api_url LIKE '%example-provider.invalid%'
        OR name = 'ExtraGlobal Fulfillment API'`
  );

  // Ensure existing seeded products have a realistic base cost for net profit tracking
  db.exec('UPDATE products SET cost_usd = ROUND(price_usd * 0.85, 2) WHERE cost_usd = 0 AND price_usd > 0');
  db.exec("UPDATE users SET referral_code = 'EX' || id || 'REF' WHERE referral_code = ''");
}

function seedSettings(): void {
  const defaults: Record<string, string> = {
    store_name: 'JOZEF CARD',
    maintenance_mode: '0',
    referral_commission_percent: '2',
    exchange_rates: JSON.stringify({
      USD: 1,
      SYP: 13500,
      SAR: 3.75,
      YER: 535,
      AED: 3.67,
      IQD: 1310,
      EGP: 49.5,
      JOD: 0.71,
      TRY: 34.5,
    }),
    telegram_support_url: 'https://t.me/jozefcard_support',
    about_ar:
      'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.\nنوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.\n\nتأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.\n\nنضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.\n\nشكراً لثقتك بـ Jozef card!',
    about_en:
      'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.\nWe provide the best prices, instant delivery, and 24/7 support.\n\nOur store was founded to be your #1 destination for all gaming and app enthusiasts.\n\nWe guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.\n\nThank you for trusting Jozef card!',
    terms_ar:
      '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.\n2. تأكد من صحة بياناتك قبل إتمام الطلب.\n3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.\n4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.\n5. الأسعار قابلة للتغيير حسب العروض.\n6. استخدام المتجر يعني الموافقة على جميع الشروط.\n\nللاستفسار: @jozef_card7 على تيليجرام.',
    terms_en:
      '1. All products are digital and delivered instantly after payment.\n2. Please verify your details before completing your order.\n3. If there is any issue with a product, please contact support within 24 hours.\n4. Refunds are not issued after delivery unless a technical fault is proven.\n5. Prices are subject to change depending on offers.\n6. Using the store means agreeing to all terms.\n\nFor inquiries: @jozef_card7 on Telegram.',
    payment_methods: JSON.stringify([
      {
        id: 'kuraimi',
        name_ar: 'بنك الكريمي الإسلامي',
        name_en: 'Al-Kuraimi Bank',
        account_hint: 'حساب رقم: 3045889120 — باسم JOZEF CARD',
      },
      {
        id: 'usdt_trc20',
        name_ar: 'USDT (TRC20)',
        name_en: 'USDT (TRC20)',
        account_hint: 'TX9kJozefCardDigitalWalletTRC20Address',
      },
      {
        id: 'binance_pay',
        name_ar: 'Binance Pay',
        name_en: 'Binance Pay',
        account_hint: 'Pay ID: 498201554',
      },
      {
        id: 'stc_bank',
        name_ar: 'STC Bank / تحويل محلي',
        name_en: 'STC Bank / Local Transfer',
        account_hint: 'IBAN: SA820000001928374655',
      },
    ]),
    floating_social_enabled: '1',
    default_theme: 'light',
    site_logo_url: DEFAULT_SITE_LOGO_URL,
    home_columns: '4',
    provider_profit_percent: '10',
    theme_colors_json: JSON.stringify(JOZEF_LIGHT_THEME_COLORS),
    card_layout_json: JSON.stringify({
      categories: { cols_desktop: 4, cols_mobile: 3, shape: '16:10' },
      products: { cols_desktop: 4, cols_mobile: 3, shape: '1:1' },
    }),
    order_messages_json: JSON.stringify({
      order_title_success: 'تم تنفيذ طلبك بنجاح ✅',
      order_title_processing: 'طلبك قيد التنفيذ ⏳',
      order_title_failed: 'عذراً، تعذر تنفيذ الطلب ❌',
      default_accept_reply: 'تم تنفيذ الطلب بنجاح وشكراً لتعاملكم مع JOZEF CARD ✅',
      default_reject_reply: 'تعذر تنفيذ الطلب وتم استرجاع المبلغ إلى محفظتك ❌',
    }),
    welcome_config_json: JSON.stringify({
      enabled: false,
      auto_close_sec: 10,
      content_html:
        '<b>أهلاً بكم في JOZEF CARD!</b><br>تسليم فوري لجميع البطاقات الرقمية وشحن الألعاب على مدار الساعة.',
    }),
    google_client_id: '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com',
  };

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  for (const [key, value] of Object.entries(defaults)) {
    insertSetting.run(key, value);
  }

  const googleMigrated = db
    .prepare("SELECT value FROM settings WHERE key = 'google_oauth_client_v4' LIMIT 1")
    .get() as { value: string } | undefined;
  if (googleMigrated?.value !== '1') {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(
      'google_client_id',
      '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com'
    );
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('google_oauth_client_v4', '1');
  }
}

function seedAdminUser(): void {
  const envEmail = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  const useCustomEnvOwner = Boolean(envEmail && !LEGACY_OWNER_EMAILS.includes(envEmail));
  const adminEmail = useCustomEnvOwner ? envEmail : OWNER_EMAIL;
  const envAdminPassword = useCustomEnvOwner ? String(process.env.INITIAL_ADMIN_PASSWORD || '').trim() : '';
  const passwordHash = envAdminPassword
    ? hashPassword(envAdminPassword)
    : DEFAULT_OWNER_PASSWORD_HASH;
  const fullPerms = '["orders","finance","users","catalog","analytics","integrations","settings"]';

  const existing = db
    .prepare('SELECT id, role FROM users WHERE lower(email) = ? OR lower(username) = ?')
    .get(adminEmail, OWNER_USERNAME) as { id: number; role: string } | undefined;

  if (!existing) {
    const apiToken = generateApiToken();
    db.prepare(
      `INSERT INTO users (username, email, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, preferred_currency, api_enabled, api_token, is_active)
       VALUES (?, ?, ?, ?, 'admin', 1, ?, ?, 'USD', 1, ?, 1)`
    ).run(OWNER_USERNAME, adminEmail, OWNER_FULL_NAME, passwordHash, fullPerms, 500.0, apiToken);
  } else {
    db.prepare(
      `UPDATE users SET role = 'admin', is_owner = 1, admin_permissions_json = ?, api_enabled = 1, is_active = 1 WHERE id = ?`
    ).run(fullPerms, existing.id);
  }
}

function seedSliders(): void {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM sliders').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const insertSlider = db.prepare(
    `INSERT INTO sliders (title_ar, title_en, subtitle_ar, subtitle_en, image_url, link_url, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
  );

  insertSlider.run(
    'شحن فوري لجميع الألعاب العالمية',
    'Instant Top-Up for Global Games',
    'شدات ببجي، جواهر فري فاير، ونقاط فالورانت بتسليم تلقائي خلال ثوانٍ',
    'PUBG UC, Free Fire Diamonds, and Valorant Points delivered in seconds',
    '/src/assets/images/slider_gaming_vault_1795202031827.jpg',
    '#category:games',
    1
  );

  insertSlider.run(
    'بطاقات رقمية واشتراكات أصلية',
    'Official Digital Cards & Subscriptions',
    'آيتونز، جوجل بلاي، ستيم، وبلايستيشن بجميع الفئات والعملات',
    'iTunes, Google Play, Steam, and PlayStation gift cards across regions',
    '/src/assets/images/slider_digital_cards_1795202031423.jpg',
    '#category:cards',
    2
  );

  insertSlider.run(
    'اشحن محفظتك بسهولة وأمان',
    'Fast & Secure Wallet Recharge',
    'دعم متعدد للعملات مع تحويل فوري بين الدولار والريال السعودي واليمني',
    'Multi-currency balance display with instant USD, SAR, and YER conversion',
    '#recharge',
    '#recharge',
    3
  );

  // Update third slider to use our third generated image!
  db.prepare('UPDATE sliders SET image_url = ? WHERE sort_order = 3').run(
    '/src/assets/images/slider_instant_recharge_1795202032362.jpg'
  );
}

function seedCategoriesAndProducts(): void {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM categories').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const insertCategory = db.prepare(
    `INSERT INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  );

  const cats = [
    {
      slug: 'games',
      name_ar: 'الألعاب',
      name_en: 'Games',
      description_ar: 'شحن شدات وجواهر ونقاط الألعاب مباشرة بالمعرف',
      description_en: 'Direct game currency & diamond top-ups by Player ID',
      icon_key: 'gamepad',
      image_url: '/src/assets/images/slider_gaming_vault_1795202031827.jpg',
      sort_order: 1,
    },
    {
      slug: 'currencies',
      name_ar: 'الرصيد والعملات',
      name_en: 'Balance & Currencies',
      description_ar: 'شحن المحافظ الإلكترونية والعملات الرقمية الموثوقة',
      description_en: 'E-wallet balance transfers and digital currency top-ups',
      icon_key: 'coins',
      image_url: '/src/assets/images/slider_instant_recharge_1795202032362.jpg',
      sort_order: 2,
    },
    {
      slug: 'chat-apps',
      name_ar: 'تطبيقات الدردشة',
      name_en: 'Chat Apps',
      description_ar: 'نجوم تيليجرام، تيليجرام بريميوم، وديسكورد نايترو',
      description_en: 'Telegram Stars, Telegram Premium, and Discord Nitro',
      icon_key: 'message',
      image_url: '/src/assets/images/category_social_media_1795202032937.jpg',
      sort_order: 3,
    },
    {
      slug: 'internet-providers',
      name_ar: 'مزودات الإنترنت',
      name_en: 'Internet Providers',
      description_ar: 'باقات الإنترنت المنزلي والـ 4G وتعبئة الرصيد',
      description_en: 'ADSL home internet, 4G data bundles, and fiber recharges',
      icon_key: 'wifi',
      image_url: '/src/assets/images/category_social_media_1795202032937.jpg',
      sort_order: 4,
    },
    {
      slug: 'cards',
      name_ar: 'البطاقات',
      name_en: 'Gift Cards',
      description_ar: 'بطاقات الهدايا الرقمية للمتاجر العالمية',
      description_en: 'Digital gift cards for global app and gaming stores',
      icon_key: 'credit-card',
      image_url: '/src/assets/images/slider_digital_cards_1795202031423.jpg',
      sort_order: 5,
    },
    {
      slug: 'social-media',
      name_ar: 'السوشيال ميديا',
      name_en: 'Social Media',
      description_ar: 'خدمات تعزيز الحضور والتفاعل لحسابات التواصل',
      description_en: 'Audience growth and engagement services for social platforms',
      icon_key: 'share',
      image_url: '/src/assets/images/category_social_media_1795202032937.jpg',
      sort_order: 6,
    },
    {
      slug: 'verification',
      name_ar: 'التوثيق',
      name_en: 'Verification',
      description_ar: 'تفعيل الشارات الزرقاء وتوثيق الحسابات الرسمية',
      description_en: 'Verified badge subscriptions and official account verification',
      icon_key: 'badge-check',
      image_url: '/src/assets/images/slider_digital_cards_1795202031423.jpg',
      sort_order: 7,
    },
    {
      slug: 'ready-accounts',
      name_ar: 'حسابات جاهزة',
      name_en: 'Ready Accounts',
      description_ar: 'اشتراكات وحسابات مفعّلة بالكامل بضمان المدة',
      description_en: 'Fully activated premium accounts with full-term warranty',
      icon_key: 'user-check',
      image_url: '/src/assets/images/category_apps_software_1795202031750.jpg',
      sort_order: 8,
    },
    {
      slug: 'pc-software',
      name_ar: 'برامج الكمبيوتر',
      name_en: 'PC Software',
      description_ar: 'تراخيص أنظمة التشغيل والأوفيس وبرامج التصميم والحماية',
      description_en: 'Original OS keys, Office suites, creative tools, and security',
      icon_key: 'laptop',
      image_url: '/src/assets/images/category_apps_software_1795202031750.jpg',
      sort_order: 9,
    },
    {
      slug: 'cloud-dev',
      name_ar: 'خدمات السحابة والاستضافة',
      name_en: 'Cloud & Hosting',
      description_ar: 'نطاقات، خوادم سحابية، وشهادات أمان للمشاريع',
      description_en: 'Domains, cloud VPS instances, and project SSL certificates',
      icon_key: 'server',
      image_url: '/src/assets/images/category_apps_software_1795202031750.jpg',
      sort_order: 10,
    },
  ];

  const catIdBySlug: Record<string, number> = {};
  for (const cat of cats) {
    const res = insertCategory.run(
      cat.slug,
      null,
      cat.name_ar,
      cat.name_en,
      cat.description_ar,
      cat.description_en,
      cat.icon_key,
      cat.image_url,
      cat.sort_order
    );
    catIdBySlug[cat.slug] = Number(res.lastInsertRowid);
  }

  // Subcategories for Games & Cards
  const subGamesPubg = Number(
    insertCategory.run(
      'games-pubg',
      catIdBySlug['games'],
      'ببجي موبايل (PUBG Mobile)',
      'PUBG Mobile',
      'شحن شدات ببجي العالمية بالمعرف فوراً',
      'Global PUBG Mobile UC direct Player ID top-up',
      'gamepad',
      '/src/assets/images/game_pubg_mobile_1795205768123.jpg',
      1
    ).lastInsertRowid
  );
  const subGamesFf = Number(
    insertCategory.run(
      'games-freefire',
      catIdBySlug['games'],
      'فري فاير (Free Fire)',
      'Free Fire',
      'جواهر فري فاير بالمعرف الرسمي',
      'Official Free Fire Diamonds by Player ID',
      'gamepad',
      '/src/assets/images/game_free_fire_1795205768607.jpg',
      2
    ).lastInsertRowid
  );

  const insertProduct = db.prepare(
    `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  );

  const playerIdFields = JSON.stringify([
    {
      key: 'player_id',
      label_ar: 'معرف اللاعب (Player ID)',
      label_en: 'Player ID',
      placeholder_ar: 'مثال: 5123456789',
      placeholder_en: 'e.g. 5123456789',
      required: true,
      type: 'text',
    },
    {
      key: 'player_name',
      label_ar: 'اسم الحساب (اختياري للتحقق)',
      label_en: 'In-game Name (Optional)',
      placeholder_ar: 'اسمك داخل اللعبة',
      placeholder_en: 'Character name',
      required: false,
      type: 'text',
    },
  ]);

  const emailFields = JSON.stringify([
    {
      key: 'account_email',
      label_ar: 'البريد الإلكتروني للحساب',
      label_en: 'Account Email',
      placeholder_ar: 'name@example.com',
      placeholder_en: 'name@example.com',
      required: true,
      type: 'email',
    },
  ]);

  const phoneFields = JSON.stringify([
    {
      key: 'phone_or_line',
      label_ar: 'رقم الهاتف أو رقم الخط',
      label_en: 'Phone or Line Number',
      placeholder_ar: 'أدخل الرقم بدقة',
      placeholder_en: 'Enter phone or line number',
      required: true,
      type: 'text',
    },
  ]);

  const usernameOrLinkFields = JSON.stringify([
    {
      key: 'target_handle',
      label_ar: 'اسم المستخدم أو رابط الحساب',
      label_en: 'Username or Profile Link',
      placeholder_ar: '@username أو https://...',
      placeholder_en: '@username or https://...',
      required: true,
      type: 'text',
    },
  ]);

  const deliveryEmailFields = JSON.stringify([
    {
      key: 'delivery_email',
      label_ar: 'البريد الإلكتروني لاستلام الكود / الحساب',
      label_en: 'Delivery Email Address',
      placeholder_ar: 'name@example.com',
      placeholder_en: 'name@example.com',
      required: true,
      type: 'email',
    },
  ]);

  const products: Array<[number, string, string, string, string, number, number, number, string, string, string, string, string]> = [
    // Games -> PUBG
    [subGamesPubg, 'PUBG Mobile — 60 UC', 'PUBG Mobile — 60 UC', 'شحن فوري لـ 60 شدة ببجي موبايل العالمية عبر المعرف', 'Instant global 60 UC top-up via Player ID', 0.99, 1, 20, 'حزمة', 'Pack', playerIdFields, 'فوري (1-2 دقيقة)', 'Instant (1-2 mins)'],
    [subGamesPubg, 'PUBG Mobile — 325 UC', 'PUBG Mobile — 325 UC', 'شحن 325 شدة ببجي موبايل مع بونص إضافي', '325 UC PUBG Mobile direct top-up with bonus', 4.85, 1, 10, 'حزمة', 'Pack', playerIdFields, 'فوري (1-2 دقيقة)', 'Instant (1-2 mins)'],
    [subGamesPubg, 'PUBG Mobile — 660 UC', 'PUBG Mobile — 660 UC', 'حزمة 660 شدة ببجي موبايل لتفعيل الرويال باس', '660 UC pack ideal for Royal Pass activation', 9.65, 1, 10, 'حزمة', 'Pack', playerIdFields, 'فوري (1-2 دقيقة)', 'Instant (1-2 mins)'],
    [subGamesPubg, 'PUBG Mobile — 1800 UC', 'PUBG Mobile — 1800 UC', 'شحن 1800 شدة ببجي موبايل للحسابات العالمية', '1800 UC global PUBG Mobile top-up', 24.5, 1, 5, 'حزمة', 'Pack', playerIdFields, 'فوري (1-3 دقائق)', 'Instant (1-3 mins)'],
    // Games -> Free Fire
    [subGamesFf, 'Free Fire — 100 Diamonds', 'Free Fire — 100 Diamonds', 'شحن 100 جوهرة فري فاير مباشرة عبر ID', '100 Free Fire Diamonds direct Player ID top-up', 1.05, 1, 20, 'حزمة', 'Pack', playerIdFields, 'فوري', 'Instant'],
    [subGamesFf, 'Free Fire — 530 Diamonds', 'Free Fire — 530 Diamonds', 'شحن 530 جوهرة فري فاير للنسخة العالمية', '530 Free Fire Diamonds global server', 4.95, 1, 10, 'حزمة', 'Pack', playerIdFields, 'فوري', 'Instant'],
    [catIdBySlug['games'], 'Valorant — 1000 VP', 'Valorant — 1000 VP', 'بطاقة نقاط فالورانت للمتجر الأوروبي والشرق أوسطي', 'Valorant 1000 VP digital code (EU/MENA)', 10.5, 1, 10, 'بطاقة', 'Card', deliveryEmailFields, 'فوري', 'Instant'],

    // Currencies
    [catIdBySlug['currencies'], 'تحويل رصيد Payeer USD', 'Payeer USD Transfer', 'إرسال رصيد دولار أمريكي مباشرة إلى محفظة Payeer', 'Direct USD transfer to your Payeer wallet', 1.03, 5, 1000, 'دولار', 'USD', JSON.stringify([{ key: 'payeer_id', label_ar: 'رقم محفظة Payeer', label_en: 'Payeer Wallet ID', placeholder_ar: 'P10000000', placeholder_en: 'P10000000', required: true, type: 'text' }]), '5 - 15 دقيقة', '5 - 15 mins'],
    [catIdBySlug['currencies'], 'شحن رصيد USDT TRC20', 'USDT TRC20 Top-Up', 'إرسال عملة USDT على شبكة ترون TRC20 بدون تعقيد', 'Fast USDT transfer via TRON TRC20 network', 1.02, 10, 2000, 'USDT', 'USDT', JSON.stringify([{ key: 'trc20_address', label_ar: 'عنوان محفظة TRC20', label_en: 'TRC20 Wallet Address', placeholder_ar: 'T...', placeholder_en: 'T...', required: true, type: 'text' }]), '5 - 15 دقيقة', '5 - 15 mins'],

    // Chat Apps
    [catIdBySlug['chat-apps'], 'Telegram Premium — 3 أشهر', 'Telegram Premium — 3 Months', 'تفعيل اشتراك تيليجرام بريميوم رسمي هدية على حسابك', 'Official Telegram Premium 3-month gift activation', 12.9, 1, 5, 'اشتراك', 'Subscription', usernameOrLinkFields, 'فوري (2-5 دقائق)', 'Instant (2-5 mins)'],
    [catIdBySlug['chat-apps'], 'Telegram Stars — 500 نجمة', 'Telegram Stars — 500 Stars', 'شحن 500 نجمة تيليجرام لدعم القنوات والبوتات', '500 Telegram Stars direct top-up by username', 9.2, 1, 20, 'حزمة', 'Pack', usernameOrLinkFields, 'فوري', 'Instant'],
    [catIdBySlug['chat-apps'], 'Discord Nitro — شهر واحد', 'Discord Nitro — 1 Month', 'اشتراك ديسكورد نايترو الرسمي كامل المزايا', 'Official Discord Nitro 1-month full subscription', 9.99, 1, 5, 'شهر', 'Month', deliveryEmailFields, 'خلال 10 دقائق', 'Within 10 mins'],

    // Internet Providers
    [catIdBySlug['internet-providers'], 'تسديد إنترنت يمن نت ADSL (فئة 10$)', 'YemenNet ADSL Recharge ($10)', 'تسديد باقة الإنترنت الأرضي ADSL فئة 10 دولار', 'Home ADSL broadband package recharge', 10.4, 1, 10, 'باقة', 'Bundle', phoneFields, 'فوري - 5 دقائق', 'Instant - 5 mins'],
    [catIdBySlug['internet-providers'], 'شحن رصيد عدن نت 4G (فئة 20$)', 'AdenNet 4G Recharge ($20)', 'تعبئة باقة عدن نت 4G السريعة برقم الشريحة', 'High-speed AdenNet 4G data recharge', 20.6, 1, 5, 'باقة', 'Bundle', phoneFields, 'فوري - 5 دقائق', 'Instant - 5 mins'],
    [catIdBySlug['internet-providers'], 'تجديد باقة فايبر دولية / eSIM', 'International Travel eSIM — 10GB', 'شريحة بيانات إلكترونية عالمية 10 جيجابايت صالحة 30 يوماً', 'Global travel data eSIM 10GB valid for 30 days', 14.5, 1, 5, 'شريحة', 'eSIM', deliveryEmailFields, 'فوري', 'Instant'],

    // Gift Cards
    [catIdBySlug['cards'], 'بطاقة Apple iTunes — $10 (US)', 'Apple iTunes Card — $10 (US)', 'بطاقة آيتونز أمريكية أصلية لشحن App Store', 'Official US Apple Gift Card ($10)', 10.25, 1, 10, 'بطاقة', 'Card', deliveryEmailFields, 'فوري', 'Instant'],
    [catIdBySlug['cards'], 'بطاقة Google Play — $10 (US)', 'Google Play Card — $10 (US)', 'بطاقة جوجل بلاي أمريكية لشراء التطبيقات والألعاب', 'Official US Google Play Gift Card ($10)', 10.35, 1, 10, 'بطاقة', 'Card', deliveryEmailFields, 'فوري', 'Instant'],
    [catIdBySlug['cards'], 'بطاقة Steam Wallet — $20', 'Steam Wallet Card — $20', 'كود شحن محفظة ستيم العالمي 20 دولار', 'Global Steam Wallet $20 digital key', 20.4, 1, 5, 'بطاقة', 'Card', deliveryEmailFields, 'فوري', 'Instant'],
    [catIdBySlug['cards'], 'PlayStation Store — $25 (US)', 'PlayStation Store — $25 (US)', 'بطاقة بلايستيشن ستور أمريكية 25 دولار', 'PSN US $25 digital gift card', 25.25, 1, 5, 'بطاقة', 'Card', deliveryEmailFields, 'فوري', 'Instant'],

    // Social Media
    [catIdBySlug['social-media'], 'باقة 1000 متابع إنستغرام حقيقي', 'Instagram — 1,000 Followers Pack', 'زيادة 1000 متابع عالي الجودة مع ضمان عدم النقص 30 يوم', 'High-retention 1,000 Instagram followers with 30-day refill', 3.5, 1, 50, 'ألف', '1K', usernameOrLinkFields, '15 - 60 دقيقة', '15 - 60 mins'],
    [catIdBySlug['social-media'], 'باقة 5000 مشاهدة تيك توك', 'TikTok — 5,000 Video Views', 'مشاهدات سريعة لتعزيز انتشار مقاطع تيك توك', 'Fast TikTok video views delivery', 1.2, 1, 100, 'حزمة', 'Pack', usernameOrLinkFields, '5 - 20 دقيقة', '5 - 20 mins'],

    // Verification
    [catIdBySlug['verification'], 'تفعيل توثيق Meta Verified (استشارة وتفعيل)', 'Meta Verified Assistance Pack', 'خدمة تجهيز وتفعيل باقة توثيق إنستغرام وفيسبوك', 'Setup & activation assistance for Meta Verified', 18.0, 1, 2, 'طلب', 'Service', usernameOrLinkFields, '1 - 24 ساعة', '1 - 24 hours'],
    [catIdBySlug['verification'], 'تفعيل اشتراك X Premium (الشارة الزرقاء)', 'X Premium Blue Activation', 'تفعيل اشتراك منصة X الموثق الشهري', 'Monthly X Premium verified badge activation', 11.5, 1, 3, 'شهر', 'Month', usernameOrLinkFields, '30 دقيقة', '30 mins'],

    // Ready Accounts
    [catIdBySlug['ready-accounts'], 'حساب ChatGPT Plus — شهر كامل (خاص)', 'ChatGPT Plus — 1 Month Private', 'حساب ChatGPT Plus مفعل بالكامل خاص بك مع البريد', 'Dedicated private ChatGPT Plus 1-month account', 21.5, 1, 5, 'حساب', 'Account', deliveryEmailFields, 'فوري - 10 دقائق', 'Instant - 10 mins'],
    [catIdBySlug['ready-accounts'], 'حساب Canva Pro — اشتراك سنوي', 'Canva Pro — 1 Year Subscription', 'تفعيل Canva Pro على بريدك الشخصي لمدة سنة كاملة', 'Official Canva Pro 1-year activation on your email', 8.9, 1, 10, 'اشتراك', 'Subscription', emailFields, '5 - 15 دقيقة', '5 - 15 mins'],
    [catIdBySlug['ready-accounts'], 'حساب Netflix 4K UHD — شهر كامل', 'Netflix 4K UHD — 1 Month Profile', 'ملف خاص بدقة 4K مع ضمان كامل الشهر', 'Private 4K UHD Netflix profile with full warranty', 5.5, 1, 5, 'ملف', 'Profile', deliveryEmailFields, 'فوري', 'Instant'],

    // PC Software
    [catIdBySlug['pc-software'], 'مفتاح Windows 11 Pro الأصلي (Retail)', 'Windows 11 Pro Retail Key', 'مفتاح تفعيل أصلي مدى الحياة لويندوز 11 برو', 'Genuine lifetime Windows 11 Pro retail license key', 7.5, 1, 20, 'مفتاح', 'Key', deliveryEmailFields, 'فوري', 'Instant'],
    [catIdBySlug['pc-software'], 'Microsoft Office 365 Pro Plus', 'Microsoft Office 365 Pro Plus', 'حساب أوفيس 365 أصلي يدعم 5 أجهزة مع 1TB OneDrive', 'Official Office 365 subscription for 5 devices + 1TB cloud', 12.0, 1, 10, 'ترخيص', 'License', deliveryEmailFields, 'فوري - 10 دقائق', 'Instant - 10 mins'],
    [catIdBySlug['pc-software'], 'Adobe Creative Cloud — شهر واحد', 'Adobe Creative Cloud — 1 Month', 'تفعيل جميع برامج أدوبي الرسمية على بريدك', 'All Adobe CC apps activated on your personal email', 19.0, 1, 5, 'شهر', 'Month', emailFields, '15 - 30 دقيقة', '15 - 30 mins'],

    // Cloud & Hosting
    [catIdBySlug['cloud-dev'], 'تسجيل دومين .COM لمدة سنة', '.COM Domain Registration (1 Year)', 'تسجيل نطاق .com رسمي باسمك مع لوحة تحكم DNS كاملة', '1-year .COM domain registration with full DNS panel', 13.5, 1, 5, 'نطاق', 'Domain', JSON.stringify([{ key: 'domain_name', label_ar: 'اسم النطاق المطلوب', label_en: 'Requested Domain Name', placeholder_ar: 'example.com', placeholder_en: 'example.com', required: true, type: 'text' }, { key: 'owner_email', label_ar: 'البريد لإدارة النطاق', label_en: 'Owner Email', placeholder_ar: 'name@example.com', placeholder_en: 'name@example.com', required: true, type: 'email' }]), '15 - 60 دقيقة', '15 - 60 mins'],
  ];

  for (const p of products) {
    insertProduct.run(...p);
  }
}

function seedSampleActivity(): void {
  const ordCnt = (db.prepare('SELECT COUNT(*) as c FROM orders').get() as { c: number }).c;
  const txCnt = (db.prepare('SELECT COUNT(*) as c FROM wallet_transactions').get() as { c: number }).c;
  if (ordCnt > 0 || txCnt > 0) return;

  const admin = db
    .prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1")
    .get() as { id: number } | undefined;
  if (!admin) return;

  const firstProduct = db.prepare('SELECT id, name_ar, name_en, price_usd FROM products ORDER BY id ASC LIMIT 1').get() as
    | { id: number; name_ar: string; name_en: string; price_usd: number }
    | undefined;
  const cardProduct = db.prepare('SELECT id, name_ar, name_en, price_usd FROM products WHERE price_usd > 9 ORDER BY id ASC LIMIT 1').get() as
    | { id: number; name_ar: string; name_en: string; price_usd: number }
    | undefined;

  if (firstProduct) {
    db.prepare(
      `INSERT INTO orders (order_code, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, total_price_usd, customer_inputs_json, status, admin_note, response_time_sec, redeemed_code, bonus_text, api_order_id, completed_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'completed', 'تم التنفيذ بنجاح ✅', 4, 'UC-PUBG-9941-XK82', '+5 UC مجانية', 'API-7841209', datetime('now'))`
    ).run(
      'EX-842190-A1',
      admin.id,
      firstProduct.id,
      firstProduct.name_ar,
      firstProduct.name_en,
      firstProduct.price_usd,
      firstProduct.price_usd,
      JSON.stringify({ playerId: '5194827360', player_name: 'JozefPro' })
    );

    db.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
       VALUES (?, 'purchase', ?, 'wallet', 'EX-842190-A1', 'approved', ?)`
    ).run(admin.id, -firstProduct.price_usd, `${firstProduct.name_ar} × 1`);
  }

  if (cardProduct) {
    db.prepare(
      `INSERT INTO orders (order_code, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, total_price_usd, customer_inputs_json, status, admin_note)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'pending', '')`
    ).run(
      'EX-842195-B4',
      admin.id,
      cardProduct.id,
      cardProduct.name_ar,
      cardProduct.name_en,
      cardProduct.price_usd,
      cardProduct.price_usd,
      JSON.stringify({ delivery_email: OWNER_EMAIL })
    );
  }

  // Seed deposits in all 3 statuses for "دفعاتي"
  const insertTx = db.prepare(
    `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  insertTx.run(admin.id, 'deposit', 500.0, 'بنك الكريمي الإسلامي', 'KRM-902814', 'approved', 'إيداع رصيد معتمد');
  insertTx.run(admin.id, 'deposit', 75.0, 'USDT (TRC20)', 'TRC-448120', 'pending', 'بانتظار مطابقة الشبكة');
  insertTx.run(admin.id, 'deposit', 30.0, 'Binance Pay', 'BNP-110294', 'rejected', 'رقم مرجع غير مطابق');
  insertTx.run(admin.id, 'refund', 4.85, 'system', 'EX-841002-R9', 'approved', 'استرجاع مبلغ طلب ملغي');

  // Seed stock codes for Windows 11 Pro & iTunes card if empty
  const stockCnt = (db.prepare('SELECT COUNT(*) as c FROM stock_codes').get() as { c: number }).c;
  if (stockCnt === 0) {
    const winProd = db
      .prepare("SELECT id FROM products WHERE name_en LIKE '%Windows 11%' LIMIT 1")
      .get() as { id: number } | undefined;
    const itunesProd = db
      .prepare("SELECT id FROM products WHERE name_en LIKE '%iTunes%' LIMIT 1")
      .get() as { id: number } | undefined;

    if (winProd) {
      db.prepare("UPDATE products SET product_type = 'stock', provider_name = 'مخزون محلي' WHERE id = ?").run(winProd.id);
      const insCode = db.prepare('INSERT INTO stock_codes (product_id, code_value, is_used) VALUES (?, ?, ?)');
      insCode.run(winProd.id, 'WIN11-PRO-8841-K92A-7710', 0);
      insCode.run(winProd.id, 'WIN11-PRO-4419-M31P-9021', 0);
      insCode.run(winProd.id, 'WIN11-PRO-1120-Z84Q-5512', 1);
    }
    if (itunesProd) {
      db.prepare("UPDATE products SET product_type = 'stock', provider_name = 'مخزون محلي' WHERE id = ?").run(itunesProd.id);
      const insCode = db.prepare('INSERT INTO stock_codes (product_id, code_value, is_used) VALUES (?, ?, ?)');
      insCode.run(itunesProd.id, 'ITNS-US10-9921-AB84', 0);
      insCode.run(itunesProd.id, 'ITNS-US10-7740-CD19', 0);
    }
  }

  // Seed initial sample dispute if empty
  const dispCnt = (db.prepare('SELECT COUNT(*) as c FROM disputes').get() as { c: number }).c;
  if (dispCnt === 0) {
    const firstOrd = db.prepare('SELECT id, order_code FROM orders ORDER BY id DESC LIMIT 1').get() as
      | { id: number; order_code: string }
      | undefined;
    if (firstOrd) {
      db.prepare(
        `INSERT INTO disputes (order_id, order_code, user_id, reason, status, admin_reply)
         VALUES (?, ?, ?, ?, 'pending', '')`
      ).run(firstOrd.id, firstOrd.order_code, admin.id, 'تأخر وصول الشحن لأكثر من 10 دقائق، يرجى المراجعة.');
    }
  }
}

function seedVipTiers(): void {
  const cnt = (db.prepare('SELECT COUNT(*) as c FROM vip_tiers').get() as { c: number }).c;
  if (cnt === 0) {
    const ins = db.prepare(
      `INSERT INTO vip_tiers (name_ar, name_en, required_spend_usd, profit_percent, badge_url, is_hidden, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    ins.run('العضوية الأساسية', 'Standard', 0, 15, '', 0, 1);
    ins.run('VIP برونزي', 'Bronze VIP', 100, 12, '', 0, 0);
    ins.run('VIP ذهبي', 'Gold VIP', 500, 9, '', 0, 0);
    ins.run('VIP ماسي (خاص)', 'Diamond VIP', 2000, 6, '', 1, 0);
  }
  const defaultTier = db.prepare('SELECT id FROM vip_tiers WHERE is_default = 1 ORDER BY id ASC LIMIT 1').get() as
    | { id: number }
    | undefined;
  if (defaultTier) {
    db.prepare('UPDATE users SET vip_tier_id = ? WHERE vip_tier_id IS NULL').run(defaultTier.id);
  }
}

function seedCurrencies(): void {
  const cnt = (db.prepare('SELECT COUNT(*) as c FROM currencies').get() as { c: number }).c;
  if (cnt > 0) return;

  const ins = db.prepare(
    `INSERT INTO currencies (code, name_ar, name_en, rate_per_usd, symbol, decimals, is_hidden, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const rows: Array<[string, string, string, number, string, number, number, number]> = [
    ['USD', 'دولار أمريكي', 'US Dollar', 1, '$', 2, 0, 1],
    ['SYP', 'ليرة سورية', 'Syrian Pound', 13500, 'ل.س', 0, 0, 2],
    ['SYP_admin', 'ليرة سورية (إداري)', 'SYP Admin', 13500, 'ل.س', 0, 1, 3],
    ['.SYP', 'ليرة سورية فئة ثانية', 'SYP Tier 2', 13650, '.ل.س', 0, 1, 4],
    ['SAR', 'ريال سعودي', 'Saudi Riyal', 3.75, 'ر.س', 2, 0, 5],
    ['.SAR', 'ريال سعودي فئة ثانية', 'SAR Tier 2', 3.78, '.ر.س', 2, 1, 6],
    ['AED', 'درهم إماراتي', 'UAE Dirham', 3.67, 'د.إ', 2, 0, 7],
    ['.AED', 'درهم إماراتي فئة ثانية', 'AED Tier 2', 3.69, '.د.إ', 2, 1, 8],
    ['IQD', 'دينار عراقي', 'Iraqi Dinar', 1310, 'د.ع', 0, 0, 9],
    ['.IQD', 'دينار عراقي فئة ثانية', 'IQD Tier 2', 1320, '.د.ع', 0, 1, 10],
    ['EGP', 'جنيه مصري', 'Egyptian Pound', 49.5, 'ج.م', 2, 0, 11],
    ['JOD', 'دينار أردني', 'Jordanian Dinar', 0.71, 'د.أ', 2, 0, 12],
    ['TRY', 'ليرة تركية', 'Turkish Lira', 34.5, '₺', 2, 0, 13],
    ['YER', 'ريال يمني', 'Yemeni Rial', 535, 'ر.ي', 0, 0, 14],
  ];
  for (const r of rows) ins.run(...r);
}

function seedPaymentMethods(): void {
  const cnt = (db.prepare('SELECT COUNT(*) as c FROM payment_methods').get() as { c: number }).c;
  if (cnt > 0) return;

  const ins = db.prepare(
    `INSERT INTO payment_methods (name_ar, name_en, min_amount_usd, group_addresses, group_title, addresses_json, discount_enabled, discount_percent, required_fields_json, allowed_currencies_json, allowed_vip_ids_json, requires_proof, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  );
  ins.run(
    'بنك الكريمي الإسلامي',
    'Al-Kuraimi Bank',
    5,
    1,
    'حسابات بنك الكريمي المعتمدة',
    JSON.stringify([
      { label: 'رقم الحساب (دولار)', value: '3045889120' },
      { label: 'الاسم المستفيد', value: 'JOZEF CARD Digital' },
    ]),
    0,
    0,
    JSON.stringify([{ key: 'sender_name', label: 'اسم المرسل' }]),
    JSON.stringify(['USD', 'SAR', 'YER']),
    JSON.stringify([]),
    1
  );
  ins.run(
    'USDT (TRC20)',
    'USDT (TRC20)',
    10,
    0,
    '',
    JSON.stringify([{ label: 'عنوان محفظة TRC20', value: 'TX9kJozefCardDigitalWalletTRC20Address' }]),
    1,
    1.5,
    JSON.stringify([{ key: 'tx_hash', label: 'معرف العملية (TxID)' }]),
    JSON.stringify(['USD']),
    JSON.stringify([]),
    0
  );
  ins.run(
    'Binance Pay',
    'Binance Pay',
    5,
    0,
    '',
    JSON.stringify([{ label: 'Binance Pay ID', value: '498201554' }]),
    0,
    0,
    JSON.stringify([{ key: 'binance_uid', label: 'Binance UID' }]),
    JSON.stringify(['USD']),
    JSON.stringify([]),
    0
  );
  ins.run(
    'حوالات محلية (شام كاش / الهرم / الفؤاد)',
    'Local Transfers',
    2,
    1,
    'بيانات مكاتب التحويل',
    JSON.stringify([
      { label: 'شام كاش', value: 'EX-SHAM-8820194' },
      { label: 'الهرم / الفؤاد', value: 'المستلم: أنطوان معوض — دمشق' },
    ]),
    0,
    0,
    JSON.stringify([{ key: 'office_name', label: 'اسم المكتب / المحافظة' }]),
    JSON.stringify(['USD', 'SYP']),
    JSON.stringify([]),
    1
  );
}

function seedPrompt4Extras(): void {
  const cardCnt = (db.prepare('SELECT COUNT(*) as c FROM store_cards').get() as { c: number }).c;
  if (cardCnt === 0) {
    db.prepare(
      'INSERT INTO store_cards (card_code, amount_usd, note, is_used, is_active) VALUES (?, ?, ?, 0, 1)'
    ).run('EXTRA-GIFT-2025-25USD', 25, 'بطاقة شحن ترحيبية 25$');
    db.prepare(
      'INSERT INTO store_cards (card_code, amount_usd, note, is_used, is_active) VALUES (?, ?, ?, 0, 1)'
    ).run('EXTRA-GIFT-2025-50USD', 50, 'بطاقة شحن ذهبية 50$');
  }

  const agentCnt = (db.prepare('SELECT COUNT(*) as c FROM agents').get() as { c: number }).c;
  if (agentCnt === 0) {
    const ins = db.prepare('INSERT INTO agents (name, address, call_sign, phone, is_active) VALUES (?, ?, ?, ?, 1)');
    ins.run('مركز النور للخدمات الرقمية', 'صنعاء - شارع حدة', 'وكيل اليمن الرئيسي', '+967770001122');
    ins.run('مكتب الشام للشحن الفوري', 'دمشق - الحلبوني', 'وكيل سوريا المعتمد', '+963944001122');
  }

  const notifCnt = (db.prepare('SELECT COUNT(*) as c FROM notifications').get() as { c: number }).c;
  if (notifCnt === 0) {
    db.prepare(
      'INSERT INTO notifications (user_id, title, message, is_read) VALUES (NULL, ?, ?, 0)'
    ).run('مرحباً بكم في JOZEF CARD', 'تم إطلاق بطاقات المتجر ونظام العضويات المميزة VIP والعملات المتعددة.');
  }
}

function seedPrompt5Extras(): void {
  const socialCnt = (db.prepare('SELECT COUNT(*) as c FROM social_links').get() as { c: number }).c;
  if (socialCnt === 0) {
    const ins = db.prepare(
      `INSERT INTO social_links (channel_key, name_ar, name_en, link_url, icon_key, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const channels: Array<[string, string, string, string, string, number, number]> = [
      ['whatsapp_1', 'واتساب 1', 'WhatsApp 1', 'https://wa.me/967770001122', 'whatsapp', 1, 1],
      ['whatsapp_2', 'واتساب 2', 'WhatsApp 2', 'https://wa.me/963944001122', 'whatsapp', 2, 1],
      ['whatsapp_group', 'مجموعة واتساب', 'WhatsApp Group', 'https://chat.whatsapp.com/', 'whatsapp', 3, 0],
      ['telegram_support', 'تلغرام دعم', 'Telegram Support', 'https://t.me/jozefcard_support', 'telegram', 4, 1],
      ['telegram_group', 'جروب تلغرام', 'Telegram Group', 'https://t.me/jozefcard_channel', 'telegram', 5, 1],
      ['facebook', 'فيسبوك', 'Facebook', 'https://facebook.com/', 'facebook', 6, 0],
      ['instagram', 'إنستغرام', 'Instagram', 'https://instagram.com/', 'instagram', 7, 1],
      ['tiktok', 'تيك توك', 'TikTok', 'https://tiktok.com/', 'tiktok', 8, 0],
      ['youtube', 'يوتيوب', 'YouTube', 'https://youtube.com/', 'youtube', 9, 0],
    ];
    for (const c of channels) ins.run(...c);
  }

  const tickerCnt = (db.prepare('SELECT COUNT(*) as c FROM news_ticker').get() as { c: number }).c;
  if (tickerCnt === 0) {
    const insTicker = db.prepare(
      `INSERT INTO news_ticker (text_ar, text_en, link_url, sort_order, is_active)
       VALUES (?, ?, ?, ?, 1)`
    );
    insTicker.run(
      'أهلاً بكم في JOZEF CARD — تسليم فوري لجميع شدات الألعاب والبطاقات الرقمية على مدار الساعة!',
      'Welcome to JOZEF CARD — Instant delivery 24/7 for all game top-ups and digital gift cards!',
      '#categories',
      1
    );
    insTicker.run(
      'اشحن محفظتك الآن واستفد من خصومات العضويات المميزة VIP وعروض بطاقات المتجر.',
      'Recharge your wallet today and unlock VIP tier discounts & store gift cards.',
      '#recharge',
      2
    );
  }
}

function migrateJozefCardRebrand(): void {
  const envEmail = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  const useCustomEnvOwner = Boolean(envEmail && !LEGACY_OWNER_EMAILS.includes(envEmail));
  const adminEmail = useCustomEnvOwner ? envEmail : OWNER_EMAIL;
  const envAdminPassword = useCustomEnvOwner ? String(process.env.INITIAL_ADMIN_PASSWORD || '').trim() : '';
  const passwordHash = envAdminPassword
    ? hashPassword(envAdminPassword)
    : DEFAULT_OWNER_PASSWORD_HASH;

  const rebrandFlag = db
    .prepare("SELECT value FROM settings WHERE key = 'jozef_card_rebrand_v5' LIMIT 1")
    .get() as { value: string } | undefined;
  const ownerFlag = db
    .prepare("SELECT value FROM settings WHERE key = 'jozef_card_owner_v5' LIMIT 1")
    .get() as { value: string } | undefined;

  if (rebrandFlag?.value === '1' && ownerFlag?.value === '1') {
    const hasOwner = db
      .prepare("SELECT id, password_hash FROM users WHERE lower(email) = ? AND role = 'admin' AND is_owner = 1 AND is_active = 1 LIMIT 1")
      .get(adminEmail) as { id: number; password_hash: string } | undefined;
    const legacyStillActive = db
      .prepare(
        "SELECT id FROM users WHERE lower(email) != ? AND (lower(email) IN ('fakherghanem83@gmail.com', 'antwanmawad22@gmail.com') OR lower(username) IN ('fakherghanem', 'antwanmawad')) AND (role = 'admin' OR is_owner = 1 OR is_active = 1) LIMIT 1"
      )
      .get(adminEmail) as { id: number } | undefined;
    if (
      hasOwner &&
      (envAdminPassword || hasOwner.password_hash === passwordHash) &&
      !legacyStillActive
    ) {
      return;
    }
  }

  const fullPerms = '["orders","finance","users","catalog","analytics","integrations","settings"]';

  // 1. Demote legacy owner accounts and invalidate their existing sessions
  const legacyRows = db
    .prepare(
      "SELECT id FROM users WHERE lower(email) != ? AND (lower(email) IN ('fakherghanem83@gmail.com', 'antwanmawad22@gmail.com') OR lower(username) IN ('fakherghanem', 'antwanmawad'))"
    )
    .all(adminEmail) as Array<{ id: number }>;
  for (const legacyRow of legacyRows) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(legacyRow.id);
    db.prepare(
      "UPDATE users SET username = 'legacy_owner_' || id, role = 'user', is_owner = 0, admin_permissions_json = '[]', api_enabled = 0, is_active = 0 WHERE id = ?"
    ).run(legacyRow.id);
  }

  // 2. Promote/upsert JOZEF CARD owner account with configured credentials
  const ownerRow = db
    .prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ? LIMIT 1')
    .get(adminEmail, OWNER_USERNAME) as { id: number } | undefined;
  if (ownerRow) {
    db.prepare(
      `UPDATE users
       SET username = ?,
           email = ?,
           full_name = ?,
           password_hash = ?,
           role = 'admin',
           is_owner = 1,
           admin_permissions_json = ?,
           api_enabled = 1,
           is_active = 1,
           totp_enabled = 0,
           pin_enabled = 0
       WHERE id = ?`
    ).run(OWNER_USERNAME, adminEmail, OWNER_FULL_NAME, passwordHash, fullPerms, ownerRow.id);
  } else {
    db.prepare(
      `INSERT INTO users (username, email, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, preferred_currency, api_enabled, api_token, is_active, totp_enabled, pin_enabled)
       VALUES (?, ?, ?, ?, 'admin', 1, ?, 500.0, 'USD', 1, ?, 1, 0, 0)`
    ).run(OWNER_USERNAME, adminEmail, OWNER_FULL_NAME, passwordHash, fullPerms, generateApiToken());
  }

  // 3. Migrate store_name and seeded store copy to JOZEF CARD
  const upsertSetting = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  const getSetting = (k: string): string => {
    const r = db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1').get(k) as
      | { value: string }
      | undefined;
    return String(r?.value || '');
  };

  if (rebrandFlag?.value !== '1') {
    const curStoreName = getSetting('store_name').trim();
    if (!curStoreName || ['extra store', 'jozef card', 'antwan-card'].includes(curStoreName.toLowerCase())) {
      upsertSetting.run('store_name', 'JOZEF CARD');
    }

    for (const key of ['order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods', 'telegram_support_url']) {
      const val = getSetting(key);
      if (val && (/extra\s*store/i.test(val) || /antwan/i.test(val))) {
        upsertSetting.run(
          key,
          val
            .replace(/antwancard_support/gi, 'jozefcard_support')
            .replace(/antwancard_channel/gi, 'jozefcard_channel')
            .replace(/AntwanCardDigitalWallet/gi, 'JozefCardDigitalWallet')
            .replace(/antwan-card/gi, 'JOZEF CARD')
            .replace(/Extra Store/gi, 'JOZEF CARD')
        );
      }
    }

    db.exec(`
      UPDATE notifications
      SET title = replace(replace(replace(title, 'antwan-card', 'JOZEF CARD'), 'Antwan-Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
          message = replace(replace(replace(message, 'antwan-card', 'JOZEF CARD'), 'Antwan-Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
      WHERE lower(title) LIKE '%antwan%' OR lower(message) LIKE '%antwan%' OR title LIKE '%Extra Store%' OR message LIKE '%Extra Store%';

      UPDATE news_ticker
      SET text_ar = replace(replace(replace(text_ar, 'antwan-card', 'JOZEF CARD'), 'Antwan-Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
          text_en = replace(replace(replace(text_en, 'antwan-card', 'JOZEF CARD'), 'Antwan-Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
      WHERE lower(text_ar) LIKE '%antwan%' OR lower(text_en) LIKE '%antwan%' OR text_ar LIKE '%Extra Store%' OR text_en LIKE '%Extra Store%';

      UPDATE sliders
      SET title_ar = replace(replace(replace(title_ar, 'antwan-card', 'JOZEF CARD'), 'Antwan-Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
          title_en = replace(replace(replace(title_en, 'antwan-card', 'JOZEF CARD'), 'Antwan-Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
      WHERE lower(title_ar) LIKE '%antwan%' OR lower(title_en) LIKE '%antwan%' OR title_ar LIKE '%Extra Store%' OR title_en LIKE '%Extra Store%';

      UPDATE payment_methods
      SET addresses_json = replace(replace(addresses_json, 'antwan-card', 'JOZEF CARD'), 'AntwanCardDigitalWallet', 'JozefCardDigitalWallet')
      WHERE lower(addresses_json) LIKE '%antwan-card%' OR addresses_json LIKE '%AntwanCardDigitalWallet%';

      UPDATE social_links
      SET link_url = replace(replace(link_url, 'antwancard_support', 'jozefcard_support'), 'antwancard_channel', 'jozefcard_channel')
      WHERE lower(link_url) LIKE '%antwancard%';
    `);

    upsertSetting.run('jozef_card_rebrand_v5', '1');
  }

  const aboutTermsV6 = getSetting('jozef_about_terms_v6');
  if (aboutTermsV6 !== '1') {
    upsertSetting.run(
      'about_ar',
      'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.\nنوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.\n\nتأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.\n\nنضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.\n\nشكراً لثقتك بـ Jozef card!'
    );
    upsertSetting.run(
      'about_en',
      'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.\nWe provide the best prices, instant delivery, and 24/7 support.\n\nOur store was founded to be your #1 destination for all gaming and app enthusiasts.\n\nWe guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.\n\nThank you for trusting Jozef card!'
    );
    upsertSetting.run(
      'terms_ar',
      '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.\n2. تأكد من صحة بياناتك قبل إتمام الطلب.\n3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.\n4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.\n5. الأسعار قابلة للتغيير حسب العروض.\n6. استخدام المتجر يعني الموافقة على جميع الشروط.\n\nللاستفسار: @jozef_card7 على تيليجرام.'
    );
    upsertSetting.run(
      'terms_en',
      '1. All products are digital and delivered instantly after payment.\n2. Please verify your details before completing your order.\n3. If there is any issue with a product, please contact support within 24 hours.\n4. Refunds are not issued after delivery unless a technical fault is proven.\n5. Prices are subject to change depending on offers.\n6. Using the store means agreeing to all terms.\n\nFor inquiries: @jozef_card7 on Telegram.'
    );
    upsertSetting.run('jozef_about_terms_v6', '1');
  }

  upsertSetting.run('jozef_card_owner_v5', '1');
}

function replaceLegacySupportHandle(raw: string): string {
  return String(raw || '').replace(/@?samer_support/gi, (m) =>
    m.startsWith('@') ? '@jozef_card7' : 'jozef_card7'
  );
}

function migrateTermsSupportHandle(): void {
  const upsertSetting = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  const settingRows = db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('terms_ar', 'terms_en', 'about_ar', 'about_en', 'telegram_support_url') AND lower(value) LIKE '%samer_support%'"
    )
    .all() as Array<{ key: string; value: string }>;
  for (const row of settingRows) {
    const updated = replaceLegacySupportHandle(row.value);
    if (updated !== row.value) {
      upsertSetting.run(row.key, updated);
    }
  }

  const socialRows = db
    .prepare("SELECT id, link_url FROM social_links WHERE lower(link_url) LIKE '%samer_support%'")
    .all() as Array<{ id: number; link_url: string }>;
  for (const row of socialRows) {
    const updated = replaceLegacySupportHandle(row.link_url);
    if (updated !== row.link_url) {
      db.prepare('UPDATE social_links SET link_url = ? WHERE id = ?').run(updated, row.id);
    }
  }

  const pageTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('pages', 'store_pages')")
    .all() as Array<{ name: string }>;
  for (const tbl of pageTables) {
    const cols = db.prepare(`PRAGMA table_info(${tbl.name})`).all() as Array<{ name: string }>;
    const textCols = cols
      .map((c) => c.name)
      .filter((n) => /^(title|content|body|text|html|description|value)(_ar|_en)?$/i.test(n));
    for (const col of textCols) {
      const rows = db
        .prepare(`SELECT id, ${col} AS val FROM ${tbl.name} WHERE lower(COALESCE(${col}, '')) LIKE '%samer_support%'`)
        .all() as Array<{ id: number; val: string }>;
      for (const r of rows) {
        const updated = replaceLegacySupportHandle(r.val);
        if (updated !== r.val) {
          db.prepare(`UPDATE ${tbl.name} SET ${col} = ? WHERE id = ?`).run(updated, r.id);
        }
      }
    }
  }

  upsertSetting.run('jozef_terms_support_v7', '1');
}

function migrateWhiteLightBlackDarkTheme(): void {
  const upsertSetting = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  const logoRow = db
    .prepare("SELECT value FROM settings WHERE key = 'site_logo_url' LIMIT 1")
    .get() as { value: string } | undefined;
  if (!logoRow || !String(logoRow.value || '').trim()) {
    upsertSetting.run('site_logo_url', DEFAULT_SITE_LOGO_URL);
  }

  const flagRow = db
    .prepare("SELECT value FROM settings WHERE key = 'white_light_black_dark_v4' LIMIT 1")
    .get() as { value: string } | undefined;
  if (flagRow?.value === '1') return;

  const curRow = db
    .prepare("SELECT value FROM settings WHERE key = 'theme_colors_json' LIMIT 1")
    .get() as { value: string } | undefined;

  let shouldUpdate = !curRow?.value;
  if (curRow?.value) {
    try {
      const parsed = JSON.parse(curRow.value);
      const primary = String(parsed?.primary || '').trim().toUpperCase();
      const background = String(parsed?.background || '').trim().toUpperCase();
      if (
        !primary ||
        ['#7C3AED', '#8B5CF6', '#881337', '#BE123C', '#312E81', '#0F2A56', '#0284C7'].includes(primary) ||
        ['#0A0718', '#120E2B', '#0A0D16', '#F5F3FF', '#FFFFFF', '#0F172A', '#061121', '#075985', '#0F223D'].includes(background)
      ) {
        shouldUpdate = true;
      }
    } catch {
      shouldUpdate = true;
    }
  }

  if (shouldUpdate) {
    upsertSetting.run('theme_colors_json', JSON.stringify(JOZEF_LIGHT_THEME_COLORS));
    upsertSetting.run('default_theme', 'light');
  }
  upsertSetting.run('white_light_black_dark_v4', '1');
}

function syncGamesHierarchyCatalog(): void {
  const gamesCat = db
    .prepare("SELECT id FROM categories WHERE slug = 'games' LIMIT 1")
    .get() as { id: number } | undefined;
  if (!gamesCat) return;

  // Upgrade legacy slider fallback images on existing PUBG / Free Fire subcategories
  db.prepare(
    `UPDATE categories SET image_url = ?
     WHERE slug = 'games-pubg' AND (image_url = '' OR image_url LIKE '%slider_gaming_vault%')`
  ).run('/src/assets/images/game_pubg_mobile_1795205768123.jpg');

  db.prepare(
    `UPDATE categories SET image_url = ?
     WHERE slug = 'games-freefire' AND (image_url = '' OR image_url LIKE '%slider_gaming_vault%')`
  ).run('/src/assets/images/game_free_fire_1795205768607.jpg');

  const insertSub = db.prepare(
    `INSERT OR IGNORE INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 'gamepad', ?, ?, 1)`
  );

  const extraGames: Array<[string, string, string, string, string, string, number]> = [
    [
      'games-jawaker',
      'جواكر (Jawaker)',
      'Jawaker',
      'شحن توكنز جواكر وباقات الباشا فوراً بالمعرف',
      'Instant Jawaker Tokens & VIP Basha packages',
      '/src/assets/images/game_jawaker_club_1795205768745.jpg',
      3,
    ],
    [
      'games-mlbb',
      'موبايل ليجند (Mobile Legends)',
      'Mobile Legends',
      'شحن الماس موبايل ليجند بالـ ID والسيرفر فوراً',
      'Direct Mobile Legends Diamonds top-up via User ID & Zone ID',
      '/src/assets/images/game_fantasy_moba_1795205768701.jpg',
      4,
    ],
    [
      'games-genshin',
      'جنشن إمباكت (Genshin Impact)',
      'Genshin Impact',
      'كريستال جنشن إمباكت وبطاقة القمر الشهرية بالـ UID',
      'Genshin Impact Genesis Crystals & Welkin Moon via UID',
      '/src/assets/images/game_fantasy_moba_1795205768701.jpg',
      5,
    ],
    [
      'games-roblox',
      'روبلوكس (Roblox)',
      'Roblox',
      'شحن رصيد روبوكس رسمي بجميع الفئات والباقات',
      'Official Roblox Robux gift cards & direct packages',
      '/src/assets/images/game_voxel_roblox_1795205769007.jpg',
      6,
    ],
    [
      'games-ludo',
      'لودو كلوب (Ludo Club)',
      'Ludo Club',
      'شحن كوينز وكاش لودو كلوب مباشرة بالمعرف',
      'Ludo Club Coins & Cash direct Player ID recharge',
      '/src/assets/images/game_jawaker_club_1795205768745.jpg',
      7,
    ],
  ];

  for (const g of extraGames) {
    insertSub.run(g[0], gamesCat.id, g[1], g[2], g[3], g[4], g[5], g[6]);
  }

  const getSubId = (slug: string): number | undefined =>
    (db.prepare('SELECT id FROM categories WHERE slug = ? LIMIT 1').get(slug) as { id: number } | undefined)?.id;

  const pubgId = getSubId('games-pubg');
  const ffId = getSubId('games-freefire');
  const jawakerId = getSubId('games-jawaker');
  const mlbbId = getSubId('games-mlbb');
  const genshinId = getSubId('games-genshin');
  const robloxId = getSubId('games-roblox');
  const ludoId = getSubId('games-ludo');

  if (pubgId) {
    db.prepare("UPDATE products SET image_url = ? WHERE category_id = ? AND (image_url IS NULL OR image_url = '')").run(
      '/src/assets/images/game_pubg_mobile_1795205768123.jpg',
      pubgId
    );
  }
  if (ffId) {
    db.prepare("UPDATE products SET image_url = ? WHERE category_id = ? AND (image_url IS NULL OR image_url = '')").run(
      '/src/assets/images/game_free_fire_1795205768607.jpg',
      ffId
    );
  }

  const playerFields = JSON.stringify([
    {
      key: 'player_id',
      label_ar: 'معرف اللاعب (Player ID)',
      label_en: 'Player ID',
      placeholder_ar: 'مثال: 5123456789',
      placeholder_en: 'e.g. 5123456789',
      required: true,
      type: 'text',
    },
  ]);

  const mlbbFields = JSON.stringify([
    {
      key: 'player_id',
      label_ar: 'معرف اللاعب (User ID)',
      label_en: 'User ID',
      placeholder_ar: 'مثال: 123456789',
      placeholder_en: 'e.g. 123456789',
      required: true,
      type: 'text',
    },
    {
      key: 'zone_id',
      label_ar: 'رقم السيرفر (Zone ID)',
      label_en: 'Zone ID',
      placeholder_ar: 'مثال: 1234',
      placeholder_en: 'e.g. 1234',
      required: true,
      type: 'text',
    },
  ]);

  const uidFields = JSON.stringify([
    {
      key: 'uid',
      label_ar: 'معرف UID + السيرفر',
      label_en: 'UID & Server',
      placeholder_ar: 'مثال: 701234567 (Europe)',
      placeholder_en: 'e.g. 701234567 (Europe)',
      required: true,
      type: 'text',
    },
  ]);

  const robloxFields = JSON.stringify([
    {
      key: 'roblox_user',
      label_ar: 'اسم المستخدم في روبلوكس',
      label_en: 'Roblox Username',
      placeholder_ar: '@username',
      placeholder_en: '@username',
      required: true,
      type: 'text',
    },
  ]);

  const existsStmt = db.prepare('SELECT id FROM products WHERE name_en = ? LIMIT 1');
  const insProd = db.prepare(
    `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 1, 1, 1)`
  );

  const seedPacks: Array<[number | undefined, string, string, string, string, number, number, string, number, string, string, string, string, string]> = [
    [pubgId, 'PUBG Mobile — 3850 UC', 'PUBG Mobile — 3850 UC', 'حزمة 3850 شدة ببجي موبايل العالمية شحن مباشر بالمعرف', 'Global 3850 UC direct PUBG Mobile Player ID top-up', 48.5, 41.25, '/src/assets/images/game_pubg_mobile_1795205768123.jpg', 5, 'حزمة', 'Pack', playerFields, 'فوري (1-3 دقائق)', 'Instant (1-3 mins)'],
    [pubgId, 'PUBG Mobile — 8100 UC', 'PUBG Mobile — 8100 UC', 'حزمة 8100 شدة ببجي موبايل الكبيرة مع البونص الكامل', 'Large 8100 UC global PUBG Mobile top-up with full bonus', 95.0, 81.0, '/src/assets/images/game_pubg_mobile_1795205768123.jpg', 3, 'حزمة', 'Pack', playerFields, 'فوري (1-3 دقائق)', 'Instant (1-3 mins)'],
    [ffId, 'Free Fire — 1060 Diamonds', 'Free Fire — 1060 Diamonds', 'شحن 1060 جوهرة فري فاير بالمعرف فوراً للنسخة العالمية', 'Instant 1060 Free Fire Diamonds direct ID recharge', 9.8, 8.4, '/src/assets/images/game_free_fire_1795205768607.jpg', 10, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
    [ffId, 'Free Fire — 2200 Diamonds', 'Free Fire — 2200 Diamonds', 'شحن 2200 جوهرة فري فاير مع بونص الشحن المباشر', '2200 Free Fire Diamonds direct recharge with bonus', 19.5, 16.8, '/src/assets/images/game_free_fire_1795205768607.jpg', 5, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
    [jawakerId, 'جواكر — 10,000 توكنز', 'Jawaker — 10,000 Tokens', 'شحن 10,000 توكنز جواكر مباشر برقم اللاعب', 'Direct 10,000 Jawaker Tokens top-up via Player Number', 1.9, 1.6, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 20, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
    [jawakerId, 'جواكر — 50,000 توكنز', 'Jawaker — 50,000 Tokens', 'حزمة 50,000 توكنز جواكر بأفضل سعر وتسليم فوري', '50,000 Jawaker Tokens pack with instant delivery', 8.9, 7.6, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 10, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
    [jawakerId, 'جواكر — عضوية الباشا الشهرية', 'Jawaker — Basha Monthly VIP', 'تفعيل اشتراك الباشا الشهري على حسابك في جواكر', 'Activate Jawaker Basha Monthly VIP on your account', 12.5, 10.6, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 5, 'اشتراك', 'Subscription', playerFields, 'فوري (1-3 دقائق)', 'Instant (1-3 mins)'],
    [mlbbId, 'Mobile Legends — 86 Diamonds', 'Mobile Legends — 86 Diamonds', 'شحن 86 جوهرة موبايل ليجند عبر User ID + Zone ID', '86 MLBB Diamonds via User ID & Zone ID', 1.65, 1.4, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 20, 'حزمة', 'Pack', mlbbFields, 'فوري', 'Instant'],
    [mlbbId, 'Mobile Legends — 257 Diamonds', 'Mobile Legends — 257 Diamonds', 'شحن 257 جوهرة موبايل ليجند فوري للحسابات العالمية', '257 MLBB Diamonds instant global top-up', 4.75, 4.05, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 10, 'حزمة', 'Pack', mlbbFields, 'فوري', 'Instant'],
    [mlbbId, 'Mobile Legends — 706 Diamonds', 'Mobile Legends — 706 Diamonds', 'شحن 706 جوهرة موبايل ليجند مع بونص إضافي', '706 MLBB Diamonds pack with bonus', 12.4, 10.6, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 5, 'حزمة', 'Pack', mlbbFields, 'فوري', 'Instant'],
    [genshinId, 'Genshin Impact — 300 Genesis Crystals', 'Genshin Impact — 300 Genesis Crystals', 'شحن 300 كريستال جنشن إمباكت بالـ UID', '300 Genesis Crystals direct UID top-up', 4.8, 4.1, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 10, 'حزمة', 'Pack', uidFields, 'فوري (1-3 دقائق)', 'Instant (1-3 mins)'],
    [genshinId, 'Genshin Impact — 980 Genesis Crystals', 'Genshin Impact — 980 Genesis Crystals', 'حزمة 980 كريستال جنشن إمباكت جميع السيرفرات', '980 Genesis Crystals all servers UID top-up', 14.5, 12.4, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 5, 'حزمة', 'Pack', uidFields, 'فوري (1-3 دقائق)', 'Instant (1-3 mins)'],
    [genshinId, 'جنشن إمباكت — بطاقة القمر الشهرية (Welkin Moon)', 'Genshin Impact — Blessing of the Welkin Moon', 'اشتراك بطاقة القمر 30 يوم (300 كريستال + 90 بريموجيم يومياً)', '30-day Welkin Moon pass directly via UID', 4.99, 4.25, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 3, 'اشتراك', 'Pass', uidFields, 'فوري', 'Instant'],
    [robloxId, 'Roblox — 400 Robux', 'Roblox — 400 Robux', 'شحن 400 روبوكس رسمي لمتجر روبلوكس العالمي', 'Official 400 Robux digital top-up', 4.95, 4.2, '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 10, 'حزمة', 'Pack', robloxFields, 'فوري', 'Instant'],
    [robloxId, 'Roblox — 800 Robux', 'Roblox — 800 Robux', 'بطاقة / شحن 800 روبوكس عالمي مباشر', 'Global 800 Robux digital recharge', 9.75, 8.3, '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 10, 'حزمة', 'Pack', robloxFields, 'فوري', 'Instant'],
    [robloxId, 'Roblox — 1700 Robux', 'Roblox — 1700 Robux', 'حزمة 1700 روبوكس بأفضل سعر وشحن فوري', '1700 Robux pack with instant delivery', 19.5, 16.6, '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 5, 'حزمة', 'Pack', robloxFields, 'فوري', 'Instant'],
    [ludoId, 'Ludo Club — 100K Coins', 'Ludo Club — 100K Coins', 'شحن 100 ألف كوينز لودو كلوب عبر المعرف', '100K Ludo Club Coins direct Player ID top-up', 1.5, 1.25, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 20, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
    [ludoId, 'Ludo Club — 500K Coins', 'Ludo Club — 500K Coins', 'شحن 500 ألف كوينز لودو كلوب مباشرة', '500K Ludo Club Coins direct top-up', 6.5, 5.5, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 10, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
    [ludoId, 'Ludo Club — 100 Cash', 'Ludo Club — 100 Cash', 'شحن 100 كاش لودو كلوب فوراً بالمعرف', '100 Ludo Club Cash instant Player ID top-up', 2.25, 1.9, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 20, 'حزمة', 'Pack', playerFields, 'فوري', 'Instant'],
  ];

  for (const p of seedPacks) {
    if (!p[0]) continue;
    if (!existsStmt.get(p[2])) {
      insProd.run(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11], p[12], p[13]);
    }
  }
}

function syncDepositsMirrorTables(): void {
  db.exec(`
    INSERT OR IGNORE INTO deposit_methods (
      id, name_ar, name_en, image_url, description_ar, description_en,
      min_amount_usd, max_amount_usd, group_addresses, group_title, addresses_json,
      discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
      allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
      sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode, sort_order, is_active, created_at
    )
    SELECT
      id, name_ar, name_en, COALESCE(image_url, ''), COALESCE(description_ar, ''), COALESCE(description_en, ''),
      min_amount_usd, COALESCE(max_amount_usd, 50000.0), group_addresses, group_title, addresses_json,
      discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
      allowed_vip_ids_json, requires_proof, COALESCE(deposit_type, 'manual'), COALESCE(currency_code, 'USD'),
      COALESCE(sam_api_token, ''), COALESCE(sam_wallet_id, ''), COALESCE(sam_provider, ''),
      COALESCE(sam_verify_mode, 'both'), sort_order, is_active, created_at
    FROM payment_methods;

    INSERT OR IGNORE INTO deposits (
      id, user_id, payment_method, amount_usd, deposit_currency, local_amount, exchange_rate_used,
      sam_invoice_id, sam_pay_url, sam_tx_id, sam_status, reference_code, note,
      rejection_reason, proof_url, custom_fields_json, discount_applied_usd,
      status, wallet_tx_id, created_at
    )
    SELECT
      id, user_id, payment_method, amount_usd, COALESCE(deposit_currency, 'USD'),
      COALESCE(local_amount, 0.0), COALESCE(exchange_rate_used, 1.0),
      COALESCE(sam_invoice_id, ''), COALESCE(sam_pay_url, ''), COALESCE(sam_tx_id, ''), COALESCE(sam_status, ''),
      reference_code, note,
      COALESCE(rejection_reason, ''), COALESCE(proof_url, ''), COALESCE(custom_fields_json, '{}'),
      COALESCE(discount_applied_usd, 0.0), status, id, created_at
    FROM wallet_transactions
    WHERE type = 'deposit'
      AND id NOT IN (SELECT COALESCE(wallet_tx_id, 0) FROM deposits);

    UPDATE wallet_transactions
    SET deposit_id = id
    WHERE type = 'deposit' AND deposit_id IS NULL AND EXISTS (SELECT 1 FROM deposits d WHERE d.id = wallet_transactions.id);
  `);
}
