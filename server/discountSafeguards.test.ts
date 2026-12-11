import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jozef-discount-test-'));
const tempDbPath = path.join(tempDbDir, 'test.db');
process.env.DB_PATH = tempDbPath;

const { db, initializeDatabase } = await import('./db.ts');
const {
  SAFE_MAX_INT_QTY,
  computeEffectiveProductPrice,
  getEffectiveProductPrice,
  normalizeProviderCatalogItems,
  normalizeUserDiscountPercent,
  parseProviderContentPayload,
  parseQtyValuesConfig,
  resolveVipPricingContext,
  validateUserDiscountPercentInput,
} = await import('./helpers.ts');
const { runExpressFullProviderPullBatch } = await import('./prompt4Routes.ts');
const {
  PUBLIC_DEPOSIT_NOT_FOUND_AR,
  PUBLIC_DEPOSIT_VERIFIED_AR,
  buildSamApiError,
  calculateDepositCommission,
  fetchSamIncomingTransactions,
  findMatchingSamTransaction,
  getRecentSamVerifyDiagnostics,
  inspectSamTransactionMatch,
  normalizeSamTransactionRef,
  parseDecimal,
  parseSamBalancePayload,
  recordSamVerifyDiagnostic,
  resolveSamProvider,
  resolveShamCashCurrencyId,
  roundDecimal,
  testSamWalletConnection,
} = await import('./samApi.ts');
const {
  getCachedClientApiProducts,
  invalidateClientApiProductsCache,
  resetClientApiRateLimitStoreForTests,
  setCachedClientApiProducts,
} = await import('./clientApiRateLimit.ts');

test.after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDbDir, { recursive: true, force: true });
});

test('validates and normalizes user discount_percent inputs safely', () => {
  assert.equal(normalizeUserDiscountPercent(0), 0);
  assert.equal(normalizeUserDiscountPercent(12.345), 12.35);
  assert.equal(normalizeUserDiscountPercent(-5), 0);
  assert.equal(normalizeUserDiscountPercent(120), 95);

  assert.equal(validateUserDiscountPercentInput(undefined).ok, true);
  assert.equal(validateUserDiscountPercentInput('').ok, true);
  assert.equal(validateUserDiscountPercentInput(15).value, 15);
  assert.equal(validateUserDiscountPercentInput(-1).ok, false);
  assert.equal(validateUserDiscountPercentInput(96).ok, false);
  assert.equal(validateUserDiscountPercentInput('abc').ok, false);
});

test('granting a user discount & VIP tier leaves all products and categories intact and isolates pricing', () => {
  initializeDatabase();

  const initialCatCount = (
    db.prepare('SELECT COUNT(*) as c FROM categories WHERE is_active = 1').get() as { c: number }
  ).c;
  const initialProdCount = (
    db.prepare('SELECT COUNT(*) as c FROM products WHERE is_active = 1').get() as { c: number }
  ).c;
  assert.ok(initialCatCount > 0, 'Should have seeded categories');
  assert.ok(initialProdCount > 0, 'Should have seeded products');

  // Create two test users and a custom VIP tier
  db.prepare(
    `INSERT INTO users (username, email, full_name, password_hash, role, balance_usd, vip_tier_id, discount_percent, is_active)
     VALUES ('disc_target', 'disc_target@example.test', 'Discount Target', 'hash', 'user', 100.0, NULL, 0, 1)`
  ).run();
  db.prepare(
    `INSERT INTO users (username, email, full_name, password_hash, role, balance_usd, vip_tier_id, discount_percent, is_active)
     VALUES ('normal_user', 'normal_user@example.test', 'Normal User', 'hash', 'user', 50.0, NULL, 0, 1)`
  ).run();

  const targetUser = db
    .prepare("SELECT id, balance_usd FROM users WHERE username = 'disc_target'")
    .get() as { id: number; balance_usd: number };
  const normalUser = db
    .prepare("SELECT id, balance_usd, vip_tier_id, discount_percent FROM users WHERE username = 'normal_user'")
    .get() as { id: number; balance_usd: number; vip_tier_id: number | null; discount_percent: number };

  const tierRes = db
    .prepare(
      `INSERT INTO vip_tiers (name_ar, name_en, required_spend_usd, profit_percent, badge_url, is_hidden, is_default)
       VALUES ('VIP خصم اختباري', 'Test Discount VIP', 0, 5, '', 1, 0)`
    )
    .run();
  const customTierId = Number(tierRes.lastInsertRowid);

  const sampleProduct = db
    .prepare('SELECT id, price_usd, cost_usd FROM products WHERE is_active = 1 ORDER BY id ASC LIMIT 1')
    .get() as { id: number; price_usd: number; cost_usd: number };
  assert.ok(sampleProduct);

  // Assign custom VIP tier + 10% direct discount exclusively to targetUser inside a transaction
  db.exec('BEGIN IMMEDIATE');
  db.prepare('UPDATE users SET vip_tier_id = ?, discount_percent = ? WHERE id = ?').run(
    customTierId,
    10,
    targetUser.id
  );
  db.exec('COMMIT');

  // Verify zero products or categories were deleted or modified
  const afterCatCount = (
    db.prepare('SELECT COUNT(*) as c FROM categories WHERE is_active = 1').get() as { c: number }
  ).c;
  const afterProdCount = (
    db.prepare('SELECT COUNT(*) as c FROM products WHERE is_active = 1').get() as { c: number }
  ).c;
  assert.equal(afterCatCount, initialCatCount);
  assert.equal(afterProdCount, initialProdCount);

  const productAfter = db
    .prepare('SELECT id, price_usd, cost_usd FROM products WHERE id = ?')
    .get(sampleProduct.id) as { id: number; price_usd: number; cost_usd: number };
  assert.equal(productAfter.price_usd, sampleProduct.price_usd);

  // Verify normal user still pays exact base price
  assert.equal(
    getEffectiveProductPrice(productAfter, normalUser.vip_tier_id, normalUser.discount_percent),
    sampleProduct.price_usd
  );

  // Verify target user gets dynamic discounted price via O(1) context
  const vipCtx = resolveVipPricingContext(customTierId);
  const priceWithoutDirectDisc = computeEffectiveProductPrice(productAfter, vipCtx, 0);
  const priceWithDirectDisc = computeEffectiveProductPrice(productAfter, vipCtx, 10);
  assert.ok(priceWithDirectDisc < priceWithoutDirectDisc, '10% direct discount must reduce effective price');
  assert.equal(
    priceWithDirectDisc,
    getEffectiveProductPrice(productAfter, customTierId, 10)
  );

  // Verify balances and normal user state untouched
  const reloadedTarget = db
    .prepare('SELECT balance_usd, vip_tier_id, discount_percent FROM users WHERE id = ?')
    .get(targetUser.id) as { balance_usd: number; vip_tier_id: number; discount_percent: number };
  const reloadedNormal = db
    .prepare('SELECT balance_usd, vip_tier_id, discount_percent FROM users WHERE id = ?')
    .get(normalUser.id) as { balance_usd: number; vip_tier_id: number | null; discount_percent: number };
  assert.equal(reloadedTarget.balance_usd, 100.0);
  assert.equal(reloadedTarget.vip_tier_id, customTierId);
  assert.equal(reloadedTarget.discount_percent, 10);
  assert.equal(reloadedNormal.balance_usd, 50.0);
  assert.equal(reloadedNormal.vip_tier_id, null);
  assert.equal(reloadedNormal.discount_percent, 0);
});

