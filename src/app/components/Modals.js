import { el, isSafeImagePreviewUrl, renderSafeRichText } from '../dom.js';
import { formatMoney, formatUsdPrecise, t } from '../i18n.js';
import { svgIcon } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import { showOrderCooldownToast, showOrderDispatchedToast } from './TransientOrderToast.js';
import { apiFetch, loadAdminData, navigate, normalizeSupportCopy, setState, showToast, state } from '../state.js';

function resolveModalProductImage(product) {
  if (!product) return '';
  if (product.image_url && isSafeImagePreviewUrl(product.image_url)) return product.image_url;
  if (product.category_image_url && isSafeImagePreviewUrl(product.category_image_url)) {
    return product.category_image_url;
  }
  const visited = new Set();
  let curId = Number(product.category_id || 0);
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const cat = (state.categories || []).find((c) => Number(c.id) === curId);
    if (!cat) break;
    if (cat.image_url && isSafeImagePreviewUrl(cat.image_url)) return cat.image_url;
    curId = Number(cat.parent_id || 0);
  }
  return '';
}

function normalizeModalTargetInputsKey(inputs) {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return '';
  const pairs = [];
  const keys = Object.keys(inputs).sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    const k = String(key || '').trim().toLowerCase();
    const v = String(inputs[key] ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
    if (k && v) pairs.push(`${k}=${v}`);
  }
  return pairs.join('&');
}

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
        fullPulling: false,
        fullPullDone: false,
        fullPullParentId: '',
        fullPullStats: null,
        checkpoint: null,
        pausedCheckpoint: null,
        loadingCheckpoint: Boolean(resolvedProviderId),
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

  const fetchCheckpointForModal = (targetPid) => {
    const cleanPid = String(targetPid || '').trim();
    if (!cleanPid) return;
    apiFetch(`/api/admin/providers/${Number(cleanPid)}/full-pull/checkpoint`, { silent: true })
      .then((cpRes) => {
        const curModal = state.modal;
        if (!curModal || curModal.type !== 'api-pull-products' || String(curModal.data?.providerId || '') !== cleanPid) {
          return;
        }
        setState({
          modal: {
            ...curModal,
            data: {
              ...(curModal.data || {}),
              checkpoint: cpRes?.exists ? cpRes.checkpoint : null,
              loadingCheckpoint: false,
            },
          },
        });
      })
      .catch(() => {
        const curModal = state.modal;
        if (curModal && curModal.type === 'api-pull-products' && String(curModal.data?.providerId || '') === cleanPid) {
          setState({
            modal: {
              ...curModal,
              data: { ...(curModal.data || {}), loadingCheckpoint: false },
            },
          });
        }
      });
  };

  if (resolvedProviderId) {
    fetchCheckpointForModal(resolvedProviderId);
  }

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
            loadingCheckpoint: Boolean(nextPid) && nextPid !== curPid,
          },
        },
      });
      if (nextPid && nextPid !== curPid) {
        fetchCheckpointForModal(nextPid);
      }
    })
    .catch(() => {
      const curModal = state.modal;
      if (curModal && curModal.type === 'api-pull-products') {
        setState({
          modal: {
            ...curModal,
            data: { ...(curModal.data || {}), loadingProviders: false, loadingCheckpoint: false },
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

  const DEFAULT_ABOUT_AR =
    'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.\nنوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.\n\nتأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.\n\nنضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.\n\nشكراً لثقتك بـ Jozef card!';
  const DEFAULT_ABOUT_EN =
    'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.\nWe provide the best prices, instant delivery, and 24/7 support.\n\nOur store was founded to be your #1 destination for all gaming and app enthusiasts.\n\nWe guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.\n\nThank you for trusting Jozef card!';
  const DEFAULT_TERMS_AR =
    '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.\n2. تأكد من صحة بياناتك قبل إتمام الطلب.\n3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.\n4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.\n5. الأسعار قابلة للتغيير حسب العروض.\n6. استخدام المتجر يعني الموافقة على جميع الشروط.\n\nللاستفسار: @jozef_card7 على تيليجرام.';
  const DEFAULT_TERMS_EN =
    '1. All products are digital and delivered instantly after payment.\n2. Please verify your details before completing your order.\n3. If there is any issue with a product, please contact support within 24 hours.\n4. Refunds are not issued after delivery unless a technical fault is proven.\n5. Prices are subject to change depending on offers.\n6. Using the store means agreeing to all terms.\n\nFor inquiries: @jozef_card7 on Telegram.';

  const buildFormattedCopyNode = (rawCopy) => {
    const container = el('div', {
      className:
        'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/50 dark:bg-[#0B0F17] p-4 text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line',
    });
    const text = String(rawCopy || '');
    const tokens = text.split(/(@jozef_card7|https:\/\/t\.me\/jozef_card7)/g);
    tokens.forEach((part) => {
      if (!part) return;
      if (part === '@jozef_card7' || part === 'https://t.me/jozef_card7') {
        container.appendChild(
          el('a', {
            href: 'https://t.me/jozef_card7',
            target: '_blank',
            rel: 'noopener noreferrer',
            dir: 'ltr',
            className: 'inline-block font-bold text-[#0284C7] dark:text-[#38BDF8] hover:underline',
            text: part,
          })
        );
      } else {
        container.appendChild(document.createTextNode(part));
      }
    });
    return container;
  };

  if (modal.type === 'about') {
    title = '🏆 Jozef card 🏆';
    const aboutCopy =
      normalizeSupportCopy(String((isAr ? settings.about_ar : settings.about_en) || '').trim()) ||
      (isAr ? DEFAULT_ABOUT_AR : DEFAULT_ABOUT_EN);
    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      buildFormattedCopyNode(aboutCopy),
      el('button', {
        type: 'button',
        className:
          'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer shadow-sm',
        text: isAr ? 'إغلاق' : 'Close',
        onClick: closeModal,
      })
    );
  } else if (modal.type === 'terms') {
    title = isAr ? '📜 شروط وأحكام Jozef card 📜' : '📜 Jozef card Terms & Conditions 📜';
    const termsCopy =
      normalizeSupportCopy(String((isAr ? settings.terms_ar : settings.terms_en) || '').trim()) ||
      (isAr ? DEFAULT_TERMS_AR : DEFAULT_TERMS_EN);
    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      buildFormattedCopyNode(termsCopy),
      el('button', {
        type: 'button',
        className:
          'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer shadow-sm',
        text: isAr ? 'موافق، إغلاق' : 'Confirm & Close',
        onClick: closeModal,
      })
    );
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
            className: 'text-[11px] text-slate-500 dark:text-slate-400',
            text: isAr
              ? `تغلق تلقائياً خلال ${wc.auto_close_sec} ثوانٍ`
              : `Auto-closes in ${wc.auto_close_sec}s`,
          })
        : null,
      el('button', {
        type: 'button',
        className:
          'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer shadow-sm',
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
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
    });

    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      el('p', {
        className: 'text-xs text-slate-600 dark:text-slate-300',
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
              'inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer shadow-sm',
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
              'inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] hover:bg-sky-50 dark:hover:bg-[#1E293B] text-slate-800 dark:text-white text-xs font-semibold cursor-pointer',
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
            'w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50 dark:bg-[#0B0F17] hover:bg-sky-100 dark:hover:bg-slate-800 text-[#0284C7] dark:text-[#38BDF8] text-xs font-semibold cursor-pointer',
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
        : orderMsgs.order_title_processing || (isAr ? 'تم تأكيد الطلب وإرساله للمزود' : 'Order Accepted & Processing');

    const receiptReply = String(
      order.provider_extracted_reply ||
        order.replay_api ||
        order.redeemed_code ||
        (isRejected ? order.admin_note : '') ||
        ''
    ).trim();

    const formatFullRawResponse = (rawVal) => {
      const str = String(rawVal || '').trim();
      if (!str) return '';
      try {
        return JSON.stringify(JSON.parse(str), null, 2);
      } catch {
        return str;
      }
    };
    const fullRawText = formatFullRawResponse(order.provider_raw_response);
    const fullReplayText = String(order.replay_api || '').trim();

    const boxCls = isRejected
      ? 'rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 p-4 flex items-start gap-3 text-rose-700 dark:text-rose-300'
      : 'rounded-xl bg-emerald-50/75 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 p-4 space-y-2 text-slate-800 dark:text-slate-100';

    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      !isRejected
        ? el(
            'div',
            {
              className:
                'rounded-2xl border border-emerald-200/90 dark:border-emerald-800/70 bg-gradient-to-b from-emerald-50/90 to-white dark:from-emerald-950/45 dark:to-[#0B0F17] p-5 text-center space-y-2.5 es-success-pop',
            },
            el(
              'div',
              {
                className:
                  'w-16 h-16 mx-auto rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-[0_10px_28px_-6px_rgba(16,185,129,0.6)] ring-4 ring-emerald-100 dark:ring-emerald-950/70',
              },
              svgIcon('check', 'w-8 h-8 stroke-[2.75] text-white')
            ),
            el('h3', {
              className: 'text-lg font-extrabold tracking-tight text-emerald-700 dark:text-emerald-300',
              text: t(lang, 'orderSuccessHeading'),
            }),
            el('p', {
              className: 'text-xs font-semibold text-slate-600 dark:text-slate-300',
              text: isCompleted
                ? t(lang, 'orderSuccessSub')
                : isAr
                  ? 'تم تأكيد الرصيد وإرسال الطلب إلى المزود بنجاح'
                  : 'Balance verified & order dispatched successfully',
            })
          )
        : null,
      el(
        'div',
        { className: boxCls },
        isRejected ? svgIcon('alert', 'w-6 h-6 shrink-0 mt-0.5') : null,
        el(
          'div',
          { className: 'min-w-0 flex-1 space-y-1.5' },
          el('p', {
            className: 'text-sm font-bold',
            text: `${t(lang, 'orderCode')}: ${order.order_code}`,
          }),
          el('p', {
            className: 'text-xs opacity-90',
            text: `${isAr ? order.product_name_ar : order.product_name_en} × ${order.quantity} · ${formatMoney(order.total_price_usd, currency, rates)}`,
          }),
          receiptReply
            ? el(
                'div',
                { className: 'pt-2 space-y-1.5' },
                el(
                  'div',
                  { className: 'flex items-center justify-between gap-2' },
                  el('span', {
                    className: 'text-[11px] font-bold text-slate-600 dark:text-slate-300',
                    text: isRejected
                      ? isAr ? 'رد المزود / سبب الرفض:' : 'Provider Reply / Reason:'
                      : isAr ? 'الرد / الكود المستلم:' : 'Received Reply / Code:',
                  }),
                  el(
                    'button',
                    {
                      type: 'button',
                      className:
                        'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer',
                      onClick: async () => {
                        await navigator.clipboard.writeText(receiptReply);
                        showToast(t(lang, 'copied'), 'success');
                      },
                    },
                    svgIcon('copy', 'w-3 h-3'),
                    el('span', { text: t(lang, 'copyFullResponse') })
                  )
                ),
                el('pre', {
                  dir: 'ltr',
                  className: `max-h-40 overflow-auto rounded-xl border bg-white dark:bg-[#0B0F17] p-2.5 text-xs font-mono-num font-bold whitespace-pre-wrap break-words leading-relaxed ${
                    isRejected
                      ? 'border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                      : 'border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                  }`,
                  text: receiptReply,
                })
              )
            : null,
          fullRawText || (fullReplayText && fullReplayText !== receiptReply)
            ? el(
                'details',
                { className: 'pt-1.5' },
                el('summary', {
                  className:
                    'cursor-pointer text-[11px] font-bold text-[#0284C7] dark:text-[#38BDF8] select-none',
                  text: t(lang, 'fullResponseTitle'),
                }),
                el(
                  'div',
                  { className: 'mt-2 space-y-2' },
                  fullReplayText && fullReplayText !== receiptReply
                    ? el('pre', {
                        dir: 'ltr',
                        className:
                          'max-h-40 overflow-auto rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] p-2.5 font-mono-num text-[11px] text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words',
                        text: fullReplayText,
                      })
                    : null,
                  fullRawText
                    ? el('pre', {
                        dir: 'ltr',
                        className:
                          'max-h-48 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] p-2.5 font-mono-num text-[11px] text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words',
                        text: fullRawText,
                      })
                    : null
                )
              )
            : null,
          (() => {
            const dur = getOrderDurationInfo(order, lang);
            return el('p', {
              className: 'text-[11px] font-semibold pt-1 opacity-80',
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
            'py-2.5 px-3 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] hover:bg-sky-50 dark:hover:bg-[#1E293B] text-slate-800 dark:text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'الرئيسية' : 'Home',
          onClick: () => {
            closeModal();
            navigate('store', { categoryId: null, product: null });
          },
        }),
        el('button', {
          type: 'button',
          className:
            'py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer shadow-sm',
          text: isAr ? 'صفحة الطلب' : 'Order Page',
          onClick: () => {
            closeModal();
            navigate('order-details', { order });
          },
        })
      )
    );
  } else if (modal.type === 'confirm-delete-category') {
    const cat = modal.data?.category || {};
    const subCount = Number(modal.data?.subCount || 0);
    const prodCount = Number(modal.data?.prodCount || 0);
    const catLabel = isAr ? cat.name_ar : cat.name_en || cat.name_ar;
    title = isAr ? 'تأكيد حذف القسم بالكامل' : 'Confirm Full Category Deletion';
    let deletingCat = false;

    const confirmDeleteBtn = el('button', {
      type: 'button',
      className:
        'flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer disabled:opacity-60',
      text: isAr ? 'نعم، حذف القسم وكل ما بداخله' : 'Yes, Delete Category & All Contents',
      onClick: async () => {
        if (deletingCat) return;
        deletingCat = true;
        confirmDeleteBtn.disabled = true;
        confirmDeleteBtn.textContent = isAr ? 'جاري الحذف...' : 'Deleting...';
        try {
          const res = await apiFetch(`/api/admin/categories/${cat.id}`, { method: 'DELETE' });
          const boot = await apiFetch('/api/bootstrap', { silent: true }).catch(() => null);
          if (boot) {
            setState({
              categories: boot.categories || state.categories,
              products: boot.products || state.products,
            });
          }
          await loadAdminData();
          closeModal();
          const pCnt = Number(res?.deleted_products_count || 0);
          showToast(
            isAr
              ? `تم حذف القسم بالكامل${pCnt > 0 ? ` مع ${pCnt} منتج` : ''}`
              : `Category deleted${pCnt > 0 ? ` along with ${pCnt} product(s)` : ''}`,
            'success'
          );
        } catch (err) {
          deletingCat = false;
          confirmDeleteBtn.disabled = false;
          confirmDeleteBtn.textContent = isAr
            ? 'نعم، حذف القسم وكل ما بداخله'
            : 'Yes, Delete Category & All Contents';
          showToast(err.message, 'error');
        }
      },
    });

    bodyContent = el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        {
          className:
            'rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 p-4 flex items-start gap-3 text-rose-800 dark:text-rose-200',
        },
        svgIcon('alert', 'w-5 h-5 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400'),
        el(
          'div',
          { className: 'space-y-1.5 text-xs leading-relaxed' },
          el('p', {
            className: 'font-bold',
            text: isAr
              ? `هل أنت متأكد من حذف القسم «${catLabel}»؟`
              : `Are you sure you want to delete «${catLabel}»?`,
          }),
          el('p', {
            text: isAr
              ? `سيتم حذف القسم مباشرةً مع جميع الأقسام الفرعية (${subCount}) وجميع المنتجات المرتبطة به (${prodCount}) من الواجهة ولوحة الإدارة.`
              : `This will immediately remove the category along with ${subCount} subcategory(s) and ${prodCount} product(s) from both Storefront and Admin.`,
          })
        )
      ),
      el(
        'div',
        { className: 'flex items-center gap-2.5' },
        el('button', {
          type: 'button',
          className:
            'px-4 py-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer',
          text: isAr ? 'إلغاء' : 'Cancel',
          onClick: closeModal,
        }),
        confirmDeleteBtn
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
            'rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 p-4 flex items-center gap-3 text-rose-700 dark:text-rose-300',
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
            'py-2.5 px-3 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] hover:bg-sky-50 dark:hover:bg-[#1E293B] text-slate-800 dark:text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'الرئيسية' : 'Home',
          onClick: () => {
            closeModal();
            navigate('store', { categoryId: null, product: null });
          },
        }),
        el('button', {
          type: 'button',
          className:
            'py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer shadow-sm',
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
          ? 'bg-[#0284C7] text-white border-[#0EA5E9]'
          : 'bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-sky-200 dark:border-slate-700'
      }`;
      jsonTabBtn.className = `px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer border ${
        vm === 'json'
          ? 'bg-[#0284C7] text-white border-[#0EA5E9]'
          : 'bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-sky-200 dark:border-slate-700'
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
            { className: 'rounded-xl border border-slate-800 bg-[#0B0F17] overflow-hidden' },
            el(
              'div',
              { className: 'flex items-center justify-between px-3.5 py-2 bg-[#111827] border-b border-slate-800 text-[11px] text-slate-200' },
              el('span', { dir: 'ltr', className: 'font-mono-num', text: 'GET /api/client/api/products' }),
              el(
                'button',
                {
                  type: 'button',
                  className: 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-semibold cursor-pointer',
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
          { className: 'max-h-[54vh] overflow-auto rounded-xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]' },
          el(
            'table',
            { className: 'w-full text-xs text-start' },
            el(
              'thead',
              { className: 'sticky top-0 bg-sky-50 dark:bg-[#111827] text-slate-800 dark:text-slate-200' },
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
              { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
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
                      { className: 'hover:bg-sky-50/70 dark:hover:bg-[#1E293B]/60' },
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]', text: String(p.id) }),
                      el(
                        'td',
                        { className: 'p-2.5' },
                        el('div', { className: 'font-semibold text-slate-900 dark:text-white', text: p.name }),
                        el('div', { className: 'text-[11px] text-slate-500 dark:text-slate-400', text: p.category_name || '' })
                      ),
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num font-bold text-emerald-600 dark:text-emerald-400', text: formatUsdPrecise(p.price || 0) }),
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num text-slate-700 dark:text-slate-300', text: `${p.min_qty} - ${p.max_qty}` }),
                      el('td', { dir: 'ltr', className: 'p-2.5 font-mono-num text-[#0284C7] dark:text-[#38BDF8]', text: (p.params || []).join(', ') || '-' })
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
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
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
            force_refresh: Boolean(d.fetched),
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
          'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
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
      if (n === 'technorex' || n === 'alfaore_store') return isAr ? 'تيكنو ريكس' : 'Technorex';
      if (n === 'ahminix' || n === 'zein_store') return isAr ? 'أحمينكس' : 'Ahminix';
      return isAr ? 'مقداد' : 'Meqdad';
    };

    const selectedProviderObj = providers.find((p) => String(p.id) === String(d.providerId)) || null;

    const providerSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2.5 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          const nextPid = e.target.value;
          updateModalData({
            providerId: nextPid,
            fetched: false,
            items: [],
            selectedCodes: [],
            contentCatId: '0',
            contentBreadcrumb: [],
            remoteCategories: [],
            loadingContent: false,
            checkpoint: null,
            pausedCheckpoint: null,
            fullPullStats: null,
            loadingCheckpoint: Boolean(nextPid),
            error: '',
          });
          if (nextPid) {
            apiFetch(`/api/admin/providers/${Number(nextPid)}/full-pull/checkpoint`, { silent: true })
              .then((cpRes) => {
                if (state.modal?.type === 'api-pull-products' && String(state.modal.data?.providerId || '') === String(nextPid)) {
                  updateModalData({
                    checkpoint: cpRes?.exists ? cpRes.checkpoint : null,
                    loadingCheckpoint: false,
                  });
                }
              })
              .catch(() => {
                if (state.modal?.type === 'api-pull-products' && String(state.modal.data?.providerId || '') === String(nextPid)) {
                  updateModalData({ loadingCheckpoint: false });
                }
              });
          }
        },
      },
      el('option', {
        value: '',
        text: isAr ? '— اختر الموقع / المزوّد المراد السحب منه —' : '— Select External Provider —',
        selected: !d.providerId,
      }),
      ...providers.map((pr) =>
        el('option', {
          value: String(pr.id),
          text: `${pr.name} — ${formatProvTypeLabel(pr.provider_type)}`,
          selected: String(d.providerId) === String(pr.id),
        })
      )
    );

    const searchKeywordInput = el('input', {
      type: 'text',
      value: d.search || '',
      placeholder: isAr ? 'اكتب اسم المنتج أو كلمة البحث (مثل: ببجي أو PUBG أو Free Fire)...' : 'Search keyword (e.g. PUBG, Free Fire)...',
      className:
        'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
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
        'flex-1 min-w-[190px] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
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
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        if (modal.data) modal.data.profitPercent = e.target.value;
      },
    });

    const fullPullParentSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          if (modal.data) modal.data.fullPullParentId = e.target.value;
        },
      },
      el('option', {
        value: '',
        text: isAr
          ? 'نسخ في الأقسام الرئيسية للمتجر (مطابق لأصل المزوّد)'
          : 'Clone directly at storefront root (exact mirror)',
        selected: !d.fullPullParentId,
      }),
      ...treeCategoryOptions.map((opt) =>
        el('option', {
          value: String(opt.id),
          text: isAr ? `داخل القسم: ${opt.indentedLabel}` : `Inside: ${opt.indentedLabel}`,
          title: opt.pathLabel,
          selected: String(d.fullPullParentId || '') === String(opt.id),
        })
      )
    );

    const fullPullStatusBox = el('div', {
      className: d.fullPullStats || d.fullPulling
        ? 'rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2 text-xs'
        : 'hidden',
    });

    const renderFullPullStatusBox = (stats) => {
      if (!stats) {
        fullPullStatusBox.className = 'hidden';
        fullPullStatusBox.replaceChildren();
        return;
      }
      const isPausedRateLimit = Boolean(stats.paused);
      fullPullStatusBox.className = isPausedRateLimit
        ? 'rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 p-3 space-y-2 text-xs'
        : 'rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2 text-xs';
      const pct = stats.done
        ? 100
        : (stats.mode === 'flat' || stats.mode === 'reconcile') && stats.flatTotal > 0
          ? Math.min(98, Math.max(8, Math.round((stats.flatOffset / stats.flatTotal) * 100)))
          : Math.min(92, Math.max(10, Math.round((stats.processedNodes / Math.max(1, stats.processedNodes + stats.pendingNodes)) * 100)));

      const countdownSpan = isPausedRateLimit
        ? el('span', {
            className: 'font-mono-num text-amber-800 dark:text-amber-200 font-bold',
            text: isAr
              ? `انتظار مقترح: ${Number(stats.retryAfterSec || 10)}ث`
              : `Suggested wait: ${Number(stats.retryAfterSec || 10)}s`,
          })
        : null;

      if (isPausedRateLimit && Number(stats.retryAfterSec || 0) > 0 && countdownSpan) {
        let remSec = Number(stats.retryAfterSec || 0);
        const timer = setInterval(() => {
          if (!state.modal || state.modal.type !== 'api-pull-products' || state.modal.data?.fullPulling) {
            clearInterval(timer);
            return;
          }
          remSec = Math.max(0, remSec - 1);
          countdownSpan.textContent = remSec > 0
            ? (isAr ? `متبقي: ${remSec}ث للاستكمال الآمن` : `Wait: ${remSec}s`)
            : (isAr ? 'جاهز للاستكمال الآمن الآن ✓' : 'Ready to resume ✓');
          if (remSec <= 0) clearInterval(timer);
        }, 1000);
      }

      fullPullStatusBox.replaceChildren(
        el(
          'div',
          {
            className: `flex items-center justify-between gap-2 font-bold ${
              isPausedRateLimit ? 'text-amber-900 dark:text-amber-200' : 'text-emerald-800 dark:text-emerald-200'
            }`,
          },
          el('span', {
            text: isPausedRateLimit
              ? isAr
                ? '⏸ توقف مؤقت لحماية الحساب من الحظر (429) — تم حفظ التقدم بنجاح'
                : '⏸ Paused safely on Rate Limit (429) — Partial progress saved'
              : stats.done
                ? isAr
                  ? 'اكتمل السحب الكامل والربط للشحن الفوري بنجاح ✅'
                  : 'Full catalog clone & instant-fulfillment binding complete ✅'
                : stats.mode === 'reconcile'
                  ? isAr
                    ? `جاري فحص واستكمال الباقات والأقسام العميقة (دفعة ${stats.batches})...`
                    : `Verifying & linking remaining deep packages (batch ${stats.batches})...`
                  : stats.mode === 'flat'
                    ? isAr
                      ? `جاري سحب الكتالوج المتسلسل من المزوّد (دفعة ${stats.batches})...`
                      : `Pulling provider catalog sequentially (batch ${stats.batches})...`
                    : isAr
                      ? `جاري سحب شجرة المزوّد والأقسام الفرعية بعمق كامل (دفعة ${stats.batches})...`
                      : `Cloning full provider category tree (batch ${stats.batches})...`,
          }),
          el('span', { className: 'font-mono-num', text: `${pct}%` })
        ),
        el(
          'div',
          {
            className: `w-full h-2 rounded-full overflow-hidden ${
              isPausedRateLimit ? 'bg-amber-200/80 dark:bg-amber-950' : 'bg-emerald-200/70 dark:bg-emerald-950'
            }`,
          },
          el('div', {
            className: `h-full transition-all duration-200 ${isPausedRateLimit ? 'bg-amber-500' : 'bg-emerald-600'}`,
            style: `width: ${pct}%`,
          })
        ),
        el(
          'div',
          {
            className: `flex flex-wrap items-center gap-3 text-[11px] font-semibold font-mono-num ${
              isPausedRateLimit ? 'text-amber-900 dark:text-amber-100' : 'text-emerald-900 dark:text-emerald-100'
            }`,
          },
          el('span', {
            text: isAr
              ? `أقسام رئيسية: +${stats.rootCategoriesCreated} (${stats.rootCategoriesUpdated} محدّثة)`
              : `Root Cats +${stats.rootCategoriesCreated} (↻${stats.rootCategoriesUpdated})`,
          }),
          el('span', {
            text: isAr
              ? `أقسام فرعية: +${stats.subCategoriesCreated} (${stats.subCategoriesUpdated} محدّثة)`
              : `Subcategories +${stats.subCategoriesCreated} (↻${stats.subCategoriesUpdated})`,
          }),
          el('span', {
            text: isAr
              ? `باقات/منتجات مربوطة: +${stats.productsImported} (${stats.productsUpdated} محدّثة)`
              : `Bound Packages +${stats.productsImported} (↻${stats.productsUpdated})`,
          }),
          stats.maxDepthReached > 0
            ? el('span', {
                text: isAr ? `أقصى عمق: ${stats.maxDepthReached}` : `Max Depth: ${stats.maxDepthReached}`,
              })
            : null,
          stats.rateLimit
            ? el('span', {
                dir: 'ltr',
                text: `Rate: ${stats.rateLimit.rpm} rpm / ${stats.rateLimit.min_delay_ms}ms`,
              })
            : null
        ),
        isPausedRateLimit
          ? el(
              'div',
              { className: 'pt-1 flex flex-wrap items-center justify-between gap-2' },
              countdownSpan,
              el(
                'button',
                {
                  type: 'button',
                  className:
                    'px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer',
                  text: isAr ? 'استكمال السحب من نقطة التوقف ▶' : 'Resume from Checkpoint ▶',
                  onClick: () => runFullCatalogPull({ resumeCheckpoint: modal.data?.pausedCheckpoint || modal.data?.checkpoint }),
                }
              )
            )
          : null
      );
    };

    if (d.fullPullStats) {
      renderFullPullStatusBox(d.fullPullStats);
    }

    const fullPullBtnEl = el('button', {
      type: 'button',
      disabled: Boolean(d.fullPulling || d.loading || d.loadingContent),
      className:
        'px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60 shadow-xs',
      text: d.fullPulling
        ? isAr
          ? 'جاري السحب الكامل...'
          : 'Pulling Full Catalog...'
        : isAr
          ? 'سحب كامل 😎'
          : 'Full Pull 😎',
    });

    const runFullCatalogPull = async (pullOpts = {}) => {
      const resumeCp = pullOpts?.resumeCheckpoint || null;
      if (!d.providerId) {
        updateModalData({
          error: isAr ? 'يرجى اختيار الموقع / المزوّد أولاً' : 'Please select a provider first',
        });
        return;
      }
      if (modal.data) {
        modal.data.fullPulling = true;
        modal.data.fullPullDone = false;
        modal.data.pausedCheckpoint = null;
        modal.data.error = '';
      }
      fullPullBtnEl.disabled = true;
      fullPullBtnEl.textContent = isAr ? 'جاري السحب الكامل...' : 'Pulling Full Catalog...';

      const provIdNum = Number(d.providerId);
      const profitVal = Number(profitPctInput.value ?? resumeCp?.profit_percent ?? d.profitPercent ?? 0) || 0;
      const rootParentId = resumeCp?.parent_category_id
        ? Number(resumeCp.parent_category_id)
        : fullPullParentSelect.value
          ? Number(fullPullParentSelect.value)
          : null;

      const cpMode = String(resumeCp?.mode || 'tree');
      const visitedExtIds = new Set(
        Array.isArray(resumeCp?.visited_ids) && resumeCp.visited_ids.length > 0 ? resumeCp.visited_ids.map(String) : ['0']
      );
      const queue =
        resumeCp && cpMode === 'tree' && Array.isArray(resumeCp.queue_items) && resumeCp.queue_items.length > 0
          ? resumeCp.queue_items.map((q) => ({
              external_id: String(q.external_id ?? '0'),
              local_parent_id: q.local_parent_id ? Number(q.local_parent_id) : rootParentId,
              sort_order: Number(q.sort_order ?? 0),
              depth: Number(q.depth ?? 1),
            }))
          : [{ external_id: '0', local_parent_id: rootParentId, sort_order: 0, depth: 0 }];

      const cpStats = resumeCp?.stats && typeof resumeCp.stats === 'object' ? resumeCp.stats : {};
      const stats = {
        batches: Number(cpStats.batches || 0),
        processedNodes: Number(cpStats.processedNodes || 0),
        pendingNodes: queue.length,
        categoriesCreated: Number(cpStats.categoriesCreated || 0),
        categoriesUpdated: Number(cpStats.categoriesUpdated || 0),
        rootCategoriesCreated: Number(cpStats.rootCategoriesCreated || 0),
        rootCategoriesUpdated: Number(cpStats.rootCategoriesUpdated || 0),
        subCategoriesCreated: Number(cpStats.subCategoriesCreated || 0),
        subCategoriesUpdated: Number(cpStats.subCategoriesUpdated || 0),
        productsImported: Number(cpStats.productsImported || 0),
        productsUpdated: Number(cpStats.productsUpdated || 0),
        maxDepthReached: Number(cpStats.maxDepthReached || 0),
        mode: cpMode,
        flatOffset: Number(resumeCp?.flat_offset || 0),
        flatTotal: Number(resumeCp?.flat_total || 0),
        done: false,
        paused: false,
        retryAfterSec: 0,
        lastError: '',
        rateLimit: null,
      };
      const accumulateBatchStats = (res) => {
        stats.categoriesCreated += Number(res.categories_created || 0);
        stats.categoriesUpdated += Number(res.categories_updated || 0);
        stats.rootCategoriesCreated += Number(res.root_categories_created || 0);
        stats.rootCategoriesUpdated += Number(res.root_categories_updated || 0);
        stats.subCategoriesCreated += Number(res.sub_categories_created || 0);
        stats.subCategoriesUpdated += Number(res.sub_categories_updated || 0);
        stats.productsImported += Number(res.products_imported || 0);
        stats.productsUpdated += Number(res.products_updated || 0);
        const depthVal = Number(res.max_depth_reached || 0);
        if (depthVal > stats.maxDepthReached) stats.maxDepthReached = depthVal;
        if (res.rate_limit) stats.rateLimit = res.rate_limit;
      };
      renderFullPullStatusBox(stats);

      const handleRateLimitPause = (batchRes, pauseMode, remainingQ, offsetVal, totalVal) => {
        const retrySec = Math.max(2, Number(batchRes?.retry_after_sec || 10));
        const cpSnapshot = {
          provider_id: provIdNum,
          status: 'paused_rate_limit',
          mode: pauseMode,
          parent_category_id: rootParentId,
          profit_percent: profitVal,
          queue_items: remainingQ,
          visited_ids: Array.from(visitedExtIds),
          flat_offset: offsetVal,
          flat_total: totalVal,
          stats: { ...stats },
          last_error: String(batchRes?.error || ''),
          retry_after_sec: retrySec,
        };
        stats.paused = true;
        stats.done = false;
        stats.retryAfterSec = retrySec;
        stats.lastError = cpSnapshot.last_error;
        stats.pendingNodes = remainingQ.length;
        if (modal.data) {
          modal.data.fullPulling = false;
          modal.data.fullPullDone = false;
          modal.data.fullPullStats = stats;
          modal.data.pausedCheckpoint = cpSnapshot;
          modal.data.checkpoint = cpSnapshot;
        }
        renderFullPullStatusBox(stats);
        showToast(
          isAr
            ? `توقف مؤقت بسبب حد الطلبات (انتظر ${retrySec}ث) — تم حفظ ${stats.productsImported + stats.productsUpdated} منتج`
            : `Paused on rate limit (${retrySec}s) — partial progress saved`,
          'error'
        );
      };

      try {
        let isFreshStartCall = !resumeCp;
        let useFlatFallback = resumeCp ? cpMode === 'flat' : false;
        let resumeDirectlyIntoReconcile = Boolean(resumeCp && cpMode === 'reconcile');
        let flatOffset = resumeCp ? Number(resumeCp.flat_offset || 0) : 0;

        if (!resumeDirectlyIntoReconcile) {
          while (true) {
            if (!state.modal || state.modal.type !== 'api-pull-products') break;

            let batchRes;
            if (useFlatFallback) {
              stats.batches += 1;
              batchRes = await apiFetch(`/api/admin/providers/${provIdNum}/full-pull/batch`, {
                method: 'POST',
                body: {
                  use_flat_fallback: true,
                  flat_fallback_offset: flatOffset,
                  flat_batch_size: 50,
                  parent_category_id: rootParentId,
                  profit_percent: profitVal,
                  accumulated_stats: stats,
                  fresh_start: isFreshStartCall,
                },
                silent: true,
              });
              isFreshStartCall = false;
              accumulateBatchStats(batchRes);
              if (batchRes.rate_limited || batchRes.paused) {
                handleRateLimitPause(
                  batchRes,
                  'flat',
                  [],
                  Number(batchRes.flat_next_offset ?? flatOffset),
                  Number(batchRes.flat_total || stats.flatTotal || 0)
                );
                return;
              }
              stats.mode = 'flat';
              stats.flatOffset = Number(batchRes.flat_next_offset || 0);
              stats.flatTotal = Number(batchRes.flat_total || 0);
              flatOffset = stats.flatOffset;
              renderFullPullStatusBox(stats);
              if (batchRes.done || flatOffset >= stats.flatTotal || stats.batches >= 250) break;
            } else {
              if (queue.length === 0) break;
              const batchNodes = queue.splice(0, 6);
              stats.batches += 1;
              batchRes = await apiFetch(`/api/admin/providers/${provIdNum}/full-pull/batch`, {
                method: 'POST',
                body: {
                  queue_items: batchNodes,
                  pending_tail_queue: queue,
                  visited_ids: Array.from(visitedExtIds),
                  accumulated_stats: stats,
                  parent_category_id: rootParentId,
                  profit_percent: profitVal,
                  batch_size: 6,
                  fresh_start: isFreshStartCall,
                },
                silent: true,
              });
              isFreshStartCall = false;
              accumulateBatchStats(batchRes);
              stats.processedNodes += Number(batchRes.processed_nodes || 0);

              if (batchRes.rate_limited || batchRes.paused) {
                const retryQueue = [
                  ...(Array.isArray(batchRes.remaining_queue_items) ? batchRes.remaining_queue_items : batchNodes),
                  ...queue,
                  ...(Array.isArray(batchRes.discovered_children) ? batchRes.discovered_children : []),
                ];
                handleRateLimitPause(batchRes, 'tree', retryQueue, 0, 0);
                return;
              }

              if (batchRes.should_flat_fallback) {
                useFlatFallback = true;
                stats.mode = 'flat';
                renderFullPullStatusBox(stats);
                continue;
              }

              const discovered = Array.isArray(batchRes.discovered_children) ? batchRes.discovered_children : [];
              for (const ch of discovered) {
                const cid = String(ch?.external_id || '').trim();
                if (!cid || visitedExtIds.has(cid)) continue;
                visitedExtIds.add(cid);
                queue.push({
                  external_id: cid,
                  local_parent_id: ch.local_parent_id ? Number(ch.local_parent_id) : rootParentId,
                  sort_order: Number(ch.sort_order ?? 0),
                  depth: Number(ch.depth ?? 1),
                });
              }
              stats.pendingNodes = queue.length;
              renderFullPullStatusBox(stats);
              if (queue.length === 0 || stats.batches >= 250) break;
            }
          }
        }

        // Post-BFS Reconciliation Sweep: ensure any deeper Level 3/4 categories/packages exposed in flat catalog aren't missed
        if ((!useFlatFallback || resumeDirectlyIntoReconcile) && state.modal && state.modal.type === 'api-pull-products' && stats.batches < 250) {
          let recOffset = resumeDirectlyIntoReconcile ? flatOffset : 0;
          stats.mode = 'reconcile';
          stats.flatOffset = recOffset;
          if (!resumeDirectlyIntoReconcile) stats.flatTotal = 0;
          renderFullPullStatusBox(stats);
          while (stats.batches < 300) {
            if (!state.modal || state.modal.type !== 'api-pull-products') break;
            stats.batches += 1;
            const recRes = await apiFetch(`/api/admin/providers/${provIdNum}/full-pull/batch`, {
              method: 'POST',
              body: {
                reconcile_flat: true,
                flat_fallback_offset: recOffset,
                flat_batch_size: 50,
                parent_category_id: rootParentId,
                profit_percent: profitVal,
                accumulated_stats: stats,
              },
              silent: true,
            });
            accumulateBatchStats(recRes);
            if (recRes.rate_limited || recRes.paused) {
              handleRateLimitPause(
                recRes,
                'reconcile',
                [],
                Number(recRes.flat_next_offset ?? recOffset),
                Number(recRes.flat_total || stats.flatTotal || 0)
              );
              return;
            }
            if (recRes.reconcile_skipped) break;
            stats.flatOffset = Number(recRes.flat_next_offset || 0);
            stats.flatTotal = Number(recRes.flat_total || 0);
            recOffset = stats.flatOffset;
            renderFullPullStatusBox(stats);
            if (recRes.done || recOffset >= stats.flatTotal) break;
          }
        }

        stats.done = true;
        stats.paused = false;
        stats.pendingNodes = 0;
        if (modal.data) {
          modal.data.fullPulling = false;
          modal.data.fullPullDone = true;
          modal.data.fullPullStats = stats;
          modal.data.checkpoint = null;
          modal.data.pausedCheckpoint = null;
        }
        renderFullPullStatusBox(stats);
        showToast(
          isAr
            ? `اكتمل السحب: ${stats.rootCategoriesCreated + stats.rootCategoriesUpdated} قسم رئيسي · ${stats.subCategoriesCreated + stats.subCategoriesUpdated} قسم فرعي · +${stats.productsImported} باقة جديدة (${stats.productsUpdated} محدّثة)`
            : `Full pull done: +${stats.rootCategoriesCreated} root, +${stats.subCategoriesCreated} sub, +${stats.productsImported} products`,
          'success'
        );
        await loadAdminData();
      } catch (err) {
        if (modal.data) {
          modal.data.fullPulling = false;
          modal.data.fullPullStats = stats;
        }
        updateModalData({
          fullPulling: false,
          fullPullStats: stats,
          error: err.message || (isAr ? 'تعذر إكمال السحب الكامل من المزوّد' : 'Full catalog pull failed'),
        });
      } finally {
        fullPullBtnEl.disabled = false;
        fullPullBtnEl.textContent = isAr ? 'سحب كامل 😎' : 'Full Pull 😎';
      }
    };

    fullPullBtnEl.addEventListener('click', () => runFullCatalogPull());

    // Live UI refs for zero-scroll-jump checkbox selection
    const selectionSummaryEl = el('span', {
      className: 'text-xs font-bold text-slate-900 dark:text-white',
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
        rc.rowEl.classList.toggle('bg-sky-50', checked);
        rc.rowEl.classList.toggle('dark:bg-sky-950/35', checked);
        rc.rowEl.classList.toggle('hover:bg-sky-50/50', !checked);
        rc.rowEl.classList.toggle('dark:hover:bg-[#1E293B]/50', !checked);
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
          'px-2 py-0.5 rounded text-[10px] font-semibold bg-sky-50 hover:bg-sky-100 text-[#0284C7] border border-sky-200 dark:bg-sky-950/60 dark:border-sky-800 dark:text-sky-300 cursor-pointer whitespace-nowrap',
        text: isAr ? `حقول الإدخال المطلوبة (${reqFields.length})` : `Required Inputs (${reqFields.length})`,
      });

      const reqEditorBox = el('div', {
        className: 'hidden mt-2 pt-2 border-t border-sky-100 dark:border-slate-800 space-y-1.5',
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
                'w-28 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-[11px] font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400',
              onInput: (e) => {
                fld.key = e.target.value.trim();
              },
            }),
            el('input', {
              type: 'text',
              value: fld.label_ar || '',
              placeholder: isAr ? 'التسمية بالعربية' : 'Arabic label',
              className:
                'flex-1 min-w-[110px] rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-[11px] text-slate-900 dark:text-white placeholder:text-slate-400',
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
                'flex-1 min-w-[100px] rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-[11px] text-slate-900 dark:text-white placeholder:text-slate-400',
              onInput: (e) => {
                fld.label_en = e.target.value;
              },
            }),
            el('button', {
              type: 'button',
              className:
                'px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 dark:bg-rose-950/60 dark:border-rose-800 dark:text-rose-300 text-[10px] font-bold cursor-pointer',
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
                'px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:border-emerald-800 dark:text-emerald-300 text-[10px] font-bold cursor-pointer',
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
              ? 'bg-sky-50 dark:bg-sky-950/35'
              : 'hover:bg-sky-50/50 dark:hover:bg-[#1E293B]/50'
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
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:border-emerald-800 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/60 dark:border-rose-800 dark:text-rose-300'
                  }`,
                  text: isAvail
                    ? isAr ? 'متاح' : 'Available'
                    : isAr ? 'غير متاح (ضبابي)' : 'Unavailable',
                }),
                el('span', {
                  className:
                    'px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap bg-sky-50 text-[#0284C7] border border-sky-200 dark:bg-sky-950/60 dark:border-sky-800 dark:text-sky-300 font-mono-num',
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
              className: 'font-bold text-emerald-600 dark:text-emerald-400',
              text: formatUsdPrecise(item.price || 0),
            }),
            el('p', {
              className: 'text-[10px] text-slate-400 dark:text-slate-500',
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
                'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer',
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

          // 1. Provider, Search & Full Clone
          el(
            'div',
            { className: 'space-y-2.5 rounded-xl border border-sky-200 dark:border-slate-800 p-3.5 bg-sky-50/50 dark:bg-[#0B0F17]' },
            el('div', { className: 'space-y-1' },
              el('label', {
                className: 'block text-[11px] font-bold text-slate-700 dark:text-slate-300',
                text: isAr ? '1) الموقع / المزوّد' : '1) Provider Site',
              }),
              providerSelect,
              selectedProviderObj
                ? el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-2 pt-1 text-[10px]' },
                    el('span', {
                      className:
                        'px-2 py-0.5 rounded-full bg-sky-100 dark:bg-sky-950/60 text-[#0284C7] dark:text-sky-300 font-bold',
                      text: isAr
                        ? `المبرمج: ${formatProvTypeLabel(selectedProviderObj.provider_type)}`
                        : `Programmer: ${formatProvTypeLabel(selectedProviderObj.provider_type)}`,
                    }),
                    el('span', {
                      className:
                        'px-2 py-0.5 rounded-full bg-emerald-100/80 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold',
                      text: isAr
                        ? 'حماية السحب التلقائي ومنع الحظر مفعّلة 🛡️'
                        : 'Auto Pull Protection Enabled 🛡️',
                    })
                  )
                : null
            ),
            d.checkpoint &&
            !d.fullPulling &&
            !d.fullPullStats?.paused &&
            (d.checkpoint.status === 'paused_rate_limit' ||
              (d.checkpoint.status === 'running' &&
                ((Array.isArray(d.checkpoint.queue_items) && d.checkpoint.queue_items.length > 0) ||
                  (Number(d.checkpoint.flat_total || 0) > 0 && Number(d.checkpoint.flat_offset || 0) < Number(d.checkpoint.flat_total || 0)))))
              ? el(
                  'div',
                  {
                    className:
                      'rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 p-3 flex flex-wrap items-center justify-between gap-2 text-xs',
                  },
                  el(
                    'div',
                    { className: 'space-y-0.5 text-amber-900 dark:text-amber-100' },
                    el('p', {
                      className: 'font-bold',
                      text:
                        d.checkpoint.status === 'paused_rate_limit'
                          ? isAr
                            ? 'يوجد سحب كامل متوقف مؤقتاً بسبب حد الطلبات (429) — يمكن الاستكمال بدون فقدان البيانات'
                            : 'Paused Full Pull checkpoint available (rate limited)'
                          : isAr
                            ? 'توجد نقطة استكمال محفوظة لعملية سحب سابقة غير مكتملة'
                            : 'Incomplete Full Pull checkpoint saved',
                    }),
                    el('p', {
                      className: 'text-[11px] font-mono-num opacity-90',
                      text: isAr
                        ? `الوضع: ${d.checkpoint.mode} · مستورد: +${Number(d.checkpoint.stats?.productsImported || 0)} · محدّث: ${Number(d.checkpoint.stats?.productsUpdated || 0)}${
                            d.checkpoint.queue_items?.length
                              ? ` · متبقي ${d.checkpoint.queue_items.length} قسم`
                              : d.checkpoint.flat_total > 0
                                ? ` · ${d.checkpoint.flat_offset}/${d.checkpoint.flat_total}`
                                : ''
                          }`
                        : `Mode: ${d.checkpoint.mode} · Imported +${Number(d.checkpoint.stats?.productsImported || 0)}`,
                    })
                  ),
                  el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-1.5' },
                    el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer',
                      text: isAr ? 'استكمال من نقطة التوقف ▶' : 'Resume Checkpoint ▶',
                      onClick: () => runFullCatalogPull({ resumeCheckpoint: d.checkpoint }),
                    }),
                    el('button', {
                      type: 'button',
                      className:
                        'px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-[#0B0F17] text-amber-800 dark:text-amber-200 text-[11px] font-semibold cursor-pointer',
                      text: isAr ? 'تصفير' : 'Clear',
                      onClick: async () => {
                        await apiFetch(`/api/admin/providers/${Number(d.providerId)}/full-pull/checkpoint`, {
                          method: 'DELETE',
                          silent: true,
                        }).catch(() => null);
                        updateModalData({ checkpoint: null, pausedCheckpoint: null, fullPullStats: null });
                      },
                    })
                  )
                )
              : null,
            el('div', { className: 'space-y-1' },
              el('label', {
                className: 'block text-[11px] font-bold text-slate-700 dark:text-slate-300',
                text: isAr ? '2) البحث أو السحب الكامل للمزود' : '2) Search or Full Catalog Clone',
              }),
              el(
                'div',
                { className: 'flex flex-wrap items-center gap-2' },
                searchKeywordInput,
                el('button', {
                  type: 'button',
                  disabled: Boolean(d.loading || d.fullPulling),
                  className:
                    'px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60',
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
                  disabled: Boolean(d.loadingContent || d.fullPulling),
                  className:
                    'px-3.5 py-2.5 rounded-xl bg-white hover:bg-sky-50 dark:bg-[#111827] dark:hover:bg-[#1E293B] border border-sky-200 dark:border-slate-700 text-[#0284C7] dark:text-[#38BDF8] text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60',
                  text: d.loadingContent
                    ? isAr
                      ? 'جاري تصفح الأقسام...'
                      : 'Loading tree...'
                    : isAr
                      ? 'تصفح أقسام المزوّد'
                      : 'Browse Categories',
                  onClick: () => runFetchContentCategory('0', []),
                }),
                fullPullBtnEl
              ),
              el(
                'div',
                { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1.5' },
                el('div', { className: 'sm:col-span-2 space-y-1' },
                  el('label', {
                    className: 'block text-[10px] font-semibold text-slate-600 dark:text-slate-300',
                    text: isAr ? 'وجهة السحب الكامل (يحافظ على المسارات والترتيب الأصلي)' : 'Full Pull Root Placement (preserves full hierarchy)',
                  }),
                  fullPullParentSelect
                ),
                el('div', { className: 'space-y-1' },
                  el('label', {
                    className: 'block text-[10px] font-semibold text-slate-600 dark:text-slate-300',
                    text: isAr ? 'نسبة الربح %' : 'Profit Margin %',
                  }),
                  profitPctInput
                )
              ),
              fullPullStatusBox,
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
                  { className: 'pt-2 border-t border-sky-200 dark:border-slate-800 space-y-2' },
                  el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-1.5 text-[11px]' },
                    el('button', {
                      type: 'button',
                      className:
                        'px-2 py-0.5 rounded-md bg-white dark:bg-[#1E293B] border border-sky-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-semibold cursor-pointer',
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
                            'px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/60 text-[#0284C7] dark:text-sky-200 font-semibold cursor-pointer',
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
                              'px-2.5 py-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:border-[#0EA5E9] text-[11px] font-semibold text-slate-800 dark:text-white cursor-pointer',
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
                            'px-2.5 py-1 rounded-lg bg-white dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-white cursor-pointer',
                          text: isAr ? 'تحديد الكل' : 'Select All',
                          onClick: () => {
                            for (const it of items) selectedSet.add(String(it.provider_product_code));
                            syncSelectionUiInPlace();
                          },
                        }),
                        el('button', {
                          type: 'button',
                          className:
                            'px-2.5 py-1 rounded-lg bg-white dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-white cursor-pointer',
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
                      className: 'text-xs text-slate-500 dark:text-slate-400 py-4 text-center rounded-xl border border-dashed border-sky-200 dark:border-slate-700',
                      text: isAr ? 'لم يتم العثور على منتجات مطابقة عند المزوّد' : 'No matching items found at provider',
                    })
                  : el(
                      'div',
                      { className: 'max-h-64 overflow-y-auto rounded-xl border border-sky-200 dark:border-slate-800 divide-y divide-sky-100 dark:divide-slate-800 bg-white dark:bg-[#0B0F17]' },
                      ...items.map(buildItemRow)
                    )
              )
            : null,

          // 3. Target Hierarchical Category & Single-List Import
          items.length > 0
            ? el(
                'div',
                { className: 'space-y-3 rounded-xl border border-sky-200 dark:border-slate-800 p-3.5 bg-sky-50/50 dark:bg-[#0B0F17]' },
                el('p', {
                  className: 'text-xs font-bold text-slate-900 dark:text-white',
                  text: isAr ? '3) تحديد الوجهة لاستيراد العناصر المحددة:' : '3) Choose Destination for Selected Items:',
                }),
                el('div', { className: 'space-y-1' },
                  el('label', {
                    className: 'block text-[11px] font-semibold text-slate-700 dark:text-slate-300',
                    text: isAr ? 'القسم / الفئة الوجهة (يدعم جميع المستويات)' : 'Destination Category (Any Level)',
                  }),
                  destCatSelect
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
          'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2.5 text-xs text-slate-900 dark:text-white',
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
          text: pr.name,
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
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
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
            className: 'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer',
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
          'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer disabled:opacity-60',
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
          { className: 'space-y-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed list-disc ps-4' },
          ...bullets.map((b) => el('li', { text: b }))
        )
      );

    bodyContent = el(
      'div',
      { className: 'space-y-4 text-start' },
      guideCard(
        isAr ? '1. كيف تعمل العملات وسعر الصرف داخل المتجر؟' : '1. How Store Currencies & Exchange Rates Work',
        'border-sky-200 dark:border-sky-500/30 bg-sky-50/70 dark:bg-[#0B0F17]',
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
        'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/25',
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
        'border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/25',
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
          'w-full py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer',
        text: isAr ? 'فهمت، إغلاق الدليل' : 'Got it, Close Guide',
        onClick: closeModal,
      })
    );
  } else if (modal.type === 'product-order') {
    const product = modal.data || state.selectedProduct;
    if (!product) {
      closeModal();
      return null;
    }

    const { currency, settings, user } = state;
    const rates = settings?.exchange_rates || { USD: 1 };
    const name = isAr ? product.name_ar : product.name_en || product.name_ar;
    const coverRaw = resolveModalProductImage(product);
    const coverResolved = coverRaw ? resolveFastMediaUrl(coverRaw, settings) : '';
    const available =
      product.is_in_stock !== undefined
        ? Boolean(product.is_in_stock)
        : Number(product.is_available ?? 1) === 1 &&
          (product.product_type !== 'stock' ||
            product.stock_remaining === undefined ||
            Number(product.stock_remaining) > 0);

    let requiredFields = [];
    try {
      requiredFields = JSON.parse(product.required_fields_json || '[]');
    } catch {
      requiredFields = [];
    }

    const unitPriceUsd = Number(product.effective_price_usd ?? product.price_usd ?? 0);
    const SAFE_MAX_INT_QTY = 1000000000000;
    const clampQtyBound = (raw, fallback, minFloor = 1, allowDecimal = false) => {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) {
        const fb = Number(fallback);
        return Math.min(SAFE_MAX_INT_QTY, Math.max(minFloor, allowDecimal ? fb : Math.floor(fb)));
      }
      return Math.min(SAFE_MAX_INT_QTY, Math.max(minFloor, allowDecimal ? n : Math.floor(n)));
    };
    let qtyMode = 'range';
    let discreteQtyValues = [];
    let hasDecimalRange = false;
    let rangeMin = clampQtyBound(product.min_qty, 1, 1);
    let rangeMax = clampQtyBound(product.max_qty, Math.max(rangeMin, 100), rangeMin);
    const rawQvStr = String(product.qty_values_json ?? '').trim();
    if (rawQvStr === 'null') {
      qtyMode = 'fixed';
      rangeMin = 1;
      rangeMax = 1;
    } else if (rawQvStr) {
      try {
        const parsedQv = JSON.parse(rawQvStr);
        if (parsedQv === null) {
          qtyMode = 'fixed';
          rangeMin = 1;
          rangeMax = 1;
        } else if (Array.isArray(parsedQv)) {
          const nums = parsedQv
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n) && n > 0 && n <= SAFE_MAX_INT_QTY);
          if (nums.length > 0) {
            qtyMode = 'discrete';
            discreteQtyValues = Array.from(new Set(nums));
            rangeMin = discreteQtyValues[0];
            rangeMax = discreteQtyValues[discreteQtyValues.length - 1];
          }
        } else if (parsedQv && typeof parsedQv === 'object') {
          const rawMin = Number(parsedQv.min ?? parsedQv.min_qty ?? rangeMin);
          const rawMax = Number(parsedQv.max ?? parsedQv.max_qty ?? rangeMax);
          hasDecimalRange =
            (Number.isFinite(rawMin) && !Number.isInteger(rawMin)) ||
            (Number.isFinite(rawMax) && !Number.isInteger(rawMax));
          const pMin = clampQtyBound(rawMin, rangeMin, hasDecimalRange ? 0.01 : 1, hasDecimalRange);
          const pMax = clampQtyBound(rawMax, Math.max(pMin, rangeMax), pMin, hasDecimalRange);
          rangeMin = pMin;
          rangeMax = pMax;
        }
      } catch {
        // fallback to numeric range
      }
    }

    let quantity = qtyMode === 'fixed' ? 1 : qtyMode === 'discrete' ? discreteQtyValues[0] : rangeMin;
    const fieldInputs = {};
    const userBalanceUsd = Number(user?.balance_usd ?? 0);

    const totalValueEl = el('span', {
      className: 'text-base sm:text-lg font-extrabold font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
      text: formatMoney(unitPriceUsd * quantity, currency, rates),
    });

    const balanceValueEl = el('span', {
      className: `text-sm sm:text-base font-extrabold font-mono-num ${
        user ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
      }`,
      text: user
        ? formatMoney(userBalanceUsd, currency, rates)
        : isAr
          ? 'يرجى تسجيل الدخول'
          : 'Sign in required',
    });

    const insufficientAlertEl = el(
      'div',
      {
        className:
          'hidden rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/35 px-4 py-2.5 flex items-center justify-center gap-2 text-xs font-bold text-rose-600 dark:text-rose-300',
      },
      svgIcon('alert', 'w-4 h-4 shrink-0'),
      el('span', { text: isAr ? 'رصيد غير كافٍ' : 'Insufficient balance' })
    );

    const qtyInput = el('input', {
      type: 'number',
      min: rangeMin,
      max: rangeMax,
      step: hasDecimalRange ? 'any' : '1',
      value: quantity,
      disabled: !available || qtyMode !== 'range',
      className:
        'flex-1 min-w-0 h-11 text-center rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/40 dark:bg-[#0B0F17] text-sm font-extrabold font-mono-num text-slate-900 dark:text-white focus:outline-none focus:border-[#0284C7] focus:ring-2 focus:ring-[#0EA5E9]/30 disabled:opacity-60',
      onInput: (e) => {
        const parsedVal = Number(e.target.value);
        const val = hasDecimalRange
          ? Number.isFinite(parsedVal) && parsedVal > 0
            ? parsedVal
            : rangeMin
          : Math.floor(parsedVal || rangeMin);
        quantity = Math.max(rangeMin, Math.min(rangeMax, val));
        updatePurchaseTotals();
      },
    });

    function updatePurchaseTotals() {
      const totalUsd = unitPriceUsd * quantity;
      const isInsufficient = Boolean(user) && totalUsd - userBalanceUsd > 1e-6;
      totalValueEl.textContent = formatMoney(totalUsd, currency, rates);
      totalValueEl.className = `text-base sm:text-lg font-extrabold font-mono-num ${
        isInsufficient
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-[#0284C7] dark:text-[#38BDF8]'
      }`;
      insufficientAlertEl.classList.toggle('hidden', !isInsufficient);
    }
    updatePurchaseTotals();

    const discreteWrap = el('div', { className: 'flex flex-wrap gap-2' });
    const renderDiscreteChips = () => {
      discreteWrap.replaceChildren(
        ...discreteQtyValues.map((val) => {
          const isSelected = Number(quantity) === Number(val);
          return el('button', {
            type: 'button',
            disabled: !available,
            className: `px-3.5 py-2 rounded-xl text-xs font-bold font-mono-num transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 ${
              isSelected
                ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-sm ring-2 ring-sky-300/60'
                : 'border border-sky-200 dark:border-slate-700 bg-sky-50/60 dark:bg-[#0B0F17] text-slate-800 dark:text-slate-100 hover:border-[#0EA5E9]'
            }`,
            text: String(val),
            onClick: () => {
              quantity = val;
              updatePurchaseTotals();
              renderDiscreteChips();
            },
          });
        })
      );
    };
    if (qtyMode === 'discrete') renderDiscreteChips();

    const errorBanner = el('div', {
      className:
        'hidden rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300',
    });

    const thumbEl =
      coverResolved && isSafeImagePreviewUrl(coverResolved)
        ? el('img', {
            src: coverResolved,
            alt: name,
            className: 'w-full h-full object-cover',
          })
        : el(
            'div',
            {
              className:
                'w-full h-full flex items-center justify-center bg-gradient-to-br from-[#0EA5E9] to-[#0284C7] text-white',
            },
            svgIcon('package', 'w-7 h-7')
          );

    let isSubmittingModalOrder = false;
    const cooldownMap = state.orderCooldownMap || new Map();

    const submitBtn = el('button', {
      type: 'submit',
      disabled: !available,
      className:
        'w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 disabled:from-slate-400 disabled:to-slate-500 disabled:cursor-not-allowed text-white text-sm font-bold shadow-md shadow-sky-500/25 cursor-pointer transition-all',
      text: !available
        ? t(lang, 'unavailableNow')
        : user
          ? t(lang, 'confirmPurchase')
          : t(lang, 'loginToPurchase'),
    });

    bodyContent = el(
      'form',
      {
        className: 'space-y-4',
        onSubmit: async (e) => {
          e.preventDefault();
          if (isSubmittingModalOrder) return;
          errorBanner.classList.add('hidden');

          if (!available) {
            showToast(t(lang, 'unavailableNotice'), 'error');
            return;
          }

          if (!user) {
            closeModal();
            navigate('register');
            return;
          }

          const customerInputs = {};
          for (const f of requiredFields) {
            customerInputs[f.key] = fieldInputs[f.key]?.value?.trim() || '';
          }

          const targetKey = normalizeModalTargetInputsKey(customerInputs);
          const cooldownKey = targetKey ? `${user.id}:${product.id}:${targetKey}` : '';
          if (cooldownKey) {
            const existingExpiry = Number(cooldownMap.get(cooldownKey) || 0);
            if (existingExpiry > Date.now()) {
              showOrderCooldownToast({
                lang,
                expiresAtMs: existingExpiry,
                durationMs: 2000,
              });
              return;
            }
          }

          isSubmittingModalOrder = true;
          submitBtn.disabled = true;
          showOrderDispatchedToast({ lang });

          try {
            const res = await apiFetch('/api/orders', {
              method: 'POST',
              body: {
                product_id: product.id,
                quantity,
                customer_inputs: customerInputs,
              },
            });
            if (cooldownKey && res?.order?.status !== 'rejected') {
              cooldownMap.set(cooldownKey, Date.now() + 40000);
            }
            setState({
              user: res.user,
              modal: { type: 'order-receipt', data: res.order },
            });
            showToast(t(lang, 'orderConfirmedTitle'), 'success');
          } catch (err) {
            if ((err.code === 'ORDER_COOLDOWN_ACTIVE' || err.status === 429) && cooldownKey) {
              const ms = Math.max(
                1000,
                Number(err.data?.cooldown_expires_in_ms || Number(err.data?.retry_after_seconds || 40) * 1000)
              );
              const expAt = Date.now() + ms;
              cooldownMap.set(cooldownKey, expAt);
              showOrderCooldownToast({
                lang,
                expiresAtMs: expAt,
                remainingSeconds: err.data?.retry_after_seconds || 40,
                durationMs: 2000,
              });
              return;
            }
            errorBanner.textContent = err.message;
            errorBanner.classList.remove('hidden');
            setState({ modal: { type: 'order-failed', data: { message: err.message } } });
          } finally {
            isSubmittingModalOrder = false;
            submitBtn.disabled = !available;
          }
        },
      },

      // Selected Product Header Row
      el(
        'div',
        { className: 'flex items-center gap-3.5 pb-1' },
        el(
          'div',
          {
            className:
              'w-14 h-14 sm:w-16 sm:h-16 rounded-2xl overflow-hidden border-2 border-sky-200 dark:border-sky-700/60 bg-sky-50 dark:bg-[#0B0F17] shrink-0 shadow-xs',
          },
          thumbEl
        ),
        el(
          'div',
          { className: 'min-w-0 flex-1 space-y-0.5 text-start' },
          el('p', {
            className: 'text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8]',
            text: isAr ? 'المنتج المختار' : 'Selected Product',
          }),
          el('h3', {
            className: 'text-sm sm:text-base font-extrabold text-slate-900 dark:text-white leading-snug line-clamp-2',
            text: name,
          })
        )
      ),

      errorBanner,

      !available
        ? el('div', {
            className:
              'rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300',
            text: t(lang, 'unavailableNotice'),
          })
        : null,

      // Dynamic Required Inputs (ID / Account / Server...)
      ...requiredFields.map((field) => {
        const input = el('input', {
          type: field.type || 'text',
          required: Boolean(field.required),
          disabled: !available,
          placeholder: isAr ? field.placeholder_ar || `أدخل ${field.label_ar || ''}` : field.placeholder_en || `Enter ${field.label_en || ''}`,
          className:
            'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/45 dark:bg-[#0B0F17] px-4 py-3 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0284C7] focus:ring-2 focus:ring-[#0EA5E9]/30 disabled:opacity-50 transition-all',
        });
        fieldInputs[field.key] = input;
        return el(
          'div',
          { className: 'space-y-1.5 text-start' },
          el('label', {
            className: 'block text-xs font-bold text-slate-700 dark:text-slate-200',
            text: isAr ? field.label_ar : field.label_en || field.label_ar,
          }),
          input
        );
      }),

      // Quantity Selector
      qtyMode === 'fixed'
        ? el(
            'div',
            { className: 'space-y-1.5 text-start' },
            el('label', {
              className: 'block text-xs font-bold text-slate-700 dark:text-slate-200',
              text: t(lang, 'quantity'),
            }),
            el('div', {
              className:
                'w-full h-11 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/60 dark:bg-[#0B0F17] flex items-center justify-center text-sm font-extrabold font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
              text: isAr ? '1 (باقة ثابتة)' : '1 (Fixed Package)',
            })
          )
        : qtyMode === 'discrete'
          ? el(
              'div',
              { className: 'space-y-2 text-start' },
              el('label', {
                className: 'block text-xs font-bold text-slate-700 dark:text-slate-200',
                text: t(lang, 'quantity'),
              }),
              discreteWrap
            )
          : el(
              'div',
              { className: 'space-y-1.5 text-start' },
              el('label', {
                className: 'block text-xs font-bold text-slate-700 dark:text-slate-200',
                text: t(lang, 'quantity'),
              }),
              el(
                'div',
                { className: 'flex items-center gap-2.5' },
                el('button', {
                  type: 'button',
                  disabled: !available,
                  'aria-label': isAr ? 'زيادة الكمية' : 'Increase quantity',
                  className:
                    'w-12 h-11 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] hover:bg-sky-100 dark:hover:bg-slate-800 text-lg font-bold text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center cursor-pointer disabled:opacity-50 transition-colors shrink-0',
                  text: '+',
                  onClick: () => {
                    const next = hasDecimalRange ? Number((quantity + 1).toFixed(4)) : quantity + 1;
                    quantity = Math.min(rangeMax, next);
                    qtyInput.value = quantity;
                    updatePurchaseTotals();
                  },
                }),
                qtyInput,
                el('button', {
                  type: 'button',
                  disabled: !available,
                  'aria-label': isAr ? 'إنقاص الكمية' : 'Decrease quantity',
                  className:
                    'w-12 h-11 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] hover:bg-sky-100 dark:hover:bg-slate-800 text-lg font-bold text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center cursor-pointer disabled:opacity-50 transition-colors shrink-0',
                  text: '-',
                  onClick: () => {
                    const next = hasDecimalRange ? Number((quantity - 1).toFixed(4)) : quantity - 1;
                    quantity = Math.max(rangeMin, next);
                    qtyInput.value = quantity;
                    updatePurchaseTotals();
                  },
                })
              )
            ),

      // Summary Box (Total + User Balance) in Blue Brand
      el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-sky-800/60 bg-sky-50/70 dark:bg-[#0B0F17] p-4 space-y-2.5',
        },
        el(
          'div',
          { className: 'flex items-center justify-between gap-3' },
          el('span', {
            className: 'text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200',
            text: isAr ? 'الإجمالي:' : 'Total:',
          }),
          totalValueEl
        ),
        el(
          'div',
          { className: 'flex items-center justify-between gap-3 pt-2 border-t border-sky-100 dark:border-slate-800' },
          el('span', {
            className: 'text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200',
            text: isAr ? 'رصيدك:' : 'Your Balance:',
          }),
          balanceValueEl
        )
      ),

      insufficientAlertEl,

      // Action Buttons (Confirm Purchase + Cancel)
      el(
        'div',
        { className: 'grid grid-cols-2 gap-3 pt-1' },
        submitBtn,
        el('button', {
          type: 'button',
          className:
            'w-full py-3 px-4 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 hover:bg-sky-100 dark:bg-[#0B0F17] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold cursor-pointer transition-colors',
          text: isAr ? 'إلغاء' : 'Cancel',
          onClick: closeModal,
        })
      )
    );
  }

  const maxWClass =
    modal.type === 'api-products-preview' || modal.type === 'api-pull-products'
      ? 'max-w-3xl'
      : modal.type === 'admin-finance-guide'
        ? 'max-w-2xl'
        : 'max-w-md';

  const isProductOrderModal = modal.type === 'product-order';

  return el(
    'div',
    {
      className: 'fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4',
      role: 'dialog',
      'aria-modal': 'true',
    },
    el('div', {
      className: isProductOrderModal
        ? 'fixed inset-0 bg-slate-950/60 backdrop-blur-[3px]'
        : 'fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]',
      onClick: closeModal,
    }),
    el(
      'div',
      {
        className: isProductOrderModal
          ? `relative z-10 w-full ${maxWClass} max-h-[90vh] overflow-y-auto rounded-3xl border-2 border-sky-300 dark:border-sky-500/40 bg-white dark:bg-[#111827] p-5 sm:p-6 shadow-2xl shadow-sky-900/20 space-y-4`
          : `relative z-10 w-full ${maxWClass} max-h-[88vh] overflow-y-auto rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 sm:p-6 shadow-2xl space-y-4`,
      },
      isProductOrderModal
        ? null
        : el(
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
                  'p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-sky-50 dark:hover:bg-[#1E293B] cursor-pointer',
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
          ? 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/95 dark:text-rose-100 dark:border-rose-800'
          : 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/95 dark:text-emerald-100 dark:border-emerald-800'
      }`,
      text: state.toast.text,
    }
  );
}
