import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  generateApiToken,
  generateOrderCode,
  generateSessionToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from './server/crypto.ts';
import { db, dbFilePath, initializeDatabase } from './server/db.ts';
import {
  type AdminPermissionKey,
  type AuthUser,
  DEFAULT_CARD_LAYOUT,
  DEFAULT_GOOGLE_CLIENT_ID,
  DEFAULT_ORDER_MESSAGES,
  UPLOADS_DIR,
  applyExternalProviderOrderPayload,
  computeEffectiveProductPrice,
  creditUserWalletWithDebtSettlement,
  dispatchOrderToExternalProvider,
  getDescendantCategoryIds,
  getEffectiveProductPrice,
  getSettingsMap,
  isDescendantCategory,
  isSafeImageOrDataUrl,
  isSafeUrl,
  maybeUpgradeUserVipTier,
  normalizeUserDiscountPercent,
  resolveVipPricingContext,
  sanitizeUser,
  syncExternalProviderOrderStatus,
  syncExternalProviderOrderStatusDetailed,
  syncOpenProviderOrders,
  syncOpenProviderOrdersDetailed,
  userHasAdminPerm,
  validateProductQuantity,
  validateUserDiscountPercentInput,
  verifyTotpCode,
} from './server/helpers.ts';
import {
  extractExternalOrderIdFromResponse,
  parseProviderProtocolConfig,
  parseRawProviderBody,
  verifyWebhookSecretConstantTime,
} from './server/providerAdapter.ts';
import { createPrompt4Router } from './server/prompt4Routes.ts';
import { createPrompt5Router } from './server/prompt5Routes.ts';
import {
  PUBLIC_DEPOSIT_NOT_FOUND_AR,
  PUBLIC_DEPOSIT_VERIFIED_AR,
  calculateDepositCommission,
  createSamInvoice,
  fetchSamIncomingTransactions,
  formatUsdAmountText,
  getSamInvoiceStatus,
  inspectSamTransactionMatch,
  normalizeSamTransactionRef,
  parseDecimal,
  recordSamVerifyDiagnostic,
  resolveSamCredentials,
  roundDecimal,
  sanitizeDepositMethodForClient,
  toSamDiagnosticError,
  verifySamInvoice,
} from './server/samApi.ts';
import {
  checkClientApiRateLimit,
  extractBearerOrApiToken,
  getCachedClientApiProducts,
  invalidateClientApiProductsCache,
  setCachedClientApiProducts,
} from './server/clientApiRateLimit.ts';
import { getObjectFromR2, getR2Config } from './server/r2.ts';

interface AuthedRequest extends Request {
  user?: AuthUser;
  authViaCookie?: boolean;
}

initializeDatabase();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '512kb' }));
app.use(express.text({ type: 'text/*', limit: '512kb' }));
app.use(
  '/uploads',
  express.static(UPLOADS_DIR, {
    maxAge: '365d',
    immutable: true,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  })
);

async function serveMediaFallback(req: Request, res: Response): Promise<void> {
  const safeFile = path.basename(String(req.params.file || '')).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeFile) {
    res.status(404).json({ error: 'Media file not found' });
    return;
  }

  const localPath = path.resolve(UPLOADS_DIR, safeFile);
  if (localPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(localPath)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(localPath);
    return;
  }

  for (const key of [`media/${safeFile}`, safeFile]) {
    const r2Obj = await getObjectFromR2(key);
    if (r2Obj) {
      res.setHeader('Content-Type', r2Obj.contentType);
      res.setHeader('Cache-Control', r2Obj.cacheControl || 'public, max-age=31536000, immutable');
      if (r2Obj.etag) res.setHeader('ETag', r2Obj.etag);
      res.send(r2Obj.body);
      return;
    }
  }

  const assetRow = db
    .prepare('SELECT mime_type, data_base64 FROM media_assets WHERE file_key = ? OR file_key = ? LIMIT 1')
    .get(safeFile, `media/${safeFile}`) as { mime_type: string; data_base64: string } | undefined;
  if (assetRow?.data_base64) {
    res.setHeader('Content-Type', assetRow.mime_type || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(Buffer.from(assetRow.data_base64, 'base64'));
    return;
  }

  res.status(404).json({ error: 'Uploaded file not found' });
}

app.get('/media/:file', (req, res) => {
  void serveMediaFallback(req, res);
});
app.get('/uploads/:file', (req, res) => {
  void serveMediaFallback(req, res);
});
app.use('/uploads', (_req, res) => {
  res.status(404).json({ error: 'Uploaded file not found' });
});

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim() === 'https';

  const parts = [
    `extra_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${30 * 24 * 60 * 60}`,
  ];

  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim() === 'https';
  const parts = ['extra_session=', 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function authenticateOptional(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  let rawToken: string | null = null;
  let viaCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies.extra_session) {
      rawToken = cookies.extra_session;
      viaCookie = true;
    }
  }

  if (!rawToken) {
    next();
    return;
  }

  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND coalesce(u.is_active, 1) = 1`
    )
    .get(tokenHash) as AuthUser | undefined;

  if (row) {
    req.user = row;
    req.authViaCookie = viaCookie;
  }
  next();
}

function verifyMutationOrigin(req: AuthedRequest): boolean {
  if (!req.authViaCookie) return true;
  const xrw = req.headers['x-requested-with'];
  if (xrw === 'JosefCard' || xrw === 'AntwanCard') return true;
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !verifyMutationOrigin(req)) {
    res.status(403).json({ error: 'Invalid request origin' });
    return;
  }
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !verifyMutationOrigin(req)) {
    res.status(403).json({ error: 'Invalid request origin' });
    return;
  }
  next();
}

function requireAdminPermission(perm: AdminPermissionKey) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireAdmin(req, res, () => {
      if (!userHasAdminPerm(req.user, perm)) {
        res.status(403).json({ error: 'ليست لديك صلاحية للوصول إلى هذا القسم' });
        return;
      }
      next();
    });
  };
}

function resolveAdminPathPermission(subPath: string): AdminPermissionKey | null {
  if (subPath.startsWith('/overview')) return 'analytics';
  if (subPath.startsWith('/orders') || subPath.startsWith('/disputes')) return 'orders';
  if (
    subPath.startsWith('/recharges') ||
    subPath.startsWith('/payment-methods') ||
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

app.use('/api', authenticateOptional);
app.use('/api/admin', (req: AuthedRequest, res: Response, next: NextFunction) => {
  if (!req.user || req.user.role !== 'admin') {
    next();
    return;
  }
  const reqPerm = resolveAdminPathPermission(req.path);
  if (reqPerm && !userHasAdminPerm(req.user, reqPerm)) {
    res.status(403).json({ error: 'ليست لديك صلاحية للوصول إلى هذا القسم' });
    return;
  }
  next();
});
app.use('/api', createPrompt4Router(requireAuth, requireAdmin));
app.use('/api', createPrompt5Router(requireAuth, requireAdmin, requireAdminPermission));

app.get('/api/health', (_req, res) => {
  const r2Cfg = getR2Config();
  res.json({
    ok: true,
    store: 'JOZEF CARD',
    d1_database: 'josef-card-db',
    r2_bucket: r2Cfg.bucketName,
    r2_account_id: r2Cfg.accountId,
    r2_configured: r2Cfg.s3Configured,
    r2_public_url: r2Cfg.publicUrl,
  });
});

function sanitizeCategoryForStorefront(cat: Record<string, unknown>, isAdminCaller = false) {
  if (isAdminCaller) return cat;
  const { external_provider_id: _ep, external_category_id: _ec, ...rest } = cat;
  return rest;
}

function sanitizeProductForStorefront(prod: Record<string, unknown>, isAdminCaller = false) {
  if (isAdminCaller) return prod;
  const {
    provider_id: _pid,
    provider_name: _pname,
    provider_product_code: _pcode,
    provider_product_type: _ptype,
    parent_external_id: _pext,
    cost_usd: _cost,
    ...rest
  } = prod;
  return rest;
}

app.get('/api/bootstrap', (req: AuthedRequest, res) => {
  const isAdminCaller = req.user?.role === 'admin';
  const settings = getSettingsMap();
  const sliders = db
    .prepare('SELECT * FROM sliders WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
    .all();
  const categories = (
    db.prepare('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all() as Array<
      Record<string, unknown>
    >
  ).map((c) => sanitizeCategoryForStorefront(c, isAdminCaller));
  const productsCount = (
    db.prepare('SELECT COUNT(*) as cnt FROM products WHERE is_active = 1').get() as { cnt: number }
  ).cnt;
  const currencies = db
    .prepare('SELECT * FROM currencies WHERE is_hidden = 0 ORDER BY sort_order ASC, id ASC')
    .all();
  const vipTiers = db
    .prepare('SELECT * FROM vip_tiers WHERE is_hidden = 0 ORDER BY required_spend_usd ASC, id ASC')
    .all();
  const rawPaymentMethods = db
    .prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC')
    .all() as Array<Record<string, unknown>>;
  const paymentMethods = rawPaymentMethods.map((m) => sanitizeDepositMethodForClient(m));
  const socialLinks = db
    .prepare('SELECT * FROM social_links WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
    .all();
  const newsTicker = db
    .prepare('SELECT * FROM news_ticker WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
    .all();
  const unreadNotifications = req.user
    ? (
        db
          .prepare(
            'SELECT COUNT(*) as cnt FROM notifications WHERE (user_id IS NULL OR user_id = ?) AND is_read = 0'
          )
          .get(req.user.id) as { cnt: number }
      ).cnt
    : 0;

  const effectiveGoogleClientId = String(
    settings.google_client_id ||
      process.env.GOOGLE_CLIENT_ID ||
      process.env.VITE_GOOGLE_CLIENT_ID ||
      DEFAULT_GOOGLE_CLIENT_ID
  ).trim();

  const publicSettings: Record<string, unknown> = {
    ...settings,
    google_client_id: effectiveGoogleClientId,
  };
  delete publicSettings.sam_api_key;
  delete publicSettings.sam_api_token;

  res.json({
    store_name: String(settings.store_name || 'JOZEF CARD'),
    settings: publicSettings,
    sliders,
    categories,
    currencies,
    vip_tiers: vipTiers,
    payment_methods: paymentMethods,
    deposit_methods: paymentMethods,
    social_links: socialLinks,
    news_ticker: newsTicker,
    floating_social_enabled: String(settings.floating_social_enabled ?? '1') === '1',
    unread_notifications_count: unreadNotifications,
    products_count: productsCount,
    user: req.user ? sanitizeUser(req.user) : null,
  });
});

const EPHEMERAL_GOOGLE_STATE_SECRET = crypto.randomBytes(32).toString('hex');

function getGooglePendingSecret(): string {
  return process.env.SESSION_SECRET || EPHEMERAL_GOOGLE_STATE_SECRET;
}

function signPendingGoogleToken(payload: { sub: string; email: string; full_name: string; mode?: 'login' | 'register' }): string {
  const data = {
    ...payload,
    mode: payload.mode === 'register' ? 'register' : 'login',
    exp: Date.now() + 10 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getGooglePendingSecret())
    .update(encoded)
    .digest('hex');
  return `${encoded}.${sig}`;
}

function verifyPendingGoogleToken(
  token: string
): { sub: string; email: string; full_name: string; mode: 'login' | 'register' } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getGooglePendingSecret())
      .update(encoded)
      .digest('hex');
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expectedSig, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      sub?: string;
      email?: string;
      full_name?: string;
      mode?: string;
      exp?: number;
    };
    if (!parsed.sub || !parsed.email || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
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

async function verifyGoogleCredentials(
  idToken: string,
  accessToken: string,
  expectedClientId: string
): Promise<{ sub: string; email: string; full_name: string }> {
  if (!expectedClientId) {
    throw new Error(
      'تسجيل الدخول عبر Google غير مفعّل بعد — يرجى ضبط GOOGLE_CLIENT_ID في ملف .env أو من لوحة الإدارة -> الإعدادات'
    );
  }

  if (idToken) {
    const infoRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!infoRes.ok) {
      throw new Error('تعذر التحقق من رمز دخول Google');
    }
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
        `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
        { signal: AbortSignal.timeout(8000) }
      ),
      fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      }),
    ]);
    if (!tokRes.ok || !userRes.ok) {
      throw new Error('تعذر التحقق من جلسة Google');
    }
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

function generateUniqueUsernameFromEmail(email: string): string {
  const base =
    email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 18) || 'user';
  const candidate = base.length >= 3 ? base : `${base}store`;
  const existing = db.prepare('SELECT id FROM users WHERE lower(username) = ?').get(candidate);
  if (!existing) return candidate;
  for (let i = 0; i < 8; i += 1) {
    const suffix = crypto.randomBytes(2).toString('hex');
    const alt = `${candidate.slice(0, 22)}_${suffix}`;
    if (!db.prepare('SELECT id FROM users WHERE lower(username) = ?').get(alt)) {
      return alt;
    }
  }
  return `user_${Date.now().toString(36)}`;
}

function normalizeAuthDigitsServer(raw: unknown): string {
  return String(raw || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function buildAuthPhoneVariantsServer(raw: unknown, dialCodeHint = ''): string[] {
  const cleaned = normalizeAuthDigitsServer(raw).trim().replace(/[\s()-]/g, '');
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
  const cleanDial = normalizeAuthDigitsServer(dialCodeHint).trim().replace(/\s+/g, '');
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
}

const SQL_CLEAN_PHONE_EXPR =
  "replace(replace(replace(replace(trim(phone), ' ', ''), '-', ''), '(', ''), ')', '')";

function findServerUserByPhone(
  variants: string[],
  excludeUserId = 0
): (AuthUser & { password_hash: string }) | undefined {
  if (!variants.length) return undefined;
  const placeholders = variants.map(() => '?').join(', ');
  return db
    .prepare(
      `SELECT * FROM users
       WHERE phone IS NOT NULL AND trim(phone) != ''
         AND ${SQL_CLEAN_PHONE_EXPR} IN (${placeholders})
         AND id != ?
       LIMIT 1`
    )
    .get(...variants, excludeUserId) as (AuthUser & { password_hash: string }) | undefined;
}

function findServerUserByIdentifier(
  rawIdentifier: string
): (AuthUser & { password_hash: string }) | undefined {
  const trimmed = normalizeAuthDigitsServer(rawIdentifier).trim();
  const lowerId = trimmed.toLowerCase();
  if (!lowerId) return undefined;

  const byAccount = db
    .prepare(
      `SELECT * FROM users
       WHERE lower(trim(username)) = ? OR lower(trim(email)) = ?
       LIMIT 1`
    )
    .get(lowerId, lowerId) as (AuthUser & { password_hash: string }) | undefined;
  if (byAccount) return byAccount;

  const phoneVariants = buildAuthPhoneVariantsServer(trimmed);
  if (phoneVariants.length) {
    return findServerUserByPhone(phoneVariants, 0);
  }
  return undefined;
}

// Authentication
app.post('/api/auth/login', (req: Request, res: Response) => {
  const rawIdentifier = normalizeAuthDigitsServer(req.body?.identifier).trim();
  const password = String(req.body?.password || '');

  if (!rawIdentifier || !password) {
    res.status(400).json({ error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور' });
    return;
  }

  const user = findServerUserByIdentifier(rawIdentifier);

  if (!user) {
    res.status(404).json({
      error: 'لا يوجد حساب مسجل بهذه البيانات — أنشئ حساباً أولاً',
      code: 'ACCOUNT_NOT_FOUND',
    });
    return;
  }

  if (!verifyPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'بيانات الدخول أو كلمة المرور غير صحيحة' });
    return;
  }

  if (Number(user.is_active ?? 1) === 0) {
    res.status(403).json({ error: 'هذا الحساب معطّل أو محظور حالياً، يرجى التواصل مع الإدارة' });
    return;
  }

  // Enforce Two-Factor Authentication challenge when enabled on account
  if (user.totp_enabled || user.pin_enabled) {
    const challengeToken = generateSessionToken();
    const challengeHash = hashToken(challengeToken);
    const chExpires = new Date(Date.now() + 5 * 60 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);

    db.prepare('DELETE FROM two_factor_challenges WHERE expires_at <= datetime(\'now\')').run();
    db.prepare(
      'INSERT INTO two_factor_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)'
    ).run(challengeHash, user.id, chExpires);

    res.json({
      requires_2fa: true,
      challenge_token: challengeToken,
      methods: {
        totp: Boolean(user.totp_enabled),
        pin: Boolean(user.pin_enabled),
      },
    });
    return;
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    user.id,
    expiresAt
  );

  setSessionCookie(req, res, rawToken);
  res.json({
    token: rawToken,
    user: sanitizeUser(user),
  });
});

app.post('/api/auth/verify-2fa', (req: Request, res: Response) => {
  const challengeToken = String(req.body?.challenge_token || '').trim();
  const code = normalizeAuthDigitsServer(req.body?.code).trim();
  if (!challengeToken || !code) {
    res.status(400).json({ error: 'يرجى إدخال رمز التحقق' });
    return;
  }

  const challengeHash = hashToken(challengeToken);
  const row = db
    .prepare(
      `SELECT c.id as challenge_id, u.* FROM two_factor_challenges c
       JOIN users u ON u.id = c.user_id
       WHERE c.challenge_hash = ? AND c.expires_at > datetime('now') AND coalesce(u.is_active, 1) = 1`
    )
    .get(challengeHash) as (AuthUser & { challenge_id: number }) | undefined;

  if (!row) {
    res.status(401).json({ error: 'انتهت صلاحية جلسة التحقق، يرجى إعادة تسجيل الدخول' });
    return;
  }

  const totpOk = row.totp_enabled && row.totp_secret && verifyTotpCode(row.totp_secret, code);
  const pinOk = row.pin_enabled && row.pin_hash && verifyPassword(code, row.pin_hash);

  if (!totpOk && !pinOk) {
    res.status(401).json({ error: 'رمز التحقق بخطوتين غير صحيح' });
    return;
  }

  db.prepare('DELETE FROM two_factor_challenges WHERE id = ?').run(row.challenge_id);

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    row.id,
    expiresAt
  );

  setSessionCookie(req, res, rawToken);
  res.json({
    token: rawToken,
    user: sanitizeUser(row),
  });
});

app.post('/api/auth/register', (req: Request, res: Response) => {
  const fullName = String(req.body?.full_name || '').trim();
  const username = String(req.body?.username || '').trim().toLowerCase();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const country = String(req.body?.country || '').trim();
  const dialCode = normalizeAuthDigitsServer(req.body?.dial_code).trim().replace(/\s+/g, '');
  const rawPhone = normalizeAuthDigitsServer(req.body?.phone).trim();
  const cleanPhone = rawPhone.replace(/[\s()-]/g, '');
  const password = String(req.body?.password || '');

  if (!fullName || !username || !email || !country || !dialCode || !cleanPhone || password.length < 6) {
    res.status(400).json({
      error: 'يرجى تعبئة جميع الحقول المطلوبة (البلد ورمز الدولة ورقم الهاتف) والتأكد أن كلمة المرور لا تقل عن 6 أحرف',
    });
    return;
  }

  if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
    res.status(400).json({
      error: 'اسم المستخدم يجب أن يتكون من أحرف إنجليزية وأرقام فقط (3-30 حرف)',
    });
    return;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'صيغة البريد الإلكتروني غير صحيحة' });
    return;
  }

  if (!/^\+\d{1,4}$/.test(dialCode)) {
    res.status(400).json({ error: 'يرجى اختيار البلد لتحديد رمز الاتصال الدولي تلقائياً' });
    return;
  }

  const phoneWithout00 = cleanPhone.startsWith('00') ? `+${cleanPhone.slice(2)}` : cleanPhone;
  if (!/^\+?\d{7,16}$/.test(phoneWithout00)) {
    res.status(400).json({
      error: 'يرجى إدخال رقم هاتف صحيح (7 إلى 16 رقماً مع رمز الدولة)',
    });
    return;
  }

  const normalizedPhone = phoneWithout00.startsWith('+')
    ? phoneWithout00
    : `${dialCode}${phoneWithout00.replace(/^0+/, '')}`;

  const emailExists = db.prepare('SELECT id FROM users WHERE lower(trim(email)) = ? LIMIT 1').get(email);
  if (emailExists) {
    res.status(409).json({
      error: 'هذا البريد الإلكتروني مسجل مسبقاً — يمكنك تسجيل الدخول به مباشرة',
      code: 'EMAIL_EXISTS',
      field: 'email',
    });
    return;
  }

  const usernameExists = db.prepare('SELECT id FROM users WHERE lower(trim(username)) = ? LIMIT 1').get(username);
  if (usernameExists) {
    res.status(409).json({
      error: 'اسم المستخدم هذا مستخدم بالفعل — جرّب اسم مستخدم آخر',
      code: 'USERNAME_EXISTS',
      field: 'username',
    });
    return;
  }

  const phoneExists = findServerUserByPhone(buildAuthPhoneVariantsServer(normalizedPhone, dialCode), 0);
  if (phoneExists) {
    res.status(409).json({
      error: 'رقم الهاتف هذا مسجل لحساب آخر بالفعل — يمكنك تسجيل الدخول برقم الهاتف',
      code: 'PHONE_EXISTS',
      field: 'phone',
    });
    return;
  }

  const referralCodeInput = String(req.body?.referral_code || '').trim().toUpperCase();
  const referrer = referralCodeInput
    ? (db
        .prepare('SELECT id FROM users WHERE upper(referral_code) = ? AND coalesce(is_active, 1) = 1')
        .get(referralCodeInput) as { id: number } | undefined)
    : undefined;
  const defaultVip = db
    .prepare('SELECT id FROM vip_tiers WHERE is_default = 1 ORDER BY id ASC LIMIT 1')
    .get() as { id: number } | undefined;

  const passwordHash = hashPassword(password);
  let userId = 0;
  try {
    const insertRes = db
      .prepare(
        `INSERT INTO users (username, email, phone, country, dial_code, full_name, password_hash, role, balance_usd, vip_tier_id, referred_by_id, preferred_currency, api_enabled, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'user', 0.0, ?, ?, 'USD', 0, 1)`
      )
      .run(
        username,
        email,
        normalizedPhone,
        country.slice(0, 80),
        dialCode,
        fullName,
        passwordHash,
        defaultVip?.id || null,
        referrer?.id || null
      );

    userId = Number(insertRes.lastInsertRowid);
  } catch (insertErr) {
    const msg = insertErr instanceof Error ? insertErr.message : String(insertErr || '');
    if (/UNIQUE constraint failed/i.test(msg)) {
      res.status(409).json({
        error: 'اسم المستخدم أو البريد الإلكتروني مسجل مسبقاً — يرجى تسجيل الدخول',
        code: msg.includes('users.email') ? 'EMAIL_EXISTS' : 'USERNAME_EXISTS',
        field: msg.includes('users.email') ? 'email' : 'username',
      });
      return;
    }
    throw insertErr;
  }

  const myRefCode = `EX${userId}REF`;
  db.prepare('UPDATE users SET referral_code = ? WHERE id = ?').run(myRefCode, userId);

  if (referrer && referrer.id !== userId) {
    db.prepare(
      "INSERT OR IGNORE INTO referrals (referrer_user_id, referred_user_id, commission_usd, status) VALUES (?, ?, 0, 'active')"
    ).run(referrer.id, userId);
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as AuthUser;

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt
  );

  setSessionCookie(req, res, rawToken);
  res.status(201).json({
    token: rawToken,
    user: sanitizeUser(user),
  });
});