test('Client API products cache isolates keys by discount_percent and invalidates cleanly', async () => {
  resetClientApiRateLimitStoreForTests();
  const basePayload = [{ id: 1, price: 10 }];
  const discountedPayload = [{ id: 1, price: 8.5 }];

  await setCachedClientApiProducts(2, basePayload, { discountPercent: 0, nowMs: 1_000_000 });
  await setCachedClientApiProducts(2, discountedPayload, { discountPercent: 15, nowMs: 1_000_000 });

  const hitBase = await getCachedClientApiProducts(2, { discountPercent: 0, nowMs: 1_005_000 });
  const hitDisc = await getCachedClientApiProducts(2, { discountPercent: 15, nowMs: 1_005_000 });
  const missOther = await getCachedClientApiProducts(2, { discountPercent: 20, nowMs: 1_005_000 });

  assert.deepEqual(JSON.parse(hitBase!), basePayload);
  assert.deepEqual(JSON.parse(hitDisc!), discountedPayload);
  assert.equal(missOther, null);

  invalidateClientApiProductsCache();
  assert.equal(await getCachedClientApiProducts(2, { discountPercent: 0, nowMs: 1_006_000 }), null);
  assert.equal(await getCachedClientApiProducts(2, { discountPercent: 15, nowMs: 1_006_000 }), null);
});

test('calculateDepositCommission computes gross, clamped fee, net, and optional bonus accurately', () => {
  const zeroFee = calculateDepositCommission({ grossAmountUsd: 100, feePercent: 0 });
  assert.equal(zeroFee.grossAmountUsd, 100);
  assert.equal(zeroFee.feePercent, 0);
  assert.equal(zeroFee.feeAmountUsd, 0);
  assert.equal(zeroFee.netAmountUsd, 100);
  assert.equal(zeroFee.totalCreditUsd, 100);

  const fivePct = calculateDepositCommission({ grossAmountUsd: 100, feePercent: 5 });
  assert.equal(fivePct.feePercent, 5);
  assert.equal(fivePct.feeAmountUsd, 5);
  assert.equal(fivePct.netAmountUsd, 95);
  assert.equal(fivePct.totalCreditUsd, 95);

  const clampedAndBonus = calculateDepositCommission({
    grossAmountUsd: 200,
    feePercent: 75,
    discountEnabled: true,
    discountPercent: 10,
  });
  assert.equal(clampedAndBonus.feePercent, 50);
  assert.equal(clampedAndBonus.feeAmountUsd, 100);
  assert.equal(clampedAndBonus.netAmountUsd, 100);
  assert.equal(clampedAndBonus.discountAppliedUsd, 10);
  assert.equal(clampedAndBonus.totalCreditUsd, 110);
});

test('resolveSamProvider handles explicit and inferred shamcash/syriatel methods', () => {
  assert.equal(resolveSamProvider({ sam_provider: 'syriatel', name_ar: 'شام كاش' }), 'syriatel');
  assert.equal(resolveSamProvider({ sam_provider: 'shamcash', name_ar: 'سيرياتيل كاش' }), 'shamcash');
  assert.equal(resolveSamProvider({ name_ar: 'سيرياتيل كاش تلقائي', currency_code: 'SYP' }), 'syriatel');
  assert.equal(resolveSamProvider({ currency_code: 'SYP', sam_wallet_id: '0991234567' }), 'syriatel');
  assert.equal(resolveSamProvider({ name_en: 'ShamCash Automatic', currency_code: 'USD' }), 'shamcash');
});

