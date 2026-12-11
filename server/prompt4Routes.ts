import { Router, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { generateApiToken } from './crypto.ts';
import { db } from './db.ts';
import {
  type AuthUser,
  type NormalizedProviderCategory,
  type NormalizedProviderProduct,
  SUPPORTED_PROVIDER_AUTH_TYPES,
  SUPPORTED_PROVIDER_TYPES,
  applyProviderPresetDefaults,
  clampSafeQty,
  clampSafeSortOrder,
  creditUserWalletWithDebtSettlement,
  fetchAndAutoConfigureProviderProfile,
  fetchExternalProviderCatalog,
  fetchExternalProviderContent,
  fetchExternalProviderProfile,
  getDescendantCategoryIds,
  getSettingsMap,
  hasProviderAuthCredentials,
  isDummyProvider,
  isSafeExternalApiUrl,
  isSafeImageOrDataUrl,
  isSafeUrl,
  mapProviderParamsToRequiredFields,
  normalizeProviderAuthConfig,
  normalizeProviderType,
  normalizeUserDiscountPercent,
  sanitizeUser,
  saveValidatedImageDataUrlAsync,
  syncExchangeRatesSetting,
  syncPaymentMethodToDepositMethod,
  validateUserDiscountPercentInput,
} from './helpers.ts';
import {
  invalidateProviderCatalogCache,
  isProviderRateLimitError,
  parseProviderProtocolConfig,
  resolveCatalogProtocolMode,
  resolveProviderRateLimitPolicy,
  sharedProviderRateLimiter,
} from './providerAdapter.ts';
import { invalidateClientApiProductsCache } from './clientApiRateLimit.ts';
import {
  fetchSamWalletBalance,
  fetchSamWallets,
  parseDecimal,
  resolveSamCredentials,
  resolveSamProvider,
  roundDecimal,
  sanitizeDepositMethodForAdmin,
  testSamWalletConnection,
  toSamDiagnosticError,
  transferSamWallet,
} from './samApi.ts';
import {
  classifyProviderErrorIssueKind,
  notifyLowProviderBalance,
  notifyProviderIssueAlert,
} from './smartAlerts.ts';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

export function createPrompt4Router(
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void,
  requireAdmin: (req: AuthedRequest, res: Response, next: NextFunction) => void
) {
  const router = Router();

  // ==================== SAFE IMAGE UPLOAD ====================
  router.post('/uploads', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const dataUrl = String(req.body?.data_url || '');
      const saved = await saveValidatedImageDataUrlAsync(dataUrl);
      res.status(201).json(saved);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'فشل رفع الصورة' });
    }
  });

  // ==================== USER: STORE CARD REDEEM, NOTIFICATIONS, AGENTS, REFERRALS ====================
  router.post('/wallet/redeem-card', requireAuth, (req: AuthedRequest, res: Response) => {
    const code = String(req.body?.card_code || '').trim().toUpperCase();
    if (!code) {
      res.status(400).json({ error: 'يرجى إدخال كود بطاقة المتجر' });
      return;
    }

    try {
      db.exec('BEGIN IMMEDIATE');
      const card = db
        .prepare('SELECT * FROM store_cards WHERE upper(card_code) = ? AND is_active = 1')
        .get(code) as
        | { id: number; card_code: string; amount_usd: number; is_used: number }
        | undefined;

      if (!card) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'بطاقة المتجر غير صالحة أو غير موجودة' });
        return;
      }
      if (card.is_used) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'تم استخدام هذه البطاقة مسبقاً' });
        return;
      }

      db.prepare(
        "UPDATE store_cards SET is_used = 1, used_by_user_id = ?, used_at = datetime('now') WHERE id = ?"
      ).run(req.user!.id, card.id);

      creditUserWalletWithDebtSettlement(req.user!.id, Number(card.amount_usd));

      db.prepare(
        `INSERT INTO wallet_transactions (user_id, type, amount_usd, payment_method, reference_code, status, note)
         VALUES (?, 'deposit', ?, 'بطاقة متجر', ?, 'approved', ?)`
      ).run(req.user!.id, Number(card.amount_usd), card.card_code, 'شحن عبر بطاقة المتجر');

      db.exec('COMMIT');

      const updatedUser = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(req.user!.id) as unknown as AuthUser;
      res.json({
        amount_usd: Number(card.amount_usd),
        user: sanitizeUser(updatedUser),
      });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(500).json({ error: 'تعذر شحن البطاقة' });
    }
  });

  router.get('/notifications', requireAuth, (req: AuthedRequest, res: Response) => {
    const notifications = db
      .prepare(
        `SELECT * FROM notifications
         WHERE (user_id IS NULL OR user_id = ?)
           AND COALESCE(is_test, 0) = 0
         ORDER BY id DESC LIMIT 50`
      )
      .all(req.user!.id);
    res.json({ notifications });
  });

  router.patch('/notifications/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND (user_id = ? OR user_id IS NULL)').run(
      Number(req.params.id),
      req.user!.id
    );
    res.json({ ok: true });
  });

  router.get('/agents', (_req: Request, res: Response) => {
    const agents = db.prepare('SELECT * FROM agents WHERE is_active = 1 ORDER BY id ASC').all();
    res.json({ agents });
  });

  router.get('/referrals', requireAuth, (req: AuthedRequest, res: Response) => {
    const referrals = db
      .prepare(
        `SELECT r.*, u.username as referred_username, u.created_at as joined_at
         FROM referrals r
         JOIN users u ON u.id = r.referred_user_id
         WHERE r.referrer_user_id = ?
         ORDER BY r.id DESC`
      )
      .all(req.user!.id);
    const totalCommission = (
      db
        .prepare('SELECT COALESCE(SUM(commission_usd), 0) as total FROM referrals WHERE referrer_user_id = ?')
        .get(req.user!.id) as { total: number }
    ).total;
    res.json({
      referral_code: req.user!.referral_code || `EX${req.user!.id}REF`,
      total_commission_usd: Number(totalCommission || 0),
      referrals,
    });
  });

  // ==================== ADMIN: PAYMENT & DEPOSIT METHODS ====================
  const normalizeDepositCustomFields = (rawFields: unknown) => {
    if (!Array.isArray(rawFields)) return [];
    const allowedTypes = new Set(['text', 'number', 'image', 'textarea']);
    return rawFields
      .map((entry, idx) => {
        if (typeof entry === 'string') {
          const label = entry.trim().slice(0, 120);
          if (!label) return null;
          return {
            key: `field_${idx + 1}`,
            label,
            type: 'text',
            placeholder: label,
            required: true,
          };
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
  };

  const handleListMethods = (_req: Request, res: Response) => {
    const rawMethods = db.prepare('SELECT * FROM payment_methods ORDER BY sort_order ASC, id ASC').all() as Array<
      Record<string, unknown>
    >;
    const methods = rawMethods.map((m) => sanitizeDepositMethodForAdmin(m));
    res.json({ payment_methods: methods, deposit_methods: methods });
  };

  const formatDiagnosticHttpStatus = (status: number) =>
    [400, 401, 404, 410, 502].includes(status) ? status : 400;

  const handleFetchSamWallets = async (req: Request, res: Response) => {
    let token = String(req.body?.sam_api_token ?? req.body?.api_token ?? '').trim();
    const methodId = Number(req.body?.method_id || 0);
    if (!token) {
      const existing =
        methodId > 0
          ? (db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(methodId) as
              | Record<string, unknown>
              | undefined)
          : undefined;
      token = resolveSamCredentials({
        methodRow: existing,
        settings: getSettingsMap(),
        env: process.env as Record<string, string | undefined>,
      }).token;
    }
    if (!token) {
      res.status(401).json({
        error: '401 MISSING_API_KEY: المفتاح مفقود أو غير صالح',
        sam_status: 401,
        sam_code: 'MISSING_API_KEY',
        sam_message: 'المفتاح مفقود أو غير صالح',
      });
      return;
    }
    try {
      const wallets = await fetchSamWallets(token);
      res.json({ ok: true, wallets });
    } catch (err) {
      const diag = toSamDiagnosticError(err);
      res.status(formatDiagnosticHttpStatus(diag.status)).json({
        error: `${diag.status} ${diag.code}: ${diag.message}`,
        sam_status: diag.status,
        sam_code: diag.code,
        sam_message: diag.message,
        upstream_message: diag.upstream_message,
        endpoint: diag.endpoint,
      });
    }
  };

  const handleSamWalletBalance = async (req: Request, res: Response) => {
    const id = Number(req.params.id || 0);
    const existing =
      id > 0
        ? (db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as
            | Record<string, unknown>
            | undefined)
        : undefined;
    if (id > 0 && !existing) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }
    const resolved = resolveSamCredentials({
      methodRow: existing,
      settings: getSettingsMap(),
      env: process.env as Record<string, string | undefined>,
    });
    const token = String(req.body?.sam_api_token || '').trim() || resolved.token;
    const provider = req.body?.sam_provider
      ? resolveSamProvider({ sam_provider: req.body.sam_provider })
      : resolved.provider;
    const identifier = String(req.body?.sam_wallet_id || '').trim() || resolved.walletId;
    const preferredCurrency = String(
      req.body?.currency_code ?? existing?.currency_code ?? (provider === 'syriatel' ? 'SYP' : 'USD')
    )
      .trim()
      .toUpperCase();
    if (!token) {
      res.status(401).json({
        error: '401 MISSING_API_KEY: المفتاح مفقود أو غير صالح',
        sam_status: 401,
        sam_code: 'MISSING_API_KEY',
        sam_message: 'المفتاح مفقود أو غير صالح',
      });
      return;
    }
    if (!identifier) {
      res.status(400).json({
        error: '400 INVALID_IDENTIFIER: تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
        sam_status: 400,
        sam_code: 'INVALID_IDENTIFIER',
        sam_message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
      });
      return;
    }
    try {
      const bal = await fetchSamWalletBalance({ token, provider, identifier, preferredCurrency });
      res.json({ ok: true, ...bal });
    } catch (err) {
      const diag = toSamDiagnosticError(err);
      res.status(formatDiagnosticHttpStatus(diag.status)).json({
        error: `${diag.status} ${diag.code}: ${diag.message}`,
        sam_status: diag.status,
        sam_code: diag.code,
        sam_message: diag.message,
        upstream_message: diag.upstream_message,
        endpoint: diag.endpoint,
      });
    }
  };

  const handleSamWalletTest = async (req: Request, res: Response) => {
    const id = Number(req.params.id || 0);
    const existing =
      id > 0
        ? (db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as
            | Record<string, unknown>
            | undefined)
        : undefined;
    if (id > 0 && !existing) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }
    const resolved = resolveSamCredentials({
      methodRow: existing,
      settings: getSettingsMap(),
      env: process.env as Record<string, string | undefined>,
    });
    const token = String(req.body?.sam_api_token || '').trim() || resolved.token;
    const identifier = String(req.body?.sam_wallet_id || '').trim() || resolved.walletId;
    const provider = req.body?.sam_provider
      ? resolveSamProvider({ sam_provider: req.body.sam_provider, sam_wallet_id: identifier })
      : resolveSamProvider(existing ? { ...existing, sam_wallet_id: identifier } : { sam_wallet_id: identifier });
    const preferredCurrency = String(
      req.body?.currency_code ?? existing?.currency_code ?? (provider === 'syriatel' ? 'SYP' : 'USD')
    )
      .trim()
      .toUpperCase();

    if (!token) {
      res.status(401).json({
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
      });
      return;
    }
    if (!identifier) {
      res.status(400).json({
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
      });
      return;
    }

    const report = await testSamWalletConnection({
      token,
      provider,
      identifier,
      preferredCurrency,
      transactionRef: req.body?.transactionRef !== undefined ? String(req.body.transactionRef) : undefined,
      expectedAmount: req.body?.amount as number | string | undefined,
      feePercent: req.body?.fee_percent ?? existing?.fee_percent ?? 0,
    });
    res.status(200).json(report);
  };

  const handleSamWalletTransfer = async (req: Request, res: Response) => {
    const id = Number(req.params.id || 0);
    const existing = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }
    const resolved = resolveSamCredentials({
      methodRow: existing,
      settings: getSettingsMap(),
      env: process.env as Record<string, string | undefined>,
    });
    const token = String(req.body?.sam_api_token || '').trim() || resolved.token;
    const provider = resolved.provider;
    const identifier = resolved.walletId;
    const recipient = String(req.body?.recipient || req.body?.toGsmOrCode || req.body?.recipientAddress || '').trim();
    const amount = roundDecimal(parseDecimal(req.body?.amount ?? 0), 4);
    const pinCode = String(req.body?.pinCode || '').trim();
    const currencyId = req.body?.currencyId ?? req.body?.currency ?? existing.currency_code ?? 2;
    const note = String(req.body?.note || '').trim().slice(0, 200);

    if (!token || !identifier) {
      res.status(400).json({ error: 'إعدادات Sam API لهذه الوسيلة غير مكتملة' });
      return;
    }
    if (!recipient || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'يرجى إدخال المستلم والمبلغ بشكل صحيح' });
      return;
    }
    try {
      const result = await transferSamWallet({
        token,
        provider,
        identifier,
        recipient,
        amount,
        pinCode,
        currencyId,
        note,
      });
      res.json(result);
    } catch (err) {
      const diag = toSamDiagnosticError(err);
      res.status(formatDiagnosticHttpStatus(diag.status)).json({
        error: `${diag.status} ${diag.code}: ${diag.message}`,
        sam_status: diag.status,
        sam_code: diag.code,
        sam_message: diag.message,
        upstream_message: diag.upstream_message,
        endpoint: diag.endpoint,
      });
    }
  };

  router.post('/admin/deposit-methods/sam-wallets', requireAdmin, handleFetchSamWallets);
  router.post('/admin/payment-methods/sam-wallets', requireAdmin, handleFetchSamWallets);
  router.post('/admin/deposit-methods/:id/sam-balance', requireAdmin, handleSamWalletBalance);
  router.post('/admin/payment-methods/:id/sam-balance', requireAdmin, handleSamWalletBalance);
  router.post('/admin/deposit-methods/:id/sam-test', requireAdmin, handleSamWalletTest);
  router.post('/admin/payment-methods/:id/sam-test', requireAdmin, handleSamWalletTest);
  router.post('/admin/deposit-methods/:id/sam-transfer', requireAdmin, handleSamWalletTransfer);
  router.post('/admin/payment-methods/:id/sam-transfer', requireAdmin, handleSamWalletTransfer);

  const handleCreateMethod = (req: Request, res: Response) => {
    const nameAr = String(req.body?.name_ar || '').trim();
    const nameEn = String(req.body?.name_en || nameAr).trim();
    const imageUrl = String(req.body?.image_url || '').trim();
    const descriptionAr = String(req.body?.description_ar ?? req.body?.instructions ?? '').trim().slice(0, 1500);
    const descriptionEn = String(req.body?.description_en || descriptionAr).trim().slice(0, 1500);
    const minAmountUsd = Math.max(0.01, roundDecimal(parseDecimal(req.body?.min_amount_usd ?? 1), 4));
    const rawMax = req.body?.max_amount_usd !== undefined ? parseDecimal(req.body.max_amount_usd) : 50000;
    const maxAmountUsd = Math.max(minAmountUsd, Number.isFinite(rawMax) && rawMax > 0 ? roundDecimal(rawMax, 4) : 50000);
    const groupAddresses = req.body?.group_addresses ? 1 : 0;
    const groupTitle = String(req.body?.group_title || '').trim();
    let addresses = Array.isArray(req.body?.addresses) ? req.body.addresses : [];
    const discountEnabled = req.body?.discount_enabled ? 1 : 0;
    const discountPercent = Math.max(0, Math.min(50, roundDecimal(parseDecimal(req.body?.discount_percent ?? 0), 4)));
    const rawFee = parseDecimal(req.body?.fee_percent ?? 0);
    const feePercent = Number.isFinite(rawFee) ? Math.max(0, Math.min(50, roundDecimal(rawFee, 4))) : 0;
    const requiredFields = normalizeDepositCustomFields(req.body?.required_fields);
    const allowedCurrencies = Array.isArray(req.body?.allowed_currencies) ? req.body.allowed_currencies : [];
    const allowedVipIds = Array.isArray(req.body?.allowed_vip_ids) ? req.body.allowed_vip_ids.map(Number) : [];
    const requiresProof = req.body?.requires_proof ? 1 : 0;
    const depositType = String(req.body?.deposit_type || 'manual').trim().toLowerCase() === 'automatic' ? 'automatic' : 'manual';
    const currencyCode = String(req.body?.currency_code || 'USD').trim().toUpperCase().slice(0, 20) || 'USD';
    const samApiToken = String(req.body?.sam_api_token || '').trim().slice(0, 500);
    let samWalletId = String(req.body?.sam_wallet_id || '').trim().slice(0, 200);
    const rawSamProv = String(req.body?.sam_provider || '').trim().toLowerCase();
    let samProvider = rawSamProv === 'shamcash' || rawSamProv === 'syriatel' ? rawSamProv : '';
    if (depositType === 'automatic' && !samProvider) {
      samProvider = resolveSamProvider({
        name_ar: nameAr,
        name_en: nameEn,
        currency_code: currencyCode,
        sam_wallet_id: samWalletId,
      });
    }
    if (!samWalletId && addresses.length > 0 && addresses[0]?.value) {
      samWalletId = String(addresses[0].value).trim().slice(0, 200);
    }
    if (depositType === 'automatic' && samWalletId && addresses.length === 0) {
      addresses = [
        {
          label: samProvider === 'syriatel' ? 'رقم / كود سيرياتيل كاش' : 'عنوان محفظة شام كاش',
          value: samWalletId,
        },
      ];
    }
    const rawVerifyMode = String(req.body?.sam_verify_mode || 'both').trim().toLowerCase();
    const samVerifyMode = ['invoice', 'transaction', 'both'].includes(rawVerifyMode) ? rawVerifyMode : 'both';
    const sortOrder = Math.floor(Number(req.body?.sort_order ?? 0) || 0);
    const isActive = req.body?.is_active !== false && req.body?.is_active !== 0 ? 1 : 0;

    if (!nameAr) {
      res.status(400).json({ error: 'اسم وسيلة الإيداع مطلوب' });
      return;
    }
    if (imageUrl && !isSafeImageOrDataUrl(imageUrl)) {
      res.status(400).json({ error: 'رابط صورة وسيلة الإيداع غير صالح' });
      return;
    }

    const r = db
      .prepare(
        `INSERT INTO payment_methods (
           name_ar, name_en, image_url, description_ar, description_en,
           min_amount_usd, max_amount_usd, group_addresses, group_title, addresses_json,
           discount_enabled, discount_percent, fee_percent, required_fields_json, allowed_currencies_json,
           allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
           sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode, sort_order, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
      );

    const createdId = Number(r.lastInsertRowid);
    syncPaymentMethodToDepositMethod(createdId);
    const rawCreated = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(createdId) as Record<string, unknown>;
    const created = sanitizeDepositMethodForAdmin(rawCreated);
    res.status(201).json({ payment_method: created, deposit_method: created });
  };

  const handleUpdateMethod = (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }

    const nameAr = String(req.body?.name_ar ?? existing.name_ar).trim();
    const nameEn = String(req.body?.name_en ?? existing.name_en).trim();
    const imageUrl = req.body?.image_url !== undefined ? String(req.body.image_url).trim() : String(existing.image_url || '');
    if (imageUrl && !isSafeImageOrDataUrl(imageUrl)) {
      res.status(400).json({ error: 'رابط صورة وسيلة الإيداع غير صالح' });
      return;
    }
    const descriptionAr =
      req.body?.description_ar !== undefined
        ? String(req.body.description_ar).trim().slice(0, 1500)
        : req.body?.instructions !== undefined
          ? String(req.body.instructions).trim().slice(0, 1500)
          : String(existing.description_ar || '');
    const descriptionEn =
      req.body?.description_en !== undefined
        ? String(req.body.description_en).trim().slice(0, 1500)
        : String(existing.description_en || descriptionAr);
    const minAmountUsd = Math.max(0.01, roundDecimal(parseDecimal(req.body?.min_amount_usd ?? existing.min_amount_usd ?? 1), 4));
    const maxAmountUsd =
      req.body?.max_amount_usd !== undefined
        ? Math.max(minAmountUsd, roundDecimal(parseDecimal(req.body.max_amount_usd), 4) || 50000)
        : Math.max(minAmountUsd, roundDecimal(parseDecimal(existing.max_amount_usd ?? 50000), 4));
    const groupAddresses = req.body?.group_addresses !== undefined ? (req.body.group_addresses ? 1 : 0) : Number(existing.group_addresses);
    const groupTitle = String(req.body?.group_title ?? existing.group_title).trim();
    let addressesArr: Array<{ label?: string; value?: string }> = [];
    if (Array.isArray(req.body?.addresses)) {
      addressesArr = req.body.addresses;
    } else {
      try {
        const parsed = JSON.parse(String(existing.addresses_json || '[]'));
        if (Array.isArray(parsed)) addressesArr = parsed;
      } catch {
        addressesArr = [];
      }
    }
    const discountEnabled = req.body?.discount_enabled !== undefined ? (req.body.discount_enabled ? 1 : 0) : Number(existing.discount_enabled);
    const discountPercent =
      req.body?.discount_percent !== undefined
        ? Math.max(0, Math.min(50, roundDecimal(parseDecimal(req.body.discount_percent), 4)))
        : roundDecimal(parseDecimal(existing.discount_percent ?? 0), 4);
    const feePercent =
      req.body?.fee_percent !== undefined
        ? Math.max(0, Math.min(50, roundDecimal(parseDecimal(req.body.fee_percent), 4)))
        : Math.max(0, Math.min(50, roundDecimal(parseDecimal(existing.fee_percent ?? 0), 4)));
    const requiredFieldsJson = Array.isArray(req.body?.required_fields)
      ? JSON.stringify(normalizeDepositCustomFields(req.body.required_fields))
      : String(existing.required_fields_json);
    const allowedCurrenciesJson = Array.isArray(req.body?.allowed_currencies) ? JSON.stringify(req.body.allowed_currencies) : String(existing.allowed_currencies_json);
    const allowedVipIdsJson = Array.isArray(req.body?.allowed_vip_ids) ? JSON.stringify(req.body.allowed_vip_ids.map(Number)) : String(existing.allowed_vip_ids_json);
    const requiresProof = req.body?.requires_proof !== undefined ? (req.body.requires_proof ? 1 : 0) : Number(existing.requires_proof);
    const depositType =
      req.body?.deposit_type !== undefined
        ? (String(req.body.deposit_type).trim().toLowerCase() === 'automatic' ? 'automatic' : 'manual')
        : String(existing.deposit_type || 'manual');
    const currencyCode =
      req.body?.currency_code !== undefined
        ? (String(req.body.currency_code).trim().toUpperCase().slice(0, 20) || 'USD')
        : String(existing.currency_code || 'USD');
    const incomingSamToken = typeof req.body?.sam_api_token === 'string' ? req.body.sam_api_token.trim() : '';
    const samApiToken = incomingSamToken ? incomingSamToken.slice(0, 500) : String(existing.sam_api_token || '');
    let samWalletId =
      req.body?.sam_wallet_id !== undefined
        ? String(req.body.sam_wallet_id).trim().slice(0, 200)
        : String(existing.sam_wallet_id || '');
    let samProvider =
      req.body?.sam_provider !== undefined
        ? (['shamcash', 'syriatel'].includes(String(req.body.sam_provider).trim().toLowerCase())
            ? String(req.body.sam_provider).trim().toLowerCase()
            : '')
        : String(existing.sam_provider || '');
    if (depositType === 'automatic' && !samProvider) {
      samProvider = resolveSamProvider({
        name_ar: nameAr,
        name_en: nameEn,
        currency_code: currencyCode,
        sam_wallet_id: samWalletId,
      });
    }
    if (!samWalletId && addressesArr.length > 0 && addressesArr[0]?.value) {
      samWalletId = String(addressesArr[0].value).trim().slice(0, 200);
    }
    if (depositType === 'automatic' && samWalletId && addressesArr.length === 0) {
      addressesArr = [
        {
          label: samProvider === 'syriatel' ? 'رقم / كود سيرياتيل كاش' : 'عنوان محفظة شام كاش',
          value: samWalletId,
        },
      ];
    }
    const addressesJson = JSON.stringify(addressesArr);
    const samVerifyMode =
      req.body?.sam_verify_mode !== undefined
        ? (['invoice', 'transaction', 'both'].includes(String(req.body.sam_verify_mode).trim().toLowerCase())
            ? String(req.body.sam_verify_mode).trim().toLowerCase()
            : 'both')
        : String(existing.sam_verify_mode || 'both');
    const sortOrder = req.body?.sort_order !== undefined ? Math.floor(Number(req.body.sort_order) || 0) : Number(existing.sort_order || 0);
    const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : Number(existing.is_active);

    db.prepare(
      `UPDATE payment_methods
       SET name_ar = ?, name_en = ?, image_url = ?, description_ar = ?, description_en = ?,
           min_amount_usd = ?, max_amount_usd = ?, group_addresses = ?, group_title = ?,
           addresses_json = ?, discount_enabled = ?, discount_percent = ?, fee_percent = ?, required_fields_json = ?,
           allowed_currencies_json = ?, allowed_vip_ids_json = ?, requires_proof = ?,
           deposit_type = ?, currency_code = ?, sam_api_token = ?, sam_wallet_id = ?, sam_provider = ?, sam_verify_mode = ?,
           sort_order = ?, is_active = ?
       WHERE id = ?`
    ).run(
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
    );

    syncPaymentMethodToDepositMethod(id);
    const rawUpdated = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as Record<string, unknown>;
    const updated = sanitizeDepositMethodForAdmin(rawUpdated);
    res.json({ payment_method: updated, deposit_method: updated });
  };

  const handleToggleMethod = (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as
      | { id: number; is_active: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'وسيلة الإيداع غير موجودة' });
      return;
    }
    const nextActive =
      req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active ? 0 : 1;
    db.prepare('UPDATE payment_methods SET is_active = ? WHERE id = ?').run(nextActive, id);
    syncPaymentMethodToDepositMethod(id);
    const rawUpdated = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as Record<string, unknown>;
    const updated = sanitizeDepositMethodForAdmin(rawUpdated);
    res.json({ payment_method: updated, deposit_method: updated });
  };

  const handleDeleteMethod = (req: Request, res: Response) => {
    const id = Number(req.params.id);
    db.prepare('DELETE FROM payment_methods WHERE id = ?').run(id);
    db.prepare('DELETE FROM deposit_methods WHERE id = ?').run(id);
    res.json({ ok: true });
  };

  router.get('/admin/payment-methods', requireAdmin, handleListMethods);
  router.post('/admin/payment-methods', requireAdmin, handleCreateMethod);
  router.patch('/admin/payment-methods/:id', requireAdmin, handleUpdateMethod);
  router.patch('/admin/payment-methods/:id/toggle', requireAdmin, handleToggleMethod);
  router.delete('/admin/payment-methods/:id', requireAdmin, handleDeleteMethod);

  router.get('/admin/deposit-methods', requireAdmin, handleListMethods);
  router.post('/admin/deposit-methods', requireAdmin, handleCreateMethod);
  router.patch('/admin/deposit-methods/:id', requireAdmin, handleUpdateMethod);
  router.patch('/admin/deposit-methods/:id/toggle', requireAdmin, handleToggleMethod);
  router.delete('/admin/deposit-methods/:id', requireAdmin, handleDeleteMethod);

  // ==================== ADMIN: STORE CARDS («بطاقات المتجر») ====================
  router.get('/admin/store-cards', requireAdmin, (_req: Request, res: Response) => {
    const cards = db
      .prepare(
        `SELECT sc.*, u.username as used_by_username
         FROM store_cards sc
         LEFT JOIN users u ON u.id = sc.used_by_user_id
         ORDER BY sc.id DESC LIMIT 200`
      )
      .all();
    res.json({ store_cards: cards });
  });

  router.post('/admin/store-cards', requireAdmin, (req: Request, res: Response) => {
    const amountUsd = Number(req.body?.amount_usd || 0);
    const count = Math.max(1, Math.min(50, Math.floor(Number(req.body?.count || 1))));
    const customCode = String(req.body?.card_code || '').trim().toUpperCase();
    const note = String(req.body?.note || '').trim().slice(0, 200);

    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      res.status(400).json({ error: 'قيمة البطاقة يجب أن تكون أكبر من 0' });
      return;
    }

    const ins = db.prepare(
      'INSERT INTO store_cards (card_code, amount_usd, note, is_used, is_active) VALUES (?, ?, ?, 0, 1)'
    );
    const createdCodes: string[] = [];
    try {
      db.exec('BEGIN IMMEDIATE');
      for (let i = 0; i < count; i++) {
        const code =
          count === 1 && customCode
            ? customCode
            : `EX-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        ins.run(code, Number(amountUsd.toFixed(2)), note);
        createdCodes.push(code);
      }
      db.exec('COMMIT');
      res.status(201).json({ codes: createdCodes, count: createdCodes.length });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(409).json({ error: 'تعذر إنشاء البطاقة (قد يكون الكود مسجلاً مسبقاً)' });
    }
  });

  router.delete('/admin/store-cards/:id', requireAdmin, (req: Request, res: Response) => {
    db.prepare('DELETE FROM store_cards WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // ==================== ADMIN: VIP TIERS & PRODUCT VIP RATES ====================
  router.get('/admin/vip-tiers', requireAdmin, (_req: Request, res: Response) => {
    const tiers = db.prepare('SELECT * FROM vip_tiers ORDER BY required_spend_usd ASC, id ASC').all();
    res.json({ vip_tiers: tiers });
  });

  router.post('/admin/vip-tiers', requireAdmin, (req: Request, res: Response) => {
    const nameAr = String(req.body?.name_ar || '').trim();
    const nameEn = String(req.body?.name_en || nameAr).trim();
    const requiredSpend = Math.max(0, Number(req.body?.required_spend_usd || 0));
    const profitPercent = Number(req.body?.profit_percent || 0);
    const badgeUrl = String(req.body?.badge_url || '').trim();
    const isHidden = req.body?.is_hidden ? 1 : 0;

    if (!nameAr) {
      res.status(400).json({ error: 'اسم العضوية مطلوب' });
      return;
    }
    if (badgeUrl && !isSafeUrl(badgeUrl, false)) {
      res.status(400).json({ error: 'رابط صورة الشارة غير صالح' });
      return;
    }

    const r = db
      .prepare(
        `INSERT INTO vip_tiers (name_ar, name_en, required_spend_usd, profit_percent, badge_url, is_hidden, is_default)
         VALUES (?, ?, ?, ?, ?, ?, 0)`
      )
      .run(nameAr, nameEn, requiredSpend, profitPercent, badgeUrl, isHidden);

    const created = db.prepare('SELECT * FROM vip_tiers WHERE id = ?').get(Number(r.lastInsertRowid));
    res.status(201).json({ vip_tier: created });
  });

  router.patch('/admin/vip-tiers/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM vip_tiers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'العضوية غير موجودة' });
      return;
    }

    const nameAr = String(req.body?.name_ar ?? existing.name_ar).trim();
    const nameEn = String(req.body?.name_en ?? existing.name_en).trim();
    const requiredSpend = Math.max(0, Number(req.body?.required_spend_usd ?? existing.required_spend_usd));
    const profitPercent = Number(req.body?.profit_percent ?? existing.profit_percent);
    const badgeUrl = String(req.body?.badge_url ?? existing.badge_url).trim();
    const isHidden = req.body?.is_hidden !== undefined ? (req.body.is_hidden ? 1 : 0) : Number(existing.is_hidden);

    if (badgeUrl && !isSafeUrl(badgeUrl, false)) {
      res.status(400).json({ error: 'رابط صورة الشارة غير صالح' });
      return;
    }

    if (req.body?.is_default === true) {
      db.prepare('UPDATE vip_tiers SET is_default = 0').run();
      db.prepare('UPDATE vip_tiers SET is_default = 1 WHERE id = ?').run(id);
    }

    db.prepare(
      `UPDATE vip_tiers
       SET name_ar = ?, name_en = ?, required_spend_usd = ?, profit_percent = ?, badge_url = ?, is_hidden = ?
       WHERE id = ?`
    ).run(nameAr, nameEn, requiredSpend, profitPercent, badgeUrl, isHidden, id);

    invalidateClientApiProductsCache();
    const updated = db.prepare('SELECT * FROM vip_tiers WHERE id = ?').get(id);
    res.json({ vip_tier: updated });
  });

  router.delete('/admin/vip-tiers/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const tier = db.prepare('SELECT is_default FROM vip_tiers WHERE id = ?').get(id) as { is_default: number } | undefined;
    if (tier?.is_default) {
      res.status(400).json({ error: 'لا يمكن حذف العضوية الأساسية للمستخدمين الجدد' });
      return;
    }
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('UPDATE users SET vip_tier_id = NULL WHERE vip_tier_id = ?').run(id);
      db.prepare('DELETE FROM product_vip_rates WHERE vip_tier_id = ?').run(id);
      db.prepare('DELETE FROM vip_tiers WHERE id = ?').run(id);
      db.exec('COMMIT');
      invalidateClientApiProductsCache();
      res.json({ ok: true });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(500).json({ error: 'تعذر حذف العضوية' });
    }
  });

  router.get('/admin/vip-products', requireAdmin, (_req: Request, res: Response) => {
    const rates = db
      .prepare(
        `SELECT pvr.*, p.name_ar as product_name_ar, p.category_id, p.cost_usd, p.price_usd, vt.name_ar as vip_name_ar
         FROM product_vip_rates pvr
         JOIN products p ON p.id = pvr.product_id
         JOIN vip_tiers vt ON vt.id = pvr.vip_tier_id
         ORDER BY pvr.id DESC`
      )
      .all();
    res.json({ vip_rates: rates });
  });

  router.post('/admin/vip-products', requireAdmin, (req: Request, res: Response) => {
    const productId = Number(req.body?.product_id || 0);
    const vipTierId = Number(req.body?.vip_tier_id || 0);
    const profitPercent = Number(req.body?.profit_percent ?? 0);

    if (!productId || !vipTierId || !Number.isFinite(profitPercent)) {
      res.status(400).json({ error: 'بيانات المنتج أو العضوية غير صالحة' });
      return;
    }

    const prodExists = db.prepare('SELECT id FROM products WHERE id = ? AND is_active = 1').get(productId);
    const tierExists = db.prepare('SELECT id FROM vip_tiers WHERE id = ?').get(vipTierId);
    if (!prodExists || !tierExists) {
      res.status(404).json({ error: 'المنتج أو فئة VIP المحددة غير موجودة' });
      return;
    }

    db.prepare(
      `INSERT INTO product_vip_rates (product_id, vip_tier_id, profit_percent)
       VALUES (?, ?, ?)
       ON CONFLICT(product_id, vip_tier_id) DO UPDATE SET profit_percent = excluded.profit_percent`
    ).run(productId, vipTierId, profitPercent);

    invalidateClientApiProductsCache();
    res.json({ ok: true });
  });

  router.post('/admin/vip-products/category', requireAdmin, (req: Request, res: Response) => {
    const categoryId = Number(req.body?.category_id || 0);
    const vipTierId = Number(req.body?.vip_tier_id || 0);
    const profitPercent = Number(req.body?.profit_percent ?? 0);

    if (!categoryId || !vipTierId || !Number.isFinite(profitPercent)) {
      res.status(400).json({ error: 'بيانات القسم أو العضوية غير صالحة' });
      return;
    }

    const tierExists = db.prepare('SELECT id FROM vip_tiers WHERE id = ?').get(vipTierId);
    if (!tierExists) {
      res.status(404).json({ error: 'فئة VIP المحددة غير موجودة' });
      return;
    }

    const descIds = getDescendantCategoryIds(categoryId);
    const placeholders = descIds.map(() => '?').join(', ');
    const prods =
      descIds.length > 0
        ? (db
            .prepare(`SELECT id FROM products WHERE is_active = 1 AND category_id IN (${placeholders})`)
            .all(...descIds) as Array<{ id: number }>)
        : [];

    const upsert = db.prepare(
      `INSERT INTO product_vip_rates (product_id, vip_tier_id, profit_percent)
       VALUES (?, ?, ?)
       ON CONFLICT(product_id, vip_tier_id) DO UPDATE SET profit_percent = excluded.profit_percent`
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const p of prods) {
        upsert.run(p.id, vipTierId, profitPercent);
      }
      db.exec('COMMIT');
      invalidateClientApiProductsCache();
      res.json({ ok: true, updated_count: prods.length });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(500).json({ error: 'تعذر تطبيق نسبة الربح على القسم' });
    }
  });

  // ==================== ADMIN: CURRENCIES ====================
  router.get('/admin/currencies', requireAdmin, (_req: Request, res: Response) => {
    const currencies = db.prepare('SELECT * FROM currencies ORDER BY sort_order ASC, id ASC').all();
    res.json({ currencies });
  });

  router.post('/admin/currencies', requireAdmin, (req: Request, res: Response) => {
    const code = String(req.body?.code || '').trim().slice(0, 20);
    const nameAr = String(req.body?.name_ar || code).trim();
    const nameEn = String(req.body?.name_en || nameAr).trim();
    const ratePerUsd = Number(req.body?.rate_per_usd || 0);
    const symbol = String(req.body?.symbol || code).trim().slice(0, 12);
    const decimals = Math.max(0, Math.min(4, Math.floor(Number(req.body?.decimals ?? 2))));
    const isHidden = req.body?.is_hidden ? 1 : 0;

    if (!code || !Number.isFinite(ratePerUsd) || ratePerUsd <= 0) {
      res.status(400).json({ error: 'يرجى إدخال رمز عملة وسعر صرف صحيح مقابل USD' });
      return;
    }

    db.prepare(
      `INSERT INTO currencies (code, name_ar, name_en, rate_per_usd, symbol, decimals, is_hidden, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, 50)
       ON CONFLICT(code) DO UPDATE SET
         name_ar = excluded.name_ar,
         name_en = excluded.name_en,
         rate_per_usd = excluded.rate_per_usd,
         symbol = excluded.symbol,
         decimals = excluded.decimals,
         is_hidden = excluded.is_hidden`
    ).run(code, nameAr, nameEn, ratePerUsd, symbol, decimals, isHidden);

    syncExchangeRatesSetting();
    invalidateClientApiProductsCache();
    const currency = db.prepare('SELECT * FROM currencies WHERE code = ?').get(code);
    res.status(201).json({ currency });
  });

  router.patch('/admin/currencies/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM currencies WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'العملة غير موجودة' });
      return;
    }

    const ratePerUsd =
      req.body?.rate_per_usd !== undefined && Number(req.body.rate_per_usd) > 0
        ? Number(req.body.rate_per_usd)
        : Number(existing.rate_per_usd);
    const isHidden = req.body?.is_hidden !== undefined ? (req.body.is_hidden ? 1 : 0) : Number(existing.is_hidden);
    const symbol = req.body?.symbol !== undefined ? String(req.body.symbol).trim() : String(existing.symbol);
    const nameAr = req.body?.name_ar !== undefined ? String(req.body.name_ar).trim() : String(existing.name_ar);
    const nameEn = req.body?.name_en !== undefined ? String(req.body.name_en).trim() : String(existing.name_en || nameAr);
    const decimals =
      req.body?.decimals !== undefined && Number.isFinite(Number(req.body.decimals))
        ? Math.max(0, Math.min(4, Math.floor(Number(req.body.decimals))))
        : Number(existing.decimals ?? 2);

    db.prepare('UPDATE currencies SET name_ar = ?, name_en = ?, rate_per_usd = ?, symbol = ?, decimals = ?, is_hidden = ? WHERE id = ?').run(
      nameAr,
      nameEn,
      ratePerUsd,
      symbol,
      decimals,
      isHidden,
      id
    );
    syncExchangeRatesSetting();
    invalidateClientApiProductsCache();
    const updated = db.prepare('SELECT * FROM currencies WHERE id = ?').get(id);
    res.json({ currency: updated });
  });

  router.delete('/admin/currencies/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT code FROM currencies WHERE id = ?').get(id) as { code: string } | undefined;
    if (existing?.code === 'USD') {
      res.status(400).json({ error: 'لا يمكن حذف العملة الأساسية USD' });
      return;
    }
    db.prepare('DELETE FROM currencies WHERE id = ?').run(id);
    syncExchangeRatesSetting();
    invalidateClientApiProductsCache();
    res.json({ ok: true });
  });

  // ==================== ADMIN: PROFIT LEDGER («سجل الأرباح») ====================
  router.get('/admin/profits', requireAdmin, (req: Request, res: Response) => {
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    const q = String(req.query.q || '').trim().toLowerCase();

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

    const whereSql = conditions.join(' AND ');
    const rows = db
      .prepare(
        `SELECT o.id, o.order_code, o.product_name_ar, o.product_name_en, o.quantity,
                o.total_price_usd,
                CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END as total_cost_usd,
                o.status, o.created_at, u.username
         FROM orders o
         LEFT JOIN products p ON p.id = o.product_id
         LEFT JOIN users u ON u.id = o.user_id
         WHERE ${whereSql}
         ORDER BY o.id DESC LIMIT 300`
      )
      .all(...params) as Array<{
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
    }>;

    let totalSales = 0;
    let totalCost = 0;
    const enriched = rows.map((r) => {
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

    const profitRange = (clause: string) => {
      const r = db
        .prepare(
          `SELECT COALESCE(SUM(o.total_price_usd - CASE WHEN o.cost_price_usd > 0 THEN o.cost_price_usd * o.quantity ELSE COALESCE(p.cost_usd, o.unit_price_usd * 0.85) * o.quantity END), 0) as profit
           FROM orders o LEFT JOIN products p ON p.id = o.product_id
           WHERE o.status != 'rejected' AND ${clause}`
        )
        .get() as { profit: number };
      return Number((r.profit || 0).toFixed(2));
    };

    res.json({
      summary: {
        total_orders: enriched.length,
        total_sales_usd: Number(totalSales.toFixed(2)),
        total_cost_usd: Number(totalCost.toFixed(2)),
        total_net_profit_usd: Number((totalSales - totalCost).toFixed(2)),
        today_profit_usd: profitRange("date(o.created_at) = date('now')"),
        month_profit_usd: profitRange("strftime('%Y-%m', o.created_at) = strftime('%Y-%m', 'now')"),
        year_profit_usd: profitRange("strftime('%Y', o.created_at) = strftime('%Y', 'now')"),
      },
      rows: enriched,
    });
  });

  // ==================== ADMIN: EXTENDED USERS, DEBIT, TOP SPENDERS ====================
  router.get('/admin/users/extended', requireAdmin, (req: Request, res: Response) => {
    const sort = String(req.query.sort || 'newest');
    const q = String(req.query.q || '').trim().toLowerCase();

    let orderSql = 'u.id DESC';
    if (sort === 'balance') orderSql = 'u.balance_usd DESC';
    else if (sort === 'spent') orderSql = 'total_spent_usd DESC';
    else if (sort === 'name') orderSql = 'u.full_name ASC';

    const params: string[] = [];
    let whereSql = '1=1';
    if (q) {
      whereSql = '(CAST(u.id AS TEXT) = ? OR lower(u.username) LIKE ? OR lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR lower(u.phone) LIKE ? OR lower(u.country) LIKE ?)';
      params.push(q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const users = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.phone, u.country, u.dial_code, u.full_name, u.role, u.balance_usd, u.debit_balance_usd,
                u.debit_enabled, u.debit_limit_usd, u.vip_tier_id, COALESCE(u.discount_percent, 0) as discount_percent,
                u.referral_code, u.preferred_currency,
                u.api_enabled, u.api_token, u.is_active, u.created_at,
                vt.name_ar as vip_name_ar,
                COALESCE((SELECT SUM(o.total_price_usd) FROM orders o WHERE o.user_id = u.id AND o.status != 'rejected'), 0) as total_spent_usd,
                COALESCE((SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id), 0) as orders_count
         FROM users u
         LEFT JOIN vip_tiers vt ON vt.id = u.vip_tier_id
         WHERE ${whereSql}
         ORDER BY ${orderSql} LIMIT 250`
      )
      .all(...params);

    res.json({ users });
  });

  router.patch('/admin/users/:id/extended', requireAdmin, (req: Request, res: Response) => {
    const userId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as AuthUser | undefined;
    if (!existing) {
      res.status(404).json({ error: 'المستخدم غير موجود' });
      return;
    }

    const fullName = req.body?.full_name !== undefined ? String(req.body.full_name).trim() : existing.full_name;
    const email = req.body?.email !== undefined ? String(req.body.email).trim().toLowerCase() : existing.email;
    const country = req.body?.country !== undefined ? String(req.body.country).trim().slice(0, 80) : (existing.country || '');
    const phone = req.body?.phone !== undefined ? String(req.body.phone).trim().replace(/[\s()-]/g, '') : (existing.phone || '');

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

    const debitEnabled = req.body?.debit_enabled !== undefined ? (req.body.debit_enabled ? 1 : 0) : existing.debit_enabled;
    const debitLimitUsd = req.body?.debit_limit_usd !== undefined ? Math.max(0, Number(req.body.debit_limit_usd)) : existing.debit_limit_usd;
    const resetDebit = Boolean(req.body?.reset_debit);
    const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;
    const apiEnabled = req.body?.api_enabled !== undefined ? (req.body.api_enabled ? 1 : 0) : existing.api_enabled;
    let apiToken = existing.api_token;
    if (req.body?.regenerate_token || (apiEnabled && !apiToken)) {
      apiToken = generateApiToken();
    }
    const adjustBalance = req.body?.adjust_balance_usd !== undefined ? Number(req.body.adjust_balance_usd) : 0;

    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `UPDATE users
         SET full_name = ?, email = ?, country = ?, phone = ?, vip_tier_id = ?, discount_percent = ?, debit_enabled = ?, debit_limit_usd = ?,
             debit_balance_usd = CASE WHEN ? = 1 THEN 0 ELSE debit_balance_usd END,
             is_active = ?, api_enabled = ?, api_token = ?
         WHERE id = ?`
      ).run(
        fullName,
        email,
        country,
        phone,
        vipTierId,
        discountPercent,
        debitEnabled,
        debitLimitUsd,
        resetDebit ? 1 : 0,
        isActive,
        apiEnabled,
        apiToken,
        userId
      );

      if (Number.isFinite(adjustBalance) && adjustBalance !== 0) {
        if (adjustBalance > 0) {
          creditUserWalletWithDebtSettlement(userId, adjustBalance);
        } else {
          db.prepare('UPDATE users SET balance_usd = MAX(0, ROUND(balance_usd + ?, 4)) WHERE id = ?').run(
            adjustBalance,
            userId
          );
        }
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
      res.status(500).json({ error: 'تعذر تحديث بيانات المستخدم' });
    }
  });

  router.get('/admin/debit-users', requireAdmin, (_req: Request, res: Response) => {
    const users = db
      .prepare(
        `SELECT id, username, full_name, email, balance_usd, debit_enabled, debit_limit_usd, debit_balance_usd
         FROM users
         WHERE debit_enabled = 1 OR debit_limit_usd > 0 OR debit_balance_usd > 0
         ORDER BY debit_balance_usd DESC, id DESC`
      )
      .all();
    res.json({ debit_users: users });
  });

  router.get('/admin/top-spenders', requireAdmin, (req: Request, res: Response) => {
    const sortBy = String(req.query.sort || 'spent');
    const period = String(req.query.period || 'all');
    const vipId = Number(req.query.vip_tier_id || 0);
    const q = String(req.query.q || '').trim().toLowerCase();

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

    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.balance_usd, u.vip_tier_id, vt.name_ar as vip_name_ar,
                COALESCE((SELECT SUM(o.total_price_usd) FROM orders o WHERE o.user_id = u.id AND o.status != 'rejected' ${dateCond}), 0) as total_spent_usd,
                COALESCE((SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.status != 'rejected' ${dateCond}), 0) as orders_count
         FROM users u
         LEFT JOIN vip_tiers vt ON vt.id = u.vip_tier_id
         WHERE ${whereParts.join(' AND ')}
         ORDER BY ${orderClause} LIMIT 100`
      )
      .all(...params);

    res.json({ spenders: rows });
  });

  // ==================== ADMIN: AGENTS («إدارة الوكلاء») ====================
  router.get('/admin/agents', requireAdmin, (_req: Request, res: Response) => {
    const agents = db.prepare('SELECT * FROM agents ORDER BY id DESC').all();
    res.json({ agents });
  });

  router.post('/admin/agents', requireAdmin, (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const address = String(req.body?.address || '').trim();
    const callSign = String(req.body?.call_sign || '').trim();
    const phone = String(req.body?.phone || '').trim();

    if (!name) {
      res.status(400).json({ error: 'اسم الوكيل مطلوب' });
      return;
    }

    const r = db
      .prepare('INSERT INTO agents (name, address, call_sign, phone, is_active) VALUES (?, ?, ?, ?, 1)')
      .run(name, address, callSign, phone);
    const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(Number(r.lastInsertRowid));
    res.status(201).json({ agent });
  });

  router.delete('/admin/agents/:id', requireAdmin, (req: Request, res: Response) => {
    db.prepare('DELETE FROM agents WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // ==================== ADMIN: REFERRALS & NOTIFICATIONS ====================
  router.get('/admin/referrals', requireAdmin, (_req: Request, res: Response) => {
    const referrals = db
      .prepare(
        `SELECT r.*, u1.username as referrer_username, u2.username as referred_username
         FROM referrals r
         JOIN users u1 ON u1.id = r.referrer_user_id
         JOIN users u2 ON u2.id = r.referred_user_id
         ORDER BY r.id DESC LIMIT 200`
      )
      .all();
    const commSetting = db.prepare("SELECT value FROM settings WHERE key = 'referral_commission_percent'").get() as
      | { value: string }
      | undefined;
    res.json({
      commission_percent: Number(commSetting?.value || 2),
      referrals,
    });
  });

  router.patch('/admin/referrals/settings', requireAdmin, (req: Request, res: Response) => {
    const pct = Math.max(0, Math.min(25, Number(req.body?.commission_percent ?? 2)));
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('referral_commission_percent', String(pct));
    res.json({ commission_percent: pct });
  });

  router.get('/admin/notifications', requireAdmin, (_req: Request, res: Response) => {
    const notifications = db
      .prepare(
        `SELECT n.*, u.username as target_username
         FROM notifications n
         LEFT JOIN users u ON u.id = n.user_id
         WHERE COALESCE(n.is_test, 0) = 0
         ORDER BY n.id DESC LIMIT 100`
      )
      .all();
    res.json({ notifications });
  });

  router.post('/admin/notifications', requireAdmin, (req: Request, res: Response) => {
    const userId = req.body?.user_id ? Number(req.body.user_id) : null;
    const title = String(req.body?.title || '').trim().slice(0, 150);
    const message = String(req.body?.message || '').trim().slice(0, 800);

    if (!title || !message) {
      res.status(400).json({ error: 'يرجى إدخال عنوان ونص الإشعار' });
      return;
    }

    const r = db
      .prepare('INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)')
      .run(userId, title, message);
    const created = db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(r.lastInsertRowid));
    res.status(201).json({ notification: created });
  });

  // ==================== ADMIN: API CLIENTS («العملاء المرتبطين بـ API موقعك») ====================
  router.get('/admin/api-clients', requireAdmin, (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const params: string[] = [];
    let whereSql = 'u.api_enabled = 1';
    if (q) {
      whereSql += ' AND (lower(u.username) LIKE ? OR lower(u.full_name) LIKE ? OR lower(u.email) LIKE ?)';
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }

    const clients = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.balance_usd, u.api_enabled, u.api_token,
                COALESCE((SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.order_source = 'api'), 0) as api_orders_count,
                COALESCE((SELECT SUM(o.total_price_usd) FROM orders o WHERE o.user_id = u.id AND o.order_source = 'api' AND o.status != 'rejected'), 0) as api_orders_total_usd
         FROM users u
         WHERE ${whereSql}
         ORDER BY api_orders_total_usd DESC, u.id ASC`
      )
      .all(...params) as Array<{
      id: number;
      username: string;
      api_orders_count: number;
      api_orders_total_usd: number;
    }>;

    const totalApiOrders = clients.reduce((s, c) => s + Number(c.api_orders_count || 0), 0);
    const totalApiSpend = clients.reduce((s, c) => s + Number(c.api_orders_total_usd || 0), 0);

    res.json({
      summary: {
        clients_count: clients.length,
        total_orders: totalApiOrders,
        total_amount_usd: Number(totalApiSpend.toFixed(2)),
      },
      clients,
    });
  });

  // ==================== ADMIN: EXTERNAL PROVIDERS («إدارة المزودين الخارجيين») ====================
  router.get('/admin/providers', requireAdmin, (_req: Request, res: Response) => {
    const providers = db
      .prepare(
        `SELECT * FROM providers
         WHERE lower(api_url) NOT LIKE '%example-provider.invalid%'
           AND name != 'ExtraGlobal Fulfillment API'
         ORDER BY id DESC`
      )
      .all();
    res.json({ providers });
  });

  router.post('/admin/providers', requireAdmin, async (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const apiUrl = String(req.body?.api_url || '').trim();
    const apiToken = String(req.body?.api_token || '').trim();
    const requestedType = req.body?.provider_type !== undefined ? req.body.provider_type : 'meqdad';
    const hasCustomAuthCfg =
      req.body?.auth_config !== undefined || req.body?.auth_config_json !== undefined;
    const presetApplied = applyProviderPresetDefaults(
      requestedType,
      req.body?.auth_type,
      req.body?.auth_config ?? req.body?.auth_config_json,
      { overwriteProtocolFields: !hasCustomAuthCfg }
    );
    const providerType = presetApplied.provider_type;
    const authType = presetApplied.auth_type;
    const authConfigJson = JSON.stringify(presetApplied.auth_config);
    const notes = String(req.body?.notes || '').trim();

    if (!name || !apiUrl) {
      res.status(400).json({ error: 'اسم المزوّد ورابط الـ API مطلوبان' });
      return;
    }
    if (isDummyProvider({ name, api_url: apiUrl }) || !isSafeExternalApiUrl(apiUrl)) {
      res.status(400).json({ error: 'رابط المزوّد غير صالح أو غير مسموح (يجب استخدام رابط https/http خارجي حقيقي)' });
      return;
    }

    const r = db
      .prepare(
        'INSERT INTO providers (name, api_url, api_token, provider_type, auth_type, auth_config_json, is_active, notes) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
      )
      .run(name, apiUrl, apiToken, providerType, authType, authConfigJson, notes);
    const createdId = Number(r.lastInsertRowid);
    let created = db.prepare('SELECT * FROM providers WHERE id = ?').get(createdId) as {
      id: number;
      name: string;
      api_url: string;
      api_token: string;
      provider_type: string;
      auth_type: string;
      auth_config_json: string;
      is_active: number;
    };

    let profile: Record<string, unknown> | null = null;
    let connected = false;
    let connectError = '';
    let autoDetected = false;

    if (req.body?.auto_connect !== false && hasProviderAuthCredentials(created)) {
      const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const result = await fetchAndAutoConfigureProviderProfile(created, {
          forceAutoDetect: providerType === 'auto',
        });
        const detectedCfgJson = JSON.stringify(result.auth_config);
        db.prepare(
          `UPDATE providers
           SET provider_type = ?, auth_type = ?, auth_config_json = ?, last_profile_json = ?, last_profile_at = ?
           WHERE id = ?`
        ).run(
          result.provider_type,
          result.auth_type,
          detectedCfgJson,
          JSON.stringify(result.profile),
          result.profile.fetched_at,
          createdId
        );
        created = db.prepare('SELECT * FROM providers WHERE id = ?').get(createdId) as typeof created;
        profile = result.profile as unknown as Record<string, unknown>;
        connected = true;
        autoDetected = result.detected;
        if (result.profile && typeof result.profile.balance === 'number') {
          void notifyLowProviderBalance({
            providerId: created.id,
            providerName: created.name,
            balance: result.profile.balance,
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
        db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
          JSON.stringify(failedProfile),
          nowTs,
          createdId
        );
        created = db.prepare('SELECT * FROM providers WHERE id = ?').get(createdId) as typeof created;
        profile = failedProfile;
        void notifyProviderIssueAlert({
          providerId: created.id,
          providerName: created.name,
          issueKind: classifyProviderErrorIssueKind('', connectError),
          reason: connectError,
        }).catch(() => null);
      }
    }

    res.status(201).json({
      provider: created,
      profile,
      connected,
      connect_error: connectError || undefined,
      auto_detected: autoDetected,
    });
  });

  router.patch('/admin/providers/:id', requireAdmin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'المزود غير موجود' });
      return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : String(existing.name);
    const apiUrl = req.body?.api_url !== undefined ? String(req.body.api_url).trim() : String(existing.api_url);
    const apiToken = req.body?.api_token !== undefined ? String(req.body.api_token).trim() : String(existing.api_token);
    const nextRawType = req.body?.provider_type !== undefined ? req.body.provider_type : existing.provider_type;
    const nextCanonicalType = normalizeProviderType(nextRawType);
    const typeChanged =
      req.body?.provider_type !== undefined &&
      normalizeProviderType(existing.provider_type) !== nextCanonicalType;

    const rawConfigInput =
      req.body?.auth_config !== undefined || req.body?.auth_config_json !== undefined
        ? (req.body?.auth_config ?? req.body?.auth_config_json)
        : existing.auth_config_json;
    const rawAuthInput = req.body?.auth_type !== undefined ? req.body.auth_type : existing.auth_type;
    const isExplicitProgrammer =
      nextCanonicalType === 'meqdad' ||
      nextCanonicalType === 'technorex' ||
      nextCanonicalType === 'ahminix';
    const hasCustomAuthCfg =
      req.body?.auth_config !== undefined || req.body?.auth_config_json !== undefined;

    const presetApplied = applyProviderPresetDefaults(nextCanonicalType, rawAuthInput, rawConfigInput, {
      overwriteProtocolFields:
        Boolean(req.body?.apply_preset) || (!hasCustomAuthCfg && (typeChanged || isExplicitProgrammer)),
    });
    const providerType = presetApplied.provider_type;
    const authType = presetApplied.auth_type;
    const authConfigJson = JSON.stringify(presetApplied.auth_config);
    const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : Number(existing.is_active);
    const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes);

    if (isDummyProvider({ name, api_url: apiUrl }) || !isSafeExternalApiUrl(apiUrl)) {
      res.status(400).json({ error: 'رابط المزوّد غير صالح' });
      return;
    }

    db.prepare(
      'UPDATE providers SET name = ?, api_url = ?, api_token = ?, provider_type = ?, auth_type = ?, auth_config_json = ?, is_active = ?, notes = ? WHERE id = ?'
    ).run(name, apiUrl, apiToken, providerType, authType, authConfigJson, isActive, notes, id);
    invalidateProviderCatalogCache(id);

    let updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as {
      id: number;
      name: string;
      api_url: string;
      api_token: string;
      provider_type: string;
      auth_type: string;
      auth_config_json: string;
      is_active: number;
    };

    let profile: Record<string, unknown> | null = null;
    let connected = false;
    let connectError = '';
    let autoDetected = false;

    if (req.body?.auto_connect !== false && hasProviderAuthCredentials(updated)) {
      const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const result = await fetchAndAutoConfigureProviderProfile(updated, {
          forceAutoDetect: providerType === 'auto' || typeChanged,
        });
        db.prepare(
          `UPDATE providers
           SET provider_type = ?, auth_type = ?, auth_config_json = ?, last_profile_json = ?, last_profile_at = ?
           WHERE id = ?`
        ).run(
          result.provider_type,
          result.auth_type,
          JSON.stringify(result.auth_config),
          JSON.stringify(result.profile),
          result.profile.fetched_at,
          id
        );
        updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as typeof updated;
        profile = result.profile as unknown as Record<string, unknown>;
        connected = true;
        autoDetected = result.detected;
        if (result.profile && typeof result.profile.balance === 'number') {
          void notifyLowProviderBalance({
            providerId: updated.id,
            providerName: updated.name,
            balance: result.profile.balance,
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
        db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
          JSON.stringify(failedProfile),
          nowTs,
          id
        );
        updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as typeof updated;
        profile = failedProfile;
        void notifyProviderIssueAlert({
          providerId: updated.id,
          providerName: updated.name,
          issueKind: classifyProviderErrorIssueKind('', connectError),
          reason: connectError,
        }).catch(() => null);
      }
    }

    res.json({
      provider: updated,
      profile,
      connected,
      connect_error: connectError || undefined,
      auto_detected: autoDetected,
    });
  });

  router.delete('/admin/providers/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    db.prepare('UPDATE products SET provider_id = NULL WHERE provider_id = ?').run(id);
    db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  router.post('/admin/providers/link-product', requireAdmin, (req: Request, res: Response) => {
    const productId = Number(req.body?.product_id || 0);
    const providerId = req.body?.provider_id ? Number(req.body.provider_id) : null;
    const providerCode = String(req.body?.provider_product_code || '').trim();
    if (!productId) {
      res.status(400).json({ error: 'يرجى تحديد المنتج' });
      return;
    }
    let providerName = 'تنفيذ يدوي';
    if (providerId) {
      const prov = db.prepare('SELECT name FROM providers WHERE id = ?').get(providerId) as { name: string } | undefined;
      if (prov) providerName = prov.name;
    }
    db.prepare(
      `UPDATE products SET provider_id = ?, provider_product_code = ?, product_type = CASE WHEN ? IS NOT NULL THEN 'api' ELSE product_type END, provider_name = ? WHERE id = ?`
    ).run(providerId, providerCode, providerId, providerName, productId);
    res.json({ ok: true });
  });

  // 0) Fetch account profile/balance + Auto-Detect protocol and persist winning config + profile snapshot
  router.post('/admin/providers/:id/fetch-profile', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | {
          id: number;
          name: string;
          api_url: string;
          api_token: string;
          provider_type?: string;
          auth_type?: string;
          auth_config_json?: string;
          is_active: number;
        }
      | undefined;

    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }

    const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
    try {
      const result = await fetchAndAutoConfigureProviderProfile(prov, {
        forceAutoDetect: prov.provider_type === 'auto' || Boolean(req.body?.auto_detect),
      });
      const detectedCfgJson = JSON.stringify(result.auth_config);
      const protocolChanged =
        result.provider_type !== prov.provider_type ||
        result.auth_type !== (prov.auth_type || 'api_token') ||
        detectedCfgJson !== (prov.auth_config_json || '{}');

      if (protocolChanged) {
        db.prepare(
          `UPDATE providers
           SET provider_type = ?, auth_type = ?, auth_config_json = ?, last_profile_json = ?, last_profile_at = ?
           WHERE id = ?`
        ).run(
          result.provider_type,
          result.auth_type,
          detectedCfgJson,
          JSON.stringify(result.profile),
          result.profile.fetched_at,
          prov.id
        );
        invalidateProviderCatalogCache(prov.id);
      } else {
        db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
          JSON.stringify(result.profile),
          result.profile.fetched_at,
          prov.id
        );
      }
      const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(prov.id);
      if (result.profile && typeof result.profile.balance === 'number') {
        void notifyLowProviderBalance({
          providerId: prov.id,
          providerName: prov.name,
          balance: result.profile.balance,
          currency: result.profile.currency,
        }).catch(() => null);
      }
      res.json({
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
      db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
        JSON.stringify(failedProfile),
        nowTs,
        prov.id
      );
      void notifyProviderIssueAlert({
        providerId: prov.id,
        providerName: prov.name,
        issueKind: isProviderRateLimitError(err) ? 'rate_limit' : classifyProviderErrorIssueKind('', errMsg),
        reason: errMsg,
      }).catch(() => null);
      const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(prov.id);
      res.status(502).json({ error: errMsg, profile: failedProfile, provider: updated });
    }
  });

  // 1a) Fetch Zein Store / client API content tree (/client/api/content/{id})
  router.post('/admin/providers/:id/fetch-content', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | { id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string; is_active: number }
      | undefined;

    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }

    const categoryId = String(req.body?.category_id ?? '0').trim() || '0';
    try {
      const content = await fetchExternalProviderContent(prov, categoryId);
      res.json({
        provider: { id: prov.id, name: prov.name },
        category_id: categoryId,
        categories: content.categories,
        products: content.products,
      });
    } catch (err) {
      if (isProviderRateLimitError(err)) {
        void notifyProviderIssueAlert({
          providerId: prov.id,
          providerName: prov.name,
          issueKind: 'rate_limit',
          reason: err.message,
          errorCode: '429',
        }).catch(() => null);
        res.status(429).json({
          error: err.message,
          rate_limited: true,
          retry_after_sec: err.retryAfterSec,
        });
        return;
      }
      res.status(502).json({ error: (err as Error).message || 'تعذر جلب التصنيفات والمحتوى من المزوّد' });
    }
  });

  // 1) Fetch catalog from selected provider with optional keyword search (returns ALL items, available + unavailable)
  router.post('/admin/providers/:id/fetch-products', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | { id: number; name: string; api_url: string; api_token: string; provider_type?: string; auth_type?: string; auth_config_json?: string; is_active: number }
      | undefined;

    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }

    try {
      const productsId = req.body?.products_id ? String(req.body.products_id).trim() : '';
      const baseOnly = Boolean(req.body?.base);
      const forceRefresh = Boolean(req.body?.force_refresh);
      const catalog = await fetchExternalProviderCatalog(prov, { productsId, baseOnly, forceRefresh });
      const q = String(req.body?.search || '').trim().toLowerCase();
      const filtered = q
        ? catalog.filter(
            (item) =>
              item.name.toLowerCase().includes(q) ||
              item.name_ar.toLowerCase().includes(q) ||
              item.name_en.toLowerCase().includes(q) ||
              item.category_name.toLowerCase().includes(q) ||
              item.provider_product_code.toLowerCase().includes(q)
          )
        : catalog;

      res.json({
        provider: { id: prov.id, name: prov.name },
        total_count: catalog.length,
        products: filtered,
      });
    } catch (err) {
      if (isProviderRateLimitError(err)) {
        res.status(429).json({
          error: err.message,
          rate_limited: true,
          retry_after_sec: err.retryAfterSec,
        });
        return;
      }
      res.status(502).json({ error: (err as Error).message || 'تعذر جلب المنتجات من المزوّد' });
    }
  });

  // 2) Import selected provider products/packages into chosen Category / Subcategory (preserving unavailable items & Zein metadata)
  router.post('/admin/providers/:id/import-products', requireAdmin, (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const categoryId = Number(req.body?.category_id || 0);
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const settingsMap = getSettingsMap();
    const rawPct =
      req.body?.profit_percent !== undefined
        ? Number(req.body.profit_percent)
        : Number(settingsMap.provider_profit_percent ?? 0);
    const profitPct = Number.isFinite(rawPct) && rawPct >= 0 ? rawPct : 0;

    const prov = db.prepare('SELECT id, name FROM providers WHERE id = ?').get(providerId) as
      | { id: number; name: string }
      | undefined;
    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }
    const category = db.prepare('SELECT id, image_url FROM categories WHERE id = ? AND is_active = 1').get(categoryId) as
      | { id: number; image_url: string }
      | undefined;
    if (!category) {
      res.status(400).json({ error: 'يرجى اختيار القسم / الخدمة الوجهة بشكل صحيح' });
      return;
    }
    if (items.length === 0) {
      res.status(400).json({ error: 'يرجى تحديد منتج أو باقة واحدة على الأقل للاستيراد' });
      return;
    }

    let importedCount = 0;
    let updatedCount = 0;
    const savedProducts: unknown[] = [];

    try {
      db.exec('BEGIN IMMEDIATE');
      const findExistingStmt = db.prepare(
        'SELECT id FROM products WHERE provider_id = ? AND provider_product_code = ? AND category_id = ? AND is_active = 1 LIMIT 1'
      );
      const insertStmt = db.prepare(
        `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, provider_product_type, qty_values_json, parent_external_id, image_url, min_qty, max_qty, required_fields_json, sort_order, is_visible, is_available, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
      );
      const updateStmt = db.prepare(
        `UPDATE products
         SET name_ar = ?, name_en = ?, description_ar = ?, description_en = ?, price_usd = ?, cost_usd = ?,
             provider_name = ?, provider_product_type = ?, qty_values_json = ?, parent_external_id = ?,
             min_qty = ?, max_qty = ?, required_fields_json = ?, sort_order = ?, is_available = ?
         WHERE id = ?`
      );
      const fetchOneStmt = db.prepare('SELECT * FROM products WHERE id = ?');

      for (let idx = 0; idx < items.length; idx += 1) {
        const rawItem = items[idx];
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const code = String(item.provider_product_code ?? item.id ?? '').trim().slice(0, 120);
        const nameAr = String(item.name_ar ?? item.name ?? '').trim();
        const nameEn = String(item.name_en ?? item.name ?? nameAr).trim();
        if (!code || !nameAr) continue;

        const rawCost = Number(item.price ?? item.cost_usd ?? 0) || 0;
        const costUsd = Math.max(0, Number(rawCost.toFixed(6)));
        const computedSell = Number((costUsd * (1 + profitPct / 100)).toFixed(6));
        const priceUsd = costUsd > 0 ? Math.max(0.0001, computedSell) : Math.max(0.0001, Number(item.price_usd || 0.01));
        const minQty = clampSafeQty(item.min_qty, 1);
        const maxQty = clampSafeQty(item.max_qty, Math.max(minQty, 100), minQty);
        let qtyValuesJson = String(item.qty_values_json || '').trim();
        if (!qtyValuesJson && Object.prototype.hasOwnProperty.call(item, 'qty_values')) {
          qtyValuesJson = item.qty_values === null ? 'null' : JSON.stringify(item.qty_values);
        }
        const providerProductType = String(item.provider_product_type ?? item.product_type ?? '').trim().slice(0, 60);
        const parentExternalId = String(item.parent_external_id ?? item.parent_id ?? '').trim().slice(0, 120);
        const sortOrder = clampSafeSortOrder(item.sort_order ?? item.position ?? item.order, idx);

        const isAvailable =
          item.is_available === false ||
          item.available === false ||
          item.in_stock === false ||
          Number(item.is_available ?? 1) === 0
            ? 0
            : 1;
        const rawImg = String(item.image_url || '').trim();
        const imageUrl = rawImg && isSafeImageOrDataUrl(rawImg) ? rawImg : '';
        const desc = String(item.description || '').trim();
        const rawReqInput =
          Array.isArray(item.required_fields) && item.required_fields.length > 0
            ? item.required_fields
            : item.params;
        const reqFields = mapProviderParamsToRequiredFields(rawReqInput);
        const reqFieldsJson = JSON.stringify(reqFields);

        const existing = findExistingStmt.get(prov.id, code, categoryId) as { id: number } | undefined;
        if (existing) {
          updateStmt.run(
            nameAr,
            nameEn,
            desc,
            desc,
            priceUsd,
            costUsd,
            prov.name,
            providerProductType,
            qtyValuesJson,
            parentExternalId,
            minQty,
            maxQty,
            reqFieldsJson,
            sortOrder,
            isAvailable,
            existing.id
          );
          updatedCount += 1;
          savedProducts.push(fetchOneStmt.get(existing.id));
        } else {
          const ins = insertStmt.run(
            categoryId,
            nameAr,
            nameEn,
            desc,
            desc,
            priceUsd,
            costUsd,
            prov.name,
            prov.id,
            code,
            providerProductType,
            qtyValuesJson,
            parentExternalId,
            imageUrl,
            minQty,
            maxQty,
            reqFieldsJson,
            sortOrder,
            isAvailable
          );
          importedCount += 1;
          savedProducts.push(fetchOneStmt.get(Number(ins.lastInsertRowid)));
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
      res.status(500).json({ error: (err as Error).message || 'تعذر استيراد المنتجات' });
      return;
    }

    res.status(201).json({
      ok: true,
      imported_count: importedCount,
      updated_count: updatedCount,
      products: savedProducts,
    });
  });

  // 2a) Checkpoint inspection & clear for Full Pull resume/recovery
  router.get('/admin/providers/:id/full-pull/checkpoint', requireAdmin, (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const row = db
      .prepare('SELECT * FROM provider_pull_checkpoints WHERE provider_id = ? LIMIT 1')
      .get(providerId) as Record<string, unknown> | undefined;
    if (!row) {
      res.json({ exists: false, checkpoint: null });
      return;
    }
    const safeJson = (raw: unknown, fb: unknown) => {
      try {
        return JSON.parse(String(raw || ''));
      } catch {
        return fb;
      }
    };
    res.json({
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
  });

  router.delete('/admin/providers/:id/full-pull/checkpoint', requireAdmin, (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    db.prepare('DELETE FROM provider_pull_checkpoints WHERE provider_id = ?').run(providerId);
    invalidateProviderCatalogCache(providerId);
    res.json({ ok: true });
  });

  // 2b) Full Catalog Sequential Batched Clone («سحب كامل 😎») preserving hierarchy, sort_order, required_fields & API auto-fulfillment
  router.post('/admin/providers/:id/full-pull/batch', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | {
          id: number;
          name: string;
          api_url: string;
          api_token: string;
          provider_type?: string;
          auth_type?: string;
          auth_config_json?: string;
          is_active: number;
        }
      | undefined;
    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }

    const settingsMap = getSettingsMap();
    const rawPct =
      req.body?.profit_percent !== undefined
        ? Number(req.body.profit_percent)
        : Number(settingsMap.provider_profit_percent ?? 0);
    const profitPct = Number.isFinite(rawPct) && rawPct >= 0 ? rawPct : 0;

    if (req.body?.fresh_start) {
      invalidateProviderCatalogCache(prov.id);
      db.prepare('DELETE FROM provider_pull_checkpoints WHERE provider_id = ?').run(prov.id);
    }

    try {
      const result = await runExpressFullProviderPullBatch(prov, {
        queue_items: Array.isArray(req.body?.queue_items) ? req.body.queue_items : undefined,
        pending_tail_queue: Array.isArray(req.body?.pending_tail_queue) ? req.body.pending_tail_queue : undefined,
        visited_ids: Array.isArray(req.body?.visited_ids) ? req.body.visited_ids : undefined,
        accumulated_stats:
          req.body?.accumulated_stats && typeof req.body.accumulated_stats === 'object'
            ? req.body.accumulated_stats
            : undefined,
        parent_category_id: req.body?.parent_category_id ? Number(req.body.parent_category_id) : null,
        profit_percent: profitPct,
        batch_size: req.body?.batch_size ? Number(req.body.batch_size) : undefined,
        use_flat_fallback: Boolean(req.body?.use_flat_fallback),
        reconcile_flat: Boolean(req.body?.reconcile_flat),
        flat_fallback_offset: req.body?.flat_fallback_offset ? Number(req.body.flat_fallback_offset) : 0,
        flat_batch_size: req.body?.flat_batch_size ? Number(req.body.flat_batch_size) : undefined,
        persist_checkpoint: req.body?.persist_checkpoint !== false,
      });
      res.json(result);
    } catch (err) {
      if (isProviderRateLimitError(err)) {
        res.status(200).json({
          ok: false,
          rate_limited: true,
          paused: true,
          partial_saved: true,
          stopped_safely: true,
          retry_after_sec: err.retryAfterSec,
          error: err.message,
          mode: req.body?.reconcile_flat ? 'reconcile_flat' : req.body?.use_flat_fallback ? 'flat_fallback' : 'tree',
          discovered_children: [],
          remaining_queue_items: Array.isArray(req.body?.queue_items) ? req.body.queue_items : [],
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
          flat_next_offset: Number(req.body?.flat_fallback_offset || 0),
          flat_total: 0,
          done: false,
        });
        return;
      }
      res.status(502).json({ error: (err as Error).message || 'تعذر تنفيذ السحب الكامل من المزوّد' });
    }
  });

  // 3) Sync prices and availability from external providers with configurable profit margin
  router.post('/admin/providers/sync-prices', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const filterProviderId = req.body?.provider_id ? Number(req.body.provider_id) : 0;
    const settingsMap = getSettingsMap();
    const rawPct =
      req.body?.profit_percent !== undefined
        ? Number(req.body.profit_percent)
        : Number(settingsMap.provider_profit_percent ?? 10);
    const profitPct = Number.isFinite(rawPct) && rawPct >= 0 ? rawPct : 0;

    if (req.body?.profit_percent !== undefined) {
      db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run('provider_profit_percent', String(profitPct));
    }

    const linkedProducts = filterProviderId
      ? (db
          .prepare(
            "SELECT id, provider_id, provider_product_code FROM products WHERE is_active = 1 AND provider_id = ? AND provider_product_code != ''"
          )
          .all(filterProviderId) as Array<{ id: number; provider_id: number; provider_product_code: string }>)
      : (db
          .prepare(
            "SELECT id, provider_id, provider_product_code FROM products WHERE is_active = 1 AND provider_id IS NOT NULL AND provider_product_code != ''"
          )
          .all() as Array<{ id: number; provider_id: number; provider_product_code: string }>);

    if (linkedProducts.length === 0) {
      res.json({
        ok: true,
        updated_count: 0,
        unavailable_count: 0,
        providers_checked: 0,
        profit_percent: profitPct,
        errors: [],
      });
      return;
    }

    const providerIds = Array.from(new Set(linkedProducts.map((p) => Number(p.provider_id)).filter(Boolean)));
    const catalogByProvider = new Map<number, Map<string, ReturnType<typeof Array.prototype.find>>>();
    const errors: string[] = [];

    for (const pid of providerIds) {
      const prov = db.prepare('SELECT * FROM providers WHERE id = ? AND is_active = 1').get(pid) as
        | { id: number; name: string; api_url: string; api_token: string }
        | undefined;
      if (!prov) continue;
      try {
        const items = await fetchExternalProviderCatalog(prov);
        const byCode = new Map<string, (typeof items)[number]>();
        for (const item of items) {
          byCode.set(item.provider_product_code, item);
        }
        catalogByProvider.set(pid, byCode);
      } catch (err) {
        errors.push(`${prov.name}: ${(err as Error).message}`);
      }
    }

    let updatedCount = 0;
    let unavailableCount = 0;
    const updateProdStmt = db.prepare(
      `UPDATE products
       SET cost_usd = ?, price_usd = ?, is_available = ?, min_qty = ?, max_qty = ?,
           qty_values_json = CASE WHEN ? != '' THEN ? ELSE qty_values_json END,
           provider_product_type = CASE WHEN ? != '' THEN ? ELSE provider_product_type END
       WHERE id = ?`
    );

    try {
      db.exec('BEGIN IMMEDIATE');
      for (const prod of linkedProducts) {
        const byCode = catalogByProvider.get(Number(prod.provider_id));
        if (!byCode) continue;
        const remote = byCode.get(String(prod.provider_product_code).trim()) as
          | {
              price: number;
              is_available: boolean;
              min_qty: number;
              max_qty: number;
              qty_values_json?: string;
              provider_product_type?: string;
            }
          | undefined;
        if (!remote) continue;

        const rawCost = Math.max(0, Number(remote.price || 0));
        const costUsd = Number(rawCost.toFixed(6));
        const sellUsd = costUsd > 0 ? Math.max(0.0001, Number((costUsd * (1 + profitPct / 100)).toFixed(6))) : 0.01;
        const isAvail = remote.is_available ? 1 : 0;
        if (!isAvail) unavailableCount += 1;
        const qvJson = String(remote.qty_values_json || '');
        const pType = String(remote.provider_product_type || '');
        const safeMinQty = clampSafeQty(remote.min_qty, 1);
        const safeMaxQty = clampSafeQty(remote.max_qty, Math.max(safeMinQty, 100), safeMinQty);

        updateProdStmt.run(costUsd, sellUsd, isAvail, safeMinQty, safeMaxQty, qvJson, qvJson, pType, pType, prod.id);
        updatedCount += 1;
      }
      db.exec('COMMIT');
      invalidateClientApiProductsCache();
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(500).json({ error: (err as Error).message || 'فشل تحديث الأسعار' });
      return;
    }

    res.json({
      ok: true,
      updated_count: updatedCount,
      unavailable_count: unavailableCount,
      providers_checked: catalogByProvider.size,
      profit_percent: profitPct,
      errors,
    });
  });

  return router;
}

export interface FullPullBatchQueueItem {
  external_id: string;
  local_parent_id: number | null;
  sort_order?: number;
  depth?: number;
}

export interface FullPullBatchDeps {
  fetchContent?: (
    prov: {
      id: number;
      name: string;
      api_url: string;
      api_token: string;
      provider_type?: string;
      auth_type?: string;
      auth_config_json?: string;
    },
    categoryId: string | number
  ) => Promise<{ categories: NormalizedProviderCategory[]; products: NormalizedProviderProduct[] }>;
  fetchCatalog?: (prov: {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  }) => Promise<NormalizedProviderProduct[]>;
}

function makeUniqueCategorySlug(providerId: number, externalCatId: string, name: string): string {
  const basePart =
    String(externalCatId || name || 'cat')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'cat';
  const candidate = `prov-${providerId}-${basePart}`.slice(0, 64);
  const checkStmt = db.prepare('SELECT id FROM categories WHERE slug = ? LIMIT 1');
  if (!checkStmt.get(candidate)) return candidate;
  for (let i = 0; i < 6; i += 1) {
    const suffix = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}`;
    const next = `${candidate.slice(0, 52)}-${suffix}`;
    if (!checkStmt.get(next)) return next;
  }
  return `prov-${providerId}-${crypto.randomUUID().slice(0, 12)}`;
}

function upsertClonedCategory(
  provId: number,
  externalCategoryId: string,
  localParentId: number | null,
  nameAr: string,
  nameEn: string,
  imageUrl: string,
  sortOrder: number
): { id: number; created: boolean } {
  const safeNameAr = nameAr.trim() || nameEn.trim() || `Cat ${externalCategoryId}`;
  const safeNameEn = nameEn.trim() || safeNameAr;
  const safeImg = imageUrl && isSafeImageOrDataUrl(imageUrl) ? imageUrl : '';
  const safeSortOrder = clampSafeSortOrder(sortOrder, 0);

  const byExternal = db
    .prepare(
      'SELECT id FROM categories WHERE external_provider_id = ? AND external_category_id = ? AND is_active = 1 LIMIT 1'
    )
    .get(provId, externalCategoryId) as { id: number } | undefined;

  const existing =
    byExternal ||
    (db
      .prepare(
        'SELECT id FROM categories WHERE COALESCE(parent_id, 0) = COALESCE(?, 0) AND lower(trim(name_ar)) = lower(trim(?)) AND is_active = 1 LIMIT 1'
      )
      .get(localParentId ?? 0, safeNameAr) as { id: number } | undefined);

  if (existing) {
    const safeParent = localParentId && localParentId !== existing.id ? localParentId : null;
    db.prepare(
      `UPDATE categories
       SET name_ar = ?,
           name_en = ?,
           parent_id = ?,
           sort_order = ?,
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
    ).run(
      safeNameAr,
      safeNameEn,
      safeParent,
      safeSortOrder,
      provId,
      externalCategoryId,
      externalCategoryId,
      externalCategoryId,
      safeImg,
      existing.id
    );
    return { id: existing.id, created: false };
  }

  const slug = makeUniqueCategorySlug(provId, externalCategoryId, safeNameEn);
  const ins = db
    .prepare(
      `INSERT INTO categories (slug, parent_id, name_ar, name_en, description_ar, description_en, icon_key, image_url, sort_order, is_active, external_provider_id, external_category_id)
       VALUES (?, ?, ?, ?, '', '', 'grid', ?, ?, 1, ?, ?)`
    )
    .run(slug, localParentId ?? null, safeNameAr, safeNameEn, safeImg, safeSortOrder, provId, externalCategoryId);
  return { id: Number(ins.lastInsertRowid), created: true };
}

function upsertClonedProduct(
  prov: { id: number; name: string },
  targetCategoryId: number,
  item: NormalizedProviderProduct,
  profitPct: number,
  fallbackSortOrder: number
): 'imported' | 'updated' {
  const code = String(item.provider_product_code || '').trim().slice(0, 120);
  const nameAr = String(item.name_ar || item.name || '').trim();
  const nameEn = String(item.name_en || item.name || nameAr).trim();
  if (!code || !nameAr) return 'updated';

  const rawCost = Number(item.price ?? 0) || 0;
  const costUsd = Math.max(0, Number(rawCost.toFixed(6)));
  const computedSell = Number((costUsd * (1 + profitPct / 100)).toFixed(6));
  const priceUsd =
    costUsd > 0 ? Math.max(0.0001, computedSell) : Math.max(0.0001, Number(item.base_price || 0.01));
  const minQty = clampSafeQty(item.min_qty, 1);
  const maxQty = clampSafeQty(item.max_qty, Math.max(minQty, 100), minQty);
  let qtyValuesJson = String(item.qty_values_json || '').trim();
  if (!qtyValuesJson && item.qty_values !== undefined) {
    qtyValuesJson = item.qty_values === null ? 'null' : JSON.stringify(item.qty_values);
  }
  const providerProductType = String(item.provider_product_type || '').trim().slice(0, 60);
  const parentExternalId = String(item.parent_external_id || '').trim().slice(0, 120);
  const isAvailable = item.is_available === false ? 0 : 1;
  const imageUrl = item.image_url && isSafeImageOrDataUrl(item.image_url) ? item.image_url : '';
  const desc = String(item.description || '').trim();
  const rawReqInput =
    Array.isArray(item.required_fields) && item.required_fields.length > 0
      ? item.required_fields
      : item.params;
  const reqFields = mapProviderParamsToRequiredFields(rawReqInput);
  const reqFieldsJson = JSON.stringify(reqFields);
  const sortOrder = clampSafeSortOrder(item.sort_order, fallbackSortOrder);

  const existing = db
    .prepare(
      'SELECT id FROM products WHERE provider_id = ? AND provider_product_code = ? AND is_active = 1 ORDER BY id ASC LIMIT 1'
    )
    .get(prov.id, code) as { id: number } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE products
       SET category_id = ?,
           name_ar = ?,
           name_en = ?,
           description_ar = CASE WHEN ? != '' THEN ? ELSE description_ar END,
           description_en = CASE WHEN ? != '' THEN ? ELSE description_en END,
           price_usd = ?,
           cost_usd = ?,
           product_type = 'api',
           provider_name = ?,
           provider_product_type = ?,
           qty_values_json = ?,
           parent_external_id = ?,
           min_qty = ?,
           max_qty = ?,
           required_fields_json = ?,
           sort_order = ?,
           is_available = ?,
           image_url = CASE WHEN COALESCE(trim(image_url), '') = '' THEN ? ELSE image_url END
       WHERE id = ?`
    ).run(
      targetCategoryId,
      nameAr,
      nameEn,
      desc,
      desc,
      desc,
      desc,
      priceUsd,
      costUsd,
      prov.name,
      providerProductType,
      qtyValuesJson,
      parentExternalId,
      minQty,
      maxQty,
      reqFieldsJson,
      sortOrder,
      isAvailable,
      imageUrl,
      existing.id
    );
    return 'updated';
  }

  db.prepare(
    `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, provider_product_type, qty_values_json, parent_external_id, image_url, min_qty, max_qty, required_fields_json, sort_order, is_visible, is_available, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
  ).run(
    targetCategoryId,
    nameAr,
    nameEn,
    desc,
    desc,
    priceUsd,
    costUsd,
    prov.name,
    prov.id,
    code,
    providerProductType,
    qtyValuesJson,
    parentExternalId,
    imageUrl,
    minQty,
    maxQty,
    reqFieldsJson,
    sortOrder,
    isAvailable
  );
  return 'imported';
}

