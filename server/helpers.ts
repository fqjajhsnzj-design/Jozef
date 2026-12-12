import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.ts';
import { getR2Config, isR2S3Configured, uploadObjectToR2 } from './r2.ts';
import {
  type CanonicalOrderStatus,
  type CanonicalProviderType,
  type ProviderAuthTypeValue,
  ProviderRateLimitController,
  ProviderRateLimitError,
  SUPPORTED_PROVIDER_AUTH_TYPES_LIST,
  SUPPORTED_PROVIDER_TYPES_ALL,
  applyProviderAuthHeadersAndParams,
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
  isProviderRateLimitError,
  isRateLimitPayloadOrStatus,
  normalizeCanonicalProviderType,
  normalizeProviderStatus,
  parseProviderProtocolConfig,
  parseRawProviderBody,
  resolveCatalogProtocolMode,
  resolveClientApiBaseRoot,
  resolveClientApiEndpointRoot,
  resolveProviderFinalEventTimestamp,
  serializeRawProviderResponse,
  setCachedProviderCatalog,
  sharedProviderRateLimiter,
} from './providerAdapter.ts';

export const ADMIN_PERMISSION_KEYS = [
  'orders',
  'finance',
  'users',
  'catalog',
  'analytics',
  'integrations',
  'settings',
] as const;

export type AdminPermissionKey = (typeof ADMIN_PERMISSION_KEYS)[number];

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  phone: string;
  country: string;
  dial_code: string;
  google_id: string;
  full_name: string;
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
  telegram_chat_id: string;
  telegram_username: string;
  telegram_link_token: string;
  telegram_notify_enabled: number;
  api_enabled: number;
  api_token: string | null;
  is_active: number;
  created_at: string;
}

export const DEFAULT_GOOGLE_CLIENT_ID =
  '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com';

export const DEFAULT_SITE_LOGO_URL = '/assets/aistudio/InShot_20261208_174514243_32c53b9d.png';

export const DEFAULT_THEME_COLORS = {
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

export interface ProjectThemePatch {
  defaultTheme?: 'light' | 'dark';
  homeColumns?: number;
  logoUrl?: string;
  colors?: Record<string, string>;
}

export function writeProjectThemeFile(patch: ProjectThemePatch): {
  written: boolean;
  config: Record<string, unknown>;
} {
  const configDir = path.resolve(process.cwd(), 'src', 'config');
  const themeFile = path.resolve(configDir, 'theme.json');
  if (!themeFile.startsWith(configDir + path.sep)) {
    throw new Error('Invalid theme config file path');
  }

  let current: Record<string, any> = {
    version: 1,
    storeName: 'JOZEF CARD',
    defaultTheme: 'light',
    homeColumns: 4,
    logoUrl: DEFAULT_SITE_LOGO_URL,
    colors: { ...DEFAULT_THEME_COLORS },
    spinner: {
      arcColor: DEFAULT_THEME_COLORS.spinner_arc,
      gemColor: DEFAULT_THEME_COLORS.spinner_gem,
      ringTrackColor: '#E0F2FE',
    },
  };

  try {
    if (fs.existsSync(themeFile)) {
      const parsed = JSON.parse(fs.readFileSync(themeFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        current = {
          ...current,
          ...parsed,
          colors: { ...DEFAULT_THEME_COLORS, ...(parsed.colors || {}) },
          spinner: { ...current.spinner, ...(parsed.spinner || {}) },
        };
      }
    }
  } catch {
    // fallback to clean default structure if file was malformed
  }

  if (patch.defaultTheme === 'light' || patch.defaultTheme === 'dark') {
    current.defaultTheme = patch.defaultTheme;
  }
  if (patch.homeColumns !== undefined && [3, 4, 5].includes(Number(patch.homeColumns))) {
    current.homeColumns = Number(patch.homeColumns);
  }
  if (typeof patch.logoUrl === 'string') {
    current.logoUrl = patch.logoUrl.trim() || DEFAULT_SITE_LOGO_URL;
  }
  if (patch.colors && typeof patch.colors === 'object') {
    const nextColors: Record<string, string> = { ...DEFAULT_THEME_COLORS, ...(current.colors || {}) };
    for (const [k, v] of Object.entries(patch.colors)) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_THEME_COLORS, k) && isValidHexColor(v)) {
        nextColors[k] = v.trim().toUpperCase();
      }
    }
    current.colors = nextColors;
    current.spinner = {
      ...(current.spinner || {}),
      arcColor: nextColors.spinner_arc || current.spinner?.arcColor || '#0284C7',
      gemColor: nextColors.spinner_gem || current.spinner?.gemColor || '#38BDF8',
    };
  }

  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(themeFile, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
  return { written: true, config: current };
}

export const DEFAULT_CARD_LAYOUT = {
  categories: { cols_desktop: 4, cols_mobile: 3, shape: '16:10' },
  products: { cols_desktop: 4, cols_mobile: 3, shape: '1:1' },
};

export const DEFAULT_ORDER_MESSAGES = {
  order_title_success: 'تم تنفيذ طلبك بنجاح ✅',
  order_title_processing: 'طلبك قيد التنفيذ ⏳',
  order_title_failed: 'عذراً، تعذر تنفيذ الطلب ❌',
  default_accept_reply: 'تم تنفيذ الطلب بنجاح وشكراً لتعاملكم مع JOZEF CARD ✅',
  default_reject_reply: 'تعذر تنفيذ الطلب وتم استرجاع المبلغ إلى محفظتك ❌',
};

export const DEFAULT_WELCOME_CONFIG = {
  enabled: false,
  auto_close_sec: 10,
  content_html:
    '<b>أهلاً بكم في JOZEF CARD!</b><br>تسليم فوري لجميع البطاقات الرقمية وشحن الألعاب على مدار الساعة.',
};

export function isValidHexColor(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

export function parseUserAdminPermissions(user: Pick<AuthUser, 'role' | 'is_owner' | 'admin_permissions_json'>): string[] {
  if (user.role !== 'admin') return [];
  if (user.is_owner) return [...ADMIN_PERMISSION_KEYS];
  try {
    const parsed = JSON.parse(user.admin_permissions_json || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((k) => (ADMIN_PERMISSION_KEYS as readonly string[]).includes(String(k)))
      : [];
  } catch {
    return [];
  }
}

export function userHasAdminPerm(user: AuthUser | undefined, perm: AdminPermissionKey): boolean {
  if (!user || user.role !== 'admin' || !user.is_active) return false;
  if (user.is_owner) return true;
  return parseUserAdminPermissions(user).includes(perm);
}

// RFC 6238 TOTP (Base32 Secret + HMAC-SHA1 6-digit verification)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateBase32Secret(byteLen = 20): string {
  const bytes = crypto.randomBytes(byteLen);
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

function decodeBase32(secret: string): Buffer {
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
  return Buffer.from(out);
}

export function computeTotpCode(secret: string, timeStepOffset = 0, nowMs = Date.now()): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(nowMs / 1000 / 30) + timeStepOffset;
  const buf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  buf.writeUInt32BE(high, 0);
  buf.writeUInt32BE(low, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export function verifyTotpCode(secret: string, inputCode: string): boolean {
  const clean = String(inputCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || !secret) return false;
  for (const offset of [-1, 0, 1]) {
    const expected = computeTotpCode(secret, offset);
    if (crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(expected))) {
      return true;
    }
  }
  return false;
}

export function getSettingsMap(): Record<string, unknown> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const jsonKeys = new Set([
    'exchange_rates',
    'payment_methods',
    'theme_colors_json',
    'card_layout_json',
    'order_messages_json',
    'welcome_config_json',
  ]);
  const out: Record<string, unknown> = {
    store_name: 'JOZEF CARD',
    theme_colors_json: { ...DEFAULT_THEME_COLORS },
    card_layout_json: { ...DEFAULT_CARD_LAYOUT },
    order_messages_json: { ...DEFAULT_ORDER_MESSAGES },
    welcome_config_json: { ...DEFAULT_WELCOME_CONFIG },
    floating_social_enabled: '1',
    default_theme: 'light',
    site_logo_url: DEFAULT_SITE_LOGO_URL,
    google_client_id:
      process.env.GOOGLE_CLIENT_ID ||
      process.env.VITE_GOOGLE_CLIENT_ID ||
      DEFAULT_GOOGLE_CLIENT_ID,
    r2_public_url: getR2Config().publicUrl,
    home_columns: 4,
    provider_profit_percent: 10,
  };
  let hasExplicitHomeCols = false;
  for (const r of rows) {
    if (jsonKeys.has(r.key)) {
      try {
        out[r.key] = JSON.parse(r.value);
      } catch {
        out[r.key] = r.value;
      }
    } else if (r.key === 'home_columns') {
      const parsedCols = Number(r.value);
      out.home_columns = [3, 4, 5].includes(parsedCols) ? parsedCols : 4;
      hasExplicitHomeCols = true;
    } else if (r.key === 'provider_profit_percent') {
      const pct = Number(r.value);
      out.provider_profit_percent = Number.isFinite(pct) && pct >= 0 ? pct : 10;
    } else {
      out[r.key] = r.value;
    }
  }
  out.theme_colors_json = {
    ...DEFAULT_THEME_COLORS,
    ...((out.theme_colors_json && typeof out.theme_colors_json === 'object' ? out.theme_colors_json : {}) as Record<string, string>),
  };
  if (!String(out.site_logo_url || '').trim()) {
    out.site_logo_url = DEFAULT_SITE_LOGO_URL;
  }
  if (!String(out.google_client_id || '').trim()) {
    out.google_client_id =
      process.env.GOOGLE_CLIENT_ID ||
      process.env.VITE_GOOGLE_CLIENT_ID ||
      DEFAULT_GOOGLE_CLIENT_ID;
  }
  const cl = (out.card_layout_json as typeof DEFAULT_CARD_LAYOUT) || { ...DEFAULT_CARD_LAYOUT };
  if (hasExplicitHomeCols) {
    out.card_layout_json = {
      ...cl,
      categories: { ...(cl.categories || DEFAULT_CARD_LAYOUT.categories), cols_desktop: Number(out.home_columns) },
    };
  } else if ([3, 4, 5].includes(Number(cl?.categories?.cols_desktop))) {
    out.home_columns = Number(cl.categories.cols_desktop);
  }
  return out;
}

export function isSafeUrl(url: string, allowHash = true): boolean {
  const trimmed = url.trim();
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

export function isSafeImageOrDataUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  if (isSafeUrl(trimmed, false)) return true;
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]{16,}$/i.test(trimmed);
}

