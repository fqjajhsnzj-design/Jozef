-- JOZEF CARD — Update Google OAuth Web Client ID in D1 settings for existing & fresh databases

INSERT INTO settings (key, value)
VALUES ('google_client_id', '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;

INSERT INTO settings (key, value)
VALUES ('google_oauth_client_v2', '1')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;
