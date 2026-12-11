import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jozef-pull-ratelimit-test-'));
process.env.DB_PATH = path.join(tempDbDir, 'test.db');

const { db, initializeDatabase } = await import('./db.ts');
const {
  fetchExternalProviderCatalog,
  fetchExternalProviderContent,
  normalizeProviderCatalogItems,
} = await import('./helpers.ts');
const { runExpressFullProviderPullBatch } = await import('./prompt4Routes.ts');
const {
  ProviderRateLimitController,
  ProviderRateLimitError,
  buildCatalogFetchRequestSpec,
  invalidateProviderCatalogCache,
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

test('builds protocol-aware catalog requests for Meqdad, SMM Panel v2, and Custom REST', () => {
  const meqdadReq = buildCatalogFetchRequestSpec({
    api_url: 'https://mhd-game.com',
    api_token: 'tok-mhd-1',
    provider_type: 'meqdad',
    auth_type: 'api_token',
    auth_config_json: '{}',
  });
  assert.equal(meqdadReq.method, 'GET');
  assert.equal(meqdadReq.url, 'https://mhd-game.com/client/api/products');
  assert.equal(meqdadReq.headers['api-token'], 'tok-mhd-1');

  const smmReq = buildCatalogFetchRequestSpec({
    api_url: 'https://smm-panel.example/api/v2',
    api_token: 'tok-smm-key',
    provider_type: 'smm',
    auth_type: 'api_token',
    auth_config_json: JSON.stringify({ request_format: 'form', services_action: 'services' }),
  });
  assert.equal(smmReq.method, 'POST');
  assert.equal(smmReq.url, 'https://smm-panel.example/api/v2');
  const form = new URLSearchParams(smmReq.body || '');
  assert.equal(form.get('key'), 'tok-smm-key');
  assert.equal(form.get('action'), 'services');

  const restReq = buildCatalogFetchRequestSpec(
    {
      api_url: 'https://vendor-cards.example/v1/orders',
      api_token: 'bearer-tok-99',
      provider_type: 'custom_rest',
      auth_type: 'bearer',
      auth_config_json: JSON.stringify({
        catalog_url: 'https://vendor-cards.example/v1/catalog?page={page}',
        catalog_method: 'GET',
      }),
    },
    { page: 3 }
  );
  assert.equal(restReq.method, 'GET');
  assert.equal(restReq.url, 'https://vendor-cards.example/v1/catalog?page=3');
  assert.equal(restReq.headers.Authorization, 'Bearer bearer-tok-99');
});

test('paginates multi-page REST catalogs and caches results within TTL to avoid redundant calls', async () => {
  const prov = {
    id: 9101,
    name: 'Paginated REST Catalog',
    api_url: 'https://paginated-catalog.example/api',
    api_token: 'rest-key-1',
    provider_type: 'custom_rest',
    auth_type: 'bearer',
    auth_config_json: JSON.stringify({
      catalog_url: 'https://paginated-catalog.example/api/items',
      rate_limit_rpm: 300,
      min_delay_ms: 0,
    }),
  };

  invalidateProviderCatalogCache(prov.id);
  const fetchedUrls: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    fetchedUrls.push(urlStr);
    if (urlStr.includes('page=2')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'P2', name: 'Card $20', price: 19.5, category: 'Gift Cards' },
          ],
          meta: { current_page: 2, last_page: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        data: [
          { id: 'P1', name: 'Card $10', price: 9.5, category: 'Gift Cards' },
        ],
        meta: { current_page: 1, last_page: 2 },
        next_page_url: 'https://paginated-catalog.example/api/items?page=2',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const first = await fetchExternalProviderCatalog(prov, { forceRefresh: true });
    assert.equal(first.length, 2);
    assert.deepEqual(first.map((x) => x.provider_product_code), ['P1', 'P2']);
    assert.equal(fetchedUrls.length, 2);

    // Cached call should hit memory cache without calling fetch
    const second = await fetchExternalProviderCatalog(prov);
    assert.equal(second.length, 2);
    assert.equal(fetchedUrls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    invalidateProviderCatalogCache(prov.id);
  }
});

test('enforces strict per-provider serial execution and minimum inter-request delay', async () => {
  const controller = new ProviderRateLimitController();
  const prov = {
    id: 9102,
    name: 'Paced Provider',
    api_url: 'https://paced.example',
    provider_type: 'meqdad',
    auth_config_json: JSON.stringify({ rate_limit_rpm: 600, min_delay_ms: 45, max_retries: 2 }),
  };

  let inFlight = 0;
  let maxInFlight = 0;
  const starts: number[] = [];

  await Promise.all(
    [1, 2, 3].map((idx) =>
      controller.schedule(prov, async () => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        starts.push(Date.now());
        await new Promise((r) => setTimeout(r, 10));
        inFlight -= 1;
        return { httpStatus: 200, parsedBody: { ok: true }, rawText: '', value: idx };
      })
    )
  );

  assert.equal(maxInFlight, 1);
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 40, `Expected >=40ms spacing, got ${starts[1] - starts[0]}ms`);
  assert.ok(starts[2] - starts[1] >= 40, `Expected >=40ms spacing, got ${starts[2] - starts[1]}ms`);
});