export function getDescendantCategoryIds(rootCategoryId: number): number[] {
  const rootId = Number(rootCategoryId || 0);
  if (!rootId) return [];
  const rows = db
    .prepare('SELECT id, parent_id FROM categories WHERE is_active = 1')
    .all() as Array<{ id: number; parent_id: number | null }>;
  const childrenMap = new Map<number, number[]>();
  for (const r of rows) {
    if (r.parent_id !== null && r.parent_id !== undefined) {
      const pid = Number(r.parent_id);
      const list = childrenMap.get(pid) || [];
      list.push(Number(r.id));
      childrenMap.set(pid, list);
    }
  }
  const visited = new Set<number>([rootId]);
  const queue: number[] = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenMap.get(current) || []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return Array.from(visited);
}

export function isDescendantCategory(ancestorId: number, candidateId: number): boolean {
  if (!ancestorId || !candidateId) return false;
  return getDescendantCategoryIds(ancestorId).includes(candidateId);
}

const SAFE_SLIDER_POSITION_KEYWORDS = new Set([
  'center',
  'top',
  'bottom',
  'left',
  'right',
  'top center',
  'bottom center',
  'left center',
  'right center',
]);

export function normalizeSliderImagePosition(raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return 'center';
  if (SAFE_SLIDER_POSITION_KEYWORDS.has(s)) return s;
  const pctMatch = /^(\d{1,3})%\s+(\d{1,3})%$/.exec(s);
  if (pctMatch) {
    const x = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const y = Math.max(0, Math.min(100, Number(pctMatch[2])));
    return `${x}% ${y}%`;
  }
  return 'center';
}