app.post('/api/auth/google', async (req: Request, res: Response) => {
  try {
    const idToken = String(req.body?.id_token || '').trim();
    const accessToken = String(req.body?.access_token || '').trim();
    const mode = String(req.body?.mode || 'register').trim().toLowerCase() === 'login' ? 'login' : 'register';
    const settings = getSettingsMap();
    const expectedClientId = String(
      settings.google_client_id ||
        process.env.GOOGLE_CLIENT_ID ||
        process.env.VITE_GOOGLE_CLIENT_ID ||
        DEFAULT_GOOGLE_CLIENT_ID
    ).trim();

    const gProfile = await verifyGoogleCredentials(idToken, accessToken, expectedClientId);

    const user = db
      .prepare(
        "SELECT * FROM users WHERE (google_id IS NOT NULL AND trim(google_id) != '' AND google_id = ?) OR lower(trim(email)) = ? LIMIT 1"
      )
      .get(gProfile.sub, gProfile.email) as AuthUser | undefined;

    if (user && Number(user.is_active ?? 1) === 0) {
      res.status(403).json({ error: 'هذا الحساب معطّل أو محظور حالياً، يرجى التواصل مع الإدارة' });
      return;
    }

    const existingCleanPhone = normalizeAuthDigitsServer(user?.phone || '').trim().replace(/[\s()-]/g, '');
    const hasValidPhone = Boolean(user && existingCleanPhone.length >= 7);

    if (user && hasValidPhone) {
      if (!user.google_id) {
        db.prepare('UPDATE users SET google_id = ? WHERE id = ?').run(gProfile.sub, user.id);
      }

      if (user.totp_enabled || user.pin_enabled) {
        const challengeToken = generateSessionToken();
        const challengeHash = hashToken(challengeToken);
        const chExpires = new Date(Date.now() + 5 * 60 * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19);
        db.prepare("DELETE FROM two_factor_challenges WHERE expires_at <= datetime('now')").run();
        db.prepare(
          'INSERT INTO two_factor_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)'
        ).run(challengeHash, user.id, chExpires);

        res.json({
          requires_2fa: true,
          challenge_token: challengeToken,
          methods: { totp: Boolean(user.totp_enabled), pin: Boolean(user.pin_enabled) },
        });
        return;
      }

      const rawToken = generateSessionToken();
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);
      db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
        tokenHash,
        user.id,
        expiresAt
      );
      setSessionCookie(req, res, rawToken);
      const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as AuthUser;
      res.json({ token: rawToken, user: sanitizeUser(fresh) });
      return;
    }

    const pendingToken = signPendingGoogleToken({ ...gProfile, mode });
    res.json({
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
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل الدخول عبر Google' });
  }
});

app.post('/api/auth/google/complete', (req: Request, res: Response) => {
  const pendingToken = String(req.body?.google_pending_token || '').trim();
  const gProfile = verifyPendingGoogleToken(pendingToken);
  if (!gProfile) {
    res.status(401).json({ error: 'انتهت جلسة Google، يرجى المحاولة مرة أخرى' });
    return;
  }

  const country = String(req.body?.country || '').trim();
  const dialCode = normalizeAuthDigitsServer(req.body?.dial_code).trim().replace(/\s+/g, '');
  const rawPhone = normalizeAuthDigitsServer(req.body?.phone).trim();
  const rawCleanPhone = rawPhone.replace(/[\s()-]/g, '');
  const cleanPhone = rawCleanPhone.startsWith('00') ? `+${rawCleanPhone.slice(2)}` : rawCleanPhone;

  if (!country || !/^\+\d{1,4}$/.test(dialCode) || !/^\+?\d{7,16}$/.test(cleanPhone)) {
    res.status(400).json({ error: 'يرجى اختيار البلد وإدخال رقم هاتف صحيح مع رمز الاتصال' });
    return;
  }

  const normalizedPhone = cleanPhone.startsWith('+') ? cleanPhone : `${dialCode}${cleanPhone.replace(/^0+/, '')}`;

  let user = db
    .prepare(
      "SELECT * FROM users WHERE (google_id IS NOT NULL AND trim(google_id) != '' AND google_id = ?) OR lower(trim(email)) = ? LIMIT 1"
    )
    .get(gProfile.sub, gProfile.email) as AuthUser | undefined;

  if (user && Number(user.is_active ?? 1) === 0) {
    res.status(403).json({ error: 'هذا الحساب معطّل أو محظور حالياً، يرجى التواصل مع الإدارة' });
    return;
  }

  const phoneConflict = findServerUserByPhone(
    buildAuthPhoneVariantsServer(normalizedPhone, dialCode),
    user?.id || 0
  );
  if (phoneConflict) {
    res.status(409).json({
      error: 'رقم الهاتف مسجل لحساب آخر بالفعل',
      code: 'PHONE_EXISTS',
      field: 'phone',
    });
    return;
  }

  if (user) {
    db.prepare(
      `UPDATE users
       SET google_id = ?, country = ?, dial_code = ?, phone = ?,
           full_name = CASE WHEN trim(full_name) = '' THEN ? ELSE full_name END
       WHERE id = ?`
    ).run(gProfile.sub, country.slice(0, 80), dialCode, normalizedPhone, gProfile.full_name, user.id);
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as AuthUser;
  } else {
    const username = generateUniqueUsernameFromEmail(gProfile.email);
    const referralCodeInput = String(req.body?.referral_code || '').trim().toUpperCase();
    const referrer = referralCodeInput
      ? (db
          .prepare('SELECT id FROM users WHERE upper(referral_code) = ? AND coalesce(is_active, 1) = 1')
          .get(referralCodeInput) as { id: number } | undefined)
      : undefined;
    const defaultVip = db
      .prepare('SELECT id FROM vip_tiers WHERE is_default = 1 ORDER BY id ASC LIMIT 1')
      .get() as { id: number } | undefined;
    const randomPassHash = hashPassword(crypto.randomBytes(24).toString('hex'));

    const ins = db
      .prepare(
        `INSERT INTO users (username, email, phone, country, dial_code, google_id, full_name, password_hash, role, balance_usd, vip_tier_id, referred_by_id, preferred_currency, api_enabled, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', 0.0, ?, ?, 'USD', 0, 1)`
      )
      .run(
        username,
        gProfile.email,
        normalizedPhone,
        country.slice(0, 80),
        dialCode,
        gProfile.sub,
        gProfile.full_name,
        randomPassHash,
        defaultVip?.id || null,
        referrer?.id || null
      );
    const newId = Number(ins.lastInsertRowid);
    db.prepare('UPDATE users SET referral_code = ? WHERE id = ?').run(`EX${newId}REF`, newId);
    if (referrer && referrer.id !== newId) {
      db.prepare(
        "INSERT OR IGNORE INTO referrals (referrer_user_id, referred_user_id, commission_usd, status) VALUES (?, ?, 0, 'active')"
      ).run(referrer.id, newId);
    }
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(newId) as unknown as AuthUser;
  }

  if (user.totp_enabled || user.pin_enabled) {
    const challengeToken = generateSessionToken();
    const challengeHash = hashToken(challengeToken);
    const chExpires = new Date(Date.now() + 5 * 60 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
    db.prepare("DELETE FROM two_factor_challenges WHERE expires_at <= datetime('now')").run();
    db.prepare(
      'INSERT INTO two_factor_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)'
    ).run(challengeHash, user.id, chExpires);

    res.json({
      requires_2fa: true,
      challenge_token: challengeToken,
      methods: { totp: Boolean(user.totp_enabled), pin: Boolean(user.pin_enabled) },
    });
    return;
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    user.id,
    expiresAt
  );

  setSessionCookie(req, res, rawToken);
  res.status(201).json({
    token: rawToken,
    user: sanitizeUser(user),
  });
});

app.post('/api/auth/logout', (req: AuthedRequest, res: Response) => {
  const authHeader = req.headers.authorization;
  let rawToken: string | null = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies.extra_session) rawToken = cookies.extra_session;
  }

  if (rawToken) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json({ user: sanitizeUser(req.user!) });
});

app.patch('/api/user/currency', requireAuth, (req: AuthedRequest, res: Response) => {
  const currency = String(req.body?.currency || '').toUpperCase();
  const settings = getSettingsMap();
  const rates = (settings.exchange_rates as Record<string, number>) || { USD: 1 };
  if (!rates[currency]) {
    res.status(400).json({ error: 'Unsupported currency' });
    return;
  }
  db.prepare('UPDATE users SET preferred_currency = ? WHERE id = ?').run(currency, req.user!.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
  res.json({ user: sanitizeUser(updated) });
});

app.post('/api/user/api-token/regenerate', requireAuth, (req: AuthedRequest, res: Response) => {
  if (!req.user!.api_enabled) {
    res.status(403).json({ error: 'واجهة API غير مفعّلة لهذا الحساب' });
    return;
  }
  const newToken = generateApiToken();
  db.prepare('UPDATE users SET api_token = ? WHERE id = ?').run(newToken, req.user!.id);
  res.json({ api_token: newToken });
});

// Public Storefront Endpoints
app.get('/api/sliders', (_req, res) => {
  const sliders = db
    .prepare('SELECT * FROM sliders WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
    .all();
  res.json({ sliders });
});

app.get('/api/categories', (req: AuthedRequest, res) => {
  const isAdminCaller = req.user?.role === 'admin';
  const categories = (
    db.prepare('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC').all() as Array<
      Record<string, unknown>
    >
  ).map((c) => sanitizeCategoryForStorefront(c, isAdminCaller));
  res.json({ categories });
});

app.get('/api/products', (req: AuthedRequest, res: Response) => {
  const isAdminCaller = req.user?.role === 'admin';
  const categoryId = Number(req.query.category_id || 0);
  const query = String(req.query.q || '').trim().toLowerCase();

  let rows: Record<string, unknown>[];
  if (categoryId > 0) {
    const descIds = getDescendantCategoryIds(categoryId);
    const placeholders = descIds.length > 0 ? descIds.map(() => '?').join(', ') : '?';
    const bindIds = descIds.length > 0 ? descIds : [categoryId];
    rows = db
      .prepare(
        `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                c.image_url as category_image_url, c.parent_id as parent_category_id,
                (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
         FROM products p
         JOIN categories c ON c.id = p.category_id
         WHERE p.is_active = 1 AND p.is_visible = 1 AND p.category_id IN (${placeholders})
         ORDER BY p.sort_order ASC, p.id ASC`
      )
      .all(...bindIds);
  } else if (query) {
    const like = `%${query}%`;
    rows = db
      .prepare(
        `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                c.image_url as category_image_url, c.parent_id as parent_category_id,
                (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
         FROM products p
         JOIN categories c ON c.id = p.category_id
         WHERE p.is_active = 1 AND p.is_visible = 1 AND (lower(p.name_ar) LIKE ? OR lower(p.name_en) LIKE ? OR lower(p.description_ar) LIKE ? OR lower(p.description_en) LIKE ?)
         ORDER BY p.sort_order ASC, p.id ASC`
      )
      .all(like, like, like, like);
  } else {
    rows = db
      .prepare(
        `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
                c.image_url as category_image_url, c.parent_id as parent_category_id,
                (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
         FROM products p
         JOIN categories c ON c.id = p.category_id
         WHERE p.is_active = 1 AND p.is_visible = 1
         ORDER BY p.sort_order ASC, p.id ASC`
      )
      .all();
  }

  const vipTierId = req.user?.vip_tier_id || null;
  const userDiscountPercent = normalizeUserDiscountPercent(req.user?.discount_percent);
  const vipContext = resolveVipPricingContext(vipTierId);
  const enriched = rows.map((row) => {
    const basePrice = Number(row.price_usd || 0);
    const effectivePrice = computeEffectiveProductPrice(
      {
        id: Number(row.id),
        price_usd: basePrice,
        cost_usd: Number(row.cost_usd || 0),
      },
      vipContext,
      userDiscountPercent
    );
    const isAvailableFlag = Number(row.is_available ?? 1) === 1;
    const stockRemaining = Number(row.stock_remaining || 0);
    const isInStock = isAvailableFlag && (String(row.product_type) !== 'stock' || stockRemaining > 0);
    const safeRow = sanitizeProductForStorefront(row, isAdminCaller);
    return {
      ...safeRow,
      is_available: isAvailableFlag,
      stock_remaining: stockRemaining,
      is_in_stock: isInStock,
      base_price_usd: basePrice,
      effective_price_usd: effectivePrice,
    };
  });

  res.json({ products: enriched });
});

// Orders & Wallet
const USER_ORDER_SELECT_SQL = `
  SELECT o.*,
         CASE
           WHEN LOWER(COALESCE(o.order_source, '')) = 'api' THEN 'api'
           WHEN COALESCE(o.order_source, '') = '' AND EXISTS (
             SELECT 1 FROM wallet_transactions wt
             WHERE wt.user_id = o.user_id AND wt.reference_code = o.order_code AND wt.payment_method = 'api'
           ) THEN 'api'
           ELSE 'web'
         END AS source
  FROM orders o
`;

function normalizeOrderSourceRow(row: Record<string, unknown> | undefined) {
  if (!row) return row;
  return {
    ...row,
    order_source: row.source === 'api' ? 'api' : String(row.order_source || 'web'),
  };
}

app.get('/api/orders', requireAuth, async (req: AuthedRequest, res: Response) => {
  await syncOpenProviderOrders({ userId: req.user!.id, limit: 12 }).catch(() => null);
  const rows = db
    .prepare(`${USER_ORDER_SELECT_SQL} WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 200`)
    .all(req.user!.id) as Array<Record<string, unknown>>;
  const orders = rows.map(normalizeOrderSourceRow);
  const freshUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser | undefined;
  res.json({ orders, user: freshUser ? sanitizeUser(freshUser) : undefined });
});

app.get('/api/orders/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const orderId = Number(req.params.id || 0);
  const existing = db
    .prepare('SELECT id, status, provider_id FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, req.user!.id) as { id: number; status: string; provider_id: number | null } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'الطلب غير موجود' });
    return;
  }
  if ((existing.status === 'pending' || existing.status === 'processing') && existing.provider_id) {
    await syncExternalProviderOrderStatus(existing.id, false).catch(() => null);
  }
  const orderRow = db
    .prepare(`${USER_ORDER_SELECT_SQL} WHERE o.id = ? AND o.user_id = ?`)
    .get(orderId, req.user!.id) as Record<string, unknown> | undefined;
  const order = normalizeOrderSourceRow(orderRow);
  const freshUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser | undefined;
  res.json({ order, user: freshUser ? sanitizeUser(freshUser) : undefined });
});

app.post('/api/orders/:id/check-provider', requireAuth, async (req: AuthedRequest, res: Response) => {
  const orderId = Number(req.params.id || 0);
  const existing = db
    .prepare('SELECT id FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, req.user!.id) as { id: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'الطلب غير موجود' });
    return;
  }
  const syncOutcome = await syncExternalProviderOrderStatusDetailed(existing.id, true).catch((err) => ({
    ok: false,
    changed: false,
    status: '',
    normalizedStatus: '',
    error: (err as Error)?.message || 'تعذر فحص حالة الطلب',
  }));
  const orderRow = db
    .prepare(`${USER_ORDER_SELECT_SQL} WHERE o.id = ? AND o.user_id = ?`)
    .get(orderId, req.user!.id) as Record<string, unknown> | undefined;
  const order = normalizeOrderSourceRow(orderRow);
  const freshUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser | undefined;
  res.json({ order, sync_outcome: syncOutcome, user: freshUser ? sanitizeUser(freshUser) : undefined });
});

app.post('/api/orders', requireAuth, async (req: AuthedRequest, res: Response) => {
  const maintRow = db.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").get() as
    | { value: string }
    | undefined;
  if (maintRow?.value === '1' && req.user!.role !== 'admin') {
    res.status(503).json({ error: 'المتجر في وضع الصيانة حالياً، يرجى المحاولة لاحقاً' });
    return;
  }

  const productId = Number(req.body?.product_id || 0);
  const quantity = Number(req.body?.quantity || 0);
  const customerInputs =
    req.body?.customer_inputs && typeof req.body.customer_inputs === 'object'
      ? (req.body.customer_inputs as Record<string, unknown>)
      : {};

  if (!productId || !Number.isFinite(quantity) || quantity <= 0) {
    res.status(400).json({ error: 'بيانات المنتج أو الكمية غير صالحة' });
    return;
  }

  const product = db
    .prepare('SELECT * FROM products WHERE id = ? AND is_active = 1 AND is_visible = 1')
    .get(productId) as
    | {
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
      }
    | undefined;

  if (!product) {
    res.status(404).json({ error: 'المنتج غير متوفر حالياً' });
    return;
  }

  if (Number(product.is_available ?? 1) !== 1) {
    res.status(400).json({ error: 'عذراً، هذا المنتج غير متوفر للشراء حالياً' });
    return;
  }

  if (product.product_type === 'stock' && (!Number.isInteger(quantity) || quantity < 1)) {
    res.status(400).json({ error: 'منتجات المخزون التلقائي تتطلب كمية صحيحة بدون كسور' });
    return;
  }

  const qtyCheck = validateProductQuantity(product, quantity, false);
  if (!qtyCheck.ok) {
    res.status(400).json({
      error: qtyCheck.error || `الكمية المطلوبة يجب أن تكون بين ${product.min_qty} و ${product.max_qty}`,
    });
    return;
  }

  let requiredFields: Array<{ key: string; label_ar?: string; required?: boolean }> = [];
  try {
    requiredFields = JSON.parse(product.required_fields_json || '[]');
  } catch {
    requiredFields = [];
  }

  const cleanedInputs: Record<string, string> = {};
  for (const field of requiredFields) {
    const val = String(customerInputs[field.key] ?? '').trim();
    if (field.required && !val) {
      res.status(400).json({
        error: `يرجى تعبئة الحقل المطلوب: ${field.label_ar || field.key}`,
      });
      return;
    }
    if (val) cleanedInputs[field.key] = val.slice(0, 500);
  }

  const unitPrice = getEffectiveProductPrice(product, req.user!.vip_tier_id, req.user!.discount_percent);
  const totalUsd = Number((unitPrice * quantity).toFixed(4));
  const orderCode = generateOrderCode();
  const orderUuid = crypto.randomUUID();

  try {
    db.exec('BEGIN IMMEDIATE');
    const freshUser = db
      .prepare('SELECT balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd, vip_tier_id, referred_by_id FROM users WHERE id = ?')
      .get(req.user!.id) as
      | {
          balance_usd: number;
          debit_enabled: number;
          debit_limit_usd: number;
          debit_balance_usd: number;
          vip_tier_id: number | null;
          referred_by_id: number | null;
        }
      | undefined;

    if (!freshUser) {
      db.exec('ROLLBACK');
      res.status(401).json({ error: 'الحساب غير موجود' });
      return;
    }

    const walletBal = Math.max(0, Number(freshUser.balance_usd || 0));
    const debitRoom = freshUser.debit_enabled
      ? Math.max(0, Number(freshUser.debit_limit_usd || 0) - Number(freshUser.debit_balance_usd || 0))
      : 0;
    const availableFunds = Number((walletBal + debitRoom).toFixed(4));

    if (availableFunds < totalUsd) {
      db.exec('ROLLBACK');
      res.status(400).json({
        error: 'رصيد المحفظة (والرصيد المدين المتاح) غير كافٍ لإتمام هذا الطلب. يرجى شحن الرصيد أولاً.',
      });
      return;
    }

    // Check automatic stock code fulfillment when product_type === 'stock'
    let claimedCodes: Array<{ id: number; code_value: string }> = [];
    if (product.product_type === 'stock') {
      claimedCodes = db
        .prepare(
          'SELECT id, code_value FROM stock_codes WHERE product_id = ? AND is_used = 0 ORDER BY id ASC LIMIT ?'
        )
        .all(product.id, quantity) as Array<{ id: number; code_value: string }>;
      if (claimedCodes.length < quantity) {
        db.exec('ROLLBACK');
        res.status(400).json({
          error: 'الكمية المطلوبة غير متوفرة حالياً في المخزون التلقائي لهذا المنتج.',
        });
        return;
      }
    }

    const deductFromBalance = Math.min(walletBal, totalUsd);
    const shortfallToDebit = Number(Math.max(0, totalUsd - deductFromBalance).toFixed(4));
    db.prepare(
      'UPDATE users SET balance_usd = ROUND(balance_usd - ?, 4), debit_balance_usd = ROUND(debit_balance_usd + ?, 4) WHERE id = ?'
    ).run(deductFromBalance, shortfallToDebit, req.user!.id);

    const autoCompleted = claimedCodes.length > 0;
    const redeemedCodeStr = claimedCodes.map((c) => c.code_value).join(' | ');
    const orderStatus = autoCompleted ? 'completed' : 'pending';
    const orderNote = autoCompleted ? 'تم التسليم التلقائي من المخزون ✅' : '';

    const orderRes = db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, vip_tier_id, provider_id, admin_note, redeemed_code, response_time_sec, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'web', ?, ?, ?, ?, ?, CASE WHEN ? = 'completed' THEN datetime('now') ELSE NULL END)`
      )
      .run(
        orderCode,
        orderUuid,
        req.user!.id,
        product.id,
        product.name_ar,
        product.name_en,
        quantity,
        unitPrice,
        Number(product.cost_usd || 0),
        totalUsd,
        JSON.stringify(cleanedInputs),
        orderStatus,
        freshUser.vip_tier_id || null,
        product.provider_id || null,
        orderNote,
        redeemedCodeStr,
        autoCompleted ? 1 : 0,
        orderStatus
      );

    const insertedOrderId = Number(orderRes.lastInsertRowid);

    if (autoCompleted) {
      const markCode = db.prepare(
        'UPDATE stock_codes SET is_used = 1, used_order_id = ? WHERE id = ?'
      );
      for (const c of claimedCodes) {
        markCode.run(insertedOrderId, c.id);
      }
    }

    db.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
       VALUES (?, 'purchase', ?, ?, ?, 'approved', ?)`
    ).run(
      req.user!.id,
      -totalUsd,
      shortfallToDebit > 0 ? 'wallet+debit' : 'wallet',
      orderCode,
      `${product.name_ar} × ${quantity}`
    );

    if (freshUser.referred_by_id) {
      const commRow = db
        .prepare("SELECT value FROM settings WHERE key = 'referral_commission_percent'")
        .get() as { value: string } | undefined;
      const pct = Math.max(0, Math.min(25, Number(commRow?.value || 2)));
      const commissionUsd = Number(((totalUsd * pct) / 100).toFixed(4));
      if (commissionUsd > 0) {
        db.prepare('UPDATE users SET balance_usd = ROUND(balance_usd + ?, 4) WHERE id = ?').run(
          commissionUsd,
          freshUser.referred_by_id
        );
        db.prepare(
          'UPDATE referrals SET commission_usd = ROUND(commission_usd + ?, 4) WHERE referrer_user_id = ? AND referred_user_id = ?'
        ).run(commissionUsd, freshUser.referred_by_id, req.user!.id);
      }
    }

    maybeUpgradeUserVipTier(req.user!.id);
    db.exec('COMMIT');

    if (!autoCompleted && product.provider_id) {
      await dispatchOrderToExternalProvider(insertedOrderId);
    }

    const createdOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(insertedOrderId);
    const updatedUser = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(req.user!.id) as unknown as AuthUser;

    res.status(201).json({
      order: createdOrder,
      user: sanitizeUser(updatedUser),
    });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    res.status(500).json({ error: 'تعذر إنشاء الطلب، يرجى المحاولة مرة أخرى' });
  }
});

