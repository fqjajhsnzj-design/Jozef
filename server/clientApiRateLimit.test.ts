import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLIENT_API_BAN_DURATION_MS,
  CLIENT_API_BAN_SECONDS,
  CLIENT_API_DAILY_LIMIT,
  CLIENT_API_MINUTE_LIMIT,
  CLIENT_API_PRODUCTS_CACHE_TTL_MS,
  type CloudflareCacheLike,
  checkClientApiRateLimit,
  extractBearerOrApiToken,
  getCachedClientApiProducts,
  resetClientApiRateLimitStoreForTests,
  setCachedClientApiProducts,
} from './clientApiRateLimit.ts';
import { JosefCardClient } from '../src/sdk/josefCardClient.ts';

function createMockEdgeCache(): CloudflareCacheLike & { size: () => number } {
  const store = new Map<string, string>();
  return {
    async match(req: Request | string) {
      const key = typeof req === 'string' ? req : req.url;
      const body = store.get(key);
      if (!body) return undefined;
      return new Response(body, { headers: { 'Content-Type': 'application/json' } });
    },
    async put(req: Request | string, res: Response) {
      const key = typeof req === 'string' ? req : req.url;
      store.set(key, await res.text());
    },
    size: () => store.size,
  };
}

test('extracts api-token and Bearer token accurately', () => {
  assert.equal(extractBearerOrApiToken(' tok_1 ', null, null), 'tok_1');
  assert.equal(extractBearerOrApiToken(null, 'tok_2', null), 'tok_2');
  assert.equal(extractBearerOrApiToken(null, null, 'Bearer tok_3'), 'tok_3');
  assert.equal(extractBearerOrApiToken(null, null, null), '');
});

test('allows up to 60 requests/min and bans on request 61 for 35 minutes (2100s)', async () => {
  resetClientApiRateLimitStoreForTests();
  const edgeCache = createMockEdgeCache();
  const token = 'bot_token_minute_test';
  const baseTime = 1_700_000_000_000;

  for (let i = 1; i <= CLIENT_API_MINUTE_LIMIT; i++) {
    const res = await checkClientApiRateLimit(token, { nowMs: baseTime + i * 100, edgeCache });
    assert.equal(res.allowed, true, `Request #${i} should be allowed`);
    assert.equal(res.headers['X-RateLimit-Limit'], '60');
    assert.equal(res.headers['X-RateLimit-Remaining'], String(CLIENT_API_MINUTE_LIMIT - i));
  }

  // Request #61 triggers 35-minute ban
  const banned = await checkClientApiRateLimit(token, {
    nowMs: baseTime + 7000,
    edgeCache,
  });
  assert.equal(banned.allowed, false);
  assert.equal(banned.retryAfterSeconds, CLIENT_API_BAN_SECONDS);
  assert.equal(banned.headers['Retry-After'], '2100');
  assert.equal(banned.headers['X-RateLimit-Remaining'], '0');
  assert.equal(banned.body?.status, 'ERROR');
  assert.equal(banned.body?.error_code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(banned.body?.limit_type, 'minute');
  assert.equal(banned.body?.retry_after_seconds, 2100);
  assert.match(banned.body?.reason || '', /35 دقيقة/);

  // Subsequent attempt 5 minutes later is still banned with 1800s left (does not reset ban duration)
  const stillBanned = await checkClientApiRateLimit(token, {
    nowMs: baseTime + 7000 + 5 * 60 * 1000,
    edgeCache,
  });
  assert.equal(stillBanned.allowed, false);
  assert.equal(stillBanned.retryAfterSeconds, 1800);

  // Different token is completely unaffected
  const otherToken = await checkClientApiRateLimit('another_bot_token', {
    nowMs: baseTime + 8000,
    edgeCache,
  });
  assert.equal(otherToken.allowed, true);

  // After 35 minutes pass, the ban expires and allows requests again
  const afterBan = await checkClientApiRateLimit(token, {
    nowMs: baseTime + 7000 + CLIENT_API_BAN_DURATION_MS + 1000,
    edgeCache,
  });
  assert.equal(afterBan.allowed, true);
});

test('enforces 1500 daily limit across multiple minutes and bans for 35 minutes on 1501', async () => {
  resetClientApiRateLimitStoreForTests();
  const token = 'bot_token_daily_test';
  let t = 1_700_100_000_000;

  // Send 50 requests every 70 seconds -> stays under 60/min, reaches 1500 in 30 windows
  for (let windowIdx = 0; windowIdx < 30; windowIdx++) {
    t += 70_000;
    for (let j = 0; j < 50; j++) {
      const r = await checkClientApiRateLimit(token, { nowMs: t + j });
      assert.equal(r.allowed, true);
    }
  }

  // 1501st request in the same 24h window triggers daily ban
  const exceeded = await checkClientApiRateLimit(token, { nowMs: t + 70_000 });
  assert.equal(exceeded.allowed, false);
  assert.equal(exceeded.body?.error_code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(exceeded.body?.limit_type, 'daily');
  assert.equal(exceeded.retryAfterSeconds, 2100);
  assert.match(exceeded.body?.reason || '', /35 دقيقة/);
  assert.match(exceeded.body?.error || '', /تجاوز المتجر الخاص بك الحدود اليومية/);
});

test('caches /client/api/products per VIP tier for 45 seconds without hitting DB', async () => {
  resetClientApiRateLimitStoreForTests();
  const edgeCache = createMockEdgeCache();
  const now = 1_700_200_000_000;

  assert.equal(await getCachedClientApiProducts(null, { nowMs: now, edgeCache }), null);

  await setCachedClientApiProducts(null, [{ id: 1, price: 2.5 }], { nowMs: now, edgeCache });
  const hit = await getCachedClientApiProducts(null, { nowMs: now + 10_000, edgeCache });
  assert.equal(hit, JSON.stringify([{ id: 1, price: 2.5 }]));

  // VIP tier 3 has isolated cache entry
  assert.equal(await getCachedClientApiProducts(3, { nowMs: now + 10_000, edgeCache }), null);

  // Expires after 45s TTL in memory
  const afterExpiry = await getCachedClientApiProducts(null, {
    nowMs: now + CLIENT_API_PRODUCTS_CACHE_TTL_MS + 1000,
    edgeCache: null,
  });
  assert.equal(afterExpiry, null);
});

test('JosefCardClient handles HTTP 429 cleanly without retrying', async () => {
  let attempts = 0;
  const client = new JosefCardClient({
    apiToken: 'bot_token_429',
    maxRetries: 2,
    retryDelayMs: 50,
    fetchImpl: async () => {
      attempts++;
      return new Response(
        JSON.stringify({
          status: 'ERROR',
          error_code: 'RATE_LIMIT_EXCEEDED',
          error: 'تجاوز المتجر الخاص بك الحدود اليومية، الرجاء تحسين متجرك من قبل المبرمج حتى لا يُحظر مرة أخرى.',
          reason: 'تم تجاوز الحد المسموح (60 طلب في الدقيقة أو 1500 طلب في اليوم) وتم إيقاف الربط مؤقتاً لمدة 35 دقيقة لتخفيف الضغط على الخادم.',
          retry_after_seconds: 2100,
        }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '2100' } }
      );
    },
  });

  const res = await client.getProfile();
  assert.equal(attempts, 1);
  assert.equal(res.ok, false);
  assert.equal(res.status_code, 429);
  assert.equal(res.data, null);
  assert.match(res.error_message || '', /2100/);
  assert.match(res.error_message || '', /تجاوز المتجر الخاص بك الحدود اليومية/);
});