export function normalizeOrderTargetKey(inputs: Record<string, unknown> | null | undefined): string {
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

export interface OrderCooldownCheckResult {
  active: boolean;
  retryAfterSeconds: number;
  expiresInMs: number;
  conflictingOrderId?: number;
}

export function findActiveOrderCooldown(
  userId: number,
  productId: number,
  inputs: Record<string, unknown>,
  cooldownSeconds = 40
): OrderCooldownCheckResult {
  const targetKey = normalizeOrderTargetKey(inputs);
  if (!userId || !productId || !targetKey) {
    return { active: false, retryAfterSeconds: 0, expiresInMs: 0 };
  }

  const windowSec = Math.max(1, Number(cooldownSeconds) || 40);
  const recentRows = db
    .prepare(
      `SELECT id, customer_inputs_json,
              ((julianday('now') - julianday(created_at)) * 86400.0) AS elapsed_sec
       FROM orders
       WHERE user_id = ?
         AND product_id = ?
         AND status != 'rejected'
         AND created_at >= datetime('now', ?)
       ORDER BY id DESC
       LIMIT 25`
    )
    .all(userId, productId, `-${windowSec + 5} seconds`) as Array<{
    id: number;
    customer_inputs_json: string;
    elapsed_sec: number;
  }>;

  for (const row of recentRows) {
    let parsed: Record<string, unknown> = {};
    try {
      const p = JSON.parse(row.customer_inputs_json || '{}');
      if (p && typeof p === 'object' && !Array.isArray(p)) {
        parsed = p as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
    if (normalizeOrderTargetKey(parsed) !== targetKey) continue;

    const elapsed = Math.max(0, Number(row.elapsed_sec || 0));
    if (elapsed < windowSec) {
      const remainingExactSec = Math.max(0.1, windowSec - elapsed);
      return {
        active: true,
        retryAfterSeconds: Math.max(1, Math.min(windowSec, Math.ceil(remainingExactSec))),
        expiresInMs: Math.max(1000, Math.ceil(remainingExactSec * 1000)),
        conflictingOrderId: row.id,
      };
    }
  }

  return { active: false, retryAfterSeconds: 0, expiresInMs: 0 };
}

export interface RecursiveCategoryDeleteResult {
  found: boolean;
  deletedCategoriesCount: number;
  archivedCategoriesCount: number;
  deletedProductsCount: number;
  archivedProductsCount: number;
}

export function deleteCategoryTreeSafely(rootCategoryId: number): RecursiveCategoryDeleteResult {
  const rootId = Number(rootCategoryId || 0);
  if (!rootId) {
    return {
      found: false,
      deletedCategoriesCount: 0,
      archivedCategoriesCount: 0,
      deletedProductsCount: 0,
      archivedProductsCount: 0,
    };
  }

  const rootExists = db.prepare('SELECT id FROM categories WHERE id = ?').get(rootId) as { id: number } | undefined;
  if (!rootExists) {
    return {
      found: false,
      deletedCategoriesCount: 0,
      archivedCategoriesCount: 0,
      deletedProductsCount: 0,
      archivedProductsCount: 0,
    };
  }

  // Collect ALL descendant categories (including inactive) so no orphan child blocks deletion
  const allCats = db.prepare('SELECT id, parent_id FROM categories').all() as Array<{
    id: number;
    parent_id: number | null;
  }>;
  const childrenMap = new Map<number, number[]>();
  for (const row of allCats) {
    if (row.parent_id !== null && row.parent_id !== undefined) {
      const pid = Number(row.parent_id);
      const list = childrenMap.get(pid) || [];
      list.push(Number(row.id));
      childrenMap.set(pid, list);
    }
  }
  const visited = new Set<number>([rootId]);
  const bfsOrder: number[] = [rootId];
  for (let i = 0; i < bfsOrder.length; i += 1) {
    const cur = bfsOrder[i];
    for (const childId of childrenMap.get(cur) || []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        bfsOrder.push(childId);
      }
    }
  }

  const subtreeIds = Array.from(visited);
  const placeholders = subtreeIds.map(() => '?').join(', ');

  let deletedProductsCount = 0;
  let archivedProductsCount = 0;
  let deletedCategoriesCount = 0;
  let archivedCategoriesCount = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const subtreeProducts = db
      .prepare(`SELECT id, category_id FROM products WHERE category_id IN (${placeholders})`)
      .all(...subtreeIds) as Array<{ id: number; category_id: number }>;

    const hasOrderStmt = db.prepare('SELECT 1 FROM orders WHERE product_id = ? LIMIT 1');
    const delStockStmt = db.prepare('DELETE FROM stock_codes WHERE product_id = ?');
    const delVipRateStmt = db.prepare('DELETE FROM product_vip_rates WHERE product_id = ?');
    const delProductStmt = db.prepare('DELETE FROM products WHERE id = ?');
    const archiveProductStmt = db.prepare(
      'UPDATE products SET is_active = 0, is_visible = 0, is_available = 0 WHERE id = ?'
    );

    const categoriesWithKeptHistory = new Set<number>();

    for (const prod of subtreeProducts) {
      const linkedOrder = hasOrderStmt.get(prod.id);
      if (linkedOrder) {
        archiveProductStmt.run(prod.id);
        categoriesWithKeptHistory.add(Number(prod.category_id));
        archivedProductsCount += 1;
      } else {
        delStockStmt.run(prod.id);
        delVipRateStmt.run(prod.id);
        delProductStmt.run(prod.id);
        deletedProductsCount += 1;
      }
    }

    // Delete deepest categories first so parent_id references clear cleanly
    const reverseOrder = [...bfsOrder].reverse();
    const delCatStmt = db.prepare('DELETE FROM categories WHERE id = ?');
    const archiveCatStmt = db.prepare(
      'UPDATE categories SET is_active = 0, parent_id = NULL, slug = ? WHERE id = ?'
    );
    const stamp = Date.now();

    for (const cid of reverseOrder) {
      if (categoriesWithKeptHistory.has(cid)) {
        archiveCatStmt.run(`deleted-${cid}-${stamp}`, cid);
        archivedCategoriesCount += 1;
      } else {
        delCatStmt.run(cid);
        deletedCategoriesCount += 1;
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }

  return {
    found: true,
    deletedCategoriesCount,
    archivedCategoriesCount,
    deletedProductsCount,
    archivedProductsCount,
  };
}

export function redactProviderSecret(text: string, apiToken?: string): string {
  const cleanText = String(text || '');
  const tok = String(apiToken || '').trim();
  if (!cleanText || tok.length < 6) return cleanText;
  return cleanText.split(tok).join('[REDACTED]');
}

export function isSafeExternalApiUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^fe80:/i.test(host) ||
      /^f[cd]/i.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function syncExchangeRatesSetting(): void {
  const rows = db
    .prepare('SELECT code, rate_per_usd FROM currencies ORDER BY sort_order ASC, id ASC')
    .all() as Array<{ code: string; rate_per_usd: number }>;
  const map: Record<string, number> = { USD: 1 };
  for (const r of rows) {
    if (Number.isFinite(r.rate_per_usd) && r.rate_per_usd > 0) {
      map[r.code] = Number(r.rate_per_usd);
    }
  }
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('exchange_rates', JSON.stringify(map));
}

export function normalizeUserDiscountPercent(raw: unknown): number {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(95, Math.round(num * 100) / 100);
}

export function validateUserDiscountPercentInput(raw: unknown): {
  ok: boolean;
  value: number;
  error?: string;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: 0 };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 95) {
    return { ok: false, value: 0, error: 'نسبة الخصم يجب أن تكون رقماً بين 0 و 95' };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

export function sanitizeUser(row: AuthUser) {
  let vipTier:
    | { id: number; name_ar: string; name_en: string; badge_url: string; profit_percent: number }
    | undefined;
  if (row.vip_tier_id) {
    try {
      vipTier = db
        .prepare('SELECT id, name_ar, name_en, badge_url, profit_percent FROM vip_tiers WHERE id = ?')
        .get(row.vip_tier_id) as
        | { id: number; name_ar: string; name_en: string; badge_url: string; profit_percent: number }
        | undefined;
    } catch {
      vipTier = undefined;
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
    is_owner: Boolean(row.is_owner),
    admin_permissions: parseUserAdminPermissions(row),
    totp_enabled: Boolean(row.totp_enabled),
    pin_enabled: Boolean(row.pin_enabled),
    balance_usd: Number(row.balance_usd || 0),
    sandbox_balance_usd: Number(row.sandbox_balance_usd || 0),
    debit_balance_usd: Number(row.debit_balance_usd || 0),
    debit_enabled: Boolean(row.debit_enabled),
    debit_limit_usd: Number(row.debit_limit_usd || 0),
    vip_tier_id: row.vip_tier_id || null,
    vip_tier: vipTier || null,
    discount_percent: normalizeUserDiscountPercent(row.discount_percent),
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

export interface VipPricingContext {
  vipTierId: number | null;
  isDefaultTier: boolean;
  tierProfitPercent: number;
  customRates: Map<number, number>;
}

const EMPTY_VIP_PRICING_CONTEXT: VipPricingContext = {
  vipTierId: null,
  isDefaultTier: true,
  tierProfitPercent: 0,
  customRates: new Map(),
};

function formatEffectivePriceNumber(val: number): number {
  const clamped = Math.max(0.0001, val);
  return clamped < 0.1 ? Number(clamped.toFixed(6)) : Number(clamped.toFixed(4));
}

export function resolveVipPricingContext(vipTierId: number | null | undefined): VipPricingContext {
  const tid = Number(vipTierId || 0);
  if (!Number.isFinite(tid) || tid <= 0) {
    return EMPTY_VIP_PRICING_CONTEXT;
  }

  let isDefaultTier = true;
  let tierProfitPercent = 0;
  const customRates = new Map<number, number>();

  try {
    const tier = db
      .prepare('SELECT profit_percent, is_default FROM vip_tiers WHERE id = ?')
      .get(tid) as { profit_percent: number; is_default: number } | undefined;
    if (tier) {
      isDefaultTier = Boolean(tier.is_default);
      tierProfitPercent = Number(tier.profit_percent || 0);
    }
  } catch {
    // fallback safely if table missing
  }

  try {
    const rows = db
      .prepare('SELECT product_id, profit_percent FROM product_vip_rates WHERE vip_tier_id = ?')
      .all(tid) as Array<{ product_id: number; profit_percent: number }>;
    for (const r of rows) {
      const pid = Number(r.product_id || 0);
      const pct = Number(r.profit_percent);
      if (pid > 0 && Number.isFinite(pct)) {
        customRates.set(pid, pct);
      }
    }
  } catch {
    // fallback safely if product_vip_rates table missing
  }

  return {
    vipTierId: tid,
    isDefaultTier,
    tierProfitPercent,
    customRates,
  };
}

export function computeEffectiveProductPrice(
  product: { id: number; price_usd: number; cost_usd?: number },
  vipContext: VipPricingContext | null | undefined,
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
          ? formatEffectivePriceNumber(cost * (1 + customPct / 100))
          : formatEffectivePriceNumber(basePrice * (1 + customPct / 100));
    } else if (!vipContext.isDefaultTier && cost > 0) {
      effective = formatEffectivePriceNumber(cost * (1 + vipContext.tierProfitPercent / 100));
    }
  }

  const disc = normalizeUserDiscountPercent(discountPercent);
  if (disc > 0 && effective > 0) {
    effective = formatEffectivePriceNumber(effective * (1 - disc / 100));
  }

  return effective;
}

export function getEffectiveProductPrice(
  product: { id: number; price_usd: number; cost_usd?: number },
  vipTierId: number | null | undefined,
  discountPercent = 0
): number {
  const ctx = resolveVipPricingContext(vipTierId);
  return computeEffectiveProductPrice(product, ctx, discountPercent);
}

export function creditUserWalletWithDebtSettlement(userId: number, amountUsd: number): void {
  const u = db
    .prepare('SELECT balance_usd, debit_balance_usd FROM users WHERE id = ?')
    .get(userId) as { balance_usd: number; debit_balance_usd: number } | undefined;
  if (!u) return;

  const debt = Math.max(0, Number(u.debit_balance_usd || 0));
  if (debt > 0 && amountUsd > 0) {
    const payDebt = Math.min(debt, amountUsd);
    const remainder = Number((amountUsd - payDebt).toFixed(4));
    db.prepare(
      'UPDATE users SET debit_balance_usd = ROUND(debit_balance_usd - ?, 4), balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?'
    ).run(payDebt, remainder, userId);
  } else {
    db.prepare('UPDATE users SET balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?').run(
      amountUsd,
      userId
    );
  }
}

export function maybeUpgradeUserVipTier(userId: number): void {
  const spendRow = db
    .prepare(
      "SELECT COALESCE(SUM(total_price_usd), 0) as total_spend FROM orders WHERE user_id = ? AND status != 'rejected'"
    )
    .get(userId) as { total_spend: number };
  const totalSpend = Number(spendRow.total_spend || 0);

  const bestTier = db
    .prepare(
      'SELECT id FROM vip_tiers WHERE is_hidden = 0 AND required_spend_usd <= ? ORDER BY required_spend_usd DESC LIMIT 1'
    )
    .get(totalSpend) as { id: number } | undefined;

  if (bestTier) {
    const currentUser = db
      .prepare('SELECT vip_tier_id FROM users WHERE id = ?')
      .get(userId) as { vip_tier_id: number | null } | undefined;
    const currentTier = currentUser?.vip_tier_id
      ? (db.prepare('SELECT required_spend_usd, is_hidden FROM vip_tiers WHERE id = ?').get(currentUser.vip_tier_id) as
          | { required_spend_usd: number; is_hidden: number }
          | undefined)
      : undefined;
    // Never downgrade or override a manually assigned hidden VIP tier
    if (!currentTier?.is_hidden) {
      db.prepare('UPDATE users SET vip_tier_id = ? WHERE id = ?').run(bestTier.id, userId);
    }
  }
}

const CLIENT_API_STANDARD_ERROR_CODES: Record<string, { ar: string; en: string }> = {
  // General API Error Codes (Ahminix / Meqdad / Technorex)
  '120': { ar: 'رمز API Token مطلوب لإتمام الطلب', en: 'Api Token is required!' },
  '121': { ar: 'رمز API Token غير صالح', en: 'Token error' },
  '122': { ar: 'غير مسموح باستخدام الـ API لهذا الحساب لدى المزود', en: 'Not allowed to use API' },
  '123': { ar: 'عنوان الـ IP غير مصرح له بالوصول إلى واجهة المزود', en: 'IP not allowed' },
  '130': { ar: 'موقع المزود في وضع الصيانة حالياً', en: 'The site is under maintenance' },
  // Order Error Codes (Ahminix / Meqdad / Technorex)
  '100': { ar: 'رصيد حسابك لدى المزود غير كافٍ لإتمام الطلب', en: 'Insufficient balance' },
  '105': { ar: 'الكمية المطلوبة غير متوفرة حالياً', en: 'Quantity not available' },
  '106': { ar: 'الكمية غير مسموح بها لهذا المنتج', en: 'Quantity not allowed' },
  '107': { ar: 'معرف اللاعب (Player ID) محظور لدى المزود', en: 'Player ID blocked' },
  '108': { ar: 'المصادقة الثنائية (2FA) مطلوبة لحسابك لدى المزود', en: '2FA required' },
  '109': { ar: 'المنتج محذوف أو غير موجود لدى المزود', en: 'Product deleted or not found' },
  '110': { ar: 'المنتج غير متاح حالياً لدى المزود', en: 'Product not available now' },
  '111': { ar: 'يرجى المحاولة مرة أخرى بعد دقيقة واحدة', en: 'Try again after 1 minute' },
  '112': { ar: 'الكمية المطلوبة أصغر من الحد الأدنى المسموح به', en: 'Quantity too small' },
  '113': { ar: 'الكمية المطلوبة أكبر من الحد الأقصى المسموح به', en: 'Quantity too large' },
  '114': { ar: 'خطأ غير معروف في تنفيذ الطلب لدى المزود', en: 'Unknown error' },
  '500': { ar: 'خطأ داخلي في خادم المزود الخارجي', en: 'Unknown error' },
  // Meqdad HTTP API Error Codes
  '402': { ar: 'رصيد حسابك لدى المزود غير كافٍ لإتمام الطلب', en: 'Insufficient balance' },
  '429': { ar: 'طلب مكرر لنفس المنتج ومعرف اللاعب خلال 60 ثانية، يرجى الانتظار دقيقة', en: 'Duplicate order: same product and playerId within 60 seconds' },
};

export const ZEIN_ERROR_CODES: Record<string, { ar: string; en: string }> = {
  ...CLIENT_API_STANDARD_ERROR_CODES,
};

export const ALFAORE_ERROR_CODES: Record<string, { ar: string; en: string }> = {
  ...CLIENT_API_STANDARD_ERROR_CODES,
};

export type { CanonicalProviderType };
export const SUPPORTED_PROVIDER_TYPES = SUPPORTED_PROVIDER_TYPES_ALL;

export function normalizeProviderType(raw: unknown): CanonicalProviderType {
  return normalizeCanonicalProviderType(raw);
}

export function translateProviderError(code: unknown, fallbackMsg = '', providerType = 'meqdad'): string {
  const c = String(code ?? '').trim();
  const map = normalizeProviderType(providerType) === 'technorex' ? ALFAORE_ERROR_CODES : ZEIN_ERROR_CODES;
  const entry = map[c];
  if (entry) {
    return fallbackMsg ? `[${c}] ${entry.ar} — ${fallbackMsg}` : `[${c}] ${entry.ar}`;
  }
  return c && fallbackMsg ? `[${c}] ${fallbackMsg}` : fallbackMsg || (c ? `خطأ مزود رقم ${c}` : '');
}

export const SUPPORTED_PROVIDER_AUTH_TYPES = SUPPORTED_PROVIDER_AUTH_TYPES_LIST;
export type ProviderAuthType = ProviderAuthTypeValue;

export function normalizeProviderAuthConfig(raw: unknown): Record<string, unknown> {
  return parseProviderProtocolConfig(raw) as Record<string, unknown>;
}

export function buildProviderAuthRequest(
  prov: {
    api_url?: string;
    api_token?: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  },
  targetUrl: URL,
  method: 'GET' | 'POST' = 'GET',
  bodyObj?: Record<string, unknown>
): { url: string; headers: Record<string, string>; body?: string } {
  const res = applyProviderAuthHeadersAndParams(
    { api_url: String(prov.api_url || ''), ...prov },
    targetUrl,
    method,
    bodyObj,
    method === 'POST' ? 'json' : 'query'
  );
  return {
    url: res.url,
    headers: res.headers,
    ...(res.body !== undefined ? { body: res.body } : {}),
  };
}

export function hasProviderAuthCredentials(prov: {
  api_token?: string;
  auth_type?: string;
  auth_config_json?: string;
}): boolean {
  if (String(prov.api_token || '').trim()) return true;
  const authType = String(prov.auth_type || 'api_token').toLowerCase();
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  if (authType === 'basic' || cfg.username || cfg.password) {
    return Boolean(
      String(cfg.basic_user ?? cfg.username ?? '').trim() || String(cfg.basic_pass ?? cfg.password ?? '')
    );
  }
  if (authType === 'hmac') {
    return Boolean(String(cfg.hmac_secret || '').trim());
  }
  if (authType === 'custom_headers') {
    return Boolean(cfg.headers && Object.keys(cfg.headers).length > 0);
  }
  return false;
}

export const SAFE_MAX_INT_QTY = 1000000000000; // 1e12, safely within IEEE-754 MAX_SAFE_INTEGER (9.007e15)

export function clampSafeQty(raw: unknown, fallback: number, minFloor = 1): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return Math.min(SAFE_MAX_INT_QTY, Math.max(minFloor, Math.floor(fallback)));
  }
  return Math.min(SAFE_MAX_INT_QTY, Math.max(minFloor, Math.floor(n)));
}

export function clampSafeSortOrder(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return Math.floor(fallback);
  return Math.max(-1000000000, Math.min(1000000000, Math.floor(n)));
}

export type ParsedQtyValues =
  | { mode: 'fixed'; fixedQty: 1 }
  | { mode: 'discrete'; values: number[] }
  | { mode: 'range'; min: number; max: number }
  | { mode: 'default'; min: number; max: number };

export function parseQtyValuesConfig(
  qtyValuesJson: string | null | undefined,
  fallbackMin = 1,
  fallbackMax = 100
): ParsedQtyValues {
  const raw = String(qtyValuesJson ?? '').trim();
  if (!raw) {
    const min = Math.min(SAFE_MAX_INT_QTY, Math.max(0.01, Number(fallbackMin || 1)));
    const max = Math.min(SAFE_MAX_INT_QTY, Math.max(min, Number(fallbackMax || 100)));
    return { mode: 'default', min, max };
  }
  if (raw === 'null') {
    return { mode: 'fixed', fixedQty: 1 };
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null) {
      return { mode: 'fixed', fixedQty: 1 };
    }
    if (Array.isArray(parsed)) {
      const values = parsed
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n) && n > 0 && n <= SAFE_MAX_INT_QTY);
      if (values.length > 0) {
        return { mode: 'discrete', values };
      }
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const min = Math.min(SAFE_MAX_INT_QTY, Math.max(0.01, Number(obj.min ?? obj.min_qty ?? fallbackMin ?? 1) || 1));
      const max = Math.min(SAFE_MAX_INT_QTY, Math.max(min, Number(obj.max ?? obj.max_qty ?? fallbackMax ?? 100) || 100));
      return { mode: 'range', min, max };
    }
  } catch {
    // ignore invalid json
  }
  const min = Math.min(SAFE_MAX_INT_QTY, Math.max(0.01, Number(fallbackMin || 1)));
  const max = Math.min(SAFE_MAX_INT_QTY, Math.max(min, Number(fallbackMax || 100)));
  return { mode: 'default', min, max };
}

