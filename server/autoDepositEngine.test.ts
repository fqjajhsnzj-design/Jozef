import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jozef-auto-deposit-sandbox-test-'));
process.env.DB_PATH = path.join(tempDbDir, 'test.db');
delete process.env.AUTO_DEPOSIT_SIMULATION_MODE;
delete process.env.AUTO_DEPOSIT_SIMULATION_LOCKED;

const { db, initializeDatabase } = await import('./db.ts');
const {
  cleanupAutoDepositSandboxData,
  getAutoDepositSandboxConfig,
  getAutoDepositSandboxStats,
  listAutoDepositTestRuns,
  runAutoDepositTestSuite,
  saveAutoDepositSandboxConfig,
  simulateSingleAutoDeposit,
} = await import('./autoDepositEngine.ts');

initializeDatabase();

// Guard: verify Dry-Run / Sandbox mode NEVER performs outbound network requests!
const originalGlobalFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  throw new Error(`Unexpected outbound fetch during Dry-Run test: ${url}`);
}) as typeof fetch;

test.after(() => {
  globalThis.fetch = originalGlobalFetch;
  delete process.env.AUTO_DEPOSIT_SIMULATION_MODE;
  delete process.env.AUTO_DEPOSIT_SIMULATION_LOCKED;
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDbDir, { recursive: true, force: true });
});

function createSandboxTestUser(username: string, initialRealBalance = 123.45) {
  const res = db
    .prepare(
      `INSERT INTO users (username, email, full_name, password_hash, role, balance_usd, sandbox_balance_usd, is_active)
       VALUES (?, ?, ?, 'hash', 'user', ?, 0, 1)`
    )
    .run(username, `${username}@example.com`, `Test ${username}`, initialRealBalance);
  return Number(res.lastInsertRowid);
}

test('sandbox config defaults to disabled in production and enforces env lock', () => {
  const initialCfg = getAutoDepositSandboxConfig();
  assert.equal(initialCfg.enabled, false);
  assert.equal(initialCfg.env_forced, false);
  assert.equal(initialCfg.env_locked, false);

  const enabledCfg = saveAutoDepositSandboxConfig(true);
  assert.equal(enabledCfg.enabled, true);

  process.env.AUTO_DEPOSIT_SIMULATION_LOCKED = '1';
  const lockedCfg = getAutoDepositSandboxConfig();
  assert.equal(lockedCfg.env_locked, true);
  assert.equal(lockedCfg.enabled, false);
  assert.throws(() => saveAutoDepositSandboxConfig(true), /AUTO_DEPOSIT_SIMULATION_LOCKED/);

  delete process.env.AUTO_DEPOSIT_SIMULATION_LOCKED;
  const disabledCfg = saveAutoDepositSandboxConfig(false);
  assert.equal(disabledCfg.enabled, false);
});

test('runAutoDepositTestSuite passes all 4 scenarios for Syriatel Cash (SYP) with zero real-balance mutation', async () => {
  const userId = createSandboxTestUser('syriatel_tester', 250.5);

  const report = await runAutoDepositTestSuite({
    triggeredByUserId: userId,
    targetUserId: userId,
    providerPreset: 'syriatel',
  });

  assert.equal(report.overall_status, 'passed');
  assert.equal(report.passed_count, 4);
  assert.equal(report.failed_count, 0);
  assert.equal(report.steps.length, 4);
  for (const step of report.steps) {
    assert.equal(step.passed, true, `Step ${step.id} failed: ${step.reason}`);
    assert.equal(step.audit.realBalanceBefore, 250.5);
    assert.equal(step.audit.realBalanceAfter, 250.5);
  }

  const userRow = db
    .prepare('SELECT balance_usd, sandbox_balance_usd FROM users WHERE id = ?')
    .get(userId) as { balance_usd: number; sandbox_balance_usd: number };
  assert.equal(userRow.balance_usd, 250.5);
  assert.ok(userRow.sandbox_balance_usd > 0);

  // Confirm all created deposit/ledger/lock rows are strictly tagged is_test = 1
  const nonTestDeposits = (
    db.prepare('SELECT COUNT(*) as c FROM deposits WHERE user_id = ? AND COALESCE(is_test, 0) = 0').get(userId) as {
      c: number;
    }
  ).c;
  assert.equal(nonTestDeposits, 0);

  const testDeposits = (
    db.prepare('SELECT COUNT(*) as c FROM deposits WHERE user_id = ? AND is_test = 1').get(userId) as { c: number }
  ).c;
  assert.ok(testDeposits >= 4);

  const savedRuns = listAutoDepositTestRuns(5);
  assert.ok(savedRuns.some((r) => r.run_id === report.run_id && r.overall_status === 'passed'));
});

