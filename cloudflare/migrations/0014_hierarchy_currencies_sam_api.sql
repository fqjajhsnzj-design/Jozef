-- Migration 0014: Multi-level Hierarchy, Multi-Currency Deposits, & Sam API Auto-Deposits

-- 1. Payment & Deposit Methods: deposit type, currency link, Sam API configuration
ALTER TABLE payment_methods ADD COLUMN deposit_type TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE payment_methods ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE payment_methods ADD COLUMN sam_api_token TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_methods ADD COLUMN sam_wallet_id TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_methods ADD COLUMN sam_provider TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_methods ADD COLUMN sam_verify_mode TEXT NOT NULL DEFAULT 'both';

ALTER TABLE deposit_methods ADD COLUMN deposit_type TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE deposit_methods ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE deposit_methods ADD COLUMN sam_api_token TEXT NOT NULL DEFAULT '';
ALTER TABLE deposit_methods ADD COLUMN sam_wallet_id TEXT NOT NULL DEFAULT '';
ALTER TABLE deposit_methods ADD COLUMN sam_provider TEXT NOT NULL DEFAULT '';
ALTER TABLE deposit_methods ADD COLUMN sam_verify_mode TEXT NOT NULL DEFAULT 'both';

-- 2. Deposits & Wallet Transactions: local currency tracking & Sam API verification metadata
ALTER TABLE deposits ADD COLUMN deposit_currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE deposits ADD COLUMN local_amount REAL NOT NULL DEFAULT 0.0;
ALTER TABLE deposits ADD COLUMN exchange_rate_used REAL NOT NULL DEFAULT 1.0;
ALTER TABLE deposits ADD COLUMN sam_invoice_id TEXT NOT NULL DEFAULT '';
ALTER TABLE deposits ADD COLUMN sam_pay_url TEXT NOT NULL DEFAULT '';
ALTER TABLE deposits ADD COLUMN sam_tx_id TEXT NOT NULL DEFAULT '';
ALTER TABLE deposits ADD COLUMN sam_status TEXT NOT NULL DEFAULT '';

ALTER TABLE wallet_transactions ADD COLUMN deposit_currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE wallet_transactions ADD COLUMN local_amount REAL NOT NULL DEFAULT 0.0;
ALTER TABLE wallet_transactions ADD COLUMN exchange_rate_used REAL NOT NULL DEFAULT 1.0;
ALTER TABLE wallet_transactions ADD COLUMN sam_invoice_id TEXT NOT NULL DEFAULT '';
ALTER TABLE wallet_transactions ADD COLUMN sam_pay_url TEXT NOT NULL DEFAULT '';
ALTER TABLE wallet_transactions ADD COLUMN sam_tx_id TEXT NOT NULL DEFAULT '';
ALTER TABLE wallet_transactions ADD COLUMN sam_status TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_deposits_sam_invoice ON deposits(sam_invoice_id);
CREATE INDEX IF NOT EXISTS idx_deposits_sam_tx ON deposits(sam_tx_id);

-- 3. Ensure integer currencies have 0 decimals by default
UPDATE currencies SET decimals = 0 WHERE code IN ('SYP', 'SYP_admin', '.SYP', 'IQD', '.IQD', 'YER');