export function validateProductQuantity(
  product: { qty_values_json?: string | null; min_qty?: number; max_qty?: number; product_type?: string },
  qty: number,
  allowLegacyFractional = false
): { ok: boolean; error?: string } {
  if (!Number.isFinite(qty) || qty <= 0) {
    return { ok: false, error: 'الكمية غير صالحة' };
  }
  const cfg = parseQtyValuesConfig(product.qty_values_json, product.min_qty, product.max_qty);
  if (cfg.mode === 'fixed') {
    if (Math.abs(qty - 1) > 1e-9) {
      return { ok: false, error: 'هذا المنتج باقة ثابتة والكمية المسموحة هي 1 فقط' };
    }
    return { ok: true };
  }
  if (cfg.mode === 'discrete') {
    const match = cfg.values.some((v) => Math.abs(v - qty) < 1e-9);
    if (!match) {
      return {
        ok: false,
        error: `الكمية يجب أن تكون إحدى القيم المحددة: ${cfg.values.join(', ')}`,
      };
    }
    return { ok: true };
  }
  const minBound =
    cfg.mode === 'default' && allowLegacyFractional && Number(cfg.min) <= 1 ? 0.01 : Number(cfg.min);
  if (qty < minBound || qty > cfg.max) {
    return {
      ok: false,
      error: `الكمية المطلوبة يجب أن تكون بين ${minBound} و ${cfg.max}`,
    };
  }
  return { ok: true };
}

export function syncPaymentMethodToDepositMethod(methodId: number): void {
  const row = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(methodId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return;
  db.prepare(
    `INSERT INTO deposit_methods (
       id, name_ar, name_en, image_url, description_ar, description_en,
       min_amount_usd, max_amount_usd, group_addresses, group_title, addresses_json,
       discount_enabled, discount_percent, fee_percent, required_fields_json, allowed_currencies_json,
       allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
       sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode,
       sort_order, is_active, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name_ar = excluded.name_ar,
       name_en = excluded.name_en,
       image_url = excluded.image_url,
       description_ar = excluded.description_ar,
       description_en = excluded.description_en,
       min_amount_usd = excluded.min_amount_usd,
       max_amount_usd = excluded.max_amount_usd,
       group_addresses = excluded.group_addresses,
       group_title = excluded.group_title,
       addresses_json = excluded.addresses_json,
       discount_enabled = excluded.discount_enabled,
       discount_percent = excluded.discount_percent,
       fee_percent = excluded.fee_percent,
       required_fields_json = excluded.required_fields_json,
       allowed_currencies_json = excluded.allowed_currencies_json,
       allowed_vip_ids_json = excluded.allowed_vip_ids_json,
       requires_proof = excluded.requires_proof,
       deposit_type = excluded.deposit_type,
       currency_code = excluded.currency_code,
       sam_api_token = excluded.sam_api_token,
       sam_wallet_id = excluded.sam_wallet_id,
       sam_provider = excluded.sam_provider,
       sam_verify_mode = excluded.sam_verify_mode,
       sort_order = excluded.sort_order,
       is_active = excluded.is_active`
  ).run(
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
    Number(row.fee_percent ?? 0),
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
  );
}

export function isDummyProvider(prov: { name?: string | null; api_url?: string | null }): boolean {
  const url = String(prov.api_url || '').toLowerCase();
  const name = String(prov.name || '').trim();
  return url.includes('example-provider.invalid') || name === 'ExtraGlobal Fulfillment API';
}

export function resolveProviderClientApiRoot(apiUrl: string): string {
  return resolveClientApiBaseRoot(apiUrl);
}

function getOrderMessageDefaults(): { default_accept_reply: string; default_reject_reply: string } {
  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'order_messages_json' LIMIT 1")
      .get() as { value: string } | undefined;
    if (row?.value) {
      const parsed = JSON.parse(row.value) as Record<string, unknown>;
      return {
        default_accept_reply: String(parsed.default_accept_reply || '').trim(),
        default_reject_reply: String(parsed.default_reject_reply || '').trim(),
      };
    }
  } catch {
    // ignore
  }
  return {
    default_accept_reply: DEFAULT_ORDER_MESSAGES.default_accept_reply,
    default_reject_reply: DEFAULT_ORDER_MESSAGES.default_reject_reply,
  };
}

export interface SmartAlertHooks {
  onOrderFinalized?: (orderId: number) => void;
  onProviderIssue?: (params: {
    providerId: number;
    providerName: string;
    reason: string;
    errorCode?: string;
    orderCode?: string;
    orderId?: number;
  }) => void;
}

let smartAlertHooks: SmartAlertHooks = {};

export function registerSmartAlertHooks(hooks: SmartAlertHooks): void {
  smartAlertHooks = hooks || {};
}

function refundOrderAtomically(
  orderId: number,
  providerStatus: string,
  normalizedStatus: CanonicalOrderStatus | '',
  extOrderId: string,
  extractedReply: string,
  rawResponse: string,
  rejectNote: string,
  elapsedSec?: number,
  providerErrorCode = '',
  providerLastError = '',
  completedAtSql?: string
): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const curOrd = db
      .prepare('SELECT id, user_id, order_code, status, total_price_usd, created_at, response_time_sec FROM orders WHERE id = ?')
      .get(orderId) as
      | {
          id: number;
          user_id: number;
          order_code: string;
          status: string;
          total_price_usd: number;
          created_at?: string;
          response_time_sec: number;
        }
      | undefined;

    if (!curOrd || curOrd.status === 'rejected' || curOrd.status === 'completed') {
      db.exec('COMMIT');
      return;
    }

    const existingRefund = db
      .prepare("SELECT id FROM wallet_transactions WHERE user_id = ? AND type = 'refund' AND reference_code = ? LIMIT 1")
      .get(curOrd.user_id, curOrd.order_code) as { id: number } | undefined;

    const cleanReply = String(extractedReply || '').trim().slice(0, 16000);
    const cleanRaw = String(rawResponse || '').slice(0, 60000);
    const cleanNormStatus = normalizedStatus || 'cancelled';
    const cleanNote = String(rejectNote || cleanReply || '').trim().slice(0, 16000);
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

    db.prepare(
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
       WHERE id = ?`
    ).run(
      providerStatus,
      cleanNormStatus,
      providerErrorCode,
      providerErrorCode,
      String(providerLastError || '').slice(0, 1000),
      cleanReply,
      cleanReply,
      cleanReply,
      cleanReply,
      cleanRaw,
      cleanRaw,
      extOrderId,
      extOrderId,
      computedElapsed,
      cleanNote,
      finalCompletedAtSql,
      curOrd.id
    );

    if (!existingRefund && Number(curOrd.total_price_usd || 0) > 0) {
      creditUserWalletWithDebtSettlement(curOrd.user_id, Number(curOrd.total_price_usd));
      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'refund', ?, 'provider_refund', ?, 'approved', ?)`
      ).run(curOrd.user_id, Number(curOrd.total_price_usd), curOrd.order_code, cleanNote.slice(0, 500));
    }
    db.exec('COMMIT');
    try {
      smartAlertHooks.onOrderFinalized?.(curOrd.id);
    } catch {
      // non-fatal alert hook
    }
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
  }
}

