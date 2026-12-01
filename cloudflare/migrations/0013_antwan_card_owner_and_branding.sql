-- Antwan-card Migration 0013: Owner Account Transfer, Store Rebrand & Royal Indigo-Violet Theme

-- 1. Demote legacy owner account
DELETE FROM sessions
WHERE user_id IN (
  SELECT id FROM users WHERE lower(email) = 'fakherghanem83@gmail.com' OR lower(username) = 'fakherghanem'
);

UPDATE users
SET role = 'user',
    is_owner = 0,
    admin_permissions_json = '[]',
    api_enabled = 0,
    is_active = 0
WHERE lower(email) = 'fakherghanem83@gmail.com' OR lower(username) = 'fakherghanem';

-- 2. Upsert/promote new owner account (antwanmawad22@gmail.com)
INSERT INTO users (
  username, email, full_name, password_hash, role, is_owner,
  admin_permissions_json, balance_usd, preferred_currency, api_enabled, is_active
) VALUES (
  'antwanmawad',
  'antwanmawad22@gmail.com',
  'Antwan Mawad',
  'pbkdf2:100000:d6d1efc305d007dfffe2cc6da150a23d:6dcba8fa7478cda56aa98e35bdd69649b71b1e81109fe927d539f88597b5f949',
  'admin',
  1,
  '["orders","finance","users","catalog","analytics","integrations","settings"]',
  500.0,
  'USD',
  1,
  1
)
ON CONFLICT(email) DO UPDATE SET
  username = excluded.username,
  full_name = excluded.full_name,
  password_hash = excluded.password_hash,
  role = 'admin',
  is_owner = 1,
  admin_permissions_json = excluded.admin_permissions_json,
  api_enabled = 1,
  is_active = 1;

-- 3. Update store name & legacy theme colors
INSERT INTO settings (key, value) VALUES ('store_name', 'Antwan-card')
ON CONFLICT(key) DO UPDATE SET value = 'Antwan-card'
WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'antwan-card');

UPDATE settings
SET value = '{"primary":"#312E81","accent":"#6D28D9","balance":"#059669","background":"#F5F3FF","surface":"#FFFFFF","card":"#FAF9FF","border":"#DDD6FE","outline":"#8B5CF6","text":"#0F172A","muted_text":"#475569","button_bg":"#6D28D9","button_text":"#FFFFFF","category_title":"#1E1B4B","product_title":"#1E1B4B","product_price":"#4C1D95","spinner_arc":"#6D28D9","spinner_gem":"#8B5CF6"}'
WHERE key = 'theme_colors_json' AND upper(value) LIKE '%#0F2A56%';

UPDATE settings
SET value = replace(value, 'Extra Store', 'Antwan-card')
WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods')
  AND value LIKE '%Extra Store%';

INSERT INTO settings (key, value) VALUES ('antwan_card_rebrand_v1', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
