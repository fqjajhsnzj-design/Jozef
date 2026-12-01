import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_JOSEF_BASE_URL,
  JosefCardClient,
  extractBalance,
  extractEmail,
  formatOrdersForBot,
  formatProfileForBot,
  parseExactFloat,
  sanitizeBaseUrl,
  sanitizeToken,
} from './josefCardClient.ts';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('sanitizes base URL and API token cleanly', () => {
  const b1 = sanitizeBaseUrl('  https://jozef.jozefcarde.workers.dev/api/client/api/  ');
  assert.equal(b1.ok, true);
  if (b1.ok) assert.equal(b1.url, DEFAULT_JOSEF_BASE_URL);

  const b2 = sanitizeBaseUrl('  https://jozef.jozefcarde.workers.dev/api/me ');
  assert.equal(b2.ok, true);
  if (b2.ok) assert.equal(b2.url, DEFAULT_JOSEF_BASE_URL);

  const bad = sanitizeBaseUrl('not-a-valid-url');
  assert.equal(bad.ok, false);

  assert.equal(sanitizeToken('  Bearer  my_secret_token_123  '), 'my_secret_token_123');
  assert.equal(sanitizeToken(' "tok_abc" '), 'tok_abc');
});

test('extracts exact decimal balance and email across fallback structures', () => {
  assert.equal(parseExactFloat('499.9273'), 499.9273);
  assert.equal(parseExactFloat(''), null);
  assert.equal(parseExactFloat(0), 0);

  // Empty balance falls back to balance_usd instead of turning into 0
  assert.equal(extractBalance({ balance: '', balance_usd: 499.9273 }), 499.9273);
  assert.equal(extractBalance({ data: { balance: '12.3456' } }), 12.3456);
  assert.equal(extractBalance({ status: 'OK' }), null);

  assert.equal(
    extractEmail({ user: { email: 'j96211535@gmail.com' }, email: 'other@example.com' }),
    'j96211535@gmail.com'
  );
  assert.equal(extractEmail({ data: { email: 'fallback@example.com' } }), 'fallback@example.com');
});

test('getProfile accurately parses verified JOZEF CARD Worker response', async () => {
  let requestedUrl = '';
  let sentTokenHeader = '';

  const client = new JosefCardClient({
    baseUrl: '  https://jozef.jozefcarde.workers.dev/ ',
    apiToken: '  tok_live_999  ',
    fetchImpl: async (input, init) => {
      requestedUrl = String(input);
      sentTokenHeader = String((init?.headers as Record<string, string>)['api-token'] || '');
      return mockJsonResponse({
        status: 'OK',
        balance: 499.9273,
        balance_usd: 499.9273,
        debit_balance: 0,
        debit_enabled: false,
        debit_limit: 0,
        currency: 'شام كاش',
        user: {
          id: 1,
          username: 'jozefcard',
          full_name: 'JOZEF CARD',
          email: 'j96211535@gmail.com',
          vip_tier_id: null,
          vip_tier_name: '',
          preferred_currency: 'شام كاش',
        },
      });
    },
  });

  const res = await client.getProfile();
  assert.equal(requestedUrl, 'https://jozef.jozefcarde.workers.dev/api/client/api/profile');
  assert.equal(sentTokenHeader, 'tok_live_999');
  assert.equal(res.ok, true);
  assert.equal(res.status_code, 200);
  assert.equal(res.error_message, null);
  assert.ok(res.data);
  assert.equal(res.data.balance, 499.9273);
  assert.equal(res.data.balance_usd, 499.9273);
  assert.equal(res.data.currency, 'شام كاش');
  assert.equal(res.data.email, 'j96211535@gmail.com');
  assert.equal(res.data.user.email, 'j96211535@gmail.com');
  assert.equal(res.data.user.username, 'jozefcard');

  const botMsg = formatProfileForBot(res);
  assert.match(botMsg, /499\.9273/);
  assert.match(botMsg, /j96211535@gmail\.com/);
});