export async function dispatchOrderToExternalProvider(orderId: number): Promise<void> {
  const ord = db
    .prepare(
      `SELECT o.*, p.provider_id as prod_provider_id, p.provider_product_code
       FROM orders o
       JOIN products p ON p.id = o.product_id
       WHERE o.id = ?`
    )
    .get(orderId) as
    | {
        id: number;
        user_id: number;
        order_code: string;
        order_uuid: string;
        product_name_en: string;
        quantity: number;
        total_price_usd: number;
        status: string;
        created_at?: string;
        customer_inputs_json: string;
        provider_id: number | null;
        prod_provider_id: number | null;
        provider_product_code: string;
      }
    | undefined;

  if (!ord) return;
  const provId = ord.provider_id || ord.prod_provider_id;
  if (!provId) return;

  const prov = db.prepare('SELECT * FROM providers WHERE id = ? AND is_active = 1').get(provId) as
    | {
        id: number;
        name: string;
        api_url: string;
        api_token: string;
        provider_type?: string;
        auth_type?: string;
        auth_config_json?: string;
      }
    | undefined;

  if (!prov || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) return;

  const effectiveUuid = String(ord.order_uuid || '').trim() || crypto.randomUUID();
  if (!ord.order_uuid) {
    db.prepare('UPDATE orders SET order_uuid = ? WHERE id = ?').run(effectiveUuid, ord.id);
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
      productCode: ord.provider_product_code,
      productNameEn: ord.product_name_en,
      quantity: ord.quantity,
      inputs,
    });

    const res = await fetch(reqSpec.url, {
      method: reqSpec.method,
      headers: reqSpec.headers,
      ...(reqSpec.body !== undefined ? { body: reqSpec.body } : {}),
      signal: AbortSignal.timeout(10000),
    });

    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const rawText = await res.text().catch(() => '');
    const parsed = parseRawProviderBody(rawText);
    const serializedRaw = redactProviderSecret(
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
    const topStatusUpper = String(rawObj.status || '').trim().toUpperCase();
    const errCode = String(
      rawObj.code ?? inner.code ?? rawObj.error_code ?? (!res.ok && res.status >= 400 ? res.status : '')
    )
      .trim()
      .slice(0, 32);

    const hasKnownErrorCode =
      Boolean(errCode && CLIENT_API_STANDARD_ERROR_CODES[errCode]) && topStatusUpper !== 'OK';

    const isRejectedByProvider =
      topStatusUpper === 'ERROR' ||
      rawObj.ok === false ||
      rawObj.success === false ||
      Boolean(rawObj.error && !realExtOrderId) ||
      hasKnownErrorCode ||
      statusNorm.canonical === 'cancelled' ||
      statusNorm.canonical === 'refunded' ||
      statusNorm.canonical === 'failed' ||
      (!res.ok && res.status >= 400 && res.status < 500);

    const canonicalForExtraction: CanonicalOrderStatus | '' = isRejectedByProvider
      ? statusNorm.canonical === 'refunded' || statusNorm.canonical === 'failed'
        ? statusNorm.canonical
        : 'cancelled'
      : statusNorm.canonical;

    const extractedReply = redactProviderSecret(
      extractFullProviderReply(
        Object.keys(inner).length > 0 ? inner : rawObj,
        parsed,
        rawText,
        canonicalForExtraction
      ).slice(0, 16000),
      prov.api_token
    );

    const msgDefaults = getOrderMessageDefaults();

    if (isRejectedByProvider) {
      const translatedErr = translateProviderError(errCode, '', prov.provider_type);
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
      const provStatusVal = statusNorm.legacy === 'fail' ? 'fail' : 'reject';
      const eventTiming = resolveProviderFinalEventTimestamp({
        entry: Object.keys(inner).length > 0 ? inner : rawObj,
        fullPayload: parsed,
        createdAt: ord.created_at || startedAt,
        canonicalStatus: canonicalForExtraction || 'failed',
      });
      refundOrderAtomically(
        ord.id,
        provStatusVal,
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
      if (['100', '111', '120', '121', '122', '123', '130', '401', '402', '403', '429', '500', '502', '503'].includes(errCode) || res.status >= 500) {
        try {
          smartAlertHooks.onProviderIssue?.({
            providerId: prov.id,
            providerName: prov.name,
            reason: fullReason,
            errorCode: errCode || String(res.status || ''),
            orderCode: ord.order_code,
            orderId: ord.id,
          });
        } catch {
          // non-fatal
        }
      }
      return;
    }

    const ptypeNorm = normalizeProviderType(prov.provider_type);
    const isCompletedOnAccept =
      statusNorm.legacy === 'accept' &&
      (ptypeNorm === 'ahminix' ||
        ptypeNorm === 'technorex' ||
        (ptypeNorm === 'meqdad' && Boolean(extractedReply)));
    const nextStatus = statusNorm.canonical === 'completed' || isCompletedOnAccept ? 'completed' : 'processing';
    const providerStatusVal = statusNorm.legacy || (nextStatus === 'completed' ? 'done' : 'accept');
    const normalizedStatusVal =
      statusNorm.canonical || (nextStatus === 'completed' ? 'completed' : 'processing');

    const note =
      nextStatus === 'completed'
        ? buildOrderFinalNoteWithSiteDefault(
            extractedReply,
            msgDefaults.default_accept_reply,
            `تم التنفيذ بنجاح عبر المزود (${prov.name}) ✅`
          )
        : extractedReply ||
          (res.ok ? `تم الإرسال إلى المزود (${prov.name})` : `استجابة المزود (${res.status})`);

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

    db.prepare(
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
    ).run(
      nextStatus,
      providerStatusVal,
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
    );
    if (nextStatus === 'completed') {
      try {
        smartAlertHooks.onOrderFinalized?.(ord.id);
      } catch {
        // non-fatal
      }
    }
  } catch (err) {
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const errText = ((err as Error)?.message || 'تعذر الاتصال بالمزود').slice(0, 500);
    db.prepare(
      `UPDATE orders
       SET status = 'processing',
           provider_status = CASE WHEN provider_status = '' THEN 'wait' ELSE provider_status END,
           provider_normalized_status = CASE WHEN provider_normalized_status = '' THEN 'pending' ELSE provider_normalized_status END,
           provider_last_error = ?,
           response_time_sec = ?,
           admin_note = CASE WHEN admin_note = '' THEN ? ELSE admin_note END,
           provider_last_checked_at = datetime('now')
       WHERE id = ? AND status = 'pending'`
    ).run(errText, elapsedSec, `تمت محاولة الإرسال التلقائي إلى المزود (${prov.name})`, ord.id);
    try {
      smartAlertHooks.onProviderIssue?.({
        providerId: prov.id,
        providerName: prov.name,
        reason: errText,
        orderCode: ord.order_code,
        orderId: ord.id,
      });
    } catch {
      // non-fatal
    }
  }
}

export interface OrderSyncOutcome {
  ok: boolean;
  changed: boolean;
  status: string;
  normalizedStatus: string;
  error?: string;
}

/**
 * Applies a parsed provider status/webhook payload to a local order atomically.
 * Preserves the full raw payload & full extracted codes/replies with zero truncation.
 */
export function applyExternalProviderOrderPayload(
  orderId: number,
  prov: { id: number; name: string; provider_type?: string; api_token?: string },
  parsedPayload: unknown,
  rawText: string,
  elapsedOverride?: number
): OrderSyncOutcome {
  const ord = db
    .prepare(
      'SELECT id, order_code, order_uuid, api_order_id, status, created_at, response_time_sec FROM orders WHERE id = ?'
    )
    .get(orderId) as
    | {
        id: number;
        order_code: string;
        order_uuid: string;
        api_order_id: string;
        status: string;
        created_at: string;
        response_time_sec: number;
      }
    | undefined;

  if (!ord) return { ok: false, changed: false, status: '', normalizedStatus: '', error: 'الطلب غير موجود' };

  const serializedRaw = redactProviderSecret(
    serializeRawProviderResponse(rawText, parsedPayload),
    prov.api_token
  );
  const entry = extractOrderEntryFromStatusResponse(parsedPayload, {
    apiOrderId: ord.api_order_id,
    orderUuid: ord.order_uuid,
  });

  if (!entry) {
    db.prepare(
      `UPDATE orders
       SET provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
           provider_last_checked_at = datetime('now')
       WHERE id = ?`
    ).run(serializedRaw, serializedRaw, ord.id);
    return { ok: true, changed: false, status: ord.status, normalizedStatus: '' };
  }

  const rawStatus = extractRawStatusValue(entry);
  const statusNorm = normalizeProviderStatus(rawStatus);
  if (!statusNorm.canonical) {
    const parseErr = rawStatus
      ? `حالة غير معروفة من المزود: ${rawStatus}`
      : 'استجابة المزود لم تتضمن حقل الحالة';
    db.prepare(
      `UPDATE orders
       SET provider_raw_response = CASE WHEN ? != '' THEN ? ELSE provider_raw_response END,
           provider_last_error = ?,
           provider_last_checked_at = datetime('now')
       WHERE id = ?`
    ).run(serializedRaw, serializedRaw, parseErr.slice(0, 500), ord.id);
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: parseErr };
  }

  if (ord.status !== 'pending' && ord.status !== 'processing') {
    return { ok: true, changed: false, status: ord.status, normalizedStatus: statusNorm.canonical };
  }

  const extractedReply = redactProviderSecret(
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

  const msgDefaults = getOrderMessageDefaults();

  if (
    statusNorm.canonical === 'cancelled' ||
    statusNorm.canonical === 'refunded' ||
    statusNorm.canonical === 'failed'
  ) {
    const translatedErr = translateProviderError(errCode, '', prov.provider_type);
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
    refundOrderAtomically(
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
    return {
      ok: true,
      changed: true,
      status: 'rejected',
      normalizedStatus: statusNorm.canonical,
    };
  }

  const ptypeNorm = normalizeProviderType(prov.provider_type);
  const isCompletedOnAccept =
    statusNorm.legacy === 'accept' &&
    (ptypeNorm === 'ahminix' ||
      ptypeNorm === 'technorex' ||
      (ptypeNorm === 'meqdad' && Boolean(extractedReply)));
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

    db.prepare(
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
    ).run(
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
    );
    try {
      smartAlertHooks.onOrderFinalized?.(ord.id);
    } catch {
      // non-fatal
    }
    return {
      ok: true,
      changed: true,
      status: 'completed',
      normalizedStatus: 'completed',
    };
  }

  // Still pending / processing -> save raw response, normalized status & partial reply if present
  db.prepare(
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
  ).run(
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
  );
  return {
    ok: true,
    changed: false,
    status: 'processing',
    normalizedStatus: statusNorm.canonical,
  };
}

