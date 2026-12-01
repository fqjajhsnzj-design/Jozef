import { Router, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { generateApiToken } from './crypto.ts';
import { db } from './db.ts';
import {
  type AuthUser,
  SUPPORTED_PROVIDER_AUTH_TYPES,
  SUPPORTED_PROVIDER_TYPES,
  creditUserWalletWithDebtSettlement,
  fetchExternalProviderCatalog,
  fetchExternalProviderContent,
  fetchExternalProviderProfile,
  getDescendantCategoryIds,
  getSettingsMap,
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
import { invalidateClientApiProductsCache } from './clientApiRateLimit.ts';
import { fetchSamWallets, sanitizeDepositMethodForAdmin } from './samApi.ts';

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
         WHERE user_id IS NULL OR user_id = ?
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

  const handleFetchSamWallets = async (req: Request, res: Response) => {
    let token = String(req.body?.sam_api_token ?? req.body?.api_token ?? '').trim();
    const methodId = Number(req.body?.method_id || 0);
    if (!token && methodId > 0) {
      const existing = db.prepare('SELECT sam_api_token FROM payment_methods WHERE id = ?').get(methodId) as
        | { sam_api_token?: string }
        | undefined;
      token = String(existing?.sam_api_token || '').trim();
    }
    if (!token) {
      res.status(400).json({ error: 'يرجى إدخال رمز Sam API Token أولاً' });
      return;
    }
    try {
      const wallets = await fetchSamWallets(token);
      res.json({ ok: true, wallets });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'تعذر جلب المحافظ من Sam API' });
    }
  };

  router.post('/admin/deposit-methods/sam-wallets', requireAdmin, handleFetchSamWallets);
  router.post('/admin/payment-methods/sam-wallets', requireAdmin, handleFetchSamWallets);

  const handleCreateMethod = (req: Request, res: Response) => {
    const nameAr = String(req.body?.name_ar || '').trim();
    const nameEn = String(req.body?.name_en || nameAr).trim();
    const imageUrl = String(req.body?.image_url || '').trim();
    const descriptionAr = String(req.body?.description_ar ?? req.body?.instructions ?? '').trim().slice(0, 1500);
    const descriptionEn = String(req.body?.description_en || descriptionAr).trim().slice(0, 1500);
    const minAmountUsd = Math.max(0.01, Number(req.body?.min_amount_usd || 1));
    const rawMax = req.body?.max_amount_usd !== undefined ? Number(req.body.max_amount_usd) : 50000;
    const maxAmountUsd = Math.max(minAmountUsd, Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 50000);
    const groupAddresses = req.body?.group_addresses ? 1 : 0;
    const groupTitle = String(req.body?.group_title || '').trim();
    const addresses = Array.isArray(req.body?.addresses) ? req.body.addresses : [];
    const discountEnabled = req.body?.discount_enabled ? 1 : 0;
    const discountPercent = Math.max(0, Math.min(50, Number(req.body?.discount_percent || 0)));
    const requiredFields = normalizeDepositCustomFields(req.body?.required_fields);
    const allowedCurrencies = Array.isArray(req.body?.allowed_currencies) ? req.body.allowed_currencies : [];
    const allowedVipIds = Array.isArray(req.body?.allowed_vip_ids) ? req.body.allowed_vip_ids.map(Number) : [];
    const requiresProof = req.body?.requires_proof ? 1 : 0;
    const depositType = String(req.body?.deposit_type || 'manual').trim().toLowerCase() === 'automatic' ? 'automatic' : 'manual';
    const currencyCode = String(req.body?.currency_code || 'USD').trim().toUpperCase().slice(0, 20) || 'USD';
    const samApiToken = String(req.body?.sam_api_token || '').trim().slice(0, 500);
    const samWalletId = String(req.body?.sam_wallet_id || '').trim().slice(0, 200);
    const rawSamProv = String(req.body?.sam_provider || '').trim().toLowerCase();
    const samProvider = rawSamProv === 'shamcash' || rawSamProv === 'syriatel' ? rawSamProv : '';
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
           discount_enabled, discount_percent, required_fields_json, allowed_currencies_json,
           allowed_vip_ids_json, requires_proof, deposit_type, currency_code,
           sam_api_token, sam_wallet_id, sam_provider, sam_verify_mode, sort_order, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
    const minAmountUsd = Math.max(0.01, Number(req.body?.min_amount_usd ?? existing.min_amount_usd ?? 1));
    const maxAmountUsd =
      req.body?.max_amount_usd !== undefined
        ? Math.max(minAmountUsd, Number(req.body.max_amount_usd) || 50000)
        : Math.max(minAmountUsd, Number(existing.max_amount_usd ?? 50000));
    const groupAddresses = req.body?.group_addresses !== undefined ? (req.body.group_addresses ? 1 : 0) : Number(existing.group_addresses);
    const groupTitle = String(req.body?.group_title ?? existing.group_title).trim();
    const addressesJson = Array.isArray(req.body?.addresses) ? JSON.stringify(req.body.addresses) : String(existing.addresses_json);
    const discountEnabled = req.body?.discount_enabled !== undefined ? (req.body.discount_enabled ? 1 : 0) : Number(existing.discount_enabled);
    const discountPercent = req.body?.discount_percent !== undefined ? Math.max(0, Math.min(50, Number(req.body.discount_percent))) : Number(existing.discount_percent);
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
    const samWalletId =
      req.body?.sam_wallet_id !== undefined
        ? String(req.body.sam_wallet_id).trim().slice(0, 200)
        : String(existing.sam_wallet_id || '');
    const samProvider =
      req.body?.sam_provider !== undefined
        ? (['shamcash', 'syriatel'].includes(String(req.body.sam_provider).trim().toLowerCase())
            ? String(req.body.sam_provider).trim().toLowerCase()
            : '')
        : String(existing.sam_provider || '');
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
           addresses_json = ?, discount_enabled = ?, discount_percent = ?, required_fields_json = ?,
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

  router.post('/admin/providers', requireAdmin, (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const apiUrl = String(req.body?.api_url || '').trim();
    const apiToken = String(req.body?.api_token || '').trim();
    const providerType = normalizeProviderType(req.body?.provider_type);
    const rawAuthType = String(req.body?.auth_type || 'api_token').trim().toLowerCase();
    const authType = (SUPPORTED_PROVIDER_AUTH_TYPES as readonly string[]).includes(rawAuthType) ? rawAuthType : 'api_token';
    const authConfigJson = JSON.stringify(normalizeProviderAuthConfig(req.body?.auth_config ?? req.body?.auth_config_json));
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
    const created = db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(r.lastInsertRowid));
    res.status(201).json({ provider: created });
  });

  router.patch('/admin/providers/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'المزود غير موجود' });
      return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : String(existing.name);
    const apiUrl = req.body?.api_url !== undefined ? String(req.body.api_url).trim() : String(existing.api_url);
    const apiToken = req.body?.api_token !== undefined ? String(req.body.api_token).trim() : String(existing.api_token);
    const providerType = normalizeProviderType(
      req.body?.provider_type !== undefined ? req.body.provider_type : existing.provider_type
    );
    const rawAuthType =
      req.body?.auth_type !== undefined
        ? String(req.body.auth_type).trim().toLowerCase()
        : String(existing.auth_type || 'api_token').toLowerCase();
    const authType = (SUPPORTED_PROVIDER_AUTH_TYPES as readonly string[]).includes(rawAuthType) ? rawAuthType : 'api_token';
    const authConfigJson =
      req.body?.auth_config !== undefined || req.body?.auth_config_json !== undefined
        ? JSON.stringify(normalizeProviderAuthConfig(req.body?.auth_config ?? req.body?.auth_config_json))
        : String(existing.auth_config_json || '{}');
    const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : Number(existing.is_active);
    const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes);

    if (isDummyProvider({ name, api_url: apiUrl }) || !isSafeExternalApiUrl(apiUrl)) {
      res.status(400).json({ error: 'رابط المزوّد غير صالح' });
      return;
    }

    db.prepare(
      'UPDATE providers SET name = ?, api_url = ?, api_token = ?, provider_type = ?, auth_type = ?, auth_config_json = ?, is_active = ?, notes = ? WHERE id = ?'
    ).run(name, apiUrl, apiToken, providerType, authType, authConfigJson, isActive, notes, id);
    const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(id);
    res.json({ provider: updated });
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

  // 0) Fetch account profile/balance from selected provider via /client/api/profile and persist snapshot
  router.post('/admin/providers/:id/fetch-profile', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | { id: number; name: string; api_url: string; api_token: string; is_active: number }
      | undefined;

    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }

    const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
    try {
      const profile = await fetchExternalProviderProfile(prov);
      db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
        JSON.stringify(profile),
        profile.fetched_at,
        prov.id
      );
      const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(prov.id);
      res.json({ ok: true, profile, provider: updated });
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
      const updated = db.prepare('SELECT * FROM providers WHERE id = ?').get(prov.id);
      res.status(502).json({ error: errMsg, profile: failedProfile, provider: updated });
    }
  });

  // 1a) Fetch Zein Store / client API content tree (/client/api/content/{id})
  router.post('/admin/providers/:id/fetch-content', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | { id: number; name: string; api_url: string; api_token: string; is_active: number }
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
      res.status(502).json({ error: (err as Error).message || 'تعذر جلب التصنيفات والمحتوى من المزوّد' });
    }
  });

  // 1) Fetch catalog from selected provider with optional keyword search (returns ALL items, available + unavailable)
  router.post('/admin/providers/:id/fetch-products', requireAdmin, async (req: AuthedRequest, res: Response) => {
    const providerId = Number(req.params.id || 0);
    const prov = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as
      | { id: number; name: string; api_url: string; api_token: string; is_active: number }
      | undefined;

    if (!prov) {
      res.status(404).json({ error: 'المزوّد غير موجود' });
      return;
    }

    try {
      const productsId = req.body?.products_id ? String(req.body.products_id).trim() : '';
      const baseOnly = Boolean(req.body?.base);
      const catalog = await fetchExternalProviderCatalog(prov, { productsId, baseOnly });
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
        `INSERT INTO products (category_id, name_ar, name_en, description_ar, description_en, price_usd, cost_usd, product_type, provider_name, provider_id, provider_product_code, provider_product_type, qty_values_json, parent_external_id, image_url, min_qty, max_qty, required_fields_json, is_visible, is_available, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
      );
      const updateStmt = db.prepare(
        `UPDATE products
         SET name_ar = ?, name_en = ?, description_ar = ?, description_en = ?, price_usd = ?, cost_usd = ?,
             provider_name = ?, provider_product_type = ?, qty_values_json = ?, parent_external_id = ?,
             min_qty = ?, max_qty = ?, required_fields_json = ?, is_available = ?
         WHERE id = ?`
      );
      const fetchOneStmt = db.prepare('SELECT * FROM products WHERE id = ?');

      for (const rawItem of items) {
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
        const minQty = Math.max(1, Math.floor(Number(item.min_qty || 1) || 1));
        const maxQty = Math.max(minQty, Math.floor(Number(item.max_qty || 100) || 100));
        let qtyValuesJson = String(item.qty_values_json || '').trim();
        if (!qtyValuesJson && Object.prototype.hasOwnProperty.call(item, 'qty_values')) {
          qtyValuesJson = item.qty_values === null ? 'null' : JSON.stringify(item.qty_values);
        }
        const providerProductType = String(item.provider_product_type ?? item.product_type ?? '').trim().slice(0, 60);
        const parentExternalId = String(item.parent_external_id ?? item.parent_id ?? '').trim().slice(0, 120);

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

        updateProdStmt.run(costUsd, sellUsd, isAvail, remote.min_qty, remote.max_qty, qvJson, qvJson, pType, pType, prod.id);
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
