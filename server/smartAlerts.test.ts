import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jozef-smart-alerts-test-'));
process.env.DB_PATH = path.join(tempDbDir, 'test.db');

const { db, initializeDatabase } = await import('./db.ts');
const {
  checkAndNotifyPendingOrders,
  classifyProviderErrorIssueKind,
  getOrCreateUserTelegramLinkToken,
  getPublicSmartAlertsFlags,
  getSmartAlertsConfig,
  listSmartAlertLogs,
  notifyCustomerOrderTelegram,
  notifyLowProviderBalance,
  notifyProviderIssueAlert,
  resetSmartAlertsPeriodicThrottle,
  runSmartAlertsPeriodicCheck,
  saveSmartAlertsConfig,
  sendSmartAlertTest,
  setSmartAlertsFetchImpl,
  syncUserTelegramLinkFromUpdates,
} = await import('./smartAlerts.ts');

initializeDatabase();

const sentTelegramRequests: Array<{ url: string; body: Record<string, unknown> | null }> = [];
let mockUpdatesQueue: Array<{ message?: { text?: string; chat?: { id: number }; from?: { username?: string } } }> = [];

function installMockTelegramFetch(): void {
  setSmartAlertsFetchImpl((async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    let parsedBody: Record<string, unknown> | null = null;
    if (init?.body && typeof init.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        parsedBody = null;
      }
    }

    if (url.includes('/getMe')) {
      return new Response(
        JSON.stringify({ ok: true, result: { id: 9876543, is_bot: true, username: 'JozefAlertsBot', first_name: 'Jozef Alerts' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('/sendMessage')) {
      sentTelegramRequests.push({ url, body: parsedBody });
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: sentTelegramRequests.length } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('/getUpdates')) {
      return new Response(
        JSON.stringify({ ok: true, result: mockUpdatesQueue }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ ok: false, description: 'Unexpected URL' }), { status: 404 });
  }) as typeof fetch);
}

test.after(() => {
  setSmartAlertsFetchImpl(null);
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDbDir, { recursive: true, force: true });
});

test('saves Smart Alerts config securely, masks bot token in DTO, and verifies Telegram bot via getMe', async () => {
  installMockTelegramFetch();
  sentTelegramRequests.length = 0;

  const rawToken = '123456789:AAH_SecretTelegramBotToken_XYZ99';
  const saved = await saveSmartAlertsConfig({
    enabled: true,
    bot_token: rawToken,
    admin_chat_id: '555111222, -100777888999',
    low_balance_enabled: true,
    low_balance_threshold_usd: 25,
    provider_outage_enabled: true,
    pending_orders_enabled: true,
    pending_orders_minutes: 5,
    customer_order_notify_enabled: true,
    in_app_admin_alerts_enabled: true,
    cooldown_minutes: 30,
  });

  assert.equal(saved.bot_verified, true);
  assert.equal(saved.dto.enabled, true);
  assert.equal(saved.dto.has_bot_token, true);
  assert.equal(saved.dto.bot_username, 'JozefAlertsBot');
  assert.equal(saved.dto.bot_token_masked.includes('AAH_SecretTelegramBotToken'), false);
  assert.equal((saved.dto as unknown as Record<string, unknown>).bot_token, undefined);

  // Subsequent save without token keeps the stored token intact
  const updated = await saveSmartAlertsConfig({
    low_balance_threshold_usd: 30,
  });
  assert.equal(updated.dto.has_bot_token, true);
  assert.equal(updated.dto.low_balance_threshold_usd, 30);
  assert.equal(getSmartAlertsConfig().bot_token, rawToken);

  // Public flags never expose bot_token or admin_chat_id
  const publicFlags = getPublicSmartAlertsFlags();
  assert.equal(publicFlags.customer_telegram_notify_enabled, true);
  assert.equal(publicFlags.telegram_bot_username, 'JozefAlertsBot');
  assert.equal((publicFlags as unknown as Record<string, unknown>).bot_token, undefined);
  assert.equal((publicFlags as unknown as Record<string, unknown>).admin_chat_id, undefined);
});