export async function syncExternalProviderOrderStatusDetailed(
  orderId: number,
  force = false
): Promise<OrderSyncOutcome> {
  const ord = db
    .prepare(
      `SELECT o.*, p.provider_id as prod_provider_id, p.provider_product_code
       FROM orders o
       JOIN products p ON p.id = o.product_id
       WHERE o.id = ?`
    )
    .get(orderId) as
    | {
        id: number;
        order_uuid: string;
        api_order_id: string;
        status: string;
        provider_id: number | null;
        prod_provider_id: number | null;
        provider_product_code: string;
        provider_last_checked_at: string;
      }
    | undefined;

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

  const prov = db.prepare('SELECT * FROM providers WHERE id = ? AND is_active = 1').get(provId) as
    | {
        id: number;
        name: string;
        api_url: string;
        api_token: string;
        provider_type?: string;
        auth_type?: string;
        auth_config_json?: string;
      }
    | undefined;

  if (!prov || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: 'المزوّد غير مفعّل أو رابطه غير صالح' };
  }
  if (!hasProviderAuthCredentials(prov)) {
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: 'بيانات مصادقة المزود غير مكتملة' };
  }

  const specs = buildStatusCheckRequestSpecs(prov, {
    apiOrderId: ord.api_order_id,
    orderUuid: ord.order_uuid,
  });

  if (specs.length === 0) {
    db.prepare("UPDATE orders SET provider_last_checked_at = datetime('now') WHERE id = ?").run(ord.id);
    return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: 'لا يوجد معرف طلب خارجي للاستعلام' };
  }

  let lastErr = '';
  for (const spec of specs) {
    try {
      const r = await fetch(spec.url, {
        method: spec.method,
        headers: spec.headers,
        ...(spec.body !== undefined ? { body: spec.body } : {}),
        signal: AbortSignal.timeout(9000),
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
      const outcome = applyExternalProviderOrderPayload(ord.id, prov, parsed, rawText);
      if (outcome.ok || outcome.changed) {
        return outcome;
      }
      if (outcome.error) lastErr = outcome.error;
    } catch (err) {
      lastErr = (err as Error)?.name === 'TimeoutError'
        ? `انتهت مهلة الاتصال بمزوّد ${prov.name}`
        : ((err as Error)?.message || `خطأ اتصال بمزوّد ${prov.name}`);
    }
  }

  db.prepare(
    `UPDATE orders
     SET provider_last_error = ?,
         provider_last_checked_at = datetime('now')
     WHERE id = ?`
  ).run(lastErr.slice(0, 500), ord.id);
  if (lastErr && /timeout|مهلة|اتصال|HTTP 5\d\d|HTTP 401|HTTP 403|HTTP 429/i.test(lastErr)) {
    try {
      smartAlertHooks.onProviderIssue?.({
        providerId: prov.id,
        providerName: prov.name,
        reason: lastErr,
        orderId: ord.id,
      });
    } catch {
      // non-fatal
    }
  }
  return { ok: false, changed: false, status: ord.status, normalizedStatus: '', error: lastErr || undefined };
}

export async function syncExternalProviderOrderStatus(orderId: number, force = false): Promise<boolean> {
  const res = await syncExternalProviderOrderStatusDetailed(orderId, force);
  return res.changed;
}

export async function syncOpenProviderOrdersDetailed(options?: {
  userId?: number;
  limit?: number;
}): Promise<{ synced: number; completed: number; rejected: number; errors: string[] }> {
  const limit = Math.max(1, Math.min(30, Number(options?.limit || 12)));
  const rows = options?.userId
    ? (db
        .prepare(
          `SELECT id FROM orders
           WHERE user_id = ?
             AND status IN ('pending', 'processing')
             AND provider_id IS NOT NULL
             AND (provider_last_checked_at = '' OR provider_last_checked_at <= datetime('now', '-5 seconds'))
           ORDER BY id DESC LIMIT ?`
        )
        .all(options.userId, limit) as Array<{ id: number }>)
    : (db
        .prepare(
          `SELECT id FROM orders
           WHERE status IN ('pending', 'processing')
             AND provider_id IS NOT NULL
             AND (provider_last_checked_at = '' OR provider_last_checked_at <= datetime('now', '-5 seconds'))
           ORDER BY id DESC LIMIT ?`
        )
        .all(limit) as Array<{ id: number }>);

  if (rows.length === 0) return { synced: 0, completed: 0, rejected: 0, errors: [] };
  const results = await Promise.allSettled(
    rows.map((r) => syncExternalProviderOrderStatusDetailed(r.id, false))
  );

  let synced = 0;
  let completed = 0;
  let rejected = 0;
  const errors: string[] = [];
  for (let i = 0; i < results.length; i += 1) {
    const r = results[i];
    if (r.status === 'fulfilled') {
      synced += 1;
      if (r.value.changed && r.value.status === 'completed') completed += 1;
      else if (r.value.changed && r.value.status === 'rejected') rejected += 1;
      if (!r.value.ok && r.value.error) errors.push(`#${rows[i].id}: ${r.value.error}`);
    } else {
      errors.push(`#${rows[i].id}: ${(r.reason as Error)?.message || 'sync error'}`);
    }
  }
  return { synced, completed, rejected, errors };
}

export async function syncOpenProviderOrders(options?: { userId?: number; limit?: number }): Promise<void> {
  await syncOpenProviderOrdersDetailed(options);
}

export const UPLOADS_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.cwd(), process.env.UPLOADS_DIR)
  : path.resolve(process.cwd(), 'data', 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function validateImageDataUrl(dataUrl: string): { ext: string; mime: string; bytes: Buffer } {
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!match) {
    throw new Error('صيغة الصورة غير مدعومة (يرجى رفع PNG أو JPG أو WEBP فقط)');
  }
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0 || bytes.length > 1_500_000) {
    throw new Error('حجم الصورة يجب أن لا يتجاوز 1.5 ميجابايت');
  }

  // Magic-byte signature check
  const isPng = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp =
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP';

  if ((ext === 'png' && !isPng) || (ext === 'jpg' && !isJpg) || (ext === 'webp' && !isWebp)) {
    throw new Error('محتوى ملف الصورة لا يطابق الصيغة المحددة');
  }

  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return { ext, mime, bytes };
}

export function saveValidatedImageDataUrl(dataUrl: string): string {
  const { ext, bytes } = validateImageDataUrl(dataUrl);
  const filename = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, filename);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('مسار غير صالح');
  }
  fs.writeFileSync(targetPath, bytes);
  return `/uploads/${filename}`;
}

export async function saveValidatedImageDataUrlAsync(dataUrl: string): Promise<{
  url: string;
  fallback_url: string;
  key: string;
  mime: string;
  size: number;
  storage: 'r2' | 'local';
}> {
  const { ext, mime, bytes } = validateImageDataUrl(dataUrl);
  const filename = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  const r2Key = `media/${filename}`;

  const targetPath = path.resolve(UPLOADS_DIR, filename);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('مسار غير صالح');
  }
  fs.writeFileSync(targetPath, bytes);

  if (isR2S3Configured()) {
    try {
      const r2Res = await uploadObjectToR2(r2Key, bytes, mime);
      return {
        url: r2Res.publicUrl,
        fallback_url: `/uploads/${filename}`,
        key: r2Key,
        mime,
        size: bytes.length,
        storage: 'r2',
      };
    } catch {
      // Fallback to local persisted upload if R2 S3 upload fails transiently
    }
  }

  return {
    url: `/uploads/${filename}`,
    fallback_url: `/uploads/${filename}`,
    key: r2Key,
    mime,
    size: bytes.length,
    storage: 'local',
  };
}

export interface ProviderRequiredFieldSpec {
  key: string;
  label_ar: string;
  label_en: string;
  placeholder_ar: string;
  placeholder_en: string;
  required: boolean;
  type: string;
}

export interface NormalizedProviderProduct {
  provider_product_code: string;
  name: string;
  name_ar: string;
  name_en: string;
  category_name: string;
  price: number;
  base_price: number;
  min_qty: number;
  max_qty: number;
  qty_values: unknown;
  qty_values_json: string;
  provider_product_type: string;
  parent_external_id: string;
  is_available: boolean;
  image_url: string;
  params: string[];
  required_fields: ProviderRequiredFieldSpec[];
  sort_order: number;
  description: string;
}

const KNOWN_PARAM_LABELS: Record<string, { ar: string; en: string }> = {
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

function resolveProviderAssetUrl(rawImg: unknown, baseRoot = ''): string {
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

export function mapProviderParamsToRequiredFields(rawParams: unknown): ProviderRequiredFieldSpec[] {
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

  const fields: ProviderRequiredFieldSpec[] = [];
  const seenKeys = new Set<string>();

  for (const entry of arr) {
    if (typeof entry === 'string') {
      const key = entry.trim().slice(0, 60);
      if (!key || seenKeys.has(key.toLowerCase())) continue;
      seenKeys.add(key.toLowerCase());
      const known = KNOWN_PARAM_LABELS[key.toLowerCase()];
      const labelAr = known ? known.ar : key;
      const labelEn = known ? known.en : key;
      fields.push({
        key,
        label_ar: labelAr,
        label_en: labelEn,
        placeholder_ar: labelAr,
        placeholder_en: labelEn,
        required: true,
        type: 'text',
      });
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      const key = String(obj.key || obj.name || obj.param || obj.field || '').trim().slice(0, 60);
      if (!key || seenKeys.has(key.toLowerCase())) continue;
      seenKeys.add(key.toLowerCase());
      const known = KNOWN_PARAM_LABELS[key.toLowerCase()];
      const labelAr = String(obj.label_ar || obj.title_ar || obj.label || obj.title || known?.ar || key).trim();
      const labelEn = String(obj.label_en || obj.title_en || obj.label || obj.title || known?.en || key).trim();
      fields.push({
        key,
        label_ar: labelAr,
        label_en: labelEn,
        placeholder_ar: String(obj.placeholder_ar || obj.placeholder || labelAr),
        placeholder_en: String(obj.placeholder_en || obj.placeholder || labelEn),
        required: obj.required !== false,
        type: String(obj.type || 'text').trim() || 'text',
      });
    }
  }

  return fields;
}

function extractCollectionList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const entries = Object.values(raw as Record<string, unknown>);
    if (
      entries.length > 0 &&
      entries.every((v) => v && typeof v === 'object' && !Array.isArray(v))
    ) {
      return entries;
    }
  }
  return [];
}

