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
  computeEffectiveProductPrice,
  getEffectiveProductPrice,
  normalizeUserDiscountPercent,
  resolveVipPricingContext,
  validateUserDiscountPercentInput,
} = await import('./helpers.ts');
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