test('sends test alert to all configured admin chat IDs and records audit log', async () => {
  installMockTelegramFetch();
  sentTelegramRequests.length = 0;

  const testRes = await sendSmartAlertTest();
  assert.equal(testRes.ok, true);
  assert.deepEqual(testRes.delivered_to, ['555111222', '-100777888999']);
  assert.equal(sentTelegramRequests.length, 2);

  const logs = listSmartAlertLogs(10);
  assert.ok(logs.some((l) => l.alert_type === 'test_alert' && l.status === 'sent'));
});

test('triggers low provider balance alert with cooldown deduplication and outage alerts', async () => {
  installMockTelegramFetch();
  sentTelegramRequests.length = 0;
  db.prepare('DELETE FROM smart_alert_logs').run();

  // Above threshold -> no alert
  const skippedAbove = await notifyLowProviderBalance({
    providerId: 91,
    providerName: 'Meqdad Provider',
    balance: 45.5,
    currency: 'USD',
  });
  assert.equal(skippedAbove, false);
  assert.equal(sentTelegramRequests.length, 0);

  // Below threshold ($30) -> fires Telegram alert + in-app admin notification
  const alerted = await notifyLowProviderBalance({
    providerId: 91,
    providerName: 'Meqdad Provider',
    balance: 12.25,
    currency: 'USD',
  });
  assert.equal(alerted, true);
  assert.equal(sentTelegramRequests.length, 2);
  assert.match(String(sentTelegramRequests[0].body?.text || ''), /12\.25 USD/);

  // Duplicate call within cooldown window is suppressed
  const dup = await notifyLowProviderBalance({
    providerId: 91,
    providerName: 'Meqdad Provider',
    balance: 11.0,
    currency: 'USD',
  });
  assert.equal(dup, false);
  assert.equal(sentTelegramRequests.length, 2);

  // Provider temporary rate limit / maintenance alert
  assert.equal(classifyProviderErrorIssueKind('429', 'Too Many Requests'), 'rate_limit');
  assert.equal(classifyProviderErrorIssueKind('130', 'maintenance'), 'maintenance');
  assert.equal(classifyProviderErrorIssueKind('121', 'Token error'), 'auth');

  const outageAlerted = await notifyProviderIssueAlert({
    providerId: 91,
    providerName: 'Meqdad Provider',
    issueKind: 'rate_limit',
    reason: 'تم إيقاف السحب مؤقتاً بسبب حد الطلبات (429)',
    errorCode: '429',
  });
  assert.equal(outageAlerted, true);
  assert.equal(sentTelegramRequests.length, 4);
  assert.match(String(sentTelegramRequests[2].body?.text || ''), /429/);
});

test('detects stale pending orders and scans cached low-balance providers cleanly', async () => {
  installMockTelegramFetch();
  sentTelegramRequests.length = 0;
  db.prepare('DELETE FROM smart_alert_logs').run();
  resetSmartAlertsPeriodicThrottle();

  const user = db.prepare("SELECT id FROM users ORDER BY id ASC LIMIT 1").get() as { id: number };
  const prod = db.prepare("SELECT id, name_ar, name_en FROM products ORDER BY id ASC LIMIT 1").get() as {
    id: number;
    name_ar: string;
    name_en: string;
  };

  db.prepare(
    `INSERT INTO orders (
      order_code, user_id, product_id, product_name_ar, product_name_en,
      quantity, unit_price_usd, total_price_usd, status, created_at
    ) VALUES (?, ?, ?, ?, ?, 1, 5.0, 5.0, 'pending', datetime('now', '-15 minutes'))`
  ).run('JZ-PENDING-901', user.id, prod.id, prod.name_ar, prod.name_en);

  const pendingCheck = await checkAndNotifyPendingOrders({ skipCooldown: true });
  assert.equal(pendingCheck.pendingCount >= 1, true);
  assert.equal(pendingCheck.alerted, true);
  assert.ok(sentTelegramRequests.some((r) => String(r.body?.text || '').includes('JZ-PENDING-901')));

  // Insert an active provider with cached low-balance profile (< $30)
  const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
  db.prepare(
    `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, is_active, last_profile_json, last_profile_at)
     VALUES (?, ?, ?, 'ahminix', 'api_token', 1, ?, ?)`
  ).run(
    'Ahminix LowBal Test',
    'https://api.ahminix-example-test.com',
    'secret-prov-tok',
    JSON.stringify({ ok: true, status: 'OK', balance: 4.75, currency: 'USD', fetched_at: nowTs }),
    nowTs
  );

  db.prepare('DELETE FROM smart_alert_logs').run();
  const scan = await runSmartAlertsPeriodicCheck({ force: true });
  assert.equal(scan.ran, true);
  assert.ok(scan.providersScanned >= 1);
  assert.ok(scan.lowBalanceAlerts >= 1);
  assert.ok(scan.pendingOrdersCount >= 1);

  // Also verify live refresh path when profile is stale (> 60s)
  const origGlobalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ balance: '2.10', email: 'prov@ahminix.test' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  try {
    db.prepare(
      "UPDATE providers SET last_profile_at = datetime('now', '-20 minutes') WHERE name = 'Ahminix LowBal Test'"
    ).run();
    db.prepare('DELETE FROM smart_alert_logs').run();
    sentTelegramRequests.length = 0;
    const liveScan = await runSmartAlertsPeriodicCheck({ force: true });
    assert.equal(liveScan.ran, true);
    assert.ok(liveScan.lowBalanceAlerts >= 1);
    assert.ok(sentTelegramRequests.some((r) => String(r.body?.text || '').includes('2.10')));
  } finally {
    globalThis.fetch = origGlobalFetch;
  }
});

