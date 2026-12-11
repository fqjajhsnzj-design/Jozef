import { el, isSafeImagePreviewUrl } from '../dom.js';
import { t } from '../i18n.js';
import { brandMark, svgIcon } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import {
  getCachedSiteLogoUrl,
  logoutUser,
  navigate,
  setState,
  state,
  toggleLanguage,
  toggleTheme,
  userHasPerm,
} from '../state.js';
import { DEFAULT_LOGO_URL, DEFAULT_PROJECT_THEME } from '../themeConfig.js';

export function buildAdminNavGroups(ctx) {
  const { adminOrdersCount, pendingDispCount, pendingRechCount, editingProduct } = ctx;

  const groups = [
    {
      id: 'operations',
      title_ar: 'العمليات والطلبات',
      title_en: 'Operations & Orders',
      items: [
        { id: 'overview', perm: 'analytics', icon: 'grid', label_ar: 'لوحة القيادة', label_en: 'Dashboard' },
        {
          id: 'orders',
          perm: 'orders',
          icon: 'orders',
          label_ar: 'إدارة الطلبات',
          label_en: 'Orders',
          count: adminOrdersCount,
        },
        {
          id: 'disputes',
          perm: 'orders',
          icon: 'alert',
          label_ar: 'طلبات الاعتراض',
          label_en: 'Disputes',
          count: pendingDispCount,
          highlightWhenNonZero: true,
        },
        {
          id: 'recharges',
          perm: 'finance',
          icon: 'plus-circle',
          label_ar: 'طلبات الشحن',
          label_en: 'Recharges',
          count: pendingRechCount,
          highlightWhenNonZero: true,
        },
      ],
    },
    {
      id: 'finance',
      title_ar: 'المالية وطرق الدفع',
      title_en: 'Finance & Payments',
      items: [
        { id: 'payment-methods', perm: 'finance', icon: 'credit-card', label_ar: 'طرق الدفع', label_en: 'Payment Methods' },
        {
          id: 'auto-deposit-test',
          perm: 'finance',
          icon: 'shield',
          label_ar: 'اختبار الإيداع التلقائي',
          label_en: 'Auto-Deposit Sandbox',
          ...(state.adminAutoDepositSandbox?.config?.enabled
            ? { badgeText: 'DRY-RUN', badgeActive: true }
            : {}),
        },
        { id: 'store-cards', perm: 'finance', icon: 'gift', label_ar: 'بطاقات المتجر', label_en: 'Store Cards' },
        { id: 'currencies', perm: 'catalog', icon: 'coins', label_ar: 'العملات', label_en: 'Currencies' },
        { id: 'profits', perm: 'finance', icon: 'wallet', label_ar: 'سجل الأرباح', label_en: 'Profit Ledger' },
      ],
    },
    {
      id: 'catalog',
      title_ar: 'الكتالوج والمنتجات',
      title_en: 'Catalog & Products',
      items: [
        { id: 'categories', perm: 'catalog', icon: 'layers', label_ar: 'الأقسام', label_en: 'Categories' },
        { id: 'products', perm: 'catalog', icon: 'package', label_ar: 'إدارة المنتجات', label_en: 'Manage Products' },
        {
          id: 'add-product',
          perm: 'catalog',
          icon: 'plus',
          label_ar: editingProduct ? 'تعديل منتج' : 'إضافة منتج',
          label_en: editingProduct ? 'Edit Product' : 'Add Product',
        },
        { id: 'stock', perm: 'catalog', icon: 'server', label_ar: 'منتجات المخزون', label_en: 'Stock Products' },
        { id: 'vip', perm: 'catalog', icon: 'award', label_ar: 'العضويات (VIP)', label_en: 'VIP Tiers' },
        { id: 'vip-products', perm: 'catalog', icon: 'badge-check', label_ar: 'نسب ربح VIP', label_en: 'VIP Profit Rates' },
      ],
    },
    {
      id: 'network',
      title_ar: 'المستخدمون والشبكة',
      title_en: 'Users & Network',
      items: [
        { id: 'users', perm: 'users', icon: 'users', label_ar: 'المستخدمون', label_en: 'Users' },
        { id: 'debit-users', perm: 'users', icon: 'credit-card', label_ar: 'الرصيد المدين', label_en: 'Debit Credit' },
        { id: 'top-spenders', perm: 'users', icon: 'award', label_ar: 'الأكثر صرفاً', label_en: 'Top Spenders' },
        { id: 'agents', perm: 'users', icon: 'user-check', label_ar: 'الوكلاء', label_en: 'Agents' },
        { id: 'referrals', perm: 'users', icon: 'share', label_ar: 'الإحالات', label_en: 'Referrals' },
        { id: 'notifications', perm: 'users', icon: 'bell', label_ar: 'الإشعارات', label_en: 'Notifications' },
      ],
    },
    {
      id: 'integrations',
      title_ar: 'التكاملات والـ API',
      title_en: 'Integrations & API',
      items: [
        { id: 'api-clients', perm: 'integrations', icon: 'key', label_ar: 'عملاء الـ API', label_en: 'API Clients' },
        { id: 'providers', perm: 'integrations', icon: 'wifi', label_ar: 'المزودون', label_en: 'Providers' },
      ],
    },
    {
      id: 'appearance',
      title_ar: 'الواجهة والمظهر',
      title_en: 'Storefront & Appearance',
      items: [
        { id: 'ordering', perm: 'settings', icon: 'layers', label_ar: 'إدارة الترتيب', label_en: 'Ordering' },
        { id: 'sliders', perm: 'settings', icon: 'laptop', label_ar: 'السلايدر', label_en: 'Sliders' },
        { id: 'news-ticker', perm: 'settings', icon: 'message', label_ar: 'شريط الأخبار', label_en: 'News Ticker' },
        { id: 'welcome', perm: 'settings', icon: 'info', label_ar: 'رسالة الترحيب', label_en: 'Welcome Popup' },
        { id: 'appearance', perm: 'settings', icon: 'sun', label_ar: 'المظهر والألوان', label_en: 'Appearance' },
        { id: 'social', perm: 'settings', icon: 'send', label_ar: 'وسائل التواصل', label_en: 'Social Channels' },
        { id: 'order-messages', perm: 'settings', icon: 'edit', label_ar: 'رسائل الطلب والردود', label_en: 'Order Messages' },
      ],
    },
    {
      id: 'security',
      title_ar: 'الإدارة والأمان والإعدادات',
      title_en: 'Security & Settings',
      items: [
        {
          id: 'smart-alerts',
          perm: 'settings',
          icon: 'bell',
          label_ar: 'التنبيهات الذكية',
          label_en: 'Smart Alerts',
          ...(Number(state.adminSmartAlerts?.summary?.stale_pending_orders || 0) > 0
            ? {
                count: Number(state.adminSmartAlerts.summary.stale_pending_orders),
                highlightWhenNonZero: true,
              }
            : {}),
        },
        { id: 'subadmins', perm: 'settings', icon: 'user-check', label_ar: 'حسابات الإدارة', label_en: 'Admin Team' },
        { id: '2fa', perm: null, icon: 'shield', label_ar: 'التحقق بخطوتين (2FA)', label_en: 'Two-Factor Auth' },
        { id: 'settings', perm: 'settings', icon: 'wrench', label_ar: 'الإعدادات', label_en: 'Settings' },
      ],
    },
  ];

  return groups
    .map((g) => ({
      ...g,
      items: g.items.filter((item) => userHasPerm(item.perm)),
    }))
    .filter((g) => g.items.length > 0);
}

