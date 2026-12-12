import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jozef-provider-adapter-test-'));
process.env.DB_PATH = path.join(tempDbDir, 'test.db');

const { db, initializeDatabase } = await import('./db.ts');
const {
  applyExternalProviderOrderPayload,
  dispatchOrderToExternalProvider,
  syncExternalProviderOrderStatusDetailed,
  syncOpenProviderOrdersDetailed,
  translateProviderError,
  validateProductQuantity,
} = await import('./helpers.ts');
const {
  PROGRAMMER_REGISTRY,
  PROVIDER_PRESETS,
  applyProviderPresetDefaults,
  autoDetectAndFetchProviderProfile,
  buildCatalogFetchRequestSpec,
  buildContentTreeRequestSpec,
  buildCreateOrderRequestSpec,
  buildOrderFinalNoteWithSiteDefault,
  buildStatusCheckRequestSpecs,
  extractFullProviderReply,
  extractOrderEntryFromStatusResponse,
  formatUtcSqliteTimestamp,
  isRateLimitPayloadOrStatus,
  normalizeProviderStatus,
  parseProviderProtocolConfig,
  parseRetryAfterSeconds,
  resolveClientApiBaseRoot,
  resolveProviderFinalEventTimestamp,
  resolveClientApiEndpointRoot,
  verifyWebhookSecretConstantTime,
} = await import('./providerAdapter.ts');

initializeDatabase();

test.after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDbDir, { recursive: true, force: true });
});

test('builds requests across Client API, SMM Panel v2, and templated Custom REST protocols', () => {
  const clientSpec = buildCreateOrderRequestSpec(
    {
      api_url: 'https://mhd-game.com',
      api_token: 'tok-client-1',
      provider_type: 'meqdad',
      auth_type: 'api_token',
      auth_config_json: '{}',
    },
    {
      orderCode: 'ORD-101',
      orderUuid: 'uuid-101',
      productCode: 'PUBG_60UC',
      productNameEn: 'PUBG 60 UC',
      quantity: 2,
      inputs: { playerId: '5123456789' },
    }
  );
  assert.equal(clientSpec.method, 'GET');
  assert.equal(clientSpec.headers['api-token'], 'tok-client-1');
  assert.ok(clientSpec.url.includes('/client/api/newOrder/PUBG_60UC/params'));
  assert.ok(clientSpec.url.includes('qty=2'));
  assert.ok(clientSpec.url.includes('playerId=5123456789'));
  assert.ok(clientSpec.url.includes('order_uuid=uuid-101'));

  const smmSpec = buildCreateOrderRequestSpec(
    {
      api_url: 'https://smm-panel.example/api/v2',
      api_token: 'smm-secret-key',
      provider_type: 'smm',
      auth_type: 'api_token',
      auth_config_json: JSON.stringify({ request_format: 'form', status_id_param: 'order' }),
    },
    {
      orderCode: 'ORD-102',
      orderUuid: 'uuid-102',
      productCode: '445',
      productNameEn: 'IG Followers',
      quantity: 1000,
      inputs: { link: 'https://instagram.com/jozef' },
    }
  );
  assert.equal(smmSpec.method, 'POST');
  assert.ok(String(smmSpec.headers['Content-Type']).includes('application/x-www-form-urlencoded'));
  const smmForm = new URLSearchParams(smmSpec.body || '');
  assert.equal(smmForm.get('key'), 'smm-secret-key');
  assert.equal(smmForm.get('action'), 'add');
  assert.equal(smmForm.get('service'), '445');
  assert.equal(smmForm.get('quantity'), '1000');
  assert.equal(smmForm.get('link'), 'https://instagram.com/jozef');

  const restStatusSpecs = buildStatusCheckRequestSpecs(
    {
      api_url: 'https://cards-vendor.example/v1/orders',
      api_token: 'bearer-xyz',
      provider_type: 'custom_rest',
      auth_type: 'bearer',
      auth_config_json: JSON.stringify({
        status_url: 'https://cards-vendor.example/v1/orders/{id}/status',
        status_method: 'GET',
      }),
    },
    { apiOrderId: 'VND-990', orderUuid: 'uuid-103' }
  );
  assert.equal(restStatusSpecs.length, 1);
  assert.equal(restStatusSpecs[0].method, 'GET');
  assert.equal(restStatusSpecs[0].url, 'https://cards-vendor.example/v1/orders/VND-990/status');
  assert.equal(restStatusSpecs[0].headers.Authorization, 'Bearer bearer-xyz');
});