test('links customer Telegram via getUpdates deep-link token and notifies customer on order completion', async () => {
  installMockTelegramFetch();
  sentTelegramRequests.length = 0;
  db.prepare('DELETE FROM smart_alert_logs').run();

  const custRes = db
    .prepare(
      `INSERT INTO users (username, email, full_name, password_hash, role, balance_usd, is_active)
       VALUES (?, ?, ?, ?, 'user', 20, 1)`
    )
    .run('tg_customer', 'tg_customer@example.com', 'عميل تيليجرام', 'hash');
  const custId = Number(custRes.lastInsertRowid);

  const linkToken = getOrCreateUserTelegramLinkToken(custId);
  assert.ok(linkToken.length >= 16);

  mockUpdatesQueue = [
    {
      message: {
        text: `/start link_${linkToken}`,
        chat: { id: 889900112 },
        from: { username: 'ali_gamer' },
      },
    },
  ];

  const syncRes = await syncUserTelegramLinkFromUpdates(custId);
  assert.equal(syncRes.linked, true);
  assert.equal(syncRes.chat_id, '889900112');
  assert.equal(syncRes.username, 'ali_gamer');
  assert.equal(sentTelegramRequests.length, 1);

  const prod = db.prepare('SELECT id, name_ar, name_en FROM products ORDER BY id ASC LIMIT 1').get() as {
    id: number;
    name_ar: string;
    name_en: string;
  };
  const ordRes = db
    .prepare(
      `INSERT INTO orders (
        order_code, user_id, product_id, product_name_ar, product_name_en,
        quantity, unit_price_usd, total_price_usd, status, redeemed_code, completed_at
      ) VALUES (?, ?, ?, ?, ?, 1, 9.99, 9.99, 'completed', ?, datetime('now'))`
    )
    .run('JZ-TG-ORD-77', custId, prod.id, prod.name_ar, prod.name_en, 'CODE-PUBG-9988-7766');
  const orderId = Number(ordRes.lastInsertRowid);

  const sentOk = await notifyCustomerOrderTelegram(orderId);
  assert.equal(sentOk, true);
  assert.equal(sentTelegramRequests.length, 2);
  const msgText = String(sentTelegramRequests[1].body?.text || '');
  assert.match(msgText, /JZ-TG-ORD-77/);
  assert.match(msgText, /CODE-PUBG-9988-7766/);

  // Dedupe: calling notifyCustomerOrderTelegram again for same completed order does not resend
  const dupCustomerNotify = await notifyCustomerOrderTelegram(orderId);
  assert.equal(dupCustomerNotify, false);
  assert.equal(sentTelegramRequests.length, 2);
});