test('runAutoDepositTestSuite passes all 4 scenarios for Sham Cash (USD) and custom DB payment method', async () => {
  const userId = createSandboxTestUser('sham_tester', 77.77);

  const shamReport = await runAutoDepositTestSuite({
    triggeredByUserId: userId,
    targetUserId: userId,
    providerPreset: 'shamcash',
  });
  assert.equal(shamReport.overall_status, 'passed');
  assert.equal(shamReport.passed_count, 4);

  const customMethodRes = db
    .prepare(
      `INSERT INTO payment_methods (
        name_ar, name_en, deposit_type, currency_code, min_amount_usd, max_amount_usd,
        fee_percent, sam_provider, sam_wallet_id, sam_verify_mode, required_fields_json, is_active
      ) VALUES (?, ?, 'automatic', 'USD', 5, 1000, 3.25, 'shamcash', 'wallet_test_99', 'transaction', ?, 1)`
    )
    .run(
      'شام كاش مخصص',
      'Custom Sham Cash',
      JSON.stringify([{ key: 'sender', label: 'حساب المرسل', type: 'text', required: true }])
    );
  const methodId = Number(customMethodRes.lastInsertRowid);

  const dbMethodReport = await runAutoDepositTestSuite({
    triggeredByUserId: userId,
    targetUserId: userId,
    methodId,
  });
  assert.equal(dbMethodReport.overall_status, 'passed');
  assert.equal(dbMethodReport.method_id, methodId);

  const userRow = db.prepare('SELECT balance_usd FROM users WHERE id = ?').get(userId) as { balance_usd: number };
  assert.equal(userRow.balance_usd, 77.77);
});

test('simulateSingleAutoDeposit enforces commission math, 409 duplicate lock, and safe mismatch rejection', async () => {
  const userId = createSandboxTestUser('single_sim_user', 50);

  // 1. Valid Syriatel Cash simulation: 135,000 SYP (@ 13500 SYP/USD = $10 gross, 2% fee = -$0.20, net = +$9.80)
  const okRes = await simulateSingleAutoDeposit({
    userId,
    providerPreset: 'syriatel',
    referenceCode: 'SIM-SINGLE-001',
    localAmount: 135000,
    sender: '0933001122',
    outcomeMode: 'match',
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 201);
  assert.equal(okRes.isTest, true);
  assert.equal(okRes.audit.grossAmountUsd, 10);
  assert.equal(okRes.audit.feePercent, 2);
  assert.equal(okRes.audit.feeAmountUsd, 0.2);
  assert.equal(okRes.audit.netAmountUsd, 9.8);
  assert.equal(okRes.audit.balanceAfter - okRes.audit.balanceBefore, 9.8);
  assert.equal(okRes.audit.realBalanceAfter, 50);

  // 2. Duplicate replay must return 409 ALREADY_VERIFIED and $0 delta
  const dupRes = await simulateSingleAutoDeposit({
    userId,
    providerPreset: 'syriatel',
    referenceCode: 'SIM-SINGLE-001',
    localAmount: 135000,
    sender: '0933001122',
    outcomeMode: 'match',
  });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.code, 'ALREADY_VERIFIED');
  assert.equal(dupRes.audit.balanceAfter, dupRes.audit.balanceBefore);

  // 3. Mismatch modes reject safely with zero balance impact
  for (const mode of ['missing_ref', 'amount_mismatch', 'currency_mismatch', 'outgoing_dir'] as const) {
    const errRes = await simulateSingleAutoDeposit({
      userId,
      providerPreset: 'shamcash',
      referenceCode: `SIM-ERR-${mode}`,
      localAmount: 20,
      sender: 'sham_tester',
      outcomeMode: mode,
    });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.status, 400);
    assert.equal(errRes.audit.balanceAfter, errRes.audit.balanceBefore);
    assert.equal(errRes.audit.realBalanceAfter, 50);
  }
});

test('cleanupAutoDepositSandboxData removes only test rows and preserves real deposits and balances', async () => {
  const userId = createSandboxTestUser('cleanup_check_user', 100);

  // Insert one real (is_test = 0) deposit
  db.prepare(
    `INSERT INTO deposits (user_id, payment_method, amount_usd, reference_code, status, is_test)
     VALUES (?, 'USDT Real', 100, 'REAL-TX-9999', 'approved', 0)`
  ).run(userId);

  // Generate sandbox test rows
  await simulateSingleAutoDeposit({
    userId,
    providerPreset: 'shamcash',
    referenceCode: 'SIM-CLEANUP-001',
    localAmount: 10,
    outcomeMode: 'match',
  });

  const beforeStats = getAutoDepositSandboxStats();
  assert.ok(beforeStats.test_deposits_count >= 1);
  assert.ok(beforeStats.total_sandbox_balance_usd > 0);

  const cleaned = cleanupAutoDepositSandboxData({ clearRuns: false });
  assert.equal(cleaned.ok, true);
  assert.ok(cleaned.deleted_deposits >= 1);
  assert.ok(cleaned.deleted_locks >= 1);

  const afterStats = getAutoDepositSandboxStats();
  assert.equal(afterStats.test_deposits_count, 0);
  assert.equal(afterStats.test_wallet_tx_count, 0);
  assert.equal(afterStats.test_locks_count, 0);
  assert.equal(afterStats.total_sandbox_balance_usd, 0);

  // Real deposit & real balance untouched!
  const realDep = db
    .prepare("SELECT id FROM deposits WHERE reference_code = 'REAL-TX-9999' AND COALESCE(is_test, 0) = 0")
    .get();
  assert.ok(realDep);
  const realUser = db.prepare('SELECT balance_usd, sandbox_balance_usd FROM users WHERE id = ?').get(userId) as {
    balance_usd: number;
    sandbox_balance_usd: number;
  };
  assert.equal(realUser.balance_usd, 100);
  assert.equal(realUser.sandbox_balance_usd, 0);

  // Clearing test runs clears auto_deposit_test_runs as well
  const clearedAll = cleanupAutoDepositSandboxData({ clearRuns: true });
  assert.ok(clearedAll.deleted_test_runs >= 1);
  assert.equal(getAutoDepositSandboxStats().test_runs_count, 0);
});
