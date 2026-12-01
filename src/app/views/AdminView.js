import { clear, el, isSafeHref, isSafeImagePreviewUrl, renderSafeRichText } from '../dom.js';
import { formatMoney, formatUsdPrecise, getOrderDurationInfo, t } from '../i18n.js';
import { compressImageToWebp } from '../imageUtils.js';
import { svgIcon } from '../icons.js';
import {
  apiFetch,
  loadAdminData,
  navigate,
  setState,
  showToast,
  state,
  uploadCompressedImageData,
} from '../state.js';
import {
  buildAdminNavGroups,
  renderAdminDesktopSidebar,
  renderAdminMobileDrawer,
} from '../components/AdminSidebar.js';
import { filterRealProviders, openPullProductsModal, openSyncPricesModal } from '../components/Modals.js';
import {
  renderPaymentMethodsTab,
  renderProfitsTab,
  renderRechargesExtendedTab,
  renderStoreCardsTab,
} from './admin/AdminFinanceTab.js';
import {
  renderAgentsTab,
  renderApiClientsTab,
  renderDebitUsersTab,
  renderNotificationsAdminTab,
  renderProvidersTab,
  renderReferralsTab,
  renderTopSpendersTab,
  renderUsersExtendedTab,
} from './admin/AdminNetworkTab.js';
import {
  renderCurrenciesTab,
  renderVipProductsTab,
  renderVipTiersTab,
} from './admin/AdminVipCurrencyTab.js';
import {
  renderOrderMessagesTab,
  renderSocialTab,
  renderTwoFactorTab,
} from './admin/AdminSocialSecurityTab.js';

function getCategoryDescendantIds(categories, rootId) {
  const result = new Set();
  const rootNum = Number(rootId);
  if (!rootNum) return result;
  const queue = [rootNum];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (result.has(cur)) continue;
    result.add(cur);
    for (const c of categories || []) {
      if (Number(c.parent_id || 0) === cur && !result.has(Number(c.id))) {
        queue.push(Number(c.id));
      }
    }
  }
  return result;
}

function buildCategoryPathLabel(categories, targetId, isAr) {
  const parts = [];
  const visited = new Set();
  let curId = Number(targetId || 0);
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const node = (categories || []).find((c) => Number(c.id) === curId);
    if (!node) break;
    parts.unshift(isAr ? node.name_ar : node.name_en || node.name_ar);
    curId = Number(node.parent_id || 0);
  }
  return parts.join(' / ');
}

function buildCategoryTreeOptions(categories, isAr, excludeRootId = null) {
  const excluded = excludeRootId ? getCategoryDescendantIds(categories, excludeRootId) : new Set();
  const list = Array.isArray(categories) ? categories : [];
  const options = [];
  const visited = new Set();

  const walk = (parentId, depth) => {
    const children = list.filter((c) => {
      const pid = Number(c.parent_id || 0);
      return pid === parentId && !excluded.has(Number(c.id));
    });
    for (const c of children) {
      if (visited.has(Number(c.id))) continue;
      visited.add(Number(c.id));
      const prefix = depth > 0 ? `${'↳ '.repeat(Math.min(depth, 5))}` : '';
      options.push({
        id: c.id,
        depth,
        label: `${prefix}${isAr ? c.name_ar : c.name_en || c.name_ar}`,
      });
      walk(Number(c.id), depth + 1);
    }
  };
  walk(0, 0);

  for (const c of list) {
    if (!visited.has(Number(c.id)) && !excluded.has(Number(c.id))) {
      options.push({
        id: c.id,
        depth: 0,
        label: isAr ? c.name_ar : c.name_en || c.name_ar,
      });
    }
  }
  return options;
}
import { renderOrderingTab, renderSubAdminsTab } from './admin/AdminOrderingTeamTab.js';
import {
  renderAppearanceTab,
  renderNewsTickerTab,
  renderSlidersExtendedTab,
  renderWelcomeTab,
} from './admin/AdminAppearanceTab.js';

function sanitizeRichHtmlString(rawHtml) {
  const temp = document.createElement('div');
  renderSafeRichText(temp, rawHtml);
  return temp.innerHTML;
}

function formatStatusBadge(lang, status) {
  const map = {
    pending: {
      ar: 'انتظار',
      en: 'Pending',
      cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    },
    processing: {
      ar: 'قيد التنفيذ',
      en: 'Processing',
      cls: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
    },
    completed: {
      ar: 'مكتمل',
      en: 'Completed',
      cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    },
    rejected: {
      ar: 'مرفوض',
      en: 'Rejected',
      cls: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
    },
    accepted: {
      ar: 'مقبول',
      en: 'Accepted',
      cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    },
  };
  const info = map[status] || {
    ar: status,
    en: status,
    cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  };
  return el('span', {
    className: `inline-flex items-center rounded-lg px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap ${info.cls}`,
    text: lang === 'ar' ? info.ar : info.en,
  });
}

// Persistent draft state across re-renders for Add/Edit Product, Categories, and Stock management
const draft = {
  catFormFor: undefined,
  catForm: null,
  productId: null,
  productFormFor: undefined,
  productForm: null,
  reqFields: null,
  bulkPanelOpen: false,
  stockPanelOpen: false,
  stockCodesList: [],
  stockLoadingId: null,
};

