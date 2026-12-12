import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jozef-prompt6-features-test-'));
process.env.DB_PATH = path.join(tempDbDir, 'test.db');

const { db, initializeDatabase } = await import('./db.ts');
const {
  deleteCategoryTreeSafely,
  findActiveOrderCooldown,
  normalizeSliderImagePosition,
  redactProviderSecret,
} = await import('./helpers.ts');

initializeDatabase();

test.after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDbDir, { recursive: true, force: true });
});

test('normalizeSliderImagePosition validates allowed keywords and percentages safely', () => {
  assert.equal(normalizeSliderImagePosition(''), 'center');
  assert.equal(normalizeSliderImagePosition('TOP'), 'top');
  assert.equal(normalizeSliderImagePosition('bottom   center'), 'bottom center');
  assert.equal(normalizeSliderImagePosition('25% 75%'), '25% 75%');
  assert.equal(normalizeSliderImagePosition('180% 50%'), '100% 50%');
  assert.equal(normalizeSliderImagePosition('center; background:url(evil)'), 'center');
  assert.equal(normalizeSliderImagePosition('invalid-pos'), 'center');
});

test('redactProviderSecret masks echoed api_token while preserving full multi-line response', () => {
  const secretToken = 'live_tok_987654321_secret';
  const multiLineReply = [
    'STATUS: OK',
    `TOKEN=${secretToken}`,
    'PIN-CODE: ABCD-1234-EFGH-5678',
    'Line 4 with details',
  ].join('\n');

  const redacted = redactProviderSecret(multiLineReply, secretToken);
  assert.equal(redacted.includes(secretToken), false);
  assert.equal(redacted.includes('[REDACTED]'), true);
  assert.equal(redacted.includes('PIN-CODE: ABCD-1234-EFGH-5678'), true);
  assert.equal(redacted.split('\n').length, 4);
  // Short tokens (< 6 chars) are ignored to prevent over-redaction
  assert.equal(redactProviderSecret('ORDER OK 123', '123'), 'ORDER OK 123');
});

test('findActiveOrderCooldown enforces 40s window only for same user + product + target ID', () => {
  const userRes = db
    .prepare(
      `INSERT INTO users (username, email, full_name, password_hash, role, balance_usd, is_active)
       VALUES (?, ?, ?, 'hash', 'user', 500, 1)`
    )
    .run('cooldown_user', 'cooldown_user@example.com', 'Cooldown User');
  const userId = Number(userRes.lastInsertRowid);

  const catRes = db
    .prepare(
      `INSERT INTO categories (slug, name_ar, name_en, is_active)
       VALUES ('cooldown-cat', 'قسم اختبار', 'Cooldown Cat', 1)`
    )
    .run();
  const catId = Number(catRes.lastInsertRowid);

  const prod1 = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, is_active, is_visible, is_available)
         VALUES (?, 'باقة 1', 'Pkg 1', 1.0, 1, 1, 1)`
      )
      .run(catId).lastInsertRowid
  );
  const prod2 = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, is_active, is_visible, is_available)
         VALUES (?, 'باقة 2', 'Pkg 2', 2.0, 1, 1, 1)`
      )
      .run(catId).lastInsertRowid
  );

  // Create a fresh order for prod1 with playerId 555666777
  const order1Id = Number(
    db
      .prepare(
        `INSERT INTO orders (order_code, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, total_price_usd, customer_inputs_json, status)
         VALUES ('CD-ORD-1', ?, ?, 'باقة 1', 'Pkg 1', 1, 1.0, 1.0, ?, 'processing')`
      )
      .run(userId, prod1, JSON.stringify({ playerId: ' 555666777 ' })).lastInsertRowid
  );

  // Same user + same product + same normalized target ID -> blocked!
  const blocked = findActiveOrderCooldown(userId, prod1, { playerId: '555666777' }, 40);
  assert.equal(blocked.active, true);
  assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 40);
  assert.equal(blocked.conflictingOrderId, order1Id);

  // Same user + DIFFERENT product + same target ID -> allowed immediately!
  const diffPkg = findActiveOrderCooldown(userId, prod2, { playerId: '555666777' }, 40);
  assert.equal(diffPkg.active, false);

  // Same user + same product + DIFFERENT target ID -> allowed immediately!
  const diffTarget = findActiveOrderCooldown(userId, prod1, { playerId: '999888777' }, 40);
  assert.equal(diffTarget.active, false);

  // Prior rejected orders must NOT trigger cooldown
  db.prepare(
    `INSERT INTO orders (order_code, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, total_price_usd, customer_inputs_json, status)
     VALUES ('CD-ORD-REJ', ?, ?, 'باقة 2', 'Pkg 2', 1, 2.0, 2.0, ?, 'rejected')`
  ).run(userId, prod2, JSON.stringify({ playerId: '111222333' }));

  const afterRejected = findActiveOrderCooldown(userId, prod2, { playerId: '111222333' }, 40);
  assert.equal(afterRejected.active, false);
});

