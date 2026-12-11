-- JOZEF CARD Migration 0014: Owner Account Transfer & Store Name Update

-- 1. Demote previous owner accounts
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

-- 2. Upsert/promote JOZEF CARD owner account (j96211535@gmail.com)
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

-- 3. Update store name & seeded brand text without changing colors or layout
INSERT INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD')
ON CONFLICT(key) DO UPDATE SET value = 'JOZEF CARD'
WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'antwan-card');

UPDATE settings
SET value = replace(replace(replace(value, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD')
WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods')
  AND (value LIKE '%Extra Store%' OR lower(value) LIKE '%antwan-card%');

UPDATE notifications
SET title = replace(replace(replace(title, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD'),
    message = replace(replace(replace(message, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD')
WHERE title LIKE '%Extra Store%' OR message LIKE '%Extra Store%' OR lower(title) LIKE '%antwan-card%' OR lower(message) LIKE '%antwan-card%';

UPDATE news_ticker
SET text_ar = replace(replace(replace(text_ar, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD'),
    text_en = replace(replace(replace(text_en, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD')
WHERE text_ar LIKE '%Extra Store%' OR text_en LIKE '%Extra Store%' OR lower(text_ar) LIKE '%antwan-card%' OR lower(text_en) LIKE '%antwan-card%';

UPDATE sliders
SET title_ar = replace(replace(replace(title_ar, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD'),
    title_en = replace(replace(replace(title_en, 'Extra Store', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'antwan-card', 'JOZEF CARD')
WHERE title_ar LIKE '%Extra Store%' OR title_en LIKE '%Extra Store%' OR lower(title_ar) LIKE '%antwan-card%' OR lower(title_en) LIKE '%antwan-card%';

INSERT INTO settings (key, value) VALUES ('jozef_card_rebrand_v1', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('jozef_card_owner_v1', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
