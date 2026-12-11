-- Create verified_deposit_transactions lock table for atomic anti-duplicate deposit verification
CREATE TABLE IF NOT EXISTS verified_deposit_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_ref TEXT NOT NULL,
  sam_tx_id TEXT NOT NULL DEFAULT '',
  deposit_method_id INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL,
  deposit_id INTEGER,
  original_amount REAL NOT NULL DEFAULT 0.0,
  currency TEXT NOT NULL DEFAULT 'USD',
  fee_percent REAL NOT NULL DEFAULT 0.0,
  fee_amount_usd REAL NOT NULL DEFAULT 0.0,
  net_amount_usd REAL NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'verified',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(transaction_ref, deposit_method_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_verified_tx_sam_tx_unique
  ON verified_deposit_transactions(sam_tx_id) WHERE sam_tx_id != '';
CREATE INDEX IF NOT EXISTS idx_verified_tx_ref_lookup
  ON verified_deposit_transactions(transaction_ref);

-- Backfill historical approved automatic/manual deposits with references so they cannot be reused
INSERT OR IGNORE INTO verified_deposit_transactions (
  transaction_ref,
  sam_tx_id,
  deposit_method_id,
  user_id,
  deposit_id,
  original_amount,
  currency,
  fee_percent,
  fee_amount_usd,
  net_amount_usd,
  status,
  created_at
)
SELECT
  COALESCE(NULLIF(TRIM(reference_code), ''), NULLIF(TRIM(sam_tx_id), ''), 'dep-' || id),
  COALESCE(TRIM(sam_tx_id), ''),
  COALESCE(deposit_method_id, 0),
  user_id,
  id,
  CASE WHEN local_amount > 0 THEN local_amount ELSE COALESCE(gross_amount_usd, amount_usd, 0) END,
  COALESCE(NULLIF(TRIM(deposit_currency), ''), 'USD'),
  COALESCE(fee_percent, 0),
  COALESCE(fee_amount_usd, 0),
  COALESCE(amount_usd, 0),
  'verified',
  created_at
FROM deposits
WHERE status = 'approved'
  AND (COALESCE(TRIM(sam_tx_id), '') != '' OR COALESCE(TRIM(reference_code), '') != '');
