// Cloudflare Workers + D1 + R2 Runtime Entrypoint for JOZEF CARD
// Deploy with:
//   npx wrangler d1 execute josef-card-db --remote --file=cloudflare/schema.sql
//   npx wrangler d1 migrations apply josef-card-db --remote
//   npm run build && npx wrangler deploy

import { scryptSync } from 'node:crypto';
// @ts-expect-error qrcode browser build has no standalone d.ts declarations
import QRCode from 'qrcode/lib/browser.js';
import {
  type CloudflareCacheLike,
  checkClientApiRateLimit,
  extractBearerOrApiToken,
  getCachedClientApiProducts,
  invalidateClientApiProductsCache,
  setCachedClientApiProducts,
} from '../server/clientApiRateLimit.ts';
import {
  type CanonicalOrderStatus,
  type CanonicalProviderType,
  SUPPORTED_PROVIDER_AUTH_TYPES_LIST,
  SUPPORTED_PROVIDER_TYPES_ALL,
  applyProviderPresetDefaults,
  autoDetectAndFetchProviderProfile,
  buildCatalogFetchRequestSpec,
  buildContentTreeRequestSpec,
  buildCreateOrderRequestSpec,
  buildOrderFinalNoteWithSiteDefault,
  buildProviderCatalogCacheKey,
  buildStatusCheckRequestSpecs,
  extractExternalOrderIdFromResponse,
  extractFullProviderReply,
  extractOrderEntryFromStatusResponse,
  extractPaginationNextStep,
  extractRawStatusValue,
  formatUtcSqliteTimestamp,
  getCachedProviderCatalog,
  invalidateProviderCatalogCache,
  isProviderRateLimitError,
  normalizeCanonicalProviderType,
  normalizeProviderStatus,
  parseProviderProtocolConfig,
  parseRawProviderBody,
  redactProviderApiToken,
  resolveCatalogProtocolMode,
  resolveClientApiBaseRoot,
  resolveProviderFinalEventTimestamp,
  resolveProviderRateLimitPolicy,
  serializeRawProviderResponse,
  setCachedProviderCatalog,
  sharedProviderRateLimiter,
  verifyWebhookSecretConstantTime,
} from '../server/providerAdapter.ts';

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta: { last_row_id?: number; changes?: number } }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
}

interface R2ObjectBody {
  body: ReadableStream;
  httpMetadata?: { contentType?: string; cacheControl?: string };
  httpEtag?: string;
}

interface R2Bucket {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
}

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  R2?: R2Bucket;
  UPLOADS?: R2Bucket;
  BUCKET?: R2Bucket;
  R2_ACCOUNT_ID?: string;
  R2_BUCKET_NAME?: string;
  R2_S3_ENDPOINT?: string;
  R2_PUBLIC_URL?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_API_TOKEN?: string;
  SESSION_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  INITIAL_ADMIN_EMAIL?: string;
  INITIAL_ADMIN_PASSWORD?: string;
  SAM_API_KEY?: string;
  SAM_WALLET_ID?: string;
  AUTO_DEPOSIT_SIMULATION_MODE?: string;
  AUTO_DEPOSIT_SIMULATION_LOCKED?: string;
  NODE_ENV?: string;
}

const DEFAULT_GOOGLE_CLIENT_ID =
  '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com';
function resolveEnvGoogleClientId(env: Env): string {
  return (
    (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_ID.trim()) ||
    (env.VITE_GOOGLE_CLIENT_ID && env.VITE_GOOGLE_CLIENT_ID.trim()) ||
    ''
  );
}
const DEFAULT_D1_DATABASE_NAME = 'josef-card-db';
const DEFAULT_R2_ACCOUNT_ID = '97f0b677431b98e91f4ceeb90c31856e';
const DEFAULT_R2_BUCKET_NAME = 'josef-card-media';
const DEFAULT_R2_S3_ENDPOINT = 'https://97f0b677431b98e91f4ceeb90c31856e.r2.cloudflarestorage.com';
const DEFAULT_R2_PUBLIC_URL = '';

function getR2Bucket(env: Env): R2Bucket | null {
  return env.R2 || env.UPLOADS || env.BUCKET || null;
}

function sanitizeWorkerR2PublicUrl(raw: unknown): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed || /[\s[\]()]/.test(trimmed)) return DEFAULT_R2_PUBLIC_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // ignore invalid URL
  }
  return DEFAULT_R2_PUBLIC_URL;
}

interface WorkerUserRow {
  id: number;
  username: string;
  email: string;
  phone: string;
  country: string;
  dial_code: string;
  google_id: string;
  full_name: string;
  password_hash: string;
  role: 'admin' | 'user';
  is_owner: number;
  admin_permissions_json: string;
  totp_enabled: number;
  totp_secret: string;
  pin_enabled: number;
  pin_hash: string;
  balance_usd: number;
  sandbox_balance_usd?: number;
  debit_balance_usd: number;
  debit_enabled: number;
  debit_limit_usd: number;
  vip_tier_id: number | null;
  discount_percent: number;
  referral_code: string;
  referred_by_id: number | null;
  preferred_currency: string;
  telegram_chat_id?: string;
  telegram_username?: string;
  telegram_link_token?: string;
  telegram_notify_enabled?: number;
  api_enabled: number;
  api_token: string | null;
  is_active: number;
  created_at: string;
}

const PRIMARY_ADMIN_EMAIL = 'j96211535@gmail.com';
const PRIMARY_ADMIN_USERNAME = 'jozefcard';
const PRIMARY_ADMIN_FULL_NAME = 'JOZEF CARD';
const LEGACY_ADMIN_EMAILS = ['fakherghanem83@gmail.com', 'antwanmawad22@gmail.com'];
const LEGACY_ADMIN_USERNAMES = ['fakherghanem', 'antwanmawad'];
const DEFAULT_OWNER_PASSWORD_HASH =
  'pbkdf2:100000:1b7414a9c8d95fdc5315102b040ea9c0:465e34fe76966ca0a95655306bc0ec8272ae12494b6b9b58080ea46422e75180';

const ADMIN_PERMISSION_KEYS = [
  'orders',
  'finance',
  'users',
  'catalog',
  'analytics',
  'integrations',
  'settings',
] as const;

type WorkerAdminPermissionKey = (typeof ADMIN_PERMISSION_KEYS)[number];

const DEFAULT_ORDER_MESSAGES = {
  order_title_success: 'تم تنفيذ طلبك بنجاح ✅',
  order_title_processing: 'طلبك قيد التنفيذ ⏳',
  order_title_failed: 'عذراً، تعذر تنفيذ الطلب ❌',
  default_accept_reply: 'تم تنفيذ الطلب بنجاح وشكراً لتعاملكم مع JOZEF CARD ✅',
  default_reject_reply: 'تعذر تنفيذ الطلب وتم استرجاع المبلغ إلى محفظتك ❌',
};

const VALID_SOCIAL_ICON_KEYS = new Set([
  'whatsapp',
  'telegram',
  'facebook',
  'instagram',
  'tiktok',
  'youtube',
  'message',
  'globe',
  'share',
]);

const JSON_SETTING_KEYS = new Set([
  'exchange_rates',
  'payment_methods',
  'theme_colors_json',
  'card_layout_json',
  'order_messages_json',
  'welcome_config_json',
]);

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function randomHex(byteCount = 16): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return toHex(hash);
}

async function hmacSha256Hex(secret: string, input: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(input));
  return toHex(sig);
}

async function hashSessionToken(token: string, env: Env): Promise<string> {
  const secret = env.SESSION_SECRET || 'jozef-card-default-session-hmac';
  return hmacSha256Hex(secret, token);
}

async function hashPasswordPbkdf2(password: string): Promise<string> {
  const salt = randomHex(16);
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100_000, hash: 'SHA-256' },
    baseKey,
    256
  );
  return `pbkdf2:100000:${salt}:${toHex(bits)}`;
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  try {
    if (!storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split(':');
    if (parts[0] === 'scrypt' && parts.length === 3) {
      const [, salt, originalHex] = parts;
      if (!salt || !originalHex) return false;
      const derived = scryptSync(password, salt, 64);
      const original = fromHex(originalHex);
      if (derived.length !== original.length) return false;
      return constantTimeEqBytes(new Uint8Array(derived), original);
    }
    if (parts[0] === 'pbkdf2' && (parts.length === 3 || parts.length === 4)) {
      const iterations = parts.length === 4 ? Number(parts[1]) : 100_000;
      const salt = parts.length === 4 ? parts[2] : parts[1];
      const originalHex = parts.length === 4 ? parts[3] : parts[2];
      if (!salt || !originalHex || !Number.isFinite(iterations) || iterations <= 0) return false;
      const enc = new TextEncoder();
      const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
        'deriveBits',
      ]);
      const originalBytes = fromHex(originalHex);
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: enc.encode(salt), iterations, hash: 'SHA-256' },
        baseKey,
        originalBytes.length * 8
      );
      return constantTimeEqBytes(new Uint8Array(bits), originalBytes);
    }
    return false;
  } catch {
    return false;
  }
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function decodeBase32(secret: string): ArrayBuffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out).buffer;
}

async function verifyTotpCode(secret: string, inputCode: string): Promise<boolean> {
  const clean = String(inputCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || !secret) return false;
  const keyBytes = decodeBase32(secret);
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const nowSec = Math.floor(Date.now() / 1000 / 30);
  for (const offset of [-1, 0, 1]) {
    const counter = nowSec + offset;
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, Math.floor(counter / 0x100000000), false);
    view.setUint32(4, counter >>> 0, false);
    const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
    const dynOffset = hmac[hmac.length - 1] & 0x0f;
    const code =
      (((hmac[dynOffset] & 0x7f) << 24) |
        ((hmac[dynOffset + 1] & 0xff) << 16) |
        ((hmac[dynOffset + 2] & 0xff) << 8) |
        (hmac[dynOffset + 3] & 0xff)) %
      1_000_000;
    const expected = String(code).padStart(6, '0');
    if (
      constantTimeEqBytes(new TextEncoder().encode(clean), new TextEncoder().encode(expected))
    ) {
      return true;
    }
  }
  return false;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function buildSessionCookie(token: string, requestUrl: URL, maxAgeSec = 30 * 24 * 60 * 60): string {
  const isHttps = requestUrl.protocol === 'https:';
  const parts = [
    `extra_session=${token ? encodeURIComponent(token) : ''}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function toBase64Bytes(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function generateWorkerBase32Secret(byteLen = 20): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function isWorkerOwnerAdmin(row: Pick<WorkerUserRow, 'role' | 'is_owner' | 'email'>): boolean {
  return (
    row.role === 'admin' &&
    (Boolean(row.is_owner) || String(row.email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL)
  );
}

function parsePermissions(row: WorkerUserRow): string[] {
  if (row.role !== 'admin') return [];
  if (isWorkerOwnerAdmin(row)) return [...ADMIN_PERMISSION_KEYS];
  try {
    const parsed = JSON.parse(row.admin_permissions_json || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((k) => (ADMIN_PERMISSION_KEYS as readonly string[]).includes(String(k)))
      : [];
  } catch {
    return [];
  }
}

function hasWorkerAdminPermission(user: WorkerUserRow, perm?: WorkerAdminPermissionKey): boolean {
  if (user.role !== 'admin' || !user.is_active) return false;
  if (isWorkerOwnerAdmin(user)) return true;
  if (!perm) return true;
  return parsePermissions(user).includes(perm);
}

async function requireWorkerAdminPerm(
  request: Request,
  env: Env,
  perm?: WorkerAdminPermissionKey
): Promise<{ user: WorkerUserRow | null; errorResponse: Response | null }> {
  const sessionUser = await resolveSessionUser(request, env);
  if (!sessionUser) {
    return { user: null, errorResponse: jsonResponse({ error: 'Authentication required' }, 401) };
  }
  if (sessionUser.role !== 'admin') {
    return { user: null, errorResponse: jsonResponse({ error: 'Forbidden' }, 403) };
  }
  if (perm && !hasWorkerAdminPermission(sessionUser, perm)) {
    return { user: null, errorResponse: jsonResponse({ error: 'ليست لديك صلاحية للوصول إلى هذا القسم' }, 403) };
  }
  return { user: sessionUser, errorResponse: null };
}

function resolveWorkerAdminPathPermission(subPath: string): WorkerAdminPermissionKey | null {
  if (subPath.startsWith('/overview')) return 'analytics';
  if (subPath.startsWith('/orders') || subPath.startsWith('/disputes')) return 'orders';
  if (
    subPath.startsWith('/recharges') ||
    subPath.startsWith('/deposits') ||
    subPath.startsWith('/payment-methods') ||
    subPath.startsWith('/deposit-methods') ||
    subPath.startsWith('/store-cards') ||
    subPath.startsWith('/profits') ||
    subPath.startsWith('/auto-deposit-sandbox')
  ) {
    return 'finance';
  }
  if (
    subPath.startsWith('/categories') ||
    subPath.startsWith('/products') ||
    subPath.startsWith('/stock') ||
    subPath.startsWith('/vip-tiers') ||
    subPath.startsWith('/vip-products') ||
    subPath.startsWith('/currencies')
  ) {
    return 'catalog';
  }
  if (
    subPath.startsWith('/users') ||
    subPath.startsWith('/debit-users') ||
    subPath.startsWith('/top-spenders') ||
    subPath.startsWith('/agents') ||
    subPath.startsWith('/referrals') ||
    subPath.startsWith('/notifications')
  ) {
    return 'users';
  }
  if (subPath.startsWith('/api-clients') || subPath.startsWith('/providers')) return 'integrations';
  if (
    subPath.startsWith('/social-links') ||
    subPath.startsWith('/order-messages') ||
    subPath.startsWith('/ordering') ||
    subPath.startsWith('/subadmins') ||
    subPath.startsWith('/appearance') ||
    subPath.startsWith('/sliders') ||
    subPath.startsWith('/news-ticker') ||
    subPath.startsWith('/settings') ||
    subPath.startsWith('/smart-alerts')
  ) {
    return 'settings';
  }
  return null;
}

async function sanitizeWorkerUser(row: WorkerUserRow, env: Env) {
  let vipTier: Record<string, unknown> | null = null;
  if (row.vip_tier_id) {
    try {
      vipTier = await env.DB.prepare(
        'SELECT id, name_ar, name_en, badge_url, profit_percent FROM vip_tiers WHERE id = ?'
      )
        .bind(row.vip_tier_id)
        .first();
    } catch {
      vipTier = null;
    }
  }

  return {
    id: row.id,
    username: row.username,
    email: row.email,
    phone: row.phone || '',
    country: row.country || '',
    dial_code: row.dial_code || '',
    has_google: Boolean(row.google_id),
    full_name: row.full_name,
    role: row.role,
    is_owner: isWorkerOwnerAdmin(row),
    admin_permissions: parsePermissions(row),
    totp_enabled: Boolean(row.totp_enabled),
    pin_enabled: Boolean(row.pin_enabled),
    balance_usd: Number(row.balance_usd || 0),
    sandbox_balance_usd: Number(row.sandbox_balance_usd || 0),
    debit_balance_usd: Number(row.debit_balance_usd || 0),
    debit_enabled: Boolean(row.debit_enabled),
    debit_limit_usd: Number(row.debit_limit_usd || 0),
    vip_tier_id: row.vip_tier_id || null,
    vip_tier: vipTier || null,
    discount_percent: normalizeWorkerUserDiscount(row.discount_percent),
    referral_code: row.referral_code || `EX${row.id}REF`,
    preferred_currency: row.preferred_currency || 'USD',
    telegram_chat_id: row.telegram_chat_id || '',
    telegram_username: row.telegram_username || '',
    telegram_notify_enabled:
      row.telegram_notify_enabled === undefined ? true : Boolean(row.telegram_notify_enabled),
    api_enabled: Boolean(row.api_enabled),
    api_token: row.api_enabled ? row.api_token : null,
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
  };
}

function extractRawToken(request: Request): string | null {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) {
    const tok = auth.slice(7).trim();
    if (tok) return tok;
  }
  const cookies = parseCookies(request.headers.get('Cookie'));
  return cookies.extra_session || null;
}

async function resolveSessionUser(request: Request, env: Env): Promise<WorkerUserRow | null> {
  const rawToken = extractRawToken(request);
  if (!rawToken) return null;
  const hmacHash = await hashSessionToken(rawToken, env);
  const shaHash = await sha256Hex(rawToken);
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE (s.token_hash = ? OR s.token_hash = ?)
       AND s.expires_at > datetime('now')
       AND coalesce(u.is_active, 1) = 1
     LIMIT 1`
  )
    .bind(hmacHash, shaHash)
    .first<WorkerUserRow>();
  return row || null;
}

function sqlExpiresAfter(msFromNow: number): string {
  return new Date(Date.now() + msFromNow).toISOString().replace('T', ' ').slice(0, 19);
}

function isSafeUrl(url: string, allowHash = true): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  if (allowHash && trimmed.startsWith('#')) return true;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeWorkerImageOrDataUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed.length <= 2_500_000;
  }
  return isSafeUrl(trimmed, false);
}

async function getWorkerDescendantCategoryIds(env: Env, rootCategoryId: number): Promise<number[]> {
  if (!rootCategoryId || !Number.isFinite(rootCategoryId)) return [];
  const rows = await env.DB.prepare('SELECT id, parent_id FROM categories WHERE is_active = 1').all<{
    id: number;
    parent_id: number | null;
  }>();
  const childrenByParent = new Map<number, number[]>();
  for (const r of rows.results) {
    if (r.parent_id !== null && r.parent_id !== undefined) {
      const pid = Number(r.parent_id);
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid)!.push(Number(r.id));
    }
  }
  const visited = new Set<number>([rootCategoryId]);
  const queue: number[] = [rootCategoryId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const kids = childrenByParent.get(cur) || [];
    for (const k of kids) {
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(k);
      }
    }
  }
  return Array.from(visited);
}

async function isWorkerDescendantCategory(
  env: Env,
  candidateChildId: number,
  targetAncestorId: number
): Promise<boolean> {
  if (!candidateChildId || !targetAncestorId) return false;
  if (candidateChildId === targetAncestorId) return true;
  const descendants = await getWorkerDescendantCategoryIds(env, targetAncestorId);
  return descendants.includes(candidateChildId);
}

function isSafeWorkerExternalApiUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return Boolean(
      host &&
        host !== 'localhost' &&
        host !== '0.0.0.0' &&
        host !== '::1' &&
        !host.endsWith('.local') &&
        !host.endsWith('.internal') &&
        !/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)
    );
  } catch {
    return false;
  }
}

function mapWorkerProviderParams(rawParams: unknown) {
  const mapLabels: Record<string, { ar: string; en: string }> = {
    playerid: { ar: 'معرف اللاعب / الحساب (ID)', en: 'Player / Account ID' },
    player_id: { ar: 'معرف اللاعب / الحساب (ID)', en: 'Player / Account ID' },
    uid: { ar: 'معرف المستخدم (UID)', en: 'User ID (UID)' },
    anykey: { ar: 'معلومة إضافية / السيرفر', en: 'Additional Info / Server' },
    server: { ar: 'السيرفر', en: 'Server' },
    zone: { ar: 'المنطقة / السيرفر', en: 'Zone / Server' },
    zone_id: { ar: 'المنطقة / السيرفر', en: 'Zone / Server' },
    email: { ar: 'البريد الإلكتروني', en: 'Email Address' },
    phone: { ar: 'رقم الهاتف', en: 'Phone Number' },
  };
  let arr: unknown[] = [];
  if (Array.isArray(rawParams)) {
    arr = rawParams;
  } else if (rawParams && typeof rawParams === 'object') {
    arr = Object.entries(rawParams as Record<string, unknown>).map(([key, val]) => {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return { key, ...(val as Record<string, unknown>) };
      }
      return typeof val === 'string' && val.trim() ? { key, label_ar: val.trim(), label_en: val.trim() } : key;
    });
  }
  const seenKeys = new Set<string>();
  return arr
    .map((entry) => {
      if (typeof entry === 'string') {
        const key = entry.trim().slice(0, 60);
        if (!key || seenKeys.has(key.toLowerCase())) return null;
        seenKeys.add(key.toLowerCase());
        const lbl = mapLabels[key.toLowerCase()];
        return {
          key,
          label_ar: lbl ? lbl.ar : key,
          label_en: lbl ? lbl.en : key,
          placeholder_ar: lbl ? lbl.ar : key,
          placeholder_en: lbl ? lbl.en : key,
          required: true,
          type: 'text',
        };
      }
      if (entry && typeof entry === 'object') {
        const o = entry as Record<string, unknown>;
        const key = String(o.key || o.name || o.param || o.field || '').trim().slice(0, 60);
        if (!key || seenKeys.has(key.toLowerCase())) return null;
        seenKeys.add(key.toLowerCase());
        const lbl = mapLabels[key.toLowerCase()];
        const la = String(o.label_ar || o.title_ar || o.label || o.title || lbl?.ar || key).trim();
        const le = String(o.label_en || o.title_en || o.label || o.title || lbl?.en || key).trim();
        const pa = String(o.placeholder_ar || o.placeholder || la).trim();
        const pe = String(o.placeholder_en || o.placeholder || le).trim();
        return {
          key,
          label_ar: la,
          label_en: le,
          placeholder_ar: pa,
          placeholder_en: pe,
          required: o.required !== false,
          type: String(o.type || 'text').trim() || 'text',
        };
      }
      return null;
    })
    .filter((v): v is NonNullable<typeof v> => Boolean(v));
}

const ZEIN_ERROR_CODES: Record<string, { ar: string; en: string }> = {
  '100': { ar: 'طلب غير صالح أو نقص في المعاملات المطلوبة', en: 'Invalid request or missing parameters' },
  '105': { ar: 'رصيد حسابك لدى المزوّد غير كافٍ لإتمام الطلب', en: 'Insufficient provider balance' },
  '106': { ar: 'المنتج غير موجود أو غير متاح حالياً لدى المزوّد', en: 'Product not found or unavailable' },
  '107': { ar: 'الكمية المطلوبة غير مسموحة لهذا المنتج (خارج الحدود المسموحة)', en: 'Quantity out of allowed bounds' },
  '108': { ar: 'معرف اللاعب / الحساب (playerId) غير صالح أو مطلوب', en: 'Invalid or missing playerId' },
  '109': { ar: 'تكرار الطلب: تم إرسال نفس الطلب مؤخراً (طلب مكرر)', en: 'Duplicate order detected' },
  '110': { ar: 'رمز order_uuid مكرر أو مستخدم مسبقاً', en: 'Duplicate order_uuid' },
  '111': { ar: 'رمز API Token الخاص بالمزود غير صالح', en: 'Invalid API token' },
  '112': { ar: 'حساب المزود محظور أو غير مفعّل', en: 'Provider account disabled or suspended' },
  '113': { ar: 'عنوان IP غير مصرح به لدى المزود', en: 'Unauthorized IP address' },
  '114': { ar: 'تم تجاوز حد الطلبات المسموح به (Rate Limit)', en: 'Rate limit exceeded' },
  '120': { ar: 'الخدمة متوقفة مؤقتاً للصيانة لدى المزوّد', en: 'Service temporarily under maintenance' },
  '121': { ar: 'حقل إضافي مطلوب غير مكتمل أو غير صحيح', en: 'Missing or invalid required parameter' },
  '122': { ar: 'السعر تغيّر أو غير متطابق لدى المزود', en: 'Price mismatch at provider' },
  '123': { ar: 'المخزون نفد مؤقتاً لهذا المنتج لدى المزود', en: 'Out of stock at provider' },
  '130': { ar: 'تجاوز المهلة الزمنية للرد من المزود', en: 'Provider timeout' },
  '500': { ar: 'خطأ داخلي في خادم المزوّد الخارجي', en: 'External provider internal server error' },
};

const ALFAORE_ERROR_CODES: Record<string, { ar: string; en: string }> = {
  '120': { ar: 'رمز API Token مطلوب لإتمام الطلب', en: 'API token is required' },
  '121': { ar: 'رمز API Token غير صالح', en: 'API token invalid' },
  '122': { ar: 'غير مسموح باستخدام الـ API لهذا الحساب لدى المزود', en: 'API is not allowed for this account' },
  '123': { ar: 'عنوان الـ IP غير مصرح له بالوصول إلى واجهة المزود', en: 'Unauthorized IP address' },
  '130': { ar: 'موقع المزود في وضع الصيانة حالياً', en: 'Provider site in maintenance mode' },
  '100': { ar: 'رصيد حسابك لدى مزوّد Alfaore غير كافٍ لإتمام الطلب', en: 'Insufficient provider balance' },
  '105': { ar: 'الكمية المطلوبة غير متوفرة حالياً', en: 'Requested quantity unavailable' },
  '106': { ar: 'الكمية غير مسموح بها لهذا المنتج', en: 'Quantity not allowed' },
  '107': { ar: 'معرف اللاعب (Player ID) محظور لدى المزود', en: 'Player ID is blocked' },
  '108': { ar: 'المصادقة الثنائية (2FA) مطلوبة لحسابك لدى المزود', en: '2FA authentication required' },
  '109': { ar: 'المنتج محذوف أو غير موجود لدى المزود', en: 'Product deleted or missing' },
  '110': { ar: 'المنتج غير متاح حالياً لدى المزود', en: 'Product currently unavailable' },
  '111': { ar: 'يرجى المحاولة مرة أخرى بعد دقيقة واحدة', en: 'Please try again after 1 minute' },
  '112': { ar: 'الكمية المطلوبة أصغر من الحد الأدنى المسموح به', en: 'Quantity too small' },
  '113': { ar: 'الكمية المطلوبة أكبر من الحد الأقصى المسموح به', en: 'Quantity too large' },
  '114': { ar: 'خطأ غير معروف في تنفيذ الطلب لدى المزود', en: 'Unknown order error' },
  '500': { ar: 'خطأ داخلي غير معروف في خادم المزوّد الخارجي', en: 'Unknown external server error' },
};

type CanonicalWorkerProviderType = CanonicalProviderType;
const SUPPORTED_WORKER_PROVIDER_TYPES = SUPPORTED_PROVIDER_TYPES_ALL;

function normalizeWorkerProviderType(raw: unknown): CanonicalWorkerProviderType {
  return normalizeCanonicalProviderType(raw);
}

function translateWorkerProviderError(code: unknown, fallbackMsg = '', providerType = 'meqdad'): string {
  const c = String(code ?? '').trim();
  const map = normalizeWorkerProviderType(providerType) === 'technorex' ? ALFAORE_ERROR_CODES : ZEIN_ERROR_CODES;
  const entry = map[c];
  if (entry) {
    return fallbackMsg ? `[${c}] ${entry.ar} — ${fallbackMsg}` : `[${c}] ${entry.ar}`;
  }
  return c && fallbackMsg ? `[${c}] ${fallbackMsg}` : fallbackMsg || (c ? `خطأ مزود رقم ${c}` : '');
}
const SUPPORTED_WORKER_AUTH_TYPES = SUPPORTED_PROVIDER_AUTH_TYPES_LIST;

const WORKER_FORBIDDEN_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'cookie',
]);

function sanitizeWorkerHeaderName(name: unknown, fallback: string): string {
  const clean = String(name ?? '').trim().slice(0, 64);
  if (!clean || !/^[A-Za-z0-9-]+$/.test(clean) || WORKER_FORBIDDEN_AUTH_HEADERS.has(clean.toLowerCase())) {
    return fallback;
  }
  return clean;
}

function sanitizeWorkerParamName(name: unknown, fallback: string): string {
  const clean = String(name ?? '').trim().slice(0, 64);
  if (!clean || !/^[A-Za-z0-9_.-]+$/.test(clean)) return fallback;
  return clean;
}

function normalizeWorkerProviderAuthConfig(raw: unknown): Record<string, unknown> {
  return parseProviderProtocolConfig(raw) as Record<string, unknown>;
}

function toBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function signWorkerHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function buildWorkerProviderAuthRequest(
  prov: { api_token?: string; provider_type?: string; auth_type?: string; auth_config_json?: string },
  targetUrl: URL,
  method: 'GET' | 'POST' = 'GET',
  bodyObj?: Record<string, unknown>
): Promise<{ url: string; headers: Record<string, string>; body?: string }> {
  const token = String(prov.api_token || '').trim();
  const rawPtype = String(prov.provider_type || 'meqdad').toLowerCase();
  const rawAuthType = String(prov.auth_type || 'api_token').toLowerCase();
  const authType = (SUPPORTED_WORKER_AUTH_TYPES as readonly string[]).includes(rawAuthType) ? rawAuthType : 'api_token';
  const cfg = normalizeWorkerProviderAuthConfig(prov.auth_config_json);

  const headers: Record<string, string> = { Accept: 'application/json' };
  const nextUrl = new URL(targetUrl.toString());
  const nextBody = bodyObj ? { ...bodyObj } : undefined;

  if (authType === 'bearer') {
    if (token) headers.Authorization = `Bearer ${token}`;
  } else if (authType === 'x_api_key') {
    const hName = sanitizeWorkerHeaderName(cfg.header_name, 'X-API-Key');
    if (token) headers[hName] = token;
  } else if (authType === 'basic') {
    let basicUser = String(cfg.basic_user || '').trim();
    let basicPass = String(cfg.basic_pass || '');
    if (!basicUser && token.includes(':')) {
      const idx = token.indexOf(':');
      basicUser = token.slice(0, idx);
      basicPass = token.slice(idx + 1);
    } else if (!basicUser && token) {
      basicUser = token;
    }
    if (basicUser || basicPass) {
      headers.Authorization = `Basic ${toBase64Utf8(`${basicUser}:${basicPass}`)}`;
    }
  } else if (authType === 'query_body') {
    const pName = sanitizeWorkerParamName(cfg.param_name, 'token');
    if (token) {
      nextUrl.searchParams.set(pName, token);
      if (method === 'POST' && nextBody) nextBody[pName] = token;
    }
  } else if (authType === 'custom_headers') {
    if (token) headers['api-token'] = token;
    const customMap = (cfg.headers && typeof cfg.headers === 'object' ? cfg.headers : {}) as Record<string, string>;
    for (const [k, v] of Object.entries(customMap)) headers[k] = v;
  } else if (authType === 'hmac') {
    const secret = String(cfg.hmac_secret || token || '').trim();
    const ts = String(Math.floor(Date.now() / 1000));
    const bodyStrForSig = nextBody ? JSON.stringify(nextBody) : '';
    const sigHeader = sanitizeWorkerHeaderName(cfg.signature_header, 'X-Signature');
    const tsHeader = sanitizeWorkerHeaderName(cfg.timestamp_header, 'X-Timestamp');
    if (token) {
      const keyHeader = sanitizeWorkerHeaderName(cfg.header_name, 'api-token');
      headers[keyHeader] = token;
    }
    headers[tsHeader] = ts;
    if (secret) {
      const signingPayload = `${ts}:${method}:${nextUrl.pathname}${nextUrl.search}:${bodyStrForSig}`;
      headers[sigHeader] = await signWorkerHmacSha256Hex(secret, signingPayload);
    }
  } else {
    const isLegacyV1Orders = rawPtype === 'generic' || nextUrl.pathname.replace(/\/+$/, '').endsWith('/v1/orders');
    if (isLegacyV1Orders && token) {
      headers.Authorization = `Bearer ${token}`;
      headers['api-token'] = token;
    } else if (token) {
      headers['api-token'] = token;
    }
  }

  let body: string | undefined;
  if (method === 'POST' && nextBody) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(nextBody);
  }
  return { url: nextUrl.toString(), headers, ...(body !== undefined ? { body } : {}) };
}

function hasWorkerProviderAuthCredentials(prov: {
  api_token?: string;
  auth_type?: string;
  auth_config_json?: string;
}): boolean {
  if (String(prov.api_token || '').trim()) return true;
  const authType = String(prov.auth_type || 'api_token').toLowerCase();
  const cfg = normalizeWorkerProviderAuthConfig(prov.auth_config_json);
  if (authType === 'basic') {
    return Boolean(
      String(cfg.basic_user ?? cfg.username ?? '').trim() ||
        String(cfg.basic_pass ?? cfg.password ?? '')
    );
  }
  if (cfg.username && cfg.password) return true;
  if (authType === 'hmac') return Boolean(String(cfg.hmac_secret || '').trim());
  if (authType === 'custom_headers') return Boolean(cfg.headers && Object.keys(cfg.headers as Record<string, string>).length > 0);
  return false;
}

const SAFE_WORKER_MAX_INT_QTY = 1000000000000;

function clampWorkerSafeQty(raw: unknown, fallback: number, minFloor = 1): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(minFloor, Math.floor(fallback)));
  }
  return Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(minFloor, Math.floor(n)));
}

function clampWorkerSafeSortOrder(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return Math.floor(fallback);
  return Math.max(-1000000000, Math.min(1000000000, Math.floor(n)));
}

function parseWorkerQtyValuesConfig(
  qtyValuesJson: string | null | undefined,
  fallbackMin = 1,
  fallbackMax = 100
):
  | { mode: 'fixed'; fixedQty: 1 }
  | { mode: 'discrete'; values: number[] }
  | { mode: 'range'; min: number; max: number }
  | { mode: 'default'; min: number; max: number } {
  const raw = String(qtyValuesJson ?? '').trim();
  if (!raw) {
    const min = Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(0.01, Number(fallbackMin || 1)));
    const max = Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(min, Number(fallbackMax || 100)));
    return { mode: 'default', min, max };
  }
  if (raw === 'null') return { mode: 'fixed', fixedQty: 1 };
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null) return { mode: 'fixed', fixedQty: 1 };
    if (Array.isArray(parsed)) {
      const values = parsed.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0 && n <= SAFE_WORKER_MAX_INT_QTY);
      if (values.length > 0) return { mode: 'discrete', values };
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const min = Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(0.01, Number(obj.min ?? obj.min_qty ?? fallbackMin ?? 1) || 1));
      const max = Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(min, Number(obj.max ?? obj.max_qty ?? fallbackMax ?? 100) || 100));
      return { mode: 'range', min, max };
    }
  } catch {
    // ignore
  }
  const min = Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(0.01, Number(fallbackMin || 1)));
  const max = Math.min(SAFE_WORKER_MAX_INT_QTY, Math.max(min, Number(fallbackMax || 100)));
  return { mode: 'default', min, max };
}

function validateWorkerProductQuantity(
  product: { qty_values_json?: string | null; min_qty?: number; max_qty?: number },
  qty: number,
  allowLegacyFractional = false
): { ok: boolean; error?: string } {
  if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: 'الكمية غير صالحة' };
  const cfg = parseWorkerQtyValuesConfig(product.qty_values_json, product.min_qty, product.max_qty);
  if (cfg.mode === 'fixed') {
    if (Math.abs(qty - 1) > 1e-9) {
      return { ok: false, error: 'هذا المنتج باقة ثابتة والكمية المسموحة هي 1 فقط' };
    }
    return { ok: true };
  }
  if (cfg.mode === 'discrete') {
    if (!cfg.values.some((v) => Math.abs(v - qty) < 1e-9)) {
      return { ok: false, error: `الكمية يجب أن تكون إحدى القيم المحددة: ${cfg.values.join(', ')}` };
    }
    return { ok: true };
  }
  const minBound = cfg.mode === 'default' && allowLegacyFractional && Number(cfg.min) <= 1 ? 0.01 : Number(cfg.min);
  if (qty < minBound || qty > cfg.max) {
    return { ok: false, error: `الكمية المطلوبة يجب أن تكون بين ${minBound} و ${cfg.max}` };
  }
  return { ok: true };
}

function normalizeWorkerDepositCustomFields(rawFields: unknown) {
  if (!Array.isArray(rawFields)) return [];
  const allowedTypes = new Set(['text', 'number', 'image', 'textarea']);
  return rawFields
    .map((entry, idx) => {
      if (typeof entry === 'string') {
        const label = entry.trim().slice(0, 120);
        if (!label) return null;
        return { key: `field_${idx + 1}`, label, type: 'text', placeholder: label, required: true };
      }
      if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        const label = String(obj.label ?? obj.label_ar ?? obj.name ?? '').trim().slice(0, 120);
        const rawKey = String(obj.key || '').trim().slice(0, 60);
        if (!label && !rawKey) return null;
        const rawType = String(obj.type || 'text').trim().toLowerCase();
        return {
          key: rawKey || `field_${idx + 1}`,
          label: label || rawKey,
          type: allowedTypes.has(rawType) ? rawType : 'text',
          placeholder: String(obj.placeholder ?? obj.placeholder_ar ?? '').trim().slice(0, 150),
          required: obj.required !== false,
        };
      }
      return null;
    })
    .filter(Boolean);
}

async function syncWorkerPaymentToDepositMethod(env: Env, methodId: number): Promise<void> {
  const row = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(methodId).first<Record<string, unknown>>();
  if (!row) return;
  await env.DB.prepare(
    `INSERT INTO deposit_methods (
       id, name_ar, name_en, image_url, description_ar, description_en,
       min_amount_usd, max_amount_usd, group_addresses, group_title, addresses_json,
       discount_enabled, discount_percent, fee_percent, required_fields_json, allowed_currencies_json,
       allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
       sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode,
       sort_order, is_active, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name_ar = excluded.name_ar, name_en = excluded.name_en, image_url = excluded.image_url,
       description_ar = excluded.description_ar, description_en = excluded.description_en,
       min_amount_usd = excluded.min_amount_usd, max_amount_usd = excluded.max_amount_usd,
       group_addresses = excluded.group_addresses, group_title = excluded.group_title,
       addresses_json = excluded.addresses_json, discount_enabled = excluded.discount_enabled,
       discount_percent = excluded.discount_percent, fee_percent = excluded.fee_percent,
       required_fields_json = excluded.required_fields_json,
       allowed_currencies_json = excluded.allowed_currencies_json, allowed_vip_ids_json = excluded.allowed_vip_ids_json,
       requires_proof = excluded.requires_proof, deposit_type = excluded.deposit_type,
       currency_code = excluded.currency_code, sam_api_token = excluded.sam_api_token,
       sam_wallet_id = excluded.sam_wallet_id, sam_provider = excluded.sam_provider,
       sam_verify_mode = excluded.sam_verify_mode, sort_order = excluded.sort_order, is_active = excluded.is_active`
  )
    .bind(
      Number(row.id),
      String(row.name_ar || ''),
      String(row.name_en || ''),
      String(row.image_url || ''),
      String(row.description_ar || ''),
      String(row.description_en || ''),
      Number(row.min_amount_usd ?? 1),
      Number(row.max_amount_usd ?? 50000),
      Number(row.group_addresses ?? 0),
      String(row.group_title || ''),
      String(row.addresses_json || '[]'),
      Number(row.discount_enabled ?? 0),
      Number(row.discount_percent ?? 0),
      Math.max(0, Math.min(50, Number(row.fee_percent ?? 0) || 0)),
      String(row.required_fields_json || '[]'),
      String(row.allowed_currencies_json || '[]'),
      String(row.allowed_vip_ids_json || '[]'),
      Number(row.requires_proof ?? 0),
      String(row.deposit_type || 'manual'),
      String(row.currency_code || 'USD'),
      String(row.sam_api_token || ''),
      String(row.sam_wallet_id || ''),
      String(row.sam_provider || ''),
      String(row.sam_verify_mode || 'both'),
      Number(row.sort_order ?? 0),
      Number(row.is_active ?? 1),
      String(row.created_at || new Date().toISOString().replace('T', ' ').slice(0, 19))
    )
    .run();
}

const WORKER_SAM_API_BASE = 'https://www.sam-api.pro/api';
const WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR = 'لم نعثر على العملية، يرجى التأكد من رقم العملية والمبلغ المحوّل';
const WORKER_PUBLIC_DEPOSIT_VERIFIED_AR = 'تم التحقق من العملية وإضافة الرصيد إلى محفظتك بنجاح';

function buildWorkerSamHeaders(token?: string, withJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (withJsonBody) headers['Content-Type'] = 'application/json';
  const clean = String(token || '').trim();
  if (clean) {
    headers.Authorization = `Bearer ${clean}`;
    headers['X-Api-Key'] = clean;
  }
  return headers;
}

function resolveWorkerSamProvider(explicitProvider?: unknown, hintRow?: Record<string, unknown> | null): 'shamcash' | 'syriatel' {
  const raw = String(explicitProvider || '').trim().toLowerCase();
  if (raw === 'syriatel' || raw === 'syriatel_cash' || raw === 'syriatel-cash') return 'syriatel';
  if (raw === 'shamcash' || raw === 'sham_cash' || raw === 'sham-cash') return 'shamcash';

  const hintName = `${String(hintRow?.name_ar || '')} ${String(hintRow?.name_en || '')}`.toLowerCase();
  const currencyCode = String(hintRow?.currency_code || '').trim().toUpperCase();
  const walletId = String(hintRow?.sam_wallet_id || '').trim();

  if (hintName.includes('syriatel') || hintName.includes('سيرياتيل') || hintName.includes('سيريتل')) {
    return 'syriatel';
  }
  if (hintName.includes('sham') || hintName.includes('شام')) {
    return 'shamcash';
  }
  if (currencyCode === 'SYP' && walletId && !walletId.startsWith('0x') && walletId.length <= 20) {
    return 'syriatel';
  }
  return 'shamcash';
}

function parseWorkerDecimal(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  let str = String(value ?? '')
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\s\u00A0\u200F\u200E]/g, '')
    .replace(/[،٫]/g, ',');
  if (!str) return 0;
  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      str = str.replace(/\./g, '').replace(/,/g, '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    str = str.replace(/,/g, '.');
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(str)) {
    return 0;
  }
  const parsed = Number.parseFloat(str);
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundWorkerDecimal(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** Math.max(0, Math.min(8, Math.trunc(decimals)));
  const eps = Math.max(Number.EPSILON, Math.abs(value) * Number.EPSILON * 16);
  return Math.round((value + (value >= 0 ? eps : -eps)) * factor) / factor;
}

function formatWorkerUsdText(value: number): string {
  const rounded = roundWorkerDecimal(parseWorkerDecimal(value), 4);
  if (rounded <= 0) return '0.00';
  const fixed = rounded.toFixed(4).replace(/0+$/, '');
  const [intPart, decPart = ''] = fixed.split('.');
  return `${intPart}.${decPart.padEnd(2, '0')}`;
}

function isWorkerUniqueConstraintError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || '').toLowerCase();
  return msg.includes('unique constraint') || msg.includes('constraint failed');
}

async function hasExistingWorkerVerifiedDeposit(
  env: Env,
  params: { referenceCode?: string; samTxId?: string; methodId?: number; isTest?: boolean }
): Promise<boolean> {
  const ref = normalizeWorkerSamTransactionRef(params.referenceCode);
  const txId = normalizeWorkerSamTransactionRef(params.samTxId);
  const methodId = Number(params.methodId || 0);
  const testFlag = params.isTest ? 1 : 0;

  if (txId) {
    const lockedByTx = await env.DB.prepare(
      "SELECT id FROM verified_deposit_transactions WHERE (sam_tx_id = ? OR transaction_ref = ?) AND status = 'verified' AND COALESCE(is_test, 0) = ? LIMIT 1"
    )
      .bind(txId, txId, testFlag)
      .first<{ id: number }>();
    if (lockedByTx) return true;
    const legacyTx = await env.DB.prepare(
      "SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' AND COALESCE(is_test, 0) = ? LIMIT 1"
    )
      .bind(txId, testFlag)
      .first<{ id: number }>();
    if (legacyTx) return true;
  }

  if (ref) {
    const lockedByRef =
      methodId > 0
        ? await env.DB.prepare(
            `SELECT id FROM verified_deposit_transactions
             WHERE ((transaction_ref = ? AND (deposit_method_id = ? OR deposit_method_id = 0)) OR sam_tx_id = ?)
               AND status = 'verified'
               AND COALESCE(is_test, 0) = ?
             LIMIT 1`
          )
            .bind(ref, methodId, ref, testFlag)
            .first<{ id: number }>()
        : await env.DB.prepare(
            "SELECT id FROM verified_deposit_transactions WHERE (transaction_ref = ? OR sam_tx_id = ?) AND status = 'verified' AND COALESCE(is_test, 0) = ? LIMIT 1"
          )
            .bind(ref, ref, testFlag)
            .first<{ id: number }>();
    if (lockedByRef) return true;

    const legacyRef =
      methodId > 0
        ? await env.DB.prepare(
            "SELECT id FROM deposits WHERE (sam_tx_id = ? OR (reference_code = ? AND deposit_method_id = ?)) AND status = 'approved' AND COALESCE(is_test, 0) = ? LIMIT 1"
          )
            .bind(ref, ref, methodId, testFlag)
            .first<{ id: number }>()
        : await env.DB.prepare(
            "SELECT id FROM deposits WHERE (sam_tx_id = ? OR reference_code = ?) AND status = 'approved' AND COALESCE(is_test, 0) = ? LIMIT 1"
          )
            .bind(ref, ref, testFlag)
            .first<{ id: number }>();
    if (legacyRef) return true;
  }

  return false;
}

function calculateWorkerDepositCommission(params: {
  grossAmountUsd: number | string;
  feePercent: unknown;
  discountEnabled?: unknown;
  discountPercent?: unknown;
}) {
  const gross = Math.max(0, roundWorkerDecimal(parseWorkerDecimal(params.grossAmountUsd), 4));
  const feePercent = Math.max(0, Math.min(50, roundWorkerDecimal(parseWorkerDecimal(params.feePercent), 4)));
  const feeAmountUsd = roundWorkerDecimal((gross * feePercent) / 100, 4);
  const netAmountUsd = Math.max(0, roundWorkerDecimal(gross - feeAmountUsd, 4));
  const discPct = params.discountEnabled
    ? Math.max(0, Math.min(50, roundWorkerDecimal(parseWorkerDecimal(params.discountPercent), 4)))
    : 0;
  const discountAppliedUsd = discPct > 0 ? roundWorkerDecimal((netAmountUsd * discPct) / 100, 4) : 0;
  const totalCreditUsd = roundWorkerDecimal(netAmountUsd + discountAppliedUsd, 4);
  return {
    grossAmountUsd: gross,
    feePercent,
    feeAmountUsd,
    netAmountUsd,
    discountAppliedUsd,
    totalCreditUsd,
  };
}

function sanitizeWorkerDepositMethodForClient(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: secret, ...rest } = row;
  return {
    ...rest,
    fee_percent: Math.max(0, Math.min(50, roundWorkerDecimal(parseWorkerDecimal(row.fee_percent ?? 0), 4))),
    sam_provider: row.deposit_type === 'automatic' ? resolveWorkerSamProvider(row.sam_provider, row) : String(row.sam_provider || ''),
    sam_api_token: '',
    has_sam_token: Boolean(String(secret || '').trim()),
  };
}

function sanitizeWorkerDepositMethodForAdmin(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: rawToken, ...rest } = row;
  return {
    ...rest,
    fee_percent: Math.max(0, Math.min(50, roundWorkerDecimal(parseWorkerDecimal(row.fee_percent ?? 0), 4))),
    sam_provider: row.deposit_type === 'automatic' ? resolveWorkerSamProvider(row.sam_provider, row) : String(row.sam_provider || ''),
    sam_api_token: '',
    has_sam_token: Boolean(String(rawToken || '').trim()),
  };
}

class WorkerSamApiError extends Error {
  status: number;
  code: string;
  upstreamMessage: string;
  endpoint: string;

  constructor(params: { message: string; status: number; code?: string; upstreamMessage?: string; endpoint?: string }) {
    super(params.message);
    this.name = 'WorkerSamApiError';
    this.status = Number(params.status || 400);
    this.code = String(params.code || '').trim().toUpperCase() || `HTTP_${this.status}`;
    this.upstreamMessage = String(params.upstreamMessage || '').trim();
    this.endpoint = String(params.endpoint || '').trim();
  }

  toDiagnostic() {
    return {
      status: this.status,
      code: this.code,
      message: this.message,
      upstream_message: this.upstreamMessage,
      endpoint: this.endpoint,
    };
  }
}

function resolveWorkerSamErrorCode(code: unknown, status: number): string {
  const c = String(code || '').trim().toUpperCase();
  if (c) return c;
  if (status === 401) return 'INVALID_API_KEY';
  if (status === 400) return 'VALIDATION_ERROR';
  if (status === 404) return 'NOT_FOUND';
  if (status === 410) return 'EXPIRED';
  if (status === 502) return 'WALLET_UPSTREAM_ERROR';
  return `HTTP_${status || 500}`;
}

function mapWorkerSamApiError(code: unknown, status: number, fallback = ''): string {
  const c = resolveWorkerSamErrorCode(code, status);
  const extra = String(fallback || '').trim();
  if (c === 'WALLET_SESSION_EXPIRED') return 'انتهت جلسة المحفظة، أعد ربطها';
  if (c === 'MISSING_API_KEY' || c === 'INVALID_API_KEY' || status === 401) return 'المفتاح مفقود أو غير صالح';
  if (c === 'INVALID_IDENTIFIER') return 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد';
  if (c === 'VALIDATION_ERROR' || status === 400) return extra ? `بيانات الطلب غير صحيحة (${extra})` : 'بيانات الطلب غير صحيحة';
  if (c === 'NOT_FOUND' || status === 404) return 'المحفظة أو الفاتورة غير موجودة';
  if (c === 'EXPIRED' || status === 410) return 'انتهت صلاحية الفاتورة';
  if (c === 'PROVIDER_ERROR') return extra ? `رفض المزوّد العملية: ${extra}` : 'رفض المزوّد العملية';
  if (c === 'WALLET_UPSTREAM_ERROR' || status === 502 || status >= 500) {
    return 'تعذّر الاتصال بمزوّد المحفظة';
  }
  return extra || `خطأ من Sam API (${status} ${c})`;
}

function buildWorkerSamApiError(
  payload: Record<string, unknown> | unknown[] | null | undefined,
  status: number,
  endpoint = ''
): WorkerSamApiError {
  const obj = payload && !Array.isArray(payload) ? payload : {};
  const rawCode = obj.code ?? obj.errorCode ?? obj.error_code;
  const resolvedCode = resolveWorkerSamErrorCode(rawCode, status);
  const upstreamMessage = String(obj.message ?? obj.error ?? obj.detail ?? '').trim();
  return new WorkerSamApiError({
    message: mapWorkerSamApiError(resolvedCode, status, upstreamMessage),
    status,
    code: resolvedCode,
    upstreamMessage,
    endpoint,
  });
}

function toWorkerSamDiagnosticError(err: unknown) {
  if (err instanceof WorkerSamApiError) {
    return err.toDiagnostic();
  }
  const e = err as { status?: number; code?: string; upstreamMessage?: string; endpoint?: string; message?: string };
  const status = Number(e?.status || 502);
  const code = String(e?.code || '').trim().toUpperCase() || resolveWorkerSamErrorCode('', status);
  return {
    status,
    code,
    message: String(e?.message || 'تعذر الاتصال بخدمة التحقق').trim(),
    upstream_message: String(e?.upstreamMessage || '').trim(),
    endpoint: String(e?.endpoint || '').trim(),
  };
}

function resolveWorkerShamCashCurrencyId(currencyOrId?: number | string): number {
  if (typeof currencyOrId === 'number' && Number.isFinite(currencyOrId)) {
    const n = Math.trunc(currencyOrId);
    if (n === 1 || n === 2 || n === 3) return n;
  }
  const raw = String(currencyOrId ?? '').trim().toUpperCase();
  if (raw === '1' || raw === 'USD') return 1;
  if (raw === '2' || raw === 'SYP') return 2;
  if (raw === '3' || raw === 'EUR') return 3;
  return 2;
}

function extractWorkerSamWalletIdentifier(w: Record<string, unknown>): string {
  const provider = String(w.provider || w.method || '').trim().toLowerCase();
  if (provider === 'shamcash') return String(w.walletAddress || w.accountNumber || w.identifier || w.address || w.id || '').trim();
  if (provider === 'syriatel') return String(w.phone || w.cashCode || w.identifier || w.number || w.id || '').trim();
  return String(w.walletAddress || w.accountNumber || w.phone || w.cashCode || w.identifier || w.id || '').trim();
}

function getWorkerSamMethodIdentifier(methodRow: Record<string, unknown>): string {
  const explicitId = String(methodRow.sam_wallet_id || '').trim();
  let addresses: Array<{ label?: string; value?: string }> = [];
  try {
    const parsed = JSON.parse(String(methodRow.addresses_json || '[]'));
    if (Array.isArray(parsed)) addresses = parsed;
  } catch {
    addresses = [];
  }
  const firstAddr = String(addresses[0]?.value || '').trim();
  return explicitId || firstAddr;
}

async function resolveWorkerSamCredentials(
  env: Env,
  methodRow?: Record<string, unknown> | null
): Promise<{ token: string; walletId: string; provider: 'shamcash' | 'syriatel' }> {
  let settingsMap: Record<string, unknown> = {};
  try {
    settingsMap = await getWorkerSettingsMap(env);
  } catch {
    settingsMap = {};
  }
  const token =
    String(methodRow?.sam_api_token || '').trim() ||
    String(settingsMap.sam_api_key ?? settingsMap.sam_api_token ?? '').trim() ||
    String(env.SAM_API_KEY || '').trim();

  const methodIdent = methodRow ? getWorkerSamMethodIdentifier(methodRow) : '';
  const walletId =
    methodIdent ||
    String(settingsMap.sam_wallet_id || '').trim() ||
    String(env.SAM_WALLET_ID || '').trim();

  const provider = resolveWorkerSamProvider(methodRow?.sam_provider, {
    ...(methodRow || {}),
    sam_wallet_id: walletId,
  });
  return { token, walletId, provider };
}

async function fetchWorkerSamWallets(apiToken: string) {
  const token = String(apiToken || '').trim();
  const endpoint = '/v1/wallets';
  if (!token) {
    throw new WorkerSamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint,
    });
  }
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildWorkerSamHeaders(token, false),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  let list: unknown[] = [];
  if (Array.isArray(payload)) list = payload;
  else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.wallets)) list = payload.wallets;
    else if (Array.isArray(payload.data)) list = payload.data;
    else if (Array.isArray(payload.items)) list = payload.items;
  }
  return list
    .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
    .map((w) => {
      const provider = String(w.provider || w.method || '').trim().toLowerCase();
      const identifier = extractWorkerSamWalletIdentifier(w);
      return {
        id: String(w.id ?? identifier ?? '').trim(),
        label: String(w.label || w.name || w.providerDisplayName || identifier || 'Wallet').trim(),
        provider,
        providerDisplayName: String(
          w.providerDisplayName || (provider === 'shamcash' ? 'شام كاش (ShamCash)' : provider === 'syriatel' ? 'سيرياتيل كاش (Syriatel)' : provider)
        ).trim(),
        identifier,
        walletAddress: String(w.walletAddress || '').trim(),
        accountNumber: String(w.accountNumber || '').trim(),
        phone: String(w.phone || '').trim(),
        cashCode: String(w.cashCode || '').trim(),
        currency: String(w.currency || (provider === 'syriatel' ? 'SYP' : 'USD')).trim().toUpperCase(),
      };
    })
    .filter((w) => w.id || w.identifier);
}

function parseWorkerSamBalancePayload(payload: unknown, provider: string, preferredCurrency = '') {
  const provNorm = resolveWorkerSamProvider(provider);
  const defaultCurrency = provNorm === 'syriatel' ? 'SYP' : 'USD';
  const pref = String(preferredCurrency || '').trim().toUpperCase();

  let rawEntries: unknown[] = [];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.balances)) rawEntries = obj.balances;
    else if (Array.isArray(obj.data)) rawEntries = obj.data;
    else if (Array.isArray(obj.items)) rawEntries = obj.items;
    else if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      const inner = obj.data as Record<string, unknown>;
      if (Array.isArray(inner.balances)) rawEntries = inner.balances;
      else rawEntries = [inner];
    } else {
      rawEntries = [obj];
    }
  }

  const balances = rawEntries
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      currency: String(item.currency ?? defaultCurrency).trim().toUpperCase() || defaultCurrency,
      amount: roundWorkerDecimal(parseWorkerDecimal(item.amount ?? item.balance ?? item.availableBalance ?? 0), 4),
      label: item.label !== undefined && item.label !== null && String(item.label).trim() !== '' ? String(item.label).trim() : null,
    }));

  const selected =
    (pref ? balances.find((b) => b.currency === pref) : undefined) ||
    balances.find((b) => b.currency === defaultCurrency) ||
    balances.find((b) => b.amount > 0) ||
    balances[0] || {
      currency: pref || defaultCurrency,
      amount: 0,
      label: null,
    };

  return {
    balance: selected.amount,
    currency: selected.currency,
    balances,
  };
}

async function fetchWorkerSamWalletBalance(params: {
  token: string;
  provider: string;
  identifier: string;
  preferredCurrency?: string;
}) {
  const token = String(params.token || '').trim();
  const provider = resolveWorkerSamProvider(params.provider);
  const identifier = String(params.identifier || '').trim();
  const endpoint = `/v1/wallets/${provider}/${encodeURIComponent(identifier)}/balance`;
  if (!token) {
    throw new WorkerSamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint,
    });
  }
  if (!identifier) {
    throw new WorkerSamApiError({
      message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
      status: 400,
      code: 'INVALID_IDENTIFIER',
      endpoint,
    });
  }
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildWorkerSamHeaders(token, false),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok || payload === null) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  const parsed = parseWorkerSamBalancePayload(payload, provider, params.preferredCurrency);
  return {
    provider,
    identifier,
    endpoint,
    balance: parsed.balance,
    currency: parsed.currency,
    balances: parsed.balances,
    raw: payload,
  };
}

async function transferWorkerSamWallet(params: {
  token: string;
  provider: string;
  identifier: string;
  recipient: string;
  amount: number;
  currency?: string;
  currencyId?: number | string;
  pinCode?: string;
  note?: string;
}) {
  const token = String(params.token || '').trim();
  const provider = resolveWorkerSamProvider(params.provider);
  const identifier = String(params.identifier || '').trim();
  const endpoint = `/v1/wallets/${provider}/${encodeURIComponent(identifier)}/transfer`;
  if (!token) {
    throw new WorkerSamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint,
    });
  }
  if (!identifier || !params.recipient || !(params.amount > 0)) {
    throw new WorkerSamApiError({
      message: 'بيانات الطلب غير صحيحة',
      status: 400,
      code: 'VALIDATION_ERROR',
      endpoint,
    });
  }
  const bodyPayload =
    provider === 'syriatel'
      ? {
          toGsmOrCode: params.recipient,
          amount: params.amount,
          ...(params.pinCode ? { pinCode: params.pinCode } : {}),
        }
      : {
          recipientAddress: params.recipient,
          currencyId: resolveWorkerShamCashCurrencyId(params.currencyId ?? params.currency ?? 2),
          amount: params.amount,
          ...(params.note ? { note: params.note } : {}),
        };
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: buildWorkerSamHeaders(token, true),
    body: JSON.stringify(bodyPayload),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  return {
    ok: payload.success !== false,
    transactionRef: String(node.transactionRef ?? node.txId ?? node.id ?? '').trim(),
    status: String(node.status ?? 'completed').trim().toLowerCase(),
    message: String(node.message ?? payload.message ?? '').trim(),
    raw: node,
  };
}

async function createWorkerSamInvoice(params: {
  token: string;
  method: string;
  identifier: string;
  amount: number | string;
  currency: string;
  webhookUrl: string;
}) {
  const endpoint = '/v1/invoices';
  const amountNum = roundWorkerDecimal(parseWorkerDecimal(params.amount), 4);
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: buildWorkerSamHeaders(params.token, true),
    body: JSON.stringify({
      method: resolveWorkerSamProvider(params.method),
      identifier: params.identifier,
      amount: String(amountNum > 0 ? amountNum : params.amount),
      currency: String(params.currency || 'USD').trim().toUpperCase(),
      webhookUrl: params.webhookUrl,
    }),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const invoiceId = String(node.invoiceId ?? node.id ?? payload.invoiceId ?? '').trim();
  const paymentUrl = String(
    node.paymentUrl ?? node.payUrl ?? node.pay_url ?? node.url ?? payload.paymentUrl ?? payload.payUrl ?? ''
  ).trim();
  const expiresAt = String(node.expiresAt ?? payload.expiresAt ?? '').trim();
  const status = String(node.status ?? payload.status ?? 'pending').trim().toLowerCase();
  if (!invoiceId && !paymentUrl) {
    throw new WorkerSamApiError({
      message: 'استجابة Sam API لم تتضمن معرف الفاتورة أو رابط الدفع',
      status: 502,
      code: 'WALLET_UPSTREAM_ERROR',
      endpoint,
    });
  }
  return { invoiceId, payUrl: paymentUrl, paymentUrl, expiresAt, status };
}

async function getWorkerSamInvoiceStatus(params: { token?: string; invoiceId: string }) {
  const endpoint = `/pay/${encodeURIComponent(params.invoiceId)}`;
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildWorkerSamHeaders(params.token, false),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const status = String(node.status ?? payload.status ?? 'pending').trim().toLowerCase();
  const paid =
    node.paid === true ||
    payload.paid === true ||
    Boolean(node.paidAt) ||
    status === 'paid' ||
    status === 'completed' ||
    status === 'success' ||
    status === 'approved';
  const expired = status === 'expired' || status === 'cancelled' || status === 'canceled';
  return {
    invoiceId: String(node.invoiceId ?? node.id ?? params.invoiceId).trim(),
    status,
    paid,
    expired,
    amount: parseWorkerDecimal(node.paidAmount ?? node.amount ?? payload.amount ?? 0),
    currency: String(node.currency ?? payload.currency ?? '').trim().toUpperCase(),
    transactionRef: String(node.transactionRef ?? node.txId ?? '').trim(),
    payUrl: String(node.paymentUrl ?? node.payUrl ?? node.pay_url ?? payload.paymentUrl ?? payload.payUrl ?? '').trim(),
  };
}

async function verifyWorkerSamInvoice(params: { token?: string; invoiceId: string; transactionRef: string }) {
  const endpoint = `/pay/${encodeURIComponent(params.invoiceId)}/verify`;
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: buildWorkerSamHeaders(params.token, true),
    body: JSON.stringify({ transactionRef: params.transactionRef }),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const status = String(node.status ?? payload.status ?? '').trim().toLowerCase();
  const paid =
    node.paid === true ||
    payload.paid === true ||
    payload.verified === true ||
    status === 'paid' ||
    status === 'completed' ||
    status === 'success' ||
    status === 'approved';
  return {
    paid,
    status: status || (paid ? 'paid' : 'pending'),
    amount: parseWorkerDecimal(node.paidAmount ?? node.amount ?? payload.amount ?? 0),
    currency: String(node.currency ?? payload.currency ?? '').trim().toUpperCase(),
    transactionRef: String(node.transactionRef ?? node.txId ?? params.transactionRef).trim(),
    message: String(node.message ?? payload.message ?? '').trim(),
  };
}

async function fetchWorkerSamIncomingTransactions(params: {
  token: string;
  provider: string;
  identifier: string;
  direction?: 'in' | 'out' | 'all';
}) {
  const token = String(params.token || '').trim();
  const provNorm = resolveWorkerSamProvider(params.provider);
  const identifier = String(params.identifier || '').trim();
  const direction = params.direction || 'in';
  const endpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/transactions?direction=${direction}`;
  if (!token) {
    throw new WorkerSamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint,
    });
  }
  if (!identifier) {
    throw new WorkerSamApiError({
      message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
      status: 400,
      code: 'INVALID_IDENTIFIER',
      endpoint,
    });
  }
  const res = await fetch(`${WORKER_SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildWorkerSamHeaders(token, false),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok || payload === null) {
    throw buildWorkerSamApiError(payload, res.status || 502, endpoint);
  }
  let list: unknown[] = [];
  if (Array.isArray(payload)) list = payload;
  else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.transactions)) list = payload.transactions;
    else if (Array.isArray(payload.data)) list = payload.data;
    else if (Array.isArray(payload.items)) list = payload.items;
  }
  return list
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t) => {
      const occurredAt = String(t.occurredAt ?? t.createdAt ?? t.created_at ?? t.date ?? '').trim();
      const txType = String(t.type ?? t.direction ?? 'credit').trim().toLowerCase();
      return {
        id: String(t.id ?? t.txId ?? t.transactionId ?? '').trim(),
        transactionRef: String(t.transactionRef ?? t.reference ?? t.ref ?? t.txRef ?? t.id ?? t.txId ?? '').trim(),
        amount: parseWorkerDecimal(t.amount ?? t.paidAmount ?? t.value ?? 0),
        currency: String(t.currency ?? '').trim().toUpperCase(),
        direction: String(t.direction ?? t.type ?? 'in').trim().toLowerCase(),
        type: txType,
        counterparty: String(t.counterparty ?? t.sender ?? t.from ?? '').trim(),
        description: String(t.description ?? t.note ?? '').trim(),
        status: t.status !== null && t.status !== undefined && String(t.status).trim() !== ''
          ? String(t.status).trim().toLowerCase()
          : 'completed',
        occurredAt,
        raw: t,
      };
    });
}

function normalizeWorkerSamTransactionRef(value: unknown): string {
  return String(value ?? '')
    .replace(/[\s\u00A0\u200E\u200F]+/g, '')
    .trim();
}

type WorkerSamTransactionMatchReason =
  | 'MATCHED'
  | 'INVALID_INPUT'
  | 'NO_INCOMING_TRANSACTIONS'
  | 'TX_REF_NOT_FOUND'
  | 'DIRECTION_NOT_INCOMING'
  | 'STATUS_REJECTED'
  | 'CURRENCY_MISMATCH'
  | 'AMOUNT_MISMATCH';

interface WorkerSamVerifyDiagnosticLogEntry {
  at: string;
  route: string;
  provider: string;
  identifier: string;
  methodId: number;
  transactionRef: string;
  expectedAmount: number;
  expectedCurrency: string;
  outcome: 'matched' | 'failed' | 'duplicate' | 'error';
  reasonCode: string;
  reasonText: string;
  samStatus?: number;
  samCode?: string;
  txCount?: number;
  netAmountUsd?: number;
}

const recentWorkerSamVerifyLogs: WorkerSamVerifyDiagnosticLogEntry[] = [];

function recordWorkerSamVerifyDiagnostic(entry: Omit<WorkerSamVerifyDiagnosticLogEntry, 'at'>) {
  const full: WorkerSamVerifyDiagnosticLogEntry = {
    at: new Date().toISOString(),
    ...entry,
  };
  recentWorkerSamVerifyLogs.unshift(full);
  if (recentWorkerSamVerifyLogs.length > 25) {
    recentWorkerSamVerifyLogs.length = 25;
  }
  const tag = `[SAM-VERIFY:${full.outcome.toUpperCase()}]`;
  const payload = {
    route: full.route,
    provider: full.provider,
    identifier: full.identifier ? `${full.identifier.slice(0, 4)}***${full.identifier.slice(-3)}` : '',
    methodId: full.methodId,
    transactionRef: full.transactionRef,
    expectedAmount: full.expectedAmount,
    expectedCurrency: full.expectedCurrency,
    reasonCode: full.reasonCode,
    reasonText: full.reasonText,
    samStatus: full.samStatus,
    samCode: full.samCode,
    txCount: full.txCount,
    netAmountUsd: full.netAmountUsd,
  };
  if (full.outcome === 'matched') {
    console.info(tag, JSON.stringify(payload));
  } else {
    console.warn(tag, JSON.stringify(payload));
  }
  return full;
}

function getRecentWorkerSamVerifyDiagnostics(limit = 10): WorkerSamVerifyDiagnosticLogEntry[] {
  return recentWorkerSamVerifyLogs.slice(0, Math.max(1, Math.min(25, limit)));
}

function inspectWorkerSamTransactionMatch<
  T extends {
    id: string;
    transactionRef: string;
    amount: number;
    currency: string;
    direction: string;
    status: string;
    occurredAt?: string;
    raw: Record<string, unknown>;
  },
>(txs: T[], referenceCode: string, expectedAmount: number | string, expectedCurrency: string) {
  const cleanRef = normalizeWorkerSamTransactionRef(referenceCode);
  const expAmt = parseWorkerDecimal(expectedAmount);
  const expCurr = String(expectedCurrency || '').trim().toUpperCase();
  const txCount = Array.isArray(txs) ? txs.length : 0;

  if (!cleanRef || !Number.isFinite(expAmt) || expAmt <= 0) {
    return {
      matched: null as T | null,
      reasonCode: 'INVALID_INPUT' as WorkerSamTransactionMatchReason,
      reasonText: 'رقم العملية أو المبلغ المتوقع غير صالح للمطابقة',
      txCount,
    };
  }

  if (txCount === 0) {
    return {
      matched: null as T | null,
      reasonCode: 'NO_INCOMING_TRANSACTIONS' as WorkerSamTransactionMatchReason,
      reasonText: `سجل الحركات الواردة (direction=in) فارغ (0 حركات) ولم يتم العثور على العملية ${cleanRef}`,
      txCount: 0,
    };
  }

  let refCandidate: T | null = null;
  let failureReason: WorkerSamTransactionMatchReason | null = null;
  let failureText = '';

  for (const tx of txs) {
    const candidates = [
      normalizeWorkerSamTransactionRef(tx.id),
      normalizeWorkerSamTransactionRef(tx.transactionRef),
      normalizeWorkerSamTransactionRef(tx.raw?.txId),
      normalizeWorkerSamTransactionRef(tx.raw?.transactionId),
      normalizeWorkerSamTransactionRef(tx.raw?.reference),
      normalizeWorkerSamTransactionRef(tx.raw?.ref),
      normalizeWorkerSamTransactionRef(tx.raw?.reference_code),
    ].filter(Boolean);

    if (!candidates.includes(cleanRef)) continue;
    refCandidate = tx;

    if (tx.direction && tx.direction !== 'in' && tx.direction !== 'incoming' && tx.direction !== 'credit') {
      failureReason = 'DIRECTION_NOT_INCOMING';
      failureText = `تم العثور على العملية ${cleanRef} لكن اتجاهها (${tx.direction}) ليس وارداً (in/credit)`;
      continue;
    }
    if (['failed', 'rejected', 'cancelled', 'canceled', 'expired'].includes(tx.status)) {
      failureReason = 'STATUS_REJECTED';
      failureText = `تم العثور على العملية ${cleanRef} لكن حالتها مرفوضة/ملغاة (${tx.status})`;
      continue;
    }
    if (expCurr && tx.currency && tx.currency !== expCurr) {
      failureReason = 'CURRENCY_MISMATCH';
      failureText = `تم العثور على العملية ${cleanRef} بمبلغ ${tx.amount} لكن عملتها (${tx.currency}) لا تطابق عملة الوسيلة (${expCurr})`;
      continue;
    }
    const txAmt = parseWorkerDecimal(tx.amount);
    if (!Number.isFinite(txAmt) || txAmt <= 0 || Math.abs(txAmt - expAmt) > 0.0001) {
      failureReason = 'AMOUNT_MISMATCH';
      failureText = `تم العثور على العملية ${cleanRef} ضمن الحركات الواردة لكن مبلغها (${txAmt} ${tx.currency || expCurr}) يختلف عن المبلغ المطلوب (${expAmt} ${expCurr})`;
      continue;
    }

    return {
      matched: tx,
      reasonCode: 'MATCHED' as WorkerSamTransactionMatchReason,
      reasonText: `تمت مطابقة العملية ${cleanRef} بمبلغ ${txAmt} ${tx.currency || expCurr} بنجاح`,
      txCount,
      matchedCandidate: {
        id: tx.id || cleanRef,
        amount: txAmt,
        currency: tx.currency || expCurr,
        direction: tx.direction,
        status: tx.status,
        occurredAt: tx.occurredAt || '',
      },
    };
  }

  if (refCandidate && failureReason) {
    return {
      matched: null as T | null,
      reasonCode: failureReason,
      reasonText: failureText,
      txCount,
      matchedCandidate: {
        id: refCandidate.id || cleanRef,
        amount: parseWorkerDecimal(refCandidate.amount),
        currency: refCandidate.currency || '',
        direction: refCandidate.direction,
        status: refCandidate.status,
        occurredAt: refCandidate.occurredAt || '',
      },
    };
  }

  return {
    matched: null as T | null,
    reasonCode: 'TX_REF_NOT_FOUND' as WorkerSamTransactionMatchReason,
    reasonText: `لم يتم العثور على العملية رقم ${cleanRef} ضمن آخر ${txCount} حركة واردة (direction=in)`,
    txCount,
  };
}

async function testWorkerSamWalletConnection(params: {
  token: string;
  provider: string;
  identifier: string;
  preferredCurrency?: string;
  transactionRef?: string;
  expectedAmount?: number | string;
  feePercent?: number | string;
}) {
  const provNorm = resolveWorkerSamProvider(params.provider);
  const identifier = String(params.identifier || '').trim();
  const balanceEndpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/balance`;
  const txEndpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/transactions?direction=in`;

  let balanceResult: {
    ok: boolean;
    balance?: number;
    currency?: string;
    balances?: Array<{ currency: string; amount: number; label: string | null }>;
    error?: ReturnType<typeof toWorkerSamDiagnosticError>;
  } = { ok: false };

  let transactionsResult: {
    ok: boolean;
    count?: number;
    transactions?: Array<{
      id: string;
      type: string;
      amount: number;
      currency: string;
      counterparty: string;
      status: string;
      occurredAt: string;
    }>;
    error?: ReturnType<typeof toWorkerSamDiagnosticError>;
  } = { ok: false };

  let fetchedTxs: Awaited<ReturnType<typeof fetchWorkerSamIncomingTransactions>> = [];

  try {
    const bal = await fetchWorkerSamWalletBalance({
      token: params.token,
      provider: provNorm,
      identifier,
      preferredCurrency: params.preferredCurrency,
    });
    balanceResult = {
      ok: true,
      balance: bal.balance,
      currency: bal.currency,
      balances: bal.balances,
    };
  } catch (err) {
    balanceResult = {
      ok: false,
      error: toWorkerSamDiagnosticError(err),
    };
  }

  try {
    fetchedTxs = await fetchWorkerSamIncomingTransactions({
      token: params.token,
      provider: provNorm,
      identifier,
      direction: 'in',
    });
    transactionsResult = {
      ok: true,
      count: fetchedTxs.length,
      transactions: fetchedTxs.slice(0, 10).map((t) => ({
        id: t.id,
        type: t.type,
        amount: t.amount,
        currency: t.currency,
        counterparty: t.counterparty,
        status: t.status,
        occurredAt: t.occurredAt,
      })),
    };
  } catch (err) {
    transactionsResult = {
      ok: false,
      error: toWorkerSamDiagnosticError(err),
    };
  }

  const probeRef = normalizeWorkerSamTransactionRef(params.transactionRef);
  const probeAmount = parseWorkerDecimal(params.expectedAmount ?? 0);
  const targetCurrency = String(params.preferredCurrency || balanceResult.currency || (provNorm === 'syriatel' ? 'SYP' : 'USD'))
    .trim()
    .toUpperCase();

  let verificationProbe: {
    tested: boolean;
    transactionRef: string;
    expectedAmount: number;
    currency: string;
    matched: boolean;
    reasonCode: string;
    reasonText: string;
    txCount: number;
    foundCandidate?: ReturnType<typeof inspectWorkerSamTransactionMatch>['matchedCandidate'];
    commissionPreview?: ReturnType<typeof calculateWorkerDepositCommission>;
  } | null = null;

  if (probeRef || probeAmount > 0) {
    if (!transactionsResult.ok) {
      verificationProbe = {
        tested: true,
        transactionRef: probeRef,
        expectedAmount: probeAmount,
        currency: targetCurrency,
        matched: false,
        reasonCode: transactionsResult.error?.code || 'SAM_API_ERROR',
        reasonText: transactionsResult.error?.message || 'تعذر جلب الحركات الواردة من المزود',
        txCount: 0,
      };
    } else {
      const inspection = inspectWorkerSamTransactionMatch(fetchedTxs, probeRef, probeAmount, targetCurrency);
      verificationProbe = {
        tested: true,
        transactionRef: probeRef,
        expectedAmount: probeAmount,
        currency: targetCurrency,
        matched: Boolean(inspection.matched),
        reasonCode: inspection.reasonCode,
        reasonText: inspection.reasonText,
        txCount: inspection.txCount,
        foundCandidate: inspection.matchedCandidate,
        commissionPreview: inspection.matched
          ? calculateWorkerDepositCommission({
              grossAmountUsd: probeAmount,
              feePercent: params.feePercent ?? 0,
            })
          : undefined,
      };
    }
  }

  const firstError = balanceResult.error || transactionsResult.error || null;
  return {
    ok: balanceResult.ok && transactionsResult.ok,
    provider: provNorm,
    identifier,
    endpoints: {
      balance: balanceEndpoint,
      transactions: txEndpoint,
    },
    balance_check: balanceResult,
    transactions_check: transactionsResult,
    balance: balanceResult.balance ?? 0,
    currency: targetCurrency,
    balances: balanceResult.balances || [],
    transactions: transactionsResult.transactions || [],
    verification_probe: verificationProbe,
    recent_verify_logs: getRecentWorkerSamVerifyDiagnostics(8),
    diagnostic_error: firstError,
  };
}

function findWorkerMatchingSamTransaction(
  txs: Array<{ id: string; transactionRef: string; amount: number; currency: string; direction: string; status: string; occurredAt?: string; raw: Record<string, unknown> }>,
  referenceCode: string,
  expectedAmount: number | string,
  expectedCurrency: string
) {
  return inspectWorkerSamTransactionMatch(txs, referenceCode, expectedAmount, expectedCurrency).matched;
}

async function resolveWorkerCurrencyRate(env: Env, code: string): Promise<number> {
  const upper = String(code || 'USD').trim().toUpperCase();
  if (!upper || upper === 'USD') return 1;
  const row = await env.DB.prepare('SELECT rate_per_usd FROM currencies WHERE upper(code) = ? LIMIT 1')
    .bind(upper)
    .first<{ rate_per_usd?: number }>();
  if (row && Number(row.rate_per_usd) > 0) return Number(row.rate_per_usd);
  const settings = await getWorkerSettingsMap(env);
  const rates = (settings.exchange_rates as Record<string, number>) || {};
  const fallback = Number(rates[upper] || 0);
  return fallback > 0 ? fallback : 1;
}

async function approveWorkerPendingDepositAtomically(
  env: Env,
  params: { depositId: number; samTxId?: string; samStatus?: string; noteSuffix?: string }
) {
  const dep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?')
    .bind(params.depositId)
    .first<{
      id: number;
      user_id: number;
      deposit_method_id?: number | null;
      amount_usd: number;
      local_amount?: number;
      deposit_currency?: string;
      fee_percent?: number;
      fee_amount_usd?: number;
      discount_applied_usd?: number;
      status: string;
      wallet_tx_id?: number | null;
      payment_method?: string;
      sam_tx_id?: string;
      sam_invoice_id?: string;
      reference_code?: string;
    }>();
  if (!dep || dep.status !== 'pending') {
    return { ok: false, alreadyProcessed: Boolean(dep && dep.status !== 'pending') };
  }

  const claimTxId = String(params.samTxId || dep.sam_tx_id || '').trim();
  const claimRef = String(dep.reference_code || dep.sam_invoice_id || claimTxId || `dep-${dep.id}`).trim();
  const claimMethodId = Number(dep.deposit_method_id || 0);

  if (claimTxId) {
    const dup = await env.DB.prepare(
      "SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' AND COALESCE(is_test, 0) = 0 AND id != ? LIMIT 1"
    )
      .bind(claimTxId, dep.id)
      .first<{ id: number }>();
    if (dup) return { ok: false, duplicateTx: true };
    const dupLocked = await env.DB.prepare(
      "SELECT id FROM verified_deposit_transactions WHERE sam_tx_id = ? AND status = 'verified' AND COALESCE(is_test, 0) = 0 LIMIT 1"
    )
      .bind(claimTxId)
      .first<{ id: number }>();
    if (dupLocked) return { ok: false, duplicateTx: true };
  }

  const totalCreditUsd = roundWorkerDecimal(
    parseWorkerDecimal(dep.amount_usd || 0) + Math.max(0, parseWorkerDecimal(dep.discount_applied_usd || 0)),
    4
  );

  const batchStatements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO verified_deposit_transactions (
        transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
        original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified')`
    ).bind(
      claimRef,
      claimTxId,
      claimMethodId,
      dep.user_id,
      dep.id,
      roundWorkerDecimal(parseWorkerDecimal(dep.local_amount || dep.amount_usd || 0), 4),
      String(dep.deposit_currency || 'USD').trim().toUpperCase() || 'USD',
      roundWorkerDecimal(parseWorkerDecimal(dep.fee_percent || 0), 4),
      roundWorkerDecimal(parseWorkerDecimal(dep.fee_amount_usd || 0), 4),
      roundWorkerDecimal(parseWorkerDecimal(dep.amount_usd || 0), 4)
    ),
  ];

  if (totalCreditUsd > 0) {
    batchStatements.push(
      env.DB.prepare(
        `UPDATE users
         SET
           balance_usd = ROUND(balance_usd + MAX(0.0, ?1 - MIN(MAX(0.0, COALESCE(debit_balance_usd, 0)), ?1)), 4),
           debit_balance_usd = ROUND(MAX(0.0, COALESCE(debit_balance_usd, 0) - MIN(MAX(0.0, COALESCE(debit_balance_usd, 0)), ?1)), 4)
         WHERE id = ?2
           AND EXISTS (SELECT 1 FROM deposits WHERE id = ?3 AND status = 'pending')`
      ).bind(totalCreditUsd, dep.user_id, dep.id)
    );
  }

  batchStatements.push(
    env.DB.prepare(
      `UPDATE deposits
       SET status = 'approved',
           sam_tx_id = CASE WHEN ? != '' THEN ? ELSE sam_tx_id END,
           sam_status = CASE WHEN ? != '' THEN ? ELSE sam_status END,
           reviewed_at = datetime('now')
       WHERE id = ? AND status = 'pending'`
    ).bind(claimTxId, claimTxId, params.samStatus || 'paid', params.samStatus || 'paid', dep.id)
  );

  if (dep.wallet_tx_id) {
    batchStatements.push(
      env.DB.prepare(
        `UPDATE wallet_transactions
         SET status = 'approved',
             sam_tx_id = CASE WHEN ? != '' THEN ? ELSE sam_tx_id END,
             sam_status = CASE WHEN ? != '' THEN ? ELSE sam_status END
         WHERE id = ? AND status = 'pending'`
      ).bind(claimTxId, claimTxId, params.samStatus || 'paid', params.samStatus || 'paid', dep.wallet_tx_id)
    );
  }

  batchStatements.push(
    env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)').bind(
      dep.user_id,
      'تمت إضافة الرصيد بنجاح ✅',
      `تم التحقق من عملية الإيداع بنجاح وإضافة $${formatWorkerUsdText(totalCreditUsd)} إلى محفظتك.${params.noteSuffix ? ` ${params.noteSuffix}` : ''}`
    )
  );

  try {
    await env.DB.batch(batchStatements);
    return { ok: true, depositId: dep.id, userId: dep.user_id, totalCreditUsd };
  } catch (err) {
    if (isWorkerUniqueConstraintError(err)) {
      const latest = await env.DB.prepare('SELECT status FROM deposits WHERE id = ?')
        .bind(dep.id)
        .first<{ status?: string }>();
      if (latest && latest.status !== 'pending') {
        return { ok: false, alreadyProcessed: true };
      }
      return { ok: false, duplicateTx: true };
    }
    throw err;
  }
}

function isDummyWorkerProvider(prov: { name?: string | null; api_url?: string | null }): boolean {
  const url = String(prov.api_url || '').toLowerCase();
  const name = String(prov.name || '').trim();
  return url.includes('example-provider.invalid') || name === 'ExtraGlobal Fulfillment API';
}

function resolveWorkerProviderClientApiRoot(apiUrl: string): string {
  return resolveClientApiBaseRoot(apiUrl);
}

function normalizeWorkerRemoteStatus(rawStatus: string): 'accept' | 'wait' | 'reject' | 'done' | 'fail' | '' {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'success') return 'done';
  if (s === 'reject' || s === 'rejected' || s === 'cancel' || s === 'canceled' || s === 'cancelled') return 'reject';
  if (s === 'fail' || s === 'failed' || s === 'error') return 'fail';
  if (s === 'wait' || s === 'waiting' || s === 'pending') return 'wait';
  if (s === 'accept' || s === 'accepted' || s === 'processing' || s === 'in_progress') return 'accept';
  return '';
}

function resolveWorkerProviderAssetUrl(rawImg: unknown, baseRoot = ''): string {
  const s = String(rawImg ?? '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('/')) {
    return isSafeUrl(s, false) ? s : '';
  }
  if (baseRoot && !s.includes('..') && !/^[a-z]+:/i.test(s)) {
    const joined = `${baseRoot.replace(/\/+$/, '')}/${s.replace(/^\/+/, '')}`;
    return isSafeUrl(joined, false) ? joined : '';
  }
  return '';
}

function extractWorkerCollectionList(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  if (!val || typeof val !== 'object') return [];
  const obj = val as Record<string, unknown>;
  const values = Object.values(obj);
  if (values.length > 0 && values.every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
    return values;
  }
  return [];
}

function workerHasProductPriceProperty(obj: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(obj, 'price') ||
    Object.prototype.hasOwnProperty.call(obj, 'base_price') ||
    Object.prototype.hasOwnProperty.call(obj, 'price_usd') ||
    Object.prototype.hasOwnProperty.call(obj, 'sell_price') ||
    Object.prototype.hasOwnProperty.call(obj, 'rate') ||
    Object.prototype.hasOwnProperty.call(obj, 'amount')
  );
}

function workerLooksLikeCategoryEntry(obj: Record<string, unknown>): boolean {
  const t = String(obj.type ?? '').trim().toLowerCase();
  if (t === 'category' || t === 'group' || t === 'folder' || t === 'section') return true;
  if (
    Array.isArray(obj.subcategories) ||
    Array.isArray(obj.sub_categories) ||
    Array.isArray(obj.children) ||
    Array.isArray(obj.child_categories) ||
    Array.isArray(obj.products) ||
    Array.isArray(obj.services) ||
    Array.isArray(obj.packages)
  ) {
    return true;
  }
  const hasName = Boolean(String(obj.name_ar ?? obj.name ?? obj.title ?? '').trim());
  const hasChildrenCount = Number(obj.children_count ?? obj.subcategories_count ?? obj.products_count ?? 0) > 0;
  return Boolean(hasName && (!workerHasProductPriceProperty(obj) || hasChildrenCount));
}

function extractWorkerInlineCategories(obj: Record<string, unknown>): unknown[] {
  const keys = ['categories', 'subcategories', 'sub_categories', 'children', 'child_categories', 'groups', 'sections', 'cats', 'folders'];
  for (const k of keys) {
    const list = extractWorkerCollectionList(obj[k]);
    if (list.length > 0) return list;
  }
  return [];
}

function extractWorkerInlineProducts(obj: Record<string, unknown>): unknown[] {
  const keys = ['products', 'services', 'items', 'packages', 'offers', 'cards', 'list'];
  for (const k of keys) {
    const list = extractWorkerCollectionList(obj[k]);
    if (list.length > 0) return list;
  }
  return [];
}

function normalizeWorkerCatalogItems(rawPayload: unknown, baseRoot = '') {
  let rawArr: unknown[] = [];
  if (Array.isArray(rawPayload)) {
    rawArr = rawPayload;
  } else if (rawPayload && typeof rawPayload === 'object') {
    const pObj = rawPayload as Record<string, unknown>;
    const candidateNodes = [
      pObj,
      pObj.data && typeof pObj.data === 'object' && !Array.isArray(pObj.data) ? (pObj.data as Record<string, unknown>) : null,
      pObj.result && typeof pObj.result === 'object' && !Array.isArray(pObj.result) ? (pObj.result as Record<string, unknown>) : null,
    ].filter((n): n is Record<string, unknown> => Boolean(n));
    for (const node of candidateNodes) {
      const found = extractWorkerInlineProducts(node);
      if (found.length > 0) {
        rawArr = found;
        break;
      }
    }
    if (rawArr.length === 0) {
      rawArr =
        extractWorkerCollectionList(pObj.data).length > 0
          ? extractWorkerCollectionList(pObj.data)
          : extractWorkerCollectionList(pObj.result).length > 0
            ? extractWorkerCollectionList(pObj.result)
            : extractWorkerCollectionList(pObj);
    }
  }
  return rawArr
    .map((r, idx) => {
      if (!r || typeof r !== 'object') return null;
      const item = r as Record<string, unknown>;
      const code = String(item.id ?? item.product_id ?? item.service_id ?? item.service ?? item.package_id ?? item.code ?? item.sku ?? '')
        .trim()
        .slice(0, 120);
      const nameAr = String(item.name_ar ?? item.name ?? item.title ?? '').trim();
      const nameEn = String(item.name_en ?? item.name ?? nameAr).trim();
      if (!code || !nameAr) return null;
      const statusStr = String(item.status ?? '').toLowerCase();
      const isAvail =
        item.available !== false &&
        item.in_stock !== false &&
        Number(item.is_available ?? 1) !== 0 &&
        statusStr !== 'unavailable' &&
        statusStr !== 'out_of_stock' &&
        statusStr !== 'disabled';
      const imageUrl = resolveWorkerProviderAssetUrl(
        item.image_url ?? item.image ?? item.icon ?? item.category_img ?? item.thumb ?? '',
        baseRoot
      );
      const isSmmRow = item.service !== undefined && (item.rate !== undefined || item.type !== undefined);
      const rawFieldsSource =
        Array.isArray(item.required_fields) && item.required_fields.length > 0
          ? item.required_fields
          : Array.isArray(item.params) && item.params.length > 0
            ? item.params
            : Array.isArray(item.fields) && item.fields.length > 0
              ? item.fields
              : Array.isArray(item.inputs) && item.inputs.length > 0
                ? item.inputs
                : Array.isArray(item.custom_fields) && item.custom_fields.length > 0
                  ? item.custom_fields
                  : item.params && typeof item.params === 'object'
                    ? item.params
                    : item.required_fields && typeof item.required_fields === 'object'
                      ? item.required_fields
                      : item.require_player_id === true || item.player_id === true
                        ? ['player_id']
                        : isSmmRow
                          ? [{ key: 'link', label_ar: 'الرابط / الحساب المطلوب', label_en: 'Target Link / Username', required: true }]
                          : [];
      const requiredFields = mapWorkerProviderParams(rawFieldsSource);
      const params = requiredFields.map((f) => f.key);
      const sortOrder = clampWorkerSafeSortOrder(item.sort_order ?? item.position ?? item.order ?? item.sort, idx);
      let minQty = clampWorkerSafeQty(item.min_qty ?? item.min, 1, 1);
      let maxQty = clampWorkerSafeQty(item.max_qty ?? item.max, Math.max(minQty, 100), minQty);
      let qtyValuesJson = '';
      const hasQtyValues = Object.prototype.hasOwnProperty.call(item, 'qty_values');
      const rawQv = hasQtyValues ? item.qty_values : undefined;
      if (hasQtyValues) {
        if (rawQv === null) {
          qtyValuesJson = 'null';
          minQty = 1;
          maxQty = 1;
        } else if (Array.isArray(rawQv)) {
          qtyValuesJson = JSON.stringify(rawQv);
          const nums = rawQv.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= SAFE_WORKER_MAX_INT_QTY);
          if (nums.length > 0) {
            minQty = clampWorkerSafeQty(Math.min(...nums), 1, 1);
            maxQty = clampWorkerSafeQty(Math.ceil(Math.max(...nums)), minQty, minQty);
          }
        } else if (typeof rawQv === 'object') {
          const qObj = rawQv as Record<string, unknown>;
          qtyValuesJson = JSON.stringify(qObj);
          minQty = clampWorkerSafeQty(qObj.min ?? qObj.min_qty, minQty, 1);
          maxQty = clampWorkerSafeQty(qObj.max ?? qObj.max_qty, Math.max(minQty, maxQty), minQty);
        }
      }
      const priceVal = Math.max(
        0,
        Number(item.price ?? item.base_price ?? item.price_usd ?? item.sell_price ?? item.rate ?? item.amount ?? 0) || 0
      );
      const basePriceVal = Math.max(0, Number(item.base_price ?? priceVal) || 0);
      const mainCatName = String(
        item.category_path ?? item.category_name ?? item.category ?? item.parent_name ?? item.group_name ?? ''
      ).trim();
      const subCatName = String(item.subcategory_name ?? item.sub_category_name ?? item.sub_category ?? '').trim();
      const combinedCategoryName =
        mainCatName && subCatName && !mainCatName.toLowerCase().includes(subCatName.toLowerCase())
          ? `${mainCatName} > ${subCatName}`
          : mainCatName || subCatName;
      return {
        provider_product_code: code,
        name: nameAr,
        name_ar: nameAr,
        name_en: nameEn,
        category_name: combinedCategoryName,
        price: priceVal,
        base_price: basePriceVal,
        min_qty: minQty,
        max_qty: maxQty,
        qty_values: rawQv ?? null,
        qty_values_json: qtyValuesJson,
        provider_product_type: String(item.product_type ?? item.type ?? '').trim().slice(0, 60),
        parent_external_id: String(
          item.parent_id ??
            item.category_id ??
            item.sub_category_id ??
            item.subcategory_id ??
            item.group_id ??
            item.section_id ??
            item.cat_id ??
            ''
        )
          .trim()
          .slice(0, 120),
        is_available: isAvail,
        image_url: imageUrl,
        params,
        required_fields: requiredFields,
        sort_order: sortOrder,
        description: String(item.description_ar ?? item.description ?? '').trim(),
      };
    })
    .filter((v): v is NonNullable<typeof v> => Boolean(v));
}

async function fetchWorkerProviderCatalog(
  prov: { id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string },
  opts?: { productsId?: string; baseOnly?: boolean; categoryId?: string; parentId?: string; forceRefresh?: boolean; maxInlineRetryWaitMs?: number }
) {
  if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح`);
  }

  const cacheKey = buildProviderCatalogCacheKey(prov, opts);
  if (!opts?.forceRefresh) {
    const cached = getCachedProviderCatalog<ReturnType<typeof normalizeWorkerCatalogItems>[number]>(cacheKey);
    if (cached) return cached;
  }

  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const maxPages = Math.max(1, Math.min(200, Number(cfg.max_pages || 25)));
  const seenCodes = new Set<string>();
  const allItems: ReturnType<typeof normalizeWorkerCatalogItems> = [];

  let page = 1;
  let cursor = '';
  let nextPageUrl = '';

  for (let pageLoop = 0; pageLoop < maxPages; pageLoop += 1) {
    if (nextPageUrl && !isSafeWorkerExternalApiUrl(nextPageUrl)) break;

    const reqSpec = buildCatalogFetchRequestSpec(prov, {
      productsId: opts?.productsId,
      baseOnly: opts?.baseOnly,
      categoryId: opts?.categoryId,
      parentId: opts?.parentId,
      page,
      cursor: cursor || undefined,
      nextPageUrl: nextPageUrl || undefined,
    });

    const scheduled = await sharedProviderRateLimiter.schedule<{
      pageItems: ReturnType<typeof normalizeWorkerCatalogItems>;
      nextStep: ReturnType<typeof extractPaginationNextStep>;
    }>(
      prov,
      async () => {
        const res = await fetch(reqSpec.url, {
          method: reqSpec.method,
          headers: reqSpec.headers,
          body: reqSpec.body,
          signal: AbortSignal.timeout(12000),
        });
        const rawText = await res.text().catch(() => '');
        const payload = parseRawProviderBody(rawText);
        const statusUpper =
          payload && typeof payload === 'object' && !Array.isArray(payload)
            ? String((payload as Record<string, unknown>).status || '').trim().toUpperCase()
            : '';

        if (
          res.status === 429 ||
          (statusUpper === 'ERROR' &&
            payload &&
            typeof payload === 'object' &&
            !Array.isArray(payload) &&
            (String((payload as Record<string, unknown>).code ?? '') === '429' ||
              String((payload as Record<string, unknown>).code ?? '') === '114' ||
              /too many requests|rate limit|حظر مؤقت|طلبات كثيرة/i.test(rawText)))
        ) {
          return {
            httpStatus: res.status || 429,
            retryAfterHeader: res.headers.get('retry-after'),
            parsedBody: payload,
            rawText,
          };
        }

        if (!res.ok || !payload || typeof payload === 'string' || statusUpper === 'ERROR') {
          const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
          const translated = translateWorkerProviderError(
            obj.code ?? obj.error_code ?? '',
            String(obj.message || obj.error || (typeof payload === 'string' ? payload.slice(0, 160) : '') || ''),
            prov.provider_type
          );
          throw new Error(translated || `تعذر جلب المنتجات من ${prov.name} (HTTP ${res.status})`);
        }

        const pageItems = normalizeWorkerCatalogItems(payload, reqSpec.baseRoot);
        const nextStep = extractPaginationNextStep(payload, page, pageItems.length);
        return {
          httpStatus: res.status,
          retryAfterHeader: res.headers.get('retry-after'),
          parsedBody: payload,
          rawText,
          value: { pageItems, nextStep },
        };
      },
      { maxInlineRetryWaitMs: opts?.maxInlineRetryWaitMs }
    );

    const { pageItems, nextStep } = scheduled.value;
    let addedOnPage = 0;
    for (const item of pageItems) {
      if (!seenCodes.has(item.provider_product_code)) {
        seenCodes.add(item.provider_product_code);
        allItems.push(item);
        addedOnPage += 1;
      }
    }

    if (!nextStep.hasMore || addedOnPage === 0) break;
    page = nextStep.nextPage || page + 1;
    cursor = nextStep.nextCursor || '';
    nextPageUrl = nextStep.nextUrl || '';
  }

  setCachedProviderCatalog(cacheKey, allItems, 90_000);
  return allItems;
}

interface WorkerNormalizedCategory {
  id: string;
  name: string;
  name_en: string;
  parent_id: string;
  image_url: string;
  sort_order: number;
  inline_categories?: WorkerNormalizedCategory[];
  inline_products?: ReturnType<typeof normalizeWorkerCatalogItems>;
}

function normalizeWorkerCategoryList(
  rawCategories: unknown[],
  parentCategoryId: string,
  baseRoot: string,
  depthGuard = 0
): WorkerNormalizedCategory[] {
  if (depthGuard > 12) return [];
  return rawCategories
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c, idx) => {
      const id = String(c.id ?? c.category_id ?? c.cat_id ?? c.group_id ?? '').trim();
      const name = String(c.name_ar ?? c.name ?? c.title ?? '').trim();
      const nameEn = String(c.name_en ?? c.name ?? c.title ?? c.name_ar ?? '').trim();
      const parsedSort = Number(c.sort_order ?? c.position ?? c.order ?? c.sort);
      const inlineRawCats = extractWorkerInlineCategories(c);
      const inlineRawProds = extractWorkerInlineProducts(c);
      const inlineCategories =
        inlineRawCats.length > 0 && id
          ? normalizeWorkerCategoryList(inlineRawCats, id, baseRoot, depthGuard + 1)
          : undefined;
      const inlineProducts =
        inlineRawProds.length > 0 ? normalizeWorkerCatalogItems(inlineRawProds, baseRoot) : undefined;
      return {
        id,
        name,
        name_en: nameEn || name,
        parent_id: String(c.parent_id ?? parentCategoryId ?? '0').trim(),
        image_url: resolveWorkerProviderAssetUrl(c.image_url ?? c.image ?? c.icon ?? c.category_img ?? '', baseRoot),
        sort_order: clampWorkerSafeSortOrder(parsedSort, idx),
        ...(inlineCategories && inlineCategories.length > 0 ? { inline_categories: inlineCategories } : {}),
        ...(inlineProducts && inlineProducts.length > 0 ? { inline_products: inlineProducts } : {}),
      };
    })
    .filter((c) => c.id && c.name);
}

function parseWorkerContentPayload(
  payload: unknown,
  categoryId: string | number = 0,
  baseRoot = ''
): { categories: WorkerNormalizedCategory[]; products: ReturnType<typeof normalizeWorkerCatalogItems> } {
  let rawCats: unknown[] = [];
  let rawProds: unknown[] = [];

  if (Array.isArray(payload)) {
    const arr = payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    if (arr.some((x) => workerLooksLikeCategoryEntry(x))) {
      rawCats = arr.filter((x) => workerLooksLikeCategoryEntry(x));
      rawProds = arr.filter((x) => !workerLooksLikeCategoryEntry(x) && workerHasProductPriceProperty(x));
    } else {
      rawProds = arr;
    }
  } else if (payload && typeof payload === 'object') {
    const pObj = payload as Record<string, unknown>;
    const candidateNodes = [
      pObj.data && typeof pObj.data === 'object' && !Array.isArray(pObj.data) ? (pObj.data as Record<string, unknown>) : null,
      pObj.result && typeof pObj.result === 'object' && !Array.isArray(pObj.result) ? (pObj.result as Record<string, unknown>) : null,
      pObj.content && typeof pObj.content === 'object' && !Array.isArray(pObj.content) ? (pObj.content as Record<string, unknown>) : null,
      pObj.category && typeof pObj.category === 'object' && !Array.isArray(pObj.category) ? (pObj.category as Record<string, unknown>) : null,
      pObj,
    ].filter((n): n is Record<string, unknown> => Boolean(n));

    for (const node of candidateNodes) {
      if (rawCats.length === 0) {
        const foundCats = extractWorkerInlineCategories(node);
        if (foundCats.length > 0) rawCats = foundCats;
      }
      if (rawProds.length === 0) {
        const foundProds = extractWorkerInlineProducts(node);
        if (foundProds.length > 0) rawProds = foundProds;
      }
    }

    if (rawCats.length === 0 && rawProds.length === 0) {
      const mixedArr =
        extractWorkerCollectionList(pObj.data).length > 0
          ? extractWorkerCollectionList(pObj.data)
          : extractWorkerCollectionList(pObj.result);
      if (mixedArr.length > 0) {
        const objs = mixedArr.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
        rawCats = objs.filter((x) => workerLooksLikeCategoryEntry(x));
        rawProds = objs.filter((x) => !workerLooksLikeCategoryEntry(x) && workerHasProductPriceProperty(x));
      }
    }
  }

  const parentCatStr = String(categoryId ?? '0').trim() || '0';
  const categories = normalizeWorkerCategoryList(rawCats, parentCatStr, baseRoot);
  const products = normalizeWorkerCatalogItems(rawProds, baseRoot);
  return { categories, products };
}

async function fetchWorkerProviderContent(
  prov: { id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string },
  categoryId: string | number = 0,
  opts?: { maxInlineRetryWaitMs?: number }
): Promise<{ categories: WorkerNormalizedCategory[]; products: ReturnType<typeof normalizeWorkerCatalogItems> }> {
  if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح`);
  }

  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const protocolMode = resolveCatalogProtocolMode(prov);
  const catStr = String(categoryId ?? '0').trim() || '0';

  if (protocolMode !== 'client_api' && !cfg.categories_url) {
    const catalog = await fetchWorkerProviderCatalog(prov, { maxInlineRetryWaitMs: opts?.maxInlineRetryWaitMs });
    if (catStr === '0') {
      const catMap = new Map<string, WorkerNormalizedCategory>();
      let idx = 0;
      for (const item of catalog) {
        const cname = String(item.category_name || '').trim();
        if (!cname || catMap.has(cname)) continue;
        catMap.set(cname, {
          id: `cat:${cname}`,
          name: cname,
          name_en: cname,
          parent_id: '0',
          image_url: item.image_url || '',
          sort_order: idx,
        });
        idx += 1;
      }
      if (catMap.size > 0) {
        return { categories: Array.from(catMap.values()), products: [] };
      }
      return { categories: [], products: catalog };
    }
    const targetName = catStr.startsWith('cat:') ? catStr.slice(4) : catStr;
    const filtered = catalog.filter(
      (item) => String(item.category_name || '').trim() === targetName || String(item.parent_external_id || '') === catStr
    );
    return { categories: [], products: filtered };
  }

  const reqSpec = buildContentTreeRequestSpec(prov, catStr);
  const scheduled = await sharedProviderRateLimiter.schedule<{
    ok: boolean;
    httpStatus: number;
    parsed: { categories: WorkerNormalizedCategory[]; products: ReturnType<typeof normalizeWorkerCatalogItems> } | null;
    errorObj: Record<string, unknown>;
  }>(
    prov,
    async () => {
      const res = await fetch(reqSpec.url, {
        method: reqSpec.method,
        headers: reqSpec.headers,
        body: reqSpec.body,
        signal: AbortSignal.timeout(12000),
      });
      const rawText = await res.text().catch(() => '');
      const payload = parseRawProviderBody(rawText);
      const statusUpper =
        payload && !Array.isArray(payload) && typeof payload === 'object'
          ? String((payload as Record<string, unknown>).status || '').trim().toUpperCase()
          : '';

      if (
        res.status === 429 ||
        (statusUpper === 'ERROR' &&
          payload &&
          typeof payload === 'object' &&
          !Array.isArray(payload) &&
          (String((payload as Record<string, unknown>).code ?? '') === '429' ||
            String((payload as Record<string, unknown>).code ?? '') === '114' ||
            /too many requests|rate limit|حظر مؤقت|طلبات كثيرة/i.test(rawText)))
      ) {
        return {
          httpStatus: res.status || 429,
          retryAfterHeader: res.headers.get('retry-after'),
          parsedBody: payload,
          rawText,
        };
      }

      if (!res.ok || !payload || typeof payload === 'string' || statusUpper === 'ERROR') {
        const errorObj = payload && !Array.isArray(payload) && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
        return {
          httpStatus: res.status,
          retryAfterHeader: res.headers.get('retry-after'),
          parsedBody: payload,
          rawText,
          value: { ok: false, httpStatus: res.status, parsed: null, errorObj },
        };
      }

      const parsed = parseWorkerContentPayload(payload, catStr, reqSpec.baseRoot);
      return {
        httpStatus: res.status,
        retryAfterHeader: res.headers.get('retry-after'),
        parsedBody: payload,
        rawText,
        value: { ok: true, httpStatus: res.status, parsed, errorObj: {} },
      };
    },
    { maxInlineRetryWaitMs: opts?.maxInlineRetryWaitMs }
  );

  const tryFilteredCatalogFallback = async () => {
    if (!catStr || catStr === '0') return null;
    try {
      let filteredProds: ReturnType<typeof normalizeWorkerCatalogItems> | null = null;
      try {
        filteredProds = await fetchWorkerProviderCatalog(prov, { categoryId: catStr });
      } catch (err) {
        if (isProviderRateLimitError(err)) throw err;
      }
      if (!filteredProds || filteredProds.length === 0) {
        try {
          filteredProds = await fetchWorkerProviderCatalog(prov, { parentId: catStr });
        } catch (err) {
          if (isProviderRateLimitError(err)) throw err;
        }
      }
      if (!filteredProds) return null;
      const matchingProds = filteredProds.filter((p) => String(p.parent_external_id || '').trim() === catStr);
      if (matchingProds.length > 0) {
        return { categories: [] as WorkerNormalizedCategory[], products: matchingProds };
      }
      const distinctParents = new Set(
        filteredProds.map((p) => String(p.parent_external_id || '').trim()).filter(Boolean)
      );
      if (filteredProds.length > 0 && distinctParents.size === 0) {
        return { categories: [] as WorkerNormalizedCategory[], products: filteredProds };
      }
      if (filteredProds.length === 0) {
        return { categories: [] as WorkerNormalizedCategory[], products: [] as ReturnType<typeof normalizeWorkerCatalogItems> };
      }
    } catch (err) {
      if (isProviderRateLimitError(err)) throw err;
    }
    return null;
  };

  const outcome = scheduled.value;
  if (!outcome.ok || !outcome.parsed) {
    if (catStr !== '0' && outcome.httpStatus !== 401 && outcome.httpStatus !== 403) {
      const probe = await tryFilteredCatalogFallback();
      if (probe) return probe;
    }
    const translated = translateWorkerProviderError(
      outcome.errorObj.code ?? outcome.errorObj.error_code ?? '',
      String(outcome.errorObj.message || outcome.errorObj.error || ''),
      prov.provider_type
    );
    throw new Error(translated || `تعذر جلب تصنيفات ومحتوى ${prov.name} (HTTP ${outcome.httpStatus})`);
  }

  if (outcome.parsed.categories.length === 0 && outcome.parsed.products.length === 0 && catStr !== '0') {
    const probe = await tryFilteredCatalogFallback();
    if (probe && probe.products.length > 0) {
      return probe;
    }
  }
  return outcome.parsed;
}

async function fetchAndAutoConfigureWorkerProviderProfile(
  prov: {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  },
  opts: { forceAutoDetect?: boolean } = {}
) {
  if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح`);
  }
  if (!hasWorkerProviderAuthCredentials(prov)) {
    throw new Error(`يرجى إدخال مفتاح الـ API للمزود (${prov.name}) وحفظه أولاً`);
  }
  return autoDetectAndFetchProviderProfile(prov, {
    forceAutoDetect: opts.forceAutoDetect,
    isSafeUrl: isSafeWorkerExternalApiUrl,
    translateError: translateWorkerProviderError,
  });
}

async function fetchWorkerProviderProfile(prov: {
  id: number;
  name: string;
  api_url: string;
  api_token: string;
  provider_type?: string;
  auth_type?: string;
  auth_config_json?: string;
}) {
  const result = await fetchAndAutoConfigureWorkerProviderProfile(prov);
  return result.profile;
}

async function getWorkerOrderMessageDefaults(env: Env): Promise<{
  default_accept_reply: string;
  default_reject_reply: string;
}> {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'order_messages_json'")
      .first<{ value: string }>();
    if (row?.value) {
      const parsed = JSON.parse(row.value) as Record<string, unknown>;
      return {
        default_accept_reply: String(
          parsed.default_accept_reply || DEFAULT_ORDER_MESSAGES.default_accept_reply
        ).trim(),
        default_reject_reply: String(
          parsed.default_reject_reply || DEFAULT_ORDER_MESSAGES.default_reject_reply
        ).trim(),
      };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_ORDER_MESSAGES };
}

function normalizeWorkerOrderTargetKey(inputs: Record<string, unknown> | null | undefined): string {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return '';
  const pairs: string[] = [];
  const keys = Object.keys(inputs).sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    const k = key.trim().toLowerCase();
    const v = String(inputs[key] ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
    if (k && v) {
      pairs.push(`${k}=${v}`);
    }
  }
  return pairs.join('&');
}

async function findWorkerActiveOrderCooldown(
  env: Env,
  userId: number,
  productId: number,
  inputs: Record<string, unknown>,
  cooldownSeconds = 40
): Promise<{ active: boolean; retryAfterSeconds: number; expiresInMs: number }> {
  const targetKey = normalizeWorkerOrderTargetKey(inputs);
  if (!userId || !productId || !targetKey) {
    return { active: false, retryAfterSeconds: 0, expiresInMs: 0 };
  }
  const windowSec = Math.max(1, Number(cooldownSeconds) || 40);
  const res = await env.DB.prepare(
    `SELECT id, customer_inputs_json, created_at
     FROM orders
     WHERE user_id = ?
       AND product_id = ?
       AND status != 'rejected'
       AND created_at >= datetime('now', ?)
     ORDER BY id DESC
     LIMIT 25`
  )
    .bind(userId, productId, `-${windowSec + 5} seconds`)
    .all<{ id: number; customer_inputs_json: string; created_at: string }>();

  const nowMs = Date.now();
  for (const row of res.results) {
    let parsed: Record<string, unknown> = {};
    try {
      const p = JSON.parse(row.customer_inputs_json || '{}');
      if (p && typeof p === 'object' && !Array.isArray(p)) parsed = p as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    if (normalizeWorkerOrderTargetKey(parsed) !== targetKey) continue;
    const createdMs = Date.parse(`${String(row.created_at || '').replace(' ', 'T')}Z`);
    if (!Number.isFinite(createdMs)) continue;
    const elapsedSec = Math.max(0, (nowMs - createdMs) / 1000);
    if (elapsedSec < windowSec) {
      const remainingExactSec = Math.max(0.1, windowSec - elapsedSec);
      return {
        active: true,
        retryAfterSeconds: Math.max(1, Math.min(windowSec, Math.ceil(remainingExactSec))),
        expiresInMs: Math.max(1000, Math.ceil(remainingExactSec * 1000)),
      };
    }
  }
  return { active: false, retryAfterSeconds: 0, expiresInMs: 0 };
}

async function refundWorkerOrderAtomically(
  env: Env,
  orderId: number,
  providerStatus: string,
  normalizedStatus: string,
  extOrderId: string,
  extractedReply: string,
  rawResponse: string,
  rejectNote: string,
  elapsedSec?: number,
  providerErrorCode = '',
  providerLastError = '',
  completedAtSql?: string
): Promise<void> {
  const curOrd = await env.DB.prepare(
    'SELECT id, user_id, order_code, status, total_price_usd, created_at FROM orders WHERE id = ?'
  )
    .bind(orderId)
    .first<{
      id: number;
      user_id: number;
      order_code: string;
      status: string;
      total_price_usd: number;
      created_at?: string;
    }>();

  if (!curOrd || curOrd.status === 'rejected' || curOrd.status === 'completed') return;

  const finalCompletedAtSql =
    completedAtSql && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(completedAtSql)
      ? completedAtSql
      : formatUtcSqliteTimestamp(Date.now());
  const computedElapsed = (() => {
    if (typeof elapsedSec === 'number') return elapsedSec;
    const cMs = Date.parse(`${String(curOrd.created_at || '').replace(' ', 'T')}Z`);
    const eMs = Date.parse(`${finalCompletedAtSql.replace(' ', 'T')}Z`);
    if (Number.isFinite(cMs) && Number.isFinite(eMs)) {
      return Math.max(1, Math.round((eMs - cMs) / 1000));
    }
    return null;
  })();

  const upd = await env.DB.prepare(
    `UPDATE orders
     SET status = 'rejected',
         provider_status = ?,
         provider_normalized_status = ?,
         provider_error_code = CASE WHEN ? != '' THEN ? ELSE provider_error_code END,
         provider_last_error = ?,
         replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
         provider_extracted_reply = CASE WHEN ? != '' THEN ? ELSE provider_extracted_reply END,
         provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
         api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
         response_time_sec = COALESCE(?, response_time_sec),
         admin_note = ?,
         provider_last_checked_at = datetime('now'),
         completed_at = COALESCE(completed_at, ?)
     WHERE id = ? AND status IN ('pending', 'processing')`
  )
    .bind(
      providerStatus,
      normalizedStatus || 'failed',
      providerErrorCode,
      providerErrorCode,
      providerLastError.slice(0, 500),
      extractedReply.slice(0, 16000),
      extractedReply.slice(0, 16000),
      extractedReply.slice(0, 16000),
      extractedReply.slice(0, 16000),
      rawResponse.slice(0, 60000),
      rawResponse.slice(0, 60000),
      extOrderId,
      extOrderId,
      computedElapsed,
      rejectNote.slice(0, 16000),
      finalCompletedAtSql,
      curOrd.id
    )
    .run();

  if (!upd.success || Number(upd.meta?.changes ?? 1) === 0) return;

  const existingRefund = await env.DB.prepare(
    "SELECT id FROM wallet_transactions WHERE user_id = ? AND type = 'refund' AND reference_code = ? LIMIT 1"
  )
    .bind(curOrd.user_id, curOrd.order_code)
    .first<{ id: number }>();

  const refundAmt = Number(curOrd.total_price_usd || 0);
  if (!existingRefund && refundAmt > 0) {
    const uRow = await env.DB.prepare('SELECT debit_balance_usd FROM users WHERE id = ?')
      .bind(curOrd.user_id)
      .first<{ debit_balance_usd: number }>();
    const currentDebit = Math.max(0, Number(uRow?.debit_balance_usd || 0));
    const applyDebit = Math.min(currentDebit, refundAmt);
    const applyWallet = Number((refundAmt - applyDebit).toFixed(4));
    await env.DB.prepare(
      'UPDATE users SET debit_balance_usd = ROUND(debit_balance_usd - ?, 4), balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?'
    )
      .bind(applyDebit, applyWallet, curOrd.user_id)
      .run();
    await env.DB.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
       VALUES (?, 'refund', ?, 'provider_refund', ?, 'approved', ?)`
    )
      .bind(curOrd.user_id, refundAmt, curOrd.order_code, rejectNote.slice(0, 300))
      .run();
  }
  void notifyWorkerCustomerOrderTelegram(env, curOrd.id).catch(() => null);
}

async function dispatchWorkerOrderToExternalProvider(env: Env, orderId: number): Promise<void> {
  const ord = await env.DB.prepare(
    `SELECT o.*, p.provider_id as prod_provider_id, p.provider_product_code
     FROM orders o JOIN products p ON p.id = o.product_id WHERE o.id = ?`
  )
    .bind(orderId)
    .first<{
      id: number;
      order_code: string;
      order_uuid: string;
      product_name_en: string;
      quantity: number;
      created_at?: string;
      customer_inputs_json: string;
      provider_id: number | null;
      prod_provider_id: number | null;
      provider_product_code: string;
    }>();
  if (!ord) return;
  const provId = ord.provider_id || ord.prod_provider_id;
  if (!provId) return;

  const prov = await env.DB.prepare(
    'SELECT id, name, api_url, api_token, provider_type, auth_type, auth_config_json FROM providers WHERE id = ? AND is_active = 1'
  )
    .bind(provId)
    .first<{
      id: number;
      name: string;
      api_url: string;
      api_token: string;
      provider_type?: string;
      auth_type?: string;
      auth_config_json?: string;
    }>();
  if (!prov || isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) return;

  const effectiveUuid = String(ord.order_uuid || '').trim() || crypto.randomUUID();
  if (!ord.order_uuid) {
    await env.DB.prepare('UPDATE orders SET order_uuid = ? WHERE id = ?').bind(effectiveUuid, ord.id).run();
  }

  const startedAt = Date.now();
  try {
    let inputs: Record<string, unknown> = {};
    try {
      inputs = JSON.parse(ord.customer_inputs_json || '{}');
    } catch {
      inputs = {};
    }

    const reqSpec = buildCreateOrderRequestSpec(prov, {
      orderCode: ord.order_code,
      orderUuid: effectiveUuid,
      productCode: ord.provider_product_code || '',
      productNameEn: ord.product_name_en || '',
      quantity: ord.quantity,
      inputs,
    });

    const res = await fetch(reqSpec.url, {
      method: reqSpec.method,
      headers: reqSpec.headers,
      ...(reqSpec.body !== undefined ? { body: reqSpec.body } : {}),
    });

    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const rawText = await res.text().catch(() => '');
    const parsed = parseRawProviderBody(rawText);
    const serializedRaw = redactProviderApiToken(
      serializeRawProviderResponse(rawText, parsed),
      prov.api_token
    );
    const rawObj =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, any>)
        : {};
    const inner = rawObj.data && typeof rawObj.data === 'object' && !Array.isArray(rawObj.data) ? rawObj.data : rawObj;
    const realExtOrderId = extractExternalOrderIdFromResponse(parsed);
    const extOrderId = realExtOrderId || `PRV-${ord.order_code}`;
    const rawStatusStr = extractRawStatusValue(inner) || extractRawStatusValue(rawObj);
    const statusNorm = normalizeProviderStatus(rawStatusStr);
    const topUpper = String(rawObj.status || '').trim().toUpperCase();
    const errCode = String(
      rawObj.code ?? inner.code ?? rawObj.error_code ?? (!res.ok && res.status >= 400 ? res.status : '')
    )
      .trim()
      .slice(0, 32);

    const isRejectedByProvider =
      topUpper === 'ERROR' ||
      rawObj.ok === false ||
      rawObj.success === false ||
      Boolean(rawObj.error && !realExtOrderId) ||
      statusNorm.canonical === 'cancelled' ||
      statusNorm.canonical === 'refunded' ||
      statusNorm.canonical === 'failed' ||
      (!res.ok && res.status >= 400 && res.status < 500);

    const canonicalForExtraction: CanonicalOrderStatus | '' = isRejectedByProvider
      ? statusNorm.canonical === 'refunded' || statusNorm.canonical === 'failed'
        ? statusNorm.canonical
        : 'cancelled'
      : statusNorm.canonical;

    const extractedReply = redactProviderApiToken(
      extractFullProviderReply(
        Object.keys(inner).length > 0 ? inner : rawObj,
        parsed,
        rawText,
        canonicalForExtraction
      ).slice(0, 16000),
      prov.api_token
    );

    const msgDefaults = await getWorkerOrderMessageDefaults(env);

    if (isRejectedByProvider) {
      const translatedErr = translateWorkerProviderError(errCode, '', prov.provider_type);
      const rawProvReason =
        extractedReply ||
        String(rawObj.message || rawObj.error || rawObj.reason || '').trim() ||
        translatedErr ||
        `رفض/فشل تنفيذ الطلب لدى المزود (${prov.name}: HTTP ${res.status})`;
      const fullReason =
        errCode && translatedErr && !rawProvReason.includes(translatedErr)
          ? `${rawProvReason}\n${translatedErr}`
          : rawProvReason;
      const rejectNote = buildOrderFinalNoteWithSiteDefault(
        fullReason,
        msgDefaults.default_reject_reply,
        fullReason
      );
      const eventTiming = resolveProviderFinalEventTimestamp({
        entry: Object.keys(inner).length > 0 ? inner : rawObj,
        fullPayload: parsed,
        createdAt: ord.created_at || startedAt,
        canonicalStatus: canonicalForExtraction || 'failed',
      });
      await refundWorkerOrderAtomically(
        env,
        ord.id,
        statusNorm.legacy === 'fail' ? 'fail' : 'reject',
        canonicalForExtraction || 'failed',
        extOrderId,
        extractedReply || fullReason,
        serializedRaw,
        rejectNote,
        Math.max(elapsedSec, eventTiming.elapsedSec),
        errCode,
        '',
        eventTiming.completedAtSql
      );
      const issueKind = classifyWorkerProviderErrorIssueKind(errCode, fullReason);
      if (['balance', 'auth', 'rate_limit', 'maintenance'].includes(issueKind)) {
        void notifyWorkerProviderIssueAlert(env, {
          providerId: prov.id,
          providerName: prov.name,
          issueKind,
          reason: fullReason,
          errorCode: errCode,
          orderCode: ord.order_code,
          orderId: ord.id,
        }).catch(() => null);
      }
      return;
    }

    const ptypeCanonical = normalizeWorkerProviderType(prov.provider_type);
    const isCompletedOnAccept =
      statusNorm.legacy === 'accept' &&
      (ptypeCanonical === 'ahminix' ||
        ptypeCanonical === 'technorex' ||
        (ptypeCanonical === 'meqdad' && Boolean(extractedReply)));
    const nextStatus = statusNorm.canonical === 'completed' || isCompletedOnAccept ? 'completed' : 'processing';
    const provStatusVal = statusNorm.legacy || (nextStatus === 'completed' ? 'done' : 'accept');
    const normalizedStatusVal =
      statusNorm.canonical || (nextStatus === 'completed' ? 'completed' : 'processing');
    const note =
      nextStatus === 'completed'
        ? buildOrderFinalNoteWithSiteDefault(
            extractedReply,
            msgDefaults.default_accept_reply,
            `تم التنفيذ بنجاح عبر المزود (${prov.name}) ✅`
          )
        : extractedReply || (res.ok ? `تم الإرسال إلى المزود (${prov.name})` : `استجابة المزود (${res.status})`);
    const errOnHttp = !res.ok ? `HTTP ${res.status} أثناء الإرسال للمزود` : '';
    const completedTiming =
      nextStatus === 'completed'
        ? resolveProviderFinalEventTimestamp({
            entry: Object.keys(inner).length > 0 ? inner : rawObj,
            fullPayload: parsed,
            createdAt: ord.created_at || startedAt,
            canonicalStatus: 'completed',
          })
        : null;

    await env.DB.prepare(
      `UPDATE orders
       SET status = ?,
           provider_status = ?,
           provider_normalized_status = ?,
           provider_error_code = CASE WHEN ? != '' THEN ? ELSE provider_error_code END,
           provider_last_error = ?,
           api_order_id = ?,
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           provider_extracted_reply = CASE WHEN ? != '' THEN ? ELSE provider_extracted_reply END,
           redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
           provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
           response_time_sec = ?,
           admin_note = ?,
           provider_last_checked_at = datetime('now'),
           completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE completed_at END
       WHERE id = ?`
    )
      .bind(
        nextStatus,
        provStatusVal,
        normalizedStatusVal,
        errCode,
        errCode,
        errOnHttp,
        extOrderId,
        extractedReply,
        extractedReply,
        extractedReply,
        extractedReply,
        extractedReply,
        extractedReply,
        serializedRaw,
        serializedRaw,
        completedTiming ? Math.max(elapsedSec, completedTiming.elapsedSec) : elapsedSec,
        note.slice(0, 16000),
        nextStatus,
        completedTiming ? completedTiming.completedAtSql : formatUtcSqliteTimestamp(Date.now()),
        ord.id
      )
      .run();
    if (nextStatus === 'completed') {
      void notifyWorkerCustomerOrderTelegram(env, ord.id).catch(() => null);
    }
  } catch (err) {
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const errText = ((err as Error)?.message || 'تعذر الاتصال بالمزود').slice(0, 500);
    await env.DB.prepare(
      `UPDATE orders
       SET status = 'processing',
           provider_status = CASE WHEN provider_status = '' THEN 'wait' ELSE provider_status END,
           provider_normalized_status = CASE WHEN provider_normalized_status = '' THEN 'pending' ELSE provider_normalized_status END,
           provider_last_error = ?,
           response_time_sec = ?,
           admin_note = CASE WHEN admin_note = '' THEN ? ELSE admin_note END,
           provider_last_checked_at = datetime('now')
       WHERE id = ? AND status = 'pending'`
    )
      .bind(errText, elapsedSec, `تمت محاولة الإرسال التلقائي إلى المزود (${prov.name})`, ord.id)
      .run();
    void notifyWorkerProviderIssueAlert(env, {
      providerId: prov.id,
      providerName: prov.name,
      issueKind: isProviderRateLimitError(err) ? 'rate_limit' : 'outage',
      reason: errText,
      orderCode: ord.order_code,
      orderId: ord.id,
    }).catch(() => null);
  }
}

interface WorkerOrderSyncOutcome {
  ok: boolean;
  changed: boolean;
  status: string;
  normalizedStatus: string;
  error?: string;
}

async function applyWorkerExternalProviderOrderPayload(
  env: Env,
  orderId: number,
  prov: { id: number; name: string; provider_type?: string; api_token?: string },
  parsedPayload: unknown,
  rawText: string,
  elapsedOverride?: number
): Promise<WorkerOrderSyncOutcome> {
  const ord = await env.DB.prepare(
    'SELECT id, order_code, order_uuid, api_order_id, status, created_at, response_time_sec FROM orders WHERE id = ?'
  )
    .bind(orderId)
    .first<{
      id: number;
      order_code: string;
      order_uuid: string;
      api_order_id: string;
      status: string;
      created_at: string;
      response_time_sec: number;
    }>();
  if (!ord) return { ok: false, changed: false, status: '', normalizedStatus: '', error: 'الطلب غير موجود' };

  const serializedRaw = redactProviderApiToken(
    serializeRawProviderResponse(rawText, parsedPayload),
    prov.api_token
  );
  const entry = extractOrderEntryFromStatusResponse(parsedPayload, {
    apiOrderId: ord.api_order_id,
    orderUuid: ord.order_uuid,
  });

  if (!entry) {
    await env.DB.prepare(
      `UPDATE orders
       SET provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
           provider_last_checked_at = datetime('now')
       WHERE id = ?`
    )
      .bind(serializedRaw, serializedRaw, ord.id)
      .run();
    return { ok: true, changed: false, status: ord.status, normalizedStatus: '' };
  }

  const rawStatus = extractRawStatusValue(entry);
  const statusNorm = normalizeProviderStatus(rawStatus);
  if (!statusNorm.canonical) {
    const parseErr = rawStatus ? `حالة غير معروفة من المزود: ${rawStatus}` : 'استجابة المزود لم تتضمن حقل الحالة';
    await env.DB.prepare(
      `UPDATE orders
       SET provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
           provider_last_error = ?,
           provider_last_checked_at = datetime('now')
       WHERE id = ?`
    )
      .bind(serializedRaw, serializedRaw, parseErr.slice(0, 500), ord.id)
      .run();
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: parseErr };
  }

  if (ord.status !== 'pending' && ord.status !== 'processing') {
    return { ok: true, changed: false, status: ord.status, normalizedStatus: statusNorm.canonical };
  }

  const extractedReply = redactProviderApiToken(
    extractFullProviderReply(
      entry,
      parsedPayload,
      rawText,
      statusNorm.canonical
    ).slice(0, 16000),
    prov.api_token
  );
  const extOrderId =
    extractExternalOrderIdFromResponse(entry) ||
    String(entry.order_id ?? entry.id ?? entry.order ?? ord.api_order_id ?? '').trim().slice(0, 120);
  const errCode = String(
    entry.error_code ??
      (statusNorm.canonical === 'cancelled' || statusNorm.canonical === 'refunded' || statusNorm.canonical === 'failed'
        ? entry.code ?? ''
        : '')
  )
    .trim()
    .slice(0, 32);

  const msgDefaults = await getWorkerOrderMessageDefaults(env);

  if (
    statusNorm.canonical === 'cancelled' ||
    statusNorm.canonical === 'refunded' ||
    statusNorm.canonical === 'failed'
  ) {
    const translatedErr = translateWorkerProviderError(errCode, '', prov.provider_type);
    const rawProvReason =
      extractedReply ||
      String(entry.message || entry.reason || entry.note || '').trim() ||
      translatedErr ||
      `تعذر/رُفض تنفيذ الطلب لدى المزود (${prov.name}: ${rawStatus || statusNorm.canonical}) وتم استرجاع الرصيد تلقائياً`;
    const combinedProvReason =
      errCode && translatedErr && !rawProvReason.includes(translatedErr)
        ? `${rawProvReason}\n${translatedErr}`
        : rawProvReason;
    const rejectNote = buildOrderFinalNoteWithSiteDefault(
      combinedProvReason,
      msgDefaults.default_reject_reply,
      combinedProvReason
    );
    const rejectTiming = resolveProviderFinalEventTimestamp({
      entry,
      fullPayload: parsedPayload,
      createdAt: ord.created_at,
      canonicalStatus: statusNorm.canonical,
    });
    await refundWorkerOrderAtomically(
      env,
      ord.id,
      statusNorm.legacy || 'reject',
      statusNorm.canonical,
      extOrderId,
      extractedReply || combinedProvReason,
      serializedRaw,
      rejectNote,
      typeof elapsedOverride === 'number' ? elapsedOverride : rejectTiming.elapsedSec,
      errCode,
      '',
      rejectTiming.completedAtSql
    );
    return { ok: true, changed: true, status: 'rejected', normalizedStatus: statusNorm.canonical };
  }

  const ptypeCanonical = normalizeWorkerProviderType(prov.provider_type);
  const isCompletedOnAccept =
    statusNorm.legacy === 'accept' &&
    (ptypeCanonical === 'ahminix' ||
      ptypeCanonical === 'technorex' ||
      (ptypeCanonical === 'meqdad' && Boolean(extractedReply)));
  if (statusNorm.canonical === 'completed' || isCompletedOnAccept) {
    const completedTiming = resolveProviderFinalEventTimestamp({
      entry,
      fullPayload: parsedPayload,
      createdAt: ord.created_at,
      canonicalStatus: 'completed',
    });
    const elapsedSec =
      typeof elapsedOverride === 'number'
        ? elapsedOverride
        : completedTiming.elapsedSec;
    const doneNote = buildOrderFinalNoteWithSiteDefault(
      extractedReply,
      msgDefaults.default_accept_reply,
      `تم التنفيذ بنجاح عبر المزود (${prov.name}) ✅`
    );

    await env.DB.prepare(
      `UPDATE orders
       SET status = 'completed',
           provider_status = ?,
           provider_normalized_status = 'completed',
           provider_last_error = '',
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           provider_extracted_reply = CASE WHEN ? != '' THEN ? ELSE provider_extracted_reply END,
           redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
           provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
           api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
           admin_note = CASE WHEN ? != '' THEN ? ELSE admin_note END,
           response_time_sec = ?,
           provider_last_checked_at = datetime('now'),
           completed_at = COALESCE(completed_at, ?)
       WHERE id = ? AND status IN ('pending', 'processing')`
    )
      .bind(
        statusNorm.legacy || 'done',
        extractedReply,
        extractedReply,
        extractedReply,
        extractedReply,
        extractedReply,
        extractedReply,
        serializedRaw,
        serializedRaw,
        extOrderId,
        extOrderId,
        doneNote.slice(0, 16000),
        doneNote.slice(0, 16000),
        elapsedSec,
        completedTiming.completedAtSql,
        ord.id
      )
      .run();
    void notifyWorkerCustomerOrderTelegram(env, ord.id).catch(() => null);
    return { ok: true, changed: true, status: 'completed', normalizedStatus: 'completed' };
  }

  await env.DB.prepare(
    `UPDATE orders
     SET status = 'processing',
         provider_status = ?,
         provider_normalized_status = ?,
         provider_last_error = '',
         replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
         provider_extracted_reply = CASE WHEN ? != '' THEN ? ELSE provider_extracted_reply END,
         redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
         provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
         api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
         provider_last_checked_at = datetime('now')
     WHERE id = ? AND status IN ('pending', 'processing')`
  )
    .bind(
      statusNorm.legacy || 'wait',
      statusNorm.canonical,
      extractedReply,
      extractedReply,
      extractedReply,
      extractedReply,
      extractedReply,
      extractedReply,
      serializedRaw,
      serializedRaw,
      extOrderId,
      extOrderId,
      ord.id
    )
    .run();
  return { ok: true, changed: false, status: 'processing', normalizedStatus: statusNorm.canonical };
}

async function syncWorkerProviderOrderStatusDetailed(
  env: Env,
  orderId: number,
  force = false
): Promise<WorkerOrderSyncOutcome> {
  const ord = await env.DB.prepare(
    `SELECT o.*, p.provider_id as prod_provider_id, p.provider_product_code
     FROM orders o JOIN products p ON p.id = o.product_id WHERE o.id = ?`
  )
    .bind(orderId)
    .first<{
      id: number;
      order_uuid: string;
      api_order_id: string;
      status: string;
      provider_id: number | null;
      prod_provider_id: number | null;
      provider_product_code: string;
      provider_last_checked_at: string;
    }>();
  if (!ord) return { ok: false, changed: false, status: '', normalizedStatus: '', error: 'الطلب غير موجود' };
  if (ord.status !== 'pending' && ord.status !== 'processing') {
    return { ok: true, changed: false, status: ord.status, normalizedStatus: ord.status };
  }
  const provId = ord.provider_id || ord.prod_provider_id;
  if (!provId) return { ok: false, changed: false, status: ord.status, normalizedStatus: '' };

  if (!force && ord.provider_last_checked_at) {
    const lastMs = Date.parse(`${ord.provider_last_checked_at.replace(' ', 'T')}Z`);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < 4000) {
      return { ok: true, changed: false, status: ord.status, normalizedStatus: '' };
    }
  }

  const prov = await env.DB.prepare(
    'SELECT id, name, api_url, api_token, provider_type, auth_type, auth_config_json FROM providers WHERE id = ? AND is_active = 1'
  )
    .bind(provId)
    .first<{
      id: number;
      name: string;
      api_url: string;
      api_token: string;
      provider_type?: string;
      auth_type?: string;
      auth_config_json?: string;
    }>();
  if (!prov || isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: 'المزوّد غير مفعّل أو رابطه غير صالح' };
  }
  if (!hasWorkerProviderAuthCredentials(prov)) {
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: 'بيانات مصادقة المزود غير مكتملة' };
  }

  const specs = buildStatusCheckRequestSpecs(prov, {
    apiOrderId: ord.api_order_id,
    orderUuid: ord.order_uuid,
  });
  if (specs.length === 0) {
    await env.DB.prepare("UPDATE orders SET provider_last_checked_at = datetime('now') WHERE id = ?").bind(ord.id).run();
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: 'لا يوجد معرف طلب خارجي للاستعلام' };
  }

  let lastErr = '';
  for (const spec of specs) {
    try {
      const r = await fetch(spec.url, {
        method: spec.method,
        headers: spec.headers,
        ...(spec.body !== undefined ? { body: spec.body } : {}),
      });
      const rawText = await r.text().catch(() => '');
      const parsed = parseRawProviderBody(rawText);
      if (!r.ok || !parsed) {
        lastErr = `فشل استعلام الحالة من ${prov.name} (HTTP ${r.status})`;
        continue;
      }
      const entry = extractOrderEntryFromStatusResponse(parsed, {
        apiOrderId: ord.api_order_id,
        orderUuid: ord.order_uuid,
      });
      if (!entry) {
        lastErr = `لم يتم العثور على الطلب في استجابة ${prov.name}`;
        continue;
      }
      const outcome = await applyWorkerExternalProviderOrderPayload(env, ord.id, prov, parsed, rawText);
      if (outcome.ok || outcome.changed) return outcome;
      if (outcome.error) lastErr = outcome.error;
    } catch (err) {
      lastErr = (err as Error)?.message || `خطأ اتصال بمزوّد ${prov.name}`;
    }
  }

  await env.DB.prepare(
    `UPDATE orders SET provider_last_error = ?, provider_last_checked_at = datetime('now') WHERE id = ?`
  )
    .bind(lastErr.slice(0, 500), ord.id)
    .run();
  if (lastErr) {
    const issueKind = classifyWorkerProviderErrorIssueKind('', lastErr);
    void notifyWorkerProviderIssueAlert(env, {
      providerId: prov.id,
      providerName: prov.name,
      issueKind,
      reason: lastErr,
      orderId: ord.id,
    }).catch(() => null);
  }
  return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: lastErr || undefined };
}

async function syncWorkerProviderOrderStatus(env: Env, orderId: number, force = false): Promise<boolean> {
  const res = await syncWorkerProviderOrderStatusDetailed(env, orderId, force);
  return res.changed;
}

async function syncWorkerOpenProviderOrdersDetailed(
  env: Env,
  options?: { userId?: number; limit?: number }
): Promise<{ synced: number; completed: number; rejected: number; errors: string[] }> {
  const limit = Math.max(1, Math.min(20, Number(options?.limit || 10)));
  const res = options?.userId
    ? await env.DB.prepare(
        `SELECT id FROM orders
         WHERE user_id = ? AND status IN ('pending', 'processing') AND provider_id IS NOT NULL
           AND (provider_last_checked_at = '' OR provider_last_checked_at <= datetime('now', '-5 seconds'))
         ORDER BY id DESC LIMIT ?`
      )
        .bind(options.userId, limit)
        .all<{ id: number }>()
    : await env.DB.prepare(
        `SELECT id FROM orders
         WHERE status IN ('pending', 'processing') AND provider_id IS NOT NULL
           AND (provider_last_checked_at = '' OR provider_last_checked_at <= datetime('now', '-5 seconds'))
         ORDER BY id DESC LIMIT ?`
      )
        .bind(limit)
        .all<{ id: number }>();

  if (!res.results.length) return { synced: 0, completed: 0, rejected: 0, errors: [] };
  const results = await Promise.allSettled(
    res.results.map((r) => syncWorkerProviderOrderStatusDetailed(env, r.id, false))
  );
  let synced = 0;
  let completed = 0;
  let rejected = 0;
  const errors: string[] = [];
  for (let i = 0; i < results.length; i += 1) {
    const item = results[i];
    if (item.status === 'fulfilled') {
      synced += 1;
      if (item.value.changed && item.value.status === 'completed') completed += 1;
      else if (item.value.changed && item.value.status === 'rejected') rejected += 1;
      if (!item.value.ok && item.value.error) errors.push(`#${res.results[i].id}: ${item.value.error}`);
    } else {
      errors.push(`#${res.results[i].id}: ${(item.reason as Error)?.message || 'sync error'}`);
    }
  }
  return { synced, completed, rejected, errors };
}

async function syncWorkerOpenProviderOrders(
  env: Env,
  options?: { userId?: number; limit?: number }
): Promise<void> {
  await syncWorkerOpenProviderOrdersDetailed(env, options);
}

function isValidHexColor(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

const DEFAULT_SITE_LOGO_URL = '/assets/aistudio/InShot_20261208_174514243_32c53b9d.png';

const DEFAULT_THEME_COLORS = {
  primary: '#0284C7',
  accent: '#0EA5E9',
  balance: '#10B981',
  background: '#F8FAFC',
  surface: '#FFFFFF',
  card: '#FFFFFF',
  border: '#BAE6FD',
  outline: '#0EA5E9',
  text: '#0F172A',
  muted_text: '#475569',
  button_bg: '#0EA5E9',
  button_text: '#FFFFFF',
  category_title: '#0F172A',
  product_title: '#0F172A',
  product_price: '#0284C7',
  spinner_arc: '#0EA5E9',
  spinner_gem: '#0284C7',
};

const DEFAULT_CARD_LAYOUT = {
  categories: { cols_desktop: 4, cols_mobile: 3, shape: '16:10' },
  products: { cols_desktop: 4, cols_mobile: 3, shape: '1:1' },
};

const DEFAULT_WELCOME_CONFIG = {
  enabled: false,
  auto_close_sec: 10,
  content_html:
    '<b>أهلاً بكم في JOZEF CARD!</b><br>تسليم فوري لجميع البطاقات الرقمية وشحن الألعاب على مدار الساعة.',
};

async function getWorkerSettingsMap(env: Env): Promise<Record<string, unknown>> {
  const rows = await env.DB.prepare('SELECT key, value FROM settings').all<{
    key: string;
    value: string;
  }>();
  const out: Record<string, unknown> = {
    store_name: 'JOZEF CARD',
    theme_colors_json: { ...DEFAULT_THEME_COLORS },
    card_layout_json: { ...DEFAULT_CARD_LAYOUT },
    welcome_config_json: { ...DEFAULT_WELCOME_CONFIG },
    floating_social_enabled: '1',
    default_theme: 'light',
    site_logo_url: DEFAULT_SITE_LOGO_URL,
    google_client_id: resolveEnvGoogleClientId(env) || DEFAULT_GOOGLE_CLIENT_ID,
    r2_public_url: sanitizeWorkerR2PublicUrl(env.R2_PUBLIC_URL),
    home_columns: 4,
  };
  let hasExplicitHomeCols = false;
  for (const r of rows.results) {
    if (JSON_SETTING_KEYS.has(r.key)) {
      try {
        out[r.key] = JSON.parse(r.value);
      } catch {
        out[r.key] = r.value;
      }
    } else if (r.key === 'home_columns') {
      const parsedCols = Number(r.value);
      out.home_columns = [3, 4, 5].includes(parsedCols) ? parsedCols : 4;
      hasExplicitHomeCols = true;
    } else {
      out[r.key] = r.value;
    }
  }
  out.theme_colors_json = {
    ...DEFAULT_THEME_COLORS,
    ...((out.theme_colors_json && typeof out.theme_colors_json === 'object' ? out.theme_colors_json : {}) as Record<string, string>),
  };
  const cl = (out.card_layout_json as typeof DEFAULT_CARD_LAYOUT) || { ...DEFAULT_CARD_LAYOUT };
  if (hasExplicitHomeCols) {
    out.card_layout_json = {
      ...cl,
      categories: { ...(cl.categories || DEFAULT_CARD_LAYOUT.categories), cols_desktop: Number(out.home_columns) },
    };
  } else if ([3, 4, 5].includes(Number(cl?.categories?.cols_desktop))) {
    out.home_columns = Number(cl.categories.cols_desktop);
  }
  if (!String(out.site_logo_url || '').trim()) {
    out.site_logo_url = DEFAULT_SITE_LOGO_URL;
  }
  out.google_client_id =
    resolveEnvGoogleClientId(env) ||
    String(out.google_client_id || '').trim() ||
    DEFAULT_GOOGLE_CLIENT_ID;
  out.r2_public_url = sanitizeWorkerR2PublicUrl(env.R2_PUBLIC_URL);
  return out;
}

function normalizeWorkerUserDiscount(raw: unknown): number {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(95, Math.round(num * 100) / 100);
}

function validateWorkerUserDiscount(raw: unknown): { ok: boolean; value: number; error?: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: 0 };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 95) {
    return { ok: false, value: 0, error: 'نسبة الخصم يجب أن تكون رقماً بين 0 و 95' };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

interface WorkerVipPricingContext {
  vipTierId: number | null;
  isDefaultTier: boolean;
  tierProfitPercent: number;
  customRates: Map<number, number>;
}

const EMPTY_WORKER_VIP_CONTEXT: WorkerVipPricingContext = {
  vipTierId: null,
  isDefaultTier: true,
  tierProfitPercent: 0,
  customRates: new Map(),
};

function formatWorkerEffectivePriceNumber(val: number): number {
  const clamped = Math.max(0.0001, val);
  return clamped < 0.1 ? Number(clamped.toFixed(6)) : Number(clamped.toFixed(4));
}

async function resolveWorkerVipContext(
  env: Env,
  vipTierId: number | null | undefined
): Promise<WorkerVipPricingContext> {
  const tid = Number(vipTierId || 0);
  if (!Number.isFinite(tid) || tid <= 0) {
    return EMPTY_WORKER_VIP_CONTEXT;
  }

  let isDefaultTier = true;
  let tierProfitPercent = 0;
  const customRates = new Map<number, number>();

  try {
    const tier = await env.DB.prepare('SELECT profit_percent, is_default FROM vip_tiers WHERE id = ?')
      .bind(tid)
      .first<{ profit_percent: number; is_default: number }>();
    if (tier) {
      isDefaultTier = Boolean(tier.is_default);
      tierProfitPercent = Number(tier.profit_percent || 0);
    }
  } catch {
    // safely ignore missing vip_tiers
  }

  try {
    const ratesRes = await env.DB.prepare(
      'SELECT product_id, profit_percent FROM product_vip_rates WHERE vip_tier_id = ?'
    )
      .bind(tid)
      .all<{ product_id: number; profit_percent: number }>();
    for (const r of ratesRes.results) {
      const pid = Number(r.product_id || 0);
      const pct = Number(r.profit_percent);
      if (pid > 0 && Number.isFinite(pct)) {
        customRates.set(pid, pct);
      }
    }
  } catch {
    // safely ignore missing product_vip_rates
  }

  return {
    vipTierId: tid,
    isDefaultTier,
    tierProfitPercent,
    customRates,
  };
}

function computeWorkerEffectivePrice(
  product: { id: number; price_usd: number; cost_usd?: number },
  vipContext: WorkerVipPricingContext | null | undefined,
  discountPercent = 0
): number {
  const basePrice = Number(product.price_usd || 0);
  const cost = Number(product.cost_usd || 0);
  let effective = basePrice;

  if (vipContext && vipContext.vipTierId) {
    const customPct = vipContext.customRates.get(Number(product.id));
    if (customPct !== undefined && Number.isFinite(customPct)) {
      effective =
        cost > 0
          ? formatWorkerEffectivePriceNumber(cost * (1 + customPct / 100))
          : formatWorkerEffectivePriceNumber(basePrice * (1 + customPct / 100));
    } else if (!vipContext.isDefaultTier && cost > 0) {
      effective = formatWorkerEffectivePriceNumber(cost * (1 + vipContext.tierProfitPercent / 100));
    }
  }

  const disc = normalizeWorkerUserDiscount(discountPercent);
  if (disc > 0 && effective > 0) {
    effective = formatWorkerEffectivePriceNumber(effective * (1 - disc / 100));
  }

  return effective;
}

async function getWorkerEffectivePrice(
  env: Env,
  product: { id: number; price_usd: number; cost_usd?: number },
  vipTierId: number | null | undefined,
  discountPercent = 0
): Promise<number> {
  const ctx = await resolveWorkerVipContext(env, vipTierId);
  return computeWorkerEffectivePrice(product, ctx, discountPercent);
}

async function creditWorkerUserWalletWithDebtSettlement(
  env: Env,
  userId: number,
  amountUsd: number
): Promise<void> {
  const u = await env.DB.prepare('SELECT balance_usd, debit_balance_usd FROM users WHERE id = ?')
    .bind(userId)
    .first<{ balance_usd: number; debit_balance_usd: number }>();
  if (!u) return;
  const debt = Math.max(0, Number(u.debit_balance_usd || 0));
  if (debt > 0 && amountUsd > 0) {
    const payDebt = Math.min(debt, amountUsd);
    const remainder = Number((amountUsd - payDebt).toFixed(4));
    await env.DB.prepare(
      'UPDATE users SET debit_balance_usd = ROUND(debit_balance_usd - ?, 4), balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?'
    )
      .bind(payDebt, remainder, userId)
      .run();
  } else {
    await env.DB.prepare('UPDATE users SET balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?')
      .bind(amountUsd, userId)
      .run();
  }
}

async function maybeUpgradeWorkerUserVipTier(env: Env, userId: number): Promise<void> {
  const spendRow = await env.DB.prepare(
    "SELECT COALESCE(SUM(total_price_usd), 0) as total_spend FROM orders WHERE user_id = ? AND status != 'rejected'"
  )
    .bind(userId)
    .first<{ total_spend: number }>();
  const totalSpend = Number(spendRow?.total_spend || 0);
  const bestTier = await env.DB.prepare(
    'SELECT id FROM vip_tiers WHERE is_hidden = 0 AND required_spend_usd <= ? ORDER BY required_spend_usd DESC LIMIT 1'
  )
    .bind(totalSpend)
    .first<{ id: number }>();
  if (!bestTier) return;
  const currentUser = await env.DB.prepare('SELECT vip_tier_id FROM users WHERE id = ?')
    .bind(userId)
    .first<{ vip_tier_id: number | null }>();
  const currentTier = currentUser?.vip_tier_id
    ? await env.DB.prepare('SELECT required_spend_usd, is_hidden FROM vip_tiers WHERE id = ?')
        .bind(currentUser.vip_tier_id)
        .first<{ required_spend_usd: number; is_hidden: number }>()
    : null;
  if (!currentTier?.is_hidden) {
    await env.DB.prepare('UPDATE users SET vip_tier_id = ? WHERE id = ?').bind(bestTier.id, userId).run();
  }
}

async function syncWorkerExchangeRatesSetting(env: Env): Promise<void> {
  const rows = await env.DB.prepare(
    'SELECT code, rate_per_usd FROM currencies ORDER BY sort_order ASC, id ASC'
  ).all<{ code: string; rate_per_usd: number }>();
  const map: Record<string, number> = { USD: 1 };
  for (const r of rows.results) {
    if (Number.isFinite(r.rate_per_usd) && r.rate_per_usd > 0) {
      map[r.code] = Number(r.rate_per_usd);
    }
  }
  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind('exchange_rates', JSON.stringify(map))
    .run();
}

function generateWorkerOrderCode(): string {
  const rnd = randomHex(3).toUpperCase();
  const stamp = Date.now().toString().slice(-6);
  return `EX-${stamp}-${rnd}`;
}

function mapOrderStatusForClientApi(dbStatus: string): 'accept' | 'wait' | 'reject' | 'done' | 'fail' {
  switch (String(dbStatus || '').toLowerCase()) {
    case 'completed':
      return 'done';
    case 'processing':
      return 'accept';
    case 'rejected':
      return 'reject';
    case 'failed':
      return 'fail';
    default:
      return 'wait';
  }
}

function parseClientApiOrdersQuery(raw: string | null): string[] {
  const str = String(raw || '').trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean).slice(0, 100);
      }
    } catch {
      // fallback
    }
    return str
      .slice(1, str.endsWith(']') ? -1 : undefined)
      .split(',')
      .map((s) => s.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
      .slice(0, 100);
  }
  return str
    .split(',')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
    .slice(0, 100);
}

async function resolveClientApiUser(request: Request, env: Env): Promise<WorkerUserRow | null> {
  const headerToken =
    request.headers.get('api-token') ||
    request.headers.get('api_token') ||
    '';
  let token = headerToken.trim();
  if (!token) {
    const auth = request.headers.get('Authorization') || '';
    if (auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }
  }
  if (!token) return null;
  const user = await env.DB.prepare(
    'SELECT * FROM users WHERE api_token = ? AND api_enabled = 1 AND is_active = 1 LIMIT 1'
  )
    .bind(token)
    .first<WorkerUserRow>();
  return user || null;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): string {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function signPendingGoogleToken(
  payload: { sub: string; email: string; full_name: string; mode?: 'login' | 'register' },
  env: Env
): Promise<string> {
  const data = { ...payload, mode: payload.mode === 'register' ? 'register' : 'login', exp: Date.now() + 10 * 60 * 1000 };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(data)));
  const secret = env.SESSION_SECRET || 'jozef-card-default-session-hmac';
  const sig = await hmacSha256Hex(secret, encoded);
  return `${encoded}.${sig}`;
}

async function verifyPendingGoogleToken(
  token: string,
  env: Env
): Promise<{ sub: string; email: string; full_name: string; mode: 'login' | 'register' } | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const secret = env.SESSION_SECRET || 'jozef-card-default-session-hmac';
    const expectedSig = await hmacSha256Hex(secret, encoded);
    if (!constantTimeEqBytes(fromHex(sig), fromHex(expectedSig))) return null;
    const parsed = JSON.parse(fromBase64Url(encoded)) as {
      sub?: string;
      email?: string;
      full_name?: string;
      mode?: string;
      exp?: number;
    };
    if (!parsed.sub || !parsed.email || !parsed.exp || parsed.exp < Date.now()) return null;
    return {
      sub: String(parsed.sub),
      email: String(parsed.email).toLowerCase(),
      full_name: String(parsed.full_name || parsed.email.split('@')[0] || 'User'),
      mode: parsed.mode === 'register' ? 'register' : 'login',
    };
  } catch {
    return null;
  }
}

async function getWorkerEffectiveGoogleClientId(env: Env): Promise<string> {
  const envCid = resolveEnvGoogleClientId(env);
  if (envCid) {
    return envCid;
  }
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'google_client_id' LIMIT 1")
    .first<{ value: string }>();
  return String(row?.value || '').trim() || DEFAULT_GOOGLE_CLIENT_ID;
}

async function verifyWorkerGoogleCredentials(
  idToken: string,
  accessToken: string,
  expectedClientId: string
): Promise<{ sub: string; email: string; full_name: string }> {
  if (!expectedClientId) {
    throw new Error(
      'تسجيل الدخول عبر Google غير مفعّل بعد — يرجى ضبط GOOGLE_CLIENT_ID في wrangler.toml أو من لوحة الإدارة -> الإعدادات'
    );
  }
  if (idToken) {
    const infoRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
    );
    if (!infoRes.ok) throw new Error('تعذر التحقق من رمز دخول Google');
    const data = (await infoRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(data.aud || '') !== expectedClientId) {
      throw new Error('معرّف عميل Google غير متطابق');
    }
    const verified = data.email_verified === true || data.email_verified === 'true';
    const email = String(data.email || '').trim().toLowerCase();
    const sub = String(data.sub || '').trim();
    if (!verified || !email || !sub) {
      throw new Error('حساب Google غير موثّق بالبريد الإلكتروني');
    }
    return {
      sub,
      email,
      full_name: String(data.name || email.split('@')[0] || 'Google User').trim(),
    };
  }
  if (accessToken) {
    const [tokRes, userRes] = await Promise.all([
      fetch(
        `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
      ),
      fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
    ]);
    if (!tokRes.ok || !userRes.ok) throw new Error('تعذر التحقق من جلسة Google');
    const tokData = (await tokRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(tokData.aud || tokData.azp || '') !== expectedClientId) {
      throw new Error('معرّف عميل Google غير متطابق');
    }
    const info = (await userRes.json().catch(() => ({}))) as Record<string, unknown>;
    const verified = info.email_verified === true || info.email_verified === 'true';
    const email = String(info.email || '').trim().toLowerCase();
    const sub = String(info.sub || '').trim();
    if (!verified || !email || !sub) {
      throw new Error('حساب Google غير موثّق بالبريد الإلكتروني');
    }
    return {
      sub,
      email,
      full_name: String(info.name || email.split('@')[0] || 'Google User').trim(),
    };
  }
  throw new Error('لم يتم استلام بيانات المصادقة من Google');
}

async function generateWorkerUniqueUsername(email: string, env: Env): Promise<string> {
  const base =
    email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 18) || 'user';
  const candidate = base.length >= 3 ? base : `${base}store`;
  const existing = await env.DB.prepare('SELECT id FROM users WHERE lower(username) = ? LIMIT 1')
    .bind(candidate)
    .first();
  if (!existing) return candidate;
  for (let i = 0; i < 8; i += 1) {
    const alt = `${candidate.slice(0, 22)}_${randomHex(2)}`;
    const dup = await env.DB.prepare('SELECT id FROM users WHERE lower(username) = ? LIMIT 1')
      .bind(alt)
      .first();
    if (!dup) return alt;
  }
  return `user_${Date.now().toString(36)}`;
}

let workerDbReady = false;

async function ensureWorkerTableColumn(
  env: Env,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  const info = await env.DB.prepare(`PRAGMA table_info(${table})`)
    .all<{ name: string }>()
    .catch(() => ({ results: [] as Array<{ name: string }> }));
  if (info.results.length > 0 && !info.results.some((c) => c.name === column)) {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      .run()
      .catch(() => null);
  }
}

async function ensureWorkerPrimaryAdmin(env: Env): Promise<void> {
  const envEmail = String(env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  const useCustomEnvOwner = Boolean(envEmail && !LEGACY_ADMIN_EMAILS.includes(envEmail));
  const adminEmail = useCustomEnvOwner ? envEmail : PRIMARY_ADMIN_EMAIL;
  const fullPerms = JSON.stringify([...ADMIN_PERMISSION_KEYS]);
  const initialPassword = useCustomEnvOwner ? String(env.INITIAL_ADMIN_PASSWORD || '').trim() : '';
  const resolvedPasswordHash = initialPassword
    ? await hashPasswordPbkdf2(initialPassword)
    : DEFAULT_OWNER_PASSWORD_HASH;

  // Idempotent one-time owner transfer, branding, and ocean/sky blue theme migration
  const rebrandFlag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'jozef_card_rebrand_v5' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);

  const ownerFlag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'jozef_card_owner_v5' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);

  const themeFlag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'white_light_black_dark_v4' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);

  if (rebrandFlag?.value === '1' && ownerFlag?.value === '1' && themeFlag?.value === '1') {
    const hasOwner = await env.DB.prepare(
      "SELECT id, password_hash FROM users WHERE lower(email) = ? AND role = 'admin' AND is_owner = 1 AND is_active = 1 LIMIT 1"
    )
      .bind(adminEmail)
      .first<{ id: number; password_hash: string }>()
      .catch(() => null);
    const legacyStillActive = await env.DB.prepare(
      "SELECT id FROM users WHERE lower(email) != ? AND (lower(email) IN ('fakherghanem83@gmail.com', 'antwanmawad22@gmail.com') OR lower(username) IN ('fakherghanem', 'antwanmawad')) AND (role = 'admin' OR is_owner = 1 OR is_active = 1) LIMIT 1"
    )
      .bind(adminEmail)
      .first<{ id: number }>()
      .catch(() => null);
    if (
      hasOwner &&
      (initialPassword || hasOwner.password_hash === resolvedPasswordHash) &&
      !legacyStillActive
    ) {
      return;
    }
  }

  // 1. Demote legacy owner accounts and invalidate their existing sessions
  const legacyRows = await env.DB.prepare(
    "SELECT id FROM users WHERE lower(email) != ? AND (lower(email) IN ('fakherghanem83@gmail.com', 'antwanmawad22@gmail.com') OR lower(username) IN ('fakherghanem', 'antwanmawad'))"
  )
    .bind(adminEmail)
    .all<{ id: number }>()
    .catch(() => ({ results: [] as Array<{ id: number }> }));

  for (const legacy of legacyRows.results) {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?')
      .bind(legacy.id)
      .run()
      .catch(() => null);
    await env.DB.prepare(
      "UPDATE users SET username = 'legacy_owner_' || id, role = 'user', is_owner = 0, admin_permissions_json = '[]', api_enabled = 0, is_active = 0 WHERE id = ?"
    )
      .bind(legacy.id)
      .run()
      .catch(() => null);
  }

  // 2. Promote/upsert JOZEF CARD owner account with configured credentials
  const existingOwner = await env.DB.prepare(
    'SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ? LIMIT 1'
  )
    .bind(adminEmail, PRIMARY_ADMIN_USERNAME)
    .first<{ id: number }>()
    .catch(() => null);

  if (existingOwner) {
    await env.DB.prepare(
      `UPDATE users
       SET username = ?,
           email = ?,
           full_name = ?,
           password_hash = ?,
           role = 'admin',
           is_owner = 1,
           admin_permissions_json = ?,
           api_enabled = 1,
           is_active = 1,
           totp_enabled = 0,
           pin_enabled = 0
       WHERE id = ?`
    )
      .bind(
        PRIMARY_ADMIN_USERNAME,
        adminEmail,
        PRIMARY_ADMIN_FULL_NAME,
        resolvedPasswordHash,
        fullPerms,
        existingOwner.id
      )
      .run()
      .catch(() => null);
  } else {
    const apiToken = randomHex(24);
    await env.DB.prepare(
      `INSERT OR IGNORE INTO users (username, email, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, preferred_currency, api_enabled, api_token, is_active, totp_enabled, pin_enabled)
       VALUES (?, ?, ?, ?, 'admin', 1, ?, 500.0, 'USD', 1, ?, 1, 0, 0)`
    )
      .bind(
        PRIMARY_ADMIN_USERNAME,
        adminEmail,
        PRIMARY_ADMIN_FULL_NAME,
        resolvedPasswordHash,
        fullPerms,
        apiToken
      )
      .run()
      .catch(() => null);
  }

  // 3. Update store_name and seeded brand texts
  if (rebrandFlag?.value !== '1') {
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD')
       ON CONFLICT(key) DO UPDATE SET value = 'JOZEF CARD'
       WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'jozef card', 'antwan-card')`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE settings
       SET value = replace(replace(replace(replace(replace(value, 'antwancard_support', 'jozefcard_support'), 'antwancard_channel', 'jozefcard_channel'), 'AntwanCardDigitalWallet', 'JozefCardDigitalWallet'), 'antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods', 'telegram_support_url')
         AND (lower(value) LIKE '%antwan%' OR value LIKE '%Extra Store%')`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE notifications
       SET title = replace(replace(replace(title, 'antwan-card', 'JOZEF CARD'), 'Antwan Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
           message = replace(replace(replace(message, 'antwan-card', 'JOZEF CARD'), 'Antwan Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE lower(title) LIKE '%antwan%' OR lower(message) LIKE '%antwan%' OR title LIKE '%Extra Store%' OR message LIKE '%Extra Store%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE news_ticker
       SET text_ar = replace(replace(replace(text_ar, 'antwan-card', 'JOZEF CARD'), 'Antwan Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
           text_en = replace(replace(replace(text_en, 'antwan-card', 'JOZEF CARD'), 'Antwan Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE lower(text_ar) LIKE '%antwan%' OR lower(text_en) LIKE '%antwan%' OR text_ar LIKE '%Extra Store%' OR text_en LIKE '%Extra Store%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE sliders
       SET title_ar = replace(replace(replace(title_ar, 'antwan-card', 'JOZEF CARD'), 'Antwan Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
           title_en = replace(replace(replace(title_en, 'antwan-card', 'JOZEF CARD'), 'Antwan Card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE lower(title_ar) LIKE '%antwan%' OR lower(title_en) LIKE '%antwan%' OR title_ar LIKE '%Extra Store%' OR title_en LIKE '%Extra Store%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE payment_methods
       SET addresses_json = replace(replace(addresses_json, 'antwan-card', 'JOZEF CARD'), 'AntwanCardDigitalWallet', 'JozefCardDigitalWallet')
       WHERE addresses_json LIKE '%antwan-card%' OR addresses_json LIKE '%AntwanCardDigitalWallet%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE social_links
       SET link_url = replace(replace(link_url, 'antwancard_support', 'jozefcard_support'), 'antwancard_channel', 'jozefcard_channel')
       WHERE lower(link_url) LIKE '%antwancard%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('jozef_card_rebrand_v5', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    )
      .run()
      .catch(() => null);
  }

  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('jozef_card_owner_v5', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
    .run()
    .catch(() => null);

  if (themeFlag?.value !== '1') {
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('theme_colors_json', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE trim(settings.value) = '' OR upper(settings.value) LIKE '%#7C3AED%' OR upper(settings.value) LIKE '%#8B5CF6%' OR upper(settings.value) LIKE '%#0A0718%' OR upper(settings.value) LIKE '%#881337%' OR upper(settings.value) LIKE '%#BE123C%' OR upper(settings.value) LIKE '%#312E81%' OR upper(settings.value) LIKE '%#0F2A56%' OR upper(settings.value) LIKE '%#0A0D16%' OR upper(settings.value) LIKE '%#F5F3FF%' OR upper(settings.value) LIKE '%#061121%' OR upper(settings.value) LIKE '%#0F223D%'`
    )
      .bind(JSON.stringify(DEFAULT_THEME_COLORS))
      .run()
      .catch(() => null);

    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('default_theme', 'light') ON CONFLICT(key) DO UPDATE SET value = 'light'"
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('white_light_black_dark_v4', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    )
      .run()
      .catch(() => null);
  }

  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('site_logo_url', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value
     WHERE trim(settings.value) = ''`
  )
    .bind(DEFAULT_SITE_LOGO_URL)
    .run()
    .catch(() => null);

  const aboutTermsV6Flag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'jozef_about_terms_v6' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);
  if (aboutTermsV6Flag?.value !== '1') {
    await env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
      .bind(
        'about_ar',
        'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.\nنوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.\n\nتأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.\n\nنضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.\n\nشكراً لثقتك بـ Jozef card!'
      )
      .run()
      .catch(() => null);
    await env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
      .bind(
        'about_en',
        'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.\nWe provide the best prices, instant delivery, and 24/7 support.\n\nOur store was founded to be your #1 destination for all gaming and app enthusiasts.\n\nWe guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.\n\nThank you for trusting Jozef card!'
      )
      .run()
      .catch(() => null);
    await env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
      .bind(
        'terms_ar',
        '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.\n2. تأكد من صحة بياناتك قبل إتمام الطلب.\n3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.\n4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.\n5. الأسعار قابلة للتغيير حسب العروض.\n6. استخدام المتجر يعني الموافقة على جميع الشروط.\n\nللاستفسار: @jozef_card7 على تيليجرام.'
      )
      .run()
      .catch(() => null);
    await env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
      .bind(
        'terms_en',
        '1. All products are digital and delivered instantly after payment.\n2. Please verify your details before completing your order.\n3. If there is any issue with a product, please contact support within 24 hours.\n4. Refunds are not issued after delivery unless a technical fault is proven.\n5. Prices are subject to change depending on offers.\n6. Using the store means agreeing to all terms.\n\nFor inquiries: @jozef_card7 on Telegram.'
      )
      .run()
      .catch(() => null);
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('jozef_about_terms_v6', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    )
      .run()
      .catch(() => null);
  }
}

function replaceWorkerLegacySupportHandle(raw: string): string {
  return String(raw || '').replace(/@?samer_support/gi, (m) =>
    m.startsWith('@') ? '@jozef_card7' : 'jozef_card7'
  );
}

async function migrateWorkerTermsSupportHandle(env: Env): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key IN ('terms_ar', 'terms_en', 'about_ar', 'about_en', 'telegram_support_url') AND lower(value) LIKE '%samer_support%'"
  )
    .all<{ key: string; value: string }>()
    .catch(() => ({ results: [] as Array<{ key: string; value: string }> }));
  for (const row of rows.results) {
    const updated = replaceWorkerLegacySupportHandle(row.value);
    if (updated !== row.value) {
      await env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
        .bind(row.key, updated)
        .run()
        .catch(() => null);
    }
  }

  const socialRows = await env.DB.prepare(
    "SELECT id, link_url FROM social_links WHERE lower(link_url) LIKE '%samer_support%'"
  )
    .all<{ id: number; link_url: string }>()
    .catch(() => ({ results: [] as Array<{ id: number; link_url: string }> }));
  for (const row of socialRows.results) {
    const updated = replaceWorkerLegacySupportHandle(row.link_url);
    if (updated !== row.link_url) {
      await env.DB.prepare('UPDATE social_links SET link_url = ? WHERE id = ?')
        .bind(updated, row.id)
        .run()
        .catch(() => null);
    }
  }

  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('jozef_terms_support_v7', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
    .run()
    .catch(() => null);
}

// ==================== SMART ALERTS & TELEGRAM ENGINE ====================
const WORKER_SMART_ALERTS_SETTINGS_KEY = 'smart_alerts_config_json';
const WORKER_TELEGRAM_API_ORIGIN = 'https://api.telegram.org';
const WORKER_TELEGRAM_CHAT_ID_REGEX = /^-?\d{5,20}$/;

interface WorkerSmartAlertsConfig {
  enabled: boolean;
  bot_token: string;
  bot_username: string;
  admin_chat_id: string;
  low_balance_enabled: boolean;
  low_balance_threshold_usd: number;
  provider_outage_enabled: boolean;
  pending_orders_enabled: boolean;
  pending_orders_minutes: number;
  customer_order_notify_enabled: boolean;
  in_app_admin_alerts_enabled: boolean;
  cooldown_minutes: number;
}

interface WorkerAdminSmartAlertsDto {
  enabled: boolean;
  has_bot_token: boolean;
  bot_token_masked: string;
  bot_username: string;
  admin_chat_id: string;
  low_balance_enabled: boolean;
  low_balance_threshold_usd: number;
  provider_outage_enabled: boolean;
  pending_orders_enabled: boolean;
  pending_orders_minutes: number;
  customer_order_notify_enabled: boolean;
  in_app_admin_alerts_enabled: boolean;
  cooldown_minutes: number;
}

interface WorkerSmartAlertLogRow {
  id: number;
  alert_type: string;
  severity: string;
  target_channel: string;
  provider_id: number | null;
  order_id: number | null;
  user_id: number | null;
  title: string;
  message: string;
  status: string;
  error_text: string;
  dedupe_key: string;
  created_at: string;
}

const DEFAULT_WORKER_SMART_ALERTS_CONFIG: WorkerSmartAlertsConfig = {
  enabled: false,
  bot_token: '',
  bot_username: '',
  admin_chat_id: '',
  low_balance_enabled: true,
  low_balance_threshold_usd: 20,
  provider_outage_enabled: true,
  pending_orders_enabled: true,
  pending_orders_minutes: 5,
  customer_order_notify_enabled: false,
  in_app_admin_alerts_enabled: true,
  cooldown_minutes: 30,
};

let workerLastPeriodicSmartScanMs = 0;

function isValidWorkerTelegramChatId(raw: string): boolean {
  return WORKER_TELEGRAM_CHAT_ID_REGEX.test(String(raw || '').trim());
}

function parseWorkerAdminChatIds(raw: string): string[] {
  const parts = String(raw || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    if (WORKER_TELEGRAM_CHAT_ID_REGEX.test(p) && !seen.has(p)) {
      seen.add(p);
      valid.push(p);
    }
  }
  return valid;
}

function sanitizeWorkerBotUsername(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 64);
}

function isLikelyMaskedWorkerToken(raw: string): boolean {
  const s = String(raw || '').trim();
  return !s || s.includes('••••') || s.includes('***');
}

function isValidWorkerTelegramBotToken(raw: string): boolean {
  const s = String(raw || '').trim();
  return /^\d{5,16}:[A-Za-z0-9_-]{20,100}$/.test(s);
}

function maskWorkerTelegramBotToken(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const colonIdx = s.indexOf(':');
  if (colonIdx > 0) {
    const botId = s.slice(0, colonIdx);
    const tail = s.slice(-4);
    return `${botId}:••••••••${tail}`;
  }
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 3)}••••••••${s.slice(-3)}`;
}

function clampWorkerNum(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function fetchWithWorkerTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getWorkerSmartAlertsConfig(env: Env): Promise<WorkerSmartAlertsConfig> {
  try {
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind(WORKER_SMART_ALERTS_SETTINGS_KEY)
      .first<{ value: string }>();
    if (!row?.value) return { ...DEFAULT_WORKER_SMART_ALERTS_CONFIG };
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    return {
      enabled: Boolean(parsed.enabled),
      bot_token: String(parsed.bot_token || '').trim(),
      bot_username: sanitizeWorkerBotUsername(parsed.bot_username),
      admin_chat_id: String(parsed.admin_chat_id || '').trim().slice(0, 240),
      low_balance_enabled: parsed.low_balance_enabled !== false,
      low_balance_threshold_usd: clampWorkerNum(parsed.low_balance_threshold_usd, 20, 0, 100000),
      provider_outage_enabled: parsed.provider_outage_enabled !== false,
      pending_orders_enabled: parsed.pending_orders_enabled !== false,
      pending_orders_minutes: Math.round(clampWorkerNum(parsed.pending_orders_minutes, 5, 1, 1440)),
      customer_order_notify_enabled: Boolean(parsed.customer_order_notify_enabled),
      in_app_admin_alerts_enabled: parsed.in_app_admin_alerts_enabled !== false,
      cooldown_minutes: Math.round(clampWorkerNum(parsed.cooldown_minutes, 30, 1, 1440)),
    };
  } catch {
    return { ...DEFAULT_WORKER_SMART_ALERTS_CONFIG };
  }
}

function toWorkerPublicAdminSmartAlertsDto(cfg: WorkerSmartAlertsConfig): WorkerAdminSmartAlertsDto {
  return {
    enabled: cfg.enabled,
    has_bot_token: Boolean(cfg.bot_token),
    bot_token_masked: maskWorkerTelegramBotToken(cfg.bot_token),
    bot_username: cfg.bot_username,
    admin_chat_id: cfg.admin_chat_id,
    low_balance_enabled: cfg.low_balance_enabled,
    low_balance_threshold_usd: cfg.low_balance_threshold_usd,
    provider_outage_enabled: cfg.provider_outage_enabled,
    pending_orders_enabled: cfg.pending_orders_enabled,
    pending_orders_minutes: cfg.pending_orders_minutes,
    customer_order_notify_enabled: cfg.customer_order_notify_enabled,
    in_app_admin_alerts_enabled: cfg.in_app_admin_alerts_enabled,
    cooldown_minutes: cfg.cooldown_minutes,
  };
}

async function getWorkerPublicSmartAlertsFlags(env: Env): Promise<{
  customer_telegram_notify_enabled: boolean;
  telegram_bot_username: string;
}> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  return {
    customer_telegram_notify_enabled: Boolean(
      cfg.enabled && cfg.customer_order_notify_enabled && cfg.bot_token
    ),
    telegram_bot_username: cfg.bot_username || '',
  };
}

async function fetchWorkerTelegramBotInfo(
  botToken: string
): Promise<{ ok: boolean; username?: string; first_name?: string; error?: string }> {
  const token = String(botToken || '').trim();
  if (!isValidWorkerTelegramBotToken(token)) {
    return { ok: false, error: 'صيغة توكن بوت تيليجرام غير صالحة (مثال: 123456:ABC-DEF...)' };
  }
  try {
    const url = `${WORKER_TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(token)}/getMe`;
    const res = await fetchWithWorkerTimeout(url, { method: 'GET' }, 7000);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { username?: string; first_name?: string };
    };
    if (!res.ok || !data?.ok || !data?.result) {
      return {
        ok: false,
        error: data?.description || `فشل التحقق من بوت تيليجرام (HTTP ${res.status})`,
      };
    }
    return {
      ok: true,
      username: sanitizeWorkerBotUsername(data.result.username || ''),
      first_name: String(data.result.first_name || '').trim(),
    };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || 'تعذر الاتصال بخوادم تيليجرام' };
  }
}

async function sendWorkerTelegramMessage(
  botToken: string,
  chatId: string,
  text: string
): Promise<{ ok: boolean; error?: string }> {
  const token = String(botToken || '').trim();
  const cleanChat = String(chatId || '').trim();
  if (!isValidWorkerTelegramBotToken(token)) {
    return { ok: false, error: 'توكن البوت غير مهيأ أو غير صالح' };
  }
  if (!isValidWorkerTelegramChatId(cleanChat)) {
    return { ok: false, error: 'معرف المحادثة (Chat ID) غير صالح' };
  }
  const cleanText = String(text || '').trim().slice(0, 4000);
  if (!cleanText) {
    return { ok: false, error: 'نص الرسالة فارغ' };
  }

  try {
    const url = `${WORKER_TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(token)}/sendMessage`;
    const res = await fetchWithWorkerTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cleanChat,
          text: cleanText,
          disable_web_page_preview: true,
        }),
      },
      8000
    );
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.description || `Telegram HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || 'تعذر إرسال رسالة تيليجرام' };
  }
}

async function saveWorkerSmartAlertsConfig(
  env: Env,
  input: Record<string, unknown>
): Promise<{
  config: WorkerSmartAlertsConfig;
  dto: WorkerAdminSmartAlertsDto;
  bot_verified: boolean;
  bot_verify_error?: string;
}> {
  const prev = await getWorkerSmartAlertsConfig(env);
  const clearToken = Boolean(input.clear_bot_token);
  const rawTokenInput = typeof input.bot_token === 'string' ? input.bot_token.trim() : '';

  let nextToken = prev.bot_token;
  let tokenChanged = false;
  if (clearToken) {
    nextToken = '';
    tokenChanged = true;
  } else if (rawTokenInput && !isLikelyMaskedWorkerToken(rawTokenInput)) {
    if (!isValidWorkerTelegramBotToken(rawTokenInput)) {
      throw new Error('صيغة توكن بوت تيليجرام غير صالحة (يجب أن تكون بصيغة 123456:ABC...)');
    }
    nextToken = rawTokenInput;
    tokenChanged = nextToken !== prev.bot_token;
  }

  const rawAdminChat =
    input.admin_chat_id !== undefined ? String(input.admin_chat_id || '').trim() : prev.admin_chat_id;
  if (rawAdminChat) {
    const rawTokens = rawAdminChat
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const invalid = rawTokens.find((t) => !isValidWorkerTelegramChatId(t));
    if (invalid) {
      throw new Error(`معرف Chat ID غير صالح (${invalid}) — يجب أن يكون أرقاماً فقط مثل 123456789 أو -100...`);
    }
  }

  let nextUsername =
    input.bot_username !== undefined ? sanitizeWorkerBotUsername(input.bot_username) : prev.bot_username;
  if (clearToken) nextUsername = '';

  let botVerified = false;
  let botVerifyError = '';
  if (nextToken && (tokenChanged || !nextUsername)) {
    const info = await fetchWorkerTelegramBotInfo(nextToken);
    if (info.ok) {
      botVerified = true;
      if (info.username) nextUsername = info.username;
    } else {
      botVerifyError = info.error || '';
    }
  } else if (nextToken && nextUsername) {
    botVerified = true;
  }

  const nextCfg: WorkerSmartAlertsConfig = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : prev.enabled,
    bot_token: nextToken,
    bot_username: nextUsername,
    admin_chat_id: parseWorkerAdminChatIds(rawAdminChat).join(', '),
    low_balance_enabled:
      input.low_balance_enabled !== undefined ? Boolean(input.low_balance_enabled) : prev.low_balance_enabled,
    low_balance_threshold_usd: clampWorkerNum(
      input.low_balance_threshold_usd,
      prev.low_balance_threshold_usd,
      0,
      100000
    ),
    provider_outage_enabled:
      input.provider_outage_enabled !== undefined
        ? Boolean(input.provider_outage_enabled)
        : prev.provider_outage_enabled,
    pending_orders_enabled:
      input.pending_orders_enabled !== undefined
        ? Boolean(input.pending_orders_enabled)
        : prev.pending_orders_enabled,
    pending_orders_minutes: Math.round(
      clampWorkerNum(input.pending_orders_minutes, prev.pending_orders_minutes, 1, 1440)
    ),
    customer_order_notify_enabled:
      input.customer_order_notify_enabled !== undefined
        ? Boolean(input.customer_order_notify_enabled)
        : prev.customer_order_notify_enabled,
    in_app_admin_alerts_enabled:
      input.in_app_admin_alerts_enabled !== undefined
        ? Boolean(input.in_app_admin_alerts_enabled)
        : prev.in_app_admin_alerts_enabled,
    cooldown_minutes: Math.round(clampWorkerNum(input.cooldown_minutes, prev.cooldown_minutes, 1, 1440)),
  };

  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind(WORKER_SMART_ALERTS_SETTINGS_KEY, JSON.stringify(nextCfg))
    .run();

  return {
    config: nextCfg,
    dto: toWorkerPublicAdminSmartAlertsDto(nextCfg),
    bot_verified: botVerified,
    ...(botVerifyError ? { bot_verify_error: botVerifyError } : {}),
  };
}

async function hasRecentWorkerAlertCooldown(
  env: Env,
  dedupeKey: string,
  cooldownMinutes: number
): Promise<boolean> {
  if (!dedupeKey) return false;
  const mins = Math.max(1, Math.round(cooldownMinutes || 30));
  const row = await env.DB.prepare(
    `SELECT id FROM smart_alert_logs
     WHERE dedupe_key = ?
       AND status IN ('sent', 'logged_only')
       AND created_at > datetime('now', ?)
     ORDER BY id DESC LIMIT 1`
  )
    .bind(dedupeKey, `-${mins} minutes`)
    .first<{ id: number }>();
  return Boolean(row);
}

async function recordWorkerSmartAlertLog(
  env: Env,
  entry: {
    alert_type: string;
    severity: 'info' | 'warning' | 'critical' | 'success';
    target_channel: string;
    provider_id?: number | null;
    order_id?: number | null;
    user_id?: number | null;
    title: string;
    message: string;
    status: 'sent' | 'logged_only' | 'failed';
    error_text?: string;
    dedupe_key?: string;
  }
): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO smart_alert_logs (
         alert_type, severity, target_channel, provider_id, order_id, user_id,
         title, message, status, error_text, dedupe_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        entry.alert_type.slice(0, 60),
        entry.severity,
        entry.target_channel.slice(0, 40),
        entry.provider_id ?? null,
        entry.order_id ?? null,
        entry.user_id ?? null,
        entry.title.slice(0, 240),
        entry.message.slice(0, 4000),
        entry.status,
        String(entry.error_text || '').slice(0, 500),
        String(entry.dedupe_key || '').slice(0, 160)
      )
      .run();
  } catch {
    // non-fatal logging failure
  }
}

async function createWorkerInAppAdminNotifications(env: Env, title: string, message: string): Promise<void> {
  try {
    const admins = await env.DB.prepare("SELECT id FROM users WHERE role = 'admin' AND coalesce(is_active, 1) = 1")
      .all<{ id: number }>();
    if (!admins.results.length) return;
    const stmt = env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)');
    const batch = admins.results.map((a) => stmt.bind(a.id, title.slice(0, 200), message.slice(0, 1200)));
    await env.DB.batch(batch);
  } catch {
    // non-fatal
  }
}

async function dispatchWorkerAdminSmartAlert(
  env: Env,
  params: {
    alertType: string;
    severity: 'info' | 'warning' | 'critical' | 'success';
    title: string;
    message: string;
    providerId?: number | null;
    orderId?: number | null;
    dedupeKey?: string;
    skipCooldown?: boolean;
    bypassEnabledCheck?: boolean;
  }
): Promise<{ dispatched: boolean; skippedCooldown?: boolean; status: 'sent' | 'logged_only' | 'failed' | 'skipped'; error?: string }> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!params.bypassEnabledCheck && !cfg.enabled) {
    return { dispatched: false, status: 'skipped' };
  }

  const dedupeKey = String(params.dedupeKey || '').trim();
  if (dedupeKey && !params.skipCooldown && (await hasRecentWorkerAlertCooldown(env, dedupeKey, cfg.cooldown_minutes))) {
    return { dispatched: false, skippedCooldown: true, status: 'skipped' };
  }

  const chatIds = parseWorkerAdminChatIds(cfg.admin_chat_id);
  const fullTelegramText = `${params.title}\n\n${params.message}`;

  let status: 'sent' | 'logged_only' | 'failed' = 'logged_only';
  const errors: string[] = [];

  if (cfg.bot_token && chatIds.length > 0) {
    let anySucceeded = false;
    for (const cid of chatIds) {
      const res = await sendWorkerTelegramMessage(cfg.bot_token, cid, fullTelegramText);
      if (res.ok) anySucceeded = true;
      else if (res.error) errors.push(`${cid}: ${res.error}`);
    }
    status = anySucceeded ? 'sent' : 'failed';
  }

  if (cfg.in_app_admin_alerts_enabled) {
    await createWorkerInAppAdminNotifications(env, params.title, params.message);
  }

  const errText = errors.join(' | ');
  await recordWorkerSmartAlertLog(env, {
    alert_type: params.alertType,
    severity: params.severity,
    target_channel: chatIds.length > 0 && cfg.bot_token ? 'telegram_admin' : 'in_app_admin',
    provider_id: params.providerId ?? null,
    order_id: params.orderId ?? null,
    title: params.title,
    message: params.message,
    status,
    error_text: errText,
    dedupe_key: dedupeKey,
  });

  return {
    dispatched: status === 'sent' || status === 'logged_only',
    status,
    ...(errText ? { error: errText } : {}),
  };
}

async function sendWorkerSmartAlertTest(
  env: Env,
  overrideChatId?: string
): Promise<{ ok: boolean; delivered_to: string[]; error?: string }> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!cfg.bot_token) {
    return { ok: false, delivered_to: [], error: 'يرجى إدخال وحفظ توكن بوت تيليجرام أولاً' };
  }
  const chatIds = overrideChatId
    ? parseWorkerAdminChatIds(overrideChatId)
    : parseWorkerAdminChatIds(cfg.admin_chat_id);
  if (chatIds.length === 0) {
    return { ok: false, delivered_to: [], error: 'يرجى إدخال معرف محادثة الإدارة (Chat ID) بشكل صحيح' };
  }

  const storeRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'store_name' LIMIT 1").first<{
    value: string;
  }>();
  const storeName = String(storeRow?.value || 'JOZEF CARD').trim() || 'JOZEF CARD';
  const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const title = `🔔 اختبار التنبيهات الذكية — ${storeName}`;
  const message =
    `✅ تم ربط نظام التنبيهات الذكية بنجاح!\n` +
    `• تنبيه انخفاض رصيد المزودين: ${cfg.low_balance_enabled ? `مفعل (< $${cfg.low_balance_threshold_usd})` : 'معطل'}\n` +
    `• تنبيه توقف أو أخطاء المزودين: ${cfg.provider_outage_enabled ? 'مفعل' : 'معطل'}\n` +
    `• تنبيه الطلبات المعلقة: ${cfg.pending_orders_enabled ? `مفعل (> ${cfg.pending_orders_minutes} دقيقة)` : 'معطل'}\n` +
    `• إشعارات العملاء عبر تيليجرام: ${cfg.customer_order_notify_enabled ? 'مفعل' : 'معطل'}\n` +
    `🕒 ${nowStr} UTC`;

  const delivered: string[] = [];
  const errs: string[] = [];
  for (const cid of chatIds) {
    const r = await sendWorkerTelegramMessage(cfg.bot_token, cid, `${title}\n\n${message}`);
    if (r.ok) delivered.push(cid);
    else errs.push(`${cid}: ${r.error || 'send error'}`);
  }

  await recordWorkerSmartAlertLog(env, {
    alert_type: 'test_alert',
    severity: delivered.length > 0 ? 'success' : 'critical',
    target_channel: 'telegram_admin',
    title,
    message,
    status: delivered.length > 0 ? 'sent' : 'failed',
    error_text: errs.join(' | '),
    dedupe_key: '',
  });

  return {
    ok: delivered.length > 0,
    delivered_to: delivered,
    ...(errs.length > 0 ? { error: errs.join(' | ') } : {}),
  };
}

async function notifyWorkerLowProviderBalance(
  env: Env,
  params: {
    providerId: number;
    providerName: string;
    balance: number;
    currency?: string;
  }
): Promise<boolean> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!cfg.enabled || !cfg.low_balance_enabled) return false;
  if (!Number.isFinite(params.balance) || params.balance >= cfg.low_balance_threshold_usd) {
    return false;
  }

  const curr = String(params.currency || 'USD').trim() || 'USD';
  const severity = params.balance <= Math.max(2, cfg.low_balance_threshold_usd * 0.25) ? 'critical' : 'warning';
  const outcome = await dispatchWorkerAdminSmartAlert(env, {
    alertType: 'provider_low_balance',
    severity,
    providerId: params.providerId,
    dedupeKey: `low_bal_prov_${params.providerId}`,
    title: `⚠️ تنبيه انخفاض رصيد المزود (${params.providerName})`,
    message:
      `انخفض رصيد حسابك لدى المزود الخارجي عن الحد المحدد.\n` +
      `• المزود: ${params.providerName} (#${params.providerId})\n` +
      `• الرصيد الحالي: ${params.balance.toFixed(2)} ${curr}\n` +
      `• الحد الأدنى المضبوط: $${cfg.low_balance_threshold_usd.toFixed(2)}\n` +
      `يرجى شحن رصيد المزود لتفادي توقف أو رفض الطلبات التلقائية.`,
  });
  return outcome.dispatched;
}

async function notifyWorkerProviderIssueAlert(
  env: Env,
  params: {
    providerId: number;
    providerName: string;
    issueKind: 'outage' | 'rate_limit' | 'auth' | 'balance' | 'maintenance';
    reason: string;
    errorCode?: string;
    orderCode?: string;
    orderId?: number | null;
  }
): Promise<boolean> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!cfg.enabled || !cfg.provider_outage_enabled) return false;

  const titleByKind: Record<typeof params.issueKind, string> = {
    outage: `🚨 انقطاع أو خطأ اتصال بالمزود (${params.providerName})`,
    rate_limit: `⏳ توقف مؤقت للمزود بسبب حد الطلبات (${params.providerName})`,
    auth: `🔐 فشل مصادقة API للمزود (${params.providerName})`,
    balance: `💸 رفض طلب بسبب نفاد رصيد المزود (${params.providerName})`,
    maintenance: `🛠️ المزود في وضع الصيانة المؤقتة (${params.providerName})`,
  };

  const lines = [
    `• المزود: ${params.providerName} (#${params.providerId})`,
    ...(params.errorCode ? [`• رمز الخطأ: ${params.errorCode}`] : []),
    ...(params.orderCode ? [`• الطلب المرتبط: ${params.orderCode}`] : []),
    `• التفاصيل: ${String(params.reason || 'تعذر الوصول إلى المزود').slice(0, 600)}`,
  ];

  const outcome = await dispatchWorkerAdminSmartAlert(env, {
    alertType: `provider_${params.issueKind}`,
    severity: params.issueKind === 'rate_limit' ? 'warning' : 'critical',
    providerId: params.providerId,
    orderId: params.orderId ?? null,
    dedupeKey: `prov_issue_${params.providerId}_${params.issueKind}`,
    title: titleByKind[params.issueKind],
    message: lines.join('\n'),
  });
  return outcome.dispatched;
}

function classifyWorkerProviderErrorIssueKind(
  errorCode: string,
  reasonText: string
): 'outage' | 'rate_limit' | 'auth' | 'balance' | 'maintenance' {
  const code = String(errorCode || '').trim();
  const txt = String(reasonText || '').toLowerCase();
  if (code === '100' || code === '402' || txt.includes('insufficient balance') || txt.includes('رصيد')) {
    return 'balance';
  }
  if (code === '429' || code === '111' || txt.includes('rate limit') || txt.includes('too many') || txt.includes('try again after 1 minute')) {
    return 'rate_limit';
  }
  if (['120', '121', '122', '123', '401', '403'].includes(code) || txt.includes('token') || txt.includes('unauthorized')) {
    return 'auth';
  }
  if (code === '130' || txt.includes('maintenance') || txt.includes('صيانة')) {
    return 'maintenance';
  }
  return 'outage';
}

async function checkAndNotifyWorkerPendingOrders(
  env: Env,
  options?: { skipCooldown?: boolean }
): Promise<{ pendingCount: number; alerted: boolean }> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!cfg.enabled || !cfg.pending_orders_enabled) {
    return { pendingCount: 0, alerted: false };
  }

  const mins = Math.max(1, Math.round(cfg.pending_orders_minutes || 5));
  const staleRes = await env.DB.prepare(
    `SELECT o.id, o.order_code, o.product_name_ar, o.product_name_en, o.status, o.total_price_usd, o.created_at,
            u.username,
            CAST((julianday('now') - julianday(o.created_at)) * 1440 AS INTEGER) as age_minutes
     FROM orders o
     LEFT JOIN users u ON u.id = o.user_id
     WHERE o.status IN ('pending', 'processing')
       AND o.created_at <= datetime('now', ?)
     ORDER BY o.id ASC
     LIMIT 25`
  )
    .bind(`-${mins} minutes`)
    .all<{
      id: number;
      order_code: string;
      product_name_ar: string;
      product_name_en: string;
      status: string;
      total_price_usd: number;
      created_at: string;
      username: string | null;
      age_minutes: number;
    }>();

  const staleRows = staleRes.results;
  if (!staleRows.length) {
    return { pendingCount: 0, alerted: false };
  }

  const totalStaleRow = await env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM orders
     WHERE status IN ('pending', 'processing') AND created_at <= datetime('now', ?)`
  )
    .bind(`-${mins} minutes`)
    .first<{ cnt: number }>();
  const totalCount = Number(totalStaleRow?.cnt || staleRows.length);

  const previewLines = staleRows.slice(0, 6).map((o) => {
    const pName = o.product_name_ar || o.product_name_en || 'منتج';
    const uName = o.username ? `@${o.username}` : 'عميل';
    return `• #${o.order_code} — ${pName} (${uName}) · منذ ${Math.max(mins, Number(o.age_minutes || mins))} د`;
  });
  if (totalCount > previewLines.length) {
    previewLines.push(`... و${totalCount - previewLines.length} طلبات أخرى معلقة.`);
  }

  const outcome = await dispatchWorkerAdminSmartAlert(env, {
    alertType: 'pending_orders',
    severity: totalCount >= 5 ? 'critical' : 'warning',
    orderId: staleRows[0].id,
    dedupeKey: 'pending_orders_queue',
    skipCooldown: Boolean(options?.skipCooldown),
    title: `⏰ تنبيه: يوجد ${totalCount} طلب معلق بانتظار التنفيذ`,
    message:
      `طلبات تجاوزت مهلة الانتظار (${mins} دقيقة) وما زالت قيد الانتظار/المعالجة:\n\n` +
      previewLines.join('\n'),
  });

  return { pendingCount: totalCount, alerted: outcome.dispatched };
}

async function notifyWorkerCustomerOrderTelegram(env: Env, orderId: number): Promise<boolean> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!cfg.enabled || !cfg.customer_order_notify_enabled || !cfg.bot_token) {
    return false;
  }

  const ord = await env.DB.prepare(
    `SELECT o.id, o.user_id, o.order_code, o.product_name_ar, o.product_name_en,
            o.quantity, o.total_price_usd, o.status, o.redeemed_code,
            o.provider_extracted_reply, o.replay_api, o.admin_note,
            u.telegram_chat_id, u.telegram_notify_enabled, u.full_name
     FROM orders o
     JOIN users u ON u.id = o.user_id
     WHERE o.id = ?`
  )
    .bind(orderId)
    .first<{
      id: number;
      user_id: number;
      order_code: string;
      product_name_ar: string;
      product_name_en: string;
      quantity: number;
      total_price_usd: number;
      status: string;
      redeemed_code: string;
      provider_extracted_reply: string;
      replay_api: string;
      admin_note: string;
      telegram_chat_id: string;
      telegram_notify_enabled: number;
      full_name: string;
    }>();

  if (!ord) return false;
  if (ord.status !== 'completed' && ord.status !== 'rejected') return false;
  if (!ord.telegram_notify_enabled || !isValidWorkerTelegramChatId(ord.telegram_chat_id)) {
    return false;
  }

  const dedupeKey = `cust_ord_${ord.id}_${ord.status}`;
  const alreadySent = await env.DB.prepare(
    "SELECT id FROM smart_alert_logs WHERE dedupe_key = ? AND status = 'sent' LIMIT 1"
  )
    .bind(dedupeKey)
    .first<{ id: number }>();
  if (alreadySent) return false;

  const storeRow = await env.DB.prepare("SELECT value FROM settings WHERE key = 'store_name' LIMIT 1").first<{
    value: string;
  }>();
  const storeName = String(storeRow?.value || 'JOZEF CARD').trim() || 'JOZEF CARD';

  const productTitle = ord.product_name_ar || ord.product_name_en || 'طلب رقمي';
  const replyPayload = String(
    ord.redeemed_code || ord.provider_extracted_reply || ord.replay_api || ord.admin_note || ''
  ).trim();

  const headerLine =
    ord.status === 'completed'
      ? `✅ تم تنفيذ طلبك بنجاح — ${storeName}`
      : `❌ تعذر تنفيذ طلبك — ${storeName}`;

  const lines = [
    headerLine,
    '',
    `• رقم الطلب: #${ord.order_code}`,
    `• المنتج: ${productTitle}`,
    `• الكمية: ${ord.quantity}`,
    `• الإجمالي: $${Number(ord.total_price_usd || 0).toFixed(2)}`,
  ];

  if (ord.status === 'completed' && replyPayload) {
    lines.push('', `🎁 النتيجة / الكود / الرد:`, replyPayload.slice(0, 2600));
  } else if (ord.status === 'rejected') {
    lines.push('', `💰 تم استرجاع المبلغ ($${Number(ord.total_price_usd || 0).toFixed(2)}) تلقائياً إلى محفظتك.`);
    if (replyPayload) {
      lines.push(`📝 السبب / الملاحظة: ${replyPayload.slice(0, 1000)}`);
    }
  }

  const sendRes = await sendWorkerTelegramMessage(cfg.bot_token, ord.telegram_chat_id, lines.join('\n'));
  await recordWorkerSmartAlertLog(env, {
    alert_type: ord.status === 'completed' ? 'customer_order_completed' : 'customer_order_rejected',
    severity: ord.status === 'completed' ? 'success' : 'warning',
    target_channel: 'telegram_customer',
    order_id: ord.id,
    user_id: ord.user_id,
    title: headerLine,
    message: lines.join('\n'),
    status: sendRes.ok ? 'sent' : 'failed',
    error_text: sendRes.error || '',
    dedupe_key: dedupeKey,
  });

  return sendRes.ok;
}

interface WorkerSmartAlertsScanSummary {
  ran: boolean;
  providersScanned: number;
  lowBalanceAlerts: number;
  outageAlerts: number;
  pendingOrdersCount: number;
  pendingAlertTriggered: boolean;
}

async function runWorkerSmartAlertsPeriodicCheck(
  env: Env,
  options?: { force?: boolean }
): Promise<WorkerSmartAlertsScanSummary> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  const force = Boolean(options?.force);

  if (!cfg.enabled && !force) {
    return {
      ran: false,
      providersScanned: 0,
      lowBalanceAlerts: 0,
      outageAlerts: 0,
      pendingOrdersCount: 0,
      pendingAlertTriggered: false,
    };
  }

  const nowMs = Date.now();
  if (!force && nowMs - workerLastPeriodicSmartScanMs < 90_000) {
    return {
      ran: false,
      providersScanned: 0,
      lowBalanceAlerts: 0,
      outageAlerts: 0,
      pendingOrdersCount: 0,
      pendingAlertTriggered: false,
    };
  }
  workerLastPeriodicSmartScanMs = nowMs;

  let providersScanned = 0;
  let lowBalanceAlerts = 0;
  let outageAlerts = 0;

  const provRes = await env.DB.prepare('SELECT * FROM providers WHERE is_active = 1 ORDER BY id ASC').all<{
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
    last_profile_json?: string;
    last_profile_at?: string;
  }>();

  for (const prov of provRes.results) {
    if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) continue;
    providersScanned += 1;

    let profile: Record<string, unknown> | null = null;
    try {
      if (prov.last_profile_json) {
        profile = JSON.parse(prov.last_profile_json) as Record<string, unknown>;
      }
    } catch {
      profile = null;
    }

    const lastAtMs = prov.last_profile_at
      ? Date.parse(`${prov.last_profile_at.replace(' ', 'T')}Z`)
      : NaN;
    const staleWindowMs = force ? 60_000 : 10 * 60 * 1000;
    const isStale = !profile || !Number.isFinite(lastAtMs) || nowMs - lastAtMs > staleWindowMs;

    if (isStale && hasWorkerProviderAuthCredentials(prov)) {
      const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const res = await fetchAndAutoConfigureWorkerProviderProfile(prov, {
          forceAutoDetect: prov.provider_type === 'auto',
        });
        profile = res.profile as unknown as Record<string, unknown>;
        await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
          .bind(JSON.stringify(res.profile), res.profile.fetched_at || nowTs, prov.id)
          .run()
          .catch(() => null);
      } catch (err) {
        const msg = (err as Error)?.message || 'تعذر الاتصال بالمزود';
        const kind = isProviderRateLimitError(err)
          ? 'rate_limit'
          : classifyWorkerProviderErrorIssueKind('', msg);
        const failedProfile = {
          status: 'ERROR',
          balance: null,
          currency: '',
          user_display: '',
          email: '',
          raw_user: null,
          fetched_at: nowTs,
          ok: false,
          error: msg,
        };
        profile = failedProfile;
        await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
          .bind(JSON.stringify(failedProfile), nowTs, prov.id)
          .run()
          .catch(() => null);
        if (
          await notifyWorkerProviderIssueAlert(env, {
            providerId: prov.id,
            providerName: prov.name,
            issueKind: kind,
            reason: msg,
          })
        ) {
          outageAlerts += 1;
        }
        continue;
      }
    }

    if (profile) {
      if (profile.ok === false) {
        const errMsg = String(profile.error || 'حالة المزود غير متصلة');
        const kind = classifyWorkerProviderErrorIssueKind('', errMsg);
        if (
          await notifyWorkerProviderIssueAlert(env, {
            providerId: prov.id,
            providerName: prov.name,
            issueKind: kind,
            reason: errMsg,
          })
        ) {
          outageAlerts += 1;
        }
      } else if (profile.balance !== null && profile.balance !== undefined) {
        const bal = Number(profile.balance);
        if (Number.isFinite(bal) && bal < cfg.low_balance_threshold_usd) {
          if (
            await notifyWorkerLowProviderBalance(env, {
              providerId: prov.id,
              providerName: prov.name,
              balance: bal,
              currency: String(profile.currency || 'USD'),
            })
          ) {
            lowBalanceAlerts += 1;
          }
        }
      }
    }
  }

  const pendingCheck = await checkAndNotifyWorkerPendingOrders(env, { skipCooldown: force });

  return {
    ran: true,
    providersScanned,
    lowBalanceAlerts,
    outageAlerts,
    pendingOrdersCount: pendingCheck.pendingCount,
    pendingAlertTriggered: pendingCheck.alerted,
  };
}

async function getOrCreateWorkerUserTelegramLinkToken(env: Env, userId: number): Promise<string> {
  const row = await env.DB.prepare('SELECT telegram_link_token FROM users WHERE id = ?')
    .bind(userId)
    .first<{ telegram_link_token: string }>();
  const existing = String(row?.telegram_link_token || '').trim();
  if (existing && /^[a-f0-9]{16,48}$/i.test(existing)) {
    return existing;
  }
  const fresh = randomHex(12);
  await env.DB.prepare('UPDATE users SET telegram_link_token = ? WHERE id = ?').bind(fresh, userId).run();
  return fresh;
}

async function syncWorkerUserTelegramLinkFromUpdates(
  env: Env,
  userId: number
): Promise<{ linked: boolean; chat_id?: string; username?: string; error?: string }> {
  const cfg = await getWorkerSmartAlertsConfig(env);
  if (!cfg.bot_token) {
    return { linked: false, error: 'لم يتم إعداد بوت تيليجرام من قبل الإدارة بعد' };
  }

  const userRow = await env.DB.prepare(
    'SELECT id, telegram_link_token, telegram_chat_id, telegram_username FROM users WHERE id = ?'
  )
    .bind(userId)
    .first<{
      id: number;
      telegram_link_token: string;
      telegram_chat_id: string;
      telegram_username: string;
    }>();

  if (!userRow) return { linked: false, error: 'الحساب غير موجود' };
  const token = String(userRow.telegram_link_token || '').trim();
  if (!token) {
    return { linked: false, error: 'يرجى توليد رابط الربط وفتحه في تيليجرام أولاً' };
  }

  try {
    const tgUrl = `${WORKER_TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(cfg.bot_token)}/getUpdates?limit=100`;
    const res = await fetchWithWorkerTimeout(tgUrl, { method: 'GET' }, 8000);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: Array<{
        message?: {
          text?: string;
          chat?: { id?: number | string };
          from?: { username?: string };
        };
      }>;
    };
    if (!res.ok || !data?.ok || !Array.isArray(data.result)) {
      return {
        linked: false,
        error: data?.description || 'تعذر قراءة تحديثات البوت من تيليجرام',
      };
    }

    const expectedNeedle = `link_${token}`;
    for (let i = data.result.length - 1; i >= 0; i -= 1) {
      const msg = data.result[i]?.message;
      const text = String(msg?.text || '').trim();
      const chatId = msg?.chat?.id !== undefined ? String(msg.chat.id).trim() : '';
      if (text.includes(expectedNeedle) && isValidWorkerTelegramChatId(chatId)) {
        const tgUsername = sanitizeWorkerBotUsername(msg?.from?.username || '');
        await env.DB.prepare(
          `UPDATE users
           SET telegram_chat_id = ?, telegram_username = ?, telegram_link_token = '', telegram_notify_enabled = 1
           WHERE id = ?`
        )
          .bind(chatId, tgUsername, userId)
          .run();

        await sendWorkerTelegramMessage(
          cfg.bot_token,
          chatId,
          '✅ تم ربط حسابك في JOZEF CARD بنجاح! ستصلك إشعارات حالة طلباتك هنا فورياً.'
        );
        return { linked: true, chat_id: chatId, username: tgUsername };
      }
    }

    return {
      linked: false,
      error: 'لم يتم العثور على رسالة الربط بعد. افتح رابط البوت واضغط Start ثم أعد المحاولة.',
    };
  } catch (err) {
    return { linked: false, error: (err as Error)?.message || 'تعذر الاتصال بتيليجرام' };
  }
}

async function getWorkerSmartAlertsSummaryStats(env: Env) {
  const cfg = await getWorkerSmartAlertsConfig(env);
  const mins = Math.max(1, Math.round(cfg.pending_orders_minutes || 5));
  const [sentRow, failedRow, staleRow] = await Promise.all([
    env.DB.prepare(
      "SELECT COUNT(*) as cnt FROM smart_alert_logs WHERE status = 'sent' AND created_at >= datetime('now', '-24 hours')"
    ).first<{ cnt: number }>(),
    env.DB.prepare(
      "SELECT COUNT(*) as cnt FROM smart_alert_logs WHERE status = 'failed' AND created_at >= datetime('now', '-24 hours')"
    ).first<{ cnt: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM orders
       WHERE status IN ('pending', 'processing') AND created_at <= datetime('now', ?)`
    )
      .bind(`-${mins} minutes`)
      .first<{ cnt: number }>(),
  ]);

  return {
    sent_24h: Number(sentRow?.cnt || 0),
    failed_24h: Number(failedRow?.cnt || 0),
    stale_pending_orders: Number(staleRow?.cnt || 0),
  };
}

async function listWorkerSmartAlertLogs(env: Env, limit = 60): Promise<WorkerSmartAlertLogRow[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const res = await env.DB.prepare('SELECT * FROM smart_alert_logs ORDER BY id DESC LIMIT ?')
    .bind(safeLimit)
    .all<WorkerSmartAlertLogRow>();
  return res.results;
}

// ==================== AUTO-DEPOSIT SANDBOX & DRY-RUN ENGINE ====================
const WORKER_AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY = 'auto_deposit_sandbox_json';

interface WorkerSamTransaction {
  id: string;
  transactionRef: string;
  amount: number;
  currency: string;
  direction: string;
  type: string;
  counterparty: string;
  description: string;
  status: string;
  occurredAt?: string;
  raw: Record<string, unknown>;
}

interface WorkerAutoDepositSandboxConfig {
  enabled: boolean;
  updated_at: string;
}

interface WorkerAutoDepositAuditSnapshot {
  balanceBefore: number;
  balanceAfter: number;
  realBalanceBefore: number;
  realBalanceAfter: number;
  grossAmountUsd: number;
  localAmount: number;
  currency: string;
  rateUsed: number;
  feePercent: number;
  feeAmountUsd: number;
  netAmountUsd: number;
  discountAppliedUsd: number;
  totalCreditUsd: number;
}

interface WorkerAutoDepositVerifyResult {
  ok: boolean;
  status: number;
  verified?: boolean;
  code: string;
  message: string;
  reasonText?: string;
  isTest: boolean;
  deposit?: Record<string, unknown> | null;
  transaction?: Record<string, unknown> | null;
  user?: Awaited<ReturnType<typeof sanitizeWorkerUser>> | null;
  audit: WorkerAutoDepositAuditSnapshot;
  inspection?: {
    reasonCode: string;
    reasonText: string;
    txCount: number;
  };
}

interface WorkerSandboxSuiteStepResult {
  id: string;
  name_ar: string;
  name_en: string;
  passed: boolean;
  duration_ms: number;
  inputs: Record<string, unknown>;
  audit: WorkerAutoDepositAuditSnapshot;
  reason: string;
  assertions: Array<{ label: string; passed: boolean; expected?: string; actual?: string }>;
}

interface WorkerSandboxSuiteReport {
  run_id: number;
  passed: boolean;
  provider: string;
  method_id: number | null;
  method_name: string;
  target_user_id: number;
  target_username: string;
  overall_status: 'passed' | 'failed';
  passed_count: number;
  failed_count: number;
  duration_ms: number;
  created_at: string;
  steps: WorkerSandboxSuiteStepResult[];
}

type WorkerIncomingTxFetcher = (params: {
  token: string;
  provider: string;
  identifier: string;
  direction?: 'in' | 'out' | 'all';
}) => Promise<WorkerSamTransaction[]>;

function isWorkerSimulationLockedInEnv(env: Env): boolean {
  const raw = String(env.AUTO_DEPOSIT_SIMULATION_LOCKED || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function isWorkerEnvForceSimulationEnabled(env: Env): boolean {
  const raw = String(env.AUTO_DEPOSIT_SIMULATION_MODE || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

async function getWorkerAutoDepositSandboxConfig(env: Env): Promise<
  WorkerAutoDepositSandboxConfig & {
    env_forced: boolean;
    env_locked: boolean;
    is_production: boolean;
  }
> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
    .bind(WORKER_AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY)
    .first<{ value: string }>();

  let storedEnabled = false;
  let updatedAt = '';
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value) as Partial<WorkerAutoDepositSandboxConfig>;
      storedEnabled = Boolean(parsed.enabled);
      updatedAt = String(parsed.updated_at || '');
    } catch {
      storedEnabled = false;
    }
  }

  const envForced = isWorkerEnvForceSimulationEnabled(env);
  const envLocked = isWorkerSimulationLockedInEnv(env);
  const isProd = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';

  return {
    enabled: envForced || (!envLocked && storedEnabled),
    updated_at: updatedAt,
    env_forced: envForced,
    env_locked: envLocked,
    is_production: isProd,
  };
}

async function saveWorkerAutoDepositSandboxConfig(env: Env, enabled: boolean) {
  if (enabled && isWorkerSimulationLockedInEnv(env)) {
    throw new Error('وضع المحاكاة مقفل عبر متغير البيئة AUTO_DEPOSIT_SIMULATION_LOCKED');
  }
  const next: WorkerAutoDepositSandboxConfig = {
    enabled: Boolean(enabled),
    updated_at: new Date().toISOString(),
  };
  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind(WORKER_AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY, JSON.stringify(next))
    .run();
  return getWorkerAutoDepositSandboxConfig(env);
}

async function readWorkerUserBalances(
  env: Env,
  userId: number
): Promise<{ balanceUsd: number; sandboxBalanceUsd: number }> {
  const row = await env.DB.prepare(
    'SELECT balance_usd, COALESCE(sandbox_balance_usd, 0) as sandbox_balance_usd FROM users WHERE id = ?'
  )
    .bind(userId)
    .first<{ balance_usd?: number; sandbox_balance_usd?: number }>();
  return {
    balanceUsd: roundWorkerDecimal(Number(row?.balance_usd || 0), 4),
    sandboxBalanceUsd: roundWorkerDecimal(Number(row?.sandbox_balance_usd || 0), 4),
  };
}

async function processWorkerAutoDepositTransactionVerification(
  env: Env,
  params: {
    userId: number;
    methodRow: Record<string, unknown> | null;
    referenceCodeRaw: unknown;
    localAmountInput?: unknown;
    usdAmountInput?: unknown;
    currencyCodeInput?: unknown;
    customFields?: Record<string, unknown>;
    note?: string;
    proofUrl?: string;
    routeTag?: string;
    dryRun?: boolean;
    sandboxTransactions?: WorkerSamTransaction[];
    incomingTransactionsFetcher?: WorkerIncomingTxFetcher;
  }
): Promise<WorkerAutoDepositVerifyResult> {
  const dryRun = Boolean(params.dryRun);
  const routeTag = params.routeTag || (dryRun ? 'SANDBOX /auto-deposit' : 'POST /api/deposits/verify');
  const methodRow = params.methodRow;
  const methodId = Number(methodRow?.id || 0);
  const initialBalances = await readWorkerUserBalances(env, params.userId);

  const emptyAudit = (partial?: Partial<WorkerAutoDepositAuditSnapshot>): WorkerAutoDepositAuditSnapshot => ({
    balanceBefore: dryRun ? initialBalances.sandboxBalanceUsd : initialBalances.balanceUsd,
    balanceAfter: dryRun ? initialBalances.sandboxBalanceUsd : initialBalances.balanceUsd,
    realBalanceBefore: initialBalances.balanceUsd,
    realBalanceAfter: initialBalances.balanceUsd,
    grossAmountUsd: 0,
    localAmount: 0,
    currency: String(methodRow?.currency_code || params.currencyCodeInput || 'USD').trim().toUpperCase() || 'USD',
    rateUsed: 1,
    feePercent: roundWorkerDecimal(parseWorkerDecimal(methodRow?.fee_percent ?? 0), 4),
    feeAmountUsd: 0,
    netAmountUsd: 0,
    discountAppliedUsd: 0,
    totalCreditUsd: 0,
    ...partial,
  });

  if (methodRow && Number(methodRow.is_active ?? 1) !== 1) {
    return {
      ok: false,
      status: 400,
      code: 'METHOD_INACTIVE',
      message: 'وسيلة الإيداع غير متاحة حالياً',
      reasonText: 'وسيلة الإيداع معطّلة (is_active = 0)',
      isTest: dryRun,
      audit: emptyAudit(),
    };
  }

  if (methodRow && String(methodRow.sam_verify_mode || 'both').trim().toLowerCase() === 'invoice') {
    return {
      ok: false,
      status: 400,
      code: 'INVOICE_ONLY_METHOD',
      message: 'هذه الوسيلة مخصصة للدفع عبر رابط الفاتورة فقط',
      reasonText: 'sam_verify_mode = invoice لا يقبل التحقق برقم العملية',
      isTest: dryRun,
      audit: emptyAudit(),
    };
  }

  const referenceCode = normalizeWorkerSamTransactionRef(params.referenceCodeRaw).slice(0, 120);
  if (!referenceCode) {
    return {
      ok: false,
      status: 400,
      code: 'MISSING_REFERENCE',
      message: 'يرجى إدخال رقم العملية / المرجع للتحقق',
      reasonText: 'رقم العملية / المرجع فارغ',
      isTest: dryRun,
      audit: emptyAudit(),
    };
  }

  const depositCurrency =
    String(methodRow?.currency_code || params.currencyCodeInput || 'USD')
      .trim()
      .toUpperCase() || 'USD';
  const rateUsed = await resolveWorkerCurrencyRate(env, depositCurrency);

  const rawLocal = params.localAmountInput !== undefined ? parseWorkerDecimal(params.localAmountInput) : 0;
  const rawUsd = params.usdAmountInput !== undefined ? parseWorkerDecimal(params.usdAmountInput) : 0;

  let localAmount = 0;
  let grossAmountUsd = 0;
  if (Number.isFinite(rawLocal) && rawLocal > 0) {
    localAmount = roundWorkerDecimal(rawLocal, 4);
    grossAmountUsd = roundWorkerDecimal(localAmount / rateUsed, 4);
  } else if (Number.isFinite(rawUsd) && rawUsd > 0) {
    grossAmountUsd = roundWorkerDecimal(rawUsd, 4);
    localAmount = roundWorkerDecimal(grossAmountUsd * rateUsed, 4);
  }

  if (!Number.isFinite(localAmount) || localAmount <= 0 || !Number.isFinite(grossAmountUsd) || grossAmountUsd <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_AMOUNT',
      message: 'يرجى إدخال المبلغ المحوّل بشكل صحيح',
      reasonText: 'المبلغ المحوّل يجب أن يكون أكبر من صفر',
      isTest: dryRun,
      audit: emptyAudit({ currency: depositCurrency, rateUsed }),
    };
  }

  const minAmt = methodRow ? Number(methodRow.min_amount_usd || 0.01) : 0.01;
  const maxAmt = methodRow ? Math.max(minAmt, Number(methodRow.max_amount_usd || 50000)) : 50000;
  if (grossAmountUsd < minAmt || grossAmountUsd > maxAmt) {
    return {
      ok: false,
      status: 400,
      code: 'AMOUNT_OUT_OF_RANGE',
      message: `المبلغ المقابل بالدولار يجب أن يكون بين $${minAmt} و $${maxAmt}`,
      reasonText: `المبلغ المكافئ ($${grossAmountUsd}) خارج النطاق المسموح ($${minAmt} – $${maxAmt})`,
      isTest: dryRun,
      audit: emptyAudit({ currency: depositCurrency, rateUsed, localAmount, grossAmountUsd }),
    };
  }

  const customFieldsRaw =
    params.customFields && typeof params.customFields === 'object' ? params.customFields : {};
  const cleanedCustomFields: Record<string, string> = {};

  if (methodRow) {
    let reqFields: Array<{ key?: string; label?: string; type?: string; required?: boolean }> = [];
    try {
      const parsed = JSON.parse(String(methodRow.required_fields_json || '[]'));
      if (Array.isArray(parsed)) reqFields = parsed;
    } catch {
      reqFields = [];
    }
    for (const f of reqFields) {
      const fKey = String(f.key || f.label || '').trim();
      const fLabel = String(f.label || f.key || '').trim();
      if (!fKey && !fLabel) continue;
      const rawVal =
        customFieldsRaw[fLabel] !== undefined
          ? customFieldsRaw[fLabel]
          : customFieldsRaw[fKey] !== undefined
            ? customFieldsRaw[fKey]
            : '';
      const valStr = String(rawVal ?? '').trim().slice(0, 600);
      if (f.required !== false && !valStr) {
        return {
          ok: false,
          status: 400,
          code: 'MISSING_REQUIRED_FIELD',
          message: `يرجى تعبئة الحقل المطلوب: ${fLabel || fKey}`,
          reasonText: `الحقل المطلوب مفقود: ${fLabel || fKey}`,
          isTest: dryRun,
          audit: emptyAudit({ currency: depositCurrency, rateUsed, localAmount, grossAmountUsd }),
        };
      }
      if (valStr && String(f.type || '').toLowerCase() === 'image' && !isSafeWorkerImageOrDataUrl(valStr)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_FIELD_IMAGE',
          message: `رابط الصورة للحقل (${fLabel || fKey}) غير صالح`,
          reasonText: `صيغة صورة الحقل (${fLabel || fKey}) غير صالحة`,
          isTest: dryRun,
          audit: emptyAudit({ currency: depositCurrency, rateUsed, localAmount, grossAmountUsd }),
        };
      }
      if (valStr) {
        cleanedCustomFields[fLabel || fKey] = valStr;
      }
    }
  }
  for (const [k, v] of Object.entries(customFieldsRaw)) {
    const cleanKey = String(k || '').trim().slice(0, 120);
    const cleanVal = String(v ?? '').trim().slice(0, 600);
    if (cleanKey && cleanVal && !Object.prototype.hasOwnProperty.call(cleanedCustomFields, cleanKey)) {
      cleanedCustomFields[cleanKey] = cleanVal;
    }
  }

  const commission = calculateWorkerDepositCommission({
    grossAmountUsd,
    feePercent: parseWorkerDecimal(methodRow?.fee_percent ?? 0),
    discountEnabled: Number(methodRow?.discount_enabled ?? 0),
    discountPercent: parseWorkerDecimal(methodRow?.discount_percent ?? 0),
  });

  const baseAudit = emptyAudit({
    currency: depositCurrency,
    rateUsed,
    localAmount,
    grossAmountUsd: commission.grossAmountUsd,
    feePercent: commission.feePercent,
    feeAmountUsd: commission.feeAmountUsd,
    netAmountUsd: commission.netAmountUsd,
    discountAppliedUsd: commission.discountAppliedUsd,
    totalCreditUsd: commission.totalCreditUsd,
  });

  if (commission.netAmountUsd <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'NET_AMOUNT_NON_POSITIVE',
      message: 'صافي المبلغ بعد احتساب العمولة يجب أن يكون أكبر من صفر',
      reasonText: 'صافي المبلغ بعد خصم العمولة يساوي صفراً أو أقل',
      isTest: dryRun,
      audit: baseAudit,
    };
  }

  const creds = await resolveWorkerSamCredentials(env, methodRow);
  const effectiveToken = creds.token || (dryRun ? 'SANDBOX_DRY_RUN_TOKEN' : '');
  const effectiveWalletId = creds.walletId || (dryRun ? `sandbox-${creds.provider}-wallet` : '');

  if (await hasExistingWorkerVerifiedDeposit(env, { referenceCode, methodId, isTest: dryRun })) {
    recordWorkerSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: effectiveWalletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'duplicate',
      reasonCode: 'ALREADY_VERIFIED',
      reasonText: `رقم العملية ${referenceCode} مستخدم ومقفل مسبقاً في verified_deposit_transactions${dryRun ? ' [SANDBOX]' : ''}`,
    });
    return {
      ok: false,
      status: 409,
      code: 'ALREADY_VERIFIED',
      message: 'تم التحقق من رقم العملية هذا واستخدامه مسبقاً',
      reasonText: `منع التكرار (Idempotency): رقم العملية ${referenceCode} مقفل ومُعتمد مسبقاً`,
      isTest: dryRun,
      audit: baseAudit,
    };
  }

  if (!dryRun && (!effectiveToken || !effectiveWalletId)) {
    recordWorkerSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: creds.walletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'error',
      reasonCode: 'MISSING_CREDENTIALS',
      reasonText: !creds.token
        ? 'رمز Sam API Token غير مهيأ لهذه الوسيلة أو في الإعدادات'
        : 'معرف محفظة Sam API غير مهيأ لهذه الوسيلة',
    });
    return {
      ok: false,
      status: 400,
      code: 'MISSING_CREDENTIALS',
      message: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR,
      reasonText: 'بيانات ربط Sam API مفقودة في الوسيلة',
      isTest: false,
      audit: baseAudit,
    };
  }

  const fetcher: WorkerIncomingTxFetcher =
    params.incomingTransactionsFetcher ||
    (dryRun
      ? async () => (Array.isArray(params.sandboxTransactions) ? params.sandboxTransactions : [])
      : fetchWorkerSamIncomingTransactions);

  try {
    const txs = await fetcher({
      token: effectiveToken,
      provider: creds.provider,
      identifier: effectiveWalletId,
      direction: 'in',
    });

    const inspection = inspectWorkerSamTransactionMatch(txs, referenceCode, localAmount, depositCurrency);
    if (!inspection.matched) {
      recordWorkerSamVerifyDiagnostic({
        route: routeTag,
        provider: creds.provider,
        identifier: effectiveWalletId,
        methodId,
        transactionRef: referenceCode,
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'failed',
        reasonCode: inspection.reasonCode,
        reasonText: `${inspection.reasonText}${dryRun ? ' [SANDBOX]' : ''}`,
        txCount: inspection.txCount,
      });
      return {
        ok: false,
        status: 400,
        code: inspection.reasonCode,
        message: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR,
        reasonText: inspection.reasonText,
        isTest: dryRun,
        audit: baseAudit,
        inspection: {
          reasonCode: inspection.reasonCode,
          reasonText: inspection.reasonText,
          txCount: inspection.txCount,
        },
      };
    }

    const matched = inspection.matched;
    const finalTxId =
      normalizeWorkerSamTransactionRef(matched.id || matched.transactionRef || referenceCode) || referenceCode;

    if (await hasExistingWorkerVerifiedDeposit(env, { referenceCode, samTxId: finalTxId, methodId, isTest: dryRun })) {
      recordWorkerSamVerifyDiagnostic({
        route: routeTag,
        provider: creds.provider,
        identifier: effectiveWalletId,
        methodId,
        transactionRef: referenceCode,
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'duplicate',
        reasonCode: 'ALREADY_VERIFIED',
        reasonText: `الحوالة ${finalTxId} مستخدمة ومقفلة مسبقاً${dryRun ? ' [SANDBOX]' : ''}`,
        txCount: inspection.txCount,
      });
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_VERIFIED',
        message: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً',
        reasonText: `الحوالة ${finalTxId} مقفلة ومعتمدة مسبقاً`,
        isTest: dryRun,
        audit: baseAudit,
      };
    }

    const paymentMethodName = String(
      methodRow?.name_ar || methodRow?.name_en || (creds.provider === 'syriatel' ? 'سيرياتيل كاش' : 'شام كاش')
    )
      .trim()
      .slice(0, 120);
    const customFieldsJson = JSON.stringify(cleanedCustomFields);
    const proofUrl = String(params.proofUrl || '').trim();
    const noteText =
      String(params.note || '').trim().slice(0, 300) ||
      (dryRun ? 'محاكاة إيداع تلقائي تجريبي (Sandbox)' : 'تحقق تلقائي فوري من الحوالة');
    const totalCreditUsd = commission.totalCreditUsd;
    const dbMethodIdOrNull = methodId > 0 ? methodId : null;
    if (methodId > 0) {
      await syncWorkerPaymentToDepositMethod(env, methodId);
    }
    const samStatusValue = dryRun ? 'sandbox_paid' : 'paid';
    const isTestInt = dryRun ? 1 : 0;

    const beforeInsideBatch = await readWorkerUserBalances(env, params.userId);

    const balanceStmt = dryRun
      ? env.DB.prepare(
          'UPDATE users SET sandbox_balance_usd = ROUND(COALESCE(sandbox_balance_usd, 0) + ?, 4) WHERE id = ?'
        ).bind(totalCreditUsd, params.userId)
      : env.DB.prepare(
          `UPDATE users
           SET
             balance_usd = ROUND(balance_usd + MAX(0.0, ?1 - MIN(MAX(0.0, COALESCE(debit_balance_usd, 0)), ?1)), 4),
             debit_balance_usd = ROUND(MAX(0.0, COALESCE(debit_balance_usd, 0) - MIN(MAX(0.0, COALESCE(debit_balance_usd, 0)), ?1)), 4)
           WHERE id = ?2`
        ).bind(totalCreditUsd, params.userId);

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO verified_deposit_transactions (
          transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
          original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status, is_test
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'verified', ?)`
      ).bind(
        referenceCode,
        finalTxId,
        methodId,
        params.userId,
        localAmount,
        depositCurrency,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.netAmountUsd,
        isTestInt
      ),
      env.DB.prepare(
        `INSERT INTO deposits (
          user_id, deposit_method_id, payment_method, amount_usd, fee_percent, fee_amount_usd,
          gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status,
          reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status, is_test, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, datetime('now'))`
      ).bind(
        params.userId,
        dbMethodIdOrNull,
        paymentMethodName,
        commission.netAmountUsd,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.grossAmountUsd,
        depositCurrency,
        localAmount,
        rateUsed,
        finalTxId,
        samStatusValue,
        referenceCode,
        noteText,
        proofUrl,
        customFieldsJson,
        commission.discountAppliedUsd,
        isTestInt
      ),
      env.DB.prepare(
        `INSERT INTO wallet_transactions (
          user_id, type, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd,
          deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status,
          payment_method, reference_code, status, note, deposit_id, proof_url,
          custom_fields_json, discount_applied_usd, is_test
        ) VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, (SELECT MAX(id) FROM deposits WHERE user_id = ? AND sam_tx_id = ? AND COALESCE(is_test, 0) = ?), ?, ?, ?, ?)`
      ).bind(
        params.userId,
        commission.netAmountUsd,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.grossAmountUsd,
        depositCurrency,
        localAmount,
        rateUsed,
        finalTxId,
        samStatusValue,
        paymentMethodName,
        referenceCode,
        noteText,
        params.userId,
        finalTxId,
        isTestInt,
        proofUrl,
        customFieldsJson,
        commission.discountAppliedUsd,
        isTestInt
      ),
      env.DB.prepare(
        `UPDATE deposits
         SET wallet_tx_id = (SELECT MAX(id) FROM wallet_transactions WHERE user_id = ?1 AND sam_tx_id = ?2 AND COALESCE(is_test, 0) = ?3)
         WHERE id = (SELECT MAX(id) FROM deposits WHERE user_id = ?1 AND sam_tx_id = ?2 AND COALESCE(is_test, 0) = ?3)`
      ).bind(params.userId, finalTxId, isTestInt),
      env.DB.prepare(
        `UPDATE verified_deposit_transactions
         SET deposit_id = (SELECT MAX(id) FROM deposits WHERE user_id = ?1 AND sam_tx_id = ?2 AND COALESCE(is_test, 0) = ?3)
         WHERE transaction_ref = ?4 AND deposit_method_id = ?5 AND COALESCE(is_test, 0) = ?3`
      ).bind(params.userId, finalTxId, isTestInt, referenceCode, methodId),
      balanceStmt,
      env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read, is_test) VALUES (?, ?, ?, 0, ?)').bind(
        params.userId,
        dryRun ? '[محاكاة] تمت إضافة الرصيد التجريبي ✅' : 'تمت إضافة الرصيد بنجاح ✅',
        `${dryRun ? '[SANDBOX] ' : ''}تم تأكيد الحوالة (${referenceCode}) عبر ${paymentMethodName} وإضافة $${formatWorkerUsdText(totalCreditUsd)} إلى ${dryRun ? 'الرصيد التجريبي المعزول' : 'رصيدك'} بنجاح${commission.feePercent > 0 ? ` (بعد خصم عمولة ${commission.feePercent}%)` : ''}.`,
        isTestInt
      ),
    ]);

    const afterBalances = await readWorkerUserBalances(env, params.userId);
    const finalAudit: WorkerAutoDepositAuditSnapshot = {
      balanceBefore: dryRun ? beforeInsideBatch.sandboxBalanceUsd : beforeInsideBatch.balanceUsd,
      balanceAfter: dryRun ? afterBalances.sandboxBalanceUsd : afterBalances.balanceUsd,
      realBalanceBefore: beforeInsideBatch.balanceUsd,
      realBalanceAfter: afterBalances.balanceUsd,
      grossAmountUsd: commission.grossAmountUsd,
      localAmount,
      currency: depositCurrency,
      rateUsed,
      feePercent: commission.feePercent,
      feeAmountUsd: commission.feeAmountUsd,
      netAmountUsd: commission.netAmountUsd,
      discountAppliedUsd: commission.discountAppliedUsd,
      totalCreditUsd,
    };

    recordWorkerSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: effectiveWalletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'matched',
      reasonCode: dryRun ? 'SANDBOX_MATCHED' : 'MATCHED',
      reasonText: `${inspection.reasonText}${dryRun ? ' [SANDBOX]' : ''}`,
      txCount: inspection.txCount,
      netAmountUsd: totalCreditUsd,
    });

    const [deposit, tx, updatedUser] = await Promise.all([
      env.DB.prepare(
        "SELECT * FROM deposits WHERE user_id = ? AND sam_tx_id = ? AND COALESCE(is_test, 0) = ? AND status = 'approved' ORDER BY id DESC LIMIT 1"
      )
        .bind(params.userId, finalTxId, isTestInt)
        .first<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT * FROM wallet_transactions WHERE user_id = ? AND sam_tx_id = ? AND COALESCE(is_test, 0) = ? AND status = 'approved' ORDER BY id DESC LIMIT 1"
      )
        .bind(params.userId, finalTxId, isTestInt)
        .first<Record<string, unknown>>(),
      env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(params.userId).first<WorkerUserRow>(),
    ]);

    return {
      ok: true,
      status: 201,
      verified: true,
      code: dryRun ? 'SANDBOX_MATCHED' : 'MATCHED',
      message: WORKER_PUBLIC_DEPOSIT_VERIFIED_AR,
      reasonText: inspection.reasonText,
      isTest: dryRun,
      deposit,
      transaction: tx,
      user: updatedUser ? await sanitizeWorkerUser(updatedUser, env) : null,
      audit: finalAudit,
      inspection: {
        reasonCode: inspection.reasonCode,
        reasonText: inspection.reasonText,
        txCount: inspection.txCount,
      },
    };
  } catch (err) {
    if (isWorkerUniqueConstraintError(err)) {
      recordWorkerSamVerifyDiagnostic({
        route: routeTag,
        provider: creds.provider,
        identifier: effectiveWalletId,
        methodId,
        transactionRef: referenceCode,
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'duplicate',
        reasonCode: 'UNIQUE_CONSTRAINT',
        reasonText: `محاولة إعادة استخدام حوالة مقفلة مسبقاً (D1 unique constraint)${dryRun ? ' [SANDBOX]' : ''}`,
      });
      return {
        ok: false,
        status: 409,
        code: 'UNIQUE_CONSTRAINT',
        message: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً',
        reasonText: 'منع التكرار عبر قيد UNIQUE في قاعدة البيانات',
        isTest: dryRun,
        audit: baseAudit,
      };
    }
    const diag = toWorkerSamDiagnosticError(err);
    recordWorkerSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: effectiveWalletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'error',
      reasonCode: diag.code,
      reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
      samStatus: diag.status,
      samCode: diag.code,
    });
    return {
      ok: false,
      status: 400,
      code: diag.code,
      message: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR,
      reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
      isTest: dryRun,
      audit: baseAudit,
    };
  }
}

function buildWorkerSandboxPresetMethod(presetKey: 'syriatel' | 'shamcash'): Record<string, unknown> {
  if (presetKey === 'syriatel') {
    return {
      id: 0,
      name_ar: 'سيريتل كاش (محاكاة)',
      name_en: 'Syriatel Cash (Sandbox)',
      deposit_type: 'automatic',
      currency_code: 'SYP',
      min_amount_usd: 1,
      max_amount_usd: 50000,
      fee_percent: 2,
      discount_enabled: 0,
      discount_percent: 0,
      sam_provider: 'syriatel',
      sam_wallet_id: '0999000000',
      sam_verify_mode: 'transaction',
      required_fields_json: JSON.stringify([
        { key: 'sender_phone', label: 'رقم المرسل (سيريتل)', type: 'text', required: true },
      ]),
      is_active: 1,
    };
  }
  return {
    id: 0,
    name_ar: 'شام كاش (محاكاة)',
    name_en: 'Sham Cash (Sandbox)',
    deposit_type: 'automatic',
    currency_code: 'USD',
    min_amount_usd: 1,
    max_amount_usd: 50000,
    fee_percent: 1.5,
    discount_enabled: 0,
    discount_percent: 0,
    sam_provider: 'shamcash',
    sam_wallet_id: 'sham_sandbox_wallet_01',
    sam_verify_mode: 'transaction',
    required_fields_json: JSON.stringify([
      { key: 'sender_account', label: 'حساب/اسم المرسل (شام كاش)', type: 'text', required: true },
    ]),
    is_active: 1,
  };
}

async function resolveWorkerSandboxTargetMethod(
  env: Env,
  params: { methodId?: number; providerPreset?: string }
): Promise<Record<string, unknown>> {
  const idNum = Number(params.methodId || 0);
  if (idNum > 0) {
    const row = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?')
      .bind(idNum)
      .first<Record<string, unknown>>();
    if (row) return row;
  }
  const preset = String(params.providerPreset || '').trim().toLowerCase();
  if (preset === 'syriatel') return buildWorkerSandboxPresetMethod('syriatel');
  if (preset === 'shamcash') return buildWorkerSandboxPresetMethod('shamcash');

  const autoRow = await env.DB.prepare(
    "SELECT * FROM payment_methods WHERE deposit_type = 'automatic' AND is_active = 1 ORDER BY id ASC LIMIT 1"
  ).first<Record<string, unknown>>();
  if (autoRow) return autoRow;

  return buildWorkerSandboxPresetMethod('shamcash');
}

function makeWorkerSandboxIncomingTx(params: {
  referenceCode: string;
  amount: number;
  currency: string;
  sender?: string;
  direction?: string;
  status?: string;
}): WorkerSamTransaction {
  const nowIso = new Date().toISOString();
  return {
    id: params.referenceCode,
    transactionRef: params.referenceCode,
    amount: params.amount,
    currency: params.currency,
    direction: params.direction ?? 'in',
    type: 'credit',
    counterparty: params.sender || 'sandbox-sender',
    description: 'Simulated incoming transfer (Dry-Run)',
    status: params.status ?? 'completed',
    occurredAt: nowIso,
    raw: {
      id: params.referenceCode,
      transactionRef: params.referenceCode,
      amount: params.amount,
      currency: params.currency,
      simulated: true,
    },
  };
}

function buildWorkerDefaultRequiredInputs(methodRow: Record<string, unknown>, senderOverride?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const defaultSender =
    senderOverride ||
    (String(methodRow.sam_provider || '').toLowerCase() === 'syriatel' ? '0933123456' : 'sham_sender_demo');
  try {
    const parsed = JSON.parse(String(methodRow.required_fields_json || '[]'));
    if (Array.isArray(parsed)) {
      for (const f of parsed) {
        const label = String(f.label || f.key || '').trim();
        if (label) {
          out[label] = defaultSender;
        }
      }
    }
  } catch {
    // ignore
  }
  if (Object.keys(out).length === 0) {
    out['حساب المرسل'] = defaultSender;
  }
  return out;
}

async function simulateWorkerSingleAutoDeposit(
  env: Env,
  params: {
    userId: number;
    methodId?: number;
    providerPreset?: string;
    referenceCode: string;
    localAmount?: number;
    usdAmount?: number;
    sender?: string;
    customFields?: Record<string, unknown>;
    outcomeMode?: 'match' | 'missing_ref' | 'amount_mismatch' | 'currency_mismatch' | 'outgoing_dir' | 'duplicate_only';
  }
): Promise<WorkerAutoDepositVerifyResult> {
  const methodRow = await resolveWorkerSandboxTargetMethod(env, {
    methodId: params.methodId,
    providerPreset: params.providerPreset,
  });
  const effectiveMethod: Record<string, unknown> = {
    ...methodRow,
    sam_verify_mode:
      String(methodRow.sam_verify_mode || 'both') === 'invoice' ? 'both' : methodRow.sam_verify_mode || 'both',
  };

  const depCurrency = String(effectiveMethod.currency_code || 'USD').trim().toUpperCase() || 'USD';
  const rate = await resolveWorkerCurrencyRate(env, depCurrency);
  const localAmt =
    params.localAmount && params.localAmount > 0
      ? roundWorkerDecimal(params.localAmount, 4)
      : params.usdAmount && params.usdAmount > 0
        ? roundWorkerDecimal(params.usdAmount * rate, 4)
        : roundWorkerDecimal(10 * rate, 4);

  const outcomeMode = params.outcomeMode || 'match';
  let sandboxTxs: WorkerSamTransaction[] = [];
  if (outcomeMode === 'match' || outcomeMode === 'duplicate_only') {
    sandboxTxs = [
      makeWorkerSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: localAmt,
        currency: depCurrency,
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'amount_mismatch') {
    sandboxTxs = [
      makeWorkerSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: roundWorkerDecimal(localAmt * 0.5, 4),
        currency: depCurrency,
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'currency_mismatch') {
    const wrongCurr = depCurrency === 'EUR' ? 'GBP' : 'EUR';
    sandboxTxs = [
      makeWorkerSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: localAmt,
        currency: wrongCurr,
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'outgoing_dir') {
    sandboxTxs = [
      makeWorkerSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: localAmt,
        currency: depCurrency,
        direction: 'out',
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'missing_ref') {
    sandboxTxs = [
      makeWorkerSandboxIncomingTx({
        referenceCode: `${params.referenceCode}-OTHER`,
        amount: localAmt,
        currency: depCurrency,
        sender: params.sender,
      }),
    ];
  }

  const mergedCustom =
    params.customFields && Object.keys(params.customFields).length > 0
      ? params.customFields
      : buildWorkerDefaultRequiredInputs(effectiveMethod, params.sender);

  return processWorkerAutoDepositTransactionVerification(env, {
    userId: params.userId,
    methodRow: effectiveMethod,
    referenceCodeRaw: params.referenceCode,
    localAmountInput: localAmt,
    currencyCodeInput: depCurrency,
    customFields: mergedCustom,
    note: `محاكاة يدوية (${outcomeMode})`,
    routeTag: 'POST /api/admin/auto-deposit-sandbox/simulate',
    dryRun: true,
    sandboxTransactions: sandboxTxs,
  });
}

async function runWorkerAutoDepositTestSuite(
  env: Env,
  params: {
    triggeredByUserId: number;
    targetUserId: number;
    methodId?: number;
    providerPreset?: string;
  }
): Promise<WorkerSandboxSuiteReport> {
  const startedAt = Date.now();
  const baseMethod = await resolveWorkerSandboxTargetMethod(env, {
    methodId: params.methodId,
    providerPreset: params.providerPreset,
  });
  const effectiveMethod: Record<string, unknown> = {
    ...baseMethod,
    is_active: 1,
    sam_verify_mode:
      String(baseMethod.sam_verify_mode || 'both').toLowerCase() === 'invoice'
        ? 'both'
        : baseMethod.sam_verify_mode || 'both',
  };

  const targetUser = await env.DB.prepare('SELECT id, username FROM users WHERE id = ?')
    .bind(params.targetUserId)
    .first<{ id: number; username: string }>();
  if (!targetUser) {
    throw new Error('المستخدم المستهدف للاختبار غير موجود');
  }

  const depCurrency = String(effectiveMethod.currency_code || 'USD').trim().toUpperCase() || 'USD';
  const rate = await resolveWorkerCurrencyRate(env, depCurrency);
  const samProvider = String(effectiveMethod.sam_provider || params.providerPreset || 'shamcash').toLowerCase();
  const provTag = samProvider === 'syriatel' ? 'SYR' : 'SHAM';
  const runSeed = `${Date.now().toString().slice(-6)}-${randomHex(2).toUpperCase()}`;
  const senderDefault = samProvider === 'syriatel' ? '0933887766' : 'sham_acc_demo_99';
  const requiredInputs = buildWorkerDefaultRequiredInputs(effectiveMethod, senderDefault);

  const steps: WorkerSandboxSuiteStepResult[] = [];

  // Scenario 1: Successful New Deposit
  const s1Start = Date.now();
  const s1Ref = `SIM-${provTag}-OK-${runSeed}`;
  const minAllowedUsd = Math.max(1, Number(effectiveMethod.min_amount_usd || 1));
  const s1TargetUsd = Math.max(minAllowedUsd, 25);
  const s1LocalAmount = roundWorkerDecimal(s1TargetUsd * rate, 4);
  const s1ExpectedCommission = calculateWorkerDepositCommission({
    grossAmountUsd: roundWorkerDecimal(s1LocalAmount / rate, 4),
    feePercent: parseWorkerDecimal(effectiveMethod.fee_percent ?? 0),
    discountEnabled: Number(effectiveMethod.discount_enabled ?? 0),
    discountPercent: parseWorkerDecimal(effectiveMethod.discount_percent ?? 0),
  });

  const s1Res = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s1Ref,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #1: إيداع جديد ناجح',
    routeTag: 'SANDBOX-SUITE #1',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({
        referenceCode: s1Ref,
        amount: s1LocalAmount,
        currency: depCurrency,
        sender: senderDefault,
      }),
    ],
  });

  const s1DepositId = Number((s1Res.deposit as { id?: number } | null)?.id || 0);
  const s1DbTagged =
    s1DepositId > 0
      ? Boolean(
          await env.DB.prepare('SELECT id FROM deposits WHERE id = ? AND is_test = 1')
            .bind(s1DepositId)
            .first<{ id: number }>()
        )
      : false;
  const s1ExpectedDelta = s1ExpectedCommission.totalCreditUsd;
  const s1ActualDelta = roundWorkerDecimal(s1Res.audit.balanceAfter - s1Res.audit.balanceBefore, 4);
  const s1Assertions = [
    {
      label: 'قبول العملية وتأكيدها عبر خط الإيداع الفعلي',
      passed: s1Res.ok === true && s1Res.verified === true,
      expected: 'ok=true, verified=true',
      actual: `ok=${s1Res.ok}, code=${s1Res.code}`,
    },
    {
      label: 'إضافة الصافي الصحيح إلى الرصيد التجريبي المعزول',
      passed: Math.abs(s1ActualDelta - s1ExpectedDelta) <= 0.0005,
      expected: `+$${s1ExpectedDelta}`,
      actual: `+$${s1ActualDelta}`,
    },
    {
      label: 'بقاء الرصيد الحقيقي للمستخدم دون أي تغيير',
      passed: s1Res.audit.realBalanceAfter === s1Res.audit.realBalanceBefore,
      expected: `$${s1Res.audit.realBalanceBefore}`,
      actual: `$${s1Res.audit.realBalanceAfter}`,
    },
    {
      label: 'تسجيل العملية بوسم الاختبار (is_test = 1)',
      passed: s1DbTagged,
      expected: 'is_test=1',
      actual: s1DbTagged ? 'is_test=1' : 'missing/0',
    },
  ];
  steps.push({
    id: 'scenario_1_new_deposit',
    name_ar: '1. إيداع تلقائي ناجح جديد',
    name_en: '1. Successful New Auto-Deposit',
    passed: s1Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s1Start,
    inputs: {
      method: effectiveMethod.name_ar,
      provider: samProvider,
      reference_code: s1Ref,
      local_amount: s1LocalAmount,
      currency: depCurrency,
      sender: senderDefault,
    },
    audit: s1Res.audit,
    reason: s1Assertions.every((a) => a.passed)
      ? 'تمت مطابقة العملية وحساب العمولة وتحديث الرصيد المعزول وتسجيلها كعملية اختبار بنجاح.'
      : s1Res.reasonText || s1Res.message,
    assertions: s1Assertions,
  });

  // Scenario 2: Duplicate / Idempotency Check
  const s2Start = Date.now();
  const s2Res = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s1Ref,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #2: تكرار نفس المرجع',
    routeTag: 'SANDBOX-SUITE #2',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({
        referenceCode: s1Ref,
        amount: s1LocalAmount,
        currency: depCurrency,
        sender: senderDefault,
      }),
    ],
  });

  const s2Assertions = [
    {
      label: 'رفض المرجع المكرر بحالة 409 (Idempotency)',
      passed: s2Res.ok === false && s2Res.status === 409 && s2Res.code === 'ALREADY_VERIFIED',
      expected: 'status=409, code=ALREADY_VERIFIED',
      actual: `status=${s2Res.status}, code=${s2Res.code}`,
    },
    {
      label: 'عدم إضافة أي رصيد مكرر عند إعادة الإرسال',
      passed: s2Res.audit.balanceAfter === s2Res.audit.balanceBefore,
      expected: 'delta=$0',
      actual: `delta=$${roundWorkerDecimal(s2Res.audit.balanceAfter - s2Res.audit.balanceBefore, 4)}`,
    },
  ];
  steps.push({
    id: 'scenario_2_duplicate_idempotency',
    name_ar: '2. منع تكرار الإيداع (Idempotency)',
    name_en: '2. Duplicate Prevention (Idempotency)',
    passed: s2Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s2Start,
    inputs: {
      method: effectiveMethod.name_ar,
      reference_code: s1Ref,
      local_amount: s1LocalAmount,
      currency: depCurrency,
      replayed: true,
    },
    audit: s2Res.audit,
    reason: s2Assertions.every((a) => a.passed)
      ? `تم رفض تكرار المرجع (${s1Ref}) فوراً ومنع أي إضافة مزدوجة للرصيد.`
      : `فشل التحقق من منع التكرار: ${s2Res.message}`,
    assertions: s2Assertions,
  });

  // Scenario 3: Commission & Boundary Precision
  const s3Start = Date.now();
  const s3IntUsd = Math.max(minAllowedUsd, 50);
  const s3DecUsd = Math.max(minAllowedUsd, 17.35);
  const s3IntLocal = roundWorkerDecimal(s3IntUsd * rate, 4);
  const s3DecLocal = roundWorkerDecimal(s3DecUsd * rate, 4);

  const s3RefInt = `SIM-${provTag}-INT-${runSeed}`;
  const s3ResInt = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s3RefInt,
    localAmountInput: s3IntLocal,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #3A: مبلغ صحيح',
    routeTag: 'SANDBOX-SUITE #3A',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({ referenceCode: s3RefInt, amount: s3IntLocal, currency: depCurrency }),
    ],
  });

  const s3RefDec = `SIM-${provTag}-DEC-${runSeed}`;
  const s3ResDec = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s3RefDec,
    localAmountInput: s3DecLocal,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #3B: مبلغ عشري',
    routeTag: 'SANDBOX-SUITE #3B',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({ referenceCode: s3RefDec, amount: s3DecLocal, currency: depCurrency }),
    ],
  });

  const methodFeePct = parseWorkerDecimal(effectiveMethod.fee_percent ?? 0);
  const explicitFeeMethod: Record<string, unknown> = {
    ...effectiveMethod,
    fee_percent: methodFeePct > 0 ? methodFeePct : 3.5,
  };
  const s3RefFee = `SIM-${provTag}-FEE-${runSeed}`;
  const s3FeeTestUsd = Math.max(minAllowedUsd, 40.5);
  const s3FeeTestLocal = roundWorkerDecimal(s3FeeTestUsd * rate, 4);
  const s3ResFee = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: explicitFeeMethod,
    referenceCodeRaw: s3RefFee,
    localAmountInput: s3FeeTestLocal,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #3C: خصم العمولة الفعلي',
    routeTag: 'SANDBOX-SUITE #3C',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({ referenceCode: s3RefFee, amount: s3FeeTestLocal, currency: depCurrency }),
    ],
  });
  const expectedFeeMath = calculateWorkerDepositCommission({
    grossAmountUsd: roundWorkerDecimal(s3FeeTestLocal / rate, 4),
    feePercent: Number(explicitFeeMethod.fee_percent),
    discountEnabled: Number(explicitFeeMethod.discount_enabled ?? 0),
    discountPercent: parseWorkerDecimal(explicitFeeMethod.discount_percent ?? 0),
  });

  const belowMinUsd = Math.max(0.01, roundWorkerDecimal(minAllowedUsd * 0.5, 4));
  const belowMinLocal = roundWorkerDecimal(belowMinUsd * rate, 4);
  const s3BelowMinRes =
    minAllowedUsd > 0.02
      ? await processWorkerAutoDepositTransactionVerification(env, {
          userId: targetUser.id,
          methodRow: effectiveMethod,
          referenceCodeRaw: `SIM-${provTag}-LOW-${runSeed}`,
          localAmountInput: belowMinLocal,
          currencyCodeInput: depCurrency,
          customFields: requiredInputs,
          note: 'اختبار آلي #3D: أقل من الحد الأدنى',
          routeTag: 'SANDBOX-SUITE #3D',
          dryRun: true,
          sandboxTransactions: [
            makeWorkerSandboxIncomingTx({
              referenceCode: `SIM-${provTag}-LOW-${runSeed}`,
              amount: belowMinLocal,
              currency: depCurrency,
            }),
          ],
        })
      : { ok: false, status: 400, code: 'AMOUNT_OUT_OF_RANGE', audit: s3ResFee.audit };

  const intExpected = calculateWorkerDepositCommission({
    grossAmountUsd: roundWorkerDecimal(s3IntLocal / rate, 4),
    feePercent: methodFeePct,
    discountEnabled: Number(effectiveMethod.discount_enabled ?? 0),
    discountPercent: parseWorkerDecimal(effectiveMethod.discount_percent ?? 0),
  });
  const decExpected = calculateWorkerDepositCommission({
    grossAmountUsd: roundWorkerDecimal(s3DecLocal / rate, 4),
    feePercent: methodFeePct,
    discountEnabled: Number(effectiveMethod.discount_enabled ?? 0),
    discountPercent: parseWorkerDecimal(effectiveMethod.discount_percent ?? 0),
  });

  const s3Assertions = [
    {
      label: `مبلغ صحيح ($${s3IntUsd}): دقة الصافي المضاف`,
      passed:
        s3ResInt.ok &&
        Math.abs((s3ResInt.audit.balanceAfter - s3ResInt.audit.balanceBefore) - intExpected.totalCreditUsd) <= 0.0005,
      expected: `+$${intExpected.totalCreditUsd}`,
      actual: `+$${roundWorkerDecimal(s3ResInt.audit.balanceAfter - s3ResInt.audit.balanceBefore, 4)}`,
    },
    {
      label: `مبلغ عشري ($${s3DecUsd}): دقة التحويل والعمولة`,
      passed:
        s3ResDec.ok &&
        Math.abs((s3ResDec.audit.balanceAfter - s3ResDec.audit.balanceBefore) - decExpected.totalCreditUsd) <= 0.0005,
      expected: `+$${decExpected.totalCreditUsd}`,
      actual: `+$${roundWorkerDecimal(s3ResDec.audit.balanceAfter - s3ResDec.audit.balanceBefore, 4)}`,
    },
    {
      label: `اختبار نسبة العمولة (${explicitFeeMethod.fee_percent}%): دقة الخصم والصافي`,
      passed:
        s3ResFee.ok &&
        Math.abs(s3ResFee.audit.feeAmountUsd - expectedFeeMath.feeAmountUsd) <= 0.0005 &&
        Math.abs((s3ResFee.audit.balanceAfter - s3ResFee.audit.balanceBefore) - expectedFeeMath.totalCreditUsd) <= 0.0005,
      expected: `fee=-$${expectedFeeMath.feeAmountUsd}, net=+$${expectedFeeMath.totalCreditUsd}`,
      actual: `fee=-$${s3ResFee.audit.feeAmountUsd}, net=+$${roundWorkerDecimal(s3ResFee.audit.balanceAfter - s3ResFee.audit.balanceBefore, 4)}`,
    },
    {
      label: `رفض المبلغ الأقل من الحد الأدنى ($${minAllowedUsd}) دون تعديل الرصيد`,
      passed:
        !s3BelowMinRes.ok &&
        s3BelowMinRes.code === 'AMOUNT_OUT_OF_RANGE' &&
        s3BelowMinRes.audit.balanceAfter === s3BelowMinRes.audit.balanceBefore,
      expected: 'code=AMOUNT_OUT_OF_RANGE, delta=$0',
      actual: `code=${s3BelowMinRes.code}, delta=$${roundWorkerDecimal(s3BelowMinRes.audit.balanceAfter - s3BelowMinRes.audit.balanceBefore, 4)}`,
    },
  ];
  const s3TotalAdded = roundWorkerDecimal(
    (s3ResInt.audit.balanceAfter - s3ResInt.audit.balanceBefore) +
      (s3ResDec.audit.balanceAfter - s3ResDec.audit.balanceBefore) +
      (s3ResFee.audit.balanceAfter - s3ResFee.audit.balanceBefore),
    4
  );
  const s3TotalFee = roundWorkerDecimal(
    s3ResInt.audit.feeAmountUsd + s3ResDec.audit.feeAmountUsd + s3ResFee.audit.feeAmountUsd,
    4
  );
  const s3TotalGross = roundWorkerDecimal(
    s3ResInt.audit.grossAmountUsd + s3ResDec.audit.grossAmountUsd + s3ResFee.audit.grossAmountUsd,
    4
  );
  steps.push({
    id: 'scenario_3_commission_precision',
    name_ar: '3. دقة حساب العمولة والحدود المالية',
    name_en: '3. Commission & Boundary Precision',
    passed: s3Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s3Start,
    inputs: {
      integer_usd: s3IntUsd,
      decimal_usd: s3DecUsd,
      fee_test_usd: s3FeeTestUsd,
      tested_fee_percent: Number(explicitFeeMethod.fee_percent),
      min_amount_usd: minAllowedUsd,
      currency: depCurrency,
    },
    audit: {
      balanceBefore: s3ResInt.audit.balanceBefore,
      balanceAfter: s3ResFee.audit.balanceAfter,
      realBalanceBefore: s3ResInt.audit.realBalanceBefore,
      realBalanceAfter: s3ResFee.audit.realBalanceAfter,
      grossAmountUsd: s3TotalGross,
      localAmount: roundWorkerDecimal(s3IntLocal + s3DecLocal + s3FeeTestLocal, 4),
      currency: depCurrency,
      rateUsed: rate,
      feePercent: Number(explicitFeeMethod.fee_percent),
      feeAmountUsd: s3TotalFee,
      netAmountUsd: s3TotalAdded,
      discountAppliedUsd: roundWorkerDecimal(
        s3ResInt.audit.discountAppliedUsd + s3ResDec.audit.discountAppliedUsd + s3ResFee.audit.discountAppliedUsd,
        4
      ),
      totalCreditUsd: s3TotalAdded,
    },
    reason: s3Assertions.every((a) => a.passed)
      ? 'تطابقت جميع حسابات العمولة والمبالغ العشرية والحدود الدنيا بدقة كاملة.'
      : 'وجد عدم تطابق في أحد اختبارات العمولة أو الحدود.',
    assertions: s3Assertions,
  });

  // Scenario 4: Invalid / Missing / Mismatched Payload
  const s4Start = Date.now();
  const s4MissingRef = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: '',
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4A',
    dryRun: true,
    sandboxTransactions: [],
  });

  const s4NotFoundRef = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: `SIM-MISSING-${runSeed}`,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4B',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({
        referenceCode: `SIM-DIFFERENT-${runSeed}`,
        amount: s1LocalAmount,
        currency: depCurrency,
      }),
    ],
  });

  const wrongCurr = depCurrency === 'EUR' ? 'GBP' : 'EUR';
  const s4WrongCurrencyRef = `SIM-${provTag}-CURR-${runSeed}`;
  const s4WrongCurr = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s4WrongCurrencyRef,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4C',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({
        referenceCode: s4WrongCurrencyRef,
        amount: s1LocalAmount,
        currency: wrongCurr,
      }),
    ],
  });

  const s4OutgoingRef = `SIM-${provTag}-OUT-${runSeed}`;
  const s4Outgoing = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s4OutgoingRef,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4D',
    dryRun: true,
    sandboxTransactions: [
      makeWorkerSandboxIncomingTx({
        referenceCode: s4OutgoingRef,
        amount: s1LocalAmount,
        currency: depCurrency,
        direction: 'out',
      }),
    ],
  });

  const s4MissingFieldMethod: Record<string, unknown> = {
    ...effectiveMethod,
    required_fields_json: JSON.stringify([{ key: 'sender_phone', label: 'رقم المرسل', required: true }]),
  };
  const s4MissingField = await processWorkerAutoDepositTransactionVerification(env, {
    userId: targetUser.id,
    methodRow: s4MissingFieldMethod,
    referenceCodeRaw: `SIM-${provTag}-NOFLD-${runSeed}`,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: {},
    routeTag: 'SANDBOX-SUITE #4E',
    dryRun: true,
    sandboxTransactions: [],
  });

  const s4Assertions = [
    {
      label: 'رفض المرجع الفارغ بأمان',
      passed: !s4MissingRef.ok && s4MissingRef.code === 'MISSING_REFERENCE',
      expected: 'MISSING_REFERENCE',
      actual: s4MissingRef.code,
    },
    {
      label: 'رفض المرجع غير المطابق (TX_REF_NOT_FOUND)',
      passed: !s4NotFoundRef.ok && s4NotFoundRef.code === 'TX_REF_NOT_FOUND',
      expected: 'TX_REF_NOT_FOUND',
      actual: s4NotFoundRef.code,
    },
    {
      label: `رفض العملة المخالفة (${wrongCurr} بدلاً من ${depCurrency})`,
      passed: !s4WrongCurr.ok && s4WrongCurr.code === 'CURRENCY_MISMATCH',
      expected: 'CURRENCY_MISMATCH',
      actual: s4WrongCurr.code,
    },
    {
      label: 'رفض الحوالات الصادرة (direction=out)',
      passed: !s4Outgoing.ok && s4Outgoing.code === 'DIRECTION_NOT_INCOMING',
      expected: 'DIRECTION_NOT_INCOMING',
      actual: s4Outgoing.code,
    },
    {
      label: 'رفض نقص الحقول المطلوبة (رقم/حساب المرسل)',
      passed: !s4MissingField.ok && s4MissingField.code === 'MISSING_REQUIRED_FIELD',
      expected: 'MISSING_REQUIRED_FIELD',
      actual: s4MissingField.code,
    },
    {
      label: 'عدم تعديل أي رصيد خلال جميع حالات الرفض',
      passed:
        s4MissingRef.audit.balanceAfter === s4MissingRef.audit.balanceBefore &&
        s4NotFoundRef.audit.balanceAfter === s4NotFoundRef.audit.balanceBefore &&
        s4WrongCurr.audit.balanceAfter === s4WrongCurr.audit.balanceBefore &&
        s4Outgoing.audit.balanceAfter === s4Outgoing.audit.balanceBefore &&
        s4MissingField.audit.balanceAfter === s4MissingField.audit.balanceBefore,
      expected: 'delta=$0 across all 5 cases',
      actual: `final=$${s4MissingField.audit.balanceAfter}`,
    },
  ];

  steps.push({
    id: 'scenario_4_invalid_and_mismatch',
    name_ar: '4. رفض البيانات الناقصة والعملات/المراجع غير المطابقة',
    name_en: '4. Invalid Payload & Currency/Ref Mismatch Rejection',
    passed: s4Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s4Start,
    inputs: {
      missing_ref: '(empty)',
      mismatched_ref: `SIM-MISSING-${runSeed}`,
      wrong_currency: wrongCurr,
      direction: 'out',
      missing_required_field: 'رقم المرسل',
    },
    audit: s4MissingField.audit,
    reason: s4Assertions.every((a) => a.passed)
      ? 'تم رفض جميع الحالات غير الصالحة والمخالفة بأمان تام دون المساس بأي رصيد.'
      : 'فشل أحد اختبارات الرفض الآمن.',
    assertions: s4Assertions,
  });

  const passedCount = steps.filter((s) => s.passed).length;
  const failedCount = steps.length - passedCount;
  const overallStatus: 'passed' | 'failed' = failedCount === 0 ? 'passed' : 'failed';
  const durationMs = Date.now() - startedAt;
  const createdAt = new Date().toISOString();

  const reportBase = {
    passed: overallStatus === 'passed',
    provider: samProvider,
    method_id: Number(effectiveMethod.id || 0) || null,
    method_name: String(effectiveMethod.name_ar || effectiveMethod.name_en || samProvider),
    target_user_id: targetUser.id,
    target_username: targetUser.username,
    overall_status: overallStatus,
    passed_count: passedCount,
    failed_count: failedCount,
    duration_ms: durationMs,
    created_at: createdAt,
    steps,
  };

  const ins = await env.DB.prepare(
    `INSERT INTO auto_deposit_test_runs (
      triggered_by_user_id, method_id, method_name, provider, mode,
      overall_status, passed_count, failed_count, duration_ms, report_json
    ) VALUES (?, ?, ?, ?, 'suite', ?, ?, ?, ?, ?)`
  )
    .bind(
      params.triggeredByUserId || null,
      reportBase.method_id,
      reportBase.method_name,
      reportBase.provider,
      reportBase.overall_status,
      reportBase.passed_count,
      reportBase.failed_count,
      reportBase.duration_ms,
      JSON.stringify(reportBase)
    )
    .run();

  return {
    run_id: Number(ins.meta?.last_row_id || 0),
    ...reportBase,
  };
}

async function getWorkerAutoDepositSandboxStats(env: Env) {
  const [depRow, txRow, locksRow, balRow, runsRow] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) as c FROM deposits WHERE COALESCE(is_test, 0) = 1').first<{ c: number }>(),
    env.DB.prepare('SELECT COUNT(*) as c FROM wallet_transactions WHERE COALESCE(is_test, 0) = 1').first<{ c: number }>(),
    env.DB.prepare('SELECT COUNT(*) as c FROM verified_deposit_transactions WHERE COALESCE(is_test, 0) = 1').first<{
      c: number;
    }>(),
    env.DB.prepare('SELECT COALESCE(SUM(COALESCE(sandbox_balance_usd, 0)), 0) as total FROM users').first<{
      total: number;
    }>(),
    env.DB.prepare('SELECT COUNT(*) as c FROM auto_deposit_test_runs').first<{ c: number }>(),
  ]);

  return {
    test_deposits_count: Number(depRow?.c || 0),
    test_wallet_tx_count: Number(txRow?.c || 0),
    test_locks_count: Number(locksRow?.c || 0),
    total_sandbox_balance_usd: roundWorkerDecimal(Number(balRow?.total || 0), 4),
    test_runs_count: Number(runsRow?.c || 0),
  };
}

async function listWorkerAutoDepositTestRuns(env: Env, limit = 10): Promise<WorkerSandboxSuiteReport[]> {
  const rows = await env.DB.prepare(
    'SELECT id, report_json, created_at FROM auto_deposit_test_runs ORDER BY id DESC LIMIT ?'
  )
    .bind(Math.max(1, Math.min(50, limit)))
    .all<{ id: number; report_json: string; created_at: string }>();

  return rows.results
    .map((r) => {
      try {
        const parsed = JSON.parse(r.report_json) as Omit<WorkerSandboxSuiteReport, 'run_id'>;
        return {
          run_id: r.id,
          ...parsed,
          passed: parsed.passed !== undefined ? Boolean(parsed.passed) : parsed.overall_status === 'passed',
          created_at: parsed.created_at || r.created_at,
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is WorkerSandboxSuiteReport => Boolean(x));
}

async function cleanupWorkerAutoDepositSandboxData(env: Env, options?: { clearRuns?: boolean }) {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare('DELETE FROM verified_deposit_transactions WHERE COALESCE(is_test, 0) = 1'),
    env.DB.prepare('DELETE FROM wallet_transactions WHERE COALESCE(is_test, 0) = 1'),
    env.DB.prepare('DELETE FROM deposits WHERE COALESCE(is_test, 0) = 1'),
    env.DB.prepare('DELETE FROM notifications WHERE COALESCE(is_test, 0) = 1'),
    env.DB.prepare('UPDATE users SET sandbox_balance_usd = 0 WHERE COALESCE(sandbox_balance_usd, 0) != 0'),
  ];
  if (options?.clearRuns) {
    stmts.push(env.DB.prepare('DELETE FROM auto_deposit_test_runs'));
  }
  const results = await env.DB.batch<{ meta?: { changes?: number } }>(stmts);
  return {
    ok: true,
    deleted_locks: Number(results[0]?.meta?.changes || 0),
    deleted_wallet_transactions: Number(results[1]?.meta?.changes || 0),
    deleted_deposits: Number(results[2]?.meta?.changes || 0),
    deleted_notifications: Number(results[3]?.meta?.changes || 0),
    reset_users_count: Number(results[4]?.meta?.changes || 0),
    deleted_test_runs: options?.clearRuns ? Number(results[5]?.meta?.changes || 0) : 0,
  };
}

async function buildWorkerAdminSandboxBundle(env: Env) {
  const [config, stats, testRuns, methodsRes, usersRes, recentTestRes] = await Promise.all([
    getWorkerAutoDepositSandboxConfig(env),
    getWorkerAutoDepositSandboxStats(env),
    listWorkerAutoDepositTestRuns(env, 12),
    env.DB.prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC').all<Record<string, unknown>>(),
    env.DB.prepare(
      'SELECT id, username, full_name, email, role, balance_usd, COALESCE(sandbox_balance_usd, 0) as sandbox_balance_usd FROM users WHERE is_active = 1 ORDER BY id ASC LIMIT 100'
    ).all(),
    env.DB.prepare(
      `SELECT d.*, u.username, u.full_name
       FROM deposits d
       JOIN users u ON u.id = d.user_id
       WHERE COALESCE(d.is_test, 0) = 1
       ORDER BY d.id DESC LIMIT 30`
    ).all(),
  ]);

  return {
    config,
    stats,
    test_runs: testRuns,
    payment_methods: methodsRes.results.map((m) => sanitizeWorkerDepositMethodForAdmin(m)),
    users: usersRes.results,
    recent_test_deposits: recentTestRes.results,
  };
}

async function ensureWorkerD1Ready(env: Env): Promise<void> {
  if (workerDbReady || !env.DB) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '',
        dial_code TEXT NOT NULL DEFAULT '',
        google_id TEXT NOT NULL DEFAULT '',
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
        is_owner INTEGER NOT NULL DEFAULT 0,
        admin_permissions_json TEXT NOT NULL DEFAULT '[]',
        totp_enabled INTEGER NOT NULL DEFAULT 0,
        totp_secret TEXT NOT NULL DEFAULT '',
        pin_enabled INTEGER NOT NULL DEFAULT 0,
        pin_hash TEXT NOT NULL DEFAULT '',
        balance_usd REAL NOT NULL DEFAULT 0.0,
        debit_balance_usd REAL NOT NULL DEFAULT 0.0,
        debit_enabled INTEGER NOT NULL DEFAULT 0,
        debit_limit_usd REAL NOT NULL DEFAULT 0.0,
        vip_tier_id INTEGER,
        discount_percent REAL NOT NULL DEFAULT 0.0,
        referral_code TEXT NOT NULL DEFAULT '',
        referred_by_id INTEGER,
        preferred_currency TEXT NOT NULL DEFAULT 'USD',
        api_enabled INTEGER NOT NULL DEFAULT 0,
        api_token TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        parent_id INTEGER,
        name_ar TEXT NOT NULL,
        name_en TEXT NOT NULL,
        description_ar TEXT NOT NULL DEFAULT '',
        description_en TEXT NOT NULL DEFAULT '',
        icon_key TEXT NOT NULL DEFAULT 'grid',
        image_url TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        external_provider_id INTEGER,
        external_category_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER NOT NULL,
        name_ar TEXT NOT NULL,
        name_en TEXT NOT NULL,
        description_ar TEXT NOT NULL DEFAULT '',
        description_en TEXT NOT NULL DEFAULT '',
        price_usd REAL NOT NULL,
        cost_usd REAL NOT NULL DEFAULT 0.0,
        product_type TEXT NOT NULL DEFAULT 'manual',
        provider_name TEXT NOT NULL DEFAULT 'تنفيذ يدوي',
        provider_id INTEGER,
        provider_product_code TEXT NOT NULL DEFAULT '',
        provider_product_type TEXT NOT NULL DEFAULT '',
        qty_values_json TEXT NOT NULL DEFAULT '',
        parent_external_id TEXT NOT NULL DEFAULT '',
        image_url TEXT NOT NULL DEFAULT '',
        min_qty INTEGER NOT NULL DEFAULT 1,
        max_qty INTEGER NOT NULL DEFAULT 100,
        required_fields_json TEXT NOT NULL DEFAULT '[]',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_visible INTEGER NOT NULL DEFAULT 1,
        is_available INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS two_factor_challenges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        challenge_hash TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS vip_tiers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name_ar TEXT NOT NULL,
        name_en TEXT NOT NULL DEFAULT '',
        required_spend_usd REAL NOT NULL DEFAULT 0.0,
        profit_percent REAL NOT NULL DEFAULT 0.0,
        badge_url TEXT NOT NULL DEFAULT '',
        is_hidden INTEGER NOT NULL DEFAULT 0,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS product_vip_rates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id INTEGER NOT NULL,
        vip_tier_id INTEGER NOT NULL,
        profit_percent REAL NOT NULL DEFAULT 0.0,
        UNIQUE(product_id, vip_tier_id)
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS referrals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        referrer_user_id INTEGER NOT NULL,
        referred_user_id INTEGER NOT NULL UNIQUE,
        commission_usd REAL NOT NULL DEFAULT 0.0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (referrer_user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (referred_user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS media_assets (
        file_key TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        data_base64 TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS deposit_methods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name_ar TEXT NOT NULL,
        name_en TEXT NOT NULL DEFAULT '',
        image_url TEXT NOT NULL DEFAULT '',
        description_ar TEXT NOT NULL DEFAULT '',
        description_en TEXT NOT NULL DEFAULT '',
        min_amount_usd REAL NOT NULL DEFAULT 1.0,
        max_amount_usd REAL NOT NULL DEFAULT 50000.0,
        group_addresses INTEGER NOT NULL DEFAULT 0,
        group_title TEXT NOT NULL DEFAULT '',
        addresses_json TEXT NOT NULL DEFAULT '[]',
        discount_enabled INTEGER NOT NULL DEFAULT 0,
        discount_percent REAL NOT NULL DEFAULT 0.0,
        required_fields_json TEXT NOT NULL DEFAULT '[]',
        allowed_currencies_json TEXT NOT NULL DEFAULT '[]',
        allowed_vip_ids_json TEXT NOT NULL DEFAULT '[]',
        requires_proof INTEGER NOT NULL DEFAULT 0,
        deposit_type TEXT NOT NULL DEFAULT 'manual',
        currency_code TEXT NOT NULL DEFAULT 'USD',
        sam_api_token TEXT NOT NULL DEFAULT '',
        sam_wallet_id TEXT NOT NULL DEFAULT '',
        sam_provider TEXT NOT NULL DEFAULT '',
        sam_verify_mode TEXT NOT NULL DEFAULT 'both',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS deposits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        deposit_method_id INTEGER,
        payment_method TEXT NOT NULL DEFAULT '',
        amount_usd REAL NOT NULL,
        deposit_currency TEXT NOT NULL DEFAULT 'USD',
        local_amount REAL NOT NULL DEFAULT 0.0,
        exchange_rate_used REAL NOT NULL DEFAULT 1.0,
        sam_invoice_id TEXT NOT NULL DEFAULT '',
        sam_pay_url TEXT NOT NULL DEFAULT '',
        sam_tx_id TEXT NOT NULL DEFAULT '',
        sam_status TEXT NOT NULL DEFAULT '',
        reference_code TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        rejection_reason TEXT NOT NULL DEFAULT '',
        proof_url TEXT NOT NULL DEFAULT '',
        custom_fields_json TEXT NOT NULL DEFAULT '{}',
        discount_applied_usd REAL NOT NULL DEFAULT 0.0,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_by INTEGER,
        reviewed_at TEXT,
        wallet_tx_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();

    await ensureWorkerTableColumn(env, 'users', 'phone', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'country', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'dial_code', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'google_id', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'is_owner', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'users', 'admin_permissions_json', "TEXT NOT NULL DEFAULT '[]'");
    await ensureWorkerTableColumn(env, 'users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'users', 'totp_secret', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'pin_enabled', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'users', 'pin_hash', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'balance_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'sandbox_balance_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'debit_balance_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'debit_enabled', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'users', 'debit_limit_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'vip_tier_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'users', 'discount_percent', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'referral_code', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'referred_by_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'users', 'preferred_currency', "TEXT NOT NULL DEFAULT 'USD'");
    await ensureWorkerTableColumn(env, 'users', 'telegram_chat_id', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'telegram_username', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'telegram_link_token', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'telegram_notify_enabled', 'INTEGER NOT NULL DEFAULT 1');
    await ensureWorkerTableColumn(env, 'users', 'api_enabled', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'users', 'api_token', 'TEXT');
    await ensureWorkerTableColumn(env, 'users', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
    await ensureWorkerTableColumn(env, 'users', 'created_at', "TEXT NOT NULL DEFAULT (datetime('now'))");

    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_2fa_challenge ON two_factor_challenges(challenge_hash)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_product_vip_rates_lookup ON product_vip_rates(vip_tier_id, product_id)').run().catch(() => null);

    await ensureWorkerTableColumn(env, 'providers', 'provider_type', "TEXT NOT NULL DEFAULT 'meqdad'");
    await ensureWorkerTableColumn(env, 'providers', 'auth_type', "TEXT NOT NULL DEFAULT 'api_token'");
    await ensureWorkerTableColumn(env, 'providers', 'auth_config_json', "TEXT NOT NULL DEFAULT '{}'");
    await ensureWorkerTableColumn(env, 'providers', 'last_profile_json', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'providers', 'last_profile_at', "TEXT NOT NULL DEFAULT ''");

    await ensureWorkerTableColumn(env, 'categories', 'external_provider_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'categories', 'external_category_id', "TEXT NOT NULL DEFAULT ''");
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_categories_ext_lookup ON categories(external_provider_id, external_category_id)').run().catch(() => null);

    await ensureWorkerTableColumn(env, 'products', 'provider_product_type', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'products', 'qty_values_json', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'products', 'parent_external_id', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'products', 'is_visible', 'INTEGER NOT NULL DEFAULT 1');
    await ensureWorkerTableColumn(env, 'products', 'is_available', 'INTEGER NOT NULL DEFAULT 1');
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_products_provider_code ON products(provider_id, provider_product_code)').run().catch(() => null);

    await ensureWorkerTableColumn(env, 'orders', 'order_source', "TEXT NOT NULL DEFAULT 'web'");
    await ensureWorkerTableColumn(env, 'orders', 'order_uuid', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_status', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_normalized_status', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_error_code', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_last_error', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'replay_api', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_extracted_reply', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_raw_response', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_last_checked_at', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_resend_count', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'orders', 'last_resent_at', 'TEXT');
    await ensureWorkerTableColumn(env, 'orders', 'completed_at', 'TEXT');

    for (const tbl of ['payment_methods', 'deposit_methods']) {
      await ensureWorkerTableColumn(env, tbl, 'deposit_type', "TEXT NOT NULL DEFAULT 'manual'");
      await ensureWorkerTableColumn(env, tbl, 'currency_code', "TEXT NOT NULL DEFAULT 'USD'");
      await ensureWorkerTableColumn(env, tbl, 'fee_percent', 'REAL NOT NULL DEFAULT 0.0');
      await ensureWorkerTableColumn(env, tbl, 'sam_api_token', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_wallet_id', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_provider', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_verify_mode', "TEXT NOT NULL DEFAULT 'both'");
    }

    for (const tbl of ['deposits', 'wallet_transactions']) {
      await ensureWorkerTableColumn(env, tbl, 'deposit_currency', "TEXT NOT NULL DEFAULT 'USD'");
      await ensureWorkerTableColumn(env, tbl, 'local_amount', 'REAL NOT NULL DEFAULT 0.0');
      await ensureWorkerTableColumn(env, tbl, 'exchange_rate_used', 'REAL NOT NULL DEFAULT 1.0');
      await ensureWorkerTableColumn(env, tbl, 'fee_percent', 'REAL NOT NULL DEFAULT 0.0');
      await ensureWorkerTableColumn(env, tbl, 'fee_amount_usd', 'REAL NOT NULL DEFAULT 0.0');
      await ensureWorkerTableColumn(env, tbl, 'gross_amount_usd', 'REAL NOT NULL DEFAULT 0.0');
      await ensureWorkerTableColumn(env, tbl, 'sam_invoice_id', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_pay_url', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_tx_id', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_status', "TEXT NOT NULL DEFAULT ''");
    }

    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_deposits_sam_invoice ON deposits(sam_invoice_id)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_deposits_sam_tx ON deposits(sam_tx_id)').run().catch(() => null);
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS verified_deposit_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_ref TEXT NOT NULL,
        sam_tx_id TEXT NOT NULL DEFAULT '',
        deposit_method_id INTEGER NOT NULL DEFAULT 0,
        user_id INTEGER NOT NULL,
        deposit_id INTEGER,
        original_amount REAL NOT NULL DEFAULT 0.0,
        currency TEXT NOT NULL DEFAULT 'USD',
        fee_percent REAL NOT NULL DEFAULT 0.0,
        fee_amount_usd REAL NOT NULL DEFAULT 0.0,
        net_amount_usd REAL NOT NULL DEFAULT 0.0,
        status TEXT NOT NULL DEFAULT 'verified',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(transaction_ref, deposit_method_id)
      )`
    ).run().catch(() => null);
    await env.DB.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_verified_tx_sam_tx_unique ON verified_deposit_transactions(sam_tx_id) WHERE sam_tx_id != ''"
    ).run().catch(() => null);
    await env.DB.prepare(
      'CREATE INDEX IF NOT EXISTS idx_verified_tx_ref_lookup ON verified_deposit_transactions(transaction_ref)'
    ).run().catch(() => null);
    await env.DB.prepare(
      `INSERT OR IGNORE INTO verified_deposit_transactions (
        transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
        original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status, created_at
      )
      SELECT
        COALESCE(NULLIF(TRIM(reference_code), ''), NULLIF(TRIM(sam_tx_id), ''), 'dep-' || id),
        COALESCE(TRIM(sam_tx_id), ''),
        COALESCE(deposit_method_id, 0),
        user_id,
        id,
        CASE WHEN local_amount > 0 THEN local_amount ELSE COALESCE(gross_amount_usd, amount_usd, 0) END,
        COALESCE(NULLIF(TRIM(deposit_currency), ''), 'USD'),
        COALESCE(fee_percent, 0),
        COALESCE(fee_amount_usd, 0),
        COALESCE(amount_usd, 0),
        'verified',
        created_at
      FROM deposits
      WHERE status = 'approved'
        AND (COALESCE(TRIM(sam_tx_id), '') != '' OR COALESCE(TRIM(reference_code), '') != '')`
    ).run().catch(() => null);

    await ensureWorkerTableColumn(env, 'wallet_transactions', 'rejection_reason', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'deposit_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'proof_url', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'custom_fields_json', "TEXT NOT NULL DEFAULT '{}'");
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'discount_applied_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'deposits', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'verified_deposit_transactions', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'notifications', 'is_test', 'INTEGER NOT NULL DEFAULT 0');
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_wallet_tx_is_test ON wallet_transactions(is_test, id DESC)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_verified_tx_is_test ON verified_deposit_transactions(is_test)').run().catch(() => null);
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS auto_deposit_test_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        triggered_by_user_id INTEGER,
        method_id INTEGER,
        method_name TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT 'shamcash',
        mode TEXT NOT NULL DEFAULT 'suite',
        overall_status TEXT NOT NULL DEFAULT 'passed',
        passed_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        report_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_auto_deposit_test_runs_created ON auto_deposit_test_runs(created_at DESC)').run().catch(() => null);
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS smart_alert_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        alert_type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        target_channel TEXT NOT NULL DEFAULT 'telegram_admin',
        provider_id INTEGER,
        order_id INTEGER,
        user_id INTEGER,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'sent',
        error_text TEXT NOT NULL DEFAULT '',
        dedupe_key TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_smart_alerts_dedupe_time ON smart_alert_logs(dedupe_key, created_at)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_smart_alerts_created ON smart_alert_logs(created_at DESC)').run().catch(() => null);

    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS provider_pull_checkpoints (
        provider_id INTEGER PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'running',
        mode TEXT NOT NULL DEFAULT 'tree',
        parent_category_id INTEGER,
        profit_percent REAL NOT NULL DEFAULT 0.0,
        queue_json TEXT NOT NULL DEFAULT '[]',
        visited_ids_json TEXT NOT NULL DEFAULT '[]',
        flat_offset INTEGER NOT NULL DEFAULT 0,
        flat_total INTEGER NOT NULL DEFAULT 0,
        stats_json TEXT NOT NULL DEFAULT '{}',
        last_error TEXT NOT NULL DEFAULT '',
        retry_after_sec INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run().catch(() => null);

    await env.DB.prepare("UPDATE currencies SET decimals = 0 WHERE upper(code) IN ('SYP', 'SYP_ADMIN', '.SYP', 'IQD', '.IQD', 'YER') AND decimals > 0").run().catch(() => null);
    await env.DB.prepare('UPDATE products SET min_qty = 1000000000000 WHERE min_qty > 1000000000000').run().catch(() => null);
    await env.DB.prepare('UPDATE products SET min_qty = 1 WHERE min_qty < 1').run().catch(() => null);
    await env.DB.prepare('UPDATE products SET max_qty = 1000000000000 WHERE max_qty > 1000000000000').run().catch(() => null);
    await env.DB.prepare('UPDATE products SET max_qty = min_qty WHERE max_qty < min_qty').run().catch(() => null);
    await env.DB.prepare('UPDATE products SET sort_order = 1000000000 WHERE sort_order > 1000000000').run().catch(() => null);
    await env.DB.prepare('UPDATE products SET sort_order = -1000000000 WHERE sort_order < -1000000000').run().catch(() => null);
    await env.DB.prepare('UPDATE categories SET sort_order = 1000000000 WHERE sort_order > 1000000000').run().catch(() => null);
    await env.DB.prepare('UPDATE categories SET sort_order = -1000000000 WHERE sort_order < -1000000000').run().catch(() => null);

    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD')").run().catch(() => null);
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('default_theme', 'light')").run().catch(() => null);
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('home_columns', '4')").run().catch(() => null);
    await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(
      'about_ar',
      'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.\nنوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.\n\nتأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.\n\nنضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.\n\nشكراً لثقتك بـ Jozef card!'
    ).run().catch(() => null);
    await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(
      'about_en',
      'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.\nWe provide the best prices, instant delivery, and 24/7 support.\n\nOur store was founded to be your #1 destination for all gaming and app enthusiasts.\n\nWe guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.\n\nThank you for trusting Jozef card!'
    ).run().catch(() => null);
    await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(
      'terms_ar',
      '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.\n2. تأكد من صحة بياناتك قبل إتمام الطلب.\n3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.\n4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.\n5. الأسعار قابلة للتغيير حسب العروض.\n6. استخدام المتجر يعني الموافقة على جميع الشروط.\n\nللاستفسار: @jozef_card7 على تيليجرام.'
    ).run().catch(() => null);
    await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(
      'terms_en',
      '1. All products are digital and delivered instantly after payment.\n2. Please verify your details before completing your order.\n3. If there is any issue with a product, please contact support within 24 hours.\n4. Refunds are not issued after delivery unless a technical fault is proven.\n5. Prices are subject to change depending on offers.\n6. Using the store means agreeing to all terms.\n\nFor inquiries: @jozef_card7 on Telegram.'
    ).run().catch(() => null);
    await env.DB.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    ).bind('theme_colors_json', JSON.stringify(DEFAULT_THEME_COLORS)).run().catch(() => null);
    await env.DB.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    ).bind('card_layout_json', JSON.stringify(DEFAULT_CARD_LAYOUT)).run().catch(() => null);
    await env.DB.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    ).bind('google_client_id', DEFAULT_GOOGLE_CLIENT_ID).run().catch(() => null);

    const googleFlag = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'google_oauth_client_v4' LIMIT 1"
    )
      .first<{ value: string }>()
      .catch(() => null);
    if (googleFlag?.value !== '1') {
      await env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
        .bind('google_client_id', DEFAULT_GOOGLE_CLIENT_ID)
        .run()
        .catch(() => null);
      await env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
        .bind('google_oauth_client_v4', '1')
        .run()
        .catch(() => null);
    }

    await ensureWorkerPrimaryAdmin(env);
    await migrateWorkerTermsSupportHandle(env);
    workerDbReady = true;
  } catch {
    // Non-fatal: allow route handlers to run and surface exact diagnostics if D1 isn't bound
  }
}

function getWorkerEdgeCache(): CloudflareCacheLike | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: CloudflareCacheLike } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void }
  ): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/client/api/')) {
        if (!env.DB) {
          return jsonResponse({ error: 'قاعدة البيانات D1 غير مربوطة بالمشروع (DB binding missing)' }, 500);
        }
        await ensureWorkerD1Ready(env);
      }

      if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      const reqOrigin = request.headers.get('Origin') || '*';
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': reqOrigin,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, api-token, api_token',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    if (url.pathname === '/api/health') {
      return jsonResponse({
        ok: true,
        runtime: 'cloudflare-workers-d1-r2',
        store: 'JOZEF CARD',
        d1_database: DEFAULT_D1_DATABASE_NAME,
        r2_bucket: (env.R2_BUCKET_NAME && env.R2_BUCKET_NAME.trim()) || DEFAULT_R2_BUCKET_NAME,
        r2_account_id: (env.R2_ACCOUNT_ID && env.R2_ACCOUNT_ID.trim()) || DEFAULT_R2_ACCOUNT_ID,
        r2_s3_endpoint: (env.R2_S3_ENDPOINT && env.R2_S3_ENDPOINT.trim()) || DEFAULT_R2_S3_ENDPOINT,
        r2_bound: Boolean(getR2Bucket(env)),
        r2_public_url: sanitizeWorkerR2PublicUrl(env.R2_PUBLIC_URL),
      });
    }

    // Serve uploaded media safely from R2 bucket (/uploads/* and /media/*) with D1 media_assets fallback
    const r2Bucket = getR2Bucket(env);
    if (
      (url.pathname.startsWith('/uploads/') || url.pathname.startsWith('/media/')) &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const isMediaPrefix = url.pathname.startsWith('/media/');
      const rawKey = url.pathname.slice(isMediaPrefix ? '/media/'.length : '/uploads/'.length);
      const safeFile = rawKey.replace(/[^a-zA-Z0-9._-]/g, '');
      if (safeFile) {
        const candidateKeys = isMediaPrefix ? [`media/${safeFile}`, safeFile] : [safeFile, `media/${safeFile}`];
        if (r2Bucket) {
          for (const candidateKey of candidateKeys) {
            const obj = await r2Bucket.get(candidateKey);
            if (obj) {
              if (obj.httpEtag && request.headers.get('If-None-Match') === obj.httpEtag) {
                return new Response(null, {
                  status: 304,
                  headers: {
                    ETag: obj.httpEtag,
                    'Cache-Control': 'public, max-age=31536000, immutable',
                    'Access-Control-Allow-Origin': '*',
                  },
                });
              }
              const fallbackMime = safeFile.endsWith('.webp')
                ? 'image/webp'
                : safeFile.endsWith('.png')
                  ? 'image/png'
                  : 'image/jpeg';
              return new Response(request.method === 'HEAD' ? null : obj.body, {
                headers: {
                  'Content-Type': obj.httpMetadata?.contentType || fallbackMime,
                  'Cache-Control': obj.httpMetadata?.cacheControl || 'public, max-age=31536000, immutable',
                  ...(obj.httpEtag ? { ETag: obj.httpEtag } : {}),
                  'Access-Control-Allow-Origin': '*',
                },
              });
            }
          }
        }
        const assetRow = await env.DB.prepare(
          'SELECT mime_type, data_base64 FROM media_assets WHERE file_key = ? OR file_key = ? LIMIT 1'
        )
          .bind(safeFile, `media/${safeFile}`)
          .first<{ mime_type: string; data_base64: string }>();
        if (assetRow?.data_base64) {
          const decoded = decodeBase64ToBytes(assetRow.data_base64);
          return new Response(request.method === 'HEAD' ? null : decoded, {
            headers: {
              'Content-Type': assetRow.mime_type || 'image/jpeg',
              'Cache-Control': 'public, max-age=31536000, immutable',
              'Access-Control-Allow-Origin': '*',
            },
          });
        }
      }
      return jsonResponse({ error: 'Not found' }, 404);
    }

    // ==================== AUTH ENDPOINTS ====================
    const normalizeAuthDigits = (raw: unknown): string =>
      String(raw || '')
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

    const buildAuthPhoneVariants = (raw: unknown, dialCodeHint = ''): string[] => {
      const cleaned = normalizeAuthDigits(raw).trim().replace(/[\s()-]/g, '');
      if (!cleaned) return [];
      const set = new Set<string>();
      const plusForm = cleaned.startsWith('00') ? `+${cleaned.slice(2)}` : cleaned;
      const digits = plusForm.replace(/\D/g, '');
      if (digits.length >= 7) {
        set.add(cleaned);
        set.add(plusForm);
        set.add(`+${digits}`);
        set.add(digits);
        set.add(`00${digits}`);
      }
      const cleanDial = normalizeAuthDigits(dialCodeHint).trim().replace(/\s+/g, '');
      if (cleanDial && /^\+\d{1,4}$/.test(cleanDial) && digits.length >= 6 && !plusForm.startsWith('+')) {
        const localNoZero = digits.replace(/^0+/, '');
        if (localNoZero.length >= 6) {
          const combined = `${cleanDial}${localNoZero}`;
          set.add(combined);
          set.add(combined.slice(1));
          set.add(`00${combined.slice(1)}`);
        }
      }
      return Array.from(set).filter(Boolean);
    };

    const sqlCleanPhoneExpr =
      "replace(replace(replace(replace(trim(phone), ' ', ''), '-', ''), '(', ''), ')', '')";

    const findWorkerUserByPhone = async (
      variants: string[],
      excludeUserId = 0
    ): Promise<WorkerUserRow | null> => {
      if (!variants.length) return null;
      const placeholders = variants.map(() => '?').join(', ');
      const row = await env.DB.prepare(
        `SELECT * FROM users
         WHERE phone IS NOT NULL AND trim(phone) != ''
           AND ${sqlCleanPhoneExpr} IN (${placeholders})
           AND id != ?
         LIMIT 1`
      )
        .bind(...variants, excludeUserId)
        .first<WorkerUserRow>();
      return row || null;
    };

    const findWorkerUserByIdentifier = async (rawIdentifier: string): Promise<WorkerUserRow | null> => {
      const trimmed = normalizeAuthDigits(rawIdentifier).trim();
      const lowerId = trimmed.toLowerCase();
      if (!lowerId) return null;

      const byAccount = await env.DB.prepare(
        `SELECT * FROM users
         WHERE lower(trim(username)) = ? OR lower(trim(email)) = ?
         LIMIT 1`
      )
        .bind(lowerId, lowerId)
        .first<WorkerUserRow>();
      if (byAccount) return byAccount;

      const phoneVariants = buildAuthPhoneVariants(trimmed);
      if (phoneVariants.length) {
        return findWorkerUserByPhone(phoneVariants, 0);
      }
      return null;
    };

    if (url.pathname === '/api/auth/login' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const rawIdentifier = normalizeAuthDigits(body.identifier).trim();
      const password = String(body.password || '');

      if (!rawIdentifier || !password) {
        return jsonResponse({ error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور' }, 400);
      }

      const user = await findWorkerUserByIdentifier(rawIdentifier);

      if (!user) {
        return jsonResponse(
          { error: 'لا يوجد حساب مسجل بهذه البيانات — أنشئ حساباً أولاً', code: 'ACCOUNT_NOT_FOUND' },
          404
        );
      }

      if (!(await verifyPassword(password, user.password_hash))) {
        return jsonResponse({ error: 'بيانات الدخول أو كلمة المرور غير صحيحة' }, 401);
      }

      if (Number(user.is_active ?? 1) === 0) {
        return jsonResponse(
          { error: 'هذا الحساب معطّل أو محظور حالياً، يرجى التواصل مع الإدارة' },
          403
        );
      }

      if (user.totp_enabled || user.pin_enabled) {
        const challengeToken = randomHex(32);
        const challengeHash = await hashSessionToken(challengeToken, env);
        await env.DB.prepare(
          "DELETE FROM two_factor_challenges WHERE expires_at <= datetime('now')"
        ).run();
        await env.DB.prepare(
          'INSERT INTO two_factor_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)'
        )
          .bind(challengeHash, user.id, sqlExpiresAfter(5 * 60 * 1000))
          .run();
        return jsonResponse({
          requires_2fa: true,
          challenge_token: challengeToken,
          methods: {
            totp: Boolean(user.totp_enabled),
            pin: Boolean(user.pin_enabled),
          },
        });
      }

      const rawToken = randomHex(32);
      const tokenHash = await hashSessionToken(rawToken, env);
      await env.DB.prepare(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
      )
        .bind(tokenHash, user.id, sqlExpiresAfter(30 * 24 * 60 * 60 * 1000))
        .run();

      return jsonResponse(
        { token: rawToken, user: await sanitizeWorkerUser(user, env) },
        200,
        { 'Set-Cookie': buildSessionCookie(rawToken, url) }
      );
    }

    if (url.pathname === '/api/auth/verify-2fa' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const challengeToken = String(body.challenge_token || '').trim();
      const code = normalizeAuthDigits(body.code).trim();
      if (!challengeToken || !code) {
        return jsonResponse({ error: 'يرجى إدخال رمز التحقق' }, 400);
      }

      const challengeHash = await hashSessionToken(challengeToken, env);
      const row = await env.DB.prepare(
        `SELECT c.id as challenge_id, u.* FROM two_factor_challenges c
         JOIN users u ON u.id = c.user_id
         WHERE c.challenge_hash = ? AND c.expires_at > datetime('now') AND coalesce(u.is_active, 1) = 1
         LIMIT 1`
      )
        .bind(challengeHash)
        .first<WorkerUserRow & { challenge_id: number }>();

      if (!row) {
        return jsonResponse({ error: 'انتهت صلاحية جلسة التحقق، يرجى إعادة تسجيل الدخول' }, 401);
      }

      const totpOk =
        Boolean(row.totp_enabled) &&
        Boolean(row.totp_secret) &&
        (await verifyTotpCode(row.totp_secret, code));
      const pinOk =
        Boolean(row.pin_enabled) &&
        Boolean(row.pin_hash) &&
        (await verifyPassword(code, row.pin_hash));

      if (!totpOk && !pinOk) {
        return jsonResponse({ error: 'رمز التحقق بخطوتين غير صحيح' }, 401);
      }

      await env.DB.prepare('DELETE FROM two_factor_challenges WHERE id = ?')
        .bind(row.challenge_id)
        .run();

      const rawToken = randomHex(32);
      const tokenHash = await hashSessionToken(rawToken, env);
      await env.DB.prepare(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
      )
        .bind(tokenHash, row.id, sqlExpiresAfter(30 * 24 * 60 * 60 * 1000))
        .run();

      return jsonResponse(
        { token: rawToken, user: await sanitizeWorkerUser(row, env) },
        200,
        { 'Set-Cookie': buildSessionCookie(rawToken, url) }
      );
    }

    if (url.pathname === '/api/auth/register' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const fullName = String(body.full_name || '').trim();
      const username = String(body.username || '').trim().toLowerCase();
      const email = String(body.email || '').trim().toLowerCase();
      const country = String(body.country || '').trim();
      const dialCode = normalizeAuthDigits(body.dial_code).trim().replace(/\s+/g, '');
      const cleanPhone = normalizeAuthDigits(body.phone).trim().replace(/[\s()-]/g, '');
      const password = String(body.password || '');

      if (!fullName || !username || !email || !country || !dialCode || !cleanPhone || password.length < 6) {
        return jsonResponse(
          {
            error:
              'يرجى تعبئة جميع الحقول المطلوبة (البلد ورمز الدولة ورقم الهاتف) والتأكد أن كلمة المرور لا تقل عن 6 أحرف',
          },
          400
        );
      }

      if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
        return jsonResponse(
          { error: 'اسم المستخدم يجب أن يتكون من أحرف إنجليزية وأرقام فقط (3-30 حرف)' },
          400
        );
      }

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return jsonResponse({ error: 'صيغة البريد الإلكتروني غير صحيحة' }, 400);
      }

      if (!/^\+\d{1,4}$/.test(dialCode)) {
        return jsonResponse({ error: 'يرجى اختيار البلد لتحديد رمز الاتصال الدولي تلقائياً' }, 400);
      }

      const phoneWithout00 = cleanPhone.startsWith('00') ? `+${cleanPhone.slice(2)}` : cleanPhone;
      if (!/^\+?\d{7,16}$/.test(phoneWithout00)) {
        return jsonResponse(
          { error: 'يرجى إدخال رقم هاتف صحيح مع رمز الدولة (مثال: +967770001122)' },
          400
        );
      }

      const normalizedPhone = phoneWithout00.startsWith('+')
        ? phoneWithout00
        : `${dialCode}${phoneWithout00.replace(/^0+/, '')}`;

      const emailExists = await env.DB.prepare(
        'SELECT id FROM users WHERE lower(trim(email)) = ? LIMIT 1'
      )
        .bind(email)
        .first<{ id: number }>();
      if (emailExists) {
        return jsonResponse(
          {
            error: 'هذا البريد الإلكتروني مسجل مسبقاً — يمكنك تسجيل الدخول به مباشرة',
            code: 'EMAIL_EXISTS',
            field: 'email',
          },
          409
        );
      }

      const usernameExists = await env.DB.prepare(
        'SELECT id FROM users WHERE lower(trim(username)) = ? LIMIT 1'
      )
        .bind(username)
        .first<{ id: number }>();
      if (usernameExists) {
        return jsonResponse(
          {
            error: 'اسم المستخدم هذا مستخدم بالفعل — جرّب اسم مستخدم آخر',
            code: 'USERNAME_EXISTS',
            field: 'username',
          },
          409
        );
      }

      const phoneExists = await findWorkerUserByPhone(
        buildAuthPhoneVariants(normalizedPhone, dialCode),
        0
      );
      if (phoneExists) {
        return jsonResponse(
          {
            error: 'رقم الهاتف هذا مسجل لحساب آخر بالفعل — يمكنك تسجيل الدخول برقم الهاتف',
            code: 'PHONE_EXISTS',
            field: 'phone',
          },
          409
        );
      }

      const refInput = String(body.referral_code || '').trim().toUpperCase();
      const referrer = refInput
        ? await env.DB.prepare(
            'SELECT id FROM users WHERE upper(referral_code) = ? AND coalesce(is_active, 1) = 1'
          )
            .bind(refInput)
            .first<{ id: number }>()
        : null;
      const defaultVip = await env.DB.prepare(
        'SELECT id FROM vip_tiers WHERE is_default = 1 ORDER BY id ASC LIMIT 1'
      ).first<{ id: number }>();

      const passwordHash = await hashPasswordPbkdf2(password);
      const envOwner = String(env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
      const targetOwnerEmail =
        envOwner && !LEGACY_ADMIN_EMAILS.includes(envOwner) ? envOwner : PRIMARY_ADMIN_EMAIL;
      const isPrimaryOwner = email === targetOwnerEmail;
      const fullPerms = JSON.stringify([...ADMIN_PERMISSION_KEYS]);

      let userId = 0;
      try {
        const ins = await env.DB.prepare(
          `INSERT INTO users (username, email, phone, country, dial_code, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, vip_tier_id, referred_by_id, preferred_currency, api_enabled, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, ?, ?, 'USD', ?, 1)`
        )
          .bind(
            username,
            email,
            normalizedPhone,
            country.slice(0, 80),
            dialCode,
            fullName,
            passwordHash,
            isPrimaryOwner ? 'admin' : 'user',
            isPrimaryOwner ? 1 : 0,
            isPrimaryOwner ? fullPerms : '[]',
            defaultVip?.id || null,
            referrer?.id || null,
            isPrimaryOwner ? 1 : 0
          )
          .run();

        userId = Number(ins.meta?.last_row_id || 0);
      } catch (insertErr) {
        const msg = insertErr instanceof Error ? insertErr.message : String(insertErr || '');
        if (/UNIQUE constraint failed/i.test(msg)) {
          return jsonResponse(
            {
              error: 'اسم المستخدم أو البريد الإلكتروني مسجل مسبقاً — يرجى تسجيل الدخول',
              code: msg.includes('users.email') ? 'EMAIL_EXISTS' : 'USERNAME_EXISTS',
              field: msg.includes('users.email') ? 'email' : 'username',
            },
            409
          );
        }
        throw insertErr;
      }

      if (!userId) {
        const createdByEmail = await env.DB.prepare(
          'SELECT id FROM users WHERE lower(trim(email)) = ? LIMIT 1'
        )
          .bind(email)
          .first<{ id: number }>();
        userId = Number(createdByEmail?.id || 0);
      }
      if (!userId) {
        return jsonResponse({ error: 'تعذر حفظ المستخدم في قاعدة البيانات D1' }, 500);
      }
      const myRefCode = `EX${userId}REF`;
      await env.DB.prepare('UPDATE users SET referral_code = ? WHERE id = ?')
        .bind(myRefCode, userId)
        .run();

      if (referrer && referrer.id !== userId) {
        await env.DB.prepare(
          "INSERT OR IGNORE INTO referrals (referrer_user_id, referred_user_id, commission_usd, status) VALUES (?, ?, 0, 'active')"
        )
          .bind(referrer.id, userId)
          .run();
      }

      const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<WorkerUserRow>();
      if (!user) {
        return jsonResponse({ error: 'تعذر إنشاء الحساب' }, 500);
      }

      const rawToken = randomHex(32);
      const tokenHash = await hashSessionToken(rawToken, env);
      await env.DB.prepare(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
      )
        .bind(tokenHash, userId, sqlExpiresAfter(30 * 24 * 60 * 60 * 1000))
        .run();

      return jsonResponse(
        { token: rawToken, user: await sanitizeWorkerUser(user, env) },
        201,
        { 'Set-Cookie': buildSessionCookie(rawToken, url) }
      );
    }

    if (url.pathname === '/api/auth/google' && request.method === 'POST') {
      try {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const idToken = String(body.id_token || '').trim();
        const accessToken = String(body.access_token || '').trim();
        const mode = String(body.mode || 'register').trim().toLowerCase() === 'login' ? 'login' : 'register';
        const expectedClientId = await getWorkerEffectiveGoogleClientId(env);
        const gProfile = await verifyWorkerGoogleCredentials(idToken, accessToken, expectedClientId);

        const user = await env.DB.prepare(
          "SELECT * FROM users WHERE (google_id IS NOT NULL AND trim(google_id) != '' AND google_id = ?) OR lower(trim(email)) = ? LIMIT 1"
        )
          .bind(gProfile.sub, gProfile.email)
          .first<WorkerUserRow>();

        if (user && Number(user.is_active ?? 1) === 0) {
          return jsonResponse(
            { error: 'هذا الحساب معطّل أو محظور حالياً، يرجى التواصل مع الإدارة' },
            403
          );
        }

        const existingCleanPhone = normalizeAuthDigits(user?.phone || '').trim().replace(/[\s()-]/g, '');
        const hasValidPhone = Boolean(user && existingCleanPhone.length >= 7);

        if (user && hasValidPhone) {
          if (!user.google_id) {
            await env.DB.prepare('UPDATE users SET google_id = ? WHERE id = ?')
              .bind(gProfile.sub, user.id)
              .run();
          }
          if (user.totp_enabled || user.pin_enabled) {
            const challengeToken = randomHex(32);
            const challengeHash = await hashSessionToken(challengeToken, env);
            await env.DB.prepare(
              "DELETE FROM two_factor_challenges WHERE expires_at <= datetime('now')"
            ).run();
            await env.DB.prepare(
              'INSERT INTO two_factor_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)'
            )
              .bind(challengeHash, user.id, sqlExpiresAfter(5 * 60 * 1000))
              .run();
            return jsonResponse({
              requires_2fa: true,
              challenge_token: challengeToken,
              methods: { totp: Boolean(user.totp_enabled), pin: Boolean(user.pin_enabled) },
            });
          }

          const rawToken = randomHex(32);
          const tokenHash = await hashSessionToken(rawToken, env);
          await env.DB.prepare(
            'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
          )
            .bind(tokenHash, user.id, sqlExpiresAfter(30 * 24 * 60 * 60 * 1000))
            .run();
          const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
            .bind(user.id)
            .first<WorkerUserRow>();
          return jsonResponse(
            { token: rawToken, user: await sanitizeWorkerUser(fresh || user, env) },
            200,
            { 'Set-Cookie': buildSessionCookie(rawToken, url) }
          );
        }

        const pendingToken = await signPendingGoogleToken({ ...gProfile, mode }, env);
        return jsonResponse({
          needs_profile: true,
          google_pending_token: pendingToken,
          profile: {
            email: gProfile.email,
            full_name: user?.full_name || gProfile.full_name,
            existing_country: user?.country || '',
            existing_dial_code: user?.dial_code || '',
            existing_phone: user?.phone || '',
          },
        });
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'تعذر تسجيل الدخول عبر Google' },
          400
        );
      }
    }

    if (url.pathname === '/api/auth/google/complete' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const pendingToken = String(body.google_pending_token || '').trim();
      const gProfile = await verifyPendingGoogleToken(pendingToken, env);
      if (!gProfile) {
        return jsonResponse({ error: 'انتهت جلسة Google، يرجى المحاولة مرة أخرى' }, 401);
      }

      const country = String(body.country || '').trim();
      const dialCode = normalizeAuthDigits(body.dial_code).trim().replace(/\s+/g, '');
      const rawCleanPhone = normalizeAuthDigits(body.phone).trim().replace(/[\s()-]/g, '');
      const cleanPhone = rawCleanPhone.startsWith('00') ? `+${rawCleanPhone.slice(2)}` : rawCleanPhone;

      if (!country || !/^\+\d{1,4}$/.test(dialCode) || !/^\+?\d{7,16}$/.test(cleanPhone)) {
        return jsonResponse(
          { error: 'يرجى اختيار البلد وإدخال رقم هاتف صحيح مع رمز الاتصال' },
          400
        );
      }

      const normalizedPhone = cleanPhone.startsWith('+')
        ? cleanPhone
        : `${dialCode}${cleanPhone.replace(/^0+/, '')}`;

      let user = await env.DB.prepare(
        "SELECT * FROM users WHERE (google_id IS NOT NULL AND trim(google_id) != '' AND google_id = ?) OR lower(trim(email)) = ? LIMIT 1"
      )
        .bind(gProfile.sub, gProfile.email)
        .first<WorkerUserRow>();

      if (user && Number(user.is_active ?? 1) === 0) {
        return jsonResponse(
          { error: 'هذا الحساب معطّل أو محظور حالياً، يرجى التواصل مع الإدارة' },
          403
        );
      }

      const phoneConflict = await findWorkerUserByPhone(
        buildAuthPhoneVariants(normalizedPhone, dialCode),
        user?.id || 0
      );
      if (phoneConflict) {
        return jsonResponse(
          {
            error: 'رقم الهاتف مسجل لحساب آخر بالفعل',
            code: 'PHONE_EXISTS',
            field: 'phone',
          },
          409
        );
      }

      if (user) {
        await env.DB.prepare(
          `UPDATE users
           SET google_id = ?, country = ?, dial_code = ?, phone = ?,
               full_name = CASE WHEN trim(full_name) = '' THEN ? ELSE full_name END
           WHERE id = ?`
        )
          .bind(
            gProfile.sub,
            country.slice(0, 80),
            dialCode,
            normalizedPhone,
            gProfile.full_name,
            user.id
          )
          .run();
        user = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
          .bind(user.id)
          .first<WorkerUserRow>();
      } else {
        const username = await generateWorkerUniqueUsername(gProfile.email, env);
        const refInput = String(body.referral_code || '').trim().toUpperCase();
        const referrer = refInput
          ? await env.DB.prepare(
              'SELECT id FROM users WHERE upper(referral_code) = ? AND coalesce(is_active, 1) = 1'
            )
              .bind(refInput)
              .first<{ id: number }>()
          : null;
        const defaultVip = await env.DB.prepare(
          'SELECT id FROM vip_tiers WHERE is_default = 1 ORDER BY id ASC LIMIT 1'
        ).first<{ id: number }>();
        const randomPassHash = await hashPasswordPbkdf2(randomHex(24));
        const envOwner = String(env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
        const targetOwnerEmail =
          envOwner && !LEGACY_ADMIN_EMAILS.includes(envOwner) ? envOwner : PRIMARY_ADMIN_EMAIL;
        const isPrimaryOwner = gProfile.email.toLowerCase() === targetOwnerEmail;
        const fullPerms = JSON.stringify([...ADMIN_PERMISSION_KEYS]);

        const ins = await env.DB.prepare(
          `INSERT INTO users (username, email, phone, country, dial_code, google_id, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, vip_tier_id, referred_by_id, preferred_currency, api_enabled, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, ?, ?, 'USD', ?, 1)`
        )
          .bind(
            username,
            gProfile.email,
            normalizedPhone,
            country.slice(0, 80),
            dialCode,
            gProfile.sub,
            gProfile.full_name,
            randomPassHash,
            isPrimaryOwner ? 'admin' : 'user',
            isPrimaryOwner ? 1 : 0,
            isPrimaryOwner ? fullPerms : '[]',
            defaultVip?.id || null,
            referrer?.id || null,
            isPrimaryOwner ? 1 : 0
          )
          .run();
        let newId = Number(ins.meta?.last_row_id || 0);
        if (!newId) {
          const createdByEmail = await env.DB.prepare(
            'SELECT id FROM users WHERE lower(trim(email)) = ? LIMIT 1'
          )
            .bind(gProfile.email)
            .first<{ id: number }>();
          newId = Number(createdByEmail?.id || 0);
        }
        if (!newId) {
          return jsonResponse({ error: 'تعذر حفظ المستخدم في قاعدة البيانات D1' }, 500);
        }
        await env.DB.prepare('UPDATE users SET referral_code = ? WHERE id = ?')
          .bind(`EX${newId}REF`, newId)
          .run();
        if (referrer && referrer.id !== newId) {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO referrals (referrer_user_id, referred_user_id, commission_usd, status) VALUES (?, ?, 0, 'active')"
          )
            .bind(referrer.id, newId)
            .run();
        }
        user = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
          .bind(newId)
          .first<WorkerUserRow>();
      }

      if (!user) {
        return jsonResponse({ error: 'تعذر إتمام التسجيل' }, 500);
      }

      if (user.totp_enabled || user.pin_enabled) {
        const challengeToken = randomHex(32);
        const challengeHash = await hashSessionToken(challengeToken, env);
        await env.DB.prepare(
          "DELETE FROM two_factor_challenges WHERE expires_at <= datetime('now')"
        ).run();
        await env.DB.prepare(
          'INSERT INTO two_factor_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)'
        )
          .bind(challengeHash, user.id, sqlExpiresAfter(5 * 60 * 1000))
          .run();
        return jsonResponse({
          requires_2fa: true,
          challenge_token: challengeToken,
          methods: { totp: Boolean(user.totp_enabled), pin: Boolean(user.pin_enabled) },
        });
      }

      const rawToken = randomHex(32);
      const tokenHash = await hashSessionToken(rawToken, env);
      await env.DB.prepare(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
      )
        .bind(tokenHash, user.id, sqlExpiresAfter(30 * 24 * 60 * 60 * 1000))
        .run();

      return jsonResponse(
        { token: rawToken, user: await sanitizeWorkerUser(user, env) },
        201,
        { 'Set-Cookie': buildSessionCookie(rawToken, url) }
      );
    }

    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      const rawToken = extractRawToken(request);
      if (rawToken) {
        const hmacHash = await hashSessionToken(rawToken, env);
        const shaHash = await sha256Hex(rawToken);
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ? OR token_hash = ?')
          .bind(hmacHash, shaHash)
          .run();
      }
      return jsonResponse({ ok: true }, 200, {
        'Set-Cookie': buildSessionCookie('', url, 0),
      });
    }

    if (url.pathname === '/api/auth/me' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) {
        return jsonResponse({ error: 'Authentication required' }, 401);
      }
      return jsonResponse({ user: await sanitizeWorkerUser(sessionUser, env) });
    }

    // ==================== 2FA ENDPOINTS ====================
    if (url.pathname === '/api/auth/2fa/status' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      return jsonResponse({
        totp_enabled: Boolean(sessionUser.totp_enabled),
        pin_enabled: Boolean(sessionUser.pin_enabled),
      });
    }

    if (url.pathname === '/api/auth/2fa/totp/setup' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const secret = generateWorkerBase32Secret(20);
      const label = encodeURIComponent(`JOZEF CARD:${sessionUser.email}`);
      const issuer = encodeURIComponent('JOZEF CARD');
      const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
      const qrSvg = await QRCode.toString(otpauthUrl, {
        type: 'svg',
        width: 200,
        margin: 1,
        color: { dark: '#0284C7', light: '#FFFFFF' },
      });
      await env.DB.prepare('UPDATE users SET totp_secret = ? WHERE id = ?')
        .bind(secret, sessionUser.id)
        .run();
      return jsonResponse({ secret, otpauth_url: otpauthUrl, qr_svg: qrSvg });
    }

    if (url.pathname === '/api/auth/2fa/totp/enable' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as { code?: string };
      const code = String(body.code || '').trim();
      const row = await env.DB.prepare('SELECT totp_secret FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<{ totp_secret: string }>();
      if (!row?.totp_secret) {
        return jsonResponse({ error: 'يرجى توليد رمز Secret ورمز QR أولاً' }, 400);
      }
      if (!(await verifyTotpCode(row.totp_secret, code))) {
        return jsonResponse({ error: 'كود التحقق من Google Authenticator غير صحيح' }, 400);
      }
      await env.DB.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').bind(sessionUser.id).run();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      return jsonResponse({ user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/auth/2fa/totp/disable' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      await env.DB.prepare("UPDATE users SET totp_enabled = 0, totp_secret = '' WHERE id = ?")
        .bind(sessionUser.id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      return jsonResponse({ user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/auth/2fa/pin/enable' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as { pin?: string; confirm_pin?: string };
      const pin = String(body.pin || '').trim();
      const confirmPin = String(body.confirm_pin || '').trim();
      if (!/^\d{4}$/.test(pin)) {
        return jsonResponse({ error: 'رمز PIN يجب أن يتكون من 4 أرقام بالضبط' }, 400);
      }
      if (pin !== confirmPin) {
        return jsonResponse({ error: 'رمز PIN وتأكيد PIN غير متطابقين' }, 400);
      }
      const pinHash = await hashPasswordPbkdf2(pin);
      await env.DB.prepare('UPDATE users SET pin_enabled = 1, pin_hash = ? WHERE id = ?')
        .bind(pinHash, sessionUser.id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      return jsonResponse({ user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/auth/2fa/pin/disable' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as { current_pin?: string };
      const currentPin = String(body.current_pin || '').trim();
      if (sessionUser.pin_enabled && sessionUser.pin_hash && currentPin) {
        if (!(await verifyPassword(currentPin, sessionUser.pin_hash))) {
          return jsonResponse({ error: 'رمز PIN الحالي غير صحيح' }, 400);
        }
      }
      await env.DB.prepare("UPDATE users SET pin_enabled = 0, pin_hash = '' WHERE id = ?")
        .bind(sessionUser.id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      return jsonResponse({ user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    // ==================== USER TELEGRAM NOTIFICATIONS ====================
    if (url.pathname === '/api/user/telegram' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const [flags, linkToken] = await Promise.all([
        getWorkerPublicSmartAlertsFlags(env),
        getOrCreateWorkerUserTelegramLinkToken(env, sessionUser.id),
      ]);
      return jsonResponse({
        enabled: flags.customer_telegram_notify_enabled,
        bot_username: flags.telegram_bot_username,
        telegram_chat_id: sessionUser.telegram_chat_id || '',
        telegram_username: sessionUser.telegram_username || '',
        telegram_notify_enabled:
          sessionUser.telegram_notify_enabled === undefined ? true : Boolean(sessionUser.telegram_notify_enabled),
        link_token: linkToken,
      });
    }

    if (url.pathname === '/api/user/telegram' && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const hasChatField = body.telegram_chat_id !== undefined;
      const rawChat = hasChatField
        ? String(body.telegram_chat_id || '').trim()
        : sessionUser.telegram_chat_id || '';
      if (hasChatField && rawChat && !isValidWorkerTelegramChatId(rawChat)) {
        return jsonResponse(
          { error: 'معرف Telegram Chat ID غير صالح (يجب أن يتكون من أرقام فقط مثل 123456789)' },
          400
        );
      }

      const nextNotifyEnabled =
        body.telegram_notify_enabled !== undefined
          ? body.telegram_notify_enabled
            ? 1
            : 0
          : sessionUser.telegram_notify_enabled ?? 1;

      const nextUsername = hasChatField && !rawChat ? '' : sessionUser.telegram_username || '';
      await env.DB.prepare(
        'UPDATE users SET telegram_chat_id = ?, telegram_username = ?, telegram_notify_enabled = ? WHERE id = ?'
      )
        .bind(rawChat, nextUsername, nextNotifyEnabled, sessionUser.id)
        .run();

      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      return jsonResponse({ ok: true, user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/user/telegram/sync' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const outcome = await syncWorkerUserTelegramLinkFromUpdates(env, sessionUser.id);
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      const sanitizedUser = updated ? await sanitizeWorkerUser(updated, env) : null;
      if (!outcome.linked) {
        return jsonResponse(
          {
            ok: false,
            linked: false,
            error: outcome.error || 'لم يتم العثور على رسالة الربط بعد',
            user: sanitizedUser,
          },
          400
        );
      }
      return jsonResponse({
        ok: true,
        linked: true,
        chat_id: outcome.chat_id,
        username: outcome.username || '',
        user: sanitizedUser,
      });
    }

    if (url.pathname === '/api/user/telegram/test' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const cfg = await getWorkerSmartAlertsConfig(env);
      if (!cfg.enabled || !cfg.customer_order_notify_enabled || !cfg.bot_token) {
        return jsonResponse({ error: 'إشعارات العملاء عبر تيليجرام غير مفعّلة حالياً من الإدارة' }, 400);
      }
      const chatId = String(sessionUser.telegram_chat_id || '').trim();
      if (!isValidWorkerTelegramChatId(chatId)) {
        return jsonResponse({ error: 'يرجى ربط حساب تيليجرام أو إدخال Chat ID أولاً' }, 400);
      }
      const sent = await sendWorkerTelegramMessage(
        cfg.bot_token,
        chatId,
        `🔔 رسالة تجريبية من JOZEF CARD\nمرحباً ${sessionUser.full_name || sessionUser.username}، ستصلك إشعارات حالة طلباتك هنا فورياً.`
      );
      if (!sent.ok) {
        return jsonResponse({ error: sent.error || 'تعذر إرسال الرسالة التجريبية عبر تيليجرام' }, 502);
      }
      return jsonResponse({ ok: true });
    }

    // ==================== BOOTSTRAP & PUBLIC STOREFRONT ====================
    if (url.pathname === '/api/bootstrap' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      const [
        settingsRes,
        slidersRes,
        categoriesRes,
        socialRes,
        tickerRes,
        currenciesRes,
        vipRes,
        pmRes,
        prodCntRes,
      ] = await Promise.all([
        env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>(),
        env.DB.prepare('SELECT * FROM sliders WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all(),
        env.DB.prepare('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all(),
        env.DB.prepare('SELECT * FROM social_links WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all(),
        env.DB.prepare('SELECT * FROM news_ticker WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all(),
        env.DB.prepare('SELECT * FROM currencies WHERE is_hidden = 0 ORDER BY sort_order ASC, id ASC').all(),
        env.DB.prepare('SELECT * FROM vip_tiers WHERE is_hidden = 0 ORDER BY required_spend_usd ASC, id ASC').all(),
        env.DB.prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC').all(),
        env.DB.prepare('SELECT COUNT(*) as cnt FROM products WHERE is_active = 1').first<{ cnt: number }>(),
      ]);

      const settings: Record<string, unknown> = {};
      for (const r of settingsRes.results) {
        if (JSON_SETTING_KEYS.has(r.key)) {
          try {
            settings[r.key] = JSON.parse(r.value);
          } catch {
            settings[r.key] = r.value;
          }
        } else {
          settings[r.key] = r.value;
        }
      }

      const unreadNotifs = sessionUser
        ? await env.DB.prepare(
            'SELECT COUNT(*) as cnt FROM notifications WHERE (user_id IS NULL OR user_id = ?) AND is_read = 0 AND COALESCE(is_test, 0) = 0'
          )
            .bind(sessionUser.id)
            .first<{ cnt: number }>()
        : { cnt: 0 };

      const publicAlertFlags = await getWorkerPublicSmartAlertsFlags(env);
      const sandboxCfg = await getWorkerAutoDepositSandboxConfig(env);

      settings.theme_colors_json = {
        ...DEFAULT_THEME_COLORS,
        ...((settings.theme_colors_json && typeof settings.theme_colors_json === 'object'
          ? settings.theme_colors_json
          : {}) as Record<string, string>),
      };
      settings.google_client_id =
        resolveEnvGoogleClientId(env) ||
        String(settings.google_client_id || '').trim() ||
        DEFAULT_GOOGLE_CLIENT_ID;
      settings.r2_public_url = sanitizeWorkerR2PublicUrl(env.R2_PUBLIC_URL);
      settings.customer_telegram_notify_enabled = publicAlertFlags.customer_telegram_notify_enabled;
      settings.telegram_bot_username = publicAlertFlags.telegram_bot_username;
      settings.auto_deposit_simulation_active = Boolean(sandboxCfg.env_forced);
      delete settings.sam_api_key;
      delete settings.sam_api_token;
      delete settings[WORKER_SMART_ALERTS_SETTINGS_KEY];
      delete settings[WORKER_AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY];

      const safeMethods = pmRes.results.map((m) => sanitizeWorkerDepositMethodForClient(m as Record<string, unknown>));

      const isAdminCaller = sessionUser?.role === 'admin';
      const safeCategories = (categoriesRes.results as Array<Record<string, unknown>>).map((c) => {
        if (isAdminCaller) return c;
        const { external_provider_id: _ep, external_category_id: _ec, ...rest } = c;
        return rest;
      });

      return jsonResponse({
        store_name: String(settings.store_name || 'JOZEF CARD'),
        settings,
        sliders: slidersRes.results,
        categories: safeCategories,
        social_links: socialRes.results,
        news_ticker: tickerRes.results,
        floating_social_enabled: String(settings.floating_social_enabled ?? '1') === '1',
        currencies: currenciesRes.results,
        vip_tiers: vipRes.results,
        payment_methods: safeMethods,
        deposit_methods: safeMethods,
        unread_notifications_count: Number(unreadNotifs?.cnt || 0),
        products_count: Number(prodCntRes?.cnt || 0),
        user: sessionUser ? await sanitizeWorkerUser(sessionUser, env) : null,
      });
    }

    if (url.pathname === '/api/uploads' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }

      const payload = (await request.json().catch(() => ({}))) as { data_url?: string };
      const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(
        String(payload.data_url || '').trim()
      );
      if (!match) {
        return jsonResponse({ error: 'Unsupported image format' }, 400);
      }
      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
      const bytes = decodeBase64ToBytes(match[2]);
      if (bytes.length === 0 || bytes.length > 1_500_000) {
        return jsonResponse({ error: 'File too large' }, 400);
      }

      const isPng = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      const isJpg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      const isWebp =
        bytes.length >= 12 &&
        String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
        String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
      if ((ext === 'png' && !isPng) || (ext === 'jpg' && !isJpg) || (ext === 'webp' && !isWebp)) {
        return jsonResponse({ error: 'Invalid image signature' }, 400);
      }

      const fileName = `${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
      const r2Key = `media/${fileName}`;
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const r2 = getR2Bucket(env);
      if (r2) {
        await r2.put(r2Key, bytes, {
          httpMetadata: {
            contentType: mime,
            cacheControl: 'public, max-age=31536000, immutable',
          },
        });
      } else {
        await env.DB.prepare(
          'INSERT INTO media_assets (file_key, mime_type, data_base64) VALUES (?, ?, ?) ON CONFLICT(file_key) DO UPDATE SET mime_type = excluded.mime_type, data_base64 = excluded.data_base64'
        )
          .bind(fileName, mime, toBase64Bytes(bytes))
          .run();
      }
      const r2PublicBase = sanitizeWorkerR2PublicUrl(env.R2_PUBLIC_URL);
      const publicUrl = r2 && r2PublicBase ? `${r2PublicBase}/${r2Key}` : `/media/${fileName}`;
      return jsonResponse(
        { url: publicUrl, fallback_url: `/media/${fileName}`, key: r2Key, mime, size: bytes.length },
        201
      );
    }

    if (url.pathname === '/api/social-links' && request.method === 'GET') {
      const [linksRes, settings] = await Promise.all([
        env.DB.prepare('SELECT * FROM social_links WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all(),
        getWorkerSettingsMap(env),
      ]);
      return jsonResponse({
        social_links: linksRes.results,
        floating_social_enabled: String(settings.floating_social_enabled ?? '1') === '1',
      });
    }

    if (url.pathname === '/api/news-ticker' && request.method === 'GET') {
      const res = await env.DB.prepare(
        'SELECT * FROM news_ticker WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
      ).all();
      return jsonResponse({ news_ticker: res.results });
    }

    if (url.pathname === '/api/sliders' && request.method === 'GET') {
      const res = await env.DB.prepare(
        'SELECT * FROM sliders WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
      ).all();
      return jsonResponse({ sliders: res.results });
    }

    if (url.pathname === '/api/categories' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      const isAdminCaller = sessionUser?.role === 'admin';
      const res = await env.DB.prepare(
        'SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
      ).all<Record<string, unknown>>();
      const categories = isAdminCaller
        ? res.results
        : res.results.map((c) => {
            const { external_provider_id: _ep, external_category_id: _ec, ...rest } = c;
            return rest;
          });
      return jsonResponse({ categories });
    }

    if (url.pathname === '/api/products' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      const isAdminCaller = sessionUser?.role === 'admin';
      const categoryId = Number(url.searchParams.get('category_id') || 0);
      const query = String(url.searchParams.get('q') || '').trim().toLowerCase();
      let res;
      if (categoryId > 0) {
        const descIds = await getWorkerDescendantCategoryIds(env, categoryId);
        const targetIds = descIds.length > 0 ? descIds : [categoryId];
        const placeholders = targetIds.map(() => '?').join(', ');
        res = await env.DB.prepare(
          `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                  c.image_url as category_image_url, c.parent_id as parent_category_id,
                  (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
           FROM products p JOIN categories c ON c.id = p.category_id
           WHERE p.is_active = 1 AND p.is_visible = 1 AND p.category_id IN (${placeholders})
           ORDER BY p.sort_order ASC, p.id ASC`
        )
          .bind(...targetIds)
          .all<Record<string, unknown>>();
      } else if (query) {
        const like = `%${query}%`;
        res = await env.DB.prepare(
          `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                  c.image_url as category_image_url, c.parent_id as parent_category_id,
                  (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
           FROM products p JOIN categories c ON c.id = p.category_id
           WHERE p.is_active = 1 AND p.is_visible = 1
             AND (lower(p.name_ar) LIKE ? OR lower(p.name_en) LIKE ? OR lower(p.description_ar) LIKE ? OR lower(p.description_en) LIKE ?)
           ORDER BY p.sort_order ASC, p.id ASC`
        )
          .bind(like, like, like, like)
          .all<Record<string, unknown>>();
      } else {
        res = await env.DB.prepare(
          `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                  c.image_url as category_image_url, c.parent_id as parent_category_id,
                  (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
           FROM products p JOIN categories c ON c.id = p.category_id
           WHERE p.is_active = 1 AND p.is_visible = 1
           ORDER BY p.sort_order ASC, p.id ASC`
        ).all<Record<string, unknown>>();
      }
      const vipTierId = sessionUser?.vip_tier_id || null;
      const userDiscount = normalizeWorkerUserDiscount(sessionUser?.discount_percent);
      const vipContext = await resolveWorkerVipContext(env, vipTierId);
      const enriched = res.results.map((row) => {
        const basePrice = Number(row.price_usd || 0);
        const effectivePrice = computeWorkerEffectivePrice(
          { id: Number(row.id), price_usd: basePrice, cost_usd: Number(row.cost_usd || 0) },
          vipContext,
          userDiscount
        );
        const isAvailableFlag = Number(row.is_available ?? 1) === 1;
        const stockRemaining = Number(row.stock_remaining || 0);
        const isInStock =
          isAvailableFlag && (String(row.product_type) !== 'stock' || stockRemaining > 0);
        let safeRow: Record<string, unknown> = row;
        if (!isAdminCaller) {
          const {
            provider_id: _pid,
            provider_name: _pname,
            provider_product_code: _pcode,
            provider_product_type: _ptype,
            parent_external_id: _pext,
            cost_usd: _cost,
            ...stripped
          } = row;
          safeRow = stripped;
        }
        return {
          ...safeRow,
          is_available: isAvailableFlag,
          stock_remaining: stockRemaining,
          is_in_stock: isInStock,
          base_price_usd: basePrice,
          effective_price_usd: effectivePrice,
        };
      });
      return jsonResponse({ products: enriched });
    }

    // ==================== AUTHENTICATED USER ROUTES IN D1 ====================
    if (url.pathname === '/api/user/currency' && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as { currency?: string };
      const currency = String(body.currency || '').trim().toUpperCase();
      const settings = await getWorkerSettingsMap(env);
      const rates = (settings.exchange_rates as Record<string, number>) || { USD: 1 };
      const curRow = await env.DB.prepare('SELECT code FROM currencies WHERE upper(code) = ? LIMIT 1')
        .bind(currency)
        .first<{ code: string }>();
      if (!currency || (!rates[currency] && !curRow)) {
        return jsonResponse({ error: 'Unsupported currency' }, 400);
      }
      await env.DB.prepare('UPDATE users SET preferred_currency = ? WHERE id = ?')
        .bind(currency, sessionUser.id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
        .bind(sessionUser.id)
        .first<WorkerUserRow>();
      return jsonResponse({ user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/orders' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      await syncWorkerOpenProviderOrders(env, { userId: sessionUser.id, limit: 12 }).catch(() => null);
      const res = await env.DB.prepare(
        `SELECT o.*,
                CASE
                  WHEN LOWER(COALESCE(o.order_source, '')) = 'api' THEN 'api'
                  WHEN COALESCE(o.order_source, '') = '' AND EXISTS (
                    SELECT 1 FROM wallet_transactions wt
                    WHERE wt.user_id = o.user_id AND wt.reference_code = o.order_code AND wt.payment_method = 'api'
                  ) THEN 'api'
                  ELSE 'web'
                END AS source
         FROM orders o
         WHERE o.user_id = ?
         ORDER BY o.id DESC
         LIMIT 200`
      )
        .bind(sessionUser.id)
        .all<Record<string, unknown>>();
      const orders = res.results.map((row) => ({
        ...row,
        order_source: row.source === 'api' ? 'api' : String(row.order_source || 'web'),
      }));
      const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
      return jsonResponse({ orders, user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined });
    }

    const userOrderCheckMatch = /^\/api\/orders\/(\d+)\/check-provider$/.exec(url.pathname);
    if (userOrderCheckMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const orderId = Number(userOrderCheckMatch[1]);
      const owned = await env.DB.prepare('SELECT id FROM orders WHERE id = ? AND user_id = ?')
        .bind(orderId, sessionUser.id)
        .first<{ id: number }>();
      if (!owned) return jsonResponse({ error: 'الطلب غير موجود' }, 404);
      const syncOutcome = await syncWorkerProviderOrderStatusDetailed(env, orderId, true).catch((err) => ({
        ok: false,
        changed: false,
        status: '',
        normalizedStatus: '',
        error: (err as Error)?.message || 'تعذر فحص حالة الطلب',
      }));
      const orderRow = await env.DB.prepare(
        `SELECT o.*,
                CASE
                  WHEN LOWER(COALESCE(o.order_source, '')) = 'api' THEN 'api'
                  WHEN COALESCE(o.order_source, '') = '' AND EXISTS (
                    SELECT 1 FROM wallet_transactions wt
                    WHERE wt.user_id = o.user_id AND wt.reference_code = o.order_code AND wt.payment_method = 'api'
                  ) THEN 'api'
                  ELSE 'web'
                END AS source
         FROM orders o
         WHERE o.id = ? AND o.user_id = ?`
      )
        .bind(orderId, sessionUser.id)
        .first<Record<string, unknown>>();
      const order = orderRow
        ? { ...orderRow, order_source: orderRow.source === 'api' ? 'api' : String(orderRow.order_source || 'web') }
        : null;
      const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
      return jsonResponse({ order, sync_outcome: syncOutcome, user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined });
    }

    const userOrderGetMatch = /^\/api\/orders\/(\d+)$/.exec(url.pathname);
    if (userOrderGetMatch && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const orderId = Number(userOrderGetMatch[1]);
      const owned = await env.DB.prepare('SELECT id, status, provider_id FROM orders WHERE id = ? AND user_id = ?')
        .bind(orderId, sessionUser.id)
        .first<{ id: number; status: string; provider_id: number | null }>();
      if (!owned) return jsonResponse({ error: 'الطلب غير موجود' }, 404);
      if ((owned.status === 'pending' || owned.status === 'processing') && owned.provider_id) {
        await syncWorkerProviderOrderStatus(env, orderId, false).catch(() => null);
      }
      const orderRow = await env.DB.prepare(
        `SELECT o.*,
                CASE
                  WHEN LOWER(COALESCE(o.order_source, '')) = 'api' THEN 'api'
                  WHEN COALESCE(o.order_source, '') = '' AND EXISTS (
                    SELECT 1 FROM wallet_transactions wt
                    WHERE wt.user_id = o.user_id AND wt.reference_code = o.order_code AND wt.payment_method = 'api'
                  ) THEN 'api'
                  ELSE 'web'
                END AS source
         FROM orders o
         WHERE o.id = ? AND o.user_id = ?`
      )
        .bind(orderId, sessionUser.id)
        .first<Record<string, unknown>>();
      const order = orderRow
        ? { ...orderRow, order_source: orderRow.source === 'api' ? 'api' : String(orderRow.order_source || 'web') }
        : null;
      const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
      return jsonResponse({ order, user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined });
    }

    if (url.pathname === '/api/disputes' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const res = await env.DB.prepare('SELECT * FROM disputes WHERE user_id = ? ORDER BY id DESC LIMIT 100')
        .bind(sessionUser.id)
        .all();
      return jsonResponse({ disputes: res.results });
    }

    if (url.pathname === '/api/disputes' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as { order_id?: number; reason?: string };
      const orderId = Number(body.order_id || 0);
      const reason = String(body.reason || '').trim().slice(0, 600);
      if (!orderId || !reason) {
        return jsonResponse({ error: 'يرجى تحديد الطلب وكتابة سبب الاعتراض' }, 400);
      }
      const ord = await env.DB.prepare('SELECT id, order_code FROM orders WHERE id = ? AND user_id = ?')
        .bind(orderId, sessionUser.id)
        .first<{ id: number; order_code: string }>();
      if (!ord) return jsonResponse({ error: 'الطلب غير موجود' }, 404);
      const existing = await env.DB.prepare(
        "SELECT id FROM disputes WHERE order_id = ? AND status = 'pending' LIMIT 1"
      )
        .bind(ord.id)
        .first();
      if (existing) {
        return jsonResponse({ error: 'يوجد طلب اعتراض قيد المراجعة مسبقاً لهذا الطلب' }, 409);
      }
      const ins = await env.DB.prepare(
        "INSERT INTO disputes (order_id, order_code, user_id, reason, status) VALUES (?, ?, ?, ?, 'pending')"
      )
        .bind(ord.id, ord.order_code, sessionUser.id, reason)
        .run();
      const created = await env.DB.prepare('SELECT * FROM disputes WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ dispute: created }, 201);
    }

    if (url.pathname === '/api/wallet/transactions' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const txRes = await env.DB.prepare(
        'SELECT * FROM wallet_transactions WHERE user_id = ? AND COALESCE(is_test, 0) = 0 ORDER BY id DESC LIMIT 250'
      )
        .bind(sessionUser.id)
        .all<{ type: string; status: string; amount_usd: number }>();
      let totalPurchases = 0;
      let totalIncoming = 0;
      for (const tx of txRes.results) {
        const amt = Number(tx.amount_usd || 0);
        if (tx.type === 'purchase' && tx.status === 'approved') {
          totalPurchases += Math.abs(amt);
        } else if ((tx.type === 'deposit' && tx.status === 'approved') || (tx.type === 'admin_adjust' && amt > 0)) {
          totalIncoming += amt;
        }
      }
      return jsonResponse({
        transactions: txRes.results,
        summary: {
          current_balance_usd: Number(sessionUser.balance_usd || 0),
          total_purchases_usd: Number(totalPurchases.toFixed(2)),
          total_incoming_usd: Number(totalIncoming.toFixed(2)),
          debit_balance_usd: Number(sessionUser.debit_balance_usd || 0),
        },
      });
    }

    if (url.pathname === '/api/deposit-methods' && request.method === 'GET') {
      const res = await env.DB.prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC').all();
      const safeMethods = res.results.map((m) => sanitizeWorkerDepositMethodForClient(m as Record<string, unknown>));
      return jsonResponse({ deposit_methods: safeMethods, payment_methods: safeMethods });
    }

    if (url.pathname === '/api/deposits' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const res = await env.DB.prepare(
        `SELECT d.*, dm.name_ar as method_name_ar, dm.name_en as method_name_en, dm.image_url as method_image_url
         FROM deposits d
         LEFT JOIN payment_methods dm ON dm.id = d.deposit_method_id
         WHERE d.user_id = ? AND COALESCE(d.is_test, 0) = 0
         ORDER BY d.id DESC LIMIT 100`
      )
        .bind(sessionUser.id)
        .all();
      return jsonResponse({ deposits: res.results });
    }

    if ((url.pathname === '/api/wallet/recharge' || url.pathname === '/api/deposits') && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const paymentMethodId = Number(body.deposit_method_id || body.payment_method_id || body.methodId || body.paymentMethodId || 0);
      let paymentMethod = String(body.payment_method || '').trim().slice(0, 120);
      let referenceCode = String(body.reference_code ?? body.transactionRef ?? '').trim().slice(0, 120);
      const note = String(body.note || '').trim().slice(0, 300);
      const proofUrl = String(body.proof_url || '').trim();
      const customFieldsRaw =
        body.custom_fields && typeof body.custom_fields === 'object' ? (body.custom_fields as Record<string, unknown>) : {};

      let methodRow: Record<string, unknown> | null = null;
      const cleanedCustomFields: Record<string, string> = {};
      if (paymentMethodId > 0) {
        methodRow = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?')
          .bind(paymentMethodId)
          .first<Record<string, unknown>>();
        if (!methodRow) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
        if (Number(methodRow.is_active ?? 1) !== 1) return jsonResponse({ error: 'وسيلة الإيداع غير متاحة حالياً' }, 400);
        paymentMethod = String(methodRow.name_ar || methodRow.name_en || paymentMethod);
      }

      const depositCurrency = String(methodRow?.currency_code || body.currency_code || 'USD').trim().toUpperCase() || 'USD';
      const rateUsed = await resolveWorkerCurrencyRate(env, depositCurrency);
      const rawLocalAmount =
        body.local_amount !== undefined
          ? parseWorkerDecimal(body.local_amount)
          : body.originalAmount !== undefined
            ? parseWorkerDecimal(body.originalAmount)
            : 0;
      const rawAmountUsd = parseWorkerDecimal(body.amount_usd ?? body.amount ?? 0);
      let localAmount = 0;
      let amountUsd = 0;
      if (Number.isFinite(rawLocalAmount) && rawLocalAmount > 0) {
        localAmount = roundWorkerDecimal(rawLocalAmount, 4);
        amountUsd = roundWorkerDecimal(localAmount / rateUsed, 4);
      } else if (body.amount !== undefined && body.amount_usd === undefined && depositCurrency !== 'USD') {
        localAmount = roundWorkerDecimal(rawAmountUsd, 4);
        amountUsd = roundWorkerDecimal(localAmount / rateUsed, 4);
      } else {
        amountUsd = roundWorkerDecimal(rawAmountUsd, 4);
        localAmount = roundWorkerDecimal(amountUsd * rateUsed, 4);
      }

      const isAutomatic = String(methodRow?.deposit_type || 'manual').trim().toLowerCase() === 'automatic';
      const samMode = String(body.sam_mode || body.mode || (referenceCode ? 'transaction' : 'invoice')).trim().toLowerCase();

      const cleanGrossAmount = roundWorkerDecimal(amountUsd, 4);
      const commission = calculateWorkerDepositCommission({
        grossAmountUsd: cleanGrossAmount,
        feePercent: methodRow ? parseWorkerDecimal(methodRow.fee_percent || 0) : 0,
        discountEnabled: Boolean(methodRow?.discount_enabled),
        discountPercent: methodRow ? parseWorkerDecimal(methodRow.discount_percent || 0) : 0,
      });
      const cleanNetAmount = commission.netAmountUsd;

      if (methodRow) {
        const minAmt = Number(methodRow.min_amount_usd || 0.01);
        const maxAmt = Math.max(minAmt, Number(methodRow.max_amount_usd || 50000));
        if (!Number.isFinite(cleanGrossAmount) || cleanGrossAmount < minAmt || cleanGrossAmount > maxAmt) {
          return jsonResponse({ error: `المبلغ المقابل بالدولار يجب أن يكون بين $${minAmt} و $${maxAmt}` }, 400);
        }
        if (!isAutomatic && methodRow.requires_proof && !proofUrl) {
          return jsonResponse({ error: 'هذه الطريقة تتطلب إرفاق صورة إثبات التحويل' }, 400);
        }
        let reqFields: Array<{ key?: string; label?: string; type?: string; required?: boolean }> = [];
        try {
          const parsed = JSON.parse(String(methodRow.required_fields_json || '[]'));
          if (Array.isArray(parsed)) reqFields = parsed;
        } catch {
          reqFields = [];
        }
        if (!(isAutomatic && samMode === 'invoice')) {
          for (const f of reqFields) {
            const fKey = String(f.key || f.label || '').trim();
            const fLabel = String(f.label || f.key || '').trim();
            if (!fKey && !fLabel) continue;
            const rawVal =
              customFieldsRaw[fLabel] !== undefined
                ? customFieldsRaw[fLabel]
                : customFieldsRaw[fKey] !== undefined
                  ? customFieldsRaw[fKey]
                  : '';
            const valStr = String(rawVal ?? '').trim().slice(0, 600);
            if (f.required !== false && !valStr) {
              return jsonResponse({ error: `يرجى تعبئة الحقل المطلوب: ${fLabel || fKey}` }, 400);
            }
            if (valStr && String(f.type || '').toLowerCase() === 'image' && !isSafeWorkerImageOrDataUrl(valStr)) {
              return jsonResponse({ error: `رابط الصورة للحقل (${fLabel || fKey}) غير صالح` }, 400);
            }
            if (valStr) cleanedCustomFields[fLabel || fKey] = valStr;
          }
        }
      } else if (!Number.isFinite(cleanGrossAmount) || cleanGrossAmount < 0.01 || cleanGrossAmount > 50000) {
        return jsonResponse({ error: 'المبلغ يجب أن يكون بين 0.01$ و 50,000$' }, 400);
      }

      if (cleanNetAmount <= 0) {
        return jsonResponse({ error: 'صافي المبلغ بعد احتساب العمولة يجب أن يكون أكبر من صفر' }, 400);
      }
      const discountAppliedUsd = commission.discountAppliedUsd;

      for (const [k, v] of Object.entries(customFieldsRaw)) {
        const cleanKey = String(k || '').trim().slice(0, 120);
        const cleanVal = String(v ?? '').trim().slice(0, 600);
        if (cleanKey && cleanVal && !Object.prototype.hasOwnProperty.call(cleanedCustomFields, cleanKey)) {
          cleanedCustomFields[cleanKey] = cleanVal;
        }
      }

      if (proofUrl && !isSafeWorkerImageOrDataUrl(proofUrl)) {
        return jsonResponse({ error: 'رابط صورة الإثبات غير صالح' }, 400);
      }

      const customFieldsJson = JSON.stringify(cleanedCustomFields);
      const cleanAmount = cleanNetAmount;

      if (isAutomatic && methodRow) {
        const creds = await resolveWorkerSamCredentials(env, methodRow);
        const samToken = creds.token;
        const samProvider = creds.provider;
        const samIdentifier = creds.walletId;
        const verifyMode = String(methodRow.sam_verify_mode || 'both').trim().toLowerCase();

        if (samMode === 'transaction') {
          const sandboxCfg = await getWorkerAutoDepositSandboxConfig(env);
          const useDryRun =
            sandboxCfg.env_forced ||
            (sessionUser.role === 'admin' && body.dry_run === true && sandboxCfg.enabled);

          const result = await processWorkerAutoDepositTransactionVerification(env, {
            userId: sessionUser.id,
            methodRow,
            referenceCodeRaw: referenceCode,
            localAmountInput: localAmount,
            usdAmountInput: cleanGrossAmount,
            currencyCodeInput: depositCurrency,
            customFields: cleanedCustomFields,
            note,
            proofUrl,
            routeTag: 'POST /api/deposits',
            dryRun: useDryRun,
          });

          if (!result.ok) {
            return jsonResponse({ error: result.message }, result.status);
          }

          return jsonResponse(
            {
              ok: true,
              verified: true,
              is_test: result.isTest,
              message: result.message,
              transaction: result.transaction,
              deposit: result.deposit,
              user: result.user,
            },
            201
          );
        }

        if (!samToken || !samIdentifier) {
          recordWorkerSamVerifyDiagnostic({
            route: 'POST /api/deposits',
            provider: samProvider,
            identifier: samIdentifier,
            methodId: paymentMethodId,
            transactionRef: normalizeWorkerSamTransactionRef(referenceCode),
            expectedAmount: localAmount,
            expectedCurrency: depositCurrency,
            outcome: 'error',
            reasonCode: 'MISSING_CREDENTIALS',
            reasonText: !samToken
              ? 'رمز Sam API Token غير مهيأ لهذه الوسيلة أو في الإعدادات'
              : 'معرف محفظة Sam API غير مهيأ لهذه الوسيلة',
          });
          return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);
        }

        if (verifyMode === 'transaction') {
          return jsonResponse({ error: 'هذه الوسيلة مضبوطة على التحقق برقم العملية فقط' }, 400);
        }

        try {
          const webhookUrl = `${url.origin}/api/webhooks/sam-api`;
          const invoice = await createWorkerSamInvoice({
            token: samToken,
            method: samProvider,
            identifier: samIdentifier,
            amount: localAmount,
            currency: depositCurrency,
            webhookUrl,
          });
          if (!referenceCode) referenceCode = invoice.invoiceId;

          const depIns = await env.DB.prepare(
            `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, deposit_currency, local_amount, exchange_rate_used, fee_percent, fee_amount_usd, gross_amount_usd, sam_invoice_id, sam_pay_url, sam_status, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
          )
            .bind(
              sessionUser.id,
              paymentMethodId,
              paymentMethod,
              cleanAmount,
              depositCurrency,
              localAmount,
              rateUsed,
              commission.feePercent,
              commission.feeAmountUsd,
              commission.grossAmountUsd,
              invoice.invoiceId,
              invoice.payUrl,
              invoice.status || 'pending',
              referenceCode,
              note || 'فاتورة دفع إلكتروني فورية',
              proofUrl,
              customFieldsJson,
              discountAppliedUsd
            )
            .run();
          const depositId = Number(depIns.meta?.last_row_id || 0);

          const txIns = await env.DB.prepare(
            `INSERT INTO wallet_transactions (user_id, type, amount_usd, deposit_currency, local_amount, exchange_rate_used, fee_percent, fee_amount_usd, gross_amount_usd, sam_invoice_id, sam_pay_url, sam_status, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
             VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
          )
            .bind(
              sessionUser.id,
              cleanAmount,
              depositCurrency,
              localAmount,
              rateUsed,
              commission.feePercent,
              commission.feeAmountUsd,
              commission.grossAmountUsd,
              invoice.invoiceId,
              invoice.payUrl,
              invoice.status || 'pending',
              paymentMethod,
              referenceCode,
              note || 'فاتورة دفع إلكتروني فورية',
              depositId || null,
              proofUrl,
              customFieldsJson,
              discountAppliedUsd
            )
            .run();
          const txId = Number(txIns.meta?.last_row_id || 0);
          if (depositId && txId) {
            await env.DB.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').bind(txId, depositId).run();
          }

          const tx = await env.DB.prepare('SELECT * FROM wallet_transactions WHERE id = ?').bind(txId).first();
          const deposit = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
          return jsonResponse(
            {
              ok: true,
              transaction: tx,
              deposit,
              sam_invoice: {
                invoiceId: invoice.invoiceId,
                payUrl: invoice.payUrl,
                status: invoice.status,
              },
            },
            201
          );
        } catch {
          return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);
        }
      }

      if (!paymentMethod || !referenceCode) {
        return jsonResponse({ error: 'يرجى تحديد طريقة الدفع وإدخال رقم المرجع / الحوالة' }, 400);
      }

      const depIns = await env.DB.prepare(
        `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, deposit_currency, local_amount, exchange_rate_used, fee_percent, fee_amount_usd, gross_amount_usd, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
        .bind(
          sessionUser.id,
          paymentMethodId > 0 ? paymentMethodId : null,
          paymentMethod,
          cleanAmount,
          depositCurrency,
          localAmount,
          rateUsed,
          commission.feePercent,
          commission.feeAmountUsd,
          commission.grossAmountUsd,
          referenceCode,
          note,
          proofUrl,
          customFieldsJson,
          discountAppliedUsd
        )
        .run();
      const depositId = Number(depIns.meta?.last_row_id || 0);

      const txIns = await env.DB.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, deposit_currency, local_amount, exchange_rate_used, fee_percent, fee_amount_usd, gross_amount_usd, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
         VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
      )
        .bind(
          sessionUser.id,
          cleanAmount,
          depositCurrency,
          localAmount,
          rateUsed,
          commission.feePercent,
          commission.feeAmountUsd,
          commission.grossAmountUsd,
          paymentMethod,
          referenceCode,
          note,
          depositId || null,
          proofUrl,
          customFieldsJson,
          discountAppliedUsd
        )
        .run();
      const txId = Number(txIns.meta?.last_row_id || 0);
      if (depositId && txId) {
        await env.DB.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').bind(txId, depositId).run();
      }
      const tx = await env.DB.prepare('SELECT * FROM wallet_transactions WHERE id = ?').bind(txId).first();
      const deposit = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
      return jsonResponse({ transaction: tx, deposit }, 201);
    }

    if (url.pathname === '/api/deposits/verify' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const methodId = Number(body.methodId ?? body.paymentMethodId ?? body.deposit_method_id ?? body.payment_method_id ?? 0);
      const transactionRef = body.transactionRef ?? body.reference_code ?? body.txId ?? body.reference ?? '';
      const note = String(body.note || '').trim().slice(0, 300);
      const customFieldsRaw =
        body.custom_fields && typeof body.custom_fields === 'object' ? (body.custom_fields as Record<string, unknown>) : {};

      let methodRow: Record<string, unknown> | null = null;
      if (methodId > 0) {
        methodRow = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(methodId).first<Record<string, unknown>>();
        if (!methodRow) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
        if (Number(methodRow.is_active ?? 1) !== 1) return jsonResponse({ error: 'وسيلة الإيداع غير متاحة حالياً' }, 400);
      } else {
        methodRow = await env.DB.prepare(
          "SELECT * FROM payment_methods WHERE deposit_type = 'automatic' AND is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1"
        ).first<Record<string, unknown>>();
      }

      const sandboxCfg = await getWorkerAutoDepositSandboxConfig(env);
      const useDryRun =
        sandboxCfg.env_forced ||
        (sessionUser.role === 'admin' && body.dry_run === true && sandboxCfg.enabled);

      const result = await processWorkerAutoDepositTransactionVerification(env, {
        userId: sessionUser.id,
        methodRow,
        referenceCodeRaw: transactionRef,
        localAmountInput: body.originalAmount ?? body.local_amount ?? body.amount,
        usdAmountInput: body.amount_usd,
        currencyCodeInput: body.currency_code,
        customFields: customFieldsRaw,
        note,
        routeTag: 'POST /api/deposits/verify',
        dryRun: useDryRun,
      });

      if (!result.ok) {
        return jsonResponse({ error: result.message }, result.status);
      }

      return jsonResponse(
        {
          ok: true,
          verified: true,
          is_test: result.isTest,
          message: result.message,
          deposit: result.deposit,
          transaction: result.transaction,
          user: result.user,
        },
        201
      );
    }

    const depositCheckInvoiceMatch = /^\/api\/deposits\/(\d+)\/check-invoice$/.exec(url.pathname);
    if (depositCheckInvoiceMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const depositId = Number(depositCheckInvoiceMatch[1]);
      const dep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ? AND user_id = ?')
        .bind(depositId, sessionUser.id)
        .first<Record<string, unknown>>();
      if (!dep) return jsonResponse({ error: 'طلب الإيداع غير موجود' }, 404);
      if (String(dep.status) !== 'pending') {
        const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
        return jsonResponse({
          ok: String(dep.status) === 'approved',
          status: String(dep.sam_status || dep.status),
          deposit: dep,
          user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined,
        });
      }
      const invoiceId = String(dep.sam_invoice_id || '').trim();
      if (!invoiceId) return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);
      const methodRow = dep.deposit_method_id
        ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(Number(dep.deposit_method_id)).first<Record<string, unknown>>()
        : null;
      const samToken = (await resolveWorkerSamCredentials(env, methodRow)).token;
      try {
        const inv = await getWorkerSamInvoiceStatus({ token: samToken, invoiceId });
        if (inv.paid) {
          const result = await approveWorkerPendingDepositAtomically(env, {
            depositId,
            samTxId: inv.transactionRef || invoiceId,
            samStatus: 'paid',
          });
          if (result.duplicateTx) {
            return jsonResponse({ error: 'تم استخدام رقم الحوالة هذا في عملية إيداع سابقة' }, 409);
          }
          const updatedDep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
          const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
          return jsonResponse({
            ok: true,
            paid: true,
            status: 'paid',
            message: WORKER_PUBLIC_DEPOSIT_VERIFIED_AR,
            deposit: updatedDep,
            user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined,
          });
        }
        if (inv.expired) {
          await env.DB.prepare(
            "UPDATE deposits SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع', reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'"
          )
            .bind(depositId)
            .run();
          if (dep.wallet_tx_id) {
            await env.DB.prepare(
              "UPDATE wallet_transactions SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع' WHERE id = ? AND status = 'pending'"
            )
              .bind(Number(dep.wallet_tx_id))
              .run();
          }
          const updatedDep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
          return jsonResponse({ ok: false, expired: true, status: 'expired', deposit: updatedDep });
        }
        return jsonResponse({ ok: false, paid: false, status: inv.status || 'pending', deposit: dep });
      } catch {
        return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);
      }
    }

    const depositVerifyMatch = /^\/api\/deposits\/(\d+)\/verify$/.exec(url.pathname);
    if (depositVerifyMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const depositId = Number(depositVerifyMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const transactionRef = normalizeWorkerSamTransactionRef(body.transactionRef ?? body.reference_code ?? '').slice(0, 120);
      if (!transactionRef) return jsonResponse({ error: 'يرجى إدخال رقم العملية / المرجع للتحقق' }, 400);

      const dep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ? AND user_id = ?')
        .bind(depositId, sessionUser.id)
        .first<Record<string, unknown>>();
      if (!dep) return jsonResponse({ error: 'طلب الإيداع غير موجود' }, 404);
      if (String(dep.status) !== 'pending') {
        const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
        return jsonResponse({
          ok: String(dep.status) === 'approved',
          deposit: dep,
          user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined,
        });
      }

      const invoiceId = String(dep.sam_invoice_id || '').trim();
      const methodRow = dep.deposit_method_id
        ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(Number(dep.deposit_method_id)).first<Record<string, unknown>>()
        : null;
      const creds = await resolveWorkerSamCredentials(env, methodRow);
      const samToken = creds.token;
      if (!invoiceId) return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);

      try {
        const check = await verifyWorkerSamInvoice({ token: samToken, invoiceId, transactionRef });
        if (!check.paid) {
          recordWorkerSamVerifyDiagnostic({
            route: 'POST /api/deposits/:id/verify',
            provider: creds.provider,
            identifier: creds.walletId,
            methodId: Number(dep.deposit_method_id || 0),
            transactionRef,
            expectedAmount: parseWorkerDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
            expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
            outcome: 'failed',
            reasonCode: 'INVOICE_NOT_PAID',
            reasonText: `لم يتم تأكيد دفع الفاتورة ${invoiceId} بالمرجع ${transactionRef} (الحالة: ${check.status || 'unpaid'})`,
          });
          return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);
        }
        const result = await approveWorkerPendingDepositAtomically(env, {
          depositId,
          samTxId: normalizeWorkerSamTransactionRef(check.transactionRef || transactionRef) || transactionRef,
          samStatus: check.status || 'paid',
        });
        if (result.duplicateTx) {
          recordWorkerSamVerifyDiagnostic({
            route: 'POST /api/deposits/:id/verify',
            provider: creds.provider,
            identifier: creds.walletId,
            methodId: Number(dep.deposit_method_id || 0),
            transactionRef,
            expectedAmount: parseWorkerDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
            expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
            outcome: 'duplicate',
            reasonCode: 'ALREADY_VERIFIED',
            reasonText: `رقم الحوالة ${check.transactionRef || transactionRef} مستخدم مسبقاً`,
          });
          return jsonResponse({ error: 'تم استخدام رقم الحوالة هذا في عملية إيداع سابقة' }, 409);
        }
        recordWorkerSamVerifyDiagnostic({
          route: 'POST /api/deposits/:id/verify',
          provider: creds.provider,
          identifier: creds.walletId,
          methodId: Number(dep.deposit_method_id || 0),
          transactionRef,
          expectedAmount: parseWorkerDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
          expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
          outcome: 'matched',
          reasonCode: 'INVOICE_VERIFIED',
          reasonText: `تم التحقق من الفاتورة ${invoiceId} والمرجع ${transactionRef} بنجاح`,
          netAmountUsd: result.totalCreditUsd,
        });
        const updatedDep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
        const updatedTx = dep.wallet_tx_id
          ? await env.DB.prepare('SELECT * FROM wallet_transactions WHERE id = ?').bind(Number(dep.wallet_tx_id)).first()
          : null;
        const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
        return jsonResponse({
          ok: true,
          verified: true,
          message: WORKER_PUBLIC_DEPOSIT_VERIFIED_AR,
          deposit: updatedDep,
          transaction: updatedTx,
          user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined,
        });
      } catch (err) {
        const diag = toWorkerSamDiagnosticError(err);
        recordWorkerSamVerifyDiagnostic({
          route: 'POST /api/deposits/:id/verify',
          provider: creds.provider,
          identifier: creds.walletId,
          methodId: Number(dep.deposit_method_id || 0),
          transactionRef,
          expectedAmount: parseWorkerDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
          expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
          outcome: 'error',
          reasonCode: diag.code,
          reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
          samStatus: diag.status,
          samCode: diag.code,
        });
        return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);
      }
    }

    if (url.pathname === '/api/webhooks/sam-api' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const event = String(body.event || '').trim().toLowerCase();
      const invoiceId = String(body.invoiceId ?? body.id ?? '').trim();
      const status = String(body.status || '').trim().toLowerCase();
      const transactionRef = String(body.transactionRef ?? body.txId ?? '').trim();
      if (!invoiceId) {
        return jsonResponse({ ok: true, ignored: true });
      }
      const dep = await env.DB.prepare('SELECT * FROM deposits WHERE sam_invoice_id = ? LIMIT 1')
        .bind(invoiceId)
        .first<Record<string, unknown>>();
      if (!dep) return jsonResponse({ error: 'Invoice deposit not found' }, 404);
      if (String(dep.status) !== 'pending') return jsonResponse({ ok: true, already_processed: true });

      if (event === 'invoice.expired' || status === 'expired') {
        const methodRowExp = dep.deposit_method_id
          ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(Number(dep.deposit_method_id)).first<Record<string, unknown>>()
          : null;
        const samTokenExp = (await resolveWorkerSamCredentials(env, methodRowExp)).token;
        const invCheck = await getWorkerSamInvoiceStatus({ token: samTokenExp, invoiceId }).catch(() => null);
        if (!invCheck || invCheck.expired || !invCheck.paid) {
          await env.DB.prepare(
            "UPDATE deposits SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع', reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'"
          )
            .bind(Number(dep.id))
            .run();
          if (dep.wallet_tx_id) {
            await env.DB.prepare(
              "UPDATE wallet_transactions SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع' WHERE id = ? AND status = 'pending'"
            )
              .bind(Number(dep.wallet_tx_id))
              .run();
          }
          return jsonResponse({ ok: true, expired: true });
        }
      }

      if (event && event !== 'invoice.paid' && status !== 'paid') {
        return jsonResponse({ ok: true, ignored: true });
      }

      const methodRow = dep.deposit_method_id
        ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(Number(dep.deposit_method_id)).first<Record<string, unknown>>()
        : null;
      const creds = await resolveWorkerSamCredentials(env, methodRow);
      const samToken = creds.token;
      const samProvider = creds.provider;
      const samIdentifier = creds.walletId;

      let verified = false;
      let verifiedTxId = transactionRef || invoiceId;
      if (samToken && transactionRef && samIdentifier) {
        const txs = await fetchWorkerSamIncomingTransactions({
          token: samToken,
          provider: samProvider,
          identifier: samIdentifier,
        }).catch(() => []);
        const matched = findWorkerMatchingSamTransaction(
          txs,
          transactionRef,
          Number(dep.local_amount || 0),
          String(dep.deposit_currency || 'USD')
        );
        if (matched) {
          verified = true;
          verifiedTxId = matched.id || matched.transactionRef || verifiedTxId;
        }
      }
      if (!verified && samToken) {
        const invStatus = await getWorkerSamInvoiceStatus({ token: samToken, invoiceId }).catch(() => null);
        if (invStatus?.paid) {
          verified = true;
          verifiedTxId = invStatus.transactionRef || verifiedTxId;
        }
      }
      if (!verified && samToken) {
        const invCheck = await verifyWorkerSamInvoice({
          token: samToken,
          invoiceId,
          transactionRef: transactionRef || invoiceId,
        }).catch(() => null);
        if (invCheck?.paid) {
          verified = true;
          verifiedTxId = invCheck.transactionRef || verifiedTxId;
        }
      }
      if (!verified) return jsonResponse({ error: WORKER_PUBLIC_DEPOSIT_NOT_FOUND_AR }, 400);

      const result = await approveWorkerPendingDepositAtomically(env, {
        depositId: Number(dep.id),
        samTxId: verifiedTxId,
        samStatus: 'paid',
      });
      return jsonResponse({ ok: result.ok || result.alreadyProcessed || false });
    }

    if (url.pathname === '/api/wallet/redeem-card' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as { card_code?: string };
      const code = String(body.card_code || '').trim().toUpperCase();
      if (!code) return jsonResponse({ error: 'يرجى إدخال كود بطاقة المتجر' }, 400);
      const card = await env.DB.prepare('SELECT * FROM store_cards WHERE upper(card_code) = ? AND is_active = 1')
        .bind(code)
        .first<{ id: number; card_code: string; amount_usd: number; is_used: number }>();
      if (!card) return jsonResponse({ error: 'بطاقة المتجر غير صالحة أو غير موجودة' }, 404);
      if (card.is_used) return jsonResponse({ error: 'تم استخدام هذه البطاقة مسبقاً' }, 409);

      const claim = await env.DB.prepare(
        "UPDATE store_cards SET is_used = 1, used_by_user_id = ?, used_at = datetime('now') WHERE id = ? AND is_used = 0"
      )
        .bind(sessionUser.id, card.id)
        .run();
      if (Number(claim.meta?.changes || 0) !== 1) {
        return jsonResponse({ error: 'تم استخدام هذه البطاقة مسبقاً' }, 409);
      }

      const creditAmt = Number(card.amount_usd || 0);
      const currentDebit = Math.max(0, Number(sessionUser.debit_balance_usd || 0));
      const payDebt = Math.min(currentDebit, creditAmt);
      const remainder = Number((creditAmt - payDebt).toFixed(4));
      await env.DB.prepare(
        'UPDATE users SET debit_balance_usd = ROUND(debit_balance_usd - ?, 4), balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?'
      )
        .bind(payDebt, remainder, sessionUser.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'deposit', ?, 'بطاقة متجر', ?, 'approved', 'شحن عبر بطاقة المتجر')`
      )
        .bind(sessionUser.id, creditAmt, card.card_code)
        .run();
      const updatedUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
      return jsonResponse({ amount_usd: creditAmt, user: updatedUser ? await sanitizeWorkerUser(updatedUser, env) : null });
    }

    if (url.pathname === '/api/notifications' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const res = await env.DB.prepare(
        'SELECT * FROM notifications WHERE (user_id IS NULL OR user_id = ?) AND COALESCE(is_test, 0) = 0 ORDER BY id DESC LIMIT 100'
      )
        .bind(sessionUser.id)
        .all();
      return jsonResponse({ notifications: res.results });
    }

    if (url.pathname === '/api/notifications/read' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      await env.DB.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?')
        .bind(sessionUser.id)
        .run();
      return jsonResponse({ ok: true });
    }

    const notifReadMatch = /^\/api\/notifications\/(\d+)\/read$/.exec(url.pathname);
    if (notifReadMatch && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      await env.DB.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND (user_id = ? OR user_id IS NULL)')
        .bind(Number(notifReadMatch[1]), sessionUser.id)
        .run();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/agents' && request.method === 'GET') {
      const res = await env.DB.prepare(
        'SELECT * FROM agents WHERE is_active = 1 ORDER BY id DESC'
      ).all();
      return jsonResponse({ agents: res.results });
    }

    if (url.pathname === '/api/referrals' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const refs = await env.DB.prepare(
        `SELECT r.*, u.username, u.full_name, u.created_at as joined_at
         FROM referrals r JOIN users u ON u.id = r.referred_user_id
         WHERE r.referrer_user_id = ? ORDER BY r.id DESC`
      )
        .bind(sessionUser.id)
        .all<{ commission_usd: number }>();
      const totalCommission = refs.results.reduce(
        (acc, r) => acc + Number(r.commission_usd || 0),
        0
      );
      return jsonResponse({
        referral_code: sessionUser.referral_code || `EX${sessionUser.id}REF`,
        total_commission_usd: Number(totalCommission.toFixed(2)),
        referrals: refs.results,
      });
    }

    if (url.pathname.startsWith('/api/admin/')) {
      const subPath = url.pathname.slice('/api/admin'.length);
      const reqPerm = resolveWorkerAdminPathPermission(subPath);
      const { errorResponse } = await requireWorkerAdminPerm(request, env, reqPerm || undefined);
      if (errorResponse) return errorResponse;
    }

    if (url.pathname === '/api/admin/settings' && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);

      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const upsert = async (key: string, val: string) => {
        await env.DB.prepare(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        )
          .bind(key, val)
          .run();
      };

      if (body.exchange_rates && typeof body.exchange_rates === 'object') {
        await upsert('exchange_rates', JSON.stringify(body.exchange_rates));
      }
      if (typeof body.telegram_support_url === 'string') {
        const tg = body.telegram_support_url.trim();
        if (tg === '' || /^https?:\/\//i.test(tg)) {
          await upsert('telegram_support_url', tg);
        }
      }
      if (typeof body.about_ar === 'string') {
        await upsert('about_ar', replaceWorkerLegacySupportHandle(body.about_ar.trim()));
      }
      if (typeof body.about_en === 'string') {
        await upsert('about_en', replaceWorkerLegacySupportHandle(body.about_en.trim()));
      }
      if (typeof body.terms_ar === 'string') {
        await upsert('terms_ar', replaceWorkerLegacySupportHandle(body.terms_ar.trim()));
      }
      if (typeof body.terms_en === 'string') {
        await upsert('terms_en', replaceWorkerLegacySupportHandle(body.terms_en.trim()));
      }
      if (body.maintenance_mode !== undefined) {
        await upsert('maintenance_mode', body.maintenance_mode ? '1' : '0');
      }
      if (typeof body.google_client_id === 'string') {
        const cid = body.google_client_id.trim();
        if (cid.length <= 220 && /^[A-Za-z0-9._-]*$/.test(cid)) {
          await upsert('google_client_id', cid);
        }
      }

      if (body.home_columns !== undefined) {
        const hc = Number(body.home_columns);
        if (![3, 4, 5].includes(hc)) {
          return jsonResponse({ error: 'عدد الأعمدة المسموح به في الصفحة الرئيسية هو 3 أو 4 أو 5 فقط' }, 400);
        }
        await upsert('home_columns', String(hc));
        const curMap = await getWorkerSettingsMap(env);
        const prevCl = (curMap.card_layout_json as typeof DEFAULT_CARD_LAYOUT) || DEFAULT_CARD_LAYOUT;
        await upsert(
          'card_layout_json',
          JSON.stringify({
            ...prevCl,
            categories: { ...(prevCl.categories || DEFAULT_CARD_LAYOUT.categories), cols_desktop: hc },
          })
        );
      }

      if (body.provider_profit_percent !== undefined) {
        const pct = Number(body.provider_profit_percent);
        if (Number.isFinite(pct) && pct >= 0 && pct <= 500) {
          await upsert('provider_profit_percent', String(pct));
        }
      }

      const settingsMap = await getWorkerSettingsMap(env);
      delete settingsMap[WORKER_SMART_ALERTS_SETTINGS_KEY];
      delete settingsMap[WORKER_AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY];
      return jsonResponse({ settings: settingsMap });
    }

    if (url.pathname === '/api/admin/appearance' && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);

      const body = (await request.json().catch(() => ({}))) as Record<string, any>;
      const settings = await getWorkerSettingsMap(env);
      const upsert = async (key: string, val: string) => {
        await env.DB.prepare(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        )
          .bind(key, val)
          .run();
      };

      if (body.default_theme === 'light' || body.default_theme === 'dark') {
        await upsert('default_theme', body.default_theme);
      }

      if (body.theme_colors && typeof body.theme_colors === 'object') {
        const prev = (settings.theme_colors_json as Record<string, string>) || { ...DEFAULT_THEME_COLORS };
        const nextColors: Record<string, string> = { ...DEFAULT_THEME_COLORS, ...prev };
        for (const key of Object.keys(DEFAULT_THEME_COLORS)) {
          if (body.theme_colors[key] !== undefined) {
            const val = String(body.theme_colors[key]).trim();
            if (!isValidHexColor(val)) {
              return jsonResponse({ error: `Invalid hex color for ${key}` }, 400);
            }
            nextColors[key] = val.toUpperCase();
          }
        }
        await upsert('theme_colors_json', JSON.stringify(nextColors));
      }

      let requestedHomeCols: number | null = null;
      if (body.home_columns !== undefined) {
        const hc = Number(body.home_columns);
        if (![3, 4, 5].includes(hc)) {
          return jsonResponse({ error: 'عدد الأعمدة المسموح به في الصفحة الرئيسية هو 3 أو 4 أو 5 فقط' }, 400);
        }
        requestedHomeCols = hc;
        await upsert('home_columns', String(hc));
      }

      if ((body.card_layout && typeof body.card_layout === 'object') || requestedHomeCols !== null) {
        const prev = (settings.card_layout_json as typeof DEFAULT_CARD_LAYOUT) || DEFAULT_CARD_LAYOUT;
        const incomingCatCols = body.card_layout?.categories?.cols_desktop;
        const catDeskCols =
          requestedHomeCols !== null
            ? requestedHomeCols
            : Math.max(2, Math.min(6, Number(incomingCatCols ?? prev.categories.cols_desktop)));
        const nextLayout = {
          categories: {
            cols_desktop: catDeskCols,
            cols_mobile: Math.max(
              1,
              Math.min(3, Number(body.card_layout?.categories?.cols_mobile ?? prev.categories.cols_mobile))
            ),
            shape:
              body.card_layout?.categories?.shape === '16:9'
                ? '16:9'
                : body.card_layout?.categories?.shape === '16:10'
                  ? '16:10'
                  : body.card_layout?.categories?.shape === '4:3'
                    ? '4:3'
                    : body.card_layout?.categories?.shape === '1:1'
                      ? '1:1'
                      : prev.categories.shape,
          },
          products: {
            cols_desktop: Math.max(
              2,
              Math.min(6, Number(body.card_layout?.products?.cols_desktop ?? prev.products.cols_desktop))
            ),
            cols_mobile: Math.max(
              1,
              Math.min(3, Number(body.card_layout?.products?.cols_mobile ?? prev.products.cols_mobile))
            ),
            shape:
              body.card_layout?.products?.shape === '1:1'
                ? '1:1'
                : body.card_layout?.products?.shape === '16:9'
                  ? '16:9'
                  : prev.products.shape,
          },
        };
        await upsert('card_layout_json', JSON.stringify(nextLayout));
        if (requestedHomeCols === null && [3, 4, 5].includes(nextLayout.categories.cols_desktop)) {
          await upsert('home_columns', String(nextLayout.categories.cols_desktop));
        }
      }

      if (typeof body.site_logo_url === 'string') {
        const rawLogoUrl = body.site_logo_url.trim();
        const logoUrl = rawLogoUrl || DEFAULT_SITE_LOGO_URL;
        if (rawLogoUrl && !isSafeWorkerImageOrDataUrl(rawLogoUrl)) {
          return jsonResponse({ error: 'Invalid logo URL' }, 400);
        }
        await upsert('site_logo_url', logoUrl);
      }

      if (body.welcome_config && typeof body.welcome_config === 'object') {
        const prev = (settings.welcome_config_json as typeof DEFAULT_WELCOME_CONFIG) || DEFAULT_WELCOME_CONFIG;
        const wc = {
          enabled:
            body.welcome_config.enabled !== undefined
              ? Boolean(body.welcome_config.enabled)
              : prev.enabled,
          auto_close_sec: Math.max(
            0,
            Math.min(120, Math.floor(Number(body.welcome_config.auto_close_sec ?? prev.auto_close_sec)))
          ),
          content_html:
            typeof body.welcome_config.content_html === 'string'
              ? body.welcome_config.content_html.slice(0, 4000)
              : prev.content_html,
        };
        await upsert('welcome_config_json', JSON.stringify(wc));
      }

      const freshSettings = await getWorkerSettingsMap(env);
      const colors = (freshSettings.theme_colors_json as Record<string, string>) || DEFAULT_THEME_COLORS;
      const theme_config = {
        version: 1,
        storeName: 'JOZEF CARD',
        defaultTheme: freshSettings.default_theme === 'dark' ? 'dark' : 'light',
        homeColumns: Number(freshSettings.home_columns || 4),
        logoUrl: String(freshSettings.site_logo_url || DEFAULT_SITE_LOGO_URL),
        colors,
        spinner: {
          arcColor: colors.spinner_arc || '#0EA5E9',
          gemColor: colors.spinner_gem || '#0284C7',
          ringTrackColor: '#E0F2FE',
        },
      };

      return jsonResponse({
        settings: freshSettings,
        theme_config,
        persisted_to_file: false,
      });
    }

    if (url.pathname === '/api/user/api-token/regenerate' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (!sessionUser.api_enabled) return jsonResponse({ error: 'API access is disabled for your account' }, 403);
      const nextToken = `ex_live_${randomHex(24)}`;
      await env.DB.prepare('UPDATE users SET api_token = ? WHERE id = ?')
        .bind(nextToken, sessionUser.id)
        .run();
      return jsonResponse({ api_token: nextToken });
    }

    if (url.pathname === '/api/orders' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);

      const maint = await env.DB.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").first<{ value: string }>();
      if (maint?.value === '1' && sessionUser.role !== 'admin') {
        return jsonResponse({ error: 'المتجر في وضع الصيانة حالياً' }, 503);
      }

      const body = (await request.json().catch(() => ({}))) as {
        product_id?: number;
        quantity?: number;
        customer_inputs?: Record<string, unknown>;
      };
      const productId = Number(body.product_id || 0);
      const quantity = Number(body.quantity || 0);
      if (!productId || !Number.isFinite(quantity) || quantity <= 0) {
        return jsonResponse({ error: 'بيانات المنتج أو الكمية غير صالحة' }, 400);
      }

      const product = await env.DB.prepare(
        'SELECT * FROM products WHERE id = ? AND is_active = 1 AND is_visible = 1'
      )
        .bind(productId)
        .first<{
          id: number;
          name_ar: string;
          name_en: string;
          price_usd: number;
          cost_usd: number;
          product_type: string;
          provider_id: number | null;
          min_qty: number;
          max_qty: number;
          qty_values_json?: string;
          required_fields_json: string;
          is_available: number;
        }>();

      if (!product) return jsonResponse({ error: 'المنتج غير متوفر حالياً' }, 404);
      if (Number(product.is_available ?? 1) !== 1) return jsonResponse({ error: 'المنتج غير متاح للشراء حالياً' }, 400);
      if (product.product_type === 'stock' && (!Number.isInteger(quantity) || quantity < 1)) {
        return jsonResponse({ error: 'منتجات المخزون التلقائي تتطلب كمية صحيحة بدون كسور' }, 400);
      }
      const qtyCheck = validateWorkerProductQuantity(product, quantity, false);
      if (!qtyCheck.ok) {
        return jsonResponse({ error: qtyCheck.error || `الكمية يجب أن تكون بين ${product.min_qty} و ${product.max_qty}` }, 400);
      }

      let requiredFields: Array<{ key: string; label_ar?: string; required?: boolean }> = [];
      try {
        requiredFields = JSON.parse(product.required_fields_json || '[]');
      } catch {
        requiredFields = [];
      }
      const customerInputs = body.customer_inputs && typeof body.customer_inputs === 'object' ? body.customer_inputs : {};
      const cleanedInputs: Record<string, string> = {};
      for (const field of requiredFields) {
        const val = String(customerInputs[field.key] ?? '').trim();
        if (field.required && !val) {
          return jsonResponse({ error: `يرجى تعبئة الحقل المطلوب: ${field.label_ar || field.key}` }, 400);
        }
        if (val) cleanedInputs[field.key] = val.slice(0, 500);
      }
      for (const [rawKey, rawVal] of Object.entries(customerInputs)) {
        const cleanKey = String(rawKey || '').trim().slice(0, 80);
        const cleanVal = String(rawVal ?? '').trim().slice(0, 500);
        if (cleanKey && cleanVal && !cleanedInputs[cleanKey]) {
          cleanedInputs[cleanKey] = cleanVal;
        }
      }

      const cooldown = await findWorkerActiveOrderCooldown(env, sessionUser.id, product.id, cleanedInputs, 40);
      if (cooldown.active) {
        return jsonResponse(
          {
            error: `يرجى الانتظار ${cooldown.retryAfterSeconds} ثانية قبل إعادة شحن نفس الباقة لنفس المعرّف`,
            code: 'ORDER_COOLDOWN_ACTIVE',
            retry_after_seconds: cooldown.retryAfterSeconds,
            cooldown_seconds: 40,
            cooldown_expires_in_ms: cooldown.expiresInMs,
          },
          429
        );
      }

      const unitPrice = await getWorkerEffectivePrice(
        env,
        product,
        sessionUser.vip_tier_id,
        sessionUser.discount_percent
      );
      const totalUsd = Number((unitPrice * quantity).toFixed(4));
      const freshUser = await env.DB.prepare(
        'SELECT balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd, vip_tier_id, referred_by_id FROM users WHERE id = ?'
      )
        .bind(sessionUser.id)
        .first<{
          balance_usd: number;
          debit_enabled: number;
          debit_limit_usd: number;
          debit_balance_usd: number;
          vip_tier_id: number | null;
          referred_by_id: number | null;
        }>();

      const walletBal = Math.max(0, Number(freshUser?.balance_usd || 0));
      const debitRoom = freshUser?.debit_enabled
        ? Math.max(0, Number(freshUser.debit_limit_usd || 0) - Number(freshUser.debit_balance_usd || 0))
        : 0;
      if (walletBal + debitRoom < totalUsd) {
        return jsonResponse({ error: 'رصيد المحفظة غير كافٍ لإتمام الطلب' }, 400);
      }

      const claimedCodes: Array<{ id: number; code_value: string }> = [];
      if (product.product_type === 'stock') {
        const stockRes = await env.DB.prepare(
          'SELECT id, code_value FROM stock_codes WHERE product_id = ? AND is_used = 0 ORDER BY id ASC LIMIT ?'
        )
          .bind(product.id, quantity)
          .all<{ id: number; code_value: string }>();
        for (const candidate of stockRes.results) {
          const claimRes = await env.DB.prepare(
            'UPDATE stock_codes SET is_used = 1 WHERE id = ? AND is_used = 0'
          )
            .bind(candidate.id)
            .run();
          if (Number(claimRes.meta?.changes || 0) === 1) {
            claimedCodes.push(candidate);
          }
        }
        if (claimedCodes.length < quantity) {
          for (const prev of claimedCodes) {
            await env.DB.prepare('UPDATE stock_codes SET is_used = 0 WHERE id = ?').bind(prev.id).run();
          }
          return jsonResponse({ error: 'الكمية غير متوفرة في المخزون التلقائي' }, 400);
        }
      }

      const deductBal = Math.min(walletBal, totalUsd);
      const shortfallDebit = Number(Math.max(0, totalUsd - deductBal).toFixed(4));
      const balUpd = await env.DB.prepare(
        `UPDATE users
         SET balance_usd = ROUND(balance_usd - ?, 4),
             debit_balance_usd = ROUND(debit_balance_usd + ?, 4)
         WHERE id = ?
           AND ROUND(balance_usd + CASE WHEN debit_enabled = 1 THEN MAX(0, debit_limit_usd - debit_balance_usd) ELSE 0 END, 4) >= ROUND(?, 4)`
      )
        .bind(deductBal, shortfallDebit, sessionUser.id, totalUsd)
        .run();
      if (Number(balUpd.meta?.changes || 0) !== 1) {
        for (const prev of claimedCodes) {
          await env.DB.prepare('UPDATE stock_codes SET is_used = 0 WHERE id = ?').bind(prev.id).run();
        }
        return jsonResponse({ error: 'رصيد المحفظة غير كافٍ لإتمام الطلب' }, 400);
      }

      const autoCompleted = claimedCodes.length > 0;
      const redeemedCodeStr = claimedCodes.map((c) => c.code_value).join(' | ');
      const orderStatus = autoCompleted ? 'completed' : 'pending';
      const orderCode = generateWorkerOrderCode();
      const orderUuid = crypto.randomUUID();

      const ins = await env.DB.prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, vip_tier_id, provider_id, admin_note, redeemed_code, response_time_sec, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'web', ?, ?, ?, ?, ?, CASE WHEN ? = 'completed' THEN datetime('now') ELSE NULL END)`
      )
        .bind(
          orderCode,
          orderUuid,
          sessionUser.id,
          product.id,
          product.name_ar,
          product.name_en,
          quantity,
          unitPrice,
          Number(product.cost_usd || 0),
          totalUsd,
          JSON.stringify(cleanedInputs),
          orderStatus,
          freshUser?.vip_tier_id || sessionUser.vip_tier_id || null,
          product.provider_id || null,
          autoCompleted ? 'تم التسليم التلقائي من المخزون ✅' : '',
          redeemedCodeStr,
          autoCompleted ? 1 : 0,
          orderStatus
        )
        .run();

      const orderId = Number(ins.meta?.last_row_id || 0);
      for (const c of claimedCodes) {
        await env.DB.prepare('UPDATE stock_codes SET used_order_id = ? WHERE id = ?')
          .bind(orderId, c.id)
          .run();
      }
      await env.DB.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'purchase', ?, ?, ?, 'approved', ?)`
      )
        .bind(
          sessionUser.id,
          -totalUsd,
          shortfallDebit > 0 ? 'wallet+debit' : 'wallet',
          orderCode,
          `${product.name_ar} × ${quantity}`
        )
        .run();

      if (freshUser?.referred_by_id) {
        const commRow = await env.DB.prepare(
          "SELECT value FROM settings WHERE key = 'referral_commission_percent'"
        ).first<{ value: string }>();
        const pct = Math.max(0, Math.min(25, Number(commRow?.value || 2)));
        const commissionUsd = Number(((totalUsd * pct) / 100).toFixed(4));
        if (commissionUsd > 0) {
          await env.DB.prepare('UPDATE users SET balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?')
            .bind(commissionUsd, freshUser.referred_by_id)
            .run();
          await env.DB.prepare(
            'UPDATE referrals SET commission_usd = ROUND(commission_usd + ?, 4) WHERE referrer_user_id = ? AND referred_user_id = ?'
          )
            .bind(commissionUsd, freshUser.referred_by_id, sessionUser.id)
            .run();
        }
      }

      await maybeUpgradeWorkerUserVipTier(env, sessionUser.id);

      if (!autoCompleted && product.provider_id) {
        await dispatchWorkerOrderToExternalProvider(env, orderId);
      } else if (autoCompleted) {
        void notifyWorkerCustomerOrderTelegram(env, orderId).catch(() => null);
      }

      const createdOrder = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
      const updatedUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
      return jsonResponse(
        {
          order: createdOrder,
          user: updatedUser ? await sanitizeWorkerUser(updatedUser, env) : null,
        },
        201
      );
    }

    // Admin Catalog CRUD in D1 (Categories & Products including digital type)
    if (url.pathname === '/api/admin/categories' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar || '').trim();
      const nameEn = String(body.name_en || nameAr).trim();
      const slug = String(body.slug || `cat-${Date.now()}`).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
      const parentId = body.parent_id ? Number(body.parent_id) : null;
      const descriptionAr = String(body.description_ar || '').trim();
      const descriptionEn = String(body.description_en || descriptionAr).trim();
      const iconKey = String(body.icon_key || 'grid').trim();
      const imageUrl = String(body.image_url || '').trim();
      if (!nameAr) return jsonResponse({ error: 'اسم التصنيف مطلوب' }, 400);
      if (imageUrl && !isSafeWorkerImageOrDataUrl(imageUrl)) return jsonResponse({ error: 'رابط الصورة غير صالح' }, 400);

      const ins = await env.DB.prepare(
        `INSERT INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 99, 1)`
      )
        .bind(slug, parentId, nameAr, nameEn, descriptionAr, descriptionEn, iconKey, imageUrl)
        .run();
      invalidateClientApiProductsCache();
      const created = await env.DB.prepare('SELECT * FROM categories WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ category: created }, 201);
    }

    if (url.pathname === '/api/admin/categories/bulk-image' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as {
        category_ids?: unknown[];
        parent_category_id?: number;
        include_parent?: unknown;
        apply_to_products?: unknown;
        image_url?: string;
        mode?: string;
      };
      const imageUrl = String(body.image_url || '').trim();
      const mode = String(body.mode || 'overwrite').trim().toLowerCase() === 'fill_empty' ? 'fill_empty' : 'overwrite';
      const parentCategoryId = Number(body.parent_category_id || 0);
      const includeParent = body.include_parent !== false && body.include_parent !== 0;
      const applyToProducts = body.apply_to_products === true || body.apply_to_products === 1;
      const rawIds = Array.isArray(body.category_ids)
        ? body.category_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      if (!imageUrl || !isSafeWorkerImageOrDataUrl(imageUrl)) {
        return jsonResponse({ error: 'يرجى اختيار صورة أو رابط صورة صالح' }, 400);
      }

      const targetIdSet = new Set<number>(rawIds);
      if (parentCategoryId > 0) {
        const descendants = await getWorkerDescendantCategoryIds(env, parentCategoryId);
        for (const did of descendants) {
          if (!includeParent && did === parentCategoryId) continue;
          targetIdSet.add(did);
        }
      }
      const targetIds = Array.from(targetIdSet);
      if (targetIds.length === 0) {
        return jsonResponse({ error: 'يرجى تحديد فئة واحدة على الأقل لتطبيق الصورة عليها' }, 400);
      }

      const placeholders = targetIds.map(() => '?').join(', ');
      const rows = await env.DB.prepare(
        `SELECT id, image_url FROM categories WHERE is_active = 1 AND id IN (${placeholders})`
      )
        .bind(...targetIds)
        .all<{ id: number; image_url: string }>();

      let updatedCount = 0;
      let skippedCount = 0;
      let productsUpdatedCount = 0;
      for (const r of rows.results) {
        const hasExisting = Boolean(String(r.image_url || '').trim());
        if (mode === 'fill_empty' && hasExisting) {
          skippedCount += 1;
          continue;
        }
        await env.DB.prepare('UPDATE categories SET image_url = ? WHERE id = ?').bind(imageUrl, r.id).run();
        updatedCount += 1;
      }

      if (applyToProducts) {
        const prodRows = await env.DB.prepare(
          `SELECT id, image_url FROM products WHERE is_active = 1 AND category_id IN (${placeholders})`
        )
          .bind(...targetIds)
          .all<{ id: number; image_url: string }>();
        for (const pr of prodRows.results) {
          const hasExisting = Boolean(String(pr.image_url || '').trim());
          if (mode === 'fill_empty' && hasExisting) continue;
          await env.DB.prepare('UPDATE products SET image_url = ? WHERE id = ?').bind(imageUrl, pr.id).run();
          productsUpdatedCount += 1;
        }
      }

      invalidateClientApiProductsCache();
      return jsonResponse({
        ok: true,
        updated_count: updatedCount,
        skipped_count: skippedCount,
        products_updated_count: productsUpdatedCount,
        total_targeted: targetIds.length,
      });
    }

    if (url.pathname.startsWith('/api/admin/categories/') && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const catId = Number(url.pathname.split('/').pop() || 0);
      if (!catId) return jsonResponse({ error: 'Invalid category id' }, 400);

      if (request.method === 'DELETE') {
        const activeProds = await env.DB.prepare(
          'SELECT COUNT(*) as c FROM products WHERE category_id = ? AND is_active = 1'
        )
          .bind(catId)
          .first<{ c: number }>();
        const activeSubs = await env.DB.prepare(
          'SELECT COUNT(*) as c FROM categories WHERE parent_id = ? AND is_active = 1'
        )
          .bind(catId)
          .first<{ c: number }>();
        if (Number(activeProds?.c || 0) > 0 || Number(activeSubs?.c || 0) > 0) {
          return jsonResponse({ error: 'لا يمكن حذف قسم يحتوي على منتجات نشطة أو أقسام فرعية' }, 400);
        }
        await env.DB.prepare('UPDATE categories SET is_active = 0 WHERE id = ?').bind(catId).run();
        invalidateClientApiProductsCache();
        return jsonResponse({ ok: true });
      }

      const existing = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(catId).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'القسم غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar ?? existing.name_ar).trim();
      const nameEn = String(body.name_en ?? existing.name_en).trim();
      const parentId = body.parent_id !== undefined ? (body.parent_id ? Number(body.parent_id) : null) : (existing.parent_id as number | null);
      const imageUrl = String(body.image_url ?? existing.image_url ?? '').trim();
      if (imageUrl && !isSafeWorkerImageOrDataUrl(imageUrl)) return jsonResponse({ error: 'رابط الصورة غير صالح' }, 400);
      if (parentId && (parentId === catId || (await isWorkerDescendantCategory(env, parentId, catId)))) {
        return jsonResponse({ error: 'لا يمكن جعل القسم تابعاً لنفسه أو لأحد أقسامه الفرعية' }, 400);
      }

      await env.DB.prepare('UPDATE categories SET name_ar = ?, name_en = ?, parent_id = ?, image_url = ? WHERE id = ?')
        .bind(nameAr, nameEn, parentId, imageUrl, catId)
        .run();
      invalidateClientApiProductsCache();
      const updated = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(catId).first();
      return jsonResponse({ category: updated });
    }

    if (url.pathname === '/api/admin/orders' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      await syncWorkerOpenProviderOrders(env, { limit: 15 }).catch(() => null);
      const res = await env.DB.prepare(
        `SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 200`
      ).all();
      return jsonResponse({ orders: res.results });
    }

    if (url.pathname === '/api/admin/orders/sync-providers' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const stats = await syncWorkerOpenProviderOrdersDetailed(env, { limit: 25 }).catch(() => ({
        synced: 0,
        completed: 0,
        rejected: 0,
        errors: ['تعذر إكمال المزامنة'],
      }));
      return jsonResponse({
        ok: true,
        synced: stats.synced,
        completed: stats.completed,
        rejected: stats.rejected,
        errors: stats.errors,
      });
    }

    const adminOrderCheckMatch = /^\/api\/admin\/orders\/(\d+)\/check-provider$/.exec(url.pathname);
    if (adminOrderCheckMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const orderId = Number(adminOrderCheckMatch[1]);
      const exists = await env.DB.prepare('SELECT id FROM orders WHERE id = ?').bind(orderId).first<{ id: number }>();
      if (!exists) return jsonResponse({ error: 'الطلب غير موجود' }, 404);
      const syncOutcome = await syncWorkerProviderOrderStatusDetailed(env, orderId, true).catch((err) => ({
        ok: false,
        changed: false,
        status: '',
        normalizedStatus: '',
        error: (err as Error)?.message || 'تعذر فحص حالة الطلب',
      }));
      const updated = await env.DB.prepare(
        'SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?'
      )
        .bind(orderId)
        .first();
      return jsonResponse({ order: updated, sync_outcome: syncOutcome });
    }

    const webhookProvMatch = /^\/api\/webhooks\/provider\/(\d+)$/.exec(url.pathname);
    if ((webhookProvMatch || url.pathname === '/api/providers/webhook') && request.method === 'POST') {
      const rawText = await request.text().catch(() => '');
      const ct = String(request.headers.get('content-type') || '').toLowerCase();
      let parsedPayload: unknown = null;
      if (ct.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(rawText);
        const obj: Record<string, unknown> = {};
        for (const [k, v] of params.entries()) obj[k] = v;
        parsedPayload = obj;
      } else {
        parsedPayload = parseRawProviderBody(rawText);
      }
      const bodyObj =
        parsedPayload && typeof parsedPayload === 'object' && !Array.isArray(parsedPayload)
          ? (parsedPayload as Record<string, unknown>)
          : {};
      const providerId = Number(
        webhookProvMatch?.[1] || url.searchParams.get('provider_id') || bodyObj.provider_id || 0
      );
      if (!Number.isFinite(providerId) || providerId <= 0) {
        return jsonResponse({ ok: false, error: 'Invalid provider ID' }, 400);
      }
      const prov = await env.DB.prepare(
        'SELECT id, name, api_token, provider_type, auth_config_json, is_active FROM providers WHERE id = ?'
      )
        .bind(providerId)
        .first<{ id: number; name: string; api_token?: string; provider_type?: string; auth_config_json?: string; is_active: number }>();
      if (!prov || !prov.is_active) {
        return jsonResponse({ ok: false, error: 'Provider not found or inactive' }, 404);
      }
      const cfg = parseProviderProtocolConfig(prov.auth_config_json);
      if (cfg.webhook_secret) {
        const authHdr = String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
        const suppliedSecret = String(
          request.headers.get('x-webhook-secret') ||
            request.headers.get('x-provider-secret') ||
            authHdr ||
            url.searchParams.get('secret') ||
            bodyObj.webhook_secret ||
            bodyObj.secret ||
            ''
        ).trim();
        if (!verifyWebhookSecretConstantTime(suppliedSecret, cfg.webhook_secret)) {
          return jsonResponse({ ok: false, error: 'Invalid webhook secret' }, 401);
        }
      }

      const dataNode =
        bodyObj.data && typeof bodyObj.data === 'object' && !Array.isArray(bodyObj.data)
          ? (bodyObj.data as Record<string, unknown>)
          : bodyObj;
      const orderUuid = String(dataNode.order_uuid ?? dataNode.uuid ?? bodyObj.order_uuid ?? bodyObj.uuid ?? '').trim();
      const extOrderId =
        extractExternalOrderIdFromResponse(parsedPayload) ||
        String(dataNode.order_id ?? dataNode.order ?? dataNode.id ?? bodyObj.order_id ?? bodyObj.order ?? bodyObj.id ?? '').trim();
      const orderCode = String(dataNode.order_code ?? bodyObj.order_code ?? dataNode.reference ?? bodyObj.reference ?? '').trim();

      if (!orderUuid && !extOrderId && !orderCode) {
        return jsonResponse({ ok: false, error: 'Missing order identifier in webhook payload' }, 400);
      }
      let localOrd: { id: number } | null = null;
      if (orderUuid) {
        localOrd = await env.DB.prepare(
          'SELECT id FROM orders WHERE order_uuid = ? AND (provider_id = ? OR provider_id IS NULL) LIMIT 1'
        )
          .bind(orderUuid, prov.id)
          .first<{ id: number }>();
      }
      if (!localOrd && extOrderId) {
        localOrd = await env.DB.prepare(
          'SELECT id FROM orders WHERE api_order_id = ? AND (provider_id = ? OR provider_id IS NULL) ORDER BY id DESC LIMIT 1'
        )
          .bind(extOrderId, prov.id)
          .first<{ id: number }>();
      }
      if (!localOrd && orderCode) {
        localOrd = await env.DB.prepare(
          'SELECT id FROM orders WHERE order_code = ? AND (provider_id = ? OR provider_id IS NULL) LIMIT 1'
        )
          .bind(orderCode, prov.id)
          .first<{ id: number }>();
      }
      if (!localOrd) {
        return jsonResponse({ ok: false, error: 'Matching order not found' }, 404);
      }
      const outcome = await applyWorkerExternalProviderOrderPayload(env, localOrd.id, prov, parsedPayload, rawText);
      return jsonResponse({ ok: outcome.ok, order_id: localOrd.id, outcome });
    }

    if (url.pathname === '/api/admin/providers' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const res = await env.DB.prepare(
        `SELECT * FROM providers
         WHERE lower(api_url) NOT LIKE '%example-provider.invalid%'
           AND name != 'ExtraGlobal Fulfillment API'
         ORDER BY id DESC`
      ).all();
      return jsonResponse({ providers: res.results });
    }

    if (url.pathname === '/api/admin/providers' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = String(body.name || '').trim();
      const apiUrl = String(body.api_url || '').trim();
      const apiToken = String(body.api_token || '').trim();
      const requestedType = body.provider_type !== undefined ? body.provider_type : 'auto';
      const presetApplied = applyProviderPresetDefaults(
        requestedType,
        body.auth_type,
        body.auth_config ?? body.auth_config_json
      );
      const providerType = presetApplied.provider_type;
      const authType = presetApplied.auth_type;
      const authConfigJson = JSON.stringify(presetApplied.auth_config);
      const notes = String(body.notes || '').trim();
      if (!name || !apiUrl) return jsonResponse({ error: 'اسم المزوّد ورابط الـ API مطلوبان' }, 400);
      if (isDummyWorkerProvider({ name, api_url: apiUrl }) || !isSafeWorkerExternalApiUrl(apiUrl)) {
        return jsonResponse({ error: 'رابط المزوّد غير صالح أو غير مسموح' }, 400);
      }
      const ins = await env.DB.prepare(
        'INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
      )
        .bind(name, apiUrl, apiToken, providerType, authType, authConfigJson, notes)
        .run();
      const createdId = Number(ins.meta?.last_row_id || 0);
      let created = await env.DB.prepare('SELECT * FROM providers WHERE id = ?')
        .bind(createdId)
        .first<{
          id: number;
          name: string;
          api_url: string;
          api_token: string;
          provider_type: string;
          auth_type: string;
          auth_config_json: string;
        }>();

      let profile: Record<string, unknown> | null = null;
      let connected = false;
      let connectError = '';
      let autoDetected = false;

      if (created && body.auto_connect !== false && hasWorkerProviderAuthCredentials(created)) {
        const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
        try {
          const result = await fetchAndAutoConfigureWorkerProviderProfile(created, {
            forceAutoDetect: providerType === 'auto',
          });
          await env.DB.prepare(
            'UPDATE providers SET provider_type = ?, auth_type = ?, auth_config_json = ?, last_profile_json = ?, last_profile_at = ? WHERE id = ?'
          )
            .bind(
              result.provider_type,
              result.auth_type,
              JSON.stringify(result.auth_config),
              JSON.stringify(result.profile),
              result.profile.fetched_at,
              createdId
            )
            .run()
            .catch(() => null);
          created = (await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(createdId).first()) as typeof created;
          profile = result.profile as unknown as Record<string, unknown>;
          connected = true;
          autoDetected = result.detected;
          if (result.profile.balance !== null && result.profile.balance !== undefined) {
            void notifyWorkerLowProviderBalance(env, {
              providerId: createdId,
              providerName: name,
              balance: Number(result.profile.balance),
              currency: result.profile.currency,
            }).catch(() => null);
          }
        } catch (err) {
          connectError = (err as Error).message || 'تعذر الاتصال التلقائي بالمزوّد';
          const failedProfile = {
            status: 'ERROR',
            balance: null,
            currency: '',
            user_display: '',
            email: '',
            raw_user: null,
            fetched_at: nowTs,
            ok: false,
            error: connectError,
          };
          await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
            .bind(JSON.stringify(failedProfile), nowTs, createdId)
            .run()
            .catch(() => null);
          created = (await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(createdId).first()) as typeof created;
          profile = failedProfile;
          void notifyWorkerProviderIssueAlert(env, {
            providerId: createdId,
            providerName: name,
            issueKind: isProviderRateLimitError(err)
              ? 'rate_limit'
              : classifyWorkerProviderErrorIssueKind('', connectError),
            reason: connectError,
          }).catch(() => null);
        }
      }

      return jsonResponse(
        {
          provider: created,
          profile,
          connected,
          connect_error: connectError || undefined,
          auto_detected: autoDetected,
        },
        201
      );
    }

    const adminProvPatchMatch = /^\/api\/admin\/providers\/(\d+)$/.exec(url.pathname);
    if (adminProvPatchMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const id = Number(adminProvPatchMatch[1]);
      if (request.method === 'DELETE') {
        await env.DB.prepare('UPDATE products SET provider_id = NULL WHERE provider_id = ?').bind(id).run();
        await env.DB.prepare('DELETE FROM providers WHERE id = ?').bind(id).run();
        return jsonResponse({ ok: true });
      }
      const existing = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'المزود غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = body.name !== undefined ? String(body.name).trim() : String(existing.name);
      const apiUrl = body.api_url !== undefined ? String(body.api_url).trim() : String(existing.api_url);
      const apiToken = body.api_token !== undefined ? String(body.api_token).trim() : String(existing.api_token);
      const nextRawType = body.provider_type !== undefined ? body.provider_type : existing.provider_type;
      const nextCanonicalType = normalizeWorkerProviderType(nextRawType);
      const typeChanged =
        body.provider_type !== undefined &&
        normalizeWorkerProviderType(existing.provider_type) !== nextCanonicalType;
      const rawConfigInput =
        body.auth_config !== undefined || body.auth_config_json !== undefined
          ? (body.auth_config ?? body.auth_config_json)
          : existing.auth_config_json;
      const rawAuthInput = body.auth_type !== undefined ? body.auth_type : existing.auth_type;
      const presetApplied = applyProviderPresetDefaults(nextCanonicalType, rawAuthInput, rawConfigInput, {
        overwriteProtocolFields: Boolean(body.apply_preset) || (typeChanged && body.auth_config === undefined),
      });
      const providerType = presetApplied.provider_type;
      const authType = presetApplied.auth_type;
      const authConfigJson = JSON.stringify(presetApplied.auth_config);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active);
      const notes = body.notes !== undefined ? String(body.notes).trim() : String(existing.notes || '');
      if (isDummyWorkerProvider({ name, api_url: apiUrl }) || !isSafeWorkerExternalApiUrl(apiUrl)) {
        return jsonResponse({ error: 'رابط المزوّد غير صالح' }, 400);
      }
      await env.DB.prepare(
        'UPDATE providers SET name = ?, api_url = ?, api_token = ?, provider_type = ?, auth_type = ?, auth_config_json = ?, is_active = ?, notes = ? WHERE id = ?'
      )
        .bind(name, apiUrl, apiToken, providerType, authType, authConfigJson, isActive, notes, id)
        .run();
      invalidateProviderCatalogCache(id);

      let updated = (await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first()) as {
        id: number;
        name: string;
        api_url: string;
        api_token: string;
        provider_type: string;
        auth_type: string;
        auth_config_json: string;
      };

      let profile: Record<string, unknown> | null = null;
      let connected = false;
      let connectError = '';
      let autoDetected = false;

      if (updated && body.auto_connect !== false && hasWorkerProviderAuthCredentials(updated)) {
        const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
        try {
          const result = await fetchAndAutoConfigureWorkerProviderProfile(updated, {
            forceAutoDetect: providerType === 'auto' || typeChanged,
          });
          await env.DB.prepare(
            'UPDATE providers SET provider_type = ?, auth_type = ?, auth_config_json = ?, last_profile_json = ?, last_profile_at = ? WHERE id = ?'
          )
            .bind(
              result.provider_type,
              result.auth_type,
              JSON.stringify(result.auth_config),
              JSON.stringify(result.profile),
              result.profile.fetched_at,
              id
            )
            .run()
            .catch(() => null);
          updated = (await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first()) as typeof updated;
          profile = result.profile as unknown as Record<string, unknown>;
          connected = true;
          autoDetected = result.detected;
          if (result.profile.balance !== null && result.profile.balance !== undefined) {
            void notifyWorkerLowProviderBalance(env, {
              providerId: id,
              providerName: name,
              balance: Number(result.profile.balance),
              currency: result.profile.currency,
            }).catch(() => null);
          }
        } catch (err) {
          connectError = (err as Error).message || 'تعذر الاتصال التلقائي بالمزوّد';
          const failedProfile = {
            status: 'ERROR',
            balance: null,
            currency: '',
            user_display: '',
            email: '',
            raw_user: null,
            fetched_at: nowTs,
            ok: false,
            error: connectError,
          };
          await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
            .bind(JSON.stringify(failedProfile), nowTs, id)
            .run()
            .catch(() => null);
          updated = (await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first()) as typeof updated;
          profile = failedProfile;
          void notifyWorkerProviderIssueAlert(env, {
            providerId: id,
            providerName: name,
            issueKind: isProviderRateLimitError(err)
              ? 'rate_limit'
              : classifyWorkerProviderErrorIssueKind('', connectError),
            reason: connectError,
          }).catch(() => null);
        }
      }

      return jsonResponse({
        provider: updated,
        profile,
        connected,
        connect_error: connectError || undefined,
        auto_detected: autoDetected,
      });
    }

    const fetchProvProfileMatch = /^\/api\/admin\/providers\/(\d+)\/fetch-profile$/.exec(url.pathname);
    if (fetchProvProfileMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const provId = Number(fetchProvProfileMatch[1]);
      const prov = await env.DB.prepare('SELECT * FROM providers WHERE id = ?')
        .bind(provId)
        .first<{ id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string }>();
      if (!prov) return jsonResponse({ error: 'المزوّد غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as { auto_detect?: boolean };
      const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const result = await fetchAndAutoConfigureWorkerProviderProfile(prov, {
          forceAutoDetect: prov.provider_type === 'auto' || Boolean(body?.auto_detect),
        });
        const detectedCfgJson = JSON.stringify(result.auth_config);
        const protocolChanged =
          result.provider_type !== prov.provider_type ||
          result.auth_type !== (prov.auth_type || 'api_token') ||
          detectedCfgJson !== (prov.auth_config_json || '{}');

        if (protocolChanged) {
          await env.DB.prepare(
            'UPDATE providers SET provider_type = ?, auth_type = ?, auth_config_json = ?, last_profile_json = ?, last_profile_at = ? WHERE id = ?'
          )
            .bind(
              result.provider_type,
              result.auth_type,
              detectedCfgJson,
              JSON.stringify(result.profile),
              result.profile.fetched_at,
              prov.id
            )
            .run()
            .catch(() => null);
          invalidateProviderCatalogCache(prov.id);
        } else {
          await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
            .bind(JSON.stringify(result.profile), result.profile.fetched_at, prov.id)
            .run()
            .catch(() => null);
        }
        const updated = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(prov.id).first();
        if (result.profile.balance !== null && result.profile.balance !== undefined) {
          void notifyWorkerLowProviderBalance(env, {
            providerId: prov.id,
            providerName: prov.name,
            balance: Number(result.profile.balance),
            currency: result.profile.currency,
          }).catch(() => null);
        }
        return jsonResponse({
          ok: true,
          profile: result.profile,
          provider: updated,
          auto_detected: result.detected,
          matched_strategy: result.matched_strategy,
        });
      } catch (err) {
        const errMsg = (err as Error).message || 'تعذر جلب معلومات الحساب من المزوّد';
        const failedProfile = {
          status: 'ERROR',
          balance: null,
          currency: '',
          user_display: '',
          email: '',
          raw_user: null,
          fetched_at: nowTs,
          ok: false,
          error: errMsg,
        };
        await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
          .bind(JSON.stringify(failedProfile), nowTs, prov.id)
          .run()
          .catch(() => null);
        void notifyWorkerProviderIssueAlert(env, {
          providerId: prov.id,
          providerName: prov.name,
          issueKind: isProviderRateLimitError(err)
            ? 'rate_limit'
            : classifyWorkerProviderErrorIssueKind('', errMsg),
          reason: errMsg,
        }).catch(() => null);
        const updated = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(prov.id).first();
        return jsonResponse({ error: errMsg, profile: failedProfile, provider: updated }, 502);
      }
    }

    const fetchProvContentMatch = /^\/api\/admin\/providers\/(\d+)\/fetch-content$/.exec(url.pathname);
    if (fetchProvContentMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const provId = Number(fetchProvContentMatch[1]);
      const prov = await env.DB.prepare('SELECT * FROM providers WHERE id = ?')
        .bind(provId)
        .first<{ id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string }>();
      if (!prov) return jsonResponse({ error: 'المزوّد غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as { category_id?: string | number };
      const categoryId = String(body.category_id ?? '0').trim() || '0';
      try {
        const content = await fetchWorkerProviderContent(prov, categoryId);
        return jsonResponse({ provider: { id: prov.id, name: prov.name }, category_id: categoryId, ...content });
      } catch (err) {
        if (isProviderRateLimitError(err)) {
          return jsonResponse({ error: err.message, rate_limited: true, retry_after_sec: err.retryAfterSec }, 429);
        }
        return jsonResponse({ error: (err as Error).message }, 502);
      }
    }

    const fetchProvMatch = /^\/api\/admin\/providers\/(\d+)\/fetch-products$/.exec(url.pathname);
    if (fetchProvMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const provId = Number(fetchProvMatch[1]);
      const prov = await env.DB.prepare('SELECT * FROM providers WHERE id = ?')
        .bind(provId)
        .first<{ id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string }>();
      if (!prov) return jsonResponse({ error: 'المزوّد غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as { search?: string; products_id?: string; base?: boolean; force_refresh?: boolean };
      try {
        const catalog = await fetchWorkerProviderCatalog(prov, {
          productsId: body.products_id ? String(body.products_id).trim() : '',
          baseOnly: Boolean(body.base),
          forceRefresh: Boolean(body.force_refresh),
        });
        const q = String(body.search || '').trim().toLowerCase();
        const products = q
          ? catalog.filter(
              (item) =>
                item.name.toLowerCase().includes(q) ||
                item.category_name.toLowerCase().includes(q) ||
                item.provider_product_code.toLowerCase().includes(q)
            )
          : catalog;
        return jsonResponse({ provider: { id: prov.id, name: prov.name }, total_count: catalog.length, products });
      } catch (err) {
        if (isProviderRateLimitError(err)) {
          return jsonResponse({ error: err.message, rate_limited: true, retry_after_sec: err.retryAfterSec }, 429);
        }
        return jsonResponse({ error: (err as Error).message }, 502);
      }
    }

    const importProvMatch = /^\/api\/admin\/providers\/(\d+)\/import-products$/.exec(url.pathname);
    if (importProvMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const provId = Number(importProvMatch[1]);
      const prov = await env.DB.prepare('SELECT id, name FROM providers WHERE id = ?')
        .bind(provId)
        .first<{ id: number; name: string }>();
      if (!prov) return jsonResponse({ error: 'المزوّد غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as {
        category_id?: number;
        items?: Array<Record<string, unknown>>;
        profit_percent?: number;
      };
      const categoryId = Number(body.category_id || 0);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!categoryId || items.length === 0) {
        return jsonResponse({ error: 'يرجى اختيار القسم وتحديد باقة واحدة على الأقل' }, 400);
      }
      const settingsMap = await getWorkerSettingsMap(env);
      const pctRaw = body.profit_percent !== undefined ? Number(body.profit_percent) : Number(settingsMap.provider_profit_percent ?? 0);
      const profitPct = Number.isFinite(pctRaw) && pctRaw >= 0 ? pctRaw : 0;
      let importedCount = 0;
      let updatedCount = 0;
      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx];
        const code = String(item.provider_product_code ?? item.id ?? '').trim().slice(0, 120);
        const nameAr = String(item.name_ar ?? item.name ?? '').trim();
        const nameEn = String(item.name_en ?? item.name ?? nameAr).trim();
        if (!code || !nameAr) continue;
        const costUsd = Math.max(0, Number(item.price ?? 0) || 0);
        const sellUsd = costUsd > 0 ? Math.max(0.0001, Number((costUsd * (1 + profitPct / 100)).toFixed(6))) : 0.0001;
        const isAvail = item.is_available === false || item.available === false || Number(item.is_available ?? 1) === 0 ? 0 : 1;
        const reqFieldsList = Array.isArray(item.required_fields)
          ? mapWorkerProviderParams(item.required_fields)
          : mapWorkerProviderParams(item.params);
        const reqFieldsJson = JSON.stringify(reqFieldsList);
        let qtyValuesJson = String(item.qty_values_json || '').trim();
        if (!qtyValuesJson && Object.prototype.hasOwnProperty.call(item, 'qty_values')) {
          qtyValuesJson = item.qty_values === null ? 'null' : JSON.stringify(item.qty_values);
        }
        const providerProductType = String(item.provider_product_type ?? item.product_type ?? '').trim().slice(0, 60);
        const parentExternalId = String(item.parent_external_id ?? item.parent_id ?? '').trim().slice(0, 120);
        const minQty = clampWorkerSafeQty(item.min_qty, 1, 1);
        const maxQty = clampWorkerSafeQty(item.max_qty, Math.max(minQty, 100), minQty);
        const sortOrder = clampWorkerSafeSortOrder(item.sort_order ?? item.position ?? item.order, idx);
        const itemImg = isSafeWorkerImageOrDataUrl(String(item.image_url || '')) ? String(item.image_url || '').trim() : '';

        const existing = await env.DB.prepare(
          'SELECT id FROM products WHERE provider_id = ? AND provider_product_code = ? AND category_id = ? AND is_active = 1 LIMIT 1'
        )
          .bind(prov.id, code, categoryId)
          .first<{ id: number }>();
        if (existing) {
          await env.DB.prepare(
            `UPDATE products SET name_ar = ?, name_en = ?, price_usd = ?, cost_usd = ?,
             provider_product_type = ?, qty_values_json = ?, parent_external_id = ?,
             min_qty = ?, max_qty = ?, required_fields_json = ?, sort_order = ?, is_available = ? WHERE id = ?`
          )
            .bind(nameAr, nameEn, sellUsd, costUsd, providerProductType, qtyValuesJson, parentExternalId, minQty, maxQty, reqFieldsJson, sortOrder, isAvail, existing.id)
            .run();
          updatedCount += 1;
        } else {
          await env.DB.prepare(
            `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, provider_product_type, qty_values_json, parent_external_id, image_url, min_qty, max_qty, required_fields_json, sort_order, is_visible, is_available, is_active)
             VALUES (?, ?, ?, '', '', ?, ?, 'api', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
          )
            .bind(
              categoryId,
              nameAr,
              nameEn,
              sellUsd,
              costUsd,
              prov.name,
              prov.id,
              code,
              providerProductType,
              qtyValuesJson,
              parentExternalId,
              itemImg,
              minQty,
              maxQty,
              reqFieldsJson,
              sortOrder,
              isAvail
            )
            .run();
          importedCount += 1;
        }
      }
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, imported_count: importedCount, updated_count: updatedCount }, 201);
    }

    const fullPullCheckpointMatch = /^\/api\/admin\/providers\/(\d+)\/full-pull\/checkpoint$/.exec(url.pathname);
    if (fullPullCheckpointMatch && (request.method === 'GET' || request.method === 'DELETE')) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const provId = Number(fullPullCheckpointMatch[1]);
      if (request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM provider_pull_checkpoints WHERE provider_id = ?').bind(provId).run().catch(() => null);
        invalidateProviderCatalogCache(provId);
        return jsonResponse({ ok: true });
      }
      const row = await env.DB.prepare('SELECT * FROM provider_pull_checkpoints WHERE provider_id = ? LIMIT 1')
        .bind(provId)
        .first<Record<string, unknown>>()
        .catch(() => null);
      if (!row) return jsonResponse({ exists: false, checkpoint: null });
      const safeJson = (raw: unknown, fb: unknown) => {
        try {
          return JSON.parse(String(raw || ''));
        } catch {
          return fb;
        }
      };
      return jsonResponse({
        exists: true,
        checkpoint: {
          provider_id: Number(row.provider_id),
          status: String(row.status || 'running'),
          mode: String(row.mode || 'tree'),
          parent_category_id: row.parent_category_id ? Number(row.parent_category_id) : null,
          profit_percent: Number(row.profit_percent || 0),
          queue_items: safeJson(row.queue_json, []),
          visited_ids: safeJson(row.visited_ids_json, []),
          flat_offset: Number(row.flat_offset || 0),
          flat_total: Number(row.flat_total || 0),
          stats: safeJson(row.stats_json, {}),
          last_error: String(row.last_error || ''),
          retry_after_sec: Number(row.retry_after_sec || 0),
          updated_at: String(row.updated_at || ''),
        },
      });
    }

    const fullPullProvMatch = /^\/api\/admin\/providers\/(\d+)\/full-pull\/batch$/.exec(url.pathname);
    if (fullPullProvMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const provId = Number(fullPullProvMatch[1]);
      const prov = await env.DB.prepare('SELECT * FROM providers WHERE id = ?')
        .bind(provId)
        .first<{ id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string }>();
      if (!prov) return jsonResponse({ error: 'المزوّد غير موجود' }, 404);

      const body = (await request.json().catch(() => ({}))) as {
        queue_items?: Array<{ external_id?: unknown; local_parent_id?: unknown; sort_order?: unknown; depth?: unknown }>;
        pending_tail_queue?: Array<{ external_id?: unknown; local_parent_id?: unknown; sort_order?: unknown; depth?: unknown }>;
        visited_ids?: string[];
        accumulated_stats?: Record<string, unknown>;
        parent_category_id?: number | null;
        profit_percent?: number;
        batch_size?: number;
        use_flat_fallback?: boolean;
        reconcile_flat?: boolean;
        flat_fallback_offset?: number;
        flat_batch_size?: number;
        fresh_start?: boolean;
        persist_checkpoint?: boolean;
      };
      if (body.fresh_start) {
        invalidateProviderCatalogCache(prov.id);
        await env.DB.prepare('DELETE FROM provider_pull_checkpoints WHERE provider_id = ?').bind(prov.id).run().catch(() => null);
      }
      const settingsMap = await getWorkerSettingsMap(env);
      const pctRaw = body.profit_percent !== undefined ? Number(body.profit_percent) : Number(settingsMap.provider_profit_percent ?? 0);
      const profitPct = Number.isFinite(pctRaw) && pctRaw >= 0 ? pctRaw : 0;
      const rootParentCategoryId = body.parent_category_id && Number(body.parent_category_id) > 0 ? Number(body.parent_category_id) : null;
      const shouldPersistCheckpoint = body.persist_checkpoint !== false;
      const ratePolicy = resolveProviderRateLimitPolicy(prov);
      const visitedIdsSnapshot = Array.isArray(body.visited_ids) ? body.visited_ids.map(String).slice(0, 5000) : [];
      const baseStats = body.accumulated_stats && typeof body.accumulated_stats === 'object' ? body.accumulated_stats : {};

      let categoriesCreated = 0;
      let categoriesUpdated = 0;
      let rootCategoriesCreated = 0;
      let rootCategoriesUpdated = 0;
      let subCategoriesCreated = 0;
      let subCategoriesUpdated = 0;
      let productsImported = 0;
      let productsUpdated = 0;
      let maxDepthReached = 0;

      const mergeStatsSnapshot = (modeName: string, extra?: Record<string, unknown>) => ({
        batches: Number(baseStats.batches || 0),
        processedNodes: Number(baseStats.processedNodes || 0),
        categoriesCreated: Number(baseStats.categoriesCreated || 0) + categoriesCreated,
        categoriesUpdated: Number(baseStats.categoriesUpdated || 0) + categoriesUpdated,
        rootCategoriesCreated: Number(baseStats.rootCategoriesCreated || 0) + rootCategoriesCreated,
        rootCategoriesUpdated: Number(baseStats.rootCategoriesUpdated || 0) + rootCategoriesUpdated,
        subCategoriesCreated: Number(baseStats.subCategoriesCreated || 0) + subCategoriesCreated,
        subCategoriesUpdated: Number(baseStats.subCategoriesUpdated || 0) + subCategoriesUpdated,
        productsImported: Number(baseStats.productsImported || 0) + productsImported,
        productsUpdated: Number(baseStats.productsUpdated || 0) + productsUpdated,
        maxDepthReached: Math.max(Number(baseStats.maxDepthReached || 0), maxDepthReached),
        mode: modeName,
        ...(extra || {}),
      });

      const persistWorkerCheckpoint = async (data: {
        status: 'running' | 'paused_rate_limit' | 'completed' | 'failed';
        mode: string;
        queueItems: Array<{ external_id: string; local_parent_id: number | null; sort_order?: number; depth?: number }>;
        flatOffset: number;
        flatTotal: number;
        stats: Record<string, unknown>;
        lastError?: string;
        retryAfterSec?: number;
      }) => {
        if (!shouldPersistCheckpoint) return;
        await env.DB.prepare(
          `INSERT INTO provider_pull_checkpoints (
             provider_id, status, mode, parent_category_id, profit_percent,
             queue_json, visited_ids_json, flat_offset, flat_total, stats_json,
             last_error, retry_after_sec, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(provider_id) DO UPDATE SET
             status = excluded.status,
             mode = excluded.mode,
             parent_category_id = excluded.parent_category_id,
             profit_percent = excluded.profit_percent,
             queue_json = excluded.queue_json,
             visited_ids_json = excluded.visited_ids_json,
             flat_offset = excluded.flat_offset,
             flat_total = excluded.flat_total,
             stats_json = excluded.stats_json,
             last_error = excluded.last_error,
             retry_after_sec = excluded.retry_after_sec,
             updated_at = datetime('now')`
        )
          .bind(
            prov.id,
            data.status,
            data.mode,
            rootParentCategoryId,
            profitPct,
            JSON.stringify(data.queueItems || []).slice(0, 200_000),
            JSON.stringify(visitedIdsSnapshot).slice(0, 120_000),
            Math.max(0, Math.floor(data.flatOffset || 0)),
            Math.max(0, Math.floor(data.flatTotal || 0)),
            JSON.stringify(data.stats || {}),
            String(data.lastError || '').slice(0, 500),
            Math.max(0, Math.floor(data.retryAfterSec || 0))
          )
          .run()
          .catch(() => null);
      };

      const trackWorkerCatStat = (created: boolean, isRootLevel: boolean, depthVal: number) => {
        if (created) {
          categoriesCreated += 1;
          if (isRootLevel) rootCategoriesCreated += 1;
          else subCategoriesCreated += 1;
        } else {
          categoriesUpdated += 1;
          if (isRootLevel) rootCategoriesUpdated += 1;
          else subCategoriesUpdated += 1;
        }
        if (depthVal > maxDepthReached) {
          maxDepthReached = depthVal;
        }
      };

      const makeWorkerCatSlug = async (extId: string, name: string) => {
        const part = String(extId || name || 'cat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'cat';
        const cand = `prov-${prov.id}-${part}`.slice(0, 64);
        const exists = await env.DB.prepare('SELECT id FROM categories WHERE slug = ? LIMIT 1').bind(cand).first();
        if (!exists) return cand;
        return `${cand.slice(0, 50)}-${Date.now().toString(36).slice(-4)}${randomHex(2)}`;
      };

      const upsertWorkerCat = async (
        externalCategoryId: string,
        localParentId: number | null,
        nameAr: string,
        nameEn: string,
        imageUrl: string,
        sortOrder: number
      ): Promise<{ id: number; created: boolean }> => {
        const safeNameAr = nameAr.trim() || nameEn.trim() || `Cat ${externalCategoryId}`;
        const safeNameEn = nameEn.trim() || safeNameAr;
        const safeImg = imageUrl && isSafeWorkerImageOrDataUrl(imageUrl) ? imageUrl : '';
        const safeSortOrder = clampWorkerSafeSortOrder(sortOrder, 0);

        const byExt = await env.DB.prepare(
          'SELECT id FROM categories WHERE external_provider_id = ? AND external_category_id = ? AND is_active = 1 LIMIT 1'
        )
          .bind(prov.id, externalCategoryId)
          .first<{ id: number }>();
        const existing =
          byExt ||
          (await env.DB.prepare(
            'SELECT id FROM categories WHERE COALESCE(parent_id, 0) = COALESCE(?, 0) AND lower(trim(name_ar)) = lower(trim(?)) AND is_active = 1 LIMIT 1'
          )
            .bind(localParentId ?? 0, safeNameAr)
            .first<{ id: number }>());

        if (existing) {
          const safeParent = localParentId && localParentId !== existing.id ? localParentId : null;
          await env.DB.prepare(
            `UPDATE categories
             SET name_ar = ?, name_en = ?, parent_id = ?, sort_order = ?,
                 external_provider_id = ?,
                 external_category_id = CASE
                   WHEN (? LIKE 'path:%' OR ? LIKE 'root:%')
                    AND COALESCE(trim(external_category_id), '') != ''
                    AND external_category_id NOT LIKE 'path:%'
                    AND external_category_id NOT LIKE 'root:%'
                   THEN external_category_id
                   ELSE ?
                 END,
                 image_url = CASE WHEN COALESCE(trim(image_url), '') = '' THEN ? ELSE image_url END
             WHERE id = ?`
          )
            .bind(
              safeNameAr,
              safeNameEn,
              safeParent,
              safeSortOrder,
              prov.id,
              externalCategoryId,
              externalCategoryId,
              externalCategoryId,
              safeImg,
              existing.id
            )
            .run();
          return { id: existing.id, created: false };
        }

        const slug = await makeWorkerCatSlug(externalCategoryId, safeNameEn);
        const ins = await env.DB.prepare(
          `INSERT INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active, external_provider_id, external_category_id)
           VALUES (?, ?, ?, ?, '', '', 'grid', ?, ?, 1, ?, ?)`
        )
          .bind(slug, localParentId ?? null, safeNameAr, safeNameEn, safeImg, safeSortOrder, prov.id, externalCategoryId)
          .run();
        return { id: Number(ins.meta?.last_row_id || 0), created: true };
      };

      const upsertWorkerProd = async (
        targetCatId: number,
        item: ReturnType<typeof normalizeWorkerCatalogItems>[number],
        fallbackSort: number
      ) => {
        const code = String(item.provider_product_code || '').trim().slice(0, 120);
        const nameAr = String(item.name_ar || item.name || '').trim();
        const nameEn = String(item.name_en || item.name || nameAr).trim();
        if (!code || !nameAr) return;

        const costUsd = Math.max(0, Number(item.price ?? 0) || 0);
        const sellUsd = costUsd > 0 ? Math.max(0.0001, Number((costUsd * (1 + profitPct / 100)).toFixed(6))) : Math.max(0.0001, Number(item.base_price || 0.01));
        const isAvail = item.is_available === false ? 0 : 1;
        const reqFieldsList = Array.isArray(item.required_fields) && item.required_fields.length > 0
          ? mapWorkerProviderParams(item.required_fields)
          : mapWorkerProviderParams(item.params);
        const reqFieldsJson = JSON.stringify(reqFieldsList);
        let qtyValuesJson = String(item.qty_values_json || '').trim();
        if (!qtyValuesJson && item.qty_values !== undefined && item.qty_values !== null) {
          qtyValuesJson = JSON.stringify(item.qty_values);
        }
        const providerProductType = String(item.provider_product_type || '').trim().slice(0, 60);
        const parentExternalId = String(item.parent_external_id || '').trim().slice(0, 120);
        const minQty = clampWorkerSafeQty(item.min_qty, 1, 1);
        const maxQty = clampWorkerSafeQty(item.max_qty, Math.max(minQty, 100), minQty);
        const sortOrder = clampWorkerSafeSortOrder(item.sort_order, fallbackSort);
        const itemImg = isSafeWorkerImageOrDataUrl(String(item.image_url || '')) ? String(item.image_url || '').trim() : '';
        const desc = String(item.description || '').trim();

        const existing = await env.DB.prepare(
          'SELECT id FROM products WHERE provider_id = ? AND provider_product_code = ? AND is_active = 1 ORDER BY id ASC LIMIT 1'
        )
          .bind(prov.id, code)
          .first<{ id: number }>();

        if (existing) {
          await env.DB.prepare(
            `UPDATE products
             SET category_id = ?, name_ar = ?, name_en = ?,
                 description_ar = CASE WHEN ? != '' THEN ? ELSE description_ar END,
                 description_en = CASE WHEN ? != '' THEN ? ELSE description_en END,
                 price_usd = ?, cost_usd = ?, product_type = 'api', provider_name = ?,
                 provider_product_type = ?, qty_values_json = ?, parent_external_id = ?,
                 min_qty = ?, max_qty = ?, required_fields_json = ?, sort_order = ?, is_available = ?,
                 image_url = CASE WHEN COALESCE(trim(image_url), '') = '' THEN ? ELSE image_url END
             WHERE id = ?`
          )
            .bind(
              targetCatId,
              nameAr,
              nameEn,
              desc,
              desc,
              desc,
              desc,
              sellUsd,
              costUsd,
              prov.name,
              providerProductType,
              qtyValuesJson,
              parentExternalId,
              minQty,
              maxQty,
              reqFieldsJson,
              sortOrder,
              isAvail,
              itemImg,
              existing.id
            )
            .run();
          productsUpdated += 1;
        } else {
          await env.DB.prepare(
            `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, provider_product_type, qty_values_json, parent_external_id, image_url, min_qty, max_qty, required_fields_json, sort_order, is_visible, is_available, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
          )
            .bind(
              targetCatId,
              nameAr,
              nameEn,
              desc,
              desc,
              sellUsd,
              costUsd,
              prov.name,
              prov.id,
              code,
              providerProductType,
              qtyValuesJson,
              parentExternalId,
              itemImg,
              minQty,
              maxQty,
              reqFieldsJson,
              sortOrder,
              isAvail
            )
            .run();
          productsImported += 1;
        }
      };

      const ensureFallbackRootCat = async () => {
        if (rootParentCategoryId) return rootParentCategoryId;
        const r = await upsertWorkerCat(`root:${prov.id}`, null, prov.name, prov.name, '', 0);
        trackWorkerCatStat(r.created, true, 1);
        return r.id;
      };

      try {
        if (body.reconcile_flat) {
          const offset = Math.max(0, Math.floor(Number(body.flat_fallback_offset || 0)));
          let catalog: ReturnType<typeof normalizeWorkerCatalogItems> = [];
          try {
            catalog = await fetchWorkerProviderCatalog(prov);
          } catch (err) {
            if (isProviderRateLimitError(err)) {
              await persistWorkerCheckpoint({
                status: 'paused_rate_limit',
                mode: 'reconcile',
                queueItems: [],
                flatOffset: offset,
                flatTotal: Number(baseStats.flatTotal || 0),
                stats: mergeStatsSnapshot('reconcile'),
                lastError: err.message,
                retryAfterSec: err.retryAfterSec,
              });
              return jsonResponse({
                ok: false,
                rate_limited: true,
                paused: true,
                partial_saved: true,
                stopped_safely: true,
                retry_after_sec: err.retryAfterSec,
                error: err.message,
                mode: 'reconcile_flat',
                reconcile_skipped: false,
                discovered_children: [],
                remaining_queue_items: [],
                processed_nodes: 0,
                categories_created: 0,
                categories_updated: 0,
                root_categories_created: 0,
                root_categories_updated: 0,
                sub_categories_created: 0,
                sub_categories_updated: 0,
                products_imported: 0,
                products_updated: 0,
                max_depth_reached: 0,
                should_flat_fallback: false,
                flat_next_offset: offset,
                flat_total: Number(baseStats.flatTotal || 0),
                rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
                done: false,
              });
            }
            await persistWorkerCheckpoint({
              status: 'completed',
              mode: 'reconcile',
              queueItems: [],
              flatOffset: 0,
              flatTotal: 0,
              stats: mergeStatsSnapshot('reconcile', { done: true }),
            });
            return jsonResponse({
              ok: true,
              mode: 'reconcile_flat',
              reconcile_skipped: true,
              discovered_children: [],
              processed_nodes: 0,
              categories_created: 0,
              categories_updated: 0,
              root_categories_created: 0,
              root_categories_updated: 0,
              sub_categories_created: 0,
              sub_categories_updated: 0,
              products_imported: 0,
              products_updated: 0,
              max_depth_reached: 0,
              should_flat_fallback: false,
              flat_next_offset: 0,
              flat_total: 0,
              rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
              done: true,
            });
          }

          if (catalog.length === 0) {
            await persistWorkerCheckpoint({
              status: 'completed',
              mode: 'reconcile',
              queueItems: [],
              flatOffset: 0,
              flatTotal: 0,
              stats: mergeStatsSnapshot('reconcile', { done: true }),
            });
            return jsonResponse({
              ok: true,
              mode: 'reconcile_flat',
              reconcile_skipped: true,
              discovered_children: [],
              processed_nodes: 0,
              categories_created: 0,
              categories_updated: 0,
              root_categories_created: 0,
              root_categories_updated: 0,
              sub_categories_created: 0,
              sub_categories_updated: 0,
              products_imported: 0,
              products_updated: 0,
              max_depth_reached: 0,
              should_flat_fallback: false,
              flat_next_offset: 0,
              flat_total: 0,
              rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
              done: true,
            });
          }

          const flatBatchSize = Math.min(60, Math.max(10, Math.floor(Number(body.flat_batch_size || 50))));
          const slice = catalog.slice(offset, offset + flatBatchSize);

          for (let i = 0; i < slice.length; i += 1) {
            const item = slice[i];
            const globalIdx = offset + i;
            const code = String(item.provider_product_code || '').trim().slice(0, 120);
            if (!code) continue;

            const existingProd = await env.DB.prepare(
              `SELECT p.id, p.category_id, c.id as cat_exists
               FROM products p
               LEFT JOIN categories c ON c.id = p.category_id AND c.is_active = 1
               WHERE p.provider_id = ? AND p.provider_product_code = ? AND p.is_active = 1
               ORDER BY p.id ASC LIMIT 1`
            )
              .bind(prov.id, code)
              .first<{ id: number; category_id: number; cat_exists: number | null }>();
            if (existingProd && existingProd.cat_exists) {
              continue;
            }

            let targetCatId: number | null = null;
            const parentExt = String(item.parent_external_id || '').trim();
            if (parentExt) {
              const matchedCat = await env.DB.prepare(
                'SELECT id FROM categories WHERE external_provider_id = ? AND external_category_id = ? AND is_active = 1 LIMIT 1'
              )
                .bind(prov.id, parentExt)
                .first<{ id: number }>();
              if (matchedCat) {
                targetCatId = matchedCat.id;
              }
            }

            if (!targetCatId) {
              const segments = String(item.category_name || '')
                .split(/\s*(?:>|»|\/|\||→)\s*/)
                .map((s) => s.trim())
                .filter(Boolean);
              if (segments.length === 0) {
                targetCatId = await ensureFallbackRootCat();
              } else {
                let curParent = rootParentCategoryId;
                for (let d = 0; d < segments.length; d += 1) {
                  const seg = segments[d];
                  const pathKey = `path:${segments.slice(0, d + 1).join(' > ')}`;
                  const catImg = d === segments.length - 1 ? item.image_url || '' : '';
                  const r = await upsertWorkerCat(pathKey, curParent, seg, seg, catImg, globalIdx * 10 + d);
                  trackWorkerCatStat(r.created, curParent === null, d + 1);
                  curParent = r.id;
                }
                targetCatId = curParent!;
              }
            }
            await upsertWorkerProd(targetCatId, item, globalIdx);
          }

          invalidateClientApiProductsCache();
          const nextOffset = offset + slice.length;
          const isDone = nextOffset >= catalog.length;
          await persistWorkerCheckpoint({
            status: isDone ? 'completed' : 'running',
            mode: 'reconcile',
            queueItems: [],
            flatOffset: nextOffset,
            flatTotal: catalog.length,
            stats: mergeStatsSnapshot('reconcile', { flatOffset: nextOffset, flatTotal: catalog.length, done: isDone }),
          });
          return jsonResponse({
            ok: true,
            mode: 'reconcile_flat',
            reconcile_skipped: false,
            discovered_children: [],
            processed_nodes: slice.length > 0 ? 1 : 0,
            categories_created: categoriesCreated,
            categories_updated: categoriesUpdated,
            root_categories_created: rootCategoriesCreated,
            root_categories_updated: rootCategoriesUpdated,
            sub_categories_created: subCategoriesCreated,
            sub_categories_updated: subCategoriesUpdated,
            products_imported: productsImported,
            products_updated: productsUpdated,
            max_depth_reached: maxDepthReached,
            should_flat_fallback: false,
            flat_next_offset: nextOffset,
            flat_total: catalog.length,
            rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
            done: isDone,
          });
        }

        if (body.use_flat_fallback) {
          const offset = Math.max(0, Math.floor(Number(body.flat_fallback_offset || 0)));
          const catalog = await fetchWorkerProviderCatalog(prov);
          const flatBatchSize = Math.min(60, Math.max(10, Math.floor(Number(body.flat_batch_size || 50))));
          const slice = catalog.slice(offset, offset + flatBatchSize);

          for (let i = 0; i < slice.length; i += 1) {
            const item = slice[i];
            const globalIdx = offset + i;
            const segments = String(item.category_name || '')
              .split(/\s*(?:>|»|\/|\||→)\s*/)
              .map((s) => s.trim())
              .filter(Boolean);
            let targetCatId: number;
            if (segments.length === 0) {
              targetCatId = await ensureFallbackRootCat();
            } else {
              let curParent = rootParentCategoryId;
              for (let d = 0; d < segments.length; d += 1) {
                const seg = segments[d];
                const pathKey = `path:${segments.slice(0, d + 1).join(' > ')}`;
                const catImg = d === segments.length - 1 ? item.image_url || '' : '';
                const r = await upsertWorkerCat(pathKey, curParent, seg, seg, catImg, globalIdx * 10 + d);
                trackWorkerCatStat(r.created, curParent === null, d + 1);
                curParent = r.id;
              }
              targetCatId = curParent!;
            }
            await upsertWorkerProd(targetCatId, item, globalIdx);
          }

          invalidateClientApiProductsCache();
          const nextOffset = offset + slice.length;
          const isDone = nextOffset >= catalog.length;
          await persistWorkerCheckpoint({
            status: isDone ? 'completed' : 'running',
            mode: 'flat',
            queueItems: [],
            flatOffset: nextOffset,
            flatTotal: catalog.length,
            stats: mergeStatsSnapshot('flat', { flatOffset: nextOffset, flatTotal: catalog.length, done: isDone }),
          });
          return jsonResponse({
            ok: true,
            mode: 'flat_fallback',
            discovered_children: [],
            processed_nodes: slice.length > 0 ? 1 : 0,
            categories_created: categoriesCreated,
            categories_updated: categoriesUpdated,
            root_categories_created: rootCategoriesCreated,
            root_categories_updated: rootCategoriesUpdated,
            sub_categories_created: subCategoriesCreated,
            sub_categories_updated: subCategoriesUpdated,
            products_imported: productsImported,
            products_updated: productsUpdated,
            max_depth_reached: maxDepthReached,
            should_flat_fallback: false,
            flat_next_offset: nextOffset,
            flat_total: catalog.length,
            rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
            done: isDone,
          });
        }

        const batchSize = Math.min(8, Math.max(1, Math.floor(Number(body.batch_size || 6))));
        const incomingQueue =
          Array.isArray(body.queue_items) && body.queue_items.length > 0
            ? body.queue_items.slice(0, batchSize).map((q, idx) => ({
                external_id: String(q.external_id ?? '0').trim() || '0',
                local_parent_id:
                  q.local_parent_id !== undefined && q.local_parent_id !== null && Number(q.local_parent_id) > 0
                    ? Number(q.local_parent_id)
                    : null,
                sort_order: Number.isFinite(Number(q.sort_order)) ? Number(q.sort_order) : idx,
                depth: Number.isFinite(Number(q.depth)) ? Math.max(0, Math.floor(Number(q.depth))) : (q.external_id === '0' ? 0 : 1),
              }))
            : [{ external_id: '0', local_parent_id: rootParentCategoryId, sort_order: 0, depth: 0 }];

        const tailQueueNormalized = Array.isArray(body.pending_tail_queue)
          ? body.pending_tail_queue.map((q, idx) => ({
              external_id: String(q.external_id ?? '0').trim() || '0',
              local_parent_id:
                q.local_parent_id !== undefined && q.local_parent_id !== null && Number(q.local_parent_id) > 0
                  ? Number(q.local_parent_id)
                  : null,
              sort_order: Number.isFinite(Number(q.sort_order)) ? Number(q.sort_order) : idx,
              depth: Number.isFinite(Number(q.depth)) ? Math.max(0, Math.floor(Number(q.depth))) : 1,
            }))
          : [];

        const cfg = parseProviderProtocolConfig(prov.auth_config_json);
        const protocolMode = resolveCatalogProtocolMode(prov);
        if (
          incomingQueue.length === 1 &&
          incomingQueue[0].external_id === '0' &&
          protocolMode !== 'client_api' &&
          !cfg.categories_url
        ) {
          await persistWorkerCheckpoint({
            status: 'running',
            mode: 'flat',
            queueItems: [],
            flatOffset: 0,
            flatTotal: 0,
            stats: mergeStatsSnapshot('flat'),
          });
          return jsonResponse({
            ok: true,
            mode: 'switch_flat_fallback',
            discovered_children: [],
            processed_nodes: 0,
            categories_created: 0,
            categories_updated: 0,
            root_categories_created: 0,
            root_categories_updated: 0,
            sub_categories_created: 0,
            sub_categories_updated: 0,
            products_imported: 0,
            products_updated: 0,
            max_depth_reached: 0,
            should_flat_fallback: true,
            flat_next_offset: 0,
            flat_total: 0,
            rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
            done: false,
          });
        }

        const discoveredChildren: Array<{ external_id: string; local_parent_id: number | null; sort_order: number; depth: number }> = [];
        let shouldFlatFallback = false;
        let processedNodes = 0;

        const insertWorkerCategorySubtree = async (
          cat: WorkerNormalizedCategory,
          localParentId: number | null,
          depthLevel: number,
          fallbackIdx: number,
          seenRecursion = new Set<string>()
        ) => {
          if (depthLevel > 14 || seenRecursion.has(cat.id)) return;
          seenRecursion.add(cat.id);
          const catSort = Number.isFinite(Number(cat.sort_order)) ? Number(cat.sort_order) : fallbackIdx;
          const savedCat = await upsertWorkerCat(
            cat.id,
            localParentId,
            cat.name,
            cat.name_en || cat.name,
            cat.image_url || '',
            catSort
          );
          trackWorkerCatStat(savedCat.created, localParentId === null, depthLevel);

          const hasInlineChildren = Array.isArray(cat.inline_categories) && cat.inline_categories.length > 0;
          const hasInlineProducts = Array.isArray(cat.inline_products) && cat.inline_products.length > 0;

          if (hasInlineProducts) {
            for (let pi = 0; pi < cat.inline_products!.length; pi += 1) {
              await upsertWorkerProd(savedCat.id, cat.inline_products![pi], pi);
            }
          }

          if (hasInlineChildren) {
            for (let ci = 0; ci < cat.inline_categories!.length; ci += 1) {
              await insertWorkerCategorySubtree(cat.inline_categories![ci], savedCat.id, depthLevel + 1, ci, seenRecursion);
            }
          }

          if (!hasInlineChildren && !hasInlineProducts && cat.id !== '0') {
            discoveredChildren.push({
              external_id: cat.id,
              local_parent_id: savedCat.id,
              sort_order: catSort,
              depth: depthLevel,
            });
          }
        };

        for (let nodeIdx = 0; nodeIdx < incomingQueue.length; nodeIdx += 1) {
          const node = incomingQueue[nodeIdx];
          let content;
          try {
            content = await fetchWorkerProviderContent(prov, node.external_id);
          } catch (err) {
            if (isProviderRateLimitError(err)) {
              const remainingQueue = [...incomingQueue.slice(nodeIdx), ...tailQueueNormalized, ...discoveredChildren];
              await persistWorkerCheckpoint({
                status: 'paused_rate_limit',
                mode: 'tree',
                queueItems: remainingQueue,
                flatOffset: 0,
                flatTotal: 0,
                stats: mergeStatsSnapshot('tree', { processedNodes: Number(baseStats.processedNodes || 0) + processedNodes }),
                lastError: err.message,
                retryAfterSec: err.retryAfterSec,
              });
              invalidateClientApiProductsCache();
              return jsonResponse({
                ok: false,
                rate_limited: true,
                paused: true,
                partial_saved: true,
                stopped_safely: true,
                retry_after_sec: err.retryAfterSec,
                error: err.message,
                mode: 'tree',
                discovered_children: discoveredChildren,
                remaining_queue_items: incomingQueue.slice(nodeIdx),
                processed_nodes: processedNodes,
                categories_created: categoriesCreated,
                categories_updated: categoriesUpdated,
                root_categories_created: rootCategoriesCreated,
                root_categories_updated: rootCategoriesUpdated,
                sub_categories_created: subCategoriesCreated,
                sub_categories_updated: subCategoriesUpdated,
                products_imported: productsImported,
                products_updated: productsUpdated,
                max_depth_reached: maxDepthReached,
                should_flat_fallback: false,
                flat_next_offset: 0,
                flat_total: 0,
                rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
                done: false,
              });
            }
            if (node.external_id === '0' && incomingQueue.length === 1) {
              shouldFlatFallback = true;
              break;
            }
            processedNodes += 1;
            continue;
          }
          processedNodes += 1;

          if (
            node.external_id === '0' &&
            incomingQueue.length === 1 &&
            content.categories.length === 0 &&
            content.products.length === 0
          ) {
            shouldFlatFallback = true;
            break;
          }

          const childDepth = (node.depth ?? 0) + 1;

          for (let i = 0; i < content.categories.length; i += 1) {
            const cat = content.categories[i];
            if (cat.id === node.external_id) continue;
            await insertWorkerCategorySubtree(cat, node.local_parent_id, childDepth, i);
          }

          if (content.products.length > 0) {
            const prodCatId = node.local_parent_id || (await ensureFallbackRootCat());
            for (let i = 0; i < content.products.length; i += 1) {
              await upsertWorkerProd(prodCatId, content.products[i], i);
            }
          }
        }

        invalidateClientApiProductsCache();
        const nextCombinedQueue = [...tailQueueNormalized, ...discoveredChildren];
        const nextMode = shouldFlatFallback ? 'flat' : 'tree';
        await persistWorkerCheckpoint({
          status: 'running',
          mode: nextMode,
          queueItems: nextCombinedQueue,
          flatOffset: 0,
          flatTotal: 0,
          stats: mergeStatsSnapshot(nextMode, { processedNodes: Number(baseStats.processedNodes || 0) + processedNodes }),
        });

        return jsonResponse({
          ok: true,
          mode: shouldFlatFallback ? 'switch_flat_fallback' : 'tree',
          discovered_children: discoveredChildren,
          processed_nodes: processedNodes,
          categories_created: categoriesCreated,
          categories_updated: categoriesUpdated,
          root_categories_created: rootCategoriesCreated,
          root_categories_updated: rootCategoriesUpdated,
          sub_categories_created: subCategoriesCreated,
          sub_categories_updated: subCategoriesUpdated,
          products_imported: productsImported,
          products_updated: productsUpdated,
          max_depth_reached: maxDepthReached,
          should_flat_fallback: shouldFlatFallback,
          flat_next_offset: 0,
          flat_total: 0,
          rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
          done: !shouldFlatFallback && discoveredChildren.length === 0,
        });
      } catch (err) {
        if (isProviderRateLimitError(err)) {
          return jsonResponse({
            ok: false,
            rate_limited: true,
            paused: true,
            partial_saved: true,
            stopped_safely: true,
            retry_after_sec: err.retryAfterSec,
            error: err.message,
            mode: body.reconcile_flat ? 'reconcile_flat' : body.use_flat_fallback ? 'flat_fallback' : 'tree',
            discovered_children: [],
            remaining_queue_items: Array.isArray(body.queue_items) ? body.queue_items : [],
            processed_nodes: 0,
            categories_created: categoriesCreated,
            categories_updated: categoriesUpdated,
            root_categories_created: rootCategoriesCreated,
            root_categories_updated: rootCategoriesUpdated,
            sub_categories_created: subCategoriesCreated,
            sub_categories_updated: subCategoriesUpdated,
            products_imported: productsImported,
            products_updated: productsUpdated,
            max_depth_reached: maxDepthReached,
            should_flat_fallback: false,
            flat_next_offset: Number(body.flat_fallback_offset || 0),
            flat_total: 0,
            rate_limit: { rpm: ratePolicy.rateLimitRpm, min_delay_ms: ratePolicy.minDelayMs },
            done: false,
          });
        }
        return jsonResponse({ error: (err as Error).message || 'تعذر تنفيذ السحب الكامل' }, 502);
      }
    }

    if (url.pathname === '/api/admin/providers/sync-prices' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as { provider_id?: number; profit_percent?: number };
      const settingsMap = await getWorkerSettingsMap(env);
      const pctRaw = body.profit_percent !== undefined ? Number(body.profit_percent) : Number(settingsMap.provider_profit_percent ?? 10);
      const profitPct = Number.isFinite(pctRaw) && pctRaw >= 0 ? pctRaw : 0;
      if (body.profit_percent !== undefined) {
        await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .bind('provider_profit_percent', String(profitPct))
          .run();
      }
      const linkedRes = await env.DB.prepare(
        "SELECT id, provider_id, provider_product_code FROM products WHERE is_active = 1 AND provider_id IS NOT NULL AND provider_product_code != ''"
      ).all<{ id: number; provider_id: number; provider_product_code: string }>();
      const filterPid = body.provider_id ? Number(body.provider_id) : 0;
      const targets = filterPid ? linkedRes.results.filter((p) => Number(p.provider_id) === filterPid) : linkedRes.results;
      const pids = Array.from(new Set(targets.map((p) => Number(p.provider_id))));
      const catMap = new Map<
        number,
        Map<string, { price: number; is_available: boolean; min_qty: number; max_qty: number; qty_values_json?: string; provider_product_type?: string }>
      >();
      const errors: string[] = [];
      for (const pid of pids) {
        const prov = await env.DB.prepare(
          'SELECT id, name, api_url, api_token, provider_type, auth_type, auth_config_json FROM providers WHERE id = ? AND is_active = 1'
        )
          .bind(pid)
          .first<{ id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string }>();
        if (!prov) continue;
        try {
          const items = await fetchWorkerProviderCatalog(prov);
          const m = new Map<
            string,
            { price: number; is_available: boolean; min_qty: number; max_qty: number; qty_values_json?: string; provider_product_type?: string }
          >();
          for (const it of items) m.set(it.provider_product_code, it);
          catMap.set(pid, m);
        } catch (err) {
          errors.push(`${prov.name}: ${(err as Error).message}`);
        }
      }
      let updatedCount = 0;
      let unavailableCount = 0;
      for (const prod of targets) {
        const remote = catMap.get(Number(prod.provider_id))?.get(String(prod.provider_product_code).trim());
        if (!remote) continue;
        const costUsd = Math.max(0, Number(remote.price || 0));
        const sellUsd = costUsd > 0 ? Math.max(0.0001, Number((costUsd * (1 + profitPct / 100)).toFixed(6))) : 0.0001;
        const isAvail = remote.is_available ? 1 : 0;
        if (!isAvail) unavailableCount += 1;
        const qvJson = String(remote.qty_values_json || '');
        const pType = String(remote.provider_product_type || '');
        const safeMinQty = clampWorkerSafeQty(remote.min_qty, 1, 1);
        const safeMaxQty = clampWorkerSafeQty(remote.max_qty, Math.max(safeMinQty, 100), safeMinQty);
        await env.DB.prepare(
          `UPDATE products SET cost_usd = ?, price_usd = ?, is_available = ?, min_qty = ?, max_qty = ?,
           qty_values_json = CASE WHEN ? != '' THEN ? ELSE qty_values_json END,
           provider_product_type = CASE WHEN ? != '' THEN ? ELSE provider_product_type END WHERE id = ?`
        )
          .bind(costUsd, sellUsd, isAvail, safeMinQty, safeMaxQty, qvJson, qvJson, pType, pType, prod.id)
          .run();
        updatedCount += 1;
      }
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, updated_count: updatedCount, unavailable_count: unavailableCount, providers_checked: catMap.size, profit_percent: profitPct, errors });
    }

    // ==================== ADMIN: PAYMENT/DEPOSIT METHODS & DEPOSITS REVIEW IN D1 ====================
    const formatWorkerDiagStatus = (status: number) =>
      [400, 401, 404, 410, 502].includes(status) ? status : 400;

    if ((url.pathname === '/api/admin/payment-methods/sam-wallets' || url.pathname === '/api/admin/deposit-methods/sam-wallets') && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as { sam_api_token?: string; method_id?: number };
      let token = String(body.sam_api_token || '').trim();
      const methodId = Number(body.method_id || 0);
      if (!token) {
        const existing =
          methodId > 0
            ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(methodId).first<Record<string, unknown>>()
            : null;
        token = (await resolveWorkerSamCredentials(env, existing)).token;
      }
      if (!token) {
        return jsonResponse(
          {
            error: '401 MISSING_API_KEY: المفتاح مفقود أو غير صالح',
            sam_status: 401,
            sam_code: 'MISSING_API_KEY',
            sam_message: 'المفتاح مفقود أو غير صالح',
          },
          401
        );
      }
      try {
        const wallets = await fetchWorkerSamWallets(token);
        return jsonResponse({ ok: true, wallets });
      } catch (err) {
        const diag = toWorkerSamDiagnosticError(err);
        return jsonResponse(
          {
            error: `${diag.status} ${diag.code}: ${diag.message}`,
            sam_status: diag.status,
            sam_code: diag.code,
            sam_message: diag.message,
            upstream_message: diag.upstream_message,
            endpoint: diag.endpoint,
          },
          formatWorkerDiagStatus(diag.status)
        );
      }
    }

    if ((url.pathname === '/api/admin/payment-methods' || url.pathname === '/api/admin/deposit-methods') && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const res = await env.DB.prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC').all();
      const safeMethods = res.results.map((r) => sanitizeWorkerDepositMethodForAdmin(r as Record<string, unknown>));
      return jsonResponse({ payment_methods: safeMethods, deposit_methods: safeMethods });
    }

    if ((url.pathname === '/api/admin/payment-methods' || url.pathname === '/api/admin/deposit-methods') && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar || '').trim();
      const nameEn = String(body.name_en || nameAr).trim();
      const imageUrl = String(body.image_url || '').trim();
      const descriptionAr = String(body.description_ar ?? body.instructions ?? '').trim().slice(0, 1500);
      const descriptionEn = String(body.description_en || descriptionAr).trim().slice(0, 1500);
      const minAmountUsd = Math.max(0.01, Number(body.min_amount_usd || 1));
      const rawMax = body.max_amount_usd !== undefined ? Number(body.max_amount_usd) : 50000;
      const maxAmountUsd = Math.max(minAmountUsd, Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 50000);
      const groupAddresses = body.group_addresses ? 1 : 0;
      const groupTitle = String(body.group_title || '').trim();
      let addresses = Array.isArray(body.addresses) ? body.addresses : [];
      const discountEnabled = body.discount_enabled ? 1 : 0;
      const discountPercent = Math.max(0, Math.min(50, Number(body.discount_percent || 0)));
      const feePercent = Math.max(0, Math.min(50, Number(body.fee_percent ?? 0) || 0));
      const requiredFields = normalizeWorkerDepositCustomFields(body.required_fields);
      const allowedCurrencies = Array.isArray(body.allowed_currencies) ? body.allowed_currencies : [];
      const allowedVipIds = Array.isArray(body.allowed_vip_ids) ? body.allowed_vip_ids.map(Number) : [];
      const requiresProof = body.requires_proof ? 1 : 0;
      const depositType = String(body.deposit_type || 'manual').trim().toLowerCase() === 'automatic' ? 'automatic' : 'manual';
      const currencyCode = String(body.currency_code || 'USD').trim().toUpperCase().slice(0, 20) || 'USD';
      const samApiToken = String(body.sam_api_token || '').trim().slice(0, 500);
      let samWalletId = String(body.sam_wallet_id || '').trim().slice(0, 150);
      const samProvider = depositType === 'automatic'
        ? resolveWorkerSamProvider(body.sam_provider, { name_ar: nameAr, name_en: nameEn, currency_code: currencyCode, sam_wallet_id: samWalletId })
        : String(body.sam_provider || '').trim().toLowerCase().slice(0, 60);
      if (depositType === 'automatic') {
        const firstAddrVal = String((addresses[0] as { value?: string } | undefined)?.value || '').trim();
        if (!samWalletId && firstAddrVal) samWalletId = firstAddrVal;
        else if (samWalletId && addresses.length === 0) {
          addresses = [{ label: samProvider === 'syriatel' ? 'رقم/كود سيرياتيل كاش' : 'عنوان محفظة شام كاش', value: samWalletId }];
        }
      }
      const samVerifyModeRaw = String(body.sam_verify_mode || 'both').trim().toLowerCase();
      const samVerifyMode = ['invoice', 'transaction', 'both'].includes(samVerifyModeRaw) ? samVerifyModeRaw : 'both';
      const sortOrder = Math.floor(Number(body.sort_order ?? 0) || 0);
      const isActive = body.is_active !== false && body.is_active !== 0 ? 1 : 0;

      if (!nameAr) return jsonResponse({ error: 'اسم وسيلة الإيداع مطلوب' }, 400);
      if (imageUrl && !isSafeWorkerImageOrDataUrl(imageUrl)) return jsonResponse({ error: 'رابط صورة وسيلة الإيداع غير صالح' }, 400);

      const ins = await env.DB.prepare(
        `INSERT INTO payment_methods (
           name_ar, name_en, image_url, description_ar, description_en,
           min_amount_usd, max_amount_usd, group_addresses, group_title, addresses_json,
           discount_enabled, discount_percent, fee_percent, required_fields_json, allowed_currencies_json,
           allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
           sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode,
           sort_order, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          nameAr,
          nameEn,
          imageUrl,
          descriptionAr,
          descriptionEn,
          minAmountUsd,
          maxAmountUsd,
          groupAddresses,
          groupTitle,
          JSON.stringify(addresses),
          discountEnabled,
          discountPercent,
          feePercent,
          JSON.stringify(requiredFields),
          JSON.stringify(allowedCurrencies),
          JSON.stringify(allowedVipIds),
          requiresProof,
          depositType,
          currencyCode,
          samApiToken,
          samWalletId,
          samProvider,
          samVerifyMode,
          sortOrder,
          isActive
        )
        .run();
      const createdId = Number(ins.meta?.last_row_id || 0);
      if (createdId) await syncWorkerPaymentToDepositMethod(env, createdId);
      const created = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(createdId).first<Record<string, unknown>>();
      const safe = sanitizeWorkerDepositMethodForAdmin(created);
      return jsonResponse({ payment_method: safe, deposit_method: safe }, 201);
    }

    const adminMethodSamBalanceMatch = /^\/api\/admin\/(?:payment-methods|deposit-methods)\/(\d+)\/sam-balance$/.exec(url.pathname);
    if (adminMethodSamBalanceMatch && (request.method === 'GET' || request.method === 'POST')) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const id = Number(adminMethodSamBalanceMatch[1]);
      const row =
        id > 0
          ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<Record<string, unknown>>()
          : null;
      if (id > 0 && !row) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
      const body = request.method === 'POST' ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};
      const resolved = await resolveWorkerSamCredentials(env, row);
      const token = String(body.sam_api_token || '').trim() || resolved.token;
      const identifier = String(body.sam_wallet_id || '').trim() || resolved.walletId;
      const provider = body.sam_provider
        ? resolveWorkerSamProvider(body.sam_provider, { sam_wallet_id: identifier })
        : resolveWorkerSamProvider(row?.sam_provider, { ...(row || {}), sam_wallet_id: identifier });
      const preferredCurrency = String(
        body.currency_code ?? row?.currency_code ?? (provider === 'syriatel' ? 'SYP' : 'USD')
      )
        .trim()
        .toUpperCase();
      if (!token) {
        return jsonResponse(
          {
            error: '401 MISSING_API_KEY: المفتاح مفقود أو غير صالح',
            sam_status: 401,
            sam_code: 'MISSING_API_KEY',
            sam_message: 'المفتاح مفقود أو غير صالح',
          },
          401
        );
      }
      if (!identifier) {
        return jsonResponse(
          {
            error: '400 INVALID_IDENTIFIER: تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
            sam_status: 400,
            sam_code: 'INVALID_IDENTIFIER',
            sam_message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
          },
          400
        );
      }
      try {
        const balanceInfo = await fetchWorkerSamWalletBalance({ token, provider, identifier, preferredCurrency });
        return jsonResponse({ ok: true, ...balanceInfo });
      } catch (err) {
        const diag = toWorkerSamDiagnosticError(err);
        return jsonResponse(
          {
            error: `${diag.status} ${diag.code}: ${diag.message}`,
            sam_status: diag.status,
            sam_code: diag.code,
            sam_message: diag.message,
            upstream_message: diag.upstream_message,
            endpoint: diag.endpoint,
          },
          formatWorkerDiagStatus(diag.status)
        );
      }
    }

    const adminMethodSamTestMatch = /^\/api\/admin\/(?:payment-methods|deposit-methods)\/(\d+)\/sam-test$/.exec(url.pathname);
    if (adminMethodSamTestMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const id = Number(adminMethodSamTestMatch[1]);
      const row =
        id > 0
          ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<Record<string, unknown>>()
          : null;
      if (id > 0 && !row) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const resolved = await resolveWorkerSamCredentials(env, row);
      const token = String(body.sam_api_token || '').trim() || resolved.token;
      const identifier = String(body.sam_wallet_id || '').trim() || resolved.walletId;
      const provider = body.sam_provider
        ? resolveWorkerSamProvider(body.sam_provider, { sam_wallet_id: identifier })
        : resolveWorkerSamProvider(row?.sam_provider, { ...(row || {}), sam_wallet_id: identifier });
      const preferredCurrency = String(
        body.currency_code ?? row?.currency_code ?? (provider === 'syriatel' ? 'SYP' : 'USD')
      )
        .trim()
        .toUpperCase();

      if (!token) {
        return jsonResponse(
          {
            ok: false,
            error: '401 MISSING_API_KEY: المفتاح مفقود أو غير صالح',
            sam_status: 401,
            sam_code: 'MISSING_API_KEY',
            sam_message: 'المفتاح مفقود أو غير صالح',
            diagnostic_error: {
              status: 401,
              code: 'MISSING_API_KEY',
              message: 'المفتاح مفقود أو غير صالح',
              upstream_message: '',
              endpoint: `/v1/wallets/${provider}/${encodeURIComponent(identifier || '')}/balance`,
            },
          },
          401
        );
      }
      if (!identifier) {
        return jsonResponse(
          {
            ok: false,
            error: '400 INVALID_IDENTIFIER: تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
            sam_status: 400,
            sam_code: 'INVALID_IDENTIFIER',
            sam_message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
            diagnostic_error: {
              status: 400,
              code: 'INVALID_IDENTIFIER',
              message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
              upstream_message: '',
              endpoint: `/v1/wallets/${provider}//balance`,
            },
          },
          400
        );
      }

      const report = await testWorkerSamWalletConnection({
        token,
        provider,
        identifier,
        preferredCurrency,
        transactionRef: body.transactionRef !== undefined ? String(body.transactionRef) : undefined,
        expectedAmount: body.amount as number | string | undefined,
        feePercent: (row?.fee_percent as number | string | undefined) ?? 0,
      });
      return jsonResponse(report, 200);
    }

    const adminMethodSamTransferMatch = /^\/api\/admin\/(?:payment-methods|deposit-methods)\/(\d+)\/sam-transfer$/.exec(url.pathname);
    if (adminMethodSamTransferMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const id = Number(adminMethodSamTransferMatch[1]);
      const row = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!row) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
      const resolved = await resolveWorkerSamCredentials(env, row);
      const token = resolved.token;
      const provider = resolved.provider;
      const identifier = resolved.walletId;
      if (!token || !identifier) {
        return jsonResponse({ error: 'بيانات Sam API لهذه الوسيلة غير مكتملة' }, 400);
      }
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const recipient = String(body.recipient ?? body.toGsmOrCode ?? body.recipientAddress ?? '').trim();
      const amount = roundWorkerDecimal(parseWorkerDecimal(body.amount ?? 0), 4);
      const currency = String(body.currency ?? row.currency_code ?? (provider === 'syriatel' ? 'SYP' : 'USD')).trim().toUpperCase();
      const currencyId = body.currencyId as number | string | undefined;
      const pinCode = String(body.pinCode ?? body.pin_code ?? '').trim();
      const note = String(body.note ?? '').trim();
      try {
        const result = await transferWorkerSamWallet({ token, provider, identifier, recipient, amount, currency, currencyId, pinCode, note });
        return jsonResponse(result);
      } catch (err) {
        const diag = toWorkerSamDiagnosticError(err);
        return jsonResponse(
          {
            error: `${diag.status} ${diag.code}: ${diag.message}`,
            sam_status: diag.status,
            sam_code: diag.code,
            sam_message: diag.message,
            upstream_message: diag.upstream_message,
            endpoint: diag.endpoint,
          },
          formatWorkerDiagStatus(diag.status)
        );
      }
    }

    const adminMethodToggleMatch = /^\/api\/admin\/(?:payment-methods|deposit-methods)\/(\d+)\/toggle$/.exec(url.pathname);
    if (adminMethodToggleMatch && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const id = Number(adminMethodToggleMatch[1]);
      const existing = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<{ id: number; is_active: number }>();
      if (!existing) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nextActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active ? 0 : 1;
      await env.DB.prepare('UPDATE payment_methods SET is_active = ? WHERE id = ?').bind(nextActive, id).run();
      await syncWorkerPaymentToDepositMethod(env, id);
      const updated = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<Record<string, unknown>>();
      const safe = sanitizeWorkerDepositMethodForAdmin(updated);
      return jsonResponse({ payment_method: safe, deposit_method: safe });
    }

    const adminMethodItemMatch = /^\/api\/admin\/(?:payment-methods|deposit-methods)\/(\d+)$/.exec(url.pathname);
    if (adminMethodItemMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const id = Number(adminMethodItemMatch[1]);
      if (request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM payment_methods WHERE id = ?').bind(id).run();
        await env.DB.prepare('DELETE FROM deposit_methods WHERE id = ?').bind(id).run();
        return jsonResponse({ ok: true });
      }
      const existing = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'وسيلة الإيداع غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar ?? existing.name_ar).trim();
      const nameEn = String(body.name_en ?? existing.name_en).trim();
      const imageUrl = body.image_url !== undefined ? String(body.image_url).trim() : String(existing.image_url || '');
      if (imageUrl && !isSafeWorkerImageOrDataUrl(imageUrl)) return jsonResponse({ error: 'رابط صورة وسيلة الإيداع غير صالح' }, 400);
      const descriptionAr =
        body.description_ar !== undefined
          ? String(body.description_ar).trim().slice(0, 1500)
          : body.instructions !== undefined
            ? String(body.instructions).trim().slice(0, 1500)
            : String(existing.description_ar || '');
      const descriptionEn = body.description_en !== undefined ? String(body.description_en).trim().slice(0, 1500) : String(existing.description_en || descriptionAr);
      const minAmountUsd = Math.max(0.01, Number(body.min_amount_usd ?? existing.min_amount_usd ?? 1));
      const maxAmountUsd = body.max_amount_usd !== undefined ? Math.max(minAmountUsd, Number(body.max_amount_usd) || 50000) : Math.max(minAmountUsd, Number(existing.max_amount_usd ?? 50000));
      const groupAddresses = body.group_addresses !== undefined ? (body.group_addresses ? 1 : 0) : Number(existing.group_addresses);
      const groupTitle = String(body.group_title ?? existing.group_title).trim();
      let addressesList: unknown[] = [];
      if (Array.isArray(body.addresses)) {
        addressesList = body.addresses;
      } else {
        try {
          const parsed = JSON.parse(String(existing.addresses_json || '[]'));
          if (Array.isArray(parsed)) addressesList = parsed;
        } catch {
          addressesList = [];
        }
      }
      const discountEnabled = body.discount_enabled !== undefined ? (body.discount_enabled ? 1 : 0) : Number(existing.discount_enabled);
      const discountPercent = body.discount_percent !== undefined ? Math.max(0, Math.min(50, Number(body.discount_percent))) : Number(existing.discount_percent);
      const feePercent = body.fee_percent !== undefined ? Math.max(0, Math.min(50, Number(body.fee_percent) || 0)) : Math.max(0, Math.min(50, Number(existing.fee_percent ?? 0) || 0));
      const requiredFieldsJson = Array.isArray(body.required_fields) ? JSON.stringify(normalizeWorkerDepositCustomFields(body.required_fields)) : String(existing.required_fields_json);
      const allowedCurrenciesJson = Array.isArray(body.allowed_currencies) ? JSON.stringify(body.allowed_currencies) : String(existing.allowed_currencies_json);
      const allowedVipIdsJson = Array.isArray(body.allowed_vip_ids) ? JSON.stringify(body.allowed_vip_ids.map(Number)) : String(existing.allowed_vip_ids_json);
      const requiresProof = body.requires_proof !== undefined ? (body.requires_proof ? 1 : 0) : Number(existing.requires_proof);
      const depositType =
        body.deposit_type !== undefined
          ? (String(body.deposit_type).trim().toLowerCase() === 'automatic' ? 'automatic' : 'manual')
          : String(existing.deposit_type || 'manual');
      const currencyCode =
        body.currency_code !== undefined
          ? String(body.currency_code).trim().toUpperCase().slice(0, 20) || 'USD'
          : String(existing.currency_code || 'USD');
      const nextTokenRaw = typeof body.sam_api_token === 'string' ? body.sam_api_token.trim().slice(0, 500) : '';
      const samApiToken = nextTokenRaw ? nextTokenRaw : String(existing.sam_api_token || '');
      let samWalletId =
        body.sam_wallet_id !== undefined ? String(body.sam_wallet_id).trim().slice(0, 150) : String(existing.sam_wallet_id || '');
      const rawProv = body.sam_provider !== undefined ? body.sam_provider : existing.sam_provider;
      const samProvider = depositType === 'automatic'
        ? resolveWorkerSamProvider(rawProv, { name_ar: nameAr, name_en: nameEn, currency_code: currencyCode, sam_wallet_id: samWalletId })
        : String(rawProv || '').trim().toLowerCase().slice(0, 60);
      if (depositType === 'automatic') {
        const firstAddrVal = String((addressesList[0] as { value?: string } | undefined)?.value || '').trim();
        if (!samWalletId && firstAddrVal) samWalletId = firstAddrVal;
        else if (samWalletId && addressesList.length === 0) {
          addressesList = [{ label: samProvider === 'syriatel' ? 'رقم/كود سيرياتيل كاش' : 'عنوان محفظة شام كاش', value: samWalletId }];
        }
      }
      const addressesJson = JSON.stringify(addressesList);
      const samVerifyModeRaw =
        body.sam_verify_mode !== undefined ? String(body.sam_verify_mode).trim().toLowerCase() : String(existing.sam_verify_mode || 'both');
      const samVerifyMode = ['invoice', 'transaction', 'both'].includes(samVerifyModeRaw) ? samVerifyModeRaw : 'both';
      const sortOrder = body.sort_order !== undefined ? Math.floor(Number(body.sort_order) || 0) : Number(existing.sort_order || 0);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active);

      await env.DB.prepare(
        `UPDATE payment_methods SET name_ar = ?, name_en = ?, image_url = ?, description_ar = ?, description_en = ?,
         min_amount_usd = ?, max_amount_usd = ?, group_addresses = ?, group_title = ?, addresses_json = ?,
         discount_enabled = ?, discount_percent = ?, fee_percent = ?, required_fields_json = ?, allowed_currencies_json = ?,
         allowed_vip_ids_json = ?, requires_proof = ?, deposit_type = ?, currency_code = ?,
         sam_api_token = ?, sam_wallet_id = ?, sam_provider = ?, sam_verify_mode = ?,
         sort_order = ?, is_active = ? WHERE id = ?`
      )
        .bind(
          nameAr,
          nameEn,
          imageUrl,
          descriptionAr,
          descriptionEn,
          minAmountUsd,
          maxAmountUsd,
          groupAddresses,
          groupTitle,
          addressesJson,
          discountEnabled,
          discountPercent,
          feePercent,
          requiredFieldsJson,
          allowedCurrenciesJson,
          allowedVipIdsJson,
          requiresProof,
          depositType,
          currencyCode,
          samApiToken,
          samWalletId,
          samProvider,
          samVerifyMode,
          sortOrder,
          isActive,
          id
        )
        .run();
      await syncWorkerPaymentToDepositMethod(env, id);
      const updated = await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(id).first<Record<string, unknown>>();
      const safe = sanitizeWorkerDepositMethodForAdmin(updated);
      return jsonResponse({ payment_method: safe, deposit_method: safe });
    }

    if (url.pathname === '/api/admin/recharges' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const res = await env.DB.prepare(
        `SELECT wt.*, u.username, u.full_name, u.email,
                COALESCE(NULLIF(wt.rejection_reason, ''), d.rejection_reason, '') as rejection_reason,
                d.deposit_method_id, d.reviewed_by, d.reviewed_at
         FROM wallet_transactions wt
         JOIN users u ON u.id = wt.user_id
         LEFT JOIN deposits d ON d.id = wt.deposit_id
         WHERE wt.type = 'deposit' AND COALESCE(wt.is_test, 0) = 0
         ORDER BY wt.id DESC LIMIT 200`
      ).all();
      return jsonResponse({ recharges: res.results });
    }

    if (url.pathname === '/api/admin/deposits' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const statusFilter = String(url.searchParams.get('status') || '').trim().toLowerCase();
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const whereParts = ['COALESCE(d.is_test, 0) = 0'];
      const params: string[] = [];
      if (['pending', 'approved', 'rejected'].includes(statusFilter)) {
        whereParts.push('d.status = ?');
        params.push(statusFilter);
      }
      if (q) {
        whereParts.push(
          '(lower(u.username) LIKE ? OR lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR lower(d.reference_code) LIKE ? OR lower(d.payment_method) LIKE ?)'
        );
        params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
      }
      const res = await env.DB.prepare(
        `SELECT d.*, u.username, u.full_name, u.email, dm.image_url as method_image_url
         FROM deposits d
         JOIN users u ON u.id = d.user_id
         LEFT JOIN payment_methods dm ON dm.id = d.deposit_method_id
         WHERE ${whereParts.join(' AND ')}
         ORDER BY d.id DESC LIMIT 200`
      )
        .bind(...params)
        .all();
      return jsonResponse({ deposits: res.results });
    }

    const adminDepositReviewMatch = /^\/api\/admin\/deposits\/(\d+)\/review$/.exec(url.pathname);
    const adminRechargeReviewMatch = /^\/api\/admin\/recharges\/(\d+)$/.exec(url.pathname);
    if ((adminDepositReviewMatch || adminRechargeReviewMatch) && request.method === 'PATCH') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);

      const mode = adminDepositReviewMatch ? 'deposit' : 'recharge';
      const targetId = Number((adminDepositReviewMatch || adminRechargeReviewMatch)![1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const rawAction = String(body.status ?? body.action ?? '').trim().toLowerCase();
      const action =
        rawAction === 'approve' || rawAction === 'approved'
          ? 'approved'
          : rawAction === 'reject' || rawAction === 'rejected'
            ? 'rejected'
            : '';
      const hasNote = body.note !== undefined;
      const adminNote = hasNote ? String(body.note).trim().slice(0, 300) : null;
      const hasRej = body.rejection_reason !== undefined;
      const rejectionReason = hasRej ? String(body.rejection_reason).trim().slice(0, 400) : adminNote || '';
      if (!['approved', 'rejected'].includes(action)) {
        return jsonResponse({ error: 'حالة المراجعة غير صالحة (approved / rejected)' }, 400);
      }

      let tx: { id: number; user_id: number; amount_usd: number; discount_applied_usd?: number; status: string; deposit_id?: number | null; payment_method?: string } | null = null;
      let dep: { id: number; user_id: number; amount_usd: number; discount_applied_usd?: number; status: string; wallet_tx_id?: number | null; payment_method?: string } | null = null;

      if (mode === 'deposit') {
        dep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(targetId).first();
        if (!dep) return jsonResponse({ error: 'طلب الإيداع غير موجود' }, 404);
        tx = dep.wallet_tx_id
          ? await env.DB.prepare("SELECT * FROM wallet_transactions WHERE id = ? AND type = 'deposit'").bind(dep.wallet_tx_id).first()
          : await env.DB.prepare("SELECT * FROM wallet_transactions WHERE deposit_id = ? AND type = 'deposit'").bind(dep.id).first();
      } else {
        tx = await env.DB.prepare("SELECT * FROM wallet_transactions WHERE id = ? AND type = 'deposit'").bind(targetId).first();
        if (!tx) return jsonResponse({ error: 'طلب الشحن غير موجود' }, 404);
        dep = tx.deposit_id
          ? await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(tx.deposit_id).first()
          : await env.DB.prepare('SELECT * FROM deposits WHERE wallet_tx_id = ?').bind(tx.id).first();
      }

      const currentStatus = dep?.status || tx?.status || 'pending';
      if (currentStatus !== 'pending') {
        return jsonResponse({ error: 'تمت مراجعة هذا الطلب مسبقاً ولا يمكن تكرار الإجراء' }, 409);
      }

      const userId = dep?.user_id || tx!.user_id;
      const baseAmount = Number(dep?.amount_usd ?? tx!.amount_usd ?? 0);
      const bonusAmount = Number(dep?.discount_applied_usd ?? tx?.discount_applied_usd ?? 0);
      const totalCreditUsd = Number((baseAmount + Math.max(0, bonusAmount)).toFixed(4));
      const finalRejReason = action === 'rejected' ? rejectionReason : '';

      if (dep) {
        const depUpd = await env.DB.prepare(
          `UPDATE deposits
           SET status = ?, note = COALESCE(?, note),
               rejection_reason = CASE WHEN ? = 'rejected' THEN ? ELSE '' END,
               reviewed_by = ?, reviewed_at = datetime('now')
           WHERE id = ? AND status = 'pending'`
        )
          .bind(action, adminNote, action, finalRejReason, sessionUser.id, dep.id)
          .run();
        if (Number(depUpd.meta?.changes || 0) !== 1) {
          return jsonResponse({ error: 'تمت معالجة طلب الإيداع مسبقاً' }, 409);
        }
      }

      if (tx) {
        const txUpd = await env.DB.prepare(
          `UPDATE wallet_transactions
           SET status = ?, note = COALESCE(?, note),
               rejection_reason = CASE WHEN ? = 'rejected' THEN ? ELSE '' END
           WHERE id = ? AND status = 'pending'`
        )
          .bind(action, adminNote, action, finalRejReason, tx.id)
          .run();
        if (!dep && Number(txUpd.meta?.changes || 0) !== 1) {
          return jsonResponse({ error: 'تمت معالجة طلب الشحن مسبقاً' }, 409);
        }
      }

      if (action === 'approved' && totalCreditUsd > 0) {
        const uRow = await env.DB.prepare('SELECT debit_balance_usd FROM users WHERE id = ?')
          .bind(userId)
          .first<{ debit_balance_usd: number }>();
        const debt = Math.max(0, Number(uRow?.debit_balance_usd || 0));
        const payDebt = Math.min(debt, totalCreditUsd);
        const remainder = Number((totalCreditUsd - payDebt).toFixed(4));
        await env.DB.prepare(
          'UPDATE users SET debit_balance_usd = ROUND(debit_balance_usd - ?, 4), balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?'
        )
          .bind(payDebt, remainder, userId)
          .run();
      }

      const methodName = dep?.payment_method || tx?.payment_method || 'إيداع';
      if (action === 'approved') {
        await env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)')
          .bind(
            userId,
            'تمت الموافقة على طلب الإيداع ✅',
            `تم قبول طلب الإيداع عبر (${methodName}) بمبلغ $${totalCreditUsd.toFixed(2)} وإضافته إلى محفظتك.`
          )
          .run();
      } else {
        const reasonSuffix = finalRejReason ? ` — السبب: ${finalRejReason}` : '';
        await env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)')
          .bind(userId, 'تم رفض طلب الإيداع ❌', `تم رفض طلب الإيداع عبر (${methodName}) بمبلغ $${baseAmount.toFixed(2)}${reasonSuffix}`)
          .run();
      }

      const updatedTx = tx ? await env.DB.prepare('SELECT * FROM wallet_transactions WHERE id = ?').bind(tx.id).first() : null;
      const updatedDep = dep ? await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(dep.id).first() : null;
      return jsonResponse({ transaction: updatedTx, deposit: updatedDep });
    }

    if (url.pathname === '/api/admin/products' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const rows = await env.DB.prepare(
        `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
         FROM products p LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.is_active = 1 ORDER BY p.sort_order ASC, p.id DESC`
      ).all();
      return jsonResponse({ products: rows.results });
    }

    if (url.pathname === '/api/admin/products' && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);

      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const categoryId = Number(body.category_id || 0);
      const nameAr = String(body.name_ar ?? body.name ?? '').trim();
      const nameEn = String(body.name_en || nameAr).trim();
      const descriptionAr = String(body.description_ar ?? body.description ?? '').trim();
      const descriptionEn = String(body.description_en || descriptionAr).trim();
      const priceUsd = Number(body.price_usd || 0);
      const costUsd = Math.max(0, Number(body.cost_usd ?? body.cost_price ?? 0));
      const rawType = String(body.product_type ?? body.fulfillment_type ?? 'manual');
      const productType = ['manual', 'stock', 'api', 'digital'].includes(rawType) ? rawType : 'manual';
      const rawProviderId = Number(body.provider_id || 0);
      const provRow = rawProviderId
        ? await env.DB.prepare('SELECT id, name FROM providers WHERE id = ?')
            .bind(rawProviderId)
            .first<{ id: number; name: string }>()
        : null;
      const providerId = provRow ? provRow.id : null;
      const providerProductCode = String(body.provider_product_code ?? body.provider_product_id ?? '')
        .trim()
        .slice(0, 120);
      const providerName =
        String(body.provider_name || '').trim() ||
        provRow?.name ||
        (productType === 'stock'
          ? 'مخزون محلي'
          : productType === 'api'
            ? 'مزود خارجي API'
            : productType === 'digital'
              ? 'منتج رقمي'
              : 'تنفيذ يدوي');
      const imageUrl = String(body.image_url || '').trim();
      const minQty = clampWorkerSafeQty(body.min_qty, 1, 1);
      const maxQty = clampWorkerSafeQty(body.max_qty, Math.max(minQty, 100), minQty);

      if (!categoryId || !nameAr || !Number.isFinite(priceUsd) || priceUsd <= 0) {
        return jsonResponse({ error: 'يرجى التحقق من التصنيف والاسم والسعر' }, 400);
      }
      if (imageUrl && !isSafeWorkerImageOrDataUrl(imageUrl)) {
        return jsonResponse({ error: 'رابط صورة المنتج غير صالح' }, 400);
      }

      let requiredFieldsJson = '[]';
      if (Array.isArray(body.required_fields)) {
        requiredFieldsJson = JSON.stringify(body.required_fields);
      } else if (productType !== 'stock') {
        const fieldLabel = String(body.required_field_label || 'معرف الحساب / اللاعب').trim();
        requiredFieldsJson = JSON.stringify([
          {
            key: 'player_id',
            label_ar: fieldLabel,
            label_en: fieldLabel,
            placeholder_ar: fieldLabel,
            placeholder_en: fieldLabel,
            required: true,
            type: 'text',
          },
        ]);
      }

      const isAvailable = body.is_available === false || body.is_available === 0 ? 0 : 1;
      const ins = await env.DB.prepare(
        `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, image_url, min_qty, max_qty, required_fields_json, is_visible, is_available, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
      )
        .bind(
          categoryId,
          nameAr,
          nameEn,
          descriptionAr,
          descriptionEn,
          priceUsd,
          costUsd,
          productType,
          providerName,
          providerId,
          providerProductCode,
          imageUrl,
          minQty,
          maxQty,
          requiredFieldsJson,
          isAvailable
        )
        .run();

      invalidateClientApiProductsCache();
      const created = await env.DB.prepare('SELECT * FROM products WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ product: created }, 201);
    }

    if (url.pathname === '/api/admin/products/bulk' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        product_ids?: unknown[];
        price_percent?: number;
        is_visible?: unknown;
      };
      const ids = Array.isArray(body.product_ids) ? body.product_ids.map(Number).filter((n) => n > 0) : [];
      const pricePercent = Number(body.price_percent || 0);
      const isVisible = body.is_visible;

      if (ids.length === 0) {
        return jsonResponse({ error: 'يرجى تحديد منتج واحد على الأقل للتعديل الجماعي' }, 400);
      }

      for (const pid of ids) {
        if (Number.isFinite(pricePercent) && pricePercent !== 0) {
          const factor = 1 + pricePercent / 100;
          if (factor > 0) {
            await env.DB.prepare('UPDATE products SET price_usd = MAX(0.0001, ROUND(price_usd * ?, 6)) WHERE id = ?')
              .bind(factor, pid)
              .run();
          }
        }
        if (isVisible !== undefined && isVisible !== null) {
          await env.DB.prepare('UPDATE products SET is_visible = ? WHERE id = ?')
            .bind(isVisible ? 1 : 0, pid)
            .run();
        }
      }
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, count: ids.length });
    }

    const adminProdIdMatch = /^\/api\/admin\/products\/(\d+)$/.exec(url.pathname);
    if (adminProdIdMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const prodId = Number(adminProdIdMatch[1]);
      if (!prodId) return jsonResponse({ error: 'Invalid product id' }, 400);

      if (request.method === 'DELETE') {
        await env.DB.prepare('UPDATE products SET is_active = 0 WHERE id = ?').bind(prodId).run();
        invalidateClientApiProductsCache();
        return jsonResponse({ ok: true });
      }

      const existing = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(prodId).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'المنتج غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const categoryId = body.category_id !== undefined ? Number(body.category_id) : Number(existing.category_id);
      const nameAr =
        body.name_ar !== undefined
          ? String(body.name_ar).trim()
          : body.name !== undefined
            ? String(body.name).trim()
            : String(existing.name_ar);
      const nameEn = body.name_en !== undefined ? String(body.name_en).trim() : String(existing.name_en);
      const descriptionAr =
        body.description_ar !== undefined
          ? String(body.description_ar).trim()
          : body.description !== undefined
            ? String(body.description).trim()
            : String(existing.description_ar || '');
      const descriptionEn = body.description_en !== undefined ? String(body.description_en).trim() : String(existing.description_en || descriptionAr);
      const priceUsd = body.price_usd !== undefined && Number(body.price_usd) > 0 ? Number(body.price_usd) : Number(existing.price_usd);
      const rawCost = body.cost_usd !== undefined ? body.cost_usd : body.cost_price;
      const costUsd = rawCost !== undefined && Number(rawCost) >= 0 ? Number(rawCost) : Number(existing.cost_usd || 0);
      const rawType =
        body.product_type !== undefined
          ? String(body.product_type)
          : body.fulfillment_type !== undefined
            ? String(body.fulfillment_type)
            : String(existing.product_type || 'manual');
      const productType = ['manual', 'stock', 'api', 'digital'].includes(rawType) ? rawType : String(existing.product_type || 'manual');
      let providerId = existing.provider_id ? Number(existing.provider_id) : null;
      let provNameFromRow = '';
      if (body.provider_id !== undefined) {
        const pid = Number(body.provider_id || 0);
        if (pid > 0) {
          const prov = await env.DB.prepare('SELECT id, name FROM providers WHERE id = ?')
            .bind(pid)
            .first<{ id: number; name: string }>();
          providerId = prov ? prov.id : null;
          provNameFromRow = prov?.name || '';
        } else {
          providerId = null;
        }
      }
      const providerProductCode =
        body.provider_product_code !== undefined
          ? String(body.provider_product_code).trim().slice(0, 120)
          : body.provider_product_id !== undefined
            ? String(body.provider_product_id).trim().slice(0, 120)
            : String(existing.provider_product_code || '');
      const providerName =
        body.provider_name !== undefined
          ? String(body.provider_name).trim() || provNameFromRow
          : provNameFromRow || String(existing.provider_name || '');
      const imageUrl = body.image_url !== undefined ? String(body.image_url).trim() : String(existing.image_url || '');
      if (imageUrl && !isSafeWorkerImageOrDataUrl(imageUrl)) {
        return jsonResponse({ error: 'رابط صورة المنتج غير صالح' }, 400);
      }
      const minQty = clampWorkerSafeQty(body.min_qty !== undefined ? body.min_qty : existing.min_qty, 1, 1);
      const maxQty = clampWorkerSafeQty(body.max_qty !== undefined ? body.max_qty : existing.max_qty, Math.max(minQty, 100), minQty);
      const isVisible = body.is_visible !== undefined ? (body.is_visible ? 1 : 0) : Number(existing.is_visible ?? 1);
      const isAvailable = body.is_available !== undefined ? (body.is_available ? 1 : 0) : Number(existing.is_available ?? 1);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active ?? 1);
      const requiredFieldsJson = Array.isArray(body.required_fields)
        ? JSON.stringify(body.required_fields)
        : String(existing.required_fields_json || '[]');

      await env.DB.prepare(
        `UPDATE products SET category_id = ?, name_ar = ?, name_en = ?, description_ar = ?, description_en = ?, price_usd = ?, cost_usd = ?,
         product_type = ?, provider_name = ?, provider_id = ?, provider_product_code = ?, image_url = ?, min_qty = ?, max_qty = ?,
         required_fields_json = ?, is_visible = ?, is_available = ?, is_active = ? WHERE id = ?`
      )
        .bind(categoryId, nameAr, nameEn, descriptionAr, descriptionEn, priceUsd, costUsd, productType, providerName, providerId, providerProductCode, imageUrl, minQty, maxQty, requiredFieldsJson, isVisible, isAvailable, isActive, prodId)
        .run();

      invalidateClientApiProductsCache();
      const updated = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(prodId).first();
      return jsonResponse({ product: updated });
    }

    if (url.pathname === '/api/admin/users/extended' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const sort = String(url.searchParams.get('sort') || 'newest');
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();

      let orderSql = 'u.id DESC';
      if (sort === 'balance') orderSql = 'u.balance_usd DESC';
      else if (sort === 'spent') orderSql = 'total_spent_usd DESC';
      else if (sort === 'name') orderSql = 'u.full_name ASC';

      const params: string[] = [];
      let whereSql = '1=1';
      if (q) {
        whereSql =
          '(CAST(u.id AS TEXT) = ? OR lower(u.username) LIKE ? OR lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR lower(u.phone) LIKE ? OR lower(u.country) LIKE ?)';
        params.push(q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
      }

      const res = await env.DB.prepare(
        `SELECT u.id, u.username, u.email, u.phone, u.country, u.dial_code, u.full_name, u.role, u.balance_usd, u.debit_balance_usd,
                u.debit_enabled, u.debit_limit_usd, u.vip_tier_id, COALESCE(u.discount_percent, 0) as discount_percent,
                u.referral_code, u.preferred_currency,
                u.api_enabled, u.api_token, u.is_active, u.created_at,
                vt.name_ar as vip_name_ar,
                COALESCE((SELECT SUM(o.total_price_usd) FROM orders o WHERE o.user_id = u.id AND o.status != 'rejected'), 0) as total_spent_usd,
                COALESCE((SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id), 0) as orders_count
         FROM users u LEFT JOIN vip_tiers vt ON vt.id = u.vip_tier_id
         WHERE ${whereSql}
         ORDER BY ${orderSql} LIMIT 250`
      )
        .bind(...params)
        .all();
      return jsonResponse({ users: res.results });
    }

    if (
      url.pathname.match(/^\/api\/admin\/users\/\d+(\/extended)?$/) &&
      request.method === 'PATCH'
    ) {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const parts = url.pathname.split('/');
      const userId = Number(parts[4] || 0);
      const existing = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<WorkerUserRow>();
      if (!existing) return jsonResponse({ error: 'المستخدم غير موجود' }, 404);

      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const fullName = body.full_name !== undefined ? String(body.full_name).trim() : existing.full_name;
      const email = body.email !== undefined ? String(body.email).trim().toLowerCase() : existing.email;
      const country = body.country !== undefined ? String(body.country).trim().slice(0, 80) : (existing.country || '');
      const phone = body.phone !== undefined ? String(body.phone).trim().replace(/[\s()-]/g, '') : (existing.phone || '');
      const apiEnabled = body.api_enabled !== undefined ? (body.api_enabled ? 1 : 0) : existing.api_enabled;
      let apiToken = existing.api_token;
      if (body.regenerate_token || (apiEnabled && !apiToken)) {
        apiToken = `ex_live_${randomHex(24)}`;
      }
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;

      let vipTierId: number | null = existing.vip_tier_id;
      if (body.vip_tier_id !== undefined) {
        if (body.vip_tier_id === null || body.vip_tier_id === '' || Number(body.vip_tier_id) === 0) {
          vipTierId = null;
        } else {
          const candidateTierId = Number(body.vip_tier_id);
          if (!Number.isInteger(candidateTierId) || candidateTierId <= 0) {
            return jsonResponse({ error: 'معرّف فئة VIP غير صالح' }, 400);
          }
          const tierExists = await env.DB.prepare('SELECT id FROM vip_tiers WHERE id = ?')
            .bind(candidateTierId)
            .first();
          if (!tierExists) {
            return jsonResponse({ error: 'فئة VIP المختارة غير موجودة' }, 400);
          }
          vipTierId = candidateTierId;
        }
      }

      let discountPercent = normalizeWorkerUserDiscount(existing.discount_percent);
      if (body.discount_percent !== undefined) {
        const discCheck = validateWorkerUserDiscount(body.discount_percent);
        if (!discCheck.ok) {
          return jsonResponse({ error: discCheck.error }, 400);
        }
        discountPercent = discCheck.value;
      }

      const debitEnabled = body.debit_enabled !== undefined ? (body.debit_enabled ? 1 : 0) : existing.debit_enabled;
      const debitLimitUsd = body.debit_limit_usd !== undefined ? Math.max(0, Number(body.debit_limit_usd)) : existing.debit_limit_usd;
      const resetDebit = Boolean(body.reset_debit);

      await env.DB.prepare(
        `UPDATE users
         SET full_name = ?, email = ?, country = ?, phone = ?, vip_tier_id = ?, discount_percent = ?, debit_enabled = ?, debit_limit_usd = ?,
             debit_balance_usd = CASE WHEN ? = 1 THEN 0 ELSE debit_balance_usd END,
             is_active = ?, api_enabled = ?, api_token = ?
         WHERE id = ?`
      )
        .bind(fullName, email, country, phone, vipTierId, discountPercent, debitEnabled, debitLimitUsd, resetDebit ? 1 : 0, isActive, apiEnabled, apiToken, userId)
        .run();

      const adjustBalance = body.adjust_balance_usd !== undefined ? Number(body.adjust_balance_usd) : 0;
      if (Number.isFinite(adjustBalance) && adjustBalance !== 0) {
        if (adjustBalance > 0) {
          await creditWorkerUserWalletWithDebtSettlement(env, userId, adjustBalance);
        } else {
          await env.DB.prepare('UPDATE users SET balance_usd = MAX(0, ROUND(balance_usd + ?, 4)) WHERE id = ?')
            .bind(adjustBalance, userId)
            .run();
        }
        await env.DB.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
           VALUES (?, 'admin_adjust', ?, 'admin', ?, 'approved', 'تعديل رصيد من الإدارة')`
        )
          .bind(userId, adjustBalance, `ADM-${Date.now()}`)
          .run();
      }
      invalidateClientApiProductsCache();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<WorkerUserRow>();
      return jsonResponse({ user: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/admin/overview' && request.method === 'GET') {
      const [
        totalUsersRow,
        totalOrdersRow,
        pendingOrdersRow,
        activeProductsRow,
        pendingRechargesRow,
        pendingDisputesRow,
        usersTotalsRow,
        monthOrdersRow,
        financeAllRow,
        todayProfitRow,
        monthProfitRow,
        yearProfitRow,
        maintRow,
      ] = await Promise.all([
        env.DB.prepare('SELECT COUNT(*) as c FROM users').first<{ c: number }>(),
        env.DB.prepare('SELECT COUNT(*) as c FROM orders').first<{ c: number }>(),
        env.DB.prepare("SELECT COUNT(*) as c FROM orders WHERE status IN ('pending', 'processing')").first<{ c: number }>(),
        env.DB.prepare('SELECT COUNT(*) as c FROM products WHERE is_active = 1 AND is_visible = 1').first<{ c: number }>(),
        env.DB.prepare("SELECT COUNT(*) as c FROM wallet_transactions WHERE type = 'deposit' AND status = 'pending' AND COALESCE(is_test, 0) = 0").first<{ c: number }>(),
        env.DB.prepare("SELECT COUNT(*) as c FROM disputes WHERE status = 'pending'").first<{ c: number }>(),
        env.DB.prepare(
          'SELECT COALESCE(SUM(balance_usd), 0) as total_balance, COALESCE(SUM(debit_balance_usd), 0) as total_debit FROM users'
        ).first<{ total_balance: number; total_debit: number }>(),
        env.DB.prepare("SELECT COUNT(*) as c FROM orders WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')").first<{ c: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd), 0) as revenue,
                  COALESCE(SUM(CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as cost
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected'`
        ).first<{ revenue: number; cost: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected' AND date(o.created_at) = date('now')`
        ).first<{ profit: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected' AND strftime('%Y-%m', o.created_at) = strftime('%Y-%m', 'now')`
        ).first<{ profit: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected' AND strftime('%Y', o.created_at) = strftime('%Y', 'now')`
        ).first<{ profit: number }>(),
        env.DB.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").first<{ value: string }>(),
      ]);

      const totalRevenue = Number(Number(financeAllRow?.revenue || 0).toFixed(2));
      const totalCost = Number(Number(financeAllRow?.cost || 0).toFixed(2));
      const netProfit = Number((totalRevenue - totalCost).toFixed(2));
      const totalDebit = Number(Number(usersTotalsRow?.total_debit || 0).toFixed(2));

      return jsonResponse({
        stats: {
          total_users: Number(totalUsersRow?.c || 0),
          total_orders: Number(totalOrdersRow?.c || 0),
          pending_orders: Number(pendingOrdersRow?.c || 0),
          active_products: Number(activeProductsRow?.c || 0),
          pending_recharges: Number(pendingRechargesRow?.c || 0),
          pending_disputes: Number(pendingDisputesRow?.c || 0),
          total_users_balance_usd: Number(Number(usersTotalsRow?.total_balance || 0).toFixed(2)),
          total_debit_balance_usd: totalDebit,
          total_debit_used_usd: totalDebit,
          month_orders_count: Number(monthOrdersRow?.c || 0),
          total_revenue_usd: totalRevenue,
          total_cost_usd: totalCost,
          net_profit_usd: netProfit,
          today_profit_usd: Number(Number(todayProfitRow?.profit || 0).toFixed(2)),
          month_profit_usd: Number(Number(monthProfitRow?.profit || 0).toFixed(2)),
          year_profit_usd: Number(Number(yearProfitRow?.profit || 0).toFixed(2)),
          maintenance_mode: maintRow?.value === '1',
        },
      });
    }

    const adminOrderPatchMatch = /^\/api\/admin\/orders\/(\d+)$/.exec(url.pathname);
    if (adminOrderPatchMatch && request.method === 'PATCH') {
      const orderId = Number(adminOrderPatchMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const newStatus = String(body.status || '');
      const adminNote = String(body.admin_note || '').trim().slice(0, 8000);
      const redeemedCode = String(body.redeemed_code || '').trim().slice(0, 4000);
      const bonusText = String(body.bonus_text || '').trim().slice(0, 500);
      const apiOrderId = String(body.api_order_id || '').trim().slice(0, 120);

      if (!['pending', 'processing', 'completed', 'rejected'].includes(newStatus)) {
        return jsonResponse({ error: 'حالة الطلب غير صالحة' }, 400);
      }

      const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
        .bind(orderId)
        .first<{
          id: number;
          user_id: number;
          order_code: string;
          total_price_usd: number;
          status: string;
          created_at: string;
          response_time_sec: number;
        }>();
      if (!order) return jsonResponse({ error: 'الطلب غير موجود' }, 404);

      const settingsMap = await getWorkerSettingsMap(env);
      const msgSettings =
        (settingsMap.order_messages_json as typeof DEFAULT_ORDER_MESSAGES) || DEFAULT_ORDER_MESSAGES;

      const isFinalStatus = newStatus === 'completed' || newStatus === 'rejected';
      const isFinalizingOpenOrder =
        (order.status === 'pending' || order.status === 'processing') && isFinalStatus;
      let responseTimeSec = Number(body.response_time_sec ?? order.response_time_sec ?? 0);
      if (
        isFinalStatus &&
        body.response_time_sec === undefined &&
        (isFinalizingOpenOrder || !Number.isFinite(responseTimeSec) || responseTimeSec <= 0)
      ) {
        const createdMs = Date.parse(`${String(order.created_at || '').replace(' ', 'T')}Z`);
        responseTimeSec = Number.isFinite(createdMs)
          ? Math.max(1, Math.round((Date.now() - createdMs) / 1000))
          : 3;
      }

      const finalNote =
        adminNote ||
        (newStatus === 'completed'
          ? msgSettings.default_accept_reply
          : newStatus === 'rejected'
            ? msgSettings.default_reject_reply
            : '');

      const shouldRefund = order.status !== 'rejected' && newStatus === 'rejected';
      const ordUpd = await env.DB.prepare(
        `UPDATE orders
         SET status = ?, admin_note = ?, redeemed_code = ?, bonus_text = ?, api_order_id = ?, response_time_sec = ?,
             completed_at = CASE WHEN ? IN ('completed', 'rejected') THEN COALESCE(completed_at, datetime('now')) ELSE NULL END
         WHERE id = ? AND status = ?`
      )
        .bind(
          newStatus,
          finalNote,
          redeemedCode,
          bonusText,
          apiOrderId,
          Math.max(0, Math.floor(responseTimeSec || 0)),
          newStatus,
          orderId,
          order.status
        )
        .run();

      if (shouldRefund && Number(ordUpd.meta?.changes || 0) === 1) {
        await creditWorkerUserWalletWithDebtSettlement(env, order.user_id, Number(order.total_price_usd || 0));
        await env.DB.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
           VALUES (?, 'refund', ?, 'system', ?, 'approved', ?)`
        )
          .bind(
            order.user_id,
            Number(order.total_price_usd || 0),
            order.order_code,
            adminNote || msgSettings.default_reject_reply || 'استرجاع مبلغ طلب مرفوض'
          )
          .run();
      }

      if (Number(ordUpd.meta?.changes || 0) === 1 && (newStatus === 'completed' || newStatus === 'rejected')) {
        void notifyWorkerCustomerOrderTelegram(env, orderId).catch(() => null);
      }

      const updated = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
      return jsonResponse({ order: updated });
    }

    const adminOrderResendMatch = /^\/api\/admin\/orders\/(\d+)\/resend$/.exec(url.pathname);
    if (adminOrderResendMatch && request.method === 'POST') {
      const orderId = Number(adminOrderResendMatch[1]);
      const existing = await env.DB.prepare('SELECT id FROM orders WHERE id = ?').bind(orderId).first<{ id: number }>();
      if (!existing) return jsonResponse({ error: 'الطلب غير موجود' }, 404);
      await env.DB.prepare(
        `UPDATE orders
         SET status = 'processing',
             provider_resend_count = provider_resend_count + 1,
             last_resent_at = datetime('now'),
             admin_note = CASE WHEN admin_note = '' THEN 'تمت إعادة إرسال الطلب للمزود' ELSE admin_note END
         WHERE id = ?`
      )
        .bind(orderId)
        .run();
      await dispatchWorkerOrderToExternalProvider(env, orderId);
      const updated = await env.DB.prepare(
        'SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?'
      )
        .bind(orderId)
        .first();
      return jsonResponse({ order: updated });
    }

    if (url.pathname === '/api/admin/disputes' && request.method === 'GET') {
      const res = await env.DB.prepare(
        `SELECT d.*, u.username, u.email, o.product_name_ar, o.product_name_en, o.total_price_usd, o.status as order_status
         FROM disputes d
         JOIN users u ON u.id = d.user_id
         JOIN orders o ON o.id = d.order_id
         ORDER BY d.id DESC LIMIT 200`
      ).all();
      return jsonResponse({ disputes: res.results });
    }

    const adminDisputePatchMatch = /^\/api\/admin\/disputes\/(\d+)$/.exec(url.pathname);
    if (adminDisputePatchMatch && request.method === 'PATCH') {
      const disputeId = Number(adminDisputePatchMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const newStatus = String(body.status || '');
      const adminReply = String(body.admin_reply || '').trim().slice(0, 600);
      const refundOrder = Boolean(body.refund_order);

      if (!['pending', 'accepted', 'rejected'].includes(newStatus)) {
        return jsonResponse({ error: 'حالة الاعتراض غير صالحة' }, 400);
      }

      const disp = await env.DB.prepare('SELECT * FROM disputes WHERE id = ?')
        .bind(disputeId)
        .first<{ id: number; order_id: number; order_code: string; user_id: number; status: string }>();
      if (!disp) return jsonResponse({ error: 'طلب الاعتراض غير موجود' }, 404);

      if (newStatus === 'accepted' && refundOrder) {
        const ord = await env.DB.prepare('SELECT id, total_price_usd, status, created_at, response_time_sec FROM orders WHERE id = ?')
          .bind(disp.order_id)
          .first<{ id: number; total_price_usd: number; status: string; created_at?: string; response_time_sec?: number }>();
        if (ord && ord.status !== 'rejected') {
          const createdMs = Date.parse(`${String(ord.created_at || '').replace(' ', 'T')}Z`);
          const elapsedSec = Number.isFinite(createdMs)
            ? Math.max(1, Math.round((Date.now() - createdMs) / 1000))
            : Math.max(1, Number(ord.response_time_sec || 1));
          const ordUpd = await env.DB.prepare(
            `UPDATE orders
             SET status = ?,
                 admin_note = ?,
                 response_time_sec = CASE WHEN response_time_sec <= 0 THEN ? ELSE response_time_sec END,
                 completed_at = COALESCE(completed_at, datetime('now'))
             WHERE id = ? AND status != 'rejected'`
          )
            .bind('rejected', adminReply || 'تم قبول الاعتراض واسترجاع الرصيد', elapsedSec, ord.id)
            .run();
          if (Number(ordUpd.meta?.changes || 0) === 1) {
            await creditWorkerUserWalletWithDebtSettlement(env, disp.user_id, Number(ord.total_price_usd || 0));
            await env.DB.prepare(
              `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
               VALUES (?, 'refund', ?, 'dispute', ?, 'approved', ?)`
            )
              .bind(disp.user_id, Number(ord.total_price_usd || 0), disp.order_code, adminReply || 'استرجاع مبلغ اعتراض مقبول')
              .run();
          }
        }
      }

      await env.DB.prepare(
        `UPDATE disputes
         SET status = ?, admin_reply = ?, resolved_at = CASE WHEN ? != 'pending' THEN datetime('now') ELSE NULL END
         WHERE id = ?`
      )
        .bind(newStatus, adminReply, newStatus, disputeId)
        .run();

      const updated = await env.DB.prepare('SELECT * FROM disputes WHERE id = ?').bind(disputeId).first();
      return jsonResponse({ dispute: updated });
    }

    if (url.pathname === '/api/admin/store-cards' && request.method === 'GET') {
      const res = await env.DB.prepare(
        `SELECT sc.*, u.username as used_by_username
         FROM store_cards sc
         LEFT JOIN users u ON u.id = sc.used_by_user_id
         ORDER BY sc.id DESC LIMIT 200`
      ).all();
      return jsonResponse({ store_cards: res.results });
    }

    if (url.pathname === '/api/admin/store-cards' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const amountUsd = Number(body.amount_usd || 0);
      const count = Math.max(1, Math.min(50, Math.floor(Number(body.count || 1))));
      const customCode = String(body.card_code || '').trim().toUpperCase();
      const note = String(body.note || '').trim().slice(0, 200);

      if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
        return jsonResponse({ error: 'قيمة البطاقة يجب أن تكون أكبر من 0' }, 400);
      }

      const createdCodes: string[] = [];
      try {
        for (let i = 0; i < count; i += 1) {
          const code =
            count === 1 && customCode
              ? customCode
              : `EX-${randomHex(3).toUpperCase()}-${randomHex(2).toUpperCase()}`;
          await env.DB.prepare(
            'INSERT INTO store_cards (card_code, amount_usd, note, is_used, is_active) VALUES (?, ?, ?, 0, 1)'
          )
            .bind(code, Number(amountUsd.toFixed(2)), note)
            .run();
          createdCodes.push(code);
        }
        return jsonResponse({ codes: createdCodes, count: createdCodes.length }, 201);
      } catch {
        return jsonResponse({ error: 'تعذر إنشاء البطاقة (قد يكون الكود مسجلاً مسبقاً)' }, 409);
      }
    }

    const adminStoreCardDelMatch = /^\/api\/admin\/store-cards\/(\d+)$/.exec(url.pathname);
    if (adminStoreCardDelMatch && request.method === 'DELETE') {
      await env.DB.prepare('DELETE FROM store_cards WHERE id = ?')
        .bind(Number(adminStoreCardDelMatch[1]))
        .run();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/admin/profits' && request.method === 'GET') {
      const from = String(url.searchParams.get('from') || '').trim();
      const to = String(url.searchParams.get('to') || '').trim();
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();

      const conditions = ["o.status != 'rejected'"];
      const params: Array<string | number> = [];
      if (from) {
        conditions.push('date(o.created_at) >= ?');
        params.push(from);
      }
      if (to) {
        conditions.push('date(o.created_at) <= ?');
        params.push(to);
      }
      if (q) {
        conditions.push('(lower(o.product_name_ar) LIKE ? OR lower(o.product_name_en) LIKE ? OR lower(o.order_code) LIKE ?)');
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }

      const [rowsRes, todayRow, monthRow, yearRow] = await Promise.all([
        env.DB.prepare(
          `SELECT o.id, o.order_code, o.product_name_ar, o.product_name_en, o.quantity,
                  o.total_price_usd,
                  CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END as total_cost_usd,
                  o.status, o.created_at, u.username
           FROM orders o
           LEFT JOIN products p ON p.id = o.product_id
           LEFT JOIN users u ON u.id = o.user_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY o.id DESC LIMIT 300`
        )
          .bind(...params)
          .all<{
            id: number;
            order_code: string;
            product_name_ar: string;
            product_name_en: string;
            quantity: number;
            total_price_usd: number;
            total_cost_usd: number;
            status: string;
            created_at: string;
            username: string;
          }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected' AND date(o.created_at) = date('now')`
        ).first<{ profit: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected' AND strftime('%Y-%m', o.created_at) = strftime('%Y-%m', 'now')`
        ).first<{ profit: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.status != 'rejected' AND strftime('%Y', o.created_at) = strftime('%Y', 'now')`
        ).first<{ profit: number }>(),
      ]);

      let totalSales = 0;
      let totalCost = 0;
      const enriched = rowsRes.results.map((r) => {
        const sale = Number(r.total_price_usd || 0);
        const cost = Number(r.total_cost_usd || 0);
        const profit = Number((sale - cost).toFixed(2));
        totalSales += sale;
        totalCost += cost;
        return {
          ...r,
          total_cost_usd: Number(cost.toFixed(2)),
          net_profit_usd: profit,
        };
      });

      return jsonResponse({
        summary: {
          total_orders: enriched.length,
          total_sales_usd: Number(totalSales.toFixed(2)),
          total_cost_usd: Number(totalCost.toFixed(2)),
          total_net_profit_usd: Number((totalSales - totalCost).toFixed(2)),
          today_profit_usd: Number(Number(todayRow?.profit || 0).toFixed(2)),
          month_profit_usd: Number(Number(monthRow?.profit || 0).toFixed(2)),
          year_profit_usd: Number(Number(yearRow?.profit || 0).toFixed(2)),
        },
        rows: enriched,
      });
    }

    if (url.pathname === '/api/admin/stock' && request.method === 'GET') {
      const rows = await env.DB.prepare(
        `SELECT p.id as product_id, p.name_ar, p.name_en, p.price_usd, p.product_type,
           (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as remaining_count,
           (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 1) as used_count
         FROM products p
         WHERE p.is_active = 1 AND (p.product_type = 'stock' OR EXISTS (SELECT 1 FROM stock_codes sc2 WHERE sc2.product_id = p.id))
         ORDER BY p.id DESC`
      ).all();
      return jsonResponse({ stock: rows.results });
    }

    const adminStockProdMatch = /^\/api\/admin\/stock\/(\d+)$/.exec(url.pathname);
    if (adminStockProdMatch && request.method === 'GET') {
      const codes = await env.DB.prepare(
        'SELECT * FROM stock_codes WHERE product_id = ? ORDER BY is_used ASC, id DESC LIMIT 200'
      )
        .bind(Number(adminStockProdMatch[1]))
        .all();
      return jsonResponse({ codes: codes.results });
    }

    if (url.pathname === '/api/admin/stock' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      let productId = Number(body.product_id || 0);
      const newProductName = String(body.new_product_name || '').trim();
      const newProductPrice = Number(body.new_product_price || 0);
      const newCategoryId = Number(body.category_id || 0);
      const codesText = String(body.codes_text || '');
      const lines = codesText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      if (lines.length === 0) {
        return jsonResponse({ error: 'يرجى إدخال كود واحد على الأقل (كل كود في سطر)' }, 400);
      }

      if (!productId && newProductName && newCategoryId && newProductPrice > 0) {
        const insProd = await env.DB.prepare(
          `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, required_fields_json, is_visible, is_active)
           VALUES (?, ?, ?, 'تسليم كود فوري من المخزون', 'Instant digital stock code delivery', ?, ?, 'stock', 'مخزون محلي', '[]', 1, 1)`
        )
          .bind(
            newCategoryId,
            newProductName,
            newProductName,
            newProductPrice,
            Number((newProductPrice * 0.85).toFixed(2))
          )
          .run();
        productId = Number(insProd.meta?.last_row_id || 0);
      } else if (productId > 0) {
        await env.DB.prepare("UPDATE products SET product_type = 'stock', provider_name = 'مخزون محلي' WHERE id = ?")
          .bind(productId)
          .run();
      }

      if (!productId) {
        return jsonResponse({ error: 'يرجى اختيار منتج أو إدخال بيانات منتج جديد' }, 400);
      }

      const stmts = lines.map((code) =>
        env.DB.prepare('INSERT INTO stock_codes (product_id, code_value, is_used) VALUES (?, ?, 0)').bind(
          productId,
          code.slice(0, 300)
        )
      );
      await env.DB.batch(stmts);
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, added: lines.length, product_id: productId }, 201);
    }

    const adminStockCodeDelMatch = /^\/api\/admin\/stock\/code\/(\d+)$/.exec(url.pathname);
    if (adminStockCodeDelMatch && request.method === 'DELETE') {
      await env.DB.prepare('DELETE FROM stock_codes WHERE id = ? AND is_used = 0')
        .bind(Number(adminStockCodeDelMatch[1]))
        .run();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/admin/vip-tiers' && request.method === 'GET') {
      const tiers = await env.DB.prepare('SELECT * FROM vip_tiers ORDER BY required_spend_usd ASC, id ASC').all();
      return jsonResponse({ vip_tiers: tiers.results });
    }

    if (url.pathname === '/api/admin/vip-tiers' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar || '').trim();
      const nameEn = String(body.name_en || nameAr).trim();
      const requiredSpend = Math.max(0, Number(body.required_spend_usd || 0));
      const profitPercent = Number(body.profit_percent || 0);
      const badgeUrl = String(body.badge_url || '').trim();
      const isHidden = body.is_hidden ? 1 : 0;

      if (!nameAr) return jsonResponse({ error: 'اسم العضوية مطلوب' }, 400);
      if (badgeUrl && !isSafeUrl(badgeUrl, false)) return jsonResponse({ error: 'رابط صورة الشارة غير صالح' }, 400);

      const ins = await env.DB.prepare(
        `INSERT INTO vip_tiers (name_ar, name_en, required_spend_usd, profit_percent, badge_url, is_hidden, is_default)
         VALUES (?, ?, ?, ?, ?, ?, 0)`
      )
        .bind(nameAr, nameEn, requiredSpend, profitPercent, badgeUrl, isHidden)
        .run();
      const created = await env.DB.prepare('SELECT * FROM vip_tiers WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ vip_tier: created }, 201);
    }

    const adminVipTierMatch = /^\/api\/admin\/vip-tiers\/(\d+)$/.exec(url.pathname);
    if (adminVipTierMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const id = Number(adminVipTierMatch[1]);
      if (request.method === 'DELETE') {
        const tier = await env.DB.prepare('SELECT is_default FROM vip_tiers WHERE id = ?')
          .bind(id)
          .first<{ is_default: number }>();
        if (tier?.is_default) {
          return jsonResponse({ error: 'لا يمكن حذف العضوية الأساسية للمستخدمين الجدد' }, 400);
        }
        await env.DB.batch([
          env.DB.prepare('UPDATE users SET vip_tier_id = NULL WHERE vip_tier_id = ?').bind(id),
          env.DB.prepare('DELETE FROM product_vip_rates WHERE vip_tier_id = ?').bind(id),
          env.DB.prepare('DELETE FROM vip_tiers WHERE id = ?').bind(id),
        ]);
        invalidateClientApiProductsCache();
        return jsonResponse({ ok: true });
      }

      const existing = await env.DB.prepare('SELECT * FROM vip_tiers WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'العضوية غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar ?? existing.name_ar).trim();
      const nameEn = String(body.name_en ?? existing.name_en).trim();
      const requiredSpend = Math.max(0, Number(body.required_spend_usd ?? existing.required_spend_usd));
      const profitPercent = Number(body.profit_percent ?? existing.profit_percent);
      const badgeUrl = String(body.badge_url ?? existing.badge_url ?? '').trim();
      const isHidden = body.is_hidden !== undefined ? (body.is_hidden ? 1 : 0) : Number(existing.is_hidden);

      if (badgeUrl && !isSafeUrl(badgeUrl, false)) {
        return jsonResponse({ error: 'رابط صورة الشارة غير صالح' }, 400);
      }

      if (body.is_default === true) {
        await env.DB.prepare('UPDATE vip_tiers SET is_default = 0').run();
        await env.DB.prepare('UPDATE vip_tiers SET is_default = 1 WHERE id = ?').bind(id).run();
      }

      await env.DB.prepare(
        `UPDATE vip_tiers SET name_ar = ?, name_en = ?, required_spend_usd = ?, profit_percent = ?, badge_url = ?, is_hidden = ? WHERE id = ?`
      )
        .bind(nameAr, nameEn, requiredSpend, profitPercent, badgeUrl, isHidden, id)
        .run();
      invalidateClientApiProductsCache();
      const updated = await env.DB.prepare('SELECT * FROM vip_tiers WHERE id = ?').bind(id).first();
      return jsonResponse({ vip_tier: updated });
    }

    if (url.pathname === '/api/admin/vip-products' && request.method === 'GET') {
      const rates = await env.DB.prepare(
        `SELECT pvr.*, p.name_ar as product_name_ar, p.category_id, p.cost_usd, p.price_usd, vt.name_ar as vip_name_ar
         FROM product_vip_rates pvr
         JOIN products p ON p.id = pvr.product_id
         JOIN vip_tiers vt ON vt.id = pvr.vip_tier_id
         ORDER BY pvr.id DESC`
      ).all();
      return jsonResponse({ vip_rates: rates.results });
    }

    if (url.pathname === '/api/admin/vip-products' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const productId = Number(body.product_id || 0);
      const vipTierId = Number(body.vip_tier_id || 0);
      const profitPercent = Number(body.profit_percent ?? 0);
      if (!productId || !vipTierId || !Number.isFinite(profitPercent)) {
        return jsonResponse({ error: 'بيانات المنتج أو العضوية غير صالحة' }, 400);
      }
      const [prodExists, tierExists] = await Promise.all([
        env.DB.prepare('SELECT id FROM products WHERE id = ? AND is_active = 1').bind(productId).first(),
        env.DB.prepare('SELECT id FROM vip_tiers WHERE id = ?').bind(vipTierId).first(),
      ]);
      if (!prodExists || !tierExists) {
        return jsonResponse({ error: 'المنتج أو فئة VIP المحددة غير موجودة' }, 404);
      }
      await env.DB.prepare(
        `INSERT INTO product_vip_rates (product_id, vip_tier_id, profit_percent)
         VALUES (?, ?, ?)
         ON CONFLICT(product_id, vip_tier_id) DO UPDATE SET profit_percent = excluded.profit_percent`
      )
        .bind(productId, vipTierId, profitPercent)
        .run();
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/admin/vip-products/category' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const categoryId = Number(body.category_id || 0);
      const vipTierId = Number(body.vip_tier_id || 0);
      const profitPercent = Number(body.profit_percent ?? 0);
      if (!categoryId || !vipTierId || !Number.isFinite(profitPercent)) {
        return jsonResponse({ error: 'بيانات القسم أو العضوية غير صالحة' }, 400);
      }
      const tierExists = await env.DB.prepare('SELECT id FROM vip_tiers WHERE id = ?').bind(vipTierId).first();
      if (!tierExists) {
        return jsonResponse({ error: 'فئة VIP المحددة غير موجودة' }, 404);
      }
      const descIds = await getWorkerDescendantCategoryIds(env, categoryId);
      const targetIds = descIds.length > 0 ? descIds : [categoryId];
      const placeholders = targetIds.map(() => '?').join(', ');
      const prods = await env.DB.prepare(
        `SELECT p.id FROM products p
         WHERE p.is_active = 1 AND p.category_id IN (${placeholders})`
      )
        .bind(...targetIds)
        .all<{ id: number }>();

      if (prods.results.length > 0) {
        const stmts = prods.results.map((p) =>
          env.DB.prepare(
            `INSERT INTO product_vip_rates (product_id, vip_tier_id, profit_percent)
             VALUES (?, ?, ?)
             ON CONFLICT(product_id, vip_tier_id) DO UPDATE SET profit_percent = excluded.profit_percent`
          ).bind(p.id, vipTierId, profitPercent)
        );
        await env.DB.batch(stmts);
      }
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, updated_count: prods.results.length });
    }

    if (url.pathname === '/api/admin/currencies' && request.method === 'GET') {
      const res = await env.DB.prepare('SELECT * FROM currencies ORDER BY sort_order ASC, id ASC').all();
      return jsonResponse({ currencies: res.results });
    }

    if (url.pathname === '/api/admin/currencies' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const code = String(body.code || '').trim().slice(0, 20);
      const nameAr = String(body.name_ar || code).trim();
      const nameEn = String(body.name_en || nameAr).trim();
      const ratePerUsd = Number(body.rate_per_usd || 0);
      const symbol = String(body.symbol || code).trim().slice(0, 12);
      const decimals = Math.max(0, Math.min(4, Math.floor(Number(body.decimals ?? 2))));
      const isHidden = body.is_hidden ? 1 : 0;

      if (!code || !Number.isFinite(ratePerUsd) || ratePerUsd <= 0) {
        return jsonResponse({ error: 'يرجى إدخال رمز عملة وسعر صرف صحيح مقابل USD' }, 400);
      }

      await env.DB.prepare(
        `INSERT INTO currencies (code, name_ar, name_en, rate_per_usd, symbol, decimals, is_hidden, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, 50)
         ON CONFLICT(code) DO UPDATE SET
           name_ar = excluded.name_ar,
           name_en = excluded.name_en,
           rate_per_usd = excluded.rate_per_usd,
           symbol = excluded.symbol,
           decimals = excluded.decimals,
           is_hidden = excluded.is_hidden`
      )
        .bind(code, nameAr, nameEn, ratePerUsd, symbol, decimals, isHidden)
        .run();

      await syncWorkerExchangeRatesSetting(env);
      invalidateClientApiProductsCache();
      const currency = await env.DB.prepare('SELECT * FROM currencies WHERE code = ?').bind(code).first();
      return jsonResponse({ currency }, 201);
    }

    const adminCurrencyMatch = /^\/api\/admin\/currencies\/(\d+)$/.exec(url.pathname);
    if (adminCurrencyMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const id = Number(adminCurrencyMatch[1]);
      if (request.method === 'DELETE') {
        const existing = await env.DB.prepare('SELECT code FROM currencies WHERE id = ?')
          .bind(id)
          .first<{ code: string }>();
        if (existing?.code === 'USD') {
          return jsonResponse({ error: 'لا يمكن حذف العملة الأساسية USD' }, 400);
        }
        await env.DB.prepare('DELETE FROM currencies WHERE id = ?').bind(id).run();
        await syncWorkerExchangeRatesSetting(env);
        invalidateClientApiProductsCache();
        return jsonResponse({ ok: true });
      }

      const existing = await env.DB.prepare('SELECT * FROM currencies WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'العملة غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const ratePerUsd =
        body.rate_per_usd !== undefined && Number(body.rate_per_usd) > 0
          ? Number(body.rate_per_usd)
          : Number(existing.rate_per_usd);
      const isHidden = body.is_hidden !== undefined ? (body.is_hidden ? 1 : 0) : Number(existing.is_hidden);
      const symbol = body.symbol !== undefined ? String(body.symbol).trim() : String(existing.symbol);
      const nameAr = body.name_ar !== undefined ? String(body.name_ar).trim() : String(existing.name_ar);
      const nameEn = body.name_en !== undefined ? String(body.name_en).trim() : String(existing.name_en || nameAr);
      const decimals =
        body.decimals !== undefined
          ? Math.max(0, Math.min(4, Math.floor(Number(body.decimals))))
          : Number(existing.decimals ?? 2);

      await env.DB.prepare('UPDATE currencies SET name_ar = ?, name_en = ?, rate_per_usd = ?, symbol = ?, decimals = ?, is_hidden = ? WHERE id = ?')
        .bind(nameAr, nameEn, ratePerUsd, symbol, decimals, isHidden, id)
        .run();
      await syncWorkerExchangeRatesSetting(env);
      invalidateClientApiProductsCache();
      const updated = await env.DB.prepare('SELECT * FROM currencies WHERE id = ?').bind(id).first();
      return jsonResponse({ currency: updated });
    }

    if (url.pathname === '/api/admin/users' && request.method === 'GET') {
      const res = await env.DB.prepare(
        'SELECT id, username, email, phone, country, dial_code, full_name, role, balance_usd, debit_balance_usd, vip_tier_id, COALESCE(discount_percent, 0) as discount_percent, preferred_currency, api_enabled, api_token, is_active, created_at FROM users ORDER BY id ASC'
      ).all();
      return jsonResponse({ users: res.results });
    }

    if (url.pathname === '/api/admin/debit-users' && request.method === 'GET') {
      const res = await env.DB.prepare(
        `SELECT id, username, full_name, email, balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd
         FROM users
         WHERE debit_enabled = 1 OR debit_limit_usd > 0 OR debit_balance_usd > 0
         ORDER BY debit_balance_usd DESC, id DESC`
      ).all();
      return jsonResponse({ debit_users: res.results });
    }

    if (url.pathname === '/api/admin/top-spenders' && request.method === 'GET') {
      const sortBy = String(url.searchParams.get('sort') || 'spent');
      const period = String(url.searchParams.get('period') || 'all');
      const vipId = Number(url.searchParams.get('vip_tier_id') || 0);
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();

      let dateCond = '';
      if (period === 'today') dateCond = "AND date(o.created_at) = date('now')";
      else if (period === 'month') dateCond = "AND strftime('%Y-%m', o.created_at) = strftime('%Y-%m', 'now')";
      else if (period === 'year') dateCond = "AND strftime('%Y', o.created_at) = strftime('%Y', 'now')";

      const whereParts = ['1=1'];
      const params: Array<string | number> = [];
      if (vipId > 0) {
        whereParts.push('u.vip_tier_id = ?');
        params.push(vipId);
      }
      if (q) {
        whereParts.push('(lower(u.username) LIKE ? OR lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR CAST(u.id AS TEXT) = ?)');
        params.push(`%${q}%`, `%${q}%`, `%${q}%`, q);
      }
      const orderClause = sortBy === 'orders' ? 'orders_count DESC, total_spent_usd DESC' : 'total_spent_usd DESC, orders_count DESC';
      const rows = await env.DB.prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.balance_usd, u.vip_tier_id, vt.name_ar as vip_name_ar,
                COALESCE((SELECT SUM(o.total_price_usd) FROM orders o WHERE o.user_id = u.id AND o.status != 'rejected' ${dateCond}), 0) as total_spent_usd,
                COALESCE((SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.status != 'rejected' ${dateCond}), 0) as orders_count
         FROM users u
         LEFT JOIN vip_tiers vt ON vt.id = u.vip_tier_id
         WHERE ${whereParts.join(' AND ')}
         ORDER BY ${orderClause} LIMIT 100`
      )
        .bind(...params)
        .all();
      return jsonResponse({ spenders: rows.results });
    }

    if (url.pathname === '/api/admin/agents' && request.method === 'GET') {
      const res = await env.DB.prepare('SELECT * FROM agents ORDER BY id DESC').all();
      return jsonResponse({ agents: res.results });
    }

    if (url.pathname === '/api/admin/agents' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = String(body.name || '').trim();
      const address = String(body.address || '').trim();
      const callSign = String(body.call_sign || '').trim();
      const phone = String(body.phone || '').trim();
      if (!name) return jsonResponse({ error: 'اسم الوكيل مطلوب' }, 400);
      const ins = await env.DB.prepare(
        'INSERT INTO agents (name, address, call_sign, phone, is_active) VALUES (?, ?, ?, ?, 1)'
      )
        .bind(name, address, callSign, phone)
        .run();
      const agent = await env.DB.prepare('SELECT * FROM agents WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ agent }, 201);
    }

    const adminAgentDelMatch = /^\/api\/admin\/agents\/(\d+)$/.exec(url.pathname);
    if (adminAgentDelMatch && request.method === 'DELETE') {
      await env.DB.prepare('DELETE FROM agents WHERE id = ?').bind(Number(adminAgentDelMatch[1])).run();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/admin/referrals' && request.method === 'GET') {
      const [refsRes, commRow] = await Promise.all([
        env.DB.prepare(
          `SELECT r.*, u1.username as referrer_username, u2.username as referred_username
           FROM referrals r
           JOIN users u1 ON u1.id = r.referrer_user_id
           JOIN users u2 ON u2.id = r.referred_user_id
           ORDER BY r.id DESC LIMIT 200`
        ).all(),
        env.DB.prepare("SELECT value FROM settings WHERE key = 'referral_commission_percent'").first<{ value: string }>(),
      ]);
      return jsonResponse({
        commission_percent: Number(commRow?.value || 2),
        referrals: refsRes.results,
      });
    }

    if (url.pathname === '/api/admin/referrals/settings' && request.method === 'PATCH') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const pct = Math.max(0, Math.min(25, Number(body.commission_percent ?? 2)));
      await env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
        .bind('referral_commission_percent', String(pct))
        .run();
      return jsonResponse({ commission_percent: pct });
    }

    if (url.pathname === '/api/admin/notifications' && request.method === 'GET') {
      const res = await env.DB.prepare(
        `SELECT n.*, u.username as target_username
         FROM notifications n
         LEFT JOIN users u ON u.id = n.user_id
         WHERE COALESCE(n.is_test, 0) = 0
         ORDER BY n.id DESC LIMIT 100`
      ).all();
      return jsonResponse({ notifications: res.results });
    }

    if (url.pathname === '/api/admin/notifications' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const userId = body.user_id ? Number(body.user_id) : null;
      const title = String(body.title || '').trim().slice(0, 150);
      const message = String(body.message || '').trim().slice(0, 800);
      if (!title || !message) return jsonResponse({ error: 'يرجى إدخال عنوان ونص الإشعار' }, 400);
      const ins = await env.DB.prepare(
        'INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)'
      )
        .bind(userId, title, message)
        .run();
      const created = await env.DB.prepare('SELECT * FROM notifications WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ notification: created }, 201);
    }

    // ==================== SMART TELEGRAM ALERTS (ADMIN MANAGEMENT) ====================
    if (url.pathname === '/api/admin/smart-alerts' && request.method === 'GET') {
      const [cfg, summary, logs] = await Promise.all([
        getWorkerSmartAlertsConfig(env),
        getWorkerSmartAlertsSummaryStats(env),
        listWorkerSmartAlertLogs(env, 80),
      ]);
      return jsonResponse({
        config: toWorkerPublicAdminSmartAlertsDto(cfg),
        summary,
        logs,
      });
    }

    if (url.pathname === '/api/admin/smart-alerts' && (request.method === 'PUT' || request.method === 'PATCH')) {
      try {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const saved = await saveWorkerSmartAlertsConfig(env, body);
        const summary = await getWorkerSmartAlertsSummaryStats(env);
        return jsonResponse({
          ok: true,
          config: saved.dto,
          bot_verified: saved.bot_verified,
          bot_verify_error: saved.bot_verify_error || undefined,
          summary,
        });
      } catch (err) {
        return jsonResponse({ error: (err as Error)?.message || 'تعذر حفظ إعدادات التنبيهات الذكية' }, 400);
      }
    }

    if (url.pathname === '/api/admin/smart-alerts/test' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const overrideChat = typeof body.admin_chat_id === 'string' ? body.admin_chat_id.trim() : undefined;
      const result = await sendWorkerSmartAlertTest(env, overrideChat);
      if (!result.ok) {
        const logs = await listWorkerSmartAlertLogs(env, 40);
        return jsonResponse({ error: result.error || 'فشل إرسال رسالة الاختبار', logs }, 400);
      }
      const [summary, logs] = await Promise.all([
        getWorkerSmartAlertsSummaryStats(env),
        listWorkerSmartAlertLogs(env, 80),
      ]);
      return jsonResponse({
        ok: true,
        delivered_to: result.delivered_to,
        summary,
        logs,
      });
    }

    if (url.pathname === '/api/admin/smart-alerts/scan' && request.method === 'POST') {
      try {
        const scan = await runWorkerSmartAlertsPeriodicCheck(env, { force: true });
        const [summary, logs] = await Promise.all([
          getWorkerSmartAlertsSummaryStats(env),
          listWorkerSmartAlertLogs(env, 80),
        ]);
        return jsonResponse({
          ok: true,
          scan,
          summary,
          logs,
        });
      } catch (err) {
        return jsonResponse({ error: (err as Error)?.message || 'تعذر تنفيذ الفحص الفوري' }, 500);
      }
    }

    if (url.pathname === '/api/admin/smart-alerts/logs' && request.method === 'DELETE') {
      await env.DB.prepare('DELETE FROM smart_alert_logs').run();
      const summary = await getWorkerSmartAlertsSummaryStats(env);
      return jsonResponse({ ok: true, summary, logs: [] });
    }

    // ==================== AUTO-DEPOSIT SANDBOX & TEST SUITE (ADMIN) ====================
    if (url.pathname === '/api/admin/auto-deposit-sandbox' && request.method === 'GET') {
      const bundle = await buildWorkerAdminSandboxBundle(env);
      return jsonResponse(bundle);
    }

    if (url.pathname === '/api/admin/auto-deposit-sandbox/config' && request.method === 'PATCH') {
      try {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const enabled = Boolean(body.enabled);
        const config = await saveWorkerAutoDepositSandboxConfig(env, enabled);
        const stats = await getWorkerAutoDepositSandboxStats(env);
        return jsonResponse({ ok: true, config, stats });
      } catch (err) {
        return jsonResponse({ error: (err as Error)?.message || 'تعذر تحديث وضع المحاكاة' }, 403);
      }
    }

    async function executeWorkerSandboxSamTest(body: Record<string, unknown>) {
      const requestedMethodId = body.method_id !== undefined ? Number(body.method_id) : 0;
      const requestedPreset = typeof body.provider_preset === 'string' ? body.provider_preset.trim().toLowerCase() : '';
      let row: Record<string, unknown> | null =
        requestedMethodId > 0
          ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(requestedMethodId).first<Record<string, unknown>>()
          : null;
      if (!row && requestedPreset) {
        const allAuto = await env.DB.prepare(
          "SELECT * FROM payment_methods WHERE deposit_type = 'automatic' ORDER BY is_active DESC, sort_order ASC, id ASC"
        ).all<Record<string, unknown>>();
        row =
          allAuto.results.find(
            (m) => resolveWorkerSamProvider(m.sam_provider, m) === resolveWorkerSamProvider(requestedPreset, m)
          ) || null;
      }

      const resolved = await resolveWorkerSamCredentials(env, row);
      const token = String(body.sam_api_token || '').trim() || resolved.token;
      const identifier = String(body.sam_wallet_id || '').trim() || resolved.walletId;
      const provider = body.sam_provider
        ? resolveWorkerSamProvider(body.sam_provider, { ...(row || {}), sam_wallet_id: identifier })
        : requestedPreset && !row
          ? resolveWorkerSamProvider(requestedPreset, { sam_wallet_id: identifier })
          : resolveWorkerSamProvider(row?.sam_provider, { ...(row || {}), sam_wallet_id: identifier });
      const preferredCurrency = String(
        body.currency_code ?? row?.currency_code ?? (provider === 'syriatel' ? 'SYP' : 'USD')
      )
        .trim()
        .toUpperCase();

      if (!token) {
        return {
          status: 401,
          payload: {
            ok: false,
            mode: 'live_sam',
            provider,
            identifier,
            method_id: Number(row?.id || 0) || null,
            method_name: String(row?.name_ar || row?.name_en || provider),
            error: '401 MISSING_API_KEY: المفتاح مفقود أو غير صالح — أدخل Sam API Token أو احفظه في إعدادات وسيلة الإيداع',
            sam_status: 401,
            sam_code: 'MISSING_API_KEY',
            sam_message: 'المفتاح مفقود أو غير صالح',
            diagnostic_error: {
              status: 401,
              code: 'MISSING_API_KEY',
              message: 'المفتاح مفقود أو غير صالح — أدخل Sam API Token أو احفظه في إعدادات وسيلة الإيداع',
              upstream_message: '',
              endpoint: `/v1/wallets/${provider}/${encodeURIComponent(identifier || '')}/balance`,
            },
          },
        };
      }
      if (!identifier) {
        return {
          status: 400,
          payload: {
            ok: false,
            mode: 'live_sam',
            provider,
            identifier: '',
            method_id: Number(row?.id || 0) || null,
            method_name: String(row?.name_ar || row?.name_en || provider),
            error: '400 INVALID_IDENTIFIER: يرجى اختيار المحفظة أو إدخال معرف المحفظة للاختبار',
            sam_status: 400,
            sam_code: 'INVALID_IDENTIFIER',
            sam_message: 'يرجى اختيار المحفظة أو إدخال معرف المحفظة للاختبار',
            diagnostic_error: {
              status: 400,
              code: 'INVALID_IDENTIFIER',
              message: 'يرجى اختيار المحفظة أو إدخال معرف المحفظة للاختبار',
              upstream_message: '',
              endpoint: `/v1/wallets/${provider}//balance`,
            },
          },
        };
      }

      const report = await testWorkerSamWalletConnection({
        token,
        provider,
        identifier,
        preferredCurrency,
        transactionRef: body.transactionRef !== undefined ? String(body.transactionRef) : undefined,
        expectedAmount: body.amount as number | string | undefined,
        feePercent: (body.fee_percent as number | string | undefined) ?? (row?.fee_percent as number | string | undefined) ?? 0,
      });
      return {
        status: 200,
        payload: {
          mode: 'live_sam',
          method_id: Number(row?.id || 0) || null,
          method_name: String(row?.name_ar || row?.name_en || provider),
          ...report,
        },
      };
    }

    if (url.pathname === '/api/admin/auto-deposit-sandbox/sam-test' && request.method === 'POST') {
      try {
        const sessionUser = await resolveSessionUser(request, env);
        if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const out = await executeWorkerSandboxSamTest(body);
        return jsonResponse(out.payload, out.status);
      } catch (err) {
        return jsonResponse(
          { ok: false, error: (err as Error)?.message || 'تعذر تنفيذ اختبار Sam API للمحفظة المختارة' },
          400
        );
      }
    }

    if (url.pathname === '/api/admin/auto-deposit-sandbox/run-suite' && request.method === 'POST') {
      try {
        const sessionUser = await resolveSessionUser(request, env);
        if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const targetUserId = Number(body.target_user_id || sessionUser.id);
        const methodId = body.method_id !== undefined ? Number(body.method_id) : undefined;
        const providerPreset = typeof body.provider_preset === 'string' ? body.provider_preset : undefined;

        const report = await runWorkerAutoDepositTestSuite(env, {
          triggeredByUserId: sessionUser.id,
          targetUserId,
          methodId,
          providerPreset,
        });

        let samLiveCheck: Record<string, unknown> | null = null;
        const shouldRunLiveSam =
          body.include_live_sam === true ||
          Boolean(String(body.sam_api_token || '').trim()) ||
          Boolean(String(body.sam_wallet_id || '').trim());
        if (shouldRunLiveSam) {
          const liveOut = await executeWorkerSandboxSamTest(body);
          samLiveCheck = liveOut.payload as Record<string, unknown>;
        }

        const bundle = await buildWorkerAdminSandboxBundle(env);
        return jsonResponse({
          ok: true,
          run_id: report.run_id,
          report,
          ...(samLiveCheck ? { sam_live_check: samLiveCheck } : {}),
          ...bundle,
        });
      } catch (err) {
        return jsonResponse(
          { error: (err as Error)?.message || 'تعذر تشغيل حزمة اختبارات الإيداع التلقائي' },
          400
        );
      }
    }

    if (url.pathname === '/api/admin/auto-deposit-sandbox/simulate' && request.method === 'POST') {
      try {
        const sessionUser = await resolveSessionUser(request, env);
        if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
        const sandboxCfg = await getWorkerAutoDepositSandboxConfig(env);
        if (!sandboxCfg.enabled) {
          return jsonResponse(
            {
              error:
                'يرجى تفعيل وضع المحاكاة والاختبار الآمن (DRY-RUN / Sandbox) أولاً قبل تنفيذ المحاكاة الفردية',
            },
            400
          );
        }

        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const targetUserId = Number(body.target_user_id || sessionUser.id);
        const methodId = body.method_id !== undefined ? Number(body.method_id) : undefined;
        const providerPreset = typeof body.provider_preset === 'string' ? body.provider_preset : undefined;
        const referenceCode = String(body.reference_code || '').trim();
        const localAmount = body.local_amount !== undefined ? parseWorkerDecimal(body.local_amount) : undefined;
        const usdAmount = body.amount_usd !== undefined ? parseWorkerDecimal(body.amount_usd) : undefined;
        const sender = typeof body.sender === 'string' ? body.sender.trim() : undefined;
        const customFields =
          body.custom_fields && typeof body.custom_fields === 'object'
            ? (body.custom_fields as Record<string, unknown>)
            : undefined;
        const rawOutcome = String(body.outcome_mode || 'match').trim().toLowerCase();
        const outcomeMode = (
          ['match', 'missing_ref', 'amount_mismatch', 'currency_mismatch', 'outgoing_dir', 'duplicate_only'].includes(
            rawOutcome
          )
            ? rawOutcome
            : 'match'
        ) as 'match' | 'missing_ref' | 'amount_mismatch' | 'currency_mismatch' | 'outgoing_dir' | 'duplicate_only';

        const result = await simulateWorkerSingleAutoDeposit(env, {
          userId: targetUserId,
          methodId,
          providerPreset,
          referenceCode,
          localAmount,
          usdAmount,
          sender,
          customFields,
          outcomeMode,
        });
        const bundle = await buildWorkerAdminSandboxBundle(env);
        return jsonResponse(
          {
            ...result,
            ...bundle,
          },
          result.ok ? 201 : result.status
        );
      } catch (err) {
        return jsonResponse({ error: (err as Error)?.message || 'تعذر تنفيذ محاكاة الإيداع' }, 400);
      }
    }

    if (url.pathname === '/api/admin/auto-deposit-sandbox/cleanup' && request.method === 'DELETE') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const clearRuns =
        String(url.searchParams.get('clear_reports') || body.clear_reports || '') === '1' ||
        body.clear_reports === true;
      const cleanup = await cleanupWorkerAutoDepositSandboxData(env, { clearRuns });
      const bundle = await buildWorkerAdminSandboxBundle(env);
      return jsonResponse({
        ok: true,
        cleanup,
        ...bundle,
      });
    }

    if (url.pathname === '/api/admin/api-clients' && request.method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const params: string[] = [];
      let whereSql = 'u.api_enabled = 1';
      if (q) {
        whereSql += ' AND (lower(u.username) LIKE ? OR lower(u.full_name) LIKE ? OR lower(u.email) LIKE ?)';
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      const clients = await env.DB.prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.balance_usd, u.api_enabled, u.api_token,
                COALESCE((SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.order_source = 'api'), 0) as api_orders_count,
                COALESCE((SELECT SUM(o.total_price_usd) FROM orders o WHERE o.user_id = u.id AND o.order_source = 'api' AND o.status != 'rejected'), 0) as api_orders_total_usd
         FROM users u
         WHERE ${whereSql}
         ORDER BY api_orders_total_usd DESC, u.id ASC`
      )
        .bind(...params)
        .all<{ id: number; username: string; api_orders_count: number; api_orders_total_usd: number }>();

      const totalApiOrders = clients.results.reduce((s, c) => s + Number(c.api_orders_count || 0), 0);
      const totalApiSpend = clients.results.reduce((s, c) => s + Number(c.api_orders_total_usd || 0), 0);
      return jsonResponse({
        summary: {
          clients_count: clients.results.length,
          total_orders: totalApiOrders,
          total_amount_usd: Number(totalApiSpend.toFixed(2)),
        },
        clients: clients.results,
      });
    }

    if (url.pathname === '/api/admin/providers/link-product' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const productId = Number(body.product_id || 0);
      const providerId = body.provider_id ? Number(body.provider_id) : null;
      const providerCode = String(body.provider_product_code || '').trim();
      if (!productId) return jsonResponse({ error: 'يرجى تحديد المنتج' }, 400);
      let providerName = 'تنفيذ يدوي';
      if (providerId) {
        const prov = await env.DB.prepare('SELECT name FROM providers WHERE id = ?')
          .bind(providerId)
          .first<{ name: string }>();
        if (prov) providerName = prov.name;
      }
      await env.DB.prepare(
        `UPDATE products SET provider_id = ?, provider_product_code = ?, product_type = CASE WHEN ? IS NOT NULL THEN 'api' ELSE product_type END, provider_name = ? WHERE id = ?`
      )
        .bind(providerId, providerCode, providerId, providerName, productId)
        .run();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/admin/sliders' && request.method === 'GET') {
      const res = await env.DB.prepare('SELECT * FROM sliders ORDER BY sort_order ASC, id ASC').all();
      return jsonResponse({ sliders: res.results });
    }

    if (url.pathname === '/api/admin/sliders' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const titleAr = String(body.title_ar || '').trim() || 'JOZEF CARD';
      const titleEn = String(body.title_en || titleAr).trim() || titleAr;
      const subtitleAr = String(body.subtitle_ar || '').trim();
      const subtitleEn = String(body.subtitle_en || subtitleAr).trim();
      const imageUrl = String(body.image_url || '').trim();
      const rawLink = String(body.link_url || '').trim();
      const linkUrl = rawLink || '#categories';
      const sortOrder = Number(body.sort_order || 0);

      if (!isSafeWorkerImageOrDataUrl(imageUrl) || !isSafeUrl(linkUrl, true)) {
        return jsonResponse({ error: 'بيانات الشريحة الإعلانية غير صالحة' }, 400);
      }

      const ins = await env.DB.prepare(
        `INSERT INTO sliders (title_ar, title_en, subtitle_ar, subtitle_en, image_url, link_url, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      )
        .bind(titleAr, titleEn, subtitleAr, subtitleEn, imageUrl, linkUrl, sortOrder)
        .run();
      const created = await env.DB.prepare('SELECT * FROM sliders WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ slider: created }, 201);
    }

    const adminSliderMatch = /^\/api\/admin\/sliders\/(\d+)$/.exec(url.pathname);
    if (adminSliderMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const id = Number(adminSliderMatch[1]);
      if (request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM sliders WHERE id = ?').bind(id).run();
        return jsonResponse({ ok: true });
      }
      const existing = await env.DB.prepare('SELECT * FROM sliders WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'الشريحة غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const titleAr = String(body.title_ar ?? existing.title_ar ?? '').trim() || 'JOZEF CARD';
      const titleEn = String(body.title_en ?? existing.title_en ?? titleAr).trim() || titleAr;
      const subtitleAr = String(body.subtitle_ar ?? existing.subtitle_ar ?? '').trim();
      const subtitleEn = String(body.subtitle_en ?? existing.subtitle_en ?? '').trim();
      const imageUrl = String(body.image_url ?? existing.image_url ?? '').trim();
      const rawLink = String(body.link_url ?? existing.link_url ?? '').trim();
      const linkUrl = rawLink || '#categories';
      const sortOrder = body.sort_order !== undefined ? Number(body.sort_order) : Number(existing.sort_order || 0);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active ?? 1);

      if (!isSafeWorkerImageOrDataUrl(imageUrl) || !isSafeUrl(linkUrl, true)) {
        return jsonResponse({ error: 'رابط الصورة أو الوجهة غير صالح' }, 400);
      }

      await env.DB.prepare(
        `UPDATE sliders SET title_ar = ?, title_en = ?, subtitle_ar = ?, subtitle_en = ?, image_url = ?, link_url = ?, sort_order = ?, is_active = ? WHERE id = ?`
      )
        .bind(titleAr, titleEn, subtitleAr, subtitleEn, imageUrl, linkUrl, sortOrder, isActive, id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM sliders WHERE id = ?').bind(id).first();
      return jsonResponse({ slider: updated });
    }

    if (url.pathname === '/api/admin/social-links' && request.method === 'GET') {
      const [linksRes, settings] = await Promise.all([
        env.DB.prepare('SELECT * FROM social_links ORDER BY sort_order ASC, id ASC').all(),
        getWorkerSettingsMap(env),
      ]);
      return jsonResponse({
        social_links: linksRes.results,
        floating_social_enabled: String(settings.floating_social_enabled ?? '1') === '1',
      });
    }

    if (url.pathname === '/api/admin/social-links/toggle-floating' && request.method === 'PATCH') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const enabled = Boolean(body.floating_social_enabled);
      await env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
        .bind('floating_social_enabled', enabled ? '1' : '0')
        .run();
      return jsonResponse({
        floating_social_enabled: enabled,
        settings: await getWorkerSettingsMap(env),
      });
    }

    if (url.pathname === '/api/admin/social-links/reorder' && request.method === 'PATCH') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const orderedIds = Array.isArray(body.ordered_ids)
        ? body.ordered_ids.map(Number).filter((n) => n > 0)
        : [];
      if (orderedIds.length === 0) return jsonResponse({ error: 'قائمة الترتيب فارغة' }, 400);
      await env.DB.batch(
        orderedIds.map((id, idx) => env.DB.prepare('UPDATE social_links SET sort_order = ? WHERE id = ?').bind(idx + 1, id))
      );
      const linksRes = await env.DB.prepare('SELECT * FROM social_links ORDER BY sort_order ASC, id ASC').all();
      return jsonResponse({ social_links: linksRes.results });
    }

    const adminSocialMatch = /^\/api\/admin\/social-links\/(\d+)$/.exec(url.pathname);
    if (adminSocialMatch && request.method === 'PATCH') {
      const id = Number(adminSocialMatch[1]);
      const existing = await env.DB.prepare('SELECT * FROM social_links WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'القناة غير موجودة' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const nameAr = String(body.name_ar ?? existing.name_ar).trim().slice(0, 80);
      const nameEn = String(body.name_en ?? existing.name_en).trim().slice(0, 80);
      const linkUrl = String(body.link_url ?? existing.link_url ?? '').trim().slice(0, 300);
      const iconKeyRaw = String(body.icon_key ?? existing.icon_key).trim().toLowerCase();
      const iconKey = VALID_SOCIAL_ICON_KEYS.has(iconKeyRaw) ? iconKeyRaw : String(existing.icon_key);
      const sortOrder = body.sort_order !== undefined ? Number(body.sort_order) : Number(existing.sort_order || 0);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active ?? 1);

      if (!nameAr) return jsonResponse({ error: 'اسم القناة مطلوب' }, 400);
      if (linkUrl && !isSafeUrl(linkUrl, false)) {
        return jsonResponse({ error: 'الرابط غير صالح (يجب أن يبدأ بـ https:// أو http://)' }, 400);
      }

      await env.DB.prepare(
        'UPDATE social_links SET name_ar = ?, name_en = ?, link_url = ?, icon_key = ?, sort_order = ?, is_active = ? WHERE id = ?'
      )
        .bind(nameAr, nameEn || nameAr, linkUrl, iconKey, sortOrder, isActive, id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM social_links ORDER BY sort_order ASC, id ASC').all();
      return jsonResponse({ social_links: updated.results });
    }

    if (url.pathname === '/api/admin/order-messages' && request.method === 'PATCH') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      if (body.reset_defaults) {
        await env.DB.prepare(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        )
          .bind('order_messages_json', JSON.stringify(DEFAULT_ORDER_MESSAGES))
          .run();
        return jsonResponse({ settings: await getWorkerSettingsMap(env) });
      }
      const settings = await getWorkerSettingsMap(env);
      const prev = (settings.order_messages_json as typeof DEFAULT_ORDER_MESSAGES) || DEFAULT_ORDER_MESSAGES;
      const next = {
        order_title_success: String(body.order_title_success ?? prev.order_title_success).trim().slice(0, 140),
        order_title_processing: String(body.order_title_processing ?? prev.order_title_processing).trim().slice(0, 140),
        order_title_failed: String(body.order_title_failed ?? prev.order_title_failed).trim().slice(0, 140),
        default_accept_reply: String(body.default_accept_reply ?? prev.default_accept_reply).trim().slice(0, 300),
        default_reject_reply: String(body.default_reject_reply ?? prev.default_reject_reply).trim().slice(0, 300),
      };
      await env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
        .bind('order_messages_json', JSON.stringify(next))
        .run();
      return jsonResponse({ settings: await getWorkerSettingsMap(env) });
    }

    if (url.pathname === '/api/admin/ordering/save' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const target = String(body.target || '').trim();
      const orderedIds = Array.isArray(body.ordered_ids)
        ? body.ordered_ids.map(Number).filter((n) => n > 0)
        : [];
      if (orderedIds.length === 0) return jsonResponse({ error: 'لا توجد عناصر لحفظ ترتيبها' }, 400);

      let updateSql = '';
      if (target === 'categories' || target === 'subcategories' || target === 'main') {
        updateSql = 'UPDATE categories SET sort_order = ? WHERE id = ?';
      } else if (target === 'products') {
        updateSql = 'UPDATE products SET sort_order = ? WHERE id = ?';
      } else if (target === 'payment_methods') {
        updateSql = 'UPDATE payment_methods SET sort_order = ? WHERE id = ?';
      } else if (target === 'sliders') {
        updateSql = 'UPDATE sliders SET sort_order = ? WHERE id = ?';
      } else {
        return jsonResponse({ error: 'نوع الترتيب غير معروف' }, 400);
      }

      await env.DB.batch(orderedIds.map((id, idx) => env.DB.prepare(updateSql).bind(idx + 1, id)));
      return jsonResponse({ ok: true, count: orderedIds.length });
    }

    if (url.pathname === '/api/admin/subadmins' && request.method === 'GET') {
      const res = await env.DB.prepare(
        "SELECT * FROM users WHERE role = 'admin' ORDER BY is_owner DESC, id ASC"
      ).all<WorkerUserRow>();
      const admins = await Promise.all(res.results.map((a) => sanitizeWorkerUser(a, env)));
      return jsonResponse({ admins });
    }

    if (url.pathname === '/api/admin/subadmins' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const fullName = String(body.full_name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const confirmPassword = String(body.confirm_password || '');
      const rawPerms = Array.isArray(body.permissions) ? body.permissions : [];
      const permissions = rawPerms.filter((p) =>
        (ADMIN_PERMISSION_KEYS as readonly string[]).includes(String(p))
      );

      if (!fullName || !email || !username || password.length < 6) {
        return jsonResponse({ error: 'يرجى تعبئة جميع الحقول وكلمة مرور لا تقل عن 6 أحرف' }, 400);
      }
      if (password !== confirmPassword) {
        return jsonResponse({ error: 'كلمة المرور وتأكيد كلمة المرور غير متطابقتين' }, 400);
      }
      if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
        return jsonResponse({ error: 'اسم المستخدم غير صالح (أحرف إنجليزية وأرقام 3-30)' }, 400);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return jsonResponse({ error: 'صيغة البريد الإلكتروني غير صحيحة' }, 400);
      }

      const exists = await env.DB.prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?')
        .bind(email, username)
        .first();
      if (exists) {
        return jsonResponse({ error: 'البريد الإلكتروني أو اسم المستخدم مسجل مسبقاً' }, 409);
      }

      const passwordHash = await hashPasswordPbkdf2(password);
      const ins = await env.DB.prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, preferred_currency, is_active)
         VALUES (?, ?, ?, ?, 'admin', 0, ?, 0.0, 'USD', 1)`
      )
        .bind(username, email, fullName, passwordHash, JSON.stringify(permissions))
        .run();
      const createdId = Number(ins.meta?.last_row_id || 0);
      await env.DB.prepare('UPDATE users SET referral_code = ? WHERE id = ?').bind(`EX${createdId}REF`, createdId).run();
      const created = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(createdId).first<WorkerUserRow>();
      return jsonResponse({ admin: created ? await sanitizeWorkerUser(created, env) : null }, 201);
    }

    const adminSubadminMatch = /^\/api\/admin\/subadmins\/(\d+)$/.exec(url.pathname);
    if (adminSubadminMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const id = Number(adminSubadminMatch[1]);
      if (request.method === 'DELETE') {
        const target = await env.DB.prepare("SELECT id, is_owner, email, role FROM users WHERE id = ? AND role = 'admin'")
          .bind(id)
          .first<{ id: number; is_owner: number; email: string; role: 'admin' | 'user' }>();
        if (!target) return jsonResponse({ error: 'حساب الإدارة غير موجود' }, 404);
        if (isWorkerOwnerAdmin(target)) {
          return jsonResponse({ error: 'لا يمكن حذف مالك المتجر الأساسي' }, 403);
        }
        await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
        return jsonResponse({ ok: true });
      }

      const sessionUser = await resolveSessionUser(request, env);
      const target = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'")
        .bind(id)
        .first<WorkerUserRow>();
      if (!target) return jsonResponse({ error: 'حساب الإدارة غير موجود' }, 404);
      if (isWorkerOwnerAdmin(target) && (!sessionUser || !isWorkerOwnerAdmin(sessionUser))) {
        return jsonResponse({ error: 'لا يمكن تعديل حساب مالك الموقع الأساسي' }, 403);
      }

      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const targetIsOwner = isWorkerOwnerAdmin(target);
      const permissions =
        Array.isArray(body.permissions) && !targetIsOwner
          ? body.permissions.filter((p) => (ADMIN_PERMISSION_KEYS as readonly string[]).includes(String(p)))
          : undefined;
      const isActive =
        body.is_active !== undefined && !targetIsOwner ? (body.is_active ? 1 : 0) : target.is_active;

      await env.DB.prepare(
        'UPDATE users SET admin_permissions_json = COALESCE(?, admin_permissions_json), is_active = ? WHERE id = ?'
      )
        .bind(permissions ? JSON.stringify(permissions) : null, isActive, id)
        .run();

      if (typeof body.new_password === 'string' && body.new_password.length >= 6) {
        const newHash = await hashPasswordPbkdf2(body.new_password);
        await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(newHash, id).run();
      }
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<WorkerUserRow>();
      return jsonResponse({ admin: updated ? await sanitizeWorkerUser(updated, env) : null });
    }

    if (url.pathname === '/api/admin/news-ticker' && request.method === 'GET') {
      const res = await env.DB.prepare('SELECT * FROM news_ticker ORDER BY sort_order ASC, id ASC').all();
      return jsonResponse({ news_ticker: res.results });
    }

    if (url.pathname === '/api/admin/news-ticker' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const textAr = String(body.text_ar || '').trim().slice(0, 300);
      const textEn = String(body.text_en || textAr).trim().slice(0, 300);
      const linkUrl = String(body.link_url || '').trim().slice(0, 200);
      const sortOrder = Number(body.sort_order || 1);
      if (!textAr) return jsonResponse({ error: 'نص الإعلان مطلوب' }, 400);
      if (linkUrl && !isSafeUrl(linkUrl, true)) return jsonResponse({ error: 'الرابط غير صالح' }, 400);
      const ins = await env.DB.prepare(
        'INSERT INTO news_ticker (text_ar, text_en, link_url, sort_order, is_active) VALUES (?, ?, ?, ?, 1)'
      )
        .bind(textAr, textEn, linkUrl, sortOrder)
        .run();
      const created = await env.DB.prepare('SELECT * FROM news_ticker WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ item: created }, 201);
    }

    const adminNewsMatch = /^\/api\/admin\/news-ticker\/(\d+)$/.exec(url.pathname);
    if (adminNewsMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const id = Number(adminNewsMatch[1]);
      if (request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM news_ticker WHERE id = ?').bind(id).run();
        return jsonResponse({ ok: true });
      }
      const existing = await env.DB.prepare('SELECT * FROM news_ticker WHERE id = ?').bind(id).first<Record<string, unknown>>();
      if (!existing) return jsonResponse({ error: 'العنصر غير موجود' }, 404);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const textAr = String(body.text_ar ?? existing.text_ar).trim().slice(0, 300);
      const textEn = String(body.text_en ?? existing.text_en).trim().slice(0, 300);
      const linkUrl = String(body.link_url ?? existing.link_url ?? '').trim().slice(0, 200);
      const sortOrder = body.sort_order !== undefined ? Number(body.sort_order) : Number(existing.sort_order || 1);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active ?? 1);
      if (linkUrl && !isSafeUrl(linkUrl, true)) return jsonResponse({ error: 'الرابط غير صالح' }, 400);
      await env.DB.prepare(
        'UPDATE news_ticker SET text_ar = ?, text_en = ?, link_url = ?, sort_order = ?, is_active = ? WHERE id = ?'
      )
        .bind(textAr, textEn, linkUrl, sortOrder, isActive, id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM news_ticker WHERE id = ?').bind(id).first();
      return jsonResponse({ item: updated });
    }

    // ==================== DEVELOPER API v1 (/api/v1/*) ====================
    if (url.pathname.startsWith('/api/v1/')) {
      const auth = request.headers.get('Authorization') || '';
      if (!auth.startsWith('Bearer ')) {
        return jsonResponse({ error: 'Bearer API token required' }, 401);
      }
      const v1Token = auth.slice(7).trim();
      const v1User = v1Token
        ? await env.DB.prepare(
            'SELECT * FROM users WHERE api_token = ? AND api_enabled = 1 AND is_active = 1 LIMIT 1'
          )
            .bind(v1Token)
            .first<WorkerUserRow>()
        : null;
      if (!v1User) {
        return jsonResponse({ error: 'Invalid or disabled API token' }, 403);
      }

      if (url.pathname === '/api/v1/balance' && request.method === 'GET') {
        return jsonResponse({
          username: v1User.username,
          balance_usd: Number(v1User.balance_usd || 0),
          currency: v1User.preferred_currency || 'USD',
        });
      }

      if (url.pathname === '/api/v1/products' && request.method === 'GET') {
        const res = await env.DB.prepare(
          'SELECT id, category_id, name_ar, name_en, price_usd, min_qty, max_qty, required_fields_json FROM products WHERE is_active = 1'
        ).all();
        return jsonResponse({ products: res.results });
      }

      if (url.pathname === '/api/v1/orders' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const productId = Number(body.product_id || 0);
        const quantity = Math.floor(Number(body.quantity || 1));
        const inputs = body.inputs && typeof body.inputs === 'object' ? body.inputs : {};

        const product = await env.DB.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1')
          .bind(productId)
          .first<{
            id: number;
            name_ar: string;
            name_en: string;
            price_usd: number;
            cost_usd: number;
            provider_id: number | null;
            min_qty: number;
            max_qty: number;
            qty_values_json?: string;
            product_type?: string;
          }>();
        if (!product) return jsonResponse({ error: 'Invalid product_id' }, 400);

        const v1QtyCheck = validateWorkerProductQuantity(product, quantity, false);
        if (!v1QtyCheck.ok) {
          return jsonResponse({ error: v1QtyCheck.error || 'Invalid quantity' }, 400);
        }

        const unitPrice = await getWorkerEffectivePrice(
          env,
          product,
          v1User.vip_tier_id,
          v1User.discount_percent
        );
        const totalUsd = Number((unitPrice * quantity).toFixed(4));
        const orderCode = generateWorkerOrderCode();
        const orderUuid = crypto.randomUUID();

        const freshUser = await env.DB.prepare(
          'SELECT balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd FROM users WHERE id = ?'
        )
          .bind(v1User.id)
          .first<{ balance_usd: number; debit_enabled: number; debit_limit_usd: number; debit_balance_usd: number }>();

        const walletBal = Math.max(0, Number(freshUser?.balance_usd || 0));
        const debitRoom = freshUser?.debit_enabled
          ? Math.max(0, Number(freshUser.debit_limit_usd || 0) - Number(freshUser.debit_balance_usd || 0))
          : 0;
        if (walletBal + debitRoom < totalUsd) {
          return jsonResponse({ error: 'Insufficient balance' }, 402);
        }

        const deductBal = Math.min(walletBal, totalUsd);
        const addDebit = Number(Math.max(0, totalUsd - deductBal).toFixed(4));
        const balUpd = await env.DB.prepare(
          `UPDATE users
           SET balance_usd = ROUND(balance_usd - ?, 4),
               debit_balance_usd = ROUND(debit_balance_usd + ?, 4)
           WHERE id = ?
             AND ROUND(balance_usd + CASE WHEN debit_enabled = 1 THEN MAX(0, debit_limit_usd - debit_balance_usd) ELSE 0 END, 4) >= ROUND(?, 4)`
        )
          .bind(deductBal, addDebit, v1User.id, totalUsd)
          .run();
        if (Number(balUpd.meta?.changes || 0) !== 1) {
          return jsonResponse({ error: 'Insufficient balance' }, 402);
        }

        const insOrder = await env.DB.prepare(
          `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, vip_tier_id, provider_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'api', ?, ?)`
        )
          .bind(
            orderCode,
            orderUuid,
            v1User.id,
            product.id,
            product.name_ar,
            product.name_en,
            quantity,
            unitPrice,
            Number(product.cost_usd || 0),
            totalUsd,
            JSON.stringify(inputs),
            v1User.vip_tier_id || null,
            product.provider_id || null
          )
          .run();
        const insertedId = Number(insOrder.meta?.last_row_id || 0);

        await env.DB.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
           VALUES (?, 'purchase', ?, 'api', ?, 'approved', ?)`
        )
          .bind(v1User.id, -totalUsd, orderCode, `API Order: ${product.name_en}`)
          .run();

        await maybeUpgradeWorkerUserVipTier(env, v1User.id);

        if (product.provider_id) {
          await dispatchWorkerOrderToExternalProvider(env, insertedId);
        }

        const latest = await env.DB.prepare('SELECT status FROM orders WHERE id = ?')
          .bind(insertedId)
          .first<{ status: string }>();
        return jsonResponse(
          { order_code: orderCode, status: latest?.status || 'pending', total_price_usd: totalUsd },
          201
        );
      }

      const v1OrderMatch = /^\/api\/v1\/orders\/([^/]+)$/.exec(url.pathname);
      if (v1OrderMatch && request.method === 'GET') {
        const order = await env.DB.prepare(
          'SELECT order_code, product_name_en, quantity, total_price_usd, status, admin_note, created_at FROM orders WHERE order_code = ? AND user_id = ?'
        )
          .bind(decodeURIComponent(v1OrderMatch[1]), v1User.id)
          .first();
        if (!order) return jsonResponse({ error: 'Order not found' }, 404);
        return jsonResponse({ order });
      }
    }

    // ==================== ANTWAN-CARD CLIENT API (/api/client/api/* & /client/api/*) ====================
    // Completely isolated from human browser sessions (extra_session cookie). Zero D1 overhead via Cache API + isolate memory.
    if (url.pathname.startsWith('/api/client/api/') || url.pathname.startsWith('/client/api/')) {
      const apiPath = url.pathname.replace(/^\/api/, '');
      const rawClientToken = extractBearerOrApiToken(
        request.headers.get('api-token'),
        request.headers.get('api_token'),
        request.headers.get('Authorization')
      );
      if (!rawClientToken) {
        return jsonResponse({ status: 'ERROR', error: 'Missing or invalid api-token header' }, 401);
      }

      const edgeCache = getWorkerEdgeCache();
      const waitUntilFn = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil!(p) : undefined;
      const rl = await checkClientApiRateLimit(rawClientToken, {
        edgeCache,
        waitUntil: waitUntilFn,
      });
      if (!rl.allowed) {
        return jsonResponse(rl.body, 429, rl.headers);
      }

      const clientJson = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
        jsonResponse(body, status, { ...rl.headers, ...extraHeaders });

      const clientUser = await resolveClientApiUser(request, env);
      if (!clientUser) {
        return clientJson({ status: 'ERROR', error: 'Missing or invalid api-token header' }, 401);
      }

      if (apiPath === '/client/api/profile' && request.method === 'GET') {
        const u = await sanitizeWorkerUser(clientUser, env);
        return clientJson({
          status: 'OK',
          balance: Number(u.balance_usd || 0),
          balance_usd: Number(u.balance_usd || 0),
          debit_balance: Number(u.debit_balance_usd || 0),
          debit_enabled: u.debit_enabled,
          debit_limit: Number(u.debit_limit_usd || 0),
          discount_percent: Number(u.discount_percent || 0),
          currency: u.preferred_currency || 'USD',
          user: {
            id: u.id,
            username: u.username,
            full_name: u.full_name,
            email: u.email,
            vip_tier_id: u.vip_tier_id,
            vip_tier_name: (u.vip_tier as { name_ar?: string; name_en?: string } | null)?.name_ar || '',
            discount_percent: Number(u.discount_percent || 0),
            preferred_currency: u.preferred_currency || 'USD',
          },
        });
      }

      if (apiPath === '/client/api/products' && request.method === 'GET') {
        const userDiscount = normalizeWorkerUserDiscount(clientUser.discount_percent);
        const cachedProductsJson = await getCachedClientApiProducts(clientUser.vip_tier_id, {
          edgeCache,
          discountPercent: userDiscount,
        });
        if (cachedProductsJson) {
          return new Response(cachedProductsJson, {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=45',
              'X-Cache': 'HIT',
              ...rl.headers,
            },
          });
        }

        const res = await env.DB.prepare(
          `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                  (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
           FROM products p LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.is_active = 1 AND p.is_visible = 1
           ORDER BY p.sort_order ASC, p.id ASC`
        ).all<Record<string, unknown>>();

        const vipContext = await resolveWorkerVipContext(env, clientUser.vip_tier_id);
        const list = res.results.map((p) => {
          const unitPrice = computeWorkerEffectivePrice(
            {
              id: Number(p.id),
              price_usd: Number(p.price_usd || 0),
              cost_usd: Number(p.cost_usd || 0),
            },
            vipContext,
            userDiscount
          );
          let reqFields: Array<{ key?: string }> = [];
          try {
            reqFields = JSON.parse(String(p.required_fields_json || '[]'));
          } catch {
            reqFields = [];
          }
          const isAvail =
            Number(p.is_available ?? 1) === 1 &&
            (String(p.product_type) !== 'stock' || Number(p.stock_remaining || 0) > 0);
          let parsedQtyValues: unknown = undefined;
          const rawQv = String(p.qty_values_json || '').trim();
          if (rawQv === 'null') parsedQtyValues = null;
          else if (rawQv) {
            try {
              parsedQtyValues = JSON.parse(rawQv);
            } catch {
              parsedQtyValues = undefined;
            }
          }
          return {
            id: Number(p.id),
            category_id: Number(p.category_id),
            category_name: String(p.category_name_ar || p.category_name_en || ''),
            name: String(p.name_ar || p.name_en || ''),
            name_ar: String(p.name_ar || ''),
            name_en: String(p.name_en || ''),
            price: unitPrice,
            price_usd: unitPrice,
            currency: 'USD',
            type: String(p.product_type || 'manual'),
            product_type: String(p.provider_product_type || p.product_type || 'manual'),
            min_qty: Number(p.min_qty || 1),
            max_qty: Number(p.max_qty || 100),
            ...(parsedQtyValues !== undefined ? { qty_values: parsedQtyValues } : {}),
            in_stock: isAvail,
            available: isAvail,
            params: Array.isArray(reqFields)
              ? reqFields.map((f) => String(f.key || '').trim()).filter(Boolean)
              : [],
          };
        });

        const freshProductsJson = await setCachedClientApiProducts(clientUser.vip_tier_id, list, {
          edgeCache,
          waitUntil: waitUntilFn,
          discountPercent: userDiscount,
        });
        return new Response(freshProductsJson, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=45',
            'X-Cache': 'MISS',
            ...rl.headers,
          },
        });
      }

      const newOrderMatch = /^\/client\/api\/newOrder\/(\d+)\/params$/.exec(apiPath);
      if (newOrderMatch && request.method === 'GET') {
        const maint = await env.DB.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").first<{ value: string }>();
        if (maint?.value === '1' && clientUser.role !== 'admin') {
          return clientJson({ status: 'ERROR', error: 'Store is under maintenance' }, 503);
        }

        const productId = Number(newOrderMatch[1] || 0);
        const qty = Number(url.searchParams.get('qty') ?? 1);
        const suppliedOrderUuid = String(url.searchParams.get('order_uuid') || '').trim().slice(0, 120);
        const orderUuid = suppliedOrderUuid || crypto.randomUUID();
        if (!productId || !Number.isFinite(qty) || qty <= 0) {
          return clientJson({ status: 'ERROR', error: 'Invalid product_id or qty' }, 400);
        }

        const product = await env.DB.prepare(
          'SELECT * FROM products WHERE id = ? AND is_active = 1 AND is_visible = 1'
        )
          .bind(productId)
          .first<{
            id: number;
            name_ar: string;
            name_en: string;
            price_usd: number;
            cost_usd: number;
            product_type: string;
            provider_id: number | null;
            provider_product_code: string;
            min_qty: number;
            max_qty: number;
            qty_values_json?: string;
            is_available: number;
          }>();

        if (!product) return clientJson({ status: 'ERROR', error: 'Product not found', message: 'Product not found' }, 404);
        if (Number(product.is_available ?? 1) !== 1) {
          return clientJson({ status: 'ERROR', error: 'Product currently unavailable', message: 'Product currently unavailable' }, 400);
        }
        const clientQtyCheck = validateWorkerProductQuantity(product, qty, true);
        if (!clientQtyCheck.ok) {
          const msg = clientQtyCheck.error || `qty must be between ${product.min_qty} and ${product.max_qty}`;
          return clientJson({ status: 'ERROR', code: 107, error: msg, message: msg }, 400);
        }
        if (product.product_type === 'stock' && (!Number.isInteger(qty) || qty < 1)) {
          return clientJson({ status: 'ERROR', error: 'Stock products require integer qty >= 1', message: 'Stock products require integer qty >= 1' }, 400);
        }

        const ignoredKeys = new Set(['qty', 'order_uuid', 'token', 'api-token']);
        const customerInputs: Record<string, string> = {};
        url.searchParams.forEach((v, k) => {
          if (!ignoredKeys.has(k) && v.trim()) {
            customerInputs[k.slice(0, 60)] = v.trim().slice(0, 500);
          }
        });
        const normalizedPlayerId = String(
          customerInputs.playerId || customerInputs.player_id || customerInputs.uid || ''
        ).trim();

        // Idempotent retry via order_uuid: return existing order
        if (suppliedOrderUuid) {
          const existingByUuid = await env.DB.prepare(
            'SELECT * FROM orders WHERE user_id = ? AND order_uuid = ? LIMIT 1'
          )
            .bind(clientUser.id, suppliedOrderUuid)
            .first<{
              id: number;
              order_code: string;
              order_uuid: string;
              status: string;
              provider_status: string;
              total_price_usd: number;
              quantity: number;
              replay_api: string;
              redeemed_code: string;
              admin_note: string;
              bonus_text: string;
              customer_inputs_json: string;
            }>();
          if (existingByUuid) {
            let parsedExisting: Record<string, unknown> = {};
            try {
              parsedExisting = JSON.parse(existingByUuid.customer_inputs_json || '{}');
            } catch {
              parsedExisting = {};
            }
            return clientJson({
              status: 'OK',
              data: {
                order_id: existingByUuid.id,
                order_code: existingByUuid.order_code,
                order_uuid: existingByUuid.order_uuid || suppliedOrderUuid,
                status: mapOrderStatusForClientApi(existingByUuid.status),
                provider_status: existingByUuid.provider_status || mapOrderStatusForClientApi(existingByUuid.status),
                price: Number(existingByUuid.total_price_usd || 0),
                qty: Number(existingByUuid.quantity || 1),
                data: parsedExisting,
                replay_api:
                  existingByUuid.replay_api ||
                  existingByUuid.redeemed_code ||
                  existingByUuid.bonus_text ||
                  existingByUuid.admin_note ||
                  '',
              },
            });
          }
        }

        if (normalizedPlayerId) {
          const recentOrders = await env.DB.prepare(
            `SELECT id, customer_inputs_json FROM orders
             WHERE user_id = ? AND product_id = ? AND created_at >= datetime('now', '-60 seconds')
             ORDER BY id DESC LIMIT 25`
          )
            .bind(clientUser.id, product.id)
            .all<{ id: number; customer_inputs_json: string }>();
          const dup60s = recentOrders.results.some((ro) => {
            try {
              const p = JSON.parse(ro.customer_inputs_json || '{}') as Record<string, unknown>;
              return String(p.playerId ?? p.player_id ?? p.uid ?? '').trim() === normalizedPlayerId;
            } catch {
              return false;
            }
          });
          if (dup60s) {
            const msg = 'Duplicate order: same product and playerId within 60 seconds';
            return clientJson({ status: 'ERROR', code: 429, error: msg, message: msg }, 429);
          }
        }

        const unitPrice = await getWorkerEffectivePrice(
          env,
          product,
          clientUser.vip_tier_id,
          clientUser.discount_percent
        );
        const totalUsd = Number((unitPrice * qty).toFixed(4));
        const freshUser = await env.DB.prepare(
          'SELECT balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd FROM users WHERE id = ?'
        )
          .bind(clientUser.id)
          .first<{ balance_usd: number; debit_enabled: number; debit_limit_usd: number; debit_balance_usd: number }>();

        const walletBal = Math.max(0, Number(freshUser?.balance_usd || 0));
        const debitRoom = freshUser?.debit_enabled
          ? Math.max(0, Number(freshUser.debit_limit_usd || 0) - Number(freshUser.debit_balance_usd || 0))
          : 0;
        if (walletBal + debitRoom < totalUsd) {
          return clientJson({ status: 'ERROR', code: 402, error: 'Insufficient balance', message: 'Insufficient balance' }, 402);
        }

        const claimedCodes: Array<{ id: number; code_value: string }> = [];
        if (product.product_type === 'stock') {
          const stockRes = await env.DB.prepare(
            'SELECT id, code_value FROM stock_codes WHERE product_id = ? AND is_used = 0 ORDER BY id ASC LIMIT ?'
          )
            .bind(product.id, qty)
            .all<{ id: number; code_value: string }>();
          for (const candidate of stockRes.results) {
            const claimRes = await env.DB.prepare(
              'UPDATE stock_codes SET is_used = 1 WHERE id = ? AND is_used = 0'
            )
              .bind(candidate.id)
              .run();
            if (Number(claimRes.meta?.changes || 0) === 1) {
              claimedCodes.push(candidate);
            }
          }
          if (claimedCodes.length < qty) {
            for (const prev of claimedCodes) {
              await env.DB.prepare('UPDATE stock_codes SET is_used = 0 WHERE id = ?').bind(prev.id).run();
            }
            return clientJson({ status: 'ERROR', error: 'Insufficient stock codes', message: 'Insufficient stock codes' }, 400);
          }
        }

        const deductBal = Math.min(walletBal, totalUsd);
        const addDebit = Number(Math.max(0, totalUsd - deductBal).toFixed(4));
        const balUpd = await env.DB.prepare(
          `UPDATE users
           SET balance_usd = ROUND(balance_usd - ?, 4),
               debit_balance_usd = ROUND(debit_balance_usd + ?, 4)
           WHERE id = ?
             AND ROUND(balance_usd + CASE WHEN debit_enabled = 1 THEN MAX(0, debit_limit_usd - debit_balance_usd) ELSE 0 END, 4) >= ROUND(?, 4)`
        )
          .bind(deductBal, addDebit, clientUser.id, totalUsd)
          .run();
        if (Number(balUpd.meta?.changes || 0) !== 1) {
          for (const prev of claimedCodes) {
            await env.DB.prepare('UPDATE stock_codes SET is_used = 0 WHERE id = ?').bind(prev.id).run();
          }
          return clientJson({ status: 'ERROR', code: 402, error: 'Insufficient balance', message: 'Insufficient balance' }, 402);
        }

        const autoCompleted = claimedCodes.length > 0;
        const redeemedCodeStr = claimedCodes.map((c) => c.code_value).join(' | ');
        const orderStatus = autoCompleted ? 'completed' : 'pending';
        const adminNote = autoCompleted ? 'تم التسليم التلقائي من المخزون ✅' : '';
        const orderCode = generateWorkerOrderCode();

        const ins = await env.DB.prepare(
          `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, vip_tier_id, provider_id, admin_note, redeemed_code, api_order_id, response_time_sec, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, ?, '', ?, CASE WHEN ? = 'completed' THEN datetime('now') ELSE NULL END)`
        )
          .bind(
            orderCode,
            orderUuid,
            clientUser.id,
            product.id,
            product.name_ar,
            product.name_en,
            qty,
            unitPrice,
            Number(product.cost_usd || 0),
            totalUsd,
            JSON.stringify(customerInputs),
            orderStatus,
            clientUser.vip_tier_id || null,
            product.provider_id || null,
            adminNote,
            redeemedCodeStr,
            autoCompleted ? 1 : 0,
            orderStatus
          )
          .run();

        const orderId = Number(ins.meta?.last_row_id || 0);
        for (const c of claimedCodes) {
          await env.DB.prepare('UPDATE stock_codes SET used_order_id = ? WHERE id = ?')
            .bind(orderId, c.id)
            .run();
        }
        await env.DB.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
           VALUES (?, 'purchase', ?, 'api', ?, 'approved', ?)`
        )
          .bind(clientUser.id, -totalUsd, orderCode, `Client API: ${product.name_en} × ${qty}`)
          .run();

        await maybeUpgradeWorkerUserVipTier(env, clientUser.id);

        if (!autoCompleted && product.provider_id) {
          await dispatchWorkerOrderToExternalProvider(env, orderId);
        } else if (autoCompleted) {
          void notifyWorkerCustomerOrderTelegram(env, orderId).catch(() => null);
        }

        const latest = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<{
          id: number;
          order_code: string;
          order_uuid: string;
          status: string;
          provider_status: string;
          total_price_usd: number;
          quantity: number;
          replay_api: string;
          redeemed_code: string;
          admin_note: string;
          bonus_text: string;
        }>();

        return clientJson({
          status: 'OK',
          data: {
            order_id: latest?.id || orderId,
            order_code: latest?.order_code || orderCode,
            order_uuid: latest?.order_uuid || orderUuid,
            status: mapOrderStatusForClientApi(latest?.status || orderStatus),
            provider_status: latest?.provider_status || mapOrderStatusForClientApi(latest?.status || orderStatus),
            price: Number(latest?.total_price_usd || totalUsd),
            qty: Number(latest?.quantity || qty),
            data: customerInputs,
            replay_api: latest?.replay_api || latest?.redeemed_code || latest?.bonus_text || latest?.admin_note || '',
          },
        });
      }

      if (apiPath === '/client/api/check' && request.method === 'GET') {
        const tokens = parseClientApiOrdersQuery(url.searchParams.get('orders'));
        if (tokens.length === 0) {
          return clientJson({ status: 'ERROR', error: 'Missing orders query parameter' }, 400);
        }
        const placeholders = tokens.map(() => '?').join(', ');
        const sql = `SELECT * FROM orders
                     WHERE user_id = ? AND (order_uuid IN (${placeholders}) OR CAST(id AS TEXT) IN (${placeholders}) OR order_code IN (${placeholders}))
                     ORDER BY id DESC`;
        let rows = await env.DB.prepare(sql)
          .bind(clientUser.id, ...tokens, ...tokens, ...tokens)
          .all<{
            id: number;
            order_code: string;
            order_uuid: string;
            status: string;
            provider_status: string;
            provider_id: number | null;
            total_price_usd: number;
            quantity: number;
            replay_api: string;
            redeemed_code: string;
            admin_note: string;
            bonus_text: string;
            customer_inputs_json: string;
            created_at: string;
          }>();

        const openToSync = rows.results.filter(
          (r) => (r.status === 'pending' || r.status === 'processing') && Boolean(r.provider_id)
        );
        if (openToSync.length > 0) {
          await Promise.allSettled(openToSync.slice(0, 10).map((r) => syncWorkerProviderOrderStatus(env, r.id, false)));
          rows = await env.DB.prepare(sql)
            .bind(clientUser.id, ...tokens, ...tokens, ...tokens)
            .all<typeof rows.results[number]>();
        }

        const data = rows.results.map((row) => {
          let parsedInputs: Record<string, unknown> = {};
          try {
            parsedInputs = JSON.parse(row.customer_inputs_json || '{}');
          } catch {
            parsedInputs = {};
          }
          return {
            order_id: row.id,
            order_code: row.order_code,
            order_uuid: row.order_uuid || '',
            status: mapOrderStatusForClientApi(row.status),
            provider_status: row.provider_status || mapOrderStatusForClientApi(row.status),
            price: Number(row.total_price_usd || 0),
            qty: Number(row.quantity || 1),
            replay_api: row.replay_api || row.redeemed_code || row.admin_note || row.bonus_text || '',
            data: parsedInputs,
            created_at: row.created_at,
          };
        });
        return clientJson({ status: 'OK', data });
      }

      return clientJson({ status: 'ERROR', error: 'Unknown Client API endpoint' }, 404);
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ error: 'Endpoint not configured in Worker runtime' }, 404);
    }

    if (!env.ASSETS) {
      return new Response('Assets binding not configured', { status: 500 });
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (
      assetRes.status === 404 &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !url.pathname.startsWith('/api/') &&
      !url.pathname.startsWith('/client/api/') &&
      !url.pathname.startsWith('/uploads/') &&
      !url.pathname.startsWith('/media/') &&
      !/\.[a-zA-Z0-9]{1,8}$/.test(url.pathname)
    ) {
      const indexUrl = new URL('/index.html', url.origin);
      const indexReq = new Request(indexUrl.toString(), {
        method: request.method,
        headers: request.headers,
      });
      const spaRes = await env.ASSETS.fetch(indexReq);
      if (spaRes.ok) {
        const headers = new Headers(spaRes.headers);
        headers.set('Cache-Control', 'no-cache');
        return new Response(request.method === 'HEAD' ? null : spaRes.body, {
          status: 200,
          headers,
        });
      }
    }

    return assetRes;
    } catch (err) {
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/client/api/')) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'Internal server error' },
          500
        );
      }
      return new Response('Internal server error', { status: 500 });
    }
  },

  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    if (!env.DB) return;
    ctx.waitUntil(
      (async () => {
        await ensureWorkerD1Ready(env);
        await syncWorkerOpenProviderOrders(env, { limit: 25 }).catch(() => null);
        await runWorkerSmartAlertsPeriodicCheck(env).catch(() => null);
      })()
    );
  },
};
