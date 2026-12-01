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
  debit_balance_usd: number;
  debit_enabled: number;
  debit_limit_usd: number;
  vip_tier_id: number | null;
  discount_percent: number;
  referral_code: string;
  referred_by_id: number | null;
  preferred_currency: string;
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
  const secret = env.SESSION_SECRET || 'josef-card-default-session-hmac';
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
    subPath.startsWith('/profits')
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
    subPath.startsWith('/settings')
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
    debit_balance_usd: Number(row.debit_balance_usd || 0),
    debit_enabled: Boolean(row.debit_enabled),
    debit_limit_usd: Number(row.debit_limit_usd || 0),
    vip_tier_id: row.vip_tier_id || null,
    vip_tier: vipTier || null,
    discount_percent: normalizeWorkerUserDiscount(row.discount_percent),
    referral_code: row.referral_code || `EX${row.id}REF`,
    preferred_currency: row.preferred_currency || 'USD',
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
  };
  const arr = Array.isArray(rawParams) ? rawParams : [];
  return arr
    .map((entry) => {
      if (typeof entry === 'string') {
        const key = entry.trim().slice(0, 60);
        if (!key) return null;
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
        const key = String(o.key || o.name || '').trim().slice(0, 60);
        if (!key) return null;
        const lbl = mapLabels[key.toLowerCase()];
        const la = String(o.label_ar || o.label || lbl?.ar || key).trim();
        const le = String(o.label_en || o.label || lbl?.en || key).trim();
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
    .filter(Boolean);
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

type CanonicalWorkerProviderType = 'meqdad' | 'technorex' | 'ahminix';
const SUPPORTED_WORKER_PROVIDER_TYPES = ['meqdad', 'technorex', 'ahminix'] as const;

function normalizeWorkerProviderType(raw: unknown): CanonicalWorkerProviderType {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'technorex' || s === 'alfaore_store') return 'technorex';
  if (s === 'ahminix' || s === 'zein_store') return 'ahminix';
  return 'meqdad';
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
const SUPPORTED_WORKER_AUTH_TYPES = [
  'api_token',
  'bearer',
  'x_api_key',
  'basic',
  'hmac',
  'query_body',
  'custom_headers',
] as const;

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
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  const out: Record<string, unknown> = {};
  if (obj.header_name !== undefined) out.header_name = sanitizeWorkerHeaderName(obj.header_name, 'X-API-Key');
  if (obj.param_name !== undefined) out.param_name = sanitizeWorkerParamName(obj.param_name, 'token');
  if (obj.basic_user !== undefined) out.basic_user = String(obj.basic_user ?? '').trim().slice(0, 200);
  if (obj.basic_pass !== undefined) out.basic_pass = String(obj.basic_pass ?? '').slice(0, 300);
  if (obj.hmac_secret !== undefined) out.hmac_secret = String(obj.hmac_secret ?? '').slice(0, 300);
  if (obj.signature_header !== undefined) out.signature_header = sanitizeWorkerHeaderName(obj.signature_header, 'X-Signature');
  if (obj.timestamp_header !== undefined) out.timestamp_header = sanitizeWorkerHeaderName(obj.timestamp_header, 'X-Timestamp');
  if (obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
      const safeKey = sanitizeWorkerHeaderName(k, '');
      const safeVal = String(v ?? '').replace(/[\r\n]/g, '').trim().slice(0, 500);
      if (safeKey && safeVal) cleanHeaders[safeKey] = safeVal;
    }
    if (Object.keys(cleanHeaders).length > 0) out.headers = cleanHeaders;
  }
  return out;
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
  if (authType === 'basic') return Boolean(String(cfg.basic_user || '').trim() || String(cfg.basic_pass || ''));
  if (authType === 'hmac') return Boolean(String(cfg.hmac_secret || '').trim());
  if (authType === 'custom_headers') return Boolean(cfg.headers && Object.keys(cfg.headers as Record<string, string>).length > 0);
  return false;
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
    const min = Math.max(0.01, Number(fallbackMin || 1));
    const max = Math.max(min, Number(fallbackMax || 100));
    return { mode: 'default', min, max };
  }
  if (raw === 'null') return { mode: 'fixed', fixedQty: 1 };
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null) return { mode: 'fixed', fixedQty: 1 };
    if (Array.isArray(parsed)) {
      const values = parsed.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
      if (values.length > 0) return { mode: 'discrete', values };
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const min = Math.max(0.01, Number(obj.min ?? obj.min_qty ?? fallbackMin ?? 1) || 1);
      const max = Math.max(min, Number(obj.max ?? obj.max_qty ?? fallbackMax ?? 100) || 100);
      return { mode: 'range', min, max };
    }
  } catch {
    // ignore
  }
  const min = Math.max(0.01, Number(fallbackMin || 1));
  const max = Math.max(min, Number(fallbackMax || 100));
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
       discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
       allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
       sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode,
       sort_order, is_active, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name_ar = excluded.name_ar, name_en = excluded.name_en, image_url = excluded.image_url,
       description_ar = excluded.description_ar, description_en = excluded.description_en,
       min_amount_usd = excluded.min_amount_usd, max_amount_usd = excluded.max_amount_usd,
       group_addresses = excluded.group_addresses, group_title = excluded.group_title,
       addresses_json = excluded.addresses_json, discount_enabled = excluded.discount_enabled,
       discount_percent = excluded.discount_percent, required_fields_json = excluded.required_fields_json,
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

function sanitizeWorkerDepositMethodForClient(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: secret, ...rest } = row;
  return {
    ...rest,
    has_sam_token: Boolean(String(secret || '').trim()),
  };
}

function sanitizeWorkerDepositMethodForAdmin(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: rawToken, ...rest } = row;
  return {
    ...rest,
    sam_api_token: '',
    has_sam_token: Boolean(String(rawToken || '').trim()),
  };
}

function mapWorkerSamApiError(code: unknown, status: number, fallback = ''): string {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'INVALID_API_KEY' || status === 401) return 'رمز Sam API Token غير صالح أو منتهي الصلاحية';
  if (c === 'WALLET_SESSION_EXPIRED') return 'انتهت جلسة المحفظة في Sam API، يرجى إعادة ربط المحفظة داخل لوحة Sam API';
  if (c === 'INVALID_IDENTIFIER') return 'معرف المحفظة أو رقم الهاتف/الكود غير صالح لدى Sam API';
  if (c === 'VALIDATION_ERROR' || status === 400) return fallback || 'بيانات الطلب إلى Sam API غير صالحة';
  if (c === 'NOT_FOUND' || status === 404) return 'الفاتورة أو المحفظة غير موجودة في Sam API';
  if (c === 'EXPIRED' || status === 410) return 'انتهت صلاحية فاتورة الدفع لدى Sam API';
  if (c === 'WALLET_UPSTREAM_ERROR' || c === 'PROVIDER_ERROR' || status === 502 || status >= 500) {
    return 'تعذر الاتصال بمزود المحفظة (Sam API) مؤقتاً، يرجى المحاولة بعد قليل';
  }
  return fallback || `خطأ من Sam API (HTTP ${status})`;
}

function extractWorkerSamWalletIdentifier(w: Record<string, unknown>): string {
  const provider = String(w.provider || w.method || '').trim().toLowerCase();
  if (provider === 'shamcash') return String(w.walletAddress || w.accountNumber || w.identifier || w.address || '').trim();
  if (provider === 'syriatel') return String(w.phone || w.cashCode || w.identifier || w.number || '').trim();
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
  return firstAddr || explicitId;
}