test('extracts entries across array, wrapped, and SMM ID-indexed map formats and normalizes statuses', () => {
  assert.equal(normalizeProviderStatus('wait').canonical, 'pending');
  assert.equal(normalizeProviderStatus('In progress').canonical, 'processing');
  assert.equal(normalizeProviderStatus('Completed').canonical, 'completed');
  assert.equal(normalizeProviderStatus('Canceled').canonical, 'cancelled');
  assert.equal(normalizeProviderStatus('Refunded').canonical, 'refunded');
  assert.equal(normalizeProviderStatus('Failed').canonical, 'failed');

  const smmMapPayload = {
    '8801': { status: 'In progress', charge: '0.50' },
    '8802': { status: 'Completed', code: 'PUBG-AAAA-BBBB-CCCC', remains: '0' },
  };
  const matched = extractOrderEntryFromStatusResponse(smmMapPayload, { apiOrderId: '8802' });
  assert.ok(matched);
  assert.equal(matched?.code, 'PUBG-AAAA-BBBB-CCCC');

  const wrappedArray = {
    status: 'OK',
    data: [{ order_id: 'ORD-77', order_uuid: 'uuid-77', status: 'done', replay_api: 'CODE-XYZ' }],
  };
  const matchedArr = extractOrderEntryFromStatusResponse(wrappedArray, { orderUuid: 'uuid-77' });
  assert.equal(matchedArr?.replay_api, 'CODE-XYZ');
});

test('extractFullProviderReply preserves full multi-field PUBG codes/PINs/serials and notes without truncation', () => {
  const pubgEntry = {
    status: 'done',
    code: 'PUBG-UC-1111-2222-3333-4444',
    pin: 'PIN-994411',
    serial: 'SN-2026-MIDASBUY-001',
    note: 'Redeem directly via midasbuy.com/midasbuy/my/redeem/pubgm',
  };
  const reply = extractFullProviderReply(pubgEntry, { status: 'OK', data: [pubgEntry] }, '', 'completed');
  assert.ok(reply.includes('PUBG-UC-1111-2222-3333-4444'));
  assert.ok(reply.includes('PIN: PIN-994411'));
  assert.ok(reply.includes('Serial: SN-2026-MIDASBUY-001'));
  assert.ok(reply.includes('Redeem directly via midasbuy.com'));

  const finalNote = buildOrderFinalNoteWithSiteDefault(
    reply,
    'تم تنفيذ الطلب بنجاح ✅',
    'fallback'
  );
  assert.ok(finalNote.includes('PUBG-UC-1111-2222-3333-4444'));
  assert.ok(finalNote.includes('تم تنفيذ الطلب بنجاح ✅'));

  // On rejection, ignores bare numeric error code=108 while preserving real message
  const rejEntry = {
    status: 'reject',
    code: 108,
    message: 'Player ID 55112233 not found in selected region',
  };
  const rejReply = extractFullProviderReply(rejEntry, rejEntry, '', 'cancelled');
  assert.equal(rejReply, 'Player ID 55112233 not found in selected region');

  // Webhook config + constant time check
  const cfg = parseProviderProtocolConfig({ webhook_secret: 'whsec_test_123', status_id_param: 'order' });
  assert.equal(cfg.webhook_secret, 'whsec_test_123');
  assert.equal(verifyWebhookSecretConstantTime('whsec_test_123', cfg.webhook_secret || ''), true);
  assert.equal(verifyWebhookSecretConstantTime('wrong_secret', cfg.webhook_secret || ''), false);
});

