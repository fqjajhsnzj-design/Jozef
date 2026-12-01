import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.ts';
import { getR2Config, isR2S3Configured, uploadObjectToR2 } from './r2.ts';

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

export const DEFAULT_GOOGLE_CLIENT_ID =
  '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com';

export const DEFAULT_THEME_COLORS = {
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
    logoUrl: '',
    colors: { ...DEFAULT_THEME_COLORS },
    spinner: {
      arcColor: DEFAULT_THEME_COLORS.spinner_arc,
      gemColor: DEFAULT_THEME_COLORS.spinner_gem,
      ringTrackColor: '#FFE4E6',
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
    current.logoUrl = patch.logoUrl;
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
      arcColor: nextColors.spinner_arc || current.spinner?.arcColor || '#BE123C',
      gemColor: nextColors.spinner_gem || current.spinner?.gemColor || '#E11D48',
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
    site_logo_url: '',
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
    debit_balance_usd: Number(row.debit_balance_usd || 0),
    debit_enabled: Boolean(row.debit_enabled),
    debit_limit_usd: Number(row.debit_limit_usd || 0),
    vip_tier_id: row.vip_tier_id || null,
    vip_tier: vipTier || null,
    discount_percent: normalizeUserDiscountPercent(row.discount_percent),
    referral_code: row.referral_code || `EX${row.id}REF`,
    preferred_currency: row.preferred_currency || 'USD',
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

export const ZEIN_ERROR_CODES: Record<string, { ar: string; en: string }> = {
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

export const ALFAORE_ERROR_CODES: Record<string, { ar: string; en: string }> = {
  // General API Error Codes
  '120': { ar: 'رمز API Token مطلوب لإتمام الطلب', en: 'API token is required' },
  '121': { ar: 'رمز API Token غير صالح', en: 'API token invalid' },
  '122': { ar: 'غير مسموح باستخدام الـ API لهذا الحساب لدى المزود', en: 'API is not allowed for this account' },
  '123': { ar: 'عنوان الـ IP غير مصرح له بالوصول إلى واجهة المزود', en: 'Unauthorized IP address' },
  '130': { ar: 'موقع المزود في وضع الصيانة حالياً', en: 'Provider site in maintenance mode' },
  // Order Error Codes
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

export type CanonicalProviderType = 'meqdad' | 'technorex' | 'ahminix';
export const SUPPORTED_PROVIDER_TYPES = ['meqdad', 'technorex', 'ahminix'] as const;

export function normalizeProviderType(raw: unknown): CanonicalProviderType {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'technorex' || s === 'alfaore_store') return 'technorex';
  if (s === 'ahminix' || s === 'zein_store') return 'ahminix';
  return 'meqdad';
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
export const SUPPORTED_PROVIDER_AUTH_TYPES = [
  'api_token',
  'bearer',
  'x_api_key',
  'basic',
  'hmac',
  'query_body',
  'custom_headers',
] as const;

export type ProviderAuthType = (typeof SUPPORTED_PROVIDER_AUTH_TYPES)[number];

const FORBIDDEN_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'cookie',
]);

function sanitizeSafeHeaderName(name: unknown, fallback: string): string {
  const clean = String(name ?? '').trim().slice(0, 64);
  if (!clean || !/^[A-Za-z0-9-]+$/.test(clean) || FORBIDDEN_AUTH_HEADERS.has(clean.toLowerCase())) {
    return fallback;
  }
  return clean;
}

function sanitizeSafeParamName(name: unknown, fallback: string): string {
  const clean = String(name ?? '').trim().slice(0, 64);
  if (!clean || !/^[A-Za-z0-9_.-]+$/.test(clean)) {
    return fallback;
  }
  return clean;
}

export function normalizeProviderAuthConfig(raw: unknown): Record<string, unknown> {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  const out: Record<string, unknown> = {};
  if (obj.header_name !== undefined) {
    out.header_name = sanitizeSafeHeaderName(obj.header_name, 'X-API-Key');
  }
  if (obj.param_name !== undefined) {
    out.param_name = sanitizeSafeParamName(obj.param_name, 'token');
  }
  if (obj.basic_user !== undefined) {
    out.basic_user = String(obj.basic_user ?? '').trim().slice(0, 200);
  }
  if (obj.basic_pass !== undefined) {
    out.basic_pass = String(obj.basic_pass ?? '').slice(0, 300);
  }
  if (obj.hmac_secret !== undefined) {
    out.hmac_secret = String(obj.hmac_secret ?? '').slice(0, 300);
  }
  if (obj.signature_header !== undefined) {
    out.signature_header = sanitizeSafeHeaderName(obj.signature_header, 'X-Signature');
  }
  if (obj.timestamp_header !== undefined) {
    out.timestamp_header = sanitizeSafeHeaderName(obj.timestamp_header, 'X-Timestamp');
  }
  if (obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
      const safeKey = sanitizeSafeHeaderName(k, '');
      const safeVal = String(v ?? '').replace(/[\r\n]/g, '').trim().slice(0, 500);
      if (safeKey && safeVal) cleanHeaders[safeKey] = safeVal;
    }
    if (Object.keys(cleanHeaders).length > 0) {
      out.headers = cleanHeaders;
    }
  }
  return out;
}

export function buildProviderAuthRequest(
  prov: {
    api_token?: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  },
  targetUrl: URL,
  method: 'GET' | 'POST' = 'GET',
  bodyObj?: Record<string, unknown>
): { url: string; headers: Record<string, string>; body?: string } {
  const token = String(prov.api_token || '').trim();
  const rawPtype = String(prov.provider_type || 'meqdad').toLowerCase();
  const rawAuthType = String(prov.auth_type || 'api_token').toLowerCase();
  const authType: ProviderAuthType = (SUPPORTED_PROVIDER_AUTH_TYPES as readonly string[]).includes(rawAuthType)
    ? (rawAuthType as ProviderAuthType)
    : 'api_token';
  const cfg = normalizeProviderAuthConfig(prov.auth_config_json);

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const nextUrl = new URL(targetUrl.toString());
  const nextBody = bodyObj ? { ...bodyObj } : undefined;

  if (authType === 'bearer') {
    if (token) headers.Authorization = `Bearer ${token}`;
  } else if (authType === 'x_api_key') {
    const hName = sanitizeSafeHeaderName(cfg.header_name, 'X-API-Key');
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
      headers.Authorization = `Basic ${Buffer.from(`${basicUser}:${basicPass}`, 'utf8').toString('base64')}`;
    }
  } else if (authType === 'query_body') {
    const pName = sanitizeSafeParamName(cfg.param_name, 'token');
    if (token) {
      nextUrl.searchParams.set(pName, token);
      if (method === 'POST' && nextBody) {
        nextBody[pName] = token;
      }
    }
  } else if (authType === 'custom_headers') {
    if (token) headers['api-token'] = token;
    const customMap = (cfg.headers && typeof cfg.headers === 'object' ? cfg.headers : {}) as Record<string, string>;
    for (const [k, v] of Object.entries(customMap)) {
      headers[k] = v;
    }
  } else if (authType === 'hmac') {
    const secret = String(cfg.hmac_secret || token || '').trim();
    const ts = String(Math.floor(Date.now() / 1000));
    const bodyStrForSig = nextBody ? JSON.stringify(nextBody) : '';
    const sigHeader = sanitizeSafeHeaderName(cfg.signature_header, 'X-Signature');
    const tsHeader = sanitizeSafeHeaderName(cfg.timestamp_header, 'X-Timestamp');
    if (token) {
      const keyHeader = sanitizeSafeHeaderName(cfg.header_name, 'api-token');
      headers[keyHeader] = token;
    }
    headers[tsHeader] = ts;
    if (secret) {
      const signingPayload = `${ts}:${method}:${nextUrl.pathname}${nextUrl.search}:${bodyStrForSig}`;
      headers[sigHeader] = crypto.createHmac('sha256', secret).update(signingPayload).digest('hex');
    }
  } else {
    // Default 'api_token' — preserves Meqdad, Technorex, ahminix & legacy /v1/orders compatibility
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

  return {
    url: nextUrl.toString(),
    headers,
    ...(body !== undefined ? { body } : {}),
  };
}

export function hasProviderAuthCredentials(prov: {
  api_token?: string;
  auth_type?: string;
  auth_config_json?: string;
}): boolean {
  if (String(prov.api_token || '').trim()) return true;
  const authType = String(prov.auth_type || 'api_token').toLowerCase();
  const cfg = normalizeProviderAuthConfig(prov.auth_config_json);
  if (authType === 'basic') {
    return Boolean(String(cfg.basic_user || '').trim() || String(cfg.basic_pass || ''));
  }
  if (authType === 'hmac') {
    return Boolean(String(cfg.hmac_secret || '').trim());
  }
  if (authType === 'custom_headers') {
    return Boolean(cfg.headers && Object.keys(cfg.headers as Record<string, string>).length > 0);
  }
  return false;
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
    const min = Math.max(0.01, Number(fallbackMin || 1));
    const max = Math.max(min, Number(fallbackMax || 100));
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
      const values = parsed.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
      if (values.length > 0) {
        return { mode: 'discrete', values };
      }
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const min = Math.max(0.01, Number(obj.min ?? obj.min_qty ?? fallbackMin ?? 1) || 1);
      const max = Math.max(min, Number(obj.max ?? obj.max_qty ?? fallbackMax ?? 100) || 100);
      return { mode: 'range', min, max };
    }
  } catch {
    // ignore invalid json
  }
  const min = Math.max(0.01, Number(fallbackMin || 1));
  const max = Math.max(min, Number(fallbackMax || 100));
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
       discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
       allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
       sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode,
       sort_order, is_active, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