test('deleteCategoryTreeSafely deletes nested categories/products and archives historical-order products without FK errors', () => {
  const userId = Number(
    db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role, balance_usd, is_active)
         VALUES ('cat_del_user', 'cat_del_user@example.com', 'Cat Del User', 'hash', 'user', 100, 1)`
      )
      .run().lastInsertRowid
  );

  // Case A: Tree with nested subcategories & products WITHOUT orders -> fully hard-deleted
  const rootEmptyId = Number(
    db
      .prepare(
        `INSERT INTO categories (slug, name_ar, name_en, is_active)
         VALUES ('root-empty-tree', 'قسم متفرع', 'Root Empty Tree', 1)`
      )
      .run().lastInsertRowid
  );
  const childEmptyId = Number(
    db
      .prepare(
        `INSERT INTO categories (parent_id, slug, name_ar, name_en, is_active)
         VALUES (?, 'child-empty-tree', 'فرعي', 'Child Empty Tree', 1)`
      )
      .run(rootEmptyId).lastInsertRowid
  );
  const prodInChild = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, is_active, is_visible, is_available)
         VALUES (?, 'منتج فرعي', 'Child Prod', 5.0, 1, 1, 1)`
      )
      .run(childEmptyId).lastInsertRowid
  );

  const resA = deleteCategoryTreeSafely(rootEmptyId);
  assert.equal(resA.found, true);
  assert.equal(resA.deletedCategoriesCount, 2);
  assert.equal(resA.deletedProductsCount, 1);
  assert.equal(resA.archivedCategoriesCount, 0);
  assert.equal(db.prepare('SELECT id FROM categories WHERE id IN (?, ?)').all(rootEmptyId, childEmptyId).length, 0);
  assert.equal(db.prepare('SELECT id FROM products WHERE id = ?').get(prodInChild), undefined);

  // Case B: Tree containing BOTH an un-ordered product and a product with an existing order
  const rootHistId = Number(
    db
      .prepare(
        `INSERT INTO categories (slug, name_ar, name_en, is_active)
         VALUES ('root-hist-tree', 'قسم مع طلبات', 'Root Hist Tree', 1)`
      )
      .run().lastInsertRowid
  );
  const prodNoOrder = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, is_active, is_visible, is_available)
         VALUES (?, 'بلا طلبات', 'No Order', 3.0, 1, 1, 1)`
      )
      .run(rootHistId).lastInsertRowid
  );
  const prodWithOrder = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, is_active, is_visible, is_available)
         VALUES (?, 'مع طلبات', 'With Order', 4.0, 1, 1, 1)`
      )
      .run(rootHistId).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO orders (order_code, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, total_price_usd, status)
     VALUES ('CAT-HIST-1', ?, ?, 'مع طلبات', 'With Order', 1, 4.0, 4.0, 'completed')`
  ).run(userId, prodWithOrder);

  const resB = deleteCategoryTreeSafely(rootHistId);
  assert.equal(resB.found, true);
  assert.equal(resB.deletedProductsCount, 1);
  assert.equal(resB.archivedProductsCount, 1);
  assert.equal(resB.archivedCategoriesCount, 1);

  assert.equal(db.prepare('SELECT id FROM products WHERE id = ?').get(prodNoOrder), undefined);
  const archivedProd = db
    .prepare('SELECT is_active, is_visible, is_available FROM products WHERE id = ?')
    .get(prodWithOrder) as { is_active: number; is_visible: number; is_available: number };
  assert.deepEqual({ ...archivedProd }, { is_active: 0, is_visible: 0, is_available: 0 });

  const archivedCat = db
    .prepare('SELECT is_active, slug FROM categories WHERE id = ?')
    .get(rootHistId) as { is_active: number; slug: string };
  assert.equal(archivedCat.is_active, 0);
  assert.ok(archivedCat.slug.startsWith(`deleted-${rootHistId}-`));

  // Historical order remains completely intact
  const keptOrder = db.prepare(`SELECT order_code FROM orders WHERE order_code = 'CAT-HIST-1'`).get() as {
    order_code: string;
  };
  assert.equal(keptOrder.order_code, 'CAT-HIST-1');
});