test('retries transient 429 inline and surfaces ProviderRateLimitError when cooldown exceeds limit', async () => {
  const controller = new ProviderRateLimitController();
  const prov = {
    id: 9103,
    name: 'Rate Limited Provider',
    api_url: 'https://ratelimit.example',
    provider_type: 'meqdad',
    auth_config_json: JSON.stringify({
      rate_limit_rpm: 600,
      min_delay_ms: 0,
      max_retries: 2,
      backoff_base_ms: 30,
    }),
  };

  let attempt = 0;
  const okRes = await controller.schedule(
    prov,
    async () => {
      attempt += 1;
      if (attempt === 1) {
        return { httpStatus: 429, retryAfterHeader: null, parsedBody: null, rawText: 'Too Many Requests' };
      }
      return { httpStatus: 200, parsedBody: { ok: true }, rawText: '', value: 'recovered' };
    },
    { maxInlineRetryWaitMs: 5000 }
  );
  assert.equal(okRes.value, 'recovered');
  assert.equal(attempt, 2);

  // When Retry-After exceeds maxInlineRetryWaitMs (e.g. 25s), fail gracefully with ProviderRateLimitError instead of hanging
  await assert.rejects(
    () =>
      controller.schedule(
        prov,
        async () => ({ httpStatus: 429, retryAfterHeader: '25', parsedBody: null, rawText: 'Rate limit exceeded' }),
        { maxInlineRetryWaitMs: 200 }
      ),
    (err: unknown) => err instanceof ProviderRateLimitError && err.retryAfterSec === 25
  );
});

test('SMM single-shot full pull skips root tree probe, creates category hierarchy, and auto-binds link field', async () => {
  const smmProvId = Number(
    db
      .prepare(
        `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active)
         VALUES ('SMM FullPull Mock', 'https://smm-catalog.example/api/v2', 'smm-tok-1', 'smm', 'api_token', ?, 1)`
      )
      .run(JSON.stringify({ request_format: 'form', rate_limit_rpm: 300, min_delay_ms: 0 }))
      .lastInsertRowid
  );
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(smmProvId) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type: string;
    auth_type: string;
    auth_config_json: string;
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify([
        { service: 501, name: 'Instagram Followers HQ', type: 'Default', category: 'Instagram > Followers', rate: '1.25', min: '50', max: '10000' },
        { service: 502, name: 'TikTok Likes Fast', type: 'Default', category: 'TikTok > Likes', rate: '0.80', min: '100', max: '50000' },
      ]),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    // Normalize SMM items directly checks link field
    const normalized = normalizeProviderCatalogItems([
      { service: 501, name: 'Instagram Followers HQ', type: 'Default', rate: '1.25' },
    ]);
    assert.equal(normalized[0].provider_product_code, '501');
    assert.equal(normalized[0].required_fields[0]?.key, 'link');

    // Step 1 of full-pull skips /content/0 and switches straight to flat fallback
    const initStep = await runExpressFullProviderPullBatch(prov, {
      queue_items: [{ external_id: '0', local_parent_id: null, depth: 0 }],
      profit_percent: 20,
    });
    assert.equal(initStep.mode, 'switch_flat_fallback');
    assert.equal(initStep.should_flat_fallback, true);

    // Step 2 pulls all SMM services grouped into nested categories with profit markup applied
    const flatStep = await runExpressFullProviderPullBatch(prov, {
      use_flat_fallback: true,
      flat_fallback_offset: 0,
      flat_batch_size: 50,
      profit_percent: 20,
    });
    assert.equal(flatStep.done, true);
    assert.equal(flatStep.products_imported, 2);

    const p501 = db
      .prepare('SELECT * FROM products WHERE provider_id = ? AND provider_product_code = ?')
      .get(smmProvId, '501') as Record<string, any>;
    assert.ok(p501);
    assert.equal(Number(p501.price_usd), 1.5);
    assert.ok(String(p501.required_fields_json).includes('"link"'));

    const cp = db.prepare('SELECT status, flat_total FROM provider_pull_checkpoints WHERE provider_id = ?').get(smmProvId) as {
      status: string;
      flat_total: number;
    };
    assert.equal(cp.status, 'completed');
    assert.equal(cp.flat_total, 2);
  } finally {
    globalThis.fetch = originalFetch;
    invalidateProviderCatalogCache(smmProvId);
  }
});

