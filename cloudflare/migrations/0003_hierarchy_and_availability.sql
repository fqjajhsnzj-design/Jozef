-- JOZEF CARD Migration 0003: Hierarchical Games Catalog & Product Availability
-- Run on Cloudflare D1 with:
--   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/migrations/0003_hierarchy_and_availability.sql

-- 1. Product availability flag (1 = available for purchase, 0 = unavailable / out of stock)
ALTER TABLE products ADD COLUMN is_available INTEGER NOT NULL DEFAULT 1;

-- 2. Upgrade existing game covers to dedicated high-resolution artwork
UPDATE categories
SET image_url = '/src/assets/images/game_pubg_mobile_1795205768123.jpg'
WHERE slug = 'games-pubg'
  AND (image_url = '' OR image_url LIKE '%slider_gaming_vault%');

UPDATE categories
SET image_url = '/src/assets/images/game_free_fire_1795205768607.jpg'
WHERE slug = 'games-freefire'
  AND (image_url = '' OR image_url LIKE '%slider_gaming_vault%');

-- 3. Insert additional global games / subcategories under the main "games" category
INSERT OR IGNORE INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
SELECT 'games-jawaker', id, 'جواكر (Jawaker)', 'Jawaker', 'شحن توكنز جواكر وباقات الباشا فوراً بالمعرف', 'Instant Jawaker Tokens & VIP Basha packages', 'gamepad', '/src/assets/images/game_jawaker_club_1795205768745.jpg', 3, 1
FROM categories WHERE slug = 'games' LIMIT 1;

INSERT OR IGNORE INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
SELECT 'games-mlbb', id, 'موبايل ليجند (Mobile Legends)', 'Mobile Legends', 'شحن الماس موبايل ليجند بالـ ID والسيرفر فوراً', 'Direct Mobile Legends Diamonds top-up via User ID & Zone ID', 'gamepad', '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 4, 1
FROM categories WHERE slug = 'games' LIMIT 1;

INSERT OR IGNORE INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
SELECT 'games-genshin', id, 'جنشن إمباكت (Genshin Impact)', 'Genshin Impact', 'كريستال جنشن إمباكت وبطاقة القمر الشهرية بالـ UID', 'Genshin Impact Genesis Crystals & Welkin Moon via UID', 'gamepad', '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 5, 1
FROM categories WHERE slug = 'games' LIMIT 1;

INSERT OR IGNORE INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
SELECT 'games-roblox', id, 'روبلوكس (Roblox)', 'Roblox', 'شحن رصيد روبوكس رسمي بجميع الفئات والباقات', 'Official Roblox Robux gift cards & direct packages', 'gamepad', '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 6, 1
FROM categories WHERE slug = 'games' LIMIT 1;

INSERT OR IGNORE INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
SELECT 'games-ludo', id, 'لودو كلوب (Ludo Club)', 'Ludo Club', 'شحن كوينز وكاش لودو كلوب مباشرة بالمعرف', 'Ludo Club Coins & Cash direct Player ID recharge', 'gamepad', '/src/assets/images/game_jawaker_club_1795205768745.jpg', 7, 1
FROM categories WHERE slug = 'games' LIMIT 1;

-- 4. Assign cover artwork to existing PUBG & Free Fire packages if empty
UPDATE products
SET image_url = '/src/assets/images/game_pubg_mobile_1795205768123.jpg'
WHERE category_id = (SELECT id FROM categories WHERE slug = 'games-pubg' LIMIT 1)
  AND (image_url IS NULL OR image_url = '');

UPDATE products
SET image_url = '/src/assets/images/game_free_fire_1795205768607.jpg'
WHERE category_id = (SELECT id FROM categories WHERE slug = 'games-freefire' LIMIT 1)
  AND (image_url IS NULL OR image_url = '');

