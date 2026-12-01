-- Antwan-card — Migration 0007: Home Columns setting (3, 4, or 5; default 4)
INSERT OR IGNORE INTO settings (key, value) VALUES ('home_columns', '4');