// User Disputes («طلبات الاعتراض»)
app.get('/api/disputes', requireAuth, (req: AuthedRequest, res: Response) => {
  const disputes = db
    .prepare('SELECT * FROM disputes WHERE user_id = ? ORDER BY id DESC LIMIT 100')
    .all(req.user!.id);
  res.json({ disputes });
});

app.post('/api/disputes', requireAuth, (req: AuthedRequest, res: Response) => {
  const orderId = Number(req.body?.order_id || 0);
  const reason = String(req.body?.reason || '').trim().slice(0, 600);
  if (!orderId || !reason) {
    res.status(400).json({ error: 'يرجى تحديد الطلب وكتابة سبب الاعتراض' });
    return;
  }

  const ord = db
    .prepare('SELECT id, order_code FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, req.user!.id) as { id: number; order_code: string } | undefined;

  if (!ord) {
    res.status(404).json({ error: 'الطلب غير موجود' });
    return;
  }

  const existing = db
    .prepare("SELECT id FROM disputes WHERE order_id = ? AND status = 'pending'")
    .get(ord.id);
  if (existing) {
    res.status(409).json({ error: 'يوجد طلب اعتراض قيد المراجعة مسبقاً لهذا الطلب' });
    return;
  }

  const ins = db
    .prepare(
      `INSERT INTO disputes (order_id, order_code, user_id, reason, status)
       VALUES (?, ?, ?, ?, 'pending')`
    )
    .run(ord.id, ord.order_code, req.user!.id, reason);

  const created = db.prepare('SELECT * FROM disputes WHERE id = ?').get(Number(ins.lastInsertRowid));
  res.status(201).json({ dispute: created });
});

app.get('/api/wallet/transactions', requireAuth, (req: AuthedRequest, res: Response) => {
  const transactions = db
    .prepare('SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 200')
    .all(req.user!.id);

  const purchasesRow = db
    .prepare(
      "SELECT COALESCE(SUM(ABS(amount_usd)), 0) as total FROM wallet_transactions WHERE user_id = ? AND type = 'purchase' AND status = 'approved'"
    )
    .get(req.user!.id) as { total: number };

  const incomingRow = db
    .prepare(
      "SELECT COALESCE(SUM(amount_usd), 0) as total FROM wallet_transactions WHERE user_id = ? AND ((type = 'deposit' AND status = 'approved') OR (type = 'admin_adjust' AND amount_usd > 0))"
    )
    .get(req.user!.id) as { total: number };

  res.json({
    transactions,
    summary: {
      current_balance_usd: Number(req.user!.balance_usd || 0),
      total_purchases_usd: Number(purchasesRow.total || 0),
      total_incoming_usd: Number(incomingRow.total || 0),
      debit_balance_usd: Number(req.user!.debit_balance_usd || 0),
    },
  });
});

app.get('/api/deposit-methods', (_req: Request, res: Response) => {
  const rawMethods = db
    .prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC')
    .all() as Array<Record<string, unknown>>;
  const methods = rawMethods.map((m) => sanitizeDepositMethodForClient(m));
  res.json({ deposit_methods: methods, payment_methods: methods });
});

app.get('/api/deposits', requireAuth, (req: AuthedRequest, res: Response) => {
  const deposits = db
    .prepare(
      `SELECT d.*, dm.name_ar as method_name_ar, dm.name_en as method_name_en, dm.image_url as method_image_url
       FROM deposits d
       LEFT JOIN payment_methods dm ON dm.id = d.deposit_method_id
       WHERE d.user_id = ?
       ORDER BY d.id DESC LIMIT 100`
    )
    .all(req.user!.id);
  res.json({ deposits });
});

function resolveCurrencyRateForServer(code: string): number {
  const upper = String(code || 'USD').trim().toUpperCase();
  if (!upper || upper === 'USD') return 1;
  const row = db
    .prepare('SELECT rate_per_usd FROM currencies WHERE upper(code) = ? LIMIT 1')
    .get(upper) as { rate_per_usd?: number } | undefined;
  if (row && Number(row.rate_per_usd) > 0) return Number(row.rate_per_usd);
  const settings = getSettingsMap();
  const rates = (settings.exchange_rates as Record<string, number>) || {};
  const fallback = Number(rates[upper] || 0);
  return fallback > 0 ? fallback : 1;
}

function getSamMethodCredentials(methodRow?: Record<string, unknown> | null) {
  return resolveSamCredentials({
    methodRow,
    settings: getSettingsMap(),
    env: process.env as Record<string, string | undefined>,
  });
}

function isSqliteConstraintError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || '').toLowerCase();
  const code = String((err as { code?: string })?.code || '').toUpperCase();
  return code.includes('CONSTRAINT') || msg.includes('unique constraint') || msg.includes('constraint failed');
}

function findExistingVerifiedDeposit(params: {
  referenceCode?: string;
  samTxId?: string;
  methodId?: number;
}): boolean {
  const ref = normalizeSamTransactionRef(params.referenceCode);
  const txId = normalizeSamTransactionRef(params.samTxId);
  const methodId = Number(params.methodId || 0);

  if (txId) {
    const lockedByTx = db
      .prepare("SELECT id FROM verified_deposit_transactions WHERE (sam_tx_id = ? OR transaction_ref = ?) AND status = 'verified' LIMIT 1")
      .get(txId, txId) as { id: number } | undefined;
    if (lockedByTx) return true;
    const legacyTx = db
      .prepare("SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' LIMIT 1")
      .get(txId) as { id: number } | undefined;
    if (legacyTx) return true;
  }

  if (ref) {
    const lockedByRef =
      methodId > 0
        ? (db
            .prepare(
              `SELECT id FROM verified_deposit_transactions
               WHERE ((transaction_ref = ? AND (deposit_method_id = ? OR deposit_method_id = 0)) OR sam_tx_id = ?)
                 AND status = 'verified'
               LIMIT 1`
            )
            .get(ref, methodId, ref) as { id: number } | undefined)
        : (db
            .prepare(
              "SELECT id FROM verified_deposit_transactions WHERE (transaction_ref = ? OR sam_tx_id = ?) AND status = 'verified' LIMIT 1"
            )
            .get(ref, ref) as { id: number } | undefined);
    if (lockedByRef) return true;

    const legacyRef =
      methodId > 0
        ? (db
            .prepare(
              "SELECT id FROM deposits WHERE (sam_tx_id = ? OR (reference_code = ? AND deposit_method_id = ?)) AND status = 'approved' LIMIT 1"
            )
            .get(ref, ref, methodId) as { id: number } | undefined)
        : (db
            .prepare("SELECT id FROM deposits WHERE (sam_tx_id = ? OR reference_code = ?) AND status = 'approved' LIMIT 1")
            .get(ref, ref) as { id: number } | undefined);
    if (legacyRef) return true;
  }

  return false;
}

function approvePendingDepositAtomically(params: {
  depositId: number;
  samTxId?: string;
  samStatus?: string;
  noteSuffix?: string;
}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(params.depositId) as
      | {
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
        }
      | undefined;
    if (!dep || dep.status !== 'pending') {
      db.exec('ROLLBACK');
      return { ok: false, alreadyProcessed: Boolean(dep && dep.status !== 'pending') };
    }

    const claimTxId = String(params.samTxId || dep.sam_tx_id || '').trim();
    const claimRef = String(dep.reference_code || dep.sam_invoice_id || claimTxId || `dep-${dep.id}`).trim();
    const claimMethodId = Number(dep.deposit_method_id || 0);

    if (claimTxId) {
      const dup = db
        .prepare("SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' AND id != ? LIMIT 1")
        .get(claimTxId, dep.id) as { id: number } | undefined;
      if (dup) {
        db.exec('ROLLBACK');
        return { ok: false, duplicateTx: true };
      }
      const dupLocked = db
        .prepare("SELECT id FROM verified_deposit_transactions WHERE sam_tx_id = ? AND status = 'verified' LIMIT 1")
        .get(claimTxId) as { id: number } | undefined;
      if (dupLocked) {
        db.exec('ROLLBACK');
        return { ok: false, duplicateTx: true };
      }
    }

    const totalCreditUsd = roundDecimal(
      parseDecimal(dep.amount_usd || 0) + Math.max(0, parseDecimal(dep.discount_applied_usd || 0)),
      4
    );
    const depUpd = db
      .prepare(
        `UPDATE deposits
         SET status = 'approved',
             sam_tx_id = CASE WHEN ? != '' THEN ? ELSE sam_tx_id END,
             sam_status = CASE WHEN ? != '' THEN ? ELSE sam_status END,
             reviewed_at = datetime('now')
         WHERE id = ? AND status = 'pending'`
      )
      .run(claimTxId, claimTxId, params.samStatus || 'paid', params.samStatus || 'paid', dep.id);

    if (Number(depUpd.changes || 0) !== 1) {
      db.exec('ROLLBACK');
      return { ok: false, alreadyProcessed: true };
    }

    if (dep.wallet_tx_id) {
      db.prepare(
        `UPDATE wallet_transactions
         SET status = 'approved',
             sam_tx_id = CASE WHEN ? != '' THEN ? ELSE sam_tx_id END,
             sam_status = CASE WHEN ? != '' THEN ? ELSE sam_status END
         WHERE id = ? AND status = 'pending'`
      ).run(claimTxId, claimTxId, params.samStatus || 'paid', params.samStatus || 'paid', dep.wallet_tx_id);
    }

    if (totalCreditUsd > 0) {
      creditUserWalletWithDebtSettlement(dep.user_id, totalCreditUsd);
    }

    if (claimRef || claimTxId) {
      db.prepare(
        `INSERT INTO verified_deposit_transactions (
          transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
          original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified')`
      ).run(
        claimRef,
        claimTxId,
        claimMethodId,
        dep.user_id,
        dep.id,
        roundDecimal(parseDecimal(dep.local_amount || dep.amount_usd || 0), 4),
        String(dep.deposit_currency || 'USD').trim().toUpperCase() || 'USD',
        roundDecimal(parseDecimal(dep.fee_percent || 0), 4),
        roundDecimal(parseDecimal(dep.fee_amount_usd || 0), 4),
        roundDecimal(parseDecimal(dep.amount_usd || 0), 4)
      );
    }

    db.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)').run(
      dep.user_id,
      'تمت إضافة الرصيد بنجاح ✅',
      `تم التحقق من العملية بنجاح وإضافة $${formatUsdAmountText(totalCreditUsd)} إلى محفظتك.${params.noteSuffix ? ` ${params.noteSuffix}` : ''}`
    );

    db.exec('COMMIT');
    return { ok: true, depositId: dep.id, userId: dep.user_id, totalCreditUsd };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    if (isSqliteConstraintError(err)) {
      return { ok: false, duplicateTx: true };
    }
    throw err;
  }
}