-- 5. Expanded PUBG Mobile packages (3850 UC, 8100 UC)
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'PUBG Mobile — 3850 UC', 'PUBG Mobile — 3850 UC', 'حزمة 3850 شدة ببجي موبايل العالمية شحن مباشر بالمعرف', 'Global 3850 UC direct PUBG Mobile Player ID top-up', 48.50, 41.25, '/src/assets/images/game_pubg_mobile_1795205768123.jpg', 1, 5, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"مثال: 5123456789","placeholder_en":"e.g. 5123456789","required":true,"type":"text"}]', 'فوري (1-3 دقائق)', 'Instant (1-3 mins)', 1, 1, 1
FROM categories c WHERE c.slug = 'games-pubg' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'PUBG Mobile — 3850 UC');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'PUBG Mobile — 8100 UC', 'PUBG Mobile — 8100 UC', 'حزمة 8100 شدة ببجي موبايل الكبيرة مع البونص الكامل', 'Large 8100 UC global PUBG Mobile top-up with full bonus', 95.00, 81.00, '/src/assets/images/game_pubg_mobile_1795205768123.jpg', 1, 3, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"مثال: 5123456789","placeholder_en":"e.g. 5123456789","required":true,"type":"text"}]', 'فوري (1-3 دقائق)', 'Instant (1-3 mins)', 1, 1, 1
FROM categories c WHERE c.slug = 'games-pubg' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'PUBG Mobile — 8100 UC');

-- 6. Free Fire expanded packages
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Free Fire — 1060 Diamonds', 'Free Fire — 1060 Diamonds', 'شحن 1060 جوهرة فري فاير بالمعرف فوراً للنسخة العالمية', 'Instant 1060 Free Fire Diamonds direct ID recharge', 9.80, 8.40, '/src/assets/images/game_free_fire_1795205768607.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"مثال: 2145908123","placeholder_en":"e.g. 2145908123","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-freefire' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Free Fire — 1060 Diamonds');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Free Fire — 2200 Diamonds', 'Free Fire — 2200 Diamonds', 'شحن 2200 جوهرة فري فاير مع بونص الشحن المباشر', '2200 Free Fire Diamonds direct recharge with bonus', 19.50, 16.80, '/src/assets/images/game_free_fire_1795205768607.jpg', 1, 5, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"مثال: 2145908123","placeholder_en":"e.g. 2145908123","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-freefire' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Free Fire — 2200 Diamonds');

-- 7. Jawaker packages
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'جواكر — 10,000 توكنز', 'Jawaker — 10,000 Tokens', 'شحن 10,000 توكنز جواكر مباشر برقم اللاعب', 'Direct 10,000 Jawaker Tokens top-up via Player Number', 1.90, 1.60, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 1, 20, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"رقم اللاعب في جواكر","label_en":"Jawaker Player ID","placeholder_ar":"رقم المعرف", "placeholder_en":"Player Number","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-jawaker' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Jawaker — 10,000 Tokens');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'جواكر — 50,000 توكنز', 'Jawaker — 50,000 Tokens', 'حزمة 50,000 توكنز جواكر بأفضل سعر وتسليم فوري', '50,000 Jawaker Tokens pack with instant delivery', 8.90, 7.60, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"رقم اللاعب في جواكر","label_en":"Jawaker Player ID","placeholder_ar":"رقم المعرف","placeholder_en":"Player Number","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-jawaker' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Jawaker — 50,000 Tokens');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'جواكر — عضوية الباشا الشهرية', 'Jawaker — Basha Monthly VIP', 'تفعيل اشتراك الباشا الشهري على حسابك في جواكر', 'Activate Jawaker Basha Monthly VIP on your account', 12.50, 10.60, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 1, 5, 'اشتراك', 'Subscription', '[{"key":"player_id","label_ar":"رقم اللاعب في جواكر","label_en":"Jawaker Player ID","placeholder_ar":"رقم المعرف","placeholder_en":"Player Number","required":true,"type":"text"}]', 'فوري (1-3 دقائق)', 'Instant (1-3 mins)', 1, 1, 1
FROM categories c WHERE c.slug = 'games-jawaker' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Jawaker — Basha Monthly VIP');

