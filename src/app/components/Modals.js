import { el, renderSafeRichText } from '../dom.js';
import { formatMoney, formatUsdPrecise, getOrderDurationInfo, t } from '../i18n.js';
import { svgIcon } from '../icons.js';
import { apiFetch, loadAdminData, navigate, setState, showToast, state } from '../state.js';

function buildModalCategoryTreeOptions(allCats, isAr) {
  const byParent = new Map();
  for (const c of allCats || []) {
    const pid = Number(c.parent_id || 0);
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(c);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || Number(a.id) - Number(b.id));
  }
  const out = [];
  const visited = new Set();
  const walk = (parentId, depth, pathParts) => {
    const children = byParent.get(parentId) || [];
    for (const c of children) {
      const cid = Number(c.id);
      if (visited.has(cid)) continue;
      visited.add(cid);
      const label = isAr ? c.name_ar : c.name_en || c.name_ar;
      const nextPath = [...pathParts, label];
      out.push({
        id: cid,
        depth,
        label,
        pathLabel: nextPath.join(' / '),
        indentedLabel: `${depth > 0 ? `${'— '.repeat(depth)}` : ''}${label}`,
      });
      walk(cid, depth + 1, nextPath);
    }
  };
  walk(0, 0, []);
  return out;
}

export function filterRealProviders(list) {
  return (list || []).filter((p) => {
    const url = String(p?.api_url || '').toLowerCase();
    const name = String(p?.name || '').trim();
    return Boolean(url) && !url.includes('example-provider.invalid') && name !== 'ExtraGlobal Fulfillment API';
  });
}

export function openPullProductsModal(presetProviderId = null) {
  const providers = filterRealProviders(state.adminProviders).filter((p) => Number(p.is_active ?? 1) === 1);
  const resolvedProviderId =
    presetProviderId && providers.some((p) => Number(p.id) === Number(presetProviderId))
      ? String(presetProviderId)
      : providers.length === 1
        ? String(providers[0].id)
        : '';
  const topCats = (state.categories || []).filter((c) => !c.parent_id);
  const firstTopId = topCats[0] ? String(topCats[0].id) : '';
  const defaultProfit = Number(state.settings?.provider_profit_percent ?? 10);

  setState({
    modal: {
      type: 'api-pull-products',
      data: {
        providerId: resolvedProviderId,
        search: '',
        productsId: '',
        baseOnly: false,
        loading: false,
        loadingProviders: providers.length === 0,
        importing: false,
        fetched: false,
        items: [],
        selectedCodes: [],
        contentCatId: '0',
        contentBreadcrumb: [],
        remoteCategories: [],
        loadingContent: false,
        mainCatId: firstTopId,
        subCatId: '',
        targetCatId: firstTopId,
        profitPercent: String(Number.isFinite(defaultProfit) ? defaultProfit : 10),
        error: '',
      },
    },
  });

  apiFetch('/api/admin/providers', { silent: true })
    .then((res) => {
      const realList = filterRealProviders(res?.providers || []);
      const activeList = realList.filter((p) => Number(p.is_active ?? 1) === 1);
      const curModal = state.modal;
      if (!curModal || curModal.type !== 'api-pull-products') {
        setState({ adminProviders: realList });
        return;
      }
      const curPid = String(curModal.data?.providerId || '');
      let nextPid = curPid;
      if (presetProviderId && activeList.some((p) => Number(p.id) === Number(presetProviderId))) {
        nextPid = String(presetProviderId);
      } else if (curPid && !activeList.some((p) => String(p.id) === curPid)) {
        nextPid = '';
      }
      if (!nextPid && activeList.length === 1) {
        nextPid = String(activeList[0].id);
      }
      setState({
        adminProviders: realList,
        modal: {
          ...curModal,
          data: {
            ...(curModal.data || {}),
            providerId: nextPid,
            loadingProviders: false,
          },
        },
      });
    })
    .catch(() => {
      const curModal = state.modal;
      if (curModal && curModal.type === 'api-pull-products') {
        setState({
          modal: {
            ...curModal,
            data: { ...(curModal.data || {}), loadingProviders: false },
          },
        });
      }
    });
}

export function openSyncPricesModal(presetProviderId = null) {
  const defaultProfit = Number(state.settings?.provider_profit_percent ?? 10);
  setState({
    modal: {
      type: 'api-sync-prices',
      data: {
        providerId: presetProviderId ? String(presetProviderId) : '',
        profitPercent: String(Number.isFinite(defaultProfit) ? defaultProfit : 10),
        syncing: false,
        error: '',
      },
    },
  });

  apiFetch('/api/admin/providers', { silent: true })
    .then((res) => {
      const realList = filterRealProviders(res?.providers || []);
      setState({ adminProviders: realList });
    })
    .catch(() => null);
}

