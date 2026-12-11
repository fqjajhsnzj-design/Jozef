-- Migration 0012: Support Alfaore Store & Multi-Auth Modes for External Providers

ALTER TABLE providers ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'api_token';
ALTER TABLE providers ADD COLUMN auth_config_json TEXT NOT NULL DEFAULT '{}';