async function fetchWorkerSamWallets(apiToken: string) {
  const token = String(apiToken || '').trim();
  if (!token) throw new Error('يرجى إدخال رمز Sam API Token أولاً');
  const res = await fetch(`${WORKER_SAM_API_BASE}/v1/wallets`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok) {
    const obj = payload && !Array.isArray(payload) ? payload : {};
    throw new Error(mapWorkerSamApiError(obj.code ?? obj.errorCode, res.status, String(obj.message || obj.error || '')));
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

async function createWorkerSamInvoice(params: {
  token: string;
  method: string;
  identifier: string;
  amount: number;
  currency: string;
  webhookUrl: string;
}) {
  const res = await fetch(`${WORKER_SAM_API_BASE}/v1/invoices`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      method: params.method,
      identifier: params.identifier,
      amount: params.amount,
      currency: params.currency,
      webhookUrl: params.webhookUrl,
    }),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw new Error(mapWorkerSamApiError(payload?.code ?? payload?.errorCode, res.status, String(payload?.message || payload?.error || '')));
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const invoiceId = String(node.invoiceId ?? node.id ?? payload.invoiceId ?? '').trim();
  const payUrl = String(node.payUrl ?? node.pay_url ?? node.url ?? payload.payUrl ?? '').trim();
  const status = String(node.status ?? payload.status ?? 'pending').trim().toLowerCase();
  if (!invoiceId && !payUrl) throw new Error('استجابة Sam API لم تتضمن معرف الفاتورة أو رابط الدفع');
  return { invoiceId, payUrl, status };
}

async function verifyWorkerSamInvoice(params: { token?: string; invoiceId: string; transactionRef: string }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (params.token) headers.Authorization = `Bearer ${params.token}`;
  const res = await fetch(`${WORKER_SAM_API_BASE}/pay/${encodeURIComponent(params.invoiceId)}/verify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ transactionRef: params.transactionRef }),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw new Error(mapWorkerSamApiError(payload?.code ?? payload?.errorCode, res.status, String(payload?.message || payload?.error || '')));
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
    amount: Number(node.paidAmount ?? node.amount ?? payload.amount ?? 0) || 0,
    currency: String(node.currency ?? payload.currency ?? '').trim().toUpperCase(),
    transactionRef: String(node.transactionRef ?? node.txId ?? params.transactionRef).trim(),
  };
}

async function fetchWorkerSamIncomingTransactions(params: { token: string; provider: string; identifier: string }) {
  const provNorm = params.provider.trim().toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
  const res = await fetch(
    `${WORKER_SAM_API_BASE}/v1/wallets/${provNorm}/${encodeURIComponent(params.identifier)}/transactions?direction=in`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${params.token}`, Accept: 'application/json' },
    }
  );
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok) {
    const obj = payload && !Array.isArray(payload) ? payload : {};
    throw new Error(mapWorkerSamApiError(obj.code ?? obj.errorCode, res.status, String(obj.message || obj.error || '')));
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
    .map((t) => ({
      id: String(t.id ?? t.txId ?? t.transactionId ?? '').trim(),
      transactionRef: String(t.transactionRef ?? t.reference ?? t.ref ?? t.txRef ?? t.id ?? t.txId ?? '').trim(),
      amount: Number(t.amount ?? t.paidAmount ?? t.value ?? 0) || 0,
      currency: String(t.currency ?? '').trim().toUpperCase(),
      direction: String(t.direction ?? t.type ?? 'in').trim().toLowerCase(),
      status: String(t.status ?? 'completed').trim().toLowerCase(),
      raw: t,
    }));
}

function findWorkerMatchingSamTransaction(
  txs: Array<{ id: string; transactionRef: string; amount: number; currency: string; direction: string; status: string; raw: Record<string, unknown> }>,
  referenceCode: string,
  expectedAmount: number,
  expectedCurrency: string
) {
  const targetRef = String(referenceCode || '').trim().toLowerCase();
  if (!targetRef) return null;
  const expCurr = String(expectedCurrency || '').trim().toUpperCase();
  for (const tx of txs) {
    const candidates = [tx.id, tx.transactionRef, String(tx.raw.txId || ''), String(tx.raw.reference_code || ''), String(tx.raw.ref || '')]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!candidates.includes(targetRef)) continue;
    if (tx.direction && tx.direction !== 'in' && tx.direction !== 'incoming' && tx.direction !== 'credit') continue;
    if (['failed', 'rejected', 'cancelled', 'canceled', 'expired'].includes(tx.status)) continue;
    if (expCurr && tx.currency && tx.currency !== expCurr) continue;
    if (expectedAmount > 0 && tx.amount + 0.01 < expectedAmount) continue;
    return tx;
  }
  return null;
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
      amount_usd: number;
      discount_applied_usd?: number;
      status: string;
      wallet_tx_id?: number | null;
      payment_method?: string;
    }>();
  if (!dep || dep.status !== 'pending') {
    return { ok: false, alreadyProcessed: Boolean(dep && dep.status !== 'pending') };
  }
  if (params.samTxId) {
    const dup = await env.DB.prepare("SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' AND id != ? LIMIT 1")
      .bind(params.samTxId, dep.id)
      .first<{ id: number }>();
    if (dup) return { ok: false, duplicateTx: true };
  }

  const totalCreditUsd = Number((Number(dep.amount_usd || 0) + Math.max(0, Number(dep.discount_applied_usd || 0))).toFixed(4));
  const depUpd = await env.DB.prepare(
    `UPDATE deposits
     SET status = 'approved',
         sam_tx_id = CASE WHEN ? != '' THEN ? ELSE sam_tx_id END,
         sam_status = CASE WHEN ? != '' THEN ? ELSE sam_status END,
         reviewed_at = datetime('now')
     WHERE id = ? AND status = 'pending'`
  )
    .bind(params.samTxId || '', params.samTxId || '', params.samStatus || 'paid', params.samStatus || 'paid', dep.id)
    .run();
  if (Number(depUpd.meta?.changes || 0) !== 1) {
    return { ok: false, alreadyProcessed: true };
  }

  if (dep.wallet_tx_id) {
    await env.DB.prepare(
      `UPDATE wallet_transactions
       SET status = 'approved',
           sam_tx_id = CASE WHEN ? != '' THEN ? ELSE sam_tx_id END,
           sam_status = CASE WHEN ? != '' THEN ? ELSE sam_status END
       WHERE id = ? AND status = 'pending'`
    )
      .bind(params.samTxId || '', params.samTxId || '', params.samStatus || 'paid', params.samStatus || 'paid', dep.wallet_tx_id)
      .run();
  }

  if (totalCreditUsd > 0) {
    await creditWorkerUserWalletWithDebtSettlement(env, dep.user_id, totalCreditUsd);
  }

  await env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)')
    .bind(
      dep.user_id,
      'تمت إضافة الرصيد تلقائياً ✅',
      `تم التحقق التلقائي من عملية الإيداع عبر (${dep.payment_method || 'Sam API'}) وإضافة $${totalCreditUsd.toFixed(2)} إلى محفظتك.${params.noteSuffix ? ` ${params.noteSuffix}` : ''}`
    )
    .run();

  return { ok: true, depositId: dep.id, userId: dep.user_id, totalCreditUsd };
}

function isDummyWorkerProvider(prov: { name?: string | null; api_url?: string | null }): boolean {
  const url = String(prov.api_url || '').toLowerCase();
  const name = String(prov.name || '').trim();
  return url.includes('example-provider.invalid') || name === 'ExtraGlobal Fulfillment API';
}

