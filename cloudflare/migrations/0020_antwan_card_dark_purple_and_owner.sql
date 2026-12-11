-- antwan-card Migration 0020: Owner Account (antwanmawad22@gmail.com), Store Name (antwan-card), & Dark Navy Purple Theme

-- 1. Demote legacy owner accounts and invalidate their active sessions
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

-- 2. Upsert/promote antwan-card official owner account (antwanmawad22@gmail.com)
INSERT INTO users (
  username, email, full_name, password_hash, role, is_owner,
  admin_permissions_json, balance_usd, preferred_currency, api_enabled, is_active,
  totp_enabled, pin_enabled
) VALUES (
  'antwanmawad',
  'antwanmawad22@gmail.com',
  'antwan-card',
  'pbkdf2:100000:8c98df4b9df3f676ea10700c399f618b:e3c698b73b545e52a5054f5f7b0276058aee36c31da0d8dc6e9fbbe4932af176',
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

-- 3. Update store_name, seeded copy, and Dark Navy + Purple theme defaults
INSERT INTO settings (key, value) VALUES ('store_name', 'antwan-card')
ON CONFLICT(key) DO UPDATE SET value = 'antwan-card'
WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'jozef card', 'antwan-card');

INSERT INTO settings (key, value) VALUES ('default_theme', 'dark')
ON CONFLICT(key) DO UPDATE SET value = 'dark';

INSERT INTO settings (key, value) VALUES (
  'theme_colors_json',
  '{"primary":"#7C3AED","accent":"#8B5CF6","balance":"#10B981","background":"#0A0718","surface":"#120E2B","card":"#171233","border":"#2E1E5C","outline":"#8B5CF6","text":"#FFFFFF","muted_text":"#CBD5E1","button_bg":"#7C3AED","button_text":"#FFFFFF","category_title":"#FFFFFF","product_title":"#FFFFFF","product_price":"#C4B5FD","spinner_arc":"#7C3AED","spinner_gem":"#8B5CF6"}'
)
ON CONFLICT(key) DO UPDATE SET value = excluded.value
WHERE trim(settings.value) = ''
   OR upper(settings.value) LIKE '%#881337%'
   OR upper(settings.value) LIKE '%#BE123C%'
   OR upper(settings.value) LIKE '%#312E81%'
   OR upper(settings.value) LIKE '%#0F2A56%'
   OR upper(settings.value) LIKE '%#0A0D16%'
   OR upper(settings.value) LIKE '%#F5F3FF%';

UPDATE settings
SET value = replace(replace(replace(replace(replace(value, 'jozefcard_support', 'antwancard_support'), 'jozefcard_channel', 'antwancard_channel'), 'JozefCardDigitalWallet', 'AntwanCardDigitalWallet'), 'JOZEF CARD', 'antwan-card'), 'Extra Store', 'antwan-card')
WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods', 'telegram_support_url')
  AND (lower(value) LIKE '%jozef%' OR value LIKE '%Extra Store%');

UPDATE notifications
SET title = replace(replace(replace(title, 'JOZEF CARD', 'antwan-card'), 'Jozef Card', 'antwan-card'), 'Extra Store', 'antwan-card'),
    message = replace(replace(replace(message, 'JOZEF CARD', 'antwan-card'), 'Jozef Card', 'antwan-card'), 'Extra Store', 'antwan-card')
WHERE lower(title) LIKE '%jozef%' OR lower(message) LIKE '%jozef%' OR title LIKE '%Extra Store%' OR message LIKE '%Extra Store%';

UPDATE news_ticker
SET text_ar = replace(replace(replace(text_ar, 'JOZEF CARD', 'antwan-card'), 'Jozef Card', 'antwan-card'), 'Extra Store', 'antwan-card'),
    text_en = replace(replace(replace(text_en, 'JOZEF CARD', 'antwan-card'), 'Jozef Card', 'antwan-card'), 'Extra Store', 'antwan-card')
WHERE lower(text_ar) LIKE '%jozef%' OR lower(text_en) LIKE '%jozef%' OR text_ar LIKE '%Extra Store%' OR text_en LIKE '%Extra Store%';

UPDATE sliders
SET title_ar = replace(replace(replace(title_ar, 'JOZEF CARD', 'antwan-card'), 'Jozef Card', 'antwan-card'), 'Extra Store', 'antwan-card'),
    title_en = replace(replace(replace(title_en, 'JOZEF CARD', 'antwan-card'), 'Jozef Card', 'antwan-card'), 'Extra Store', 'antwan-card')
WHERE lower(title_ar) LIKE '%jozef%' OR lower(title_en) LIKE '%jozef%' OR title_ar LIKE '%Extra Store%' OR title_en LIKE '%Extra Store%';

UPDATE payment_methods
SET addresses_json = replace(replace(addresses_json, 'JOZEF CARD', 'antwan-card'), 'JozefCardDigitalWallet', 'AntwanCardDigitalWallet')
WHERE addresses_json LIKE '%JOZEF CARD%' OR addresses_json LIKE '%JozefCardDigitalWallet%';

UPDATE social_links
SET link_url = replace(replace(link_url, 'jozefcard_support', 'antwancard_support'), 'jozefcard_channel', 'antwancard_channel')
WHERE lower(link_url) LIKE '%jozefcard%';

INSERT INTO settings (key, value) VALUES ('antwan_card_rebrand_v4', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('antwan_card_owner_v4', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('dark_purple_theme_v1', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';

INSERT INTO settings (key, value) VALUES ('dark_purple_theme_v2', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