const handleCreateDepositOrRecharge = async (req: AuthedRequest, res: Response): Promise<void> => {
  const paymentMethodId = Number(req.body?.deposit_method_id || req.body?.payment_method_id || req.body?.methodId || req.body?.paymentMethodId || 0);
  let paymentMethod = String(req.body?.payment_method || '').trim().slice(0, 120);
  let referenceCode = String(req.body?.reference_code ?? req.body?.transactionRef ?? '').trim().slice(0, 120);
  const note = String(req.body?.note || '').trim().slice(0, 300);
  const proofUrl = String(req.body?.proof_url || '').trim();
  const customFieldsRaw =
    req.body?.custom_fields && typeof req.body.custom_fields === 'object'
      ? (req.body.custom_fields as Record<string, unknown>)
      : {};

  let methodRow: Record<string, unknown> | undefined;
  const cleanedCustomFields: Record<string, string> = {};

  if (paymentMethodId > 0) {
    methodRow = db
      .prepare('SELECT * FROM payment_methods WHERE id = ?')
      .get(paymentMethodId) as Record<string, unknown> | undefined;
    if (!methodRow) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }
    if (Number(methodRow.is_active ?? 1) !== 1) {
      res.status(400).json({ error: 'وسيلة الإيداع غير متاحة حالياً' });
      return;
    }
    paymentMethod = String(methodRow.name_ar || methodRow.name_en || paymentMethod);
  }

  const depositCurrency = String(methodRow?.currency_code || req.body?.currency_code || 'USD')
    .trim()
    .toUpperCase() || 'USD';
  const rateUsed = resolveCurrencyRateForServer(depositCurrency);

  const rawLocalAmount = req.body?.local_amount !== undefined
    ? parseDecimal(req.body.local_amount)
    : req.body?.originalAmount !== undefined
      ? parseDecimal(req.body.originalAmount)
      : 0;
  const rawAmountUsd = parseDecimal(req.body?.amount_usd ?? req.body?.amount ?? 0);
  let localAmount = 0;
  let grossAmountUsd = 0;

  if (Number.isFinite(rawLocalAmount) && rawLocalAmount > 0) {
    localAmount = roundDecimal(rawLocalAmount, 4);
    grossAmountUsd = roundDecimal(localAmount / rateUsed, 4);
  } else if (req.body?.amount !== undefined && req.body?.amount_usd === undefined && depositCurrency !== 'USD') {
    localAmount = roundDecimal(rawAmountUsd, 4);
    grossAmountUsd = roundDecimal(localAmount / rateUsed, 4);
  } else {
    grossAmountUsd = roundDecimal(rawAmountUsd, 4);
    localAmount = roundDecimal(grossAmountUsd * rateUsed, 4);
  }

  const isAutomatic = String(methodRow?.deposit_type || 'manual') === 'automatic';
  const samMode = String(req.body?.sam_mode || req.body?.mode || (referenceCode ? 'transaction' : 'invoice')).trim().toLowerCase();

  if (methodRow) {
    const minAmt = Number(methodRow.min_amount_usd || 0.01);
    const maxAmt = Math.max(minAmt, Number(methodRow.max_amount_usd || 50000));
    if (!Number.isFinite(grossAmountUsd) || grossAmountUsd < minAmt || grossAmountUsd > maxAmt) {
      res.status(400).json({ error: `المبلغ المقابل بالدولار يجب أن يكون بين $${minAmt} و $${maxAmt}` });
      return;
    }
    if (!isAutomatic && methodRow.requires_proof && !proofUrl) {
      res.status(400).json({ error: 'هذه الطريقة تتطلب إرفاق صورة إثبات التحويل' });
      return;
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
          res.status(400).json({ error: `يرجى تعبئة الحقل المطلوب: ${fLabel || fKey}` });
          return;
        }
        if (valStr && String(f.type || '').toLowerCase() === 'image' && !isSafeImageOrDataUrl(valStr)) {
          res.status(400).json({ error: `رابط الصورة للحقل (${fLabel || fKey}) غير صالح` });
          return;
        }
        if (valStr) {
          cleanedCustomFields[fLabel || fKey] = valStr;
        }
      }
    }
  } else if (!Number.isFinite(grossAmountUsd) || grossAmountUsd < 0.01 || grossAmountUsd > 50000) {
    res.status(400).json({ error: 'المبلغ يجب أن يكون بين 0.01$ و 50,000$' });
    return;
  }

  for (const [k, v] of Object.entries(customFieldsRaw)) {
    const cleanKey = String(k || '').trim().slice(0, 120);
    const cleanVal = String(v ?? '').trim().slice(0, 600);
    if (cleanKey && cleanVal && !Object.prototype.hasOwnProperty.call(cleanedCustomFields, cleanKey)) {
      cleanedCustomFields[cleanKey] = cleanVal;
    }
  }

  if (proofUrl && !isSafeImageOrDataUrl(proofUrl)) {
    res.status(400).json({ error: 'رابط صورة الإثبات غير صالح' });
    return;
  }

  const commission = calculateDepositCommission({
    grossAmountUsd,
    feePercent: Number(methodRow?.fee_percent || 0),
    discountEnabled: Number(methodRow?.discount_enabled || 0),
    discountPercent: Number(methodRow?.discount_percent || 0),
  });
  const cleanGrossUsd = commission.grossAmountUsd;
  const feePercent = commission.feePercent;
  const feeAmountUsd = commission.feeAmountUsd;
  const cleanAmount = commission.netAmountUsd;
  const discountAppliedUsd = commission.discountAppliedUsd;
  const customFieldsJson = JSON.stringify(cleanedCustomFields);

  if (cleanAmount <= 0) {
    res.status(400).json({ error: 'صافي المبلغ بعد احتساب العمولة يجب أن يكون أكبر من صفر' });
    return;
  }

  // Automatic Deposit
  if (isAutomatic && methodRow) {
    const creds = getSamMethodCredentials(methodRow);
    const samToken = creds.token;
    const samProvider = creds.provider;
    const samIdentifier = creds.walletId;
    const verifyMode = String(methodRow.sam_verify_mode || 'both').trim().toLowerCase();

    if (!samToken || !samIdentifier) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits',
        provider: samProvider,
        identifier: samIdentifier,
        methodId: paymentMethodId,
        transactionRef: normalizeSamTransactionRef(referenceCode),
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'error',
        reasonCode: 'MISSING_CREDENTIALS',
        reasonText: !samToken
          ? 'رمز Sam API Token غير مهيأ لهذه الوسيلة أو في الإعدادات'
          : 'معرف محفظة Sam API غير مهيأ لهذه الوسيلة',
      });
      res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
      return;
    }

    if (samMode === 'transaction') {
      const normalizedRef = normalizeSamTransactionRef(referenceCode).slice(0, 120);
      if (verifyMode === 'invoice') {
        res.status(400).json({ error: 'هذه الوسيلة مخصصة للدفع عبر رابط الفاتورة فقط' });
        return;
      }
      if (!normalizedRef) {
        res.status(400).json({ error: 'يرجى إدخال رقم العملية / المرجع للتحقق' });
        return;
      }
      referenceCode = normalizedRef;
      if (findExistingVerifiedDeposit({ referenceCode, methodId: paymentMethodId })) {
        recordSamVerifyDiagnostic({
          route: 'POST /api/deposits',
          provider: samProvider,
          identifier: samIdentifier,
          methodId: paymentMethodId,
          transactionRef: referenceCode,
          expectedAmount: localAmount,
          expectedCurrency: depositCurrency,
          outcome: 'duplicate',
          reasonCode: 'ALREADY_VERIFIED',
          reasonText: `رقم العملية ${referenceCode} مستخدم ومقفل مسبقاً في verified_deposit_transactions`,
        });
        res.status(409).json({ error: 'تم التحقق من رقم العملية هذا واستخدامه مسبقاً' });
        return;
      }

      try {
        const txs = await fetchSamIncomingTransactions({
          token: samToken,
          provider: samProvider,
          identifier: samIdentifier,
        });
        const inspection = inspectSamTransactionMatch(txs, referenceCode, localAmount, depositCurrency);
        const matched = inspection.matched;
        if (!matched) {
          recordSamVerifyDiagnostic({
            route: 'POST /api/deposits',
            provider: samProvider,
            identifier: samIdentifier,
            methodId: paymentMethodId,
            transactionRef: referenceCode,
            expectedAmount: localAmount,
            expectedCurrency: depositCurrency,
            outcome: 'failed',
            reasonCode: inspection.reasonCode,
            reasonText: inspection.reasonText,
            txCount: inspection.txCount,
          });
          res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
          return;
        }

        const finalTxId = normalizeSamTransactionRef(matched.id || matched.transactionRef || referenceCode) || referenceCode;
        if (findExistingVerifiedDeposit({ referenceCode, samTxId: finalTxId, methodId: paymentMethodId })) {
          recordSamVerifyDiagnostic({
            route: 'POST /api/deposits',
            provider: samProvider,
            identifier: samIdentifier,
            methodId: paymentMethodId,
            transactionRef: referenceCode,
            expectedAmount: localAmount,
            expectedCurrency: depositCurrency,
            outcome: 'duplicate',
            reasonCode: 'ALREADY_VERIFIED',
            reasonText: `الحوالة ${finalTxId} مستخدمة ومقفلة مسبقاً`,
            txCount: inspection.txCount,
          });
          res.status(409).json({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' });
          return;
        }

        const totalCreditUsd = commission.totalCreditUsd;
        db.exec('BEGIN IMMEDIATE');
        if (findExistingVerifiedDeposit({ referenceCode, samTxId: finalTxId, methodId: paymentMethodId })) {
          db.exec('ROLLBACK');
          res.status(409).json({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' });
          return;
        }

        const depRes = db
          .prepare(
            `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status, reviewed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, 'approved', datetime('now'))`
          )
          .run(
            req.user!.id,
            paymentMethodId,
            paymentMethod,
            cleanAmount,
            feePercent,
            feeAmountUsd,
            cleanGrossUsd,
            depositCurrency,
            localAmount,
            rateUsed,
            finalTxId,
            referenceCode,
            note || 'تحقق تلقائي فوري من الحوالة',
            proofUrl,
            customFieldsJson,
            discountAppliedUsd
          );
        const depositId = Number(depRes.lastInsertRowid);

        const txRes = db
          .prepare(
            `INSERT INTO wallet_transactions (user_id, type, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
             VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, 'approved', ?, ?, ?, ?, ?)`
          )
          .run(
            req.user!.id,
            cleanAmount,
            feePercent,
            feeAmountUsd,
            cleanGrossUsd,
            depositCurrency,
            localAmount,
            rateUsed,
            finalTxId,
            paymentMethod,
            referenceCode,
            note || 'تحقق تلقائي فوري من الحوالة',
            depositId,
            proofUrl,
            customFieldsJson,
            discountAppliedUsd
          );
        const txId = Number(txRes.lastInsertRowid);
        db.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').run(txId, depositId);

        creditUserWalletWithDebtSettlement(req.user!.id, totalCreditUsd);

        db.prepare(
          `INSERT INTO verified_deposit_transactions (
            transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
            original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified')`
        ).run(
          referenceCode,
          finalTxId,
          paymentMethodId,
          req.user!.id,
          depositId,
          localAmount,
          depositCurrency,
          feePercent,
          feeAmountUsd,
          cleanAmount
        );

        db.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)').run(
          req.user!.id,
          'تمت إضافة الرصيد بنجاح ✅',
          `تم تأكيد الحوالة (${referenceCode}) عبر ${paymentMethod} وإضافة $${formatUsdAmountText(totalCreditUsd)} إلى رصيدك بنجاح${feePercent > 0 ? ` (بعد خصم عمولة ${feePercent}%)` : ''}.`
        );
        db.exec('COMMIT');

        recordSamVerifyDiagnostic({
          route: 'POST /api/deposits',
          provider: samProvider,
          identifier: samIdentifier,
          methodId: paymentMethodId,
          transactionRef: referenceCode,
          expectedAmount: localAmount,
          expectedCurrency: depositCurrency,
          outcome: 'matched',
          reasonCode: 'MATCHED',
          reasonText: inspection.reasonText,
          txCount: inspection.txCount,
          netAmountUsd: totalCreditUsd,
        });

        const tx = db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(txId);
        const deposit = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
        const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
        res.status(201).json({
          ok: true,
          verified: true,
          message: PUBLIC_DEPOSIT_VERIFIED_AR,
          transaction: tx,
          deposit,
          user: sanitizeUser(updatedUser),
        });
        return;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        if (isSqliteConstraintError(err)) {
          recordSamVerifyDiagnostic({
            route: 'POST /api/deposits',
            provider: samProvider,
            identifier: samIdentifier,
            methodId: paymentMethodId,
            transactionRef: referenceCode,
            expectedAmount: localAmount,
            expectedCurrency: depositCurrency,
            outcome: 'duplicate',
            reasonCode: 'UNIQUE_CONSTRAINT',
            reasonText: 'محاولة إعادة استخدام حوالة مقفلة مسبقاً (SQLite unique constraint)',
          });
          res.status(409).json({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' });
          return;
        }
        const diag = toSamDiagnosticError(err);
        recordSamVerifyDiagnostic({
          route: 'POST /api/deposits',
          provider: samProvider,
          identifier: samIdentifier,
          methodId: paymentMethodId,
          transactionRef: referenceCode,
          expectedAmount: localAmount,
          expectedCurrency: depositCurrency,
          outcome: 'error',
          reasonCode: diag.code,
          reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
          samStatus: diag.status,
          samCode: diag.code,
        });
        res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
        return;
      }
    }

    // Invoice Mode
    if (verifyMode === 'transaction') {
      res.status(400).json({ error: 'هذه الوسيلة مضبوطة على التحقق برقم العملية فقط' });
      return;
    }
    try {
      const originProto = req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : req.protocol;
      const originHost = req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : req.get('host');
      const webhookUrl = `${originProto}://${originHost}/api/webhooks/sam-api`;
      const invoice = await createSamInvoice({
        token: samToken,
        method: samProvider,
        identifier: samIdentifier,
        amount: localAmount,
        currency: depositCurrency,
        webhookUrl,
      });
      if (!referenceCode) referenceCode = invoice.invoiceId;

      db.exec('BEGIN IMMEDIATE');
      const depRes = db
        .prepare(
          `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_invoice_id, sam_pay_url, sam_status, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
        )
        .run(
          req.user!.id,
          paymentMethodId,
          paymentMethod,
          cleanAmount,
          feePercent,
          feeAmountUsd,
          cleanGrossUsd,
          depositCurrency,
          localAmount,
          rateUsed,
          invoice.invoiceId,
          invoice.payUrl,
          invoice.status || 'pending',
          referenceCode,
          note || 'فاتورة دفع إلكتروني فورية',
          proofUrl,
          customFieldsJson,
          discountAppliedUsd
        );
      const depositId = Number(depRes.lastInsertRowid);

      const txRes = db
        .prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_invoice_id, sam_pay_url, sam_status, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
           VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
        )
        .run(
          req.user!.id,
          cleanAmount,
          feePercent,
          feeAmountUsd,
          cleanGrossUsd,
          depositCurrency,
          localAmount,
          rateUsed,
          invoice.invoiceId,
          invoice.payUrl,
          invoice.status || 'pending',
          paymentMethod,
          referenceCode,
          note || 'فاتورة دفع إلكتروني فورية',
          depositId,
          proofUrl,
          customFieldsJson,
          discountAppliedUsd
        );
      const txId = Number(txRes.lastInsertRowid);
      db.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').run(txId, depositId);
      db.exec('COMMIT');

      const tx = db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(txId);
      const deposit = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
      res.status(201).json({
        ok: true,
        transaction: tx,
        deposit,
        sam_invoice: {
          invoiceId: invoice.invoiceId,
          payUrl: invoice.payUrl,
          status: invoice.status,
        },
      });
      return;
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
      return;
    }
  }

  if (!paymentMethod || !referenceCode) {
    res.status(400).json({ error: 'يرجى تحديد طريقة الدفع وإدخال رقم المرجع / الحوالة' });
    return;
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    const depRes = db
      .prepare(
        `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
      .run(
        req.user!.id,
        paymentMethodId > 0 ? paymentMethodId : null,
        paymentMethod,
        cleanAmount,
        feePercent,
        feeAmountUsd,
        cleanGrossUsd,
        depositCurrency,
        localAmount,
        rateUsed,
        referenceCode,
        note,
        proofUrl,
        customFieldsJson,
        discountAppliedUsd
      );
    const depositId = Number(depRes.lastInsertRowid);

    const txRes = db
      .prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
         VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
      )
      .run(
        req.user!.id,
        cleanAmount,
        feePercent,
        feeAmountUsd,
        cleanGrossUsd,
        depositCurrency,
        localAmount,
        rateUsed,
        paymentMethod,
        referenceCode,
        note,
        depositId,
        proofUrl,
        customFieldsJson,
        discountAppliedUsd
      );
    const txId = Number(txRes.lastInsertRowid);

    db.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').run(txId, depositId);
    db.exec('COMMIT');

    const tx = db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(txId);
    const deposit = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
    res.status(201).json({ transaction: tx, deposit });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'تعذر إرسال طلب الإيداع، يرجى المحاولة مرة أخرى' });
  }
};

app.post('/api/wallet/recharge', requireAuth, handleCreateDepositOrRecharge);
app.post('/api/deposits', requireAuth, handleCreateDepositOrRecharge);

app.post('/api/deposits/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
  const methodId = Number(
    req.body?.methodId ?? req.body?.paymentMethodId ?? req.body?.deposit_method_id ?? req.body?.payment_method_id ?? 0
  );
  const transactionRef = normalizeSamTransactionRef(
    req.body?.transactionRef ?? req.body?.reference_code ?? req.body?.txId ?? req.body?.reference ?? ''
  ).slice(0, 120);
  const note = String(req.body?.note || '').trim().slice(0, 300);
  const customFieldsRaw =
    req.body?.custom_fields && typeof req.body.custom_fields === 'object'
      ? (req.body.custom_fields as Record<string, unknown>)
      : {};

  if (!transactionRef) {
    res.status(400).json({ error: 'يرجى إدخال رقم العملية / المرجع للتحقق' });
    return;
  }

  let methodRow: Record<string, unknown> | undefined;
  if (methodId > 0) {
    methodRow = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(methodId) as
      | Record<string, unknown>
      | undefined;
    if (!methodRow) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }
    if (Number(methodRow.is_active ?? 1) !== 1) {
      res.status(400).json({ error: 'وسيلة الإيداع غير متاحة حالياً' });
      return;
    }
  } else {
    methodRow = db
      .prepare("SELECT * FROM payment_methods WHERE deposit_type = 'automatic' AND is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1")
      .get() as Record<string, unknown> | undefined;
  }

  if (methodRow && String(methodRow.sam_verify_mode || 'both').trim().toLowerCase() === 'invoice') {
    res.status(400).json({ error: 'هذه الوسيلة مخصصة للدفع عبر رابط الفاتورة فقط' });
    return;
  }

  const depositCurrency = String(methodRow?.currency_code || req.body?.currency_code || 'USD').trim().toUpperCase() || 'USD';
  const rateUsed = resolveCurrencyRateForServer(depositCurrency);
  const rawOriginalInput = parseDecimal(
    req.body?.originalAmount ?? req.body?.local_amount ?? req.body?.amount ?? 0
  );
  const rawUsdFallback = parseDecimal(req.body?.amount_usd ?? 0);

  let originalLocalAmount = 0;
  let grossAmountUsd = 0;
  if (Number.isFinite(rawOriginalInput) && rawOriginalInput > 0) {
    originalLocalAmount = roundDecimal(rawOriginalInput, 4);
    grossAmountUsd = roundDecimal(originalLocalAmount / rateUsed, 4);
  } else if (Number.isFinite(rawUsdFallback) && rawUsdFallback > 0) {
    grossAmountUsd = roundDecimal(rawUsdFallback, 4);
    originalLocalAmount = roundDecimal(grossAmountUsd * rateUsed, 4);
  }

  if (!Number.isFinite(originalLocalAmount) || originalLocalAmount <= 0 || !Number.isFinite(grossAmountUsd) || grossAmountUsd <= 0) {
    res.status(400).json({ error: 'يرجى إدخال المبلغ المحوّل بشكل صحيح' });
    return;
  }

  const cleanedCustomFields: Record<string, string> = {};
  if (methodRow) {
    const minAmt = Number(methodRow.min_amount_usd || 0.01);
    const maxAmt = Math.max(minAmt, Number(methodRow.max_amount_usd || 50000));
    if (grossAmountUsd < minAmt || grossAmountUsd > maxAmt) {
      res.status(400).json({ error: `المبلغ المقابل بالدولار يجب أن يكون بين $${minAmt} و $${maxAmt}` });
      return;
    }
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
        res.status(400).json({ error: `يرجى تعبئة الحقل المطلوب: ${fLabel || fKey}` });
        return;
      }
      if (valStr && String(f.type || '').toLowerCase() === 'image' && !isSafeImageOrDataUrl(valStr)) {
        res.status(400).json({ error: `رابط الصورة للحقل (${fLabel || fKey}) غير صالح` });
        return;
      }
      if (valStr) cleanedCustomFields[fLabel || fKey] = valStr;
    }
  }
  for (const [k, v] of Object.entries(customFieldsRaw)) {
    const cleanKey = String(k || '').trim().slice(0, 120);
    const cleanVal = String(v ?? '').trim().slice(0, 600);
    if (cleanKey && cleanVal && !Object.prototype.hasOwnProperty.call(cleanedCustomFields, cleanKey)) {
      cleanedCustomFields[cleanKey] = cleanVal;
    }
  }

  const effectiveMethodId = Number(methodRow?.id || methodId || 0);
  const creds = getSamMethodCredentials(methodRow);
  if (findExistingVerifiedDeposit({ referenceCode: transactionRef, methodId: effectiveMethodId })) {
    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/verify',
      provider: creds.provider,
      identifier: creds.walletId,
      methodId: effectiveMethodId,
      transactionRef,
      expectedAmount: originalLocalAmount,
      expectedCurrency: depositCurrency,
      outcome: 'duplicate',
      reasonCode: 'ALREADY_VERIFIED',
      reasonText: `رقم العملية ${transactionRef} مستخدم ومقفل مسبقاً في verified_deposit_transactions`,
    });
    res.status(409).json({ error: 'تم التحقق من رقم العملية هذا واستخدامه مسبقاً' });
    return;
  }

  if (!creds.token || !creds.walletId) {
    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/verify',
      provider: creds.provider,
      identifier: creds.walletId,
      methodId: effectiveMethodId,
      transactionRef,
      expectedAmount: originalLocalAmount,
      expectedCurrency: depositCurrency,
      outcome: 'error',
      reasonCode: 'MISSING_CREDENTIALS',
      reasonText: !creds.token
        ? 'رمز Sam API Token غير مهيأ لهذه الوسيلة أو في الإعدادات'
        : 'معرف محفظة Sam API غير مهيأ لهذه الوسيلة',
    });
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
    return;
  }

  try {
    const txs = await fetchSamIncomingTransactions({
      token: creds.token,
      provider: creds.provider,
      identifier: creds.walletId,
    });
    const inspection = inspectSamTransactionMatch(txs, transactionRef, originalLocalAmount, depositCurrency);
    const matched = inspection.matched;
    if (!matched) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits/verify',
        provider: creds.provider,
        identifier: creds.walletId,
        methodId: effectiveMethodId,
        transactionRef,
        expectedAmount: originalLocalAmount,
        expectedCurrency: depositCurrency,
        outcome: 'failed',
        reasonCode: inspection.reasonCode,
        reasonText: inspection.reasonText,
        txCount: inspection.txCount,
      });
      res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
      return;
    }

    const finalTxId = normalizeSamTransactionRef(matched.id || matched.transactionRef || transactionRef) || transactionRef;
    if (findExistingVerifiedDeposit({ referenceCode: transactionRef, samTxId: finalTxId, methodId: effectiveMethodId })) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits/verify',
        provider: creds.provider,
        identifier: creds.walletId,
        methodId: effectiveMethodId,
        transactionRef,
        expectedAmount: originalLocalAmount,
        expectedCurrency: depositCurrency,
        outcome: 'duplicate',
        reasonCode: 'ALREADY_VERIFIED',
        reasonText: `الحوالة ${finalTxId} مستخدمة ومقفلة مسبقاً`,
        txCount: inspection.txCount,
      });
      res.status(409).json({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' });
      return;
    }

    const commission = calculateDepositCommission({
      grossAmountUsd,
      feePercent: parseDecimal(methodRow?.fee_percent || 0),
      discountEnabled: Number(methodRow?.discount_enabled || 0),
      discountPercent: parseDecimal(methodRow?.discount_percent || 0),
    });
    if (commission.netAmountUsd <= 0) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits/verify',
        provider: creds.provider,
        identifier: creds.walletId,
        methodId: effectiveMethodId,
        transactionRef,
        expectedAmount: originalLocalAmount,
        expectedCurrency: depositCurrency,
        outcome: 'failed',
        reasonCode: 'NET_AMOUNT_NON_POSITIVE',
        reasonText: 'صافي المبلغ بعد خصم العمولة يساوي صفراً أو أقل',
        txCount: inspection.txCount,
      });
      res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
      return;
    }

    const paymentMethodName = String(
      methodRow?.name_ar || methodRow?.name_en || req.body?.payment_method || 'شحن محفظة تلقائي'
    )
      .trim()
      .slice(0, 120);
    const customFieldsJson = JSON.stringify(cleanedCustomFields);
    const totalCreditUsd = commission.totalCreditUsd;

    db.exec('BEGIN IMMEDIATE');
    if (findExistingVerifiedDeposit({ referenceCode: transactionRef, samTxId: finalTxId, methodId: effectiveMethodId })) {
      db.exec('ROLLBACK');
      res.status(409).json({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' });
      return;
    }

    const depRes = db
      .prepare(
        `INSERT INTO deposits (user_id, deposit_method_id, payment_method, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status, reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status, reviewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, '', ?, ?, 'approved', datetime('now'))`
      )
      .run(
        req.user!.id,
        effectiveMethodId > 0 ? effectiveMethodId : null,
        paymentMethodName,
        commission.netAmountUsd,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.grossAmountUsd,
        depositCurrency,
        originalLocalAmount,
        rateUsed,
        finalTxId,
        transactionRef,
        note || 'تحقق تلقائي فوري من الحوالة',
        customFieldsJson,
        commission.discountAppliedUsd
      );
    const depositId = Number(depRes.lastInsertRowid);

    const txRes = db
      .prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status, payment_method, reference_code, status, note, deposit_id, proof_url, custom_fields_json, discount_applied_usd)
         VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, 'approved', ?, ?, '', ?, ?)`
      )
      .run(
        req.user!.id,
        commission.netAmountUsd,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.grossAmountUsd,
        depositCurrency,
        originalLocalAmount,
        rateUsed,
        finalTxId,
        paymentMethodName,
        transactionRef,
        note || 'تحقق تلقائي فوري من الحوالة',
        depositId,
        customFieldsJson,
        commission.discountAppliedUsd
      );
    const txId = Number(txRes.lastInsertRowid);
    db.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').run(txId, depositId);

    creditUserWalletWithDebtSettlement(req.user!.id, totalCreditUsd);

    db.prepare(
      `INSERT INTO verified_deposit_transactions (
        transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
        original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified')`
    ).run(
      transactionRef,
      finalTxId,
      effectiveMethodId,
      req.user!.id,
      depositId,
      originalLocalAmount,
      depositCurrency,
      commission.feePercent,
      commission.feeAmountUsd,
      commission.netAmountUsd
    );

    db.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)').run(
      req.user!.id,
      'تمت إضافة الرصيد بنجاح ✅',
      `تم تأكيد الحوالة (${transactionRef}) عبر ${paymentMethodName} وإضافة $${formatUsdAmountText(totalCreditUsd)} إلى رصيدك بنجاح${commission.feePercent > 0 ? ` (بعد خصم عمولة ${commission.feePercent}%)` : ''}.`
    );
    db.exec('COMMIT');

    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/verify',
      provider: creds.provider,
      identifier: creds.walletId,
      methodId: effectiveMethodId,
      transactionRef,
      expectedAmount: originalLocalAmount,
      expectedCurrency: depositCurrency,
      outcome: 'matched',
      reasonCode: 'MATCHED',
      reasonText: inspection.reasonText,
      txCount: inspection.txCount,
      netAmountUsd: totalCreditUsd,
    });

    const tx = db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(txId);
    const deposit = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.status(201).json({
      ok: true,
      verified: true,
      message: PUBLIC_DEPOSIT_VERIFIED_AR,
      deposit,
      transaction: tx,
      user: sanitizeUser(updatedUser),
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    if (isSqliteConstraintError(err)) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits/verify',
        provider: creds.provider,
        identifier: creds.walletId,
        methodId: effectiveMethodId,
        transactionRef,
        expectedAmount: originalLocalAmount,
        expectedCurrency: depositCurrency,
        outcome: 'duplicate',
        reasonCode: 'UNIQUE_CONSTRAINT',
        reasonText: 'محاولة إعادة استخدام حوالة مقفلة مسبقاً (SQLite unique constraint)',
      });
      res.status(409).json({ error: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً' });
      return;
    }
    const diag = toSamDiagnosticError(err);
    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/verify',
      provider: creds.provider,
      identifier: creds.walletId,
      methodId: effectiveMethodId,
      transactionRef,
      expectedAmount: originalLocalAmount,
      expectedCurrency: depositCurrency,
      outcome: 'error',
      reasonCode: diag.code,
      reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
      samStatus: diag.status,
      samCode: diag.code,
    });
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
  }
});