function hasProductPriceProperty(item: Record<string, unknown>): boolean {
  for (const k of ['price', 'base_price', 'price_usd', 'sell_price', 'cost', 'rate', 'amount']) {
    if (
      Object.prototype.hasOwnProperty.call(item, k) &&
      item[k] !== null &&
      item[k] !== undefined &&
      item[k] !== ''
    ) {
      const n = Number(item[k]);
      if (Number.isFinite(n)) return true;
    }
  }
  return false;
}

function looksLikeCategoryEntry(item: Record<string, unknown>): boolean {
  const typeStr = String(item.type ?? item.kind ?? '').trim().toLowerCase();
  if (['category', 'folder', 'group', 'section', 'subcategory'].includes(typeStr)) return true;
  if (item.is_category === true || Number(item.is_category) === 1 || item.has_children === true) return true;
  if (
    item.subcategories !== undefined ||
    item.sub_categories !== undefined ||
    item.children !== undefined ||
    item.child_categories !== undefined
  ) {
    return true;
  }
  if (!hasProductPriceProperty(item) && (item.name || item.name_ar || item.name_en || item.title)) {
    return true;
  }
  return false;
}

function extractInlineCategoriesFromObject(obj: Record<string, unknown>): unknown[] {
  for (const key of [
    'categories',
    'subcategories',
    'sub_categories',
    'children',
    'child_categories',
    'groups',
    'sections',
    'cats',
    'folders',
  ]) {
    const list = extractCollectionList(obj[key]);
    if (list.length > 0) return list;
  }
  return [];
}

function extractInlineProductsFromObject(obj: Record<string, unknown>): unknown[] {
  for (const key of ['products', 'services', 'items', 'packages', 'offers', 'cards', 'list']) {
    const list = extractCollectionList(obj[key]);
    if (list.length > 0) return list;
  }
  return [];
}

export function normalizeProviderCatalogItems(rawPayload: unknown, baseRoot = ''): NormalizedProviderProduct[] {
  let list: unknown[] = extractCollectionList(rawPayload);
  if (list.length === 0 && rawPayload && typeof rawPayload === 'object') {
    const obj = rawPayload as Record<string, unknown>;
    const containers = [
      obj,
      obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data) ? (obj.data as Record<string, unknown>) : null,
      obj.result && typeof obj.result === 'object' && !Array.isArray(obj.result) ? (obj.result as Record<string, unknown>) : null,
      obj.content && typeof obj.content === 'object' && !Array.isArray(obj.content) ? (obj.content as Record<string, unknown>) : null,
    ].filter((c): c is Record<string, unknown> => Boolean(c));

    for (const c of containers) {
      const found = extractInlineProductsFromObject(c);
      if (found.length > 0) {
        list = found;
        break;
      }
    }
    if (list.length === 0) {
      const dataArr = extractCollectionList(obj.data);
      if (dataArr.length > 0) list = dataArr;
    }
  }

  const out: NormalizedProviderProduct[] = [];
  for (let idx = 0; idx < list.length; idx += 1) {
    const row = list[idx];
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const code = String(
      item.id ??
        item.product_id ??
        item.service_id ??
        item.service ??
        item.package_id ??
        item.external_product_id ??
        item.code ??
        item.sku ??
        ''
    )
      .trim()
      .slice(0, 120);
    const nameAr = String(item.name_ar ?? item.name ?? item.title ?? '').trim();
    const nameEn = String(item.name_en ?? item.name ?? item.title ?? nameAr).trim();
    const displayName = nameAr || nameEn;
    if (!code || !displayName) continue;

    const rawPrice = Number(
      item.price ?? item.base_price ?? item.price_usd ?? item.sell_price ?? item.cost ?? item.rate ?? item.amount ?? 0
    );
    const price = Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;
    const rawBasePrice = Number(item.base_price ?? price);
    const basePrice = Number.isFinite(rawBasePrice) && rawBasePrice >= 0 ? rawBasePrice : price;

    let minQty = clampSafeQty(item.min_qty ?? item.min, 1);
    let maxQty = clampSafeQty(item.max_qty ?? item.max, Math.max(minQty, 100), minQty);
    let qtyValuesJson = '';
    const hasQtyValues = Object.prototype.hasOwnProperty.call(item, 'qty_values');
    const rawQtyValues = hasQtyValues ? item.qty_values : undefined;

    if (hasQtyValues) {
      if (rawQtyValues === null) {
        qtyValuesJson = 'null';
        minQty = 1;
        maxQty = 1;
      } else if (Array.isArray(rawQtyValues)) {
        qtyValuesJson = JSON.stringify(rawQtyValues);
        const nums = rawQtyValues.map(Number).filter((n) => Number.isFinite(n) && n > 0);
        if (nums.length > 0) {
          minQty = clampSafeQty(Math.min(...nums), 1);
          maxQty = clampSafeQty(Math.ceil(Math.max(...nums)), minQty, minQty);
        }
      } else if (typeof rawQtyValues === 'object') {
        const qObj = rawQtyValues as Record<string, unknown>;
        qtyValuesJson = JSON.stringify(qObj);
        minQty = clampSafeQty(qObj.min ?? qObj.min_qty, minQty);
        maxQty = clampSafeQty(qObj.max ?? qObj.max_qty, Math.max(minQty, maxQty), minQty);
      }
    }

    const statusStr = String(item.status ?? '').toLowerCase();
    const isAvailable =
      item.available !== false &&
      item.in_stock !== false &&
      Number(item.is_available ?? 1) !== 0 &&
      statusStr !== 'unavailable' &&
      statusStr !== 'out_of_stock' &&
      statusStr !== 'disabled';

    const imageUrl = resolveProviderAssetUrl(
      item.image_url ?? item.image ?? item.icon ?? item.category_img ?? '',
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
    const requiredFields = mapProviderParamsToRequiredFields(rawFieldsSource);
    const paramsList = requiredFields.map((f) => f.key);
    const sortOrder = clampSafeSortOrder(item.sort_order ?? item.position ?? item.order ?? item.sort, idx);

    const mainCatName = String(
      item.category_path ?? item.category_name ?? item.category ?? item.parent_name ?? item.group_name ?? ''
    ).trim();
    const subCatName = String(item.subcategory_name ?? item.sub_category_name ?? item.sub_category ?? '').trim();
    const combinedCategoryName =
      mainCatName && subCatName && !mainCatName.toLowerCase().includes(subCatName.toLowerCase())
        ? `${mainCatName} > ${subCatName}`
        : mainCatName || subCatName;

    out.push({
      provider_product_code: code,
      name: displayName,
      name_ar: nameAr || displayName,
      name_en: nameEn || displayName,
      category_name: combinedCategoryName,
      price,
      base_price: basePrice,
      min_qty: minQty,
      max_qty: maxQty,
      qty_values: rawQtyValues ?? null,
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
      is_available: isAvailable,
      image_url: imageUrl,
      params: paramsList,
      required_fields: requiredFields,
      sort_order: sortOrder,
      description: String(item.description_ar ?? item.description ?? '').trim(),
    });
  }
  return out;
}

export interface FetchCatalogOptions {
  productsId?: string;
  baseOnly?: boolean;
  categoryId?: string;
  parentId?: string;
  forceRefresh?: boolean;
  rateLimiter?: ProviderRateLimitController;
  maxInlineRetryWaitMs?: number;
}