test('E2E provider flows: PUBG voucher code polling completion, SMM rejection with idempotent refund, and error resilience', async () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const userRes = db
    .prepare(
      `INSERT INTO users (username, email, phone, full_name, password_hash, balance_usd, is_active)
       VALUES (?, ?, ?, 'Test Customer', 'hash', 50.0, 1)`
    )
    .run(`prov_user_${suffix}`, `prov_${suffix}@example.com`, `+9639${Math.floor(10000000 + Math.random() * 89999999)}`);
  const userId = Number(userRes.lastInsertRowid);

  const catRes = db
    .prepare("INSERT INTO categories (name_ar, name_en, slug, sort_order, is_active) VALUES ('بطاقات اختبار', 'Test Cards', ?, 1, 1)")
    .run(`test-cards-${suffix}`);
  const catId = Number(catRes.lastInsertRowid);

  const pubgProvId = Number(
    db
      .prepare(
        `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active)
         VALUES ('PUBG Codes Mock', 'https://mock-pubg-provider.example', 'tok-pubg-123', 'meqdad', 'api_token', '{}', 1)`
      )
      .run().lastInsertRowid
  );

  const smmProvId = Number(
    db
      .prepare(
        `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active)
         VALUES ('SMM Mock Panel', 'https://mock-smm-panel.example/api/v2', 'tok-smm-999', 'smm', 'api_token', ?, 1)`
      )
      .run(JSON.stringify({ request_format: 'form', status_id_param: 'order', webhook_secret: 'wh_smm_secret' }))
      .lastInsertRowid
  );

  const pubgProdId = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, cost_usd, provider_id, provider_product_code, is_active)
         VALUES (?, 'كود ببجي 660 شدة', 'PUBG 660 UC Code', 10.0, 8.5, ?, 'PUBG_CODE_660', 1)`
      )
      .run(catId, pubgProvId).lastInsertRowid
  );

  const smmProdId = Number(
    db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, cost_usd, provider_id, provider_product_code, is_active)
         VALUES (?, 'متابعين تيكتوك 1000', 'TikTok 1000 Followers', 4.0, 2.0, ?, '7701', 1)`
      )
      .run(catId, smmProvId).lastInsertRowid
  );

  const pubgOrderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, provider_id)
         VALUES (?, ?, ?, ?, 'كود ببجي 660 شدة', 'PUBG 660 UC Code', 1, 10.0, 8.5, 10.0, '{"playerId":"555444333"}', 'pending', ?)`
      )
      .run(`ORD-PUBG-${suffix}`, `uuid-pubg-${suffix}`, userId, pubgProdId, pubgProvId).lastInsertRowid
  );

  const smmOrderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, provider_id)
         VALUES (?, ?, ?, ?, 'متابعين تيكتوك 1000', 'TikTok 1000 Followers', 1000, 4.0, 2.0, 4.0, '{"link":"https://tiktok.com/@test"}', 'pending', ?)`
      )
      .run(`ORD-SMM-${suffix}`, `uuid-smm-${suffix}`, userId, smmProdId, smmProvId).lastInsertRowid
  );

  const errOrderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, provider_id, api_order_id)
         VALUES (?, ?, ?, ?, 'طلب اختبار تعطل', 'Error Resilience Order', 1, 5.0, 4.0, 5.0, '{}', 'processing', ?, 'EXT-ERR-502')`
      )
      .run(`ORD-ERR-${suffix}`, `uuid-err-${suffix}`, userId, pubgProdId, pubgProvId).lastInsertRowid
  );

  // Deduct 10 + 4 + 5 = 19 USD from user balance (so balance = 31.0)
  db.prepare('UPDATE users SET balance_usd = 31.0 WHERE id = ?').run(userId);

  let pubgCheckCount = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // 1. PUBG Mock Provider
    if (urlStr.startsWith('https://mock-pubg-provider.example')) {
      if (urlStr.includes('/client/api/newOrder/')) {
        return new Response(
          JSON.stringify({ status: 'OK', data: { order_id: 'PRV-PUBG-9001', status: 'wait' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/client/api/check')) {
        if (urlStr.includes('EXT-ERR-502') || urlStr.includes(`uuid-err-${suffix}`)) {
          return new Response('Bad Gateway Upstream', { status: 502 });
        }
        pubgCheckCount += 1;
        if (pubgCheckCount === 1) {
          return new Response(
            JSON.stringify({
              status: 'OK',
              data: [{ order_id: 'PRV-PUBG-9001', order_uuid: `uuid-pubg-${suffix}`, status: 'accept' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            status: 'OK',
            data: [
              {
                order_id: 'PRV-PUBG-9001',
                order_uuid: `uuid-pubg-${suffix}`,
                status: 'done',
                code: 'PUBG-UC-7788-9900-1122',
                pin: 'PIN-553311',
                serial: 'SN-PUBG-2026-881',
                note: 'اشحن عبر midasbuy.com ثم اختر Redeem Code',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    // 2. SMM Panel Mock Provider
    if (urlStr.startsWith('https://mock-smm-panel.example/api/v2')) {
      const formBody = new URLSearchParams(String(init?.body || ''));
      if (formBody.get('action') === 'add') {
        assert.equal(formBody.get('key'), 'tok-smm-999');
        assert.equal(formBody.get('service'), '7701');
        return new Response(JSON.stringify({ order: 554433 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (formBody.get('action') === 'status') {
        assert.equal(formBody.get('order'), '554433');
        return new Response(
          JSON.stringify({
            '554433': {
              status: 'Canceled',
              reason: 'Account is private - cannot deliver followers',
              remains: '1000',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    throw new Error(`Unexpected fetch URL in test: ${urlStr}`);
  }) as typeof fetch;

  try {
    // Dispatch PUBG order -> stays processing (status='wait')
    await dispatchOrderToExternalProvider(pubgOrderId);
    const pubgAfterDispatch = db.prepare('SELECT * FROM orders WHERE id = ?').get(pubgOrderId) as Record<string, any>;
    assert.equal(pubgAfterDispatch.status, 'processing');
    assert.equal(pubgAfterDispatch.api_order_id, 'PRV-PUBG-9001');
    assert.equal(pubgAfterDispatch.provider_normalized_status, 'pending');

    // First PUBG poll -> still processing (`accept`)
    const poll1 = await syncExternalProviderOrderStatusDetailed(pubgOrderId, true);
    assert.equal(poll1.ok, true);
    assert.equal(poll1.status, 'processing');
    assert.equal(poll1.normalizedStatus, 'processing');

    // Second PUBG poll -> completed with full PUBG voucher code + PIN + Serial + Note + site default
    const poll2 = await syncExternalProviderOrderStatusDetailed(pubgOrderId, true);
    assert.equal(poll2.ok, true);
    assert.equal(poll2.changed, true);
    assert.equal(poll2.status, 'completed');

    const pubgCompleted = db.prepare('SELECT * FROM orders WHERE id = ?').get(pubgOrderId) as Record<string, any>;
    assert.equal(pubgCompleted.status, 'completed');
    assert.equal(pubgCompleted.provider_normalized_status, 'completed');
    assert.ok(pubgCompleted.provider_extracted_reply.includes('PUBG-UC-7788-9900-1122'));
    assert.ok(pubgCompleted.provider_extracted_reply.includes('PIN: PIN-553311'));
    assert.ok(pubgCompleted.provider_extracted_reply.includes('Serial: SN-PUBG-2026-881'));
    assert.ok(pubgCompleted.provider_extracted_reply.includes('midasbuy.com'));
    assert.equal(pubgCompleted.replay_api, pubgCompleted.provider_extracted_reply);
    assert.equal(pubgCompleted.redeemed_code, pubgCompleted.provider_extracted_reply);
    assert.ok(pubgCompleted.admin_note.includes('PUBG-UC-7788-9900-1122'));
    assert.ok(pubgCompleted.admin_note.includes('JOZEF CARD'));
    assert.ok(pubgCompleted.provider_raw_response.includes('SN-PUBG-2026-881'));

    // Dispatch SMM order & reset last_checked so batch sync polls both SMM order & broken 502 order together
    await dispatchOrderToExternalProvider(smmOrderId);
    const smmAfterDispatch = db.prepare('SELECT * FROM orders WHERE id = ?').get(smmOrderId) as Record<string, any>;
    assert.equal(smmAfterDispatch.api_order_id, '554433');

    db.prepare("UPDATE orders SET provider_last_checked_at = '' WHERE id IN (?, ?)").run(smmOrderId, errOrderId);
    const batchStats = await syncOpenProviderOrdersDetailed({ userId, limit: 10 });
    assert.equal(batchStats.rejected, 1);
    assert.ok(batchStats.errors.length >= 1);

    // Verify SMM order rejected + full rejection reason preserved + atomic $4 refund applied (31 + 4 = 35.0)
    const smmRejected = db.prepare('SELECT * FROM orders WHERE id = ?').get(smmOrderId) as Record<string, any>;
    assert.equal(smmRejected.status, 'rejected');
    assert.equal(smmRejected.provider_normalized_status, 'cancelled');
    assert.ok(smmRejected.provider_extracted_reply.includes('Account is private - cannot deliver followers'));
    assert.ok(smmRejected.admin_note.includes('Account is private - cannot deliver followers'));
    assert.ok(smmRejected.admin_note.includes('استرجاع'));

    const userAfterRefund = db.prepare('SELECT balance_usd FROM users WHERE id = ?').get(userId) as { balance_usd: number };
    assert.equal(userAfterRefund.balance_usd, 35.0);

    // Calling webhook/payload application again is strictly idempotent (NO double refund)
    const repeatOutcome = applyExternalProviderOrderPayload(
      smmOrderId,
      { id: smmProvId, name: 'SMM Mock Panel', provider_type: 'smm' },
      { status: 'Canceled', reason: 'Duplicate webhook test' },
      ''
    );
    assert.equal(repeatOutcome.changed, false);
    const userAfterRepeat = db.prepare('SELECT balance_usd FROM users WHERE id = ?').get(userId) as { balance_usd: number };
    assert.equal(userAfterRepeat.balance_usd, 35.0);

    // Verify failing HTTP 502 order logged diagnostic error cleanly without crashing batch sync
    const errOrdRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(errOrderId) as Record<string, any>;
    assert.equal(errOrdRow.status, 'processing');
    assert.ok(String(errOrdRow.provider_last_error || '').includes('502'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resolves /api suffix cleanly for Client API URLs and applies built-in presets', () => {
  assert.equal(resolveClientApiBaseRoot('https://mhd-game.com/api'), 'https://mhd-game.com');
  assert.equal(resolveClientApiBaseRoot('https://mhd-game.com/api/v2/'), 'https://mhd-game.com');
  assert.equal(resolveClientApiBaseRoot('https://mhd-game.com/client/api/products'), 'https://mhd-game.com');

  assert.ok(PROVIDER_PRESETS.smm);
  assert.ok(PROVIDER_PRESETS.meqdad);
  assert.ok(PROVIDER_PRESETS.custom_rest);
  assert.ok(PROVIDER_PRESETS.auto);

  const smmPreset = applyProviderPresetDefaults('smm');
  assert.equal(smmPreset.provider_type, 'smm');
  assert.equal(smmPreset.auth_type, 'api_token');
  assert.equal(smmPreset.auth_config.protocol_mode, 'smm');
  assert.equal(smmPreset.auth_config.status_id_param, 'order');
  assert.equal(smmPreset.auth_config.param_name, 'key');

  const meqdadPreset = applyProviderPresetDefaults('meqdad');
  assert.equal(meqdadPreset.provider_type, 'meqdad');
  assert.equal(meqdadPreset.auth_type, 'api_token');
  assert.equal(meqdadPreset.auth_config.protocol_mode, 'client_api');
});

test('autoDetectAndFetchProviderProfile detects Client API, SMM Panel v2, and Bearer REST automatically', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1. Auto-detect Client API (mhd-game.com/api -> https://mhd-game.com/client/api/profile via api-token)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers || {});
      if (url === 'https://mhd-game.com/client/api/profile' && headers.get('api-token') === 'key-client-123') {
        return new Response(
          JSON.stringify({ balance: 48.75, email: 'owner@mhd-game.com', currency: 'USD' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const detectedClient = await autoDetectAndFetchProviderProfile(
      {
        name: 'مقداد',
        api_url: 'https://mhd-game.com/api',
        api_token: 'key-client-123',
        provider_type: 'auto',
      },
      { forceAutoDetect: true }
    );
    assert.equal(detectedClient.detected, true);
    assert.equal(detectedClient.provider_type, 'meqdad');
    assert.equal(detectedClient.auth_type, 'api_token');
    assert.equal(detectedClient.auth_config.protocol_mode, 'client_api');
    assert.equal(detectedClient.profile.ok, true);
    assert.equal(detectedClient.profile.balance, 48.75);
    assert.equal(detectedClient.profile.email, 'owner@mhd-game.com');

    // 2. Auto-detect SMM Panel v2 (POST form action=balance)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const bodyStr = String(init?.body || '');
      if (url === 'https://smm-demo.example/api/v2' && init?.method === 'POST' && bodyStr.includes('action=balance') && bodyStr.includes('key=smm-key-99')) {
        return new Response(
          JSON.stringify({ balance: '19.40', currency: 'USD' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const detectedSmm = await autoDetectAndFetchProviderProfile(
      {
        name: 'SMM Auto',
        api_url: 'https://smm-demo.example/api/v2',
        api_token: 'smm-key-99',
        provider_type: 'auto',
      },
      { forceAutoDetect: true }
    );
    assert.equal(detectedSmm.detected, true);
    assert.equal(detectedSmm.provider_type, 'smm');
    assert.equal(detectedSmm.auth_config.protocol_mode, 'smm');
    assert.equal(detectedSmm.profile.ok, true);
    assert.equal(detectedSmm.profile.balance, 19.4);

    // 3. Auto-detect Custom REST (Bearer Token)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers || {});
      if (url === 'https://rest-cards.example/v1/balance' && headers.get('authorization') === 'Bearer rest-tok-7') {
        return new Response(
          JSON.stringify({ wallet_balance: 120.5, username: 'jozef_vip', currency: 'USD' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 });
    }) as typeof fetch;

    const detectedRest = await autoDetectAndFetchProviderProfile(
      {
        name: 'Cards REST',
        api_url: 'https://rest-cards.example/v1',
        api_token: 'rest-tok-7',
        provider_type: 'auto',
      },
      { forceAutoDetect: true }
    );
    assert.equal(detectedRest.detected, true);
    assert.equal(detectedRest.provider_type, 'custom_rest');
    assert.equal(detectedRest.auth_type, 'bearer');
    assert.equal(detectedRest.profile.ok, true);
    assert.equal(detectedRest.profile.balance, 120.5);
    assert.equal(detectedRest.profile.user_display, 'jozef_vip');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('preserves Meqdad /api prefix across all Client API endpoints and auto-detects /api/client/api/profile', async () => {
  assert.ok(PROGRAMMER_REGISTRY.meqdad);
  assert.ok(PROGRAMMER_REGISTRY.technorex);
  assert.ok(PROGRAMMER_REGISTRY.ahminix);

  const meqdadProv = {
    api_url: 'https://mhd-game.com/api',
    api_token: 'meqdad-tok-1',
    provider_type: 'meqdad',
    auth_type: 'api_token',
    auth_config_json: '{}',
  };
  assert.equal(resolveClientApiEndpointRoot(meqdadProv), 'https://mhd-game.com/api');

  const catalogSpec = buildCatalogFetchRequestSpec(meqdadProv);
  assert.equal(catalogSpec.url, 'https://mhd-game.com/api/client/api/products');
  assert.equal(catalogSpec.headers['api-token'], 'meqdad-tok-1');

  const contentSpec = buildContentTreeRequestSpec(meqdadProv, 0);
  assert.equal(contentSpec.url, 'https://mhd-game.com/api/client/api/content/0');

  const orderSpec = buildCreateOrderRequestSpec(meqdadProv, {
    orderCode: 'ORD-MEQ-1',
    orderUuid: '11111111-1111-4111-8111-111111111111',
    productCode: '364',
    productNameEn: 'UC 60',
    quantity: 1,
    inputs: { playerId: 'test' },
  });
  const orderUrl = new URL(orderSpec.url);
  assert.equal(orderUrl.pathname, '/api/client/api/newOrder/364/params');
  assert.equal(orderUrl.searchParams.get('qty'), '1');
  assert.equal(orderUrl.searchParams.get('playerId'), 'test');
  assert.equal(orderUrl.searchParams.get('anyKey'), null);
  assert.equal(orderUrl.searchParams.get('order_uuid'), '11111111-1111-4111-8111-111111111111');

  const statusSpecs = buildStatusCheckRequestSpecs(meqdadProv, {
    apiOrderId: 'ID_a37aaa06',
    orderUuid: '11111111-1111-4111-8111-111111111111',
  });
  assert.equal(
    statusSpecs[0].url,
    'https://mhd-game.com/api/client/api/check?orders=%5B11111111-1111-4111-8111-111111111111%5D&uuid=1'
  );
  assert.equal(statusSpecs[1].url, 'https://mhd-game.com/api/client/api/check?orders=%5BID_a37aaa06%5D');

  // Auto-detect when provider hosts under /api/client/api/profile
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers || {});
      if (url === 'https://mhd-game.com/api/client/api/profile' && headers.get('api-token') === 'meqdad-tok-1') {
        return new Response(JSON.stringify({ balance: '125.50', email: 'meqdad@mhd-game.com' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }) as typeof fetch;

    const detected = await autoDetectAndFetchProviderProfile(meqdadProv);
    assert.equal(detected.provider_type, 'meqdad');
    assert.equal(detected.auth_config.api_base_root, 'https://mhd-game.com/api');
    assert.equal(detected.profile.ok, true);
    assert.equal(detected.profile.balance, 125.5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('maps localized Ahminix/Technorex customer inputs cleanly to playerId and conditional anyKey', () => {
  const ahminixProv = {
    api_url: 'https://ahminix-shop.example',
    api_token: 'ahm-tok-1',
    provider_type: 'ahminix',
    auth_type: 'api_token',
    auth_config_json: '{}',
  };

  // Single localized field ("ادخل الايدي الاعب") -> playerId only, no anyKey sent
  const singleSpec = buildCreateOrderRequestSpec(ahminixProv, {
    orderCode: 'ORD-AHM-1',
    orderUuid: '22222222-2222-4222-8222-222222222222',
    productCode: '365',
    productNameEn: 'UC 60',
    quantity: 60,
    inputs: { 'ادخل الايدي الاعب': '5544332211' },
  });
  const u1 = new URL(singleSpec.url);
  assert.equal(u1.pathname, '/client/api/newOrder/365/params');
  assert.equal(u1.searchParams.get('playerId'), '5544332211');
  assert.equal(u1.searchParams.get('anyKey'), null);
  assert.equal(u1.searchParams.get('ادخل الايدي الاعب'), null);

  // Two localized fields -> playerId + anyKey
  const dualSpec = buildCreateOrderRequestSpec(ahminixProv, {
    orderCode: 'ORD-AHM-2',
    orderUuid: '33333333-3333-4333-8333-333333333333',
    productCode: '366',
    productNameEn: 'Game Topup',
    quantity: 1,
    inputs: { 'User ID': 'player-99', Server: 'EU-1' },
  });
  const u2 = new URL(dualSpec.url);
  assert.equal(u2.searchParams.get('playerId'), 'player-99');
  assert.equal(u2.searchParams.get('anyKey'), 'EU-1');
  assert.equal(u2.searchParams.get('Server'), null);
});

test('Ahminix & Technorex complete immediately on accept with nested replay_api extraction and handle 111/100/402 errors', async () => {
  const userInsert = db
    .prepare(
      "INSERT INTO users (full_name, username, email, password_hash, role, balance_usd, is_active) VALUES ('Spec User', 'spec_user', 'spec@jozef.test', 'x', 'user', 100, 1)"
    )
    .run();
  const userId = Number(userInsert.lastInsertRowid);

  const catInsert = db
    .prepare("INSERT INTO categories (slug, name_ar, name_en, is_active) VALUES ('spec-cat', 'اختبار', 'Spec Cat', 1)")
    .run();
  const catId = Number(catInsert.lastInsertRowid);

  const ahmProvInsert = db
    .prepare(
      "INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active) VALUES ('Ahminix Demo', 'https://ahminix-live.example', 'ahm-live-tok', 'ahminix', 'api_token', '{}', 1)"
    )
    .run();
  const ahmProvId = Number(ahmProvInsert.lastInsertRowid);

  const ahmProdInsert = db
    .prepare(
      `INSERT INTO products (category_id, name_ar, name_en, price_usd, cost_usd, provider_id, provider_product_code, is_active)
       VALUES (?, 'UC 60', 'UC 60', 1.26, 1.0, ?, '364', 1)`
    )
    .run(catId, ahmProvId);
  const ahmProdId = Number(ahmProdInsert.lastInsertRowid);

  // 1. Immediate accept with nested replay_api: [{ replay: ["erg3eg"] }]
  const ordIns = db
    .prepare(
      `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, provider_id)
       VALUES ('ORD-AHM-ACC', '44444444-4444-4444-8444-444444444444', ?, ?, 'UC 60', 'UC 60', 1, 1.26, 1.0, 1.26, '{"playerId":"test"}', 'pending', 'web', ?)`
    )
    .run(userId, ahmProdId, ahmProvId);
  const ordId = Number(ordIns.lastInsertRowid);

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'OK',
          data: {
            order_id: 'ID_9fffb0d849a45215',
            status: 'accept',
            price: '1.26048',
            data: { playerId: 'test' },
            replay_api: [{ replay: ['erg3eg'] }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    await dispatchOrderToExternalProvider(ordId);
    const doneRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(ordId) as Record<string, any>;
    assert.equal(doneRow.status, 'completed');
    assert.equal(doneRow.api_order_id, 'ID_9fffb0d849a45215');
    assert.equal(doneRow.provider_extracted_reply, 'erg3eg');
    assert.equal(doneRow.replay_api, 'erg3eg');
    assert.equal(doneRow.redeemed_code, 'erg3eg');
    assert.ok(String(doneRow.provider_raw_response || '').includes('erg3eg'));

    // 2. HTTP 402 Insufficient balance from Meqdad refunds user atomically with clear Arabic message
    const meqProvInsert = db
      .prepare(
        "INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active) VALUES ('Meqdad Demo', 'https://mhd-game.com/api', 'meq-tok', 'meqdad', 'api_token', '{}', 1)"
      )
      .run();
    const meqProvId = Number(meqProvInsert.lastInsertRowid);

    const meqProdInsert = db
      .prepare(
        `INSERT INTO products (category_id, name_ar, name_en, price_usd, cost_usd, provider_id, provider_product_code, is_active)
         VALUES (?, 'UC 60 M', 'UC 60 M', 10.0, 8.0, ?, '364', 1)`
      )
      .run(catId, meqProvId);
    const meqProdId = Number(meqProdInsert.lastInsertRowid);

    db.prepare('UPDATE users SET balance_usd = 90 WHERE id = ?').run(userId);
    const failIns = db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, provider_id)
         VALUES ('ORD-MEQ-402', '55555555-5555-4555-8555-555555555555', ?, ?, 'UC 60 M', 'UC 60 M', 1, 10, 8, 10, '{"playerId":"123"}', 'pending', 'web', ?)`
      )
      .run(userId, meqProdId, meqProvId);
    const failOrdId = Number(failIns.lastInsertRowid);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: 'Insufficient balance' }), {
        status: 402,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;

    await dispatchOrderToExternalProvider(failOrdId);
    const failedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(failOrdId) as Record<string, any>;
    assert.equal(failedRow.status, 'rejected');
    assert.equal(failedRow.provider_error_code, '402');
    assert.ok(String(failedRow.admin_note || '').includes('رصيد'));
    const userAfterRefund = db.prepare('SELECT balance_usd FROM users WHERE id = ?').get(userId) as { balance_usd: number };
    assert.equal(userAfterRefund.balance_usd, 100);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 3. Verbatim error codes (100, 111) & rate-limit detection for code 111
  assert.ok(translateProviderError('100', '', 'ahminix').includes('رصيد'));
  assert.ok(translateProviderError('111', '', 'technorex').includes('دقيقة'));
  assert.equal(
    isRateLimitPayloadOrStatus(200, { status: 'ERROR', code: 111, message: 'Try again after 1 minute' }, ''),
    true
  );
  assert.equal(
    parseRetryAfterSeconds(null, { status: 'ERROR', code: 111, message: 'Try again after 1 minute' }),
    60
  );

  // 4. Decimal qty_values support for specificPackage
  const decProd = { qty_values_json: '["1.92", "2.88", "3.84"]', min_qty: 1, max_qty: 4, product_type: 'api' };
  assert.equal(validateProductQuantity(decProd, 1.92, false).ok, true);
  assert.equal(validateProductQuantity(decProd, 2.88, false).ok, true);
  assert.equal(validateProductQuantity(decProd, 1.5, false).ok, false);
});