app.post('/api/deposits/:id/check-invoice', requireAuth, async (req: AuthedRequest, res: Response) => {
  const depositId = Number(req.params.id || 0);
  const dep = db
    .prepare('SELECT * FROM deposits WHERE id = ? AND user_id = ?')
    .get(depositId, req.user!.id) as Record<string, unknown> | undefined;
  if (!dep) {
    res.status(404).json({ error: 'طلب الإيداع غير موجود' });
    return;
  }
  if (String(dep.status) !== 'pending') {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({ ok: String(dep.status) === 'approved', status: dep.status, deposit: dep, user: sanitizeUser(u) });
    return;
  }

  const invoiceId = String(dep.sam_invoice_id || '').trim();
  if (!invoiceId) {
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
    return;
  }

  const methodRow = dep.deposit_method_id
    ? (db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(Number(dep.deposit_method_id)) as
        | Record<string, unknown>
        | undefined)
    : undefined;
  const samToken = getSamMethodCredentials(methodRow).token;

  try {
    const inv = await getSamInvoiceStatus({ token: samToken, invoiceId });
    if (inv.paid) {
      const result = approvePendingDepositAtomically({
        depositId,
        samTxId: inv.transactionRef || invoiceId,
        samStatus: inv.status || 'paid',
      });
      if (result.duplicateTx) {
        res.status(409).json({ error: 'تم استخدام رقم الحوالة هذا في عملية إيداع سابقة' });
        return;
      }
      const updatedDep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
      const updatedTx = dep.wallet_tx_id
        ? db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(Number(dep.wallet_tx_id))
        : null;
      const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
      res.json({
        ok: true,
        paid: true,
        message: PUBLIC_DEPOSIT_VERIFIED_AR,
        deposit: updatedDep,
        transaction: updatedTx,
        user: sanitizeUser(updatedUser),
      });
      return;
    }
    if (inv.expired) {
      db.prepare("UPDATE deposits SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع', reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'").run(depositId);
      if (dep.wallet_tx_id) {
        db.prepare("UPDATE wallet_transactions SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع' WHERE id = ? AND status = 'pending'").run(Number(dep.wallet_tx_id));
      }
      const updatedDep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
      res.json({ ok: false, expired: true, status: 'expired', deposit: updatedDep });
      return;
    }
    res.json({ ok: true, paid: false, status: inv.status || 'pending', deposit: dep });
  } catch {
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
  }
});

app.post('/api/deposits/:id/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
  const depositId = Number(req.params.id || 0);
  const transactionRef = normalizeSamTransactionRef(req.body?.transactionRef ?? req.body?.reference_code ?? '').slice(0, 120);
  if (!transactionRef) {
    res.status(400).json({ error: 'يرجى إدخال رقم العملية / المرجع للتحقق' });
    return;
  }

  const dep = db
    .prepare('SELECT * FROM deposits WHERE id = ? AND user_id = ?')
    .get(depositId, req.user!.id) as Record<string, unknown> | undefined;
  if (!dep) {
    res.status(404).json({ error: 'طلب الإيداع غير موجود' });
    return;
  }
  if (String(dep.status) !== 'pending') {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({ ok: String(dep.status) === 'approved', deposit: dep, user: sanitizeUser(u) });
    return;
  }

  const invoiceId = String(dep.sam_invoice_id || '').trim();
  const methodRow = dep.deposit_method_id
    ? (db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(Number(dep.deposit_method_id)) as
        | Record<string, unknown>
        | undefined)
    : undefined;
  const creds = getSamMethodCredentials(methodRow);
  const samToken = creds.token;

  if (!invoiceId) {
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
    return;
  }

  try {
    const check = await verifySamInvoice({ token: samToken, invoiceId, transactionRef });
    if (!check.paid) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits/:id/verify',
        provider: creds.provider,
        identifier: creds.walletId,
        methodId: Number(dep.deposit_method_id || 0),
        transactionRef,
        expectedAmount: parseDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
        expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
        outcome: 'failed',
        reasonCode: 'INVOICE_NOT_PAID',
        reasonText: `لم يتم تأكيد دفع الفاتورة ${invoiceId} بالمرجع ${transactionRef} (الحالة: ${check.status || 'unpaid'})`,
      });
      res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
      return;
    }

    const result = approvePendingDepositAtomically({
      depositId,
      samTxId: normalizeSamTransactionRef(check.transactionRef || transactionRef) || transactionRef,
      samStatus: check.status || 'paid',
    });
    if (result.duplicateTx) {
      recordSamVerifyDiagnostic({
        route: 'POST /api/deposits/:id/verify',
        provider: creds.provider,
        identifier: creds.walletId,
        methodId: Number(dep.deposit_method_id || 0),
        transactionRef,
        expectedAmount: parseDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
        expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
        outcome: 'duplicate',
        reasonCode: 'ALREADY_VERIFIED',
        reasonText: `رقم الحوالة ${check.transactionRef || transactionRef} مستخدم مسبقاً`,
      });
      res.status(409).json({ error: 'تم استخدام رقم الحوالة هذا في عملية إيداع سابقة' });
      return;
    }

    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/:id/verify',
      provider: creds.provider,
      identifier: creds.walletId,
      methodId: Number(dep.deposit_method_id || 0),
      transactionRef,
      expectedAmount: parseDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
      expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
      outcome: 'matched',
      reasonCode: 'INVOICE_VERIFIED',
      reasonText: `تم التحقق من الفاتورة ${invoiceId} والمرجع ${transactionRef} بنجاح`,
      netAmountUsd: result.totalCreditUsd,
    });

    const updatedDep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
    const updatedTx = dep.wallet_tx_id
      ? db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(Number(dep.wallet_tx_id))
      : null;
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({
      ok: true,
      verified: true,
      message: PUBLIC_DEPOSIT_VERIFIED_AR,
      deposit: updatedDep,
      transaction: updatedTx,
      user: sanitizeUser(updatedUser),
    });
  } catch (err) {
    const diag = toSamDiagnosticError(err);
    recordSamVerifyDiagnostic({
      route: 'POST /api/deposits/:id/verify',
      provider: creds.provider,
      identifier: creds.walletId,
      methodId: Number(dep.deposit_method_id || 0),
      transactionRef,
      expectedAmount: parseDecimal(dep.local_amount ?? dep.amount_usd ?? 0),
      expectedCurrency: String(dep.deposit_currency || 'USD').toUpperCase(),
      outcome: 'error',
      reasonCode: diag.code,
      reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
      samStatus: diag.status,
      samCode: diag.code,
    });
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
  }
});

app.post('/api/webhooks/sam-api', async (req: Request, res: Response) => {
  const event = String(req.body?.event || '').trim().toLowerCase();
  const invoiceId = String(req.body?.invoiceId ?? req.body?.id ?? '').trim();
  const status = String(req.body?.status || '').trim().toLowerCase();
  const transactionRef = String(req.body?.transactionRef ?? req.body?.txId ?? '').trim();

  if (!invoiceId) {
    res.status(200).json({ ok: true, ignored: true });
    return;
  }

  const dep = db
    .prepare('SELECT * FROM deposits WHERE sam_invoice_id = ? LIMIT 1')
    .get(invoiceId) as Record<string, unknown> | undefined;
  if (!dep) {
    res.status(404).json({ error: 'Invoice deposit not found' });
    return;
  }
  if (String(dep.status) !== 'pending') {
    res.json({ ok: true, already_processed: true });
    return;
  }

  if (event === 'invoice.expired' || status === 'expired') {
    db.prepare("UPDATE deposits SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع', reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'").run(Number(dep.id));
    if (dep.wallet_tx_id) {
      db.prepare("UPDATE wallet_transactions SET status = 'rejected', sam_status = 'expired', rejection_reason = 'انتهت صلاحية فاتورة الدفع' WHERE id = ? AND status = 'pending'").run(Number(dep.wallet_tx_id));
    }
    res.json({ ok: true, expired: true });
    return;
  }

  if (event && event !== 'invoice.paid' && status !== 'paid') {
    res.status(200).json({ ok: true, ignored: true });
    return;
  }

  const methodRow = dep.deposit_method_id
    ? (db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(Number(dep.deposit_method_id)) as
        | Record<string, unknown>
        | undefined)
    : undefined;
  const creds = getSamMethodCredentials(methodRow);
  const samToken = creds.token;
  const samProvider = creds.provider;
  const samIdentifier = creds.walletId;

  let verified = false;
  let verifiedTxId = transactionRef || invoiceId;

  if (samToken && transactionRef && samIdentifier) {
    const txs = await fetchSamIncomingTransactions({
      token: samToken,
      provider: samProvider,
      identifier: samIdentifier,
    }).catch(() => []);
    const inspection = inspectSamTransactionMatch(
      txs,
      transactionRef,
      Number(dep.local_amount || 0),
      String(dep.deposit_currency || 'USD')
    );
    const matched = inspection.matched;
    if (matched) {
      verified = true;
      verifiedTxId = normalizeSamTransactionRef(matched.id || matched.transactionRef || verifiedTxId) || verifiedTxId;
    }
  }
  if (!verified && samToken) {
    const invCheck = await verifySamInvoice({
      token: samToken,
      invoiceId,
      transactionRef: transactionRef || invoiceId,
    }).catch(() => null);
    if (invCheck?.paid) {
      verified = true;
      verifiedTxId = invCheck.transactionRef || verifiedTxId;
    }
  }
  if (!verified && samToken) {
    const statusCheck = await getSamInvoiceStatus({ token: samToken, invoiceId }).catch(() => null);
    if (statusCheck?.paid) {
      verified = true;
      verifiedTxId = statusCheck.transactionRef || verifiedTxId;
    }
  }

  if (!verified) {
    res.status(400).json({ error: PUBLIC_DEPOSIT_NOT_FOUND_AR });
    return;
  }

  const result = approvePendingDepositAtomically({
    depositId: Number(dep.id),
    samTxId: verifiedTxId,
    samStatus: 'paid',
  });
  res.json({ ok: result.ok || result.alreadyProcessed || false });
});

// External Bot Developer API v1 (Bearer user api_token)
function requireApiToken(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Missing API Bearer token' });
    return;
  }
  const user = db
    .prepare('SELECT * FROM users WHERE api_token = ? AND api_enabled = 1 AND is_active = 1')
    .get(token) as AuthUser | undefined;
  if (!user) {
    res.status(401).json({ error: 'Invalid or disabled API token' });
    return;
  }
  req.user = user;
  next();
}

app.get('/api/v1/balance', requireApiToken, (req: AuthedRequest, res: Response) => {
  res.json({
    username: req.user!.username,
    balance_usd: Number(req.user!.balance_usd),
    currency: req.user!.preferred_currency,
  });
});

app.get('/api/v1/products', requireApiToken, (_req: Request, res: Response) => {
  const products = db
    .prepare(
      'SELECT id, category_id, name_ar, name_en, price_usd, min_qty, max_qty, required_fields_json FROM products WHERE is_active = 1'
    )
    .all();
  res.json({ products });
});

app.post('/api/v1/orders', requireApiToken, async (req: AuthedRequest, res: Response) => {
  const productId = Number(req.body?.product_id || 0);
  const quantity = Math.floor(Number(req.body?.quantity || 1));
  const inputs = req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : {};

  const product = db
    .prepare('SELECT * FROM products WHERE id = ? AND is_active = 1')
    .get(productId) as
    | {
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
      }
    | undefined;

  if (!product) {
    res.status(400).json({ error: 'Invalid product_id' });
    return;
  }
  const v1QtyCheck = validateProductQuantity(product, quantity, false);
  if (!v1QtyCheck.ok) {
    res.status(400).json({ error: v1QtyCheck.error || 'Invalid quantity' });
    return;
  }

  const unitPrice = getEffectiveProductPrice(product, req.user!.vip_tier_id, req.user!.discount_percent);
  const totalUsd = Number((unitPrice * quantity).toFixed(4));
  const orderCode = generateOrderCode();
  const orderUuid = crypto.randomUUID();

  try {
    db.exec('BEGIN IMMEDIATE');
    const freshUser = db
      .prepare('SELECT balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd FROM users WHERE id = ?')
      .get(req.user!.id) as {
      balance_usd: number;
      debit_enabled: number;
      debit_limit_usd: number;
      debit_balance_usd: number;
    };
    const debitRoom = freshUser.debit_enabled
      ? Math.max(0, Number(freshUser.debit_limit_usd || 0) - Number(freshUser.debit_balance_usd || 0))
      : 0;
    if (freshUser.balance_usd + debitRoom < totalUsd) {
      db.exec('ROLLBACK');
      res.status(402).json({ error: 'Insufficient balance' });
      return;
    }
    const deductBal = Math.min(Math.max(0, freshUser.balance_usd), totalUsd);
    const addDebit = Number(Math.max(0, totalUsd - deductBal).toFixed(4));
    db.prepare(
      'UPDATE users SET balance_usd = ROUND(balance_usd - ?, 4), debit_balance_usd = ROUND(debit_balance_usd + ?, 4) WHERE id = ?'
    ).run(deductBal, addDebit, req.user!.id);

    const insOrder = db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, vip_tier_id, provider_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'api', ?, ?)`
      )
      .run(
        orderCode,
        orderUuid,
        req.user!.id,
        product.id,
        product.name_ar,
        product.name_en,
        quantity,
        unitPrice,
        Number(product.cost_usd || 0),
        totalUsd,
        JSON.stringify(inputs),
        req.user!.vip_tier_id || null,
        product.provider_id || null
      );
    const insertedId = Number(insOrder.lastInsertRowid);
    db.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
       VALUES (?, 'purchase', ?, 'api', ?, 'approved', ?)`
    ).run(req.user!.id, -totalUsd, orderCode, `API Order: ${product.name_en}`);
    maybeUpgradeUserVipTier(req.user!.id);
    db.exec('COMMIT');

    if (product.provider_id) {
      await dispatchOrderToExternalProvider(insertedId);
    }
    const latest = db.prepare('SELECT status FROM orders WHERE id = ?').get(insertedId) as { status: string } | undefined;
    res.status(201).json({ order_code: orderCode, status: latest?.status || 'pending', total_price_usd: totalUsd });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'Order failed' });
  }
});

app.get('/api/v1/orders/:code', requireApiToken, (req: AuthedRequest, res: Response) => {
  const order = db
    .prepare('SELECT order_code, product_name_en, quantity, total_price_usd, status, admin_note, created_at FROM orders WHERE order_code = ? AND user_id = ?')
    .get(req.params.code, req.user!.id);
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  res.json({ order });
});

// ==================== JOZEF CARD CLIENT API (/api/client/api/* & /client/api/*) ====================
function extractClientApiToken(req: Request): string {
  return extractBearerOrApiToken(req.headers['api-token'], req.headers['api_token'], req.headers.authorization);
}

async function requireClientApiToken(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractClientApiToken(req);
  if (!token) {
    res.status(401).json({ status: 'ERROR', error: 'Missing api-token header' });
    return;
  }

  const rl = await checkClientApiRateLimit(token);
  res.set(rl.headers);
  if (!rl.allowed) {
    res.status(429).json(rl.body);
    return;
  }

  const user = db
    .prepare('SELECT * FROM users WHERE api_token = ? AND api_enabled = 1 AND is_active = 1')
    .get(token) as AuthUser | undefined;
  if (!user) {
    res.status(401).json({ status: 'ERROR', error: 'Invalid or disabled api-token' });
    return;
  }
  req.user = user;
  next();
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

function parseClientApiOrdersQuery(raw: unknown): string[] {
  const str = String(raw || '').trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean).slice(0, 100);
      }
    } catch {
      // fallback for unquoted items like [uuid1,uuid2] or [123,124]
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

const handleClientProfile = (req: AuthedRequest, res: Response): void => {
  const u = sanitizeUser(req.user!);
  res.json({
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
      vip_tier_name: u.vip_tier?.name_ar || u.vip_tier?.name_en || '',
      discount_percent: Number(u.discount_percent || 0),
      preferred_currency: u.preferred_currency || 'USD',
    },
  });
};