test('parseDecimal accepts decimal points, English commas, Arabic commas, and Arabic-Indic numerals', () => {
  assert.equal(parseDecimal('5.6'), 5.6);
  assert.equal(parseDecimal('5,6'), 5.6);
  assert.equal(parseDecimal('5،6'), 5.6);
  assert.equal(parseDecimal('10.25'), 10.25);
  assert.equal(parseDecimal('10،25'), 10.25);
  assert.equal(parseDecimal('0.5'), 0.5);
  assert.equal(parseDecimal('0,5'), 0.5);
  assert.equal(parseDecimal('٥،٦'), 5.6);
  assert.equal(parseDecimal(' 1,250.75 '), 1250.75);
  assert.equal(parseDecimal('abc'), 0);

  const decimalFee = calculateDepositCommission({ grossAmountUsd: '5,6', feePercent: '3' });
  assert.equal(decimalFee.grossAmountUsd, 5.6);
  assert.equal(decimalFee.feeAmountUsd, 0.168);
  assert.equal(decimalFee.netAmountUsd, 5.432);
  assert.equal(roundDecimal(5.6 * 0.05, 4), 0.28);
});

test('findMatchingSamTransaction matches decimal original amounts within <= 0.0001 tolerance', () => {
  const txs = [
    {
      id: '202235201',
      transactionRef: 'REF-560',
      amount: 5.6,
      currency: 'USD',
      direction: 'in',
      type: 'credit',
      counterparty: 'حسين أحمد يوسف',
      description: '',
      status: 'completed',
      createdAt: '2026-04-30T20:17:29',
      occurredAt: '2026-04-30T20:17:29',
      raw: {},
    },
  ];
  assert.ok(findMatchingSamTransaction(txs, '202235201', '5,60', 'USD'));
  assert.ok(findMatchingSamTransaction(txs, 'REF-560', 5.60005, 'USD'));
  assert.equal(findMatchingSamTransaction(txs, '202235201', 5.605, 'USD'), null);
  assert.equal(findMatchingSamTransaction(txs, '202235201', 5.432, 'USD'), null);
});

test('verified_deposit_transactions blocks reuse of verified reference while failed checks stay unlocked', () => {
  initializeDatabase();

  db.prepare(
    `INSERT OR IGNORE INTO users (username, email, full_name, password_hash, role, balance_usd, is_active)
     VALUES ('dep_lock_user', 'dep_lock@example.test', 'Deposit Lock User', 'hash', 'user', 0.0, 1)`
  ).run();
  const user = db.prepare("SELECT id FROM users WHERE username = 'dep_lock_user'").get() as { id: number };

  // Failed verification never writes to verified_deposit_transactions, so same ref remains retryable
  const preRetry = db
    .prepare("SELECT id FROM verified_deposit_transactions WHERE transaction_ref = 'TX-RETRY-56'")
    .get();
  assert.equal(preRetry, undefined);

  // Successful verification locks atomically inside a transaction
  db.exec('BEGIN IMMEDIATE');
  db.prepare(
    `INSERT INTO verified_deposit_transactions (
      transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
      original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
    ) VALUES ('TX-RETRY-56', 'SAM-9956', 1, ?, 999, 5.6, 'USD', 5, 0.28, 5.32, 'verified')`
  ).run(user.id);
  db.prepare('UPDATE users SET balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?').run(5.32, user.id);
  db.exec('COMMIT');

  // Reusing the exact transactionRef or canonical sam_tx_id fails with unique constraint
  assert.throws(() => {
    db.prepare(
      `INSERT INTO verified_deposit_transactions (
        transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
        original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
      ) VALUES ('TX-RETRY-56', 'OTHER-SAM', 1, ?, 1000, 5.6, 'USD', 0, 0, 5.6, 'verified')`
    ).run(user.id);
  }, /UNIQUE constraint/i);

  assert.throws(() => {
    db.prepare(
      `INSERT INTO verified_deposit_transactions (
        transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
        original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
      ) VALUES ('ALIAS-REF', 'SAM-9956', 2, ?, 1001, 5.6, 'USD', 0, 0, 5.6, 'verified')`
    ).run(user.id);
  }, /UNIQUE constraint/i);

  const afterBalance = (db.prepare('SELECT balance_usd FROM users WHERE id = ?').get(user.id) as { balance_usd: number }).balance_usd;
  assert.equal(afterBalance, 5.32);
});

test('parseSamBalancePayload handles Syriatel and ShamCash balance arrays accurately', () => {
  const syrPayload = [{ currency: 'SYP', amount: 25000, label: null }];
  const syrParsed = parseSamBalancePayload(syrPayload, 'syriatel', 'SYP');
  assert.equal(syrParsed.balance, 25000);
  assert.equal(syrParsed.currency, 'SYP');
  assert.equal(syrParsed.balances.length, 1);

  const shamPayload = [
    { currency: 'USD', amount: 4.1, label: null },
    { currency: 'SYP', amount: 1606.5, label: null },
    { currency: 'EUR', amount: 0, label: null },
  ];
  const shamUsd = parseSamBalancePayload(shamPayload, 'shamcash', 'USD');
  assert.equal(shamUsd.balance, 4.1);
  assert.equal(shamUsd.currency, 'USD');
  assert.equal(shamUsd.balances.length, 3);
  assert.equal(shamUsd.balances[1].amount, 1606.5);

  const shamSyp = parseSamBalancePayload(shamPayload, 'shamcash', 'SYP');
  assert.equal(shamSyp.balance, 1606.5);
  assert.equal(shamSyp.currency, 'SYP');

  const shamEur = parseSamBalancePayload(shamPayload, 'shamcash', 'EUR');
  assert.equal(shamEur.balance, 0);
  assert.equal(shamEur.currency, 'EUR');
});

