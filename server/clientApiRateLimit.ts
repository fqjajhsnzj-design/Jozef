import { createHash } from 'node:crypto';

export const CLIENT_API_MINUTE_LIMIT = 60;
export const CLIENT_API_DAILY_LIMIT = 1500;
export const CLIENT_API_MINUTE_WINDOW_MS = 60 * 1000;
export const CLIENT_API_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CLIENT_API_BAN_DURATION_MS = 35 * 60 * 1000; // 35 minutes
export const CLIENT_API_BAN_SECONDS = 2100;
export const CLIENT_API_PRODUCTS_CACHE_TTL_SEC = 45;
export const CLIENT_API_PRODUCTS_CACHE_TTL_MS = CLIENT_API_PRODUCTS_CACHE_TTL_SEC * 1000;

export interface ClientRateLimitState {
  minuteWindowStart: number;
  minuteCount: number;
  dayWindowStart: number;
  dayCount: number;
  banUntil: number;
  banReason: 'minute' | 'daily' | '';
}

export interface ClientRateLimitPayload {
  status: 'ERROR';
  error_code: 'RATE_LIMIT_EXCEEDED';
  limit_type: 'minute' | 'daily';
  error: string;
  reason: string;
  retry_after_seconds: number;
  ban_until: string;
}

export interface ClientRateLimitCheckResult {
  allowed: boolean;
  headers: Record<string, string>;
  retryAfterSeconds: number;
  minuteRemaining: number;
  dayRemaining: number;
  body?: ClientRateLimitPayload;
}

export interface CloudflareCacheLike {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
}

const MAX_MEMORY_ENTRIES = 5000;
const rlMemoryStore = new Map<string, ClientRateLimitState>();
const productsMemoryCache = new Map<string, { expiresAt: number; payloadJson: string }>();
let productsCacheVersion = 1;

export function hashClientApiToken(token: string): string {
  return createHash('sha256').update(String(token || '').trim()).digest('hex');
}

export function extractBearerOrApiToken(
  apiTokenHeader?: string | string[] | null,
  apiTokenUnderscoreHeader?: string | string[] | null,
  authHeader?: string | null
): string {
  const pick = (v?: string | string[] | null): string => {
    if (typeof v === 'string') return v.trim();
    if (Array.isArray(v) && typeof v[0] === 'string') return v[0].trim();
    return '';
  };
  let token = pick(apiTokenHeader) || pick(apiTokenUnderscoreHeader);
  if (!token && typeof authHeader === 'string' && /^bearer\s+/i.test(authHeader)) {
    token = authHeader.replace(/^bearer\s+/i, '').trim();
  }
  return token;
}

function pruneMemoryStoreIfNeeded(now: number): void {
  if (rlMemoryStore.size < MAX_MEMORY_ENTRIES) return;
  for (const [key, entry] of rlMemoryStore.entries()) {
    const dayExpired = now - entry.dayWindowStart >= CLIENT_API_DAILY_WINDOW_MS;
    const banExpired = entry.banUntil <= now;
    if (dayExpired && banExpired) {
      rlMemoryStore.delete(key);
    }
    if (rlMemoryStore.size < MAX_MEMORY_ENTRIES * 0.8) break;
  }
  if (rlMemoryStore.size >= MAX_MEMORY_ENTRIES) {
    const firstKey = rlMemoryStore.keys().next().value;
    if (firstKey) rlMemoryStore.delete(firstKey);
  }
}