export async function fetchExternalProviderCatalog(
  prov: {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  },
  opts?: FetchCatalogOptions
): Promise<NormalizedProviderProduct[]> {
  if (!prov.api_url || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح أو محظور`);
  }

  const cacheKey = buildProviderCatalogCacheKey(prov, opts);
  if (!opts?.forceRefresh) {
    const cached = getCachedProviderCatalog<NormalizedProviderProduct>(cacheKey);
    if (cached) return cached;
  }

  const limiter = opts?.rateLimiter || sharedProviderRateLimiter;
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const maxPages = Math.max(1, Math.min(200, Number(cfg.max_pages || 25)));
  const seenCodes = new Set<string>();
  const allItems: NormalizedProviderProduct[] = [];

  let page = 1;
  let cursor = '';
  let nextPageUrl = '';

  for (let pageLoop = 0; pageLoop < maxPages; pageLoop += 1) {
    if (nextPageUrl && !isSafeExternalApiUrl(nextPageUrl)) break;

    const reqSpec = buildCatalogFetchRequestSpec(prov, {
      productsId: opts?.productsId,
      baseOnly: opts?.baseOnly,
      categoryId: opts?.categoryId,
      parentId: opts?.parentId,
      page,
      cursor: cursor || undefined,
      nextPageUrl: nextPageUrl || undefined,
    });

    const scheduled = await limiter.schedule<{
      payload: unknown;
      pageItems: NormalizedProviderProduct[];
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

        if (isRateLimitPayloadOrStatus(res.status, payload, rawText)) {
          return {
            httpStatus: res.status || 429,
            retryAfterHeader: res.headers.get('retry-after'),
            parsedBody: payload,
            rawText,
          };
        }

        const obj =
          payload && typeof payload === 'object' && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : null;
        const objErrCode = obj ? String(obj.code ?? obj.error_code ?? '').trim() : '';
        const hasPayloadError = Boolean(
          obj &&
            (statusUpper === 'ERROR' ||
              obj.ok === false ||
              obj.success === false ||
              obj.error ||
              (objErrCode && CLIENT_API_STANDARD_ERROR_CODES[objErrCode] && statusUpper !== 'OK'))
        );

        if (!res.ok || !payload || typeof payload === 'string' || hasPayloadError) {
          const safeObj = obj || {};
          const errCode = safeObj.code ?? safeObj.error_code ?? (!res.ok ? res.status : '');
          const rawMsg = String(safeObj.message || safeObj.error || (typeof payload === 'string' ? payload.slice(0, 160) : '') || '');
          const translated = translateProviderError(errCode, rawMsg, prov.provider_type);
          throw new Error(translated || `تعذر جلب المنتجات من المزود ${prov.name} (HTTP ${res.status})`);
        }

        const pageItems = normalizeProviderCatalogItems(payload, reqSpec.baseRoot);
        const nextStep = extractPaginationNextStep(payload, page, pageItems.length);
        return {
          httpStatus: res.status,
          retryAfterHeader: res.headers.get('retry-after'),
          parsedBody: payload,
          rawText,
          value: { payload, pageItems, nextStep },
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

  // Only cache clean unfiltered/common queries so single-shot searches aren't stale, still short-TTL (90s)
  setCachedProviderCatalog(cacheKey, allItems, 90_000);
  return allItems;
}

export interface NormalizedProviderCategory {
  id: string;
  name: string;
  name_en: string;
  parent_id: string;
  image_url: string;
  sort_order: number;
  inline_categories?: NormalizedProviderCategory[];
  inline_products?: NormalizedProviderProduct[];
}

function normalizeProviderCategoryList(
  rawCategories: unknown[],
  parentCategoryId: string,
  baseRoot: string,
  depthGuard = 0
): NormalizedProviderCategory[] {
  if (depthGuard > 12) return [];
  return rawCategories
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c, idx) => {
      const id = String(c.id ?? c.category_id ?? c.cat_id ?? c.group_id ?? '').trim();
      const name = String(c.name_ar ?? c.name ?? c.title ?? '').trim();
      const nameEn = String(c.name_en ?? c.name ?? c.title ?? c.name_ar ?? '').trim();
      const inlineRawCats = extractInlineCategoriesFromObject(c);
      const inlineRawProds = extractInlineProductsFromObject(c);
      const inlineCategories =
        inlineRawCats.length > 0 && id
          ? normalizeProviderCategoryList(inlineRawCats, id, baseRoot, depthGuard + 1)
          : undefined;
      const inlineProducts =
        inlineRawProds.length > 0 ? normalizeProviderCatalogItems(inlineRawProds, baseRoot) : undefined;
      return {
        id,
        name,
        name_en: nameEn || name,
        parent_id: String(c.parent_id ?? parentCategoryId ?? '0').trim(),
        image_url: resolveProviderAssetUrl(c.image_url ?? c.image ?? c.icon ?? c.category_img ?? '', baseRoot),
        sort_order: clampSafeSortOrder(c.sort_order ?? c.position ?? c.order ?? c.sort, idx),
        ...(inlineCategories && inlineCategories.length > 0 ? { inline_categories: inlineCategories } : {}),
        ...(inlineProducts && inlineProducts.length > 0 ? { inline_products: inlineProducts } : {}),
      };
    })
    .filter((c) => c.id && c.name);
}

export function parseProviderContentPayload(
  payload: unknown,
  categoryId: string | number = 0,
  baseRoot = ''
): { categories: NormalizedProviderCategory[]; products: NormalizedProviderProduct[] } {
  let rawCategories: unknown[] = [];
  let rawProductsPayload: unknown[] = [];

  if (Array.isArray(payload)) {
    const arr = payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    const hasCatLike = arr.some((x) => looksLikeCategoryEntry(x));
    if (hasCatLike) {
      rawCategories = arr.filter((x) => looksLikeCategoryEntry(x));
      rawProductsPayload = arr.filter((x) => !looksLikeCategoryEntry(x) && hasProductPriceProperty(x));
    } else {
      rawProductsPayload = arr;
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
      if (rawCategories.length === 0) {
        const foundCats = extractInlineCategoriesFromObject(node);
        if (foundCats.length > 0) rawCategories = foundCats;
      }
      if (rawProductsPayload.length === 0) {
        const foundProds = extractInlineProductsFromObject(node);
        if (foundProds.length > 0) rawProductsPayload = foundProds;
      }
    }

    if (rawCategories.length === 0 && rawProductsPayload.length === 0) {
      const mixedArr = extractCollectionList(pObj.data).length > 0
        ? extractCollectionList(pObj.data)
        : extractCollectionList(pObj.result);
      if (mixedArr.length > 0) {
        const objs = mixedArr.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
        rawCategories = objs.filter((x) => looksLikeCategoryEntry(x));
        rawProductsPayload = objs.filter((x) => !looksLikeCategoryEntry(x) && hasProductPriceProperty(x));
      }
    }
  }

  const parentCatStr = String(categoryId ?? '0').trim() || '0';
  const categories = normalizeProviderCategoryList(rawCategories, parentCatStr, baseRoot);
  const products = normalizeProviderCatalogItems(rawProductsPayload, baseRoot);
  return { categories, products };
}

export async function fetchExternalProviderContent(
  prov: {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  },
  categoryId: string | number = 0,
  opts?: { rateLimiter?: ProviderRateLimitController; maxInlineRetryWaitMs?: number }
): Promise<{ categories: NormalizedProviderCategory[]; products: NormalizedProviderProduct[] }> {
  if (!prov.api_url || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح أو محظور`);
  }

  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const protocolMode = resolveCatalogProtocolMode(prov);
  const catStr = String(categoryId ?? '0').trim() || '0';

  // For SMM / Custom REST without explicit categories_url, derive categories smoothly from cached full catalog!
  if (protocolMode !== 'client_api' && !cfg.categories_url) {
    const catalog = await fetchExternalProviderCatalog(prov, {
      rateLimiter: opts?.rateLimiter,
      maxInlineRetryWaitMs: opts?.maxInlineRetryWaitMs,
    });
    if (catStr === '0') {
      const catMap = new Map<string, NormalizedProviderCategory>();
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

  const limiter = opts?.rateLimiter || sharedProviderRateLimiter;
  const reqSpec = buildContentTreeRequestSpec(prov, catStr);

  const scheduled = await limiter.schedule<{
    ok: boolean;
    httpStatus: number;
    payload: unknown;
    parsed: { categories: NormalizedProviderCategory[]; products: NormalizedProviderProduct[] } | null;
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

      if (isRateLimitPayloadOrStatus(res.status, payload, rawText)) {
        return {
          httpStatus: res.status || 429,
          retryAfterHeader: res.headers.get('retry-after'),
          parsedBody: payload,
          rawText,
        };
      }

      const obj =
        payload && !Array.isArray(payload) && typeof payload === 'object'
          ? (payload as Record<string, unknown>)
          : null;
      const objErrCode = obj ? String(obj.code ?? obj.error_code ?? '').trim() : '';
      const hasPayloadError = Boolean(
        obj &&
          (statusUpper === 'ERROR' ||
            obj.ok === false ||
            obj.success === false ||
            obj.error ||
            (objErrCode && CLIENT_API_STANDARD_ERROR_CODES[objErrCode] && statusUpper !== 'OK'))
      );

      if (!res.ok || !payload || typeof payload === 'string' || hasPayloadError) {
        const errorObj = obj || {};
        return {
          httpStatus: res.status,
          retryAfterHeader: res.headers.get('retry-after'),
          parsedBody: payload,
          rawText,
          value: {
            ok: false,
            httpStatus: res.status,
            payload,
            parsed: null,
            errorObj,
          },
        };
      }

      const parsed = parseProviderContentPayload(payload, catStr, reqSpec.baseRoot);
      return {
        httpStatus: res.status,
        retryAfterHeader: res.headers.get('retry-after'),
        parsedBody: payload,
        rawText,
        value: {
          ok: true,
          httpStatus: res.status,
          payload,
          parsed,
          errorObj: {},
        },
      };
    },
    { maxInlineRetryWaitMs: opts?.maxInlineRetryWaitMs }
  );

  const tryFilteredCatalogFallback = async () => {
    if (!catStr || catStr === '0') return null;
    try {
      let filteredProds: NormalizedProviderProduct[] | null = null;
      try {
        filteredProds = await fetchExternalProviderCatalog(prov, { categoryId: catStr, rateLimiter: limiter });
      } catch (err) {
        if (isProviderRateLimitError(err)) throw err;
      }
      if (!filteredProds || filteredProds.length === 0) {
        try {
          filteredProds = await fetchExternalProviderCatalog(prov, { parentId: catStr, rateLimiter: limiter });
        } catch (err) {
          if (isProviderRateLimitError(err)) throw err;
        }
      }
      if (!filteredProds) return null;
      const matchingProds = filteredProds.filter((p) => {
        const pid = String(p.parent_external_id || '').trim();
        return pid === catStr;
      });
      if (matchingProds.length > 0) {
        return { categories: [] as NormalizedProviderCategory[], products: matchingProds };
      }
      const distinctParents = new Set(
        filteredProds.map((p) => String(p.parent_external_id || '').trim()).filter(Boolean)
      );
      if (filteredProds.length > 0 && distinctParents.size === 0) {
        return { categories: [] as NormalizedProviderCategory[], products: filteredProds };
      }
      if (filteredProds.length === 0) {
        return { categories: [] as NormalizedProviderCategory[], products: [] as NormalizedProviderProduct[] };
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
    const errMsg = translateProviderError(
      outcome.errorObj.code ?? outcome.errorObj.error_code ?? '',
      String(outcome.errorObj.message || outcome.errorObj.error || ''),
      prov.provider_type
    );
    throw new Error(errMsg || `تعذر جلب تصنيفات ومحتوى المزود ${prov.name} (HTTP ${outcome.httpStatus})`);
  }

  // If a non-root node returned empty categories and empty products, try ?category_id= / ?parent_id= fallback on /client/api/products
  if (outcome.parsed.categories.length === 0 && outcome.parsed.products.length === 0 && catStr !== '0') {
    const probe = await tryFilteredCatalogFallback();
    if (probe && probe.products.length > 0) {
      return probe;
    }
  }

  return outcome.parsed;
}

export interface NormalizedProviderProfile {
  status: string;
  balance: number;
  currency: string;
  user_display: string;
  email: string;
  raw_user: unknown;
  fetched_at: string;
  ok: boolean;
  detected_protocol?: string;
  error?: string;
}

export { applyProviderPresetDefaults };

export async function fetchAndAutoConfigureProviderProfile(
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
  if (!prov.api_url || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح أو محظور`);
  }
  if (!hasProviderAuthCredentials(prov)) {
    throw new Error(`يرجى إدخال مفتاح الـ API للمزود (${prov.name}) وحفظه أولاً`);
  }
  return autoDetectAndFetchProviderProfile(prov, {
    forceAutoDetect: opts.forceAutoDetect,
    isSafeUrl: isSafeExternalApiUrl,
    translateError: translateProviderError,
  });
}

export async function fetchExternalProviderProfile(prov: {
  id: number;
  name: string;
  api_url: string;
  api_token: string;
  provider_type?: string;
  auth_type?: string;
  auth_config_json?: string;
}): Promise<NormalizedProviderProfile> {
  const result = await fetchAndAutoConfigureProviderProfile(prov);
  return result.profile;
}