test('buildSamApiError distinguishes all documented Sam API error codes including 401 WALLET_SESSION_EXPIRED', () => {
  const eMissing = buildSamApiError({ code: 'MISSING_API_KEY' }, 401, '/v1/wallets');
  assert.equal(eMissing.status, 401);
  assert.equal(eMissing.code, 'MISSING_API_KEY');
  assert.match(eMissing.message, /المفتاح مفقود أو غير صالح/);

  const eSession = buildSamApiError({ code: 'WALLET_SESSION_EXPIRED' }, 401, '/v1/wallets/syriatel/0991234567/balance');
  assert.equal(eSession.status, 401);
  assert.equal(eSession.code, 'WALLET_SESSION_EXPIRED');
  assert.match(eSession.message, /انتهت جلسة المحفظة/);

  const eIdent = buildSamApiError({ code: 'INVALID_IDENTIFIER' }, 400);
  assert.equal(eIdent.code, 'INVALID_IDENTIFIER');
  assert.match(eIdent.message, /تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد/);

  const eNotFound = buildSamApiError({ code: 'NOT_FOUND' }, 404);
  assert.equal(eNotFound.code, 'NOT_FOUND');

  const eExpired = buildSamApiError({ code: 'EXPIRED' }, 410);
  assert.equal(eExpired.code, 'EXPIRED');

  const eUpstream = buildSamApiError({ code: 'WALLET_UPSTREAM_ERROR' }, 502);
  assert.equal(eUpstream.code, 'WALLET_UPSTREAM_ERROR');

  const eProv = buildSamApiError({ code: 'PROVIDER_ERROR', message: 'Daily limit reached' }, 502);
  assert.equal(eProv.code, 'PROVIDER_ERROR');
  assert.match(eProv.message, /Daily limit reached/);

  assert.equal(resolveShamCashCurrencyId('USD'), 1);
  assert.equal(resolveShamCashCurrencyId('SYP'), 2);
  assert.equal(resolveShamCashCurrencyId('EUR'), 3);
  assert.equal(resolveShamCashCurrencyId(1), 1);
});