function resolveWorkerProviderClientApiRoot(apiUrl: string): string {
  let clean = String(apiUrl || '').trim().replace(/\/+$/, '');
  clean = clean.replace(
    /\/client\/api(?:\/(?:products|profile|check|content(?:\/[^/?#]*)?|newOrder.*))?$/i,
    ''
  );
  if (clean.endsWith('/v1/orders')) {
    return clean.slice(0, -'/v1/orders'.length);
  }
  return clean;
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

function normalizeWorkerCatalogItems(rawPayload: unknown, baseRoot = '') {
  const rawArr = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload && typeof rawPayload === 'object' && Array.isArray((rawPayload as Record<string, unknown>).products)
      ? ((rawPayload as Record<string, unknown>).products as unknown[])
      : rawPayload && typeof rawPayload === 'object' && Array.isArray((rawPayload as Record<string, unknown>).data)
        ? ((rawPayload as Record<string, unknown>).data as unknown[])
        : rawPayload && typeof rawPayload === 'object' && Array.isArray((rawPayload as Record<string, unknown>).items)
          ? ((rawPayload as Record<string, unknown>).items as unknown[])
          : [];
  return rawArr
    .map((r) => {
      if (!r || typeof r !== 'object') return null;
      const item = r as Record<string, unknown>;
      const code = String(item.id ?? item.product_id ?? item.code ?? '').trim().slice(0, 120);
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
        item.image_url ?? item.image ?? item.icon ?? item.category_img ?? '',
        baseRoot
      );
      const params = Array.isArray(item.params)
        ? item.params.map((p) => (typeof p === 'string' ? p.trim() : String((p as Record<string, unknown>)?.key || '').trim())).filter(Boolean)
        : [];
      let minQty = Math.max(1, Math.floor(Number(item.min_qty ?? item.min ?? 1) || 1));
      let maxQty = Math.max(minQty, Math.floor(Number(item.max_qty ?? item.max ?? 100) || 100));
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
          const nums = rawQv.map(Number).filter((n) => Number.isFinite(n) && n > 0);
          if (nums.length > 0) {
            minQty = Math.max(1, Math.floor(Math.min(...nums)));
            maxQty = Math.max(minQty, Math.ceil(Math.max(...nums)));
          }
        } else if (typeof rawQv === 'object') {
          const qObj = rawQv as Record<string, unknown>;
          qtyValuesJson = JSON.stringify(qObj);
          minQty = Math.max(1, Math.floor(Number(qObj.min ?? qObj.min_qty ?? minQty) || 1));
          maxQty = Math.max(minQty, Math.floor(Number(qObj.max ?? qObj.max_qty ?? maxQty) || 100));
        }
      }
      const priceVal = Math.max(0, Number(item.price ?? item.base_price ?? item.price_usd ?? 0) || 0);
      const basePriceVal = Math.max(0, Number(item.base_price ?? priceVal) || 0);
      return {
        provider_product_code: code,
        name: nameAr,
        name_ar: nameAr,
        name_en: nameEn,
        category_name: String(item.category_name ?? item.category ?? '').trim(),
        price: priceVal,
        base_price: basePriceVal,
        min_qty: minQty,
        max_qty: maxQty,
        qty_values: rawQv ?? null,
        qty_values_json: qtyValuesJson,
        provider_product_type: String(item.product_type ?? item.type ?? '').trim().slice(0, 60),
        parent_external_id: String(item.parent_id ?? item.category_id ?? '').trim().slice(0, 120),
        is_available: isAvail,
        image_url: imageUrl,
        params,
        description: String(item.description_ar ?? item.description ?? '').trim(),
      };
    })
    .filter((v): v is NonNullable<typeof v> => Boolean(v));
}

async function fetchWorkerProviderCatalog(
  prov: { name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string },
  opts?: { productsId?: string; baseOnly?: boolean }
) {
  if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح`);
  }
  const baseRoot = resolveWorkerProviderClientApiRoot(prov.api_url);
  const targetUrl = new URL(`${baseRoot}/client/api/products`);
  if (opts?.productsId && String(opts.productsId).trim()) {
    targetUrl.searchParams.set('products_id', String(opts.productsId).trim());
  }
  if (opts?.baseOnly) {
    targetUrl.searchParams.set('base', '1');
  }
  const authReq = await buildWorkerProviderAuthRequest(prov, targetUrl, 'GET');
  const res = await fetch(authReq.url, { headers: authReq.headers });
  const payload = await res.json().catch(() => null);
  const statusUpper =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? String((payload as Record<string, unknown>).status || '').trim().toUpperCase()
      : '';
  if (!res.ok || !payload || statusUpper === 'ERROR') {
    const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
    const translated = translateWorkerProviderError(obj.code ?? obj.error_code ?? '', String(obj.message || obj.error || ''), prov.provider_type);
    throw new Error(translated || `تعذر جلب المنتجات من ${prov.name} (HTTP ${res.status})`);
  }
  return normalizeWorkerCatalogItems(payload, baseRoot);
}

async function fetchWorkerProviderContent(
  prov: { name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string },
  categoryId: string | number = 0
) {
  if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح`);
  }
  const baseRoot = resolveWorkerProviderClientApiRoot(prov.api_url);
  const safeCatId = encodeURIComponent(String(categoryId ?? '0').trim() || '0');
  const targetUrl = new URL(`${baseRoot}/client/api/content/${safeCatId}`);
  const authReq = await buildWorkerProviderAuthRequest(prov, targetUrl, 'GET');
  const res = await fetch(authReq.url, { headers: authReq.headers });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  const statusUpper =
    payload && !Array.isArray(payload) && typeof payload === 'object'
      ? String(payload.status || '').trim().toUpperCase()
      : '';
  if (!res.ok || !payload || statusUpper === 'ERROR') {
    const obj = payload && !Array.isArray(payload) && typeof payload === 'object' ? payload : {};
    const translated = translateWorkerProviderError(obj.code ?? obj.error_code ?? '', String(obj.message || obj.error || ''), prov.provider_type);
    throw new Error(translated || `تعذر جلب تصنيفات ومحتوى ${prov.name} (HTTP ${res.status})`);
  }
  let rawCats: unknown[] = [];
  let rawProds: unknown = [];
  if (Array.isArray(payload)) {
    rawProds = payload;
  } else if (typeof payload === 'object') {
    const dataNode =
      payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
        ? (payload.data as Record<string, unknown>)
        : payload;
    if (Array.isArray(dataNode.categories)) rawCats = dataNode.categories;
    else if (Array.isArray(payload.categories)) rawCats = payload.categories;
    if (Array.isArray(dataNode.products)) rawProds = dataNode.products;
    else if (Array.isArray(payload.products)) rawProds = payload.products;
    else if (Array.isArray(payload.data)) {
      const arr = payload.data as Array<Record<string, unknown>>;
      rawCats = arr.filter((x) => x && typeof x === 'object' && (String(x.type || '').toLowerCase() === 'category' || (!Object.prototype.hasOwnProperty.call(x, 'price') && x.name)));
      rawProds = arr.filter((x) => x && typeof x === 'object' && String(x.type || '').toLowerCase() !== 'category' && Object.prototype.hasOwnProperty.call(x, 'price'));
    }
  }
  const categories = rawCats
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => ({
      id: String(c.id ?? c.category_id ?? '').trim(),
      name: String(c.name_ar ?? c.name ?? c.title ?? '').trim(),
      parent_id: String(c.parent_id ?? categoryId ?? '0').trim(),
      image_url: resolveWorkerProviderAssetUrl(c.image_url ?? c.image ?? c.icon ?? c.category_img ?? '', baseRoot),
    }))
    .filter((c) => c.id && c.name);
  const products = normalizeWorkerCatalogItems(rawProds, baseRoot);
  return { categories, products };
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
  if (isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح`);
  }
  if (!hasWorkerProviderAuthCredentials(prov)) {
    throw new Error(`يرجى إدخال بيانات المصادقة / API Token للمزود (${prov.name}) وحفظه أولاً`);
  }
  const baseRoot = resolveWorkerProviderClientApiRoot(prov.api_url);
  const targetUrl = new URL(`${baseRoot}/client/api/profile`);
  const authReq = await buildWorkerProviderAuthRequest(prov, targetUrl, 'GET');
  const res = await fetch(authReq.url, { headers: authReq.headers });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const statusUpper = String(payload?.status || '').trim().toUpperCase();
  if (!res.ok || !payload || statusUpper === 'ERROR' || payload.ok === false) {
    const rawErr = payload && typeof payload === 'object' ? String(payload.message || payload.error || '') : '';
    const errCode = payload && typeof payload === 'object' ? (payload.code ?? payload.error_code ?? '') : '';
    const translated = translateWorkerProviderError(errCode, rawErr, prov.provider_type);
    throw new Error(translated || `تعذر جلب معلومات المزود ${prov.name} (HTTP ${res.status})`);
  }
  const rawUser = payload.user ?? null;
  let userDisplay = '';
  let email = '';
  if (typeof rawUser === 'string') {
    userDisplay = rawUser.trim();
    if (userDisplay.includes('@')) email = userDisplay;
  } else if (rawUser && typeof rawUser === 'object') {
    const uObj = rawUser as Record<string, unknown>;
    email = String(uObj.email || payload.email || '').trim();
    userDisplay = String(
      uObj.full_name || uObj.name || uObj.username || uObj.email || (uObj.id !== undefined ? `#${uObj.id}` : '')
    ).trim();
  } else {
    email = String(payload.email || '').trim();
    userDisplay = String(payload.username || payload.name || email || '').trim();
  }
  const rawBal = Number(payload.balance ?? payload.balance_usd ?? 0);
  const fetchedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  return {
    status: String(payload.status || 'OK').trim() || 'OK',
    balance: Number.isFinite(rawBal) ? rawBal : 0,
    currency: String(payload.currency || 'USD').trim() || 'USD',
    user_display: userDisplay,
    email,
    raw_user: rawUser,
    fetched_at: fetchedAt,
    ok: true,
  };
}