function buildBanResponsePayload(
  reasonType: 'minute' | 'daily',
  retryAfterSeconds: number,
  banUntilMs: number
): ClientRateLimitPayload {
  const isDaily = reasonType === 'daily';
  return {
    status: 'ERROR',
    error_code: 'RATE_LIMIT_EXCEEDED',
    limit_type: reasonType,
    error: isDaily
      ? 'تجاوز المتجر الخاص بك الحدود اليومية، الرجاء تحسين متجرك من قبل المبرمج حتى لا يُحظر مرة أخرى.'
      : 'تجاوز المتجر الخاص بك حد الطلبات المسموح في الدقيقة (60 طلب/دقيقة)، الرجاء تحسين متجرك من قبل المبرمج حتى لا يُحظر مرة أخرى.',
    reason: isDaily
      ? 'تم تجاوز الحد المسموح (60 طلب في الدقيقة أو 1500 طلب في اليوم — الحد اليومي 1500 طلب) وتم إيقاف الربط مؤقتاً لمدة 35 دقيقة لتخفيف الضغط على الخادم.'
      : 'تم تجاوز الحد المسموح (60 طلب في الدقيقة أو 1500 طلب في اليوم — حد الدقيقة 60 طلب) وتم إيقاف الربط مؤقتاً لمدة 35 دقيقة لتخفيف الضغط على الخادم.',
    retry_after_seconds: retryAfterSeconds,
    ban_until: new Date(banUntilMs).toISOString(),
  };
}

function getCacheRequestUrl(tokenHash: string): string {
  return `https://ratelimit.antwan-card.internal/v1/client-api/rl/${tokenHash}`;
}

function mergeRateLimitStates(
  now: number,
  mem: ClientRateLimitState | undefined,
  cached: ClientRateLimitState | undefined
): ClientRateLimitState {
  const base: ClientRateLimitState = {
    minuteWindowStart: now,
    minuteCount: 0,
    dayWindowStart: now,
    dayCount: 0,
    banUntil: 0,
    banReason: '',
  };

  for (const src of [mem, cached]) {
    if (!src) continue;
    if (src.banUntil > now && src.banUntil > base.banUntil) {
      base.banUntil = src.banUntil;
      base.banReason = src.banReason || 'daily';
    }
    if (now - src.minuteWindowStart < CLIENT_API_MINUTE_WINDOW_MS) {
      if (now - base.minuteWindowStart >= CLIENT_API_MINUTE_WINDOW_MS || base.minuteCount === 0) {
        base.minuteWindowStart = src.minuteWindowStart;
        base.minuteCount = src.minuteCount;
      } else {
        base.minuteWindowStart = Math.min(base.minuteWindowStart, src.minuteWindowStart);
        base.minuteCount = Math.max(base.minuteCount, src.minuteCount);
      }
    }
    if (now - src.dayWindowStart < CLIENT_API_DAILY_WINDOW_MS) {
      if (now - base.dayWindowStart >= CLIENT_API_DAILY_WINDOW_MS || base.dayCount === 0) {
        base.dayWindowStart = src.dayWindowStart;
        base.dayCount = src.dayCount;
      } else {
        base.dayWindowStart = Math.min(base.dayWindowStart, src.dayWindowStart);
        base.dayCount = Math.max(base.dayCount, src.dayCount);
      }
    }
  }

  return base;
}