export function renderAdminView() {
  const {
    lang,
    user,
    adminTab,
    adminOverview,
    adminOrders,
    adminDisputes,
    adminRecharges,
    adminUsers,
    adminSliders,
    adminProducts,
    adminStock,
    categories,
    settings,
    adminOrdersFilter,
    adminCategoriesSearch,
    adminProductsFilter,
    selectedBulkProductIds,
    editingProduct,
    editingCategory,
    selectedAdminOrder,
    selectedStockProductId,
  } = state;

  const isAr = lang === 'ar';

  if (!user || user.role !== 'admin') {
    return el(
      'div',
      { className: 'p-8 text-center space-y-3' },
      el('p', {
        className: 'text-sm text-rose-600 font-semibold',
        text: isAr ? 'هذه الصفحة مخصصة لمالك المتجر فقط.' : 'Admin access only.',
      }),
      el('button', {
        type: 'button',
        className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
        text: t(lang, 'home'),
        onClick: () => navigate('store'),
      })
    );
  }

  const pendingDispCount = (adminDisputes || []).filter((d) => d.status === 'pending').length;
  const pendingRechCount = (adminRecharges || []).filter((r) => r.status === 'pending').length;
  const navGroups = buildAdminNavGroups({
    adminOrdersCount: adminOrders.length,
    pendingDispCount,
    pendingRechCount,
    editingProduct,
  });
  const tabs = navGroups.flatMap((g) => g.items);
  const activeTabItem = tabs.find((tItem) => tItem.id === adminTab) || tabs[0] || {
    id: '2fa',
    label_ar: 'التحقق بخطوتين (2FA)',
    label_en: 'Two-Factor Auth',
  };
  const activeTab = activeTabItem.id;
  const activeTabLabel = isAr ? activeTabItem.label_ar : activeTabItem.label_en;

  // ==================== 1. DASHBOARD («لوحة القيادة») ====================
  const renderOverviewTab = () => {
    const s = adminOverview || {};
    const isMaintenance = Boolean(s.maintenance_mode || settings?.maintenance_mode === '1');

    const primaryCards = [
      {
        title: isAr ? 'عدد الطلبات' : 'Total Orders',
        value: String(s.total_orders || 0),
        btnLabel: isAr ? 'عرض التفاصيل' : 'View Details',
        colorCls: 'text-[#881337] dark:text-rose-400',
        action: () =>
          setState({
            adminTab: 'orders',
            adminOrdersFilter: { status: 'all', search: '' },
            selectedAdminOrder: null,
          }),
      },
      {
        title: isAr ? 'الطلبات قيد الانتظار' : 'Pending Orders',
        value: String(s.pending_orders || 0),
        btnLabel: isAr ? 'إدارة الطلبات' : 'Manage Orders',
        colorCls: 'text-amber-600 dark:text-amber-400',
        action: () =>
          setState({
            adminTab: 'orders',
            adminOrdersFilter: { status: 'pending', search: '' },
            selectedAdminOrder: null,
          }),
      },
      {
        title: isAr ? 'المنتجات النشطة' : 'Active Products',
        value: String(s.active_products || 0),
        btnLabel: isAr ? 'إدارة المنتجات' : 'Manage Products',
        colorCls: 'text-emerald-600 dark:text-emerald-400',
        action: () => setState({ adminTab: 'products' }),
      },
      {
        title: isAr ? 'عدد المستخدمين' : 'Total Users',
        value: String(s.total_users || 0),
        btnLabel: isAr ? 'عرض المستخدمين' : 'View Users',
        colorCls: 'text-rose-700 dark:text-rose-400',
        action: () => setState({ adminTab: 'users' }),
      },
    ];

    return el(
      'div',
      { className: 'space-y-6' },
      // Primary 4 KPI Cards
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4' },
        ...primaryCards.map((c) =>
          el(
            'div',
            {
              className:
                'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 shadow-sm',
            },
            el(
              'div',
              { className: 'space-y-1' },
              el('p', { className: 'text-xs font-semibold text-slate-500 dark:text-slate-400', text: c.title }),
              el('p', {
                className: `text-3xl font-bold font-mono-num ${c.colorCls}`,
                text: c.value,
              })
            ),
            el('button', {
              type: 'button',
              className:
                'w-full py-2 px-3 rounded-xl bg-slate-100 hover:bg-[#881337] hover:text-white dark:bg-slate-800 dark:hover:bg-rose-700 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors cursor-pointer whitespace-nowrap',
              text: c.btnLabel,
              onClick: c.action,
            })
          )
        )
      ),

      // Balances, Recharges & Debit Cards
      el(
        'div',
        { className: 'grid grid-cols-1 md:grid-cols-2 gap-4' },
        el(
          'div',
          {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4',
          },
          el(
            'div',
            { className: 'grid grid-cols-2 gap-4' },
            el(
              'div',
              {},
              el('p', {
                className: 'text-xs text-slate-500 dark:text-slate-400',
                text: isAr ? 'إجمالي رصيد المستخدمين' : 'Total Users Balance',
              }),
              el('p', {
                className: 'text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1',
                text: `$${Number(s.total_users_balance_usd || 0).toFixed(2)}`,
              })
            ),
            el(
              'div',
              {},
              el('p', {
                className: 'text-xs text-slate-500 dark:text-slate-400',
                text: isAr ? 'طلبات شحن معلقة' : 'Pending Recharges',
              }),
              el('p', {
                className: 'text-2xl font-bold font-mono-num text-amber-600 dark:text-amber-400 mt-1',
                text: String(s.pending_recharges || 0),
              })
            )
          ),
          el('button', {
            type: 'button',
            className:
              'w-full py-2.5 px-4 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'إدارة طلبات الشحن' : 'Manage Recharge Requests',
            onClick: () => setState({ adminTab: 'recharges' }),
          })
        ),

        el(
          'div',
          {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4',
          },
          el(
            'div',
            { className: 'grid grid-cols-2 gap-4' },
            el(
              'div',
              {},
              el('p', {
                className: 'text-xs text-slate-500 dark:text-slate-400',
                text: isAr ? 'الرصيد المدين' : 'Debit Balance',
              }),
              el('p', {
                className: 'text-2xl font-bold font-mono-num text-rose-700 dark:text-rose-400 mt-1',
                text: `$${Number(s.total_debit_balance_usd || 0).toFixed(2)}`,
              })
            ),
            el(
              'div',
              {},
              el('p', {
                className: 'text-xs text-slate-500 dark:text-slate-400',
                text: isAr ? 'إجمالي المبلغ المدين المستخدم' : 'Total Debit Used',
              }),
              el('p', {
                className: 'text-2xl font-bold font-mono-num text-slate-900 dark:text-white mt-1',
                text: `$${Number(s.total_debit_used_usd || 0).toFixed(2)}`,
              })
            )
          ),
          el('button', {
            type: 'button',
            className:
              'w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap',
            text: isAr ? 'عرض تفاصيل الرصيد المدين' : 'View Debit Balance Details',
            onClick: () => setState({ adminTab: 'debit-users' }),
          })
        )
      ),

      // Sales, Cost & Net Profit Stats (Daily / Monthly / Yearly)
      el(
        'section',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4',
        },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'ملخص المبيعات والأرباح' : 'Sales & Net Profit Summary',
        }),
        el(
          'div',
          { className: 'grid grid-cols-2 lg:grid-cols-4 gap-3.5' },
          ...[
            { label: isAr ? 'عدد طلبات هذا الشهر' : 'This Month Orders', value: String(s.month_orders_count || 0), cls: 'text-slate-900 dark:text-white' },
            { label: isAr ? 'إجمالي المبيعات' : 'Total Sales', value: `$${Number(s.total_revenue_usd || 0).toFixed(2)}`, cls: 'text-rose-700 dark:text-rose-400' },
            { label: isAr ? 'التكلفة الكلية' : 'Total Cost', value: `$${Number(s.total_cost_usd || 0).toFixed(2)}`, cls: 'text-rose-700 dark:text-rose-400' },
            { label: isAr ? 'الأرباح الصافية' : 'Net Profit', value: `$${Number(s.net_profit_usd || 0).toFixed(2)}`, cls: 'text-emerald-700 dark:text-emerald-400' },
          ].map((item) =>
            el(
              'div',
              { className: 'rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-4' },
              el('p', { className: 'text-xs text-slate-500 dark:text-slate-400', text: item.label }),
              el('p', { className: `text-xl font-bold font-mono-num mt-1 ${item.cls}`, text: item.value })
            )
          )
        ),
        el(
          'div',
          { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-2 border-t border-slate-100 dark:border-slate-800' },
          ...[
            { label: isAr ? 'أرباح اليوم' : "Today's Profit", value: `$${Number(s.today_profit_usd || 0).toFixed(2)}` },
            { label: isAr ? 'أرباح هذا الشهر' : 'Monthly Profit', value: `$${Number(s.month_profit_usd || 0).toFixed(2)}` },
            { label: isAr ? 'أرباح هذه السنة' : 'Yearly Profit', value: `$${Number(s.year_profit_usd || 0).toFixed(2)}` },
          ].map((p) =>
            el(
              'div',
              { className: 'rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 flex items-center justify-between' },
              el('span', { className: 'text-xs font-semibold text-emerald-900 dark:text-emerald-200', text: p.label }),
              el('span', { className: 'text-sm font-bold font-mono-num text-emerald-700 dark:text-emerald-300', text: p.value })
            )
          )
        )
      ),

      // Maintenance Mode Section («وضع الصيانة»)
      el(
        'section',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4',
        },
        el(
          'div',
          { className: 'flex items-center gap-3.5' },
          el(
            'div',
            {
              className: `w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                isMaintenance
                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`,
            },
            svgIcon('wrench', 'w-5 h-5')
          ),
          el(
            'div',
            {},
            el('h2', {
              className: 'text-sm font-bold text-slate-900 dark:text-white',
              text: isAr ? 'وضع الصيانة' : 'Maintenance Mode',
            }),
            el('p', {
              className: 'text-xs text-slate-500 dark:text-slate-400 mt-0.5',
              text: isMaintenance
                ? isAr
                  ? 'وضع الصيانة مفعّل حالياً — واجهة العملاء متوقفة مؤقتاً بينما تظل لوحة الإدارة متاحة.'
                  : 'Maintenance mode is ACTIVE — customer storefront is paused.'
                : isAr
                  ? 'المتجر يعمل بشكل طبيعي ومتاح لجميع العملاء.'
                  : 'Storefront is live and operating normally.',
            })
          )
        ),
        el('button', {
          type: 'button',
          className: `px-4 py-2.5 rounded-xl text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            isMaintenance
              ? 'bg-emerald-700 hover:bg-emerald-600'
              : 'bg-rose-700 hover:bg-rose-600'
          }`,
          text: isMaintenance
            ? isAr
              ? 'إيقاف وضع الصيانة'
              : 'Disable Maintenance Mode'
            : isAr
              ? 'تفعيل وضع الصيانة'
              : 'Enable Maintenance Mode',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/admin/settings', {
                method: 'PATCH',
                body: { maintenance_mode: !isMaintenance },
              });
              setState({ settings: res.settings });
              await loadAdminData();
              showToast(
                !isMaintenance
                  ? isAr
                    ? 'تم تفعيل وضع الصيانة'
                    : 'Maintenance mode enabled'
                  : isAr
                    ? 'تم إيقاف وضع الصيانة'
                    : 'Maintenance mode disabled',
                'success'
              );
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        })
      )
    );
  };

  // ==================== 2. ORDERS MANAGEMENT («إدارة الطلبات») ====================
  const renderOrdersTab = () => {
    const searchInput = el('input', {
      type: 'text',
      value: adminOrdersFilter.search,
      placeholder: isAr ? 'بحث برقم الطلب أو اسم الزبون...' : 'Search order code or customer...',
      className:
        'flex-1 min-w-[200px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
    });

    const filteredOrders = adminOrders.filter((ord) => {
      if (adminOrdersFilter.status === 'pending' && ord.status !== 'pending' && ord.status !== 'processing') {
        return false;
      }
      if (adminOrdersFilter.status === 'completed' && ord.status !== 'completed') return false;
      if (adminOrdersFilter.status === 'rejected' && ord.status !== 'rejected') return false;
      const q = adminOrdersFilter.search.trim().toLowerCase();
      if (q) {
        const hay = `${ord.order_code} ${ord.username} ${ord.email} ${ord.product_name_ar} ${ord.product_name_en}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const renderOrderDetailPanel = (ord) => {
      const noteInput = el('textarea', {
        rows: 2,
        value: ord.admin_note || '',
        placeholder: isAr ? 'رد/ملاحظة للعميل...' : 'Reply / note to customer...',
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
      });
      const codeInput = el('input', {
        type: 'text',
        value: ord.redeemed_code || '',
        placeholder: isAr ? 'الكود المستبدل (اختياري)' : 'Redeemed code',
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
      });
      const bonusInput = el('input', {
        type: 'text',
        value: ord.bonus_text || '',
        placeholder: isAr ? 'المكافأة (اختياري)' : 'Bonus text',
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
      });
      const apiOrderInput = el('input', {
        type: 'text',
        value: ord.api_order_id || '',
        placeholder: isAr ? 'رقم طلب API (اختياري)' : 'API order ID',
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
      });

      const runOrderUpdate = async (targetStatus, successMsg) => {
        try {
          const res = await apiFetch(`/api/admin/orders/${ord.id}`, {
            method: 'PATCH',
            body: {
              status: targetStatus,
              admin_note: noteInput.value.trim(),
              redeemed_code: codeInput.value.trim(),
              bonus_text: bonusInput.value.trim(),
              api_order_id: apiOrderInput.value.trim(),
            },
          });
          setState({ selectedAdminOrder: { ...ord, ...res.order } });
          showToast(successMsg, 'success');
          await loadAdminData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };

      return el(
        'div',
        {
          className:
            'rounded-2xl border border-[#881337]/30 dark:border-rose-500/40 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-sm',
        },
        el(
          'div',
          { className: 'flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800' },
          el(
            'div',
            {},
            el('h3', {
              className: 'text-base font-bold text-slate-900 dark:text-white',
              text: `${isAr ? 'تفاصيل الطلب' : 'Order Details'}: ${ord.order_code}`,
            }),
            el('p', {
              className: 'text-xs text-slate-500 dark:text-slate-400',
              text: `@${ord.username} (${ord.email}) · ${ord.created_at}`,
            })
          ),
          el(
            'div',
            { className: 'flex items-center gap-2' },
            formatStatusBadge(lang, ord.status),
            el('button', {
              type: 'button',
              className:
                'px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
              text: isAr ? 'إغلاق' : 'Close',
              onClick: () => setState({ selectedAdminOrder: null }),
            })
          )
        ),
        el(
          'div',
          { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs' },
          el(
            'div',
            {},
            el('p', { className: 'text-slate-500', text: isAr ? 'المنتج والكمية' : 'Product & Qty' }),
            el('p', {
              className: 'font-bold text-slate-900 dark:text-white mt-0.5',
              text: `${isAr ? ord.product_name_ar : ord.product_name_en} × ${ord.quantity}`,
            })
          ),
          el(
            'div',
            {},
            el('p', { className: 'text-slate-500', text: isAr ? 'الإجمالي' : 'Total' }),
            el('p', {
              className: 'font-mono-num font-bold text-[#881337] dark:text-rose-400 mt-0.5',
              text: `$${Number(ord.total_price_usd).toFixed(2)} USD`,
            })
          ),
          el(
            'div',
            {},
            el('p', { className: 'text-slate-500', text: isAr ? 'بيانات العميل' : 'Customer Inputs' }),
            el('p', {
              className: 'font-mono-num font-semibold text-slate-800 dark:text-slate-200 mt-0.5 break-all',
              text: ord.customer_inputs_json || '{}',
            })
          ),
          (() => {
            const dur = getOrderDurationInfo(ord, lang);
            return el(
              'div',
              { className: 'sm:col-span-3 flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400' },
              el('span', {
                className: 'font-semibold',
                text: `${t(lang, 'responseTimeLabel')}: ${dur.text}`,
              }),
              ord.completed_at
                ? el('span', {
                    className: 'font-mono-num text-emerald-700 dark:text-emerald-400',
                    text: `· ${isAr ? 'اكتمل في:' : 'Completed:'} ${ord.completed_at}`,
                  })
                : null
            );
          })()
        ),
        ord.order_uuid || ord.provider_status || ord.replay_api
          ? el(
              'div',
              {
                className:
                  'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 p-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs',
              },
              ord.order_uuid
                ? el(
                    'div',
                    {},
                    el('p', { className: 'text-[10px] text-slate-500', text: 'Order UUID' }),
                    el('p', { dir: 'ltr', className: 'font-mono-num font-semibold text-slate-800 dark:text-slate-200 break-all', text: ord.order_uuid })
                  )
                : null,
              ord.provider_status
                ? el(
                    'div',
                    {},
                    el('p', { className: 'text-[10px] text-slate-500', text: isAr ? 'حالة المزود الخارجي' : 'Provider Status' }),
                    el('p', { dir: 'ltr', className: 'font-mono-num font-bold text-rose-700 dark:text-rose-300', text: ord.provider_status })
                  )
                : null,
              ord.replay_api
                ? el(
                    'div',
                    {},
                    el('p', { className: 'text-[10px] text-slate-500', text: isAr ? 'رد المزود (replay_api)' : 'Provider Reply (replay_api)' }),
                    el('p', { dir: 'ltr', className: 'font-mono-num font-semibold text-emerald-700 dark:text-emerald-300 break-all', text: ord.replay_api })
                  )
                : null
            )
          : null,
        el(
          'div',
          { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3' },
          el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: t(lang, 'redeemedCodeLabel') }), codeInput),
          el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: t(lang, 'bonusLabel') }), bonusInput),
          el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: t(lang, 'apiOrderIdLabel') }), apiOrderInput)
        ),
        el(
          'div',
          { className: 'space-y-2' },
          el(
            'div',
            { className: 'flex flex-wrap items-center justify-between gap-2' },
            el('label', {
              className: 'block text-[11px] font-semibold text-slate-500',
              text: isAr ? 'رد/ملاحظة الإدارة' : 'Admin Reply / Note',
            }),
            el(
              'div',
              { className: 'flex flex-wrap items-center gap-1.5' },
              el('button', {
                type: 'button',
                className:
                  'px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold cursor-pointer',
                text: isAr ? 'إدراج رد القبول الافتراضي' : 'Insert Accept Reply',
                onClick: () => {
                  const def = settings?.order_messages_json?.default_accept_reply || '';
                  if (def) noteInput.value = def;
                },
              }),
              el('button', {
                type: 'button',
                className:
                  'px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-[11px] font-semibold cursor-pointer',
                text: isAr ? 'إدراج رد الرفض الافتراضي' : 'Insert Reject Reply',
                onClick: () => {
                  const def = settings?.order_messages_json?.default_reject_reply || '';
                  if (def) noteInput.value = def;
                },
              })
            )
          ),
          noteInput
        ),
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800' },
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'إكمال الطلب' : 'Complete Order',
            onClick: () => runOrderUpdate('completed', isAr ? 'تم إكمال الطلب بنجاح' : 'Order completed'),
          }),
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'رفض واسترجاع الرصيد' : 'Reject & Refund',
            onClick: () =>
              runOrderUpdate('rejected', isAr ? 'تم رفض الطلب واسترجاع الرصيد تلقائياً' : 'Order rejected & refunded'),
          }),
          ord.provider_id
            ? el('button', {
                type: 'button',
                className:
                  'px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                text: isAr ? 'فحص حالة المزود' : 'Check Provider Status',
                onClick: async () => {
                  try {
                    const res = await apiFetch(`/api/admin/orders/${ord.id}/check-provider`, { method: 'POST' });
                    if (res.order) {
                      setState({ selectedAdminOrder: { ...ord, ...res.order } });
                    }
                    showToast(
                      isAr
                        ? `تم فحص حالة الطلب (${res.order?.provider_status || res.order?.status || 'ok'})`
                        : `Provider status checked (${res.order?.provider_status || res.order?.status || 'ok'})`,
                      res.order?.status === 'rejected' ? 'error' : 'success'
                    );
                    await loadAdminData();
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null,
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? `إعادة إرسال للمزود (${ord.provider_resend_count || 0})` : `Resend to Provider (${ord.provider_resend_count || 0})`,
            onClick: async () => {
              try {
                const res = await apiFetch(`/api/admin/orders/${ord.id}/resend`, { method: 'POST' });
                setState({ selectedAdminOrder: { ...ord, ...res.order } });
                showToast(isAr ? 'تمت إعادة الإرسال للمزود' : 'Resent to provider', 'success');
                await loadAdminData();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'حفظ رد/ملاحظة' : 'Save Reply/Note',
            onClick: () => runOrderUpdate(ord.status, isAr ? 'تم حفظ الملاحظة' : 'Reply saved'),
          })
        )
      );
    };

    return el(
      'div',
      { className: 'space-y-4' },
      // Search & Filter Bar
      el(
        'form',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3',
          onSubmit: (e) => {
            e.preventDefault();
            setState({
              adminOrdersFilter: { ...adminOrdersFilter, search: searchInput.value },
            });
          },
        },
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          searchInput,
          el('button', {
            type: 'submit',
            className:
              'px-4 py-2 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'بحث/فلترة' : 'Search/Filter',
          }),
          el('button', {
            type: 'button',
            className:
              'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap',
            text: t(lang, 'resetBtn'),
            onClick: () =>
              setState({
                adminOrdersFilter: { status: 'all', search: '' },
                selectedAdminOrder: null,
              }),
          }),
          el(
            'button',
            {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
              onClick: async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                try {
                  const res = await apiFetch('/api/admin/orders/sync-providers', { method: 'POST' });
                  const synced = Number(res?.synced || 0);
                  const completed = Number(res?.completed || 0);
                  showToast(
                    isAr
                      ? `تمت المزامنة: ${synced} طلبات (${completed} مكتمل)`
                      : `Synced ${synced} orders (${completed} completed)`,
                    'success'
                  );
                  await loadAdminData();
                } catch (err) {
                  showToast(err.message, 'error');
                } finally {
                  btn.disabled = false;
                }
              },
            },
            svgIcon('refresh', 'w-3.5 h-3.5'),
            el('span', { text: isAr ? 'مزامنة طلبات المزودين' : 'Sync Provider Orders' })
          )
        ),
        el(
          'div',
          { className: 'flex flex-wrap gap-2' },
          ...[
            { id: 'all', label: isAr ? 'الكل' : 'All' },
            { id: 'pending', label: isAr ? 'انتظار' : 'Pending' },
            { id: 'completed', label: isAr ? 'مكتمل' : 'Completed' },
            { id: 'rejected', label: isAr ? 'مرفوض' : 'Rejected' },
          ].map((f) =>
            el('button', {
              type: 'button',
              className: `px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                adminOrdersFilter.status === f.id
                  ? 'bg-[#881337] text-white dark:bg-rose-700'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`,
              text: f.label,
              onClick: () =>
                setState({ adminOrdersFilter: { ...adminOrdersFilter, status: f.id } }),
            })
          )
        )
      ),

      selectedAdminOrder ? renderOrderDetailPanel(selectedAdminOrder) : null,

      // Orders List
      filteredOrders.length === 0
        ? el('p', {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500',
            text: t(lang, 'ordersEmpty'),
          })
        : el(
            'div',
            {
              className:
                'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800',
            },
            ...filteredOrders.map((ord) =>
              el(
                'div',
                { className: 'p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3' },
                el(
                  'div',
                  { className: 'space-y-1 min-w-0' },
                  el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-2 text-xs' },
                    el('span', {
                      className: 'font-mono-num font-bold text-[#881337] dark:text-rose-400',
                      text: ord.order_code,
                    }),
                    formatStatusBadge(lang, ord.status),
                    el('span', {
                      className: 'text-slate-500 dark:text-slate-400',
                      text: `@${ord.username}`,
                    })
                  ),
                  el('p', {
                    className: 'text-sm font-bold text-slate-900 dark:text-white truncate',
                    text: `${isAr ? ord.product_name_ar : ord.product_name_en} × ${ord.quantity}`,
                  }),
                  el('p', {
                    className: 'text-xs font-mono-num text-slate-500 dark:text-slate-400',
                    text: `${ord.created_at} · ${formatUsdPrecise(ord.total_price_usd)} USD`,
                  })
                ),
                el('button', {
                  type: 'button',
                  className:
                    'px-4 py-2 rounded-xl bg-slate-100 hover:bg-[#881337] hover:text-white dark:bg-slate-800 dark:hover:bg-rose-700 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors cursor-pointer shrink-0 whitespace-nowrap',
                  text: isAr ? 'عرض' : 'View',
                  onClick: () => setState({ selectedAdminOrder: ord }),
                })
              )
            )
          )
    );
  };

  // ==================== 3. DISPUTES MANAGEMENT («طلبات الاعتراض») ====================
  const renderDisputesTab = () => {
    return el(
      'div',
      { className: 'space-y-3' },
      adminDisputes.length === 0
        ? el('p', {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500',
            text: isAr ? 'لا توجد طلبات اعتراض حالياً.' : 'No disputes found.',
          })
        : null,
      ...adminDisputes.map((d) => {
        const replyInput = el('input', {
          type: 'text',
          value: d.admin_reply || '',
          placeholder: isAr ? 'اكتب رد الإدارة على الاعتراض...' : 'Admin reply...',
          className:
            'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
        });

        const handleDisputeAction = async (status, refundOrder) => {
          try {
            await apiFetch(`/api/admin/disputes/${d.id}`, {
              method: 'PATCH',
              body: {
                status,
                admin_reply: replyInput.value.trim(),
                refund_order: refundOrder,
              },
            });
            showToast(isAr ? 'تم تحديث طلب الاعتراض' : 'Dispute updated', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        };

        return el(
          'div',
          {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
          },
          el(
            'div',
            { className: 'flex flex-wrap items-center justify-between gap-2' },
            el(
              'div',
              { className: 'flex flex-wrap items-center gap-2 text-xs' },
              el('span', {
                className: 'font-mono-num font-bold text-[#881337] dark:text-rose-400',
                text: d.order_code,
              }),
              el('span', {
                className: 'font-semibold text-slate-700 dark:text-slate-200',
                text: `@${d.username}`,
              }),
              formatStatusBadge(lang, d.status)
            ),
            el('span', {
              className: 'font-mono-num text-xs font-bold text-slate-700 dark:text-slate-200',
              text: `$${Number(d.total_price_usd || 0).toFixed(2)} USD`,
            })
          ),
          el('p', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: isAr ? d.product_name_ar : d.product_name_en,
          }),
          el('p', {
            className: 'rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 text-xs text-slate-700 dark:text-slate-200',
            text: `${isAr ? 'سبب الاعتراض:' : 'Reason:'} ${d.reason}`,
          }),
          replyInput,
          el(
            'div',
            { className: 'flex flex-wrap items-center gap-2' },
            el('button', {
              type: 'button',
              className:
                'px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
              text: isAr ? 'قبول واسترجاع المبلغ' : 'Accept & Refund',
              onClick: () => handleDisputeAction('accepted', true),
            }),
            el('button', {
              type: 'button',
              className:
                'px-3.5 py-2 rounded-xl bg-[#881337] hover:bg-[#9F1239] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
              text: isAr ? 'قبول بالرد فقط' : 'Accept (Reply Only)',
              onClick: () => handleDisputeAction('accepted', false),
            }),
            el('button', {
              type: 'button',
              className:
                'px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
              text: isAr ? 'رفض الاعتراض' : 'Reject Dispute',
              onClick: () => handleDisputeAction('rejected', false),
            })
          )
        );
      })
    );
  };

  // ==================== 4. CATEGORIES MANAGEMENT («إدارة الأقسام») ====================
  const renderCategoriesTab = () => {
    const isEditing = Boolean(editingCategory);
    const catTargetId = editingCategory?.id || null;
    if (draft.catFormFor !== catTargetId || !draft.catForm) {
      if (draft.catForm?.pendingImage?.previewUrl) {
        URL.revokeObjectURL(draft.catForm.pendingImage.previewUrl);
      }
      draft.catFormFor = catTargetId;
      draft.catForm = {
        name_ar: editingCategory?.name_ar || '',
        name_en: editingCategory?.name_en || '',
        parent_id: editingCategory?.parent_id ? String(editingCategory.parent_id) : '',
        image_url: editingCategory?.image_url || '',
        pendingImage: null,
        statsAr: '',
        statsEn: '',
      };
    }
    const catDraft = draft.catForm;

    const nameArInput = el('input', {
      type: 'text',
      value: catDraft.name_ar,
      placeholder: isAr ? 'اسم القسم' : 'Category Name (AR)',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        catDraft.name_ar = e.target.value;
      },
    });
    const nameEnInput = el('input', {
      type: 'text',
      value: catDraft.name_en,
      placeholder: isAr ? 'الاسم بالإنجليزية (اختياري)' : 'Category Name (EN)',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        catDraft.name_en = e.target.value;
      },
    });
    const parentTreeOptions = buildCategoryTreeOptions(categories, isAr, editingCategory?.id);
    const parentSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          catDraft.parent_id = e.target.value;
        },
      },
      el('option', { value: '', text: isAr ? 'قسم رئيسي (بدون قسم أب)' : 'Top-level Category (No Parent)' }),
      ...parentTreeOptions.map((opt) =>
        el('option', {
          value: String(opt.id),
          text: opt.label,
          selected: String(catDraft.parent_id) === String(opt.id),
        })
      )
    );
    const imgInput = el('input', {
      type: 'text',
      dir: 'ltr',
      value: catDraft.image_url,
      placeholder: isAr ? 'رابط صورة القسم (أو ارفع صورة)' : 'Category Image URL (or upload)',
      className:
        'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const catUploadStats = el('p', {
      className: `text-[11px] font-mono-num text-emerald-700 dark:text-emerald-400 ${
        catDraft.statsAr ? '' : 'hidden'
      }`,
      text: isAr ? catDraft.statsAr : catDraft.statsEn,
    });
    const catPreviewWrap = el('div', { className: 'hidden pt-1.5' });
    const catFileInput = el('input', {
      type: 'file',
      accept: 'image/*',
      className: 'hidden',
    });

    const refreshCatPreview = () => {
      const previewSrc = catDraft.pendingImage?.previewUrl || String(catDraft.image_url || '').trim();
      if (!previewSrc || !isSafeImagePreviewUrl(previewSrc)) {
        catPreviewWrap.className = 'hidden pt-1.5';
        clear(catPreviewWrap);
        return;
      }
      catPreviewWrap.className =
        'mt-2 rounded-xl border border-rose-200/80 dark:border-rose-500/25 bg-rose-50/70 dark:bg-rose-950/25 p-2 flex items-center gap-2.5';
      catPreviewWrap.replaceChildren(
        el(
          'div',
          {
            className:
              'w-24 aspect-[16/10] rounded-xl overflow-hidden border border-rose-300/30 dark:border-rose-500/30 bg-gradient-to-br from-[#230b15] via-[#16080e] to-[#2c0c19] shrink-0 flex items-center justify-center',
          },
          el('img', {
            src: previewSrc,
            alt: catDraft.name_ar || 'Category Preview',
            loading: 'lazy',
            decoding: 'async',
            className: 'w-full h-full object-contain object-center',
          })
        ),
        el(
          'div',
          { className: 'min-w-0 flex-1 space-y-1' },
          el('p', {
            className: 'text-[11px] font-semibold text-slate-700 dark:text-slate-200 truncate',
            text: catDraft.pendingImage
              ? isAr
                ? 'صورة WebP مضغوطة جاهزة للحفظ'
                : 'Compressed WebP ready to upload'
              : isAr
                ? 'معاينة صورة القسم'
                : 'Category Image Preview',
          }),
          el(
            'div',
            { className: 'flex items-center gap-1.5' },
            el('button', {
              type: 'button',
              className:
                'px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-rose-700 dark:text-rose-300 cursor-pointer',
              text: isAr ? 'تغيير' : 'Change',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                catFileInput.click();
              },
            }),
            el('button', {
              type: 'button',
              className:
                'px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800/60 text-[11px] font-semibold text-rose-600 dark:text-rose-400 cursor-pointer',
              text: isAr ? 'إزالة' : 'Remove',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (catDraft.pendingImage?.previewUrl) {
                  URL.revokeObjectURL(catDraft.pendingImage.previewUrl);
                }
                catDraft.pendingImage = null;
                catDraft.image_url = '';
                catDraft.statsAr = '';
                catDraft.statsEn = '';
                imgInput.value = '';
                catFileInput.value = '';
                catUploadStats.textContent = '';
                catUploadStats.classList.add('hidden');
                refreshCatPreview();
              },
            })
          )
        )
      );
    };

    imgInput.addEventListener('input', (e) => {
      catDraft.image_url = e.target.value;
      if (catDraft.pendingImage?.previewUrl) {
        URL.revokeObjectURL(catDraft.pendingImage.previewUrl);
      }
      catDraft.pendingImage = null;
      refreshCatPreview();
    });

    catFileInput.addEventListener('change', async (e) => {
      e.stopPropagation();
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageToWebp(file, { mode: 'card' });
        if (catDraft.pendingImage?.previewUrl) {
          URL.revokeObjectURL(catDraft.pendingImage.previewUrl);
        }
        catDraft.pendingImage = compressed;
        catDraft.statsAr = compressed.summaryAr;
        catDraft.statsEn = compressed.summaryEn;
        catUploadStats.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
        catUploadStats.classList.remove('hidden');
        refreshCatPreview();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        catFileInput.value = '';
      }
    });

    refreshCatPreview();

    const searchInput = el('input', {
      type: 'text',
      value: adminCategoriesSearch,
      placeholder: isAr ? 'ابحث عن قسم...' : 'Search categories...',
      className:
        'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
    });

    const q = adminCategoriesSearch.trim().toLowerCase();
    const filteredCategories = categories.filter((c) => {
      if (!q) return true;
      return `${c.name_ar} ${c.name_en}`.toLowerCase().includes(q);
    });

    const catSubmitBtn = el('button', {
      type: 'submit',
      className:
        'px-5 py-2 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer',
      text: isEditing ? (isAr ? 'حفظ التعديل' : 'Save') : isAr ? 'إضافة' : 'Add',
    });

    return el(
      'div',
      { className: 'space-y-5' },
      // Add / Edit Form
      el(
        'form',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
          onSubmit: async (e) => {
            e.preventDefault();
            if (!nameArInput.value.trim()) {
              showToast(isAr ? 'يرجى إدخال اسم القسم' : 'Please enter category name', 'error');
              nameArInput.focus();
              return;
            }
            catSubmitBtn.disabled = true;
            try {
              let finalImageUrl = imgInput.value.trim();
              if (catDraft.pendingImage) {
                catSubmitBtn.textContent = isAr ? 'جاري رفع الصورة...' : 'Uploading...';
                finalImageUrl = await uploadCompressedImageData(catDraft.pendingImage, { silent: true });
                if (catDraft.pendingImage.previewUrl) {
                  URL.revokeObjectURL(catDraft.pendingImage.previewUrl);
                }
                catDraft.pendingImage = null;
              }
              const payload = {
                name_ar: nameArInput.value.trim(),
                name_en: nameEnInput.value.trim() || nameArInput.value.trim(),
                parent_id: parentSelect.value ? Number(parentSelect.value) : null,
                image_url: finalImageUrl,
              };
              if (isEditing) {
                await apiFetch(`/api/admin/categories/${editingCategory.id}`, {
                  method: 'PATCH',
                  body: payload,
                });
                showToast(isAr ? 'تم تعديل القسم' : 'Category updated', 'success');
                draft.catFormFor = undefined;
                draft.catForm = null;
                setState({ editingCategory: null });
              } else {
                await apiFetch('/api/admin/categories', { method: 'POST', body: payload });
                showToast(isAr ? 'تمت إضافة القسم بنجاح' : 'Category added', 'success');
                draft.catFormFor = undefined;
                draft.catForm = null;
              }
              await loadAdminData();
            } catch (err) {
              showToast(err.message, 'error');
            } finally {
              catSubmitBtn.disabled = false;
              catSubmitBtn.textContent = isEditing ? (isAr ? 'حفظ التعديل' : 'Save') : isAr ? 'إضافة' : 'Add';
            }
          },
        },
        el('h3', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isEditing
            ? isAr
              ? `تعديل القسم: ${editingCategory.name_ar}`
              : `Edit Category: ${editingCategory.name_en}`
            : isAr
              ? 'إضافة قسم جديد'
              : 'Add Category',
        }),
        el(
          'div',
          { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-start' },
          nameArInput,
          nameEnInput,
          parentSelect,
          el(
            'div',
            { className: 'space-y-1' },
            el(
              'div',
              { className: 'flex items-center gap-1.5' },
              imgInput,
              catFileInput,
              el('button', {
                type: 'button',
                className:
                  'px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap',
                text: isAr ? 'رفع صورة' : 'Upload',
                onClick: (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  catFileInput.click();
                },
              })
            ),
            catUploadStats,
            catPreviewWrap
          )
        ),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          catSubmitBtn,
          isEditing
            ? el('button', {
                type: 'button',
                className:
                  'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
                text: isAr ? 'إلغاء' : 'Cancel',
                onClick: () => {
                  if (draft.catForm?.pendingImage?.previewUrl) {
                    URL.revokeObjectURL(draft.catForm.pendingImage.previewUrl);
                  }
                  draft.catFormFor = undefined;
                  draft.catForm = null;
                  setState({ editingCategory: null });
                },
              })
            : null
        )
      ),

      // Search Row
      el(
        'form',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center gap-2',
          onSubmit: (e) => {
            e.preventDefault();
            setState({ adminCategoriesSearch: searchInput.value });
          },
        },
        searchInput,
        el('button', {
          type: 'submit',
          className:
            'px-4 py-2 rounded-xl bg-[#881337] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'بحث' : 'Search',
        })
      ),

      // Categories List
      el(
        'div',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800',
        },
        ...filteredCategories.map((c) => {
          const parentPath = c.parent_id ? buildCategoryPathLabel(categories, c.parent_id, isAr) : '';
          return el(
            'div',
            { className: 'p-4 flex items-center justify-between gap-4' },
            el(
              'div',
              { className: 'flex items-center gap-3 min-w-0' },
              c.image_url && isSafeImagePreviewUrl(c.image_url)
                ? el('img', {
                    src: c.image_url,
                    alt: c.name_ar,
                    loading: 'lazy',
                    decoding: 'async',
                    className:
                      'w-16 aspect-[16/10] rounded-xl object-contain object-center shrink-0 bg-gradient-to-br from-[#230b15] via-[#16080e] to-[#2c0c19] border border-rose-300/20',
                  })
                : el(
                    'div',
                    {
                      className:
                        'w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-[#881337] dark:text-rose-400 flex items-center justify-center shrink-0',
                    },
                    svgIcon(c.icon_key || 'grid', 'w-5 h-5')
                  ),
              el(
                'div',
                { className: 'min-w-0' },
                el('p', {
                  className: 'text-sm font-bold text-slate-900 dark:text-white truncate',
                  text: isAr ? c.name_ar : c.name_en,
                }),
                el('p', {
                  className: 'text-xs text-slate-500 dark:text-slate-400 truncate',
                  text: parentPath
                    ? `${isAr ? 'فرعي من:' : 'Under:'} ${parentPath}`
                    : isAr
                      ? 'قسم رئيسي'
                      : 'Main Category',
                })
              )
            ),
            el(
              'div',
              { className: 'flex items-center gap-2 shrink-0' },
              el('button', {
                type: 'button',
                className:
                  'px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-rose-700 hover:text-white text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
                text: isAr ? 'تعديل' : 'Edit',
                onClick: () => setState({ editingCategory: c }),
              }),
              el('button', {
                type: 'button',
                className:
                  'px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer',
                text: isAr ? 'حذف' : 'Delete',
                onClick: async () => {
                  try {
                    await apiFetch(`/api/admin/categories/${c.id}`, { method: 'DELETE' });
                    showToast(isAr ? 'تم حذف القسم' : 'Category deleted', 'success');
                    await loadAdminData();
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            )
          );
        })
      )
    );
  };

  // ==================== 5. ADD / EDIT PRODUCT («إضافة منتج») ====================
  const renderAddProductTab = () => {
    const isEdit = Boolean(editingProduct);
    const targetId = editingProduct?.id || null;

    if (draft.productId !== targetId || !draft.reqFields) {
      draft.productId = targetId;
      let parsed = [];
      try {
        parsed = JSON.parse(editingProduct?.required_fields_json || '[]');
      } catch {
        parsed = [];
      }
      draft.reqFields =
        Array.isArray(parsed) && parsed.length > 0
          ? parsed.map((f, idx) => ({
              key: f.key || `field_${idx + 1}`,
              label_ar: f.label_ar || f.label_en || '',
              required: f.required !== false,
            }))
          : [{ key: 'player_id', label_ar: isAr ? 'معرف اللاعب / الحساب' : 'Account / Player ID', required: true }];
    }

    if (draft.productFormFor !== targetId || !draft.productForm) {
      if (draft.productForm?.pendingImage?.previewUrl) {
        URL.revokeObjectURL(draft.productForm.pendingImage.previewUrl);
      }
      draft.productFormFor = targetId;
      draft.productForm = {
        name_ar: editingProduct?.name_ar || '',
        name_en: editingProduct?.name_en || '',
        price_usd: editingProduct?.price_usd ?? '',
        cost_usd: editingProduct?.cost_usd ?? '',
        product_type: editingProduct?.product_type || 'manual',
        provider_id: editingProduct?.provider_id ? String(editingProduct.provider_id) : '',
        provider_product_code: editingProduct?.provider_product_code || '',
        provider_name: editingProduct?.provider_name || '',
        min_qty: editingProduct?.min_qty ?? 1,
        max_qty: editingProduct?.max_qty ?? 100,
        category_id: String(editingProduct?.category_id || categories[0]?.id || ''),
        image_url: editingProduct?.image_url || '',
        pendingImage: null,
        is_available: editingProduct ? Number(editingProduct.is_available ?? 1) === 1 : true,
        description_html: editingProduct?.description_ar || '',
        uploadStatsAr: '',
        uploadStatsEn: '',
      };
    }
    const formDraft = draft.productForm;

    const nameArInput = el('input', {
      type: 'text',
      required: true,
      value: formDraft.name_ar,
      placeholder: isAr ? 'اسم المنتج' : 'Product Name (AR)',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.name_ar = e.target.value;
      },
    });
    const nameEnInput = el('input', {
      type: 'text',
      value: formDraft.name_en,
      placeholder: isAr ? 'الاسم بالإنجليزية (اختياري)' : 'Product Name (EN)',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.name_en = e.target.value;
      },
    });
    const priceInput = el('input', {
      type: 'number',
      step: '0.0001',
      min: '0.0001',
      required: true,
      value: formDraft.price_usd,
      placeholder: '0.0000',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.price_usd = e.target.value;
      },
    });
    const costInput = el('input', {
      type: 'number',
      step: '0.0001',
      min: '0',
      value: formDraft.cost_usd,
      placeholder: '0.0000',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.cost_usd = e.target.value;
      },
    });
    const typeSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          formDraft.product_type = e.target.value;
        },
      },
      el('option', { value: 'manual', text: isAr ? 'تنفيذ يدوي (Manual)' : 'Manual Fulfillment', selected: formDraft.product_type === 'manual' }),
      el('option', { value: 'api', text: isAr ? 'تلقائي / API (Auto API)' : 'Automated (API)', selected: formDraft.product_type === 'api' }),
      el('option', { value: 'digital', text: isAr ? 'رقمي (Digital)' : 'Digital Product', selected: formDraft.product_type === 'digital' }),
      el('option', { value: 'stock', text: isAr ? 'مخزون أكواد (Stock)' : 'Auto Stock Codes', selected: formDraft.product_type === 'stock' })
    );
    const realProviders = filterRealProviders(state.adminProviders);
    const providerIdSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          formDraft.provider_id = e.target.value;
          const picked = realProviders.find((pr) => String(pr.id) === String(e.target.value));
          if (picked && !providerInput.value.trim()) {
            providerInput.value = picked.name;
            formDraft.provider_name = picked.name;
          }
        },
      },
      el('option', {
        value: '',
        text: isAr ? 'بدون ربط API خارجي (يدوي / محلي)' : 'No External API Provider (Manual / Local)',
        selected: !formDraft.provider_id,
      }),
      ...realProviders.map((pr) =>
        el('option', {
          value: String(pr.id),
          text: `${pr.name}${pr.is_active ? '' : isAr ? ' (معطّل)' : ' (Disabled)'}`,
          selected: String(formDraft.provider_id) === String(pr.id),
        })
      )
    );
    const providerProductCodeInput = el('input', {
      type: 'text',
      dir: 'ltr',
      value: formDraft.provider_product_code,
      placeholder: isAr ? 'مثال: 105 أو pubg_60uc (اختياري)' : 'e.g. 105 or product code',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.provider_product_code = e.target.value;
      },
    });
    const minQtyInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: formDraft.min_qty,
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.min_qty = e.target.value;
      },
    });
    const maxQtyInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: formDraft.max_qty,
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.max_qty = e.target.value;
      },
    });
    const providerInput = el('input', {
      type: 'text',
      value: formDraft.provider_name,
      placeholder: isAr ? 'اسم المصدر / المزوّد (اختياري)' : 'Source / Provider name',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
      onInput: (e) => {
        formDraft.provider_name = e.target.value;
      },
    });
    const productCatOptions = buildCategoryTreeOptions(categories, isAr);
    const catSelect = el(
      'select',
      {
        required: true,
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
        onChange: (e) => {
          formDraft.category_id = e.target.value;
        },
      },
      ...productCatOptions.map((opt) =>
        el('option', {
          value: String(opt.id),
          text: opt.label,
          selected: String(formDraft.category_id) === String(opt.id),
        })
      )
    );
    const imageInput = el('input', {
      type: 'text',
      dir: 'ltr',
      value: formDraft.image_url,
      placeholder: isAr ? 'رابط الصورة أو ارفع صورة بالزر المجاور' : 'Image URL or click Upload',
      className:
        'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono-num text-slate-900 dark:text-white',
    });

    const prodUploadStats = el('p', {
      className: `text-[11px] font-mono-num text-emerald-700 dark:text-emerald-400 ${
        formDraft.uploadStatsAr ? '' : 'hidden'
      }`,
      text: isAr ? formDraft.uploadStatsAr : formDraft.uploadStatsEn,
    });

    const imagePreviewContainer = el('div', { className: 'hidden pt-2' });
    const uploadBtn = el('button', {
      type: 'button',
      className:
        'px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap',
      text: isAr ? 'رفع صورة' : 'Upload',
    });

    const prodImgFile = el('input', {
      type: 'file',
      accept: 'image/*',
      className: 'hidden',
    });

    const refreshImagePreview = () => {
      const currentUrl = formDraft.pendingImage?.previewUrl || String(formDraft.image_url || '').trim();
      if (!currentUrl || !isSafeImagePreviewUrl(currentUrl)) {
        imagePreviewContainer.className = 'hidden pt-2';
        clear(imagePreviewContainer);
        return;
      }

      const previewImg = el('img', {
        src: currentUrl,
        alt: formDraft.name_ar || 'Product Preview',
        loading: 'lazy',
        decoding: 'async',
        className:
          'w-16 h-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shrink-0',
      });

      imagePreviewContainer.className =
        'mt-2 rounded-xl border border-rose-200/80 dark:border-rose-500/25 bg-rose-50/70 dark:bg-rose-950/25 p-2.5 flex items-center gap-3';
      imagePreviewContainer.replaceChildren(
        previewImg,
        el(
          'div',
          { className: 'min-w-0 flex-1 space-y-1' },
          el('p', {
            className: 'text-[11px] font-semibold text-slate-700 dark:text-slate-200',
            text: formDraft.pendingImage
              ? isAr
                ? 'معاينة صورة المنتج (WebP مضغوطة — ستُرفع عند الحفظ)'
                : 'Compressed WebP Preview (uploads on save)'
              : isAr
                ? 'معاينة صورة المنتج'
                : 'Product Image Preview',
          }),
          el('p', {
            dir: 'ltr',
            className: 'text-[11px] font-mono-num text-slate-500 dark:text-slate-400 truncate',
            text: formDraft.pendingImage
              ? `${formDraft.pendingImage.width}×${formDraft.pendingImage.height} · ${formDraft.pendingImage.afterLabel}`
              : currentUrl,
          }),
          el(
            'div',
            { className: 'flex flex-wrap items-center gap-2 pt-0.5' },
            el('button', {
              type: 'button',
              className:
                'px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-slate-700 cursor-pointer',
              text: isAr ? 'تغيير الصورة' : 'Change',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                prodImgFile.click();
              },
            }),
            el('button', {
              type: 'button',
              className:
                'px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800/60 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer',
              text: isAr ? 'إزالة الصورة' : 'Remove',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (formDraft.pendingImage?.previewUrl) {
                  URL.revokeObjectURL(formDraft.pendingImage.previewUrl);
                }
                formDraft.pendingImage = null;
                imageInput.value = '';
                formDraft.image_url = '';
                formDraft.uploadStatsAr = '';
                formDraft.uploadStatsEn = '';
                prodImgFile.value = '';
                prodUploadStats.textContent = '';
                prodUploadStats.classList.add('hidden');
                refreshImagePreview();
              },
            })
          )
        )
      );
    };

    imageInput.addEventListener('input', (e) => {
      formDraft.image_url = e.target.value;
      if (formDraft.pendingImage?.previewUrl) {
        URL.revokeObjectURL(formDraft.pendingImage.previewUrl);
      }
      formDraft.pendingImage = null;
      refreshImagePreview();
    });

    uploadBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      prodImgFile.click();
    });

    prodImgFile.addEventListener('change', async (e) => {
      e.stopPropagation();
      const f = e.target.files?.[0];
      if (!f) return;
      uploadBtn.disabled = true;
      uploadBtn.textContent = isAr ? 'جاري الضغط...' : 'Compressing...';
      try {
        const compressed = await compressImageToWebp(f, { mode: 'card' });
        if (formDraft.pendingImage?.previewUrl) {
          URL.revokeObjectURL(formDraft.pendingImage.previewUrl);
        }
        formDraft.pendingImage = compressed;
        formDraft.uploadStatsAr = compressed.summaryAr;
        formDraft.uploadStatsEn = compressed.summaryEn;
        prodUploadStats.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
        prodUploadStats.classList.remove('hidden');
        refreshImagePreview();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        uploadBtn.disabled = false;
        uploadBtn.textContent = isAr ? 'رفع صورة' : 'Upload';
        prodImgFile.value = '';
      }
    });

    refreshImagePreview();

    const availCheckbox = el('input', {
      type: 'checkbox',
      checked: formDraft.is_available,
      onChange: (e) => {
        formDraft.is_available = e.target.checked;
      },
    });

    // Rich-text Description Editor (font bold/italic/underline, colors, alignment)
    const richEditor = el('div', {
      contentEditable: 'true',
      className:
        'min-h-[120px] rounded-b-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#881337]',
    });
    renderSafeRichText(richEditor, formDraft.description_html || '');
    richEditor.addEventListener('input', () => {
      formDraft.description_html = richEditor.innerHTML;
    });

    const execRichCmd = (cmd, val = null) => {
      richEditor.focus();
      document.execCommand(cmd, false, val);
      formDraft.description_html = richEditor.innerHTML;
    };

    const toolbarBtn = (label, onClick, extraCls = '') =>
      el('button', {
        type: 'button',
        className: `px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer ${extraCls}`,
        text: label,
        onMouseDown: (e) => {
          e.preventDefault();
        },
        onClick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          onClick();
        },
      });

    // Dynamic Required Customer Fields
    const fieldsListContainer = el('div', { className: 'space-y-2' });
    const renderFieldsList = () => {
      clear(fieldsListContainer);
      draft.reqFields.forEach((f, index) => {
        const labelInput = el('input', {
          type: 'text',
          value: f.label_ar,
          placeholder: isAr ? 'عنوان الحقل للعميل (مثلاً: معرف اللاعب)' : 'Field Label (e.g. Player ID)',
          className:
            'flex-1 min-w-[160px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
          onInput: (e) => {
            f.label_ar = e.target.value;
          },
        });
        const keyInput = el('input', {
          type: 'text',
          dir: 'ltr',
          value: f.key,
          placeholder: 'player_id / anyKey',
          className:
            'w-36 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
          onInput: (e) => {
            f.key = e.target.value;
          },
        });
        const reqToggle = el(
          'label',
          {
            className:
              'inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer shrink-0',
          },
          el('input', {
            type: 'checkbox',
            checked: f.required !== false,
            onChange: (e) => {
              f.required = e.target.checked;
            },
          }),
          el('span', { text: isAr ? 'إلزامي' : 'Required' })
        );
        fieldsListContainer.appendChild(
          el(
            'div',
            { className: 'flex flex-wrap items-center gap-2' },
            labelInput,
            keyInput,
            reqToggle,
            el('button', {
              type: 'button',
              className:
                'px-3 py-2 rounded-xl text-xs font-semibold text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer',
              text: isAr ? 'إزالة' : 'Remove',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                draft.reqFields.splice(index, 1);
                renderFieldsList();
              },
            })
          )
        );
      });
    };
    renderFieldsList();

    const submitProductBtn = el('button', {
      type: 'submit',
      className:
        'px-6 py-2.5 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60',
      text: isEdit ? (isAr ? 'حفظ التعديلات' : 'Save Changes') : isAr ? 'إضافة المنتج' : 'Add Product',
    });

    return el(
      'form',
      {
        className:
          'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5',
        onSubmit: async (e) => {
          e.preventDefault();
          const trimmedName = nameArInput.value.trim();
          const parsedPrice = Number(priceInput.value);
          const parsedCost = costInput.value === '' ? 0 : Number(costInput.value);
          const parsedCatId = Number(catSelect.value);
          const parsedMinQty = Math.max(1, Math.floor(Number(minQtyInput.value || 1)));
          const parsedMaxQty = Math.max(parsedMinQty, Math.floor(Number(maxQtyInput.value || 100)));
          const trimmedImage = imageInput.value.trim();

          if (!trimmedName) {
            showToast(isAr ? 'يرجى إدخال اسم المنتج' : 'Please enter product name', 'error');
            nameArInput.focus();
            return;
          }
          if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
            showToast(isAr ? 'يرجى إدخال سعر صحيح أكبر من 0' : 'Please enter a valid price > 0', 'error');
            priceInput.focus();
            return;
          }
          if (!Number.isFinite(parsedCost) || parsedCost < 0) {
            showToast(isAr ? 'يرجى إدخال تكلفة صحيحة (0 أو أكثر)' : 'Please enter a valid cost >= 0', 'error');
            costInput.focus();
            return;
          }
          if (!parsedCatId || parsedCatId <= 0) {
            showToast(isAr ? 'يرجى اختيار الفئة' : 'Please select a category', 'error');
            catSelect.focus();
            return;
          }
          if (!formDraft.pendingImage && (!trimmedImage || !isSafeImagePreviewUrl(trimmedImage))) {
            showToast(
              isAr ? 'يرجى رفع صورة المنتج أو إدخال رابط صورة صالح' : 'Please upload or enter a valid product image',
              'error'
            );
            imageInput.focus();
            return;
          }

          submitProductBtn.disabled = true;
          try {
            let finalImageUrl = trimmedImage;
            if (formDraft.pendingImage) {
              submitProductBtn.textContent = isAr ? 'جاري رفع الصورة...' : 'Uploading Image...';
              finalImageUrl = await uploadCompressedImageData(formDraft.pendingImage, { silent: true });
              if (formDraft.pendingImage.previewUrl) {
                URL.revokeObjectURL(formDraft.pendingImage.previewUrl);
              }
              formDraft.pendingImage = null;
            }

            submitProductBtn.textContent = isAr ? 'جاري الحفظ...' : 'Saving...';
            const cleanDesc = sanitizeRichHtmlString(richEditor.innerHTML);
            const cleanedFields = (draft.reqFields || [])
              .filter((f) => f.label_ar.trim() || f.key.trim())
              .map((f, idx) => {
                const label = f.label_ar.trim() || f.key.trim();
                const key = (f.key.trim() || `field_${idx + 1}`).replace(/\s+/g, '_');
                return {
                  key,
                  label_ar: label,
                  label_en: label,
                  placeholder_ar: label,
                  placeholder_en: label,
                  required: f.required !== false,
                  type: 'text',
                };
              });

            const payload = {
              category_id: parsedCatId,
              name_ar: trimmedName,
              name_en: nameEnInput.value.trim() || trimmedName,
              description_ar: cleanDesc,
              description_en: cleanDesc,
              price_usd: parsedPrice,
              cost_usd: parsedCost,
              product_type: typeSelect.value,
              provider_id: providerIdSelect.value ? Number(providerIdSelect.value) : null,
              provider_product_code: providerProductCodeInput.value.trim(),
              provider_name: providerInput.value.trim(),
              min_qty: parsedMinQty,
              max_qty: parsedMaxQty,
              image_url: finalImageUrl,
              is_available: availCheckbox.checked,
              required_fields: cleanedFields,
            };

            if (isEdit) {
              await apiFetch(`/api/admin/products/${editingProduct.id}`, {
                method: 'PATCH',
                body: payload,
              });
              showToast(isAr ? 'تم تحديث المنتج بنجاح' : 'Product updated', 'success');
            } else {
              await apiFetch('/api/admin/products', { method: 'POST', body: payload });
              showToast(isAr ? 'تمت إضافة المنتج بنجاح' : 'Product added', 'success');
            }
            draft.productId = null;
            draft.productFormFor = undefined;
            draft.productForm = null;
            draft.reqFields = null;
            setState({ editingProduct: null, adminTab: 'products' });
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            submitProductBtn.disabled = false;
            submitProductBtn.textContent = isEdit
              ? isAr
                ? 'حفظ التعديلات'
                : 'Save Changes'
              : isAr
                ? 'إضافة المنتج'
                : 'Add Product';
          }
        },
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3' },
        el('h2', {
          className: 'text-base font-bold text-slate-900 dark:text-white',
          text: isEdit ? (isAr ? 'تعديل المنتج' : 'Edit Product') : isAr ? 'إضافة منتج جديد' : 'Add New Product',
        }),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          el(
            'button',
            {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shadow-xs',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                openPullProductsModal();
              },
            },
            svgIcon('download', 'w-3.5 h-3.5'),
            el('span', { text: isAr ? 'سحب منتجات' : 'Pull Products' })
          )
        )
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-4' },
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'الاسم (name)' : 'Name' }), nameArInput),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'الاسم بالإنجليزية (name_en)' : 'English Name' }), nameEnInput),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'السعر بالدولار (price_usd)' : 'Price (USD)' }), priceInput),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'السعر الأصلي لحساب الأرباح (cost_price)' : 'Original Cost (USD)' }), costInput),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'نوع المنتج (fulfillment_type)' : 'Fulfillment Type' }), typeSelect),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'الفئة (category_id)' : 'Category' }), catSelect),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'ربط مزوّد API (provider_id)' : 'API Provider' }), providerIdSelect),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'معرف المنتج لدى المزوّد (provider_product_id)' : 'Provider Product ID' }), providerProductCodeInput),
        el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'اسم المصدر / المزوّد' : 'Provider Label' }), providerInput),
        el(
          'div',
          { className: 'grid grid-cols-2 gap-2.5' },
          el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'الحد الأدنى للكمية' : 'Min Qty' }), minQtyInput),
          el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'الحد الأقصى للكمية' : 'Max Qty' }), maxQtyInput)
        ),
        el(
          'div',
          { className: 'sm:col-span-2 space-y-1' },
          el('label', { className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'صورة المنتج (image_url)' : 'Product Image URL' }),
          el(
            'div',
            { className: 'flex items-center gap-2' },
            imageInput,
            prodImgFile,
            uploadBtn
          ),
          prodUploadStats,
          imagePreviewContainer
        ),
        el(
          'label',
          {
            className:
              'sm:col-span-2 inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
          },
          availCheckbox,
          el('span', { text: isAr ? 'متاح للشراء في المتجر (يظهر بحالة متاح للعملاء)' : 'Available for purchase in storefront' })
        )
      ),

      // Formatted Rich Text Description
      el(
        'div',
        { className: 'space-y-1' },
        el('label', {
          className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
          text: isAr ? 'الوصف المنسق (تنسيق خط، ألوان، محاذاة)' : 'Formatted Description',
        }),
        el(
          'div',
          {
            className:
              'flex flex-wrap items-center gap-1.5 rounded-t-xl border border-b-0 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-2',
          },
          toolbarBtn('B', () => execRichCmd('bold'), 'font-bold'),
          toolbarBtn('I', () => execRichCmd('italic'), 'italic'),
          toolbarBtn('U', () => execRichCmd('underline'), 'underline'),
          toolbarBtn(isAr ? 'أزرق' : 'Blue', () => execRichCmd('foreColor', '#2563EB'), 'text-blue-600'),
          toolbarBtn(isAr ? 'أخضر' : 'Green', () => execRichCmd('foreColor', '#059669'), 'text-emerald-600'),
          toolbarBtn(isAr ? 'أحمر' : 'Red', () => execRichCmd('foreColor', '#DC2626'), 'text-rose-600'),
          toolbarBtn(isAr ? 'يمين' : 'Right', () => execRichCmd('justifyRight')),
          toolbarBtn(isAr ? 'وسط' : 'Center', () => execRichCmd('justifyCenter')),
          toolbarBtn(isAr ? 'يسار' : 'Left', () => execRichCmd('justifyLeft'))
        ),
        richEditor
      ),

      // Required Customer Fields + Add Field button
      el(
        'div',
        { className: 'space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800' },
        el(
          'div',
          { className: 'flex items-center justify-between' },
          el('label', {
            className: 'text-xs font-bold text-slate-700 dark:text-slate-200',
            text: isAr ? 'الحقول المطلوبة من العميل' : 'Required Customer Fields',
          }),
          el('button', {
            type: 'button',
            className:
              'px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-[#881337] hover:text-white text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer',
            text: isAr ? '+ إضافة حقل' : '+ Add Field',
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              draft.reqFields.push({
                key: `field_${draft.reqFields.length + 1}`,
                label_ar: '',
                required: true,
              });
              renderFieldsList();
            },
          })
        ),
        fieldsListContainer
      ),

      // Submit & Cancel
      el(
        'div',
        { className: 'flex items-center gap-3 pt-2' },
        submitProductBtn,
        el('button', {
          type: 'button',
          className:
            'px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
          text: isAr ? 'إلغاء' : 'Cancel',
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            draft.productId = null;
            draft.productFormFor = undefined;
            draft.productForm = null;
            draft.reqFields = null;
            setState({ editingProduct: null, adminTab: 'products' });
          },
        })
      )
    );
  };

  // ==================== 6. MANAGE PRODUCTS («إدارة المنتجات») ====================
  const renderProductsTab = () => {
    const uniqueProviders = Array.from(
      new Set((adminProducts || []).map((p) => p.provider_name).filter(Boolean))
    );

    const filterCatOptions = buildCategoryTreeOptions(categories, isAr);
    const catSelect = el(
      'select',
      {
        className:
          'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
        onChange: (e) =>
          setState({ adminProductsFilter: { ...adminProductsFilter, categoryId: e.target.value } }),
      },
      el('option', { value: 'all', text: isAr ? 'كل الفئات' : 'All Categories', selected: adminProductsFilter.categoryId === 'all' }),
      ...filterCatOptions.map((opt) =>
        el('option', {
          value: String(opt.id),
          text: opt.label,
          selected: String(adminProductsFilter.categoryId) === String(opt.id),
        })
      )
    );

    const typeSelect = el(
      'select',
      {
        className:
          'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
        onChange: (e) =>
          setState({ adminProductsFilter: { ...adminProductsFilter, type: e.target.value } }),
      },
      el('option', { value: 'all', text: isAr ? 'كل المنتجات' : 'All Products', selected: adminProductsFilter.type === 'all' }),
      el('option', { value: 'manual', text: isAr ? 'يدوي' : 'Manual', selected: adminProductsFilter.type === 'manual' }),
      el('option', { value: 'api', text: 'API', selected: adminProductsFilter.type === 'api' }),
      el('option', { value: 'digital', text: isAr ? 'رقمي' : 'Digital', selected: adminProductsFilter.type === 'digital' }),
      el('option', { value: 'stock', text: isAr ? 'مخزون' : 'Stock', selected: adminProductsFilter.type === 'stock' })
    );

    const providerSelect = el(
      'select',
      {
        className:
          'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
        onChange: (e) =>
          setState({ adminProductsFilter: { ...adminProductsFilter, provider: e.target.value } }),
      },
      el('option', { value: 'all', text: isAr ? 'اختر المزوّد' : 'Select Provider', selected: adminProductsFilter.provider === 'all' }),
      ...uniqueProviders.map((prov) =>
        el('option', {
          value: prov,
          text: prov,
          selected: adminProductsFilter.provider === prov,
        })
      )
    );

    const searchInput = el('input', {
      type: 'text',
      value: adminProductsFilter.search,
      placeholder: isAr ? 'ابحث باسم المنتج...' : 'Search product name...',
      className:
        'flex-1 min-w-[180px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
    });

    const activeFilterDescIds =
      adminProductsFilter.categoryId !== 'all'
        ? getCategoryDescendantIds(categories, adminProductsFilter.categoryId)
        : null;

    const filtered = (adminProducts || []).filter((p) => {
      if (activeFilterDescIds && !activeFilterDescIds.has(Number(p.category_id))) {
        return false;
      }
      if (adminProductsFilter.type !== 'all' && p.product_type !== adminProductsFilter.type) {
        return false;
      }
      if (adminProductsFilter.provider !== 'all' && p.provider_name !== adminProductsFilter.provider) {
        return false;
      }
      const q = adminProductsFilter.search.trim().toLowerCase();
      if (q && !`${p.name_ar} ${p.name_en}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const bulkPctInput = el('input', {
      type: 'number',
      step: '0.5',
      placeholder: isAr ? 'تعديل السعر % (مثال 5 أو -10)' : 'Price % (e.g. 5 or -10)',
      className:
        'w-52 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const bulkVisSelect = el(
      'select',
      {
        className:
          'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
      },
      el('option', { value: '', text: isAr ? 'الظهور: دون تغيير' : 'Visibility: Unchanged' }),
      el('option', { value: '1', text: isAr ? 'إظهار المحدد' : 'Show Selected' }),
      el('option', { value: '0', text: isAr ? 'إخفاء المحدد' : 'Hide Selected' })
    );

    return el(
      'div',
      { className: 'space-y-4' },
      // Filter + Actions Bar
      el(
        'div',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3',
        },
        el(
          'div',
          { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2.5' },
          catSelect,
          typeSelect,
          providerSelect
        ),
        el(
          'form',
          {
            className: 'flex flex-wrap items-center gap-2',
            onSubmit: (e) => {
              e.preventDefault();
              setState({
                adminProductsFilter: { ...adminProductsFilter, search: searchInput.value },
              });
            },
          },
          searchInput,
          el('button', {
            type: 'submit',
            className:
              'px-4 py-2 rounded-xl bg-[#881337] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'بحث' : 'Search',
          }),
          el('button', {
            type: 'button',
            className:
              'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap',
            text: isAr ? `تعديل جماعي (${selectedBulkProductIds.length})` : `Bulk Edit (${selectedBulkProductIds.length})`,
            onClick: () => {
              draft.bulkPanelOpen = !draft.bulkPanelOpen;
              setState({});
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'إضافة منتج جديد' : 'Add New Product',
            onClick: () => {
              draft.productId = null;
              draft.productFormFor = undefined;
              draft.productForm = null;
              draft.reqFields = null;
              setState({ editingProduct: null, adminTab: 'add-product' });
            },
          }),
          el(
            'button',
            {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
              onClick: () => openPullProductsModal(),
            },
            svgIcon('download', 'w-3.5 h-3.5'),
            el('span', { text: isAr ? 'سحب منتجات' : 'Pull Products' })
          ),
          el(
            'button',
            {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#9F1239] hover:bg-[#BE123C] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
              onClick: () => openSyncPricesModal(),
            },
            svgIcon('refresh', 'w-3.5 h-3.5'),
            el('span', { text: isAr ? 'تحديث أسعار' : 'Update Prices' })
          )
        ),
        draft.bulkPanelOpen
          ? el(
              'div',
              {
                className:
                  'pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2.5',
              },
              bulkPctInput,
              bulkVisSelect,
              el('button', {
                type: 'button',
                className:
                  'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
                text: isAr ? 'تطبيق على المحدد' : 'Apply Bulk Changes',
                onClick: async () => {
                  try {
                    const targetIds =
                      selectedBulkProductIds.length > 0
                        ? selectedBulkProductIds
                        : filtered.map((p) => p.id);
                    await apiFetch('/api/admin/products/bulk', {
                      method: 'POST',
                      body: {
                        product_ids: targetIds,
                        price_percent: Number(bulkPctInput.value || 0),
                        is_visible: bulkVisSelect.value === '' ? undefined : bulkVisSelect.value === '1',
                      },
                    });
                    draft.bulkPanelOpen = false;
                    setState({ selectedBulkProductIds: [] });
                    showToast(isAr ? 'تم تطبيق التعديل الجماعي' : 'Bulk edit applied', 'success');
                    await loadAdminData();
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            )
          : null
      ),

      // Products Table (#، الاسم، السعر، أصلي، القسم، المصدر، الحالة، الظهور)
      el(
        'div',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto',
        },
        el(
          'table',
          { className: 'w-full text-xs text-start' },
          el(
            'thead',
            { className: 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800' },
            el(
              'tr',
              {},
              el('th', { className: 'p-3 text-start', text: '#' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'الاسم' : 'Name' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'السعر' : 'Price' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'أصلي' : 'Cost' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'القسم' : 'Category' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'المصدر' : 'Source' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'الحالة' : 'Status' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'الظهور' : 'Visibility' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
            )
          ),
          el(
            'tbody',
            { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
            ...filtered.map((p) => {
              const checked = selectedBulkProductIds.includes(p.id);
              const isVisible = Number(p.is_visible ?? 1) === 1;
              return el(
                'tr',
                { className: 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40' },
                el(
                  'td',
                  { className: 'p-3 font-mono-num' },
                  el(
                    'label',
                    { className: 'inline-flex items-center gap-1.5 cursor-pointer' },
                    el('input', {
                      type: 'checkbox',
                      checked,
                      onChange: (e) => {
                        const next = e.target.checked
                          ? [...selectedBulkProductIds, p.id]
                          : selectedBulkProductIds.filter((id) => id !== p.id);
                        setState({ selectedBulkProductIds: next });
                      },
                    }),
                    el('span', { text: String(p.id) })
                  )
                ),
                el('td', {
                  className: 'p-3 font-bold text-slate-900 dark:text-white',
                  text: isAr ? p.name_ar : p.name_en,
                }),
                el('td', {
                  className: 'p-3 font-mono-num font-bold text-[#881337] dark:text-rose-400',
                  text: formatUsdPrecise(p.price_usd),
                }),
                el('td', {
                  className: 'p-3 font-mono-num text-slate-500 dark:text-slate-400',
                  text: formatUsdPrecise(p.cost_usd || 0),
                }),
                el('td', {
                  className: 'p-3 text-slate-600 dark:text-slate-300',
                  text: isAr ? p.category_name_ar : p.category_name_en,
                }),
                el('td', {
                  className: 'p-3 text-slate-600 dark:text-slate-300',
                  text: p.provider_name || p.product_type,
                }),
                el(
                  'td',
                  { className: 'p-3' },
                  (() => {
                    const prodAvail = Number(p.is_available ?? 1) === 1;
                    return el('button', {
                      type: 'button',
                      className: `rounded-lg px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                        prodAvail
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                      }`,
                      text: prodAvail ? (isAr ? 'متاح' : 'Available') : isAr ? 'غير متوفر' : 'Unavailable',
                      onClick: async () => {
                        await apiFetch(`/api/admin/products/${p.id}`, {
                          method: 'PATCH',
                          body: { is_available: !prodAvail },
                        });
                        await loadAdminData();
                      },
                    });
                  })()
                ),
                el(
                  'td',
                  { className: 'p-3' },
                  el('span', {
                    className: `rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                      isVisible
                        ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                        : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`,
                    text: isVisible ? (isAr ? 'ظاهر' : 'Visible') : isAr ? 'مخفي' : 'Hidden',
                  })
                ),
                el(
                  'td',
                  { className: 'p-3' },
                  el(
                    'div',
                    { className: 'flex items-center gap-1.5 whitespace-nowrap' },
                    el('button', {
                      type: 'button',
                      className:
                        'px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-[#881337] hover:text-white font-semibold cursor-pointer',
                      text: isAr ? 'تعديل' : 'Edit',
                      onClick: () => {
                        draft.productId = null;
                        draft.productFormFor = undefined;
                        draft.productForm = null;
                        draft.reqFields = null;
                        setState({ editingProduct: p, adminTab: 'add-product' });
                      },
                    }),
                    el('button', {
                      type: 'button',
                      className:
                        'px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-amber-600 hover:text-white font-semibold cursor-pointer',
                      text: isVisible ? (isAr ? 'إخفاء' : 'Hide') : isAr ? 'إظهار' : 'Show',
                      onClick: async () => {
                        await apiFetch(`/api/admin/products/${p.id}`, {
                          method: 'PATCH',
                          body: { is_visible: !isVisible },
                        });
                        await loadAdminData();
                      },
                    }),
                    el('button', {
                      type: 'button',
                      className:
                        'px-2.5 py-1 rounded-lg text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold cursor-pointer',
                      text: isAr ? 'حذف' : 'Delete',
                      onClick: async () => {
                        await apiFetch(`/api/admin/products/${p.id}`, { method: 'DELETE' });
                        showToast(isAr ? 'تم حذف المنتج' : 'Deleted', 'success');
                        await loadAdminData();
                      },
                    })
                  )
                )
              );
            })
          )
        )
      )
    );
  };

  // ==================== 7. STOCK PRODUCTS («منتجات المخزون») ====================
  const renderStockTab = () => {
    const stockProdSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
      },
      el('option', { value: '', text: isAr ? '-- أو أنشئ منتج مخزون جديد أدناه --' : '-- Or create a new stock product below --' }),
      ...(adminProducts || []).map((p) =>
        el('option', {
          value: p.id,
          text: isAr ? p.name_ar : p.name_en,
          selected: selectedStockProductId === p.id,
        })
      )
    );
    const newNameInput = el('input', {
      type: 'text',
      placeholder: isAr ? 'اسم منتج المخزون الجديد (اختياري)' : 'New stock product name',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
    });
    const newPriceInput = el('input', {
      type: 'number',
      step: '0.01',
      placeholder: isAr ? 'السعر (USD)' : 'Price (USD)',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const newCatSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
      },
      ...categories.map((c) => el('option', { value: c.id, text: isAr ? c.name_ar : c.name_en }))
    );
    const codesTextarea = el('textarea', {
      rows: 4,
      dir: 'ltr',
      placeholder: 'CODE-1111-AAAA\nCODE-2222-BBBB',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-3 text-xs font-mono-num text-slate-900 dark:text-white',
    });

    const openCodesForProduct = async (productId) => {
      try {
        const res = await apiFetch(`/api/admin/stock/${productId}`);
        draft.stockCodesList = res.codes || [];
        setState({ selectedStockProductId: productId });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    return el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        { className: 'flex items-center justify-between gap-3' },
        el('h2', {
          className: 'text-base font-bold text-slate-900 dark:text-white',
          text: isAr ? 'منتجات المخزون والأكواد التلقائية' : 'Stock Products & Auto-Delivery Codes',
        }),
        el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: isAr ? 'إضافة منتج جديد/أكواد' : 'Add Product / Codes',
          onClick: () => {
            draft.stockPanelOpen = !draft.stockPanelOpen;
            setState({});
          },
        })
      ),

      draft.stockPanelOpen
        ? el(
            'form',
            {
              className:
                'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
              onSubmit: async (e) => {
                e.preventDefault();
                try {
                  const res = await apiFetch('/api/admin/stock', {
                    method: 'POST',
                    body: {
                      product_id: stockProdSelect.value ? Number(stockProdSelect.value) : 0,
                      new_product_name: newNameInput.value.trim(),
                      new_product_price: Number(newPriceInput.value || 0),
                      category_id: Number(newCatSelect.value || 0),
                      codes_text: codesTextarea.value,
                    },
                  });
                  showToast(
                    isAr ? `تمت إضافة ${res.added} كود بنجاح` : `Added ${res.added} codes`,
                    'success'
                  );
                  draft.stockPanelOpen = false;
                  await loadAdminData();
                  if (selectedStockProductId === res.product_id) {
                    await openCodesForProduct(res.product_id);
                  }
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            },
            el('h3', {
              className: 'text-sm font-bold text-slate-900 dark:text-white',
              text: isAr ? 'تعبئة أكواد المخزون' : 'Add Stock Codes',
            }),
            stockProdSelect,
            el(
              'div',
              { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2.5' },
              newNameInput,
              newPriceInput,
              newCatSelect
            ),
            el('label', {
              className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
              text: isAr ? 'الأكواد (كل كود في سطر منفصل)' : 'Codes (one per line)',
            }),
            codesTextarea,
            el('button', {
              type: 'submit',
              className:
                'px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer',
              text: isAr ? 'حفظ وإضافة الأكواد' : 'Save Codes',
            })
          )
        : null,

      // Stock Table (اسم المنتج، عدد الأكواد المتبقية، عدد الأكواد المستعملة، إجراءات)
      el(
        'div',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto',
        },
        el(
          'table',
          { className: 'w-full text-xs text-start' },
          el(
            'thead',
            { className: 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800' },
            el(
              'tr',
              {},
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'اسم المنتج' : 'Product Name' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'عدد الأكواد المتبقية' : 'Remaining Codes' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'عدد الأكواد المستعملة' : 'Used Codes' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'إجراءات' : 'Actions' })
            )
          ),
          el(
            'tbody',
            { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
            ...adminStock.map((row) =>
              el(
                'tr',
                {},
                el('td', {
                  className: 'p-3.5 font-bold text-slate-900 dark:text-white',
                  text: isAr ? row.name_ar : row.name_en,
                }),
                el('td', {
                  className: 'p-3.5 font-mono-num font-bold text-emerald-700 dark:text-emerald-400',
                  text: String(row.remaining_count || 0),
                }),
                el('td', {
                  className: 'p-3.5 font-mono-num text-slate-600 dark:text-slate-300',
                  text: String(row.used_count || 0),
                }),
                el(
                  'td',
                  { className: 'p-3.5' },
                  el('button', {
                    type: 'button',
                    className:
                      'px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-[#881337] hover:text-white font-semibold cursor-pointer whitespace-nowrap',
                    text: isAr ? 'إدارة الأكواد' : 'Manage Codes',
                    onClick: () => openCodesForProduct(row.product_id),
                  })
                )
              )
            )
          )
        )
      ),

      // Selected Product Codes Drawer
      selectedStockProductId
        ? el(
            'div',
            {
              className:
                'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
            },
            el(
              'div',
              { className: 'flex items-center justify-between' },
              el('h3', {
                className: 'text-sm font-bold text-slate-900 dark:text-white',
                text: isAr ? 'قائمة الأكواد المسجلة' : 'Product Stock Codes',
              }),
              el('button', {
                type: 'button',
                className: 'text-xs font-semibold text-slate-500 cursor-pointer',
                text: isAr ? 'إغلاق' : 'Close',
                onClick: () => setState({ selectedStockProductId: null }),
              })
            ),
            el(
              'div',
              { className: 'divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto' },
              ...draft.stockCodesList.map((c) =>
                el(
                  'div',
                  { className: 'py-2 flex items-center justify-between gap-3 text-xs' },
                  el('code', {
                    dir: 'ltr',
                    className: 'font-mono-num font-bold text-slate-900 dark:text-white',
                    text: c.code_value,
                  }),
                  el(
                    'div',
                    { className: 'flex items-center gap-2' },
                    el('span', {
                      className: `rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                        c.is_used
                          ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      }`,
                      text: c.is_used ? (isAr ? 'مُستعمل' : 'Used') : isAr ? 'متاح' : 'Available',
                    }),
                    !c.is_used
                      ? el('button', {
                          type: 'button',
                          className: 'text-rose-700 dark:text-rose-400 font-semibold cursor-pointer',
                          text: isAr ? 'حذف' : 'Delete',
                          onClick: async () => {
                            await apiFetch(`/api/admin/stock/code/${c.id}`, { method: 'DELETE' });
                            await openCodesForProduct(selectedStockProductId);
                            await loadAdminData();
                          },
                        })
                      : null
                  )
                )
              )
            )
          )
        : null
    );
  };

  // ==================== RECHARGES, SLIDERS, USERS, SETTINGS ====================
  const renderRechargesTab = () =>
    el(
      'div',
      { className: 'space-y-3' },
      adminRecharges.length === 0
        ? el('p', { className: 'text-sm text-slate-500 py-8 text-center', text: t(lang, 'txEmpty') })
        : null,
      ...adminRecharges.map((tx) =>
        el(
          'div',
          {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3',
          },
          el(
            'div',
            { className: 'space-y-1' },
            el('p', {
              className: 'text-sm font-bold text-slate-900 dark:text-white',
              text: `@${tx.username} · $${Number(tx.amount_usd).toFixed(2)} USD`,
            }),
            el('p', {
              className: 'text-xs text-slate-500 dark:text-slate-400',
              text: `${tx.payment_method} — ${tx.reference_code} ${tx.note ? `(${tx.note})` : ''}`,
            })
          ),
          tx.status === 'pending'
            ? el(
                'div',
                { className: 'flex items-center gap-2 shrink-0' },
                el('button', {
                  type: 'button',
                  className:
                    'px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer',
                  text: isAr ? 'اعتماد وإضافة الرصيد' : 'Approve',
                  onClick: async () => {
                    await apiFetch(`/api/admin/recharges/${tx.id}`, {
                      method: 'PATCH',
                      body: { status: 'approved' },
                    });
                    showToast(isAr ? 'تم اعتماد الشحن' : 'Approved', 'success');
                    await loadAdminData();
                  },
                }),
                el('button', {
                  type: 'button',
                  className:
                    'px-3.5 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 text-white text-xs font-semibold cursor-pointer',
                  text: isAr ? 'رفض' : 'Reject',
                  onClick: async () => {
                    await apiFetch(`/api/admin/recharges/${tx.id}`, {
                      method: 'PATCH',
                      body: { status: 'rejected' },
                    });
                    showToast(isAr ? 'تم رفض الطلب' : 'Rejected', 'success');
                    await loadAdminData();
                  },
                })
              )
            : formatStatusBadge(lang, tx.status === 'approved' ? 'accepted' : tx.status)
        )
      )
    );

  const renderSlidersTab = () => {
    const sTitleAr = el('input', {
      type: 'text',
      placeholder: isAr ? 'عنوان الشريحة الإعلانية' : 'Banner Title',
      className:
        'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
    });
    const sSubtitle = el('input', {
      type: 'text',
      placeholder: isAr ? 'وصف مختصر' : 'Subtitle',
      className:
        'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
    });
    const sImg = el('input', {
      type: 'text',
      value: '/src/assets/images/slider_gaming_vault_1795202031827.jpg',
      placeholder: 'Image URL',
      className:
        'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const sLink = el('input', {
      type: 'text',
      value: '#category:games',
      placeholder: '#category:games or #recharge',
      className:
        'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });

    return el(
      'div',
      { className: 'space-y-5' },
      el(
        'div',
        {
          className:
            'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
        },
        el('h3', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'إضافة شريحة إعلانية جديدة' : 'Add Slider Banner',
        }),
        el('div', { className: 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' }, sTitleAr, sSubtitle, sImg, sLink),
        el('button', {
          type: 'button',
          className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'نشر في السلايدر' : 'Add Slide',
          onClick: async () => {
            try {
              await apiFetch('/api/admin/sliders', {
                method: 'POST',
                body: {
                  title_ar: sTitleAr.value.trim(),
                  subtitle_ar: sSubtitle.value.trim(),
                  image_url: sImg.value.trim(),
                  link_url: sLink.value.trim(),
                  sort_order: adminSliders.length + 1,
                },
              });
              showToast(isAr ? 'تمت إضافة الشريحة' : 'Slider added', 'success');
              await loadAdminData();
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        })
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-4' },
        ...adminSliders.map((s) =>
          el(
            'div',
            {
              className:
                'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden',
            },
            el('img', {
              src: s.image_url,
              alt: s.title_ar,
              loading: 'lazy',
              decoding: 'async',
              className: 'w-full aspect-[16/9] object-cover',
            }),
            el(
              'div',
              { className: 'p-4 flex items-center justify-between gap-2' },
              el(
                'div',
                { className: 'min-w-0' },
                el('p', {
                  className: 'text-sm font-bold text-slate-900 dark:text-white truncate',
                  text: s.title_ar,
                }),
                el('p', { className: 'text-xs font-mono-num text-slate-500 truncate', text: s.link_url })
              ),
              el('button', {
                type: 'button',
                className: 'px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer shrink-0',
                text: isAr ? 'حذف' : 'Delete',
                onClick: async () => {
                  await apiFetch(`/api/admin/sliders/${s.id}`, { method: 'DELETE' });
                  await loadAdminData();
                },
              })
            )
          )
        )
      )
    );
  };

  const renderUsersTab = () =>
    el(
      'div',
      { className: 'space-y-3' },
      ...adminUsers.map((u) => {
        const adjustInput = el('input', {
          type: 'number',
          step: '0.01',
          placeholder: '+/- USD',
          className:
            'w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
        });
        return el(
          'div',
          {
            className:
              'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3',
          },
          el(
            'div',
            { className: 'space-y-1' },
            el('p', {
              className: 'text-sm font-bold text-slate-900 dark:text-white',
              text: `${u.full_name} (@${u.username}) · ${u.role}`,
            }),
            el('p', {
              className: 'text-xs text-slate-500 dark:text-slate-400',
              text: `${u.email} · ${isAr ? 'الرصيد:' : 'Balance:'} ${formatMoney(u.balance_usd, 'USD', { USD: 1 })} · ${isAr ? 'مدين:' : 'Debit:'} $${Number(u.debit_balance_usd || 0).toFixed(2)}`,
            })
          ),
          el(
            'div',
            { className: 'flex flex-wrap items-center gap-2' },
            adjustInput,
            el('button', {
              type: 'button',
              className:
                'px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer',
              text: isAr ? 'تعديل الرصيد' : 'Adjust',
              onClick: async () => {
                const val = Number(adjustInput.value || 0);
                if (!val) return;
                await apiFetch(`/api/admin/users/${u.id}`, {
                  method: 'PATCH',
                  body: { adjust_balance_usd: val },
                });
                showToast(isAr ? 'تم تعديل الرصيد' : 'Balance updated', 'success');
                await loadAdminData();
              },
            }),
            el('button', {
              type: 'button',
              className: `px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                u.api_enabled
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200'
              }`,
              text: u.api_enabled
                ? isAr
                  ? 'API مفعّل ✓'
                  : 'API Enabled ✓'
                : isAr
                  ? 'تفعيل الـ API'
                  : 'Enable API',
              onClick: async () => {
                await apiFetch(`/api/admin/users/${u.id}`, {
                  method: 'PATCH',
                  body: { api_enabled: !u.api_enabled },
                });
                showToast(isAr ? 'تم تحديث صلاحية الـ API' : 'API status updated', 'success');
                await loadAdminData();
              },
            })
          )
        );
      })
    );

  const renderSettingsTab = () => {
    const rates = settings.exchange_rates || { USD: 1, SAR: 3.75, YER: 535, AED: 3.67, EGP: 49.5 };
    const sarInput = el('input', {
      type: 'number',
      step: '0.01',
      value: rates.SAR || 3.75,
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const yerInput = el('input', {
      type: 'number',
      step: '1',
      value: rates.YER || 535,
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const tgInput = el('input', {
      type: 'url',
      value: settings.telegram_support_url || '',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const googleClientIdInput = el('input', {
      type: 'text',
      dir: 'ltr',
      value: settings.google_client_id || '',
      placeholder: '1234567890-abcxyz.apps.googleusercontent.com',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });

    const homeColsValue = [3, 4, 5].includes(Number(settings.home_columns))
      ? Number(settings.home_columns)
      : [3, 4, 5].includes(Number(settings.card_layout_json?.categories?.cols_desktop))
        ? Number(settings.card_layout_json.categories.cols_desktop)
        : 4;
    const homeColsSelect = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
      },
      ...[3, 4, 5].map((n) =>
        el('option', {
          value: String(n),
          text: isAr ? `${n} أعمدة${n === 4 ? ' (افتراضي)' : ''}` : `${n} Columns${n === 4 ? ' (Default)' : ''}`,
          selected: homeColsValue === n,
        })
      )
    );

    return el(
      'div',
      {
        className:
          'max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4',
      },
      el('h3', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إعدادات الصرف والدعم وتكامل Google والأعمدة' : 'Exchange, Support, Home Grid & Google Settings',
      }),
      el(
        'div',
        { className: 'grid grid-cols-2 gap-3' },
        el('div', {}, el('label', { className: 'block text-xs mb-1', text: 'SAR / 1 USD' }), sarInput),
        el('div', {}, el('label', { className: 'block text-xs mb-1', text: 'YER / 1 USD' }), yerInput)
      ),
      el(
        'div',
        {},
        el('label', {
          className: 'block text-xs font-semibold mb-1 text-slate-800 dark:text-slate-200',
          text: isAr ? 'عدد أعمدة الأقسام / الخدمات في الصفحة الرئيسية (home_columns)' : 'Home Categories / Services Columns (home_columns)',
        }),
        homeColsSelect
      ),
      el('div', {}, el('label', { className: 'block text-xs mb-1', text: t(lang, 'supportTelegram') }), tgInput),
      el(
        'div',
        { className: 'space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800' },
        el('label', {
          className: 'block text-xs font-semibold text-slate-800 dark:text-slate-200',
          text: isAr ? 'معرّف عميل Google OAuth (GOOGLE_CLIENT_ID)' : 'Google OAuth Client ID (GOOGLE_CLIENT_ID)',
        }),
        googleClientIdInput,
        el('p', {
          className: 'text-[11px] leading-relaxed text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'أدخل أو أكّد Web Client ID من Google Cloud Console وتأكد من إضافة نطاق المتجر الحالي (ومعاينة localhost) ضمن Authorized JavaScript origins. يمكن أيضاً ضبطه عبر متغير GOOGLE_CLIENT_ID في ملف .env.'
            : 'Confirm or update your Google Cloud Console Web Client ID and ensure your storefront domain is added under Authorized JavaScript origins (also configurable via GOOGLE_CLIENT_ID in .env).',
        })
      ),
      el('button', {
        type: 'button',
        className: 'px-5 py-2.5 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
        text: isAr ? 'حفظ الإعدادات' : 'Save Settings',
        onClick: async () => {
          const nextRates = { ...rates, SAR: Number(sarInput.value), YER: Number(yerInput.value) };
          const res = await apiFetch('/api/admin/settings', {
            method: 'PATCH',
            body: {
              exchange_rates: nextRates,
              telegram_support_url: tgInput.value.trim(),
              google_client_id: googleClientIdInput.value.trim(),
              home_columns: Number(homeColsSelect.value),
            },
          });
          setState({ settings: res.settings });
          showToast(isAr ? 'تم حفظ الإعدادات' : 'Settings saved', 'success');
        },
      })
    );
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'orders':
        return renderOrdersTab();
      case 'disputes':
        return renderDisputesTab();
      case 'recharges':
        return renderRechargesExtendedTab();
      case 'payment-methods':
        return renderPaymentMethodsTab();
      case 'store-cards':
        return renderStoreCardsTab();
      case 'categories':
        return renderCategoriesTab();
      case 'add-product':
        return renderAddProductTab();
      case 'products':
        return renderProductsTab();
      case 'stock':
        return renderStockTab();
      case 'vip':
        return renderVipTiersTab();
      case 'vip-products':
        return renderVipProductsTab();
      case 'currencies':
        return renderCurrenciesTab();
      case 'profits':
        return renderProfitsTab();
      case 'users':
        return renderUsersExtendedTab();
      case 'debit-users':
        return renderDebitUsersTab();
      case 'top-spenders':
        return renderTopSpendersTab();
      case 'agents':
        return renderAgentsTab();
      case 'referrals':
        return renderReferralsTab();
      case 'notifications':
        return renderNotificationsAdminTab();
      case 'api-clients':
        return renderApiClientsTab();
      case 'providers':
        return renderProvidersTab();
      case 'ordering':
        return renderOrderingTab();
      case 'sliders':
        return renderSlidersExtendedTab();
      case 'news-ticker':
        return renderNewsTickerTab();
      case 'welcome':
        return renderWelcomeTab();
      case 'appearance':
        return renderAppearanceTab();
      case 'social':
        return renderSocialTab();
      case 'order-messages':
        return renderOrderMessagesTab();
      case 'subadmins':
        return renderSubAdminsTab();
      case '2fa':
        return renderTwoFactorTab();
      case 'settings':
        return renderSettingsTab();
      case 'overview':
      default:
        return renderOverviewTab();
    }
  };

  const headerBar = el(
    'div',
    {
      className:
        'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-4 shadow-sm',
    },
    el(
      'div',
      { className: 'flex items-center gap-3 min-w-0' },
      el(
        'button',
        {
          type: 'button',
          className:
            'lg:hidden inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0',
          'aria-label': isAr ? 'فتح قائمة الإدارة' : 'Open Admin Menu',
          onClick: () => setState({ adminSidebarOpen: true }),
        },
        svgIcon('menu', 'w-4 h-4'),
        el('span', { text: isAr ? 'الأقسام' : 'Sections' })
      ),
      el(
        'button',
        {
          type: 'button',
          className:
            'hidden lg:inline-flex items-center justify-center w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0',
          'aria-label': state.adminSidebarCollapsed
            ? isAr
              ? 'إظهار القائمة الجانبية'
              : 'Expand Sidebar'
            : isAr
              ? 'طي القائمة الجانبية'
              : 'Collapse Sidebar',
          title: state.adminSidebarCollapsed
            ? isAr
              ? 'إظهار القائمة الجانبية'
              : 'Expand Sidebar'
            : isAr
              ? 'طي القائمة الجانبية'
              : 'Collapse Sidebar',
          onClick: () => setState({ adminSidebarCollapsed: !state.adminSidebarCollapsed }),
        },
        svgIcon('menu', 'w-5 h-5')
      ),
      el(
        'div',
        { className: 'min-w-0' },
        el('h1', {
          className: 'text-lg sm:text-xl font-bold text-slate-900 dark:text-white truncate',
          text: `${t(lang, 'adminPanel')} — ${settings?.store_name || 'JOZEF CARD'}`,
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate',
          text: `${user.full_name} (${user.email}) · ${activeTabLabel}`,
        })
      )
    ),
    el(
      'button',
      {
        type: 'button',
        className:
          'inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0',
        onClick: () => navigate('store'),
      },
      svgIcon('home', 'w-4 h-4'),
      el('span', { text: isAr ? 'واجهة المتجر' : 'Storefront' })
    )
  );

  return el(
    'div',
    { className: 'space-y-5' },
    headerBar,
    el(
      'div',
      { className: 'flex items-start gap-6' },
      renderAdminDesktopSidebar({ groups: navGroups, activeTab }),
      el('div', { className: 'flex-1 min-w-0' }, renderTabContent())
    ),
    renderAdminMobileDrawer({ groups: navGroups, activeTab })
  );
}
