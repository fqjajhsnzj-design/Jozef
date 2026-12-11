-- Replace legacy @Samer_Support handle with @jozef_card7 in existing D1 Terms & Conditions rows without overwriting custom admin edits
UPDATE settings
SET value = replace(value, '@Samer_Support', '@jozef_card7')
WHERE key IN ('terms_ar', 'terms_en')
  AND value LIKE '%@Samer_Support%';

INSERT INTO settings (key, value) VALUES ('jozef_terms_support_v7', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