function normalizeProviderRemoteStatus(rawStatus: string): 'accept' | 'wait' | 'reject' | 'done' | 'fail' | '' {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'success') return 'done';
  if (s === 'reject' || s === 'rejected' || s === 'cancel' || s === 'canceled' || s === 'cancelled') return 'reject';
  if (s === 'fail' || s === 'failed' || s === 'error') return 'fail';
  if (s === 'wait' || s === 'waiting' || s === 'pending') return 'wait';
  if (s === 'accept' || s === 'accepted' || s === 'processing' || s === 'in_progress') return 'accept';
  return '';
}

function refundOrderAtomically(
  orderId: number,
  providerStatus: string,
  extOrderId: string,
  replayApi: string,
  rejectNote: string,
  elapsedSec?: number,
  providerErrorCode = ''
): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const curOrd = db
      .prepare('SELECT id, user_id, order_code, status, total_price_usd, response_time_sec FROM orders WHERE id = ?')
      .get(orderId) as
      | {
          id: number;
          user_id: number;
          order_code: string;
          status: string;
          total_price_usd: number;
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

    db.prepare(
      `UPDATE orders
       SET status = 'rejected',
           provider_status = ?,
           provider_error_code = CASE WHEN ? != '' THEN ? ELSE provider_error_code END,
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
           response_time_sec = COALESCE(?, response_time_sec),
           admin_note = ?,
           provider_last_checked_at = datetime('now')
       WHERE id = ?`
    ).run(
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
    );

    if (!existingRefund && Number(curOrd.total_price_usd || 0) > 0) {
      creditUserWalletWithDebtSettlement(curOrd.user_id, Number(curOrd.total_price_usd));
      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'refund', ?, 'provider_refund', ?, 'approved', ?)`
      ).run(curOrd.user_id, Number(curOrd.total_price_usd), curOrd.order_code, rejectNote.slice(0, 300));
    }
    db.exec('COMMIT');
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
        customer_inputs_json: string;
        provider_id: number | null;
        prod_provider_id: number | null;
        provider_product_code: string;
      }
    | undefined;

  if (!ord) return;
  const provId = ord.provider_id || ord.prod_provider_id;
  if (!provId) return;

  const prov = db
    .prepare('SELECT * FROM providers WHERE id = ? AND is_active = 1')
    .get(provId) as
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

    const baseRoot = resolveProviderClientApiRoot(prov.api_url);
    const useClientApiProtocol =
      Boolean(ord.provider_product_code) && !prov.api_url.trim().replace(/\/$/, '').endsWith('/v1/orders');

    let res: globalThis.Response;
    if (useClientApiProtocol && ord.provider_product_code) {
      const target = new URL(
        `${baseRoot}/client/api/newOrder/${encodeURIComponent(ord.provider_product_code)}/params`
      );
      target.searchParams.set('qty', String(ord.quantity));
      const pid = String(inputs.playerId ?? inputs.player_id ?? inputs.uid ?? '').trim();
      if (pid) target.searchParams.set('playerId', pid);
      const anyKey = String(inputs.anyKey ?? inputs.zone_id ?? inputs.server ?? '').trim();
      if (anyKey) target.searchParams.set('anyKey', anyKey);
      for (const [k, v] of Object.entries(inputs)) {
        if (
          ['playerId', 'player_id', 'uid', 'anyKey', 'zone_id', 'server', 'qty', 'order_uuid', 'token', 'api-token'].includes(
            k
          )
        ) {
          continue;
        }
        const strVal = String(v ?? '').trim();
        if (strVal) target.searchParams.set(k, strVal);
      }
      target.searchParams.set('order_uuid', effectiveUuid);

      const authReq = buildProviderAuthRequest(prov, target, 'GET');
      res = await fetch(authReq.url, {
        method: 'GET',
        headers: authReq.headers,
        signal: AbortSignal.timeout(8000),
      });
    } else {
      const target = new URL(prov.api_url);
      const authReq = buildProviderAuthRequest(prov, target, 'POST', {
        order_code: ord.order_code,
        order_uuid: effectiveUuid,
        product_code: ord.provider_product_code || ord.product_name_en,
        quantity: ord.quantity,
        inputs,
      });
      res = await fetch(authReq.url, {
        method: 'POST',
        headers: authReq.headers,
        body: authReq.body,
        signal: AbortSignal.timeout(8000),
      });
    }

    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const raw = (await res.json().catch(() => ({}))) as Record<string, any>;
    const inner = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
    const extOrderId = String(inner.order_id || raw.order_id || raw.id || `PRV-${ord.order_code}`).slice(0, 120);
    const replayApi = String(inner.replay_api ?? raw.replay_api ?? inner.reply ?? '').trim().slice(0, 500);
    const mappedRemote = normalizeProviderRemoteStatus(String(inner.status || raw.status || ''));
    const topStatusUpper = String(raw.status || '').trim().toUpperCase();
    const errCode = String(raw.code ?? inner.code ?? raw.error_code ?? '').trim().slice(0, 32);

    const isRejectedByProvider =
      topStatusUpper === 'ERROR' ||
      raw.ok === false ||
      mappedRemote === 'reject' ||
      mappedRemote === 'fail' ||
      (!res.ok && res.status >= 400 && res.status < 500);

    if (isRejectedByProvider) {
      const fallbackErr = String(
        raw.message ||
          raw.error ||
          replayApi ||
          `رفض/فشل تنفيذ الطلب لدى المزود (${prov.name}) وتم استرجاع الرصيد تلقائياً`
      );
      const rejectNote = translateProviderError(errCode, fallbackErr, prov.provider_type).slice(0, 400);
      const provStatusVal = mappedRemote === 'fail' ? 'fail' : 'reject';
      refundOrderAtomically(ord.id, provStatusVal, extOrderId, replayApi, rejectNote, elapsedSec, errCode);
      return;
    }

    const nextStatus = mappedRemote === 'done' ? 'completed' : 'processing';
    const providerStatusVal = mappedRemote || (nextStatus === 'completed' ? 'done' : 'accept');
    const note = String(
      replayApi ||
        raw.message ||
        raw.note ||
        (res.ok ? `تم الإرسال إلى المزود (${prov.name})` : `استجابة المزود (${res.status})`)
    ).slice(0, 400);

    db.prepare(
      `UPDATE orders
       SET status = ?,
           provider_status = ?,
           provider_error_code = CASE WHEN ? != '' THEN ? ELSE provider_error_code END,
           api_order_id = ?,
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
           response_time_sec = ?,
           admin_note = ?,
           provider_last_checked_at = datetime('now'),
           completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, datetime('now')) ELSE completed_at END
       WHERE id = ?`
    ).run(
      nextStatus,
      providerStatusVal,
      errCode,
      errCode,
      extOrderId,
      replayApi,
      replayApi,
      replayApi,
      replayApi,
      elapsedSec,
      note,
      nextStatus,
      ord.id
    );
  } catch {
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    db.prepare(
      `UPDATE orders
       SET status = 'processing',
           provider_status = CASE WHEN provider_status = '' THEN 'wait' ELSE provider_status END,
           response_time_sec = ?,
           admin_note = ?,
           provider_last_checked_at = datetime('now')
       WHERE id = ? AND status = 'pending'`
    ).run(elapsedSec, `تمت محاولة الإرسال التلقائي إلى المزود (${prov.name})`, ord.id);
  }
}

export async function syncExternalProviderOrderStatus(orderId: number, force = false): Promise<boolean> {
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
        api_order_id: string;
        status: string;
        total_price_usd: number;
        created_at: string;
        response_time_sec: number;
        provider_id: number | null;
        prod_provider_id: number | null;
        provider_product_code: string;
        provider_last_checked_at: string;
      }
    | undefined;

  if (!ord) return false;
  if (ord.status !== 'pending' && ord.status !== 'processing') return false;

  const provId = ord.provider_id || ord.prod_provider_id;
  if (!provId || !ord.provider_product_code) return false;

  if (!force && ord.provider_last_checked_at) {
    const lastMs = Date.parse(`${ord.provider_last_checked_at.replace(' ', 'T')}Z`);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < 4000) {
      return false;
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

  if (!prov || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) return false;
  if (!hasProviderAuthCredentials(prov)) return false;

  const baseRoot = resolveProviderClientApiRoot(prov.api_url);
  if (prov.api_url.trim().replace(/\/$/, '').endsWith('/v1/orders')) return false;

  const fetchCheck = async (queryOrdersParam: string, useUuidFlag: boolean) => {
    const checkUrl = new URL(`${baseRoot}/client/api/check`);
    checkUrl.searchParams.set('orders', `[${queryOrdersParam}]`);
    if (useUuidFlag) checkUrl.searchParams.set('uuid', '1');
    const authReq = buildProviderAuthRequest(prov, checkUrl, 'GET');
    const r = await fetch(authReq.url, {
      method: 'GET',
      headers: authReq.headers,
      signal: AbortSignal.timeout(7000),
    });
    const payload = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r.ok || !payload) return [];
    const list = Array.isArray(payload.data)
      ? (payload.data as Array<Record<string, unknown>>)
      : payload.data && typeof payload.data === 'object'
        ? [payload.data as Record<string, unknown>]
        : Array.isArray(payload)
          ? (payload as Array<Record<string, unknown>>)
          : [];
    return list;
  };

  try {
    let entries: Array<Record<string, unknown>> = [];
    if (ord.order_uuid) {
      entries = await fetchCheck(ord.order_uuid, true);
    }
    if (entries.length === 0 && ord.api_order_id && !ord.api_order_id.startsWith('PRV-')) {
      entries = await fetchCheck(ord.api_order_id, false);
    }
    if (entries.length === 0) {
      db.prepare("UPDATE orders SET provider_last_checked_at = datetime('now') WHERE id = ?").run(ord.id);
      return false;
    }

    const match =
      entries.find(
        (e) =>
          (ord.order_uuid && String(e.order_uuid || '') === ord.order_uuid) ||
          (ord.api_order_id && String(e.order_id || '') === ord.api_order_id)
      ) || entries[0];

    const mapped = normalizeProviderRemoteStatus(String(match.status || ''));
    if (!mapped) {
      db.prepare("UPDATE orders SET provider_last_checked_at = datetime('now') WHERE id = ?").run(ord.id);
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
      const rejectNote = translateProviderError(errCode, rawNote, prov.provider_type);
      refundOrderAtomically(ord.id, mapped, extOrderId, replayApi, rejectNote, undefined, errCode);
      return true;
    }

    const ptypeNorm = normalizeProviderType(prov.provider_type);
    const isCompletedOnAccept = (ptypeNorm === 'ahminix' || ptypeNorm === 'technorex') && mapped === 'accept';
    if (mapped === 'done' || isCompletedOnAccept) {
      const createdMs = Date.parse(`${ord.created_at.replace(' ', 'T')}Z`);
      const elapsedSec =
        Number(ord.response_time_sec || 0) > 0
          ? Number(ord.response_time_sec)
          : Number.isFinite(createdMs)
            ? Math.max(1, Math.round((Date.now() - createdMs) / 1000))
            : 2;
      const doneNote = replayApi || `تم التنفيذ بنجاح عبر المزود (${prov.name}) ✅`;
      db.prepare(
        `UPDATE orders
         SET status = 'completed',
             provider_status = ?,
             replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
             redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
             api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
             admin_note = CASE WHEN ? != '' THEN ? ELSE admin_note END,
             response_time_sec = ?,
             provider_last_checked_at = datetime('now'),
             completed_at = COALESCE(completed_at, datetime('now'))
         WHERE id = ? AND status IN ('pending', 'processing')`
      ).run(
        mapped,
        replayApi,
        replayApi,
        replayApi,
        replayApi,
        extOrderId,
        extOrderId,
        doneNote,
        doneNote,
        elapsedSec,
        ord.id
      );
      return true;
    }

    // wait (or non-zein accept) -> keep processing & save latest provider_status + replay_api if any
    db.prepare(
      `UPDATE orders
       SET status = 'processing',
           provider_status = ?,
           replay_api = CASE WHEN ? != '' THEN ? ELSE replay_api END,
           redeemed_code = CASE WHEN ? != '' THEN ? ELSE redeemed_code END,
           api_order_id = CASE WHEN ? != '' THEN ? ELSE api_order_id END,
           provider_last_checked_at = datetime('now')
       WHERE id = ? AND status IN ('pending', 'processing')`
    ).run(mapped, replayApi, replayApi, replayApi, replayApi, extOrderId, extOrderId, ord.id);
    return true;
  } catch {
    return false;
  }
}

export async function syncOpenProviderOrders(options?: { userId?: number; limit?: number }): Promise<void> {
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

  if (rows.length === 0) return;
  await Promise.allSettled(rows.map((r) => syncExternalProviderOrderStatus(r.id, false)));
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
  description: string;
}

const KNOWN_PARAM_LABELS: Record<string, { ar: string; en: string }> = {
  playerid: { ar: 'معرف اللاعب / الحساب (ID)', en: 'Player / Account ID' },
  player_id: { ar: 'معرف اللاعب / الحساب (ID)', en: 'Player / Account ID' },
  uid: { ar: 'معرف المستخدم (UID)', en: 'User ID (UID)' },
  anykey: { ar: 'معلومة إضافية / السيرفر', en: 'Additional Info / Server' },
  server: { ar: 'السيرفر', en: 'Server' },
  zone: { ar: 'المنطقة / السيرفر', en: 'Zone / Server' },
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

export function mapProviderParamsToRequiredFields(rawParams: unknown) {
  const arr = Array.isArray(rawParams) ? rawParams : [];
  const fields: Array<{
    key: string;
    label_ar: string;
    label_en: string;
    placeholder_ar: string;
    placeholder_en: string;
    required: boolean;
    type: string;
  }> = [];

  for (const entry of arr) {
    if (typeof entry === 'string') {
      const key = entry.trim().slice(0, 60);
      if (!key) continue;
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
      const key = String(obj.key || obj.name || obj.param || '').trim().slice(0, 60);
      if (!key) continue;
      const known = KNOWN_PARAM_LABELS[key.toLowerCase()];
      const labelAr = String(obj.label_ar || obj.label || known?.ar || key).trim();
      const labelEn = String(obj.label_en || obj.label || known?.en || key).trim();
      fields.push({
        key,
        label_ar: labelAr,
        label_en: labelEn,
        placeholder_ar: String(obj.placeholder_ar || labelAr),
        placeholder_en: String(obj.placeholder_en || labelEn),
        required: obj.required !== false,
        type: String(obj.type || 'text'),
      });
    }
  }

  return fields;
}

export function normalizeProviderCatalogItems(rawPayload: unknown, baseRoot = ''): NormalizedProviderProduct[] {
  let list: unknown[] = [];
  if (Array.isArray(rawPayload)) {
    list = rawPayload;
  } else if (rawPayload && typeof rawPayload === 'object') {
    const obj = rawPayload as Record<string, unknown>;
    if (Array.isArray(obj.products)) list = obj.products;
    else if (Array.isArray(obj.data)) list = obj.data;
    else if (Array.isArray(obj.items)) list = obj.items;
  }

  const out: NormalizedProviderProduct[] = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const code = String(item.id ?? item.product_id ?? item.code ?? '').trim().slice(0, 120);
    const nameAr = String(item.name_ar ?? item.name ?? item.title ?? '').trim();
    const nameEn = String(item.name_en ?? item.name ?? item.title ?? nameAr).trim();
    const displayName = nameAr || nameEn;
    if (!code || !displayName) continue;

    const rawPrice = Number(item.price ?? item.base_price ?? item.price_usd ?? item.cost ?? 0);
    const price = Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;
    const rawBasePrice = Number(item.base_price ?? price);
    const basePrice = Number.isFinite(rawBasePrice) && rawBasePrice >= 0 ? rawBasePrice : price;

    let minQty = Math.max(1, Math.floor(Number(item.min_qty ?? item.min ?? 1) || 1));
    let maxQty = Math.max(minQty, Math.floor(Number(item.max_qty ?? item.max ?? 100) || 100));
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
          minQty = Math.max(1, Math.floor(Math.min(...nums)));
          maxQty = Math.max(minQty, Math.ceil(Math.max(...nums)));
        }
      } else if (typeof rawQtyValues === 'object') {
        const qObj = rawQtyValues as Record<string, unknown>;
        qtyValuesJson = JSON.stringify(qObj);
        minQty = Math.max(1, Math.floor(Number(qObj.min ?? qObj.min_qty ?? minQty) || 1));
        maxQty = Math.max(minQty, Math.floor(Number(qObj.max ?? qObj.max_qty ?? maxQty) || 100));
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

    let paramsList: string[] = [];
    if (Array.isArray(item.params)) {
      paramsList = item.params
        .map((p) => (typeof p === 'string' ? p.trim() : String((p as Record<string, unknown>)?.key || (p as Record<string, unknown>)?.name || '').trim()))
        .filter(Boolean);
    } else if (Array.isArray(item.required_fields)) {
      paramsList = item.required_fields
        .map((p) => String((p as Record<string, unknown>)?.key || '').trim())
        .filter(Boolean);
    }

    out.push({
      provider_product_code: code,
      name: displayName,
      name_ar: nameAr || displayName,
      name_en: nameEn || displayName,
      category_name: String(item.category_name ?? item.category ?? '').trim(),
      price,
      base_price: basePrice,
      min_qty: minQty,
      max_qty: maxQty,
      qty_values: rawQtyValues ?? null,
      qty_values_json: qtyValuesJson,
      provider_product_type: String(item.product_type ?? item.type ?? '').trim().slice(0, 60),
      parent_external_id: String(item.parent_id ?? item.category_id ?? '').trim().slice(0, 120),
      is_available: isAvailable,
      image_url: imageUrl,
      params: paramsList,
      description: String(item.description_ar ?? item.description ?? '').trim(),
    });
  }
  return out;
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
  opts?: { productsId?: string; baseOnly?: boolean }
): Promise<NormalizedProviderProduct[]> {
  if (!prov.api_url || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح أو محظور`);
  }
  const baseRoot = resolveProviderClientApiRoot(prov.api_url);
  const targetUrl = new URL(`${baseRoot}/client/api/products`);
  if (opts?.productsId && String(opts.productsId).trim()) {
    targetUrl.searchParams.set('products_id', String(opts.productsId).trim());
  }
  if (opts?.baseOnly) {
    targetUrl.searchParams.set('base', '1');
  }
  const authReq = buildProviderAuthRequest(prov, targetUrl, 'GET');
  const res = await fetch(authReq.url, {
    method: 'GET',
    headers: authReq.headers,
    signal: AbortSignal.timeout(10000),
  });

  const payload = await res.json().catch(() => null);
  const statusUpper =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? String((payload as Record<string, unknown>).status || '').trim().toUpperCase()
      : '';
  if (!res.ok || !payload || statusUpper === 'ERROR') {
    const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
    const errCode = obj.code ?? obj.error_code ?? '';
    const rawMsg = String(obj.message || obj.error || '');
    const translated = translateProviderError(errCode, rawMsg, prov.provider_type);
    throw new Error(translated || `تعذر جلب المنتجات من المزود ${prov.name} (HTTP ${res.status})`);
  }
  return normalizeProviderCatalogItems(payload, baseRoot);
}