-- 8. Mobile Legends packages
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Mobile Legends — 86 Diamonds', 'Mobile Legends — 86 Diamonds', 'شحن 86 جوهرة موبايل ليجند عبر User ID + Zone ID', '86 MLBB Diamonds via User ID & Zone ID', 1.65, 1.40, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 1, 20, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (User ID)","label_en":"User ID","placeholder_ar":"مثال: 123456789","placeholder_en":"e.g. 123456789","required":true,"type":"text"},{"key":"zone_id","label_ar":"رقم السيرفر (Zone ID)","label_en":"Zone ID","placeholder_ar":"مثال: 1234","placeholder_en":"e.g. 1234","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-mlbb' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Mobile Legends — 86 Diamonds');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Mobile Legends — 257 Diamonds', 'Mobile Legends — 257 Diamonds', 'شحن 257 جوهرة موبايل ليجند فوري للحسابات العالمية', '257 MLBB Diamonds instant global top-up', 4.75, 4.05, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (User ID)","label_en":"User ID","placeholder_ar":"مثال: 123456789","placeholder_en":"e.g. 123456789","required":true,"type":"text"},{"key":"zone_id","label_ar":"رقم السيرفر (Zone ID)","label_en":"Zone ID","placeholder_ar":"مثال: 1234","placeholder_en":"e.g. 1234","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-mlbb' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Mobile Legends — 257 Diamonds');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Mobile Legends — 706 Diamonds', 'Mobile Legends — 706 Diamonds', 'شحن 706 جوهرة موبايل ليجند مع بونص إضافي', '706 MLBB Diamonds pack with bonus', 12.40, 10.60, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 1, 5, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (User ID)","label_en":"User ID","placeholder_ar":"مثال: 123456789","placeholder_en":"e.g. 123456789","required":true,"type":"text"},{"key":"zone_id","label_ar":"رقم السيرفر (Zone ID)","label_en":"Zone ID","placeholder_ar":"مثال: 1234","placeholder_en":"e.g. 1234","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-mlbb' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Mobile Legends — 706 Diamonds');

