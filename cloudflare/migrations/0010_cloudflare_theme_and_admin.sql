-- JOZEF CARD — Cloudflare D1 Idempotent Theme, Google OAuth & Store Defaults Migration
-- Safe to run on both fresh and existing D1 databases without breaking schema columns.

INSERT OR IGNORE INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD');
INSERT OR IGNORE INTO settings (key, value) VALUES ('default_theme', 'light');
INSERT OR IGNORE INTO settings (key, value) VALUES ('home_columns', '4');
INSERT OR IGNORE INTO settings (key, value) VALUES ('floating_social_enabled', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES (
  'google_client_id',
  '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com'
);

INSERT OR IGNORE INTO settings (key, value) VALUES (
  'theme_colors_json',
  '{"primary":"#312E81","accent":"#6D28D9","balance":"#059669","background":"#F5F3FF","surface":"#FFFFFF","card":"#FAF9FF","border":"#DDD6FE","outline":"#8B5CF6","text":"#0F172A","muted_text":"#475569","button_bg":"#6D28D9","button_text":"#FFFFFF","category_title":"#1E1B4B","product_title":"#1E1B4B","product_price":"#4C1D95","spinner_arc":"#6D28D9","spinner_gem":"#8B5CF6"}'
);

INSERT OR IGNORE INTO settings (key, value) VALUES (
  'card_layout_json',
  '{"categories":{"cols_desktop":4,"cols_mobile":2,"shape":"1:1"},"products":{"cols_desktop":3,"cols_mobile":1,"shape":"16:9"}}'
);

-- If google_client_id row existed empty, fill with configured Web Client ID
UPDATE settings
SET value = '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com'
WHERE key = 'google_client_id' AND trim(value) = '';