async function refundWorkerOrderAtomically(
  env: Env,
  orderId: number,
  providerStatus: string,
  extOrderId: string,
  replayApi: string,
  rejectNote: string,
  elapsedSec?: number,
  providerErrorCode = ''
): Promise<void> {
  const curOrd = await env.DB.prepare(
    'SELECT id, user_id, order_code, status, total_price_usd FROM orders WHERE id = ?'
  )
    .bind(orderId)
    .first<{ id: number; user_id: number; order_code: string; status: string; total_price_usd: number }>();

  if (!curOrd || curOrd.status === 'rejected' || curOrd.status === 'completed') return;

  const upd = await env.DB.prepare(
    `UPDATE orders
     SET status = 'rejected',
         provider_status = ?,
         provider_error_code = CASE WHEN ? != '' THEN ? ELSE provider_error_code END,
         replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
         api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
         response_time_sec = COALESCE(?, response_time_sec),
         admin_note = ?,
         provider_last_checked_at = datetime('now')
     WHERE id = ? AND status IN ('pending', 'processing')`
  )
    .bind(
      providerStatus,
      providerErrorCode,
      providerErrorCode,
      replayApi,
      replayApi,
      extOrderId,
      extOrderId,
      typeof elapsedSec === 'number' ? elapsedSec : null,
      rejectNote.slice(0, 400),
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
    const baseRoot = resolveWorkerProviderClientApiRoot(prov.api_url);
    const useClientApi =
      Boolean(ord.provider_product_code) && !prov.api_url.trim().replace(/\/$/, '').endsWith('/v1/orders');

    let res: Response;
    if (useClientApi && ord.provider_product_code) {
      const target = new URL(
        `${baseRoot}/client/api/newOrder/${encodeURIComponent(ord.provider_product_code)}/params`
      );
      target.searchParams.set('qty', String(ord.quantity));
      const pid = String(inputs.playerId ?? inputs.player_id ?? inputs.uid ?? '').trim();
      if (pid) target.searchParams.set('playerId', pid);
      const anyKey = String(inputs.anyKey ?? inputs.zone_id ?? inputs.server ?? '').trim();
      if (anyKey) target.searchParams.set('anyKey', anyKey);
      for (const [k, v] of Object.entries(inputs)) {
        if (['playerId', 'player_id', 'uid', 'anyKey', 'zone_id', 'server', 'qty', 'order_uuid', 'token', 'api-token'].includes(k)) {
          continue;
        }
        if (String(v ?? '').trim()) target.searchParams.set(k, String(v).trim());
      }
      target.searchParams.set('order_uuid', effectiveUuid);
      const authReq = await buildWorkerProviderAuthRequest(prov, target, 'GET');
      res = await fetch(authReq.url, { method: 'GET', headers: authReq.headers });
    } else {
      const target = new URL(prov.api_url);
      const authReq = await buildWorkerProviderAuthRequest(prov, target, 'POST', {
        order_code: ord.order_code,
        order_uuid: effectiveUuid,
        product_code: ord.provider_product_code || ord.product_name_en,
        quantity: ord.quantity,
        inputs,
      });
      res = await fetch(authReq.url, { method: 'POST', headers: authReq.headers, body: authReq.body });
    }

    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const raw = (await res.json().catch(() => ({}))) as Record<string, any>;
    const inner = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
    const extOrderId = String(inner.order_id || raw.order_id || raw.id || `PRV-${ord.order_code}`).slice(0, 120);
    const replayApi = String(inner.replay_api ?? raw.replay_api ?? inner.reply ?? '').trim().slice(0, 500);
    const mappedRemote = normalizeWorkerRemoteStatus(String(inner.status || raw.status || ''));
    const topUpper = String(raw.status || '').trim().toUpperCase();
    const errCode = String(raw.code ?? inner.code ?? raw.error_code ?? '').trim().slice(0, 32);

    if (
      topUpper === 'ERROR' ||
      raw.ok === false ||
      mappedRemote === 'reject' ||
      mappedRemote === 'fail' ||
      (!res.ok && res.status >= 400 && res.status < 500)
    ) {
      const fallbackErr = String(
        raw.message || raw.error || replayApi || `رفض/فشل تنفيذ الطلب لدى المزود (${prov.name}) وتم استرجاع الرصيد تلقائياً`
      );
      const rejectNote = translateWorkerProviderError(errCode, fallbackErr, prov.provider_type).slice(0, 400);
      await refundWorkerOrderAtomically(
        env,
        ord.id,
        mappedRemote === 'fail' ? 'fail' : 'reject',
        extOrderId,
        replayApi,
        rejectNote,
        elapsedSec,
        errCode
      );
      return;
    }

    const nextStatus = mappedRemote === 'done' ? 'completed' : 'processing';
    const provStatusVal = mappedRemote || (nextStatus === 'completed' ? 'done' : 'accept');
    const note = String(
      replayApi || raw.message || raw.note || (res.ok ? `تم الإرسال إلى المزود (${prov.name})` : `استجابة المزود (${res.status})`)
    ).slice(0, 400);

    await env.DB.prepare(
      `UPDATE orders
       SET status = ?, provider_status = ?,
           provider_error_code = CASE WHEN ? != '' THEN ? ELSE provider_error_code END,
           api_order_id = ?,
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
           response_time_sec = ?, admin_note = ?, provider_last_checked_at = datetime('now'),
           completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, datetime('now')) ELSE completed_at END
       WHERE id = ?`
    )
      .bind(nextStatus, provStatusVal, errCode, errCode, extOrderId, replayApi, replayApi, replayApi, replayApi, elapsedSec, note, nextStatus, ord.id)
      .run();
  } catch {
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    await env.DB.prepare(
      `UPDATE orders
       SET status = 'processing',
           provider_status = CASE WHEN provider_status = '' THEN 'wait' ELSE provider_status END,
           response_time_sec = ?, admin_note = ?, provider_last_checked_at = datetime('now')
       WHERE id = ? AND status = 'pending'`
    )
      .bind(elapsedSec, `تمت محاولة الإرسال التلقائي إلى المزود (${prov.name})`, ord.id)
      .run();
  }
}

async function syncWorkerProviderOrderStatus(env: Env, orderId: number, force = false): Promise<boolean> {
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
      created_at: string;
      response_time_sec: number;
      provider_id: number | null;
      prod_provider_id: number | null;
      provider_product_code: string;
      provider_last_checked_at: string;
    }>();
  if (!ord || (ord.status !== 'pending' && ord.status !== 'processing')) return false;
  const provId = ord.provider_id || ord.prod_provider_id;
  if (!provId || !ord.provider_product_code) return false;

  if (!force && ord.provider_last_checked_at) {
    const lastMs = Date.parse(`${ord.provider_last_checked_at.replace(' ', 'T')}Z`);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < 4000) return false;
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
  if (!prov || isDummyWorkerProvider(prov) || !isSafeWorkerExternalApiUrl(prov.api_url)) return false;
  if (!hasWorkerProviderAuthCredentials(prov)) return false;

  const baseRoot = resolveWorkerProviderClientApiRoot(prov.api_url);
  if (prov.api_url.trim().replace(/\/$/, '').endsWith('/v1/orders')) return false;

  const fetchCheck = async (param: string, useUuidFlag: boolean) => {
    const u = new URL(`${baseRoot}/client/api/check`);
    u.searchParams.set('orders', `[${param}]`);
    if (useUuidFlag) u.searchParams.set('uuid', '1');
    const authReq = await buildWorkerProviderAuthRequest(prov, u, 'GET');
    const r = await fetch(authReq.url, { method: 'GET', headers: authReq.headers });
    const payload = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r.ok || !payload) return [];
    if (Array.isArray(payload.data)) return payload.data as Array<Record<string, unknown>>;
    if (payload.data && typeof payload.data === 'object') return [payload.data as Record<string, unknown>];
    if (Array.isArray(payload)) return payload as Array<Record<string, unknown>>;
    return [];
  };

  try {
    let entries: Array<Record<string, unknown>> = [];
    if (ord.order_uuid) entries = await fetchCheck(ord.order_uuid, true);
    if (entries.length === 0 && ord.api_order_id && !ord.api_order_id.startsWith('PRV-')) {
      entries = await fetchCheck(ord.api_order_id, false);
    }
    if (entries.length === 0) {
      await env.DB.prepare("UPDATE orders SET provider_last_checked_at = datetime('now') WHERE id = ?").bind(ord.id).run();
      return false;
    }
    const match =
      entries.find(
        (e) =>
          (ord.order_uuid && String(e.order_uuid || '') === ord.order_uuid) ||
          (ord.api_order_id && String(e.order_id || '') === ord.api_order_id)
      ) || entries[0];

    const mapped = normalizeWorkerRemoteStatus(String(match.status || ''));
    if (!mapped) {
      await env.DB.prepare("UPDATE orders SET provider_last_checked_at = datetime('now') WHERE id = ?").bind(ord.id).run();
      return false;
    }

    const replayApi = String(match.replay_api ?? match.reply ?? match.code ?? '').trim().slice(0, 500);
    const extOrderId = String(match.order_id || ord.api_order_id || '').trim().slice(0, 120);
    const errCode = String(match.error_code ?? (mapped === 'reject' || mapped === 'fail' ? match.code ?? '' : '')).trim().slice(0, 32);

    if (mapped === 'reject' || mapped === 'fail') {
      const rawNote =
        replayApi ||
        String(match.message || match.note || '').trim() ||
        `تعذر/رُفض تنفيذ الطلب لدى المزود (${prov.name}: ${mapped}) وتم استرجاع الرصيد تلقائياً`;
      const rejectNote = translateWorkerProviderError(errCode, rawNote, prov.provider_type);
      await refundWorkerOrderAtomically(env, ord.id, mapped, extOrderId, replayApi, rejectNote, undefined, errCode);
      return true;
    }

    const ptypeCanonical = normalizeWorkerProviderType(prov.provider_type);
    const isCompletedOnAccept = (ptypeCanonical === 'ahminix' || ptypeCanonical === 'technorex') && mapped === 'accept';
    if (mapped === 'done' || isCompletedOnAccept) {
      const createdMs = Date.parse(`${ord.created_at.replace(' ', 'T')}Z`);
      const elapsedSec =
        Number(ord.response_time_sec || 0) > 0
          ? Number(ord.response_time_sec)
          : Number.isFinite(createdMs)
            ? Math.max(1, Math.round((Date.now() - createdMs) / 1000))
            : 2;
      const doneNote = replayApi || `تم التنفيذ بنجاح عبر المزود (${prov.name}) ✅`;
      await env.DB.prepare(
        `UPDATE orders
         SET status = 'completed', provider_status = ?,
             replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
             redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
             api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
             admin_note = CASE WHEN ? != '' THEN ? ELSE admin_note END,
             response_time_sec = ?, provider_last_checked_at = datetime('now'),
             completed_at = COALESCE(completed_at, datetime('now'))
         WHERE id = ? AND status IN ('pending', 'processing')`
      )
        .bind(mapped, replayApi, replayApi, replayApi, replayApi, extOrderId, extOrderId, doneNote, doneNote, elapsedSec, ord.id)
        .run();
      return true;
    }

    await env.DB.prepare(
      `UPDATE orders
       SET status = 'processing', provider_status = ?,
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
           api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
           provider_last_checked_at = datetime('now')
       WHERE id = ? AND status IN ('pending', 'processing')`
    )
      .bind(mapped, replayApi, replayApi, replayApi, replayApi, extOrderId, extOrderId, ord.id)
      .run();
    return true;
  } catch {
    return false;
  }
}