test('verifies transactionRef 600624481852 with amount 5 end-to-end across Sam API, diagnostics, commission, and lock', async () => {
  initializeDatabase();

  const originalFetch = globalThis.fetch;
  const requestedCalls: Array<{ url: string; auth: string | null; xApiKey: string | null }> = [];
  const syriatelPhone = '0991234567';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers || {});
    requestedCalls.push({
      url,
      auth: headers.get('Authorization'),
      xApiKey: headers.get('X-Api-Key'),
    });

    if (url.endsWith(`/v1/wallets/syriatel/${syriatelPhone}/balance`)) {
      return new Response(JSON.stringify([{ currency: 'USD', amount: 120.5, label: null }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.endsWith(`/v1/wallets/syriatel/${syriatelPhone}/transactions?direction=in`)) {
      return new Response(
        JSON.stringify([
          {
            id: '600624481852',
            amount: 5,
            currency: 'USD',
            type: 'credit',
            direction: 'in',
            counterparty: '0998887777',
            status: 'completed',
            occurredAt: '2026-12-10T10:15:00Z',
          },
        ]),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }), { status: 404 });
  }) as typeof fetch;

  try {
    // 1. Whitespace-tolerant normalization keeps 600624481852 canonical
    assert.equal(normalizeSamTransactionRef(' 6006 2448 1852 '), '600624481852');

    // 2. Fetch incoming transactions via /v1/wallets/syriatel/{id}/transactions?direction=in with Bearer + X-Api-Key
    const txs = await fetchSamIncomingTransactions({
      token: 'sam_test_secret_key',
      provider: 'syriatel',
      identifier: syriatelPhone,
      direction: 'in',
    });
    assert.equal(txs.length, 1);
    assert.equal(requestedCalls[0]?.url, `https://www.sam-api.pro/api/v1/wallets/syriatel/${syriatelPhone}/transactions?direction=in`);
    assert.equal(requestedCalls[0]?.auth, 'Bearer sam_test_secret_key');
    assert.equal(requestedCalls[0]?.xApiKey, 'sam_test_secret_key');

    // 3. Mismatch scenarios leave diagnostic details cleanly typed and keep ref UNLOCKED
    const mismatchAmt = inspectSamTransactionMatch(txs, '600624481852', 4.5, 'USD');
    assert.equal(mismatchAmt.matched, null);
    assert.equal(mismatchAmt.reasonCode, 'AMOUNT_MISMATCH');

    const mismatchCurr = inspectSamTransactionMatch(txs, '600624481852', 5, 'SYP');
    assert.equal(mismatchCurr.matched, null);
    assert.equal(mismatchCurr.reasonCode, 'CURRENCY_MISMATCH');

    const missingRef = inspectSamTransactionMatch(txs, '999999999999', 5, 'USD');
    assert.equal(missingRef.matched, null);
    assert.equal(missingRef.reasonCode, 'TX_REF_NOT_FOUND');

    const emptyFeed = inspectSamTransactionMatch([], '600624481852', 5, 'USD');
    assert.equal(emptyFeed.matched, null);
    assert.equal(emptyFeed.reasonCode, 'NO_INCOMING_TRANSACTIONS');

    // Public message stays strict & Sam-API-free
    assert.equal(PUBLIC_DEPOSIT_NOT_FOUND_AR, 'لم نعثر على العملية، يرجى التأكد من رقم العملية والمبلغ المحوّل');
    assert.equal(PUBLIC_DEPOSIT_VERIFIED_AR, 'تم التحقق من العملية وإضافة الرصيد إلى محفظتك بنجاح');
    assert.equal(/sam/i.test(PUBLIC_DEPOSIT_NOT_FOUND_AR), false);

    // 4. Exact match with whitespace / decimal representation succeeds and computes commission on full 5
    const exactMatch = inspectSamTransactionMatch(txs, ' 6006 2448 1852 ', '5,00', 'USD');
    assert.ok(exactMatch.matched);
    assert.equal(exactMatch.reasonCode, 'MATCHED');
    assert.equal(exactMatch.matched.amount, 5);

    const comm = calculateDepositCommission({ grossAmountUsd: 5, feePercent: 4 });
    assert.equal(comm.grossAmountUsd, 5);
    assert.equal(comm.feeAmountUsd, 0.2);
    assert.equal(comm.netAmountUsd, 4.8);

    // 5. Diagnostic log recording + testSamWalletConnection probe report
    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/verify',
      provider: 'syriatel',
      identifier: syriatelPhone,
      methodId: 1,
      transactionRef: '600624481852',
      expectedAmount: 5,
      expectedCurrency: 'USD',
      outcome: 'matched',
      reasonCode: exactMatch.reasonCode,
      reasonText: exactMatch.reasonText,
      txCount: exactMatch.txCount,
      netAmountUsd: comm.netAmountUsd,
    });
    const recentLogs = getRecentSamVerifyDiagnostics(5);
    assert.ok(recentLogs.some((l) => l.transactionRef === '600624481852' && l.reasonCode === 'MATCHED'));

    const report = await testSamWalletConnection({
      token: 'sam_test_secret_key',
      provider: 'syriatel',
      identifier: syriatelPhone,
      preferredCurrency: 'USD',
      transactionRef: '600624481852',
      expectedAmount: 5,
      feePercent: 4,
    });
    assert.equal(report.ok, true);
    assert.equal(report.verification_probe?.matched, true);
    assert.equal(report.verification_probe?.reasonCode, 'MATCHED');
    assert.equal(report.verification_probe?.commissionPreview?.netAmountUsd, 4.8);
    assert.ok(Array.isArray(report.recent_verify_logs) && report.recent_verify_logs.length >= 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Full Provider Pull preserves hierarchy, sort_order, required_fields, API binding, and deduplicates on re-pull', async () => {
  await initializeDatabase();

  const provRes = db
    .prepare(
      `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes)
       VALUES (?, ?, ?, 'generic_json', 'bearer', '{}', 1, '')`
    )
    .run('Mock Provider', 'https://mock-provider.example.com', 'tok_mock_123');
  const providerId = Number(provRes.lastInsertRowid);
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  };

  let priceMultiplier = 1;
  const mockFetchContent = async (
    _p: unknown,
    rawCategoryId: string | number
  ) => {
    const categoryId = String(rawCategoryId);
    if (categoryId === '0') {
      return {
        categories: [
          {
            id: 'cat-games',
            parent_id: '',
            name: 'ألعاب المزود التجريبي',
            name_en: 'Mock Provider Games',
            image_url: 'https://cdn.example.com/games.png',
            sort_order: 2,
          },
        ],
        products: [],
      };
    }
    if (categoryId === 'cat-games') {
      return {
        categories: [
          {
            id: 'cat-pubg',
            parent_id: 'cat-games',
            name: 'ببجي التجريبية',
            name_en: 'Mock PUBG Mobile',
            image_url: 'https://cdn.example.com/pubg.png',
            sort_order: 5,
          },
        ],
        products: [],
      };
    }
    if (categoryId === 'cat-pubg') {
      return {
        categories: [],
        products: normalizeProviderCatalogItems([
          {
            id: 'PUBG-60',
            name: '60 شدة ببجي',
            name_ar: '60 شدة ببجي',
            name_en: 'PUBG 60 UC',
            price: 0.9 * priceMultiplier,
            min_qty: 1,
            max_qty: 10,
            sort_order: 3,
            available: true,
            params: ['player_id', { name: 'zone_id', label: 'معرف السيرفر', required: true }],
          },
          {
            id: 'PUBG-325',
            name: '325 شدة ببجي',
            name_ar: '325 شدة ببجي',
            name_en: 'PUBG 325 UC',
            price: 4.5 * priceMultiplier,
            min_qty: 1,
            max_qty: 5,
            sort_order: 8,
            available: true,
            required_fields: [{ name: 'player_id', label: 'ايدي اللاعب', type: 'text', required: true }],
          },
        ]),
      };
    }
    return { categories: [], products: [] };
  };

  const batch1 = await runExpressFullProviderPullBatch(
    prov,
    { profit_percent: 10, parent_category_id: null },
    { fetchContent: mockFetchContent }
  );
  assert.equal(batch1.categories_created, 1);
  assert.equal(batch1.discovered_children.length, 1);
  assert.equal(batch1.discovered_children[0].external_id, 'cat-games');

  const batch2 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: batch1.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(batch2.categories_created, 1);
  assert.equal(batch2.discovered_children.length, 1);
  assert.equal(batch2.discovered_children[0].external_id, 'cat-pubg');

  const batch3 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: batch2.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(batch3.products_imported, 2);
  assert.equal(batch3.done, true);

  const gamesCat = db
    .prepare('SELECT id, parent_id, sort_order, external_category_id FROM categories WHERE external_provider_id = ? AND external_category_id = ?')
    .get(providerId, 'cat-games') as { id: number; parent_id: number | null; sort_order: number; external_category_id: string };
  assert.equal(gamesCat.parent_id, null);
  assert.equal(gamesCat.sort_order, 2);

  const pubgCat = db
    .prepare('SELECT id, parent_id, sort_order FROM categories WHERE external_provider_id = ? AND external_category_id = ?')
    .get(providerId, 'cat-pubg') as { id: number; parent_id: number | null; sort_order: number };
  assert.equal(pubgCat.parent_id, gamesCat.id);
  assert.equal(pubgCat.sort_order, 5);

  const prod60 = db
    .prepare('SELECT * FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(providerId, 'PUBG-60') as {
    category_id: number;
    product_type: string;
    provider_id: number;
    provider_name: string;
    provider_product_code: string;
    cost_usd: number;
    price_usd: number;
    sort_order: number;
    required_fields_json: string;
  };
  assert.equal(prod60.category_id, pubgCat.id);
  assert.equal(prod60.product_type, 'api');
  assert.equal(prod60.provider_id, providerId);
  assert.equal(prod60.provider_name, 'Mock Provider');
  assert.equal(prod60.cost_usd, 0.9);
  assert.equal(Number(prod60.price_usd.toFixed(4)), 0.99);
  assert.equal(prod60.sort_order, 3);
  const parsedFields = JSON.parse(prod60.required_fields_json) as Array<{ key: string; required: boolean }>;
  assert.equal(parsedFields.length, 2);
  assert.equal(parsedFields[0].key, 'player_id');
  assert.equal(parsedFields[1].key, 'zone_id');

  // Re-pull with updated price should update in place with zero duplicates
  priceMultiplier = 2;
  const repull1 = await runExpressFullProviderPullBatch(prov, { profit_percent: 10 }, { fetchContent: mockFetchContent });
  assert.equal(repull1.categories_updated, 1);
  assert.equal(repull1.categories_created, 0);
  const repull2 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: repull1.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  const repull3 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: repull2.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(repull3.products_updated, 2);
  assert.equal(repull3.products_imported, 0);

  const countRow = db
    .prepare('SELECT COUNT(*) as cnt FROM products WHERE provider_id = ? AND is_active = 1')
    .get(providerId) as { cnt: number };
  assert.equal(countRow.cnt, 2);

  const updatedProd60 = db
    .prepare('SELECT cost_usd, price_usd FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(providerId, 'PUBG-60') as { cost_usd: number; price_usd: number };
  assert.equal(updatedProd60.cost_usd, 1.8);
  assert.equal(Number(updatedProd60.price_usd.toFixed(4)), 1.98);
});