const handleClientProducts = async (req: AuthedRequest, res: Response): Promise<void> => {
  const userDiscount = normalizeUserDiscountPercent(req.user!.discount_percent);
  const cachedJson = await getCachedClientApiProducts(req.user!.vip_tier_id, {
    discountPercent: userDiscount,
  });
  if (cachedJson) {
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=45');
    res.set('X-Cache', 'HIT');
    res.status(200).send(cachedJson);
    return;
  }

  const rows = db
    .prepare(
      `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
              (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1 AND p.is_visible = 1
       ORDER BY p.sort_order ASC, p.id ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const vipContext = resolveVipPricingContext(req.user!.vip_tier_id);
  const list = rows.map((p) => {
    const unitPrice = computeEffectiveProductPrice(
      {
        id: Number(p.id),
        price_usd: Number(p.price_usd || 0),
        cost_usd: Number(p.cost_usd || 0),
      },
      vipContext,
      userDiscount
    );
    let reqFields: Array<{ key?: string; required?: boolean }> = [];
    try {
      reqFields = JSON.parse(String(p.required_fields_json || '[]'));
    } catch {
      reqFields = [];
    }
    const isAvailable =
      Number(p.is_available ?? 1) === 1 &&
      (String(p.product_type) !== 'stock' || Number(p.stock_remaining || 0) > 0);

    let parsedQtyValues: unknown = undefined;
    const rawQv = String(p.qty_values_json || '').trim();
    if (rawQv === 'null') {
      parsedQtyValues = null;
    } else if (rawQv) {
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
      in_stock: isAvailable,
      available: isAvailable,
      params: Array.isArray(reqFields)
        ? reqFields.map((f) => String(f.key || '').trim()).filter(Boolean)
        : [],
    };
  });

  const freshJson = await setCachedClientApiProducts(req.user!.vip_tier_id, list, {
    discountPercent: userDiscount,
  });
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=45');
  res.set('X-Cache', 'MISS');
  res.status(200).send(freshJson);
};

const handleClientNewOrder = async (req: AuthedRequest, res: Response): Promise<void> => {
  const maintRow = db.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").get() as
    | { value: string }
    | undefined;
  if (maintRow?.value === '1' && req.user!.role !== 'admin') {
    res.status(503).json({ status: 'ERROR', error: 'Store is under maintenance' });
    return;
  }

  const productId = Number(req.params.product_id || 0);
  const rawQty = req.query.qty ?? req.body?.qty ?? 1;
  const qty = Number(rawQty);
  const suppliedOrderUuid = String(req.query.order_uuid ?? req.body?.order_uuid ?? '')
    .trim()
    .slice(0, 120);
  const orderUuid = suppliedOrderUuid || crypto.randomUUID();

  if (!productId || !Number.isFinite(qty) || qty <= 0) {
    res.status(400).json({ status: 'ERROR', error: 'Invalid product_id or qty' });
    return;
  }

  const product = db
    .prepare('SELECT * FROM products WHERE id = ? AND is_active = 1 AND is_visible = 1')
    .get(productId) as
    | {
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
        is_available: number;
      }
    | undefined;

  if (!product) {
    res.status(404).json({ status: 'ERROR', error: 'Product not found' });
    return;
  }
  if (Number(product.is_available ?? 1) !== 1) {
    res.status(400).json({ status: 'ERROR', error: 'Product currently unavailable' });
    return;
  }

  const clientQtyCheck = validateProductQuantity(product, qty, true);
  if (!clientQtyCheck.ok) {
    res.status(400).json({
      status: 'ERROR',
      code: 107,
      error: clientQtyCheck.error || `qty must be between ${product.min_qty} and ${product.max_qty}`,
    });
    return;
  }

  if (product.product_type === 'stock' && (!Number.isInteger(qty) || qty < 1)) {
    res.status(400).json({ status: 'ERROR', error: 'Stock products require integer qty >= 1' });
    return;
  }

  // Collect dynamic customer params from query string (playerId, anyKey, etc.)
  const ignoredKeys = new Set(['qty', 'order_uuid', 'token', 'api-token']);
  const customerInputs: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.query || {})) {
    if (ignoredKeys.has(k)) continue;
    const valStr = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
    if (valStr.trim()) {
      customerInputs[k.slice(0, 60)] = valStr.trim().slice(0, 500);
    }
  }
  const normalizedPlayerId = String(
    customerInputs.playerId || customerInputs.player_id || customerInputs.uid || ''
  ).trim();

  // Idempotent retry via order_uuid: return existing order if already recorded
  if (suppliedOrderUuid) {
    const existingByUuid = db
      .prepare('SELECT * FROM orders WHERE user_id = ? AND order_uuid = ? LIMIT 1')
      .get(req.user!.id, suppliedOrderUuid) as
      | {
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
        }
      | undefined;
    if (existingByUuid) {
      let existingInputs: Record<string, unknown> = {};
      try {
        existingInputs = JSON.parse(existingByUuid.customer_inputs_json || '{}');
      } catch {
        existingInputs = {};
      }
      res.status(200).json({
        status: 'OK',
        data: {
          order_id: existingByUuid.id,
          order_code: existingByUuid.order_code,
          order_uuid: existingByUuid.order_uuid || suppliedOrderUuid,
          status: mapOrderStatusForClientApi(existingByUuid.status),
          provider_status: existingByUuid.provider_status || mapOrderStatusForClientApi(existingByUuid.status),
          price: Number(existingByUuid.total_price_usd || 0),
          qty: Number(existingByUuid.quantity || 1),
          data: existingInputs,
          replay_api:
            existingByUuid.replay_api ||
            existingByUuid.redeemed_code ||
            existingByUuid.bonus_text ||
            existingByUuid.admin_note ||
            '',
        },
      });
      return;
    }
  }

  // Duplicate prevention (429): same product_id + playerId within 60 seconds
  if (normalizedPlayerId) {
    const recentOrders = db
      .prepare(
        `SELECT id, customer_inputs_json
         FROM orders
         WHERE user_id = ? AND product_id = ? AND created_at >= datetime('now', '-60 seconds')
         ORDER BY id DESC LIMIT 25`
      )
      .all(req.user!.id, product.id) as Array<{ id: number; customer_inputs_json: string }>;

    const isSamePlayerWithin60s = recentOrders.some((ro) => {
      try {
        const parsed = JSON.parse(ro.customer_inputs_json || '{}') as Record<string, unknown>;
        const prevPid = String(parsed.playerId ?? parsed.player_id ?? parsed.uid ?? '').trim();
        return prevPid === normalizedPlayerId;
      } catch {
        return false;
      }
    });
    if (isSamePlayerWithin60s) {
      const msg = 'Duplicate order: same product and playerId within 60 seconds';
      res.status(429).json({ status: 'ERROR', code: 429, error: msg, message: msg });
      return;
    }
  }

  const unitPrice = getEffectiveProductPrice(product, req.user!.vip_tier_id, req.user!.discount_percent);
  const totalUsd = Number((unitPrice * qty).toFixed(4));
  const orderCode = generateOrderCode();

  try {
    db.exec('BEGIN IMMEDIATE');
    const freshUser = db
      .prepare(
        'SELECT balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd, vip_tier_id, referred_by_id FROM users WHERE id = ?'
      )
      .get(req.user!.id) as
      | {
          balance_usd: number;
          debit_enabled: number;
          debit_limit_usd: number;
          debit_balance_usd: number;
          vip_tier_id: number | null;
          referred_by_id: number | null;
        }
      | undefined;

    if (!freshUser) {
      db.exec('ROLLBACK');
      res.status(401).json({ status: 'ERROR', code: 401, error: 'User not found', message: 'User not found' });
      return;
    }

    const walletBal = Math.max(0, Number(freshUser.balance_usd || 0));
    const debitRoom = freshUser.debit_enabled
      ? Math.max(0, Number(freshUser.debit_limit_usd || 0) - Number(freshUser.debit_balance_usd || 0))
      : 0;
    if (walletBal + debitRoom < totalUsd) {
      db.exec('ROLLBACK');
      res.status(402).json({
        status: 'ERROR',
        code: 402,
        error: 'Insufficient balance',
        message: 'Insufficient balance',
      });
      return;
    }

    let claimedCodes: Array<{ id: number; code_value: string }> = [];
    if (product.product_type === 'stock') {
      claimedCodes = db
        .prepare('SELECT id, code_value FROM stock_codes WHERE product_id = ? AND is_used = 0 ORDER BY id ASC LIMIT ?')
        .all(product.id, qty) as Array<{ id: number; code_value: string }>;
      if (claimedCodes.length < qty) {
        db.exec('ROLLBACK');
        res.status(400).json({ status: 'ERROR', error: 'Insufficient stock codes' });
        return;
      }
    }

    const deductBal = Math.min(walletBal, totalUsd);
    const addDebit = Number(Math.max(0, totalUsd - deductBal).toFixed(4));
    db.prepare(
      'UPDATE users SET balance_usd = ROUND(balance_usd - ?, 4), debit_balance_usd = ROUND(debit_balance_usd + ?, 4) WHERE id = ?'
    ).run(deductBal, addDebit, req.user!.id);

    const autoCompleted = claimedCodes.length > 0;
    const redeemedCodeStr = claimedCodes.map((c) => c.code_value).join(' | ');
    const orderStatus = autoCompleted ? 'completed' : 'pending';
    const orderNote = autoCompleted ? 'تم التسليم التلقائي من المخزون ✅' : '';

    const insOrder = db
      .prepare(
        `INSERT INTO orders (order_code, order_uuid, user_id, product_id, product_name_ar, product_name_en, quantity, unit_price_usd, cost_price_usd, total_price_usd, customer_inputs_json, status, order_source, vip_tier_id, provider_id, admin_note, redeemed_code, response_time_sec, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?, CASE WHEN ? = 'completed' THEN datetime('now') ELSE NULL END)`
      )
      .run(
        orderCode,
        orderUuid,
        req.user!.id,
        product.id,
        product.name_ar,
        product.name_en,
        qty,
        unitPrice,
        Number(product.cost_usd || 0),
        totalUsd,
        JSON.stringify(customerInputs),
        orderStatus,
        freshUser.vip_tier_id || null,
        product.provider_id || null,
        orderNote,
        redeemedCodeStr,
        autoCompleted ? 1 : 0,
        orderStatus
      );

    const insertedId = Number(insOrder.lastInsertRowid);
    if (autoCompleted) {
      const markCode = db.prepare('UPDATE stock_codes SET is_used = 1, used_order_id = ? WHERE id = ?');
      for (const c of claimedCodes) {
        markCode.run(insertedId, c.id);
      }
    }

    db.prepare(
      `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
       VALUES (?, 'purchase', ?, 'api', ?, 'approved', ?)`
    ).run(req.user!.id, -totalUsd, orderCode, `Client API: ${product.name_en} × ${qty}`);

    maybeUpgradeUserVipTier(req.user!.id);
    db.exec('COMMIT');

    if (!autoCompleted && product.provider_id) {
      await dispatchOrderToExternalProvider(insertedId);
    }

    const latest = db.prepare('SELECT * FROM orders WHERE id = ?').get(insertedId) as {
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
    };

    let parsedData: Record<string, unknown> = customerInputs;
    try {
      parsedData = JSON.parse(latest.customer_inputs_json || '{}');
    } catch {
      parsedData = customerInputs;
    }

    res.status(200).json({
      status: 'OK',
      data: {
        order_id: latest.id,
        order_code: latest.order_code,
        order_uuid: latest.order_uuid || orderUuid,
        status: mapOrderStatusForClientApi(latest.status),
        provider_status: latest.provider_status || mapOrderStatusForClientApi(latest.status),
        price: Number(latest.total_price_usd || totalUsd),
        qty: Number(latest.quantity || qty),
        data: parsedData,
        replay_api: latest.replay_api || latest.redeemed_code || latest.bonus_text || latest.admin_note || '',
      },
    });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ status: 'ERROR', error: 'Order creation failed' });
  }
};

const handleClientCheck = async (req: AuthedRequest, res: Response): Promise<void> => {
  const tokens = parseClientApiOrdersQuery(req.query.orders);
  if (tokens.length === 0) {
    res.status(400).json({ status: 'ERROR', error: 'Missing orders query parameter' });
    return;
  }

  const useUuid = String(req.query.uuid || '') === '1';
  const placeholders = tokens.map(() => '?').join(', ');
  const sql = useUuid
    ? `SELECT * FROM orders
       WHERE user_id = ? AND (order_uuid IN (${placeholders}) OR CAST(id AS TEXT) IN (${placeholders}) OR order_code IN (${placeholders}))
       ORDER BY id DESC`
    : `SELECT * FROM orders
       WHERE user_id = ? AND (CAST(id AS TEXT) IN (${placeholders}) OR order_code IN (${placeholders}) OR order_uuid IN (${placeholders}))
       ORDER BY id DESC`;

  const params = [req.user!.id, ...tokens, ...tokens, ...tokens];
  let rows = db.prepare(sql).all(...params) as Array<{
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
  }>;

  const openToSync = rows.filter(
    (r) => (r.status === 'pending' || r.status === 'processing') && Boolean(r.provider_id)
  );
  if (openToSync.length > 0) {
    await Promise.allSettled(openToSync.slice(0, 12).map((r) => syncExternalProviderOrderStatus(r.id, false)));
    rows = db.prepare(sql).all(...params) as typeof rows;
  }

  const data = rows.map((row) => {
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

  res.json({
    status: 'OK',
    data,
  });
};

for (const prefix of ['/api/client/api', '/client/api']) {
  app.get(`${prefix}/profile`, requireClientApiToken, handleClientProfile);
  app.get(`${prefix}/products`, requireClientApiToken, handleClientProducts);
  app.get(`${prefix}/newOrder/:product_id/params`, requireClientApiToken, handleClientNewOrder);
  app.get(`${prefix}/check`, requireClientApiToken, handleClientCheck);
}

// ==================== ADMIN ROUTES ====================

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const totalUsers = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  const totalOrders = (db.prepare('SELECT COUNT(*) as c FROM orders').get() as { c: number }).c;
  const pendingOrders = (
    db.prepare("SELECT COUNT(*) as c FROM orders WHERE status IN ('pending', 'processing')").get() as {
      c: number;
    }
  ).c;
  const activeProducts = (
    db.prepare('SELECT COUNT(*) as c FROM products WHERE is_active = 1 AND is_visible = 1').get() as {
      c: number;
    }
  ).c;
  const pendingRecharges = (
    db.prepare("SELECT COUNT(*) as c FROM wallet_transactions WHERE type = 'deposit' AND status = 'pending'").get() as {
      c: number;
    }
  ).c;
  const pendingDisputes = (
    db.prepare("SELECT COUNT(*) as c FROM disputes WHERE status = 'pending'").get() as {
      c: number;
    }
  ).c;

  const usersTotals = db
    .prepare(
      'SELECT COALESCE(SUM(balance_usd), 0) as total_balance, COALESCE(SUM(debit_balance_usd), 0) as total_debit FROM users'
    )
    .get() as { total_balance: number; total_debit: number };

  const monthOrdersRow = db
    .prepare("SELECT COUNT(*) as c FROM orders WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')")
    .get() as { c: number };

  const financeAll = db
    .prepare(
      `SELECT
         COALESCE(SUM(o.total_price_usd), 0) as revenue,
         COALESCE(SUM(CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as cost
       FROM orders o
       LEFT JOIN products p ON p.id = o.product_id
       WHERE o.status != 'rejected'`
    )
    .get() as { revenue: number; cost: number };

  const profitQuery = (whereClause: string) => {
    const r = db
      .prepare(
        `SELECT
           COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         WHERE o.status != 'rejected' AND ${whereClause}`
      )
      .get() as { profit: number };
    return Number((r.profit || 0).toFixed(2));
  };

  const maintRow = db.prepare("SELECT value FROM settings WHERE key = 'maintenance_mode'").get() as
    | { value: string }
    | undefined;

  const totalRevenue = Number((financeAll.revenue || 0).toFixed(2));
  const totalCost = Number((financeAll.cost || 0).toFixed(2));
  const netProfit = Number((totalRevenue - totalCost).toFixed(2));

  res.json({
    stats: {
      total_users: totalUsers,
      total_orders: totalOrders,
      pending_orders: pendingOrders,
      active_products: activeProducts,
      pending_recharges: pendingRecharges,
      pending_disputes: pendingDisputes,
      total_users_balance_usd: Number((usersTotals.total_balance || 0).toFixed(2)),
      total_debit_balance_usd: Number((usersTotals.total_debit || 0).toFixed(2)),
      total_debit_used_usd: Number((usersTotals.total_debit || 0).toFixed(2)),
      month_orders_count: monthOrdersRow.c,
      total_revenue_usd: totalRevenue,
      total_cost_usd: totalCost,
      net_profit_usd: netProfit,
      today_profit_usd: profitQuery("date(o.created_at) = date('now')"),
      month_profit_usd: profitQuery("strftime('%Y-%m', o.created_at) = strftime('%Y-%m', 'now')"),
      year_profit_usd: profitQuery("strftime('%Y', o.created_at) = strftime('%Y', 'now')"),
      maintenance_mode: maintRow?.value === '1',
    },
  });
});

app.get('/api/admin/orders', requireAdmin, async (_req, res) => {
  await syncOpenProviderOrders({ limit: 15 }).catch(() => null);
  const orders = db
    .prepare(
      `SELECT o.*, u.username, u.email
       FROM orders o
       JOIN users u ON u.id = o.user_id
       ORDER BY o.id DESC LIMIT 200`
    )
    .all();
  res.json({ orders });
});

app.patch('/api/admin/orders/:id', requireAdmin, (req: Request, res: Response) => {
  const orderId = Number(req.params.id);
  const newStatus = String(req.body?.status || '');
  const adminNote = String(req.body?.admin_note || '').trim().slice(0, 8000);
  const redeemedCode = String(req.body?.redeemed_code || '').trim().slice(0, 4000);
  const bonusText = String(req.body?.bonus_text || '').trim().slice(0, 500);
  const apiOrderId = String(req.body?.api_order_id || '').trim().slice(0, 120);

  if (!['pending', 'processing', 'completed', 'rejected'].includes(newStatus)) {
    res.status(400).json({ error: 'حالة الطلب غير صالحة' });
    return;
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
      | {
          id: number;
          user_id: number;
          order_code: string;
          total_price_usd: number;
          status: string;
          created_at: string;
          response_time_sec: number;
        }
      | undefined;
    if (!order) {
      db.exec('ROLLBACK');
      res.status(404).json({ error: 'الطلب غير موجود' });
      return;
    }

    const msgSettings =
      (getSettingsMap().order_messages_json as typeof DEFAULT_ORDER_MESSAGES) || DEFAULT_ORDER_MESSAGES;

    if (order.status !== 'rejected' && newStatus === 'rejected') {
      creditUserWalletWithDebtSettlement(order.user_id, order.total_price_usd);
      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'refund', ?, 'system', ?, 'approved', ?)`
      ).run(
        order.user_id,
        order.total_price_usd,
        order.order_code,
        adminNote || msgSettings.default_reject_reply || 'استرجاع مبلغ طلب مرفوض'
      );
    }

    let responseTimeSec = Number(req.body?.response_time_sec ?? order.response_time_sec ?? 0);
    if (newStatus === 'completed' && (!Number.isFinite(responseTimeSec) || responseTimeSec <= 0)) {
      const createdMs = Date.parse(`${order.created_at.replace(' ', 'T')}Z`);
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

    db.prepare(
      `UPDATE orders
       SET status = ?, admin_note = ?, redeemed_code = ?, bonus_text = ?, api_order_id = ?, response_time_sec = ?,
           completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, datetime('now')) ELSE completed_at END
       WHERE id = ?`
    ).run(
      newStatus,
      finalNote,
      redeemedCode,
      bonusText,
      apiOrderId,
      Math.max(0, Math.floor(responseTimeSec || 0)),
      newStatus,
      orderId
    );
    db.exec('COMMIT');

    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    res.json({ order: updated });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'تعذر تحديث حالة الطلب' });
  }
});

app.post('/api/admin/orders/:id/resend', requireAdmin, async (req: Request, res: Response) => {
  const orderId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
    | { id: number; status: string; provider_id: number | null; product_id: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'الطلب غير موجود' });
    return;
  }
  db.prepare(
    `UPDATE orders
     SET status = 'processing',
         provider_resend_count = provider_resend_count + 1,
         last_resent_at = datetime('now'),
         admin_note = CASE WHEN admin_note = '' THEN 'تمت إعادة إرسال الطلب للمزود' ELSE admin_note END
     WHERE id = ?`
  ).run(orderId);
  await dispatchOrderToExternalProvider(orderId);
  const updated = db
    .prepare('SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?')
    .get(orderId);
  res.json({ order: updated });
});

app.post('/api/admin/orders/:id/check-provider', requireAdmin, async (req: Request, res: Response) => {
  const orderId = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM orders WHERE id = ?').get(orderId) as { id: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'الطلب غير موجود' });
    return;
  }
  const syncOutcome = await syncExternalProviderOrderStatusDetailed(orderId, true).catch((err) => ({
    ok: false,
    changed: false,
    status: '',
    normalizedStatus: '',
    error: (err as Error)?.message || 'تعذر فحص حالة الطلب',
  }));
  const updated = db
    .prepare('SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?')
    .get(orderId);
  res.json({ order: updated, sync_outcome: syncOutcome });
});