function buildSidebarInner({ groups, activeTab, isMobileDrawer }) {
  const { lang, user, theme, settings } = state;
  const isAr = lang === 'ar';
  const rawLogo =
    settings?.site_logo_url ||
    getCachedSiteLogoUrl() ||
    DEFAULT_PROJECT_THEME?.logoUrl ||
    DEFAULT_LOGO_URL;
  const logoUrl =
    rawLogo && isSafeImagePreviewUrl(rawLogo)
      ? resolveFastMediaUrl(rawLogo, settings)
      : DEFAULT_LOGO_URL;

  const closeOrCollapse = () => {
    if (isMobileDrawer) {
      setState({ adminSidebarOpen: false });
    } else {
      setState({ adminSidebarCollapsed: true });
    }
  };

  const groupsContainer = el('div', { className: 'space-y-4' });
  const groupWrappers = [];

  for (const group of groups) {
    const itemEntries = [];
    const itemsBox = el('div', { className: 'space-y-1' });

    for (const item of group.items) {
      const isActive = activeTab === item.id;
      const labelText = isAr ? item.label_ar : item.label_en;
      const hasCount = typeof item.count === 'number';
      const countText = hasCount ? String(item.count) : '';
      const hasBadgeText = Boolean(item.badgeText);

      const btn = el(
        'button',
        {
          type: 'button',
          'aria-current': isActive ? 'page' : undefined,
          className: `w-full min-h-[40px] flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer text-start ${
            isActive
              ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-sm shadow-sky-600/20'
              : 'text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827]'
          }`,
          onClick: () => {
            setState({
              adminTab: item.id,
              ...(isMobileDrawer ? { adminSidebarOpen: false } : {}),
            });
          },
        },
        el(
          'span',
          { className: 'flex items-center gap-2.5 min-w-0' },
          svgIcon(
            item.icon,
            `w-4 h-4 shrink-0 ${
              isActive ? 'text-white' : 'text-[#0284C7] dark:text-[#38BDF8]'
            }`
          ),
          el('span', { className: 'truncate whitespace-nowrap', text: labelText })
        ),
        hasBadgeText
          ? el('span', {
              className: `font-mono-num text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                isActive
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700'
              }`,
              text: item.badgeText,
            })
          : hasCount
            ? el('span', {
                className: `font-mono-num text-[11px] font-bold shrink-0 ${
                  isActive
                    ? 'text-white'
                    : item.highlightWhenNonZero && item.count > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-slate-400 dark:text-slate-500'
                }`,
                text: countText,
              })
            : null
      );

      itemEntries.push({
        btn,
        searchHaystack: `${item.label_ar} ${item.label_en} ${item.id}`.toLowerCase(),
      });
      itemsBox.appendChild(btn);
    }

    const groupEl = el(
      'div',
      { className: 'space-y-1.5' },
      el('p', {
        className: 'px-2 text-[11px] font-bold text-slate-500 dark:text-slate-400',
        text: isAr ? group.title_ar : group.title_en,
      }),
      itemsBox
    );

    groupWrappers.push({ groupEl, itemEntries });
    groupsContainer.appendChild(groupEl);
  }

  const filterInput = el('input', {
    type: 'search',
    placeholder: isAr ? 'بحث في أقسام الإدارة...' : 'Search admin sections...',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/60 dark:bg-[#111827] ps-9 pe-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0EA5E9]',
    onInput: (e) => {
      const q = e.target.value.trim().toLowerCase();
      for (const gw of groupWrappers) {
        let visibleCount = 0;
        for (const entry of gw.itemEntries) {
          const match = !q || entry.searchHaystack.includes(q);
          entry.btn.classList.toggle('hidden', !match);
          if (match) visibleCount += 1;
        }
        gw.groupEl.classList.toggle('hidden', visibleCount === 0);
      }
    },
  });

  return el(
    'div',
    { className: 'flex flex-col h-full justify-between' },
    el(
      'div',
      { className: 'p-4 space-y-4 overflow-y-auto flex-1' },
      // Top Brand + Close / Collapse Row
      el(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        el(
          'div',
          { className: 'flex items-center gap-2 min-w-0' },
          logoUrl
            ? el('img', {
                src: logoUrl,
                alt: settings?.store_name || 'JOZEF CARD',
                loading: 'eager',
                decoding: 'async',
                className: 'w-7 h-7 rounded-lg object-contain shrink-0',
              })
            : brandMark('w-7 h-7 shrink-0'),
          el(
            'div',
            { className: 'min-w-0' },
            el('span', {
              className: 'block text-sm font-bold text-slate-900 dark:text-white truncate',
              text: settings?.store_name || 'JOZEF CARD',
            }),
            el('span', {
              className: 'block text-[11px] text-[#0284C7] dark:text-slate-400 truncate',
              text: t(lang, 'adminPanel'),
            })
          )
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'p-2 rounded-lg text-slate-600 hover:bg-sky-50 dark:hover:bg-[#111827] dark:text-slate-300 cursor-pointer shrink-0',
            onClick: closeOrCollapse,
            'aria-label': isMobileDrawer
              ? isAr
                ? 'إغلاق القائمة'
                : 'Close Menu'
              : isAr
                ? 'طي القائمة الجانبية'
                : 'Collapse Sidebar',
            title: isMobileDrawer
              ? isAr
                ? 'إغلاق القائمة'
                : 'Close'
              : isAr
                ? 'طي القائمة الجانبية'
                : 'Collapse Sidebar',
          },
          svgIcon(isMobileDrawer ? 'x' : isAr ? 'chevron-right' : 'chevron-left', 'w-4 h-4')
        )
      ),

      // Top Account Status Card
      el(
        'div',
        {
          className:
            'rounded-2xl bg-gradient-to-br from-[#0284C7] to-[#0EA5E9] dark:from-[#0B1220] dark:to-[#111827] text-white p-3.5 border border-sky-300/40 dark:border-slate-800 space-y-2',
        },
        el(
          'div',
          { className: 'flex items-start justify-between gap-2' },
          el(
            'div',
            { className: 'min-w-0' },
            el('p', {
              className: 'text-sm font-bold truncate text-white',
              text: user?.full_name || user?.username || 'Admin',
            }),
            el('p', {
              className: 'text-[11px] text-sky-100 dark:text-slate-300 truncate',
              text: user?.email || '',
            })
          ),
          el('span', {
            className: 'text-[11px] font-medium text-sky-100 dark:text-[#38BDF8] shrink-0 whitespace-nowrap',
            text: user?.is_owner ? (isAr ? 'المالك' : 'Owner') : 'Admin',
          })
        )
      ),

      // Instant client-side DOM filter across all 32 sections
      el(
        'div',
        { className: 'relative' },
        el(
          'span',
          {
            className:
              'pointer-events-none absolute inset-y-0 start-3 flex items-center text-slate-400',
          },
          svgIcon('search', 'w-3.5 h-3.5')
        ),
        filterInput
      ),

      // Categorized Admin Sections
      groupsContainer
    ),

    // Bottom Controls Footer
    el(
      'div',
      { className: 'p-3.5 border-t border-sky-100 dark:border-slate-800 space-y-2 shrink-0' },
      el(
        'button',
        {
          type: 'button',
          className:
            'w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/80 dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-100 dark:hover:bg-[#1F2937] transition-colors cursor-pointer whitespace-nowrap',
          onClick: () => navigate('store'),
        },
        svgIcon('home', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8]'),
        el('span', { text: isAr ? 'واجهة المتجر' : 'Storefront' })
      ),
      el(
        'div',
        { className: 'grid grid-cols-2 gap-2' },
        el(
          'button',
          {
            type: 'button',
            className:
              'flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/80 dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-100 dark:hover:bg-[#1F2937] transition-colors cursor-pointer whitespace-nowrap',
            onClick: toggleLanguage,
          },
          svgIcon('globe', 'w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8]'),
          el('span', { text: t(lang, 'langToggle') })
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/80 dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-100 dark:hover:bg-[#1F2937] transition-colors cursor-pointer whitespace-nowrap',
            onClick: toggleTheme,
          },
          svgIcon(theme === 'dark' ? 'sun' : 'moon', 'w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8]'),
          el('span', { text: theme === 'dark' ? t(lang, 'themeLight') : t(lang, 'themeDark') })
        )
      ),
      isMobileDrawer
        ? el(
            'button',
            {
              type: 'button',
              className:
                'w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer',
              onClick: logoutUser,
            },
            svgIcon('log-out', 'w-4 h-4'),
            el('span', { text: t(lang, 'logout') })
          )
        : null
    )
  );
}

