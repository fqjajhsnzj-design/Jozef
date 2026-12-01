-- antwan-card Migration 0018: Owner Account (antwanmawad22@gmail.com), Store Name (antwan-card), & Google OAuth Client ID

-- 1. Demote previous owner accounts and invalidate their active sessions
DELETE FROM sessions
WHERE user_id IN (
  SELECT id FROM users
  WHERE lower(email) IN ('fakherghanem83@gmail.com', 'j96211535@gmail.com')
     OR lower(username) IN ('fakherghanem', 'jozefcard')
);

UPDATE users
SET username = 'legacy_owner_' || id,
    role = 'user',
    is_owner = 0,
    admin_permissions_json = '[]',
    api_enabled = 0,
    is_active = 0
WHERE lower(email) IN ('fakherghanem83@gmail.com', 'j96211535@gmail.com')
   OR lower(username) IN ('fakherghanem', 'jozefcard');

-- 2. Upsert/promote antwan-card official owner account (antwanmawad22@gmail.com / Antwan321)
INSERT INTO users (
  username, email, full_name, password_hash, role, is_owner,
  admin_permissions_json, balance_usd, preferred_currency, api_enabled, is_active,
  totp_enabled, pin_enabled
) VALUES (
  'antwanmawad',
  'antwanmawad22@gmail.com',
  'antwan-card',
  'pbkdf2:100000:d6d1efc305d007dfffe2cc6da150a23d:6dcba8fa7478cda56aa98e35bdd69649b71b1e81109fe927d539f88597b5f949',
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

-- 3. Update store_name & seeded brand copy to antwan-card without altering theme colors or layout
INSERT INTO settings (key, value) VALUES ('store_name', 'antwan-card')
ON CONFLICT(key) DO UPDATE SET value = 'antwan-card'
WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'jozef card', 'antwan-card');

INSERT INTO settings (key, value)
VALUES ('google_client_id', '604813998890-6j55phl1e5ao5hhclkt1l9vvtv8qn53f.apps.googleusercontent.com')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;

UPDATE settings
SET value = replace(replace(replace(value, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card')
WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods')
  AND (value LIKE '%JOZEF CARD%' OR value LIKE '%Extra Store%' OR value LIKE '%Antwan-card%');

UPDATE notifications
SET title = replace(replace(replace(title, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card'),
    message = replace(replace(replace(message, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card')
WHERE title LIKE '%JOZEF CARD%' OR message LIKE '%JOZEF CARD%' OR title LIKE '%Extra Store%' OR message LIKE '%Extra Store%';

UPDATE news_ticker
SET text_ar = replace(replace(replace(text_ar, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card'),
    text_en = replace(replace(replace(text_en, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card')
WHERE text_ar LIKE '%JOZEF CARD%' OR text_en LIKE '%JOZEF CARD%' OR text_ar LIKE '%Extra Store%' OR text_en LIKE '%Extra Store%';

UPDATE sliders
SET title_ar = replace(replace(replace(title_ar, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card'),
    title_en = replace(replace(replace(title_en, 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card'), 'Antwan-card', 'antwan-card')
WHERE title_ar LIKE '%JOZEF CARD%' OR title_en LIKE '%JOZEF CARD%' OR title_ar LIKE '%Extra Store%' OR title_en LIKE '%Extra Store%';

INSERT INTO settings (key, value) VALUES ('antwan_card_rebrand_v2', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('antwan_card_owner_v2', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('google_oauth_client_v3', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