test('records exact bounded completion/rejection timestamps and true elapsed response_time_sec', async () => {
  initializeDatabase();

  const userRes = db
    .prepare(
      `INSERT INTO users (username, email, password_hash, full_name, role, balance_usd)
       VALUES ('timing_tester', 'timing@example.com', 'hash', 'Timing Tester', 'user', 100.0)`
    )
    .run();
  const userId = Number(userRes.lastInsertRowid);

  const catRes = db
    .prepare(
      `INSERT INTO categories (slug, name_ar, name_en, sort_order, is_active)
       VALUES ('timing-cat', 'قسم التوقيت', 'Timing Cat', 1, 1)`
    )
    .run();
  const catId = Number(catRes.lastInsertRowid);

  const provRes = db
    .prepare(
      `INSERT INTO providers (name, api_url, api_token, provider_type, is_active)
       VALUES ('Timing Prov', 'https://mhd-game.com/api', 'timing-tok', 'meqdad', 1)`
    )
    .run();
  const provId = Number(provRes.lastInsertRowid);

  const prodRes = db
    .prepare(
      `INSERT INTO products (category_id, name_ar, name_en, price_usd, cost_usd, provider_id, provider_product_code, is_active)
       VALUES (?, 'شحن اختبار توقيت', 'Timing Product', 5.0, 4.0, ?, '364', 1)`
    )
    .run(catId, provId);
  const prodId = Number(prodRes.lastInsertRowid);

  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const createdAtSql = formatUtcSqliteTimestamp(nowMs - 45_000);
  const validDoneSql = formatUtcSqliteTimestamp(nowMs - 15_000);

  // 1. Bounded timestamp resolution accepts valid provider completed_at, ignores future/pre-creation dates
  const boundedValid = resolveProviderFinalEventTimestamp({
    entry: { status: 'done', completed_at: validDoneSql },
    createdAt: createdAtSql,
    canonicalStatus: 'completed',
    nowMs,
  });
  assert.equal(boundedValid.completedAtSql, validDoneSql);
  assert.equal(boundedValid.elapsedSec, 30);

  const rejectedFuture = resolveProviderFinalEventTimestamp({
    entry: { status: 'done', completed_at: formatUtcSqliteTimestamp(nowMs + 3600_000) },
    createdAt: createdAtSql,
    canonicalStatus: 'completed',
    nowMs,
  });
  assert.equal(rejectedFuture.completedAtSql, formatUtcSqliteTimestamp(nowMs));
  assert.equal(rejectedFuture.elapsedSec, 45);

  const rejectedPreCreation = resolveProviderFinalEventTimestamp({
    entry: { status: 'done', completed_at: formatUtcSqliteTimestamp(nowMs - 120_000) },
    createdAt: createdAtSql,
    canonicalStatus: 'completed',
    nowMs,
  });
  assert.equal(rejectedPreCreation.completedAtSql, formatUtcSqliteTimestamp(nowMs));
  assert.equal(rejectedPreCreation.elapsedSec, 45);

  // 2. Async completion after initial dispatch (response_time_sec=1) updates to actual elapsed duration & keeps completed_at
  const compIns = db
    .prepare(
      `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, provider_id, response_time_sec, created_at)
       VALUES ('ORD-TIME-DONE', '77777777-7777-4777-8777-777777777777', ?, ?, 'شحن اختبار توقيت', 'Timing Product', 1, 5, 4, 5, '{"playerId":"9911"}', 'processing', 'web', ?, 1, ?)`
    )
    .run(userId, prodId, provId, createdAtSql);
  const compOrdId = Number(compIns.lastInsertRowid);

  const compOutcome = applyExternalProviderOrderPayload(
    compOrdId,
    { id: provId, name: 'Timing Prov', provider_type: 'meqdad' },
    { status: 'done', completed_at: validDoneSql, replay_api: ['DELIVERED-CODE-99'] },
    ''
  );
  assert.equal(compOutcome.changed, true);
  assert.equal(compOutcome.status, 'completed');

  const compRow = db.prepare('SELECT status, completed_at, response_time_sec FROM orders WHERE id = ?').get(compOrdId) as {
    status: string;
    completed_at: string;
    response_time_sec: number;
  };
  assert.equal(compRow.status, 'completed');
  assert.equal(compRow.completed_at, validDoneSql);
  assert.equal(compRow.response_time_sec, 30);

  // 3. Rejection also sets completed_at and refunds atomically
  db.prepare('UPDATE users SET balance_usd = 95 WHERE id = ?').run(userId);
  const rejIns = db
    .prepare(
      `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, provider_id, response_time_sec, created_at)
       VALUES ('ORD-TIME-REJ', '88888888-8888-4888-8888-888888888888', ?, ?, 'شحن اختبار توقيت', 'Timing Product', 1, 5, 4, 5, '{"playerId":"9922"}', 'processing', 'web', ?, 1, ?)`
    )
    .run(userId, prodId, provId, createdAtSql);
  const rejOrdId = Number(rejIns.lastInsertRowid);

  const rejOutcome = applyExternalProviderOrderPayload(
    rejOrdId,
    { id: provId, name: 'Timing Prov', provider_type: 'meqdad' },
    { status: 'reject', rejected_at: validDoneSql, message: 'Invalid player ID' },
    ''
  );
  assert.equal(rejOutcome.changed, true);
  assert.equal(rejOutcome.status, 'rejected');

  const rejRow = db.prepare('SELECT status, completed_at, response_time_sec FROM orders WHERE id = ?').get(rejOrdId) as {
    status: string;
    completed_at: string;
    response_time_sec: number;
  };
  assert.equal(rejRow.status, 'rejected');
  assert.equal(rejRow.completed_at, validDoneSql);
  assert.equal(rejRow.response_time_sec, 30);

  const userAfterRej = db.prepare('SELECT balance_usd FROM users WHERE id = ?').get(userId) as { balance_usd: number };
  assert.equal(userAfterRej.balance_usd, 100);
});