test('does NOT retry 401 or 404 and never masks failures as balance 0', async () => {
  let attempts401 = 0;
  const client401 = new JosefCardClient({
    apiToken: 'invalid_token',
    maxRetries: 2,
    retryDelayMs: 50,
    fetchImpl: async () => {
      attempts401++;
      return mockJsonResponse(
        { status: 'ERROR', error: 'Missing or invalid api-token header' },
        401
      );
    },
  });

  const r401 = await client401.getProfile();
  assert.equal(attempts401, 1);
  assert.equal(r401.ok, false);
  assert.equal(r401.status_code, 401);
  assert.equal(r401.data, null);
  assert.match(r401.error_message || '', /HTTP 401/);
  assert.match(r401.error_message || '', /Missing or invalid api-token header/);

  let attempts404 = 0;
  const client404 = new JosefCardClient({
    apiToken: 'tok_live_999',
    prefix: '/client/api',
    maxRetries: 2,
    retryDelayMs: 50,
    fetchImpl: async () => {
      attempts404++;
      return mockJsonResponse({ status: 'ERROR', error: 'Unknown Client API endpoint' }, 404);
    },
  });

  const r404 = await client404.getProfile();
  assert.equal(attempts404, 1);
  assert.equal(r404.ok, false);
  assert.equal(r404.status_code, 404);
  assert.match(r404.error_message || '', /HTTP 404/);
});

test('retries transient 5xx and succeeds on recovery', async () => {
  let attempts = 0;
  const client = new JosefCardClient({
    apiToken: 'tok_live_999',
    maxRetries: 2,
    retryDelayMs: 50,
    fetchImpl: async () => {
      attempts++;
      if (attempts < 3) {
        return mockJsonResponse({ status: 'ERROR', error: 'Temporary outage' }, 503);
      }
      return mockJsonResponse({
        status: 'OK',
        balance: 499.9273,
        balance_usd: 499.9273,
        currency: 'USD',
        user: { id: 1, username: 'jozefcard', full_name: 'JOZEF CARD', email: 'j96211535@gmail.com' },
      });
    },
  });

  const res = await client.getProfile();
  assert.equal(attempts, 3);
  assert.equal(res.ok, true);
  assert.equal(res.data?.balance, 499.9273);
});

test('handles request timeout cleanly without returning fake zero balance', async () => {
  let attempts = 0;
  const client = new JosefCardClient({
    apiToken: 'tok_live_999',
    timeoutMs: 500,
    maxRetries: 1,
    retryDelayMs: 50,
    fetchImpl: (_input, init) =>
      new Promise((_resolve, reject) => {
        attempts++;
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });

  const res = await client.getProfile();
  assert.equal(attempts, 2);
  assert.equal(res.ok, false);
  assert.equal(res.status_code, 0);
  assert.equal(res.data, null);
  assert.match(res.error_message || '', /مهلة الاتصال|timeout/i);
});

test('getProducts and checkOrders parse Worker payloads accurately', async () => {
  const client = new JosefCardClient({
    apiToken: 'tok_live_999',
    prefix: '/api/client/api',
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes('/products')) {
        return mockJsonResponse([
          {
            id: 12,
            category_id: 3,
            category_name: 'ألعاب',
            name: 'PUBG 60 UC',
            name_ar: 'شدات ببجي 60',
            name_en: 'PUBG 60 UC',
            price: 0.95,
            price_usd: 0.95,
            currency: 'USD',
            type: 'api',
            product_type: 'api',
            min_qty: 1,
            max_qty: 10,
            in_stock: true,
            available: true,
            params: ['playerId'],
          },
        ]);
      }
      if (url.includes('/check')) {
        return mockJsonResponse({
          status: 'OK',
          data: [
            {
              order_id: 1048,
              order_code: 'AC-1048',
              order_uuid: '550e8400-e29b-41d4-a716-446655440000',
              status: 'done',
              provider_status: 'completed',
              price: 0.95,
              qty: 1,
              replay_api: 'Delivered successfully',
              created_at: '2026-11-28 10:00:00',
            },
          ],
        });
      }
      return mockJsonResponse({ status: 'ERROR', error: 'Unknown Client API endpoint' }, 404);
    },
  });

  const productsRes = await client.getProducts();
  assert.equal(productsRes.ok, true);
  assert.equal(productsRes.data?.length, 1);
  assert.equal(productsRes.data?.[0].price_usd, 0.95);
  assert.deepEqual(productsRes.data?.[0].params, ['playerId']);

  const checkRes = await client.checkOrders(['1048', '550e8400-e29b-41d4-a716-446655440000']);
  assert.equal(checkRes.ok, true);
  assert.equal(checkRes.data?.[0].status, 'done');
  assert.equal(checkRes.data?.[0].replay_api, 'Delivered successfully');

  const ordersText = formatOrdersForBot(checkRes);
  assert.match(ordersText, /AC-1048/);
  assert.match(ordersText, /Delivered successfully/);
});