function persistExpressFullPullCheckpoint(
  providerId: number,
  data: {
    status: 'running' | 'paused_rate_limit' | 'completed' | 'failed';
    mode: string;
    parentCategoryId: number | null;
    profitPercent: number;
    queueItems: FullPullBatchQueueItem[];
    visitedIds?: string[];
    flatOffset: number;
    flatTotal: number;
    stats: Record<string, unknown>;
    lastError?: string;
    retryAfterSec?: number;
  }
): void {
  try {
    db.prepare(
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
    ).run(
      providerId,
      data.status,
      data.mode,
      data.parentCategoryId,
      data.profitPercent,
      JSON.stringify(data.queueItems || []).slice(0, 200_000),
      JSON.stringify(data.visitedIds || []).slice(0, 120_000),
      Math.max(0, Math.floor(data.flatOffset || 0)),
      Math.max(0, Math.floor(data.flatTotal || 0)),
      JSON.stringify(data.stats || {}),
      String(data.lastError || '').slice(0, 500),
      Math.max(0, Math.floor(data.retryAfterSec || 0))
    );
  } catch {
    // Non-fatal if checkpoint write skipped
  }
}

export async function runExpressFullProviderPullBatch(
  prov: {
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
  },
  input: {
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
    persist_checkpoint?: boolean;
  },
  deps?: FullPullBatchDeps
) {
  const fetchContentFn = deps?.fetchContent || fetchExternalProviderContent;
  const fetchCatalogFn = deps?.fetchCatalog || fetchExternalProviderCatalog;
  const profitPct = Number.isFinite(Number(input.profit_percent)) && Number(input.profit_percent) >= 0 ? Number(input.profit_percent) : 0;
  const rootParentCategoryId = input.parent_category_id && Number(input.parent_category_id) > 0 ? Number(input.parent_category_id) : null;
  const shouldPersistCheckpoint = input.persist_checkpoint !== false;
  const ratePolicy = resolveProviderRateLimitPolicy(prov);
  const visitedIdsSnapshot = Array.isArray(input.visited_ids) ? input.visited_ids.map(String).slice(0, 5000) : [];
  const baseStats = input.accumulated_stats && typeof input.accumulated_stats === 'object' ? input.accumulated_stats : {};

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

  const trackCategoryStat = (created: boolean, isRootLevel: boolean, depthVal: number) => {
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

  const ensureFallbackRootCategory = () => {
    if (rootParentCategoryId) return rootParentCategoryId;
    const res = upsertClonedCategory(prov.id, `root:${prov.id}`, null, prov.name, prov.name, '', 0);
    trackCategoryStat(res.created, true, 1);
    return res.id;
  };

  if (input.reconcile_flat) {
    let catalog: NormalizedProviderProduct[] = [];
    const offset = Math.max(0, Math.floor(Number(input.flat_fallback_offset || 0)));
    try {
      catalog = await fetchCatalogFn(prov);
    } catch (err) {
      if (isProviderRateLimitError(err)) {
        if (shouldPersistCheckpoint) {
          persistExpressFullPullCheckpoint(prov.id, {
            status: 'paused_rate_limit',
            mode: 'reconcile',
            parentCategoryId: rootParentCategoryId,
            profitPercent: profitPct,
            queueItems: [],
            visitedIds: visitedIdsSnapshot,
            flatOffset: offset,
            flatTotal: Number(baseStats.flatTotal || 0),
            stats: mergeStatsSnapshot('reconcile'),
            lastError: err.message,
            retryAfterSec: err.retryAfterSec,
          });
        }
        return {
          ok: false,
          rate_limited: true,
          paused: true,
          partial_saved: true,
          stopped_safely: true,
          retry_after_sec: err.retryAfterSec,
          error: err.message,
          mode: 'reconcile_flat',
          reconcile_skipped: false,
          discovered_children: [] as FullPullBatchQueueItem[],
          remaining_queue_items: [] as FullPullBatchQueueItem[],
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
        };
      }
      if (shouldPersistCheckpoint) {
        persistExpressFullPullCheckpoint(prov.id, {
          status: 'completed',
          mode: 'reconcile',
          parentCategoryId: rootParentCategoryId,
          profitPercent: profitPct,
          queueItems: [],
          visitedIds: visitedIdsSnapshot,
          flatOffset: 0,
          flatTotal: 0,
          stats: mergeStatsSnapshot('reconcile', { done: true }),
        });
      }
      return {
        ok: true,
        mode: 'reconcile_flat',
        reconcile_skipped: true,
        discovered_children: [] as FullPullBatchQueueItem[],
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
      };
    }

    if (catalog.length === 0) {
      if (shouldPersistCheckpoint) {
        persistExpressFullPullCheckpoint(prov.id, {
          status: 'completed',
          mode: 'reconcile',
          parentCategoryId: rootParentCategoryId,
          profitPercent: profitPct,
          queueItems: [],
          visitedIds: visitedIdsSnapshot,
          flatOffset: 0,
          flatTotal: 0,
          stats: mergeStatsSnapshot('reconcile', { done: true }),
        });
      }
      return {
        ok: true,
        mode: 'reconcile_flat',
        reconcile_skipped: true,
        discovered_children: [] as FullPullBatchQueueItem[],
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
      };
    }

    const flatBatchSize = Math.min(60, Math.max(10, Math.floor(Number(input.flat_batch_size || 50))));
    const slice = catalog.slice(offset, offset + flatBatchSize);

    const extCatStmt = db.prepare(
      'SELECT id, parent_id FROM categories WHERE external_provider_id = ? AND external_category_id = ? AND is_active = 1 LIMIT 1'
    );
    const existingProdStmt = db.prepare(
      `SELECT p.id, p.category_id, c.id as cat_exists
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id AND c.is_active = 1
       WHERE p.provider_id = ? AND p.provider_product_code = ? AND p.is_active = 1
       ORDER BY p.id ASC LIMIT 1`
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < slice.length; i += 1) {
        const item = slice[i];
        const globalIdx = offset + i;
        const code = String(item.provider_product_code || '').trim().slice(0, 120);
        if (!code) continue;

        const existingProd = existingProdStmt.get(prov.id, code) as
          | { id: number; category_id: number; cat_exists: number | null }
          | undefined;
        // If product was already pulled and bound to a valid active category during BFS crawl, keep its exact deep category!
        if (existingProd && existingProd.cat_exists) {
          continue;
        }

        let targetCatId: number | null = null;
        const parentExt = String(item.parent_external_id || '').trim();
        if (parentExt) {
          const matchedCat = extCatStmt.get(prov.id, parentExt) as { id: number; parent_id: number | null } | undefined;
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
            targetCatId = ensureFallbackRootCategory();
          } else {
            let curParent = rootParentCategoryId;
            for (let d = 0; d < segments.length; d += 1) {
              const seg = segments[d];
              const pathKey = `path:${segments.slice(0, d + 1).join(' > ')}`;
              const catImg = d === segments.length - 1 ? item.image_url || '' : '';
              const res = upsertClonedCategory(
                prov.id,
                pathKey,
                curParent,
                seg,
                seg,
                catImg,
                globalIdx * 10 + d
              );
              trackCategoryStat(res.created, curParent === null, d + 1);
              curParent = res.id;
            }
            targetCatId = curParent!;
          }
        }

        const status = upsertClonedProduct(prov, targetCatId, item, profitPct, globalIdx);
        if (status === 'imported') productsImported += 1;
        else productsUpdated += 1;
      }
      db.exec('COMMIT');
      invalidateClientApiProductsCache();
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    const nextOffset = offset + slice.length;
    const isDone = nextOffset >= catalog.length;
    if (shouldPersistCheckpoint) {
      persistExpressFullPullCheckpoint(prov.id, {
        status: isDone ? 'completed' : 'running',
        mode: 'reconcile',
        parentCategoryId: rootParentCategoryId,
        profitPercent: profitPct,
        queueItems: [],
        visitedIds: visitedIdsSnapshot,
        flatOffset: nextOffset,
        flatTotal: catalog.length,
        stats: mergeStatsSnapshot('reconcile', { flatOffset: nextOffset, flatTotal: catalog.length, done: isDone }),
      });
    }
    return {
      ok: true,
      mode: 'reconcile_flat',
      reconcile_skipped: false,
      discovered_children: [] as FullPullBatchQueueItem[],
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
    };
  }

  if (input.use_flat_fallback) {
    const offset = Math.max(0, Math.floor(Number(input.flat_fallback_offset || 0)));
    let catalog: NormalizedProviderProduct[] = [];
    try {
      catalog = await fetchCatalogFn(prov);
    } catch (err) {
      if (isProviderRateLimitError(err)) {
        if (shouldPersistCheckpoint) {
          persistExpressFullPullCheckpoint(prov.id, {
            status: 'paused_rate_limit',
            mode: 'flat',
            parentCategoryId: rootParentCategoryId,
            profitPercent: profitPct,
            queueItems: [],
            visitedIds: visitedIdsSnapshot,
            flatOffset: offset,
            flatTotal: Number(baseStats.flatTotal || 0),
            stats: mergeStatsSnapshot('flat'),
            lastError: err.message,
            retryAfterSec: err.retryAfterSec,
          });
        }
        return {
          ok: false,
          rate_limited: true,
          paused: true,
          partial_saved: true,
          stopped_safely: true,
          retry_after_sec: err.retryAfterSec,
          error: err.message,
          mode: 'flat_fallback',
          discovered_children: [] as FullPullBatchQueueItem[],
          remaining_queue_items: [] as FullPullBatchQueueItem[],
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
        };
      }
      throw err;
    }

    const flatBatchSize = Math.min(60, Math.max(10, Math.floor(Number(input.flat_batch_size || 50))));
    const slice = catalog.slice(offset, offset + flatBatchSize);

    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < slice.length; i += 1) {
        const item = slice[i];
        const globalIdx = offset + i;
        const segments = String(item.category_name || '')
          .split(/\s*(?:>|»|\/|\||→)\s*/)
          .map((s) => s.trim())
          .filter(Boolean);

        let targetCatId: number;
        if (segments.length === 0) {
          targetCatId = ensureFallbackRootCategory();
        } else {
          let curParent = rootParentCategoryId;
          for (let d = 0; d < segments.length; d += 1) {
            const seg = segments[d];
            const pathKey = `path:${segments.slice(0, d + 1).join(' > ')}`;
            const catImg = d === segments.length - 1 ? item.image_url || '' : '';
            const res = upsertClonedCategory(
              prov.id,
              pathKey,
              curParent,
              seg,
              seg,
              catImg,
              globalIdx * 10 + d
            );
            trackCategoryStat(res.created, curParent === null, d + 1);
            curParent = res.id;
          }
          targetCatId = curParent!;
        }

        const status = upsertClonedProduct(prov, targetCatId, item, profitPct, globalIdx);
        if (status === 'imported') productsImported += 1;
        else productsUpdated += 1;
      }
      db.exec('COMMIT');
      invalidateClientApiProductsCache();
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    const nextOffset = offset + slice.length;
    const isDone = nextOffset >= catalog.length;
    if (shouldPersistCheckpoint) {
      persistExpressFullPullCheckpoint(prov.id, {
        status: isDone ? 'completed' : 'running',
        mode: 'flat',
        parentCategoryId: rootParentCategoryId,
        profitPercent: profitPct,
        queueItems: [],
        visitedIds: visitedIdsSnapshot,
        flatOffset: nextOffset,
        flatTotal: catalog.length,
        stats: mergeStatsSnapshot('flat', { flatOffset: nextOffset, flatTotal: catalog.length, done: isDone }),
      });
    }
    return {
      ok: true,
      mode: 'flat_fallback',
      discovered_children: [] as FullPullBatchQueueItem[],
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
    };
  }

  const batchSize = Math.min(8, Math.max(1, Math.floor(Number(input.batch_size || 6))));
  const incomingQueue: FullPullBatchQueueItem[] =
    Array.isArray(input.queue_items) && input.queue_items.length > 0
      ? input.queue_items.slice(0, batchSize).map((q, idx) => ({
          external_id: String(q.external_id ?? '0').trim() || '0',
          local_parent_id:
            q.local_parent_id !== undefined && q.local_parent_id !== null && Number(q.local_parent_id) > 0
              ? Number(q.local_parent_id)
              : null,
          sort_order: Number.isFinite(Number(q.sort_order)) ? Number(q.sort_order) : idx,
          depth: Number.isFinite(Number(q.depth)) ? Math.max(0, Math.floor(Number(q.depth))) : (q.external_id === '0' ? 0 : 1),
        }))
      : [{ external_id: '0', local_parent_id: rootParentCategoryId, sort_order: 0, depth: 0 }];

  const tailQueueNormalized: FullPullBatchQueueItem[] = Array.isArray(input.pending_tail_queue)
    ? input.pending_tail_queue.map((q, idx) => ({
        external_id: String(q.external_id ?? '0').trim() || '0',
        local_parent_id:
          q.local_parent_id !== undefined && q.local_parent_id !== null && Number(q.local_parent_id) > 0
            ? Number(q.local_parent_id)
            : null,
        sort_order: Number.isFinite(Number(q.sort_order)) ? Number(q.sort_order) : idx,
        depth: Number.isFinite(Number(q.depth)) ? Math.max(0, Math.floor(Number(q.depth))) : 1,
      }))
    : [];

  const discoveredChildren: FullPullBatchQueueItem[] = [];
  let shouldFlatFallback = false;
  let processedNodes = 0;

  // Protocol-aware optimization: for SMM or Custom REST without an explicit categories tree URL,
  // jump straight into bulk catalog pull instead of issuing a redundant /client/api/content/0 probe.
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const protocolMode = resolveCatalogProtocolMode(prov);
  if (
    !deps?.fetchContent &&
    incomingQueue.length === 1 &&
    incomingQueue[0].external_id === '0' &&
    protocolMode !== 'client_api' &&
    !cfg.categories_url
  ) {
    shouldFlatFallback = true;
    if (shouldPersistCheckpoint) {
      persistExpressFullPullCheckpoint(prov.id, {
        status: 'running',
        mode: 'flat',
        parentCategoryId: rootParentCategoryId,
        profitPercent: profitPct,
        queueItems: [],
        visitedIds: visitedIdsSnapshot,
        flatOffset: 0,
        flatTotal: 0,
        stats: mergeStatsSnapshot('flat'),
      });
    }
    return {
      ok: true,
      mode: 'switch_flat_fallback',
      discovered_children: [] as FullPullBatchQueueItem[],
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
    };
  }

  const insertCategorySubtree = (
    cat: NormalizedProviderCategory,
    localParentId: number | null,
    depthLevel: number,
    fallbackIdx: number,
    seenRecursion = new Set<string>()
  ) => {
    if (depthLevel > 14 || seenRecursion.has(cat.id)) return;
    seenRecursion.add(cat.id);
    const catSort = Number.isFinite(Number(cat.sort_order)) ? Number(cat.sort_order) : fallbackIdx;
    const savedCat = upsertClonedCategory(
      prov.id,
      cat.id,
      localParentId,
      cat.name,
      cat.name_en || cat.name,
      cat.image_url || '',
      catSort
    );
    trackCategoryStat(savedCat.created, localParentId === null, depthLevel);

    const hasInlineChildren = Array.isArray(cat.inline_categories) && cat.inline_categories.length > 0;
    const hasInlineProducts = Array.isArray(cat.inline_products) && cat.inline_products.length > 0;

    if (hasInlineProducts) {
      for (let pi = 0; pi < cat.inline_products!.length; pi += 1) {
        const status = upsertClonedProduct(prov, savedCat.id, cat.inline_products![pi], profitPct, pi);
        if (status === 'imported') productsImported += 1;
        else productsUpdated += 1;
      }
    }

    if (hasInlineChildren) {
      for (let ci = 0; ci < cat.inline_categories!.length; ci += 1) {
        insertCategorySubtree(cat.inline_categories![ci], savedCat.id, depthLevel + 1, ci, seenRecursion);
      }
    }

    // Only crawl /content/{cat.id} if no inline subtree/packages were embedded directly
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
    let content: { categories: NormalizedProviderCategory[]; products: NormalizedProviderProduct[] };
    try {
      content = await fetchContentFn(prov, node.external_id);
    } catch (err) {
      if (isProviderRateLimitError(err)) {
        const remainingQueue = [...incomingQueue.slice(nodeIdx), ...tailQueueNormalized, ...discoveredChildren];
        if (shouldPersistCheckpoint) {
          persistExpressFullPullCheckpoint(prov.id, {
            status: 'paused_rate_limit',
            mode: 'tree',
            parentCategoryId: rootParentCategoryId,
            profitPercent: profitPct,
            queueItems: remainingQueue,
            visitedIds: visitedIdsSnapshot,
            flatOffset: 0,
            flatTotal: 0,
            stats: mergeStatsSnapshot('tree', { processedNodes: Number(baseStats.processedNodes || 0) + processedNodes }),
            lastError: err.message,
            retryAfterSec: err.retryAfterSec,
          });
        }
        invalidateClientApiProductsCache();
        return {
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
        };
      }
      if (node.external_id === '0' && incomingQueue.length === 1) {
        shouldFlatFallback = true;
        break;
      }
      // Do not crash entire recursive pull when a non-root leaf category endpoint rejects or 404s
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

    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < content.categories.length; i += 1) {
        const cat = content.categories[i];
        if (cat.id === node.external_id) continue;
        insertCategorySubtree(cat, node.local_parent_id, childDepth, i);
      }

      if (content.products.length > 0) {
        const prodCatId = node.local_parent_id || ensureFallbackRootCategory();
        for (let i = 0; i < content.products.length; i += 1) {
          const item = content.products[i];
          const status = upsertClonedProduct(prov, prodCatId, item, profitPct, i);
          if (status === 'imported') productsImported += 1;
          else productsUpdated += 1;
        }
      }

      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  invalidateClientApiProductsCache();

  if (shouldPersistCheckpoint) {
    const nextCombinedQueue = [...tailQueueNormalized, ...discoveredChildren];
    const nextMode = shouldFlatFallback ? 'flat' : 'tree';
    persistExpressFullPullCheckpoint(prov.id, {
      status: !shouldFlatFallback && nextCombinedQueue.length === 0 ? 'running' : 'running',
      mode: nextMode,
      parentCategoryId: rootParentCategoryId,
      profitPercent: profitPct,
      queueItems: nextCombinedQueue,
      visitedIds: visitedIdsSnapshot,
      flatOffset: 0,
      flatTotal: 0,
      stats: mergeStatsSnapshot(nextMode, { processedNodes: Number(baseStats.processedNodes || 0) + processedNodes }),
    });
  }

  return {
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
  };
}