test('Full pull saves partial DB progress & checkpoint on 429 Rate Limit and resumes cleanly without duplicates', async () => {
  const mhdProvId = Number(
    db
      .prepare(
        `INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active)
         VALUES ('Meqdad Resume Mock', 'https://mhd-resume.example', 'mhd-tok-resume', 'meqdad', 'api_token', ?, 1)`
      )
      .run(JSON.stringify({ rate_limit_rpm: 300, min_delay_ms: 0 }))
      .lastInsertRowid
  );
  const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(mhdProvId) as {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type: string;
    auth_type: string;
    auth_config_json: string;
  };

  let failCat20WithRateLimit = true;

  const mockFetchContent = async (
    _p: {
      id: number;
      name: string;
      api_url: string;
      api_token: string;
      provider_type?: string;
      auth_type?: string;
      auth_config_json?: string;
    },
    catId: string | number
  ) => {
    const idStr = String(catId);
    if (idStr === '0') {
      return {
        categories: [
          { id: 'cat-10', name: 'قسم الألعاب', name_en: 'Games', parent_id: '0', image_url: '', sort_order: 1 },
          { id: 'cat-20', name: 'قسم البطاقات', name_en: 'Cards', parent_id: '0', image_url: '', sort_order: 2 },
        ],
        products: [],
      };
    }
    if (idStr === 'cat-10') {
      return {
        categories: [],
        products: normalizeProviderCatalogItems([
          { id: 'GAME-UC-60', name: 'ببجي 60 شدة', price: 0.9, params: ['player_id'] },
        ]),
      };
    }
    if (idStr === 'cat-20') {
      if (failCat20WithRateLimit) {
        throw new ProviderRateLimitError('تم تجاوز حد الطلبات مؤقتاً — انتظر 15 ثانية', {
          httpStatus: 429,
          retryAfterSec: 15,
        });
      }
      return {
        categories: [],
        products: normalizeProviderCatalogItems([
          { id: 'CARD-PSN-10', name: 'بلايستيشن 10$', price: 9.8 },
        ]),
      };
    }
    return { categories: [], products: [] };
  };

  // Batch 1: root -> discovers cat-10 and cat-20
  const batch1 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: [{ external_id: '0', local_parent_id: null, depth: 0 }], profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(batch1.ok, true);
  assert.equal(batch1.discovered_children.length, 2);

  // Batch 2: process cat-10 & cat-20 -> cat-10 succeeds & commits, cat-20 hits 429!
  const batch2 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: batch1.discovered_children, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(batch2.rate_limited, true);
  assert.equal(batch2.paused, true);
  assert.equal(batch2.partial_saved, true);
  assert.equal(batch2.retry_after_sec, 15);
  assert.equal(batch2.products_imported, 1);

  // Checkpoint must preserve remaining cat-20 node in DB
  const cpPaused = db.prepare('SELECT * FROM provider_pull_checkpoints WHERE provider_id = ?').get(mhdProvId) as Record<string, any>;
  assert.equal(cpPaused.status, 'paused_rate_limit');
  assert.equal(cpPaused.retry_after_sec, 15);
  const savedQueue = JSON.parse(cpPaused.queue_json);
  assert.equal(savedQueue.length, 1);
  assert.equal(savedQueue[0].external_id, 'cat-20');

  // Verify cat-10 product persisted even though batch 2 paused on cat-20
  const pGame = db.prepare('SELECT * FROM products WHERE provider_id = ? AND provider_product_code = ?').get(mhdProvId, 'GAME-UC-60');
  assert.ok(pGame);

  // Resume from checkpoint once cooldown clears
  failCat20WithRateLimit = false;
  const batch3 = await runExpressFullProviderPullBatch(
    prov,
    { queue_items: savedQueue, profit_percent: 10 },
    { fetchContent: mockFetchContent }
  );
  assert.equal(batch3.ok, true);
  assert.equal(batch3.done, true);
  assert.equal(batch3.products_imported, 1);

  const pCard = db.prepare('SELECT * FROM products WHERE provider_id = ? AND provider_product_code = ?').get(mhdProvId, 'CARD-PSN-10');
  assert.ok(pCard);

  // Zero duplicates check
  const allProvsCount = (db.prepare('SELECT COUNT(*) as c FROM products WHERE provider_id = ?').get(mhdProvId) as { c: number }).c;
  assert.equal(allProvsCount, 2);

  // Keep fetchExternalProviderContent referenced cleanly
  assert.equal(typeof fetchExternalProviderContent, 'function');
});
