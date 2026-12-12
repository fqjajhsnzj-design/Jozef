import { Router, type NextFunction, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { hashPassword, verifyPassword } from './crypto.ts';
import { db } from './db.ts';
import {
  ADMIN_PERMISSION_KEYS,
  type AdminPermissionKey,
  type AuthUser,
  DEFAULT_CARD_LAYOUT,
  DEFAULT_ORDER_MESSAGES,
  DEFAULT_SITE_LOGO_URL,
  DEFAULT_THEME_COLORS,
  DEFAULT_WELCOME_CONFIG,
  generateBase32Secret,
  getSettingsMap,
  isSafeImageOrDataUrl,
  isSafeUrl,
  isValidHexColor,
  normalizeSliderImagePosition,
  sanitizeUser,
  verifyTotpCode,
  writeProjectThemeFile,
} from './helpers.ts';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

const VALID_ICON_KEYS = new Set([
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

export function createPrompt5Router(
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void,
  requireAdmin: (req: AuthedRequest, res: Response, next: NextFunction) => void,
  requireAdminPermission: (perm: AdminPermissionKey) => (req: AuthedRequest, res: Response, next: NextFunction) => void
) {
  const router = Router();
  const upsertSetting = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );

  // ==================== 1. SOCIAL MEDIA LINKS («إدارة وسائل التواصل») ====================
  router.get('/social-links', (_req: Request, res: Response) => {
    const links = db
      .prepare('SELECT * FROM social_links WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
      .all();
    const settings = getSettingsMap();
    res.json({
      social_links: links,
      floating_social_enabled: String(settings.floating_social_enabled ?? '1') === '1',
    });
  });

  router.get(
    '/admin/social-links',
    requireAdminPermission('settings'),
    (_req: Request, res: Response) => {
      const links = db.prepare('SELECT * FROM social_links ORDER BY sort_order ASC, id ASC').all();
      const settings = getSettingsMap();
      res.json({
        social_links: links,
        floating_social_enabled: String(settings.floating_social_enabled ?? '1') === '1',
      });
    }
  );

  router.patch(
    '/admin/social-links/toggle-floating',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const enabled = Boolean(req.body?.floating_social_enabled);
      upsertSetting.run('floating_social_enabled', enabled ? '1' : '0');
      res.json({
        floating_social_enabled: enabled,
        settings: getSettingsMap(),
      });
    }
  );

  router.patch(
    '/admin/social-links/reorder',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const orderedIds = Array.isArray(req.body?.ordered_ids)
        ? req.body.ordered_ids.map(Number).filter((n: number) => n > 0)
        : [];
      if (orderedIds.length === 0) {
        res.status(400).json({ error: 'قائمة الترتيب فارغة' });
        return;
      }
      const upd = db.prepare('UPDATE social_links SET sort_order = ? WHERE id = ?');
      orderedIds.forEach((id: number, idx: number) => upd.run(idx + 1, id));
      const links = db.prepare('SELECT * FROM social_links ORDER BY sort_order ASC, id ASC').all();
      res.json({ social_links: links });
    }
  );

  router.patch(
    '/admin/social-links/:id',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM social_links WHERE id = ?').get(id) as
        | {
            id: number;
            name_ar: string;
            name_en: string;
            link_url: string;
            icon_key: string;
            sort_order: number;
            is_active: number;
          }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'القناة غير موجودة' });
        return;
      }

      const nameAr = String(req.body?.name_ar ?? existing.name_ar).trim().slice(0, 80);
      const nameEn = String(req.body?.name_en ?? existing.name_en).trim().slice(0, 80);
      const linkUrl = String(req.body?.link_url ?? existing.link_url).trim().slice(0, 300);
      const iconKeyRaw = String(req.body?.icon_key ?? existing.icon_key).trim().toLowerCase();
      const iconKey = VALID_ICON_KEYS.has(iconKeyRaw) ? iconKeyRaw : existing.icon_key;
      const sortOrder =
        req.body?.sort_order !== undefined ? Number(req.body.sort_order) : existing.sort_order;
      const isActive =
        req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;

      if (!nameAr) {
        res.status(400).json({ error: 'اسم القناة مطلوب' });
        return;
      }
      if (linkUrl && !isSafeUrl(linkUrl, false)) {
        res.status(400).json({ error: 'الرابط غير صالح (يجب أن يبدأ بـ https:// أو http://)' });
        return;
      }

      db.prepare(
        `UPDATE social_links SET name_ar = ?, name_en = ?, link_url = ?, icon_key = ?, sort_order = ?, is_active = ? WHERE id = ?`
      ).run(nameAr, nameEn || nameAr, linkUrl, iconKey, sortOrder, isActive, id);

      const updated = db.prepare('SELECT * FROM social_links ORDER BY sort_order ASC, id ASC').all();
      res.json({ social_links: updated });
    }
  );

  // ==================== 2. TWO-FACTOR AUTHENTICATION (2FA: TOTP & 4-DIGIT PIN) ====================
  router.get('/auth/2fa/status', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({
      totp_enabled: Boolean(req.user!.totp_enabled),
      pin_enabled: Boolean(req.user!.pin_enabled),
    });
  });

  router.post('/auth/2fa/totp/setup', requireAuth, async (req: AuthedRequest, res: Response) => {
    const secret = generateBase32Secret(20);
    const label = encodeURIComponent(`JOZEF CARD:${req.user!.email}`);
    const issuer = encodeURIComponent('JOZEF CARD');
    const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;

    // Generate QR Code SVG offline on our own server so the TOTP secret never leaves this host
    const qrSvg = await QRCode.toString(otpauthUrl, {
      type: 'svg',
      width: 200,
      margin: 1,
      color: { dark: '#0284C7', light: '#FFFFFF' },
    });

    db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, req.user!.id);
    res.json({
      secret,
      otpauth_url: otpauthUrl,
      qr_svg: qrSvg,
    });
  });

  router.post('/auth/2fa/totp/enable', requireAuth, (req: AuthedRequest, res: Response) => {
    const code = String(req.body?.code || '').trim();
    const row = db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(req.user!.id) as
      | { totp_secret: string }
      | undefined;
    if (!row?.totp_secret) {
      res.status(400).json({ error: 'يرجى توليد رمز Secret ورمز QR أولاً' });
      return;
    }
    if (!verifyTotpCode(row.totp_secret, code)) {
      res.status(400).json({ error: 'كود التحقق من Google Authenticator غير صحيح' });
      return;
    }
    db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(req.user!.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({ user: sanitizeUser(updated) });
  });

  router.post('/auth/2fa/totp/disable', requireAuth, (req: AuthedRequest, res: Response) => {
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = '' WHERE id = ?").run(req.user!.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({ user: sanitizeUser(updated) });
  });

  router.post('/auth/2fa/pin/enable', requireAuth, (req: AuthedRequest, res: Response) => {
    const pin = String(req.body?.pin || '').trim();
    const confirmPin = String(req.body?.confirm_pin || '').trim();
    if (!/^\d{4}$/.test(pin)) {
      res.status(400).json({ error: 'رمز PIN يجب أن يتكون من 4 أرقام بالضبط' });
      return;
    }
    if (pin !== confirmPin) {
      res.status(400).json({ error: 'رمز PIN وتأكيد PIN غير متطابقين' });
      return;
    }
    const pinHash = hashPassword(pin);
    db.prepare('UPDATE users SET pin_enabled = 1, pin_hash = ? WHERE id = ?').run(pinHash, req.user!.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({ user: sanitizeUser(updated) });
  });

  router.post('/auth/2fa/pin/disable', requireAuth, (req: AuthedRequest, res: Response) => {
    const currentPin = String(req.body?.current_pin || '').trim();
    if (req.user!.pin_enabled && req.user!.pin_hash && currentPin) {
      if (!verifyPassword(currentPin, req.user!.pin_hash)) {
        res.status(400).json({ error: 'رمز PIN الحالي غير صحيح' });
        return;
      }
    }
    db.prepare("UPDATE users SET pin_enabled = 0, pin_hash = '' WHERE id = ?").run(req.user!.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as AuthUser;
    res.json({ user: sanitizeUser(updated) });
  });

  // ==================== 3. ORDER MODAL TITLES & DEFAULT REPLIES ====================
  router.patch(
    '/admin/order-messages',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      if (req.body?.reset_defaults) {
        upsertSetting.run('order_messages_json', JSON.stringify(DEFAULT_ORDER_MESSAGES));
        res.json({ settings: getSettingsMap() });
        return;
      }

      const settings = getSettingsMap();
      const prev =
        (settings.order_messages_json as typeof DEFAULT_ORDER_MESSAGES) || DEFAULT_ORDER_MESSAGES;

      const next = {
        order_title_success: String(req.body?.order_title_success ?? prev.order_title_success)
          .trim()
          .slice(0, 140),
        order_title_processing: String(
          req.body?.order_title_processing ?? prev.order_title_processing
        )
          .trim()
          .slice(0, 140),
        order_title_failed: String(req.body?.order_title_failed ?? prev.order_title_failed)
          .trim()
          .slice(0, 140),
        default_accept_reply: String(req.body?.default_accept_reply ?? prev.default_accept_reply)
          .trim()
          .slice(0, 300),
        default_reject_reply: String(req.body?.default_reject_reply ?? prev.default_reject_reply)
          .trim()
          .slice(0, 300),
      };

      upsertSetting.run('order_messages_json', JSON.stringify(next));
      res.json({ settings: getSettingsMap() });
    }
  );

  // ==================== 4A. ORDERING MANAGER («إدارة الترتيب») ====================
  router.post(
    '/admin/ordering/save',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const target = String(req.body?.target || '').trim();
      const orderedIds = Array.isArray(req.body?.ordered_ids)
        ? req.body.ordered_ids.map(Number).filter((n: number) => n > 0)
        : [];

      if (orderedIds.length === 0) {
        res.status(400).json({ error: 'لا توجد عناصر لحفظ ترتيبها' });
        return;
      }

      const tableMap: Record<string, string> = {
        categories: 'categories',
        subcategories: 'categories',
        main: 'categories',
        products: 'products',
        payment_methods: 'payment_methods',
        sliders: 'sliders',
      };
      const tableName = tableMap[target];
      if (!tableName) {
        res.status(400).json({ error: 'نوع الترتيب غير معروف' });
        return;
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        const upd = db.prepare(`UPDATE ${tableName} SET sort_order = ? WHERE id = ?`);
        orderedIds.forEach((id: number, idx: number) => upd.run(idx + 1, id));
        db.exec('COMMIT');
        res.json({ ok: true, count: orderedIds.length });
      } catch {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        res.status(500).json({ error: 'تعذر حفظ الترتيب' });
      }
    }
  );

  // ==================== 4B. ADMIN SUB-ACCOUNTS & PERMISSIONS («حسابات الإدارة») ====================
  router.get(
    '/admin/subadmins',
    requireAdminPermission('settings'),
    (_req: Request, res: Response) => {
      const admins = db
        .prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY is_owner DESC, id ASC")
        .all() as unknown as AuthUser[];
      res.json({ admins: admins.map((a) => sanitizeUser(a)) });
    }
  );

  router.post(
    '/admin/subadmins',
    requireAdminPermission('settings'),
    (req: AuthedRequest, res: Response) => {
      const fullName = String(req.body?.full_name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const username = String(req.body?.username || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const confirmPassword = String(req.body?.confirm_password || '');
      const rawPerms = Array.isArray(req.body?.permissions) ? req.body.permissions : [];
      const permissions = rawPerms.filter((p: unknown) =>
        (ADMIN_PERMISSION_KEYS as readonly string[]).includes(String(p))
      );

      if (!fullName || !email || !username || password.length < 6) {
        res.status(400).json({ error: 'يرجى تعبئة جميع الحقول وكلمة مرور لا تقل عن 6 أحرف' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'كلمة المرور وتأكيد كلمة المرور غير متطابقتين' });
        return;
      }
      if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
        res.status(400).json({ error: 'اسم المستخدم غير صالح (أحرف إنجليزية وأرقام 3-30)' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'صيغة البريد الإلكتروني غير صحيحة' });
        return;
      }

      const exists = db
        .prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?')
        .get(email, username);
      if (exists) {
        res.status(409).json({ error: 'البريد الإلكتروني أو اسم المستخدم مسجل مسبقاً' });
        return;
      }

      const passwordHash = hashPassword(password);
      const ins = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role, is_owner, admin_permissions_json, balance_usd, preferred_currency, is_active)
           VALUES (?, ?, ?, ?, 'admin', 0, ?, 0.0, 'USD', 1)`
        )
        .run(username, email, fullName, passwordHash, JSON.stringify(permissions));

      const createdId = Number(ins.lastInsertRowid);
      db.prepare('UPDATE users SET referral_code = ? WHERE id = ?').run(`EX${createdId}REF`, createdId);
      const created = db.prepare('SELECT * FROM users WHERE id = ?').get(createdId) as unknown as AuthUser;
      res.status(201).json({ admin: sanitizeUser(created) });
    }
  );

  router.patch(
    '/admin/subadmins/:id',
    requireAdminPermission('settings'),
    (req: AuthedRequest, res: Response) => {
      const id = Number(req.params.id);
      const target = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'").get(id) as
        | AuthUser
        | undefined;
      if (!target) {
        res.status(404).json({ error: 'حساب الإدارة غير موجود' });
        return;
      }
      if (target.is_owner && !req.user!.is_owner) {
        res.status(403).json({ error: 'لا يمكن تعديل حساب مالك الموقع الأساسي' });
        return;
      }

      const permissions =
        Array.isArray(req.body?.permissions) && !target.is_owner
          ? req.body.permissions.filter((p: unknown) =>
              (ADMIN_PERMISSION_KEYS as readonly string[]).includes(String(p))
            )
          : undefined;
      const isActive =
        req.body?.is_active !== undefined && !target.is_owner
          ? req.body.is_active
            ? 1
            : 0
          : target.is_active;

      db.prepare(
        `UPDATE users SET admin_permissions_json = COALESCE(?, admin_permissions_json), is_active = ? WHERE id = ?`
      ).run(permissions ? JSON.stringify(permissions) : null, isActive, id);

      if (typeof req.body?.new_password === 'string' && req.body.new_password.length >= 6) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
          hashPassword(req.body.new_password),
          id
        );
      }

      const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as AuthUser;
      res.json({ admin: sanitizeUser(updated) });
    }
  );

  router.delete(
    '/admin/subadmins/:id',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const id = Number(req.params.id);
      const target = db.prepare("SELECT id, is_owner FROM users WHERE id = ? AND role = 'admin'").get(id) as
        | { id: number; is_owner: number }
        | undefined;
      if (!target) {
        res.status(404).json({ error: 'حساب الإدارة غير موجود' });
        return;
      }
      if (target.is_owner) {
        res.status(403).json({ error: 'لا يمكن حذف مالك المتجر الأساسي' });
        return;
      }
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      res.json({ ok: true });
    }
  );

  // ==================== 5. APPEARANCE, COLORS, CARD LAYOUT, LOGO, SLIDERS, NEWS TICKER, WELCOME ====================
  router.patch(
    '/admin/appearance',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const settings = getSettingsMap();

      if (req.body?.default_theme === 'light' || req.body?.default_theme === 'dark') {
        upsertSetting.run('default_theme', req.body.default_theme);
      }

      if (req.body?.theme_colors && typeof req.body.theme_colors === 'object') {
        const prev = (settings.theme_colors_json as Record<string, string>) || {
          ...DEFAULT_THEME_COLORS,
        };
        const nextColors: Record<string, string> = { ...DEFAULT_THEME_COLORS, ...prev };
        for (const key of Object.keys(DEFAULT_THEME_COLORS)) {
          if (req.body.theme_colors[key] !== undefined) {
            const val = String(req.body.theme_colors[key]).trim();
            if (!isValidHexColor(val)) {
              res.status(400).json({ error: `صيغة اللون غير صالحة للحقل (${key}) — استخدم #RRGGBB` });
              return;
            }
            nextColors[key] = val.toUpperCase();
          }
        }
        upsertSetting.run('theme_colors_json', JSON.stringify(nextColors));
      }

      let requestedHomeCols: number | null = null;
      if (req.body?.home_columns !== undefined) {
        const hc = Number(req.body.home_columns);
        if (![3, 4, 5].includes(hc)) {
          res.status(400).json({ error: 'عدد الأعمدة المسموح به في الصفحة الرئيسية هو 3 أو 4 أو 5 فقط' });
          return;
        }
        requestedHomeCols = hc;
        upsertSetting.run('home_columns', String(hc));
      }

      if ((req.body?.card_layout && typeof req.body.card_layout === 'object') || requestedHomeCols !== null) {
        const prev = (settings.card_layout_json as typeof DEFAULT_CARD_LAYOUT) || DEFAULT_CARD_LAYOUT;
        const incomingCatCols = req.body?.card_layout?.categories?.cols_desktop;
        const catDeskCols =
          requestedHomeCols !== null
            ? requestedHomeCols
            : Math.max(2, Math.min(6, Number(incomingCatCols ?? prev.categories.cols_desktop)));
        const nextLayout = {
          categories: {
            cols_desktop: catDeskCols,
            cols_mobile: Math.max(
              1,
              Math.min(3, Number(req.body?.card_layout?.categories?.cols_mobile ?? prev.categories.cols_mobile))
            ),
            shape:
              req.body?.card_layout?.categories?.shape === '16:9'
                ? '16:9'
                : req.body?.card_layout?.categories?.shape === '16:10'
                  ? '16:10'
                  : req.body?.card_layout?.categories?.shape === '4:3'
                    ? '4:3'
                    : req.body?.card_layout?.categories?.shape === '1:1'
                      ? '1:1'
                      : prev.categories.shape,
          },
          products: {
            cols_desktop: Math.max(
              2,
              Math.min(6, Number(req.body?.card_layout?.products?.cols_desktop ?? prev.products.cols_desktop))
            ),
            cols_mobile: Math.max(
              1,
              Math.min(3, Number(req.body?.card_layout?.products?.cols_mobile ?? prev.products.cols_mobile))
            ),
            shape:
              req.body?.card_layout?.products?.shape === '1:1'
                ? '1:1'
                : req.body?.card_layout?.products?.shape === '16:9'
                  ? '16:9'
                  : prev.products.shape,
          },
        };
        upsertSetting.run('card_layout_json', JSON.stringify(nextLayout));
        if (requestedHomeCols === null && [3, 4, 5].includes(nextLayout.categories.cols_desktop)) {
          upsertSetting.run('home_columns', String(nextLayout.categories.cols_desktop));
        }
      }

      if (typeof req.body?.site_logo_url === 'string') {
        const rawLogoUrl = req.body.site_logo_url.trim();
        const logoUrl = rawLogoUrl || DEFAULT_SITE_LOGO_URL;
        if (rawLogoUrl && !isSafeImageOrDataUrl(rawLogoUrl)) {
          res.status(400).json({ error: 'رابط اللوغو غير صالح' });
          return;
        }
        upsertSetting.run('site_logo_url', logoUrl);
      }

      if (req.body?.welcome_config && typeof req.body.welcome_config === 'object') {
        const prev = (settings.welcome_config_json as typeof DEFAULT_WELCOME_CONFIG) || DEFAULT_WELCOME_CONFIG;
        const wc = {
          enabled:
            req.body.welcome_config.enabled !== undefined
              ? Boolean(req.body.welcome_config.enabled)
              : prev.enabled,
          auto_close_sec: Math.max(
            0,
            Math.min(120, Math.floor(Number(req.body.welcome_config.auto_close_sec ?? prev.auto_close_sec)))
          ),
          content_html:
            typeof req.body.welcome_config.content_html === 'string'
              ? req.body.welcome_config.content_html.slice(0, 4000)
              : prev.content_html,
        };
        upsertSetting.run('welcome_config_json', JSON.stringify(wc));
      }

      const freshSettings = getSettingsMap();
      let fileSync: { written: boolean; config: Record<string, unknown> } = {
        written: false,
        config: {},
      };
      try {
        fileSync = writeProjectThemeFile({
          defaultTheme: freshSettings.default_theme === 'dark' ? 'dark' : 'light',
          homeColumns: Number(freshSettings.home_columns || 4),
          logoUrl: String(freshSettings.site_logo_url || DEFAULT_SITE_LOGO_URL),
          colors: (freshSettings.theme_colors_json as Record<string, string>) || DEFAULT_THEME_COLORS,
        });
      } catch (err) {
        console.warn('Could not persist theme.json to disk:', err);
      }

      res.json({
        settings: freshSettings,
        theme_config: fileSync.config,
        persisted_to_file: fileSync.written,
      });
    }
  );

  // Extended Slider PATCH (edit image, order, link, toggle active)
  router.patch('/admin/sliders/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM sliders WHERE id = ?').get(id) as
      | {
          id: number;
          title_ar: string;
          title_en: string;
          subtitle_ar: string;
          subtitle_en: string;
          image_url: string;
          image_position?: string;
          link_url: string;
          sort_order: number;
          is_active: number;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'الشريحة غير موجودة' });
      return;
    }

    const titleAr = String(req.body?.title_ar ?? existing.title_ar).trim();
    const titleEn = String(req.body?.title_en ?? existing.title_en).trim();
    const subtitleAr = String(req.body?.subtitle_ar ?? existing.subtitle_ar).trim();
    const subtitleEn = String(req.body?.subtitle_en ?? existing.subtitle_en).trim();
    const imageUrl = String(req.body?.image_url ?? existing.image_url).trim();
    const imagePosition =
      req.body?.image_position !== undefined
        ? normalizeSliderImagePosition(req.body.image_position)
        : normalizeSliderImagePosition(existing.image_position);
    const linkUrl = String(req.body?.link_url ?? existing.link_url).trim();
    const sortOrder =
      req.body?.sort_order !== undefined ? Number(req.body.sort_order) : existing.sort_order;
    const isActive =
      req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;

    if (!isSafeImageOrDataUrl(imageUrl) || (linkUrl && !isSafeUrl(linkUrl, true))) {
      res.status(400).json({ error: 'رابط الصورة أو الوجهة غير صالح' });
      return;
    }

    const finalLinkUrl = linkUrl || '#categories';
    db.prepare(
      `UPDATE sliders SET title_ar = ?, title_en = ?, subtitle_ar = ?, subtitle_en = ?, image_url = ?, image_position = ?, link_url = ?, sort_order = ?, is_active = ? WHERE id = ?`
    ).run(
      titleAr || 'JOZEF CARD',
      titleEn || titleAr || 'JOZEF CARD',
      subtitleAr,
      subtitleEn,
      imageUrl,
      imagePosition,
      finalLinkUrl,
      sortOrder,
      isActive,
      id
    );

    const updated = db.prepare('SELECT * FROM sliders WHERE id = ?').get(id);
    res.json({ slider: updated });
  });

  // News Ticker CRUD («نص شريط الأخبار»)
  router.get('/news-ticker', (_req: Request, res: Response) => {
    const items = db
      .prepare('SELECT * FROM news_ticker WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
      .all();
    res.json({ news_ticker: items });
  });

  router.get(
    '/admin/news-ticker',
    requireAdminPermission('settings'),
    (_req: Request, res: Response) => {
      const items = db.prepare('SELECT * FROM news_ticker ORDER BY sort_order ASC, id ASC').all();
      res.json({ news_ticker: items });
    }
  );

  router.post(
    '/admin/news-ticker',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const textAr = String(req.body?.text_ar || '').trim().slice(0, 300);
      const textEn = String(req.body?.text_en || textAr).trim().slice(0, 300);
      const linkUrl = String(req.body?.link_url || '').trim().slice(0, 200);
      const sortOrder = Number(req.body?.sort_order || 1);
      if (!textAr) {
        res.status(400).json({ error: 'نص الإعلان مطلوب' });
        return;
      }
      if (linkUrl && !isSafeUrl(linkUrl, true)) {
        res.status(400).json({ error: 'الرابط غير صالح' });
        return;
      }
      const ins = db
        .prepare(
          'INSERT INTO news_ticker (text_ar, text_en, link_url, sort_order, is_active) VALUES (?, ?, ?, ?, 1)'
        )
        .run(textAr, textEn, linkUrl, sortOrder);
      const created = db.prepare('SELECT * FROM news_ticker WHERE id = ?').get(Number(ins.lastInsertRowid));
      res.status(201).json({ item: created });
    }
  );

  router.patch(
    '/admin/news-ticker/:id',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM news_ticker WHERE id = ?').get(id) as
        | { id: number; text_ar: string; text_en: string; link_url: string; sort_order: number; is_active: number }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'العنصر غير موجود' });
        return;
      }
      const textAr = String(req.body?.text_ar ?? existing.text_ar).trim().slice(0, 300);
      const textEn = String(req.body?.text_en ?? existing.text_en).trim().slice(0, 300);
      const linkUrl = String(req.body?.link_url ?? existing.link_url).trim().slice(0, 200);
      const sortOrder =
        req.body?.sort_order !== undefined ? Number(req.body.sort_order) : existing.sort_order;
      const isActive =
        req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;

      if (linkUrl && !isSafeUrl(linkUrl, true)) {
        res.status(400).json({ error: 'الرابط غير صالح' });
        return;
      }
      db.prepare(
        'UPDATE news_ticker SET text_ar = ?, text_en = ?, link_url = ?, sort_order = ?, is_active = ? WHERE id = ?'
      ).run(textAr, textEn, linkUrl, sortOrder, isActive, id);
      const updated = db.prepare('SELECT * FROM news_ticker WHERE id = ?').get(id);
      res.json({ item: updated });
    }
  );

  router.delete(
    '/admin/news-ticker/:id',
    requireAdminPermission('settings'),
    (req: Request, res: Response) => {
      db.prepare('DELETE FROM news_ticker WHERE id = ?').run(Number(req.params.id));
      res.json({ ok: true });
    }
  );

  return router;
}
