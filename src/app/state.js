import { registerDynamicCurrencies } from './i18n.js';
import { clearOrderDispatchedToast } from './components/TransientOrderToast.js';
import { compressImageToWebp, formatFileSize } from './imageUtils.js';
import { prefetchPriorityImages } from './media.js';
import {
  DEFAULT_LOGO_URL,
  DEFAULT_PROJECT_THEME,
  DEFAULT_THEME_COLORS,
  applyDynamicThemeCssVars,
  isValidHexColor,
} from './themeConfig.js';

// Central Vanilla JS reactive state store
// Security: Session token is held strictly in JS memory (never in localStorage/sessionStorage).

const listeners = new Set();

export const ENV_VITE_GOOGLE_CLIENT_ID = String(
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GOOGLE_CLIENT_ID) || ''
).trim();

export const DEFAULT_GOOGLE_CLIENT_ID =
  ENV_VITE_GOOGLE_CLIENT_ID ||
  '54214085272-ufcp0f8mlci7ihf12d7tq5e8rrd3hlco.apps.googleusercontent.com';

function readUiPref(key, fallback) {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeUiPref(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export const SITE_LOGO_CACHE_KEY = 'jozef_site_logo_url';

export function getCachedSiteLogoUrl() {
  return readUiPref(SITE_LOGO_CACHE_KEY, '');
}

export function cacheSiteLogoUrl(url) {
  const cleaned = typeof url === 'string' ? url.trim() : '';
  try {
    if (cleaned) {
      window.localStorage.setItem(SITE_LOGO_CACHE_KEY, cleaned);
    } else {
      window.localStorage.removeItem(SITE_LOGO_CACHE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function detectInitialRoute() {
  try {
    const p = window.location.pathname.replace(/\/+$/, '').toLowerCase();
    if (p === '/api-docs' || p === '/api-docs.html') return 'api-docs';
  } catch {
    // ignore
  }
  return 'store';
}

export const state = {
  initialized: false,
  loadingCount: 1, // starts at 1 for initial bootstrap spinner
  authToken: null, // in-memory Bearer token only
  user: null,
  settings: {
    store_name: 'JOZEF CARD',
    exchange_rates: { USD: 1, SYP: 13500, SAR: 3.75, YER: 535, AED: 3.67, EGP: 49.5 },
    telegram_support_url: 'https://t.me/jozefcard_support',
    about_ar:
      'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.\nنوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.\n\nتأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.\n\nنضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.\n\nشكراً لثقتك بـ Jozef card!',
    about_en:
      'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.\nWe provide the best prices, instant delivery, and 24/7 support.\n\nOur store was founded to be your #1 destination for all gaming and app enthusiasts.\n\nWe guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.\n\nThank you for trusting Jozef card!',
    terms_ar:
      '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.\n2. تأكد من صحة بياناتك قبل إتمام الطلب.\n3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.\n4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.\n5. الأسعار قابلة للتغيير حسب العروض.\n6. استخدام المتجر يعني الموافقة على جميع الشروط.\n\nللاستفسار: @jozef_card7 على تيليجرام.',
    terms_en:
      '1. All products are digital and delivered instantly after payment.\n2. Please verify your details before completing your order.\n3. If there is any issue with a product, please contact support within 24 hours.\n4. Refunds are not issued after delivery unless a technical fault is proven.\n5. Prices are subject to change depending on offers.\n6. Using the store means agreeing to all terms.\n\nFor inquiries: @jozef_card7 on Telegram.',
    payment_methods: [],
    default_theme: DEFAULT_PROJECT_THEME.defaultTheme || 'light',
    home_columns: DEFAULT_PROJECT_THEME.homeColumns || 4,
    site_logo_url: getCachedSiteLogoUrl() || DEFAULT_PROJECT_THEME.logoUrl || DEFAULT_LOGO_URL,
    theme_colors_json: { ...DEFAULT_THEME_COLORS },
    google_client_id: DEFAULT_GOOGLE_CLIENT_ID,
    r2_public_url: '',
  },
  sliders: [],
  categories: [],
  products: [],
  currencies: [],
  paymentMethods: [],
  depositMethods: [],
  userDeposits: [],
  vipTiers: [],
  unreadNotificationsCount: 0,
  userNotifications: [],
  userReferrals: { referral_code: '', total_commission_usd: 0, referrals: [] },
  agents: [],
  orders: [],
  transactions: [],
  walletSummary: {
    current_balance_usd: 0,
    total_purchases_usd: 0,
    total_incoming_usd: 0,
    debit_balance_usd: 0,
  },
  selectedOrder: null,
  expandedPaymentIds: [],
  walletFilter: { from: '', to: '', type: 'all' },
  ordersFilter: { from: '', to: '', search: '', status: 'all' },
  adminOverview: null,
  adminOrders: [],
  adminDisputes: [],
  adminRecharges: [],
  adminDeposits: [],
  adminUsers: [],
  adminSliders: [],
  adminProducts: [],
  adminStock: [],
  adminPaymentMethods: [],
  adminRechargesFilter: { status: 'all', search: '' },
  selectedAdminRecharge: null,
  adminStoreCards: [],
  adminVipTiers: [],
  adminVipRates: [],
  adminCurrencies: [],
  adminProfits: { summary: null, rows: [] },
  adminProfitsFilter: { from: '', to: '', q: '' },
  adminUsersExtended: [],
  adminUsersFilter: { sort: 'newest', q: '' },
  selectedAdminUserModal: null,
  adminDebitUsers: [],
  adminTopSpenders: [],
  adminSpendersFilter: { sort: 'spent', period: 'all', vip_tier_id: 0, q: '' },
  selectedSpenderModal: null,
  adminAgents: [],
  adminReferrals: { commission_percent: 2, referrals: [] },
  adminNotifications: [],
  adminApiClients: { summary: { clients_count: 0, total_orders: 0, total_amount_usd: 0 }, clients: [] },
  adminApiClientsSearch: '',
  adminProviders: [],

  // Prompt 5 slices
  socialLinks: [],
  newsTicker: [],
  floatingSocialEnabled: true,
  floatingSocialOpen: false,
  welcomeShownThisSession: false,
  adminSocialLinks: [],
  adminNewsTicker: [],
  adminSubadmins: [],
  adminSmartAlerts: {
    config: null,
    summary: { sent_24h: 0, failed_24h: 0, stale_pending_orders: 0 },
    logs: [],
  },
  adminAutoDepositSandbox: {
    config: { enabled: false, env_forced: false, env_locked: false, is_production: false, updated_at: '' },
    stats: {
      test_deposits_count: 0,
      test_wallet_tx_count: 0,
      test_locks_count: 0,
      total_sandbox_balance_usd: 0,
      test_runs_count: 0,
    },
    test_runs: [],
    payment_methods: [],
    users: [],
    recent_test_deposits: [],
    lastReport: null,
    samLiveReport: null,
    lastSimResult: null,
    selectedRunId: null,
  },
  orderCooldownMap: new Map(),
  userTelegramInfo: null,

  adminTab: 'overview',
  adminOrdersFilter: { status: 'all', search: '' },
  adminCategoriesSearch: '',
  adminProductsFilter: { categoryId: 'all', type: 'all', provider: 'all', search: '' },
  selectedBulkProductIds: [],
  editingProduct: null,
  editingCategory: null,
  selectedAdminOrder: null,
  selectedStockProductId: null,
  userDisputes: [],

  // Navigation & UI
  route: detectInitialRoute(), // 'store' | 'login' | 'register' | 'category' | 'product' | 'orders' | 'order-details' | 'recharge' | 'recharge-method' | 'wallet' | 'payments' | 'notifications' | 'agents' | 'referrals' | 'admin' | 'api-docs'
  selectedCategoryId: null,
  selectedSubcategoryId: null,
  selectedProduct: null,
  selectedDepositMethodKey: null,
  searchQuery: '',
  sidebarOpen: false,
  currencyPickerOpen: false,
  adminSidebarOpen: false,
  adminSidebarCollapsed: false,
  modal: null, // null | { type: 'about' | 'terms' | 'api-token' | 'order-receipt', data?: any }
  toast: null, // null | { type: 'success' | 'error', text: string }

  // Preferences
  lang: readUiPref('extra_lang', 'ar'),
  theme: (() => {
    const v4 = readUiPref('extra_theme_v4', '');
    if (v4 === 'light' || v4 === 'dark') return v4;
    return DEFAULT_PROJECT_THEME.defaultTheme || 'light';
  })(),
  currency: readUiPref('extra_currency', 'USD'),
};

export function normalizeSupportCopy(value) {
  if (typeof value !== 'string' || !/samer_support/i.test(value)) return value;
  return value.replace(/@?samer_support/gi, (m) =>
    m.startsWith('@') ? '@jozef_card7' : 'jozef_card7'
  );
}

export function normalizeSettingsCopy(rawSettings) {
  if (!rawSettings || typeof rawSettings !== 'object') return rawSettings;
  const next = { ...rawSettings };
  for (const key of ['terms_ar', 'terms_en', 'about_ar', 'about_en', 'telegram_support_url']) {
    if (typeof next[key] === 'string') {
      next[key] = normalizeSupportCopy(next[key]);
    }
  }
  return next;
}

function sanitizeLocalStorageSupportHandles() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      const val = window.localStorage.getItem(k);
      if (typeof val === 'string' && /samer_support/i.test(val)) {
        window.localStorage.setItem(k, normalizeSupportCopy(val));
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify() {
  for (const fn of listeners) {
    fn(state);
  }
}

export function setState(patch) {
  Object.assign(state, patch);
  notify();
}

export function isValidHex(c) {
  return isValidHexColor(c);
}

export function syncDocumentBranding() {
  if (typeof document === 'undefined') return;
  const storeName = String(state.settings?.store_name || 'JOZEF CARD').trim() || 'JOZEF CARD';
  const subtitle = state.lang === 'ar' ? 'المتجر الرقمي المتكامل' : 'Digital Store';
  const fullTitle = `${storeName} — ${subtitle}`;
  if (document.title !== fullTitle) {
    document.title = fullTitle;
  }
  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) ogTitle.setAttribute('content', fullTitle);
  const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (appleTitle) appleTitle.setAttribute('content', storeName);
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', state.theme === 'light' ? '#FFFFFF' : '#05070B');
  }
}

export function applyThemeColors() {
  applyDynamicThemeCssVars(state.settings);
  syncDocumentBranding();
}

export function userHasPerm(perm) {
  const u = state.user;
  if (!u || u.role !== 'admin') return false;
  if (u.is_owner) return true;
  if (!perm) return true;
  return Array.isArray(u.admin_permissions) && u.admin_permissions.includes(perm);
}

export function applyDocumentPreferences() {
  const html = document.documentElement;
  html.lang = state.lang;
  html.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
  if (state.theme === 'dark') {
    html.classList.add('dark');
  } else {
    html.classList.remove('dark');
  }
  applyThemeColors();
}

export function toggleTheme() {
  const next = state.theme === 'dark' ? 'light' : 'dark';
  state.theme = next;
  writeUiPref('extra_theme_v4', next);
  applyDocumentPreferences();
  notify();
}

export function toggleLanguage() {
  const next = state.lang === 'ar' ? 'en' : 'ar';
  state.lang = next;
  writeUiPref('extra_lang', next);
  applyDocumentPreferences();
  notify();
}

export async function setCurrency(currencyCode) {
  state.currency = currencyCode;
  writeUiPref('extra_currency', currencyCode);
  notify();
  if (state.user) {
    try {
      await apiFetch('/api/user/currency', {
        method: 'PATCH',
        body: { currency: currencyCode },
        silent: true,
      });
    } catch {
      // non-fatal
    }
  }
}

let toastTimer = null;
export function showToast(text, type = 'success') {
  if (toastTimer) clearTimeout(toastTimer);
  setState({ toast: { text, type } });
  toastTimer = setTimeout(() => {
    setState({ toast: null });
  }, 4200);
}

export async function apiFetch(url, options = {}) {
  const { method = 'GET', body, silent = false } = options;
  if (!silent) {
    setState({ loadingCount: state.loadingCount + 1 });
  }
  try {
    const headers = {
      'X-Requested-With': 'JosefCard',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (state.authToken) {
      headers['Authorization'] = `Bearer ${state.authToken}`;
    }

    const res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || `Request failed (${res.status})`);
      error.code = data.sam_code || data.code || '';
      error.samStatus = data.sam_status || res.status;
      error.samMessage = data.sam_message || '';
      error.upstreamMessage = data.upstream_message || '';
      error.endpoint = data.endpoint || '';
      error.data = data;
      error.status = res.status;
      throw error;
    }
    return data;
  } finally {
    if (!silent) {
      setState({ loadingCount: Math.max(0, state.loadingCount - 1) });
    }
  }
}

export async function uploadCompressedImageData(compressedOrDataUrl, options = {}) {
  const isObj = typeof compressedOrDataUrl === 'object' && compressedOrDataUrl !== null;
  const dataUrl = isObj ? compressedOrDataUrl.dataUrl : String(compressedOrDataUrl || '');
  if (!dataUrl) {
    throw new Error('No compressed image data provided');
  }

  const res = await apiFetch('/api/uploads', {
    method: 'POST',
    body: { data_url: dataUrl },
    silent: Boolean(options.silent),
  });

  const beforeLabel = isObj
    ? compressedOrDataUrl.beforeLabel || formatFileSize(compressedOrDataUrl.originalSize)
    : '';
  const afterLabel = isObj
    ? compressedOrDataUrl.afterLabel || formatFileSize(compressedOrDataUrl.compressedSize)
    : '';

  const info = {
    ...(isObj ? compressedOrDataUrl : {}),
    url: res.url,
    beforeLabel,
    afterLabel,
    summaryAr: isObj
      ? compressedOrDataUrl.summaryAr
      : `تم رفع الصورة المضغوطة (${res.size ? formatFileSize(res.size) : 'WebP'})`,
    summaryEn: isObj
      ? compressedOrDataUrl.summaryEn
      : `Uploaded compressed image (${res.size ? formatFileSize(res.size) : 'WebP'})`,
  };

  if (typeof options.onCompressed === 'function') {
    options.onCompressed(info);
  }
  state.lastUploadStats = info;
  return res.url;
}

export async function uploadImageFile(file, options = {}) {
  if (!file) {
    throw new Error('No file selected');
  }
  const compressed = await compressImageToWebp(file, {
    mode: options.mode || 'card',
    maxWidth: options.maxWidth,
    maxHeight: options.maxHeight,
    quality: options.quality,
  });
  return uploadCompressedImageData(compressed, options);
}

export async function bootstrapApp() {
  sanitizeLocalStorageSupportHandles();
  applyDocumentPreferences();
  try {
    const data = await apiFetch('/api/bootstrap', { silent: true });
    const rawSettings = normalizeSettingsCopy(data.settings || state.settings);
    state.settings = {
      ...rawSettings,
      site_logo_url:
        String(rawSettings?.site_logo_url || '').trim() ||
        DEFAULT_PROJECT_THEME.logoUrl ||
        DEFAULT_LOGO_URL,
    };
    if (!String(state.settings?.google_client_id || '').trim()) {
      state.settings.google_client_id = DEFAULT_GOOGLE_CLIENT_ID;
    }
    cacheSiteLogoUrl(state.settings.site_logo_url);
    state.sliders = data.sliders || [];
    state.categories = data.categories || [];
    state.currencies = data.currencies || [];
    registerDynamicCurrencies(state.currencies);
    state.paymentMethods = data.payment_methods || [];
    state.depositMethods = data.deposit_methods || data.payment_methods || [];
    state.vipTiers = data.vip_tiers || [];
    state.socialLinks = data.social_links || [];
    state.newsTicker = data.news_ticker || [];
    state.floatingSocialEnabled =
      data.floating_social_enabled !== undefined
        ? Boolean(data.floating_social_enabled)
        : String(state.settings?.floating_social_enabled ?? '1') === '1';
    state.unreadNotificationsCount = Number(data.unread_notifications_count || 0);
    state.user = data.user || null;

    // Apply store default theme for visitors without a saved manual choice
    let hasManualTheme = false;
    try {
      const savedTheme = window.localStorage.getItem('extra_theme_v4');
      hasManualTheme = savedTheme === 'light' || savedTheme === 'dark';
    } catch {
      hasManualTheme = false;
    }
    if (!hasManualTheme && (state.settings?.default_theme === 'dark' || state.settings?.default_theme === 'light')) {
      state.theme = state.settings.default_theme;
    }
    applyDocumentPreferences();

    if (data.user?.preferred_currency && state.settings.exchange_rates?.[data.user.preferred_currency]) {
      state.currency = data.user.preferred_currency;
    }

    // Preload priority slider + top categories media via Cloudflare R2 CDN edge
    prefetchPriorityImages([
      ...(state.sliders || []).slice(0, 2).map((s) => s.image_url),
      ...(state.categories || []).filter((c) => !c.parent_id).slice(0, 5).map((c) => c.image_url),
    ]);

    const prodData = await apiFetch('/api/products', { silent: true }).catch(() => null);
    if (Array.isArray(prodData?.products)) {
      state.products = prodData.products;
    }
  } catch (err) {
    console.error('Bootstrap error:', err);
  } finally {
    state.initialized = true;
    state.loadingCount = Math.max(0, state.loadingCount - 1);
    notify();
  }
}

export async function navigate(route, extra = {}) {
  clearOrderDispatchedToast();
  state.sidebarOpen = false;
  state.adminSidebarOpen = false;
  state.route = route;
  try {
    const curPath = window.location.pathname.replace(/\/+$/, '').toLowerCase();
    if (route === 'api-docs' && curPath !== '/api-docs') {
      window.history.replaceState(null, '', '/api-docs');
    } else if (route !== 'api-docs' && (curPath === '/api-docs' || curPath === '/api-docs.html')) {
      window.history.replaceState(null, '', '/');
    }
  } catch {
    // ignore history errors in sandboxed iframes
  }
  if (extra.categoryId !== undefined) state.selectedCategoryId = extra.categoryId;
  if (extra.subcategoryId !== undefined) state.selectedSubcategoryId = extra.subcategoryId;
  if (extra.product !== undefined) state.selectedProduct = extra.product;
  if (extra.order !== undefined) state.selectedOrder = extra.order;
  else if (route !== 'order-details') state.selectedOrder = null;
  if (extra.depositMethodKey !== undefined) {
    state.selectedDepositMethodKey = extra.depositMethodKey;
  } else if (route !== 'recharge-method') {
    state.selectedDepositMethodKey = null;
  }
  notify();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  if (route === 'orders' && state.user) {
    try {
      const [ordData, dispData] = await Promise.all([
        apiFetch('/api/orders'),
        apiFetch('/api/disputes', { silent: true }),
      ]);
      setState({
        orders: ordData.orders || [],
        userDisputes: dispData.disputes || [],
        ...(ordData.user ? { user: ordData.user } : {}),
      });
    } catch (e) {
      showToast(e.message, 'error');
    }
  } else if (route === 'order-details' && state.user && (extra.order?.id || state.selectedOrder?.id)) {
    const targetId = Number(extra.order?.id || state.selectedOrder?.id);
    try {
      const detail = await apiFetch(`/api/orders/${targetId}`, { silent: true });
      if (detail?.order && Number(state.selectedOrder?.id) === targetId) {
        setState({
          selectedOrder: detail.order,
          ...(detail.user ? { user: detail.user } : {}),
        });
      }
    } catch {
      // ignore background refresh error
    }
  } else if ((route === 'wallet' || route === 'recharge' || route === 'payments') && state.user) {
    try {
      const [me, tx, depRes, boot] = await Promise.all([
        apiFetch('/api/auth/me', { silent: true }).catch(() => ({ user: state.user })),
        apiFetch('/api/wallet/transactions', { silent: true }).catch(() => ({
          transactions: state.transactions,
          summary: state.walletSummary,
        })),
        apiFetch('/api/deposits', { silent: true }).catch(() => ({ deposits: state.userDeposits })),
        apiFetch('/api/bootstrap', { silent: true }).catch(() => ({})),
      ]);
      setState({
        user: me?.user || state.user,
        transactions: tx?.transactions || state.transactions,
        userDeposits: depRes?.deposits || state.userDeposits,
        walletSummary: tx?.summary || state.walletSummary,
        paymentMethods: boot?.payment_methods || state.paymentMethods,
        depositMethods: boot?.deposit_methods || boot?.payment_methods || state.depositMethods,
      });
    } catch {
      // background refresh errors on wallet/recharge open are silently ignored
    }
  } else if (
    route === 'recharge-method' &&
    state.user &&
    state.depositMethods.length === 0 &&
    state.paymentMethods.length === 0
  ) {
    try {
      const boot = await apiFetch('/api/bootstrap', { silent: true });
      setState({
        paymentMethods: boot.payment_methods || state.paymentMethods,
        depositMethods: boot.deposit_methods || boot.payment_methods || state.depositMethods,
      });
    } catch {
      // ignore background refresh error
    }
  } else if (route === 'notifications' && state.user) {
    try {
      const [n, tg] = await Promise.all([
        apiFetch('/api/notifications'),
        apiFetch('/api/user/telegram', { silent: true }).catch(() => null),
      ]);
      const notifs = n.notifications || [];
      setState({
        userNotifications: notifs,
        unreadNotificationsCount: notifs.filter((item) => !item.is_read).length,
        ...(tg ? { userTelegramInfo: tg } : {}),
      });
    } catch (e) {
      showToast(e.message, 'error');
    }
  } else if (route === 'agents') {
    try {
      const a = await apiFetch('/api/agents');
      setState({ agents: a.agents || [] });
    } catch (e) {
      showToast(e.message, 'error');
    }
  } else if (route === 'referrals' && state.user) {
    try {
      const r = await apiFetch('/api/referrals');
      setState({ userReferrals: r });
    } catch (e) {
      showToast(e.message, 'error');
    }
  } else if (route === 'admin' && state.user?.role === 'admin') {
    await loadAdminData();
  }
}

export async function loadAdminData() {
  if (state.user?.role !== 'admin') return;
  try {
    const pf = state.adminProfitsFilter || {};
    const pfParams = new URLSearchParams();
    if (pf.from) pfParams.set('from', pf.from);
    if (pf.to) pfParams.set('to', pf.to);
    if (pf.q) pfParams.set('q', pf.q);

    const uf = state.adminUsersFilter || {};
    const ufParams = new URLSearchParams();
    if (uf.sort) ufParams.set('sort', uf.sort);
    if (uf.q) ufParams.set('q', uf.q);

    const sf = state.adminSpendersFilter || {};
    const sfParams = new URLSearchParams();
    if (sf.sort) sfParams.set('sort', sf.sort);
    if (sf.period) sfParams.set('period', sf.period);
    if (sf.vip_tier_id) sfParams.set('vip_tier_id', String(sf.vip_tier_id));
    if (sf.q) sfParams.set('q', sf.q);

    const acSearch = state.adminApiClientsSearch
      ? `?q=${encodeURIComponent(state.adminApiClientsSearch)}`
      : '';

    const safeGet = async (perm, url, fallback = {}) => {
      if (perm && !userHasPerm(perm)) return fallback;
      try {
        return await apiFetch(url, { silent: true });
      } catch {
        return fallback;
      }
    };

    const [
      ov,
      ord,
      disp,
      rech,
      admDep,
      usr,
      sld,
      prod,
      admProd,
      cat,
      stk,
      pMethods,
      sCards,
      vTiers,
      vRates,
      curr,
      prof,
      usrExt,
      debUsr,
      topSp,
      agnt,
      refs,
      notifs,
      apiCl,
      provs,
      socLinks,
      nTicker,
      subAdms,
      smartAlrt,
      adSandbox,
      bootFresh,
    ] = await Promise.all([
      safeGet('analytics', '/api/admin/overview', { stats: null }),
      safeGet('orders', '/api/admin/orders', { orders: [] }),
      safeGet('orders', '/api/admin/disputes', { disputes: [] }),
      safeGet('finance', '/api/admin/recharges', { recharges: [] }),
      safeGet('finance', '/api/admin/deposits', { deposits: [] }),
      safeGet('users', '/api/admin/users', { users: [] }),
      safeGet('settings', '/api/admin/sliders', { sliders: [] }),
      apiFetch('/api/products', { silent: true }).catch(() => null),
      safeGet('catalog', '/api/admin/products', null),
      apiFetch('/api/categories', { silent: true }).catch(() => null),
      safeGet('catalog', '/api/admin/stock', { stock: [] }),
      safeGet('finance', '/api/admin/payment-methods', { payment_methods: [] }),
      safeGet('finance', '/api/admin/store-cards', { store_cards: [] }),
      safeGet('catalog', '/api/admin/vip-tiers', { vip_tiers: [] }),
      safeGet('catalog', '/api/admin/vip-products', { vip_rates: [] }),
      safeGet('catalog', '/api/admin/currencies', { currencies: state.currencies }),
      safeGet('finance', `/api/admin/profits?${pfParams.toString()}`, { summary: null, rows: [] }),
      safeGet('users', `/api/admin/users/extended?${ufParams.toString()}`, { users: [] }),
      safeGet('users', '/api/admin/debit-users', { debit_users: [] }),
      safeGet('users', `/api/admin/top-spenders?${sfParams.toString()}`, { spenders: [] }),
      safeGet('users', '/api/admin/agents', { agents: [] }),
      safeGet('users', '/api/admin/referrals', { commission_percent: 2, referrals: [] }),
      safeGet('users', '/api/admin/notifications', { notifications: [] }),
      safeGet('integrations', `/api/admin/api-clients${acSearch}`, {
        summary: { clients_count: 0, total_orders: 0, total_amount_usd: 0 },
        clients: [],
      }),
      safeGet('integrations', '/api/admin/providers', { providers: [] }),
      safeGet('settings', '/api/admin/social-links', { social_links: [], floating_social_enabled: state.floatingSocialEnabled }),
      safeGet('settings', '/api/admin/news-ticker', { news_ticker: [] }),
      safeGet('settings', '/api/admin/subadmins', { admins: [] }),
      safeGet('settings', '/api/admin/smart-alerts', {
        config: null,
        summary: { sent_24h: 0, failed_24h: 0, stale_pending_orders: 0 },
        logs: [],
      }),
      safeGet('finance', '/api/admin/auto-deposit-sandbox', {
        config: { enabled: false, env_forced: false, env_locked: false, is_production: false, updated_at: '' },
        stats: {
          test_deposits_count: 0,
          test_wallet_tx_count: 0,
          test_locks_count: 0,
          total_sandbox_balance_usd: 0,
          test_runs_count: 0,
        },
        test_runs: [],
        payment_methods: [],
        users: [],
        recent_test_deposits: [],
      }),
      apiFetch('/api/bootstrap', { silent: true }).catch(() => null),
    ]);

    const allCurrencies = curr.currencies || [];
    registerDynamicCurrencies(allCurrencies);
    const visibleCurrencies = allCurrencies.filter((c) => !c.is_hidden);
    const syncedRates = { ...(state.settings.exchange_rates || {}), USD: 1 };
    for (const c of allCurrencies) {
      syncedRates[c.code] = Number(c.rate_per_usd || 1);
    }

    const latestSettings = normalizeSettingsCopy(bootFresh?.settings || state.settings);
    setState({
      adminOverview: ov.stats,
      adminOrders: ord.orders || [],
      adminDisputes: disp.disputes || [],
      adminRecharges: rech.recharges || [],
      adminDeposits: admDep.deposits || [],
      adminUsers: usr.users || [],
      adminSliders: sld.sliders || [],
      sliders: bootFresh?.sliders || (sld.sliders || []).filter((s) => s.is_active),
      products: Array.isArray(prod?.products) ? prod.products : state.products,
      adminProducts: Array.isArray(admProd?.products) ? admProd.products : state.adminProducts,
      categories: Array.isArray(cat?.categories) ? cat.categories : state.categories,
      adminStock: stk.stock || [],
      adminPaymentMethods: pMethods.payment_methods || [],
      paymentMethods: bootFresh?.payment_methods || pMethods.payment_methods || [],
      depositMethods: bootFresh?.deposit_methods || bootFresh?.payment_methods || pMethods.deposit_methods || pMethods.payment_methods || [],
      adminStoreCards: sCards.store_cards || [],
      adminVipTiers: vTiers.vip_tiers || [],
      vipTiers: (vTiers.vip_tiers || []).filter((v) => !v.is_hidden),
      adminVipRates: vRates.vip_rates || [],
      adminCurrencies: allCurrencies,
      currencies: visibleCurrencies,
      settings: { ...latestSettings, exchange_rates: syncedRates },
      adminProfits: { summary: prof.summary || null, rows: prof.rows || [] },
      adminUsersExtended: usrExt.users || [],
      adminDebitUsers: debUsr.debit_users || [],
      adminTopSpenders: topSp.spenders || [],
      adminAgents: agnt.agents || [],
      adminReferrals: {
        commission_percent: Number(refs.commission_percent ?? 2),
        referrals: refs.referrals || [],
      },
      adminNotifications: notifs.notifications || [],
      adminApiClients: {
        summary: apiCl.summary || { clients_count: 0, total_orders: 0, total_amount_usd: 0 },
        clients: apiCl.clients || [],
      },
      adminProviders: provs.providers || [],
      adminSocialLinks: socLinks.social_links || [],
      socialLinks: bootFresh?.social_links || (socLinks.social_links || []).filter((l) => l.is_active),
      floatingSocialEnabled:
        socLinks.floating_social_enabled !== undefined
          ? Boolean(socLinks.floating_social_enabled)
          : state.floatingSocialEnabled,
      adminNewsTicker: nTicker.news_ticker || [],
      newsTicker: bootFresh?.news_ticker || (nTicker.news_ticker || []).filter((n) => n.is_active),
      adminSubadmins: subAdms.admins || [],
      adminSmartAlerts: {
        config: smartAlrt?.config || null,
        summary: smartAlrt?.summary || { sent_24h: 0, failed_24h: 0, stale_pending_orders: 0 },
        logs: smartAlrt?.logs || [],
      },
      adminAutoDepositSandbox: {
        ...state.adminAutoDepositSandbox,
        config: adSandbox?.config || state.adminAutoDepositSandbox.config,
        stats: adSandbox?.stats || state.adminAutoDepositSandbox.stats,
        test_runs: Array.isArray(adSandbox?.test_runs) ? adSandbox.test_runs : [],
        payment_methods: Array.isArray(adSandbox?.payment_methods) ? adSandbox.payment_methods : [],
        users: Array.isArray(adSandbox?.users) ? adSandbox.users : [],
        recent_test_deposits: Array.isArray(adSandbox?.recent_test_deposits) ? adSandbox.recent_test_deposits : [],
      },
    });
    const effectiveLogo =
      String(latestSettings?.site_logo_url || '').trim() ||
      DEFAULT_PROJECT_THEME.logoUrl ||
      DEFAULT_LOGO_URL;
    state.settings = { ...latestSettings, site_logo_url: effectiveLogo };
    cacheSiteLogoUrl(effectiveLogo);
    applyThemeColors();
    syncDocumentBranding();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

export async function logoutUser() {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  setState({
    authToken: null,
    user: null,
    orders: [],
    transactions: [],
    userDeposits: [],
    adminDeposits: [],
    unreadNotificationsCount: 0,
    sidebarOpen: false,
    route: 'login',
  });
}