-- 9. Genshin Impact packages
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Genshin Impact — 300 Genesis Crystals', 'Genshin Impact — 300 Genesis Crystals', 'شحن 300 كريستال جنشن إمباكت بالـ UID', '300 Genesis Crystals direct UID top-up', 4.80, 4.10, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"uid","label_ar":"معرف UID + السيرفر","label_en":"UID & Server","placeholder_ar":"مثال: 701234567 (Europe)","placeholder_en":"e.g. 701234567 (Europe)","required":true,"type":"text"}]', 'فوري (1-3 دقائق)', 'Instant (1-3 mins)', 1, 1, 1
FROM categories c WHERE c.slug = 'games-genshin' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Genshin Impact — 300 Genesis Crystals');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Genshin Impact — 980 Genesis Crystals', 'Genshin Impact — 980 Genesis Crystals', 'حزمة 980 كريستال جنشن إمباكت جميع السيرفرات', '980 Genesis Crystals all servers UID top-up', 14.50, 12.40, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 1, 5, 'حزمة', 'Pack', '[{"key":"uid","label_ar":"معرف UID + السيرفر","label_en":"UID & Server","placeholder_ar":"مثال: 701234567 (Europe)","placeholder_en":"e.g. 701234567 (Europe)","required":true,"type":"text"}]', 'فوري (1-3 دقائق)', 'Instant (1-3 mins)', 1, 1, 1
FROM categories c WHERE c.slug = 'games-genshin' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Genshin Impact — 980 Genesis Crystals');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'جنشن إمباكت — بطاقة القمر الشهرية (Welkin Moon)', 'Genshin Impact — Blessing of the Welkin Moon', 'اشتراك بطاقة القمر 30 يوم (300 كريستال + 90 بريموجيم يومياً)', '30-day Welkin Moon pass directly via UID', 4.99, 4.25, '/src/assets/images/game_fantasy_moba_1795205768701.jpg', 1, 3, 'اشتراك', 'Pass', '[{"key":"uid","label_ar":"معرف UID + السيرفر","label_en":"UID & Server","placeholder_ar":"مثال: 701234567 (Europe)","placeholder_en":"e.g. 701234567 (Europe)","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-genshin' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Genshin Impact — Blessing of the Welkin Moon');

-- 10. Roblox packages
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Roblox — 400 Robux', 'Roblox — 400 Robux', 'شحن 400 روبوكس رسمي لمتجر روبلوكس العالمي', 'Official 400 Robux digital top-up', 4.95, 4.20, '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"roblox_user","label_ar":"اسم المستخدم في روبلوكس","label_en":"Roblox Username","placeholder_ar":"@username","placeholder_en":"@username","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-roblox' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Roblox — 400 Robux');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Roblox — 800 Robux', 'Roblox — 800 Robux', 'بطاقة / شحن 800 روبوكس عالمي مباشر', 'Global 800 Robux digital recharge', 9.75, 8.30, '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"roblox_user","label_ar":"اسم المستخدم في روبلوكس","label_en":"Roblox Username","placeholder_ar":"@username","placeholder_en":"@username","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-roblox' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Roblox — 800 Robux');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Roblox — 1700 Robux', 'Roblox — 1700 Robux', 'حزمة 1700 روبوكس بأفضل سعر وشحن فوري', '1700 Robux pack with instant delivery', 19.50, 16.60, '/src/assets/images/game_voxel_roblox_1795205769007.jpg', 1, 5, 'حزمة', 'Pack', '[{"key":"roblox_user","label_ar":"اسم المستخدم في روبلوكس","label_en":"Roblox Username","placeholder_ar":"@username","placeholder_en":"@username","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-roblox' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Roblox — 1700 Robux');

-- 11. Ludo Club packages
INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Ludo Club — 100K Coins', 'Ludo Club — 100K Coins', 'شحن 100 ألف كوينز لودو كلوب عبر المعرف', '100K Ludo Club Coins direct Player ID top-up', 1.50, 1.25, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 1, 20, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"أدخل رقم المعرف","placeholder_en":"Enter Player ID","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-ludo' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Ludo Club — 100K Coins');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Ludo Club — 500K Coins', 'Ludo Club — 500K Coins', 'شحن 500 ألف كوينز لودو كلوب مباشرة', '500K Ludo Club Coins direct top-up', 6.50, 5.50, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 1, 10, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"أدخل رقم المعرف","placeholder_en":"Enter Player ID","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-ludo' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Ludo Club — 500K Coins');

INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, image_url, min_qty, max_qty, unit_label_ar, unit_label_en, required_fields_json, delivery_time_ar, delivery_time_en, is_visible, is_available, is_active)
SELECT c.id, 'Ludo Club — 100 Cash', 'Ludo Club — 100 Cash', 'شحن 100 كاش لودو كلوب فوراً بالمعرف', '100 Ludo Club Cash instant Player ID top-up', 2.25, 1.90, '/src/assets/images/game_jawaker_club_1795205768745.jpg', 1, 20, 'حزمة', 'Pack', '[{"key":"player_id","label_ar":"معرف اللاعب (Player ID)","label_en":"Player ID","placeholder_ar":"أدخل رقم المعرف","placeholder_en":"Enter Player ID","required":true,"type":"text"}]', 'فوري', 'Instant', 1, 1, 1
FROM categories c WHERE c.slug = 'games-ludo' AND NOT EXISTS (SELECT 1 FROM products WHERE name_en = 'Ludo Club — 100 Cash');
