-- Update default store theme palette to Cherry Red (idempotent)
INSERT INTO settings (key, value)
VALUES (
  'theme_colors_json',
  '{"primary":"#881337","accent":"#BE123C","balance":"#059669","background":"#FFF1F2","surface":"#FFFFFF","card":"#FFF8F9","border":"#FECDD3","outline":"#E11D48","text":"#0F172A","muted_text":"#475569","button_bg":"#BE123C","button_text":"#FFFFFF","category_title":"#4C0519","product_title":"#4C0519","product_price":"#9F1239","spinner_arc":"#BE123C","spinner_gem":"#E11D48"}'
)
ON CONFLICT(key) DO UPDATE SET value = excluded.value
WHERE trim(settings.value) = '' OR upper(settings.value) LIKE '%#312E81%' OR upper(settings.value) LIKE '%#0F2A56%';

INSERT INTO settings (key, value) VALUES ('cherry_red_theme_v1', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
