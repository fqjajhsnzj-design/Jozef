import { el, isSafeHref, isSafeImagePreviewUrl } from '../dom.js';
import { formatMoney, t } from '../i18n.js';
import { brandMark, svgIcon } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import { getCachedSiteLogoUrl, navigate, setState, state } from '../state.js';

export function renderTopHeader() {
  const { lang, user, currency } = state || {};
  const settings = state?.settings && typeof state.settings === 'object' ? state.settings : {};
  const rates = settings.exchange_rates || { USD: 1 };
  const balanceText = user
    ? formatMoney(user.balance_usd, currency, rates, lang)
    : formatMoney(0, currency, rates, lang);
  const rawLogo = settings?.site_logo_url || getCachedSiteLogoUrl() || '';
  const logoUrl =
    rawLogo && isSafeImagePreviewUrl(rawLogo)
      ? resolveFastMediaUrl(rawLogo, settings)
      : '';

  return el(
    'header',
    {
      className:
        'sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md',
    },
    el(
      'div',
      {
        className: 'mx-auto max-w-6xl px-3 sm:px-4 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-4',
      },
      // Right/Start Zone: Sidebar Toggle + Brand Logo
      el(
        'div',
        { className: 'flex items-center gap-2 sm:gap-3 flex-1 min-w-0' },
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0',
            'aria-label': t(lang, 'openMenu'),
            onClick: () => setState({ sidebarOpen: true }),
          },
          svgIcon('menu', 'w-5 h-5')
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'flex items-center gap-2 sm:gap-2.5 min-w-0 max-w-full cursor-pointer text-start',
            onClick: () => navigate('store', { categoryId: null, product: null }),
          },
          logoUrl
            ? el('img', {
                src: logoUrl,
                alt: settings?.store_name || 'JOZEF CARD',
                loading: 'eager',
                decoding: 'async',
                className: 'w-7 h-7 sm:w-8 sm:h-8 rounded-lg object-contain shrink-0',
              })
            : brandMark('w-7 h-7 sm:w-8 sm:h-8 text-[var(--es-primary,#881337)] dark:text-rose-400 shrink-0'),
          el('span', {
            className:
              'text-sm sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white truncate',
            text: settings?.store_name || 'JOZEF CARD',
          })
        )
      ),

      // End Zone: Notifications + Balance/Currency Indicator + Admin/Sign-in Quick Action
      el(
        'div',
        { className: 'flex items-center gap-1.5 sm:gap-2.5 shrink-0' },
        user
          ? el(
              'button',
              {
                type: 'button',
                className:
                  'relative inline-flex items-center justify-center w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer',
                'aria-label': t(lang, 'notifications'),
                onClick: () => navigate('notifications'),
              },
              svgIcon('bell', 'w-4 h-4'),
              state.unreadNotificationsCount > 0
                ? el('span', {
                    className:
                      'absolute -top-1 -end-1 w-4 h-4 rounded-full bg-rose-600 text-white text-[10px] font-bold font-mono-num flex items-center justify-center',
                    text: String(Math.min(9, state.unreadNotificationsCount)),
                  })
                : null
            )
          : null,

        user?.role === 'admin'
          ? el(
              'button',
              {
                type: 'button',
                className:
                  'hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--es-primary,#881337)] text-white hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer',
                onClick: () => navigate('admin'),
              },
              svgIcon('shield', 'w-4 h-4'),
              el('span', { text: t(lang, 'adminPanel') })
            )
          : null,

        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap cursor-pointer',
            onClick: () => (user ? navigate('wallet') : navigate('register')),
          },
          svgIcon('wallet', 'w-4 h-4 text-[var(--es-balance,#059669)] shrink-0'),
          el('span', {
            className: 'text-xs sm:text-sm font-semibold font-mono-num text-[var(--es-balance,#059669)]',
            text: balanceText,
          })
        ),

        !user
          ? el(
              'button',
              {
                type: 'button',
                className:
                  'px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl text-xs font-semibold bg-[var(--es-primary,#881337)] text-white hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer',
                onClick: () => navigate('register'),
                text: t(lang, 'createAccount'),
              }
            )
          : null
      )
    )
  );
}