export async function checkClientApiRateLimit(
  rawToken: string,
  options?: {
    nowMs?: number;
    edgeCache?: CloudflareCacheLike | null;
    waitUntil?: (p: Promise<unknown>) => void;
    namespace?: string;
  }
): Promise<ClientRateLimitCheckResult> {
  const now = options?.nowMs ?? Date.now();
  const ns = options?.namespace ? `${options.namespace}:` : '';
  const tokenHash = hashClientApiToken(`${ns}${rawToken}`);
  const edgeCache = options?.edgeCache ?? null;

  let cachedState: ClientRateLimitState | undefined;
  if (edgeCache) {
    try {
      const matched = await edgeCache.match(new Request(getCacheRequestUrl(tokenHash)));
      if (matched) {
        const parsed = (await matched.json().catch(() => null)) as ClientRateLimitState | null;
        if (parsed && typeof parsed === 'object') {
          cachedState = parsed;
        }
      }
    } catch {
      // Non-fatal: continue with in-memory store
    }
  }

  const memState = rlMemoryStore.get(tokenHash);
  const state = mergeRateLimitStates(now, memState, cachedState);

  // 1) Already inside active 35-minute temporary ban -> reject immediately (0 D1 reads)
  if (state.banUntil > now) {
    rlMemoryStore.set(tokenHash, state);
    const retryAfterSeconds = Math.max(1, Math.ceil((state.banUntil - now) / 1000));
    const reasonType = state.banReason === 'minute' ? 'minute' : 'daily';
    const headers: Record<string, string> = {
      'Retry-After': String(retryAfterSeconds),
      'X-RateLimit-Limit': String(reasonType === 'daily' ? CLIENT_API_DAILY_LIMIT : CLIENT_API_MINUTE_LIMIT),
      'X-RateLimit-Limit-Minute': String(CLIENT_API_MINUTE_LIMIT),
      'X-RateLimit-Limit-Day': String(CLIENT_API_DAILY_LIMIT),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(Math.ceil(state.banUntil / 1000)),
    };
    return {
      allowed: false,
      headers,
      retryAfterSeconds,
      minuteRemaining: 0,
      dayRemaining: 0,
      body: buildBanResponsePayload(reasonType, retryAfterSeconds, state.banUntil),
    };
  }

  // 2) Reset expired windows and increment counters
  if (now - state.minuteWindowStart >= CLIENT_API_MINUTE_WINDOW_MS) {
    state.minuteWindowStart = now;
    state.minuteCount = 0;
  }
  if (now - state.dayWindowStart >= CLIENT_API_DAILY_WINDOW_MS) {
    state.dayWindowStart = now;
    state.dayCount = 0;
  }

  state.minuteCount += 1;
  state.dayCount += 1;
  state.banUntil = 0;
  state.banReason = '';

  const exceededDaily = state.dayCount > CLIENT_API_DAILY_LIMIT;
  const exceededMinute = state.minuteCount > CLIENT_API_MINUTE_LIMIT;

  if (exceededDaily || exceededMinute) {
    const reasonType: 'minute' | 'daily' = exceededDaily ? 'daily' : 'minute';
    state.banUntil = now + CLIENT_API_BAN_DURATION_MS;
    state.banReason = reasonType;

    pruneMemoryStoreIfNeeded(now);
    rlMemoryStore.set(tokenHash, state);

    if (edgeCache) {
      const writePromise = edgeCache
        .put(
          new Request(getCacheRequestUrl(tokenHash)),
          new Response(JSON.stringify(state), {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'public, max-age=86400',
            },
          })
        )
        .catch(() => undefined);
      if (options?.waitUntil) {
        options.waitUntil(writePromise);
      } else {
        await writePromise;
      }
    }

    const headers: Record<string, string> = {
      'Retry-After': String(CLIENT_API_BAN_SECONDS),
      'X-RateLimit-Limit': String(reasonType === 'daily' ? CLIENT_API_DAILY_LIMIT : CLIENT_API_MINUTE_LIMIT),
      'X-RateLimit-Limit-Minute': String(CLIENT_API_MINUTE_LIMIT),
      'X-RateLimit-Limit-Day': String(CLIENT_API_DAILY_LIMIT),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(Math.ceil(state.banUntil / 1000)),
    };

    return {
      allowed: false,
      headers,
      retryAfterSeconds: CLIENT_API_BAN_SECONDS,
      minuteRemaining: 0,
      dayRemaining: 0,
      body: buildBanResponsePayload(reasonType, CLIENT_API_BAN_SECONDS, state.banUntil),
    };
  }

  pruneMemoryStoreIfNeeded(now);
  rlMemoryStore.set(tokenHash, state);

  if (edgeCache) {
    const writePromise = edgeCache
      .put(
        new Request(getCacheRequestUrl(tokenHash)),
        new Response(JSON.stringify(state), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=86400',
          },
        })
      )
      .catch(() => undefined);
    if (options?.waitUntil) {
      options.waitUntil(writePromise);
    } else {
      await writePromise;
    }
  }

  const minuteRemaining = Math.max(0, CLIENT_API_MINUTE_LIMIT - state.minuteCount);
  const dayRemaining = Math.max(0, CLIENT_API_DAILY_LIMIT - state.dayCount);
  const minuteResetSec = Math.ceil((state.minuteWindowStart + CLIENT_API_MINUTE_WINDOW_MS) / 1000);

  return {
    allowed: true,
    retryAfterSeconds: 0,
    minuteRemaining,
    dayRemaining,
    headers: {
      'X-RateLimit-Limit': String(CLIENT_API_MINUTE_LIMIT),
      'X-RateLimit-Remaining': String(minuteRemaining),
      'X-RateLimit-Limit-Day': String(CLIENT_API_DAILY_LIMIT),
      'X-RateLimit-Remaining-Day': String(dayRemaining),
      'X-RateLimit-Reset': String(minuteResetSec),
    },
  };
}

