import { el, isSafeHref, isSafeImagePreviewUrl } from '../dom.js';
import { CURRENCY_META, formatMoney, getCurrencyMeta, t } from '../i18n.js';
import { brandMark, svgIcon } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import {
  getCachedSiteLogoUrl,
  logoutUser,
  navigate,
  setCurrency,
  setState,
  state,
  toggleLanguage,
  toggleTheme,
} from '../state.js';
import { DEFAULT_LOGO_URL, DEFAULT_PROJECT_THEME } from '../themeConfig.js';

const EXTRA_TEC_BRAND_IMAGE = '/assets/aistudio/1797070932548_43c5b803.png';

export function renderSidebar() {
  if (!state.sidebarOpen) return null;

  const { lang, user, currency, theme, currencies, unreadNotificationsCount } = state || {};
  const settings = state?.settings && typeof state.settings === 'object' ? state.settings : {};
  const rates = settings.exchange_rates || { USD: 1 };
  const isRtl = lang === 'ar';
  const telegramUrl = isSafeHref(settings.telegram_support_url, false)
    ? settings.telegram_support_url
    : 'https://t.me/jozefcard_support';
  const rawLogo =
    settings?.site_logo_url ||
    getCachedSiteLogoUrl() ||
    DEFAULT_PROJECT_THEME?.logoUrl ||
    DEFAULT_LOGO_URL;
  const logoUrl =
    rawLogo && isSafeImagePreviewUrl(rawLogo)
      ? resolveFastMediaUrl(rawLogo, settings)
      : DEFAULT_LOGO_URL;

  const closeSidebar = () => setState({ sidebarOpen: false });

  const accountLinks = [
    {
      label: t(lang, 'home'),
      icon: 'home',
      action: () => navigate('store', { categoryId: null, product: null }),
    },
    {
      label: t(lang, 'myOrders'),
      icon: 'orders',
      action: () => (user ? navigate('orders') : navigate('register')),
    },
    {
      label: t(lang, 'wallet'),
      icon: 'wallet',
      action: () => (user ? navigate('wallet') : navigate('register')),
    },
    {
      label: t(lang, 'myPayments'),
      icon: 'credit-card',
      action: () => (user ? navigate('payments') : navigate('register')),
    },
    {
      label: t(lang, 'addBalance'),
      icon: 'plus-circle',
      action: () => (user ? navigate('recharge') : navigate('register')),
    },
    {
      label:
        unreadNotificationsCount > 0
          ? `${t(lang, 'notifications')} (${unreadNotificationsCount})`
          : t(lang, 'notifications'),
      icon: 'bell',
      action: () => (user ? navigate('notifications') : navigate('register')),
    },
    {
      label: t(lang, 'referrals'),
      icon: 'users',
      action: () => (user ? navigate('referrals') : navigate('register')),
    },
    {
      label: t(lang, 'agents'),
      icon: 'award',
      action: () => navigate('agents'),
    },
  ];

  if (user?.role === 'admin') {
    accountLinks.push({
      label: t(lang, 'adminPanel'),
      icon: 'shield',
      action: () => navigate('admin'),
    });
  }

  const visibleCurrencies =
    Array.isArray(currencies) && currencies.length > 0
      ? currencies
      : Object.entries(rates).map(([code, rate]) => ({
          code,
          rate_per_usd: rate,
          symbol: CURRENCY_META[code]?.symbol || '',
          name_ar: CURRENCY_META[code]?.label_ar || code,
          name_en: CURRENCY_META[code]?.label_en || code,
        }));

  return el(
    'div',
    {
      className: 'fixed inset-0 z-40 flex',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t(lang, 'openMenu'),
    },
    // Backdrop
    el('div', {
      className: 'fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]',
      onClick: closeSidebar,
    }),

    // Drawer Panel
    el(
      'aside',
      {
        className: `relative z-10 w-80 max-w-[88vw] h-full bg-white dark:bg-[#05070B] border-sky-200 dark:border-slate-800 ${
          isRtl ? 'border-l' : 'border-r'
        } flex flex-col justify-between overflow-y-auto shadow-2xl`,
      },
      el(
        'div',
        { className: 'p-4 space-y-5' },
        // Top Close Row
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
                  className: 'w-8 h-8 rounded-lg object-contain shrink-0',
                })
              : brandMark('w-7 h-7 shrink-0'),
            el('span', {
              className: 'text-sm font-bold text-slate-900 dark:text-white truncate',
              text: settings?.store_name || 'JOZEF CARD',
            })
          ),
          el(
            'button',
            {
              type: 'button',
              className:
                'p-2 rounded-lg text-slate-600 hover:bg-sky-50 dark:hover:bg-[#111827] dark:text-slate-300 cursor-pointer',
              onClick: closeSidebar,
              'aria-label': 'Close',
            },
            svgIcon('x', 'w-5 h-5')
          )
        ),

        // Top Account Status Card
        el(
          'div',
          {
            className:
              'rounded-2xl bg-gradient-to-br from-[#0284C7] to-[#0EA5E9] dark:from-[#0B1220] dark:to-[#111827] text-white p-4 border border-sky-300/40 dark:border-slate-800 shadow-lg shadow-sky-600/20 dark:shadow-black/40 space-y-3',
          },
          user
            ? el(
                'div',
                { className: 'space-y-3' },
                el(
                  'div',
                  { className: 'flex items-start justify-between gap-2' },
                  el(
                    'div',
                    { className: 'min-w-0' },
                    el('p', {
                      className: 'text-sm font-bold truncate text-white',
                      text: user.full_name || user.username,
                    }),
                    el('p', {
                      className: 'text-xs text-slate-300 truncate',
                      text: user.email,
                    })
                  ),
                  el('span', {
                    className: 'text-[11px] font-medium text-sky-100 dark:text-[#38BDF8] shrink-0',
                    text: user.role === 'admin' ? 'Admin' : `@${user.username}`,
                  })
                ),
                user.vip_tier
                  ? el(
                      'div',
                      { className: 'flex items-center gap-2 text-xs text-amber-200 dark:text-amber-300' },
                      user.vip_tier.badge_url && isSafeHref(user.vip_tier.badge_url, false)
                        ? el('img', {
                            src: user.vip_tier.badge_url,
                            alt: user.vip_tier.name_ar,
                            loading: 'lazy',
                            decoding: 'async',
                            className: 'w-5 h-5 rounded object-cover',
                          })
                        : svgIcon('award', 'w-4 h-4 shrink-0'),
                      el('span', {
                        className: 'font-semibold',
                        text: `${t(lang, 'vipMembership')}: ${lang === 'ar' ? user.vip_tier.name_ar : user.vip_tier.name_en}`,
                      })
                    )
                  : null,
                el(
                  'div',
                  { className: 'pt-2 border-t border-white/20 dark:border-slate-800 flex items-center justify-between' },
                  el('span', {
                    className: 'text-xs text-sky-100 dark:text-slate-300',
                    text: t(lang, 'currentBalance'),
                  }),
                  el('span', {
                    className: 'text-base font-bold font-mono-num text-white',
                    text: formatMoney(user.balance_usd, currency, rates, lang),
                  })
                )
              )
            : el(
                'div',
                { className: 'space-y-3' },
                el(
                  'div',
                  {},
                  el('p', { className: 'text-base font-bold text-white', text: t(lang, 'guest') }),
                  el('p', {
                    className: 'text-xs text-sky-100 dark:text-slate-300 mt-0.5',
                    text: t(lang, 'guestHint'),
                  })
                ),
                el(
                  'div',
                  { className: 'grid grid-cols-2 gap-2' },
                  el('button', {
                    type: 'button',
                    className:
                      'py-2 px-3 rounded-xl bg-white text-[#0284C7] hover:bg-sky-50 dark:bg-[#0EA5E9] dark:text-white dark:hover:opacity-95 text-xs font-bold transition-all cursor-pointer whitespace-nowrap',
                    text: t(lang, 'signIn'),
                    onClick: () => navigate('login'),
                  }),
                  el('button', {
                    type: 'button',
                    className:
                      'py-2 px-3 rounded-xl bg-sky-900/30 hover:bg-sky-900/45 dark:bg-[#0B0F17] dark:hover:bg-[#1F2937] text-white text-xs font-semibold border border-white/25 dark:border-slate-700 transition-colors cursor-pointer whitespace-nowrap',
                    text: t(lang, 'createAccount'),
                    onClick: () => navigate('register'),
                  })
                )
              )
        ),

        // Exchange Rate Bar + Collapsible Display Currency Picker
        (() => {
          const activeMeta = getCurrencyMeta(currency, lang);
          const activeRawObj = visibleCurrencies.find((item) => item.code === currency);
          const activeDisplayName = isRtl
            ? activeRawObj?.name_ar || activeMeta.displayName || currency
            : activeRawObj?.name_en || activeRawObj?.name_ar || activeMeta.displayName || currency;
          const activeExplicitSym =
            typeof activeRawObj?.symbol === 'string'
              ? activeRawObj.symbol.trim()
              : activeMeta.rawSymbol || '';
          const activeRate = Number(
            activeRawObj?.rate_per_usd ?? rates[currency] ?? activeMeta.rate_per_usd ?? 1
          );
          const activeRateFormatted = activeRate.toLocaleString('en-US', {
            maximumFractionDigits: 4,
          });
          const activeShortUnit = activeExplicitSym ? currency : activeDisplayName;
          const isOpen = Boolean(state.currencyPickerOpen);

          return el(
            'div',
            { className: 'space-y-2.5' },
            // 1. Exchange Rate Bar
            el(
              'div',
              {
                className:
                  'es-cur-rate-bar w-full rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2',
              },
              el(
                'div',
                { className: 'flex items-center gap-2 min-w-0' },
                svgIcon('arrow-left-right', 'w-4 h-4 shrink-0 es-cur-accent-text'),
                el('span', {
                  className: 'text-xs font-semibold text-slate-700 dark:text-slate-200 truncate',
                  text: t(lang, 'exchangeRateTitle'),
                })
              ),
              el('span', {
                dir: 'ltr',
                className:
                  'text-xs font-mono-num font-bold es-cur-accent-text truncate max-w-[58%]',
                text: `1 USD = ${activeRateFormatted} ${activeShortUnit}`,
              })
            ),

            // 2. Collapsible Display Currency Button
            el(
              'button',
              {
                type: 'button',
                'aria-expanded': isOpen ? 'true' : 'false',
                className:
                  'es-cur-toggle-btn w-full rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2.5 transition-all cursor-pointer',
                onClick: () => setState({ currencyPickerOpen: !isOpen }),
              },
              el(
                'div',
                { className: 'flex items-center gap-2.5 min-w-0' },
                svgIcon('coins', 'w-5 h-5 shrink-0 es-cur-accent-text'),
                el(
                  'div',
                  { className: 'text-start min-w-0' },
                  el('p', {
                    className: 'text-xs font-bold text-slate-900 dark:text-white leading-tight truncate',
                    text: t(lang, 'displayCurrencyTitle'),
                  }),
                  el('p', {
                    className:
                      'text-[10px] text-slate-500 dark:text-slate-400 leading-tight mt-0.5 truncate',
                    text: t(lang, 'tapToChangeCurrency'),
                  })
                )
              ),
              el(
                'div',
                {
                  className:
                    'es-cur-pill rounded-xl px-2.5 py-1.5 flex items-center gap-1.5 shrink-0',
                },
                el('span', {
                  className:
                    'text-xs font-mono-num font-bold es-cur-accent-text max-w-[96px] truncate',
                  text: activeShortUnit,
                }),
                svgIcon(
                  isOpen ? 'chevron-up' : 'chevron-down',
                  'w-3.5 h-3.5 text-slate-500 dark:text-slate-300 shrink-0'
                )
              )
            ),

            // 3. Expanded 2-Column Currency Cards Grid
            isOpen
              ? el(
                  'div',
                  { className: 'pt-1 space-y-2' },
                  el('p', {
                    className:
                      'text-[11px] font-semibold text-slate-500 dark:text-slate-400 px-0.5 text-start',
                    text: t(lang, 'chooseDisplayCurrency'),
                  }),
                  el(
                    'div',
                    { className: 'grid grid-cols-2 gap-2' },
                    ...visibleCurrencies.map((c) => {
                      const isSelected = currency === c.code;
                      const cMeta = getCurrencyMeta(c.code, lang);
                      const cName = isRtl
                        ? c.name_ar || cMeta.displayName || c.code
                        : c.name_en || c.name_ar || cMeta.displayName || c.code;
                      const explicitSym =
                        typeof c.symbol === 'string' ? c.symbol.trim() : cMeta.rawSymbol || '';
                      const rateVal = Number(
                        c.rate_per_usd ?? rates[c.code] ?? cMeta.rate_per_usd ?? 1
                      );
                      const rateFormatted = rateVal.toLocaleString('en-US', {
                        maximumFractionDigits: 4,
                      });
                      const unitForRate = explicitSym ? c.code : cName;
                      const rateSubtext =
                        c.code === 'USD'
                          ? t(lang, 'baseCurrencyLabel')
                          : `1 USD = ${rateFormatted} ${unitForRate}`;

                      return el(
                        'button',
                        {
                          type: 'button',
                          title: cName,
                          className: `es-cur-card ${
                            isSelected ? 'es-cur-card-active' : ''
                          } relative w-full min-w-0 rounded-2xl p-2.5 text-start transition-all cursor-pointer flex flex-col justify-between gap-2`,
                          onClick: () => setCurrency(c.code),
                        },
                        isSelected
                          ? el(
                              'span',
                              {
                                className:
                                  'es-cur-check-badge absolute top-2.5 ltr:left-2.5 rtl:right-2.5 w-4 h-4 rounded-full flex items-center justify-center shadow-xs',
                              },
                              svgIcon('check', 'w-2.5 h-2.5 text-white')
                            )
                          : null,
                        el(
                          'div',
                          { className: 'flex items-center justify-between gap-2 min-w-0 w-full' },
                          el(
                            'div',
                            {
                              className: `min-w-0 flex-1 text-end ${isSelected ? 'ps-5' : ''}`,
                            },
                            el('p', {
                              className:
                                'text-[11px] font-bold text-slate-900 dark:text-white truncate leading-tight',
                              text: cName,
                            }),
                            explicitSym
                              ? el('p', {
                                  className:
                                    'text-[10px] font-bold font-mono-num es-cur-accent-text truncate leading-tight mt-0.5',
                                  text: c.code,
                                })
                              : null
                          ),
                          el(
                            'div',
                            {
                              className: `w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-[11px] font-bold font-mono-num ${
                                isSelected ? 'es-cur-icon-circle-active' : 'es-cur-icon-circle'
                              }`,
                            },
                            explicitSym
                              ? explicitSym.length > 4
                                ? svgIcon('coins', 'w-4 h-4')
                                : explicitSym
                              : svgIcon('coins', 'w-4 h-4')
                          )
                        ),
                        el('p', {
                          dir: c.code === 'USD' ? undefined : 'ltr',
                          className:
                            'text-[10px] font-mono-num text-center truncate w-full pt-1.5 border-t border-sky-200/70 dark:border-slate-800 text-slate-500 dark:text-slate-300',
                          text: rateSubtext,
                        })
                      );
                    })
                  )
                )
              : null
          );
        })(),

        // Account Links
        el(
          'div',
          { className: 'space-y-1' },
          el('p', {
            className: 'px-2 text-xs font-semibold text-slate-500 dark:text-slate-400',
            text: t(lang, 'accountLinksTitle'),
          }),
          ...accountLinks.map((item) =>
            el(
              'button',
              {
                type: 'button',
                className:
                  'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors cursor-pointer text-start',
                onClick: item.action,
              },
              svgIcon(item.icon, 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
              el('span', { text: item.label })
            )
          )
        ),

        // Conditional Bot API Links (shown when api_enabled is true or user is admin)
        user?.api_enabled || user?.role === 'admin'
          ? el(
              'div',
              { className: 'space-y-1 pt-2 border-t border-sky-100 dark:border-slate-800' },
              el('p', {
                className: 'px-2 text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8]',
                text: t(lang, 'apiSectionTitle'),
              }),
              el(
                'button',
                {
                  type: 'button',
                  className:
                    'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors cursor-pointer text-start',
                  onClick: () =>
                    setState({
                      sidebarOpen: false,
                      modal: { type: 'api-token' },
                    }),
                },
                svgIcon('key', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
                el('span', { text: t(lang, 'apiTokenBtn') })
              ),
              el(
                'button',
                {
                  type: 'button',
                  className:
                    'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors cursor-pointer text-start',
                  onClick: () => navigate('api-docs'),
                },
                svgIcon('book', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
                el('span', { text: t(lang, 'apiDocsBtn') })
              ),
              el(
                'button',
                {
                  type: 'button',
                  className:
                    'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors cursor-pointer text-start',
                  onClick: () =>
                    setState({
                      sidebarOpen: false,
                      modal: { type: 'api-products-preview', data: { viewMode: 'table', query: '' } },
                    }),
                },
                svgIcon('package', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
                el('span', { text: lang === 'ar' ? 'منتجات API' : 'API Products' })
              )
            )
          : null,

        // Info Links
        el(
          'div',
          { className: 'space-y-1 pt-2 border-t border-sky-100 dark:border-slate-800' },
          el('p', {
            className: 'px-2 text-xs font-semibold text-slate-500 dark:text-slate-400',
            text: t(lang, 'infoLinksTitle'),
          }),
          el(
            'button',
            {
              type: 'button',
              className:
                'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors cursor-pointer text-start',
              onClick: () => setState({ sidebarOpen: false, modal: { type: 'about' } }),
            },
            svgIcon('info', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
            el('span', { text: t(lang, 'aboutUs') })
          ),
          el(
            'button',
            {
              type: 'button',
              className:
                'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors cursor-pointer text-start',
              onClick: () => setState({ sidebarOpen: false, modal: { type: 'terms' } }),
            },
            svgIcon('shield', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
            el('span', { text: t(lang, 'terms') })
          ),
          el(
            'a',
            {
              href: telegramUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className:
                'w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-[#111827] transition-colors',
            },
            el(
              'span',
              { className: 'flex items-center gap-3' },
              svgIcon('send', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
              el('span', { text: t(lang, 'supportTelegram') })
            ),
            svgIcon('external-link', 'w-3.5 h-3.5 text-slate-400')
          )
        )
      ),

      // Static Developer Emblem (hardcoded in Sidebar, never editable from Admin): ET mark + Extra TEC link above bottom buttons
      el(
        'div',
        { className: 'flex-1 min-h-[180px] flex flex-col items-center justify-center px-4 py-6' },
        el(
          'a',
          {
            href: 'https://t.me/Extra_tec',
            target: '_blank',
            rel: 'noopener noreferrer',
            'aria-label': 'Extra TEC',
            className:
              'group inline-flex flex-col items-center text-center gap-0.5 cursor-pointer focus:outline-none',
          },
          el('img', {
            src: EXTRA_TEC_BRAND_IMAGE,
            alt: 'ET',
            loading: 'lazy',
            decoding: 'async',
            draggable: 'false',
            referrerPolicy: 'no-referrer',
            className:
              'w-36 sm:w-40 h-auto object-contain shrink-0 pointer-events-none select-none transition-transform duration-200 group-hover:scale-[1.03]',
          }),
          el('span', {
            dir: 'ltr',
            className:
              '-mt-1 text-sm font-extrabold tracking-wide text-[#0284C7] dark:text-[#38BDF8] group-hover:text-[#0EA5E9] dark:group-hover:text-sky-200 group-hover:underline underline-offset-4 transition-colors',
            text: 'Extra TEC',
          })
        )
      ),

      // Bottom Controls: Language + Theme + Logout
      el(
        'div',
        { className: 'p-4 border-t border-sky-100 dark:border-slate-800 space-y-2' },
        el(
          'div',
          { className: 'grid grid-cols-2 gap-2' },
          el(
            'button',
            {
              type: 'button',
              className:
                'flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/80 dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-100 dark:hover:bg-[#1F2937] transition-colors cursor-pointer whitespace-nowrap',
              onClick: toggleLanguage,
            },
            svgIcon('globe', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8]'),
            el('span', { text: t(lang, 'langToggle') })
          ),
          el(
            'button',
            {
              type: 'button',
              className:
                'flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/80 dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-100 dark:hover:bg-[#1F2937] transition-colors cursor-pointer whitespace-nowrap',
              onClick: toggleTheme,
            },
            svgIcon(theme === 'dark' ? 'sun' : 'moon', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8]'),
            el('span', { text: theme === 'dark' ? t(lang, 'themeLight') : t(lang, 'themeDark') })
          )
        ),
        user
          ? el(
              'button',
              {
                type: 'button',
                className:
                  'w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer',
                onClick: logoutUser,
              },
              svgIcon('log-out', 'w-4 h-4'),
              el('span', { text: t(lang, 'logout') })
            )
          : null
      )
    )
  );
}