test('Full Provider Pull flat fallback splits nested category paths and normalizes custom input fields', async () => {
  await initializeDatabase();

  const normalized = normalizeProviderCatalogItems([
    {
      id: 'FLAT-1',
      name: 'شحن تيك توك 100 عملة',
      category: 'تطبيقات > تيك توك > عملات',
      price: 1.2,
      sort_order: 7,
      fields: [{ name: 'username', label: 'اسم المستخدم', required: true }],
    },
  ]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].sort_order, 7);
  assert.equal(Array.isArray(normalized[0].required_fields), true);

  const provRes = db
    .prepare(
      `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes)
       VALUES (?, ?, ?, 'generic_json', 'bearer', '{}', 1, '')`
    )
    .run('Flat Provider', 'https://flat-provider.example.com', 'tok_flat');
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(provRes.lastInsertRowid)) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
  };

  const res = await runExpressFullProviderPullBatch(
    prov,
    { use_flat_fallback: true, profit_percent: 25 },
    { fetchCatalog: async () => normalized }
  );
  assert.equal(res.done, true);
  assert.equal(res.categories_created, 3);
  assert.equal(res.products_imported, 1);

  const prod = db
    .prepare('SELECT * FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(prov.id, 'FLAT-1') as { category_id: number; price_usd: number; required_fields_json: string };
  assert.equal(Number(prod.price_usd.toFixed(2)), 1.5);
  assert.ok(prod.required_fields_json.includes('username'));

  const leafCat = db.prepare('SELECT parent_id, name_ar FROM categories WHERE id = ?').get(prod.category_id) as {
    parent_id: number | null;
    name_ar: string;
  };
  assert.equal(leafCat.name_ar, 'عملات');
  assert.ok(leafCat.parent_id);
  const midCat = db.prepare('SELECT parent_id, name_ar FROM categories WHERE id = ?').get(leafCat.parent_id) as {
    parent_id: number | null;
    name_ar: string;
  };
  assert.equal(midCat.name_ar, 'تيك توك');
  assert.ok(midCat.parent_id);
  const rootCat = db.prepare('SELECT parent_id, name_ar FROM categories WHERE id = ?').get(midCat.parent_id) as {
    parent_id: number | null;
    name_ar: string;
  };
  assert.equal(rootCat.name_ar, 'تطبيقات');
  assert.equal(rootCat.parent_id, null);
});