export function renderModal() {
  if (!state.modal) return null;
  const { lang, modal, user, currency } = state || {};
  const settings = state?.settings && typeof state.settings === 'object' ? state.settings : {};
  const rates = settings.exchange_rates || { USD: 1 };
  const isAr = lang === 'ar';
  const orderMsgs = settings.order_messages_json || {};

  const closeModal = () => setState({ modal: null });

  let title = '';
  let bodyContent = null;

  if (modal.type === 'about') {
    title = t(lang, 'aboutUs');
    bodyContent = el('p', {
      className: 'text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line',
      text: isAr ? settings.about_ar : settings.about_en,
    });
  } else if (modal.type === 'terms') {
    title = t(lang, 'terms');
    bodyContent = el('p', {
      className: 'text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line',
      text: isAr ? settings.terms_ar : settings.terms_en,
    });
  } else if (modal.type === 'welcome-popup') {
    const wc = settings.welcome_config_json || {};
    const storeName = settings?.store_name || 'JOZEF CARD';
    title = isAr ? `مرحباً بكم في ${storeName}` : `Welcome to ${storeName}`;
    const richBox = el('div', {
      className: 'text-sm text-slate-700 dark:text-slate-200 leading-relaxed space-y-2',
    });
    renderSafeRichText(richBox, wc.content_html || '');
    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      richBox,
      Number(wc.auto_close_sec || 0) > 0
        ? el('p', {
            className: 'text-[11px] text-slate-400',
            text: isAr
              ? `تغلق تلقائياً خلال ${wc.auto_close_sec} ثوانٍ`
              : `Auto-closes in ${wc.auto_close_sec}s`,
          })
        : null,
      el('button', {
        type: 'button',
        className:
          'w-full py-2.5 rounded-xl bg-[var(--es-primary,#881337)] text-white text-xs font-semibold cursor-pointer',
        text: isAr ? 'تصفح المتجر' : 'Browse Store',
        onClick: closeModal,
      })
    );
  } else if (modal.type === 'api-token') {
    title = t(lang, 'apiTokenBtn');
    const tokenInput = el('input', {
      type: 'text',
      readOnly: true,
      dir: 'ltr',
      value: user?.api_token || '',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
    });

    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      el('p', {
        className: 'text-xs text-slate-500 dark:text-slate-400',
        text: isAr
          ? 'استخدم هذا التوكن في ترويسة الطلب (api-token) أو Bearer للربط البرمجي التلقائي مع JOZEF CARD API.'
          : 'Pass this personal token via the api-token header to connect your automation bot to JOZEF CARD API.',
      }),
      tokenInput,
      el(
        'div',
        { className: 'grid grid-cols-2 gap-2.5' },
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-[var(--es-primary,#881337)] text-white text-xs font-semibold cursor-pointer',
            onClick: async () => {
              if (!user?.api_token) return;
              await navigator.clipboard.writeText(user.api_token);
              showToast(t(lang, 'copied'), 'success');
            },
          },
          svgIcon('copy', 'w-4 h-4'),
          el('span', { text: t(lang, 'copyToken') })
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer',
            onClick: async () => {
              try {
                const res = await apiFetch('/api/user/api-token/regenerate', { method: 'POST' });
                if (state.user) {
                  setState({ user: { ...state.user, api_token: res.api_token } });
                }
                showToast(
                  isAr ? 'تم توليد توكن جديد بنجاح' : 'New API token generated',
                  'success'
                );
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          },
          svgIcon('refresh', 'w-4 h-4'),
          el('span', { text: t(lang, 'regenerateToken') })
        )
      ),
      el(
        'button',
        {
          type: 'button',
          className:
            'w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/50 text-rose-800 dark:text-rose-300 text-xs font-semibold cursor-pointer',
          onClick: () => {
            closeModal();
            navigate('api-docs');
          },
        },
        svgIcon('code', 'w-4 h-4'),
        el('span', { text: isAr ? 'فتح توثيق المطورين (JOZEF CARD API)' : 'Open Developer API Docs' })
      )
    );
  } else if (modal.type === 'order-receipt') {
    const order = modal.data || {};
    const isCompleted = order.status === 'completed';
    const isRejected = order.status === 'rejected';
    title = isRejected
      ? orderMsgs.order_title_failed || (isAr ? 'عذراً، تعذر تنفيذ الطلب ❌' : 'Order Failed')
      : isCompleted
        ? orderMsgs.order_title_success || t(lang, 'orderConfirmedTitle')
        : orderMsgs.order_title_processing || (isAr ? 'طلبك قيد التنفيذ ⏳' : 'Order Processing');

    const boxCls = isRejected
      ? 'rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-4 flex items-center gap-3 text-rose-800 dark:text-rose-300'
      : isCompleted
        ? 'rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 p-4 flex items-center gap-3 text-emerald-800 dark:text-emerald-300'
        : 'rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 p-4 flex items-center gap-3 text-amber-800 dark:text-amber-300';

    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        { className: boxCls },
        svgIcon(isRejected ? 'alert' : 'check-circle', 'w-6 h-6 shrink-0'),
        el(
          'div',
          {},
          el('p', {
            className: 'text-sm font-bold',
            text: `${t(lang, 'orderCode')}: ${order.order_code}`,
          }),
          el('p', {
            className: 'text-xs mt-0.5',
            text: `${isAr ? order.product_name_ar : order.product_name_en} × ${order.quantity} · ${formatMoney(order.total_price_usd, currency, rates)}`,
          }),
          order.redeemed_code
            ? el('p', {
                dir: 'ltr',
                className: 'text-xs font-mono-num font-bold mt-1.5 text-emerald-700 dark:text-emerald-300',
                text: order.redeemed_code,
              })
            : null,
          (() => {
            const dur = getOrderDurationInfo(order, lang);
            return el('p', {
              className: 'text-[11px] font-semibold mt-1 opacity-85',
              text: `${t(lang, 'responseTimeLabel')}: ${dur.text}`,
            });
          })()
        )
      ),
      el(
        'div',
        { className: 'grid grid-cols-2 gap-2.5' },
        el('button', {
          type: 'button',
          className:
            'py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer',
          text: isAr ? 'الرئيسية' : 'Home',
          onClick: () => {
            closeModal();
            navigate('store', { categoryId: null, product: null });
          },
        }),
        el('button', {
          type: 'button',
          className:
            'py-2.5 px-3 rounded-xl bg-[var(--es-primary,#881337)] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'صفحة الطلب' : 'Order Page',
          onClick: () => {
            closeModal();
            navigate('order-details', { order });
          },
        })
      )
    );
  } else if (modal.type === 'order-failed') {
    const errMsg = String(modal.data?.message || '');
    title = orderMsgs.order_title_failed || (isAr ? 'عذراً، تعذر تنفيذ الطلب ❌' : 'Order Failed');
    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        {
          className:
            'rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-4 flex items-center gap-3 text-rose-800 dark:text-rose-300',
        },
        svgIcon('alert', 'w-6 h-6 shrink-0'),
        el('p', { className: 'text-xs font-semibold leading-relaxed', text: errMsg })
      ),
      el(
        'div',
        { className: 'grid grid-cols-2 gap-2.5' },
        el('button', {
          type: 'button',
          className:
            'py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer',
          text: isAr ? 'الرئيسية' : 'Home',
          onClick: () => {
            closeModal();
            navigate('store', { categoryId: null, product: null });
          },
        }),
        el('button', {
          type: 'button',
          className:
            'py-2.5 px-3 rounded-xl bg-[var(--es-primary,#881337)] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'شحن المحفظة' : 'Recharge Wallet',
          onClick: () => {
            closeModal();
            navigate('recharge');
          },
        })
      )
    );
  } else if (modal.type === 'api-products-preview') {
    title = isAr ? 'صفحة المنتجات API — المعاينة المباشرة' : 'API Products — Live Explorer';
    const rawList = Array.isArray(modal.data?.products) && modal.data.products.length > 0
      ? modal.data.products
      : (state.products || [])
          .filter((p) => Number(p.is_visible ?? 1) === 1)
          .map((p) => {
            let fields = [];
            try {
              fields = JSON.parse(String(p.required_fields_json || '[]'));
            } catch {
              fields = [];
            }
            return {
              id: Number(p.id),
              category_id: Number(p.category_id),
              category_name: isAr ? p.category_name_ar || p.category_name_en || '' : p.category_name_en || p.category_name_ar || '',
              name: isAr ? p.name_ar || p.name_en || '' : p.name_en || p.name_ar || '',
              price: Number(p.effective_price_usd ?? p.price_usd ?? 0),
              type: String(p.product_type || 'manual'),
              min_qty: Number(p.min_qty || 1),
              max_qty: Number(p.max_qty || 100),
              available: Number(p.is_available ?? 1) === 1,
              params: Array.isArray(fields) ? fields.map((f) => String(f.key || '').trim()).filter(Boolean) : [],
            };
          });

    if (!modal.data) modal.data = { viewMode: 'table', query: '' };

    const getViewMode = () => (modal.data?.viewMode === 'json' ? 'json' : 'table');
    const getFiltered = () => {
      const q = String(modal.data?.query || '').trim().toLowerCase();
      return q
        ? rawList.filter(
            (p) =>
              String(p.id).includes(q) ||
              String(p.name || '').toLowerCase().includes(q) ||
              String(p.category_name || '').toLowerCase().includes(q)
          )
        : rawList;
    };

    const tableTabBtn = el('button', {
      type: 'button',
      className: `px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer border`,
      text: '',
    });
    const jsonTabBtn = el('button', {
      type: 'button',
      className: `px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer border`,
      text: 'JSON [...]',
    });
    const resultsSlot = el('div');

    const syncTabButtons = (filteredLen) => {
      const vm = getViewMode();
      tableTabBtn.textContent = isAr ? `الجدول (${filteredLen})` : `Table (${filteredLen})`;
      tableTabBtn.className = `px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer border ${
        vm === 'table'
          ? 'bg-rose-700 text-white border-rose-700'
          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
      }`;
      jsonTabBtn.className = `px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer border ${
        vm === 'json'
          ? 'bg-rose-700 text-white border-rose-700'
          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
      }`;
    };

    const renderResultsInPlace = () => {
      const filtered = getFiltered();
      const vm = getViewMode();
      syncTabButtons(filtered.length);

      if (vm === 'json') {
        const jsonText = JSON.stringify(filtered, null, 2);
        resultsSlot.replaceChildren(
          el(
            'div',
            { className: 'rounded-xl border border-slate-800 bg-slate-950 overflow-hidden' },
            el(
              'div',
              { className: 'flex items-center justify-between px-3.5 py-2 bg-slate-900 border-b border-slate-800 text-[11px] text-slate-300' },
              el('span', { dir: 'ltr', className: 'font-mono-num', text: 'GET /api/client/api/products' }),
              el(
                'button',
                {
                  type: 'button',
                  className: 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-700 hover:bg-rose-600 text-white text-[11px] font-semibold cursor-pointer',
                  onClick: async () => {
                    await navigator.clipboard.writeText(jsonText);
                    showToast(t(lang, 'copied'), 'success');
                  },
                },
                svgIcon('copy', 'w-3.5 h-3.5'),
                el('span', { text: isAr ? 'نسخ' : 'Copy' })
              )
            ),
            el(
              'pre',
              { dir: 'ltr', className: 'max-h-[54vh] overflow-auto p-3.5 text-xs font-mono-num text-emerald-300 leading-relaxed' },
              jsonText
            )
          )
        );
        return;
      }

      resultsSlot.replaceChildren(
        el(
          'div',
          { className: 'max-h-[54vh] overflow-auto rounded-xl border border-slate-200 dark:border-slate-800' },
          el(
            'table',
            { className: 'w-full text-xs text-start' },
            el(
              'thead',
              { className: 'sticky top-0 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200' },
              el(
                'tr',
                {},
                el('th', { className: 'p-2.5 text-start font-mono-num', text: 'ID' }),
                el('th', { className: 'p-2.5 text-start', text: isAr ? 'المنتج' : 'Product' }),
                el('th', { className: 'p-2.5 text-start font-mono-num', text: isAr ? 'السعر ($)' : 'Price ($)' }),
                el('th', { className: 'p-2.5 text-start font-mono-num', text: isAr ? 'الكمية' : 'Qty' }),
                el('th', { className: 'p-2.5 text-start font-mono-num', text: 'params' })
              )
            ),
            el(
              'tbody',
              { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
              ...(filtered.length === 0
                ? [
                    el(
                      'tr',
                      {},
                      el('td', {
                        colSpan: '5',
                        className: 'p-6 text-center text-xs text-slate-500 dark:text-slate-400',
                        text: isAr ? 'لا توجد منتجات مطابقة لبحثك.' : 'No matching products found.',
                      })
                    ),
                  ]
                : filtered.slice(0, 120).map((p) =>
                    el(
                      'tr',
                      { className: 'hover:bg-slate-50 dark:hover:bg-slate-800/50' },
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num font-bold text-rose-700 dark:text-rose-400', text: String(p.id) }),
                      el(
                        'td',
                        { className: 'p-2.5' },
                        el('div', { className: 'font-semibold text-slate-900 dark:text-white', text: p.name }),
                        el('div', { className: 'text-[11px] text-slate-500 dark:text-slate-400', text: p.category_name || '' })
                      ),
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: formatUsdPrecise(p.price || 0) }),
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num text-slate-600 dark:text-slate-300', text: `${p.min_qty} - ${p.max_qty}` }),
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num text-rose-700 dark:text-rose-300', text: (p.params || []).join(', ') || '-' })
                    )
                  ))
            )
          )
        )
      );
    };

    tableTabBtn.addEventListener('click', () => {
      modal.data.viewMode = 'table';
      renderResultsInPlace();
    });
    jsonTabBtn.addEventListener('click', () => {
      modal.data.viewMode = 'json';
      renderResultsInPlace();
    });

    const searchInput = el('input', {
      type: 'search',
      value: modal.data?.query || '',
      placeholder: isAr ? 'ابحث باسم المنتج أو المعرّف ID...' : 'Search by product name or ID...',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        modal.data.query = e.target.value;
        renderResultsInPlace();
      },
    });

    renderResultsInPlace();

    bodyContent = el(
      'div',
      { className: 'space-y-3' },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        el('div', { className: 'flex-1 min-w-[200px]' }, searchInput),
        el(
          'div',
          { className: 'flex items-center gap-1.5' },
          tableTabBtn,
          jsonTabBtn,
          user?.api_enabled && user?.api_token
            ? el(
                'button',
                {
                  type: 'button',
                  className:
                    'inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer',
                  onClick: async () => {
                    try {
                      const res = await fetch('/api/client/api/products', {
                        headers: { 'api-token': user.api_token },
                      });
                      const arr = await res.json();
                      if (!res.ok || !Array.isArray(arr)) throw new Error('Failed');
                      setState({
                        modal: {
                          ...modal,
                          data: { ...(modal.data || {}), products: arr },
                        },
                      });
                      showToast(isAr ? 'تم جلب الأسعار المباشرة عبر api-token' : 'Loaded live API products', 'success');
                    } catch {
                      showToast(isAr ? 'تعذر الجلب المباشر' : 'Live fetch failed', 'error');
                    }
                  },
                },
                svgIcon('refresh', 'w-3.5 h-3.5'),
                el('span', { text: isAr ? 'تحديث مباشر' : 'Live Sync' })
              )
            : null
        )
      ),
      resultsSlot
    );
  } else if (modal.type === 'api-pull-products') {
    title = isAr ? 'سحب منتجات وباقات من المزود الخارجي' : 'Pull Products from Provider';
    const d = modal.data || {};
    const providers = filterRealProviders(state.adminProviders).filter((p) => Number(p.is_active ?? 1) === 1);
    const allCats = state.categories || [];
    const treeCategoryOptions = buildModalCategoryTreeOptions(allCats, isAr);
    const items = Array.isArray(d.items) ? d.items : [];
    const selectedSet = new Set(Array.isArray(d.selectedCodes) ? d.selectedCodes : []);

    const normalizeItemRequiredFields = (item) => {
      if (Array.isArray(item.required_fields)) return item.required_fields;
      const params = Array.isArray(item.params) ? item.params : [];
      item.required_fields = params
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .map((paramKey) => ({
          key: paramKey,
          label_ar: paramKey,
          label_en: paramKey,
          placeholder_ar: '',
          placeholder_en: '',
          type: 'text',
          required: true,
        }));
      return item.required_fields;
    };

    for (const item of items) {
      normalizeItemRequiredFields(item);
    }

    const updateModalData = (patch) => {
      setState({
        modal: {
          ...modal,
          data: { ...(modal.data || {}), ...patch },
        },
      });
    };

    const remoteCategories = Array.isArray(d.remoteCategories) ? d.remoteCategories : [];
    const contentBreadcrumb = Array.isArray(d.contentBreadcrumb) ? d.contentBreadcrumb : [];

    const runFetchFromProvider = async () => {
      if (!d.providerId) {
        updateModalData({
          error: isAr ? 'يرجى اختيار الموقع / المزوّد أولاً' : 'Please select a provider first',
        });
        return;
      }
      updateModalData({ loading: true, error: '' });
      try {
        const res = await apiFetch(`/api/admin/providers/${Number(d.providerId)}/fetch-products`, {
          method: 'POST',
          body: {
            search: String(d.search || '').trim(),
            products_id: String(d.productsId || '').trim(),
            base: Boolean(d.baseOnly),
          },
          silent: true,
        });
        const list = Array.isArray(res.products) ? res.products : [];
        for (const it of list) normalizeItemRequiredFields(it);
        updateModalData({
          loading: false,
          fetched: true,
          items: list,
          selectedCodes: list.map((it) => String(it.provider_product_code)),
          error: '',
        });
      } catch (err) {
        updateModalData({
          loading: false,
          fetched: true,
          items: [],
          selectedCodes: [],
          error: err.message || (isAr ? 'تعذر جلب المنتجات من المزوّد' : 'Failed to fetch provider catalog'),
        });
      }
    };

    const runFetchContentCategory = async (categoryId = '0', nextBreadcrumb = []) => {
      if (!d.providerId) {
        updateModalData({
          error: isAr ? 'يرجى اختيار الموقع / المزوّد أولاً' : 'Please select a provider first',
        });
        return;
      }
      updateModalData({ loadingContent: true, error: '' });
      try {
        const catStr = String(categoryId || '0');
        const res = await apiFetch(`/api/admin/providers/${Number(d.providerId)}/fetch-content`, {
          method: 'POST',
          body: { category_id: catStr },
          silent: true,
        });
        const cats = Array.isArray(res.categories) ? res.categories : [];
        const prods = Array.isArray(res.products) ? res.products : [];
        for (const it of prods) normalizeItemRequiredFields(it);
        updateModalData({
          loadingContent: false,
          contentCatId: catStr,
          contentBreadcrumb: nextBreadcrumb,
          remoteCategories: cats,
          ...(prods.length > 0
            ? {
                fetched: true,
                items: prods,
                selectedCodes: prods.map((it) => String(it.provider_product_code)),
              }
            : {}),
          error: '',
        });
      } catch (err) {
        updateModalData({
          loadingContent: false,
          error: err.message || (isAr ? 'تعذر تصفح أقسام المزوّد' : 'Failed to browse provider categories'),
        });
      }
    };

    const currentTargetCatId = String(
      d.targetCatId || d.subCatId || d.mainCatId || treeCategoryOptions[0]?.id || ''
    );

    const destCatSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          if (modal.data) {
            modal.data.targetCatId = e.target.value;
          }
        },
      },
      ...(treeCategoryOptions.length > 0
        ? treeCategoryOptions.map((opt) =>
            el('option', {
              value: String(opt.id),
              text: opt.indentedLabel,
              title: opt.pathLabel,
              selected: String(opt.id) === currentTargetCatId,
            })
          )
        : [
            el('option', {
              value: '',
              text: isAr ? 'لا توجد أقسام — أضف قسماً أولاً' : 'No categories found',
            }),
          ])
    );

    const runImportSelected = async () => {
      const targetCatId = Number(destCatSelect.value || d.targetCatId || d.subCatId || d.mainCatId || 0);
      if (!d.providerId) {
        updateModalData({ error: isAr ? 'يرجى اختيار المزود' : 'Select provider' });
        return;
      }
      if (!targetCatId) {
        updateModalData({ error: isAr ? 'يرجى اختيار القسم / الخدمة الوجهة' : 'Select destination category' });
        return;
      }
      const chosen = items
        .filter((it) => selectedSet.has(String(it.provider_product_code)))
        .map((it) => ({
          ...it,
          required_fields: normalizeItemRequiredFields(it),
          qty_values: it.qty_values,
          qty_values_json: it.qty_values_json,
          provider_product_type: it.provider_product_type,
          parent_external_id: it.parent_external_id,
        }));
      if (chosen.length === 0) {
        updateModalData({ error: isAr ? 'يرجى تحديد باقة واحدة على الأقل للاستيراد' : 'Select at least one package' });
        return;
      }
      updateModalData({ importing: true, error: '' });
      try {
        const res = await apiFetch(`/api/admin/providers/${Number(d.providerId)}/import-products`, {
          method: 'POST',
          body: {
            category_id: targetCatId,
            items: chosen,
            profit_percent: Number(d.profitPercent || 0),
          },
        });
        closeModal();
        showToast(
          isAr
            ? `تم استيراد ${res.imported_count || 0} وتحديث ${res.updated_count || 0} منتج/باقة بنجاح`
            : `Imported ${res.imported_count || 0} and updated ${res.updated_count || 0} items`,
          'success'
        );
        await loadAdminData();
      } catch (err) {
        updateModalData({ importing: false, error: err.message });
      }
    };

    const formatProvTypeLabel = (pt) => {
      const n = String(pt || 'meqdad').trim().toLowerCase();
      if (n === 'technorex' || n === 'alfaore_store') return isAr ? 'تيكنوريكس' : 'Technorex';
      if (n === 'ahminix' || n === 'zein_store') return 'ahminix';
      return isAr ? 'مقداد' : 'Meqdad';
    };

    const providerSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-xs text-slate-900 dark:text-white',
        onChange: (e) =>
          updateModalData({
            providerId: e.target.value,
            fetched: false,
            items: [],
            selectedCodes: [],
            contentCatId: '0',
            contentBreadcrumb: [],
            remoteCategories: [],
            loadingContent: false,
            error: '',
          }),
      },
      el('option', {
        value: '',
        text: isAr ? '— اختر الموقع / المزوّد المراد السحب منه —' : '— Select External Provider —',
        selected: !d.providerId,
      }),
      ...providers.map((pr) =>
        el('option', {
          value: String(pr.id),
          text: `${pr.name} [${formatProvTypeLabel(pr.provider_type)}] (${pr.api_url})`,
          selected: String(d.providerId) === String(pr.id),
        })
      )
    );

    const searchKeywordInput = el('input', {
      type: 'text',
      value: d.search || '',
      placeholder: isAr ? 'اكتب اسم المنتج أو كلمة البحث (مثل: ببجي أو PUBG أو Free Fire)...' : 'Search keyword (e.g. PUBG, Free Fire)...',
      className:
        'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        if (modal.data) modal.data.search = e.target.value;
      },
      onKeydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runFetchFromProvider();
        }
      },
    });

    const productsIdInput = el('input', {
      type: 'text',
      dir: 'ltr',
      value: d.productsId || '',
      placeholder: isAr ? 'أكواد محددة (اختياري): 101,102,103' : 'Filter IDs (optional): 101,102,103',
      className:
        'flex-1 min-w-[190px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        if (modal.data) modal.data.productsId = e.target.value;
      },
      onKeydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runFetchFromProvider();
        }
      },
    });

    const baseOnlyCheckbox = el('input', {
      type: 'checkbox',
      checked: Boolean(d.baseOnly),
      onChange: (e) => {
        if (modal.data) modal.data.baseOnly = Boolean(e.target.checked);
      },
    });

    const profitPctInput = el('input', {
      type: 'number',
      step: '0.5',
      min: '0',
      max: '500',
      value: d.profitPercent ?? '10',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        if (modal.data) modal.data.profitPercent = e.target.value;
      },
    });

    // Live UI refs for zero-scroll-jump checkbox selection
    const selectionSummaryEl = el('span', {
      className: 'text-xs font-bold text-slate-800 dark:text-slate-100',
      text: isAr
        ? `النتائج المطابقة (${items.length}) — المحدد: ${selectedSet.size}`
        : `Matched Results (${items.length}) — Selected: ${selectedSet.size}`,
    });

    const importBtnEl = el('button', {
      type: 'button',
      disabled: Boolean(d.importing) || selectedSet.size === 0,
      className:
        'w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-60',
      text: d.importing
        ? isAr
          ? 'جاري الاستيراد والربط...'
          : 'Importing...'
        : isAr
          ? `استيراد وربط المحدد (${selectedSet.size})`
          : `Import Selected (${selectedSet.size})`,
      onClick: runImportSelected,
    });

    const rowControls = [];

    const syncSelectionUiInPlace = () => {
      if (modal.data) {
        modal.data.selectedCodes = Array.from(selectedSet);
      }
      selectionSummaryEl.textContent = isAr
        ? `النتائج المطابقة (${items.length}) — المحدد: ${selectedSet.size}`
        : `Matched Results (${items.length}) — Selected: ${selectedSet.size}`;
      importBtnEl.disabled = Boolean(d.importing) || selectedSet.size === 0;
      if (!d.importing) {
        importBtnEl.textContent = isAr
          ? `استيراد وربط المحدد (${selectedSet.size})`
          : `Import Selected (${selectedSet.size})`;
      }
      for (const rc of rowControls) {
        const checked = selectedSet.has(rc.codeStr);
        rc.cbEl.checked = checked;
        rc.rowEl.classList.toggle('bg-rose-50/70', checked);
        rc.rowEl.classList.toggle('dark:bg-rose-950/30', checked);
        rc.rowEl.classList.toggle('hover:bg-slate-50', !checked);
        rc.rowEl.classList.toggle('dark:hover:bg-slate-800/40', !checked);
      }
    };

    const buildItemRow = (item) => {
      const codeStr = String(item.provider_product_code);
      const isChecked = selectedSet.has(codeStr);
      const isAvail = item.is_available !== false;
      const qv = item.qty_values;
      const qvJsonStr = String(item.qty_values_json || '').trim();
      let qtyModeLabel = `${item.min_qty}-${item.max_qty}`;
      if (qv === null || qvJsonStr === 'null') {
        qtyModeLabel = isAr ? 'باقة ثابتة (1)' : 'Fixed Qty (1)';
      } else if (Array.isArray(qv) && qv.length > 0) {
        const preview = qv.slice(0, 3).join(', ');
        qtyModeLabel = isAr
          ? `كميات: ${preview}${qv.length > 3 ? '...' : ''}`
          : `Qty: ${preview}${qv.length > 3 ? '...' : ''}`;
      }

      const cbEl = el('input', {
        type: 'checkbox',
        checked: isChecked,
        className: 'mt-0.5 shrink-0 cursor-pointer',
        onChange: (e) => {
          if (e.target.checked) selectedSet.add(codeStr);
          else selectedSet.delete(codeStr);
          syncSelectionUiInPlace();
        },
      });

      const reqFields = normalizeItemRequiredFields(item);
      const reqToggleBtn = el('button', {
        type: 'button',
        className:
          'px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-100 hover:bg-rose-200 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 cursor-pointer whitespace-nowrap',
        text: isAr ? `حقول الإدخال المطلوبة (${reqFields.length})` : `Required Inputs (${reqFields.length})`,
      });

      const reqEditorBox = el('div', {
        className: 'hidden mt-2 pt-2 border-t border-slate-200 dark:border-slate-700/80 space-y-1.5',
      });

      const renderReqEditor = () => {
        const fields = normalizeItemRequiredFields(item);
        reqToggleBtn.textContent = isAr
          ? `حقول الإدخال المطلوبة (${fields.length})`
          : `Required Inputs (${fields.length})`;

        const rows = fields.map((fld, idx) =>
          el(
            'div',
            { className: 'flex flex-wrap items-center gap-1.5' },
            el('input', {
              type: 'text',
              dir: 'ltr',
              value: fld.key || '',
              placeholder: 'key (e.g. player_id)',
              className:
                'w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-mono-num text-slate-900 dark:text-white',
              onInput: (e) => {
                fld.key = e.target.value.trim();
              },
            }),
            el('input', {
              type: 'text',
              value: fld.label_ar || '',
              placeholder: isAr ? 'التسمية بالعربية' : 'Arabic label',
              className:
                'flex-1 min-w-[110px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] text-slate-900 dark:text-white',
              onInput: (e) => {
                fld.label_ar = e.target.value;
                if (!fld.label_en) fld.label_en = e.target.value;
              },
            }),
            el('input', {
              type: 'text',
              value: fld.label_en || '',
              placeholder: isAr ? 'التسمية بالإنجليزية' : 'English label',
              className:
                'flex-1 min-w-[100px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] text-slate-900 dark:text-white',
              onInput: (e) => {
                fld.label_en = e.target.value;
              },
            }),
            el('button', {
              type: 'button',
              className:
                'px-2 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 text-[10px] font-bold cursor-pointer',
              text: '✕',
              onClick: () => {
                fields.splice(idx, 1);
                renderReqEditor();
              },
            })
          )
        );

        reqEditorBox.replaceChildren(
          ...rows,
          el(
            'div',
            { className: 'flex items-center justify-between pt-0.5' },
            el('span', {
              className: 'text-[10px] text-slate-500 dark:text-slate-400',
              text: isAr
                ? 'تُستورد تلقائياً مع المنتج ويمكن تعديلها قبل الحفظ.'
                : 'Auto-imported with item; editable before saving.',
            }),
            el('button', {
              type: 'button',
              className:
                'px-2.5 py-1 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 text-[10px] font-bold cursor-pointer',
              text: isAr ? '+ إضافة حقل' : '+ Add Field',
              onClick: () => {
                fields.push({
                  key: `field_${fields.length + 1}`,
                  label_ar: isAr ? 'معرّف اللاعب' : 'Player ID',
                  label_en: 'Player ID',
                  placeholder_ar: '',
                  placeholder_en: '',
                  type: 'text',
                  required: true,
                });
                renderReqEditor();
              },
            })
          )
        );
      };

      reqToggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const willShow = reqEditorBox.classList.contains('hidden');
        if (willShow) renderReqEditor();
        reqEditorBox.classList.toggle('hidden', !willShow);
      });

      const rowEl = el(
        'div',
        {
          className: `p-2.5 text-xs transition-colors ${
            isChecked
              ? 'bg-rose-50/70 dark:bg-rose-950/30'
              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
          }`,
        },
        el(
          'div',
          { className: 'flex items-start justify-between gap-3' },
          el(
            'div',
            { className: 'flex items-start gap-2.5 min-w-0 flex-1' },
            cbEl,
            el(
              'div',
              { className: 'min-w-0 flex-1' },
              el(
                'div',
                {
                  className: 'flex flex-wrap items-center gap-1.5 cursor-pointer',
                  onClick: () => {
                    cbEl.checked = !cbEl.checked;
                    if (cbEl.checked) selectedSet.add(codeStr);
                    else selectedSet.delete(codeStr);
                    syncSelectionUiInPlace();
                  },
                },
                el('span', { className: 'font-bold text-slate-900 dark:text-white', text: item.name }),
                el('span', {
                  className: `px-1.5 py-0.5 rounded text-[10px] font-bold whitespace-nowrap ${
                    isAvail
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                  }`,
                  text: isAvail
                    ? isAr ? 'متاح' : 'Available'
                    : isAr ? 'غير متاح (ضبابي)' : 'Unavailable',
                }),
                el('span', {
                  className:
                    'px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 font-mono-num',
                  text: qtyModeLabel,
                })
              ),
              el(
                'div',
                { className: 'flex flex-wrap items-center gap-2 mt-1' },
                el('span', {
                  className: 'text-[11px] text-slate-500 dark:text-slate-400 font-mono-num',
                  text: `ID: ${codeStr}${item.category_name ? ` · ${item.category_name}` : ''}`,
                }),
                reqToggleBtn
              )
            )
          ),
          el('div', { className: 'text-end shrink-0 font-mono-num' },
            el('p', {
              className: 'font-bold text-emerald-700 dark:text-emerald-400',
              text: formatUsdPrecise(item.price || 0),
            }),
            el('p', {
              className: 'text-[10px] text-slate-400',
              text: `${item.min_qty}-${item.max_qty}`,
            })
          )
        ),
        reqEditorBox
      );

      rowControls.push({ codeStr, rowEl, cbEl });
      return rowEl;
    };

    bodyContent = d.loadingProviders && providers.length === 0
      ? el('div', { className: 'py-8 text-center text-xs text-slate-500 dark:text-slate-400', text: isAr ? 'جاري تحميل قائمة المزودين المضافة...' : 'Loading configured providers...' })
      : providers.length === 0
        ? el(
            'div',
            { className: 'space-y-4 py-2' },
            el('div', {
              className:
                'rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs font-semibold text-amber-800 dark:text-amber-200',
              text: isAr
                ? 'لا يوجد أي مزوّد مضاف ومفعّل حالياً في قسم «المزودون». يرجى إضافة المزود (الاسم + Base URL + API Token) وتفعيله أولاً من قسم «إدارة المزودين الخارجيين».'
                : 'No active external API provider found. Please add and enable a provider in the Providers section first.',
            }),
            el('button', {
              type: 'button',
              className:
                'w-full py-2.5 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
              text: isAr ? 'الانتقال إلى إدارة المزودين' : 'Go to Providers',
              onClick: () => {
                closeModal();
                setState({ adminTab: 'providers' });
              },
            })
          )
        : el(
          'div',
          { className: 'space-y-4 max-h-[76vh] overflow-y-auto pe-1' },
          d.error
            ? el('div', {
                className:
                  'rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300',
                text: d.error,
              })
            : null,

          // 1. Provider & Search Keyword
          el(
            'div',
            { className: 'space-y-2.5 rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/70 dark:bg-slate-800/40' },
            el('div', { className: 'space-y-1' },
              el('label', {
                className: 'block text-[11px] font-bold text-slate-600 dark:text-slate-300',
                text: isAr ? '1) الموقع / المزوّد' : '1) Provider Site',
              }),
              providerSelect
            ),
            el('div', { className: 'space-y-1' },
              el('label', {
                className: 'block text-[11px] font-bold text-slate-600 dark:text-slate-300',
                text: isAr ? '2) اسم المنتج أو كلمة البحث' : '2) Product Name / Search Keyword',
              }),
              el(
                'div',
                { className: 'flex flex-wrap items-center gap-2' },
                searchKeywordInput,
                el('button', {
                  type: 'button',
                  disabled: Boolean(d.loading),
                  className:
                    'px-4 py-2.5 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60',
                  text: d.loading
                    ? isAr
                      ? 'جاري الجلب...'
                      : 'Fetching...'
                    : isAr
                      ? 'جلب وبحث'
                      : 'Fetch & Search',
                  onClick: runFetchFromProvider,
                }),
                el('button', {
                  type: 'button',
                  disabled: Boolean(d.loadingContent),
                  className:
                    'px-3.5 py-2.5 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60',
                  text: d.loadingContent
                    ? isAr
                      ? 'جاري تصفح الأقسام...'
                      : 'Loading tree...'
                    : isAr
                      ? 'تصفح أقسام المزوّد'
                      : 'Browse Categories',
                  onClick: () => runFetchContentCategory('0', []),
                })
              ),
              el(
                'div',
                { className: 'flex flex-wrap items-center gap-3 pt-1' },
                productsIdInput,
                el(
                  'label',
                  { className: 'inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer whitespace-nowrap' },
                  baseOnlyCheckbox,
                  el('span', { text: isAr ? 'الباقات الأساسية فقط (base=1)' : 'Base Packages Only (?base=1)' })
                )
              )
            ),
            remoteCategories.length > 0 || contentBreadcrumb.length > 0
              ? el(
                  'div',
                  { className: 'pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2' },
                  el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-1.5 text-[11px]' },
                    el('button', {
                      type: 'button',
                      className:
                        'px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700 text-slate-800 dark:text-slate-100 font-semibold cursor-pointer',
                      text: isAr ? 'الرئيسية (0)' : 'Root (0)',
                      onClick: () => runFetchContentCategory('0', []),
                    }),
                    ...contentBreadcrumb.map((crumb, idx) =>
                      el(
                        'span',
                        { className: 'inline-flex items-center gap-1' },
                        el('span', { className: 'text-slate-400', text: '/' }),
                        el('button', {
                          type: 'button',
                          className:
                            'px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 font-semibold cursor-pointer',
                          text: crumb.name,
                          onClick: () =>
                            runFetchContentCategory(crumb.id, contentBreadcrumb.slice(0, idx + 1)),
                        })
                      )
                    )
                  ),
                  remoteCategories.length > 0
                    ? el(
                        'div',
                        { className: 'flex flex-wrap gap-1.5 max-h-28 overflow-y-auto' },
                        ...remoteCategories.map((cat) =>
                          el('button', {
                            type: 'button',
                            className:
                              'px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-rose-400 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer',
                            text: `${cat.name} (#${cat.id})`,
                            onClick: () =>
                              runFetchContentCategory(cat.id, [
                                ...contentBreadcrumb,
                                { id: String(cat.id), name: String(cat.name || cat.id) },
                              ]),
                          })
                        )
                      )
                    : null
                )
              : null
          ),

          // 2. Results Selection List
          d.fetched
            ? el(
                'div',
                { className: 'space-y-2' },
                el(
                  'div',
                  { className: 'flex flex-wrap items-center justify-between gap-2' },
                  selectionSummaryEl,
                  items.length > 0
                    ? el(
                        'div',
                        { className: 'flex items-center gap-1.5' },
                        el('button', {
                          type: 'button',
                          className:
                            'px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
                          text: isAr ? 'تحديد الكل' : 'Select All',
                          onClick: () => {
                            for (const it of items) selectedSet.add(String(it.provider_product_code));
                            syncSelectionUiInPlace();
                          },
                        }),
                        el('button', {
                          type: 'button',
                          className:
                            'px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
                          text: isAr ? 'إلغاء التحديد' : 'Clear',
                          onClick: () => {
                            selectedSet.clear();
                            syncSelectionUiInPlace();
                          },
                        })
                      )
                    : null
                ),
                items.length === 0
                  ? el('p', {
                      className: 'text-xs text-slate-500 dark:text-slate-400 py-4 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-700',
                      text: isAr ? 'لم يتم العثور على منتجات مطابقة عند المزوّد' : 'No matching items found at provider',
                    })
                  : el(
                      'div',
                      { className: 'max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800' },
                      ...items.map(buildItemRow)
                    )
              )
            : null,

          // 3. Target Hierarchical Category / Profit Margin & Import
          items.length > 0
            ? el(
                'div',
                { className: 'space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/70 dark:bg-slate-800/40' },
                el('p', {
                  className: 'text-xs font-bold text-slate-800 dark:text-slate-100',
                  text: isAr ? '3) تحديد الوجهة في متجرك ونسبة الربح قبل الحفظ:' : '3) Choose Destination & Profit Margin:',
                }),
                el(
                  'div',
                  { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2.5' },
                  el('div', { className: 'sm:col-span-2 space-y-1' },
                    el('label', {
                      className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300',
                      text: isAr ? 'القسم / الفئة الوجهة (يدعم جميع المستويات)' : 'Destination Category (Any Level)',
                    }),
                    destCatSelect
                  ),
                  el('div', { className: 'space-y-1' },
                    el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'نسبة الربح %' : 'Profit Margin %' }),
                    profitPctInput
                  )
                ),
                importBtnEl
              )
            : null
        );
  } else if (modal.type === 'api-sync-prices') {
    title = isAr ? 'تحديث الأسعار وحالة التوفر من المزودين' : 'Sync Prices & Availability';
    const d = modal.data || {};
    const providers = filterRealProviders(state.adminProviders);

    const updateSyncData = (patch) => {
      setState({
        modal: {
          ...modal,
          data: { ...(modal.data || {}), ...patch },
        },
      });
    };

    const provSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-xs text-slate-900 dark:text-white',
        onChange: (e) => updateSyncData({ providerId: e.target.value }),
      },
      el('option', {
        value: '',
        text: isAr ? 'جميع المزودين المفعّلين والمربوطين' : 'All Active Linked Providers',
        selected: !d.providerId,
      }),
      ...providers.map((pr) =>
        el('option', {
          value: String(pr.id),
          text: `${pr.name} (${pr.api_url})`,
          selected: String(d.providerId) === String(pr.id),
        })
      )
    );

    const marginInput = el('input', {
      type: 'number',
      step: '0.5',
      min: '0',
      max: '500',
      value: d.profitPercent ?? '10',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        if (modal.data) modal.data.profitPercent = e.target.value;
      },
    });

    bodyContent = providers.length === 0
      ? el(
          'div',
          { className: 'space-y-4 py-2' },
          el('div', {
            className:
              'rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs font-semibold text-amber-800 dark:text-amber-200',
            text: isAr
              ? 'لا يوجد أي مزوّد مضاف في قسم «المزودون» حالياً لتحديث الأسعار منه. أضف مزوداً أولاً ثم أعد المحاولة.'
              : 'No external providers configured yet.',
          }),
          el('button', {
            type: 'button',
            className: 'w-full py-2.5 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
            text: isAr ? 'الانتقال إلى إدارة المزودين' : 'Go to Providers',
            onClick: () => {
              closeModal();
              setState({ adminTab: 'providers' });
            },
          })
        )
      : el(
      'div',
      { className: 'space-y-4' },
      el('p', {
        className: 'text-xs text-slate-600 dark:text-slate-300 leading-relaxed',
        text: isAr
          ? 'سيتم جلب أحدث أسعار الشراء وحالة التوفر (متاح / غير متاح) من المزودين وتحديث أسعار البيع تلقائياً بناءً على الهامش الربحي المحدد، مع تحويل المنتجات غير المتوفرة إلى حالة ضبابية غير قابلة للطلب.'
          : 'Fetches latest cost prices and availability from linked providers, recalculates selling prices using your profit margin %, and updates availability status automatically.',
      }),
      d.error
        ? el('div', {
            className:
              'rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300',
            text: d.error,
          })
        : null,
      el('div', { className: 'space-y-1.5' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'المزود المستهدف' : 'Target Provider' }),
        provSelect
      ),
      el('div', { className: 'space-y-1.5' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'نسبة الهامش الربحي (%) — تُحفظ افتراضياً' : 'Profit Margin (%) — Saved' }),
        marginInput
      ),
      el('button', {
        type: 'button',
        disabled: Boolean(d.syncing),
        className:
          'w-full py-2.5 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold cursor-pointer disabled:opacity-60',
        text: d.syncing
          ? isAr
            ? 'جاري مزامنة الأسعار والتوفر...'
            : 'Syncing prices...'
          : isAr
            ? 'تحديث الأسعار وحالة التوفر الآن'
            : 'Sync Prices & Availability Now',
        onClick: async () => {
          updateSyncData({ syncing: true, error: '' });
          try {
            const res = await apiFetch('/api/admin/providers/sync-prices', {
              method: 'POST',
              body: {
                provider_id: d.providerId ? Number(d.providerId) : undefined,
                profit_percent: Number(d.profitPercent || 0),
              },
            });
            closeModal();
            const errSuffix =
              Array.isArray(res.errors) && res.errors.length > 0 ? ` · تنبيه: ${res.errors[0]}` : '';
            showToast(
              isAr
                ? `تم تحديث ${res.updated_count || 0} منتجاً (غير متاح: ${res.unavailable_count || 0}) بهامش ${res.profit_percent}%${errSuffix}`
                : `Updated ${res.updated_count || 0} products (${res.unavailable_count || 0} unavailable) at ${res.profit_percent}% margin${errSuffix}`,
              Array.isArray(res.errors) && res.errors.length > 0 ? 'error' : 'success'
            );
            await loadAdminData();
          } catch (err) {
            updateSyncData({ syncing: false, error: err.message });
          }
        },
      })
    );
  } else if (modal.type === 'admin-finance-guide') {
    title = isAr
      ? 'دليل العملات وأسعار الصرف وطرق الإيداع'
      : 'Currencies, Exchange Rates & Deposit Methods Guide';

    const guideCard = (heading, accentCls, bullets) =>
      el(
        'div',
        {
          className: `rounded-2xl border p-4 space-y-2.5 ${accentCls}`,
        },
        el('h3', {
          className: 'text-xs sm:text-sm font-bold text-slate-900 dark:text-white',
          text: heading,
        }),
        el(
          'ul',
          { className: 'space-y-1.5 text-xs text-slate-700 dark:text-slate-200 leading-relaxed list-disc ps-4' },
          ...bullets.map((b) => el('li', { text: b }))
        )
      );

    bodyContent = el(
      'div',
      { className: 'space-y-4 text-start' },
      guideCard(
        isAr ? '1. كيف تعمل العملات وسعر الصرف داخل المتجر؟' : '1. How Store Currencies & Exchange Rates Work',
        'border-rose-200 dark:border-rose-800/70 bg-rose-50/60 dark:bg-rose-950/25',
        isAr
          ? [
              'العملة الأساسية لحسابات المتجر ومحفظة المستخدم وربط المزودين هي الدولار الأمريكي (USD).',
              'أي عملة محلية يختارها الزبون (مثل الليرة السورية SYP أو الدينار الأردني JOD أو الجنيه المصري EGP) تعرض له الأسعار والرصيد محوّلة تلقائياً بناءً على "سعر الصرف مقابل 1 دولار" الذي تحدده.',
              'حقل "الرمز / الاختصار" اختياري: إذا تركته فارغاً عند إضافة عملة، سيعرض المتجر اسم العملة تلقائياً بجانب الأسعار وفي القائمة الجانبية دون فراغ أو تكرار.',
            ]
          : [
              'USD is the base ledger currency for balances, product costs, and supplier sync.',
              'When a customer selects a local currency (SYP, JOD, EGP, etc.), all product prices and wallet balances convert automatically using your "Rate per 1 USD".',
              'The Symbol field is optional: if left empty, the store automatically shows the currency name cleanly.',
            ]
      ),
      guideCard(
        isAr ? '2. كيف تضبط سعر الصرف لتربح ولا تخسر؟ (أمثلة عملية)' : '2. How to Set Exchange Rates Profitably Without Losses',
        'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/25',
        isAr
          ? [
              'القاعدة الذهبية: عند الإيداع بالعملة المحلية، رصيد العميل يُحسب بقسمة (المبلغ المحلي ÷ سعر الصرف في المتجر). لذلك إذا كان سعر الصرف الذي وضعته أقل من سعر تكلفة شرائك للدولار، ستخسر عند التحويل!',
              'مثال عملي (الليرة السورية SYP): إذا كان سعر شراء الـ 1 دولار عليك مع عمولة التحويل يكلفك 13,500 ل.س، فضع سعر الصرف في المتجر مثلاً 13,800 أو 14,000 ل.س مقابل 1 دولار (وليس 13,000).',
              'بالأرقام: لو أرسل العميل 140,000 ل.س وكان سعرك 14,000، سيحصل في محفظته على 10.00 دولار؛ بينما تشتري أنت الـ 10 دولار بـ 135,000 ل.س — فتحتفظ بربح فرق الصرف (5,000 ل.س) بالإضافة إلى ربح المنتج نفسه.',
              'مثال (الدينار الأردني JOD): إذا كان الدولار يساوي 0.71 دينار عند الصراف، فضع السعر في المتجر 0.72 أو 0.73 لتغطية أي رسوم تحويل.',
              'للمبالغ الكبيرة كالليرة السورية أو الدينار العراقي: اجعل "الخانات العشرية" تساوي 0 لتظهر الأسعار أرقاماً صحيحة واضحة بدون فواصل عشرية.',
            ]
          : [
              'Golden Rule: Local deposits credit USD = (Local Amount ÷ Your Store Rate). Always set the rate slightly above your real cost of buying 1 USD including transfer fees.',
              'Example (SYP): If acquiring 1 USD costs you 13,500 SYP with fees, set Rate / USD to 13,800–14,000 so a 140,000 SYP transfer credits $10.00 while costing you 135,000 SYP.',
              'For currencies like SYP or IQD, set Decimals to 0 for clean whole numbers.',
            ]
      ),
      guideCard(
        isAr ? '3. شرح إعداد طرق الإيداع وحدود التحويل' : '3. Configuring Deposit Methods & Transfer Limits',
        'border-amber-200 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/25',
        isAr
          ? [
              'اختر "عملة الإيداع المعتمدة" في نموذج وسيلة الدفع (مثلاً SYP لشام كاش أو سيرياتيل كاش، أو USD للتحويل الدولي/USDT).',
              'بمجرد اختيار العملة المحلية، ستظهر لك حاسبة الحدود بالعملة المحلية تلقائياً: اكتب مثلاً الحد الأدنى 50,000 SYP وسيُحسب معادله بالدولار تلقائياً.',
              'حدّد "العملات المسموحة" أو اتركها فارغة لتظهر الوسيلة لجميع المستخدمين، وفعّل "يتطلب إثبات صورة" للتحويلات اليدوية التي تحتاج مراجعة إيصال.',
              'تذكّر مراجعة أسعار الصرف دورياً من تبويب "العملات" عند تغير سعر السوق للحفاظ على هامش ربحك ثابتاً.',
            ]
          : [
              'Choose the Deposit Currency in the method form (e.g. SYP for local wallets or USD for USDT/international).',
              'When a non-USD currency is selected, use the built-in Local Limit Converter to enter min/max limits in local currency directly.',
              'Enable "Requires Proof Image" for manual transfers that require receipt verification.',
            ]
      ),
      el('button', {
        type: 'button',
        className:
          'w-full py-2.5 rounded-xl bg-[var(--es-primary,#881337)] text-white text-xs font-bold cursor-pointer',
        text: isAr ? 'فهمت، إغلاق الدليل' : 'Got it, Close Guide',
        onClick: closeModal,
      })
    );
  }

  const maxWClass =
    modal.type === 'api-products-preview' || modal.type === 'api-pull-products'
      ? 'max-w-3xl'
      : modal.type === 'admin-finance-guide'
        ? 'max-w-2xl'
        : 'max-w-md';

  return el(
    'div',
    {
      className: 'fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4',
      role: 'dialog',
      'aria-modal': 'true',
    },
    el('div', {
      className: 'fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]',
      onClick: closeModal,
    }),
    el(
      'div',
      {
        className:
          `relative z-10 w-full ${maxWClass} max-h-[88vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-4`,
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-4' },
        el('h2', {
          className: 'text-base font-bold text-slate-900 dark:text-white',
          text: title,
        }),
        el(
          'button',
          {
            type: 'button',
            className:
              'p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer',
            onClick: closeModal,
          },
          svgIcon('x', 'w-4 h-4')
        )
      ),
      bodyContent
    )
  );
}

export function renderToast() {
  if (!state.toast) return null;
  const isError = state.toast.type === 'error';
  return el(
    'div',
    {
      role: 'status',
      className: `fixed top-20 inset-x-4 sm:inset-x-auto sm:end-6 z-50 max-w-sm rounded-xl px-4 py-3 text-xs font-semibold shadow-lg border ${
        isError
          ? 'bg-rose-50 dark:bg-rose-950 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
          : 'bg-emerald-50 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
      }`,
      text: state.toast.text,
    }
  );
}