app.post('/api/admin/orders/sync-providers', requireAdmin, async (_req: Request, res: Response) => {
  const stats = await syncOpenProviderOrdersDetailed({ limit: 30 }).catch(() => ({
    synced: 0,
    completed: 0,
    rejected: 0,
    errors: ['تعذر إكمال المزامنة'],
  }));
  const orders = db
    .prepare('SELECT o.*, u.username, u.email FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 200')
    .all();
  res.json({
    ok: true,
    synced: stats.synced,
    completed: stats.completed,
    rejected: stats.rejected,
    errors: stats.errors,
    orders,
  });
});

// ==================== EXTERNAL PROVIDER WEBHOOK RECEIVER ====================
function handleProviderWebhookRequest(req: Request, res: Response): void {
  const rawBodyInput = req.body;
  const rawText =
    typeof rawBodyInput === 'string'
      ? rawBodyInput
      : rawBodyInput && typeof rawBodyInput === 'object'
        ? JSON.stringify(rawBodyInput)
        : '';
  const parsedPayload =
    typeof rawBodyInput === 'string' ? parseRawProviderBody(rawBodyInput) : rawBodyInput;
  const bodyObj =
    parsedPayload && typeof parsedPayload === 'object' && !Array.isArray(parsedPayload)
      ? (parsedPayload as Record<string, unknown>)
      : {};

  const providerId = Number(
    req.params.providerId || req.query.provider_id || bodyObj.provider_id || 0
  );
  if (!Number.isFinite(providerId) || providerId <= 0) {
    res.status(400).json({ ok: false, error: 'Invalid provider ID' });
    return;
  }

  const prov = db
    .prepare('SELECT id, name, provider_type, auth_config_json, is_active FROM providers WHERE id = ?')
    .get(providerId) as
    | { id: number; name: string; provider_type?: string; auth_config_json?: string; is_active: number }
    | undefined;
  if (!prov || !prov.is_active) {
    res.status(404).json({ ok: false, error: 'Provider not found or inactive' });
    return;
  }

  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  if (cfg.webhook_secret) {
    const authHdr = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const suppliedSecret = String(
      req.headers['x-webhook-secret'] ||
        req.headers['x-provider-secret'] ||
        authHdr ||
        req.query.secret ||
        bodyObj.webhook_secret ||
        bodyObj.secret ||
        ''
    ).trim();
    if (!verifyWebhookSecretConstantTime(suppliedSecret, cfg.webhook_secret)) {
      res.status(401).json({ ok: false, error: 'Invalid webhook secret' });
      return;
    }
  }

  const dataNode =
    bodyObj.data && typeof bodyObj.data === 'object' && !Array.isArray(bodyObj.data)
      ? (bodyObj.data as Record<string, unknown>)
      : bodyObj;
  const orderUuid = String(
    dataNode.order_uuid ?? dataNode.uuid ?? bodyObj.order_uuid ?? bodyObj.uuid ?? ''
  ).trim();
  const extOrderId =
    extractExternalOrderIdFromResponse(parsedPayload) ||
    String(
      dataNode.order_id ??
        dataNode.order ??
        dataNode.id ??
        bodyObj.order_id ??
        bodyObj.order ??
        bodyObj.id ??
        ''
    ).trim();
  const orderCode = String(
    dataNode.order_code ?? bodyObj.order_code ?? dataNode.reference ?? bodyObj.reference ?? ''
  ).trim();

  if (!orderUuid && !extOrderId && !orderCode) {
    res.status(400).json({ ok: false, error: 'Missing order identifier in webhook payload' });
    return;
  }

  let localOrd: { id: number } | undefined;
  if (orderUuid) {
    localOrd = db
      .prepare('SELECT id FROM orders WHERE order_uuid = ? AND (provider_id = ? OR provider_id IS NULL) LIMIT 1')
      .get(orderUuid, prov.id) as { id: number } | undefined;
  }
  if (!localOrd && extOrderId) {
    localOrd = db
      .prepare('SELECT id FROM orders WHERE api_order_id = ? AND (provider_id = ? OR provider_id IS NULL) ORDER BY id DESC LIMIT 1')
      .get(extOrderId, prov.id) as { id: number } | undefined;
  }
  if (!localOrd && orderCode) {
    localOrd = db
      .prepare('SELECT id FROM orders WHERE order_code = ? AND (provider_id = ? OR provider_id IS NULL) LIMIT 1')
      .get(orderCode, prov.id) as { id: number } | undefined;
  }

  if (!localOrd) {
    res.status(404).json({ ok: false, error: 'Matching order not found' });
    return;
  }

  const outcome = applyExternalProviderOrderPayload(localOrd.id, prov, parsedPayload, rawText);
  res.json({ ok: outcome.ok, order_id: localOrd.id, outcome });
}

app.post('/api/webhooks/provider/:providerId', handleProviderWebhookRequest);
app.post('/api/providers/webhook', handleProviderWebhookRequest);

// Admin Disputes Management («طلبات الاعتراض»)
app.get('/api/admin/disputes', requireAdmin, (_req, res) => {
  const disputes = db
    .prepare(
      `SELECT d.*, u.username, u.email, o.product_name_ar, o.product_name_en, o.total_price_usd, o.status as order_status
       FROM disputes d
       JOIN users u ON u.id = d.user_id
       JOIN orders o ON o.id = d.order_id
       ORDER BY d.id DESC LIMIT 200`
    )
    .all();
  res.json({ disputes });
});

app.patch('/api/admin/disputes/:id', requireAdmin, (req: Request, res: Response) => {
  const disputeId = Number(req.params.id);
  const newStatus = String(req.body?.status || '');
  const adminReply = String(req.body?.admin_reply || '').trim().slice(0, 600);
  const refundOrder = Boolean(req.body?.refund_order);

  if (!['pending', 'accepted', 'rejected'].includes(newStatus)) {
    res.status(400).json({ error: 'حالة الاعتراض غير صالحة' });
    return;
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    const disp = db.prepare('SELECT * FROM disputes WHERE id = ?').get(disputeId) as
      | { id: number; order_id: number; order_code: string; user_id: number; status: string }
      | undefined;
    if (!disp) {
      db.exec('ROLLBACK');
      res.status(404).json({ error: 'طلب الاعتراض غير موجود' });
      return;
    }

    if (newStatus === 'accepted' && refundOrder) {
      const ord = db.prepare('SELECT id, total_price_usd, status FROM orders WHERE id = ?').get(disp.order_id) as
        | { id: number; total_price_usd: number; status: string }
        | undefined;
      if (ord && ord.status !== 'rejected') {
        db.prepare('UPDATE orders SET status = ?, admin_note = ? WHERE id = ?').run(
          'rejected',
          adminReply || 'تم قبول الاعتراض واسترجاع الرصيد',
          ord.id
        );
        creditUserWalletWithDebtSettlement(disp.user_id, ord.total_price_usd);
        db.prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
           VALUES (?, 'refund', ?, 'dispute', ?, 'approved', ?)`
        ).run(disp.user_id, ord.total_price_usd, disp.order_code, adminReply || 'استرجاع مبلغ اعتراض مقبول');
      }
    }

    db.prepare(
      `UPDATE disputes
       SET status = ?, admin_reply = ?, resolved_at = CASE WHEN ? != 'pending' THEN datetime('now') ELSE NULL END
       WHERE id = ?`
    ).run(newStatus, adminReply, newStatus, disputeId);
    db.exec('COMMIT');

    const updated = db.prepare('SELECT * FROM disputes WHERE id = ?').get(disputeId);
    res.json({ dispute: updated });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'تعذر تحديث طلب الاعتراض' });
  }
});

app.get('/api/admin/recharges', requireAdmin, (_req, res) => {
  const recharges = db
    .prepare(
      `SELECT wt.*, u.username, u.full_name, u.email,
              COALESCE(NULLIF(wt.rejection_reason, ''), d.rejection_reason, '') as rejection_reason,
              d.deposit_method_id, d.reviewed_by, d.reviewed_at
       FROM wallet_transactions wt
       JOIN users u ON u.id = wt.user_id
       LEFT JOIN deposits d ON d.id = wt.deposit_id
       WHERE wt.type = 'deposit'
       ORDER BY wt.id DESC LIMIT 200`
    )
    .all();
  res.json({ recharges });
});

app.get('/api/admin/deposits', requireAdmin, (req: Request, res: Response) => {
  const statusFilter = String(req.query.status || '').trim().toLowerCase();
  const q = String(req.query.q || '').trim().toLowerCase();
  const whereParts = ['1=1'];
  const params: Array<string> = [];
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
  const deposits = db
    .prepare(
      `SELECT d.*, u.username, u.full_name, u.email, dm.image_url as method_image_url
       FROM deposits d
       JOIN users u ON u.id = d.user_id
       LEFT JOIN payment_methods dm ON dm.id = d.deposit_method_id
       WHERE ${whereParts.join(' AND ')}
       ORDER BY d.id DESC LIMIT 200`
    )
    .all(...params);
  res.json({ deposits });
});

const handleAdminReviewRechargeOrDeposit = (mode: 'recharge' | 'deposit') => (req: AuthedRequest, res: Response): void => {
  const targetId = Number(req.params.id);
  const rawAction = String(req.body?.status ?? req.body?.action ?? '').trim().toLowerCase();
  const action =
    rawAction === 'approve' || rawAction === 'approved'
      ? 'approved'
      : rawAction === 'reject' || rawAction === 'rejected'
        ? 'rejected'
        : '';
  const hasNote = req.body?.note !== undefined;
  const adminNote = hasNote ? String(req.body.note).trim().slice(0, 300) : undefined;
  const hasRejReason = req.body?.rejection_reason !== undefined;
  const rejectionReason = hasRejReason
    ? String(req.body.rejection_reason).trim().slice(0, 400)
    : adminNote !== undefined
      ? adminNote
      : '';

  if (!['approved', 'rejected'].includes(action)) {
    res.status(400).json({ error: 'حالة المراجعة غير صالحة (approved / rejected)' });
    return;
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    let tx:
      | { id: number; user_id: number; amount_usd: number; discount_applied_usd?: number; status: string; note: string; deposit_id?: number | null; payment_method?: string }
      | undefined;
    let dep:
      | { id: number; user_id: number; amount_usd: number; discount_applied_usd?: number; status: string; note: string; wallet_tx_id?: number | null; payment_method?: string }
      | undefined;

    if (mode === 'deposit') {
      dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(targetId) as typeof dep;
      if (!dep) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'طلب الإيداع غير موجود' });
        return;
      }
      if (dep.wallet_tx_id) {
        tx = db.prepare("SELECT * FROM wallet_transactions WHERE id = ? AND type = 'deposit'").get(dep.wallet_tx_id) as typeof tx;
      } else {
        tx = db.prepare("SELECT * FROM wallet_transactions WHERE deposit_id = ? AND type = 'deposit'").get(dep.id) as typeof tx;
      }
    } else {
      tx = db.prepare("SELECT * FROM wallet_transactions WHERE id = ? AND type = 'deposit'").get(targetId) as typeof tx;
      if (!tx) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'طلب الشحن غير موجود' });
        return;
      }
      if (tx.deposit_id) {
        dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(tx.deposit_id) as typeof dep;
      } else {
        dep = db.prepare('SELECT * FROM deposits WHERE wallet_tx_id = ?').get(tx.id) as typeof dep;
      }
    }

    const currentStatus = dep?.status || tx?.status || 'pending';
    if (currentStatus !== 'pending') {
      db.exec('ROLLBACK');
      res.status(409).json({ error: 'تمت مراجعة هذا الطلب مسبقاً ولا يمكن تكرار الإجراء' });
      return;
    }

    const userId = dep?.user_id || tx!.user_id;
    const baseAmount = Number(dep?.amount_usd ?? tx!.amount_usd ?? 0);
    const bonusAmount = Number(dep?.discount_applied_usd ?? tx?.discount_applied_usd ?? 0);
    const totalCreditUsd = Number((baseAmount + Math.max(0, bonusAmount)).toFixed(4));
    const finalRejReason = action === 'rejected' ? rejectionReason : '';

    if (tx) {
      const txUpd = db
        .prepare(
          `UPDATE wallet_transactions
           SET status = ?,
               note = COALESCE(?, note),
               rejection_reason = CASE WHEN ? = 'rejected' THEN ? ELSE '' END
           WHERE id = ? AND status = 'pending'`
        )
        .run(action, adminNote ?? null, action, finalRejReason, tx.id);
      if (Number(txUpd.changes || 0) !== 1) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'تمت معالجة الطلب مسبقاً' });
        return;
      }
    }

    if (dep) {
      const depUpd = db
        .prepare(
          `UPDATE deposits
           SET status = ?,
               note = COALESCE(?, note),
               rejection_reason = CASE WHEN ? = 'rejected' THEN ? ELSE '' END,
               reviewed_by = ?,
               reviewed_at = datetime('now')
           WHERE id = ? AND status = 'pending'`
        )
        .run(action, adminNote ?? null, action, finalRejReason, req.user?.id || null, dep.id);
      if (Number(depUpd.changes || 0) !== 1) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'تمت معالجة طلب الإيداع مسبقاً' });
        return;
      }
    }

    if (action === 'approved' && totalCreditUsd > 0) {
      creditUserWalletWithDebtSettlement(userId, totalCreditUsd);
    }

    const methodName = dep?.payment_method || tx?.payment_method || 'إيداع';
    if (action === 'approved') {
      db.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)').run(
        userId,
        'تمت الموافقة على طلب الإيداع ✅',
        `تم قبول طلب الإيداع عبر (${methodName}) بمبلغ $${totalCreditUsd.toFixed(2)} وإضافته إلى محفظتك.`
      );
    } else {
      const reasonSuffix = finalRejReason ? ` — السبب: ${finalRejReason}` : '';
      db.prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)').run(
        userId,
        'تم رفض طلب الإيداع ❌',
        `تم رفض طلب الإيداع عبر (${methodName}) بمبلغ $${baseAmount.toFixed(2)}${reasonSuffix}`
      );
    }

    db.exec('COMMIT');

    const updatedTx = tx ? db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(tx.id) : null;
    const updatedDeposit = dep ? db.prepare('SELECT * FROM deposits WHERE id = ?').get(dep.id) : null;
    res.json({ transaction: updatedTx, deposit: updatedDeposit });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'تعذر تحديث طلب الشحن' });
  }
};

app.patch('/api/admin/recharges/:id', requireAdmin, handleAdminReviewRechargeOrDeposit('recharge'));
app.patch('/api/admin/deposits/:id/review', requireAdmin, handleAdminReviewRechargeOrDeposit('deposit'));

app.get('/api/admin/users', requireAdmin, (_req, res) => {
  const users = db
    .prepare(
      'SELECT id, username, email, phone, country, dial_code, full_name, role, balance_usd, debit_balance_usd, vip_tier_id, COALESCE(discount_percent, 0) as discount_percent, preferred_currency, api_enabled, api_token, is_active, created_at FROM users ORDER BY id ASC'
    )
    .all();
  res.json({ users });
});

app.patch('/api/admin/users/:id', requireAdmin, (req: Request, res: Response) => {
  const userId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as AuthUser | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  let vipTierId: number | null = existing.vip_tier_id;
  if (req.body?.vip_tier_id !== undefined) {
    if (req.body.vip_tier_id === null || req.body.vip_tier_id === '' || Number(req.body.vip_tier_id) === 0) {
      vipTierId = null;
    } else {
      const candidateTierId = Number(req.body.vip_tier_id);
      if (!Number.isInteger(candidateTierId) || candidateTierId <= 0) {
        res.status(400).json({ error: 'معرّف فئة VIP غير صالح' });
        return;
      }
      const tierExists = db.prepare('SELECT id FROM vip_tiers WHERE id = ?').get(candidateTierId);
      if (!tierExists) {
        res.status(400).json({ error: 'فئة VIP المختارة غير موجودة' });
        return;
      }
      vipTierId = candidateTierId;
    }
  }

  let discountPercent = normalizeUserDiscountPercent(existing.discount_percent);
  if (req.body?.discount_percent !== undefined) {
    const discCheck = validateUserDiscountPercentInput(req.body.discount_percent);
    if (!discCheck.ok) {
      res.status(400).json({ error: discCheck.error });
      return;
    }
    discountPercent = discCheck.value;
  }

  const apiEnabled =
    req.body?.api_enabled !== undefined ? (req.body.api_enabled ? 1 : 0) : existing.api_enabled;
  const isActive =
    req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;
  let apiToken = existing.api_token;
  if (apiEnabled && !apiToken) {
    apiToken = generateApiToken();
  }

  const adjustBalance = req.body?.adjust_balance_usd !== undefined ? Number(req.body.adjust_balance_usd) : 0;

  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('UPDATE users SET vip_tier_id = ?, discount_percent = ?, api_enabled = ?, is_active = ?, api_token = ? WHERE id = ?').run(
      vipTierId,
      discountPercent,
      apiEnabled,
      isActive,
      apiToken,
      userId
    );
    if (Number.isFinite(adjustBalance) && adjustBalance !== 0) {
      db.prepare('UPDATE users SET balance_usd = MAX(0, ROUND(balance_usd + ?, 4)) WHERE id = ?').run(
        adjustBalance,
        userId
      );
      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'admin_adjust', ?, 'admin', ?, 'approved', ?)`
      ).run(userId, adjustBalance, `ADM-${Date.now()}`, 'تعديل رصيد من الإدارة');
    }
    db.exec('COMMIT');
    invalidateClientApiProductsCache();

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as AuthUser;
    res.json({ user: sanitizeUser(updated) });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'Failed to update user' });
  }
});

// Admin Sliders CRUD
app.get('/api/admin/sliders', requireAdmin, (_req, res) => {
  const sliders = db.prepare('SELECT * FROM sliders ORDER BY sort_order ASC, id ASC').all();
  res.json({ sliders });
});