test('Full Provider Pull crawls 4-level provider trees recursively (PHP maps + inline children/services) and preserves instant binding', async () => {
  await initializeDatabase();

  const provRes = db
    .prepare(
      `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes)
       VALUES (?, ?, ?, 'generic_json', 'bearer', '{}', 1, '')`
    )
    .run('So4Shop Style Provider', 'https://so4-style.example.com', 'tok_so4');
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(provRes.lastInsertRowid)) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
  };

  // Level 1 -> Level 2 -> Level 3 -> Level 4 packages (mimicking real PHP object maps + nested children/services)
  const mockFetchContent = async (_p: unknown, rawCatId: string | number) => {
    const cid = String(rawCatId);
    if (cid === '0') {
      return parseProviderContentPayload(
        {
          status: 'OK',
          categories: {
            '10': { id: 10, name: 'قسم الألعاب', sort_order: 1 },
          },
        },
        cid
      );
    }
    if (cid === '10') {
      return parseProviderContentPayload(
        {
          data: {
            subcategories: {
              '20': {
                id: 20,
                name: 'PUBG MOBILE - ببجي موبايل',
                sort_order: 2,
              },
            },
          },
        },
        cid
      );
    }
    if (cid === '20') {
      // Mix of inline Level 4 products + nested subcategory that needs lazy fetch
      return parseProviderContentPayload(
        {
          result: {
            children: [
              {
                id: 30,
                name: 'ببجي شدات فوري',
                sort_order: 1,
                services: [
                  { service_id: 'UC-10', name: '10 شدة روبوت', price: 0.22, sort_order: 1, require_player_id: true },
                  { service_id: 'UC-60', name: '60 شدة روبوت', price: 0.9, sort_order: 2, params: ['player_id'] },
                  { service_id: 'UC-325', name: '325 شدة روبوت', price: 4.4, sort_order: 3, params: ['player_id'] },
                ],
              },
              { id: 31, name: 'عضويات ببجي', sort_order: 2 },
              { id: 32, name: 'عملات wow ببجي', sort_order: 3 },
              { id: 33, name: 'اكواد ببجي', sort_order: 4 },
            ],
          },
        },
        cid
      );
    }
    if (cid === '31') {
      return parseProviderContentPayload({ services: [{ id: 'MEM-PRIME', name: 'عضوية برايم بلس', price: 9.5 }] }, cid);
    }
    if (cid === '32') {
      return parseProviderContentPayload({ packages: [{ id: 'WOW-100', name: '100 عملة WOW', price: 1.5 }] }, cid);
    }
    if (cid === '33') {
      throw new Error('HTTP 404 from leaf');
    }
    return { categories: [], products: [] };
  };

  let queue: Array<{ external_id: string; local_parent_id: number | null; sort_order?: number; depth?: number }> = [
    { external_id: '0', local_parent_id: null, sort_order: 0, depth: 0 },
  ];
  let totalImported = 0;
  let rootCreated = 0;
  let subCreated = 0;
  let maxDepth = 0;

  while (queue.length > 0) {
    const batch = queue.splice(0, 6);
    const res = await runExpressFullProviderPullBatch(
      prov,
      { queue_items: batch, profit_percent: 10 },
      { fetchContent: mockFetchContent }
    );
    totalImported += res.products_imported;
    rootCreated += res.root_categories_created;
    subCreated += res.sub_categories_created;
    if (res.max_depth_reached > maxDepth) maxDepth = res.max_depth_reached;
    queue.push(...res.discovered_children);
  }

  assert.equal(rootCreated, 1);
  assert.equal(subCreated, 5); // PUBG MOBILE + 4 Level-3 categories
  assert.equal(totalImported, 5); // UC-10, UC-60, UC-325, MEM-PRIME, WOW-100 (even though cid 33 threw 404!)
  assert.equal(maxDepth, 3);

  const l1 = db
    .prepare('SELECT id, parent_id FROM categories WHERE external_provider_id = ? AND external_category_id = ?')
    .get(prov.id, '10') as { id: number; parent_id: number | null };
  assert.equal(l1.parent_id, null);
  const l2 = db
    .prepare('SELECT id, parent_id FROM categories WHERE external_provider_id = ? AND external_category_id = ?')
    .get(prov.id, '20') as { id: number; parent_id: number | null };
  assert.equal(l2.parent_id, l1.id);
  const l3Uc = db
    .prepare('SELECT id, parent_id FROM categories WHERE external_provider_id = ? AND external_category_id = ?')
    .get(prov.id, '30') as { id: number; parent_id: number | null };
  assert.equal(l3Uc.parent_id, l2.id);

  const uc60 = db
    .prepare('SELECT category_id, product_type, provider_id, required_fields_json FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(prov.id, 'UC-60') as { category_id: number; product_type: string; provider_id: number; required_fields_json: string };
  assert.equal(uc60.category_id, l3Uc.id);
  assert.equal(uc60.product_type, 'api');
  assert.equal(uc60.provider_id, prov.id);
  assert.ok(uc60.required_fields_json.includes('player_id'));
});