export interface NormalizedProviderCategory {
  id: string;
  name: string;
  parent_id: string;
  image_url: string;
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
  categoryId: string | number = 0
): Promise<{ categories: NormalizedProviderCategory[]; products: NormalizedProviderProduct[] }> {
  if (!prov.api_url || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح أو محظور`);
  }
  const baseRoot = resolveProviderClientApiRoot(prov.api_url);
  const safeCatId = encodeURIComponent(String(categoryId ?? '0').trim() || '0');
  const targetUrl = new URL(`${baseRoot}/client/api/content/${safeCatId}`);
  const authReq = buildProviderAuthRequest(prov, targetUrl, 'GET');
  const res = await fetch(authReq.url, {
    method: 'GET',
    headers: authReq.headers,
    signal: AbortSignal.timeout(10000),
  });

  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  const statusUpper =
    payload && !Array.isArray(payload) && typeof payload === 'object'
      ? String(payload.status || '').trim().toUpperCase()
      : '';
  if (!res.ok || !payload || statusUpper === 'ERROR') {
    const obj = payload && !Array.isArray(payload) && typeof payload === 'object' ? payload : {};
    const errMsg = translateProviderError(obj.code ?? obj.error_code ?? '', String(obj.message || obj.error || ''), prov.provider_type);
    throw new Error(errMsg || `تعذر جلب تصنيفات ومحتوى المزود ${prov.name} (HTTP ${res.status})`);
  }

  let rawCategories: unknown[] = [];
  let rawProductsPayload: unknown = [];

  if (Array.isArray(payload)) {
    rawProductsPayload = payload;
  } else if (typeof payload === 'object') {
    const dataNode =
      payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
        ? (payload.data as Record<string, unknown>)
        : payload;
    if (Array.isArray(dataNode.categories)) {
      rawCategories = dataNode.categories;
    } else if (Array.isArray(payload.categories)) {
      rawCategories = payload.categories;
    }
    if (Array.isArray(dataNode.products)) {
      rawProductsPayload = dataNode.products;
    } else if (Array.isArray(payload.products)) {
      rawProductsPayload = payload.products;
    } else if (Array.isArray(payload.data)) {
      const arr = payload.data as Array<Record<string, unknown>>;
      const catCandidates = arr.filter(
        (x) =>
          x &&
          typeof x === 'object' &&
          (String(x.type || '').toLowerCase() === 'category' || (!Object.prototype.hasOwnProperty.call(x, 'price') && x.name))
      );
      const prodCandidates = arr.filter(
        (x) => x && typeof x === 'object' && String(x.type || '').toLowerCase() !== 'category' && Object.prototype.hasOwnProperty.call(x, 'price')
      );
      rawCategories = catCandidates;
      rawProductsPayload = prodCandidates;
    }
  }

  const categories: NormalizedProviderCategory[] = rawCategories
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => ({
      id: String(c.id ?? c.category_id ?? '').trim(),
      name: String(c.name_ar ?? c.name ?? c.title ?? '').trim(),
      parent_id: String(c.parent_id ?? categoryId ?? '0').trim(),
      image_url: resolveProviderAssetUrl(c.image_url ?? c.image ?? c.icon ?? c.category_img ?? '', baseRoot),
    }))
    .filter((c) => c.id && c.name);

  const products = normalizeProviderCatalogItems(rawProductsPayload, baseRoot);
  return { categories, products };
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
  error?: string;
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
  if (!prov.api_url || isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) {
    throw new Error(`رابط المزود (${prov.name}) غير صالح أو محظور`);
  }
  if (!hasProviderAuthCredentials(prov)) {
    throw new Error(`يرجى إدخال بيانات المصادقة / API Token للمزود (${prov.name}) وحفظها أولاً`);
  }

  const baseRoot = resolveProviderClientApiRoot(prov.api_url);
  const targetUrl = new URL(`${baseRoot}/client/api/profile`);
  const authReq = buildProviderAuthRequest(prov, targetUrl, 'GET');
  const res = await fetch(authReq.url, {
    method: 'GET',
    headers: authReq.headers,
    signal: AbortSignal.timeout(8000),
  });

  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const statusUpper = String(payload?.status || '').trim().toUpperCase();
  if (!res.ok || !payload || statusUpper === 'ERROR' || payload.ok === false) {
    const rawErr =
      payload && typeof payload === 'object'
        ? String(payload.message || payload.error || '')
        : '';
    const errCode = payload && typeof payload === 'object' ? (payload.code ?? payload.error_code ?? '') : '';
    const translated = translateProviderError(errCode, rawErr, prov.provider_type);
    throw new Error(translated || `تعذر جلب معلومات المزود ${prov.name} (HTTP ${res.status})`);
  }

  const rawUser = payload.user ?? null;
  let userDisplay = '';
  let email = '';

  if (typeof rawUser === 'string') {
    userDisplay = rawUser.trim();
    if (userDisplay.includes('@')) {
      email = userDisplay;
    }
  } else if (rawUser && typeof rawUser === 'object') {
    const uObj = rawUser as Record<string, unknown>;
    email = String(uObj.email || payload.email || '').trim();
    userDisplay = String(
      uObj.full_name ||
        uObj.name ||
        uObj.username ||
        uObj.email ||
        (uObj.id !== undefined ? `#${uObj.id}` : '')
    ).trim();
  } else {
    email = String(payload.email || '').trim();
    userDisplay = String(payload.username || payload.name || email || '').trim();
  }

  const rawBalance = Number(payload.balance ?? payload.balance_usd ?? 0);
  const balance = Number.isFinite(rawBalance) ? rawBalance : 0;
  const currency = String(payload.currency || 'USD').trim() || 'USD';
  const status = String(payload.status || 'OK').trim() || 'OK';
  const fetchedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  return {
    status,
    balance,
    currency,
    user_display: userDisplay,
    email,
    raw_user: rawUser,
    fetched_at: fetchedAt,
    ok: true,
  };
}