app.post('/api/admin/sliders', requireAdmin, (req: Request, res: Response) => {
  const titleAr = String(req.body?.title_ar || '').trim() || 'JOZEF CARD';
  const titleEn = String(req.body?.title_en || titleAr).trim() || 'JOZEF CARD';
  const subtitleAr = String(req.body?.subtitle_ar || '').trim();
  const subtitleEn = String(req.body?.subtitle_en || subtitleAr).trim();
  const imageUrl = String(req.body?.image_url || '').trim();
  const linkUrl = String(req.body?.link_url || '').trim() || '#categories';
  const sortOrder = Number(req.body?.sort_order || 0);

  if (!isSafeImageOrDataUrl(imageUrl) || !isSafeUrl(linkUrl, true)) {
    res.status(400).json({ error: 'بيانات الشريحة الإعلانية غير صالحة' });
    return;
  }

  const r = db
    .prepare(
      `INSERT INTO sliders (title_ar, title_en, subtitle_ar, subtitle_en, image_url, link_url, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(titleAr, titleEn, subtitleAr, subtitleEn, imageUrl, linkUrl, sortOrder);

  const created = db.prepare('SELECT * FROM sliders WHERE id = ?').get(Number(r.lastInsertRowid));
  res.status(201).json({ slider: created });
});

app.delete('/api/admin/sliders/:id', requireAdmin, (req: Request, res: Response) => {
  db.prepare('DELETE FROM sliders WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Admin Categories & Products CRUD
app.post('/api/admin/categories', requireAdmin, (req: Request, res: Response) => {
  const nameAr = String(req.body?.name_ar || '').trim();
  const nameEn = String(req.body?.name_en || nameAr).trim();
  const slug = String(req.body?.slug || `cat-${Date.now()}`)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');
  const parentId = req.body?.parent_id ? Number(req.body.parent_id) : null;
  const descriptionAr = String(req.body?.description_ar || '').trim();
  const descriptionEn = String(req.body?.description_en || descriptionAr).trim();
  const iconKey = String(req.body?.icon_key || 'grid').trim();
  const imageUrl = String(req.body?.image_url || '').trim();

  if (!nameAr) {
    res.status(400).json({ error: 'اسم التصنيف مطلوب' });
    return;
  }
  if (imageUrl && !isSafeImageOrDataUrl(imageUrl)) {
    res.status(400).json({ error: 'رابط صورة القسم غير صالح' });
    return;
  }

  const r = db
    .prepare(
      `INSERT INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 99, 1)`
    )
    .run(slug, parentId, nameAr, nameEn, descriptionAr, descriptionEn, iconKey, imageUrl);

  invalidateClientApiProductsCache();
  const created = db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(r.lastInsertRowid));
  res.status(201).json({ category: created });
});

app.patch('/api/admin/categories/:id', requireAdmin, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as
    | { id: number; name_ar: string; name_en: string; parent_id: number | null; image_url: string; description_ar: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'القسم غير موجود' });
    return;
  }
  const nameAr = String(req.body?.name_ar ?? existing.name_ar).trim();
  const nameEn = String(req.body?.name_en ?? existing.name_en).trim();
  const rawParent = req.body?.parent_id !== undefined ? (req.body.parent_id ? Number(req.body.parent_id) : null) : existing.parent_id;
  if (rawParent && (rawParent === id || isDescendantCategory(id, rawParent))) {
    res.status(400).json({ error: 'لا يمكن جعل القسم تابعاً لنفسه أو لأحد أقسامه الفرعية' });
    return;
  }
  const imageUrl = String(req.body?.image_url ?? existing.image_url).trim();
  if (imageUrl && !isSafeImageOrDataUrl(imageUrl)) {
    res.status(400).json({ error: 'رابط الصورة غير صالح' });
    return;
  }
  db.prepare('UPDATE categories SET name_ar = ?, name_en = ?, parent_id = ?, image_url = ? WHERE id = ?').run(
    nameAr,
    nameEn,
    rawParent,
    imageUrl,
    id
  );
  invalidateClientApiProductsCache();
  const updated = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  res.json({ category: updated });
});

app.delete('/api/admin/categories/:id', requireAdmin, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const activeProds = (
    db.prepare('SELECT COUNT(*) as c FROM products WHERE category_id = ? AND is_active = 1').get(id) as {
      c: number;
    }
  ).c;
  const activeSubs = (
    db.prepare('SELECT COUNT(*) as c FROM categories WHERE parent_id = ? AND is_active = 1').get(id) as {
      c: number;
    }
  ).c;
  if (activeProds > 0 || activeSubs > 0) {
    res.status(400).json({ error: 'لا يمكن حذف قسم يحتوي على منتجات نشطة أو أقسام فرعية' });
    return;
  }
  db.prepare('UPDATE categories SET is_active = 0 WHERE id = ?').run(id);
  invalidateClientApiProductsCache();
  res.json({ ok: true });
});

app.post('/api/admin/categories/bulk-image', requireAdmin, (req: Request, res: Response) => {
  const imageUrl = String(req.body?.image_url || '').trim();
  const mode = String(req.body?.mode || 'overwrite').trim().toLowerCase() === 'fill_empty' ? 'fill_empty' : 'overwrite';
  const parentCategoryId = Number(req.body?.parent_category_id || 0);
  const includeParent = req.body?.include_parent !== false && req.body?.include_parent !== 0;
  const applyToProducts = req.body?.apply_to_products === true || req.body?.apply_to_products === 1;
  const rawCategoryIds = Array.isArray(req.body?.category_ids)
    ? req.body.category_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];

  if (!imageUrl || !isSafeImageOrDataUrl(imageUrl)) {
    res.status(400).json({ error: 'يرجى اختيار صورة أو رابط صورة صالح' });
    return;
  }

  const targetIdSet = new Set<number>(rawCategoryIds);
  if (parentCategoryId > 0) {
    const descendants = getDescendantCategoryIds(parentCategoryId);
    for (const did of descendants) {
      if (!includeParent && did === parentCategoryId) continue;
      targetIdSet.add(did);
    }
  }

  const targetIds = Array.from(targetIdSet);
  if (targetIds.length === 0) {
    res.status(400).json({ error: 'يرجى تحديد فئة واحدة على الأقل لتطبيق الصورة عليها' });
    return;
  }

  const placeholders = targetIds.map(() => '?').join(', ');
  let updatedCount = 0;
  let skippedCount = 0;
  let productsUpdatedCount = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const rows = db
      .prepare(`SELECT id, image_url FROM categories WHERE is_active = 1 AND id IN (${placeholders})`)
      .all(...targetIds) as Array<{ id: number; image_url: string }>;

    const updStmt = db.prepare('UPDATE categories SET image_url = ? WHERE id = ?');
    for (const r of rows) {
      const hasExisting = Boolean(String(r.image_url || '').trim());
      if (mode === 'fill_empty' && hasExisting) {
        skippedCount += 1;
        continue;
      }
      updStmt.run(imageUrl, r.id);
      updatedCount += 1;
    }

    if (applyToProducts) {
      const prodRows = db
        .prepare(`SELECT id, image_url FROM products WHERE is_active = 1 AND category_id IN (${placeholders})`)
        .all(...targetIds) as Array<{ id: number; image_url: string }>;
      const prodUpdStmt = db.prepare('UPDATE products SET image_url = ? WHERE id = ?');
      for (const pr of prodRows) {
        const hasExisting = Boolean(String(pr.image_url || '').trim());
        if (mode === 'fill_empty' && hasExisting) continue;
        prodUpdStmt.run(imageUrl, pr.id);
        productsUpdatedCount += 1;
      }
    }

    db.exec('COMMIT');
    invalidateClientApiProductsCache();
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: (err as Error).message || 'تعذر تطبيق الصورة على الفئات المحددة' });
    return;
  }

  res.json({
    ok: true,
    updated_count: updatedCount,
    skipped_count: skippedCount,
    products_updated_count: productsUpdatedCount,
    total_targeted: targetIds.length,
  });
});

app.get('/api/admin/products', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT p.*, c.name_ar as category_name_ar, c.name_en as category_name_en,
         (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as stock_remaining
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1
       ORDER BY p.sort_order ASC, p.id DESC`
    )
    .all();
  res.json({ products: rows });
});

app.post('/api/admin/products', requireAdmin, (req: Request, res: Response) => {
  const categoryId = Number(req.body?.category_id || 0);
  const nameAr = String(req.body?.name_ar ?? req.body?.name ?? '').trim();
  const nameEn = String(req.body?.name_en || nameAr).trim();
  const descriptionAr = String(req.body?.description_ar ?? req.body?.description ?? '').trim();
  const descriptionEn = String(req.body?.description_en || descriptionAr).trim();
  const priceUsd = Number(req.body?.price_usd || 0);
  const costUsd = Math.max(0, Number(req.body?.cost_usd ?? req.body?.cost_price ?? 0));
  const rawType = String(req.body?.product_type ?? req.body?.fulfillment_type ?? 'manual');
  const productType = ['manual', 'stock', 'api', 'digital'].includes(rawType) ? rawType : 'manual';
  const rawProviderId = Number(req.body?.provider_id || 0);
  const provRow = rawProviderId
    ? (db.prepare('SELECT id, name FROM providers WHERE id = ?').get(rawProviderId) as
        | { id: number; name: string }
        | undefined)
    : undefined;
  const providerId = provRow ? provRow.id : null;
  const providerProductCode = String(
    req.body?.provider_product_code ?? req.body?.provider_product_id ?? ''
  )
    .trim()
    .slice(0, 120);
  const providerName =
    String(req.body?.provider_name || '').trim() ||
    provRow?.name ||
    (productType === 'stock'
      ? 'مخزون محلي'
      : productType === 'api'
        ? 'مزود خارجي API'
        : productType === 'digital'
          ? 'منتج رقمي'
          : 'تنفيذ يدوي');
  const imageUrl = String(req.body?.image_url || '').trim();
  const minQty = Math.min(1000000000000, Math.max(1, Math.floor(Number(req.body?.min_qty || 1) || 1)));
  const maxQty = Math.min(1000000000000, Math.max(minQty, Math.floor(Number(req.body?.max_qty || 100) || 100)));

  if (!categoryId || !nameAr || !Number.isFinite(priceUsd) || priceUsd <= 0) {
    res.status(400).json({ error: 'يرجى التحقق من التصنيف والاسم والسعر' });
    return;
  }
  if (imageUrl && !isSafeImageOrDataUrl(imageUrl)) {
    res.status(400).json({ error: 'رابط صورة المنتج غير صالح' });
    return;
  }

  let requiredFieldsJson = '[]';
  if (Array.isArray(req.body?.required_fields)) {
    requiredFieldsJson = JSON.stringify(req.body.required_fields);
  } else if (productType !== 'stock') {
    const fieldLabel = String(req.body?.required_field_label || 'معرف الحساب / اللاعب').trim();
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

  const isAvailable = req.body?.is_available === false || req.body?.is_available === 0 ? 0 : 1;

  const r = db
    .prepare(
      `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, image_url, min_qty, max_qty, required_fields_json, is_visible, is_available, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
    )
    .run(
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
    );

  invalidateClientApiProductsCache();
  const created = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(r.lastInsertRowid));
  res.status(201).json({ product: created });
});

app.patch('/api/admin/products/:id', requireAdmin, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'المنتج غير موجود' });
    return;
  }

  const categoryId = req.body?.category_id !== undefined ? Number(req.body.category_id) : Number(existing.category_id);
  const nameAr =
    req.body?.name_ar !== undefined
      ? String(req.body.name_ar).trim()
      : req.body?.name !== undefined
        ? String(req.body.name).trim()
        : String(existing.name_ar);
  const nameEn = req.body?.name_en !== undefined ? String(req.body.name_en).trim() : String(existing.name_en);
  const descriptionAr =
    req.body?.description_ar !== undefined
      ? String(req.body.description_ar).trim()
      : req.body?.description !== undefined
        ? String(req.body.description).trim()
        : String(existing.description_ar);
  const descriptionEn =
    req.body?.description_en !== undefined ? String(req.body.description_en).trim() : String(existing.description_en || descriptionAr);
  const priceUsd =
    req.body?.price_usd !== undefined && Number(req.body.price_usd) > 0
      ? Number(req.body.price_usd)
      : Number(existing.price_usd);
  const rawCost = req.body?.cost_usd !== undefined ? req.body.cost_usd : req.body?.cost_price;
  const costUsd =
    rawCost !== undefined && Number(rawCost) >= 0 ? Number(rawCost) : Number(existing.cost_usd || 0);
  const rawType =
    req.body?.product_type !== undefined
      ? String(req.body.product_type)
      : req.body?.fulfillment_type !== undefined
        ? String(req.body.fulfillment_type)
        : String(existing.product_type);
  const productType = ['manual', 'stock', 'api', 'digital'].includes(rawType) ? rawType : String(existing.product_type || 'manual');
  let providerId = existing.provider_id ? Number(existing.provider_id) : null;
  let provNameFromRow = '';
  if (req.body?.provider_id !== undefined) {
    const pid = Number(req.body.provider_id || 0);
    if (pid > 0) {
      const prov = db.prepare('SELECT id, name FROM providers WHERE id = ?').get(pid) as
        | { id: number; name: string }
        | undefined;
      providerId = prov ? prov.id : null;
      provNameFromRow = prov?.name || '';
    } else {
      providerId = null;
    }
  }
  const providerProductCode =
    req.body?.provider_product_code !== undefined
      ? String(req.body.provider_product_code).trim().slice(0, 120)
      : req.body?.provider_product_id !== undefined
        ? String(req.body.provider_product_id).trim().slice(0, 120)
        : String(existing.provider_product_code || '');
  const providerName =
    req.body?.provider_name !== undefined
      ? String(req.body.provider_name).trim() || provNameFromRow
      : provNameFromRow || String(existing.provider_name);
  const imageUrl = req.body?.image_url !== undefined ? String(req.body.image_url).trim() : String(existing.image_url || '');
  if (imageUrl && !isSafeImageOrDataUrl(imageUrl)) {
    res.status(400).json({ error: 'رابط صورة المنتج غير صالح' });
    return;
  }
  const minQty = Math.min(
    1000000000000,
    req.body?.min_qty !== undefined ? Math.max(1, Math.floor(Number(req.body.min_qty || 1) || 1)) : Math.max(1, Number(existing.min_qty || 1))
  );
  const maxQty = Math.min(
    1000000000000,
    req.body?.max_qty !== undefined
      ? Math.max(minQty, Math.floor(Number(req.body.max_qty || 100) || 100))
      : Math.max(minQty, Number(existing.max_qty || 100))
  );
  const isVisible = req.body?.is_visible !== undefined ? (req.body.is_visible ? 1 : 0) : Number(existing.is_visible ?? 1);
  const isAvailable = req.body?.is_available !== undefined ? (req.body.is_available ? 1 : 0) : Number(existing.is_available ?? 1);
  const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : Number(existing.is_active ?? 1);
  const requiredFieldsJson = Array.isArray(req.body?.required_fields)
    ? JSON.stringify(req.body.required_fields)
    : String(existing.required_fields_json || '[]');

  db.prepare(
    `UPDATE products
     SET category_id = ?, name_ar = ?, name_en = ?, description_ar = ?, description_en = ?, price_usd = ?, cost_usd = ?,
         product_type = ?, provider_name = ?, provider_id = ?, provider_product_code = ?, image_url = ?, min_qty = ?, max_qty = ?,
         required_fields_json = ?, is_visible = ?, is_available = ?, is_active = ?
     WHERE id = ?`
  ).run(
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
    isVisible,
    isAvailable,
    isActive,
    id
  );

  invalidateClientApiProductsCache();
  const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  res.json({ product: updated });
});

app.post('/api/admin/products/bulk', requireAdmin, (req: Request, res: Response) => {
  const ids = Array.isArray(req.body?.product_ids) ? req.body.product_ids.map(Number).filter((n: number) => n > 0) : [];
  const pricePercent = Number(req.body?.price_percent || 0);
  const isVisible = req.body?.is_visible;

  if (ids.length === 0) {
    res.status(400).json({ error: 'يرجى تحديد منتج واحد على الأقل للتعديل الجماعي' });
    return;
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    for (const pid of ids) {
      if (Number.isFinite(pricePercent) && pricePercent !== 0) {
        const factor = 1 + pricePercent / 100;
        if (factor > 0) {
          db.prepare('UPDATE products SET price_usd = MAX(0.0001, ROUND(price_usd * ?, 6)) WHERE id = ?').run(
            factor,
            pid
          );
        }
      }
      if (isVisible !== undefined && isVisible !== null) {
        db.prepare('UPDATE products SET is_visible = ? WHERE id = ?').run(isVisible ? 1 : 0, pid);
      }
    }
    db.exec('COMMIT');
    invalidateClientApiProductsCache();
    res.json({ ok: true, count: ids.length });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'تعذر تنفيذ التعديل الجماعي' });
  }
});

app.delete('/api/admin/products/:id', requireAdmin, (req: Request, res: Response) => {
  db.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(Number(req.params.id));
  invalidateClientApiProductsCache();
  res.json({ ok: true });
});

// Admin Stock Codes Management («منتجات المخزون»)
app.get('/api/admin/stock', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT p.id as product_id, p.name_ar, p.name_en, p.price_usd, p.product_type,
         (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 0) as remaining_count,
         (SELECT COUNT(*) FROM stock_codes sc WHERE sc.product_id = p.id AND sc.is_used = 1) as used_count
       FROM products p
       WHERE p.is_active = 1 AND (p.product_type = 'stock' OR EXISTS (SELECT 1 FROM stock_codes sc2 WHERE sc2.product_id = p.id))
       ORDER BY p.id DESC`
    )
    .all();
  res.json({ stock: rows });
});

app.get('/api/admin/stock/:productId', requireAdmin, (req: Request, res: Response) => {
  const codes = db
    .prepare('SELECT * FROM stock_codes WHERE product_id = ? ORDER BY is_used ASC, id DESC LIMIT 200')
    .all(Number(req.params.productId));
  res.json({ codes });
});

app.post('/api/admin/stock', requireAdmin, (req: Request, res: Response) => {
  let productId = Number(req.body?.product_id || 0);
  const newProductName = String(req.body?.new_product_name || '').trim();
  const newProductPrice = Number(req.body?.new_product_price || 0);
  const newCategoryId = Number(req.body?.category_id || 0);
  const codesText = String(req.body?.codes_text || '');

  const lines = codesText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    res.status(400).json({ error: 'يرجى إدخال كود واحد على الأقل (كل كود في سطر)' });
    return;
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    if (!productId && newProductName && newCategoryId && newProductPrice > 0) {
      const insProd = db
        .prepare(
          `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, required_fields_json, is_visible, is_active)
           VALUES (?, ?, ?, 'تسليم كود فوري من المخزون', 'Instant digital stock code delivery', ?, ?, 'stock', 'مخزون محلي', '[]', 1, 1)`
        )
        .run(
          newCategoryId,
          newProductName,
          newProductName,
          newProductPrice,
          Number((newProductPrice * 0.85).toFixed(2))
        );
      productId = Number(insProd.lastInsertRowid);
    } else if (productId > 0) {
      db.prepare("UPDATE products SET product_type = 'stock', provider_name = 'مخزون محلي' WHERE id = ?").run(
        productId
      );
    }

    if (!productId) {
      db.exec('ROLLBACK');
      res.status(400).json({ error: 'يرجى اختيار منتج أو إدخال بيانات منتج جديد' });
      return;
    }

    const insCode = db.prepare('INSERT INTO stock_codes (product_id, code_value, is_used) VALUES (?, ?, 0)');
    for (const code of lines) {
      insCode.run(productId, code.slice(0, 300));
    }
    db.exec('COMMIT');
    invalidateClientApiProductsCache();
    res.status(201).json({ ok: true, added: lines.length, product_id: productId });
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'تعذر إضافة أكواد المخزون' });
  }
});

app.delete('/api/admin/stock/code/:id', requireAdmin, (req: Request, res: Response) => {
  db.prepare('DELETE FROM stock_codes WHERE id = ? AND is_used = 0').run(Number(req.params.id));
  res.json({ ok: true });
});

app.patch('/api/admin/settings', requireAdmin, (req: Request, res: Response) => {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  if (req.body?.exchange_rates && typeof req.body.exchange_rates === 'object') {
    upsert.run('exchange_rates', JSON.stringify(req.body.exchange_rates));
  }
  if (typeof req.body?.telegram_support_url === 'string' && isSafeUrl(req.body.telegram_support_url, false)) {
    upsert.run('telegram_support_url', req.body.telegram_support_url.trim());
  }
  const normalizeHandleText = (v: string) =>
    v.trim().replace(/@?samer_support/gi, (m) => (m.startsWith('@') ? '@jozef_card7' : 'jozef_card7'));
  if (typeof req.body?.about_ar === 'string') {
    upsert.run('about_ar', normalizeHandleText(req.body.about_ar));
  }
  if (typeof req.body?.about_en === 'string') {
    upsert.run('about_en', normalizeHandleText(req.body.about_en));
  }
  if (typeof req.body?.terms_ar === 'string') {
    upsert.run('terms_ar', normalizeHandleText(req.body.terms_ar));
  }
  if (typeof req.body?.terms_en === 'string') {
    upsert.run('terms_en', normalizeHandleText(req.body.terms_en));
  }
  if (req.body?.maintenance_mode !== undefined) {
    upsert.run('maintenance_mode', req.body.maintenance_mode ? '1' : '0');
  }
  if (typeof req.body?.google_client_id === 'string') {
    const cid = req.body.google_client_id.trim();
    if (cid.length <= 220 && /^[A-Za-z0-9._-]*$/.test(cid)) {
      upsert.run('google_client_id', cid);
    }
  }
  if (req.body?.home_columns !== undefined) {
    const hc = Number(req.body.home_columns);
    if (![3, 4, 5].includes(hc)) {
      res.status(400).json({ error: 'عدد الأعمدة المسموح به في الصفحة الرئيسية هو 3 أو 4 أو 5 فقط' });
      return;
    }
    upsert.run('home_columns', String(hc));
    const currentSettings = getSettingsMap();
    const prevLayout = (currentSettings.card_layout_json as typeof DEFAULT_CARD_LAYOUT) || DEFAULT_CARD_LAYOUT;
    upsert.run(
      'card_layout_json',
      JSON.stringify({
        ...prevLayout,
        categories: { ...(prevLayout.categories || DEFAULT_CARD_LAYOUT.categories), cols_desktop: hc },
      })
    );
  }
  if (req.body?.provider_profit_percent !== undefined) {
    const pct = Number(req.body.provider_profit_percent);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 500) {
      upsert.run('provider_profit_percent', String(pct));
    }
  }
  const updatedSettings = getSettingsMap();
  updatedSettings.google_client_id = String(
    updatedSettings.google_client_id ||
      process.env.GOOGLE_CLIENT_ID ||
      process.env.VITE_GOOGLE_CLIENT_ID ||
      DEFAULT_GOOGLE_CLIENT_ID
  ).trim();
  res.json({ settings: updatedSettings });
});

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });
  app.use('/client/api', (_req, res) => {
    res.status(404).json({ status: 'ERROR', message: 'API endpoint not found' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const distIndexPath = path.join(distDir, 'index.html');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      if (!fs.existsSync(distIndexPath)) {
        res.status(503).send('JOZEF CARD build not found. Please run: npm run build');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(distIndexPath);
    });
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(
      `JOZEF CARD server running (${isProd ? 'production' : 'development'}) on http://0.0.0.0:${port}`
    );
    console.log(`SQLite DB: ${dbFilePath} | Uploads: ${UPLOADS_DIR}`);
  });

  let syncingOpenOrders = false;
  const providerSyncInterval = setInterval(() => {
    if (syncingOpenOrders) return;
    syncingOpenOrders = true;
    syncOpenProviderOrders({ limit: 12 })
      .catch(() => null)
      .finally(() => {
        syncingOpenOrders = false;
      });
  }, 30_000);
  providerSyncInterval.unref();

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down JOZEF CARD gracefully...`);
    clearInterval(providerSyncInterval);
    server.close(() => {
      try {
        db.close();
      } catch {
        // ignore if already closed
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer();