async function syncWorkerOpenProviderOrders(
  env: Env,
  options?: { userId?: number; limit?: number }
): Promise<void> {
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

  if (!res.results.length) return;
  await Promise.allSettled(res.results.map((r) => syncWorkerProviderOrderStatus(env, r.id, false)));
}

function isValidHexColor(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

const DEFAULT_THEME_COLORS = {
  primary: '#881337',
  accent: '#BE123C',
  balance: '#059669',
  background: '#FFF1F2',
  surface: '#FFFFFF',
  card: '#FFF8F9',
  border: '#FECDD3',
  outline: '#E11D48',
  text: '#0F172A',
  muted_text: '#475569',
  button_bg: '#BE123C',
  button_text: '#FFFFFF',
  category_title: '#4C0519',
  product_title: '#4C0519',
  product_price: '#9F1239',
  spinner_arc: '#BE123C',
  spinner_gem: '#E11D48',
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
    site_logo_url: '',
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
  const secret = env.SESSION_SECRET || 'josef-card-default-session-hmac';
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
    const secret = env.SESSION_SECRET || 'josef-card-default-session-hmac';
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

  // Idempotent one-time owner transfer and store name branding migration
  const rebrandFlag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'jozef_card_rebrand_v3' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);

  const ownerFlag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'jozef_card_owner_v3' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);

  const cherryFlag = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'cherry_red_theme_v1' LIMIT 1"
  )
    .first<{ value: string }>()
    .catch(() => null);

  if (rebrandFlag?.value === '1' && ownerFlag?.value === '1' && cherryFlag?.value === '1') {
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

  // 3. Update store_name and seeded brand texts without altering theme/layout
  if (rebrandFlag?.value !== '1') {
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD')
       ON CONFLICT(key) DO UPDATE SET value = 'JOZEF CARD'
       WHERE trim(settings.value) = '' OR lower(trim(settings.value)) IN ('extra store', 'jozef card', 'antwan-card')`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE settings SET value = ?
       WHERE key = 'theme_colors_json' AND upper(value) LIKE '%#0F2A56%'`
    )
      .bind(JSON.stringify(DEFAULT_THEME_COLORS))
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE settings SET value = replace(replace(replace(value, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE key IN ('order_messages_json', 'welcome_config_json', 'about_ar', 'about_en', 'payment_methods')
         AND (lower(value) LIKE '%antwan-card%' OR value LIKE '%Extra Store%')`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE notifications
       SET title = replace(replace(replace(title, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
           message = replace(replace(replace(message, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE lower(title) LIKE '%antwan-card%' OR lower(message) LIKE '%antwan-card%' OR title LIKE '%Extra Store%' OR message LIKE '%Extra Store%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE news_ticker
       SET text_ar = replace(replace(replace(text_ar, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
           text_en = replace(replace(replace(text_en, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE lower(text_ar) LIKE '%antwan-card%' OR lower(text_en) LIKE '%antwan-card%' OR text_ar LIKE '%Extra Store%' OR text_en LIKE '%Extra Store%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      `UPDATE sliders
       SET title_ar = replace(replace(replace(title_ar, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD'),
           title_en = replace(replace(replace(title_en, 'antwan-card', 'JOZEF CARD'), 'Antwan-card', 'JOZEF CARD'), 'Extra Store', 'JOZEF CARD')
       WHERE lower(title_ar) LIKE '%antwan-card%' OR lower(title_en) LIKE '%antwan-card%' OR title_ar LIKE '%Extra Store%' OR title_en LIKE '%Extra Store%'`
    )
      .run()
      .catch(() => null);

    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('jozef_card_rebrand_v3', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    )
      .run()
      .catch(() => null);
  }

  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('jozef_card_owner_v3', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
    .run()
    .catch(() => null);

  if (cherryFlag?.value !== '1') {
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('theme_colors_json', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE trim(settings.value) = '' OR upper(settings.value) LIKE '%#312E81%' OR upper(settings.value) LIKE '%#0F2A56%'`
    )
      .bind(JSON.stringify(DEFAULT_THEME_COLORS))
      .run()
      .catch(() => null);

    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('cherry_red_theme_v1', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    )
      .run()
      .catch(() => null);
  }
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
    await ensureWorkerTableColumn(env, 'users', 'debit_balance_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'debit_enabled', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'users', 'debit_limit_usd', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'vip_tier_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'users', 'discount_percent', 'REAL NOT NULL DEFAULT 0.0');
    await ensureWorkerTableColumn(env, 'users', 'referral_code', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'users', 'referred_by_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'users', 'preferred_currency', "TEXT NOT NULL DEFAULT 'USD'");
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

    await ensureWorkerTableColumn(env, 'products', 'provider_product_type', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'products', 'qty_values_json', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'products', 'parent_external_id', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'products', 'is_visible', 'INTEGER NOT NULL DEFAULT 1');
    await ensureWorkerTableColumn(env, 'products', 'is_available', 'INTEGER NOT NULL DEFAULT 1');

    await ensureWorkerTableColumn(env, 'orders', 'order_source', "TEXT NOT NULL DEFAULT 'web'");
    await ensureWorkerTableColumn(env, 'orders', 'order_uuid', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_status', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_error_code', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'replay_api', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_last_checked_at', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'orders', 'provider_resend_count', 'INTEGER NOT NULL DEFAULT 0');
    await ensureWorkerTableColumn(env, 'orders', 'last_resent_at', 'TEXT');
    await ensureWorkerTableColumn(env, 'orders', 'completed_at', 'TEXT');

    for (const tbl of ['payment_methods', 'deposit_methods']) {
      await ensureWorkerTableColumn(env, tbl, 'deposit_type', "TEXT NOT NULL DEFAULT 'manual'");
      await ensureWorkerTableColumn(env, tbl, 'currency_code', "TEXT NOT NULL DEFAULT 'USD'");
      await ensureWorkerTableColumn(env, tbl, 'sam_api_token', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_wallet_id', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_provider', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_verify_mode', "TEXT NOT NULL DEFAULT 'both'");
    }

    for (const tbl of ['deposits', 'wallet_transactions']) {
      await ensureWorkerTableColumn(env, tbl, 'deposit_currency', "TEXT NOT NULL DEFAULT 'USD'");
      await ensureWorkerTableColumn(env, tbl, 'local_amount', 'REAL NOT NULL DEFAULT 0.0');
      await ensureWorkerTableColumn(env, tbl, 'exchange_rate_used', 'REAL NOT NULL DEFAULT 1.0');
      await ensureWorkerTableColumn(env, tbl, 'sam_invoice_id', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_pay_url', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_tx_id', "TEXT NOT NULL DEFAULT ''");
      await ensureWorkerTableColumn(env, tbl, 'sam_status', "TEXT NOT NULL DEFAULT ''");
    }

    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_deposits_sam_invoice ON deposits(sam_invoice_id)').run().catch(() => null);
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_deposits_sam_tx ON deposits(sam_tx_id)').run().catch(() => null);

    await ensureWorkerTableColumn(env, 'wallet_transactions', 'rejection_reason', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'deposit_id', 'INTEGER');
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'proof_url', "TEXT NOT NULL DEFAULT ''");
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'custom_fields_json', "TEXT NOT NULL DEFAULT '{}'");
    await ensureWorkerTableColumn(env, 'wallet_transactions', 'discount_applied_usd', 'REAL NOT NULL DEFAULT 0.0');

    await env.DB.prepare("UPDATE currencies SET decimals = 0 WHERE upper(code) IN ('SYP', 'SYP_ADMIN', '.SYP', 'IQD', '.IQD', 'YER') AND decimals > 0").run().catch(() => null);

    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('store_name', 'JOZEF CARD')").run().catch(() => null);
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('default_theme', 'light')").run().catch(() => null);
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('home_columns', '4')").run().catch(() => null);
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
        color: { dark: '#881337', light: '#FFFFFF' },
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
            'SELECT COUNT(*) as cnt FROM notifications WHERE (user_id IS NULL OR user_id = ?) AND is_read = 0'
          )
            .bind(sessionUser.id)
            .first<{ cnt: number }>()
        : { cnt: 0 };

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

      const safeMethods = pmRes.results.map((m) => sanitizeWorkerDepositMethodForClient(m as Record<string, unknown>));

      return jsonResponse({
        store_name: String(settings.store_name || 'JOZEF CARD'),
        settings,
        sliders: slidersRes.results,
        categories: categoriesRes.results,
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
      const res = await env.DB.prepare(
        'SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
      ).all();
      return jsonResponse({ categories: res.results });
    }

    if (url.pathname === '/api/products' && request.method === 'GET') {
      const sessionUser = await resolveSessionUser(request, env);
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
        return {
          ...row,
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
      await syncWorkerProviderOrderStatus(env, orderId, true).catch(() => null);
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
        'SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 250'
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
         WHERE d.user_id = ?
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
      const paymentMethodId = Number(body.deposit_method_id || body.payment_method_id || 0);
      let paymentMethod = String(body.payment_method || '').trim().slice(0, 120);
      let referenceCode = String(body.reference_code || '').trim().slice(0, 120);
      const note = String(body.note || '').trim().slice(0, 300);
      const proofUrl = String(body.proof_url || '').trim();
      const customFieldsRaw =
        body.custom_fields && typeof body.custom_fields === 'object' ? (body.custom_fields as Record<string, unknown>) : {};

      let methodRow: Record<string, unknown> | null = null;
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
      const rawLocalAmount = body.local_amount !== undefined ? Number(body.local_amount) : 0;
      const rawAmountUsd = Number(body.amount_usd ?? body.amount ?? 0);
      let localAmount = 0;
      let amountUsd = 0;
      if (Number.isFinite(rawLocalAmount) && rawLocalAmount > 0) {
        localAmount = rawLocalAmount;
        amountUsd = Number((localAmount / rateUsed).toFixed(4));
      } else {
        amountUsd = rawAmountUsd;
        localAmount = Number((amountUsd * rateUsed).toFixed(2));
      }

      let discountAppliedUsd = 0;
      const cleanedCustomFields: Record<string, string> = {};
      const isAutomatic = String(methodRow?.deposit_type || 'manual') === 'automatic';
      const samMode = String(body.sam_mode || body.mode || (referenceCode ? 'transaction' : 'invoice')).trim().toLowerCase();

      if (methodRow) {
        const minAmt = Number(methodRow.min_amount_usd || 0.01);
        const maxAmt = Math.max(minAmt, Number(methodRow.max_amount_usd || 50000));
        if (!Number.isFinite(amountUsd) || amountUsd < minAmt || amountUsd > maxAmt) {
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
        if (methodRow.discount_enabled && Number(methodRow.discount_percent || 0) > 0) {
          discountAppliedUsd = Number(((amountUsd * Number(methodRow.discount_percent || 0)) / 100).toFixed(4));
        }
      } else if (!Number.isFinite(amountUsd) || amountUsd < 0.01 || amountUsd > 50000) {
        return jsonResponse({ error: 'المبلغ يجب أن يكون بين 0.01$ و 50,000$' }, 400);
      }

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
      const cleanAmount = Number(amountUsd.toFixed(4));

      if (isAutomatic && methodRow) {
        const samToken = String(methodRow.sam_api_token || '').trim();
        const samProvider = String(methodRow.sam_provider || 'shamcash').trim().toLowerCase() || 'shamcash';
        const samIdentifier = getWorkerSamMethodIdentifier(methodRow);
        const verifyMode = String(methodRow.sam_verify_mode || 'both').trim().toLowerCase();

        if (!samToken || !samIdentifier) {
          return jsonResponse({ error: 'إعدادات Sam API (التوكن أو معرف المحفظة) غير مكتملة لهذه الوسيلة' }, 400);
        }

        if (samMode === 'transaction') {
          if (verifyMode === 'invoice') {
            return jsonResponse({ error: 'هذه الوسيلة مخصصة للدفع عبر رابط الفاتورة فقط' }, 400);
          }
          if (!referenceCode) {
            return jsonResponse({ error: 'يرجى إدخال رقم العملية / المرجع للتحقق التلقائي' }, 400);
          }
          const existingApproved = await env.DB.prepare(
            "SELECT id FROM deposits WHERE (sam_tx_id = ? OR (reference_code = ? AND deposit_method_id = ?)) AND status = 'approved' LIMIT 1"
          )
            .bind(referenceCode, referenceCode, paymentMethodId)
            .first<{ id: number }>();
          if (existingApproved) {
            return jsonResponse({ error: 'تم التحقق من رقم العملية هذا واستخدامه مسبقاً' }, 409);
          }

          try {
            const txs = await fetchWorkerSamIncomingTransactions({
              token: samToken,
              provider: samProvider,
              identifier: samIdentifier,
            });
            const matched = findWorkerMatchingSamTransaction(txs, referenceCode, localAmount, depositCurrency);
            if (!matched) {
              return jsonResponse(
                {
                  error: `لم يتم العثور على حوالة واردة مطابقة للرقم (${referenceCode}) بمبلغ ${localAmount} ${depositCurrency}. تأكد من إتمام التحويل وأعد المحاولة.`,
                },
                400
              );
            }

            const finalTxId = matched.id || matched.transactionRef || referenceCode;
            const dupTx = await env.DB.prepare("SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' LIMIT 1")
              .bind(finalTxId)
              .first<{ id: number }>();
            if (dupTx) {
              return jsonResponse({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' }, 409);
            }

            const totalCreditUsd = Number((cleanAmount + Math.max(0, discountAppliedUsd)).toFixed(4));
            const depIns = await env.DB.prepare(
              `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status, reviewed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, 'approved', datetime('now'))`
            )
              .bind(
                sessionUser.id,
                paymentMethodId,
                paymentMethod,
                cleanAmount,
                depositCurrency,
                localAmount,
                rateUsed,
                finalTxId,
                referenceCode,
                note || 'تحقق تلقائي عبر Sam API',
                proofUrl,
                customFieldsJson,
                discountAppliedUsd
              )
              .run();
            const depositId = Number(depIns.meta?.last_row_id || 0);

            const txIns = await env.DB.prepare(
              `INSERT INTO wallet_transactions (user_id, type, amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
               VALUES (?, 'deposit', ?, ?, ?, ?, ?, 'paid', ?, ?, 'approved', ?, ?, ?, ?, ?)`
            )
              .bind(
                sessionUser.id,
                cleanAmount,
                depositCurrency,
                localAmount,
                rateUsed,
                finalTxId,
                paymentMethod,
                referenceCode,
                note || 'تحقق تلقائي عبر Sam API',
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

            await creditWorkerUserWalletWithDebtSettlement(env, sessionUser.id, totalCreditUsd);
            await env.DB.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)')
              .bind(
                sessionUser.id,
                'تم شحن المحفظة تلقائياً ✅',
                `تم تأكيد الحوالة (${referenceCode}) عبر ${paymentMethod} وإضافة $${totalCreditUsd.toFixed(2)} إلى رصيدك فوراً.`
              )
              .run();

            const tx = await env.DB.prepare('SELECT * FROM wallet_transactions WHERE id = ?').bind(txId).first();
            const deposit = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
            const updatedUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?')
              .bind(sessionUser.id)
              .first<WorkerUserRow>();
            return jsonResponse(
              {
                ok: true,
                verified: true,
                transaction: tx,
                deposit,
                user: updatedUser ? await sanitizeWorkerUser(updatedUser, env) : undefined,
              },
              201
            );
          } catch (err) {
            return jsonResponse({ error: (err as Error).message || 'تعذر التحقق التلقائي عبر Sam API' }, 400);
          }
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
            `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_invoice_id, sam_pay_url, sam_status, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
          )
            .bind(
              sessionUser.id,
              paymentMethodId,
              paymentMethod,
              cleanAmount,
              depositCurrency,
              localAmount,
              rateUsed,
              invoice.invoiceId,
              invoice.payUrl,
              invoice.status || 'pending',
              referenceCode,
              note || 'فاتورة دفع تلقائي Sam API',
              proofUrl,
              customFieldsJson,
              discountAppliedUsd
            )
            .run();
          const depositId = Number(depIns.meta?.last_row_id || 0);

          const txIns = await env.DB.prepare(
            `INSERT INTO wallet_transactions (user_id, type, amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_invoice_id, sam_pay_url, sam_status, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
             VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
          )
            .bind(
              sessionUser.id,
              cleanAmount,
              depositCurrency,
              localAmount,
              rateUsed,
              invoice.invoiceId,
              invoice.payUrl,
              invoice.status || 'pending',
              paymentMethod,
              referenceCode,
              note || 'فاتورة دفع تلقائي Sam API',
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
        } catch (err) {
          return jsonResponse({ error: (err as Error).message || 'تعذر إنشاء فاتورة Sam API' }, 400);
        }
      }

      if (!paymentMethod || !referenceCode) {
        return jsonResponse({ error: 'يرجى تحديد طريقة الدفع وإدخال رقم المرجع / الحوالة' }, 400);
      }

      const depIns = await env.DB.prepare(
        `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, deposit_currency, local_amount, exchange_rate_used, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
        .bind(
          sessionUser.id,
          paymentMethodId > 0 ? paymentMethodId : null,
          paymentMethod,
          cleanAmount,
          depositCurrency,
          localAmount,
          rateUsed,
          referenceCode,
          note,
          proofUrl,
          customFieldsJson,
          discountAppliedUsd
        )
        .run();
      const depositId = Number(depIns.meta?.last_row_id || 0);

      const txIns = await env.DB.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, deposit_currency, local_amount, exchange_rate_used, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
         VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
      )
        .bind(
          sessionUser.id,
          cleanAmount,
          depositCurrency,
          localAmount,
          rateUsed,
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

    const depositVerifyMatch = /^\/api\/deposits\/(\d+)\/verify$/.exec(url.pathname);
    if (depositVerifyMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      const depositId = Number(depositVerifyMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const transactionRef = String(body.transactionRef ?? body.reference_code ?? '').trim().slice(0, 120);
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
      const samToken = String(methodRow?.sam_api_token || '').trim();
      if (!invoiceId) return jsonResponse({ error: 'هذا الإيداع لا يرتبط بفاتورة Sam API قابلة للتحقق' }, 400);

      try {
        const check = await verifyWorkerSamInvoice({ token: samToken, invoiceId, transactionRef });
        if (!check.paid) {
          return jsonResponse({ error: 'لم يتم تأكيد سداد الفاتورة بعد، يرجى التأكد من رقم العملية والمحاولة مجدداً' }, 400);
        }
        const result = await approveWorkerPendingDepositAtomically(env, {
          depositId,
          samTxId: check.transactionRef || transactionRef,
          samStatus: check.status || 'paid',
        });
        if (result.duplicateTx) {
          return jsonResponse({ error: 'تم استخدام رقم الحوالة هذا في عملية إيداع سابقة' }, 409);
        }
        const updatedDep = await env.DB.prepare('SELECT * FROM deposits WHERE id = ?').bind(depositId).first();
        const updatedTx = dep.wallet_tx_id
          ? await env.DB.prepare('SELECT * FROM wallet_transactions WHERE id = ?').bind(Number(dep.wallet_tx_id)).first()
          : null;
        const freshUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(sessionUser.id).first<WorkerUserRow>();
        return jsonResponse({
          ok: true,
          verified: true,
          deposit: updatedDep,
          transaction: updatedTx,
          user: freshUser ? await sanitizeWorkerUser(freshUser, env) : undefined,
        });
      } catch (err) {
        return jsonResponse({ error: (err as Error).message || 'تعذر التحقق من الفاتورة لدى Sam API' }, 400);
      }
    }

    if (url.pathname === '/api/webhooks/sam-api' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const event = String(body.event || '').trim().toLowerCase();
      const invoiceId = String(body.invoiceId ?? body.id ?? '').trim();
      const status = String(body.status || '').trim().toLowerCase();
      const transactionRef = String(body.transactionRef ?? body.txId ?? '').trim();
      if (!invoiceId || (event && event !== 'invoice.paid' && status !== 'paid')) {
        return jsonResponse({ ok: true, ignored: true });
      }
      const dep = await env.DB.prepare('SELECT * FROM deposits WHERE sam_invoice_id = ? LIMIT 1')
        .bind(invoiceId)
        .first<Record<string, unknown>>();
      if (!dep) return jsonResponse({ error: 'Invoice deposit not found' }, 404);
      if (String(dep.status) !== 'pending') return jsonResponse({ ok: true, already_processed: true });

      const methodRow = dep.deposit_method_id
        ? await env.DB.prepare('SELECT * FROM payment_methods WHERE id = ?').bind(Number(dep.deposit_method_id)).first<Record<string, unknown>>()
        : null;
      const samToken = String(methodRow?.sam_api_token || '').trim();
      const samProvider = String(methodRow?.sam_provider || 'shamcash').trim().toLowerCase() || 'shamcash';
      const samIdentifier = methodRow ? getWorkerSamMethodIdentifier(methodRow) : '';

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
      if (!verified) return jsonResponse({ error: 'Upstream Sam API payment verification failed' }, 400);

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
        'SELECT * FROM notifications WHERE user_id IS NULL OR user_id = ? ORDER BY id DESC LIMIT 100'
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
        await upsert('about_ar', body.about_ar.trim());
      }
      if (typeof body.terms_ar === 'string') {
        await upsert('terms_ar', body.terms_ar.trim());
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
        const logoUrl = body.site_logo_url.trim();
        if (logoUrl && !isSafeWorkerImageOrDataUrl(logoUrl)) {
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
        logoUrl: String(freshSettings.site_logo_url || ''),
        colors,
        spinner: {
          arcColor: colors.spinner_arc || '#BE123C',
          gemColor: colors.spinner_gem || '#E11D48',
          ringTrackColor: '#FFE4E6',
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
      const quantity = Math.floor(Number(body.quantity || 0));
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
      await syncWorkerOpenProviderOrders(env, { limit: 25 }).catch(() => null);
      return jsonResponse({ ok: true });
    }

    const adminOrderCheckMatch = /^\/api\/admin\/orders\/(\d+)\/check-provider$/.exec(url.pathname);
    if (adminOrderCheckMatch && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const orderId = Number(adminOrderCheckMatch[1]);
      const exists = await env.DB.prepare('SELECT id FROM orders WHERE id = ?').bind(orderId).first<{ id: number }>();
      if (!exists) return jsonResponse({ error: 'الطلب غير موجود' }, 404);
      await syncWorkerProviderOrderStatus(env, orderId, true).catch(() => null);
      const updated = await env.DB.prepare(
        'SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?'
      )
        .bind(orderId)
        .first();
      return jsonResponse({ order: updated });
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
      const providerType = normalizeWorkerProviderType(body.provider_type);
      const rawAuthType = String(body.auth_type || 'api_token').trim().toLowerCase();
      const authType = (SUPPORTED_WORKER_AUTH_TYPES as readonly string[]).includes(rawAuthType) ? rawAuthType : 'api_token';
      const authConfigJson = JSON.stringify(normalizeWorkerProviderAuthConfig(body.auth_config ?? body.auth_config_json));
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
      const created = await env.DB.prepare('SELECT * FROM providers WHERE id = ?')
        .bind(Number(ins.meta?.last_row_id || 0))
        .first();
      return jsonResponse({ provider: created }, 201);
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
      const providerType = normalizeWorkerProviderType(
        body.provider_type !== undefined ? body.provider_type : existing.provider_type
      );
      const rawAuthType =
        body.auth_type !== undefined
          ? String(body.auth_type).trim().toLowerCase()
          : String(existing.auth_type || 'api_token').toLowerCase();
      const authType = (SUPPORTED_WORKER_AUTH_TYPES as readonly string[]).includes(rawAuthType) ? rawAuthType : 'api_token';
      const authConfigJson =
        body.auth_config !== undefined || body.auth_config_json !== undefined
          ? JSON.stringify(normalizeWorkerProviderAuthConfig(body.auth_config ?? body.auth_config_json))
          : String(existing.auth_config_json || '{}');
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
      const updated = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first();
      return jsonResponse({ provider: updated });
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
      const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const profile = await fetchWorkerProviderProfile(prov);
        await env.DB.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?')
          .bind(JSON.stringify(profile), profile.fetched_at, prov.id)
          .run()
          .catch(() => null);
        const updated = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(prov.id).first();
        return jsonResponse({ ok: true, profile, provider: updated });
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
      const body = (await request.json().catch(() => ({}))) as { search?: string; products_id?: string; base?: boolean };
      try {
        const catalog = await fetchWorkerProviderCatalog(prov, {
          productsId: body.products_id ? String(body.products_id).trim() : '',
          baseOnly: Boolean(body.base),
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
      for (const item of items) {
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
        const minQty = Math.max(1, Math.floor(Number(item.min_qty || 1) || 1));
        const maxQty = Math.max(minQty, Math.floor(Number(item.max_qty || 100) || 100));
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
             min_qty = ?, max_qty = ?, required_fields_json = ?, is_available = ? WHERE id = ?`
          )
            .bind(nameAr, nameEn, sellUsd, costUsd, providerProductType, qtyValuesJson, parentExternalId, minQty, maxQty, reqFieldsJson, isAvail, existing.id)
            .run();
          updatedCount += 1;
        } else {
          await env.DB.prepare(
            `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, provider_product_type, qty_values_json, parent_external_id, image_url, min_qty, max_qty, required_fields_json, is_visible, is_available, is_active)
             VALUES (?, ?, ?, '', '', ?, ?, 'api', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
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
              isAvail
            )
            .run();
          importedCount += 1;
        }
      }
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, imported_count: importedCount, updated_count: updatedCount }, 201);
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
        await env.DB.prepare(
          `UPDATE products SET cost_usd = ?, price_usd = ?, is_available = ?, min_qty = ?, max_qty = ?,
           qty_values_json = CASE WHEN ? != '' THEN ? ELSE qty_values_json END,
           provider_product_type = CASE WHEN ? != '' THEN ? ELSE provider_product_type END WHERE id = ?`
        )
          .bind(costUsd, sellUsd, isAvail, remote.min_qty, remote.max_qty, qvJson, qvJson, pType, pType, prod.id)
          .run();
        updatedCount += 1;
      }
      invalidateClientApiProductsCache();
      return jsonResponse({ ok: true, updated_count: updatedCount, unavailable_count: unavailableCount, providers_checked: catMap.size, profit_percent: profitPct, errors });
    }

    // ==================== ADMIN: PAYMENT/DEPOSIT METHODS & DEPOSITS REVIEW IN D1 ====================
    if ((url.pathname === '/api/admin/payment-methods/sam-wallets' || url.pathname === '/api/admin/deposit-methods/sam-wallets') && request.method === 'POST') {
      const sessionUser = await resolveSessionUser(request, env);
      if (!sessionUser) return jsonResponse({ error: 'Authentication required' }, 401);
      if (sessionUser.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
      const body = (await request.json().catch(() => ({}))) as { sam_api_token?: string; method_id?: number };
      let token = String(body.sam_api_token || '').trim();
      const methodId = Number(body.method_id || 0);
      if (!token && methodId > 0) {
        const existing = await env.DB.prepare('SELECT sam_api_token FROM payment_methods WHERE id = ?')
          .bind(methodId)
          .first<{ sam_api_token?: string }>();
        token = String(existing?.sam_api_token || '').trim();
      }
      if (!token) {
        return jsonResponse({ error: 'يرجى إدخال رمز Sam API Token أولاً' }, 400);
      }
      try {
        const wallets = await fetchWorkerSamWallets(token);
        return jsonResponse({ ok: true, wallets });
      } catch (err) {
        return jsonResponse({ error: (err as Error).message || 'تعذر جلب المحافظ من Sam API' }, 400);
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
      const addresses = Array.isArray(body.addresses) ? body.addresses : [];
      const discountEnabled = body.discount_enabled ? 1 : 0;
      const discountPercent = Math.max(0, Math.min(50, Number(body.discount_percent || 0)));
      const requiredFields = normalizeWorkerDepositCustomFields(body.required_fields);
      const allowedCurrencies = Array.isArray(body.allowed_currencies) ? body.allowed_currencies : [];
      const allowedVipIds = Array.isArray(body.allowed_vip_ids) ? body.allowed_vip_ids.map(Number) : [];
      const requiresProof = body.requires_proof ? 1 : 0;
      const depositType = String(body.deposit_type || 'manual').trim().toLowerCase() === 'automatic' ? 'automatic' : 'manual';
      const currencyCode = String(body.currency_code || 'USD').trim().toUpperCase().slice(0, 20) || 'USD';
      const samApiToken = String(body.sam_api_token || '').trim().slice(0, 500);
      const samWalletId = String(body.sam_wallet_id || '').trim().slice(0, 150);
      const samProvider = String(body.sam_provider || '').trim().toLowerCase().slice(0, 60);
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
           discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
           allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
           sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode,
           sort_order, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      const addressesJson = Array.isArray(body.addresses) ? JSON.stringify(body.addresses) : String(existing.addresses_json);
      const discountEnabled = body.discount_enabled !== undefined ? (body.discount_enabled ? 1 : 0) : Number(existing.discount_enabled);
      const discountPercent = body.discount_percent !== undefined ? Math.max(0, Math.min(50, Number(body.discount_percent))) : Number(existing.discount_percent);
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
      const samWalletId =
        body.sam_wallet_id !== undefined ? String(body.sam_wallet_id).trim().slice(0, 150) : String(existing.sam_wallet_id || '');
      const samProvider =
        body.sam_provider !== undefined ? String(body.sam_provider).trim().toLowerCase().slice(0, 60) : String(existing.sam_provider || '');
      const samVerifyModeRaw =
        body.sam_verify_mode !== undefined ? String(body.sam_verify_mode).trim().toLowerCase() : String(existing.sam_verify_mode || 'both');
      const samVerifyMode = ['invoice', 'transaction', 'both'].includes(samVerifyModeRaw) ? samVerifyModeRaw : 'both';
      const sortOrder = body.sort_order !== undefined ? Math.floor(Number(body.sort_order) || 0) : Number(existing.sort_order || 0);
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active);

      await env.DB.prepare(
        `UPDATE payment_methods SET name_ar = ?, name_en = ?, image_url = ?, description_ar = ?, description_en = ?,
         min_amount_usd = ?, max_amount_usd = ?, group_addresses = ?, group_title = ?, addresses_json = ?,
         discount_enabled = ?, discount_percent = ?, required_fields_json = ?, allowed_currencies_json = ?,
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
         WHERE wt.type = 'deposit'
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
      const whereParts = ['1=1'];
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
      const minQty = Math.max(1, Math.floor(Number(body.min_qty || 1)));
      const maxQty = Math.max(minQty, Math.floor(Number(body.max_qty || 100)));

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
      const minQty = body.min_qty !== undefined ? Math.max(1, Math.floor(Number(body.min_qty || 1))) : Number(existing.min_qty || 1);
      const maxQty =
        body.max_qty !== undefined
          ? Math.max(minQty, Math.floor(Number(body.max_qty || 100)))
          : Math.max(minQty, Number(existing.max_qty || 100));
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
        env.DB.prepare("SELECT COUNT(*) as c FROM wallet_transactions WHERE type = 'deposit' AND status = 'pending'").first<{ c: number }>(),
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
      const adminNote = String(body.admin_note || '').trim().slice(0, 500);
      const redeemedCode = String(body.redeemed_code || '').trim().slice(0, 200);
      const bonusText = String(body.bonus_text || '').trim().slice(0, 200);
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

      let responseTimeSec = Number(body.response_time_sec ?? order.response_time_sec ?? 0);
      if (newStatus === 'completed' && (!Number.isFinite(responseTimeSec) || responseTimeSec <= 0)) {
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
             completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, datetime('now')) ELSE completed_at END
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
        const ord = await env.DB.prepare('SELECT id, total_price_usd, status FROM orders WHERE id = ?')
          .bind(disp.order_id)
          .first<{ id: number; total_price_usd: number; status: string }>();
        if (ord && ord.status !== 'rejected') {
          const ordUpd = await env.DB.prepare(
            "UPDATE orders SET status = ?, admin_note = ? WHERE id = ? AND status != 'rejected'"
          )
            .bind('rejected', adminReply || 'تم قبول الاعتراض واسترجاع الرصيد', ord.id)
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
      })()
    );
  },
};