export function renderAdminDesktopSidebar({ groups, activeTab }) {
  if (state.adminSidebarCollapsed) return null;

  return el(
    'aside',
    {
      'aria-label': state.lang === 'ar' ? 'قائمة أقسام الإدارة' : 'Admin Sidebar Navigation',
      className:
        'hidden lg:flex flex-col w-72 shrink-0 sticky top-20 max-h-[calc(100vh-6rem)] rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#05070B] shadow-sm overflow-hidden',
    },
    buildSidebarInner({ groups, activeTab, isMobileDrawer: false })
  );
}

export function renderAdminMobileDrawer({ groups, activeTab }) {
  if (!state.adminSidebarOpen) return null;

  const isRtl = state.lang === 'ar';
  const closeDrawer = () => setState({ adminSidebarOpen: false });

  return el(
    'div',
    {
      className: 'lg:hidden fixed inset-0 z-40 flex',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': isRtl ? 'قائمة أقسام الإدارة' : 'Admin Menu',
    },
    el('div', {
      className: 'fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]',
      onClick: closeDrawer,
    }),
    el(
      'aside',
      {
        className: `relative z-10 w-80 max-w-[88vw] h-full bg-white dark:bg-[#05070B] border-sky-200 dark:border-slate-800 ${
          isRtl ? 'border-l' : 'border-r'
        } flex flex-col overflow-hidden shadow-2xl`,
      },
      buildSidebarInner({ groups, activeTab, isMobileDrawer: true })
    )
  );
}
