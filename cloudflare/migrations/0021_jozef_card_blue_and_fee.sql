-- JOZEF CARD Migration 0021: Owner Account (j96211535@gmail.com), Store Name (JOZEF CARD), Ocean Blue Theme, & Deposit Commission Columns

-- 1. Add fee_percent / fee_amount_usd / gross_amount_usd columns safely for D1
ALTER TABLE payment_methods ADD COLUMN fee_percent REAL NOT NULL DEFAULT 0.0;
ALTER TABLE deposit_methods ADD COLUMN fee_percent REAL NOT NULL DEFAULT 0.0;

ALTER TABLE deposits ADD COLUMN fee_percent REAL NOT NULL DEFAULT 0.0;
ALTER TABLE deposits ADD COLUMN fee_amount_usd REAL NOT NULL DEFAULT 0.0;
ALTER TABLE deposits ADD COLUMN gross_amount_usd REAL NOT NULL DEFAULT 0.0;

ALTER TABLE wallet_transactions ADD COLUMN fee_percent REAL NOT NULL DEFAULT 0.0;
ALTER TABLE wallet_transactions ADD COLUMN fee_amount_usd REAL NOT NULL DEFAULT 0.0;
ALTER TABLE wallet_transactions ADD COLUMN gross_amount_usd REAL NOT NULL DEFAULT 0.0;

-- 2. Demote legacy owner accounts and invalidate their active sessions
DELETE FROM sessions
WHERE user_id IN (
  SELECT id FROM users
  WHERE lower(email) IN ('fakherghanem83@gmail.com', 'antwanmawad22@gmail.com')
     OR lower(username) IN ('fakherghanem', 'antwanmawad')
);

UPDATE users
SET username = 'legacy_owner_' || id,
    role = 'user',
    is_owner = 0,
    admin_permissions_json = '[]',
    api_enabled = 0,
    is_active = 0
WHERE lower(email) IN ('fakherghanem83@gmail.com', 'antwanmawad22@gmail.com')
   OR lower(username) IN ('fakherghanem', 'antwanmawad');

-- 3. Upsert/promote JOZEF CARD official owner account (j96211535@gmail.com)
INSERT INTO users (
  username, email, full_name, password_hash, role, is_owner,
  admin_permissions_json, balance_usd, preferred_currency, api_enabled, is_active,
  totp_enabled, pin_enabled
) VALUES (
  'jozefcard',
  'j96211535@gmail.com',
  'JOZEF CARD',
  'pbkdf2:100000:1b7414a9c8d95fdc5315102b040ea9c0:465e34fe76966ca0a95655306bc0ec8272ae12494b6b9b58080ea46422e75180',
  'admin',
  1,
  '["orders","finance","users","catalog","analytics","integrations","settings"]',
  500.0,
  'USD',
  1,
  1,
  0,
  0
)
ON CONFLICT(email) DO UPDATE SET
  username = excluded.username,
  full_name = excluded.full_name,
  password_hash = excluded.password_hash,
  role = 'admin',
  is_owner = 1,
  admin_permissions_json = excluded.admin_permissions_json,
  api_enabled = 1,
  is_active = 1,
  totp_enabled = 0,
  pin_enabled = 0;

-- 4. Update store_name, seeded copy, and Ocean/Sky Blue theme defaults
INSERT INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD')
ON CONFLICT(key) DO UPDATE SET value = 'JOZEF CARD'
WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'jozef card', 'antwan-card');

INSERT INTO settings (key, value) VALUES ('default_theme', 'dark')
ON CONFLICT(key) DO UPDATE SET value = 'dark';

INSERT INTO settings (key, value) VALUES (
  'theme_colors_json',
  '{"primary":"#0284C7","accent":"#0EA5E9","balance":"#10B981","background":"#061121","surface":"#0B192E","card":"#0F223D","border":"#1E3A5F","outline":"#38BDF8","text":"#FFFFFF","muted_text":"#CBD5E1","button_bg":"#0284C7","button_text":"#FFFFFF","category_title":"#FFFFFF","product_title":"#FFFFFF","product_price":"#7DD3FC","spinner_arc":"#0284C7","spinner_gem":"#38BDF8"}'
)
ON CONFLICT(key) DO UPDATE SET value = excluded.value
WHERE trim(settings.value) = ''
   OR upper(settings.value) LIKE '%#7C3AED%'
   OR upper(settings.value) LIKE '%#8B5CF6%'
   OR upper(settings.value) LIKE '%#0A0718%'
   OR upper(settings.value) LIKE '%#120E2B%'
   OR upper(settings.value) LIKE '%#881337%'
   OR upper(settings.value) LIKE '%#BE123C%'
   OR upper(settings.value) LIKE '%#312E81%'
   OR upper(settings.value) LIKE '%#0A0D16%'
   OR upper(settings.value) LIKE '%#F5F3FF%';

UPDATE settings
SET value = replace(replace(replace(replace(replace(value, 'antwancard_support', 'jozefcard_support'), 'antwancard_channel', 'jozefcard_channel'), 'AntwanCardDigitalWallet', 'JozefCardDigitalWallet'), 'antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods', 'telegram_support_url')
  AND (lower(value) LIKE '%antwan%' OR value LIKE '%Extra Store%');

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

UPDATE deposit_methods
SET addresses_json = replace(replace(addresses_json, 'antwan-card', 'JOZEF CARD'), 'AntwanCardDigitalWallet', 'JozefCardDigitalWallet')
WHERE lower(addresses_json) LIKE '%antwan-card%' OR addresses_json LIKE '%AntwanCardDigitalWallet%';

UPDATE social_links
SET link_url = replace(replace(link_url, 'antwancard_support', 'jozefcard_support'), 'antwancard_channel', 'jozefcard_channel')
WHERE lower(link_url) LIKE '%antwancard%';

INSERT INTO settings (key, value) VALUES ('jozef_card_rebrand_v5', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('jozef_card_owner_v5', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('ocean_blue_theme_v3', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