export function renderBottomNav() {
  const { lang, route, user } = state;

  const items = [
    { id: 'store', label: t(lang, 'home'), icon: 'home', match: ['store', 'category', 'product'] },
    { id: 'orders', label: t(lang, 'myOrders'), icon: 'orders', match: ['orders', 'order-details'] },
    { id: 'recharge', label: t(lang, 'recharge'), icon: 'plus-circle', match: ['recharge', 'recharge-method'] },
    { id: 'wallet', label: t(lang, 'wallet'), icon: 'wallet', match: ['wallet', 'payments'] },
  ];

  return el(
    'nav',
    {
      'aria-label': 'Primary Mobile Navigation',
      className:
        'fixed bottom-0 inset-x-0 z-30 border-t border-rose-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-[0_-8px_24px_-14px_rgba(190,18,60,0.22)] es-bottom-nav-safe',
    },
    el(
      'div',
      { className: 'mx-auto max-w-6xl px-1.5 sm:px-3 h-16 grid grid-cols-4 items-stretch' },
      ...items.map((item) => {
        const active = item.match.includes(route);
        return el(
          'button',
          {
            type: 'button',
            className: `relative min-w-0 min-h-[48px] flex flex-col items-center justify-center gap-1 px-1 transition-colors cursor-pointer ${
              active
                ? 'text-[var(--es-accent,#BE123C)] dark:text-rose-400 font-bold'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 font-medium'
            }`,
            onClick: () => {
              if (!user && item.id !== 'store') {
                navigate('register');
              } else {
                navigate(item.id, item.id === 'store' ? { categoryId: null, product: null } : {});
              }
            },
          },
          active
            ? el('span', {
                className:
                  'absolute top-0 inset-x-5 sm:inset-x-8 h-0.5 rounded-b-full bg-[var(--es-accent,#BE123C)] dark:bg-rose-400',
              })
            : null,
          svgIcon(item.icon, `w-5 h-5 shrink-0 ${active ? 'scale-105' : ''}`),
          el('span', { className: 'text-[11px] leading-tight truncate max-w-full', text: item.label })
        );
      })
    )
  );
}

export function renderFloatingSocialButton() {
  const { floatingSocialEnabled, socialLinks, floatingSocialOpen, lang, route } = state;
  if (route === 'admin') return null;
  if (!floatingSocialEnabled) return null;

  const activeChannels = (socialLinks || []).filter(
    (s) => s.is_active && s.link_url && isSafeHref(s.link_url, false)
  );
  if (activeChannels.length === 0) return null;

  const isAr = lang === 'ar';
  const iconBadgeColor = (key) => {
    const colors = {
      whatsapp: 'bg-emerald-600 text-white',
      telegram: 'bg-sky-500 text-white',
      facebook: 'bg-blue-600 text-white',
      instagram: 'bg-pink-600 text-white',
      tiktok: 'bg-slate-900 text-white',
      youtube: 'bg-rose-600 text-white',
    };
    return colors[key] || 'bg-slate-700 text-white';
  };

  const iconSvgMap = {
    whatsapp: 'message',
    telegram: 'send',
    facebook: 'share',
    instagram: 'globe',
    tiktok: 'share',
    youtube: 'globe',
  };

  return el(
    'div',
    { className: 'fixed bottom-20 end-4 z-30 flex flex-col items-end gap-2' },
    floatingSocialOpen
      ? el(
          'div',
          {
            className:
              'w-60 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-3 space-y-2',
          },
          el('p', {
            className: 'text-xs font-bold text-slate-800 dark:text-white px-1',
            text: isAr ? 'تواصل معنا مباشرة' : 'Connect With Us',
          }),
          el(
            'div',
            { className: 'space-y-1.5 max-h-64 overflow-y-auto' },
            ...activeChannels.map((ch) =>
              el(
                'a',
                {
                  href: ch.link_url,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className:
                    'flex items-center justify-between gap-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors',
                },
                el(
                  'span',
                  { className: 'flex items-center gap-2 min-w-0' },
                  el(
                    'span',
                    {
                      className: `w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${iconBadgeColor(ch.icon_key)}`,
                    },
                    svgIcon(iconSvgMap[ch.icon_key] || 'message', 'w-3.5 h-3.5')
                  ),
                  el('span', { className: 'truncate', text: isAr ? ch.name_ar : ch.name_en || ch.name_ar })
                ),
                svgIcon('external-link', 'w-3.5 h-3.5 text-slate-400 shrink-0')
              )
            )
          )
        )
      : null,

    el(
      'button',
      {
        type: 'button',
        'aria-label': isAr ? 'قنوات التواصل' : 'Social Channels',
        className:
          'w-12 h-12 rounded-full bg-[var(--es-primary,#881337)] text-white shadow-lg hover:scale-105 transition-transform flex items-center justify-center cursor-pointer',
        onClick: () => setState({ floatingSocialOpen: !floatingSocialOpen }),
      },
      svgIcon(floatingSocialOpen ? 'x' : 'message', 'w-5 h-5')
    )
  );
}