test('Full Provider Pull reconcile_flat grafts missed Level 3/4 packages when /content stops at Level 2', async () => {
  await initializeDatabase();

  const provRes = db
    .prepare(
      `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes)
       VALUES (?, ?, ?, 'generic_json', 'bearer', '{}', 1, '')`
    )
    .run('HalfTree Provider', 'https://halftree.example.com', 'tok_half');
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(provRes.lastInsertRowid)) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
  };

  // Tree stops at Level 2 ('200' = PUBG MOBILE returns empty categories & empty products)
  const mockFetchContent = async (_p: unknown, cid: string | number) => {
    if (String(cid) === '0') {
      return { categories: [{ id: '100', name: 'قسم الألعاب', name_en: 'Games', parent_id: '0', image_url: '', sort_order: 1 }], products: [] };
    }
    if (String(cid) === '100') {
      return { categories: [{ id: '200', name: 'PUBG MOBILE - ببجي موبايل', name_en: 'PUBG', parent_id: '100', image_url: '', sort_order: 1 }], products: [] };
    }
    return { categories: [], products: [] };
  };

  const mockFetchCatalog = async () =>
    normalizeProviderCatalogItems([
      {
        id: 'RECON-UC-60',
        name: '60 شدة ببجي عالمية',
        category_id: '200',
        price: 0.85,
      },
      {
        id: 'RECON-UC-660',
        name: '660 شدة ببجي عالمية',
        category_path: 'قسم الألعاب > PUBG MOBILE - ببجي موبايل > ببجي شدات فوري',
        price: 8.5,
      },
    ]);

  const b1 = await runExpressFullProviderPullBatch(prov, { profit_percent: 10 }, { fetchContent: mockFetchContent });
  const b2 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: b1.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  const b3 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: b2.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(b3.products_imported, 0);

  // Post-BFS reconciliation pass saves the day!
  const rec = await runExpressFullProviderPullBatch(
    prov,
    { reconcile_flat: true, profit_percent: 10 },
    { fetchCatalog: mockFetchCatalog }
  );
  assert.equal(rec.done, true);
  assert.equal(rec.products_imported, 2);

  const pubgCat = db
    .prepare('SELECT id FROM categories WHERE external_provider_id = ? AND external_category_id = ?')
    .get(prov.id, '200') as { id: number };
  const p1 = db
    .prepare('SELECT category_id FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(prov.id, 'RECON-UC-60') as { category_id: number };
  assert.equal(p1.category_id, pubgCat.id);

  const p2 = db
    .prepare('SELECT category_id FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(prov.id, 'RECON-UC-660') as { category_id: number };
  const leaf = db.prepare('SELECT name_ar, parent_id FROM categories WHERE id = ?').get(p2.category_id) as {
    name_ar: string;
    parent_id: number | null;
  };
  assert.equal(leaf.name_ar, 'ببجي شدات فوري');
  assert.equal(leaf.parent_id, pubgCat.id);
});

test('Clamps oversized qty_values/max_qty (> Number.MAX_SAFE_INTEGER) on pull and startup migration to prevent SQLite RangeError', async () => {
  await initializeDatabase();

  // 1. normalizeProviderCatalogItems & parseQtyValuesConfig clamp 100000000000000000 safely
  const items = normalizeProviderCatalogItems([
    {
      id: 'MR7BA-HUGE',
      name: 'MR7BA CHAT',
      price: 0.0001,
      min_qty: '3000000',
      max_qty: '100000000000000000',
      qty_values: { min: '3000000', max: '100000000000000000' },
      sort_order: '999999999999999999',
    },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].min_qty, 3000000);
  assert.equal(items[0].max_qty, SAFE_MAX_INT_QTY);
  assert.equal(items[0].sort_order, 1000000000);

  const parsedRange = parseQtyValuesConfig('{"max":"100000000000000000","min":"3000000"}', 1, 100);
  assert.equal(parsedRange.mode, 'range');
  if (parsedRange.mode === 'range') {
    assert.equal(parsedRange.min, 3000000);
    assert.equal(parsedRange.max, SAFE_MAX_INT_QTY);
  }

  // 2. Full provider pull writes safe clamped values to SQLite and reads cleanly
  const provRes = db
    .prepare(
      `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes)
       VALUES (?, ?, ?, 'generic_json', 'bearer', '{}', 1, '')`
    )
    .run('HugeQty Provider', 'https://hugeqty.example.com', 'tok_huge');
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(provRes.lastInsertRowid)) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
  };

  await runExpressFullProviderPullBatch(
    prov,
    { use_flat_fallback: true, profit_percent: 10 },
    {
      fetchCatalog: async () => items,
    }
  );

  const savedProd = db
    .prepare('SELECT id, min_qty, max_qty, sort_order FROM products WHERE provider_id = ? AND provider_product_code = ?')
    .get(prov.id, 'MR7BA-HUGE') as { id: number; min_qty: number; max_qty: number; sort_order: number };
  assert.equal(savedProd.min_qty, 3000000);
  assert.equal(savedProd.max_qty, SAFE_MAX_INT_QTY);
  assert.equal(savedProd.sort_order, 1000000000);

  // 3. Simulate legacy corrupted DB row with 64-bit integer 100000000000000000 -> startup migration heals it
  db.exec(`UPDATE products SET max_qty = 100000000000000000, sort_order = 99999999999999999 WHERE id = ${savedProd.id}`);
  assert.throws(() => {
    db.prepare('SELECT max_qty FROM products WHERE id = ?').get(savedProd.id);
  }, /RangeError|too large/i);

  await initializeDatabase();
  const healed = db
    .prepare('SELECT min_qty, max_qty, sort_order FROM products WHERE id = ?')
    .get(savedProd.id) as { min_qty: number; max_qty: number; sort_order: number };
  assert.equal(healed.min_qty, 3000000);
  assert.equal(healed.max_qty, SAFE_MAX_INT_QTY);
  assert.equal(healed.sort_order, 0);
});