function buildProductsCacheKey(
  vipTierId: number | null | undefined,
  discountPercent?: number | null
): string {
  const vipKey = String(Number(vipTierId || 0) || 0);
  const rawDisc = Number(discountPercent || 0);
  const discClamped = Number.isFinite(rawDisc) ? Math.max(0, Math.min(95, Number(rawDisc.toFixed(2)))) : 0;
  const discKey = String(discClamped).replace(/[^0-9.]/g, '');
  return `v${productsCacheVersion}-vip-${vipKey}-disc-${discKey}`;
}

function getProductsCacheRequestUrl(cacheKey: string): string {
  return `https://cache.antwan-card.internal/v1/client-api/products/${cacheKey}`;
}

export async function getCachedClientApiProducts(
  vipTierId: number | null | undefined,
  options?: {
    nowMs?: number;
    edgeCache?: CloudflareCacheLike | null;
    discountPercent?: number | null;
  }
): Promise<string | null> {
  const now = options?.nowMs ?? Date.now();
  const cacheKey = buildProductsCacheKey(vipTierId, options?.discountPercent);
  const mem = productsMemoryCache.get(cacheKey);
  if (mem && mem.expiresAt > now) {
    return mem.payloadJson;
  }
  if (mem && mem.expiresAt <= now) {
    productsMemoryCache.delete(cacheKey);
  }

  if (options?.edgeCache) {
    try {
      const matched = await options.edgeCache.match(new Request(getProductsCacheRequestUrl(cacheKey)));
      if (matched) {
        const text = await matched.text();
        if (text) {
          productsMemoryCache.set(cacheKey, {
            expiresAt: now + CLIENT_API_PRODUCTS_CACHE_TTL_MS,
            payloadJson: text,
          });
          return text;
        }
      }
    } catch {
      // ignore cache errors
    }
  }
  return null;
}

export async function setCachedClientApiProducts(
  vipTierId: number | null | undefined,
  productsList: unknown,
  options?: {
    nowMs?: number;
    edgeCache?: CloudflareCacheLike | null;
    waitUntil?: (p: Promise<unknown>) => void;
    discountPercent?: number | null;
  }
): Promise<string> {
  const now = options?.nowMs ?? Date.now();
  const cacheKey = buildProductsCacheKey(vipTierId, options?.discountPercent);
  const payloadJson = JSON.stringify(productsList);

  if (productsMemoryCache.size > 200) {
    productsMemoryCache.clear();
  }
  productsMemoryCache.set(cacheKey, {
    expiresAt: now + CLIENT_API_PRODUCTS_CACHE_TTL_MS,
    payloadJson,
  });

  if (options?.edgeCache) {
    const putPromise = options.edgeCache
      .put(
        new Request(getProductsCacheRequestUrl(cacheKey)),
        new Response(payloadJson, {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=${CLIENT_API_PRODUCTS_CACHE_TTL_SEC}`,
          },
        })
      )
      .catch(() => undefined);
    if (options?.waitUntil) {
      options.waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }
  return payloadJson;
}

export function invalidateClientApiProductsCache(): void {
  productsCacheVersion += 1;
  productsMemoryCache.clear();
}

export function resetClientApiRateLimitStoreForTests(): void {
  rlMemoryStore.clear();
  productsMemoryCache.clear();
  productsCacheVersion = 1;
}
